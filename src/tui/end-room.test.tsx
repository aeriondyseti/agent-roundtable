// 011.03: ending and reopening a room in the TUI.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import { HUMAN, type ParticipantState } from '../contracts/domain.js';
import { RoomError } from '../contracts/errors.js';
import type { Params } from '../contracts/ipc.js';
import { App } from './app.js';
import { FakeRoomSource } from './fake-source.js';
import { waitFor } from './test-utils.js';

afterEach(() => cleanup());

const K = { enter: '\r', esc: '\u001B' };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string | undefined) => (s ?? '').replace(/\u001B\[[0-9;]*m/g, '');
const agent = (name: string, over: Partial<ParticipantState> = {}): ParticipantState => ({
  name, harness: 'codex', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, usage: null, ...over,
});

async function setup(over: { width?: number; height?: number; layout?: 'top' | 'left'; names?: string[] } = {}) {
  const src = new FakeRoomSource({ participants: (over.names ?? ['astra', 'claude']).map((name, i) => agent(name, { pending: i === 0 ? 2 : 1 })) });
  src.post('astra', [HUMAN], 'old talk');
  const ui = render(<App source={src} humanName="Kevin" width={over.width ?? 110} height={over.height ?? 24} {...(over.layout ? { layout: over.layout } : {})} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /old talk/);
  const type = async (s: string) => { ui.stdin.write(s); await tick(); };
  const ends = () => src.requests.filter((r) => r.method === 'end_room').map((r) => r.params as Params<'end_room'>);
  return { src, frame, type, ends };
}

test('/end shows who is removed and what is cancelled, and ends the room on the second Enter', async () => {
  const t = await setup();
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\? Enter: yes\. Esc: no\. Cancels 3 undelivered messages; removes 2 agents: astra, claude\./);
  assert.equal(t.ends().length, 0);
  await t.type(K.enter);
  const frame = await waitFor(t.frame, /Removed astra, claude; 0 undelivered messages cancelled/);
  assert.deepEqual(t.ends(), [{ caller: { kind: 'human' }, session: 'ps-1' }]);
  assert.match(frame, / CLOSED /);
  assert.match(frame, /Kevin closed this room on 2026-09-28 \d\d:\d\d\.\n.*Type \/reopen to open it again/);
  assert.match(frame, /roundtable read --session 1/);
  assert.doesNotMatch(frame, /old talk|AGENTS|BUDGETS|Message everyone/);
});

test('the count is the one at that moment, not the one that the top bar last heard', async () => {
  const t = await setup();
  const { emit } = t.src;
  t.src.emit = () => {}; // the service announces no count for a message that is held
  t.src.setParticipant(agent('astra', { pending: 7 }));
  t.src.emit = emit;
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /Cancels 8 undelivered messages/);
});

test('a confirmation counts only while its question is on screen', async () => {
  const t = await setup();
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  await t.type('\u0014'); // Ctrl+T: its own feedback takes the row
  await waitFor(t.frame, /Top bar: compact/);
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  assert.equal(t.ends().length, 0);
  await t.type(K.enter);
  await waitFor(t.frame, /Kevin closed this room on/);
});

test('an end that is already decided is not asked about again: /end waits for it', async () => {
  const t = await setup();
  const request = t.src.request.bind(t.src);
  t.src.request = (async (method: never, params: never) => {
    const result = (await request(method, params)) as { session?: object };
    return method === 'who' ? { ...result, session: { ...result.session, endRequestedAt: '2026-09-28T09:00:00.000Z' } } : result;
  }) as never;
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /Kevin closed this room on/);
  assert.deepEqual(t.ends().map((p) => p.session), ['ps-1']);
});

