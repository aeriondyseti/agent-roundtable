// 008.03: an agy agent's join from its shell hands the service a delivery address and scoped token (ADR-0023).
// The token lives in memory only (invariant 6); after a restart the participant needs a rejoin, and its deliveries
// wait, held, until the same session joins again (never redirected, invariant 5).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoomService } from './service.js';
import type { AgyConversationResult } from '../../adapters/agy/index.js';
import { fakeAgy } from '../../adapters/agy/fake-agy.js';
import type { Method, Params, Result, RequestFrame, RoomEvent } from '../../contracts/ipc.js';

const CONV = '3563e98e-a0f7-4f51-8e2f-d8a3ee0582b0';
const TOKEN = 'secret-token-0123456789abcdef-012345';
const native = { harness: 'agy' as const, sessionId: CONV, source: 'agy-env' as const };
const handoff = { address: 'localhost:51656', token: TOKEN, version: 'cli-1.5.20' };

async function call<M extends Method>(room: RoomService, method: M, params: Params<M>): Promise<Result<M>> {
  return (await room.handle({ v: 1, type: 'request', id: 'test', method, params } as RequestFrame, 'cli')) as Result<M>;
}
async function agyAdapter(t: TestContext, probe: AgyConversationResult = { status: 'ok', runState: 'RUN_STATE_IDLE' }) {
  return (await fakeAgy(t, { probe })).adapter;
}
async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'vp-agy-join-'));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  return root;
}
/** Every file the room wrote, as text, to search for the token. */
async function everythingOnDisk(dir: string): Promise<string> {
  let all = '';
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) all += (await readFile(join(entry.parentPath, entry.name))).toString('latin1');
  }
  return all;
}

test('an agy join with its handoff binds the session; the token is never written, returned or published', async (t) => {
  const root = await fixture(t);
  const room = new RoomService(root, [await agyAdapter(t)]);
  const events: RoomEvent[] = [];
  room.onEvent((e) => events.push(e));
  try {
    const res = await call(room, 'join', { name: 'agy1', native, handoff });
    assert.deepEqual(res.registration, { name: 'agy1', harness: 'agy', sessionId: CONV });
    assert.doesNotMatch(JSON.stringify(res), new RegExp(TOKEN));
    assert.doesNotMatch(JSON.stringify(events), new RegExp(TOKEN));
    await call(room, 'send', { caller: { kind: 'human' }, to: ['agy1'], body: 'hello' });
  } finally {
    await room.close();
  }
  const disk = await everythingOnDisk(root);
  assert.match(disk, /agy1/, 'the search reads the room files');
  assert.doesNotMatch(disk, new RegExp(TOKEN), 'no file under the room holds the token (session.toml, the ledger)');
});

test('a handoff that does not verify refuses the join and writes nothing', async (t) => {
  const root = await fixture(t);
  const room = new RoomService(root, [await agyAdapter(t, { status: 'unauthenticated', detail: 'HTTP 401' })]);
  try {
    await assert.rejects(call(room, 'join', { name: 'agy1', native, handoff }), /did not confirm this conversation/);
    await assert.rejects(call(room, 'join', { name: 'agy1', native, handoff: { ...handoff, version: 'cli-9.9.9' } }), /not qualified/);
    assert.equal((await call(room, 'who', {})).participants.some((p) => p.name === 'agy1'), false);
  } finally {
    await room.close();
  }
});

