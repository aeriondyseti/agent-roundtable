import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rename, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startServer } from '../ipc/server.js';
import { RoomClient } from '../ipc/client.js';
import { createProjectFixture } from '../qualification/project-fixture.js';

const cli = fileURLToPath(new URL('../cli/main.js', import.meta.url));
const requests: Record<string, Record<string, string>> = {
  roundtable_who: {}, roundtable_read: {}, roundtable_inbox: {},
  roundtable_join: { name: 'fixture' },
  roundtable_send: { to: 'human', text: 'fixture' },
  roundtable_withdraw: { message_id: '#1' },
  roundtable_rename: { new_name: 'fixture' },
  roundtable_kick: { name: 'fixture', reason: 'test' },
};

function environment(parent: string) {
  const env = getDefaultEnvironment();
  delete env.ROUNDTABLE_ROOT;
  return { ...env, GIT_CEILING_DIRECTORIES: parent };
}

async function withMcp(cwd: string, env: Record<string, string>, check: (client: Client) => Promise<void>) {
  const client = new Client({ name: 'fixture', version: '1' });
  try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], cwd, env }));
    await check(client);
  } finally {
    await client.close();
  }
}

async function expectNoRoom(client: Client, reason: RegExp) {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(t => t.name).sort(), Object.keys(requests).sort());
  for (const { name } of [...tools, ...tools]) {
    const result = await client.callTool({ name, arguments: requests[name]! });
    assert.equal(result.isError, true, name);
    const content = result.content as { type: string; text: string }[];
    assert.equal(content.length, 1);
    assert.equal(content[0]!.type, 'text');
    const text = content[0]!.text;
    assert.match(text, /^no_room: No room here\./);
    assert.match(text, reason);
    assert.match(text, /What to do: .*project folder.*ROUNDTABLE_ROOT/);
    assert.doesNotMatch(text, /Command failed|fatal:|at .*\.js:/);
    assert.ok(!text.includes('private-path'));
  }
}

test('MCP initializes and reports why discovery failed for every tool, repeatedly, without room files', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const parent = dirname(f.root);
    const outside = join(parent, 'outside');
    await mkdir(outside);
    const bare = join(parent, 'standalone');
    await f.git('init', '--bare', '-q', bare);
    const env = environment(parent);
    for (const cwd of [outside, bare, join(f.root, '.git')]) {
      const reason = cwd === outside ? /could not identify a project/ : /Inside Git storage/;
      await withMcp(cwd, env, client => expectNoRoom(client, reason));
      for (const name of ['.roundtable', 'session.toml']) assert.equal(existsSync(join(cwd, name)), false);
    }
    const missing = join(parent, 'private-path');
    await withMcp(f.root, { ...env, ROUNDTABLE_ROOT: missing }, client =>
      expectNoRoom(client, /ROUNDTABLE_ROOT directory is unavailable/));
    assert.equal(existsSync(join(f.root, '.roundtable')), false);
    assert.equal(existsSync(missing), false);
    // The SDK can kill an unresponsive child on close. Send EOF directly and require a normal exit.
    await new Promise<void>((resolve, reject) => {
      const child = execFile(process.execPath, [cli, 'mcp'], { cwd: outside, env, timeout: 10000, windowsHide: true },
        error => error ? reject(error) : resolve());
      child.stdin!.end();
    });
  } finally {
    await f.cleanup();
  }
});

test('MCP refuses a redirected room on reconnect and retains its original binding', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const parent = dirname(f.root);
    const original = join(parent, 'original');
    const moved = join(parent, 'moved');
    await mkdir(original);
    await withMcp(parent, { ...environment(parent), ROUNDTABLE_ROOT: original }, async client => {
      const who = () => client.callTool({ name: 'roundtable_who', arguments: {} });
      const server = await startServer(original, { adapters: [] });
      try {
        assert.ok(!(await who()).isError);
      } finally {
        await server.close();
      }
      await rename(original, moved);
      assert.match(JSON.stringify((await who()).content), /original room folder is unavailable/);
      await symlink(f.root, original, process.platform === 'win32' ? 'junction' : 'dir');
      assert.match(JSON.stringify((await who()).content), /original room folder now points elsewhere/);
      assert.equal(existsSync(join(f.root, '.roundtable')), false);
      await unlink(original);
      await rename(moved, original);
      const restored = await startServer(original, { adapters: [] });
      try {
        assert.ok(!(await who()).isError);
      } finally {
        await restored.close();
      }
    });
  } finally {
    await f.cleanup();
  }
});

test('MCP retries a missing root, then stays with the first project through a service restart', async () => {
  const f = await createProjectFixture(tmpdir());
  try {
    const parent = dirname(f.root);
    const project = join(parent, 'new project');
    const cwd = join(project, 'scratch');
    await mkdir(cwd, { recursive: true });
    await withMcp(cwd, environment(parent), async client => {
      const read = () => client.callTool({ name: 'roundtable_read', arguments: {} });
      assert.match(JSON.stringify((await read()).content), /no_room/);
      await f.git('init', '-q', project);
      const marker = 'first project only';
      const server = await startServer(project, { adapters: [] });
      try {
        const admin = await RoomClient.connect(project, { client: 'cli', autoStart: false });
        try {
          await admin.request('send', { caller: { kind: 'human' }, to: ['human'], body: marker });
        } finally {
          admin.close();
        }
        const results = await Promise.all([read(), read()]);
        for (const result of results) assert.ok(JSON.stringify(result.content).includes(marker));
      } finally {
        await server.close();
      }
      await f.git('init', '-q', cwd);
      const restarted = await startServer(project, { adapters: [] });
      try {
        assert.ok(JSON.stringify((await read()).content).includes(marker));
        assert.equal(existsSync(join(cwd, '.roundtable')), false);
      } finally {
        await restarted.close();
      }
    });
  } finally {
    await f.cleanup();
  }
});
