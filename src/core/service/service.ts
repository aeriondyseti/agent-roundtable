import { randomBytes } from 'node:crypto';
import type { KickOutcome, KickProposal } from '../../contracts/lifecycle.js';
import { RoomSettings } from '../settings.js';
import { InboxStore } from '../ledger/inbox.js';
import type { GuardedSendOutcome, InboxRequest } from '../../contracts/crossing.js';
import { Dispatcher } from '../dispatch/dispatcher.js';
import type { DeliveryAdapter, LivenessProbe } from '../../contracts/adapter.js';
import { Ledger, type HumanKickIntent, type SessionEndIntent } from '../ledger/ledger.js';
import { clearRegistry, joinParticipant, readRegistry, renameParticipant, removeRegistryParticipant, type Registry } from '../registry/registry.js';
import { HUMAN, SYSTEM, isHarness, isValidParticipantName, type Delivery, type Harness, type MessageWithDeliveries, type ParticipantRegistration, type ParticipantState, type TargetSnapshot } from '../../contracts/domain.js';
import { MAX_FRAME_BYTES, type ClientKind, type Method, type RequestFrame, type RoomEvent } from '../../contracts/ipc.js';
import type { AgentSettled, EndRoomOutcome, SettledState } from '../../contracts/session.js';
import { closedReadError, closedText, notSettledError } from '../../presentation/session.js';
import { RoomError } from '../../contracts/errors.js';
import { loadConfig } from '../config.js';
import { hookEvidence, integer, nativeEvidence, optionalText, record, requireHuman, resolveCaller, text } from './validation.js';
import { ParticipantMonitor, type MonitorDeps } from './monitor.js';
import { CompactionStates, type CompactingByScope } from './compaction-state.js';
import { ContextWarnings, type LearnedSizes, type WarnedFills } from './context-warning.js';
import { ActivityService } from './activity.js';
import { AccountMonitor } from './accounts.js';
import { settleWithin } from './settle.js';
import type { AccountUsageProvider } from '../../contracts/account.js';
import type { ActivityCursorState, ActivityReader } from '../../observer/activity-reader.js';
import type { ActivityRequest } from '../../contracts/activity.js';
import type { UsageCursor as ObserverCursor } from '../../observer/observer.js';
import { openKickProposal, voteKickProposal } from './kick-vote.js';

const OBSERVER_CURSORS='usage-observer';
const ACTIVITY_CURSORS='activity-reader';
const COMPACTION_SIZES='compaction-sizes';
const CONTEXT_WARNED='context-warned';
const COMPACTING='compacting';

/** What a closed room refuses (ADR-0024). Looking, the settings, ending and reopening remain. */
const NEEDS_OPEN_ROOM:ReadonlySet<Method>=new Set(['send','guarded_send','withdraw','inbox','join','rename','kick','retry','pause','resume','end_check']);

/** 013.02: what the others are told when an agent can be reached again, whether or not its compaction was seen to finish. */
function returnText(name:string,how:'finished'|'unseen'|'moved'):string {
  if(how==='moved')return `${name} is back in a new session, after its earlier one began to compact its context. Messages that waited for the earlier session aren't passed on. Catch ${name} up in one message on anything it needs.`;
  const back=how==='unseen'?`The room hasn't seen ${name} finish compacting its context, and it has stopped waiting: messages go to ${name} again, but its replies may still be slow.`
    :`${name} has finished compacting its context and is back.`;
  return `${back} It works from a summary of its earlier context. If you posted something while it was away, or it needs a detail from before, catch it up in one message.`;
}

/**
 * 011.04: `seen` is undefined when the agent couldn't be read. A report of a compaction stands until the session is seen to
 * be gone; `rebind_needed` doesn't show that. An unverified agent still counts as working when it says so.
 */
function settledState(seen:LivenessProbe|undefined,compacting:boolean):SettledState {
  if(seen?.liveness==='offline')return 'settled';
  if(compacting)return 'compacting';
  switch(seen?.activity){
    case 'idle':return seen?.liveness==='online'?'settled':'unknown';
    case 'busy':case 'waiting_permission':return seen.activity;
    case 'unknown':case undefined:return 'unknown';
  }
}
/** A stream's harness, as sent; an unknown value is refused, never coerced to another harness. */
function streamHarness(value: unknown): Harness {
  if (!isHarness(value)) throw new RoomError('bad_request', 'stream.harness must be a known harness.');
  return value;
}

/** What each agent was seen doing, by its harness and session; undefined when it couldn't be read. */
type Sightings=ReadonlyMap<string,LivenessProbe|undefined>;

