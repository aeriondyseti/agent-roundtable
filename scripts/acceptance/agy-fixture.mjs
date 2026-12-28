// Throwaway agy (Antigravity CLI) fixture for acceptance runs (NOT Kevin's sessions).
//
// Hosted headless (no window, no typing) by one long-lived print-mode process:
//   agy --input-format stream-json --output-format stream-json -p=
// in the scratch room, with stdin held open. Exactly one prompt is written, telling the agent to join from its shell
// (`roundtable join`, which hands the room its delivery address and token). Every later message reaches it through
// the room (`agy agentapi send-message`, the delivery path under test), never through stdin.
//
// Why print mode and not `agy acp`: under ACP the agent's shell has no ANTIGRAVITY_LS_ADDRESS, ANTIGRAVITY_CSRF_TOKEN
// or ANTIGRAVITY_LS_VERSION, so it cannot join (008.05 notes). Print mode has no per-session MCP servers and agy's
// own MCP config is Kevin's (invariant 8), so the fixture answers with the room CLI through a wrapper script.
// Never `--conversation`/`--continue`: a second agy process on a conversation forks it (008.01).
//
// Stop closes stdin, ends agy and deletes the conversation (`agy conversations clean -y <id>`), then checks it is gone.
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** The cheapest agy model (Kevin, 2026-12-17: live checks run on the smallest Gemini); VP_AGY_MODEL overrides it. */
export const AGY_FIXTURE_MODEL = process.env.VP_AGY_MODEL || 'gemini-4-hydrogen-low';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const RULES = (name, joinScript, roomScript) => `You are "${name}", a throwaway acceptance-test fixture in a chat room. Rules:
- Now: run exactly this shell command once, in the current directory: node ${joinScript}
  Then end your turn. Do nothing else.
- Later, room messages arrive whose first line starts with "[roundtable". Each has an id after '#' in that first line and may end with a line "snapshot: <token>". Handle EVERY such message, including ones that arrive while you are working, with one shell command per message, run in the current directory:
  - If the body starts with the uppercase word "RELAY" followed by a name: node ${roomScript} send --to <that name> ping
  - If the body is just an acknowledgement ("ack" / "ACK"): do nothing for it (no reply loops).
  - Otherwise: node ${roomScript} reply <id> --snapshot <token> ack   (leave out --snapshot <token> if the message has no snapshot line)
  Then end your turn.
- Never run any other command, never write files, never explain.`;

function writeScripts(root, dist, name) {
  const env = `{ ...process.env, ROUNDTABLE_ROOT: ${JSON.stringify(root)} }`;
  const joinScript = `join-${name}.mjs`;
  writeFileSync(
    join(root, joinScript),
    `// Fixture join: \`roundtable join --as ${name}\` for the scratch room, from the agy agent's own shell.\n` +
      `import { spawnSync } from 'node:child_process';\n` +
      `const r = spawnSync(process.execPath, [${JSON.stringify(dist)}, 'join', '--as', ${JSON.stringify(name)}], { stdio: 'inherit', env: ${env} });\n` +
      `process.exit(r.status ?? 1);\n`,
  );
  const roomScript = `room-${name}.mjs`;
  writeFileSync(
    join(root, roomScript),
    `// Fixture room CLI: \`roundtable <args>\` for the scratch room, from the agy agent's own shell.\n` +
      `import { spawnSync } from 'node:child_process';\n` +
      `const r = spawnSync(process.execPath, [${JSON.stringify(dist)}, ...process.argv.slice(2)], { stdio: 'inherit', env: ${env} });\n` +
      `process.exit(r.status ?? 1);\n`,
  );
  return { joinScript, roomScript };
}

/** Conversation ids agy has saved (`agy conversations list --limit 0`), lowercased. */
async function savedConversations() {
  const { stdout } = await run('agy', ['conversations', 'list', '--limit', '0'], { windowsHide: true, maxBuffer: 1 << 22 });
  return new Set((stdout.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) ?? []).map((s) => s.toLowerCase()));
}

/**
 * Start one agy fixture in `root` (a scratch room outside every repository). `dist` = absolute path to
 * dist/cli/main.js. `who` = () => the room's participants (for status). Resolves once the agent has joined the room.
 */
