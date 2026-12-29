// The requalify command: run one harness's suite, write the report, compare with the baseline, and accept on request.
import { join } from 'node:path';
import { unhandledHarness, type Harness } from '../contracts/domain.js';
import { safeText } from './diagnostics.js';
import type { RoomConfig } from '../core/config.js';
import { compare, parseBaseline, refusal, toBaseline } from './baseline.js';
import { exitCode, renderReport } from './report.js';
import { runSuite, type RunDeps, type Suite } from './runner.js';
import type { Check, Report, Session } from './types.js';

export interface Options {
  harness: Harness;
  suitePath: string;
  outDir: string;
  baselinePath: string;
  accept: boolean;
}

export interface CommandDeps {
  config: RoomConfig;
  roomVersion: string;
  os: string;
  node: string;
  now: () => number;
  sleep: RunDeps['sleep'];
  /** The suite module's exports, or null when there is no file at that path. */
  loadSuite: (path: string) => Promise<unknown | null>;
  harnessVersion: (harness: Harness) => Promise<string>;
  /** A file's text, or null when the file does not exist. */
  readText: (path: string) => string | null;
  writeText: (path: string, text: string) => void;
  print: (line: string) => void;
  progress: RunDeps['progress'];
}

/**
 * The only model a fixture of this harness may run on, or null for a harness requalify does not cover. Kevin's rule
 * (2026-12-28): fixtures use Haiku and Luna only. It is not a setting, so no environment variable can widen it.
 */
export function requiredModel(harness: Harness): string | null {
  switch (harness) {
    case 'claude': return 'haiku';
    case 'codex': return 'gpt-6-luna';
    case 'agy': return null;
    default: return unhandledHarness(harness);
  }
}

/** Checks a suite module's shape where it enters, or throws naming what is wrong. */
export function parseSuite(exports: unknown): Suite<Session> {
  const suite = (typeof exports === 'object' && exports !== null ? (exports as Record<string, unknown>).suite : null) as Record<string, unknown> | null | undefined;
  if (typeof suite !== 'object' || suite === null) throw new Error('the suite file must export `suite`');
  if (typeof suite.launch !== 'function') throw new Error('suite.launch must be a function');
  if (!Array.isArray(suite.checks)) throw new Error('suite.checks must be a list');
  suite.checks.forEach((entry: unknown, i) => {
    const c = (typeof entry === 'object' && entry !== null ? entry : {}) as Record<string, unknown>;
    const metadata = c.launchMode !== undefined || c.transport !== undefined || c.trials !== undefined;
    if (metadata && !(typeof c.launchMode === 'string' && typeof c.transport === 'string' &&
        typeof c.trials === 'number' && Number.isSafeInteger(c.trials) && c.trials > 0))
      throw new Error('Expected launchMode and transport strings and a positive trial count');
    const ok = typeof c.id === 'string' && c.id !== '' && typeof c.title === 'string' && typeof c.affects === 'string' && typeof c.nextStep === 'string'
      && typeof c.required === 'boolean' && typeof c.removesFixture === 'boolean' && typeof c.run === 'function';
    if (!ok) throw new Error(`suite.checks[${i}] needs id, title, affects, nextStep, required, removesFixture and run`);
  });
  return { checks: suite.checks as Check<Session>[], launch: suite.launch as Suite<Session>['launch'] };
}

/** Runs the command and returns its exit code. Failures to even start are code 2, with the reason printed. */
export async function requalify(options: Options, deps: CommandDeps, signal: AbortSignal): Promise<0 | 1 | 2> {
  const model = requiredModel(options.harness);
  if (model === null) {
    deps.print(`requalify does not cover ${options.harness}.`);
    return 2;
  }
  let suite: Suite<Session>;
  let harnessVersion: string;
  let baseline: ReturnType<typeof parseBaseline> | null;
  try {
    const exports = await deps.loadSuite(options.suitePath);
    if (exports === null) throw new Error(`there is no suite at ${options.suitePath}`);
    suite = parseSuite(exports);
    harnessVersion = await deps.harnessVersion(options.harness);
    const text = deps.readText(options.baselinePath);
    baseline = text === null ? null : parseBaseline(text);
    if (baseline !== null && baseline.harness !== options.harness) throw new Error(`the baseline at ${options.baselinePath} is for ${baseline.harness}`);
  } catch (error) {
    deps.print(`requalify could not start: ${safeText(error instanceof Error ? error.message : String(error))}`);
    return 2;
  }
  const startedAt = new Date(deps.now()).toISOString();
  deps.progress({ kind: 'note', text: `requalifying ${options.harness} ${harnessVersion} with ${suite.checks.length} checks, fixtures on ${model} only` });
  const run = await runSuite(suite, {
    now: deps.now, sleep: deps.sleep, progress: deps.progress, harnessVersion, requiredModel: model, checkTimeoutMs: deps.config.requalifyCheckTimeoutMs,
    launchTimeoutMs: deps.config.requalifyLaunchTimeoutMs, cleanupTimeoutMs: deps.config.requalifyCleanupTimeoutMs,
  }, signal);
  const raw: Report = {
    harness: options.harness, harnessVersion, roomVersion: deps.roomVersion, os: deps.os, node: deps.node, startedAt, requiredModel: model,
    ...run,
    comparison: baseline === null ? null : compare(baseline, run.checks),
  };
  // Run all strings, including errors, resource labels and model metadata, through the same filter.
  const json = JSON.stringify(raw, (_, v: unknown) => typeof v === 'string' ? safeText(v) : v, 1);
  const report: Report = JSON.parse(json);
  const base = join(options.outDir, `${startedAt.replace(/[:.]/g, '-')}-${options.harness}`);
  deps.print(renderReport(report)); // printed first, so a report that can't be written is still seen
  try {
    deps.writeText(`${base}.json`, `${json}\n`);
    deps.writeText(`${base}.md`, renderReport(report));
  } catch (error) {
    deps.print(`The report could not be written to ${options.outDir}: ${safeText(error instanceof Error ? error.message : String(error))}`);
    return 2;
  }
  deps.print(`Report written to ${base}.md and ${base}.json.`);
  const code = exitCode(report);
  if (!options.accept) return code;
  const why = refusal(report);
  if (why !== null) {
    deps.print(`Not accepted as the baseline: ${why}.`);
    return code === 0 ? 1 : code;
  }
  deps.writeText(options.baselinePath, `${JSON.stringify(toBaseline(report, startedAt), null, 1)}\n`);
  deps.print(`Accepted as the baseline: ${options.baselinePath}.`);
  return code;
}
