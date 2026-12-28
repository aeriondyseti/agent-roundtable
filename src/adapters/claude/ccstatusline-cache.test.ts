import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AccountUsage, AccountUsageProvider } from '../../contracts/account.js';
import { bucketsFromCcstatusline, CCSTATUSLINE_SOURCE, ccstatuslineAccountKey, ccstatuslineCacheProvider, firstAvailable, isDefaultClaudeProfile } from './ccstatusline-cache.js';
import { AccountMonitor } from '../../core/service/accounts.js';

const dir = mkdtempSync(join(tmpdir(), 'vp-ccsl-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const T0 = new Date('2026-09-28T15:40:00Z');
// Shape observed live in ~/.cache/ccstatusline/usage.json (2.2.30), token hash included (never read by us).
const CACHE = { sessionUsage: 7, sessionResetAt: '2026-09-28T18:19:59.672Z', weeklyUsage: 21, weeklyResetAt: '2026-10-04T08:59:59.673Z',
  extraUsageEnabled: false, weeklySonnetUsage: 0, weeklyOpusUsage: 0, fableUsage: 22, fableResetAt: '2026-10-04T08:59:59.673Z', tokenHash: 'abc123' };

test('maps ccstatusline cache → 5h + weekly + Fable; Fable 0% is a real reading; Sonnet/Opus 0 without reset are placeholders', () => {
  const b = bucketsFromCcstatusline(CACHE, T0.toISOString());
  assert.deepEqual(b.map((x) => [x.id, x.windows.map((w) => [w.durationMinutes, w.usedPercent])]), [
    ['claude', [[300, 7], [10_080, 21]]],
    ['claude-fable', [[10_080, 22]]],
  ]);
  const zeroFable = bucketsFromCcstatusline({ ...CACHE, fableUsage: 0, fableResetAt: undefined }, T0.toISOString());
  assert.deepEqual(zeroFable.find((x) => x.id === 'claude-fable')?.windows[0]?.usedPercent, 0);
});

test('provider: reads the cache (observedAt = mtime); never throws on null/array/primitive JSON; fixed error text; no token hash exposed', async () => {
  const path = join(dir, 'usage.json');
  const p = ccstatuslineCacheProvider({ profileKey: 'k', path, now: () => T0 });
  assert.match((await p.sample()).reason ?? '', /no ccstatusline usage cache/);
  writeFileSync(path, JSON.stringify(CACHE));
  const ok = await p.sample();
  assert.deepEqual([ok.status, ok.source], ['ok', CCSTATUSLINE_SOURCE]);
  assert.doesNotMatch(JSON.stringify(ok), /abc123|tokenHash/);
  assert.doesNotMatch(CCSTATUSLINE_SOURCE, /default/, 'never claims to be the default login');
  assert.deepEqual([ok.account.scope, ok.account.key, ok.account.sourceKey], ['profile', ccstatuslineAccountKey('abc123'), 'k'], 'opaque login identity; stable per-profile row key');
  assert.notEqual(ccstatuslineAccountKey('abc123'), ccstatuslineAccountKey('other'));
  for (const bad of ['null', '[1,2]', '42', '"x"']) {
    writeFileSync(path, bad);
    const r = await p.sample();
    assert.deepEqual([r.status, r.reason], ['unavailable', 'the ccstatusline usage cache has an unexpected shape'], bad);
  }
  writeFileSync(path, JSON.stringify({ error: 'secret-ish upstream text' }));
  const err = await p.sample();
  assert.equal(err.reason, 'ccstatusline reported a usage fetch error');
  assert.equal(err.account.key, 'k', 'no token hash seen: no identity (key = sourceKey), never the previously seen login');
  writeFileSync(path, JSON.stringify({ ...CACHE, tokenHash: undefined }));
  assert.deepEqual([(await p.sample()).status, (await p.sample()).account.key], ['ok', 'k'], 'a reading without a token hash is not stamped with a prior identity');
  assert.doesNotMatch(JSON.stringify(err), /secret-ish/, 'never echoes the cache error string');
});

test('the global ccstatusline cache is only for the default Claude profile', () => {
  const home = join(dir, 'home');
  assert.equal(isDefaultClaudeProfile(join(home, '.claude'), home), true);
  assert.equal(isDefaultClaudeProfile(join(home, 'other-claude'), home), false);
});

test('firstAvailable: first FRESH ok wins; an old ok never blocks a fresher source; all-stale keeps the first ok; tap flagged only as fallback', async () => {
  const src = (source: string, status: AccountUsage['status'], observedAt: string | null = T0.toISOString()): AccountUsageProvider => ({ harness: 'claude', id: source, sample: async () => ({
    account: { harness: 'claude', scope: 'profile', key: 'k', sourceKey: 'k' }, buckets: [], status, source, checkedAt: null, observedAt, ...(status !== 'ok' ? { reason: `${source} down` } : {}) }) });
  const fresh = { freshMs: 10 * 60_000, now: () => T0 };
  const old = new Date(T0.getTime() - 60 * 60_000).toISOString();
  assert.equal((await firstAvailable('x', [src('cache', 'ok'), src('api', 'ok')], fresh).sample()).source, 'cache');
  assert.equal((await firstAvailable('x', [src('cache', 'ok', old), src('api', 'ok')], fresh).sample()).source, 'api', 'stale cache does not block the fresher endpoint');
  assert.equal((await firstAvailable('x', [src('cache', 'ok', old), src('api', 'unavailable')], fresh).sample()).source, 'cache', 'nothing fresher: keep the stale reading (the monitor labels it)');
  const viaTap = await firstAvailable('x', [src('cache', 'unavailable'), src('claude statusline tap', 'ok')], fresh).sample();
  assert.equal(viaTap.fallback, true);
  const oldCacheFreshTap = await firstAvailable('x', [src('cache', 'ok', old), src('claude statusline tap', 'ok')], fresh).sample();
  assert.deepEqual([oldCacheFreshTap.source, oldCacheFreshTap.fallback], ['claude statusline tap', true], 'a fresh tap replacing an old FULL cache is still a reduced fallback');
  assert.match(oldCacheFreshTap.reason ?? '', /^cache: last reading .* is old$/);
  const none = await firstAvailable('x', [src('cache', 'unavailable'), src('claude statusline tap', 'unavailable')], fresh).sample();
  assert.deepEqual([none.status, none.reason], ['unavailable', 'cache down']);
});

test('through AccountMonitor: a fresh tap replacing an old full cache shows Fable as n/a (not retained); login change invalidates; read failure keeps stale', async () => {
  const path = join(dir, 'mon-usage.json');
  const tapBuckets = [{ id: 'claude', windows: [{ kind: 'five_hour', durationMinutes: 300, usedPercent: 9, resetsAt: null }, { kind: 'seven_day', durationMinutes: 10_080, usedPercent: 25, resetsAt: null }] }];
  let tapOk = false;
  const tap: AccountUsageProvider = { harness: 'claude', id: 'tap', sample: async () => (tapOk
    ? { account: { harness: 'claude', scope: 'profile', key: 'k', sourceKey: 'k' }, buckets: tapBuckets, status: 'ok', source: 'claude statusline tap', checkedAt: null, observedAt: new Date().toISOString() }
    : { account: { harness: 'claude', scope: 'profile', key: 'k', sourceKey: 'k' }, buckets: [], status: 'unavailable', reason: 'no tap', source: 'claude statusline tap', checkedAt: null, observedAt: null }) };
  const chain = firstAvailable('claude:k', [ccstatuslineCacheProvider({ profileKey: 'k', path }), tap], { freshMs: 10 * 60_000 });
  const m = new AccountMonitor({ providers: [chain], publish: () => {}, intervalMs: 60_000, staleAfterMs: 10 * 60_000 });
  const view = async () => { await m.refresh(); return m.snapshot()[0]!; };
  const fable = (a: AccountUsage) => a.buckets.find((b) => b.id === 'claude-fable')?.windows[0]?.usedPercent;

  writeFileSync(path, JSON.stringify(CACHE));
  let v = await view();
  assert.deepEqual([v.status, fable(v), v.account.key], ['ok', 22, ccstatuslineAccountKey('abc123')]);

  // A) the cache goes old; a fresh tap takes over → flagged fallback, Fable explicitly unavailable, never the old 22%.
  const past = new Date(Date.now() - 60 * 60_000);
  utimesSync(path, past, past);
  tapOk = true;
  v = await view();
  assert.deepEqual([v.status, v.source, v.fallback, fable(v)], ['ok', 'claude statusline tap', true, null]);
  assert.match(v.buckets.find((b) => b.id === 'claude-fable')?.windows[0]?.reason ?? '', /does not report model-specific limits/);

  // B) the cache (login A) is good again; then it reports an error for a DIFFERENT login B → A's numbers are dropped.
  tapOk = false;
  writeFileSync(path, JSON.stringify(CACHE));
  assert.equal(fable(await view()), 22);
  writeFileSync(path, JSON.stringify({ error: 'x', tokenHash: 'login-b' }));
  v = await view();
  assert.deepEqual([v.status, v.buckets.length], ['unavailable', 0], 'another login\'s failure never shows login A as stale');

  // A read failure carries no identity → login A's last reading stays, labelled stale.
  writeFileSync(path, JSON.stringify(CACHE));
  await view();
  rmSync(path);
  v = await view();
  assert.deepEqual([v.status, fable(v)], ['stale', 22]);
});