// 014.05: /where in the TUI.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, cleanup } from 'ink-testing-library';
import type { RoomLocation } from '../contracts/workspace.js';
import { roomLocationLines } from '../presentation/location.js';
import { App } from './app.js';
import { COMMAND_CATALOGUE, commandSuggestions } from './composer.js';
import { demoLocation } from './demo.js';
import { FakeRoomSource } from './fake-source.js';
import { waitFor } from './test-utils.js';

afterEach(() => cleanup());

const K = { enter: '\r', esc: '\u001B', pageDown: '\u001B[6~' };
const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string | undefined) => (s ?? '').replace(/\u001B\[[0-9;]*m/g, '');

const location: RoomLocation = {
  root: 'X:\\proj',
  cwd: 'X:\\proj\\scratch',
  dataDir: 'X:\\proj\\.roundtable',
  registry: 'X:\\proj\\session.toml',
  worktrees: {
    status: 'ok',
    entries: [
      { path: 'X:\\proj\\main', outside: false, kind: 'branch', branch: 'main' },
      { path: 'X:\\proj\\014.05_where', outside: false, kind: 'branch', branch: '014.05_where' },
      { path: 'X:\\elsewhere\\probe', outside: true, kind: 'detached', commit: 'a'.repeat(40) },
    ],
  },
};

async function setup(over: { readLocation?: () => Promise<RoomLocation>; height?: number } = {}) {
  const src = new FakeRoomSource({ participants: [] });
  const ui = render(<App source={src} humanName="Kevin" width={110} height={over.height ?? 24} {...(over.readLocation ? { readLocation: over.readLocation } : {})} />);
  const frame = () => plain(ui.lastFrame());
  await tick();
  const type = async (s: string) => { ui.stdin.write(s); await tick(); };
  return { frame, type };
}

test('/where shows what `roundtable where` prints: the root, the invoking folder, each worktree and the data', async () => {
  const t = await setup({ readLocation: async () => location });
  await t.type('/where');
  await t.type(K.enter);
  const frame = await waitFor(t.frame, /Where this room is/);
  for (const line of roomLocationLines(location)) assert.ok(frame.includes(line.trimEnd()), line);
  assert.match(frame, /Room root: X:\\proj\n/);
  assert.match(frame, /Working directory: X:\\proj\\scratch/);
  assert.match(frame, /probe \(detached at a{40}\) \[outside room root\]/);
  await t.type(K.esc);
  assert.doesNotMatch(t.frame(), /Where this room is/);
});

test('/where reads when asked, and an unknown worktree list is shown as unknown with its reason', async () => {
  let reads = 0;
  const t = await setup({
    readLocation: async () => {
      reads++;
      return { ...location, worktrees: { status: 'unknown', reason: 'Git timed out.' } };
    },
  });
  const before = reads; // the rows read the location too (014.06)
  await t.type('/where');
  await t.type(K.enter);
  await waitFor(t.frame, /Worktrees: unknown\. Git timed out\./);
  assert.equal(reads, before + 1);
});

test('a long /where is paged', async () => {
  const entries = Array.from({ length: 30 }, (_, i) => ({ path: `X:\\proj\\task-${String(i).padStart(2, '0')}`, outside: false, kind: 'branch' as const, branch: `task-${i}` }));
  const t = await setup({ readLocation: async () => ({ ...location, worktrees: { status: 'ok', entries } }), height: 16 });
  await t.type('/where');
  await t.type(K.enter);
  const first = await waitFor(t.frame, /more lines? · PgDn/);
  assert.doesNotMatch(first, /task-29/);
  for (let i = 0; i < 6; i++) await t.type(K.pageDown);
  assert.match(t.frame(), /task-29/);
});

test('/where says so when the read fails or the TUI was not told where the room is', async () => {
  const failing = await setup({ readLocation: async () => { throw new Error('disk gone'); } });
  await failing.type('/where');
  await failing.type(K.enter);
  await waitFor(failing.frame, /Could not read it: disk gone/);
  cleanup();
  const untold = await setup();
  await untold.type('/where');
  await untold.type(K.enter);
  await waitFor(untold.frame, /This TUI was not told where the room is\./);
});

test('/where opens at once as reading, and a late answer never opens over what is typed next', async () => {
  let answer: (location: RoomLocation) => void = () => {};
  const t = await setup({ readLocation: () => new Promise((resolve) => { answer = resolve; }) });
  await t.type('/where');
  await t.type(K.enter);
  await waitFor(t.frame, /Reading…/);
  assert.doesNotMatch(t.frame(), /sending/);
  await t.type(K.esc);
  await t.type('hello wor');
  answer(location);
  await tick();
  await t.type('ld');
  assert.doesNotMatch(t.frame(), /Where this room is/);
  assert.match(t.frame(), /hello world/);
});

test('ending the room leaves /where open', async () => {
  const src = new FakeRoomSource({ participants: [] });
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} readLocation={async () => location} />);
  const frame = () => plain(ui.lastFrame());
  await tick();
  ui.stdin.write('/where');
  await tick();
  ui.stdin.write(K.enter);
  await waitFor(frame, /Room root: X:\\proj/);
  await src.request('end_room', { caller: { kind: 'human' } } as never);
  await tick(120);
  assert.match(frame(), /Room root: X:\\proj/);
});

