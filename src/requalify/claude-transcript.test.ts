import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeBuilds, claudeTurn } from './claude-transcript.js';

const at = (s: number): string => new Date(Date.UTC(2026, 11, 29, 1, 40, s)).toISOString();
const ms = (s: number): number => Date.parse(at(s));
const envelope = (id: string, body: string): string => `[roundtable 61fce #${id} HUMAN DIRECTIVE from=human to=fxa]\n${body}`;
const opens = (turn: string, s: number, text: string): string => JSON.stringify({ type: 'user', timestamp: at(s), promptId: turn, turnPromptId: turn, message: { content: text } });
const answers = (s: number, model = 'claude-haiku-5-5'): string => JSON.stringify({ type: 'assistant', version: '2.1.358', timestamp: at(s), message: { model, content: [] } });
const result = (turn: string, s: number, text: string): string => JSON.stringify({ type: 'user', timestamp: at(s), promptId: turn, message: { content: [{ type: 'tool_result', content: text }] } });
const queued = (s: number, text: string): string => JSON.stringify({ type: 'attachment', timestamp: at(s + 1), attachment: { type: 'queued_command', prompt: text, timestamp: at(s) } });
const over = (s: number): string => JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: at(s) });
// The shape recorded from a live Haiku fixture: join, a message handled alone, one attached mid-turn, then a third.
const m1 = `Another Claude session sent a message:\n${envelope('m-1', 'busy 1')}`;
const lines = [
  opens('t1', 1, 'Join the room now'), answers(2), over(3),
  JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(4), content: envelope('m-1', 'busy 1') }),
  opens('t2', 5, m1), answers(6), result('t2', 7, 'sent'),
  queued(8, envelope('m-2', 'busy 2')), answers(9), result('t2', 10, envelope('m-3', 'quoted by a tool')), answers(11), over(12),
  opens('t3', 13, envelope('m-3', 'idle 3')), answers(14),
];

test('a message that opened a turn, one attached to a running turn, and one never delivered here', () => {
  const text = lines.join('\n');
  const second = { turnId: 't2', previousTurnId: 't1', startedAt: ms(6), endedAt: ms(11) };
  assert.deepEqual(claudeTurn(text, 'm-1'), { ...second, attached: false, receivedAt: ms(5), prompt: m1 });
  assert.deepEqual(claudeTurn(text, 'm-2'), { ...second, attached: true, receivedAt: ms(8), prompt: envelope('m-2', 'busy 2') });
  assert.deepEqual(claudeTurn(text, 'm-3'), { turnId: 't3', previousTurnId: 't2', startedAt: ms(14), endedAt: null, attached: false, receivedAt: ms(13), prompt: envelope('m-3', 'idle 3') }, 'still running');
  assert.equal(claudeTurn(text, 'm-9'), null);
  assert.equal(claudeTurn(lines.slice(0, 5).join('\n'), 'm-1'), null, 'the prompt is in, and the model has not begun');
});

test('only the room header of a prompt or an attachment to a running turn counts as a delivery', () => {
  const head = lines.slice(0, 3).join('\n');
  assert.equal(claudeTurn(`${head}\n${result('t1', 4, envelope('m-7', 'x'))}\n{"type":"user","turnPro`, 'm-7'), null, 'a tool result');
  assert.equal(claudeTurn(`${head}\n${opens('t2', 5, `see #m-7\n${envelope('m-8', 'about #m-7 [roundtable 61fce #m-7 x]')}`)}\n${answers(6)}`, 'm-7'), null, 'an id quoted in a body');
  assert.equal(claudeTurn(`${head}\n${queued(4, envelope('m-7', 'late'))}\n${answers(5)}`, 'm-7'), null, 'an attachment after the turn is over');
  assert.equal(claudeTurn(`${head}\n${opens('t2', 5, `${envelope('m-8', 'body')}\n[roundtable 61fce #m-7 x]`)}\n${answers(6)}`, 'm-7'), null, 'a header-like line below the first header');
  assert.equal(claudeTurn(`${head}\n${opens('t2', 5, envelope('m-7', 'x'))}\n${answers(6, '<synthetic>')}\n${over(7)}`, 'm-7'), null, 'a notice from Claude is not the model answering');
});

test('every model and version the answers name', () => {
  assert.deepEqual(claudeBuilds(lines.join('\n')), [{ model: 'claude-haiku-5-5', version: '2.1.358' }]);
  assert.deepEqual(claudeBuilds(opens('t1', 1, 'the word "assistant" in a prompt')), []);
  assert.deepEqual(claudeBuilds([...lines, answers(15, '<synthetic>'), answers(16, 'claude-other-1')].join('\n')).map((b) => b.model), ['claude-haiku-5-5', 'claude-other-1']);
  const unnamed = JSON.stringify({ type: 'assistant', timestamp: at(17), message: {} });
  assert.deepEqual(claudeBuilds([...lines, unnamed].join('\n')).at(-1), { model: '', version: '' }, 'an answer that names no model is listed, so it can never match');
});
