// Requalify: shapes shared by the runner, the report and the suites (task 009.01).
import type { Harness } from '../contracts/domain.js';

export const OUTCOMES = ['pass', 'fail', 'unsupported', 'not_tested'] as const;
export type Outcome = (typeof OUTCOMES)[number];

export function isOutcome(value: unknown): value is Outcome {
  return typeof value === 'string' && (OUTCOMES as readonly string[]).includes(value);
}

/** `live` was observed on a real harness session in this run; `simulated` came from a scripted stand-in. */
export interface Evidence {
  kind: 'live' | 'simulated';
  what: string;
  observedAt: number;
  value: string;
}

export interface CheckResult {
  outcome: Outcome;
  evidence: Evidence[];
  detail: string;
}

/** What the runner needs to know about a fixture. `model` is the model the harness reported, null when it reported none. */
export interface LaunchedFixture {
  kind: 'live' | 'simulated';
  name: string;
  model: string | null;
}

export interface Session {
  fixtures: readonly LaunchedFixture[];
}

export interface CheckContext<S extends Session> {
  session: S;
  now: () => number;
  signal: AbortSignal;
}

interface TrialInfo {
  launchMode?: string;
  transport?: string;
  /** Number of trials in the check plan. Results are recorded separately. */
  trials?: number;
}

export interface Check<S extends Session> extends TrialInfo {
  id: string;
  title: string;
  /** The adapter or invariant a failure points at. */
  affects: string;
  /** What to do first when this check fails. */
  nextStep: string;
  /** A required check must pass before a run can become the baseline. */
  required: boolean;
  /** Runs after every other check, because it takes a fixture away. */
  removesFixture: boolean;
  run(ctx: CheckContext<S>): Promise<unknown>;
}

export const ENTRY_STATES = ['pending', 'created', 'cleaned', 'left', 'unknown'] as const;
export type EntryState = (typeof ENTRY_STATES)[number];

export interface LedgerRecord {
  kind: string;
  label: string;
  /** null until the thing reported its id: its creation is then unconfirmed. */
  id: string | null;
  state: EntryState;
  detail: string | null;
}

export interface CheckRecord extends CheckResult, TrialInfo {
  id: string;
  title: string;
  affects: string;
  nextStep: string;
  required: boolean;
}

export interface Change {
  id: string;
  /** null: the check is not in that run. */
  before: Outcome | null;
  after: Outcome | null;
}

export interface Comparison {
  baselineHarnessVersion: string;
  baselineAcceptedAt: string;
  changes: Change[];
}

export interface Report {
  harness: Harness;
  harnessVersion: string;
  roomVersion: string;
  os: string;
  node: string;
  startedAt: string;
  requiredModel: string;
  fixtures: LaunchedFixture[];
  /** null: the run completed. Otherwise why it could not. */
  incomplete: string | null;
  checks: CheckRecord[];
  cleanup: LedgerRecord[];
  /** null: there is no baseline to compare with. */
  comparison: Comparison | null;
}
