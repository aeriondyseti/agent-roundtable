// 011.03: ending and reopening a room as people and agents meet it: the CLI and the agents' tools over real IPC, in a
// scratch room with a fake harness. No service process is started.
import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { DeliveryAdapter } from '../contracts/adapter.js';
import type { Caller, NativeEvidence } from '../contracts/ipc.js';
import { roomGitEnvironment } from '../core/registry/root.js';
import { RoomClient } from '../ipc/client.js';
import { startServer, type RunningServer } from '../ipc/server.js';
import { createRoomMcpServer } from '../mcp/server.js';
import { runCommand } from './commands.js';

const IDS = { astra: '00000000-0000-4000-8000-00000000000a', birch: '00000000-0000-4000-8000-00000000000b' };
type Name = keyof typeof IDS;
const human: Caller = { kind: 'human' };
const native = (name: Name): NativeEvidence => ({ harness: 'codex', sessionId: IDS[name], source: 'codex-env' });
const agent = (name: Name): Caller => ({ kind: 'agent', native: native(name), declaredName: null });

async function room(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'room-end-cli-'));
  await promisify(execFile)('git', ['init', '--quiet', root], { env: roomGitEnvironment(process.env), windowsHide: true });
  const offline = new Set<string>();
  const busy = new Set<string>();
  const slow = { ms: 0 };
  const received: Record<Name, string[]> = { astra: [], birch: [] };
  const harness: DeliveryAdapter = {
    harness: 'codex',
    maxEnvelopeChars: 24_000,
    probe: async (target) => ({ liveness: offline.has(target.sessionId) ? 'offline' : 'online', activity: busy.has(target.sessionId) ? 'busy' : 'idle' }),
    submit: async ({ target, envelope }) => {
      if (slow.ms) await new Promise((resolve) => setTimeout(resolve, slow.ms));
      received[(Object.keys(IDS) as Name[]).find((name) => IDS[name] === target.sessionId)!].push(envelope);
      return { status: 'submitted', evidence: { kind: 'codex-queue', nativeId: 'n' } };
    },
  };
  // An ended room's service stops, and the next command starts another: here, in this process.
  let running: { server: RunningServer; closed: Promise<void> } | null = null;
  const connect = async (client: 'cli' | 'mcp', attempts = 200): Promise<RoomClient> => {
    if (running === null) {
      let onClosed!: () => void;
      const closed = new Promise<void>((resolve) => (onClosed = resolve));
      const server = await startServer(root, { adapters: [harness], onClosed: () => { running = null; onClosed(); } });
      running = { server, closed };
    }
    try {
      return await RoomClient.connect(root, { client, autoStart: false });
    } catch (error) {
      if (attempts === 0) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20)); // it is stopping: like ensureService, wait for the next one
      return connect(client, attempts - 1);
    }
  };
  const run = async (caller: Caller, command: string, ...args: string[]) => {
    const out: string[] = [], err: string[] = [];
    const code = await runCommand(command, args, { cwd: root, env: {}, out: (s) => out.push(s), err: (s) => err.push(s), identify: async () => caller, connect: () => connect('cli') });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };
  /** One call of an agent's room tool, as its harness makes it. */
  const tool = async (name: Name, toolName: string, args: Record<string, unknown> = {}) => {
    const links: RoomClient[] = [];
    const server = createRoomMcpServer({
      connect: async () => { const link = await connect('mcp'); links.push(link); return link; },
      identify: async () => ({ ok: true, native: native(name) }),
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: 'test', version: '1' });
    await client.connect(b);
    try {
      const result = (await client.callTool({ name: toolName, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: result.isError === true, text: result.content.map((c) => c.text).join('\n') };
    } finally {
      await client.close();
      for (const link of links) link.close();
    }
  };
  /** Until an agent has received this many envelopes: an ordinary one is held back for a moment first. */
  const delivered = async (name: Name, count: number) => {
    for (let waited = 0; received[name].length < count; waited += 20) {
      assert.ok(waited < 10_000, `${name} received ${received[name].length} of ${count}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  /** Until the service of an ended room has stopped. */
  const stopped = async () => { await running?.closed; };
  t.after(async () => {
    await running?.server.close().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  return { run, tool, received, offline, busy, slow, stopped, delivered };
}

test('a room from its end to its next start: two agents, one by the CLI and one by its tools, and the human', async (t) => {
  const f = await room(t);
  assert.equal((await f.run(agent('astra'), 'join', '--as', 'astra')).code, 0);
  assert.equal((await f.tool('birch', 'roundtable_join', { name: 'birch' })).isError, false);
  assert.equal((await f.run(human, 'send', '--to', 'astra', 'first session')).code, 0);
  await f.delivered('astra', 1);
  f.offline.add(IDS.birch);
  assert.equal((await f.run(human, 'send', '--to', 'birch', 'never delivered')).code, 0);

  f.busy.add(IDS.astra);
  for (const args of [[], ['--yes']]) {
    const early = await f.run(human, 'end', ...args);
    assert.equal(early.code, 2);
    assert.match(early.err, /can't be ended yet: astra is working\.[^]*\/pause[^]*roundtable pause --resend-stop/);
  }
  f.busy.clear();
  const preview = await f.run(human, 'end');
  assert.equal(preview.code, 0);
  assert.match(preview.out, /Nothing has changed yet/);
  assert.match(preview.out, /Cancels 1 undelivered message; removes 2 agents: astra, birch\./);
  assert.match(preview.out, /roundtable end --yes/);
  assert.match((await f.run(human, 'who')).out, /active · 2 agents/);
  assert.equal(f.received.astra.length, 1, 'the preview told nobody');

  for (const command of [['end'], ['end', '--yes'], ['reopen']]) {
    const refused = await f.run(agent('astra'), command[0]!, ...command.slice(1));
    assert.notEqual(refused.code, 0, command.join(' '));
    assert.match(refused.err, /human/i);
  }

  const ended = await f.run(human, 'end', '--yes');
  assert.equal(ended.code, 0, ended.err);
  assert.match(ended.out, /^Kevin closed this room on \d{4}-\d\d-\d\d \d\d:\d\d\. Removed astra, birch; 1 undelivered message cancelled\./);
  assert.match(ended.out, /Not told, because they couldn't be reached in time: birch\./);
  assert.match(f.received.astra.at(-1)!, /has ended this room session/);
  await f.stopped();

  const closed = /Kevin closed this room on \d{4}-\d\d-\d\d \d\d:\d\d/;
  assert.match((await f.run(human, 'who')).out, closed);
  const who = await f.tool('birch', 'roundtable_who');
  assert.match(who.text, closed);
  assert.doesNotMatch(who.text, /Participants/);
  assert.match((await f.tool('birch', 'roundtable_read')).text, closed);
  const unread = await f.run(human, 'read');
  assert.match(unread.out, closed);
  assert.match(unread.out, /roundtable read --session 1/);

  const join = await f.tool('birch', 'roundtable_join', { name: 'birch' });
  assert.equal(join.isError, true);
  assert.match(join.text, /^room_closed: Kevin closed this room on/);
  assert.match(join.text, /Retrying or polling doesn't help, because only the human can reopen it/);
  const shellJoin = await f.run(agent('astra'), 'join', '--as', 'astra');
  assert.notEqual(shellJoin.code, 0);
  assert.match(shellJoin.err, /Retrying or polling doesn't help, because only the human can reopen it/);
  // An agent that answers what it got last, as the envelope tells it to, learns the same: by id, by number, and in both tools.
  const id = /#(m-[\w-]+)/.exec(f.received.astra[0]!)![1]!;
  for (const which of [id, '#1']) {
    const reply = await f.tool('astra', 'roundtable_send', { reply_to: which, text: 'done' });
    assert.equal(reply.isError, true);
    assert.match(reply.text, /^room_closed: Kevin closed this room on[^]*Retrying or polling doesn't help\. Only the human can reopen it/, which);
    const shellReply = await f.run(agent('astra'), 'reply', which, 'done');
    assert.notEqual(shellReply.code, 0);
    assert.match(shellReply.err, /Kevin closed this room on[^]*Retrying or polling doesn't help/, which);
    assert.match((await f.run(human, 'retry', which, 'astra')).err, /Kevin closed this room on[^]*`roundtable reopen`/, which);
    assert.match((await f.tool('astra', 'roundtable_withdraw', { message_id: which })).text, /^room_closed/, which);
  }
  assert.match((await f.tool('birch', 'roundtable_read', { after: 1 })).text, closed, 'also to an agent that looks for news');
  const send = await f.run(human, 'send', '--to', 'astra', 'anyone?');
  assert.notEqual(send.code, 0);
  assert.match(send.err, /roundtable reopen/);
  assert.match((await f.run(human, 'end', '--yes')).out, closed, 'ending it again reports the first end');

  const reopened = await f.run(human, 'reopen');
  assert.match(reopened.out, /open again, and empty \(session 2\)/);
  assert.match((await f.run(human, 'reopen')).out, /open already/);
  assert.match((await f.run(human, 'who')).out, /active · 0 agents/);
  f.offline.clear();
  assert.equal((await f.tool('astra', 'roundtable_join', { name: 'astra' })).isError, false);
  assert.equal((await f.run(agent('birch'), 'join', '--as', 'birch')).code, 0);
  const unseen = await f.tool('astra', 'roundtable_send', { to: 'birch', text: 'second session' });
  const snapshot = /snapshot["':= ]+([\w-]{16,})/i.exec(unseen.text)?.[1]; // the first send in a session hands one out
  assert.ok(snapshot, unseen.text);
  const second = await f.tool('astra', 'roundtable_send', { to: 'birch', text: 'second session', snapshot });
  assert.equal(second.isError, false, second.text);
  await f.delivered('birch', 1);
  assert.equal(f.received.birch.length, 1);
  assert.match(f.received.birch[0]!, /second session/);

  const list = (await f.run(human, 'sessions')).out.split('\n');
  assert.equal(list.length, 2);
  assert.match(list[0]!, /^1 {2}\d{4}-\d\d-\d\d \d\d:\d\d to \d{4}-\d\d-\d\d \d\d:\d\d {2}\d+ messages$/);
  assert.match(list[1]!, /^2 {2}.* to now \(open\) {2}\d+ messages?$/);
  const old = await f.run(human, 'read', '--session', '1');
  assert.match(old.out, /first session[\s\S]*never delivered/);
  assert.doesNotMatch(old.out, /second session/);
  const now = await f.run(human, 'read');
  assert.match(now.out, /second session/);
  assert.doesNotMatch(now.out, /first session/);
});

test('an end asked for while another is under way waits for it, and gets the same outcome', async (t) => {
  const f = await room(t);
  await f.run(agent('astra'), 'join', '--as', 'astra');
  f.slow.ms = 600; // the farewell takes a while
  const first = f.run(human, 'end', '--yes', '--json');
  await new Promise((resolve) => setTimeout(resolve, 250));
  const second = await f.run(human, 'end', '--json');
  assert.equal(second.code, 0, second.err);
  const outcome = JSON.parse((await first).out) as { removed: string[] };
  assert.deepEqual(outcome.removed, ['astra']);
  assert.deepEqual(JSON.parse(second.out), outcome);
});

test('one message of an ended session is read by its number and the session, and a session that never was is refused', async (t) => {
  const f = await room(t);
  await f.run(agent('astra'), 'join', '--as', 'astra');
  const sent = JSON.parse((await f.run(human, 'send', '--to', 'astra', '--json', 'kept')).out.split('\n').at(-1)!) as { message: { id: string; seq: number } };
  await f.run(human, 'end', '--yes');
  await f.stopped();
  for (const which of [sent.message.id, `#${sent.message.seq}`]) {
    assert.match((await f.run(human, 'read', which, '--session', '1')).out, /kept/, which);
    assert.notEqual((await f.run(human, 'read', which)).code, 0, `${which} is not in the open session: there is none`);
  }
  const missing = await f.run(human, 'read', '--session', '9');
  assert.notEqual(missing.code, 0);
  assert.match(missing.err, /no session 9[\s\S]*roundtable sessions/);
  assert.notEqual((await f.run(human, 'read', '--session', '0')).code, 0);
});
