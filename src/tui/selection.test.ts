// 012.01: what a highlight covers and what it copies (the message's own text, not the screen's).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bodyLines, conversationRows, cols, lineText, type Line } from './format.js';
import { FakeRoomSource } from './fake-source.js';
import { highlighted, selectedText, type CellRange } from './selection.js';

const END = 999;
const range = (r0: number, c0: number, r1: number, c1: number): CellRange => ({ from: { row: r0, col: c0 }, to: { row: r1, col: c1 } });
const all = (lines: Line[]) => selectedText(lines, range(0, 0, lines.length - 1, END));
const marked = (line: Line, row: number, r: CellRange) => highlighted(line, row, r).filter((s) => s.inverse).map((s) => s.text).join('');

test('copying a whole body gives the message back, at any width', () => {
  const bodies = [
    'one two three four five six seven',
    'first line\n\nthird line, after a blank one',
    'two  spaces,\ta tab and    more   of them in a longer line',
    'supercalifragilisticexpialidocious and antidisestablishmentarianism',
    '漢字漢字漢字漢字漢字 ✅✅✅ mixed 漢字text 👩‍💻👩‍💻 é',
    'look:\n```ts\nif (x) {\n\treturn  1; // a long comment that wraps\n\n}\n```\nafter it',
    '~~~\nno info\n~~~',
    'a fence that never ends\n```\ncode',
    '漢字漢字漢\u3000\n漢字', // review fix: at 12 the wide space wraps to a row that is drawn empty
    'abcdefgh\u00a0\nnext',
  ];
  for (const body of bodies) for (const width of [10, 12, 20, 37, 120]) assert.equal(all(bodyLines(body, width)), body, `${width}: ${JSON.stringify(body)}`);
});

test('indented lines keep their indentation from the second row on, as a terminal selection would', () => {
  assert.equal(all(bodyLines('- a\n    - b', 40)), '- a\n    - b');
});

test('a part of a wrapped message copies as one line; a real line break stays', () => {
  const lines = bodyLines('alpha beta gamma delta\nepsilon', 14);
  assert.deepEqual(lines.map(lineText), ['  alpha beta', '  gamma delta', '  epsilon']);
  assert.equal(selectedText(lines, range(0, 8, 1, 6)), 'beta gamma');
  assert.equal(selectedText(lines, range(1, 8, 2, 4)), 'delta\neps');
  // Beginning or ending beside the text takes no line break from there.
  assert.equal(selectedText(lines, range(1, 40, 2, END)), 'epsilon');
  assert.equal(selectedText(lines, range(0, 0, 1, 1)), 'alpha beta');
});

test('a code block copies without its gutter; tabs stay tabs, also when only half of one is selected', () => {
  const lines = bodyLines('```\n\tx = 1\n```', 40);
  assert.equal(lineText(lines[1]!), '  │   x = 1');
  assert.equal(selectedText(lines, range(1, 0, 1, END)), '\tx = 1');
  assert.equal(selectedText(lines, range(1, 5, 1, 6)), '\tx');
  assert.equal(marked(lines[1]!, 1, range(1, 0, 1, END)), '  x = 1', 'the gutter is not highlighted either');
});

test('review fix: a part of a code block\'s info string copies just that part; from the ┌ on, the fence comes too', () => {
  const lines = bodyLines('```src/app.ts\nx\n```', 40);
  assert.equal(lineText(lines[0]!), '  ┌ src/app.ts');
  assert.equal(selectedText(lines, range(0, 8, 0, 13)), 'app.ts');
  assert.equal(selectedText(lines, range(0, 0, 0, 6)), '```src');
  assert.equal(selectedText(lines, range(0, 8, 1, END)), 'app.ts\nx');
  const wrapped = bodyLines('``` abcdefghijkl  \nx\n```', 10);
  assert.deepEqual(wrapped.slice(0, 2).map(lineText), ['  ┌ abcdef', '    ghijkl']);
  assert.equal(selectedText(wrapped, range(0, 9, 1, 5)), 'fgh');
});

test('control characters are copied as the visible symbols they are shown as', () => {
  assert.equal(all(bodyLines('a\u001B[31mb', 40)), 'a␛[31mb');
});

test('wide characters and emoji are highlighted and copied whole from either of their cells', () => {
  const line: Line = [{ text: 'a漢👩‍💻b' }];
  assert.equal(cols(lineText(line)), 6);
  for (const [from, to, expected] of [[1, 1, '漢'], [2, 2, '漢'], [2, 3, '漢👩‍💻'], [4, 5, '👩‍💻b']] as const) {
    assert.equal(selectedText([line], range(0, from, 0, to)), expected);
    assert.equal(marked(line, 0, range(0, from, 0, to)), expected);
  }
});

test('across messages: headers and delivery marks copy as drawn, bodies as written', () => {
  const src = new FakeRoomSource({ participants: [] });
  const a = src.post('claude', ['astra'], 'one two three four five six', { states: { astra: 'submitted' } });
  const b = src.post('astra', ['claude'], 'same', { states: { claude: 'submitted' } });
  const { lines, keys } = conversationRows([a, b], { width: 20, humanName: 'Kevin', seqById: new Map() });
  assert.equal(new Set(keys).size, lines.length, 'every line has a key of its own');
  const copied = all(lines).split('\n');
  assert.match(copied[0]!, /claude → astra/);
  assert.equal(copied[1], 'one two three four five six');
  assert.match(copied[2]!, /↑ astra/);
  assert.equal(copied[3], '');
  assert.match(copied[4]!, /astra → claude/);
  assert.equal(copied[5], 'same');
});

test('only blank space copies nothing; highlighting changes no text', () => {
  const lines: Line[] = [[{ text: ' ' }], [{ text: 'ab ', bold: true }, { text: 'cd', inverse: true }]];
  assert.equal(selectedText(lines, range(0, 0, 0, END)), '');
  assert.equal(selectedText(lines, range(1, 10, 1, 12)), '');
  const out = highlighted(lines[1]!, 1, range(1, 1, 1, 3));
  assert.equal(lineText(out), 'ab cd');
  assert.deepEqual(out.map((s) => [s.text, s.inverse ?? false]), [['a', false], ['b ', true], ['c', false], ['d', true]], 'text in reverse video shows as plain');
});
