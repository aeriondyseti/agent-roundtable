// Runs one harness's suite of checks and accounts for everything the run created.
import { redactText } from '../observer/activity-text.js';
import { CleanupLedger } from './ledger.js';
import type { Progress } from './progress.js';
import { isOutcome, type Check, type CheckRecord, type CheckResult, type Evidence, type LaunchedFixture, type LedgerRecord, type Session } from './types.js';

export interface Suite<S extends Session> {
  checks: readonly Check<S>[];
  /**
   * Starts the scratch room and the fixtures, each fixture on `model`. It registers each thing in the ledger before it
   * starts it, and a fixture under its own name.
   */
  launch(ledger: CleanupLedger, signal: AbortSignal, model: string, harnessVersion: string): Promise<S>;
}

export interface RunDeps {
  now: () => number;
  /** Resolves after `ms`, or rejects when the signal aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  checkTimeoutMs: number;
  launchTimeoutMs: number;
  cleanupTimeoutMs: number;
  /** The only model a fixture may run on. */
  requiredModel: string;
  harnessVersion: string;
  /** Told what starts and what finishes, so a watcher can tell a slow run from a hung one. */
  progress: (event: Progress) => void;
}

export interface RunResult {
  incomplete: string | null;
  fixtures: LaunchedFixture[];
  checks: CheckRecord[];
  cleanup: LedgerRecord[];
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function isEvidence(value: unknown): value is Evidence {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  return (e.kind === 'live' || e.kind === 'simulated') && typeof e.what === 'string' && e.what.trim() !== ''
    && typeof e.observedAt === 'number' && Number.isFinite(e.observedAt) && typeof e.value === 'string' && e.value !== '';
}

/** Anything that is not a well-formed result is a failure, and so is a pass that no live observation backs. */
export function judge(returned: unknown): CheckResult {
  if (typeof returned !== 'object' || returned === null) return { outcome: 'fail', evidence: [], detail: 'the check returned no result' };
  const r = returned as Record<string, unknown>;
  // Only the four known fields are kept: a suite may not smuggle a raw response into the report.
  const evidence = Array.isArray(r.evidence) ? r.evidence.filter(isEvidence).map((e) => ({ kind: e.kind, what: e.what, observedAt: e.observedAt, value: e.value })) : [];
  const detail = typeof r.detail === 'string' ? r.detail : '';
  if (!isOutcome(r.outcome)) return { outcome: 'fail', evidence, detail: `the check returned an unknown outcome (${String(r.outcome)}). ${detail}`.trim() };
  if (!Array.isArray(r.evidence) || evidence.length !== r.evidence.length) return { outcome: 'fail', evidence, detail: `the check returned malformed evidence. ${detail}`.trim() };
  if (r.outcome === 'pass' && !evidence.some((e) => e.kind === 'live')) return { outcome: 'fail', evidence, detail: `reported pass with no live evidence. ${detail}`.trim() };
  return { outcome: r.outcome, evidence, detail };
}

const timedOut: unique symbol = Symbol('timed out');
const interrupted: CheckResult = { outcome: 'not_tested', evidence: [], detail: 'the run was interrupted' };

/** The work's result, or `timedOut` after `ms`. Only a timeout aborts `cancel`, which tells the late work to stop. */
async function within<T>(work: Promise<T>, ms: number, deps: RunDeps, cancel: AbortController): Promise<T | typeof timedOut> {
  const timer = new AbortController();
  try {
    // A stopped timer rejects after the race is over; that rejection means nothing.
    const result = await Promise.race([work, deps.sleep(ms, timer.signal).then((): typeof timedOut => timedOut, (): typeof timedOut => timedOut)]);
    if (result === timedOut) cancel.abort();
    return result;
  } finally {
    timer.abort();
  }
}

/** Resolves when the signal aborts; never otherwise. */
const aborted = (signal: AbortSignal): Promise<void> => new Promise((done) => {
  if (signal.aborted) done();
  else signal.addEventListener('abort', () => done(), { once: true });
});

async function runCheck<S extends Session>(check: Check<S>, session: S, deps: RunDeps, runSignal: AbortSignal): Promise<CheckResult | typeof timedOut> {
  const stop = new AbortController();
  const signal = AbortSignal.any([runSignal, stop.signal]);
  try {
    const work = Promise.race([check.run({ session, now: deps.now, signal }), aborted(runSignal).then(() => interrupted)]);
    const returned = await within(work, deps.checkTimeoutMs, deps, stop);
    // An interrupted check proves nothing about the harness, whatever it returned or threw on the way out.
    if (runSignal.aborted) return interrupted;
    if (returned === timedOut) return timedOut;
    return judge(returned);
  } catch (error) {
    if (runSignal.aborted) return interrupted;
    return { outcome: 'fail', evidence: [], detail: `the check threw: ${message(error)}` };
  }
}

/** Reports are logs: mask anything shaped like a token before it is recorded. */
const describe = <S extends Session>(check: Check<S>, result: CheckResult): CheckRecord => ({
  id: check.id, title: check.title, affects: check.affects, nextStep: check.nextStep, required: check.required,
  launchMode: check.launchMode, transport: check.transport, trials: check.trials,
  outcome: result.outcome, detail: redactText(result.detail),
  evidence: result.evidence.map((e) => ({ ...e, what: redactText(e.what), value: /(?:token|secret|password|passwd|authorization|cookie|credential|key)/i.test(e.what) ? '[redacted]' : redactText(e.value) })),
});

/** A harness reports a full model id (`claude-haiku-5-5`); the required name may be the whole id or a run of its parts. */
export function modelMatches(observed: string | null, required: string): boolean {
  return observed !== null && `-${observed}-`.includes(`-${required}-`);
}

/** What `launch` returned, checked where it enters: a suite is an untyped file. */
function fixturesOf(session: unknown): LaunchedFixture[] | null {
  const list = typeof session === 'object' && session !== null ? (session as Record<string, unknown>).fixtures : null;
  if (!Array.isArray(list)) return null;
  const fixtures: LaunchedFixture[] = [];
  for (const entry of list as unknown[]) {
    const f = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof f.name !== 'string' || (typeof f.model !== 'string' && f.model !== null)) return null;
    fixtures.push({ name: f.name, model: f.model, kind: f.kind === 'live' ? 'live' : 'simulated' });
  }
  return fixtures;
}

