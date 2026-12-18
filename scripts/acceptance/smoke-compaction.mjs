// Live check of `roundtable compaction-hook` (013.01): throwaway Claude Code and Codex runs compact their context, and a
// scratch room must show each one compacting and then finished. A subagent's compaction must change nothing: a second hook
// keeps a log, so that this case counts only when a subagent really compacted.
// Usage: npm run build, then: node scripts/acceptance/smoke-compaction.mjs   (under a minute; real, small model calls)
// The hooks are given per run. The user's harness configuration is neither written nor, where a harness allows it, read, so
// that the trust that Codex is told to skip covers only these hooks: `codex exec` runs without it, and the app server of the
// manual case, which can't, runs without plugins and refuses to start when any other hook is enabled.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

const witness = join(root, 'witness.mjs').replaceAll('\\', '/');
writeFileSync(witness, `import { appendFileSync, readFileSync } from 'node:fs';
const j = JSON.parse(readFileSync(0, 'utf8'));
appendFileSync(process.argv[2], JSON.stringify({ event: j.hook_event_name, trigger: j.trigger, subagent: !!j.agent_id }) + '\\n');
`);
const logOf = (name) => join(root, `${name}.log`).replaceAll('\\', '/');
const witnessed = (name) => (existsSync(logOf(name)) ? readFileSync(logOf(name), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
const commands = (name) => [command, `node ${witness} ${logOf(name)}`];

const READ = 'Read the files f0.txt, f1.txt, f2.txt and f3.txt in the current folder completely, one per step, and show the whole text (if your tool takes max_output_tokens, set it to 20000). Then say DONE.'; // a cut-off read never fills the context
const DELEGATE = `Start one subagent with this task, word for word: '${READ}' Read nothing yourself. Wait for it, then say DONE.`;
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
await client.request('pause', { caller: { kind: 'human' } }); // the notices of slow mode must not reach the other runs
const SOURCE = { claude: 'claude-ancestry', codex: 'codex-env' };
function join2(name, harness, sessionId) {
  if (!SOURCE[harness]) throw new Error(`no identity source for ${harness}`);
  return client.request('join', { name, native: { harness, sessionId, source: SOURCE[harness] } });
}

/** Runs a harness until it finishes, has shown one whole compaction (`main` or `subagent`), or reaches the limit. */
function run(name, file, args, onLine) {
  return new Promise((done) => {
    const child = spawn(file, args, { cwd: root, env: { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '100000' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let tail = '';
    const keep = (line) => { tail = (tail + line + '\n').slice(-600); onLine?.(line); };
    createInterface({ input: child.stdout }).on('line', keep);
    createInterface({ input: child.stderr }).on('line', keep);
    const timer = setTimeout(() => child.kill(), LIMIT_MS);
    const enough = setInterval(() => {
      if (!witnessed(name).some((w) => w.event === 'PostCompact')) return;
      clearInterval(enough);
      setTimeout(() => child.kill(), 2_000); // the room's own hook runs beside the witness: let a report arrive
    }, 500);
    const stop = () => { clearTimeout(timer); clearInterval(enough); };
    child.on('error', (e) => { stop(); done({ code: null, tail: e.message }); });
    child.on('close', (code) => { stop(); done({ code, tail }); });
  });
}
async function claude(name, prompt) {
  const id = randomUUID();
  await join2(name, 'claude', id);
  const hook = [{ hooks: commands(name).map((c) => ({ type: 'command', command: c, timeout: 10 })) }];
  const settings = join(root, `${name}.json`);
  writeFileSync(settings, JSON.stringify({ hooks: { PreCompact: hook, PostCompact: hook } }));
  return run(name, 'claude', ['-p', '--model', 'haiku', '--settings', settings, '--setting-sources', 'project', '--allowedTools', 'Read,Agent,Task', '--session-id', id, prompt]);
}
const codexHook = (name) => `[{hooks=[${commands(name).map((c) => `{type="command",command="${c}",timeout=10}`).join(',')}]}]`;
// `codex exec` runs without the user's configuration, which is where Windows gets its sandbox from.
const SANDBOX = process.platform === 'win32' ? ['-c', 'windows.sandbox="elevated"'] : [];
async function codex(name, prompt) {
  let joined = null;
  const result = await run(name, 'codex', ['exec', '--ignore-user-config', '--json', '--skip-git-repo-check', '-s', 'read-only', '--dangerously-bypass-hook-trust', ...SANDBOX, '-c', `hooks.PreCompact=${codexHook(name)}`, '-c', `hooks.PostCompact=${codexHook(name)}`,
    '-c', 'model_auto_compact_token_limit=20000', '-c', 'model_reasoning_effort=low', '-m', 'gpt-6-luna', prompt], (line) => {
    const id = /"thread_id":"([^"]+)"/.exec(line)?.[1];
    if (id && !joined) joined = join2(name, 'codex', id);
  });
  await joined;
  return result;
}

/** Codex's `/compact`: the request its TUI makes, through a private app server. */
async function codexManual(name) {
  const child = spawn('codex', ['-c', 'features.plugins=false', '-c', `hooks.PreCompact=${codexHook(name)}`, '-c', `hooks.PostCompact=${codexHook(name)}`, 'app-server', '--listen', 'stdio://'], { cwd: root, env, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  const pending = new Map();
  let id = 0, turnDone = () => {};
  const gone = new Promise((_, reject) => {
    child.on('error', reject);
    child.on('close', () => reject(new Error('the app server ended')));
  });
  gone.catch(() => {});
  const timer = setTimeout(() => child.kill(), LIMIT_MS);
  createInterface({ input: child.stdout }).on('line', (line) => {
    const m = JSON.parse(line);
    const p = m.method === undefined ? pending.get(m.id) : undefined;
    if (p) m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
    if (m.method === 'turn/completed') turnDone();
  });
  const rpc = (method, params) => Promise.race([gone, new Promise((resolve, reject) => { pending.set(++id, { resolve, reject }); child.stdin.write(JSON.stringify({ id, method, params }) + '\n'); })]);
  const turn = async (method, params) => { const done = new Promise((r) => { turnDone = r; }); await rpc(method, params); await Promise.race([gone, done]); };
  try {
    await rpc('initialize', { clientInfo: { name: 'compaction_smoke', version: '0.1' }, capabilities: { experimentalApi: true } });
    child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
    const others = (await rpc('hooks/list', { cwds: [root] })).data.flatMap((d) => d.hooks).filter((h) => h.enabled && h.source !== 'sessionFlags');
    if (others.length) throw new Error(`not run: ${others.length} other hook(s) are enabled, and the trust setting would cover them`);
    const { thread } = await rpc('thread/start', { cwd: root, model: 'gpt-6-luna', sandbox: 'read-only', approvalPolicy: 'never', config: { model_reasoning_effort: 'low', bypass_hook_trust: true } });
    try {
      await join2(name, 'codex', thread.id);
      await turn('turn/start', { threadId: thread.id, input: [{ type: 'text', text: 'Say HELLO and nothing else.' }] });
      await turn('thread/compact/start', { threadId: thread.id });
    } finally {
      await rpc('thread/delete', { threadId: thread.id });
    }
    return { code: 0, tail: '' };
  } catch (e) {
    return { code: 1, tail: e.message };
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}

let failed = false;
const reported = new Set(); // harnesses with an end that came from the hook: the transcript may show a single one first
try {
  console.log('room', root);
  const runs = { 'claude-main': claude('claude-main', READ), 'claude-sub': claude('claude-sub', DELEGATE), 'codex-main': codex('codex-main', READ), 'codex-sub': codex('codex-sub', DELEGATE), 'codex-manual': codexManual('codex-manual') };
  for (const [name, running] of Object.entries(runs)) {
    const { code, tail } = await running;
    const states = (seen.get(name) ?? []).map((s) => JSON.parse(s));
    const seenByHooks = witnessed(name);
    const ok = name.endsWith('-sub') ? states.length === 0 && seenByHooks.some((w) => w.subagent && w.event === 'PostCompact') && seenByHooks.every((w) => w.subagent) : states.length >= 2 && states.every((s, i) => (i % 2 === 0 ? s.since !== null : s.since === null && s.ended.by !== 'time_limit'));
    for (const s of states) if (s.ended?.by === 'report') reported.add(name.split('-')[0]);
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${states.length} state changes, hooks ran for ${seenByHooks.filter((w) => w.subagent).length} subagent and ${seenByHooks.filter((w) => !w.subagent).length} main events (${[...new Set(seenByHooks.map((w) => w.trigger))]})${ok ? '' : `\n${tail}`}`);
  }
  for (const harness of ['claude', 'codex']) {
    const ok = reported.has(harness);
    failed ||= !ok;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${harness}: at least one end came from its hook`);
  }
} finally {
  await client.request('shutdown', { caller: { kind: 'human' } }).catch((e) => console.error('scratch room shutdown failed:', e.message));
  client.close();
  await new Promise((r) => setTimeout(r, 1500));
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`left behind: ${root} (${e.code})`); }
}
process.exitCode = failed ? 1 : 0;
