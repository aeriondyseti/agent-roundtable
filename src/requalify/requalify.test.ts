import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../core/config.js';
import { compare, parseBaseline, refusal, toBaseline } from './baseline.js';
import { parseSuite, requalify, requiredModel, type CommandDeps, type Options } from './command.js';
import type { CleanupLedger } from './ledger.js';
import { exitCode, renderReport } from './report.js';
import { runSuite, type RunDeps, type Suite } from './runner.js';
import type { Check, CheckResult, Session } from './types.js';

const never = new AbortController().signal;
/** A timer that fires only when a test makes it: `fire` is set once a check is being timed. */
function clock(): { deps: RunDeps; fire: () => void } {
  let fire = (): void => {};
  const sleep: RunDeps['sleep'] = (_ms, signal) => new Promise((done, stop) => { fire = done; signal.addEventListener('abort', () => stop(new Error('stopped'))); });
  return { deps: { now: () => 1000, sleep, checkTimeoutMs: 50, requiredModel: 'haiku' }, fire: () => fire() };
}
const live = (value: string): CheckResult => ({ outcome: 'pass', evidence: [{ kind: 'live', what: 'reply', observedAt: 1000, value }], detail: '' });
const check = (id: string, run: Check<Session>['run'], extra: Partial<Check<Session>>): Check<Session> =>
  ({ id, title: id, affects: 'the Claude adapter', required: true, removesFixture: false, run, ...extra });
/** A launch that registers a folder, a service and one fixture per model, as a real suite does. */
function suiteOf(checks: Check<Session>[], models: (string | null)[], stopped: string[]): Suite<Session> {
  return { checks, launch: async (ledger: CleanupLedger) => {
    for (const label of ['folder', 'service', ...models.map((_m, i) => `fx${i}`)]) {
      const entry = ledger.register('thing', label);
      entry.attach(`${label}-id`);
      entry.setCleanup(async () => { stopped.push(label); return { state: 'cleaned', detail: null }; });
    }
    return { fixtures: models.map((model, i) => ({ name: `fx${i}`, model })) };
  } };
}

test('a working fixture passes, a broken one fails, and an ambiguous result never passes', async () => {
  const stopped: string[] = [];
  const ran: string[] = [];
  const note = (id: string, result: unknown) => async () => { ran.push(id); return result; };
  const suite = suiteOf([
    check('offline', note('offline', live('others got theirs')), { removesFixture: true }),
    check('wake', note('wake', live('woke')), {}),
    check('broken', note('broken', { outcome: 'fail', evidence: [], detail: 'no turn started' }), {}),
    check('claimed', note('claimed', { outcome: 'pass', evidence: [{ kind: 'simulated', what: 'reply', observedAt: 1, value: 'x' }], detail: '' }), {}),
    check('vague', note('vague', { outcome: 'probably', evidence: [], detail: '' }), {}),
    check('silent', note('silent', undefined), {}),
    check('threw', async () => { throw new Error('pipe closed'); }, {}),
    check('optional', note('optional', { outcome: 'not_tested', evidence: [], detail: 'needs a resumed session' }), { required: false }),
  ], ['haiku', 'haiku'], stopped);
  const result = await runSuite(suite, clock().deps, never);
  assert.equal(result.incomplete, null);
  assert.deepEqual(result.checks.map((c) => [c.id, c.outcome]), [
    ['offline', 'pass'], ['wake', 'pass'], ['broken', 'fail'], ['claimed', 'fail'], ['vague', 'fail'], ['silent', 'fail'], ['threw', 'fail'], ['optional', 'not_tested'],
  ]);
  assert.match(result.checks[3]!.detail, /no live evidence/);
  assert.match(result.checks[6]!.detail, /pipe closed/);
  assert.equal(ran.at(-1), 'offline', 'the check that takes a fixture away runs last');
  assert.deepEqual(stopped, ['fx1', 'fx0', 'service', 'folder'], 'newest first');
  assert.ok(result.cleanup.every((e) => e.state === 'cleaned'));
});

test('a check that does not answer in time fails, and is told to stop', async () => {
  const time = clock();
  let told = false;
  const hung = check('hung', ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { told = true; }); queueMicrotask(time.fire); }), {}); // the timer exists once run() has returned
  const result = await runSuite(suiteOf([hung], ['haiku'], []), time.deps, never);
  assert.deepEqual([result.checks[0]!.outcome, result.checks[0]!.detail, told], ['fail', 'no result within 50 ms', true]);
});

