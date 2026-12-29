// The last qualified run of a harness, and how a new report differs from it.
import { isHarness, type Harness } from '../contracts/domain.js';
import { isOutcome, type Change, type Comparison, type Outcome, type Report } from './types.js';

export interface Baseline {
  harness: Harness;
  harnessVersion: string;
  roomVersion: string;
  acceptedAt: string;
  checks: { id: string; outcome: Outcome }[];
}

/** Parses a baseline file's text, or throws naming the field that is wrong. */
export function parseBaseline(text: string): Baseline {
  const raw: unknown = JSON.parse(text);
  if (typeof raw !== 'object' || raw === null) throw new Error('baseline: not an object');
  const b = raw as Record<string, unknown>;
  if (!isHarness(b.harness)) throw new Error('baseline: harness is not a known harness');
  const text3 = (['harnessVersion', 'roomVersion', 'acceptedAt'] as const).map((key) => {
    const value = b[key];
    if (typeof value !== 'string' || value === '') throw new Error(`baseline: ${key} is missing`);
    return value;
  });
  if (!Array.isArray(b.checks)) throw new Error('baseline: checks is not a list');
  const checks = b.checks.map((entry: unknown, i) => {
    const c = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    if (typeof c.id !== 'string' || !isOutcome(c.outcome)) throw new Error(`baseline: checks[${i}] needs an id and a known outcome`);
    return { id: c.id, outcome: c.outcome };
  });
  return { harness: b.harness, harnessVersion: text3[0]!, roomVersion: text3[1]!, acceptedAt: text3[2]!, checks };
}

/** Every check whose outcome differs from the baseline's, including checks only one of the two has. */
export function compare(baseline: Baseline, checks: readonly { id: string; outcome: Outcome }[]): Comparison {
  const before = new Map(baseline.checks.map((c) => [c.id, c.outcome] as const));
  const after = new Map(checks.map((c) => [c.id, c.outcome] as const));
  const changes: Change[] = [];
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(id) ?? null;
    const now = after.get(id) ?? null;
    if (was !== now) changes.push({ id, before: was, after: now });
  }
  return { baselineHarnessVersion: baseline.harnessVersion, baselineAcceptedAt: baseline.acceptedAt, changes };
}

/** Why this report can't become the baseline, or null when it can. A first or incomplete run is never promoted by default. */
export function refusal(report: Report): string | null {
  if (report.incomplete !== null) return `the run did not complete: ${report.incomplete}`;
  const short = report.checks.filter((c) => c.required && c.outcome !== 'pass');
  if (short.length > 0) return `required checks did not pass: ${short.map((c) => `${c.id} (${c.outcome})`).join(', ')}`;
  const dirty = report.cleanup.filter((e) => e.state !== 'cleaned');
  if (dirty.length > 0) return `cleanup is not complete: ${dirty.map((e) => `${e.kind} ${e.label} (${e.state})`).join(', ')}`;
  return null;
}

export function toBaseline(report: Report, acceptedAt: string): Baseline {
  return {
    harness: report.harness,
    harnessVersion: report.harnessVersion,
    roomVersion: report.roomVersion,
    acceptedAt,
    checks: report.checks.map((c) => ({ id: c.id, outcome: c.outcome })),
  };
}
