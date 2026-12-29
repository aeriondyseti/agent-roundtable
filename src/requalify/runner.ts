// Runs one harness's suite of checks and accounts for everything the run created.
import { CleanupLedger } from './ledger.js';
import { isOutcome, type Check, type CheckRecord, type CheckResult, type Evidence, type LaunchedFixture, type LedgerRecord, type Session } from './types.js';

export interface Suite<S extends Session> {
  checks: readonly Check<S>[];
  /** Starts the scratch room and the fixtures. It registers each thing in the ledger before it starts it. */
  launch(ledger: CleanupLedger, signal: AbortSignal): Promise<S>;
}

export interface RunDeps {
  now: () => number;
  /** Resolves after `ms`, or rejects when the signal aborts. */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  checkTimeoutMs: number;
  /** The only model a fixture may run on. */
  requiredModel: string;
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
  return (e.kind === 'live' || e.kind === 'simulated') && typeof e.what === 'string' && typeof e.observedAt === 'number' && typeof e.value === 'string';
}

/** Anything that is not a well-formed result is a failure, and so is a pass that no live observation backs. */
export function judge(returned: unknown): CheckResult {
  if (typeof returned !== 'object' || returned === null) return { outcome: 'fail', evidence: [], detail: 'the check returned no result' };
  const r = returned as Record<string, unknown>;
  const evidence = Array.isArray(r.evidence) ? r.evidence.filter(isEvidence) : [];
  const detail = typeof r.detail === 'string' ? r.detail : '';
  if (!isOutcome(r.outcome)) return { outcome: 'fail', evidence, detail: `the check returned an unknown outcome (${String(r.outcome)}). ${detail}`.trim() };
  if (!Array.isArray(r.evidence) || evidence.length !== r.evidence.length) return { outcome: 'fail', evidence, detail: `the check returned malformed evidence. ${detail}`.trim() };
  if (r.outcome === 'pass' && !evidence.some((e) => e.kind === 'live')) return { outcome: 'fail', evidence, detail: `reported pass with no live evidence. ${detail}`.trim() };
  return { outcome: r.outcome, evidence, detail };
}

async function runCheck<S extends Session>(check: Check<S>, session: S, deps: RunDeps, runSignal: AbortSignal): Promise<CheckResult> {
  const timer = new AbortController();
  const signal = AbortSignal.any([runSignal, timer.signal]);
  const timedOut = Symbol('timed out');
  try {
    const returned = await Promise.race([
      check.run({ session, now: deps.now, signal }),
      deps.sleep(deps.checkTimeoutMs, timer.signal).then(() => timedOut, () => timedOut), // a stopped timer rejects after the race is over
    ]);
    if (returned === timedOut) return { outcome: 'fail', evidence: [], detail: `no result within ${deps.checkTimeoutMs} ms` };
    return judge(returned);
  } catch (error) {
    return { outcome: 'fail', evidence: [], detail: `the check threw: ${message(error)}` };
  } finally {
    timer.abort(); // stops the timer, or tells a check that timed out to stop
  }
}

const describe = <S extends Session>(check: Check<S>, result: CheckResult): CheckRecord =>
  ({ id: check.id, title: check.title, affects: check.affects, required: check.required, ...result });

type Attempt = Omit<RunResult, 'cleanup'>;

async function attempt<S extends Session>(suite: Suite<S>, deps: RunDeps, signal: AbortSignal, ledger: CleanupLedger): Promise<Attempt> {
  const untested = (why: string): CheckRecord[] => suite.checks.map((c) => describe(c, { outcome: 'not_tested', evidence: [], detail: why }));
  const stop = (why: string, fixtures: LaunchedFixture[]): Attempt => ({ incomplete: why, fixtures, checks: untested(why) });
  if (suite.checks.length === 0) return stop('the suite has no checks', []);
  if (!suite.checks.some((c) => c.required)) return stop('the suite has no required check', []);
  if (new Set(suite.checks.map((c) => c.id)).size !== suite.checks.length) return stop('two checks share an id', []);
  let session: S;
  try {
    session = await suite.launch(ledger, signal);
  } catch (error) {
    return stop(`the fixtures could not start: ${message(error)}`, []);
  }
  const fixtures = session.fixtures.map((f) => ({ name: f.name, model: f.model }));
  if (fixtures.length === 0) return stop('no live fixture started', fixtures);
  const wrong = fixtures.find((f) => f.model !== deps.requiredModel);
  if (wrong) return stop(`fixture ${wrong.name} runs on ${wrong.model ?? 'no reported model'}, and only ${deps.requiredModel} is allowed; no check ran`, fixtures);
  const results = new Map<string, CheckResult>();
  for (const check of [...suite.checks].sort((a, b) => Number(a.removesFixture) - Number(b.removesFixture))) {
    results.set(check.id, signal.aborted ? { outcome: 'not_tested', evidence: [], detail: 'the run was interrupted' } : await runCheck(check, session, deps, signal));
  }
  const checks = suite.checks.map((c) => describe(c, results.get(c.id) ?? { outcome: 'fail', evidence: [], detail: 'the check has no result' }));
  return { incomplete: signal.aborted ? 'the run was interrupted' : null, fixtures, checks };
}

/** Cleanup runs whatever happened, and the result lists every entry with the state it ended in. */
export async function runSuite<S extends Session>(suite: Suite<S>, deps: RunDeps, signal: AbortSignal): Promise<RunResult> {
  const ledger = new CleanupLedger();
  let result: Attempt;
  try {
    result = await attempt(suite, deps, signal, ledger);
  } finally {
    await ledger.cleanAll();
  }
  return { ...result, cleanup: ledger.records() };
}
