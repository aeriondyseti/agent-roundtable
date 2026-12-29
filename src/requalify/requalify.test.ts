import { safeText } from './diagnostics.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG } from '../core/config.js';
import { compare, parseBaseline, refusal, toBaseline } from './baseline.js';
import { parseSuite, requalify, requiredModel, type CommandDeps, type Options } from './command.js';
import type { CleanupLedger } from './ledger.js';
import { progressPrinter } from './progress.js';
import { exitCode, renderReport } from './report.js';
import { modelMatches, runSuite, type RunDeps, type Suite } from './runner.js';
import type { Check, CheckResult, Session } from './types.js';

const never = new AbortController().signal;
/** A timer that fires only when a test makes it: `fire` is set once a check is being timed. */
function clock(): { deps: RunDeps; fire: () => void } {
  let fire = (): void => {};
  const sleep: RunDeps['sleep'] = (_ms, signal) => new Promise((done, stop) => { fire = done; signal.addEventListener('abort', () => stop(new Error('stopped'))); });
  return { deps: { now: () => 1000, sleep, checkTimeoutMs: 50, launchTimeoutMs: 70, cleanupTimeoutMs: 30, requiredModel: 'haiku', harnessVersion:'2.1.358', progress: () => {} }, fire: () => fire() };
}
const live = (value: string): CheckResult => ({ outcome: 'pass', evidence: [{ kind: 'live', what: 'reply', observedAt: 1000, value }], detail: '' });
const check = (id: string, run: Check<Session>['run'], extra: Partial<Pick<Check<Session>, 'required' | 'removesFixture'>>): Check<Session> =>
  ({ id, title: id, affects: 'the Claude adapter', nextStep: 'run the pipe probe', required: true, removesFixture: false, run, ...extra });
/** A launch that registers a folder, a service and one fixture per model, as a real suite does. */
let launchSignal: AbortSignal = never;
function suiteOf(checks: Check<Session>[], models: (string | null)[], stopped: string[]): Suite<Session> {
  return { checks, launch: async (ledger: CleanupLedger, signal: AbortSignal) => {
    launchSignal = signal;
    for (const label of ['folder', 'service', ...models.map((_m, i) => `fx${i}`)]) {
      const entry = ledger.register('thing', label);
      entry.attach(`${label}-id`);
      entry.setCleanup(async () => { stopped.push(label); return { state: 'cleaned', detail: null }; });
    }
    return { fixtures: models.map((model, i) => ({ name: `fx${i}`, model, kind: 'live' as const })) };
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
    check('timeless', note('timeless', { outcome: 'pass', evidence: [{ kind: 'live', what: 'reply', observedAt: Number.NaN, value: 'x' }], detail: '' }), {}),
    check('leaky', note('leaky', { outcome: 'unsupported', evidence: [{ kind: 'live', what: 'frame', observedAt: 5, value: 'Bearer abcdefghijklmnop1234', raw: 'whole response' }], detail: 'saw ghp_abcdefghijklmnopqrstuv' }), {}),
    check('threw', async () => { throw new Error('pipe closed'); }, {}),
    check('optional', note('optional', { outcome: 'not_tested', evidence: [], detail: 'needs a resumed session' }), { required: false }),
  ], ['haiku', 'claude-haiku-5-5'], stopped);
  const result = await runSuite(suite, clock().deps, never);
  assert.equal(result.incomplete, null);
  assert.deepEqual(result.checks.map((c) => [c.id, c.outcome]), [
    ['offline', 'pass'], ['wake', 'pass'], ['broken', 'fail'], ['claimed', 'fail'], ['vague', 'fail'], ['silent', 'fail'], ['timeless', 'fail'], ['leaky', 'unsupported'], ['threw', 'fail'], ['optional', 'not_tested'],
  ]);
  assert.match(result.checks[3]!.detail, /no live evidence/);
  assert.match(result.checks[8]!.detail, /pipe closed/);
  assert.deepEqual(result.checks[7]!.evidence, [{ kind: 'live', what: 'frame', observedAt: 5, value: '[redacted]' }], 'only the four fields, with tokens masked');
  assert.equal(result.checks[7]!.detail, 'saw [redacted]');
  assert.deepEqual([modelMatches('claude-haiku-5-5', 'haiku'), modelMatches('claude-haikuish-5', 'haiku'), modelMatches('gpt-6-luna', 'gpt-6-luna'), modelMatches(null, 'haiku')], [true, false, true, false]);
  assert.equal(ran.at(-1), 'offline', 'the check that takes a fixture away runs last');
  assert.equal(launchSignal.aborted, false, 'a launch that succeeded is not told to stop');
  assert.deepEqual(stopped, ['fx1', 'fx0', 'service', 'folder'], 'newest first');
  assert.ok(result.cleanup.every((e) => e.state === 'cleaned'));
});

