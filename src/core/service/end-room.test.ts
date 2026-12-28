// 011.02: ending and reopening a room (ADR-0024). Scratch rooms and fake adapters only.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startServer, type RunningServer } from '../../ipc/server.js';
import { RoomClient } from '../../ipc/client.js';
import { readRegistry, joinParticipant } from '../registry/registry.js';
import { RoomService } from './service.js';
import type { DeliveryAdapter, SubmitResult } from '../../contracts/adapter.js';
import type { Activity } from '../../contracts/domain.js';
import type { Caller, ClientKind, Method, NativeEvidence, Params, RequestFrame, Result, RoomEvent } from '../../contracts/ipc.js';

const IDS = { a: '00000000-0000-4000-8000-00000000000a', b: '00000000-0000-4000-8000-00000000000b', c: '00000000-0000-4000-8000-00000000000c' };
type Name = keyof typeof IDS;
const human = { kind: 'human' as const };
const native = (name: Name): NativeEvidence => ({ harness: 'codex', sessionId: IDS[name], source: 'codex-env' });
const agent = (name: Name): Caller => ({ kind: 'agent', native: native(name), declaredName: null });
const ACCEPTED: SubmitResult = { status: 'submitted', evidence: { kind: 'codex-queue', nativeId: 'n' } };

/** What each session received: the message text, without the header and the footer. */
class Harness implements DeliveryAdapter {
  readonly harness = 'codex' as const;
  readonly maxEnvelopeChars = 24_000;
  readonly received: Record<string, string[]> = {};
  readonly envelopes: string[] = [];
  readonly offline = new Set<string>();
  readonly doing: Record<string, Activity> = {};
  readonly rebind = new Set<string>();
  probing: () => Promise<void> = async () => {};
  submitting: (sessionId: string) => Promise<SubmitResult> = async () => ACCEPTED;
  async probe(target: { sessionId: string }) {
    await this.probing();
    if (this.rebind.has(target.sessionId)) return { liveness: 'rebind_needed' as const, activity: 'unknown' as const };
    return { liveness: this.offline.has(target.sessionId) ? 'offline' as const : 'online' as const, activity: this.doing[target.sessionId] ?? 'idle' as const };
  }
  async submit(request: { target: { sessionId: string }; envelope: string }) {
    this.envelopes.push(request.envelope);
    (this.received[request.target.sessionId] ??= []).push(request.envelope.split('\n').slice(1).join('\n').split('\n--\n')[0]!);
    return this.submitting(request.target.sessionId);
  }
  farewells(name: Name) { return (this.received[IDS[name]] ?? []).filter((text) => /has ended this room session/.test(text)); }
}

/** What has to close before a scratch room's folder can go: hooks run in the order they were added. */
const closers = new WeakMap<TestContext, (() => Promise<unknown>)[]>();
async function scratch(t: TestContext): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'room-end-'));
  closers.set(t, []);
  t.after(async () => {
    for (const close of closers.get(t)!) await close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  for (const name of ['a', 'b'] as const) await joinParticipant(root, name, { harness: 'codex', session_id: IDS[name] });
  return root;
}
function env(t: TestContext, values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) {
    const before = process.env[key];
    process.env[key] = value;
    t.after(() => { if (before === undefined) delete process.env[key]; else process.env[key] = before; });
  }
}
/** The service without its connection, as a crash would leave it: `crash()` closes the ledger and finishes nothing. */
async function service(t: TestContext, root: string, harness: Harness) {
  const room = new RoomService(root, [harness], { sendHoldMs: 0 });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await room.close(); } };
  closers.get(t)!.push(close);
  const events: RoomEvent[] = [];
  room.onEvent((e) => events.push(e));
  const finished = new Promise<void>((resolve) => room.onEnded(resolve));
  await room.start();
  const call = <M extends Method>(method: M, params: Params<M>, client: ClientKind = 'cli') =>
    room.handle({ v: 1, type: 'request', id: 't', method, params } as RequestFrame, client) as Promise<Result<M>>;
  return { room, call, events, finished, crash: close, end: () => call('end_room', { caller: human, session: room.ledger.latestSession().id }) };
}
/** Everything that was ever said, whichever session it belongs to. */
function stored(root: string): { messages: string[]; deliveries: number } {
  const db = new DatabaseSync(path.join(root, '.roundtable', 'room.db'), { readOnly: true });
  try {
    return {
      messages: (db.prepare("SELECT json_extract(payload,'$.body') AS body FROM messages ORDER BY seq").all() as { body: string }[]).map((r) => r.body),
      deliveries: (db.prepare('SELECT COUNT(*) AS n FROM deliveries').get() as { n: number }).n,
    };
  } finally { db.close(); }
}

