import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { reportCompaction } from '../cli/compaction-hook.js';
import { joinParticipant, readRegistry } from '../core/registry/registry.js';
import { resolveRoomRoot, roomGitEnvironment } from '../core/registry/root.js';
import { RoomClient } from '../ipc/client.js';
import { startServer } from '../ipc/server.js';
import { createProjectFixture } from './project-fixture.js';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../cli/main.js', import.meta.url));
// No inherited override can redirect a fixture to a real room.
delete process.env.ROUNDTABLE_ROOT;

test('a repository container owns its worktrees and scratch folders, but not nested projects', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    for (const dir of [f.root, f.scratch, f.main, f.task]) assert.equal(await resolveRoomRoot(dir), f.root);
    const nested = join(f.scratch, 'nested');
    await f.git('init', '-q', nested);
    assert.equal(await resolveRoomRoot(nested), nested);
    assert.equal(await resolveRoomRoot(f.task, nested), nested);

    const bare = join(f.scratch, 'standalone');
    await f.git('init', '-q', '--bare', bare);
    for (const dir of [bare, join(f.root, '.git'), join(f.root, '.git', 'objects'), join(nested, '.git')]) {
      await assert.rejects(resolveRoomRoot(dir), { code: 'bad_request', message: /ROUNDTABLE_ROOT/ });
      assert.equal(await resolveRoomRoot(dir, f.root), f.root);
    }
  } finally {
    await f.cleanup();
  }
  assert.equal(existsSync(f.root), false);
});

// Run the real TUI entry point with a terminal stand-in. Quit as soon as the history arrives.
async function readTui(cwd: string, marker: string) {
  const entry = new URL('../cli/tui-command.js', import.meta.url);
  const script = `
    import { PassThrough } from 'node:stream';
    import { runTuiCommand } from ${JSON.stringify(entry.href)};
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin
    });
    Object.defineProperty(process, 'stdin', { value: stdin });
    Object.assign(process.stdout, { isTTY: true, columns: 110, rows: 30 });
    const write = process.stdout.write.bind(process.stdout);
    let seen = false;
    process.stdout.write = (data, ...rest) => {
      if (!seen && String(data).includes(${JSON.stringify(marker)})) {
        seen = true;
        setImmediate(() => stdin.write('\\u0003'));
      }
      return write(data, ...rest);
    };
    process.exitCode = await runTuiCommand(['--no-color']);
  `;
  const result = await exec(process.execPath, ['--input-type=module', '-e', script], {
    cwd, env: { ...roomGitEnvironment(process.env), CI: 'false' }, windowsHide: true, timeout: 20000,
  });
  assert.ok(result.stdout.includes(marker));
}

test('CLI, TUI, MCP and hook in different folders share one endpoint, history and roster', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const sessionId = '00000000-0000-4000-8000-000000000012';
    await joinParticipant(f.root, 'fixture', { harness: 'codex', session_id: sessionId });
    const server = await startServer(f.root, { adapters: [] });
    try {
      const marker = 'shared-container-message';
      const admin = await RoomClient.connect(f.root, { client: 'cli', autoStart: false });
      try {
        await admin.request('send', { caller: { kind: 'human' }, to: ['human'], body: marker });
        const result = await exec(process.execPath, [cli, 'read'], { cwd: f.main, windowsHide: true });
        assert.ok(result.stdout.includes(marker));
        await readTui(f.root, marker);
        const mcp = new Client({ name: 'container-test', version: '1' });
        try {
          await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], cwd: f.scratch }));
          const reply = await mcp.callTool({ name: 'roundtable_read', arguments: {} });
          assert.ok(JSON.stringify(reply.content).includes(marker));
        } finally {
          await mcp.close();
        }

        const recorded = await reportCompaction({
          cwd: f.task, input: async () => JSON.stringify({ session_id: sessionId, hook_event_name: 'PreCompact' }),
          identity: {
            env: {}, ownParentPid: 10, processInfo: async () => ({ name: 'codex.exe', ppid: 20 }),
            claudeRegistry: { sessionsDir: f.scratch, isPidAlive: () => false, processStartTime: async () => null, pidDomain: 'test' },
          },
          roomRoot: resolveRoomRoot, registry: readRegistry,
          connect: root => RoomClient.connect(root, { client: 'cli', autoStart: false }),
        });
        assert.equal(recorded, true);
        const roster = await admin.request('who', {});
        assert.ok(roster.participants.find(p => p.name === 'fixture')?.compacting?.since);
      } finally {
        admin.close();
      }
    } finally {
      await server.close();
    }
  } finally {
    await f.cleanup();
  }
});
