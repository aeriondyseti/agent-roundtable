import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DeliveryAdapter } from '../../contracts/adapter.js';
import type { CompactionSample, ParticipantState, UsageSnapshot } from '../../contracts/domain.js';
import type { RoomEvent } from '../../contracts/ipc.js';
import { RoomClient } from '../../ipc/client.js';
import { startServer } from '../../ipc/server.js';
import { roomGitEnvironment } from '../registry/root.js';
import { ContextWarnings, type ContextWarningDeps, type LearnedSizes, type WarnedFills } from './context-warning.js';

const at = (min: number) => new Date(Date.parse('2026-12-18T10:00:00Z') + min * 60_000).toISOString();
const MODEL = 'claude-opus-5-5';
const auto = (min: number, tokens: number, model = MODEL): CompactionSample => ({ at: at(min), tokens, model });
interface Reading { used: number; at: number; lastAt?: string | null; autos?: CompactionSample[]; status?: UsageSnapshot['status']; model?: string | undefined }
const usage = (r: Reading): UsageSnapshot => ({
  source: 'claude-transcript', status: r.status ?? 'ok', observedAt: at(r.at), cumulative: null,
  context: { usedTokens: r.used, limitTokens: 1_000_000, percent: r.used / 10_000 },
  compaction: { ...('model' in r ? {} : { model: MODEL }), lastAt: r.lastAt ?? null, recentAutomatic: r.autos ?? [] },
});
const person = (u: UsageSnapshot | null, sessionId = 's1'): ParticipantState => ({ name: 'fable', harness: 'claude', sessionId, liveness: 'online', livenessCheckedAt: null, activity: 'busy', pending: 0, usage: u });

function setup(over: Partial<ContextWarningDeps> = {}) {
  const store: { sizes: LearnedSizes | null; warned: WarnedFills | null; percent: number; posts: string[] } = { sizes: null, warned: null, percent: 90, posts: [] };
  const create = () => new ContextWarnings({
    loadSizes: () => structuredClone(store.sizes), saveSizes: (s) => { store.sizes = structuredClone(s); },
    loadWarned: () => structuredClone(store.warned), configuredSizes: {}, percent: async () => store.percent,
    notify: async (p, text, warned) => { store.posts.push(text(p.name)); store.warned = structuredClone(warned); return true; },
    ...over,
  });
  const see = async (w: ContextWarnings, r: Reading, sessionId?: string) => {
    const p = w.annotate(person(usage(r), sessionId));
    await w.observed(p);
    return p.usage!.context!.compactsAt;
  };
  return { store, create, see };
}

test('one warning per fill-up: not again while readings move around the threshold, but again after a compaction', async () => {
  const { store, create, see } = setup();
  const w = create();
  const first = { lastAt: at(0), autos: [auto(0, 368_000)] };
  await see(w, { used: 100_000, at: 1, ...first });
  await see(w, { used: 331_000, at: 2, ...first });
  assert.equal(store.posts.length, 0, '89% of 368,000');
  await see(w, { used: 332_000, at: 3, ...first });
  assert.deepEqual(store.posts.length, 1);
  assert.match(store.posts[0]!, /^fable is close to compacting its context: it is at 90% of the size/);
  await see(w, { used: 320_000, at: 4, ...first });
  await see(w, { used: 350_000, at: 5, ...first });
  assert.equal(store.posts.length, 1);
  const second = { lastAt: at(6), autos: [auto(0, 368_000), auto(6, 367_000)] };
  await see(w, { used: 367_000, at: 5.9, ...second });
  assert.equal(store.posts.length, 1, 'the full reading from before the compaction, seen just after it');
  await see(w, { used: 60_000, at: 7, ...second });
  await see(w, { used: 340_000, at: 8, ...second });
  assert.equal(store.posts.length, 2);
});

