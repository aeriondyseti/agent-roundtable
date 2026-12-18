import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UsageSnapshot } from '../../contracts/domain.js';
import type { NativeEvidence, RoomEvent } from '../../contracts/ipc.js';
import { RoomClient } from '../../ipc/client.js';
import { startServer } from '../../ipc/server.js';
import { roomGitEnvironment } from '../registry/root.js';
import { compactingText } from '../../presentation/compacting.js';
import { CompactionStates, type CompactingByScope } from './compaction-state.js';

const at = (s: number) => new Date(Date.parse('2026-12-18T10:00:00Z') + s * 1000).toISOString();

function setup() {
  const store: { states: CompactingByScope | null; now: number } = { states: null, now: 0 };
  const create = () => new CompactionStates({ load: () => structuredClone(store.states), save: (s) => { store.states = structuredClone(s); }, limitMs: 180_000, now: () => new Date(at(store.now)) });
  return { store, create };
}

test('a compaction ends by its report, by its transcript record or by the limit, and the state says which', () => {
  const { store, create } = setup();
  const c = create();
  assert.equal(c.get('claude:a'), undefined, 'no report: not known, not "not compacting"');
  c.started('claude:a');
  assert.deepEqual(c.get('claude:a'), { since: at(0) });
  store.now = 30;
  c.ended('claude:a');
  assert.deepEqual(c.get('claude:a'), { since: null, ended: { startedAt: at(0), at: at(30), by: 'report' } });

  store.now = 100;
  c.started('claude:a');
  assert.deepEqual(c.get('claude:a'), { since: at(100), ended: { startedAt: at(0), at: at(30), by: 'report' } });
  c.recorded('claude:a', at(29));
  assert.equal(c.get('claude:a')!.since, at(100), 'the record of an earlier compaction');
  c.recorded('claude:a', at(140));
  assert.deepEqual(c.get('claude:a'), { since: null, ended: { startedAt: at(100), at: at(140), by: 'transcript' } });
  store.now = 141;
  c.ended('claude:a');
  assert.equal(c.get('claude:a')!.ended!.by, 'transcript', 'the late report ends nothing twice');
  c.ended('claude:c');
  assert.deepEqual(c.get('claude:c'), { since: null, ended: { at: at(141), by: 'report' } }, 'an end whose start was missed');
  c.recorded('claude:b', at(140));
  assert.equal(c.get('claude:b'), undefined);

  store.now = 200;
  c.started('claude:a');
  store.now = 300;
  c.started('claude:b');
  assert.equal(c.nextLimit()!.toISOString(), at(380));
  store.now = 379;
  c.expire();
  assert.deepEqual(c.inProgress(), ['claude:a', 'claude:b']);
  store.now = 380;
  c.expire();
  assert.deepEqual(c.inProgress(), ['claude:b']);
  assert.deepEqual(c.get('claude:a'), { ended: { startedAt: at(200), at: at(380), by: 'time_limit' } }, 'whether it still compacts is not known');
  assert.deepEqual(create().get('claude:b'), { since: at(300) }, 'kept across a restart');
  assert.equal(create().nextLimit()!.toISOString(), at(480));

  // Past the limit, a real end still counts, whichever way it is seen; an earlier compaction's record doesn't.
  for (const [by, see] of [['report', (s: CompactionStates) => { store.now = 400; s.ended('claude:a'); }], ['transcript', (s: CompactionStates) => s.recorded('claude:a', at(400))]] as const) {
    const late = create();
    late.recorded('claude:a', at(199));
    assert.equal(late.get('claude:a')!.ended!.by, 'time_limit');
    see(late);
    assert.deepEqual(late.get('claude:a'), { since: null, ended: { startedAt: at(200), at: at(400), by } });
    store.states = { ...store.states, 'claude:a': { ended: { startedAt: at(200), at: at(380), by: 'time_limit' } } };
  }
});

const A = '01a0e605-bbbb-7000-8000-000000000001', B = '01a0e605-bbbb-7000-8000-000000000002', C = '01a0e605-bbbb-7000-8000-000000000003';
const hook = (sessionId: string): NativeEvidence => ({ harness: 'claude', sessionId, source: 'claude-hook' });

