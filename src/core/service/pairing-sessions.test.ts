import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { startServer } from '../../ipc/server.js';
import { RoomClient } from '../../ipc/client.js';
import { joinParticipant } from '../registry/registry.js';
import { turnSession } from '../ledger/test-ledgers.js';
import type { DeliveryAdapter, SubmitRequest } from '../../contracts/adapter.js';
import type { Caller, RoomEvent } from '../../contracts/ipc.js';

const a = '00000000-0000-4000-8000-000000000001', b = '00000000-0000-4000-8000-000000000002';
const human = { kind: 'human' as const };
const agent = (sessionId: string): Caller => ({ kind: 'agent', native: { harness: 'codex', sessionId, source: 'codex-env' }, declaredName: null });

/** A running room with two agents whose first session has ended and whose second is open. `offline` keeps messages queued. */
async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'room-sessions-'));
  await joinParticipant(root, 'astra', { harness: 'codex', session_id: a });
  await joinParticipant(root, 'nova', { harness: 'codex', session_id: b });
  const sent: SubmitRequest[] = []; const state = { offline: true };
  const adapter: DeliveryAdapter = {
    harness: 'codex', maxEnvelopeChars: 24000,
    probe: async () => ({ liveness: state.offline ? 'offline' : 'online', activity: 'idle' }),
    submit: async request => { sent.push(request); return { status: 'submitted', evidence: { kind: 'codex-queue', nativeId: 'n' } }; },
  };
  const server = await startServer(root, { adapters: [adapter] });
  const client = await RoomClient.connect(root, { client: 'cli', autoStart: false });
  t.after(async () => { client.close(); await server.close(); await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
  await client.request('settings_update', { caller: human, patch: { deliveryHoldMs: 0 } });
  return { root, server, client, sent, state, ledger: server.service.ledger, turn: () => turnSession(server.service.ledger.file, true) };
}

test('reads, replay, deliveries, retry and withdraw answer for the open session only', async t => {
  const { root, server, client, turn } = await setup(t);
  const old = await client.request('send', { caller: human, to: ['astra'], body: 'old work' });
  await server.service.dispatcher.idle();
  turn();
  assert.deepEqual((await client.request('read', { afterSeq: 0 })).items, []);
  await assert.rejects(client.request('read', { messageId: old.message.id }), { code: 'not_found' });
  await assert.rejects(client.request('deliveries', { messageId: old.message.id }), { code: 'not_found' });
  await assert.rejects(client.request('retry', { caller: human, messageId: old.message.id, recipient: 'astra' }), { code: 'not_found' });
  await assert.rejects(client.request('withdraw', { caller: human, messageId: old.message.id }), { code: 'not_found' });
  assert.deepEqual((await client.request('who', {})).participants.map(p => p.pending), [0, 0]);

  const next = await client.request('send', { caller: human, to: ['astra'], body: 'new work' });
  const tui = await RoomClient.connect(root, { client: 'tui', autoStart: false }); t.after(() => tui.close());
  const events: RoomEvent[] = []; tui.onEvent(e => events.push(e));
  const replayed = await tui.request('subscribe', { afterSeq: 0 });
  assert.deepEqual(events.flatMap(e => e.type === 'message.created' ? [e.message.id] : []), [next.message.id]);
  assert.equal(replayed.lastSeq, next.message.seq);
});

test('an old snapshot never passes the guard, even in a session with nothing to read', async t => {
  const { client, turn } = await setup(t);
  const page = await client.request('inbox', { caller: agent(a) });
  const send = { caller: agent(a), to: ['human'], body: 'done' };
  assert.equal((await client.request('guarded_send', { ...send, snapshot: page.snapshot })).status, 'sent');
  turn();
  const refused = await client.request('guarded_send', { ...send, snapshot: page.snapshot });
  assert.equal(refused.status, 'not_sent'); if (refused.status !== 'not_sent') return;
  assert.equal(refused.reason, 'snapshot_invalid'); assert.deepEqual(refused.inbox.items, []);
  assert.equal((await client.request('guarded_send', { ...send, snapshot: refused.inbox.snapshot })).status, 'sent');
});

test('what was queued in an ended session is never delivered; pause and resume leave it alone', async t => {
  const { server, client, sent, state, ledger, turn } = await setup(t);
  const old = await client.request('send', { caller: human, to: ['astra'], body: 'old work' });
  await client.request('pause', { caller: human });
  await server.service.dispatcher.idle();
  const stop = (await client.request('who', {})).room.stopRequestId; assert.ok(stop);
  turn();
  assert.equal((await client.request('who', {})).room.stopRequestId, null);
  await client.request('resume', { caller: human });
  state.offline = false;
  const next = await client.request('send', { caller: human, to: ['astra'], body: 'new work' });
  await server.service.dispatcher.idle();
  assert.deepEqual(sent.map(s => s.messageId), [next.message.id]);
  assert.equal(ledger.unfinishedAttempts().length, 0);
  assert.ok(old.message.seq < next.message.seq);
});
