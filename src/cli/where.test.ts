import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { DEFAULT_CONFIG } from '../core/config.js';
import { readRoomLocation, parseWorktrees } from '../core/registry/location.js';
import { roomGitEnvironment } from '../core/registry/root.js';
import { createProjectFixture } from '../qualification/project-fixture.js';
import { roomLocationLines } from '../presentation/location.js';
import { runCommand } from './commands.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./main.js', import.meta.url));
const env = roomGitEnvironment(process.env);
delete env.ROUNDTABLE_ROOT;
delete process.env.ROUNDTABLE_ROOT;

test('where lists branches, detached and external trees without opening a room', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const external = f.root + '-linked';
    const detached = path.join(f.root, 'detached tree');
    await f.git('worktree', 'add', '-q', '-b', 'feature/outside', external);
    await f.git('worktree', 'add', '-q', '--detach', detached, 'main');
    const options = { cwd: f.scratch, env, windowsHide: true };
    const { stdout } = await exec(process.execPath, [cli, 'where', '--json'], options);
    const location = await readRoomLocation(f.root, f.scratch, DEFAULT_CONFIG);
    assert.deepEqual(JSON.parse(stdout), location);
    assert.equal(location.registry, path.join(f.root, 'session.toml'));
    assert.equal(location.dataDir, path.join(f.root, '.roundtable'));
    assert.equal(location.worktrees.status, 'ok');
    const entries = location.worktrees.entries;
    assert.equal(entries.length, 4, 'bare entry excluded');
    for (const [dir, branch] of [[f.main, 'main'], [f.task, 'task'], [external, 'feature/outside']] as const) {
      assert.deepEqual(entries.find(tree => tree.path === dir), {
        path: dir, kind: 'branch', branch, outside: dir === external,
      });
    }
    const tree = entries.find(entry => entry.path === detached);
    assert.ok(tree?.kind === 'detached');
    assert.equal(tree.outside, false);
    assert.match(tree.commit, /^[a-f0-9]{40,64}$/);
    const text = (await exec(process.execPath, [cli, 'where'], options)).stdout;
    for (const field of [f.root, f.scratch, location.dataDir, location.registry, 'feature/outside',
      'outside room root', 'detached at ' + tree.commit]) assert.ok(text.includes(field), field);
    assert.equal(existsSync(location.dataDir), false);
    assert.equal(existsSync(location.registry), false);
  } finally {
    await f.cleanup();
  }
});

test('where needs no IPC, reports a missing project and honors an explicit room directory', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const cwd = path.dirname(f.root);
    const lines: string[] = [];
    const capture = (line: string) => { lines.push(line); };
    let connected = false;
    const deps = {
      cwd, env: { GIT_CEILING_DIRECTORIES: path.dirname(cwd) }, out: capture, err: capture,
      connect: async () => { connected = true; throw new Error('unexpected connection'); },
    };
    // Bound Git discovery even on machines where the OS temp folder is inside another checkout.
    const isolated = { ...env, ...deps.env };
    await assert.rejects(exec(process.execPath, [cli, 'where', '--json'], { cwd, env: isolated, windowsHide: true }),
      (e: { code: number; stderr: string }) => {
        assert.equal(e.code, 2);
        const error = JSON.parse(e.stderr).error;
        assert.equal(error.code, 'bad_request');
        assert.match(error.hint, /ROUNDTABLE_ROOT/);
        return true;
      });
    const options = { ...deps, env: { ROUNDTABLE_ROOT: f.root, ROUNDTABLE_WORKSPACE_GIT_MAX_BYTES: '1' } };
    assert.equal(await runCommand('where', ['--json'], options), 0);
    const result = JSON.parse(lines.pop()!);
    assert.equal(result.root, f.root);
    assert.equal(result.cwd, cwd);
    assert.equal(result.worktrees.status, 'unknown');
    assert.match(result.worktrees.reason, /limit/);
    assert.equal(await runCommand('where', [], options), 0);
    assert.match(lines.pop()!, /Worktrees: unknown/);
    for (const args of [['extra'], ['--as', 'human']]) assert.equal(await runCommand('where', args, options), 2);
    assert.equal(connected, false);
  } finally {
    await f.cleanup();
  }
});

test('worktree parsing preserves paths, rejects truncation and keeps control characters off the terminal', () => {
  const root = path.resolve('project');
  const dir = path.join(root, '..local\n\x1b[31m');
  const record = 'worktree ' + dir + '\0HEAD ' + 'a'.repeat(40) + '\0branch refs/heads/topic\0locked reason\0\0';
  const worktrees = parseWorktrees(root, record);
  assert.deepEqual(worktrees, { status: 'ok', entries: [{ path: dir, outside: false, kind: 'branch', branch: 'topic' }] });
  const lines = roomLocationLines({ root, cwd: dir, worktrees, dataDir: root, registry: root });
  for (const line of lines) assert.doesNotMatch(line, /[\x1b\n]/);
  for (const size of [40, 64]) {
    const unborn = record.replace('a'.repeat(40), '0'.repeat(size));
    assert.deepEqual(parseWorktrees(root, unborn), worktrees);
    assert.equal(parseWorktrees(root, unborn.replace('branch refs/heads/topic', 'detached')).status, 'unknown');
  }
  for (const broken of ['', record.slice(0, -1), record + 'worktree relative\0\0',
    record.replace('branch refs/heads/topic', 'detached\0branch refs/heads/topic')]) {
    assert.equal(parseWorktrees(root, broken).status, 'unknown');
  }
});
