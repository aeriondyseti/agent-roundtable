// Live check of `roundtable compaction-hook` (013.01): throwaway Claude Code and Codex runs compact their context, and a
// scratch room must show each one compacting and then finished. A subagent's compaction must change nothing.
// Usage: npm run build, then: node scripts/acceptance/smoke-compaction.mjs   (about a minute; real, small model calls)
// The hooks are given per run on the command line: no harness configuration is read for them or written.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const LIMIT_MS = 60_000;
const main = resolve('dist/cli/main.js').replaceAll('\\', '/');
const command = `node ${main} compaction-hook`;
const { RoomClient } = await import(pathToFileURL(resolve('dist/ipc/client.js')).href);
const root = mkdtempSync(join(tmpdir(), 'vpfix-compaction-'));
// A harness started from an agent's shell must not inherit that agent's identity, or another room's root.
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|ANTIGRAVITY|ROUNDTABLE)/i.test(k)));
Object.assign(process.env, { ROUNDTABLE_ROOT: root });
execFileSync('git', ['init', '-q', root], { env, windowsHide: true });
for (let i = 0; i < 4; i++) writeFileSync(join(root, `f${i}.txt`), Array.from({ length: 700 }, (_, k) => `line ${k} of file ${i}: ${randomUUID()} lorem ipsum`).join('\n'));

const READ = 'Read the files f0.txt, f1.txt, f2.txt and f3.txt in the current folder completely, one per step. Then say DONE.';
const DELEGATE = `Start one subagent with this task: '${READ}' Read nothing yourself. Wait for it, then say DONE.`;
const client = await RoomClient.connect(root, { client: 'tui' });
const seen = new Map(); // name -> the compacting states the room published, in order
client.onEvent((e) => {
  if (e.type !== 'participant.updated' || !e.participant.compacting) return;
  const states = seen.get(e.participant.name) ?? [];
  const text = JSON.stringify(e.participant.compacting);
  if (states.at(-1) !== text) { states.push(text); console.log(new Date().toISOString().slice(11, 23), e.participant.name, text); }
  seen.set(e.participant.name, states);
});
await client.request('subscribe', {});
const join2 = (name, harness, sessionId) => client.request('join', { name, native: { harness, sessionId, source: harness === 'claude' ? 'claude-ancestry' : 'codex-env' } });

function run(file, args, onLine) {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd: root, env: { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '100000' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const keep = (line) => { tail = (tail + line + '\n').slice(-600); onLine?.(line); };
    createInterface({ input: child.stdout }).on('line', keep);
    createInterface({ input: child.stderr }).on('line', keep);
    const timer = setTimeout(() => child.kill(), LIMIT_MS);
    child.on('error', (e) => { clearTimeout(timer); done({ code: null, tail: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); done({ code, tail }); });
  });
}
async function claude(name, prompt) {
  const id = randomUUID();
  await join2(name, 'claude', id);
  const hook = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  const settings = join(root, `${name}.json`);
  writeFileSync(settings, JSON.stringify({ hooks: { PreCompact: hook, PostCompact: hook } }));
  return run('claude', ['-p', '--model', 'haiku', '--settings', settings, '--setting-sources', 'project', '--allowedTools', 'Read,Agent,Task', '--session-id', id, prompt]);
}
async function codex(name, prompt) {
  const hook = `[{hooks=[{type="command",command="${command}",timeout=10}]}]`;
  let joined = null;
  const result = await run('codex', ['exec', '--json', '--skip-git-repo-check', '-s', 'read-only', '--dangerously-bypass-hook-trust', '-c', `hooks.PreCompact=${hook}`, '-c', `hooks.PostCompact=${hook}`,
    '-c', 'model_auto_compact_token_limit=30000', '-c', 'model_reasoning_effort=low', '-m', 'gpt-6-luna', prompt], (line) => {
    const id = /"thread_id":"([^"]+)"/.exec(line)?.[1];
    if (id && !joined) joined = join2(name, 'codex', id);
  });
  await joined;
  return result;
}

let failed = false;
try {
  console.log('room', root);
  const runs = { 'claude-main': claude('claude-main', READ), 'claude-sub': claude('claude-sub', DELEGATE), 'codex-main': codex('codex-main', READ), 'codex-sub': codex('codex-sub', DELEGATE) };
  for (const [name, running] of Object.entries(runs)) {
    const { code, tail } = await running; // a Codex run that the limit ended still counts, if its compactions were seen
    const states = (seen.get(name) ?? []).map((s) => JSON.parse(s));
    const ok = name.endsWith('-sub') ? states.length === 0 : states.length >= 2 && states.every((s, i) => (i % 2 === 0 ? s.since !== null : s.since === null && s.ended.by !== 'time_limit')) && states.some((s) => s.ended?.by === 'report');
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: exit ${code}, ${states.length} state changes${ok ? '' : `\n${tail}`}`);
  }
} finally {
  await client.request('shutdown', { caller: { kind: 'human' } }).catch((e) => console.error('scratch room shutdown failed:', e.message));
  client.close();
  await new Promise((r) => setTimeout(r, 1500));
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`left behind: ${root} (${e.code})`); }
}
process.exitCode = failed ? 1 : 0;
