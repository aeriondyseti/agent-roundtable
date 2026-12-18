// 010.01: the startup query. Keys typed while it waits must reach the app once (review: Ink's own detection replays them).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import React from 'react';
import { render, Text } from 'ink';
import { hasKeyboardProtocol, type QueryInput } from './keyboard-protocol.js';
import { useKeys } from './raw-keys.js';

const tick = (ms = 40) => new Promise((r) => setTimeout(r, ms));
const YES = '\u001B[?0u\u001B[?61;4;6;7c';
const NO = '\u001B[?61;4;6;7c';
const LONG = 10_000; // never reached: the test would time out

function terminal() {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode: () => stdin, ref: () => stdin, unref: () => stdin });
  const written: string[] = [];
  const stdout = Object.assign(new PassThrough(), { isTTY: true, columns: 80, rows: 24 });
  stdout.on('data', (d: Buffer) => written.push(d.toString()));
  return { stdin, stdout, written, ask: (ms: number) => hasKeyboardProtocol(stdin as unknown as QueryInput, stdout, ms) };
}

test('the answer ends the wait: yes with a protocol reply, no with only the device attributes, also when it comes in pieces', async () => {
  for (const [pieces, expected] of [[[YES], true], [[NO], false], [['\u001B[?', '1u\u001B[?6', '2c'], true]] as const) {
    const t = terminal();
    const asked = t.ask(LONG);
    for (const p of pieces) {
      t.stdin.write(p);
      await tick(5);
    }
    assert.equal(await asked, expected, JSON.stringify(pieces));
    assert.equal(t.stdin.read(), null, 'the replies are not left as typing');
  }
});

test('no answer is a no after the timeout; when either end is not a terminal nothing is asked', async () => {
  const silent = terminal();
  assert.equal(await silent.ask(20), false);
  const piped = terminal();
  piped.stdin.isTTY = false;
  assert.equal(await piped.ask(LONG), false);
  assert.deepEqual(piped.written, []);
});

test('keys typed while it waits reach the app once, unchanged, and later keys follow', async () => {
  for (const [reply, expected] of [[YES, true], [NO, false], ['', false]] as const) {
    const t = terminal();
    const asked = t.ask(reply === '' ? 30 : LONG);
    t.stdin.write('hé');
    await tick(5);
    t.stdin.write(`i${reply}`);
    const protocol = await asked;
    assert.equal(protocol, expected);
    const got: string[] = [];
    const Keys = () => {
      useKeys((input) => void got.push(input));
      return <Text>ready</Text>;
    };
    const app = render(<Keys />, {
      stdin: t.stdin as unknown as NodeJS.ReadStream,
      stdout: t.stdout as unknown as NodeJS.WriteStream,
      interactive: true,
      patchConsole: false,
      kittyKeyboard: { mode: protocol ? 'enabled' : 'disabled' },
    });
    await tick();
    t.stdin.write('x');
    await tick(250); // past the 200 ms after which Ink's own detection would replay
    assert.equal(got.join(''), 'héix', JSON.stringify(reply));
    app.unmount();
    await tick();
    assert.equal(t.written.join('').includes('\u001B[<u'), protocol, 'the protocol is turned off again exactly when it was on');
  }
});

test('review fix: Ctrl+C typed while it waits goes back alone, so the app quits whatever was typed around it', async () => {
  for (const typed of ['\u0003', 'hi\u0003', '\u0003\u0003', 'a\u0003b']) {
    const t = terminal();
    const asked = t.ask(LONG);
    for (const key of typed) t.stdin.write(key);
    t.stdin.write(YES);
    await asked;
    assert.equal(t.stdin.read()?.toString(), '\u0003', JSON.stringify(typed));
  }
});
