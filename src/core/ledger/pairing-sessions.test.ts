import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { Ledger, type EnqueueInput } from './ledger.js';
import { InboxStore } from './inbox.js';
import { dump, ledgerFile, turnSession, V2_TARGET, writeVersion2Ledger } from './test-ledgers.js';

const scope = `codex:${V2_TARGET.sessionId}`;
const input = (overrides: Partial<EnqueueInput> = {}): EnqueueInput => ({
  sender: { name: 'human', kind: 'human', identity: { mode: 'human', source: 'tui' } }, senderScope: 'human', body: 'hello',
  requestedRecipients: ['astra'], recipients: [{ name: 'astra', target: V2_TARGET }], addressing: 'direct', ...overrides,
});
function tempRoot(t: TestContext): string {
  const root = mkdtempSync(path.join(tmpdir(), 'room-sessions-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 10 }));
  return root;
}
/** Run against one open ledger, closing it whatever happens, so the folder can be removed. */
function withLedger<T>(root: string, work: (ledger: Ledger) => T): T {
  const ledger = new Ledger(root);
  try { return work(ledger); } finally { ledger.close(); }
}
const without = (row: unknown): unknown => { const { pairing_session: _, ...rest } = row as Record<string, unknown>; return rest; };

test('a version 2 ledger upgrades with every row intact, all of it in pairing session 1', t => {
  const root = tempRoot(t); const file = writeVersion2Ledger(root, 250); const before = dump(file);
  withLedger(root, ledger => {
    const session = ledger.currentSession()!;
    assert.equal(session.seq, 1);
    assert.equal(session.startedAt, '2026-09-28T00:01:00.000Z', 'the session starts with its first message');
    const page = ledger.list(0, 1000);
    assert.equal(page.items.length, 250);
    assert.deepEqual(page.items.map(i => i.message.seq), Array.from({ length: 250 }, (_, i) => i + 1));
  });
  const after = dump(file);
  assert.equal(after.version, 3);
  for (const table of Object.keys(before.rows)) {
    if (table === 'sqlite_sequence') continue;
    assert.deepEqual(after.rows[table]!.map(without), before.rows[table], `${table} is unchanged`);
  }
  const ids = new Set([...after.rows['messages']!, ...after.rows['crossing_records']!].map(r => (r as { pairing_session: string }).pairing_session));
  assert.deepEqual([...ids], [(after.rows['pairing_sessions']![0] as { id: string }).id]);
  // The same upgraded file and a fresh one have the same structure, and the deliveries still point at the messages.
  const fresh = tempRoot(t); withLedger(fresh, () => {});
  const shape = (d: ReturnType<typeof dump>) => d.schema.map(s => { const o = s as { name: string; sql: string | null }; return [o.name, o.sql?.replace(/IF NOT EXISTS |"/g, '').replace(/\s+/g, ' ') ?? null]; });
  assert.deepEqual(shape(after), shape(dump(ledgerFile(fresh))));
  const db = new DatabaseSync(file); try { assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []); } finally { db.close(); }
});

test('an upgraded ledger still deduplicates against its history and keeps its snapshots; reopening changes nothing', t => {
  const root = tempRoot(t); const file = writeVersion2Ledger(root, 8);
  withLedger(root, ledger => {
    const old = ledger.read('m-old-4').message;
    const retry = ledger.enqueue(input({ body: old.body, replyTo: old.replyTo, clientMessageId: 'key-4' }));
    assert.equal(retry.deduplicated, true); assert.equal(retry.message.id, 'm-old-4');
    assert.equal(new InboxStore(ledger).uncovered(scope, 'token'), 6, 'one covered, one withdrawn');
  });
  const once = dump(file); withLedger(root, () => {});
  assert.deepEqual(dump(file), once);
});

test('order numbers continue from the old counter even when its last messages are gone', t => {
  const root = tempRoot(t); const file = writeVersion2Ledger(root, 5);
  const db = new DatabaseSync(file); db.exec("DELETE FROM deliveries WHERE message_id='m-old-5'; DELETE FROM messages WHERE id='m-old-5';"); db.close();
  withLedger(root, ledger => assert.equal(ledger.enqueue(input()).message.seq, 6));
});

test('an empty version 2 ledger, and a new one, open with session 1', t => {
  const root = tempRoot(t); writeVersion2Ledger(root, 0);
  withLedger(root, ledger => { assert.equal(ledger.currentSession()?.seq, 1); assert.equal(ledger.enqueue(input()).message.seq, 1); });
  withLedger(tempRoot(t), ledger => assert.equal(ledger.currentSession()?.seq, 1));
});

test('an upgrade that fails partway leaves the version 2 ledger exactly as it was', t => {
  const root = tempRoot(t); const file = writeVersion2Ledger(root, 20);
  // The messages are already rebuilt and the old table dropped when this makes the upgrade fail.
  const db = new DatabaseSync(file); db.exec('CREATE TABLE crossing_records_v3 (unexpected TEXT)'); db.close();
  const before = dump(file);
  assert.throws(() => new Ledger(root));
  assert.deepEqual(dump(file), before); assert.equal(before.version, 2);
  const fixed = new DatabaseSync(file); fixed.exec('DROP TABLE crossing_records_v3'); fixed.close();
  withLedger(root, ledger => assert.equal(ledger.list(0, 100).items.length, 20));
});

test('a newer ledger is refused without being changed', t => {
  const root = tempRoot(t); withLedger(root, () => {});
  const db = new DatabaseSync(ledgerFile(root)); db.exec('PRAGMA user_version = 4'); db.close();
  assert.throws(() => new Ledger(root), { code: 'unsupported_version' });
});

test('every ledger read sees only the open session', t => {
  const root = tempRoot(t);
  withLedger(root, ledger => {
    const hold = { holdMs: 60_000, batchHeld: true, batchMaxHoldMs: 60_000 };
    const old = ledger.enqueue(input({ body: 'old', clientMessageId: 'same', ...hold }));
    const token = new InboxStore(ledger).envelopeToken(scope, old.message.id);
    ledger.setInboxDisplay(scope, token);
    ledger.setRoomState({ paused: false, pausedAt: null, stopRequestId: old.message.id });
    assert.equal(ledger.roomState().stopRequestId, old.message.id);
    turnSession(ledger.file, true);

    assert.equal(ledger.currentSession()!.seq, 2);
    assert.deepEqual(ledger.list(0, 10), { items: [], lastSeq: 0, hasMore: false });
    assert.deepEqual(ledger.list(null, 10).items, []);
    assert.throws(() => ledger.read(old.message.id), { code: 'not_found' });
    assert.deepEqual(ledger.deliveries(old.message.id), []);
    assert.equal(ledger.findDelivery(old.message.id, 'astra'), null);
    assert.throws(() => ledger.delivery(old.message.id, 'astra'), { code: 'not_found' });
    assert.deepEqual(ledger.queued(), []); assert.deepEqual(ledger.queued('astra'), []);
    assert.deepEqual(ledger.kickQueued(V2_TARGET), []);
    assert.deepEqual(ledger.relabelQueued('astra', 'nova', V2_TARGET, false), []);
    assert.throws(() => ledger.withdraw('human', old.message.id), { code: 'not_found' });
    assert.deepEqual(ledger.inbox(scope), []);
    assert.equal(ledger.crossing(token, scope, 'snapshot'), null);
    assert.equal(new InboxStore(ledger).uncovered(scope, token), null, 'a snapshot of an ended session is no coverage at all');
    assert.throws(() => new InboxStore(ledger).review(scope, { snapshot: token }), { code: 'bad_request' });
    assert.equal(ledger.roomState().stopRequestId, null);
    assert.throws(() => ledger.enqueue(input({ replyTo: old.message.id })), { code: 'not_found' });

    // The same client key is a new message here, joins no burst of the old session, and the numbers go on rising.
    assert.equal(ledger.findRetry(input({ body: 'old', clientMessageId: 'same' })), null);
    const next = ledger.enqueue(input({ body: 'old', clientMessageId: 'same', ...hold }));
    assert.equal(next.deduplicated, false); assert.notEqual(next.message.id, old.message.id);
    assert.equal(next.message.seq, old.message.seq + 1);
    assert.notEqual(next.deliveries[0]!.burst!.id, old.deliveries[0]!.burst!.id);
    assert.deepEqual(ledger.queued().map(d => d.messageId), [next.message.id]);
    assert.equal(ledger.enqueue(input({ body: 'old', clientMessageId: 'same' })).message.id, next.message.id, 'still deduplicated within its session');
  });
});

test('an attempt cut short in an ended session can still be settled', t => {
  withLedger(tempRoot(t), ledger => {
    const old = ledger.enqueue(input()).message; const at = new Date().toISOString();
    ledger.updateDelivery(old.id, 'astra', d => { d.attempts.push({ n: 1, startedAt: at, finishedAt: null, outcome: 'in_flight', evidence: null, error: null }); });
    turnSession(ledger.file, true);
    assert.deepEqual(ledger.unfinishedAttempts().map(d => d.messageId), [old.id]);
    assert.equal(ledger.updateDelivery(old.id, 'astra', d => { d.state = 'uncertain'; d.attempts[0]!.outcome = 'uncertain'; d.attempts[0]!.finishedAt = at; }).state, 'uncertain');
  });
});

test('with no session open the ledger holds nothing live, accepts nothing, and stays closed when reopened', t => {
  const root = tempRoot(t);
  withLedger(root, ledger => {
    ledger.enqueue(input()); turnSession(ledger.file, false);
    assert.equal(ledger.currentSession(), null);
    assert.deepEqual(ledger.list(0, 10).items, []); assert.deepEqual(ledger.queued(), []);
    assert.throws(() => ledger.enqueue(input()), { code: 'room_closed' });
    assert.throws(() => ledger.putCrossing('x', scope, 'snapshot', {}), { code: 'room_closed' });
  });
  withLedger(root, ledger => assert.equal(ledger.currentSession(), null));
  assert.equal(dump(ledgerFile(root)).rows['messages']!.length, 1);
});

test('two sessions are never open at once', t => {
  const root = tempRoot(t); withLedger(root, () => {});
  const db = new DatabaseSync(ledgerFile(root));
  try { assert.throws(() => db.exec("INSERT INTO pairing_sessions(id,started_at) VALUES('second','now')"), /UNIQUE/); } finally { db.close(); }
});

test('a cold review uses the last explicit skip across restart, never the display or a rolled-back skip', t => {
  const root = tempRoot(t);
  const baseline = withLedger(root, ledger => {
    const store = new InboxStore(ledger);
    ledger.enqueue(input({ body: 'first' }));
    const first = store.review(scope, { baseline: { reason: 'start here' } });
    ledger.enqueue(input({ body: 'second' }));
    const latest = store.review(scope, { baseline: { reason: 'resume here' } });
    assert.equal(store.uncovered(scope, first.snapshot), 1);
    assert.equal(latest.baseline?.exemptedCount, 2);
    assert.ok(ledger.crossing(first.baseline!.attemptId, scope, 'baseline'));
    ledger.enqueue(input({ body: 'after the cutoff' }));
    assert.throws(() => ledger.transaction(() => {
      store.review(scope, { baseline: { reason: 'rolled back' } });
      throw new Error('abort outer transaction');
    }), /abort outer transaction/);
    const displayed = store.review(scope, { snapshot: latest.snapshot });
    assert.equal(store.uncovered(scope, displayed.snapshot), 0);
    return latest.snapshot;
  });
  withLedger(root, ledger => {
    const store = new InboxStore(ledger);
    ledger.enqueue(input({ body: 'after restart' }));
    const page = store.review(scope, { limit: 1 });
    assert.equal(page.baseline, undefined);
    assert.equal(page.savedBaselineCount, 2);
    assert.equal(page.remaining, 1);
    assert.equal(page.items[0]?.kind === 'full_message' && page.items[0].value.message.body, 'after the cutoff');
    assert.equal(store.uncovered(scope, baseline), 2);
    assert.throws(() => store.review(scope, { cursor: page.nextCursor! }), /does not match/);
    const next = store.review(scope, { snapshot: page.snapshot, cursor: page.nextCursor! });
    assert.equal(next.items[0]?.kind === 'full_message' && next.items[0].value.message.body, 'after restart');
    assert.equal(next.remaining, 0);
    assert.equal(next.savedBaselineCount, undefined);
    assert.throws(() => store.review(scope, { snapshot: 'invalid' }), /Invalid inbox snapshot/);
  });
});

test('closing the pairing session clears the saved skip even for the same native session', t => {
  withLedger(tempRoot(t), ledger => {
    const store = new InboxStore(ledger);
    ledger.enqueue(input({ body: 'old session' }));
    const old = store.review(scope, { baseline: { reason: 'skip history' } });
    const intent = { session: ledger.currentSession()!.id, requestedAt: new Date().toISOString(), agents: ['astra'], farewellId: null };
    ledger.putSessionEnd(intent);
    ledger.closeSession(intent, []);
    ledger.openSession();
    ledger.enqueue(input({ body: 'new session' }));
    const page = store.review(scope);
    assert.equal(page.items.length, 1);
    assert.equal(page.items[0]?.kind === 'full_message' && page.items[0].value.message.body, 'new session');
    assert.deepEqual(store.snapshot(scope, page.snapshot)?.exempted, []);
    assert.equal(store.snapshot(scope, old.snapshot), null);
  });
});