test('/where is listed for /help and completion, and the demo has a sample', () => {
  assert.ok(COMMAND_CATALOGUE.some((c) => c.name === 'where'));
  assert.deepEqual(commandSuggestions('/whe').map((c) => c.name), ['where']);
  assert.equal(commandSuggestions('/wh')[0]?.name, 'who', '/wh and Enter still opens /who');
  const lines = roomLocationLines(demoLocation());
  assert.ok(lines.some((l) => /detached at/.test(l)) && lines.some((l) => /outside room root/.test(l)));
});

test('014.06: the rows read the worktrees at the start, and again when an agent turns up in another folder', async () => {
  let reads = 0;
  const at = (name: string, cwd: string) => ({
    name, harness: 'claude' as const, sessionId: name, liveness: 'online' as const, livenessCheckedAt: null, activity: 'idle' as const, pending: 0, usage: null,
    workspace: { model: null, cwd, cwdSource: null, git: null, observedAt: null },
  });
  const src = new FakeRoomSource({ participants: [at('scout', 'X:\\proj\\scratch')] });
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} readLocation={async () => { reads++; return location; }} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /scout .*project folder/);
  await tick(120);
  const before = reads; // once before the room loads and once after
  src.emit({ type: 'participant.updated', participant: at('rover', 'C:\\away') });
  // Git did not answer for that folder, so it is not called outside (it could be another route into the project).
  await waitFor(frame, /rover .*worktree \?/);
  await tick(120);
  assert.equal(reads, before + 1);
});

test('014.06: a worktree list Git could not give this time never replaces one it gave before', async () => {
  let reads = 0;
  const at = (name: string, cwd: string) => ({
    name, harness: 'claude' as const, sessionId: name, liveness: 'online' as const, livenessCheckedAt: null, activity: 'idle' as const, pending: 0, usage: null,
    workspace: { model: null, cwd, cwdSource: null, git: null, observedAt: null },
  });
  const src = new FakeRoomSource({ participants: [at('scout', 'X:\\proj\\scratch')] });
  let failing = false;
  const readLocation = async (): Promise<RoomLocation> => {
    reads++;
    return failing ? { ...location, worktrees: { status: 'unknown', reason: 'Git timed out.' } } : location;
  };
  const ui = render(<App source={src} humanName="Kevin" width={110} height={24} readLocation={readLocation} />);
  const frame = () => plain(ui.lastFrame());
  await waitFor(frame, /scout .*project folder/);
  await tick(120);
  const before = reads;
  failing = true;
  src.emit({ type: 'participant.updated', participant: at('rover', 'X:\\proj\\main') });
  await waitFor(frame, /rover /);
  await tick(120);
  assert.equal(reads, before + 1);
  assert.match(frame(), /scout .*project folder/);
  assert.match(frame(), /rover .*in main/);
});
