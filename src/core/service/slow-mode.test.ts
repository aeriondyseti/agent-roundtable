// 013.02: while an agent compacts, ordinary agent messages to it are refused and everything else waits for it.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeliveryAdapter } from '../../contracts/adapter.js';
import type { Caller, Method, Params, RequestFrame, Result } from '../../contracts/ipc.js';
import { guardedSendText } from '../../presentation/crossing.js';
import { joinParticipant } from '../registry/registry.js';
import { RoomService } from './service.js';

const IDS = { a: '00000000-0000-4000-8000-00000000000a', b: '00000000-0000-4000-8000-00000000000b', c: '00000000-0000-4000-8000-00000000000c' };
type Name = keyof typeof IDS;
const agent = (n: Name): Caller => ({ kind: 'agent', native: { harness: 'codex', sessionId: IDS[n], source: 'codex-env' }, declaredName: null });
const human: Caller = { kind: 'human' };

interface Fixture {
  room: RoomService;
  /** What each session received, in order: the first line of each message's own text (an urgent one has a label before it). */
  got: Record<Name, string[]>;
  call<M extends Method>(method: M, params: Params<M>): Promise<Result<M>>;
  report(n: Name, phase: 'start' | 'end'): Promise<{ recorded: boolean }>;
  snapshot(n: Name): Promise<string>;
  send(n: Name, to: string[], body: string, extra?: Partial<Params<'guarded_send'>>): Promise<Result<'guarded_send'>>;
  restart(): Promise<void>;
}

async function fixture(t: TestContext, limitMs = 60_000): Promise<Fixture> {
  const root = await mkdtemp(join(tmpdir(), 'rt-slow-'));
  for (const n of Object.keys(IDS) as Name[]) await joinParticipant(root, n, { harness: 'codex', session_id: IDS[n] });
  const got: Fixture['got'] = { a: [], b: [], c: [] };
  const adapter: DeliveryAdapter = { harness: 'codex', maxEnvelopeChars: 20_000, probe: async () => ({ liveness: 'online', activity: 'idle' }),
    submit: async ({ target, envelope }) => {
      got[(Object.keys(IDS) as Name[]).find((n) => IDS[n] === target.sessionId)!].push(envelope.split('\n').slice(1).find((l) => !l.startsWith('URGENT'))!);
      return { status: 'submitted', evidence: { kind: 'codex-queue', nativeId: null } };
    } };
  const before = { limit: process.env['ROUNDTABLE_COMPACTION_LIMIT_MS'], refresh: process.env['ROUNDTABLE_PARTICIPANT_REFRESH_MS'] };
  process.env['ROUNDTABLE_COMPACTION_LIMIT_MS'] = String(limitMs);
  process.env['ROUNDTABLE_PARTICIPANT_REFRESH_MS'] = '50';
  const open = async () => { const room = new RoomService(root, [adapter], { sendHoldMs: 0 }); await room.start(); return room; };
  const f: Fixture = {
    room: await open(), got,
    call: async (method, params) => (await f.room.handle({ v: 1, type: 'request', id: 't', method, params } as RequestFrame, 'cli')) as never,
    report: (n, phase) => f.call('compaction_report', { native: { harness: 'codex', sessionId: IDS[n], source: 'codex-hook' }, phase }),
    snapshot: async (n) => (await f.call('inbox', { caller: agent(n) })).snapshot,
    send: async (n, to, body, extra = {}) => f.call('guarded_send', { caller: agent(n), to, body, snapshot: await f.snapshot(n), ...extra }),
    restart: async () => { await f.room.close(); f.room = await open(); },
  };
  t.after(async () => {
    for (const [k, v] of [['ROUNDTABLE_COMPACTION_LIMIT_MS', before.limit], ['ROUNDTABLE_PARTICIPANT_REFRESH_MS', before.refresh]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    await f.room.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10 });
  });
  return f;
}
const settle = async (f: Fixture) => { await f.room['dispatcher'].idle(); await f.room['dispatcher'].idle(); };
async function until(done: () => boolean | Promise<boolean>): Promise<void> {
  for (const deadline = Date.now() + 5000; !(await done()); await new Promise((r) => setTimeout(r, 20))) assert.ok(Date.now() < deadline, 'timed out');
}
const messages = (f: Fixture) => f.room.ledger.list(0, 50).items;
const notices = (f: Fixture) => messages(f).filter((i) => i.message.kind === 'system');