test('ending a room removes everyone, cancels what was not delivered, says goodbye once, and keeps every message', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const f = await service(t, root, harness);
  await f.call('settings_update', { caller: human, patch: { deliveryHoldMs: 1234 } });
  await f.call('send', { caller: human, to: ['a'], body: 'delivered' });
  await f.room.dispatcher.idle();
  await f.call('pause', { caller: human });
  await f.room.dispatcher.idle();
  await f.call('send', { caller: human, to: ['a', 'b'], body: 'held by the pause' });

  const outcome = await f.end();
  assert.deepEqual(outcome.removed, ['a', 'b']);
  assert.equal(outcome.cancelled, 2);
  assert.deepEqual(outcome.farewells, [{ name: 'a', state: 'submitted' }, { name: 'b', state: 'submitted' }]);
  assert.equal(outcome.session.endedBy, 'human');
  for (const name of ['a', 'b'] as const) {
    assert.equal(harness.farewells(name).length, 1);
    assert.match(harness.farewells(name)[0]!, /^Kevin has ended this room session and closed the room\..*Continue working in your own harness until you are asked to join again/);
    assert.ok(!harness.received[IDS[name]]!.includes('held by the pause'));
  }
  for (const envelope of harness.envelopes.filter((text) => /has ended this room session/.test(text))) {
    assert.match(envelope, /No reply is needed/);
    assert.doesNotMatch(envelope, /snapshot|token/i);
  }
  assert.deepEqual(Object.keys(await readRegistry(root)), []);
  const tables = new DatabaseSync(f.room.ledger.file, { readOnly: true });
  const count = (table: string) => (tables.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.deepEqual(['participants', 'participant_aliases', 'kick_proposals', 'human_kick_intents', 'crossing_records', 'crossing_display', 'usage_cursors'].map(count), [0, 0, 0, 0, 0, 0, 0]);
  const causes = tables.prepare("SELECT json_extract(payload,'$.withdrawalCause') AS cause FROM deliveries WHERE state='withdrawn'").all() as { cause: string }[];
  assert.deepEqual(causes.map((r) => r.cause), ['session_end', 'session_end']);
  tables.close();

  const who = await f.call('who', {});
  assert.deepEqual([who.participants, who.room], [[], { paused: false, pausedAt: null, stopRequestId: null }]);
  assert.equal(who.session!.endedAt, outcome.session.endedAt);
  assert.equal((await f.call('settings_get', {})).effective.deliveryHoldMs, 1234);
  const kept = stored(root);
  assert.deepEqual([kept.messages.length, kept.messages[0], kept.messages[2], kept.deliveries], [4, 'delivered', 'held by the pause', 7]);
  assert.deepEqual(f.events.flatMap((e) => (e.type === 'participant.removed' ? [e.name] : e.type === 'session.updated' ? [e.session.endedAt === null ? 'closing' : 'closed'] : [])), ['closing', 'a', 'b', 'closed']);
  assert.deepEqual(await f.end(), outcome, 'repeated: the first outcome');
  assert.equal(harness.farewells('a').length, 1);
});

