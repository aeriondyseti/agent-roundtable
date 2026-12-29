import { createHash, randomBytes } from 'node:crypto';
import type { InboxReviewPage, InboxReviewItem, InboxRequest } from '../../contracts/crossing.js';
import { RoomError } from '../../contracts/errors.js';
import type { Ledger } from './ledger.js';
import { loadConfig } from '../config.js';

interface Snapshot {
  version: 1;
  covered: string[];
  exempted: string[];
  parts: Record<string, {next:number;chunkBytes:number;digest:string}>;
}
interface Cursor { snapshot: string }
interface StoredSnapshot extends Omit<Snapshot,'version'> { version:2; parent:string|null }
type ReviewOptions = Pick<InboxRequest,'snapshot'|'cursor'|'limit'|'baseline'>;
const id=()=>randomBytes(24).toString('base64url');
const bytes=(v:unknown)=>Buffer.byteLength(JSON.stringify(v),'utf8');

/** In schema 3 an empty refusal page could store an unchanged delivery token as the display
 * snapshot. Only page deltas, partial returns and explicit exemptions prove prior review.
 * Keep the original chain untouched for clients that can still present it. */
export function legacyReview(ledger: Ledger, scope: string, token: string): string {
  const visited = new Set<string>();
  const covered = new Set<string>();
  let parts: Snapshot['parts'] | undefined;
  for (let key = token; ; ) {
    const node = ledger.crossing<StoredSnapshot | Snapshot>(key, scope, 'snapshot');
    if (!node || visited.has(key) || (node.version !== 1 && node.version !== 2))
      throw new RoomError('invalid_state', 'Invalid saved inbox snapshot during upgrade.');
    visited.add(key);
    parts ??= node.parts;
    if (node.version === 1 || node.parent === null) {
      if (!node.covered.length || Object.keys(node.parts).length) return token;
      const seed = id();
      const snapshot: StoredSnapshot = { version: 2, parent: null, covered: [...covered], exempted: node.exempted, parts };
      ledger.putCrossing(seed, scope, 'snapshot', snapshot);
      return seed;
    }
    for (const message of node.covered) covered.add(message);
    key = node.parent;
  }
}

/** Service-owned coverage evidence, independent of transcript observation. All
 * operations are synchronous so eligibility and send commit share a transaction.
 */
export class InboxStore {
  private cache=new Map<string,Snapshot>();
  constructor(private ledger:Ledger, private pageBytes=loadConfig().inboxPageBytes, private partBytes=loadConfig().inboxPartBytes) {
    if(pageBytes<8192||partBytes<4||partBytes>pageBytes/8)throw new Error('Invalid inbox byte budgets');
  }
  snapshot(scope:string,token?:string):Snapshot|null {
    if(!token||token.length>40)return null;
    const key=`${scope}|${token}`;
    const root=this.ledger.crossing<Snapshot|StoredSnapshot>(token,scope,'snapshot');
    if(!root){this.cache.delete(key);return null;}
    const cached=this.cache.get(key);if(cached)return structuredClone(cached);
    const covered=new Set<string>(),exempted=new Set<string>(),visited=new Set<string>();
    let parts:Snapshot['parts']|undefined;let current:string|null=token;
    while(current){
      if(visited.has(current))return null;visited.add(current);
      const node:Snapshot|StoredSnapshot|null=current===token?root:this.ledger.crossing(current,scope,'snapshot');
      if(!node||(node.version!==1&&node.version!==2))return null;
      parts??=node.parts;
      for(const messageId of node.covered)covered.add(messageId);
      for(const messageId of node.exempted)exempted.add(messageId);
      current=node.version===2?node.parent:null;
    }
    const state:Snapshot={version:1,covered:[...covered],exempted:[...exempted],parts:parts??{}};
    this.remember(key,state);return structuredClone(state);
  }
  uncovered(scope:string,token?:string):number|null {
    const state=this.snapshot(scope,token);if(!state)return null;
    const done=new Set([...state.covered,...state.exempted]);
    return this.ledger.inbox(scope).filter(i=>!done.has(i.message.id)).length;
  }
  /**
   * The token a delivery carries. Only called when the service returns the complete immutable body.
   *
   * 017.03: it covers those messages and the review this binding has confirmed so far (`reviewedToken`), so a reply to
   * the delivery isn't refused over content the agent already handled. A message that arrived since, and one the agent
   * never reviewed, are in neither, so they still block. Always a new record of its own, never the reviewed token
   * itself: the dispatcher discards a token it could not fit in the envelope, and that must not remove the review.
   * A whole body in the envelope completes a message that was partly reviewed, so its part progress is dropped.
   */
  envelopeToken(scope:string,messageId:string|string[]):string {
    const ids=[...new Set(typeof messageId==='string'?[messageId]:messageId)];
    const addressed=new Set(this.ledger.inbox(scope).map(i=>i.message.id));
    if(!ids.length||ids.some(id=>!addressed.has(id)))throw new RoomError('not_found','Message is not addressed to this binding.');
    const parent=this.reviewedToken(scope);
    // A review that can't be read grants nothing: the token then covers the delivery only, as it did before 017.03.
    const reviewed=parent===undefined?null:this.snapshot(scope,parent);
    const known=new Set(reviewed?.covered);
    const stored:StoredSnapshot={version:2,parent:reviewed?parent!:null,covered:ids.filter(value=>!known.has(value)),exempted:[],
      parts:Object.fromEntries(Object.entries(reviewed?.parts??{}).filter(([key])=>!ids.includes(key)))};
    const token=id();this.ledger.putCrossing(token,scope,'snapshot',stored);return token;
  }
  private remember(key:string,state:Snapshot):void {
    this.cache.delete(key);this.cache.set(key,structuredClone(state));
    while(this.cache.size>32)this.cache.delete(this.cache.keys().next().value!);
  }
  private issue(scope:string,state:Snapshot,parent?:string):string {
    const previous=parent?this.snapshot(scope,parent):null;
    if(parent&&previous&&JSON.stringify(previous)===JSON.stringify(state))return parent;
    const covered=new Set(previous?.covered),exempted=new Set(previous?.exempted);
    const stored:StoredSnapshot={version:2,parent:parent??null,
      covered:state.covered.filter(value=>!covered.has(value)),exempted:state.exempted.filter(value=>!exempted.has(value)),parts:state.parts};
    const token=id();this.ledger.putCrossing(token,scope,'snapshot',stored);
    // Do not cache newly written rows here: an enclosing send transaction may
    // still roll back. Caches only contain records read from persisted storage.
    return token;
  }
  /** Evidence for future delivery tokens only. A send still checks its own immutable snapshot. */
  reviewedToken(scope: string): string | undefined {
    return this.ledger.reviewedToken(scope);
  }