type Attempt = Omit<RunResult, 'cleanup'>;

async function attempt<S extends Session>(suite: Suite<S>, deps: RunDeps, signal: AbortSignal, ledger: CleanupLedger): Promise<Attempt> {
  const untested = (why: string): CheckRecord[] => suite.checks.map((c) => describe(c, { outcome: 'not_tested', evidence: [], detail: why }));
  const stop = (why: string, fixtures: LaunchedFixture[]): Attempt => ({ incomplete: why, fixtures, checks: untested(why) });
  if (suite.checks.length === 0) return stop('the suite has no checks', []);
  if (!suite.checks.some((c) => c.required)) return stop('the suite has no required check', []);
  if (new Set(suite.checks.map((c) => c.id)).size !== suite.checks.length) return stop('two checks share an id', []);
  let session: S | typeof timedOut;
  const launching = new AbortController();
  deps.progress({ kind: 'started', what: 'fixtures', limitMs: deps.launchTimeoutMs });
  try {
    session = await within(suite.launch(ledger, AbortSignal.any([signal, launching.signal]), deps.requiredModel, deps.harnessVersion), deps.launchTimeoutMs, deps, launching);
  } catch (error) {
    deps.progress({ kind: 'finished', what: 'fixtures', result: 'could not start' });
    return stop(`the fixtures could not start: ${message(error)}`, []);
  }
  deps.progress({ kind: 'finished', what: 'fixtures', result: session === timedOut ? 'timed out' : 'launch returned' });
  if (session === timedOut) return stop(`the fixtures did not start within ${deps.launchTimeoutMs} ms`, []);
  const fixtures = fixturesOf(session);
  if (fixtures === null) return stop('the suite\'s launch did not return a list of fixtures, each with a name and a model', []);
  if (fixtures.length === 0) return stop('no live fixture started', fixtures);
  const listed = new Set(ledger.records().filter((e) => e.id !== null).map((e) => e.label));
  const unlisted = fixtures.find((f) => !listed.has(f.name));
  if (unlisted) return stop(`fixture ${unlisted.name} has no entry with an id in the cleanup list, so the run cannot account for it`, fixtures);
  if (fixtures.some((f) => f.kind !== 'live')) return stop('a fixture lacks live provenance', fixtures);
  const wrong = fixtures.find((f) => !modelMatches(f.model, deps.requiredModel));
  if (wrong) return stop(`fixture ${wrong.name} runs on ${wrong.model ?? 'no reported model'}, and only ${deps.requiredModel} is allowed; no check ran`, fixtures);
  const results = new Map<string, CheckResult>();
  let overdue: string | null = null;
  const ordered = [...suite.checks].sort((a, b) => Number(a.removesFixture) - Number(b.removesFixture));
  for (const [index, check] of ordered.entries()) {
    const what = `check ${index + 1}/${ordered.length} ${check.id}`;
    if (signal.aborted) results.set(check.id, interrupted);
    else if (overdue !== null) results.set(check.id, { outcome: 'not_tested', evidence: [], detail: `check ${overdue} timed out and may still be using the fixtures` });
    else {
      deps.progress({ kind: 'started', what, limitMs: deps.checkTimeoutMs });
      const result = await runCheck(check, session, deps, signal);
      if (result === timedOut) overdue = check.id;
      results.set(check.id, result === timedOut ? { outcome: 'fail', evidence: [], detail: `no result within ${deps.checkTimeoutMs} ms` } : result);
      deps.progress({ kind: 'finished', what, result: result === timedOut ? 'timed out, recorded as fail' : result.outcome });
      continue;
    }
    deps.progress({ kind: 'note', text: `${what}: not run` });
  }
  const checks = suite.checks.map((c) => describe(c, results.get(c.id) ?? { outcome: 'fail', evidence: [], detail: 'the check has no result' }));
  return { incomplete: signal.aborted ? 'the run was interrupted' : null, fixtures, checks };
}

