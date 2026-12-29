// A throwaway Claude Code fixture for the requalify suite: never Kevin's sessions or a working agent's.
// Starts `claude --bg` in the scratch room on the one allowed model, limited by a launch flag to four room tools
// (no settings are changed), and told to answer every room message with a one-word reply. It is listed in the run's
// cleanup list before it starts. Used by scripts/requalify/claude.suite.mjs; not run by itself.
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { activityOf } from '../../dist/adapters/claude/adapter.js';
import { claudeBuild, claudeTurn } from '../../dist/requalify/claude-transcript.js';
import { modelMatches } from '../../dist/requalify/runner.js';
import { FIXTURE_PREFIX, findTranscript } from '../acceptance/claude-fixture.mjs';

const run = promisify(execFile);
const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude');
const TOOLS = ['join', 'send', 'read', 'who'].map((tool) => `mcp__roundtable__roundtable_${tool}`);
const RULES = (name) => `You are "${name}", a throwaway test fixture in a chat room. Rules:
- First, call roundtable_join with name "${name}". Then end your turn.
- Handle EVERY room message you see, one roundtable_send per message, in the order they arrived. That includes a message that arrives while you are already working (it may appear as a queued or attached message in the same turn). Then end your turn.
- If a room message's body starts with the uppercase word "RELAY" followed by a name, call roundtable_send: to = [that name], text = "ping" (no reply_to).
- If a room message's body is just an acknowledgement ("ack" / "ACK"), do nothing for it (no reply loops).
- For every other room message, call roundtable_send: to = [the sender's name], reply_to = the message id shown after '#' in its header, snapshot = the token on its "snapshot:" line, text = the single word "ack".
- If a send answers NOT SENT, nothing was sent. Send that SAME reply again (same to, same reply_to, same text) with the snapshot and revises_attempt_id the refusal gives you, and repeat until it is sent. Never change reply_to on a retry.
- A NOT SENT result can show a new room message. That message still needs its own separate reply, after the one you were sending.
- If a room message says it is only a preview, do not try to open the rest: roundtable_inbox is not available to you. Send your reply as usual; the NOT SENT result shows you the rest, and the retry rule above then applies.
- Before you end your turn, check that every room message you saw in this turn got its own sent reply.
- Never call any other tool, never write files, never explain.`;

/** Claude's own session registry. A file being rewritten is skipped: the next read sees it. */
function records() {
  const dir = join(CLAUDE_DIR, 'sessions');
  if (!existsSync(dir)) return [];
  const out = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    try { out.push(JSON.parse(readFileSync(join(dir, file), 'utf8'))); } catch { /* being rewritten */ }
  }
  return out;
}

/** Waits for `read()` to give a value. The run's launch time limit aborts `signal`, which ends the wait. */
async function until(signal, read) {
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (value !== null) return value;
    await sleep(500, undefined, { signal });
  }
}

export async function start({ name, root, dist, whoIs, ledger, signal, model }) {
  const entry = ledger.register('session', name); // before the session exists, so a start that fails partway is listed
  const mcpPath = join(root, `.mcp-${name}.json`);
  // ROUNDTABLE_ROOT pins the scratch room. The root is a plain folder: `claude --bg` wants a trusted workspace inside
  // a git repository, and nobody edits Kevin's trust settings.
  writeFileSync(mcpPath, JSON.stringify({ mcpServers: { roundtable: { command: process.execPath, args: [dist, 'mcp'], env: { ROUNDTABLE_ROOT: root } } } }));
  const display = `${FIXTURE_PREFIX}${name}-${Date.now().toString(36)}`; // unique, so a leftover fixture never matches
  let sessionId = null;
  let shortId = null;
  const present = () => records().some((r) => (sessionId ? r.sessionId === sessionId : r.name === display));
  // `claude stop` and `claude rm` take the short id. Their output is not kept: only the registry says whether it worked.
  const stop = async () => {
    const id = sessionId?.slice(0, 8) ?? shortId;
    if (id === null || (sessionId !== null && !present())) return;
    for (const command of ['stop', 'rm']) {
      try { await run('claude', [command, id], { windowsHide: true }); } catch { /* judged by the registry below */ }
    }
    for (let i = 0; i < 20 && present(); i++) await sleep(250); // the registry file goes just after the process exits
    if (present()) throw new Error(`fixture ${name} is still in Claude's session registry after stop and rm`);
  };
  entry.setCleanup(async () => {
    try { await stop(); } catch (error) { return { state: 'left', detail: error.message }; }
    return { state: 'cleaned', detail: null };
  });
  const args = ['--bg', '-n', display, '--model', model, '--strict-mcp-config', '--mcp-config', mcpPath,
    '--setting-sources', 'project', '--permission-mode', 'dontAsk', '--append-system-prompt', RULES(name),
    '--allowedTools', ...TOOLS,
    '--name', display, // a flag after --allowedTools, so its list does not swallow the prompt
    `Join the room now as "${name}".`];
  const { stdout } = await run('claude', args, { cwd: root, windowsHide: true, shell: false, signal });
  shortId = stdout.trim().split(/\s+/).find((word) => /^[0-9a-f]{6,}$/i.test(word)) ?? null;
  const record = await until(signal, async () => records().find((r) => r.name === display) ?? null);
  sessionId = record.sessionId;
  entry.attach(sessionId);
  await until(signal, async () => ((await whoIs(name, sessionId)) ? true : null));
  const transcript = () => { const path = findTranscript(sessionId); return path === null ? null : readFileSync(path, 'utf8'); };
  // Claude names its model only in an answer, so the join turn has already run when it can be checked.
  const build = await until(signal, async () => { const text = transcript(); return text === null ? null : claudeBuild(text); });
  if (!modelMatches(build.model, model)) {
    await stop();
    throw new Error(`fixture ${name} answered on ${build.model}, not ${model}; it was stopped`);
  }
  return {
    kind: 'live', name, harness: 'claude', sessionId, model: build.model, version: build.version, stop,
    /** A fresh reading of Claude's registry each call. A background session between turns reads `shell`, which is idle. */
    async status() {
      const now = records().find((r) => r.sessionId === sessionId);
      const observedAt = Date.now();
      if (!now) return { state: 'gone', observedAt };
      const activity = activityOf({ status: now.status ?? null, waitingFor: now.waitingFor ?? null });
      const state = activity === 'idle' ? 'idle' : activity === 'busy' || activity === 'waiting_permission' ? 'busy' : 'unknown';
      return { state, observedAt };
    },
    async turn(messageId) {
      const text = transcript();
      return text === null ? null : claudeTurn(text, messageId);
    },
  };
}