test('integration: reports change only what the room shows, survive a restart, and end at the latest with the limit', { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt-compacting-'));
  execFileSync('git', ['init', '-q', root], { env: roomGitEnvironment(process.env), windowsHide: true });
  const ends = new Map<string, string>();
  const observer = { exportCursors: () => [], restoreCursors: () => {},
    snapshot: async (t: { sessionId: string }): Promise<UsageSnapshot> => ({ source: 'claude-transcript', status: 'ok', observedAt: at(0), cumulative: null, context: null, compaction: { lastAt: ends.get(t.sessionId) ?? null, recentAutomatic: [] } }) };
  const before = { limit: process.env['ROUNDTABLE_COMPACTION_LIMIT_MS'], refresh: process.env['ROUNDTABLE_PARTICIPANT_REFRESH_MS'] };
  const start = async (limitMs: number) => {
    process.env['ROUNDTABLE_COMPACTION_LIMIT_MS'] = String(limitMs);
    process.env['ROUNDTABLE_PARTICIPANT_REFRESH_MS'] = '50';
    const running = await startServer(root, { adapters: [], monitor: { observer, intervalMs: 40 } });
    return { running, client: await RoomClient.connect(root, { client: 'cli', autoStart: false }) };
  };
  let room = await start(60_000);
  const who = async (name: string) => (await room.client.request('who', {})).participants.find((p) => p.name === name)!;
  const until = async (name: string, done: (by: string | undefined) => boolean) => {
    for (const deadline = Date.now() + 8000; !done((await who(name)).compacting?.ended?.by); await new Promise((r) => setTimeout(r, 25))) assert.ok(Date.now() < deadline, 'timed out');
  };
  try {
    for (const [name, sessionId] of [['a', A], ['b', B]] as const) await room.client.request('join', { name, native: { harness: 'claude', sessionId, source: 'claude-ancestry' } });
    const events: RoomEvent[] = [];
    room.client.onEvent((e) => events.push(e));
    await room.client.request('subscribe', {});
    assert.equal('compacting' in (await who('a')), false, 'unknown until a hook reports');
    assert.deepEqual(await room.client.request('compaction_report', { native: hook(C), phase: 'start' }), { recorded: false }, 'not in the room');
    assert.deepEqual(await room.client.request('compaction_report', { native: hook(A), phase: 'start' }), { recorded: true });
    const started = (await who('a')).compacting!;
    assert.ok(started.since);
    assert.equal((await who('b')).compacting, undefined);
    assert.ok(events.some((e) => e.type === 'participant.updated' && e.participant.compacting?.since === started.since));
    assert.equal((await room.client.request('read', {})).items.length, 0, 'a report posts nothing');

    // A hook's evidence is for reports only, and only the hook command reports.
    await assert.rejects(room.client.request('inbox', { caller: { kind: 'agent', native: hook(A), declaredName: null } }), /Identity source/);
    await assert.rejects(room.client.request('compaction_report', { native: { ...hook(A), source: 'claude-ancestry' }, phase: 'start' }), /Identity source/);
    const mcp = await RoomClient.connect(root, { client: 'mcp', autoStart: false });
    await assert.rejects(mcp.request('compaction_report', { native: hook(A), phase: 'end' }), /compaction-hook/);
    mcp.close();

    room.client.close();
    await room.running.close();
    room = await start(60_000);
    assert.deepEqual((await who('a')).compacting, started, 'a restart keeps it');
    ends.set(A, new Date(Date.now() + 1000).toISOString());
    await until('a', (by) => by === 'transcript');
    const notices = (await room.client.request('read', {})).items.filter((i) => i.message.kind === 'system');
    assert.equal(notices.length, 1, 'the others are told, once (013.02)');
    assert.match(notices[0]!.message.body, /^a has finished compacting/);
    assert.deepEqual(notices[0]!.deliveries.map((d) => d.recipient), ['b']);

    await room.client.request('compaction_report', { native: hook(B), phase: 'start' });
    await room.client.request('compaction_report', { native: hook(B), phase: 'end' });
    assert.equal((await who('b')).compacting!.ended!.by, 'report');
    const seen: RoomEvent[] = [];
    room.client.onEvent((e) => seen.push(e));
    await room.client.request('subscribe', {});
    await new Promise((r) => setTimeout(r, 400));
    assert.ok(seen.filter((e) => e.type === 'participant.updated').length <= 2, 'about ten passes later, an ended compaction is no news');

    room.client.close();
    await room.running.close();
    room = await start(200);
    await room.client.request('compaction_report', { native: hook(B), phase: 'start' });
    await until('b', (by) => by === 'time_limit');
    assert.equal('since' in (await who('b')).compacting!, false, 'not known, which is not the same as not compacting');
    assert.equal(compactingText(await who('b')), 'compaction end not seen');
    await room.client.request('compaction_report', { native: hook(B), phase: 'end' });
    assert.deepEqual([(await who('b')).compacting!.since, (await who('b')).compacting!.ended!.by], [null, 'report'], 'a late report still counts');

    // A failed save doesn't switch the limit off, and after a restart another agent's report doesn't bring it forward.
    const service = room.running.service as unknown as { ledger: { putCursor(name: string, value: unknown): void }; compactionLimitFrom: number };
    const save = service.ledger.putCursor.bind(service.ledger);
    let failures = 0;
    await room.client.request('compaction_report', { native: hook(B), phase: 'start' });
    service.ledger.putCursor = (name, value) => { if (name === 'compacting' && failures++ === 0) throw new Error('database is locked'); save(name, value); };
    await until('b', (by) => by === 'time_limit');
    assert.ok(failures >= 2, 'it tried again');
    await room.client.request('compaction_report', { native: hook(B), phase: 'start' });
    service.compactionLimitFrom = Date.now() + 1_500;
    await room.client.request('compaction_report', { native: hook(A), phase: 'start' });
    await new Promise((r) => setTimeout(r, 600));
    assert.ok((await who('b')).compacting!.since, 'past the limit, but the first observations come first');
    await until('b', (by) => by === 'time_limit');
  } finally {
    for (const [k, v] of [['ROUNDTABLE_COMPACTION_LIMIT_MS', before.limit], ['ROUNDTABLE_PARTICIPANT_REFRESH_MS', before.refresh]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    room.client.close();
    await room.running.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
