import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { RoomClient } from '../ipc/client.js';
import { resolveRoomRoot } from '../core/registry/root.js';
import { readRoomLocation } from '../core/registry/location.js';
import { roomLocationLines } from '../presentation/location.js';
import { readRegistry, migrateLegacyRegistry } from '../core/registry/registry.js';
import { loadConfig } from '../core/config.js';
import { defaultRegistryDeps, resolveClaudeConfigDir } from '../adapters/claude/registry.js';
import { resolveCodexExecutable } from '../adapters/codex/adapter.js';
import { windowsProcessInfo } from '../mcp/identity.js';
import { cliCaller } from './identity.js';
import { RoomError, toErrorInfo } from '../contracts/errors.js';
import { MAX_FRAME_BYTES, type Caller } from '../contracts/ipc.js';
import type { Harness } from '../contracts/domain.js';
import { sanitize } from '../tui/format.js';
import {formatResult} from './format.js';
import {guardedSendText, inboxPageText, withdrawText} from '../presentation/crossing.js';
import {kickText, renameNoop, renameText} from '../presentation/lifecycle.js';
import {closedReadError, closedText, endError, endPreviewText, endedText, notSettledError, sessionsText} from '../presentation/session.js';

/** What a join from each harness's shell hands the service (exhaustive; agy only: ADR-0023). */
const JOIN_HANDOFF:Record<Harness,(env:NodeJS.ProcessEnv)=>unknown>={
  claude:()=>undefined,
  codex:()=>undefined,
  agy:env=>({address:env.ANTIGRAVITY_LS_ADDRESS,token:env.ANTIGRAVITY_CSRF_TOKEN,version:env.ANTIGRAVITY_LS_VERSION}),
};
export const COMMANDS = ['send','reply','read','inbox','withdraw','rename','kick','who','where','join','doctor','pause','resume','retry','shutdown','end','reopen','sessions','migrate'];
export const COMMAND_HELP = `roundtable send [--as NAME] [--to NAME,NAME|all|human] [--reply-to ID|#N]
          [--snapshot TOKEN] [--urgent --reason TEXT] [--revises ATTEMPT]
          [--client-message-id KEY] [--file PATH | --stdin | TEXT...]
roundtable reply ID|#N [--as NAME] [--snapshot TOKEN] [--urgent --reason TEXT] [--revises ATTEMPT]
          [--file PATH | --stdin | TEXT...]
roundtable read [ID|#N] [--after N] [--limit N] [--session N]
roundtable sessions
roundtable inbox [--as NAME] [--snapshot TOKEN] [--cursor CURSOR] [--limit N] | --baseline REASON
roundtable withdraw ID|#N [--as NAME] [--recipients NAME,NAME]
roundtable rename NEW [--as NAME]            (an agent renames itself)   |  roundtable rename OLD NEW   (the human renames anyone)
roundtable kick NAME [--reason TEXT] [--as NAME]   (an agent's call is its vote; the human's call removes at once;
                                              --reason is required to open a proposal or for the human's kick,
                                              optional when agreeing to an open proposal)
roundtable who
roundtable where [--json]   Show room paths and project worktrees without starting a service
roundtable join --as NAME [--rebind]
roundtable doctor
roundtable pause [--resend-stop] | resume | shutdown
roundtable retry ID|#N RECIPIENT [--confirm-uncertain]
roundtable end [--yes] | reopen
roundtable migrate

All commands accept --json. Exit: 0 success, 2 input/identity error, 3 unavailable/uncertain service,
4 agent send not sent (nothing queued): by the crossing guard, and the output shows what to read first, or because
every agent it is for is compacting its context, and a room notice says when one is back; or a withdraw that
cancelled nothing.
Agent sends need --snapshot from roundtable inbox or the delivery being answered. A delivery's own token covers
that delivery and what the agent had already reviewed: inbox pages returned to it, skips it asked for, and tokens of
ordinary sends that went through. So the guard stops a reply with it only over a message that is new or was never
reviewed. --urgent (with --reason)
skips that check and goes ahead of ordinary messages still waiting in the room (never ones a session already
has); it is audited, and it still waits for an agent that is compacting. The human is never guarded.
withdraw cancels only deliveries not yet handed to a recipient's session; after that it is too late.
Ordinary messages are held briefly first (0.5s by default, TUI /settings), and a quick run of messages from one
sender to one recipient arrives as a single delivery.
Ordinary human sends broadcast; agents must choose --to. --as fallback is labelled declared.
Use --file or --stdin to avoid shell quoting. -- ends option parsing.
Pause holds future delivery and sends a stop request; it cannot interrupt a busy turn.
Retry, pause, resume, shutdown, end, reopen and legacy registry migration are human-only.
end shows what it would do, and refuses while an agent is working or compacting; with --yes it removes every agent, cancels undelivered messages and closes the room until
reopen. No message is deleted: sessions lists each stretch of work, and read --session N shows one. shutdown only stops
the service: the room stays open.
Reusing --client-message-id safely reconciles a lost send response. No automatic resend.
reply and send --reply-to default to the original sender when --to is omitted.`;