test('a restart sends no repeat, and neither a restart nor a join warns about a reading from before it', async () => {
  const { store, create, see } = setup();
  const compaction = { lastAt: at(0), autos: [auto(0, 368_000)] };
  const near = { used: 360_000, ...compaction };
  const w = create();
  await see(w, { ...near, at: 1 });
  await see(w, { ...near, at: 1 });
  assert.equal(store.posts.length, 0, 'the first reading seen may be old');
  await see(w, { ...near, at: 2 });
  assert.equal(store.posts.length, 1);
  const restarted = create();
  await see(restarted, { ...near, at: 3 });
  await see(restarted, { ...near, at: 4 });
  assert.equal(store.posts.length, 1);
  await see(restarted, { ...near, at: 5 }, 's2');
  restarted.joined('claude', 's2');
  await see(restarted, { ...near, at: 6 }, 's2');
  assert.equal(store.posts.length, 1, 'read between leaving and joining again');
  await see(restarted, { ...near, at: 7 }, 's2');
  assert.equal(store.posts.length, 2);
});

test('no size, no model, a stale reading or a threshold of 0: no warning', async () => {
  const { store, create, see } = setup();
  const w = create();
  assert.equal(await see(w, { used: 999_000, at: 1 }), undefined, 'unknown, never the model limit');
  await see(w, { used: 999_000, at: 2 });
  const known = { used: 360_000, lastAt: at(0), autos: [auto(0, 368_000)] };
  assert.equal(await see(w, { ...known, at: 3, model: undefined }), undefined);
  await see(w, { ...known, at: 4, status: 'stale' });
  store.percent = 0;
  await see(w, { ...known, at: 5 });
  assert.equal(store.posts.length, 0);
  const none = person(null);
  assert.equal(w.annotate(none), none);
  await w.observed(none);
  store.percent = 90;
  await see(w, { ...known, at: 6 });
  assert.equal(store.posts.length, 1, 'turning it back on warns');
});

test('sizes: the session first, then the model; the largest of three recent ones; kept across restarts; configuration wins', async () => {
  const { store, create, see } = setup();
  const w = create();
  assert.equal(await see(w, { used: 1, at: 9, autos: [auto(1, 966_000)] }, 'big'), 966_000);
  assert.equal(await see(w, { used: 1, at: 9 }, 'new'), 966_000, 'another session of the model');
  assert.equal(await see(w, { used: 1, at: 9, autos: [auto(2, 368_000), auto(3, 210_000)] }, 'small'), 368_000, 'its own count first');
  assert.equal(await see(create(), { used: 1, at: 9 }, 'small'), 368_000, 'after a restart');
  assert.equal(await see(w, { used: 1, at: 9 }, 'new'), 966_000);
  await see(w, { used: 1, at: 9, autos: [auto(2, 368_000), auto(3, 210_000), auto(4, 367_000)] }, 'small');
  assert.equal(await see(w, { used: 1, at: 9 }, 'new'), 368_000, 'three newer ones replace the old size');
  assert.equal(store.sizes![`claude:${MODEL}`]!.length, 4, 'each compaction is learned once');
  assert.equal(await see(setup({ configuredSizes: { [MODEL]: 200_000 } }).create(), { used: 1, at: 9, autos: [auto(1, 966_000)] }), 200_000);
});

test('a notice that was not posted is tried again', async () => {
  let ok = false, tries = 0;
  const { create, see } = setup({ notify: async () => { tries++; return ok; } });
  const w = create();
  const near = { used: 360_000, lastAt: at(0), autos: [auto(0, 368_000)] };
  for (const m of [1, 2]) await see(w, { ...near, at: m });
  ok = true;
  for (const m of [3, 4]) await see(w, { ...near, at: m });
  assert.equal(tries, 2);
});