/** Cleanup runs whatever happened, each step time-limited, and the result lists every entry with the state it ended in. */
export async function runSuite<S extends Session>(suite: Suite<S>, deps: RunDeps, signal: AbortSignal): Promise<RunResult> {
  const ledger = new CleanupLedger();
  let result: Attempt;
  try {
    result = await attempt(suite, deps, signal, ledger);
  } finally {
    // The limit is for each thing the run created, not for cleanup as a whole.
    deps.progress({ kind: 'started', what: `cleanup of ${ledger.records().length} created item(s), each limited to ${deps.cleanupTimeoutMs / 1000} s`, limitMs: null });
    await ledger.cleanAll(async (work) => {
      const outcome = await within(work, deps.cleanupTimeoutMs, deps, new AbortController());
      return outcome === timedOut ? null : outcome;
    });
    const cleaned = ledger.records().filter((e) => e.state === 'cleaned').length;
    deps.progress({ kind: 'finished', what: `cleanup of ${ledger.records().length} created item(s), each limited to ${deps.cleanupTimeoutMs / 1000} s`, result: `${cleaned} of ${ledger.records().length} cleaned` });
  }
  return { ...result, cleanup: ledger.records().map((e) => ({ ...e, detail: e.detail === null ? null : redactText(e.detail) })) };
}