test('a post that only compacting agents would get is NOT SENT, with the reason; others talk normally', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  const refused = await f.send('b', ['a'], 'are you there');
  assert.equal(refused.status, 'not_sent');
  if (refused.status !== 'not_sent') return;
  assert.equal(refused.reason, 'recipients_compacting');
  assert.match(refused.guidance, /^NOT SENT, and nothing was queued\. a has been compacting its context since \d\d:\d\d\. The room sends you a notice/);
  for (const surface of ['mcp', 'cli'] as const) {
    const text = guardedSendText(refused, surface);
    assert.match(text, /^NOT SENT, and nothing was queued\. a has been/);
    assert.match(text, /go on with other work/);
    assert.ok(text.includes(refused.attemptId));
  }
  assert.equal(messages(f).length, 0, 'nothing queued');

  assert.equal((await f.send('b', ['c'], 'just us')).status, 'sent');
  assert.equal((await f.send('c', ['b'], 'yes')).status, 'sent');
  await settle(f);
  assert.deepEqual(f.got, { a: [], b: ['yes'], c: ['just us'] });

  await f.report('a', 'end');
  const again = await f.send('b', ['a'], 'are you there', { revisesAttemptId: refused.attemptId });
  assert.equal(again.status, 'sent');
  await settle(f);
  assert.deepEqual(f.got.a, ['are you there']);
});

test('a post to several, or to all, reaches the others; the sender is told who missed it, also on a retry', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  for (const [to, id] of [[['a', 'c'], 'one'], [['all'], 'two'], [['a', 'human'], 'three']] as const) {
    const request = { clientMessageId: id, snapshot: await f.snapshot('b') };
    for (const deduplicated of [false, true]) {
      const r = await f.send('b', [...to], `to ${to.join()}`, request);
      assert.equal(r.status, 'sent');
      if (r.status !== 'sent') return;
      assert.equal(r.result.deduplicated, deduplicated);
      assert.deepEqual(r.result.deliveries.map((d) => d.recipient), to.includes('human' as never) ? [] : ['c']);
      assert.equal(r.result.message.to.includes('a'), false);
      assert.match(guardedSendText(r), /^NOT sent to a: compacting, and nothing is queued for that agent\./);
    }
  }
  await f.report('a', 'end');
  await settle(f);
  assert.deepEqual(f.got.c.filter((m) => m.startsWith('to ')), ['to a,c', 'to all']);
  assert.deepEqual(f.got.a, [], 'never queued for it');
});

test("Kevin's, urgent and earlier messages wait, then arrive once, urgent first; a stop request doesn't wait", async (t) => {
  const f = await fixture(t);
  await f.call('pause', { caller: human, reason: null } as never);
  await f.call('send', { caller: human, to: ['a'], body: 'early' });
  await f.report('a', 'start');
  await f.call('resume', { caller: human } as never);
  const directive = await f.call('send', { caller: human, to: ['a', 'b'], body: 'directive' });
  assert.deepEqual(directive.deliveries.map((d) => [d.recipient, d.waiting]), [['a', 'compacting'], ['b', null]]);
  const urgent = await f.send('b', ['a'], 'urgent', { urgent: { reason: 'it cannot wait' } });
  assert.equal(urgent.status, 'sent');
  await settle(f);
  assert.ok(f.got.b.includes('directive'), 'one waiting recipient delays nobody else');
  assert.deepEqual(f.got.a.filter((m) => ['early', 'directive', 'urgent'].includes(m)), []);
  const waiting = f.room.ledger.queued('a');
  assert.deepEqual(waiting.map((d) => d.waiting), ['compacting', 'compacting', 'compacting']);

  const stops = () => f.got.a.length;
  const had = stops();
  await f.call('pause', { caller: human, reason: null } as never);
  await until(() => stops() === had + 1);
  await f.report('a', 'end');
  await settle(f);
  assert.equal(stops(), had + 1, 'a paused room stays paused when the compaction ends');
  assert.ok(f.room.ledger.queued('a').every((d) => d.held && d.waiting === null), 'and what is held says why');

  await f.call('resume', { caller: human } as never);
  await settle(f);
  assert.deepEqual(f.got.a.slice(had + 1), ['urgent', 'early', 'directive']);
});

test('the others get one notice at the end, also for two agents at once, and it waits for one that still compacts', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  await f.report('c', 'start');
  await f.report('a', 'end');
  await f.report('a', 'end');
  await settle(f);
  assert.equal(notices(f).length, 1);
  assert.deepEqual(notices(f)[0]!.deliveries.map((d) => d.recipient).sort(), ['b', 'c']);
  assert.match(notices(f)[0]!.message.body, /^a has finished compacting its context and is back\. .*catch it up in one message/);
  assert.deepEqual([f.got.a.length, f.got.b.length, f.got.c.length], [0, 1, 0]);
  assert.equal((await f.send('b', ['c'], 'still away')).status, 'not_sent', 'handled separately');
  await f.report('c', 'end');
  await settle(f);
  assert.equal(notices(f).length, 2);
  assert.deepEqual([f.got.a.length, f.got.b.length, f.got.c.length], [1, 2, 1]);
});

