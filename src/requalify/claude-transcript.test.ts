import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claudeBuild, claudeTurn } from './claude-transcript.js';

const at = (s: number): string => new Date(Date.UTC(2026, 11, 29, 1, 40, s)).toISOString();
const ms = (s: number): number => Date.parse(at(s));
const opens = (turn: string, s: number, text: string): string => JSON.stringify({ type: 'user', timestamp: at(s), promptId: turn, turnPromptId: turn, message: { content: text } });
const answers = (s: number): string => JSON.stringify({ type: 'assistant', version: '2.1.358', timestamp: at(s), message: { model: 'claude-haiku-5-5', content: [] } });
const result = (turn: string, s: number, text: string): string => JSON.stringify({ type: 'user', timestamp: at(s), promptId: turn, message: { content: [{ type: 'tool_result', content: text }] } });
const queued = (s: number, text: string): string => JSON.stringify({ type: 'attachment', timestamp: at(s), attachment: { type: 'queued_command', prompt: text } });
const over = (s: number): string => JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: at(s) });
// The shape recorded from a live Haiku fixture: join, a message handled alone, one attached mid-turn, then a third.
const lines = [
  opens('t1', 1, 'Join the room now'), answers(2), over(3),
  JSON.stringify({ type: 'queue-operation', operation: 'enqueue', timestamp: at(4), content: '#m-1' }),
  opens('t2', 5, '[roundtable #m-1] busy 1'), answers(6), result('t2', 7, 'sent'),
  queued(8, '[roundtable #m-2] busy 2'), answers(9), result('t2', 10, 'history: #m-1 #m-2 #m-3'), answers(11), over(12),
  opens('t3', 13, '[roundtable #m-3] idle 3'), answers(14),
];

test('a message that opened a turn, one attached to a running turn, and one never delivered here', () => {
  const text = lines.join('\n');
  assert.deepEqual(claudeTurn(text, 'm-1'), { turnId: 't2', previousTurnId: 't1', startedAt: ms(6), endedAt: ms(11), attached: false });
  assert.deepEqual(claudeTurn(text, 'm-2'), { turnId: 't2', previousTurnId: 't1', startedAt: ms(6), endedAt: ms(11), attached: true });
  assert.deepEqual(claudeTurn(text, 'm-3'), { turnId: 't3', previousTurnId: 't2', startedAt: ms(14), endedAt: null, attached: false }, 'still running');
  assert.equal(claudeTurn(text, 'm-9'), null);
  assert.equal(claudeTurn(lines.slice(0, 5).join('\n'), 'm-1'), null, 'the prompt is in, and the model has not begun');
  assert.equal(claudeTurn(`${lines.slice(0, 3).join('\n')}\n${result('t1', 4, 'history: #m-7')}\n{"type":"user","turnPro`, 'm-7'), null, 'a quoted id is not a delivery');
});

test('the model and version are the ones the answers name', () => {
  assert.deepEqual(claudeBuild(lines.join('\n')), { model: 'claude-haiku-5-5', version: '2.1.358' });
  assert.equal(claudeBuild(opens('t1', 1, 'the word "assistant" in a prompt')), null);
});