test('after a service restart an agy participant needs a rejoin; its deliveries wait held, then a fresh handoff releases them', async (t) => {
  const root = await fixture(t);
  const first = new RoomService(root, [await agyAdapter(t)]);
  try {
    await call(first, 'join', { name: 'agy1', native, handoff });
  } finally {
    await first.close();
  }
  // A new service holds no handoff: the token was in the old process's memory only.
  const room = new RoomService(root, [await agyAdapter(t)], { sendHoldMs: 0 });
  try {
    room.dispatcher.start();
    const sent = await call(room, 'send', { caller: { kind: 'human' }, to: ['agy1'], body: 'are you there?' });
    await room.dispatcher.idle();
    const waiting = room.ledger.findDelivery(sent.message.id, 'agy1')!;
    assert.equal(waiting.state, 'queued', 'never reported as delivered or failed');
    assert.equal(waiting.waiting, 'rebind_needed');
    assert.equal(waiting.held, true);
    await call(room, 'join', { name: 'agy1', native, handoff });
    const released = room.ledger.findDelivery(sent.message.id, 'agy1')!;
    assert.equal(released.held, false, 'the same session joined again: its waiting delivery is released');
    assert.equal(released.waiting, null);
    assert.deepEqual(released.target, { harness: 'agy', sessionId: CONV }, 'never redirected');
    // A join without a handoff (the MCP path) binds the name but releases nothing.
    await call(room, 'join', { name: 'agy1', native: { ...native, source: 'agy-mcp-meta' } });
  } finally {
    await room.close();
  }
});

test('a harness without a handoff hook refuses one', async (t) => {
  const root = await fixture(t);
  const room = new RoomService(root, []);
  try {
    await assert.rejects(
      call(room, 'join', { name: 'astra', native: { harness: 'codex', sessionId: CONV, source: 'codex-env' }, handoff }),
      /A codex join takes no delivery handoff/,
    );
  } finally {
    await room.close();
  }
});

test('review J2: a rejoin while the room is paused keeps the waiting deliveries held', async (t) => {
  const root = await fixture(t);
  const first = new RoomService(root, [await agyAdapter(t)]);
  try {
    await call(first, 'join', { name: 'agy1', native, handoff });
  } finally {
    await first.close();
  }
  const room = new RoomService(root, [await agyAdapter(t)], { sendHoldMs: 0 });
  try {
    room.dispatcher.start();
    const sent = await call(room, 'send', { caller: { kind: 'human' }, to: ['agy1'], body: 'later' });
    await room.dispatcher.idle();
    assert.equal(room.ledger.findDelivery(sent.message.id, 'agy1')!.waiting, 'rebind_needed');
    await call(room, 'pause', { caller: { kind: 'human' } });
    await call(room, 'join', { name: 'agy1', native, handoff });
    const d = room.ledger.findDelivery(sent.message.id, 'agy1')!;
    assert.equal(d.waiting, null, 'no longer waiting for a rejoin');
    assert.equal(d.held, true, 'but still held by the pause');
  } finally {
    await room.close();
  }
});

test('a joined agy participant gets its message through its own agy process, with its address and token in the environment only', async (t) => {
  const root = await fixture(t);
  const fake = await fakeAgy(t);
  const room = new RoomService(root, [fake.adapter], { sendHoldMs: 0 });
  try {
    room.dispatcher.start();
    await call(room, 'join', { name: 'agy1', native, handoff });
    const sent = await call(room, 'send', { caller: { kind: 'human' }, to: ['agy1'], body: 'hello "agy" ✓' });
    await room.dispatcher.idle();
    const d = room.ledger.findDelivery(sent.message.id, 'agy1')!;
    assert.equal(d.state, 'submitted');
    assert.deepEqual(d.attempts.map((a) => a.evidence), [{ kind: 'agy-agentapi', recipientId: CONV }]);
    const runs = await fake.runs();
    assert.equal(runs.length, 1);
    assert.deepEqual(runs[0]!.argv.slice(0, 3), ['agentapi', 'send-message', CONV]);
    assert.match(runs[0]!.argv[3]!, /hello "agy" ✓/);
    assert.equal(runs[0]!.env.ANTIGRAVITY_CSRF_TOKEN, TOKEN);
    assert.equal(runs[0]!.env.ANTIGRAVITY_LS_ADDRESS, 'localhost:51656');
    assert.doesNotMatch(JSON.stringify(runs[0]!.argv), new RegExp(TOKEN), 'never in argv');
    assert.doesNotMatch(await everythingOnDisk(root), new RegExp(TOKEN), 'never on disk');
  } finally {
    await room.close();
  }
});