test('at the time limit the wait ends and the notice says that no end was seen; a late end adds no second notice', async (t) => {
  const f = await fixture(t, 300);
  await f.report('a', 'start');
  await f.call('send', { caller: human, to: ['a'], body: 'directive' });
  await settle(f);
  assert.deepEqual(f.got.a, []);
  await until(() => f.got.a.length === 1);
  assert.equal(notices(f).length, 1);
  assert.match(notices(f)[0]!.message.body, /^The room hasn't seen a finish compacting its context/);
  await f.report('a', 'end');
  await settle(f);
  assert.equal(notices(f).length, 1);
  assert.deepEqual(f.got.a, ['directive']);
});

test('an agent that joins again in a new session while it compacts: the others are told, and what waited needs a new message', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  await f.call('send', { caller: human, to: ['a'], body: 'directive' });
  assert.equal((await f.send('b', ['a'], 'x')).status, 'not_sent');
  const now = '00000000-0000-4000-8000-0000000000aa';
  await f.call('join', { name: 'a', native: { harness: 'codex', sessionId: now, source: 'codex-env' }, expectedPrevious: { harness: 'codex', sessionId: IDS.a } } as never);
  await settle(f);
  assert.equal(notices(f).length, 1);
  assert.match(notices(f)[0]!.message.body, /^a is back in a new session/);
  assert.deepEqual(notices(f)[0]!.deliveries.map((d) => d.recipient).sort(), ['b', 'c']);
  assert.deepEqual(f.room.ledger.queued('a').map((d) => [d.waiting, d.held]), [['rebind_needed', true]]);
  assert.deepEqual(await f.report('a', 'end'), { recorded: false }, "the old session's end");
  assert.equal(notices(f).length, 1);
  assert.equal((await f.send('b', ['a'], 'x')).status, 'sent');
});

test('when the join cannot settle the old session, the others are still told once: at the time limit, or by the next join', async (t) => {
  for (const next of ['none', 'same session', 'third session']) {
    const f = await fixture(t, next === 'none' ? 700 : 60_000);
    await f.report('a', 'start');
    assert.equal((await f.send('b', ['a'], 'x')).status, 'not_sent');
    const now = { harness: 'codex', sessionId: '00000000-0000-4000-8000-0000000000aa', source: 'codex-env' };
    const enqueue = f.room.ledger.enqueue;
    const error = t.mock.method(console, 'error', () => {});
    f.room.ledger.enqueue = () => { throw new Error('disk full'); };
    await f.call('join', { name: 'a', native: now, expectedPrevious: { harness: 'codex', sessionId: IDS.a } } as never);
    f.room.ledger.enqueue = enqueue;
    assert.equal(error.mock.callCount(), 1);
    error.mock.restore();
    assert.equal(notices(f).length, 0);
    const third = { ...now, sessionId: '00000000-0000-4000-8000-0000000000ab' };
    if (next === 'same session') await f.call('join', { name: 'a', native: now } as never);
    else if (next === 'third session') {
      await assert.rejects(f.call('join', { name: 'a', native: third } as never), 'refused, and the notice goes out all the same');
      assert.equal(notices(f).length, 1);
      await f.call('join', { name: 'a', native: third, expectedPrevious: { harness: 'codex', sessionId: now.sessionId } } as never);
    } else await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual(notices(f).map((n) => [n.message.body.slice(0, 27), n.deliveries.map((d) => d.recipient).sort()]), [['a is back in a new session,', ['b', 'c']]]);
  }
});

test('a join that is refused leaves the compaction as it was', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  await assert.rejects(f.call('join', { name: 'a', native: { harness: 'codex', sessionId: '00000000-0000-4000-8000-0000000000aa', source: 'codex-env' } } as never));
  assert.equal((await f.send('b', ['a'], 'x')).status, 'not_sent');
  await f.report('a', 'end');
  assert.equal(notices(f).length, 1);
  assert.match(notices(f)[0]!.message.body, /^a has finished compacting/);
});

test('what waits survives a restart, and a failed save releases nothing and is tried again', async (t) => {
  const f = await fixture(t);
  await f.report('a', 'start');
  await f.call('send', { caller: human, to: ['a'], body: 'directive' });
  await f.restart();
  await settle(f);
  assert.deepEqual(f.got.a, []);
  assert.equal((await f.send('b', ['a'], 'x')).status, 'not_sent');

  // The notice fails after the new state was written: the whole change is undone, in memory too.
  const enqueue = f.room.ledger.enqueue.bind(f.room.ledger);
  f.room.ledger.enqueue = () => { throw new Error('disk full'); };
  await assert.rejects(f.report('a', 'end'), /disk full/);
  f.room.ledger.enqueue = enqueue;
  await settle(f);
  assert.deepEqual(f.got.a, []);
  assert.ok(f.room['compactions'].inProgress().length === 1);
  await f.report('a', 'end');
  await settle(f);
  assert.deepEqual(f.got.a, ['directive']);
  assert.equal(notices(f).length, 1);
});

test('a compaction that begins while a delivery is being prepared stops it', async (t) => {
  const f = await fixture(t);
  const adapter = (f.room['adapters'] as DeliveryAdapter[])[0]!;
  const probe = adapter.probe;
  adapter.probe = async (target) => { if (target.sessionId === IDS.a) { adapter.probe = probe; await f.report('a', 'start'); } return probe(target); };
  await f.call('send', { caller: human, to: ['a'], body: 'directive' });
  await settle(f);
  assert.deepEqual(f.got.a, []);
  await f.report('a', 'end');
  await settle(f);
  assert.deepEqual(f.got.a, ['directive']);
});