export async function start({ name, root, dist, whoIs, who, joinTimeoutMs = 240_000, log = () => {}, rules = RULES }) {
  if (!name.startsWith('fx')) throw new Error('fixture names must start with "fx" (safety: never a real participant)');
  const { joinScript, roomScript } = writeScripts(root, dist, name);
  const env = { ...process.env, ROUNDTABLE_ROOT: root };
  // Only agy's own identity may reach the fixture's shell: a runner started from a Claude or Codex session would
  // otherwise hand its session's variables down, and the fixture's `roundtable join` would bind that live session.
  for (const k of Object.keys(env)) if (/^(ANTIGRAVITY_|CODEX_THREAD_ID$|CODEX_SESSION_ID$|CLAUDE_CODE_SESSION_ID$|CLAUDE_CODE_MESSAGING_TOKEN$)/i.test(k)) delete env[k];
  log(`${name} model ${AGY_FIXTURE_MODEL}`);
  const child = spawn('agy', ['--model', AGY_FIXTURE_MODEL, '--input-format', 'stream-json', '--output-format', 'stream-json', '-p='], { cwd: root, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  // A spawn that fails (agy not on PATH) emits 'error'; without a listener it would end the runner before any caller's
  // cleanup ran. It is reported through exited() and the join's error instead; a broken stdin pipe shows the same way.
  let spawnError = null;
  child.on('error', (e) => { spawnError = e; });
  child.stdin.on('error', () => {});
  const stderr = [];
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (d) => { if (stderr.join('').length < 20_000) stderr.push(d); });
  const events = []; // { at, event, stepType, state, text } for timings and evidence
  let conversationId = null;
  let results = 0;
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const s = msg.step_update ?? {};
      if (msg.event === 'init') conversationId = msg.conversation_id ?? conversationId;
      if (msg.event === 'result') results++;
      const text = JSON.stringify(s.tool_info?.parameters ?? s.text_delta ?? msg.result?.response ?? '').slice(0, 2000);
      events.push({ at: Date.now(), event: msg.event, stepType: s.step_type ?? null, state: s.state ?? msg.result?.status ?? null, text });
      // Diagnostics beside the scratch room (no token: the agent never sees it in its prompt or output).
      if (msg.event !== 'init') appendFileSync(join(root, `agy-${name}.jsonl`), JSON.stringify({ at: new Date().toISOString(), event: msg.event, step: s.step_type, state: s.state ?? msg.result?.status, excerpt: line.slice(0, 600) }) + '\n');
    }
  });
  let activity = 'unknown';
  let polling = true;
  const poll = (async () => {
    while (polling) {
      try {
        const p = conversationId && who ? (await who()).find((x) => x.name === name && x.sessionId === conversationId) : null;
        if (p) activity = p.activity ?? 'unknown';
      } catch { /* room busy or gone */ }
      await sleep(500);
    }
  })();
  const exited = () => spawnError !== null || child.exitCode !== null || child.signalCode !== null;
  const stopAll = async () => {
    polling = false;
    await poll;
    const errors = [];
    child.stdin.end();
    for (let i = 0; i < 40 && !exited(); i++) await sleep(250);
    if (!exited()) child.kill();
    for (let i = 0; i < 20 && !exited(); i++) await sleep(250);
    if (!exited()) errors.push('agy did not exit');
    if (conversationId) {
      try { await run('agy', ['conversations', 'clean', '-y', conversationId], { windowsHide: true }); } catch (e) { errors.push(`agy conversations clean: ${(e.stderr || e.message || '').toString().trim()}`); }
      if ((await savedConversations()).has(conversationId.toLowerCase())) errors.push(`conversation ${conversationId} still saved`);
    } else if (!spawnError) errors.push('no conversation id seen: check `agy conversations list` for a leftover');
    if (errors.length) throw new Error(`fixture ${name}: cleanup incomplete: ${errors.join('; ')}`);
  };
  const started = Date.now();
  try {
    child.stdin.write(JSON.stringify({ event: 'user', message: { content: rules(name, joinScript, roomScript) } }) + '\n');
    while (results === 0 && !exited() && Date.now() - started < joinTimeoutMs) await sleep(250);
    if (spawnError) throw new Error(`fixture ${name}: agy could not start (${spawnError.code ?? spawnError.message})`);
    if (!conversationId) throw new Error(`fixture ${name}: agy reported no conversation id`);
    log(`${name} agy conversation ${conversationId}`);
    let joined = false;
    while (!joined && Date.now() - started < joinTimeoutMs) {
      joined = await whoIs(name, conversationId);
      if (!joined) await sleep(1000);
    }
    if (!joined) throw new Error(`fixture ${name}: did not join the room within ${joinTimeoutMs}ms (agy: ${JSON.stringify(events.filter((e) => e.stepType === 'tool' || e.event === 'result').map((e) => `${e.state} ${e.text}`)).slice(0, 800)})`);
  } catch (err) {
    await stopAll().catch((e) => { err.message += ` (and cleanup failed: ${e.message})`; });
    err.message += stderr.length ? ` [agy stderr: ${stderr.join('').slice(-600)}]` : '';
    throw err;
  }
  return {
    name, harness: 'agy', sessionId: conversationId, pid: child.pid, events,
    /** From agy's stream: the first event after `sinceMs` naming the message (received), then the agent's first step. */
    async times(messageId, sinceMs) {
      const out = { receivedAt: null, promptAt: null, turnStartAt: null };
      for (const e of events) {
        if (e.at < sinceMs - 1000) continue;
        if (out.receivedAt === null) {
          if (e.text.includes(messageId)) { out.receivedAt = e.at; out.promptAt = e.at; }
          continue;
        }
        if (e.stepType === 'agent_response' || e.stepType === 'tool') { out.turnStartAt = e.at; break; }
      }
      return out;
    },
    status() { return exited() ? 'gone' : activity; },
    async stop() { await stopAll(); },
  };
}
