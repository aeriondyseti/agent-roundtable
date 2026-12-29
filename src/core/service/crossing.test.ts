import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {RoomService} from './service.js';
import {joinParticipant} from '../registry/registry.js';
import type {Caller,Method,Params,Result,RequestFrame} from '../../contracts/ipc.js';
const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
const agent=(sessionId:string):Caller=>({kind:'agent',native:{harness:'codex',sessionId,source:'codex-env'},declaredName:null});
async function fixture(t:TestContext){const root=await mkdtemp(join(tmpdir(),'vp-crossing-'));await joinParticipant(root,'a',{harness:'codex',session_id:a});await joinParticipant(root,'b',{harness:'codex',session_id:b});const room=new RoomService(root);t.after(async()=>{await room.close();await rm(root,{recursive:true,force:true,maxRetries:10});});return room;}
async function call<M extends Method>(room:RoomService,method:M,params:Params<M>):Promise<Result<M>>{return await room.handle({v:1,type:'request',id:'test',method,params} as RequestFrame,'cli') as Result<M>;}

test('reciprocal sends race atomically: one commits, the other reviews a delta and revises',async t=>{
 const room=await fixture(t);const sa=await call(room,'inbox',{caller:agent(a)}),sb=await call(room,'inbox',{caller:agent(b)});
 const results=await Promise.all([
  call(room,'guarded_send',{caller:agent(a),to:['b'],body:'proposal A',snapshot:sa.snapshot}),
  call(room,'guarded_send',{caller:agent(b),to:['a'],body:'proposal B',snapshot:sb.snapshot}),
 ]);
 assert.equal(results.filter(r=>r.status==='sent').length,1);assert.equal(room.ledger.list(0,10).items.length,1);
 const index=results.findIndex(r=>r.status==='not_sent');const rejected=results[index]!;assert.equal(rejected.status,'not_sent');if(rejected.status!=='not_sent')return;
 assert.equal(rejected.inbox.items.length,1);assert.equal(rejected.inbox.remaining,0);
 const revised=await call(room,'guarded_send',{caller:agent(index===0?a:b),to:['human'],body:'revised plan',snapshot:rejected.inbox.snapshot,revisesAttemptId:rejected.attemptId});
 assert.equal(revised.status,'sent');
});

test('missing snapshot never enqueues; own sends reuse a token; committed retry precedes freshness',async t=>{
 const room=await fixture(t);const request={caller:agent(a),to:['human'],body:'hello',clientMessageId:'stable'};
 const missing=await call(room,'guarded_send',request);assert.equal(missing.status,'not_sent');if(missing.status!=='not_sent')return;
 assert.equal(room.ledger.list(0,10).items.length,0);
 const first=await call(room,'guarded_send',{...request,snapshot:missing.inbox.snapshot});assert.equal(first.status,'sent');
 assert.equal((await call(room,'guarded_send',{...request,body:'second',clientMessageId:'second',snapshot:missing.inbox.snapshot})).status,'sent');
 await call(room,'send',{caller:{kind:'human'},to:['a'],body:'new directive'});
 const retry=await call(room,'guarded_send',{...request,snapshot:missing.inbox.snapshot});assert.equal(retry.status,'sent');if(retry.status==='sent')assert.equal(retry.result.deduplicated,true);
 const stale=await call(room,'guarded_send',{...request,clientMessageId:'third',snapshot:missing.inbox.snapshot});assert.equal(stale.status,'not_sent');
 await assert.rejects(call(room,'send',request),/require guarded_send/);
});