test('a run that cannot test anything is incomplete, and still cleans up', async () => {
  const { deps } = clock();
  const one = [check('wake', async () => live('woke'), {})];
  const reason = async (suite: Suite<Session>) => (await runSuite(suite, deps, never)).incomplete;
  assert.equal(await reason(suiteOf([], ['haiku'], [])), 'the suite has no checks');
  assert.equal(await reason(suiteOf([check('opt', async () => live('x'), { required: false })], ['haiku'], [])), 'the suite has no required check');
  assert.equal(await reason(suiteOf([...one, ...one], ['haiku'], [])), 'two checks share an id');
  assert.equal(await reason(suiteOf(one, [], [])), 'no live fixture started');
  const stopped: string[] = [];
  const wrong = await runSuite(suiteOf(one, ['haiku', 'opus'], stopped), deps, never);
  assert.match(wrong.incomplete ?? '', /fx1 runs on opus, and only haiku is allowed/);
  assert.deepEqual([wrong.checks[0]!.outcome, stopped.length], ['not_tested', 4]);
  assert.match(await reason(suiteOf(one, [null], [])) ?? '', /no reported model/);
});

test('a start that fails partway lists what it began, and never calls an unconfirmed thing cleaned', async () => {
  const suite: Suite<Session> = { checks: [check('wake', async () => live('woke'), {})], launch: async (ledger) => {
    ledger.register('folder', 'scratch').attach('X:/tmp/vpfix-1');
    const service = ledger.register('service', 'room');
    service.attach('pid 41');
    service.setCleanup(async () => { throw new Error('access denied'); });
    const gone = ledger.register('process', 'proxy');
    gone.attach('pid 42');
    gone.setCleanup(async () => ({ state: 'left', detail: 'still running' }));
    ledger.register('thread', 'fxa');
    throw new Error('thread/start timed out');
  } };
  const result = await runSuite(suite, clock().deps, never);
  assert.equal(result.incomplete, 'the fixtures could not start: thread/start timed out');
  assert.deepEqual(result.cleanup.map((e) => [e.label, e.id, e.state, e.detail]), [
    ['scratch', 'X:/tmp/vpfix-1', 'left', 'no cleanup was registered for it'],
    ['room', 'pid 41', 'unknown', 'cleanup failed: access denied'],
    ['proxy', 'pid 42', 'left', 'still running'],
    ['fxa', null, 'unknown', 'its creation was never confirmed'],
  ]);
});

test('an interrupted run marks the checks it skipped as not tested', async () => {
  const stop = new AbortController();
  const suite = suiteOf([check('first', async () => { stop.abort(); return live('woke'); }, {}), check('second', async () => live('x'), {})], ['haiku'], []);
  const result = await runSuite(suite, clock().deps, stop.signal);
  assert.deepEqual([result.incomplete, ...result.checks.map((c) => c.outcome)], ['the run was interrupted', 'pass', 'not_tested']);
});

test('a baseline is parsed where it enters, and compared check by check', () => {
  const baseline = parseBaseline(JSON.stringify({ harness: 'claude', harnessVersion: '2.1.283', roomVersion: '2.0.0', acceptedAt: '2026-12-28T00:00:00.000Z',
    checks: [{ id: 'wake', outcome: 'pass' }, { id: 'order', outcome: 'pass' }, { id: 'old', outcome: 'pass' }] }));
  assert.deepEqual(compare(baseline, [{ id: 'wake', outcome: 'pass' }, { id: 'order', outcome: 'fail' }, { id: 'new', outcome: 'unsupported' }]).changes, [
    { id: 'order', before: 'pass', after: 'fail' }, { id: 'old', before: 'pass', after: null }, { id: 'new', before: null, after: 'unsupported' },
  ]);
  assert.throws(() => parseBaseline('{"harness":"gemini"}'), /harness/);
  assert.throws(() => parseBaseline('{"harness":"codex","harnessVersion":"1","roomVersion":"2","acceptedAt":"3","checks":[{"id":"a","outcome":"ok"}]}'), /checks\[0\]/);
});

