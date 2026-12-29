// A throwaway Claude Code fixture for the requalify suite: never Kevin's sessions or a working agent's.
// Starts `claude --bg` in the scratch room on the one allowed model, limited by a launch flag to four room tools
// (no settings are changed), and told to answer every room message with a one-word reply. It is listed in the run's
// cleanup list before it starts. Used by scripts/requalify/claude.suite.mjs; not run by itself.
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { activityOf } from '../../dist/adapters/claude/adapter.js';
import { claudeBuilds, claudeTurn } from '../../dist/requalify/claude-transcript.js';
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

/**
 * Claude's own session registry. A record that can't be read, or that names no session (it is being rewritten), is
 * counted, never skipped silently: with one unread, nobody can say a session is absent. A folder that can't be listed
 * counts the same way; only a folder that does not exist is an empty registry.
 */
function registry() {
  const dir = join(CLAUDE_DIR, 'sessions');
  const list = [];
  let files;
  try { files = readdirSync(dir); } catch (error) { return { list, unreadable: error.code === 'ENOENT' ? 0 : 1 }; }
  let unreadable = 0;
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const record = JSON.parse(readFileSync(join(dir, file), 'utf8'));
      if (typeof record?.sessionId === 'string' && record.sessionId !== '') list.push(record); else unreadable += 1;
    } catch (error) { if (error.code !== 'ENOENT') unreadable += 1; } // ENOENT: the session ended between the listing and the read
  }
  return { list, unreadable };
}

class RegistryUnreadable extends Error {}
/** The registry once every file in it could be read. A rewrite takes milliseconds, so a few tries are enough. */
async function settledRegistry() {
  for (let i = 0; i < 20; i++) {
    const now = registry();
    if (now.unreadable === 0) return now.list;
    await sleep(100);
  }
  throw new RegistryUnreadable('Claude\'s session registry has a record that can\'t be read, so the fixture\'s state is unknown');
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
  const same = (a, b) => resolve(a).toLowerCase() === resolve(b).toLowerCase();
  // Ownership: the session id once it is known; before that, the one record with this run's display name in this run's folder.
  const own = (list) => list.find((r) => (sessionId !== null ? r.sessionId === sessionId : r.name === display && typeof r.cwd === 'string' && same(r.cwd, root))) ?? null;
  // Judged only by the registry: `claude stop` and `claude rm` print nothing this relies on. Safe to call again.
  const stop = async () => {
    let record = own(await settledRegistry());
    // A start that was cut short may not have written its record yet.
    for (let i = 0; i < 10 && record === null && sessionId === null; i++) { await sleep(500); record = own(await settledRegistry()); }
    if (record === null) return; // read in full, and it is not there
    if (sessionId === null) { sessionId = record.sessionId; entry.attach(sessionId); }
    for (const command of ['stop', 'rm']) {
      try { await run('claude', [command, sessionId.slice(0, 8)], { windowsHide: true }); } catch { /* judged by the registry below */ }
    }
    for (let i = 0; i < 20; i++) { // the record goes just after the process exits
      if (own(await settledRegistry()) === null) return;
      await sleep(250);
    }
    throw new Error(`fixture ${name} is still in Claude's session registry after stop and rm`);
  };
  entry.setCleanup(async () => {
    try { await stop(); } catch (error) { return { state: error instanceof RegistryUnreadable ? 'unknown' : 'left', detail: error.message }; }
    return { state: 'cleaned', detail: null };
  });
  const args = ['--bg', '-n', display, '--model', model, '--strict-mcp-config', '--mcp-config', mcpPath,
    '--setting-sources', 'project', '--permission-mode', 'dontAsk', '--append-system-prompt', RULES(name),
    '--allowedTools', ...TOOLS,
    '--name', display, // a flag after --allowedTools, so its list does not swallow the prompt
    `Join the room now as "${name}".`];
  await run('claude', args, { cwd: root, windowsHide: true, shell: false, signal });
  const record = await until(signal, async () => own(registry().list));
  sessionId = record.sessionId;
  entry.attach(sessionId);
  await until(signal, async () => ((await whoIs(name, sessionId)) ? true : null));
  // Once the session has answered, its transcript exists. One that can't be found later is an error, never "no delivery".
  const transcript = () => {
    const path = findTranscript(sessionId);
    if (path === null) throw new Error(`fixture ${name}'s transcript can't be found`);
    return readFileSync(path, 'utf8');
  };
  // Claude names its model and version only in an answer, so the join turn has already run when they can be checked.
  const [build] = await until(signal, async () => {
    const builds = findTranscript(sessionId) === null ? [] : claudeBuilds(transcript());
    return builds.length > 0 ? builds : null;
  });
  if (!modelMatches(build.model, model)) {
    await stop();
    throw new Error(`fixture ${name} answered on ${build.model}, not ${model}; it was stopped`);
  }
  return {
    kind: 'live', name, harness: 'claude', sessionId, model: build.model, version: build.version, stop,
    /** A fresh reading of Claude's registry each call. A background session between turns reads `shell`, which is idle. */
    async status() {
      const now = own(await settledRegistry());
      const observedAt = Date.now();
      if (now === null) return { state: 'gone', observedAt };
      const activity = activityOf({ status: now.status ?? null, waitingFor: now.waitingFor ?? null });
      const state = activity === 'idle' ? 'idle' : activity === 'busy' || activity === 'waiting_permission' ? 'busy' : 'unknown';
      return { state, observedAt };
    },
    /** Throws when any answer so far, a measured one included, names another model or version than the first did. */
    async turn(messageId) {
      const text = transcript();
      const builds = claudeBuilds(text);
      // The join turn answered, so a transcript with no answer in it is not this session's whole transcript.
      if (builds.length === 0) throw new Error(`fixture ${name}'s transcript no longer shows its answers`);
      const other = builds.find((b) => b.model !== build.model || b.version !== build.version);
      if (other) throw new Error(`fixture ${name} answered on ${other.model || 'no named model'} (Claude Code ${other.version || 'no named version'}) after starting on ${build.model} (${build.version})`);
      return claudeTurn(text, messageId);
    },
  };
}