test('baseline exempts only history at its call; later human message still blocks; foreign lineage rejected',async t=>{
 const room=await fixture(t);await call(room,'send',{caller:{kind:'human'},to:['a'],body:'old history'});
 const page=await call(room,'inbox',{caller:agent(a),baseline:{reason:'Explicit migration'}});assert.equal(page.baseline?.exemptedCount,1);
 await call(room,'send',{caller:{kind:'human'},to:['a'],body:'new directive'});
 const result=await call(room,'guarded_send',{caller:agent(a),to:['human'],body:'old plan',snapshot:page.snapshot});assert.equal(result.status,'not_sent');if(result.status!=='not_sent')return;
 assert.equal(result.inbox.items.length,1);
 await assert.rejects(call(room,'guarded_send',{caller:agent(b),to:['human'],body:'x',revisesAttemptId:result.attemptId}),/does not belong/);
});

test('a self-addressed outgoing message does not become new external inbox content',async t=>{
 const room=await fixture(t);const page=await call(room,'inbox',{caller:agent(a)});
 assert.equal((await call(room,'guarded_send',{caller:agent(a),to:['a'],body:'own note',snapshot:page.snapshot})).status,'sent');
 assert.equal((await call(room,'guarded_send',{caller:agent(a),to:['human'],body:'follow-up',snapshot:page.snapshot})).status,'sent');
});

test('withdrawn pending content cannot arrive by inbox pull or block a previously current sender',async t=>{
 const room=await fixture(t);const page=await call(room,'inbox',{caller:agent(a)});
 const pending=await call(room,'send',{caller:{kind:'human'},to:['a'],body:'cancel this before delivery'});
 assert.equal((await call(room,'withdraw',{caller:{kind:'human'},messageId:pending.message.id})).recipients[0]?.disposition,'withdrawn');
 const pulled=await call(room,'inbox',{caller:agent(a),snapshot:page.snapshot});assert.equal(pulled.items.length,0);assert.equal(pulled.remaining,0);
 const sent=await call(room,'guarded_send',{caller:agent(a),to:['human'],body:'still current',snapshot:page.snapshot});assert.equal(sent.status,'sent');
 const history=room.ledger.read(pending.message.id);assert.equal(history.deliveries[0]?.state,'withdrawn');assert.equal(history.message.body,'cancel this before delivery');
});

test('service rejects over-budget urgent reasons before recording any message',async t=>{
 const room=await fixture(t);
 const {loadConfig}=await import('../config.js');
 await assert.rejects(call(room,'guarded_send',{caller:agent(a),to:['b'],body:'urgent',urgent:{reason:'x'.repeat(loadConfig().urgentReasonMaxChars+1)}}),{code:'bad_request'});
 assert.equal(room.ledger.list(0,10).items.length,0);
});

test('a baseline follows a rename but never grants another binding or a tokenless send coverage', async t => {
  const room = await fixture(t);
  const caller = agent(a);
  await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body: 'before baseline' });
  const original = await call(room, 'inbox', { caller, baseline: { reason: 'skip old history' } });
  await call(room, 'rename', { caller, newName: 'renamed' });
  assert.deepEqual((await call(room, 'inbox', { caller })).items, []);
  const missing = await call(room, 'guarded_send', { caller, to: ['human'], body: 'no token' });
  assert.equal(missing.status, 'not_sent');
  if (missing.status !== 'not_sent') return;
  assert.equal(missing.reason, 'snapshot_required');
  assert.deepEqual(missing.inbox.items, []);
  await call(room, 'send', { caller: { kind: 'human' }, to: ['renamed'], body: 'new directive' });
  const stale = await call(room, 'guarded_send', { caller, to: ['human'], body: 'old view', snapshot: original.snapshot });
  assert.equal(stale.status, 'not_sent');
  if (stale.status !== 'not_sent') return;
  assert.equal(stale.inbox.items.length, 1);

  const replacement = '00000000-0000-4000-8000-000000000003';
  await call(room, 'join', { name: 'renamed', native: { harness: 'codex', sessionId: replacement, source: 'codex-env' },
    expectedPrevious: { harness: 'codex', sessionId: a } });
  const next = agent(replacement);
  await assert.rejects(call(room, 'inbox', { caller: next, snapshot: original.snapshot }), /Invalid inbox snapshot/);
  const page = await call(room, 'inbox', { caller: next });
  assert.deepEqual(room.inbox.snapshot('codex:' + replacement, page.snapshot)?.exempted, []);
});