const options: Options = { harness: 'claude', suitePath: 'suite.mjs', outDir: 'out', baselinePath: 'claude.baseline.json', accept: true };
function command(suite: unknown, files: Map<string, string>): { deps: CommandDeps; printed: string[] } {
  const printed: string[] = [];
  const deps: CommandDeps = { config: DEFAULT_CONFIG, roomVersion: '2.0.0', os: 'win32 10', node: 'v24.18.0', now: () => Date.UTC(2026, 11, 28), sleep: clock().deps.sleep,
    loadSuite: async () => suite, harnessVersion: async () => '2.1.358', readText: (path) => files.get(path) ?? null,
    writeText: (path, text) => { files.set(path, text); }, print: (line) => { printed.push(line); } };
  return { deps, printed };
}

test('the command writes the report, and accepts a baseline only from a clean run that passed', async () => {
  const files = new Map<string, string>();
  const good = { suite: suiteOf([check('wake', async () => live('woke'), {}), check('opt', async () => ({ outcome: 'not_tested', evidence: [], detail: '' }), { required: false })], ['haiku'], []) };
  const first = command(good, files);
  assert.equal(await requalify(options, first.deps, never), 0);
  const [json, md] = [...files.keys()].filter((path) => path.includes('2026-12-28T00-00-00-000Z-claude')).sort();
  assert.ok(json?.endsWith('.json') && md?.endsWith('.md'));
  assert.match(files.get(md!)!, /no baseline for this harness yet/);
  assert.deepEqual(parseBaseline(files.get('claude.baseline.json')!).checks, [{ id: 'wake', outcome: 'pass' }, { id: 'opt', outcome: 'not_tested' }]);

  const bad = command({ suite: suiteOf([check('wake', async () => ({ outcome: 'unsupported', evidence: [], detail: 'the pipe is gone' }), {})], ['haiku'], []) }, files);
  assert.equal(await requalify(options, bad.deps, never), 1, 'a refused accept is not a success');
  assert.ok(bad.printed.some((line) => /Not accepted as the baseline: required checks did not pass: wake \(unsupported\)/.test(line)));
  assert.ok(bad.printed.some((line) => /Baseline: claude 2.1.358.*\n- wake: pass → unsupported/.test(line)), 'the report names what changed');
  assert.equal(parseBaseline(files.get('claude.baseline.json')!).checks[0]!.outcome, 'pass', 'the old baseline stays');
});

test('the command exits 2 with the reason when it cannot start or complete', async () => {
  const files = new Map<string, string>();
  const none = command(null, files);
  assert.equal(await requalify(options, none.deps, never), 2);
  assert.match(none.printed[0]!, /there is no suite at suite\.mjs/);
  assert.equal(files.size, 0, 'nothing is written for a run that never started');
  const agy = command(null, files);
  assert.equal(await requalify({ ...options, harness: 'agy' }, agy.deps, never), 2);
  assert.equal(requiredModel('codex', DEFAULT_CONFIG), 'gpt-6-luna');
  const empty = command({ suite: suiteOf([], [], []) }, files);
  assert.equal(await requalify(options, empty.deps, never), 2);
  assert.ok(empty.printed.some((line) => /Not accepted as the baseline: the run did not complete/.test(line)));
  assert.equal(files.has('claude.baseline.json'), false);
  assert.throws(() => parseSuite({ suite: { launch: async () => ({ fixtures: [] }), checks: [{ id: 'a' }] } }), /checks\[0\]/);
});

test('exit codes and acceptance follow the report, including what was left behind', async () => {
  const leaky: Suite<Session> = { checks: [check('wake', async () => live('woke'), {})], launch: async (ledger) => {
    ledger.register('thread', 'fxa').attach('t-1');
    return { fixtures: [{ name: 'fxa', model: 'haiku' }] };
  } };
  const run = await runSuite(leaky, clock().deps, never);
  const report = { harness: 'claude' as const, harnessVersion: '2.1.358', roomVersion: '2.0.0', os: 'win32', node: 'v24', startedAt: 'now', requiredModel: 'haiku', ...run, comparison: null };
  assert.equal(exitCode(report), 1);
  assert.match(refusal(report) ?? '', /cleanup is not complete: thread fxa \(left\)/);
  assert.match(renderReport(report), /\*\*Not everything was cleaned up\.\*\*\n\n- thread fxa \(t-1\): left, no cleanup was registered for it/);
  assert.equal(toBaseline(report, 'then').acceptedAt, 'then');
});