test('a check that does not answer in time fails, is told to stop, and nothing runs after it', async () => {
  const time = clock();
  let told = false;
  const hung = check('hung', ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { told = true; }); queueMicrotask(time.fire); }), {}); // the timer exists once run() has returned
  const result = await runSuite(suiteOf([hung, check('after', async () => live('x'), {})], ['haiku'], []), time.deps, never);
  assert.deepEqual([result.checks[0]!.outcome, result.checks[0]!.detail, told], ['fail', 'no result within 50 ms', true]);
  assert.deepEqual([result.checks[1]!.outcome, result.checks[1]!.detail], ['not_tested', 'check hung timed out and may still be using the fixtures']);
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
  assert.match(await reason({ checks: one, launch: async () => ({ fixtures: [{ name: 'fxa', model: 'haiku', kind: 'live' }] }) }) ?? '', /fixture fxa has no entry with an id in the cleanup list/);
  assert.match(await reason({ checks: one, launch: async () => undefined as unknown as Session }) ?? '', /did not return a list of fixtures/);
  const fake: Suite<Session> = { checks: one, launch: async (ledger) => {
    const entry = ledger.register('thread', 'fxa');
    entry.attach('example');
    entry.setCleanup(async () => ({state:'cleaned', detail:null}));
    return {fixtures:[{name:'fxa', model:'haiku', kind:'simulated'}]};
  }};
  assert.match(await reason(fake) ?? '', /lacks live provenance/);
  assert.throws(() => parseSuite({suite:{...fake,checks:[{...one[0], transport:{token:'secret'}}]}}), /transport/);
  const slow = clock();
  const stuck: Suite<Session> = { checks: one, launch: () => new Promise(() => { queueMicrotask(slow.fire); }) };
  assert.equal((await runSuite(stuck, slow.deps, never)).incomplete, 'the fixtures did not start within 70 ms');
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
    ledger.register('thread', 'fxb').setCleanup(async () => ({ state: 'cleaned', detail: null }));
    assert.throws(() => ledger.register('thread', 'fxc').attach(' '), /blank/);
    throw new Error('thread/start timed out');
  } };
  const result = await runSuite(suite, clock().deps, never);
  assert.equal(result.incomplete, 'the fixtures could not start: thread/start timed out');
  assert.deepEqual(result.cleanup.map((e) => [e.label, e.id, e.state, e.detail]), [
    ['scratch', 'X:/tmp/vpfix-1', 'left', 'no cleanup was registered for it'],
    ['room', 'pid 41', 'unknown', 'cleanup failed: access denied'],
    ['proxy', 'pid 42', 'left', 'still running'],
    ['fxa', null, 'unknown', 'its creation was never confirmed'],
    ['fxb', null, 'unknown', 'its creation was never confirmed'],
    ['fxc', null, 'unknown', 'its creation was never confirmed'],
  ]);
});

test('an interrupted run records no failure for the check it stopped, and a hung cleanup is unknown', async () => {
  const stop = new AbortController();
  const time = clock();
  const suite: Suite<Session> = { checks: [check('first', async () => { stop.abort(); throw new Error('aborted'); }, {}), check('second', async () => live('x'), {})], launch: async (ledger) => {
    const entry = ledger.register('session', 'fxa');
    entry.attach('s-1');
    entry.setCleanup(() => new Promise(() => { queueMicrotask(time.fire); }));
    return { fixtures: [{ name: 'fxa', model: 'haiku', kind: 'live' }] };
  } };
  const result = await runSuite(suite, time.deps, stop.signal);
  assert.deepEqual([result.incomplete, ...result.checks.map((c) => c.outcome)], ['the run was interrupted', 'not_tested', 'not_tested']);
  assert.deepEqual([result.cleanup[0]!.state, result.cleanup[0]!.detail], ['unknown', 'cleanup did not finish in time']);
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
    writeText: (path, text) => { files.set(path, text); }, print: (line) => { printed.push(line); }, progress: () => {} };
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
  assert.ok(bad.printed.some((line) => line.includes('the pipe is gone Affects: the Claude adapter. Next: run the pipe probe')));
  const full = command(good, files);
  full.deps.writeText = () => { throw new Error('disk full'); };
  assert.equal(await requalify(options, full.deps, never), 2);
  assert.ok(full.printed.some((line) => /could not be written to out: disk full/.test(line)));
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
  assert.deepEqual([requiredModel('claude'), requiredModel('codex'), requiredModel('agy')], ['haiku', 'gpt-6-luna', null]);
  const empty = command({ suite: suiteOf([], [], []) }, files);
  assert.equal(await requalify(options, empty.deps, never), 2);
  assert.ok(empty.printed.some((line) => /Not accepted as the baseline: the run did not complete/.test(line)));
  assert.equal(files.has('claude.baseline.json'), false);
  assert.throws(() => parseSuite({ suite: { launch: async () => ({ fixtures: [] }), checks: [{ id: 'a' }] } }), /checks\[0\]/);
});