test('only a committed ordinary send confirms an envelope for future deliveries', async t => {
  const room = await fixture(t);
  const scope = 'codex:' + a;
  const sent = await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body: 'A' });
  const snapshot = room.inbox.envelopeToken(scope, sent.message.id);
  const reply = { caller: agent(a), snapshot, body: 'ack', to: ['human'], replyTo: sent.message.id };
  assert.equal(room.inbox.reviewedToken(scope), undefined);
  await call(room, 'guarded_send', { ...reply, urgent: { reason: 'bypass' } });
  assert.equal(room.inbox.reviewedToken(scope), undefined);
  await assert.rejects(call(room, 'guarded_send', { ...reply, to: ['absent'] }));
  assert.equal(room.inbox.reviewedToken(scope), undefined);
  assert.equal((await call(room, 'guarded_send', reply)).status, 'sent');
  assert.equal(room.inbox.uncovered(scope, room.inbox.reviewedToken(scope)), 0);
  await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body: 'B' });
  assert.equal(room.inbox.uncovered(scope, room.inbox.reviewedToken(scope)), 1);
  const blocked = await call(room, 'guarded_send', reply);
  assert.equal(blocked.status, 'not_sent');
  assert.equal(room.inbox.uncovered(scope, room.inbox.reviewedToken(scope)), 0, 'the refusal page returned B');
  assert.equal(room.inbox.uncovered(scope, snapshot), 1, 'A still cannot authorize a send after B');
});

test('a refusal or inbox page confirms only its returned content, not a supplied delivery token', async t => {
  const room = await fixture(t);
  const scope = 'codex:' + a;
  const first = await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body: 'A' });
  const snapshot = room.inbox.envelopeToken(scope, first.message.id);
  const caller = agent(a);
  const unseen = () => room.inbox.uncovered(scope, room.inbox.reviewedToken(scope));
  const empty = await call(room, 'inbox', { caller, snapshot });
  assert.deepEqual(empty.items, []);
  assert.equal(unseen(), 1);
  await call(room, 'compaction_report', { native: { harness: 'codex', sessionId: b, source: 'codex-hook' }, phase: 'start' });
  const refused = await call(room, 'guarded_send', { caller, snapshot, body: 'note', to: ['b'] });
  assert.equal(refused.status === 'not_sent' && refused.reason, 'recipients_compacting');
  assert.equal(unseen(), 1);
  const second = await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body: 'B' });
  const stale = await call(room, 'guarded_send', { caller, snapshot, body: 'ack', to: ['human'] });
  assert.equal(stale.status === 'not_sent' && stale.reason, 'snapshot_stale');
  if (stale.status !== 'not_sent') return;
  assert.deepEqual(room.inbox.snapshot(scope, room.inbox.reviewedToken(scope))?.covered, [second.message.id]);
  assert.equal(room.inbox.uncovered(scope, stale.inbox.snapshot), 0, 'the returned token still covers A and B');
  assert.equal((await call(room, 'guarded_send', { caller, snapshot: stale.inbox.snapshot, body: 'revised', to: ['human'] })).status, 'sent');
  assert.equal(unseen(), 0);
});

// ---- 017.03: a delivery's own token carries the review confirmed before it ------------------------------------

const scopeA = 'codex:' + a;
const tell = async (room: RoomService, body: string) => (await call(room, 'send', { caller: { kind: 'human' }, to: ['a'], body })).message.id;
const replyWith = (room: RoomService, messageId: string | string[], replyTo: string) =>
  call(room, 'guarded_send', { caller: agent(a), snapshot: room.inbox.envelopeToken(scopeA, messageId), body: 'reply', to: ['human'], replyTo });
