#!/usr/bin/env node
// Requalify one harness against throwaway fixtures (never a working session), and compare with the last baseline:
//
//   node dist/requalify/main.js --harness claude|codex [--accept] [--suite <file>] [--out <dir>] [--baseline <file>]
//
// Exit 0: no check failed. 1: a check failed, something was left behind, or --accept was refused. 2: the run could
// not complete, which includes a harness that has no suite file yet. Reports go to probes/requalify/reports/ (not tracked); a baseline is written only with --accept.
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { release } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { resolveCodexExecutable } from '../adapters/codex/adapter.js';
import { isHarness, unhandledHarness, type Harness } from '../contracts/domain.js';
import { loadConfig } from '../core/config.js';
import { VERSION } from '../version.js';
import { safeText } from './diagnostics.js';
import { requalify } from './command.js';
import { progressPrinter } from './progress.js';

const config = loadConfig(process.env);

async function harnessVersion(harness: Harness): Promise<string> {
  let executable: string | null;
  switch (harness) {
    case 'claude': executable = 'claude'; break;
    case 'codex': executable = resolveCodexExecutable(config.codexExecutable, process.cwd(), process.env); break;
    case 'agy': executable = null; break;
    default: return unhandledHarness(harness);
  }
  if (executable === null) throw new Error(`no ${harness} executable was found`);
  const { stdout } = await promisify(execFile)(executable, ['--version'], { windowsHide: true, timeout: config.codexStatusTimeoutMs });
  const version = /\d+\.\d+\.\d+[\w.-]*/.exec(stdout)?.[0];
  if (version === undefined) throw new Error(`${harness} --version printed no version`);
  return version;
}

const { values } = parseArgs({ options: {
  harness: { type: 'string' }, suite: { type: 'string' }, out: { type: 'string' }, baseline: { type: 'string' }, accept: { type: 'boolean' },
} });
if (!isHarness(values.harness)) {
  console.error('Usage: node dist/requalify/main.js --harness claude|codex [--accept] [--suite <file>] [--out <dir>] [--baseline <file>]');
  process.exit(2);
}
const interrupt = new AbortController();
// Progress goes to stderr, so stdout stays the report. The timer is the only thing here that prints unasked.
const progress = progressPrinter((line) => console.error(line), Date.now);
const heartbeat = setInterval(() => progress.tick(), config.requalifyProgressIntervalMs);
heartbeat.unref(); // a run with nothing else left to wait on must end, not be kept alive by its own progress timer
// Every Ctrl+C only asks the run to stop: cleanup still runs, and each step of it is time-limited.
process.on('SIGINT', () => interrupt.abort());
const code = await requalify({
  harness: values.harness,
  suitePath: resolve(values.suite ?? `scripts/requalify/${values.harness}.suite.mjs`),
  outDir: resolve(values.out ?? 'probes/requalify/reports'),
  baselinePath: resolve(values.baseline ?? `probes/requalify/${values.harness}.baseline.json`),
  accept: values.accept === true,
}, {
  config, roomVersion: VERSION, os: `${process.platform} ${release()}`, node: process.version,
  now: Date.now,
  sleep: async (ms, signal) => { await sleep(ms, undefined, { signal }); },
  loadSuite: async (path) => (existsSync(path) ? await import(pathToFileURL(path).href) as unknown : null),
  harnessVersion,
  readText: (path) => (existsSync(path) ? readFileSync(path, 'utf8') : null),
  writeText: (path, text) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); },
  print: (line) => console.log(line),
  progress: (event) => progress.event(event),
}, interrupt.signal).catch((error: unknown) => {
  console.error(`requalify could not complete: ${safeText(error instanceof Error ? error.message : String(error))}`);
  return 2 as const;
});
clearInterval(heartbeat);
process.exit(code);