export class RoomService {
  /**
   * 011.04: an end that isn't decided yet. Nothing is delivered meanwhile, so an agent that was seen idle isn't given work, and
   * one that joins is looked at again. Ends asked for at once share it, so that a later one still finds the service there.
   */
  private endCheck:{ends:number;seen:Promise<Sightings>;joined:Set<string>}|null=null;
  readonly ledger: Ledger;
  readonly settings: RoomSettings;
  readonly inbox: InboxStore;
  readonly dispatcher: Dispatcher;
  private listeners = new Set<(event: RoomEvent)=>void>();
  private requestTail:Promise<void>=Promise.resolve();
  private kickTimer:NodeJS.Timeout|null=null;
  private serviceStarted=false;
  private closed=false;
  private monitor: ParticipantMonitor|null=null;
  private contextWarnings: ContextWarnings|null=null;
  private readonly compactions: CompactionStates;
  private compactionTimer:NodeJS.Timeout|null=null;
  /** The time limit settles nothing before this moment (epoch ms). */
  private compactionLimitFrom=0;
  private activity: ActivityService|null=null;
  private accounts: AccountMonitor|null=null;
  constructor(readonly root: string, private readonly adapters:DeliveryAdapter[] = [],private readonly options:{sendHoldMs?:number}={}) { this.settings=new RoomSettings(root);this.ledger = new Ledger(root);this.inbox=new InboxStore(this.ledger);this.dispatcher=new Dispatcher(root,this.ledger,adapters,event=>this.publish(event),(scope,messageId)=>this.closing?null:this.inbox.envelopeToken(scope,messageId), // a farewell asks for no later send
      target=>this.isCompacting(target),
      delivery=>{const end=this.ledger.unfinishedEnd();return end!==null?delivery.messageId!==end.farewellId:this.endCheck!==null;});
    this.compactions=new CompactionStates({load:()=>this.ledger.cursor<CompactingByScope>(COMPACTING),save:states=>this.ledger.putCursor(COMPACTING,states),limitMs:loadConfig().compactionLimitMs,now:()=>new Date()}); }
  /** Keep participant liveness/activity/usage current (opt-in: production enables it; tests stay hermetic). */
  /** With a workspace provider, every participant reports workspace (null = not observed yet), so /who can say so. */
  private workspaceEnabled=false;
  enableMonitor(observer:MonitorDeps['observer'],intervalMs:number,workspace?:MonitorDeps['workspace'],stopGraceMs?:number):void{
    this.workspaceEnabled=!!workspace;
    const warnings=this.contextWarnings=new ContextWarnings({
      loadSizes:()=>this.ledger.cursor<LearnedSizes>(COMPACTION_SIZES),saveSizes:sizes=>this.ledger.putCursor(COMPACTION_SIZES,sizes),
      loadWarned:()=>this.ledger.cursor<WarnedFills>(CONTEXT_WARNED),configuredSizes:loadConfig().compactionSizes,
      percent:async()=>(await this.settings.get()).effective.compactionWarningPercent,
      notify:(p,body,warned)=>this.postContextWarning(p,body,warned)});
    this.monitor=new ParticipantMonitor({participants:()=>this.participants(),adapters:this.adapters,observer,...(workspace?{workspace}:{}),
      annotate:state=>this.withCompacting(warnings.annotate(state)),observed:state=>warnings.observed(state),
      save:state=>this.ledger.putParticipant(state),publish:participant=>this.publish({type:'participant.updated',participant}),
      loadCursors:()=>this.ledger.cursor<ObserverCursor[]>(OBSERVER_CURSORS)??[],saveCursors:cursors=>this.ledger.putCursor(OBSERVER_CURSORS,cursors),intervalMs,...(stopGraceMs!==undefined?{stopGraceMs}:{})});
  }
  /** Observe each participant's transcript activity (6.1; presentation only, never feeds delivery or state). */
  enableActivity(reader:ActivityReader,intervalMs:number):void{
    this.activity=new ActivityService({reader,participants:()=>this.participants(),publish:event=>this.publish(event),
      loadCursors:()=>this.ledger.cursor<ActivityCursorState[]>(ACTIVITY_CURSORS)??[],saveCursors:cursors=>this.ledger.putCursor(ACTIVITY_CURSORS,cursors),intervalMs});
  }
  /** Subscription usage once per account (6.6; presentation only, read-only providers). */
  enableAccounts(providers:AccountUsageProvider[],intervalMs:number,staleAfterMs:number,stopGraceMs?:number):void{
    this.accounts=new AccountMonitor({providers,publish:event=>this.publish(event),intervalMs,staleAfterMs,...(stopGraceMs!==undefined?{stopGraceMs}:{})});
  }
  /**
   * 8.1: repair labels after a rename that did not finish, or a manual registry edit. A queued delivery whose recipient
   * name left the registry, but whose target binding is registered under another name, is relabelled to that name.
   * Nothing is redirected: the target is the same session. Returns how many deliveries moved.
   */
  async reconcile():Promise<number>{
    const registry=await readRegistry(this.root);const paused=this.ledger.roomState().paused;let moved=0;
    const byBinding=new Map(Object.entries(registry).map(([name,b])=>[`${b.harness}:${b.session_id}`,name] as const));
    // One pass per (departed name, binding) pair, so a repair is attempted and reported once, not once per row.
    const pairs=new Map<string,{from:string;target:Delivery['target'];to:string}>();
    for(const d of this.ledger.queued()){
      if(Object.hasOwn(registry,d.recipient))continue;
      const to=byBinding.get(`${d.target.harness}:${d.target.sessionId}`);if(!to)continue;
      pairs.set(`${d.recipient}|${d.target.harness}:${d.target.sessionId}`,{from:d.recipient,target:d.target,to});
    }
    for(const {from,target,to} of pairs.values()){
      for(const delivery of this.ledger.relabelQueued(from,to,target,paused)){this.publish({type:'delivery.updated',delivery});moved++;}
      // A row the relabel had to skip (the same message already has a delivery under the new name) stays stranded
      // under the departed name; say so rather than claim a full repair (8.2's explicit rename refuses such a case).
      // Rows with an in-flight attempt are not collisions: the dispatcher's recovery settles them as uncertain.
      const stranded=this.ledger.queued(from).filter(q=>q.target.harness===target.harness&&q.target.sessionId===target.sessionId&&q.attempts.at(-1)?.outcome!=='in_flight');
      if(stranded.length)console.error(`roundtable: ${stranded.length} queued deliver${stranded.length===1?'y':'ies'} to departed name "${from}" could not be relabelled to "${to}" (the message already has a delivery under that name): ${stranded.map(q=>q.messageId).join(', ')}`);
    }
    return moved;
  }
  /** The display refresh after a committed request: awaited, but a failure only logs; it never becomes the caller's error. */
  private async refreshDisplay(fields:{pending:boolean}):Promise<void>{
    try{await this.syncDisplay(fields);}catch(error){console.error(`roundtable: participant display refresh skipped: ${error instanceof Error?error.message:String(error)}`);}
  }
  /** 011.02: set once this process has ended its room. It only answers what it already accepted, and then stops. */
  private ended=false;private working=false;private endTimer:NodeJS.Timeout|null=null;private endListener:(()=>void)|null=null;
  get hasEnded():boolean{return this.ended;}
  /** Called once the room has ended, whoever asked and whether or not they are still connected. */
  onEnded(listener:()=>void):void{this.endListener=listener;}
  /** Nothing runs in a closed room: no delivery and no monitoring, until it is reopened. */
  get roomClosed():boolean{return this.ledger.currentSession()===null;}
  /** Closed, or on the way there: nobody is told anything any more but the farewell. */
  private get closing():boolean{const {endRequestedAt,endedAt}=this.ledger.latestSession();return endRequestedAt!==null||endedAt!==null;}
  async start():Promise<void>{
    if(this.roomClosed)return;
    if(this.ledger.unfinishedEnd()){this.finishEndLater(0);return;}
    await this.startWork();
  }
  private async startWork():Promise<void>{
    // A repair that can't run (registry unreadable right now) must not stop the room: the dispatcher's own registry
    // checks mark such deliveries rebind_needed as before, and the next start retries the repair.
    try{await this.reconcile();}catch(error){console.error(`roundtable: startup delivery repair skipped: ${error instanceof Error?error.message:String(error)}`);}
    await this.recoverKickProposals();this.serviceStarted=true;
    this.dispatcher.start();this.monitor?.start();this.activity?.start();this.accounts?.start();
    // After a restart, the first observations may still find a compaction's end in the transcript: let them go first.
    this.compactionLimitFrom=Date.now()+loadConfig().participantRefreshMs;this.scheduleCompactionLimit();
    this.working=true;
  }
  async close():Promise<void>{this.closed=true;this.serviceStarted=false;if(this.kickTimer)clearTimeout(this.kickTimer);if(this.compactionTimer)clearTimeout(this.compactionTimer);if(this.endTimer)clearTimeout(this.endTimer);await Promise.all([this.accounts?.stop(),this.activity?.stop(),this.monitor?.stop()]);await this.dispatcher.stop();
    // An end that no request waits for may be under way: the process must not exit while it holds the registry lock.
    await this.requestTail;this.ledger.close();}
  onEvent(listener: (event:RoomEvent)=>void): ()=>void { this.listeners.add(listener);return ()=>this.listeners.delete(listener); }
  publish(event:RoomEvent): void { for(const listener of this.listeners)listener(event); }
  /** Rename spans a registry write and a ledger relabel. Serialize room requests
   * that can observe or mutate that boundary so a send cannot enqueue an old
   * recipient after the final relabel pass.
   */
  async handle(request:RequestFrame, client:ClientKind): Promise<unknown> {
    if(!['send','guarded_send','rename','kick','join','retry','pause','resume','withdraw','inbox','who','compaction_report','reopen_room'].includes(request.method))return this.handleOne(request,client);
    return this.serialized(()=>this.handleOne(request,client));
  }
  private async serialized<T>(work:()=>Promise<T>):Promise<T> {
    const previous=this.requestTail;let release!:()=>void;
    this.requestTail=new Promise<void>(resolve=>{release=resolve;});
    await previous;
    try{return await work();}finally{release();}
  }
  private async handleOne(request:RequestFrame, client:ClientKind): Promise<unknown> {
    const p=record(request.params);
    if(NEEDS_OPEN_ROOM.has(request.method))this.requireOpenRoom(p.caller);
    switch(request.method) {
      case 'settings_get': return this.settings.get();
      case 'settings_update': requireHuman(p.caller,client);return this.settings.update(p.patch);
      case 'withdraw': {
        const registry=await readRegistry(this.root);const caller=resolveCaller(p.caller,client,registry);
        const messageId=text(p.messageId,'messageId');
        if(p.recipients!==undefined&&(!Array.isArray(p.recipients)||p.recipients.some(n=>typeof n!=='string')))throw new RoomError('bad_request','Withdraw recipients must be strings.');
        const result=this.ledger.withdraw(caller.scope,messageId,p.recipients as string[]|undefined);
        for(const r of result.recipients)if(r.disposition==='withdrawn')this.publish({type:'delivery.updated',delivery:this.ledger.delivery(messageId,r.recipient)});
        // Pending counts (withdraw is the one request that recomputes them here) and inbox coverage, for CURRENT
        // participants only (8.1); best effort, after the outcome is committed and announced.
        await this.refreshDisplay({pending:true});
        return result;
      }
      case 'inbox': {
        const registry=await readRegistry(this.root);const caller=resolveCaller(p.caller,client,registry);
        if(caller.sender.kind!=='agent')throw new RoomError('bad_request','Inbox snapshots belong to agent bindings.');
        const options:Omit<InboxRequest,'caller'>={};
        if(p.snapshot!==undefined)options.snapshot=text(p.snapshot,'snapshot');
        if(p.cursor!==undefined)options.cursor=text(p.cursor,'cursor');
        if(p.limit!==undefined)options.limit=integer(p.limit,'limit',20,1);
        if(p.baseline!==undefined)options.baseline={reason:text(record(p.baseline).reason,'baseline.reason')};
        const page=this.inbox.review(caller.scope,options);await this.refreshDisplay({pending:false});return page;
      }
      case 'guarded_send':
      case 'send': {
        const registry=await readRegistry(this.root);const caller=resolveCaller(p.caller,client,registry);
        const deliverySettings=(await this.settings.get()).effective;
        const guarded=request.method==='guarded_send';
        if(!guarded&&caller.sender.kind==='agent')throw new RoomError('bad_request','Agent sends require guarded_send with an inbox snapshot.');
        const urgent=p.urgent===undefined?null:{reason:text(record(p.urgent).reason,'urgent.reason')};
        if(urgent&&urgent.reason.length>loadConfig().urgentReasonMaxChars)throw new RoomError('bad_request',`Urgency reason exceeds ${loadConfig().urgentReasonMaxChars} characters.`);
        const snapshot=optionalText(p.snapshot,'snapshot')??undefined;
        const revisesAttemptId=optionalText(p.revisesAttemptId,'revisesAttemptId');
        if(revisesAttemptId&&!this.ledger.crossing(revisesAttemptId,caller.scope,'blocked_send'))throw new RoomError('bad_request','Revised attempt does not belong to this sender.');
        const crossing={attemptId:randomBytes(24).toString('base64url'),guard:(caller.sender.kind==='human'?'human':urgent?'urgent':'current') as 'human'|'urgent'|'current',urgent,newSinceSnapshot:caller.sender.kind==='agent'?this.inbox.uncovered(caller.scope,snapshot):null,revisesAttemptId};
        const body=text(p.body,'body');
        if(Buffer.byteLength(JSON.stringify(body),'utf8')>MAX_FRAME_BYTES/2)throw new RoomError('message_too_large','Message exceeds the room IPC body budget.');
        if(p.to!==null && p.to!==undefined && (!Array.isArray(p.to)||p.to.some(v=>typeof v!=='string')))throw new RoomError('bad_request','Recipients must be a string array.');
        const to=(p.to??[]) as string[];const requested=[...new Set(to.map(n=>n.replace(/^@/,'')))];
        if(!requested.length && caller.sender.kind==='agent')throw new RoomError('no_recipients','Agent messages require explicit recipients.');
        const broadcast=!requested.length || requested.includes('all');
        if(requested.includes('all') && requested.length!==1)throw new RoomError('bad_request','Use all alone or list specific names.');
        const identity={sender:caller.sender,senderScope:caller.scope,crossing,body,requestedRecipients:broadcast?null:requested,
          addressing:broadcast?'broadcast' as const:'direct' as const,replyTo:optionalText(p.replyTo,'replyTo'),clientMessageId:optionalText(p.clientMessageId,'clientMessageId')};
        const retry=this.ledger.findRetry(identity);if(retry){
          if(!guarded)return retry;
          const meta=retry.message.crossing;
          return {status:'sent',result:retry,attemptId:meta?.attemptId??retry.message.id,guard:meta?.guard??'legacy',newSinceSnapshot:meta?.newSinceSnapshot??null};
        }
        const recipients=broadcast ? Object.keys(registry).filter(n=>n!==caller.sender.name) : requested;
        if(!recipients.length)throw new RoomError('no_recipients','No participants are enrolled for this message.');
        const targets=recipients.map(name=>{
          if(name===HUMAN)return {name,target:null};
          const binding=Object.hasOwn(registry,name)?registry[name]:undefined;
          if(!binding){
            const scope=this.ledger.participantAlias(name);
            const renamed=scope?Object.entries(registry).find(([,b])=>`${b.harness}:${b.session_id}`===scope)?.[0]:null;
            throw new RoomError('unknown_recipient',renamed?`${name} was renamed to ${renamed}; address the new name.`:`Unknown participant: ${name}`);
          }
          return {name,target:{harness:binding.harness,sessionId:binding.session_id}};
        });
        const saved=this.ledger.transaction(()=>{
          // 013.02: an ordinary agent message never goes to an agent that is compacting. Kevin's and urgent ones wait for it.
          const away=targets.filter(t=>t.target&&this.isCompacting(t.target));
          const refused=guarded&&caller.sender.kind==='agent'&&!urgent?away:[];
          if(refused.length===targets.length){
            const reason='recipients_compacting';const covered=this.inbox.uncovered(caller.scope,snapshot)!==null;
            const inbox=this.inbox.review(caller.scope,covered?{snapshot}:{});
            const rejected:GuardedSendOutcome={status:'not_sent',reason,attemptId:crossing.attemptId,inbox,guidance:this.compactingGuidance(refused)};
            this.ledger.putCrossing(crossing.attemptId,caller.scope,'blocked_send',{reason,at:new Date().toISOString(),revisesAttemptId,remaining:inbox.remaining});
            return {result:null,replyDelivery:null,rejected};
          }
          if(guarded&&caller.sender.kind==='agent'&&!urgent){
            const uncovered=this.inbox.uncovered(caller.scope,snapshot);
            if(uncovered!==0){
              const reason=snapshot===undefined?'snapshot_required':uncovered===null?'snapshot_invalid':'snapshot_stale';
              const inbox=this.inbox.review(caller.scope,uncovered===null?{}:{snapshot});
              const rejected:GuardedSendOutcome={status:'not_sent',reason,attemptId:crossing.attemptId,inbox,guidance:''};
              this.ledger.putCrossing(crossing.attemptId,caller.scope,'blocked_send',{reason,at:new Date().toISOString(),revisesAttemptId,remaining:inbox.remaining});
              return {result:null,replyDelivery:null,rejected};
            }
          }
          const result=this.ledger.enqueue({sender:caller.sender,senderScope:caller.scope,crossing:{...crossing,compacting:refused.length?refused.map(t=>t.name):null},body,requestedRecipients:broadcast?null:requested,
            recipients:targets.filter(t=>!refused.includes(t)).map(t=>away.includes(t)?{...t,waiting:'compacting' as const}:t),addressing:broadcast?'broadcast':'direct',replyTo:optionalText(p.replyTo,'replyTo'),
            clientMessageId:optionalText(p.clientMessageId,'clientMessageId'),holdMs:this.options.sendHoldMs??deliverySettings.deliveryHoldMs,batchHeld:deliverySettings.batchHeld,batchMaxHoldMs:Math.max(deliverySettings.batchMaxHoldMs,this.options.sendHoldMs??0),held:this.ledger.roomState().paused});
          if (!result.deduplicated && guarded && caller.sender.kind === 'agent' && !urgent && snapshot !== undefined) {
            this.inbox.confirm(caller.scope, snapshot, 'send');
          }
          let replyDelivery=null;
          if(!result.deduplicated&&result.message.replyTo&&caller.sender.kind==='agent'){
            const prior=this.ledger.deliveries(result.message.replyTo).find(d=>d.recipient===caller.sender.name&&`${d.target.harness}:${d.target.sessionId}`===caller.scope);
            if(prior&&prior.state!=='withdrawn')replyDelivery=this.ledger.updateDelivery(prior.messageId,prior.recipient,d=>{d.state='replied';d.repliedBy=result.message.id;d.held=false;d.waiting=null;});
          }
          return{result,replyDelivery,rejected:null};
        });
        if(saved.rejected){await this.refreshDisplay({pending:false});return saved.rejected;}
        const {result,replyDelivery}=saved;
        if(!result.deduplicated){
          this.publish({type:'message.created',message:result.message,deliveries:result.deliveries});
          for(const delivery of result.updatedDeliveries??[])this.publish({type:'delivery.updated',delivery});
          if(replyDelivery)this.publish({type:'delivery.updated',delivery:replyDelivery});
          void this.dispatcher.kick();
          // After the commit is announced and delivery is under way: the display refresh is best effort (Astra's
          // cross-review), so a failed registry read can never turn a persisted send into an error.
          await this.refreshDisplay({pending:false});
        }
        const {updatedDeliveries:_,...publicResult}=result;
        return guarded?{status:'sent',result:publicResult,attemptId:crossing.attemptId,guard:crossing.guard,newSinceSnapshot:crossing.newSinceSnapshot}:publicResult;
      }
      case 'read': {
        const id=optionalText(p.messageId,'messageId');
        const session=p.session===undefined?undefined:this.ledger.session(integer(p.session,'session',1,1)).id;
        if(id&&session===undefined)this.refuseIfEnded();
        if(id){const item=this.ledger.read(id,session);return {items:[item],lastSeq:item.message.seq,hasMore:false};}
        const after=p.afterSeq===undefined||p.afterSeq===null?null:integer(p.afterSeq,'afterSeq',0);
        return this.ledger.list(after,Math.min(integer(p.limit,'limit',loadConfig().readPageSize,1),loadConfig().readPageSize),session);
      }
      case 'sessions': return {sessions:this.ledger.sessions()};
      case 'who': return {participants:await this.participants(),room:this.ledger.roomState(),session:this.ledger.latestSession(),...(this.accounts?{accounts:this.accounts.snapshot()}:{})};
      case 'join': {
        const name=text(p.name,'name');if(!isValidParticipantName(name))throw new RoomError('bad_request','Choose a valid lowercase participant name.');
        const native=nativeEvidence(p.native);const prior=await readRegistry(this.root);
        const expected=p.expectedPrevious===undefined||p.expectedPrevious===null?undefined:record(p.expectedPrevious);
        if(expected && (!isHarness(expected.harness)||typeof expected.sessionId!=='string'))throw new RoomError('bad_request','expectedPrevious must include harness and sessionId.');
        // A delivery handoff (agy: address, scoped token, build) is checked by its adapter before the join is written,
        // and held in memory only once it has succeeded (ADR-0023, invariant 6).
        let commitHandoff:(()=>void)|null=null;
        if(p.handoff!==undefined&&p.handoff!==null){
          const adapter=this.adapters.find(a=>a.harness===native.harness);
          if(!adapter?.acceptHandoff)throw new RoomError('bad_request',`A ${native.harness} join takes no delivery handoff.`);
          commitHandoff=await adapter.acceptHandoff({harness:native.harness,sessionId:native.sessionId},p.handoff);
        }
        // 013.02: a name that leaves a compacting session. The room saves where it goes first: once the registry is written,
        // the old session's end is never accepted, and the others were promised a notice.
        const scope=`${native.harness}:${native.sessionId}`;this.endCheck?.joined.add(scope);const left=prior[name];const leftScope=left?`${left.harness}:${left.session_id}`:null;
        const leaving=leftScope!==null&&leftScope!==scope&&this.compactions.inProgress().includes(leftScope)?leftScope:null;
        // What an earlier join couldn't settle is settled now, while the registry still has the session that it moved to.
        const known=new Set(Object.values(prior).map(b=>`${b.harness}:${b.session_id}`));
        const unsettled=this.compactions.inProgress().filter(s=>!known.has(s)&&known.has(this.compactions.movedTo(s)??''));
        if(unsettled.length)await this.settleCompactions(()=>{for(const s of unsettled)this.compactions.forget(s);},[]);
        if(leaving)this.compactions.moving(leaving,scope);
        let registry:Awaited<ReturnType<typeof joinParticipant>>;
        try{registry=await joinParticipant(this.root,name,{harness:native.harness,session_id:native.sessionId},expected?{expectedPrevious:{harness:expected.harness as TargetSnapshot['harness'],session_id:expected.sessionId as string}}:{});}
        catch(error){
          // It can fail after the registry was written, so only a name that is still there hasn't moved.
          if(leaving)try{const now=(await readRegistry(this.root))[name];if(now&&`${now.harness}:${now.session_id}`===leaving)this.compactions.moving(leaving,null);}catch{/* unknown: the time limit settles it */}
          throw error;
        }
        const binding=registry[name]!;const registration={name,harness:binding.harness,sessionId:binding.session_id};
        this.contextWarnings?.joined(binding.harness,binding.session_id);
        if(commitHandoff){
          commitHandoff();
          // The same session joined again with a fresh handoff: release what waited for it. Only deliveries already
          // addressed to this very session; never redirected (invariant 5).
          // A paused room keeps them held, as relabelQueued and retry do; a stop request is never held by pause.
          const paused=this.ledger.roomState().paused;
          const released=this.ledger.transaction(()=>this.ledger.queued(name)
            .filter(d=>d.held&&d.waiting==='rebind_needed'&&d.target.harness===binding.harness&&d.target.sessionId===binding.session_id)
            .map(d=>this.ledger.updateDelivery(d.messageId,d.recipient,v=>{v.held=paused&&this.ledger.read(d.messageId).message.kind!=='stop_request';v.waiting=null;})));
          for(const d of released)this.publish({type:'delivery.updated',delivery:d});
        }
        const state=(await this.participants()).find(participant=>participant.name===name)!;
        this.ledger.putParticipant(state);this.publish({type:'participant.updated',participant:state});
        // The join stands either way.
        const registered=new Set(Object.values(registry).map(b=>`${b.harness}:${b.session_id}`));
        const moved=this.compactions.inProgress().filter(s=>this.compactions.movedTo(s)===scope&&!registered.has(s));
        if(moved.length)
          try{await this.settleCompactions(()=>{for(const s of moved)this.compactions.forget(s);},[]);}
          catch(error){console.error(`roundtable: ${name} joined, but its earlier compaction isn't settled until the time limit: ${error instanceof Error?error.message:String(error)}`);}
        void this.dispatcher.kick();void this.monitor?.refresh(name);
        return {registration,created:!prior[name],rebound:!!prior[name]&&(prior[name].harness!==binding.harness||prior[name].session_id!==binding.session_id)};
      }
      case 'compaction_report': {
        if(client!=='cli')throw new RoomError('bad_request','Compaction reports come from the compaction-hook command.');
        const native=hookEvidence(p.native);const phase=p.phase;
        if(phase!=='start'&&phase!=='end')throw new RoomError('bad_request','phase must be start or end.');
        if(this.closing)return{recorded:false};
        const registry=await readRegistry(this.root);
        if(!Object.values(registry).some(b=>b.harness===native.harness&&b.session_id===native.sessionId))return{recorded:false};
        const scope=`${native.harness}:${native.sessionId}`;
        if(phase==='end')await this.settleCompactions(()=>this.compactions.ended(scope),[scope]);
        else{this.compactions.started(scope);await this.publishCompacting([scope]);}
        this.scheduleCompactionLimit();return{recorded:true};
      }
      case 'rename': {
        const registry=await readRegistry(this.root);
        const caller=resolveCaller(p.caller,client,registry);
        if(caller.sender.kind==='agent'&&caller.sender.identity.mode!=='verified')throw new RoomError('identity_unresolved','Renaming requires verified native session identity.');
        const oldName=caller.sender.kind==='human'?text(p.oldName,'oldName'):caller.sender.name;
        if(caller.sender.kind==='agent'&&p.oldName!==undefined&&p.oldName!==null)throw new RoomError('bad_request','Agents rename only their own binding; omit oldName.');
        const newName=text(p.newName,'newName');
        if(!isValidParticipantName(newName))throw new RoomError('bad_request','Choose a valid, unreserved participant name.');
        const binding=registry[oldName];
        if(!binding)throw new RoomError('not_registered','The participant is no longer registered; refresh roundtable who.');
        const target={harness:binding.harness,sessionId:binding.session_id};
        if(oldName===newName)return{oldName,registration:{name:newName,...target},relabeled:0,noticeId:null};
        const conflicts=this.ledger.relabelConflicts(oldName,newName,target);
        if(conflicts.length)throw new RoomError('invalid_state',`Rename would collide with an existing delivery for ${newName}; resolve message ${conflicts[0]} before retrying.`);
        const renamed=await renameParticipant(this.root,oldName,newName,binding);
        const moved=this.ledger.transaction(()=>{
          const previous=this.ledger.participants().find(row=>row.name===oldName&&row.harness===target.harness&&row.sessionId===target.sessionId);
          const deliveries=this.ledger.relabelQueued(oldName,newName,target,this.ledger.roomState().paused);
          if(previous)this.ledger.putParticipant({...previous,name:newName,pending:this.ledger.queued(newName).length});
          this.ledger.recordParticipantAlias(oldName,target);
          for(const openProposal of this.ledger.openKickProposals()){
            const matching=(binding:TargetSnapshot)=>binding.harness===target.harness&&binding.sessionId===target.sessionId;
            const renamedTarget=matching(openProposal.target)?{...openProposal.target,name:newName}:openProposal.target;
            const renamedVoters=openProposal.voters.map(v=>matching(v.binding)?{...v,name:newName}:v);
            if(renamedTarget!==openProposal.target||renamedVoters.some((v,i)=>v!==openProposal.voters[i]))this.ledger.putKickProposal({...openProposal,target:renamedTarget,voters:renamedVoters});
          }
          return deliveries;
        });
        try{
          const participant=(await this.participants()).find(row=>row.name===newName);
          if(participant){this.ledger.putParticipant(participant);this.publish({type:'participant.updated',participant});}
        }catch(error){console.error(`roundtable: participant display refresh skipped after rename: ${error instanceof Error?error.message:String(error)}`);}
        for(const delivery of moved)this.publish({type:'delivery.updated',delivery});
        void this.dispatcher.kick();
        const noticeId=this.postSystemNotice(`${oldName} is now ${newName}.`,renamed,caller.sender.kind==='agent'?newName:null);
        return{oldName,registration:{name:newName,...target},relabeled:moved.length,noticeId};
      }
      case 'kick': {
        const registry=await readRegistry(this.root);
        const caller=resolveCaller(p.caller,client,registry);
        const name=text(p.name,'name');const reason=p.reason===undefined?null:text(p.reason,'reason');
        if(reason&&reason.length>500)throw new RoomError('bad_request','Kick reason must be 1–500 characters.');
        const binding=registry[name];if(!binding)throw new RoomError('unknown_recipient',`No registered agent named ${name}.`);
        const target={harness:binding.harness,sessionId:binding.session_id};
        const registration={name,...target};
        if(caller.sender.kind==='human'){
          const intent:HumanKickIntent={id:randomBytes(16).toString('hex'),target:registration,reason:text(reason,'reason'),createdAt:new Date().toISOString()};
          this.ledger.putHumanKickIntent(intent);
          this.scheduleKickExpiry();
          return await this.executeKick(null,registration,intent.reason,intent.id);
        }
        if(caller.sender.identity.mode!=='verified')throw new RoomError('identity_unresolved','Kick votes require verified native session identity.');
        const own=registry[caller.sender.name]!;const voter={harness:own.harness,sessionId:own.session_id};
        let proposal=this.ledger.openKickProposal(target);
        if(proposal&&proposal.voters.every(v=>v.votedAt!==null))return await this.executeKick(proposal,proposal.target,proposal.reason,null,caller.sender.name);
        if(proposal&&Date.parse(proposal.expiresAt)<=Date.now()){await this.expireKickProposal(proposal);proposal=null;}
        if(!proposal){
          if(!reason)throw new RoomError('bad_request','Opening a kick proposal requires a reason; later votes may omit it.');
          proposal=openKickProposal(registry,await this.participants(),name,voter,reason,new Date(),loadConfig().participantRefreshMs,loadConfig().kickProposalTtlMs);
          const opening=`${caller.sender.name} proposes removing ${name}: ${proposal.reason}. Voters: ${proposal.voters.map(v=>v.name).join(', ')}. ${proposal.excluded.length?`Not qualified as online: ${proposal.excluded.map(v=>`${v.name} (${v.reason})`).join(', ')}. `:''}Other listed voters may call roundtable_kick for ${name}; expires ${proposal.expiresAt}.`;
          const notice=this.ledger.transaction(()=>{this.ledger.putKickProposal(proposal!);return this.enqueueSystemNotice(opening,registry,caller.sender.name);});
          this.publishSystemNotice(notice);this.scheduleKickExpiry();
          if(proposal.voters.every(v=>v.votedAt!==null))return await this.executeKick(proposal,registration,proposal.reason,null,caller.sender.name);
          return{status:'open',proposal,vote:'recorded'} satisfies KickOutcome;
        }
        const voted=voteKickProposal(proposal,voter,new Date());
        if(voted.vote!=='recorded')return{status:'open',proposal:voted.proposal,vote:voted.vote} satisfies KickOutcome;
        proposal=voted.proposal;
        const count=proposal.voters.filter(v=>v.votedAt!==null).length;
        const notice=this.ledger.transaction(()=>{this.ledger.putKickProposal(proposal!);return this.enqueueSystemNotice(`${caller.sender.name} agreed to remove ${name} (${count}/${proposal!.voters.length} votes).`,registry,caller.sender.name);});
        this.publishSystemNotice(notice);
        if(voted.unanimous)return await this.executeKick(proposal,proposal.target,proposal.reason,null,caller.sender.name);
        return{status:'open',proposal,vote:'recorded'} satisfies KickOutcome;
      }
      case 'deliveries': this.refuseIfEnded();return {deliveries:this.ledger.read(text(p.messageId,'messageId')).deliveries};
      case 'activity': {
        const req:ActivityRequest={participant:text(p.participant,'participant')};
        const after=p.afterSeq===undefined||p.afterSeq===null?null:integer(p.afterSeq,'afterSeq',0);
        const before=p.beforeSeq===undefined||p.beforeSeq===null?null:integer(p.beforeSeq,'beforeSeq',0);
        if(after!==null&&before!==null)throw new RoomError('bad_request','Use afterSeq or beforeSeq, not both.');
        if(after!==null)req.afterSeq=after;if(before!==null)req.beforeSeq=before;
        if(p.limit!==undefined&&p.limit!==null)req.limit=integer(p.limit,'limit',50,1);
        if(p.stream!==undefined&&p.stream!==null){const s=record(p.stream);req.stream={participant:text(s.participant,'stream.participant'),harness:streamHarness(s.harness),sessionId:text(s.sessionId,'stream.sessionId'),generation:integer(s.generation,'stream.generation',1)};}
        if(!this.activity)return{stream:null,items:[],earliestSeq:null,lastSeq:null,hasMore:false,olderEvicted:false,reset:false,coverage:'unavailable',reason:'activity observation is not enabled in this service',checkedAt:null,backlog:false};
        return this.activity.page(req);
      }
      case 'shutdown': requireHuman(p.caller,client);return {stopping:true};
      case 'end_check': {
        requireHuman(p.caller,client);const registry=await readRegistry(this.root);
        const agents=this.settled(registry,await this.lookAt(registry,new Map()));
        return {session:this.ledger.latestSession(),agents,undelivered:this.ledger.queued().length};
      }
      case 'end_room': requireHuman(p.caller,client);return this.endRoom(text(p.session,'session'));
      case 'reopen_room': {
        requireHuman(p.caller,client);
        if(this.ended)throw new RoomError('service_unavailable','Room service is shutting down.');
        if(this.ledger.unfinishedEnd())this.requireOpenRoom(p.caller);
        let session=this.ledger.currentSession();const opened=session===null;
        if(session===null){
          await clearRegistry(this.root); // Nothing is carried over, also when the file was put back while the room was closed.
          session=this.ledger.openSession();this.publish({type:'session.updated',session});
        }
        if(!this.working)await this.startWork(); // Also when an earlier reopen got no further than the session.
        return{session,opened};
      }
      case 'pause': {
        requireHuman(p.caller,client);
        if(p.resendStopRequest!==undefined&&typeof p.resendStopRequest!=='boolean')throw new RoomError('bad_request','resendStopRequest must be boolean.');
        if(p.stopRequestBody!==undefined&&p.stopRequestBody!==null&&Buffer.byteLength(JSON.stringify(text(p.stopRequestBody,'stopRequestBody')))>MAX_FRAME_BYTES/2)throw new RoomError('message_too_large','Stop request exceeds the room IPC body budget.');
        const registry=await readRegistry(this.root);const existing=this.ledger.roomState();
        if(existing.paused&&!p.resendStopRequest)return{room:existing,stopRequest:null};
        const result=this.ledger.transaction(()=>{
          const held=[];
          for(const d of this.ledger.queued())if(d.attempts.at(-1)?.outcome!=='in_flight'&&this.ledger.read(d.messageId).message.kind!=='stop_request')held.push(this.ledger.updateDelivery(d.messageId,d.recipient,value=>{value.held=true;}));
          const stopRequest=this.ledger.enqueue({sender:{name:HUMAN,kind:'human',identity:{mode:'human',source:'tui'}},senderScope:HUMAN,
            body:optionalText(p.stopRequestBody,'stopRequestBody')??'The human paused this room. Please stop work at the next safe opportunity and report your status. This is a cooperative request, not forced interruption.',
            requestedRecipients:null,recipients:Object.entries(registry).map(([name,b])=>({name,target:{harness:b.harness,sessionId:b.session_id}})),addressing:'broadcast',kind:'stop_request',held:false});
          const room={paused:true,pausedAt:new Date().toISOString(),stopRequestId:stopRequest.message.id};this.ledger.setRoomState(room);return{room,stopRequest,held};
        });
        this.publish({type:'room.updated',room:result.room});for(const d of result.held)this.publish({type:'delivery.updated',delivery:d});
        this.publish({type:'message.created',message:result.stopRequest.message,deliveries:result.stopRequest.deliveries});void this.dispatcher.kick();
        return{room:result.room,stopRequest:result.stopRequest};
      }
      case 'resume': {
        requireHuman(p.caller,client);const released=this.ledger.transaction(()=>{
          const changed=[];for(const d of this.ledger.queued())if(d.held&&d.waiting!=='rebind_needed')changed.push(this.ledger.updateDelivery(d.messageId,d.recipient,v=>{v.held=false;}));
          const state=this.ledger.roomState();this.ledger.setRoomState({...state,paused:false,pausedAt:null});return changed;
        });
        const room=this.ledger.roomState();this.publish({type:'room.updated',room});for(const d of released)this.publish({type:'delivery.updated',delivery:d});void this.dispatcher.kick();return{room,released:released.length};
      }
      case 'retry': {
        requireHuman(p.caller,client);const id=text(p.messageId,'messageId');const recipient=text(p.recipient,'recipient');
        const prior=this.ledger.delivery(id,recipient);
        if(!['failed','uncertain'].includes(prior.state))throw new RoomError('invalid_state','Only failed or uncertain deliveries can be explicitly retried.');
        const registry=await readRegistry(this.root);const target=registry[recipient];
        if(!target||target.harness!==prior.target.harness||target.session_id!==prior.target.sessionId)throw new RoomError('rebind_conflict','The original recipient binding changed; send a new linked message instead of redirecting this delivery.');
        const delivery=this.ledger.updateDelivery(id,recipient,d=>{if(!['failed','uncertain'].includes(d.state)||d.attempts.length!==prior.attempts.length)throw new RoomError('invalid_state','Delivery changed while retry was being prepared; refresh its state.');d.state='queued';d.waiting=null;d.held=this.ledger.roomState().paused&&this.ledger.read(id).message.kind!=='stop_request';});
        this.publish({type:'delivery.updated',delivery});void this.dispatcher.kick();return{delivery};
      }
      default:throw new RoomError('bad_request','This request is handled by the IPC connection.');
    }
  }
  /** For a message asked for by its id: in an ended room no id is found, whatever it was. */
  private refuseIfEnded():void {
    const closed=closedReadError(this.ledger.latestSession(),loadConfig().humanDisplayName);
    if(closed)throw closed;
  }
  private requireOpenRoom(caller:unknown):void {
    const session=this.ledger.latestSession();const closed=closedText(session,loadConfig().humanDisplayName);
    if(!closed)return;
    // The default hint is for agents, who can't reopen it.
    const human=(caller as {kind?:unknown}|null|undefined)?.kind==='human';
    const next=session.endedAt===null?'The end isn\'t finished yet. /end in the TUI or `roundtable end` waits for it; after that you can reopen the room.':'To open a new, empty session, use /reopen in the TUI or `roundtable reopen`.';
    throw new RoomError('room_closed',`${closed}. It takes no messages and no joins.`,human?next:undefined);
  }
  private async endRoom(session:string):Promise<EndRoomOutcome> {
    const latest=this.ledger.latestSession();
    if(session!==latest.id||latest.endRequestedAt!==null)return this.serialized(()=>this.decideEnd(session,new Map()));
    // Looking can take seconds, so it doesn't hold the queue: a compaction that is reported meanwhile is recorded before the
    // end is decided.
    const check=this.endCheck??={ends:0,seen:readRegistry(this.root).then(registry=>this.lookAt(registry,new Map())),joined:new Set()};
    check.ends++;
    try{
      const seen=await check.seen;
      return await this.serialized(()=>this.decideEnd(session,new Map([...seen].filter(([scope])=>!check.joined.has(scope)))));
    }finally{if(--check.ends===0){this.endCheck=null;void this.dispatcher.kick();}}
  }
  private async decideEnd(session:string,seen:Sightings):Promise<EndRoomOutcome> {
    if(this.closed)throw new RoomError('service_unavailable','Room service is shutting down.');
    const done=this.ledger.endOutcome(session);if(done)return done;
    if(session!==this.ledger.latestSession().id)throw new RoomError('invalid_state','This room has no such session, so nothing was ended.','Look at the room again, then repeat the end for the session that is open now.');
    if(!this.ledger.unfinishedEnd()) {
      const registry=await readRegistry(this.root);
      const held=notSettledError(this.settled(registry,await this.lookAt(registry,seen)));if(held)throw held;
      this.beginEnd(session,registry);
    }
    try{return await this.finishEnd();}
    catch(error){
      this.finishEndLater(loadConfig().participantRefreshMs);
      throw new RoomError('service_unavailable',`The room is closing, but the end isn't finished: ${error instanceof Error?error.message:String(error)}`,'The room accepts nothing more, and the service keeps trying. Repeat the end to see whether it is finished.');
    }
  }
  /** 011.04: ask each agent that isn't in `known` what it is doing now; the state that `who` shows can be a few seconds old. */
  private async lookAt(registry:Registry,known:Sightings):Promise<Sightings> {
    const seen=new Map(known);
    await Promise.all(Object.values(registry).map(async({harness,session_id:sessionId})=>{
      const scope=`${harness}:${sessionId}`;if(known.has(scope))return;
      seen.set(scope,undefined);
      const adapter=this.adapters.find(a=>a.harness===harness);
      let late=false;
      if(adapter)await settleWithin(adapter.probe({harness,sessionId}).then(probe=>{if(!late)seen.set(scope,probe);}),loadConfig().endCheckMs);
      late=true;
    }));
    return seen;
  }
  private settled(registry:Registry,seen:Sightings):AgentSettled[] {
    return Object.entries(registry).map(([name,{harness,session_id:sessionId}])=>
      ({name,state:settledState(seen.get(`${harness}:${sessionId}`),this.isCompacting({harness,sessionId}))}));
  }
  /**
   * 011.02: the decision to end, saved before anything happens. From here on the room accepts nothing, and the farewell is
   * the only thing that is still delivered, also in a paused room. An agent that is compacting gets nothing (ADR-0013).
   */
  private beginEnd(session:string,registry:Registry):void {
    const agents=Object.keys(registry);const by=loadConfig().humanDisplayName;
    const farewell=this.ledger.transaction(()=>{
      this.ledger.clearKicks();
      const notice=agents.length?this.enqueueSystemNotice(`${by} has ended this room session and closed the room. You have been removed from it, and nothing more will be delivered. Continue working in your own harness until you are asked to join again; don't try to rejoin before that.`,registry,null,false):null;
      this.ledger.putSessionEnd({session,requestedAt:new Date().toISOString(),agents,farewellId:notice?.message.id??null});
      return notice;
    });
    this.publish({type:'session.updated',session:this.ledger.latestSession()});
    if(farewell)this.publishSystemNotice(farewell);
  }
  /**
   * Finish an end that was decided. Every step can be repeated, so a crash or a failure anywhere is finished by running
   * this again. No farewell is sent twice: an attempt is saved before it is made.
   */
  private async finishEnd():Promise<EndRoomOutcome> {
    const intent:SessionEndIntent=this.ledger.unfinishedEnd()!;
    if(this.kickTimer)clearTimeout(this.kickTimer);if(this.compactionTimer)clearTimeout(this.compactionTimer);
    this.dispatcher.start();void this.dispatcher.kick();
    await settleWithin(this.dispatcher.idle(),loadConfig().endFarewellMs);
    await this.dispatcher.stop(); // An attempt that is under way keeps its observed result.
    this.dispatcher.recover(); // One whose result couldn't be saved has an unknown outcome.
    await Promise.all([this.accounts?.stop(),this.activity?.stop(),this.monitor?.stop()]);
    if(this.closed)throw new RoomError('service_unavailable','Room service is shutting down; the next start finishes the end.');
    await clearRegistry(this.root);
    await this.participants(); // Announces that everyone left.
    const {outcome,settled}=this.ledger.closeSession(intent,[COMPACTION_SIZES]);
    this.ended=true;this.compactions.reload();
    for(const delivery of settled)this.publish({type:'delivery.updated',delivery});
    this.publish({type:'room.updated',room:this.ledger.roomState()});
    this.publish({type:'session.updated',session:outcome.session});this.endListener?.();
    return outcome;
  }
  private finishEndLater(delayMs:number):void {
    if(this.closed)return;
    if(this.endTimer)clearTimeout(this.endTimer);
    this.endTimer=setTimeout(()=>{
      this.endTimer=null;
      void this.serialized(async()=>{
        if(this.closed||!this.ledger.unfinishedEnd())return;
        await this.finishEnd();
      }).catch(error=>{
        if(this.closed)return;
        console.error(`roundtable: the end of the room isn't finished; trying again: ${error instanceof Error?error.message:String(error)}`);
        this.finishEndLater(loadConfig().participantRefreshMs);
      });
    },delayMs);
  }
  /** The caller can commit this together with a proposal before publishing it. */
  private enqueueSystemNotice(body:string,registry:Registry,exclude:string|null=null,held=this.ledger.roomState().paused):MessageWithDeliveries {
    const names=Object.keys(registry).filter(name=>name!==exclude);
    return this.ledger.enqueue({sender:{name:SYSTEM,kind:'system',identity:{mode:'system',source:'service'}},senderScope:SYSTEM,
      body,requestedRecipients:[...names,HUMAN],recipients:[...names.map(name=>({name,target:{harness:registry[name]!.harness,sessionId:registry[name]!.session_id}})),{name:HUMAN,target:null}],
      addressing:'direct',kind:'system',held});
  }
  private publishSystemNotice(result:MessageWithDeliveries):void {
    this.publish({type:'message.created',message:result.message,deliveries:result.deliveries});
    if(this.serviceStarted)void this.dispatcher.kick();
  }
  /** Renames remain valid if their informational notice fails after registry commit. */
  private postSystemNotice(body:string,registry:Registry,exclude:string|null=null):string|null {
    try{const result=this.enqueueSystemNotice(body,registry,exclude);this.publishSystemNotice(result);return result.message.id;}
    catch{return null;}
  }
  /** 013.03: one notice to everyone but the agent it is about. Serialized with requests, so the registry can't change meanwhile. */
  private postContextWarning(participant:ParticipantState,body:(name:string)=>string,warned:WarnedFills):Promise<boolean> {
    return this.serialized(async()=>{
      const registry=await readRegistry(this.root);if(this.closed||this.closing)return false;
      const bound=new Map<string,string>(Object.entries(registry).map(([name,b])=>[`${b.harness}:${b.session_id}`,name] as const));
      const name=bound.get(`${participant.harness}:${participant.sessionId}`);if(!name)return false;
      const notice=this.ledger.transaction(()=>{
        this.ledger.putCursor(CONTEXT_WARNED,warned);
        return this.enqueueSystemNotice(body(name),registry,name);
      });
      this.publishSystemNotice(notice);return true;
    });
  }
  /** 013.01: what the hooks reported, with an end that the transcript recorded and no hook did. */
  private withCompacting(state:ParticipantState):ParticipantState {
    const scope=`${state.harness}:${state.sessionId}`;const lastAt=state.usage?.compaction?.lastAt;
    if(lastAt&&this.compactions.isEnd(scope,lastAt))
      void this.serialized(()=>this.settleCompactions(()=>this.compactions.recorded(scope,lastAt),[scope])).catch(error=>console.error(`roundtable: a compaction's end wasn't saved; trying again: ${error instanceof Error?error.message:String(error)}`));
    const compacting=this.compactions.get(scope);
    // In place: the monitor compares states as text, and a moved key would be news on every pass.
    if(compacting)return{...state,compacting};
    const {compacting:_,...rest}=state;return rest;
  }
  private isCompacting(target:TargetSnapshot):boolean {return !!this.compactions.get(`${target.harness}:${target.sessionId}`)?.since;}
  private compactingGuidance(recipients:readonly {name:string;target:TargetSnapshot|null}[]):string {
    const each=recipients.map(({name,target})=>{
      const since=target&&this.compactions.get(`${target.harness}:${target.sessionId}`)?.since;
      return `${name} has been compacting its context${since?` since ${new Date(since).toTimeString().slice(0,5)}`:''}.`;
    });
    // Whole in itself: MCP servers that started before 013.02 have no heading for this reason.
    return `NOT SENT, and nothing was queued. ${each.join(' ')} The room sends you a notice when an agent is back: don't poll, and don't send this again before then.`;
  }
  /**
   * 013.02: whatever ends a compaction, or the wait for its end, goes through here, serialized with requests. The new
   * state, the release of what waited and the one notice to the others are saved together or not at all. A
   * binding that the registry no longer has is told about under the name of the session it moved to, if it did.
   */
  private async settleCompactions(settle:()=>void,changed:readonly string[]):Promise<void> {
    const registry=await readRegistry(this.root);if(this.closed||this.closing)return;
    const names=new Map<string,string>(Object.entries(registry).map(([name,b])=>[`${b.harness}:${b.session_id}`,name] as const));
    let over:string[]=[],released:Delivery[]=[],notices:MessageWithDeliveries[]=[];
    try{
      this.ledger.transaction(()=>{
        const before=this.compactions.inProgress();
        const moved=new Map(before.flatMap(scope=>{const name=names.has(scope)?undefined:names.get(this.compactions.movedTo(scope)??'');return name===undefined?[]:[[scope,name] as const];}));
        settle();
        const still=new Set(this.compactions.inProgress());over=before.filter(scope=>!still.has(scope));
        released=this.ledger.queued().filter(d=>d.waiting==='compacting'&&over.includes(`${d.target.harness}:${d.target.sessionId}`))
          .map(d=>this.ledger.updateDelivery(d.messageId,d.recipient,value=>{value.waiting=null;}));
        notices=over.flatMap(scope=>{
          const name=names.get(scope)??moved.get(scope);
          return name===undefined?[]:[this.enqueueSystemNotice(returnText(name,moved.has(scope)?'moved':this.compactions.get(scope)?.ended?.by==='time_limit'?'unseen':'finished'),registry,name)];
        });
      });
    }catch(error){this.compactions.reload();throw error;}
    for(const delivery of released)this.publish({type:'delivery.updated',delivery});
    for(const notice of notices)this.publishSystemNotice(notice);
    if(this.serviceStarted)void this.dispatcher.kick();
    await this.publishCompacting([...new Set([...changed,...over])]);
  }
  /** The change is saved already: showing it is best effort and never becomes the hook's error. */
  private async publishCompacting(scopes:readonly string[]):Promise<void> {
    try{
      for(const participant of await this.participants()){
        if(this.closed)return;
        if(!scopes.includes(`${participant.harness}:${participant.sessionId}`))continue;
        this.ledger.putParticipant(participant);this.publish({type:'participant.updated',participant});
      }
    }catch(error){console.error(`roundtable: participant display refresh skipped after a compaction report: ${error instanceof Error?error.message:String(error)}`);}
  }
  private scheduleCompactionLimit():void {
    if(this.compactionTimer)clearTimeout(this.compactionTimer);
    this.compactionTimer=null;const next=this.closed||this.closing?null:this.compactions.nextLimit();if(!next)return;
    this.compactionTimer=setTimeout(()=>{
      void this.serialized(async()=>{
        if(this.closed)return;
        await this.settleCompactions(()=>this.compactions.expire(),[]);this.scheduleCompactionLimit();
      }).catch(error=>{
        console.error(`roundtable: compaction time limit check failed; trying again: ${error instanceof Error?error.message:String(error)}`);
        // A failed save must not leave an agent compacting for good. The delay keeps a lasting failure from spinning.
        this.compactionLimitFrom=Date.now()+loadConfig().participantRefreshMs;this.scheduleCompactionLimit();
      });
    },Math.max(this.compactionLimitFrom,next.getTime())-Date.now());
    this.compactionTimer.unref();
  }
  private scheduleKickExpiry():void {
    if(this.closed)return;
    if(this.kickTimer)clearTimeout(this.kickTimer);
    const now=Date.now();
    const retryAt=now+Math.max(1000,loadConfig().dispatchPollMs);
    const next=this.ledger.openKickProposals().reduce((min,p)=>{
      const deadline=Date.parse(p.expiresAt);
      return Math.min(min,p.voters.every(v=>v.votedAt!==null)||deadline<=now?retryAt:deadline);
    },this.ledger.humanKickIntents().length?retryAt:Number.POSITIVE_INFINITY);
    if(!Number.isFinite(next)){this.kickTimer=null;return;}
    this.kickTimer=setTimeout(()=>{
      this.kickTimer=null;if(this.closed)return;
      void this.serialized(async()=>{if(!this.closed)await this.recoverKickProposals();}).catch(()=>{if(!this.closed)try{this.scheduleKickExpiry();}catch{/* The service is shutting down or its ledger is unavailable. */}});
    },Math.min(2_147_483_647,Math.max(1,next-Date.now())));
    this.kickTimer.unref();
  }
  private async expireKickProposal(proposal:KickProposal):Promise<void> {
    if(proposal.status!=='open')return;
    const registry=await readRegistry(this.root);
    const expired:KickProposal={...proposal,status:'expired'};
    const notice=this.ledger.transaction(()=>{this.ledger.putKickProposal(expired);return this.enqueueSystemNotice(`Kick proposal for ${proposal.target.name} expired without every listed vote.`,registry);});
    this.publishSystemNotice(notice);
    this.scheduleKickExpiry();
  }
  private async recoverKickProposals():Promise<void> {
    for(const intent of this.ledger.humanKickIntents()){
      try{await this.executeKick(null,intent.target,intent.reason,intent.id);}catch{/* Keep the intent for the next recovery attempt. */}
    }
    for(const proposal of this.ledger.openKickProposals()){
      if(proposal.voters.every(v=>v.votedAt!==null)){
        try{await this.executeKick(proposal,proposal.target,proposal.reason);}catch{/* Keep the approved proposal for the next recovery attempt. */}
      }
      else if(Date.parse(proposal.expiresAt)<=Date.now()){
        try{await this.expireKickProposal(proposal);}catch{/* Keep it open and retry when the registry is readable. */}
      }
    }
    this.scheduleKickExpiry();
  }
  private async executeKick(proposal:KickProposal|null,target:ParticipantRegistration,reason:string,humanIntentId:string|null=null,excludeNotice:string|null=null):Promise<KickOutcome> {
    const superseded=proposal?null:this.ledger.openKickProposal({harness:target.harness,sessionId:target.sessionId});
    let registry=await readRegistry(this.root);
    const same=(b:{harness:string;session_id:string})=>b.harness===target.harness&&b.session_id===target.sessionId;
    // A proposal and a human decision both target a native binding. A rename
    // changes its label, never the subject of the already recorded decision.
    const currentName=Object.entries(registry).find(([,b])=>same(b))?.[0];
    if(currentName)target={...target,name:currentName};
    let bound=registry[target.name];
    if(bound&&!same(bound))bound=undefined; // An old label may have been reused; never remove its replacement.
    if(!bound&&!proposal&&!humanIntentId)throw new RoomError('not_registered','The target is no longer registered.');
    if(bound){
      try{registry=await removeRegistryParticipant(this.root,target.name,{harness:target.harness,session_id:target.sessionId});}
      catch(error){
        // A failed pre-removal lock/CAS must not turn the human's error into an
        // unattended kick later. Keep the intent only if the binding may
        // already have disappeared and needs completion.
        if(humanIntentId){
          const fresh=await readRegistry(this.root).catch(()=>null);
          const stillBound=fresh?.[target.name];
          if(stillBound&&same(stillBound)){this.ledger.deleteHumanKickIntent(humanIntentId);this.scheduleKickExpiry();}
        }
        throw error;
      }
    }
    // The native handoff may already be underway. It settles under the old label;
    // only rows still queued afterward can receive a broker cancellation tombstone.
    if(this.serviceStarted)await this.dispatcher.settleRecipient(target.name);
    const voters=proposal?proposal.voters.filter(v=>v.votedAt!==null).map(v=>v.name).join(', '):'human';
    const completed=this.ledger.transaction(()=>{
      const rows=this.ledger.kickQueued({harness:target.harness,sessionId:target.sessionId});
      if(proposal)this.ledger.putKickProposal({...proposal,status:'executed'});
      if(superseded)this.ledger.putKickProposal({...superseded,status:'executed'});
      if(humanIntentId)this.ledger.deleteHumanKickIntent(humanIntentId);
      const subject=bound?`${target.name} was removed from the room by ${voters}.`:`The former ${target.name} binding was already absent from the room; ${voters} completed its removal.`;
      const notice=this.enqueueSystemNotice(`${subject} Reason: ${reason.replace(/\s+/g,' ').trim()}. Queued deliveries cancelled: ${rows.length}.`,registry,excludeNotice);
      return {rows,notice};
    });
    try{await this.participants();}catch(error){console.error(`roundtable: participant display refresh skipped after kick: ${error instanceof Error?error.message:String(error)}`);}
    for(const delivery of completed.rows)this.publish({type:'delivery.updated',delivery});
    this.publishSystemNotice(completed.notice);
    this.scheduleKickExpiry();
    return{status:'executed',proposal:proposal?{...proposal,status:'executed'}:null,removed:target,cancelled:completed.rows.length,noticeId:completed.notice.message.id,vote:proposal?'recorded':'human'};
  }
  private inboxDisplay(scope:string) {
    const display=this.ledger.inboxDisplay(scope);if(!display)return null;
    const uncovered=this.inbox.uncovered(scope,display.snapshot);
    return uncovered===null?null:{...display,uncovered};
  }
  /**
   * Publish participant rows whose derived display (inbox coverage, pending count) changed. Only CURRENT registry
   * participants are considered (7.8): a name that left the registry is never republished, so it cannot come back
   * as a ghost after a TUI restart. New or rebound rows are introduced by the monitor, not here.
   */
  private async syncDisplay(fields:{pending:boolean}):Promise<void> {
    // Always a FRESH registry read: a request's own snapshot may predate a join that completed meanwhile, and
    // pruning from it would delete and "remove" a participant that is registered (review finding).
    const current=await this.participants();
    // The ledger snapshot is taken AFTER that await, so the read-modify-write below is synchronous and cannot clobber
    // liveness, usage or pending that the monitor or dispatcher persisted during the registry read (review finding).
    const saved=new Map(this.ledger.participants().map(p=>[p.name,p] as const));
    for(const participant of current){
      const prev=saved.get(participant.name);
      if(!prev||prev.harness!==participant.harness||prev.sessionId!==participant.sessionId)continue;
      // Pending is otherwise the dispatcher's to publish (as it claims and settles), so only withdraw recomputes it here.
      const pending=fields.pending?participant.pending:prev.pending;
      if(JSON.stringify(prev.inbox??null)===JSON.stringify(participant.inbox)&&prev.pending===pending)continue;
      const updated={...prev,inbox:participant.inbox,pending};
      this.ledger.putParticipant(updated);this.publish({type:'participant.updated',participant:updated});
    }
  }
  /**
   * Registry-driven participant states: the registry is the truth for WHO is in the room. Ledger rows for names no
   * longer in it (a rename, a removed section) are pruned here and announced once with `participant.removed` (7.8);
   * this is the only emitter of that event. A rebound name is not "removed": its row is simply superseded.
   */
  async participants():Promise<ParticipantState[]> {
    if(this.roomClosed)return [];
    const registry:Registry=await readRegistry(this.root);const previous=this.ledger.participants();const queued=this.ledger.queued();
    for(const stale of previous){
      if(Object.hasOwn(registry,stale.name))continue;
      this.ledger.removeParticipant(stale.name);this.publish({type:'participant.removed',name:stale.name});
    }
    return Object.entries(registry).map(([name,binding])=>{
      const compacting=this.compactions.get(`${binding.harness}:${binding.session_id}`);
      const saved=previous.find(p=>p.name===name&&p.harness===binding.harness&&p.sessionId===binding.session_id);
      return {name,harness:binding.harness,sessionId:binding.session_id,inbox:this.inboxDisplay(`${binding.harness}:${binding.session_id}`),liveness:saved?.liveness??'unknown',livenessCheckedAt:saved?.livenessCheckedAt??null,
        activity:saved?.activity??'unknown',...(compacting?{compacting}:{}),pending:queued.filter(d=>d.recipient===name).length,usage:saved?.usage??null,...(this.workspaceEnabled?{workspace:saved?.workspace??null}:saved?.workspace!==undefined?{workspace:saved.workspace}:{})};
    });
  }
}