test('integration: everyone but the agent gets one notice, and who shows where it compacts', { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt-context-warning-'));
  execFileSync('git', ['init', '-q', root], { env: roomGitEnvironment(process.env), windowsHide: true });
  const submitted: string[] = [];
  const adapter: DeliveryAdapter = { harness: 'codex', maxEnvelopeChars: 20_000, probe: async () => ({ liveness: 'online', activity: 'idle' }),
    submit: async ({ target, envelope }) => { submitted.push(`${target.sessionId} ${envelope}`); return { status: 'submitted', evidence: { kind: 'codex-queue', nativeId: null } }; } };
  const FULL = '01a0e605-aaaa-7000-8000-000000000001', OTHER = '01a0e605-aaaa-7000-8000-000000000002';
  let minute = 1;
  const observer = { exportCursors: () => [], restoreCursors: () => {},
    snapshot: async (t: { sessionId: string }) => usage({ used: t.sessionId === FULL ? 320_000 : 10_000, at: minute++, lastAt: at(0), autos: t.sessionId === FULL ? [auto(0, 324_000)] : [] }) };
  const running = await startServer(root, { adapters: [adapter], monitor: { observer, intervalMs: 40 } });
  const client = await RoomClient.connect(root, { client: 'tui', autoStart: false });
  try {
    const events: RoomEvent[] = [];
    client.onEvent((e) => events.push(e));
    await client.request('subscribe', {});
    await client.request('join', { name: 'other', native: { harness: 'codex', sessionId: OTHER, source: 'codex-env' } });
    await client.request('join', { name: 'full', native: { harness: 'codex', sessionId: FULL, source: 'codex-env' } });
    const notices = () => events.flatMap((e) => (e.type === 'message.created' && e.message.kind === 'system' ? [e] : []));
    const deadline = Date.now() + 8000;
    while ((!notices().length || !submitted.length) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 300)); // several more passes over the threshold
    assert.equal(notices().length, 1);
    assert.deepEqual(notices()[0]!.deliveries.map((d) => d.recipient), ['other']);
    assert.ok(notices()[0]!.message.to.includes('human'));
    assert.match(notices()[0]!.message.body, /^full is close to compacting/);
    assert.equal(submitted.length, 1);
    assert.ok(submitted[0]!.startsWith(OTHER) && submitted[0]!.includes('ROOM NOTICE'));
    const who = await client.request('who', {});
    assert.equal(who.participants.find((p) => p.name === 'full')?.usage?.context?.compactsAt, 324_000);
  } finally {
    client.close();
    await running.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test('integration: an agent removed after its notice, then back in the room after a restart, is not announced again', { timeout: 20_000 }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'rt-context-warning-'));
  execFileSync('git', ['init', '-q', root], { env: roomGitEnvironment(process.env), windowsHide: true });
  const adapter: DeliveryAdapter = { harness: 'codex', maxEnvelopeChars: 20_000, probe: async () => ({ liveness: 'online', activity: 'idle' }),
    submit: async () => ({ status: 'submitted', evidence: { kind: 'codex-queue', nativeId: null } }) };
  const FULL = '01a0e605-aaaa-7000-8000-000000000003', OTHER = '01a0e605-aaaa-7000-8000-000000000004';
  const used = new Map([[FULL, 320_000], [OTHER, 10_000]]);
  let minute = 1;
  const observer = { exportCursors: () => [], restoreCursors: () => {},
    snapshot: async (t: { sessionId: string }) => usage({ used: used.get(t.sessionId)!, at: minute++, lastAt: at(0), autos: [auto(0, 324_000)] }) };
  const start = async () => {
    const running = await startServer(root, { adapters: [adapter], monitor: { observer, intervalMs: 40 } });
    return { running, client: await RoomClient.connect(root, { client: 'tui', autoStart: false }) };
  };
  const join2 = (c: RoomClient, name: string, sessionId: string) => c.request('join', { name, native: { harness: 'codex', sessionId, source: 'codex-env' } });
  const notices = async (c: RoomClient, name: string) => (await c.request('read', { limit: 50 })).items.filter((i) => i.message.body.startsWith(`${name} is close to compacting`)).length;
  const until = async (done: () => Promise<boolean>) => {
    for (const deadline = Date.now() + 8000; !(await done()); ) {
      assert.ok(Date.now() < deadline, 'timed out');
      await new Promise((r) => setTimeout(r, 25));
    }
  };
  let room = await start();
  try {
    await join2(room.client, 'other', OTHER);
    await join2(room.client, 'full', FULL);
    await until(async () => (await notices(room.client, 'full')) === 1);
    await room.client.request('kick', { caller: { kind: 'human' }, name: 'full', reason: 'test' });
    used.set(OTHER, 320_000);
    await until(async () => (await notices(room.client, 'other')) === 1);
    room.client.close();
    await room.running.close();
    room = await start();
    await join2(room.client, 'full', FULL);
    const from = minute;
    await until(async () => minute > from + 10); // several passes over the threshold
    assert.equal(await notices(room.client, 'full'), 1);
  } finally {
    room.client.close();
    await room.running.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
