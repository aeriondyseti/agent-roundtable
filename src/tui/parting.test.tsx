// 014.01: leaving the TUI, and the line the terminal shows afterwards.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import { HUMAN, type ParticipantState } from '../contracts/domain.js';
import { App } from './app.js';
import { FakeRoomSource } from './fake-source.js';
import { partingLine, roomAtLeave, type RoomAtLeave } from './parting.js';
import { waitFor } from './test-utils.js';

afterEach(() => cleanup());

const K = { enter: '\r', ctrlC: '\u0003' };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string | undefined) => (s ?? '').replace(/\u001B\[[0-9;]*m/g, '');
const agent = (name: string): ParticipantState => ({
  name, harness: 'codex', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, usage: null,
});

async function setup() {
  const src = new FakeRoomSource({ participants: [agent('astra')] });
  src.post('astra', [HUMAN], 'old talk');
  const left: RoomAtLeave[] = [];
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} onLeave={(room) => left.push(room)} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /old talk/);
  const type = async (s: string) => { ui.stdin.write(s); await tick(); };
  return { src, frame, type, left };
}

test('/exit, /quit and Ctrl+C each leave once, reporting an open room', async () => {
  for (const keys of [['/exit', K.enter], ['/quit', K.enter], [K.ctrlC]]) {
    const t = await setup();
    for (const k of keys) await t.type(k);
    assert.deepEqual(t.left, ['open'], keys[0]);
    cleanup();
  }
});

test('leaving a closed room reports it as closed', async () => {
  const t = await setup();
  await t.type('/end');
  await t.type(K.enter);
  await waitFor(t.frame, /End this room\?/);
  await t.type(K.enter);
  await waitFor(t.frame, /Removed astra/);
  await t.type('/exit');
  await t.type(K.enter);
  assert.deepEqual(t.left, ['closed']);
});

test('leaving after the connection was lost reports the room as unknown', async () => {
  const t = await setup();
  t.src.setStatus({ state: 'disconnected' });
  await tick();
  await t.type('/exit');
  await t.type(K.enter);
  assert.deepEqual(t.left, ['unknown']);
});

test('the room is unknown until the TUI is connected and knows the pairing session', () => {
  const open = { seq: 1, id: 'ps-1', startedAt: '2026-12-28T09:00:00.000Z', endRequestedAt: null, endedAt: null, endedBy: null };
  assert.equal(roomAtLeave({ connection: { state: 'connected' }, session: undefined }), 'unknown');
  assert.equal(roomAtLeave({ connection: { state: 'connecting' }, session: open }), 'unknown');
  assert.equal(roomAtLeave({ connection: { state: 'connected' }, session: open }), 'open');
  assert.equal(roomAtLeave({ connection: { state: 'connected' }, session: { ...open, endRequestedAt: '2026-12-28T10:00:00.000Z' } }), 'closing');
  assert.equal(roomAtLeave({ connection: { state: 'connected' }, session: { ...open, endedAt: '2026-12-28T10:00:00.000Z', endedBy: 'human' } }), 'closed');
});

test('each parting line has its own wording, and none claims that the service or an agent is running', () => {
  const lines = {
    open: partingLine({ demo: false, room: 'open' }),
    closing: partingLine({ demo: false, room: 'closing' }),
    closed: partingLine({ demo: false, room: 'closed' }),
    unknown: partingLine({ demo: false, room: 'unknown' }),
    demo: partingLine({ demo: true, room: 'open' }),
  };
  assert.match(lines.open, /does not end the room.*`roundtable tui`.*`roundtable end`/);
  assert.match(lines.closed, /The room is closed/);
  assert.match(lines.closing, /The room was closing/);
  assert.doesNotMatch(lines.closing, /roundtable end|does not end/);
  assert.equal(lines.unknown, 'You left the TUI. To come back, run `roundtable tui`.');
  assert.equal(lines.demo, 'You left the demo. To open it again, run `roundtable tui --demo`.');
  assert.equal(new Set(Object.values(lines)).size, 5);
  for (const line of Object.values(lines)) {
    assert.doesNotMatch(line, /running|still|agents?/i);
    assert.ok(!line.includes('\n'));
  }
});