test('an end is refused while an agent is working, waits for an approval or is compacting, and then nothing has changed', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const f = await service(t, root, harness);
  await f.call('send', { caller: human, to: ['a'], body: 'waiting' });
  await f.room.dispatcher.idle();
  for (const [activity, text, hint] of [['busy', 'Working: a', /^\/pause .*--resend-stop.*\/kick/], ['waiting_permission', 'Waiting for an approval: a', /^Answer the approval .*\/kick/]] as const) {
    harness.doing[IDS.a] = activity;
    assert.deepEqual((await f.call('end_check', { caller: human })).agents, [{ name: 'a', state: activity }, { name: 'b', state: 'settled' }]);
    await assert.rejects(f.end(), { code: 'agents_not_settled', message: `The room can't be ended yet. ${text}.`, hint });
  }
  await f.call('compaction_report', { native: { ...native('b'), source: 'codex-hook' }, phase: 'start' });
  await assert.rejects(f.end(), { message: "The room can't be ended yet. Waiting for an approval: a. Compacting: b." });
  assert.equal(f.room.ledger.unfinishedEnd(), null);
  assert.deepEqual(Object.keys(await readRegistry(root)), ['a', 'b']);
  assert.equal(harness.farewells('a').length, 0);

  harness.doing[IDS.a] = 'idle';
  await f.call('compaction_report', { native: { ...native('b'), source: 'codex-hook' }, phase: 'end' });
  const outcome = await f.end();
  assert.deepEqual(outcome.farewells, [{ name: 'a', state: 'submitted' }, { name: 'b', state: 'submitted' }]);
});

test('an agent that is offline or cannot be read does not hold the end, and one that does not answer is waited for only so long', async (t) => {
  env(t, { ROUNDTABLE_END_CHECK_MS: '80' });
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  harness.offline.add(IDS.a); harness.doing[IDS.a] = 'busy'; // what it was last seen doing
  await f.call('compaction_report', { native: { ...native('a'), source: 'codex-hook' }, phase: 'start' }); // and it never came back
  harness.doing[IDS.b] = 'unknown';
  const check = await f.call('end_check', { caller: human });
  assert.deepEqual(check.agents, [{ name: 'a', state: 'settled' }, { name: 'b', state: 'unknown' }]);
  assert.equal(check.session.id, f.room.ledger.latestSession().id);
  harness.doing[IDS.b] = 'busy';
  harness.probing = () => new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual((await f.call('end_check', { caller: human })).agents.map((a) => a.state), ['compacting', 'unknown'], 'a report stands unless the session is seen to be gone');
  await f.call('compaction_report', { native: { ...native('a'), source: 'codex-hook' }, phase: 'end' });
  assert.deepEqual((await f.call('end_check', { caller: human })).agents.map((a) => a.state), ['unknown', 'unknown']);
  harness.probing = async () => { throw new Error('no answer'); };
  assert.deepEqual((await f.call('end_check', { caller: human })).agents.map((a) => a.state), ['unknown', 'unknown']);
  assert.deepEqual((await f.end()).removed, ['a', 'b']);
});

test('a compaction that is reported while the agents are being checked holds the end', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  let answer!: () => void;
  harness.probing = () => new Promise((resolve) => { answer = resolve; });
  const ending = f.end();
  ending.catch(() => {});
  while (!answer) await new Promise((r) => setTimeout(r, 2));
  harness.probing = async () => {};
  assert.deepEqual(await f.call('compaction_report', { native: { ...native('a'), source: 'codex-hook' }, phase: 'start' }), { recorded: true });
  answer();
  await assert.rejects(ending, { code: 'agents_not_settled', message: /Compacting: a\./ });
  assert.equal(f.room.ledger.unfinishedEnd(), null);
});

test('while an end is considered nothing is delivered, and an agent that joins again is looked at again', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  const answers: (() => void)[] = [];
  harness.probing = () => new Promise((resolve) => { answers.push(resolve); });
  const ending = f.end();
  ending.catch(() => {});
  while (answers.length < 2) await new Promise((r) => setTimeout(r, 2));
  harness.probing = async () => {};
  await f.call('send', { caller: human, to: ['b'], body: 'one more thing' });
  await f.room.dispatcher.idle();
  assert.equal(harness.received[IDS.b], undefined);
  await f.call('join', { name: 'a', native: native('a') });
  for (const answer of answers) answer(); // both were seen idle
  harness.doing[IDS.a] = 'busy';
  await assert.rejects(ending, { message: "The room can't be ended yet. Working: a." });
  while (!harness.received[IDS.b]) await new Promise((r) => setTimeout(r, 2)); // the refusal lets it go on
});

