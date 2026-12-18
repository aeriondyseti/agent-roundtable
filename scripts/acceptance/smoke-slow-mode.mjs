// Live check of slow mode (013.02): a throwaway Claude Code run compacts in a scratch room while others post to it. An agent's
// post must come back NOT SENT, a post to two agents must reach only the other, the human's message must wait and then reach the
// real session, and the others must get one notice for each compaction.
// Usage: npm run build, then: node scripts/acceptance/smoke-slow-mode.mjs   (under a minute; real, small model calls)
// The hooks are given for this run only; no harness configuration is written. The posting agents are names with no session.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { findTranscript } from './claude-fixture.mjs';

const LIMIT_MS = 75_000;
const main = resolve('dist/cli/main.js').replaceAll('\\', '/');
const { RoomClient } = await import(pathToFileURL(resolve('dist/ipc/client.js')).href);
const root = mkdtempSync(join(tmpdir(), 'vpfix-slow-'));
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|CODEX|ANTIGRAVITY|ROUNDTABLE)/i.test(k)));
Object.assign(process.env, { ROUNDTABLE_ROOT: root });
execFileSync('git', ['init', '-q', root], { env, windowsHide: true });
for (let i = 0; i < 4; i++) writeFileSync(join(root, `f${i}.txt`), Array.from({ length: 700 }, (_, k) => `line ${k} of file ${i}: ${randomUUID()} lorem ipsum`).join('\n'));
const hook = [{ hooks: [{ type: 'command', command: `node ${main} compaction-hook`, timeout: 10 }] }];
const settings = join(root, 'settings.json');
writeFileSync(settings, JSON.stringify({ hooks: { PreCompact: hook, PostCompact: hook } }));

const ids = { worker: randomUUID(), poster: randomUUID(), bystander: randomUUID() };
const caller = (name) => ({ kind: 'agent', native: { harness: 'codex', sessionId: ids[name], source: 'codex-env' }, declaredName: null });
const human = { kind: 'human' };
const client = await RoomClient.connect(root, { client: 'tui' });
const agents = await RoomClient.connect(root, { client: 'cli', autoStart: false }); // agents' requests come from the CLI, not the TUI
const results = [];
const check = (what, ok, detail) => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : `: ${JSON.stringify(detail)}`}`); };
let onStart, onEnd;
const ends = new Set(); // the compactions whose end the room published
const started = new Promise((r) => { onStart = r; }), ended = new Promise((r) => { onEnd = r; });
client.onEvent((e) => {
  if (e.type !== 'participant.updated' || e.participant.name !== 'worker' || !e.participant.compacting) return;
  const { since, ended: end } = e.participant.compacting;
  if (since) onStart();
  else { ends.add(end.startedAt); onEnd(end); }
});
await client.request('subscribe', {});
const deliveryOf = async (id) => (await client.request('deliveries', { messageId: id })).deliveries.find((d) => d.recipient === 'worker');
const limit = setTimeout(() => { console.log('FAIL time limit'); finish(1); }, LIMIT_MS);
let child;
async function finish(code) {
  clearTimeout(limit);
  child?.kill();
  await client.request('shutdown', { caller: human }).catch((e) => console.error('scratch room shutdown failed:', e.message));
  client.close(); agents.close();
  await new Promise((r) => setTimeout(r, 1500));
  try { rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (e) { console.error(`left behind: ${root} (${e.code})`); }
  process.exit(code);
}

try {
  await agents.request('join', { name: 'worker', native: { harness: 'claude', sessionId: ids.worker, source: 'claude-ancestry' } });
  for (const name of ['poster', 'bystander']) await agents.request('join', { name, native: caller(name).native });
  child = spawn('claude', ['-p', '--model', 'haiku', '--settings', settings, '--setting-sources', 'project', '--allowedTools', 'Read', '--session-id', ids.worker,
    'Read the files f0.txt, f1.txt, f2.txt and f3.txt in the current folder completely, one per step. Then say DONE. If a room message arrives meanwhile, ignore it and go on.'],
    { cwd: root, env: { ...env, CLAUDE_CODE_AUTO_COMPACT_WINDOW: '100000' }, stdio: 'ignore', windowsHide: true });
  const exited = new Promise((r) => child.on('exit', r));
  await Promise.race([started, exited.then(() => { throw new Error('the session ended without compacting'); })]);

  const { snapshot } = await agents.request('inbox', { caller: caller('poster') });
  const refused = await agents.request('guarded_send', { caller: caller('poster'), to: ['worker'], body: 'only for you', snapshot });
  check("an agent's post to it is NOT SENT, for this reason", refused.status === 'not_sent' && refused.reason === 'recipients_compacting', refused);
  const both = await agents.request('guarded_send', { caller: caller('poster'), to: ['worker', 'bystander'], body: 'for both', snapshot });
  check('a post to two reaches the other only, and names it', both.status === 'sent' && both.result.message.to.join() === 'bystander' && both.result.message.crossing.compacting?.join() === 'worker', both);
  const marker = `directive-${randomUUID().slice(0, 8)}`;
  const { message } = await client.request('send', { caller: human, to: ['worker'], body: marker });
  await new Promise((r) => setTimeout(r, 1500)); // longer than the delivery hold and a dispatcher pass
  const waiting = await deliveryOf(message.id);
  const stillOn = (await client.request('who', {})).participants.find((p) => p.name === 'worker').compacting?.since;
  check("Kevin's message waits while it compacts", !!stillOn && waiting.state === 'queued' && waiting.waiting === 'compacting' && waiting.attempts.length === 0, { stillOn, waiting });

  const end = await ended;
  check("the compaction ends by the harness's report or its transcript", end.by !== 'time_limit', end);
  let after;
  for (let i = 0; i < 40; i++) { after = await deliveryOf(message.id); if (after.state !== 'queued') break; await new Promise((r) => setTimeout(r, 250)); }
  check('then it is submitted once, after the end', after.state === 'submitted' && after.attempts.length === 1 && after.attempts[0].startedAt >= end.startedAt && Date.parse(after.attempts[0].startedAt) >= Date.parse(end.at) - 1000, { end, after });
  let times = 0;
  for (let i = 0; i < 40 && !times; i++) { const path = findTranscript(ids.worker); times = path ? readFileSync(path, 'utf8').split(marker).length - 1 : 0; if (!times) await new Promise((r) => setTimeout(r, 250)); }
  check('and the real session has it', times > 0, { times });
  const notices = (await client.request('read', { limit: 50 })).items.filter((i) => i.message.kind === 'system');
  check('the others got one notice for each compaction that ended', notices.length === ends.size && notices.every((n) => /^worker has finished compacting/.test(n.message.body) && n.deliveries.map((d) => d.recipient).sort().join() === 'bystander,poster'), { ends: [...ends], notices });
  await finish(results.every(Boolean) ? 0 : 1);
} catch (e) {
  console.error('FAIL', e.message);
  await finish(1);
}
