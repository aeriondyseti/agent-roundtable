// 012.01: mouse reports are taken out of the input, whole or in pieces, and nothing typed is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mouseReader } from './mouse.js';

const ESC = '\u001B';
const reading = (escapeIsAKey: boolean) => (...events: string[]) => {
  const reader = mouseReader(escapeIsAKey);
  return events.map((e) => reader(e));
};
const read = reading(true);
const press = { kind: 'press', button: 'left', row: 4, col: 9 };

test('a report becomes an event with window cells from 0, and nothing typed', () => {
  const cases: Array<[string, unknown]> = [
    ['<0;10;5M', press],
    ['<32;12;5M', { kind: 'drag', button: 'left', row: 4, col: 11 }],
    ['<0;12;5m', { kind: 'release', button: 'left', row: 4, col: 11 }],
    ['<2;10;5M', { kind: 'press', button: 'other', row: 4, col: 9 }],
    ['<16;10;5M', press], // Ctrl held
    ['<64;1;1M', { kind: 'wheel', direction: 1 }],
    ['<65;1;1M', { kind: 'wheel', direction: -1 }],
    ['<66;1;1M', null], // sideways wheel
    ['<128;1;1M', null], // an extra button
  ];
  for (const [report, mouse] of cases) assert.deepEqual(read(`${ESC}[${report}`), [{ mouse, typed: null }], report);
});

test('a report in pieces is one event and types nothing; what was typed after it is kept', () => {
  for (const pieces of [[`${ESC}[<0;1`, '0;5M'], [`${ESC}[`, '<0;10;5M'], [`${ESC}[<`, '0;10;', '5M']]) {
    const got = read(...pieces);
    assert.deepEqual(got.at(-1), { mouse: press, typed: null }, JSON.stringify(pieces));
    assert.ok(got.slice(0, -1).every((p) => p.mouse === null && p.typed === null), JSON.stringify(pieces));
  }
  assert.deepEqual(read(`${ESC}[<0;1`, '0;5Mabc')[1], { mouse: press, typed: 'abc' });
});

test('Esc stays a key: alone, right before a report, and before a typed "["', () => {
  assert.deepEqual(read(ESC, '[', '<'), [ESC, '[', '<'].map((typed) => ({ mouse: null, typed })));
  assert.deepEqual(read(ESC, '[<0;10;5M')[1], { mouse: press, typed: null }, 'the rest of a report cut after its first byte');
  assert.deepEqual(read(`${ESC}${ESC}[<0;10;5M`), [{ mouse: press, typed: ESC }]);
  assert.deepEqual(read(`${ESC}${ESC}[<0;1`, '0;5M'), [{ mouse: null, typed: ESC }, { mouse: press, typed: null }]);
});

test('review fix: a whole report after an Esc key, Alt+[ or an abandoned piece is still a report', () => {
  for (const before of [ESC, `${ESC}[`, `${ESC}[<0;1`, `${ESC}[<`]) {
    assert.deepEqual(read(before, `${ESC}[<0;10;5M`)[1], { mouse: press, typed: null }, JSON.stringify(before));
    assert.deepEqual(read(before, `${ESC}[<0;1`, '0;5M')[2], { mouse: press, typed: null }, JSON.stringify(before));
  }
  assert.deepEqual(read(ESC, ESC), [{ mouse: null, typed: ESC }, { mouse: null, typed: ESC }], 'Esc twice is two keys');
});

test('review fix: after a byte that acted as Esc, "[<" in one read starts a report', () => {
  assert.deepEqual(read(ESC, '[<', '0;10;5M'), [{ mouse: null, typed: ESC }, { mouse: null, typed: null }, { mouse: press, typed: null }]);
});

test('review fix: with the Kitty protocol a lone ESC byte is the start of a report, never the Esc key', () => {
  for (const pieces of [[ESC, '[<0;10;5M'], [ESC, '[', '<0;10;5M'], [ESC, '[<0', ';10;5M']]) {
    const got = reading(false)(...pieces);
    assert.deepEqual(got.at(-1), { mouse: press, typed: null }, JSON.stringify(pieces));
    assert.ok(got.slice(0, -1).every((p) => p.typed === null), JSON.stringify(pieces));
  }
  assert.deepEqual(reading(false)(`${ESC}[27u`, 'a'), [`${ESC}[27u`, 'a'].map((typed) => ({ mouse: null, typed })));
});

test('other keys pass unchanged', () => {
  const keys = ['a', 'hello', '\r', `${ESC}[A`, `${ESC}[13;2u`, `${ESC}[?0u`, '<0;1;1M'];
  assert.deepEqual(read(...keys), keys.map((typed) => ({ mouse: null, typed })));
});