test('a compaction report stands when a session needs a new binding, because that does not show that it is gone', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  harness.rebind.add(IDS.a);
  await f.call('compaction_report', { native: { ...native('a'), source: 'codex-hook' }, phase: 'start' });
  await assert.rejects(f.end(), { message: "The room can't be ended yet. Compacting: a." });
});

test('two ends asked for at once give the same outcome, and an agent that joins during the check is checked too', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  const answers: (() => void)[] = [];
  harness.probing = () => new Promise((resolve) => { answers.push(resolve); });
  const refused = f.end();
  refused.catch(() => {});
  while (answers.length < 2) await new Promise((r) => setTimeout(r, 2));
  harness.probing = async () => {};
  harness.doing[IDS.c] = 'busy';
  await f.call('join', { name: 'c', native: native('c') });
  for (const answer of answers) answer();
  await assert.rejects(refused, { message: "The room can't be ended yet. Working: c." });
  harness.doing[IDS.c] = 'idle';
  const [first, second] = await Promise.all([f.end(), f.end()]);
  assert.deepEqual(first, second);
  assert.equal(harness.farewells('a').length, 1);
});

test('an end that is already decided is finished, whatever an agent does since', async (t) => {
  t.mock.method(console, 'error', () => {});
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  const stop = f.room.dispatcher.stop.bind(f.room.dispatcher);
  let failures = 1;
  f.room.dispatcher.stop = async () => { await stop(); if (failures-- > 0) throw new Error('fault'); };
  await assert.rejects(f.end(), { code: 'service_unavailable' });
  harness.doing[IDS.a] = 'busy';
  assert.notEqual((await f.end()).session.endedAt, null);
});

test('only the human ends or reopens a room, and only the session they were shown', async (t) => {
  const f = await service(t, await scratch(t), new Harness());
  const session = f.room.ledger.latestSession().id;
  for (const [caller, client] of [[agent('a'), 'cli'], [agent('a'), 'mcp'], [human, 'mcp']] as const) {
    await assert.rejects(f.call('end_room', { caller, session } as never, client), { code: 'identity_mismatch' });
    await assert.rejects(f.call('reopen_room', { caller } as never, client), { code: 'identity_mismatch' });
  }
  await assert.rejects(f.call('end_room', { caller: human, session: 'ps-other' }), { code: 'invalid_state' });
  assert.deepEqual(Object.keys((await readRegistry(f.room.root))), ['a', 'b']);
  assert.deepEqual(await f.call('reopen_room', { caller: human }), { session: f.room.ledger.latestSession(), opened: false });
});

test('a closed room refuses what needs an open one, and says who closed it and when', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  await first.end();
  await first.crash();
  const f = await service(t, root, harness);
  const refused: [Method, unknown][] = [
    ['send', { caller: human, to: ['a'], body: 'x' }], ['guarded_send', { caller: agent('a'), to: ['b'], body: 'x' }], ['join', { name: 'a', native: native('a') }],
    ['rename', { caller: human, oldName: 'a', newName: 'z' }], ['kick', { caller: human, name: 'a', reason: 'x' }], ['inbox', { caller: agent('a') }],
    ['withdraw', { caller: human, messageId: 'm' }], ['retry', { caller: human, messageId: 'm', recipient: 'a' }], ['pause', { caller: human }], ['resume', { caller: human }],
  ];
  for (const [method, params] of refused) {
    await assert.rejects(f.call(method, params as never), (error: Error & { code: string; hint: string }) => {
      assert.equal(error.code, 'room_closed', method);
      assert.match(error.message, /^Kevin closed this room on \d{4}-\d\d-\d\d \d\d:\d\d\./);
      // An agent is told to leave it; the human, how to open it again.
      const asked = (params as { caller?: Caller }).caller?.kind === 'human' ? /\/reopen in the TUI or `roundtable reopen`/ : /only the human can reopen/;
      assert.match(error.hint, asked, method);
      return true;
    });
  }
  assert.deepEqual(await f.call('compaction_report', { native: { ...native('a'), source: 'codex-hook' }, phase: 'start' }), { recorded: false });
  assert.deepEqual((await f.call('read', {})).items, []);
  assert.deepEqual(Object.keys(await readRegistry(root)), []);
});