  // Both partial reviews start at byte zero. The later call may have used an older token
  // or a different chunk size, so compare actual prefixes rather than adding part counts.
  private combine(older: Snapshot, incoming: Snapshot): Snapshot {
    const covered = new Set([...incoming.covered, ...older.covered]);
    const exempted = new Set([...incoming.exempted, ...older.exempted]);
    const parts = { ...incoming.parts };
    for (const [key, prior] of Object.entries(older.parts)) {
      const next = parts[key];
      if (!next) parts[key] = prior;
      else if (prior.digest !== next.digest) throw new RoomError('invalid_state', 'Inbox body changed during review.');
      else if (prior.chunkBytes === next.chunkBytes) {
        if (prior.next > next.next) parts[key] = prior;
      } else {
        const body = this.ledger.read(key).message.body;
        const size = (p: typeof prior) => this.chunks(body, p.chunkBytes).slice(0, p.next).join('').length;
        if (size(prior) > size(next)) parts[key] = prior;
      }
    }
    for (const key of Object.keys(parts)) if (covered.has(key) || exempted.has(key)) delete parts[key];
    return { version: 1, covered: [...covered], exempted: [...exempted], parts };
  }

  /** Called inside the transaction that returns a page or commits an ordinary guarded send. */
  confirm(scope: string, token: string, source: 'send' | InboxReviewPage): void {
    const prior = this.reviewedToken(scope);
    const next = this.snapshot(scope, token);
    if (!next) throw new RoomError('invalid_state', 'Cannot confirm an invalid inbox snapshot.');
    // A page proves only what it returned. Its input token can include a delivery
    // that the caller presented on a refused send. Keep that token valid but separate.
    let incoming = next;
    if (source !== 'send') {
      const completed = source.items.flatMap(item => item.kind === 'full_message' ? [item.value.message.id]
        : item.partIndex === item.partCount ? [item.message.id] : []);
      incoming = { ...next, covered: completed };
    }
    let combined = incoming;
    if (prior !== undefined) {
      const previous = this.snapshot(scope, prior);
      if (!previous) throw new RoomError('invalid_state', 'The saved inbox review is unavailable.');
      combined = this.combine(previous, incoming);
    }
    const confirmed = JSON.stringify(combined) === JSON.stringify(next) ? token : this.issue(scope, combined, prior);
    this.ledger.setReviewedToken(scope, confirmed);
    this.ledger.setInboxDisplay(scope, confirmed);
  }

  // A colon separates this internal key from opaque base64url tokens. The ledger checks
  // the open pairing session and clears crossing records when that session ends.
  private baselineKey(scope: string): string {
    return `baseline:${scope}`;
  }

  private latestBaseline(scope: string): string | undefined {
    const token = this.ledger.crossing<unknown>(this.baselineKey(scope), scope, 'baseline_pointer');
    if (token === null) {
      // Pre-upgrade audits store counts only. Recover just the explicit exemptions
      // proved by an old review, never its returned messages or an inferred cutoff.
      const old = this.reviewedToken(scope);
      const exempted = this.snapshot(scope, old)?.exempted;
      if (!exempted?.length) return undefined;
      const recovered = this.issue(scope, { version: 1, exempted, covered: [], parts: {} });
      this.ledger.putCrossing(this.baselineKey(scope), scope, 'baseline_pointer', recovered);
      return recovered;
    }
    if (typeof token !== 'string' || token.length === 0) {
      throw new RoomError('invalid_state', 'The saved inbox baseline is unavailable.');
    }
    return token;
  }

