import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IdentityDeps, ProcessInfo } from '../mcp/identity.js';
import { hookSession, reportCompaction, type CompactionHookDeps } from './compaction-hook.js';
import type { Registry } from '../core/registry/registry.js';
import { roomGitEnvironment } from '../core/registry/root.js';

const ID = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002';

/** Process 10 is this hook's parent; `claude` writes a live session record for that pid. */
function identity(t: { after(fn: () => void): void }, chain: Record<number, ProcessInfo>, o: { claude?: { pid: number; sessionId: string }; env?: NodeJS.ProcessEnv } = {}): IdentityDeps {
  const sessionsDir = mkdtempSync(join(tmpdir(), 'rt-hook-id-'));
  t.after(() => rmSync(sessionsDir, { recursive: true, force: true }));
  if (o.claude) writeFileSync(join(sessionsDir, `${o.claude.pid}.json`), JSON.stringify({ pid: o.claude.pid, sessionId: o.claude.sessionId, messagingSocketPath: '\\\\.\\pipe\\LOCAL\\cc-msg-hook-test', procStart: '123', pidDomain: 'test' }));
  return { env: o.env ?? {}, ownParentPid: 10, processInfo: async (pid) => chain[pid] ?? null, claudeRegistry: { sessionsDir, isPidAlive: () => true, processStartTime: async () => '123', pidDomain: 'test' } };
}
const underClaude = { 10: { name: 'bash.exe', ppid: 20 }, 20: { name: 'claude.exe', ppid: 30 } };
const underCodex = { 10: { name: 'cmd.exe', ppid: 20 }, 20: { name: 'codex.exe', ppid: 30 }, 30: { name: 'claude.exe', ppid: 40 } };

test('the hook speaks only for the session that its own process belongs to', async (t) => {
  const claude = { pid: 20, sessionId: ID };
  assert.deepEqual(await hookSession(ID, identity(t, underClaude, { claude })), { harness: 'claude', sessionId: ID, source: 'claude-hook' });
  assert.equal(await hookSession(OTHER, identity(t, underClaude, { claude })), null, 'another session named in the input');
  assert.equal(await hookSession(ID, identity(t, underClaude)), null, 'Claude without a live record');

  const codex = { harness: 'codex', sessionId: ID, source: 'codex-hook' };
  assert.deepEqual(await hookSession(ID, identity(t, underCodex, { claude: { pid: 30, sessionId: OTHER } })), codex, 'the nearest harness, not the Claude above it');
  assert.deepEqual(await hookSession(ID, identity(t, underCodex, { env: { CODEX_THREAD_ID: ID.toUpperCase() } })), codex);
  assert.equal(await hookSession(ID, identity(t, underCodex, { env: { CODEX_THREAD_ID: OTHER } })), null, "another thread's shell");

  assert.equal(await hookSession(ID, identity(t, { 10: { name: 'agy.exe', ppid: 20 }, 20: { name: 'codex.exe', ppid: 30 } })), null);
  assert.equal(await hookSession(ID, identity(t, { 10: { name: 'pwsh.exe', ppid: 20 } })), null, 'no harness, or a broken chain');
});

test('only a main session in the room reports, and the rest costs no identity check', async (t) => {
  const requests: unknown[] = [];
  let identified = 0, connected = 0;
  const ids = identity(t, underClaude, { claude: { pid: 20, sessionId: ID } });
  const run = (input: object | string, over: Partial<CompactionHookDeps> = {}) =>
    reportCompaction({
      input: async () => (typeof input === 'string' ? input : JSON.stringify(input)), cwd: 'X:/elsewhere',
      identity: { ...ids, processInfo: async (pid) => { identified++; return ids.processInfo(pid); } },
      roomRoot: async (cwd) => cwd, registry: async () => ({ fable: { harness: 'claude', session_id: ID } }),
      connect: async () => { connected++; return { request: async (method: string, params: unknown) => { requests.push([method, params]); return { recorded: true }; }, close: () => {} } as never; },
      ...over,
    });
  const pre = { session_id: ID, hook_event_name: 'PreCompact', trigger: 'auto', cwd: 'X:/repo' };
  for (const [input, why] of [
    [{ ...pre, agent_id: 'a86f0b91' }, 'a subagent'], [{ ...pre, hook_event_name: 'Stop' }, 'another event'], [{ ...pre, session_id: OTHER }, 'not in the room'],
    [{ ...pre, session_id: 7 }, 'no session id'], ['null', 'no object'],
  ] as const) assert.equal(await run(input), false, why);
  assert.deepEqual([identified, connected], [0, 0]);
  await assert.rejects(run('not json'));
  assert.equal(await run(pre, { roomRoot: async () => { throw new Error('not a repository'); } }), false);

  assert.equal(await run(pre), true);
  assert.equal(await run({ ...pre, hook_event_name: 'PostCompact' }), true);
  const native = { harness: 'claude', sessionId: ID, source: 'claude-hook' };
  // The agent has moved into another repository: its room is still that of the folder it started in.
  const rooms: string[] = [];
  const joinedIn = (room: string) => async (root: string): Promise<Registry> => (root === room ? { fable: { harness: 'claude', session_id: ID } } : {});
  const moved = { identity: { ...ids, env: { CLAUDE_PROJECT_DIR: 'X:/started' } }, roomRoot: async (cwd: string) => { if (cwd === 'X:/repo') throw new Error('not a repository'); return cwd; },
    registry: joinedIn('X:/elsewhere'), connect: async (root: string) => { rooms.push(root); return { request: async () => ({ recorded: true }), close: () => {} } as never; } };
  assert.equal(await run(pre, moved), true);
  assert.equal(await run(pre, { ...moved, registry: joinedIn('X:/started') }), true);
  assert.deepEqual(rooms, ['X:/elsewhere', 'X:/started']);
  assert.deepEqual(requests, [['compaction_report', { native, phase: 'start' }], ['compaction_report', { native, phase: 'end' }]]);
});

test('as a process: exit code 0 and no output, whatever the input, and no service is started', { timeout: 30_000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'rt-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  execFileSync('git', ['init', '-q', root], { env: roomGitEnvironment(process.env), windowsHide: true });
  writeFileSync(join(root, 'session.toml'), `[participants.fable]\nharness = "claude"\nsession_id = "${ID}"\n`);
  const main = fileURLToPath(new URL('./main.js', import.meta.url));
  const input = JSON.stringify({ session_id: ID, hook_event_name: 'PreCompact', trigger: 'auto', cwd: root });
  for (const [stdin, cwd, env] of [[input, root, {}], ['not json', root, {}], ['', tmpdir(), {}], [input, root, { ROUNDTABLE_COMPACTION_LIMIT_MS: 'bad' }]] as const) {
    const r = spawnSync(process.execPath, [main, 'compaction-hook'], { input: stdin, cwd, env: { ...roomGitEnvironment(process.env), ...env }, encoding: 'utf8', windowsHide: true });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  }
  assert.equal(existsSync(join(root, '.roundtable')), false, 'no service, no room files');
  // Input that never ends: the limit ends it.
  const { spawn } = await import('node:child_process');
  const began = Date.now();
  const child = spawn(process.execPath, [main, 'compaction-hook'], { cwd: root, env: { ...process.env, ROUNDTABLE_COMPACTION_HOOK_TIMEOUT_MS: '300' }, stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true });
  assert.equal(await new Promise((resolve) => child.on('exit', resolve)), 0);
  assert.ok(Date.now() - began < 5_000);
});