test('reopening starts empty: a removed agent joins again, nothing old is delivered, and an old snapshot is refused', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  const { snapshot } = await first.call('inbox', { caller: agent('a') });
  harness.offline.add(IDS.b);
  await first.call('send', { caller: human, to: ['b'], body: 'never delivered' });
  const ended = (await first.end()).session.id;
  await first.crash();
  // As if somebody had put the file back.
  await joinParticipant(root, 'b', { harness: 'codex', session_id: IDS.b });
  harness.offline.clear();

  const f = await service(t, root, harness);
  const { session, opened } = await f.call('reopen_room', { caller: human });
  assert.deepEqual([session.seq, session.endedAt, opened], [2, null, true]);
  assert.deepEqual((await f.call('who', {})).participants, []);
  for (const name of ['a', 'b'] as const) assert.equal((await f.call('join', { name, native: native(name) })).created, true);
  const stale = await f.call('guarded_send', { caller: agent('a'), to: ['b'], body: 'hello again', snapshot });
  assert.equal(stale.status === 'not_sent' && stale.reason, 'snapshot_invalid');
  const fresh = (await f.call('inbox', { caller: agent('a') })).snapshot;
  assert.equal((await f.call('guarded_send', { caller: agent('a'), to: ['b'], body: 'hello again', snapshot: fresh })).status, 'sent');
  await f.room.dispatcher.idle();
  assert.deepEqual(harness.received[IDS.b], ['hello again']);
  const repeated = await f.call('end_room', { caller: human, session: ended });
  assert.deepEqual([repeated.session.id, repeated.cancelled], [ended, 1], 'the first outcome');
  assert.equal(f.room.roomClosed, false, 'and the new session stays open');
});

test('the farewell goes out in a paused room; an agent that is offline gets nothing and does not delay the end', async (t) => {
  env(t, { ROUNDTABLE_END_FAREWELL_MS: '20000' });
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  await f.call('pause', { caller: human });
  await f.call('join', { name: 'c', native: native('c') });
  harness.offline.add(IDS.b);
  const started = Date.now();
  const outcome = await f.end();
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(outcome.farewells, [{ name: 'a', state: 'submitted' }, { name: 'b', state: 'withdrawn' }, { name: 'c', state: 'submitted' }]);
});

test('a delivery that is under way keeps its observed result, and nothing new starts after the time limit', async (t) => {
  env(t, { ROUNDTABLE_END_FAREWELL_MS: '50' });
  const harness = new Harness();
  const pending: ((r: SubmitResult) => void)[] = [];
  harness.submitting = () => new Promise((resolve) => { pending.push(resolve); });
  const f = await service(t, await scratch(t), harness);
  const { message } = await f.call('send', { caller: human, to: ['a'], body: 'under way' });
  while (!harness.received[IDS.a]) await new Promise((r) => setTimeout(r, 5));
  const ending = f.end();
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(pending.length, 2, "the message to a, and b's farewell");
  for (const settle of pending) settle({ status: 'uncertain', error: { code: 'internal', message: 'no receipt' } });
  const outcome = await ending;
  const db = new DatabaseSync(f.room.ledger.file, { readOnly: true });
  const row = db.prepare('SELECT state FROM deliveries WHERE message_id=?').get(message.id) as { state: string };
  db.close();
  assert.equal(row.state, 'uncertain');
  assert.deepEqual(outcome.farewells, [{ name: 'a', state: 'withdrawn' }, { name: 'b', state: 'uncertain' }]);
  assert.equal(harness.farewells('a').length, 0);
});

test('a message that could not be handed over as the end began is not tried again', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  let fail!: (r: SubmitResult) => void;
  harness.submitting = (id) => (id === IDS.a ? new Promise((resolve) => { fail = resolve; }) : Promise.resolve(ACCEPTED));
  await f.call('send', { caller: human, to: ['a'], body: 'too late' });
  while (!harness.received[IDS.a]) await new Promise((r) => setTimeout(r, 5));
  const ending = f.end();
  while (!harness.received[IDS.b]) await new Promise((r) => setTimeout(r, 5));
  harness.submitting = async () => ACCEPTED;
  fail({ status: 'unavailable', reason: 'offline', detail: 'gone for a moment' });
  const outcome = await ending;
  assert.deepEqual(outcome.farewells.map((x) => x.state), ['submitted', 'submitted']);
  assert.deepEqual([outcome.cancelled, harness.received[IDS.a]!.filter((text) => text === 'too late').length], [1, 1]);
});