type Link = Pick<RoomClient, 'request' | 'close'>;
export interface CommandDeps {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  out?: (text: string) => void;
  err?: (text: string) => void;
  stdin?: () => Promise<string>;
  identify?: (name: string | null) => Promise<Caller>;
  connect?: (root: string, autoStart: boolean) => Promise<Link>;
}
const flags: Record<string, string[]> = {
  send:['as','to','reply-to','client-message-id','file','stdin','snapshot','urgent','reason','revises'],
  reply:['as','to','client-message-id','file','stdin','snapshot','urgent','reason','revises'],
  read:['after','limit','session'], sessions:[], end:['yes'], reopen:[], inbox:['as','snapshot','cursor','limit','baseline'], withdraw:['as','recipients'], rename:['as'], kick:['as','reason'], who:[],
  where:[], join:['as','rebind'], doctor:[], pause:['resend-stop'], resume:[], retry:['confirm-uncertain'], shutdown:[], migrate:[],
};
const booleans = new Set(['json','stdin','rebind','resend-stop','confirm-uncertain','urgent','yes']);
function parse(argv: string[], command: string) {
  const options: Record<string,string|true> = {}; const positional: string[] = []; let ended = false;
  for (let i=0;i<argv.length;i++) {
    const arg=argv[i]!;
    if (!ended && arg==='--') { ended=true; continue; }
    if (!ended && arg.startsWith('--')) {
      const key=arg.slice(2);
      if (key!=='json'&&!flags[command]?.includes(key)) throw new RoomError('bad_request', `Unknown option ${arg}.`);
      if (key in options) throw new RoomError('bad_request', `Repeated option ${arg}.`);
      if (booleans.has(key)) options[key]=true;
      else { const value=argv[++i]; if(value===undefined||value.startsWith('--')) throw new RoomError('bad_request', `Missing value for ${arg}.`); options[key]=value; }
    } else positional.push(arg);
  }
  return { options, positional };
}
function integer(value: string | true | undefined, label: string): number | undefined {
  if(value===undefined)return undefined;
  if(typeof value!=='string'||!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value)))throw new RoomError('bad_request', `${label} must be a nonnegative integer.`);
  return Number(value);
}
async function ref(link: Link, value: string, session?: number): Promise<string> {
  if(!/^#?\d+$/.test(value))return value;
  const seq=Number(value.replace(/^#/,''));
  if(!Number.isSafeInteger(seq)||seq<1)throw new RoomError('bad_request','Message numbers start at 1.');
  const result=await link.request('read',{afterSeq:seq-1,limit:1,...(session===undefined?{}:{session})});
  const item=result.items.find(x=>x.message.seq===seq);
  if(!item)throw (session===undefined?closedReadError((await link.request('who',{})).session,loadConfig().humanDisplayName):null)??new RoomError('not_found',`No message #${seq}.`);
  return item.message.id;
}
async function readStdin(): Promise<string> {
  if(process.stdin.isTTY)throw new RoomError('bad_request','Pipe text into --stdin or pass --file.');
  process.stdin.setEncoding('utf8');
  let value=''; for await(const chunk of process.stdin){value+=chunk.toString();if(Buffer.byteLength(value)>MAX_FRAME_BYTES/2)throw new RoomError('message_too_large','Input exceeds the room message budget.');} return value;
}

export async function runCommand(command: string, argv: string[], deps: CommandDeps = {}): Promise<number> {
  const out=deps.out??console.log, err=deps.err??console.error;
  if(argv.length===1&&(argv[0]==='--help'||argv[0]==='-h')){out(COMMAND_HELP);return 0;}
  let link: Link | undefined; let json=false;
  try {
    const {options:o,positional:p}=parse(argv,command); json=!!o.json;
    const text=(key:string)=>typeof o[key]==='string'?o[key] as string:undefined;
    if(command!=='send'&&command!=='reply'&&p.length>(command==='retry'||command==='rename'?2:command==='read'||command==='withdraw'||command==='kick'?1:0))throw new RoomError('bad_request','Unexpected positional arguments.');
    const cwd=deps.cwd??process.cwd(), config=loadConfig(deps.env??process.env);
    const root=await resolveRoomRoot(cwd,config.roomRoot??undefined).catch((error: unknown) => {
      if (command !== 'where' || error instanceof RoomError) throw error;
      const reason = config.roomRoot !== null ? 'ROUNDTABLE_ROOT could not be resolved.'
        : (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'Git or the project directory could not be found.'
        : 'Git could not identify a repository in the working directory.';
      throw new RoomError('bad_request', `No room here. ${reason}`, 'Run in a project folder or set ROUNDTABLE_ROOT to an existing directory.');
    });
    if (command === 'where') {
      const location = await readRoomLocation(root, cwd, config);
      out(json ? JSON.stringify(location) : roomLocationLines(location).join('\n'));
      return 0;
    }
    const identify=deps.identify??(name=>cliCaller(name,{
      env:deps.env??process.env,ownParentPid:process.ppid,processInfo:windowsProcessInfo(config.claudeProcStartTimeoutMs),
      claudeRegistry:defaultRegistryDeps(resolveClaudeConfigDir(config.claudeConfigDir,deps.env??process.env),config.claudeProcStartTimeoutMs),
    },message=>err(sanitize(message))));
    const connect=deps.connect??((root,autoStart)=>RoomClient.connect(root,{client:'cli',autoStart}));
    const print=(value:unknown)=>out(json?JSON.stringify(value):formatResult(command,value));
    if(command==='migrate') {
      if((await identify(null)).kind!=='human')throw new RoomError('identity_mismatch','Only the human may migrate the registry.');
      print({registry:await migrateLegacyRegistry(root)});return 0;
    }
    if(command==='doctor') {
      const checks:Record<string,unknown>={root,registry:null,codexExecutable:resolveCodexExecutable(config.codexExecutable,root,deps.env??process.env),service:null};
      let healthy=true;
      try{
        const registry=await readRegistry(root);checks.registry=registry;
        if(Object.values(registry).some(p=>p.harness==='codex')&&!checks.codexExecutable){
          healthy=false;checks.codexError={code:'service_unavailable',message:'Registered Codex participants cannot receive messages: native executable missing.',hint:'Install Codex on PATH or set ROUNDTABLE_CODEX_EXECUTABLE to the native codex.exe (not a shell wrapper).'};
        }
      }catch(e){const info=toErrorInfo(e);checks.registry={...info,hint:info.code==='invalid_state'?'From a human terminal, run roundtable migrate for the known legacy schema; preserve and repair unknown schemas manually.':info.hint};healthy=false;}
      try{link=await connect(root,false);checks.service=await link.request('who',{});}catch(e){checks.service={...toErrorInfo(e),hint:'Run roundtable who or roundtable tui to auto-start the service. If that fails, inspect .roundtable/service.lock and the reported configuration error; do not delete a live owner lock.'};healthy=false;}
      print(checks);return healthy?0:3;
    }
    link=await connect(root,true);
    if(command==='read'){
      const session=integer(o.session,'session');
      const page=await link.request('read',{...(p[0]?{messageId:await ref(link,p[0],session)}:{}),afterSeq:integer(o.after,'after'),limit:integer(o.limit,'limit'),includeDeliveries:true,...(session===undefined?{}:{session})});
      if(!json&&!page.items.length&&session===undefined){
        // An ended room has no messages of its own any more: say where they are instead of "No messages".
        const last=(await link.request('who',{})).session;
        if(last&&last.endedAt!==null){out(sanitize(`${closedText(last,config.humanDisplayName)}. Its messages are kept: roundtable read --session ${last.seq}`));return 0;}
      }
      print(page);return 0;
    }
    if(command==='sessions'){const list=await link.request('sessions',{});out(json?JSON.stringify(list):sessionsText(list.sessions));return 0;}
    if(command==='who'){print(await link.request('who',{}));return 0;}
    const caller=await identify(text('as')??null);
    if(command==='send'||command==='reply') {
      const replyRef=command==='reply'?p.shift():text('reply-to');
      if(command==='reply'&&!replyRef)throw new RoomError('bad_request','reply requires a message ID or #number.');
      const sourceCount=Number(!!o.file)+Number(!!o.stdin)+Number(p.length>0);
      if(sourceCount!==1)throw new RoomError('bad_request','Provide exactly one message source: text, --file or --stdin.');
      const body=o.file?await readFile(text('file')!,'utf8'):o.stdin?await(deps.stdin??readStdin)():p.join(' ');
      const replyTo=replyRef?await ref(link,replyRef):null;
      let to=text('to')?.split(/[,\s]+/).map(x=>x.replace(/^@/,'').toLowerCase()).filter(Boolean)??null;
      if(to===null&&replyTo){const original=(await link.request('read',{messageId:replyTo})).items[0];if(!original)throw new RoomError('not_found','The message being replied to no longer exists.');to=[original.message.from.name];}
      const reason=text('reason')?.trim()??'';
      const guardFlags=o.snapshot!==undefined||!!o.urgent||o.reason!==undefined||o.revises!==undefined;
      if(caller.kind==='human'&&guardFlags)throw new RoomError('bad_request','--snapshot, --urgent, --reason and --revises are for agent sends; the human is never guarded.');
      if(caller.kind==='agent'&&o.urgent&&!reason)throw new RoomError('bad_request','An urgent send needs --reason.','Say why it cannot wait, or drop --urgent and send with --snapshot.');
      if(caller.kind==='agent'&&!o.urgent&&o.reason!==undefined)throw new RoomError('bad_request','--reason is only used with --urgent.');
      if(reason.length>config.urgentReasonMaxChars)throw new RoomError('bad_request',`An urgent reason can be at most ${config.urgentReasonMaxChars} characters.`,'Keep the reason short; put the details in the message.');
      const clientMessageId=text('client-message-id')??randomUUID();
      // Printed before dispatch so a lost response still leaves a usable idempotency key.
      err(sanitize(`client_message_id=${clientMessageId}`));
      if(caller.kind==='human'){print(await link.request('send',{caller,to,body,replyTo,clientMessageId}));return 0;}
      const outcome=await link.request('guarded_send',{caller,to,body,replyTo,clientMessageId,
        ...(text('snapshot')!==undefined?{snapshot:text('snapshot')!}:{}),...(o.urgent?{urgent:{reason}}:{}),...(text('revises')!==undefined?{revisesAttemptId:text('revises')!}:{})});
      if(json)out(JSON.stringify(outcome));
      else if(outcome.status==='not_sent')out(sanitize(guardedSendText(outcome,'cli')));
      else{const extra=guardedSendText(outcome,'cli');out(formatResult('send',outcome.result)+(extra?'\n'+sanitize(extra):''));}
      // 4: not sent, with nothing queued (the crossing guard, or only compacting recipients), distinct from input (2) and service (3) errors.
      return outcome.status==='sent'?0:4;
    }
    if(command==='inbox'){
      if(caller.kind!=='agent')throw new RoomError('identity_mismatch','inbox reviews an agent\'s messages; no agent context was detected.','Run it from the agent\'s session, or pass --as NAME.');
      const baseline=text('baseline')?.trim();
      if(o.baseline!==undefined&&!baseline)throw new RoomError('bad_request','--baseline needs a reason.');
      if(baseline&&(o.snapshot!==undefined||o.cursor!==undefined))throw new RoomError('bad_request','--baseline cannot be combined with --snapshot or --cursor.');
      const page=await link.request('inbox',{caller,...(baseline?{baseline:{reason:baseline}}:{}),...(text('snapshot')!==undefined?{snapshot:text('snapshot')!}:{}),...(text('cursor')!==undefined?{cursor:text('cursor')!}:{}),...(o.limit!==undefined?{limit:integer(o.limit,'limit')!}:{})});
      out(json?JSON.stringify(page):sanitize(inboxPageText(page,'cli')));return 0;
    }
    if(command==='withdraw'){
      if(p.length!==1)throw new RoomError('bad_request','withdraw requires a message ID or #number.');
      const messageId=await ref(link,p[0]!);const seq=/^#?(\d+)$/.exec(p[0]!);
      const recipients=text('recipients')?.split(/[,\s]+/).map(x=>x.replace(/^@/,'').toLowerCase()).filter(Boolean);
      if(recipients&&recipients.length===0)throw new RoomError('bad_request','--recipients names nobody.');
      // "all" (like omitting it) means every ORIGINAL recipient, which is the service default.
      const selected=!!recipients&&!recipients.includes('all');
      const outcome=await link.request('withdraw',{caller,messageId,...(selected?{recipients}:{})});
      out(json?JSON.stringify(outcome):sanitize(withdrawText(outcome,seq?Number(seq[1]):undefined,selected)));
      // 4 when this call cancelled nothing (too late, in flight, or already withdrawn), as with a refused send.
      return outcome.recipients.some(r=>r.disposition==='withdrawn')?0:4;
    }
    if(command==='rename'){
      // Agents: `rename NEW` (their own binding). The human: `rename OLD NEW`.
      const names=p.map(n=>n.replace(/^@/,'').toLowerCase());
      if(caller.kind==='human'){
        if(names.length!==2)throw new RoomError('bad_request','As the human, name the agent and its new name: roundtable rename OLD NEW.');
        const outcome=await link.request('rename',{caller,oldName:names[0]!,newName:names[1]!});
        out(json?JSON.stringify(outcome):sanitize(renameText(outcome,false)));return renameNoop(outcome)?4:0;
      }
      if(names.length!==1)throw new RoomError('bad_request','Give your new name: roundtable rename NEW (agents rename only themselves).');
      const outcome=await link.request('rename',{caller,newName:names[0]!});
      // 4 when nothing changed (already that name), as with a refused send.
      out(json?JSON.stringify(outcome):sanitize(renameText(outcome,true)));return renameNoop(outcome)?4:0;
    }
    if(command==='kick'){
      if(p.length!==1)throw new RoomError('bad_request','kick requires the agent name: roundtable kick NAME [--reason TEXT].');
      const reason=text('reason')?.trim();
      const outcome=await link.request('kick',{caller,name:p[0]!.replace(/^@/,'').toLowerCase(),...(reason?{reason}:{})});
      out(json?JSON.stringify(outcome):sanitize(kickText(outcome,'cli')));
      // 4 when this call changed nothing (not a voter, the target, or a repeated vote), as with a refused send.
      return outcome.status==='executed'||outcome.vote==='recorded'?0:4;
    }
    if(command==='join') {
      const name=text('as');if(!name)throw new RoomError('bad_request','join requires --as NAME.');
      if(caller.kind!=='agent'||!caller.native)throw new RoomError('identity_unresolved','Joining requires detected native identity. Follow the documented manual session.toml fallback if detection is unavailable.');
      let expectedPrevious;
      if(o.rebind){const current=(await link.request('who',{})).participants.find(x=>x.name===name);
        if(current&&current.sessionId!==caller.native.sessionId){
          if(current.harness!==caller.native.harness||current.liveness==='online')throw new RoomError('rebind_conflict','Cannot take over a live or different-harness participant.');
          expectedPrevious={harness:current.harness,sessionId:current.sessionId};
        }
      }
      // agy delivers only through the agent's own language server, whose address and scoped token exist only in its
      // shell (ADR-0023): hand them over here. The service holds them in memory only.
      const handoff=JOIN_HANDOFF[caller.native.harness](deps.env??process.env);
      print(await link.request('join',{name,native:caller.native,expectedPrevious,...(handoff?{handoff}:{})}));return 0;
    }
    if(caller.kind!=='human')throw new RoomError('identity_mismatch',`${command} is human-only; agent context detected.`);
    if(command==='retry'){
      if(p.length!==2)throw new RoomError('bad_request','retry requires a message ID and recipient.');
      const messageId=await ref(link,p[0]!);const recipient=p[1]!;
      const delivery=(await link.request('deliveries',{messageId})).deliveries.find(x=>x.recipient===recipient);
      if(delivery?.state==='uncertain'&&!o['confirm-uncertain'])throw new RoomError('invalid_state','This may duplicate delivery. Reconcile first, then repeat with --confirm-uncertain.');
      print(await link.request('retry',{caller,messageId,recipient}));return 0;
    }
    if(command==='end'){
      const who=await link.request('who',{});const session=who.session;
      if(!session)throw new RoomError('unsupported_version','The running room service is older than this command.','Run roundtable shutdown, then repeat the command: it starts the new version.');
      if(!o.yes&&session.endRequestedAt===null){
        const check=await link.request('end_check',{caller});const held=notSettledError(check.agents);if(held)throw held;
        if(json)out(JSON.stringify({preview:true,...check}));
        else out(sanitize(`Nothing has changed yet. Ending this room:\n${endPreviewText(check)}\nThe room stays closed until you reopen it. No message is deleted.\nTo end it, run: roundtable end --yes`));
        return 0;
      }
      const ask=(to:Link)=>to.request('end_room',{caller,session:session.id}).catch(error=>{throw endError(error,'`roundtable end`');});
      const outcome=await ask(link).catch(async error=>{
        // Another end was under way: its service answered `who` when that was done, and then stopped. The next one has the outcome.
        if(session.endedAt===null||!(error instanceof RoomError)||error.code!=='service_unavailable')throw error;
        const next=await connect(root,true);
        try{return await ask(next);}finally{next.close();}
      });
      out(json?JSON.stringify(outcome):sanitize(endedText(outcome,config.humanDisplayName)));return 0;
    }
    if(command==='reopen'){
      const outcome=await link.request('reopen_room',{caller});
      out(json?JSON.stringify(outcome):outcome.opened?`The room is open again, and empty (session ${outcome.session.seq}). Ask each agent to join.`:'The room is open already; nothing changed.');return 0;
    }
    if(command==='pause'){print(await link.request('pause',{caller,resendStopRequest:!!o['resend-stop']}));return 0;}
    if(command==='resume'||command==='shutdown'){print(await link.request(command,{caller}));return 0;}
    throw new RoomError('bad_request',`Unknown command ${command}.`);
  } catch(e) {
    const info=toErrorInfo(e);err(json?JSON.stringify({error:info}):sanitize(`${info.code}: ${info.message}\n${info.hint??''}`));
    return ['service_unavailable','unsupported_version','internal'].includes(info.code)?3:2;
  } finally {link?.close();}
}