test('exit codes and acceptance follow the report, including what was left behind', async () => {
  const leaky: Suite<Session> = { checks: [check('wake', async () => live('woke'), {})], launch: async (ledger) => {
    ledger.register('thread', 'fxa').attach('t-1');
    return { fixtures: [{ name: 'fxa', model: 'haiku', kind: 'live' }] };
  } };
  const run = await runSuite(leaky, clock().deps, never);
  const report = { harness: 'claude' as const, harnessVersion: '2.1.358', roomVersion: '2.0.0', os: 'win32', node: 'v24', startedAt: 'now', requiredModel: 'haiku', ...run, comparison: null };
  assert.equal(exitCode(report), 1);
  assert.match(refusal(report) ?? '', /cleanup is not complete: thread fxa \(left\)/);
  assert.match(renderReport(report), /\*\*Not everything was cleaned up\.\*\*\n\n- thread fxa \(t-1\): left, no cleanup was registered for it/);
  assert.equal(toBaseline(report, 'then').acceptedAt, 'then');
});

test('an interrupted partial launch accounts for resources and keeps credentials and raw frames out of both reports', async () => {
  const secret = 'fixture-SENSITIVE-value';
  for (const text of ['https://alice:' + secret + '@example.invalid', 'abcd'.repeat(8), '--token ' + secret, 'passwd=' + secret, JSON.stringify(JSON.stringify({token:secret})),
    JSON.stringify({code:-1, message:'failed', data:{session_key:secret}})]) assert.equal(safeText(text), '[redacted]');
  const resources = new Set<string>();
  const stop = new AbortController();
  const suite: Suite<Session> = {
    checks:[check('wake', async () => live('unused'), {})],
    launch: async (ledger) => {
      for (const label of ['folder','service','fxa','proxy']) {
        const e = ledger.register('created', label);
        resources.add(label);
        e.attach(label);
        e.setCleanup(async () => {
          resources.delete(label);
          return {state:'cleaned', detail:'CLAUDE_CODE_MESSAGING_TOKEN=' + secret};
        });
      }
      ledger.register('thread', 'fxb');
      stop.abort();
      throw new Error(JSON.stringify({jsonrpc:'2.0', result:secret}));
    },
  };
  const files = new Map<string,string>();
  const {deps, printed} = command({suite}, files);
  assert.equal(await requalify(options, deps, stop.signal), 2);
  assert.equal(resources.size, 0);
  assert.equal(files.size, 2);
  assert.equal(files.has(options.baselinePath), false);
  const text = [...files.values(), ...printed].join(' ');
  assert.doesNotMatch(text, /fixture-SENSITIVE-value|jsonrpc/);
  assert.match(text, /fxb .*unknown/);
});

test('a run says what starts and finishes, and the printer says what it is still waiting on', async () => {
  const events: string[] = [];
  const { deps } = clock();
  const suite = suiteOf([check('wake', async () => live('woke'), {}), check('offline', async () => live('held'), { removesFixture: true })], ['claude-haiku-5-5'], []);
  await runSuite(suite, { ...deps, progress: (e) => { events.push(e.kind === 'note' ? e.text : `${e.what}: ${e.kind === 'started' ? 'started' : e.result}`); } }, never);
  assert.deepEqual(events.map((e) => e.replace(/cleanup \(.*?\): /, 'cleanup: ')), [
    'fixtures: started', 'fixtures: launch returned', 'check 1/2 wake: started', 'check 1/2 wake: pass',
    'check 2/2 offline: started', 'check 2/2 offline: pass', 'cleanup: started', 'cleanup: 3 of 3 listed item(s) confirmed cleaned',
  ]);
  let at = 0;
  const printed: string[] = [];
  const printer = progressPrinter((line) => { printed.push(line); }, () => at);
  printer.tick();
  printer.event({ kind: 'started', what: 'check 1/2 wake', limitMs: 180_000 });
  at = 75_000;
  printer.tick();
  at = 80_000;
  printer.event({ kind: 'finished', what: 'check 1/2 wake', result: 'pass' });
  printer.tick();
  assert.deepEqual(printed, ['[0:00] check 1/2 wake: started (limit 180 s)', '[1:15] check 1/2 wake: still running, 75 s of 180 s', '[1:20] check 1/2 wake: pass after 80 s']);
  printed.length = 0;
  printer.event({ kind: 'note', text: 'check 1/1 TOKEN=fixture-only\n[9:99] forged line\u001b[2J: not run' });
  assert.equal(printed.length, 1);
  assert.doesNotMatch(printed[0]!, /fixture-only|[\n\u001b]/, 'a suite id cannot leak a token shape, start a line or send a control code');
});