test('a delivery that was queued again after an uncertain attempt ends as uncertain, not as cancelled', async (t) => {
  const harness = new Harness();
  const f = await service(t, await scratch(t), harness);
  harness.submitting = async () => ({ status: 'uncertain', error: { code: 'internal', message: 'no receipt' } });
  const { message } = await f.call('send', { caller: human, to: ['a'], body: 'maybe there' });
  await f.room.dispatcher.idle();
  harness.submitting = async () => ACCEPTED;
  harness.offline.add(IDS.a);
  await f.call('retry', { caller: human, messageId: message.id, recipient: 'a' });
  await f.room.dispatcher.idle();
  const outcome = await f.end();
  assert.deepEqual([outcome.cancelled, outcome.uncertain], [0, 1]);
  const last = f.events.flatMap((e) => (e.type === 'delivery.updated' && e.delivery.messageId === message.id ? [e.delivery] : [])).at(-1)!;
  assert.deepEqual([last.state, last.held, last.waiting], ['uncertain', false, null]);
});

test('an attempt whose result could not be saved ends as uncertain, and the room still reopens', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  const update = first.room.ledger.updateDelivery.bind(first.room.ledger);
  let full = false;
  first.room.ledger.updateDelivery = (...args) => { if (full) throw new Error('disk full'); return update(...args); };
  let accept!: (r: SubmitResult) => void;
  harness.submitting = (id) => (id === IDS.a ? new Promise((resolve) => { accept = resolve; }) : Promise.resolve(ACCEPTED));
  const stop = first.room.dispatcher.stop.bind(first.room.dispatcher);
  first.room.dispatcher.stop = async () => { await stop(); full = false; };
  await first.call('send', { caller: human, to: ['a'], body: 'accepted, but not saved' });
  while (!harness.received[IDS.a]) await new Promise((r) => setTimeout(r, 5));
  const ending = first.end();
  await new Promise((r) => setTimeout(r, 200)); // b has its farewell, and the end waits for a
  full = true;
  accept(ACCEPTED);
  const outcome = await ending;
  assert.deepEqual([outcome.cancelled, outcome.farewells], [0, [{ name: 'a', state: 'withdrawn' }, { name: 'b', state: 'submitted' }]]);
  assert.equal(harness.received[IDS.a]!.length, 1);
  await first.crash();
  harness.submitting = async () => ACCEPTED;
  const f = await service(t, root, harness);
  assert.equal((await f.call('reopen_room', { caller: human })).opened, true);
});

const FAULTS: Record<string, (room: RoomService) => void> = {
  'after the decision was saved': (room) => { room.dispatcher.start = () => { throw new Error('fault'); }; },
  'after the farewell': (room) => { const stop = room.dispatcher.stop.bind(room.dispatcher); room.dispatcher.stop = async () => { room.dispatcher.stop = stop; await stop(); throw new Error('fault'); }; },
  'after the registry was cleared': (room) => { room.participants = async () => { throw new Error('fault'); }; },
  'in the last transaction': (room) => { room.ledger.setRoomState = () => { throw new Error('fault'); }; },
};
for (const [where, fault] of Object.entries(FAULTS)) {
  test(`a crash ${where}: the next start finishes the end once, with no second farewell`, async (t) => {
    const root = await scratch(t);
    const harness = new Harness();
    const first = await service(t, root, harness);
    const session = first.room.ledger.latestSession().id;
    fault(first.room);
    await assert.rejects(first.end(), { code: 'service_unavailable' });
    await assert.rejects(first.call('send', { caller: human, to: ['a'], body: 'too late' }), /is closing this room|closed/);
    await first.crash().catch(() => {});

    const f = await service(t, root, harness);
    await f.finished;
    assert.ok(f.room.hasEnded && f.room.roomClosed);
    assert.deepEqual(Object.keys(await readRegistry(root)), []);
    assert.deepEqual([harness.farewells('a').length, harness.farewells('b').length], [1, 1]);
    const outcome = await f.call('end_room', { caller: human, session });
    assert.deepEqual([outcome.session.id, outcome.removed], [session, ['a', 'b']]);
    assert.deepEqual(outcome.farewells.map((x) => x.state), ['submitted', 'submitted']);
    assert.equal(f.events.filter((e) => e.type === 'session.updated').length, 1);
  });
}