const missed = (outcome: Awaited<ReturnType<typeof replyWith>>) => {
  assert.equal(outcome.status, 'not_sent');
  if (outcome.status !== 'not_sent') return [];
  return outcome.inbox.items.map(item => item.kind === 'full_message' ? item.value.message.id : item.message.id);
};

test('a reply with its delivery token goes through once earlier content was reviewed, by a page or by a sent reply', async t => {
  const room = await fixture(t);
  const old = await tell(room, 'old');
  const fresh = await tell(room, 'never reviewed before');
  assert.deepEqual(missed(await replyWith(room, fresh, fresh)), [old], 'an older gap still needs review');
  // That refusal page returned `old`, so `old` is reviewed now. The delivery itself earned nothing: no reply was sent.
  const b = await tell(room, 'B');
  assert.deepEqual(missed(await replyWith(room, b, b)), [fresh], 'delivery alone is not review');
  const c = await tell(room, 'C');
  assert.deepEqual(missed(await replyWith(room, c, c)), [b]);
  const page = await call(room, 'inbox', { caller: agent(a), snapshot: room.inbox.reviewedToken(scopeA)! });
  assert.equal(page.remaining, 0);
  const d = await tell(room, 'D');
  assert.equal((await replyWith(room, d, d)).status, 'sent', 'everything before D was returned by pages');
  const e = await tell(room, 'E');
  assert.equal((await replyWith(room, e, e)).status, 'sent', 'D was confirmed by the reply sent with its token');
});

test('a message that arrives between the delivery and the reply still blocks, and the refusal names it', async t => {
  const room = await fixture(t);
  await call(room, 'inbox', { caller: agent(a) });
  const first = await tell(room, 'first');
  const snapshot = room.inbox.envelopeToken(scopeA, first);
  const between = await tell(room, 'arrived in between');
  const refused = await call(room, 'guarded_send', { caller: agent(a), snapshot, body: 'reply', to: ['human'], replyTo: first });
  assert.deepEqual(missed(refused), [between]);
  if (refused.status !== 'not_sent') return;
  const revised = await call(room, 'guarded_send', { caller: agent(a), snapshot: refused.inbox.snapshot, revisesAttemptId: refused.attemptId, body: 'reply', to: ['human'], replyTo: first });
  assert.equal(revised.status, 'sent');
});

test('a batch token covers its messages and the earlier review; a discarded token leaves the review intact', async t => {
  const room = await fixture(t);
  await tell(room, 'old');
  await call(room, 'inbox', { caller: agent(a) });
  const reviewed = room.inbox.reviewedToken(scopeA)!;
  const one = await tell(room, 'one'), two = await tell(room, 'two');
  const unused = room.inbox.envelopeToken(scopeA, [one, two]);
  assert.notEqual(unused, reviewed, 'a delivery never carries the reviewed token itself');
  room.ledger.discardCrossing(unused, scopeA, 'snapshot'); // what the dispatcher does when the token doesn't fit
  assert.equal(room.inbox.reviewedToken(scopeA), reviewed);
  assert.equal(room.inbox.uncovered(scopeA, reviewed), 2, 'the review is still readable, and still without the batch');
  assert.equal(room.inbox.uncovered(scopeA, unused), null, 'the discarded token authorizes nothing');
  assert.deepEqual(missed(await replyWith(room, one, one)), [two], 'a token for part of what arrived leaves the rest uncovered');
  const three = await tell(room, 'three');
  assert.equal((await replyWith(room, [one, two, three], two)).status, 'sent');
});

test('a delivery token for a message already reviewed is still a record of its own', async t => {
  const room = await fixture(t);
  const only = await tell(room, 'only');
  await call(room, 'inbox', { caller: agent(a) });
  const reviewed = room.inbox.reviewedToken(scopeA)!;
  const again = room.inbox.envelopeToken(scopeA, only);
  assert.notEqual(again, reviewed);
  room.ledger.discardCrossing(again, scopeA, 'snapshot');
  assert.equal(room.inbox.uncovered(scopeA, reviewed), 0);
});
