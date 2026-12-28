// 012.01: highlighting, copying and the wheel through the running app, with a fake clipboard.
import './force-color.js'; // first: the highlight is an escape code
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { spawnSync } from 'node:child_process';
import { render, cleanup } from 'ink-testing-library';
import type { ParticipantState } from '../contracts/domain.js';
import { App, type AppProps } from './app.js';
import { clipboardSequence } from './clipboard.js';
import { FakeRoomSource } from './fake-source.js';
import { runTuiCommand } from '../cli/tui-command.js';

afterEach(() => cleanup());
const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const plain = (s: string | undefined) => (s ?? '').replace(/\u001B\[[0-9;]*m/g, '');
const agent = (name: string): ParticipantState => ({ name, harness: 'codex', sessionId: name, liveness: 'online', livenessCheckedAt: null, activity: 'idle', pending: 0, usage: null });

async function setup(bodies: string[], props: Partial<AppProps> = {}) {
  const src = new FakeRoomSource({ participants: [agent('astra'), agent('claude')] });
  for (const body of bodies) src.post('astra', ['claude'], body);
  const copied: string[] = [];
  const ui = render(<App source={src} humanName="Kevin" width={100} height={24} copyText={(t) => copied.push(t)} {...props} />);
  await tick(100);
  const rows = () => plain(ui.lastFrame()).split('\n');
  /** The 1-based cell where `text` starts. */
  const cell = (text: string): [col: number, row: number] => {
    const row = rows().findIndex((r) => r.includes(text));
    assert.ok(row >= 0, `"${text}" is on screen:\n${rows().join('\n')}`);
    return [rows()[row]!.indexOf(text) + 1, row + 1];
  };
  const send = async (...reports: Array<[code: number, at: [number, number], final?: 'M' | 'm']>) => {
    ui.stdin.write(reports.map(([code, [c, r], final]) => `\u001B[<${code};${c};${r}${final ?? 'M'}`).join(''));
    await tick();
  };
  const highlighted = () => [...(ui.lastFrame() ?? '').matchAll(/\u001B\[7m(.*?)\u001B\[27m/g)].map((m) => plain(m[1])).filter((s) => s.trim() !== '' && s !== ' agent-roundtable ');
  return { src, ui, copied, rows, cell, send, highlighted };
}
const right = ([c, r]: [number, number], by: number): [number, number] => [c + by, r];

test('a drag highlights the text under it; release copies it once, says so, and keeps the highlight until a key', async () => {
  const t = await setup(['say hello world to all']);
  const at = t.cell('hello world');
  await t.send([0, at], [32, right(at, 10)]);
  assert.deepEqual(t.highlighted(), ['hello world']);
  assert.deepEqual(t.copied, [], 'nothing is copied before the release');
  await t.send([0, right(at, 10), 'm']);
  assert.deepEqual(t.copied, ['hello world']);
  assert.match(t.rows().at(-1)!, /Sent 11 characters to the clipboard/);
  assert.deepEqual(t.highlighted(), ['hello world']);
  t.ui.stdin.write('x');
  await tick();
  assert.deepEqual(t.highlighted(), []);
  assert.doesNotMatch(t.rows().at(-1)!, /clipboard/);
  assert.equal(t.copied.length, 1);
});

test('a whole drag in one read, backwards, works like a slow one; a press alone copies nothing and clears the highlight', async () => {
  const t = await setup(['say hello world to all']);
  const at = t.cell('hello world');
  await t.send([0, right(at, 10)], [32, right(at, 3)], [0, at, 'm']);
  assert.deepEqual(t.copied, ['hello world']);
  await t.send([0, at], [0, at, 'm']);
  assert.deepEqual(t.highlighted(), []);
  await t.send([2, at], [34, right(at, 4)], [2, right(at, 4), 'm']);
  assert.equal(t.copied.length, 1, 'other buttons copy nothing');
});

test('a wrapped message copies as one line, and the left panel is never part of it', async () => {
  const body = 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen\nand a second line';
  for (const layout of ['top', 'left'] as const) {
    const t = await setup([body], { layout, panelWidth: 34, panelBreakpoint: 90 });
    const from = t.cell('one two');
    const to = t.cell('second line');
    assert.ok(to[1] - from[1] >= 2, 'it wraps');
    assert.equal(t.rows()[from[1] - 1]!.includes('│'), layout === 'left', 'the panel is beside the message in the left layout only');
    await t.send([0, from], [32, [1, to[1]]], [32, right(to, 10)], [0, right(to, 10), 'm']);
    assert.deepEqual(t.copied, [body], layout);
    cleanup();
  }
});

test('a message that arrives during a drag moves nothing and changes nothing that is copied; the view then follows live again', async () => {
  for (const bodies of [['copy this text'], Array.from({ length: 30 }, (_, i) => (i === 29 ? 'copy this text' : `filler ${i}`))]) {
    const t = await setup(bodies);
    const at = t.cell('this');
    await t.send([0, at], [32, right(at, 2)]);
    t.src.post('claude', ['astra'], 'an interruption\nof several\nlines');
    await tick();
    assert.deepEqual(t.cell('this'), at, 'the text under the mouse stays where it is');
    await t.send([32, right(at, 3)], [0, right(at, 3), 'm']);
    assert.deepEqual(t.copied, ['this']);
    assert.ok(t.rows().some((r) => r.includes('an interruption')), 'live again');
    assert.deepEqual(t.highlighted(), ['this'], 'the highlight moved with its text');
    cleanup();
  }
});

test('review fix: the status line says what a drag keeps out of view, and the wheel ends a drag whose release got lost', async () => {
  const t = await setup(['copy this text']);
  const at = t.cell('this');
  await t.send([0, at]);
  assert.match(t.rows().at(-1)!, /live/);
  t.src.post('claude', ['astra'], 'an interruption');
  await tick();
  assert.match(t.rows().at(-1)!, /1 new below/);
  assert.doesNotMatch(t.rows().at(-1)!, /● live/);
  await t.send([65, at]);
  assert.ok(t.rows().some((r) => r.includes('an interruption')));
  assert.match(t.rows().at(-1)!, /● live/);
  await t.send([32, right(at, 3)], [0, right(at, 3), 'm']);
  assert.deepEqual(t.copied, [], 'the ended drag copies nothing');
});

test('review fix: messages that are not on screen cannot be copied while the room has not loaded', async () => {
  const src = new FakeRoomSource({ participants: [agent('astra')] });
  const request = src.request.bind(src);
  src.request = ((method: string, params: never) => (method === 'who' ? Promise.reject(new Error('no answer')) : request(method as never, params))) as typeof src.request;
  const copied: string[] = [];
  const ui = render(<App source={src} humanName="Kevin" width={100} height={24} copyText={(text) => copied.push(text)} />);
  await tick(100);
  src.post('astra', ['human'], 'a message nobody sees');
  await tick();
  assert.match(plain(ui.lastFrame()), /Couldn't load the room/);
  for (let row = 8; row <= 20; row++) ui.stdin.write(`\u001B[<0;2;${row}M\u001B[<32;60;${row}M\u001B[<0;60;${row}m`);
  await tick();
  assert.deepEqual(copied, []);
});

test('dragging out of the conversation stops at its edge; a press outside it starts nothing', async () => {
  const t = await setup(['first', 'last words']);
  await t.send([0, t.cell('last words')], [32, [90, 24]], [0, [90, 24], 'm']);
  assert.equal(t.copied.length, 1);
  assert.match(t.copied[0]!, /^last words\n.*claude$/, 'down to the last line, without the composer');
  await t.send([0, [5, 1]], [32, t.cell('first')], [0, t.cell('first'), 'm']);
  assert.equal(t.copied.length, 1);
});

test('the wheel scrolls the conversation, every step of one read, and ends the highlight', async () => {
  const t = await setup(Array.from({ length: 30 }, (_, i) => `message number ${i}`), { wheelRows: 4 });
  const at = t.cell('message number 29');
  await t.send([0, at], [0, right(at, 6), 'm']);
  assert.deepEqual(t.copied, ['message']);
  await t.send([64, [5, 10]], [64, [5, 10]]);
  assert.deepEqual(t.highlighted(), []);
  assert.deepEqual(t.cell('message number 27'), at, '2 steps of 4 rows: two messages of 4 rows');
  assert.match(t.rows().at(-1)!, /scrolled/);
  await t.send([65, [5, 10]], [65, [5, 10]]);
  assert.deepEqual(t.cell('message number 29'), at);
  assert.match(t.rows().at(-1)!, /live/);
});

test('no report reaches the composer, whole or split across reads; keys around it still work', async () => {
  const t = await setup(['hello']);
  for (const piece of ['a', '\u001B[<0;10;10M', '\u001B[<32;1', '2;10M', '\u001B[<64', ';12;10M', 'b', '\u001B[', '<35;1;1M', '\u001B[<0;3;3mc']) {
    t.ui.stdin.write(piece);
    await tick(40); // past the 20 ms Ink waits for the rest of a sequence
  }
  const composer = t.rows().find((r) => r.startsWith('› '));
  assert.equal(composer?.trimEnd(), '› abc');
});

test('without copyText the mouse does nothing and the help does not mention it', async () => {
  const t = await setup(['say hello'], { copyText: undefined, height: 60 });
  const at = t.cell('hello');
  await t.send([0, at], [32, right(at, 4)], [0, right(at, 4), 'm']);
  assert.deepEqual(t.highlighted(), []);
  t.ui.stdin.write('?');
  await tick();
  assert.doesNotMatch(t.rows().join('\n'), /mouse/i);
  const on = await setup([], { height: 60 });
  on.ui.stdin.write('?');
  await tick();
  assert.match(on.rows().join('\n'), /Drag with the mouse/);
});

test('the clipboard sequence carries the text as UTF-8', () => {
  const sequence = clipboardSequence('漢字 👩‍💻\nline 2');
  const payload = /^\u001B\]52;c;([A-Za-z0-9+/=]+)\u0007$/.exec(sequence)?.[1];
  assert.equal(Buffer.from(payload!, 'base64').toString('utf8'), '漢字 👩‍💻\nline 2');
});

test('ROUNDTABLE_TUI_MOUSE takes on or off, nothing else', async () => {
  process.env.ROUNDTABLE_TUI_MOUSE = 'maybe';
  try {
    const errors: string[] = [];
    assert.equal(await runTuiCommand(['--demo'], (s) => errors.push(s)), 2);
    assert.match(errors.join(), /ROUNDTABLE_TUI_MOUSE must be "on" or "off", got "maybe"/);
  } finally {
    delete process.env.ROUNDTABLE_TUI_MOUSE;
  }
});

/** Runs the demo TUI in a process of its own, on stand-ins for a terminal, and returns all it wrote. */
function runDemo(mouse: boolean, then: string): string {
  const script = `
    import { PassThrough } from 'node:stream';
    const stdin = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: (on) => Object.assign(stdin, { isRaw: on }), ref: () => stdin, unref: () => stdin });
    const write = process.stdout.write.bind(process.stdout);
    process.stdout.write = (data, ...rest) => write(String(data).includes('?1002l') ? data + (stdin.isRaw ? '<raw>' : '<cooked>') : data, ...rest);
    process.on('exit', () => write(stdin.isRaw ? '' : '<left cooked>'));
    Object.defineProperty(process, 'stdin', { value: stdin });
    Object.assign(process.stdout, { isTTY: true, columns: 100, rows: 24 });
    const { runTui } = await import(${JSON.stringify(new URL('./run.js', import.meta.url).href)});
    const { demoSource } = await import(${JSON.stringify(new URL('./demo.js', import.meta.url).href)});
    setTimeout(() => { ${then} }, 400);
    await runTui(demoSource(), 'Kevin', { keyboardQueryMs: 10, mouse: ${mouse} });
    process.exit(0);
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000, env: { ...process.env, CI: 'false' } });
  return r.stdout;
}

test('the terminal gets its mouse back after quitting, after Ctrl+C and after a crash; off never asks for it', () => {
  const on = '\u001B[?1002h\u001B[?1006h';
  const off = '\u001B[?1006l\u001B[?1002l';
  for (const [how, then] of [
    ['quit', "stdin.write('/quit'); setTimeout(() => stdin.write('\\r'), 100);"],
    ['Ctrl+C', "stdin.write('\\u0003');"],
    ['crash', "throw new Error('boom');"],
    ['exit', 'process.exit(3);'],
  ] as const) {
    const out = runDemo(true, then);
    assert.equal(out.split(on).length, 2, `${how}: turned on once`);
    assert.equal(out.split(off).length, 2, `${how}: turned off once`);
    assert.ok(out.indexOf(off) > out.indexOf(on), how);
    assert.ok(out.includes(`${off}<raw>`), `${how}: in raw mode, or an older Windows console host keeps it to itself`);
    if (how === 'quit' || how === 'Ctrl+C') assert.ok(out.endsWith('<left cooked>'), `${how}: raw mode is off in the end`);
  }
  assert.doesNotMatch(runDemo(false, "stdin.write('\\u0003');"), /\?100[26]/);
});