test('an end that fails is finished by the same service, and the room accepts nothing meanwhile', async (t) => {
  env(t, { ROUNDTABLE_PARTICIPANT_REFRESH_MS: '50' });
  const error = t.mock.method(console, 'error', () => {});
  const f = await service(t, await scratch(t), new Harness());
  const stop = f.room.dispatcher.stop.bind(f.room.dispatcher);
  let failures = 2;
  f.room.dispatcher.stop = async () => { await stop(); if (failures-- > 0) throw new Error('fault'); };
  await assert.rejects(f.end(), { code: 'service_unavailable' });
  await assert.rejects(f.call('join', { name: 'c', native: native('c') }), { code: 'room_closed', message: /Kevin is closing this room/ });
  await assert.rejects(f.call('reopen_room', { caller: human }), { code: 'room_closed', hint: /isn't finished yet.*`roundtable end` waits for it/ });
  const { session } = await f.call('who', {});
  assert.ok(session!.endRequestedAt !== null && session!.endedAt === null, 'who says that it is closing');
  await f.finished;
  assert.ok(f.room.roomClosed);
  assert.equal(error.mock.callCount(), 1);
});

test('a service that stops while it finishes an interrupted end waits for it, and leaves the rest to the next start', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  first.room.dispatcher.start = () => { throw new Error('fault'); };
  await assert.rejects(first.end());
  await first.crash();
  const pending: ((r: SubmitResult) => void)[] = [];
  harness.submitting = () => new Promise((resolve) => { pending.push(resolve); });
  const second = await service(t, root, harness);
  while (pending.length < 2) await new Promise((r) => setTimeout(r, 5));
  let closed = false;
  const closing = second.crash().then(() => { closed = true; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(closed, false);
  harness.submitting = async () => ACCEPTED;
  for (const settle of pending) settle(ACCEPTED);
  await closing;
  await assert.rejects(readFile(path.join(root, '.roundtable', 'registry.lock')), { code: 'ENOENT' });
  assert.deepEqual(Object.keys(await readRegistry(root)), ['a', 'b']);
  const third = await service(t, root, harness);
  await third.finished;
  assert.deepEqual(Object.keys(await readRegistry(root)), []);
  assert.deepEqual([harness.farewells('a').length, harness.farewells('b').length], [1, 1]);
});

test('an attempt that a crash cut short is never sent again, even if settling it fails at first', async (t) => {
  env(t, { ROUNDTABLE_PARTICIPANT_REFRESH_MS: '50' });
  t.mock.method(console, 'error', () => {});
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  first.room.dispatcher.start = () => { throw new Error('fault'); };
  await assert.rejects(first.end());
  const farewell = first.room.ledger.unfinishedEnd()!.farewellId!;
  await first.room.dispatcher.idle(); // both farewells are out; now one of them looks cut short
  await first.crash();
  const sent = harness.farewells('a').length;
  const db = new DatabaseSync(path.join(root, '.roundtable', 'room.db'));
  db.prepare("UPDATE deliveries SET state='queued', payload=json_set(payload,'$.state','queued','$.attempts',json('[{\"n\":1,\"startedAt\":\"2026-12-18T00:00:00.000Z\",\"finishedAt\":null,\"outcome\":\"in_flight\",\"evidence\":null,\"error\":null}]')) WHERE message_id=? AND recipient='a'").run(farewell);
  db.close();
  const room = new RoomService(root, [harness], { sendHoldMs: 0 });
  closers.get(t)!.push(() => room.close());
  const recover = room.dispatcher.recover.bind(room.dispatcher);
  let failures = 1;
  room.dispatcher.recover = () => { if (failures-- > 0) throw new Error('disk error'); recover(); };
  const finished = new Promise<void>((resolve) => room.onEnded(resolve));
  await room.start();
  await finished;
  assert.equal(harness.farewells('a').length, sent);
  assert.equal(room.ledger.endOutcome(room.ledger.latestSession().id)!.farewells.find((x) => x.name === 'a')!.state, 'uncertain');
});

test('a reopen that fails partway is completed by repeating it', async (t) => {
  const root = await scratch(t);
  const harness = new Harness();
  const first = await service(t, root, harness);
  await first.end();
  await first.crash();
  const f = await service(t, root, harness);
  const start = f.room.dispatcher.start.bind(f.room.dispatcher);
  let failures = 1;
  f.room.dispatcher.start = () => { if (failures-- > 0) throw new Error('disk error'); start(); };
  await assert.rejects(f.call('reopen_room', { caller: human }), /disk error/);
  assert.equal((await f.call('reopen_room', { caller: human })).opened, false);
  assert.equal(failures, -1, 'the second one started the work');
  await f.call('join', { name: 'a', native: native('a') });
  await f.call('send', { caller: human, to: ['a'], body: 'hello' });
  await f.room.dispatcher.idle();
  assert.deepEqual(harness.received[IDS.a]!.at(-1), 'hello');
});

test('the service stops after an end even if the client that asked has gone', async (t) => {
  const root = await scratch(t);
  let stopped!: () => void;
  const gone = new Promise<void>((resolve) => { stopped = resolve; });
  const harness = new Harness();
  const server = await startServer(root, { adapters: [harness], onClosed: () => stopped() });
  closers.get(t)!.push(() => server.close());
  const client = await RoomClient.connect(root, { client: 'cli', autoStart: false });
  const { session } = await client.request('who', {});
  const asked = client.request('end_room', { caller: human, session: session!.id }).catch(() => null);
  while (!harness.farewells('a').length) await new Promise((r) => setTimeout(r, 5));
  client.close();
  await Promise.all([asked, gone]);
  assert.deepEqual(Object.keys(await readRegistry(root)), []);
});

test('over the connection: the service stops after an end; the next one serves lookups, stops when nobody is connected, and can reopen', async (t) => {
  env(t, { ROUNDTABLE_CLOSED_ROOM_IDLE_MS: '300' });
  const root = await scratch(t);
  const harness = new Harness();
  const open: RunningServer[] = [];
  closers.get(t)!.push(() => Promise.all(open.map((s) => s.close())));
  const serve = async () => {
    let stopped!: () => void;
    const gone = new Promise<void>((resolve) => { stopped = resolve; });
    const server = await startServer(root, { adapters: [harness], onClosed: () => stopped() });
    open.push(server);
    return { server, gone };
  };
  const connect = () => RoomClient.connect(root, { client: 'tui', autoStart: false });

  const one = await serve();
  const tui = await connect();
  const events: RoomEvent[] = [];
  tui.onEvent((e) => events.push(e));
  await tui.request('subscribe', {});
  const { session } = await tui.request('who', {});
  const outcome = await tui.request('end_room', { caller: human, session: session!.id });
  await one.gone;
  assert.deepEqual(events.slice(-2).map((e) => e.type), ['session.updated', 'service.stopping']);

  const two = await serve();
  const looking = await connect();
  await new Promise((r) => setTimeout(r, 600)); // longer than the idle limit, but somebody is connected
  assert.deepEqual(await looking.request('end_room', { caller: human, session: session!.id }), outcome, 'the first outcome, from a new service');
  looking.close();
  await two.gone;

  const three = await serve();
  const back = await connect();
  assert.equal((await back.request('reopen_room', { caller: human })).opened, true);
  await back.request('join', { name: 'c', native: native('c') });
  back.close();
  await new Promise((r) => setTimeout(r, 600));
  const again = await connect();
  assert.deepEqual((await again.request('who', {})).participants.map((p) => p.name), ['c'], 'an open room keeps its service');
  await again.request('send', { caller: human, to: ['c'], body: 'welcome' });
  await three.server.service.dispatcher.idle();
  again.close();
  assert.match(await readFile(path.join(root, 'session.toml'), 'utf8'), /\[participants\.c\]/);
});