  review(scope:string,options:ReviewOptions={}):InboxReviewPage {
    return this.ledger.transaction(()=>{
      const page=this.page(scope,options);
      if (page.baseline) {
        // Replace only the pointer, in the same transaction as the immutable audit and snapshot.
        const key = this.baselineKey(scope);
        this.ledger.discardCrossing(key, scope, 'baseline_pointer');
        this.ledger.putCrossing(key, scope, 'baseline_pointer', page.snapshot);
      }
      this.confirm(scope, page.snapshot, page);
      return page;
    });
  }
  private page(scope:string,options:ReviewOptions):InboxReviewPage {
    if(options.baseline&&(options.snapshot!==undefined||options.cursor!==undefined))throw new RoomError('bad_request','Baseline cannot be combined with snapshot or cursor.');
    if(options.limit!==undefined&&(!Number.isSafeInteger(options.limit)||options.limit<1))throw new RoomError('bad_request','Inbox limit must be a positive integer.');
    const limit=Math.min(options.limit??20,100);
    let state:Snapshot={version:1,covered:[],exempted:[],parts:{}};
    // An explicit token always means exactly what it covered, even after a newer baseline.
    const cold = options.snapshot === undefined && options.cursor === undefined && !options.baseline;
    const parent = cold ? this.latestBaseline(scope) : options.snapshot;
    if (parent !== undefined) {
      const found = this.snapshot(scope, parent);
      if (!found && cold) throw new RoomError('invalid_state', 'The saved inbox baseline is unavailable.');
      if (!found) throw new RoomError('bad_request', 'Invalid inbox snapshot.');
      state = found;
    }
    if(options.cursor!==undefined){
      const cursor=this.ledger.crossing<Cursor>(options.cursor,scope,'cursor');
      if(!cursor||cursor.snapshot!==options.snapshot)throw new RoomError('bad_request','Inbox cursor does not match this snapshot.');
    }
    const history=this.ledger.inbox(scope);
    if(options.baseline){
      const reason=options.baseline.reason;
      if(typeof reason!=='string'||!reason.trim()||reason.length>1000)throw new RoomError('bad_request','Baseline requires a reason of 1–1000 characters.');
      state.exempted=history.map(i=>i.message.id);
      const attemptId=id();const baseline={attemptId,exemptedCount:history.length,reason};
      this.ledger.putCrossing(attemptId,scope,'baseline',{...baseline,at:new Date().toISOString(),description:'skipped without review'});
      return {items:[],snapshot:this.issue(scope,state),hasMore:false,nextCursor:null,remaining:0,baseline};
    }
    const done=new Set([...state.covered,...state.exempted]);
    const items:InboxReviewItem[]=[];let used=1024;
    outer:for(const value of history){
      const key=value.message.id;if(done.has(key))continue;
      const full:InboxReviewItem={kind:'full_message',value};
      if(!state.parts[key]&&bytes(full)<=this.pageBytes-1024){
        if(items.length>=limit||used+bytes(full)>this.pageBytes)break;
        items.push(full);used+=bytes(full);state.covered.push(key);done.add(key);continue;
      }
      const {body,...message}=value.message;
      const bodyDigest=createHash('sha256').update(body).digest('hex');
      const progress=state.parts[key]??{next:0,chunkBytes:this.partBytes,digest:bodyDigest};
      if(progress.digest!==bodyDigest)throw new RoomError('invalid_state','Inbox body changed during review.');
      const chunks=this.chunks(body,progress.chunkBytes);
      for(let index=progress.next;index<chunks.length;index++){
        const item:InboxReviewItem={kind:'message_part',message,bodyDigest,text:chunks[index]!,partIndex:index+1,partCount:chunks.length};
        const size=bytes(item);
        if(size>this.pageBytes-1024)throw new RoomError('message_too_large','Message metadata exceeds the inbox page budget.');
        if(items.length>=limit||used+size>this.pageBytes)break outer;
        items.push(item);used+=size;state.parts[key]={...progress,next:index+1};
      }
      if(state.parts[key]?.next===chunks.length){state.covered.push(key);done.add(key);delete state.parts[key];}
    }
    const remaining=history.filter(i=>!done.has(i.message.id)).length;
    const snapshot=this.issue(scope,state,parent);
    let nextCursor:string|null=null;
    if(remaining){nextCursor=id();this.ledger.putCrossing(nextCursor,scope,'cursor',{snapshot});}
    return {items,snapshot,hasMore:remaining>0,nextCursor,remaining,
      ...(cold && parent !== undefined ? { savedBaselineCount: state.exempted.length } : {})};
  }
  private chunks(text:string,chunkBytes:number):string[]{
    const result:string[]=[];let part='',size=0;
    for(const ch of text){const n=Buffer.byteLength(ch,'utf8');if(size+n>chunkBytes){result.push(part);part='';size=0;}part+=ch;size+=n;}
    if(part||!result.length)result.push(part);return result;
  }
}