test('/end while another end is finishing says that the room is closed, also when the service stops before it answers', async () => {
  const t = await setup();
  const request = t.src.request.bind(t.src);
  t.src.request = (async (method: never, params: never) => {
    if (method === 'end_room') throw new RoomError('service_unavailable', 'Connection to room service closed.');
    if (method === 'who') await request('end_room', { caller: { kind: 'human' }, session: 'ps-1' }); // the other end is done
    return request(method, params);
  }) as never;
  await t.type('/end');
  await t.type(K.enter);
  const frame = await waitFor(t.frame, /✓ Kevin closed this room on .*\/end again shows what that did/);
  assert.doesNotMatch(frame, /isn't known/);
});

test('an answer that never came is not called a failure; what the service refuses is shown as it says it', async () => {
  for (const [message, shown] of [
    ['Request timed out; preserve client_message_id when retrying a send.', /Whether the room has ended isn't known[^]*\/end\s+shows/],
    ["The room is closing, but the end isn't finished: disk full", /The room is closing, but the end isn't finished: disk full/],
  ] as const) {
    const t = await setup();
    const request = t.src.request.bind(t.src);
    t.src.request = (async (method: never, params: never) => {
      if (method === 'end_room') throw new RoomError('service_unavailable', message);
      return request(method, params);
    }) as never;
    await t.type('/end');
    await t.type(K.enter);
    await waitFor(t.frame, /End this room\?/);
    await t.type(K.enter);
    const frame = await waitFor(t.frame, shown);
    assert.doesNotMatch(frame, /End failed|client_message_id/);
    cleanup();
  }
});

test('a conversation scrolled back before the end is followed live after the reopen', async () => {
  const t = await setup();
  for (let i = 0; i < 30; i++) t.src.post('astra', [HUMAN], `before ${i}`);
  await waitFor(t.frame, /before 29/);
  await t.type('\u001B[5~'); // PgUp
  await waitFor(t.frame, /scrolled/);
  await t.src.request('end_room', { caller: { kind: 'human' }, session: 'ps-1' });
  await waitFor(t.frame, /Kevin closed this room on/);
  await t.src.request('reopen_room', { caller: { kind: 'human' } });
  t.src.setParticipant(agent('birch'));
  await waitFor(t.frame, /birch/);
  for (let i = 0; i < 30; i++) t.src.post('birch', [HUMAN], `after ${i}`);
  await waitFor(t.frame, /after 29/);
  assert.doesNotMatch(t.frame(), /scrolled/);
});

test('a room that has not loaded can be ended, and is not called old', async () => {
  const src = new FakeRoomSource({ participants: [agent('astra')] });
  const request = src.request.bind(src);
  src.request = (async (method: never, params: never) => {
    if (method === 'read') throw new Error('no history');
    return request(method, params);
  }) as never;
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /Couldn't load the room/);
  ui.stdin.write('/end');
  await tick();
  ui.stdin.write(K.enter);
  await waitFor(frame, /End this room\?.*removes 1 agent: astra/);
  ui.stdin.write(K.enter);
  await waitFor(frame, /Removed astra/);
});

test('/end is not asked while an agent is working or compacting: it names them, and Enter asks again', async () => {
  const t = await setup();
  t.src.setParticipant(agent('astra', { activity: 'busy' }));
  t.src.setParticipant(agent('claude', { compacting: { since: '2026-09-28T09:00:00.000Z' } }));
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /✗ The room can't be ended yet\. Working: astra\. Compacting: claude\.[^]*\/pause/);
  await t.type(K.enter);
  assert.doesNotMatch(t.frame(), /End this room\?/);
  t.src.setParticipant(agent('astra'));
  t.src.setParticipant(agent('claude', { activity: 'unknown' }));
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?[^]*Can't\s+tell whether these are working: claude\./);
  assert.equal(t.ends().length, 0);
});

test('the refusal and its advice fit in a narrow terminal', async () => {
  const t = await setup({ width: 60, height: 24 });
  t.src.setParticipant(agent('astra', { activity: 'busy' }));
  t.src.setParticipant(agent('claude', { activity: 'waiting_permission' }));
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(() => t.frame().replace(/\s+/g, ' '), /Working: astra\. Waiting for an approval: claude\. Answer the approval in its own session\. \/pause asks for a stop \(if already paused: `roundtable pause --resend-stop`\)\. \/kick removes an agent\./);
});

test('Esc answers no: the next /end asks again', async () => {
  const t = await setup();
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  await t.type(K.esc);
  await waitFor(t.frame, /Message everyone/);
  assert.doesNotMatch(t.frame(), /End this room\?/);
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  assert.equal(t.ends().length, 0);
});

test('a confirmation is for the session that was shown: in a newer one, /end asks again', async () => {
  const t = await setup();
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  await t.src.request('end_room', { caller: { kind: 'human' }, session: 'ps-1' });
  await t.src.request('reopen_room', { caller: { kind: 'human' } });
  await tick();
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?.*no agent is in it/);
  assert.deepEqual(t.ends().map((p) => p.session), ['ps-1']);
});

test('a long list of agents wraps in a narrow terminal, and the frame still fits', async () => {
  const names = ['astra', 'birch', 'cedar', 'dahlia', 'elder', 'fable'];
  const t = await setup({ width: 60, height: 24, names });
  await t.type('/end');
  await t.type(K.enter);
  const frame = await waitFor(t.frame, /End this room\?/);
  for (const name of names) assert.match(frame.split('End this room?')[1]!, new RegExp(name));
  assert.ok(frame.split('\n').length <= 24);
  assert.match(frame, /agent-roundtable/, 'the header is still on screen');
});

test('/reopen opens an empty room in the same TUI, and it works', async () => {
  const t = await setup();
  await t.src.request('end_room', { caller: { kind: 'human' }, session: 'ps-1' });
  await waitFor(t.frame, /Kevin closed this room on/);
  await t.type('/reopen');
  await t.type(K.enter);
  const frame = await waitFor(t.frame, /The room is open again, and empty/);
  assert.match(frame, /no agents have joined yet/);
  assert.doesNotMatch(frame, /CLOSED|old talk|closed this room/);
  t.src.setParticipant(agent('birch'));
  await waitFor(t.frame, /birch/);
  await t.type('hello again');
  await t.type(K.enter);
  await waitFor(t.frame, /Kevin → everyone[\s\S]*hello again/);
  await t.type('/reopen');
  await t.type(K.enter);
  await waitFor(t.frame, /open already/);
});

test('a closed room shows no left panel and no overlay about what is gone; a message is refused and kept', async () => {
  const t = await setup({ width: 150, layout: 'left' });
  await waitFor(t.frame, /astra/);
  await t.type('/detail');
  await t.type(K.enter);
  await waitFor(t.frame, /Message #1|#1/);
  await t.src.request('end_room', { caller: { kind: 'human' }, session: 'ps-1' });
  const frame = await waitFor(t.frame, /Kevin closed this room on/);
  assert.doesNotMatch(frame, /astra|claude|old talk|Left panel needs/);
  await t.type('anyone?');
  await t.type(K.enter);
  await waitFor(t.frame, /Not sent.*closed/);
  assert.match(t.frame(), /› anyone\?/);
  await t.type(K.esc);
  await t.type('/who');
  await t.type(K.enter);
  await waitFor(t.frame, /Participants \(0\)[\s\S]*Kevin closed this room on/);
});

test('a TUI that was away when the room was closed, or closed and reopened, shows what is true now', async () => {
  for (const reopened of [false, true]) {
    const t = await setup();
    const { emit } = t.src;
    t.src.emit = () => {}; // nothing reaches a TUI that is away
    await t.src.request('end_room', { caller: { kind: 'human' }, session: 'ps-1' });
    if (reopened) await t.src.request('reopen_room', { caller: { kind: 'human' } });
    t.src.emit = emit;
    t.src.setStatus({ state: 'reconnecting', detail: 'pipe closed' });
    t.src.setStatus({ state: 'connected' });
    const frame = await waitFor(t.frame, reopened ? /no agents have joined yet/ : /Kevin closed this room on/);
    assert.doesNotMatch(frame, /old talk|astra/);
    cleanup();
  }
});

test('a service that knows no sessions is asked for nothing', async () => {
  const t = await setup();
  const src = new FakeRoomSource({ participants: [agent('astra')] });
  const request = src.request.bind(src);
  src.request = (async (method: never, params: never) => {
    const result = (await request(method, params)) as Record<string, unknown>;
    if (method === 'who') delete result['session'];
    return result;
  }) as never;
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /astra/);
  ui.stdin.write('/end');
  await tick();
  ui.stdin.write(K.enter);
  await waitFor(frame, /older than \/end/);
  assert.equal(src.requests.filter((r) => r.method === 'end_room').length + t.ends().length, 0);
});

