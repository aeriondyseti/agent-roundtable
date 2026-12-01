// 008.04: sending through the recipient's own agy process, and liveness from its language server (ADR-0023).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { AgyAdapter } from './adapter.js';
import { AgyBinding } from './bindings.js';
import { fakeAgy, type FakeAgyMode } from './fake-agy.js';
import type { AgyConversationResult } from './language-server.js';
import type { SubmitRequest } from '../../contracts/adapter.js';
import { buildEnvelope } from '../../core/dispatch/envelope.js';
import { windowsCommandLineLength } from '../codex/adapter.js';

const CONV = '3563e98e-a0f7-4f51-8e2f-d8a3ee0582b0';
const TOKEN = 'secret-token-0123456789abcdef-012345';
const target = { harness: 'agy' as const, sessionId: CONV };
const request = (envelope = 'double " single \' `tick` $VAR ✓\nline2 \\"'): SubmitRequest => ({ target, messageId: 'm-test', recipient: 'agy1', attempt: 1, envelope });

async function bound(t: TestContext, mode: FakeAgyMode = 'ok', probe?: AgyConversationResult) {
  const fake = await fakeAgy(t, { mode, ...(probe ? { probe } : {}) });
  fake.bindings.set(CONV, new AgyBinding('localhost:51656', TOKEN, '1.5.20'));
  return fake;
}

test('no handoff in memory: unavailable / rebind_needed, and agy is never run', async (t) => {
  const fake = await fakeAgy(t);
  const result = await fake.adapter.submit(request());
  assert.equal(result.status, 'unavailable');
  assert.equal(result.status === 'unavailable' && result.reason, 'rebind_needed');
  assert.equal((await fake.adapter.probe(target)).liveness, 'rebind_needed');
  assert.deepEqual(await fake.runs(), []);
});

test('exit 0 through the handoff is submitted, with the exact argv and agy evidence', async (t) => {
  const fake = await bound(t);
  const req = request();
  assert.deepEqual(await fake.adapter.submit(req), { status: 'submitted', evidence: { kind: 'agy-agentapi', recipientId: CONV } });
  const [run] = await fake.runs();
  assert.deepEqual(run!.argv, ['agentapi', 'send-message', CONV, req.envelope], 'quotes, newlines and Unicode arrive unchanged');
});

test('the address and token go only in the child environment; a sender agy shell\'s own variables never leak in', async (t) => {
  const fake = await bound(t);
  const inherited = new AgyAdapter({
    ...fake.options,
    env: { ...fake.options.env, ANTIGRAVITY_CONVERSATION_ID: '11111111-1111-4111-8111-111111111111', ANTIGRAVITY_CSRF_TOKEN: 'the-senders-token', ANTIGRAVITY_LS_ADDRESS: 'localhost:1' },
  });
  assert.equal((await inherited.submit(request())).status, 'submitted');
  const [run] = await fake.runs();
  assert.deepEqual(run!.env, { ANTIGRAVITY_LS_ADDRESS: 'localhost:51656', ANTIGRAVITY_CSRF_TOKEN: TOKEN });
  assert.doesNotMatch(JSON.stringify(run!.argv), new RegExp(TOKEN));
});

test('a refused token or an unreachable language server is failed: nothing was written', async (t) => {
  for (const mode of ['unauthenticated', 'unavailable'] as const) {
    const result = await (await bound(t, mode)).adapter.submit(request());
    assert.equal(result.status, 'failed', mode);
    assert.equal(result.status === 'failed' && result.error.code, 'service_unavailable', mode);
  }
});

test('a timeout, another nonzero exit, or an answer for another conversation is uncertain, never retried', async (t) => {
  for (const mode of ['timeout', 'failure', 'wrong'] as const) {
    const fake = await bound(t, mode);
    const result = await fake.adapter.submit(request());
    assert.equal(result.status, 'uncertain', mode);
    assert.equal((await fake.runs()).length, 1, `${mode}: run once`);
  }
  // An exit 0 that echoes nothing is still a delivery through the verified handoff (ADR-0023).
  assert.deepEqual(await (await bound(t, 'silent')).adapter.submit(request()), { status: 'submitted', evidence: { kind: 'agy-agentapi', recipientId: null } });
});

test('the token never appears in a result, even when agy prints it', async (t) => {
  for (const mode of ['unauthenticated', 'unavailable', 'failure', 'timeout', 'wrong'] as const) {
    const result = await (await bound(t, mode)).adapter.submit(request());
    assert.doesNotMatch(JSON.stringify(result), new RegExp(TOKEN), mode);
  }
});

test('a bad target, a NUL or a missing executable fails before agy runs', async (t) => {
  const fake = await bound(t);
  assert.equal((await fake.adapter.submit({ ...request(), target: { harness: 'agy', sessionId: 'friendly-name' } })).status, 'failed');
  assert.equal((await fake.adapter.submit(request('a\0b'))).status, 'failed');
  const missing = new AgyAdapter({ ...fake.options, executable: `${fake.root}/missing-agy.exe`, prefixArgs: [] });
  assert.equal((await missing.submit(request())).status, 'failed');
  assert.equal((await fake.adapter.submit(request('x'.repeat(fake.adapter.maxEnvelopeChars + 1)))).status, 'failed');
  assert.deepEqual(await fake.runs(), []);
});

test('the envelope cap fits worst-case quoting, and a longer message falls back to a reference', async (t) => {
  const fake = await bound(t);
  assert.ok(fake.adapter.maxEnvelopeChars <= 15_000);
  if (process.platform === 'win32') assert.ok(fake.adapter.maxEnvelopeChars < 15_000, 'the 30,000 command-line budget, halved, is the binding cap');
  // Each `"\` pair doubles or more when quoted: under the cap as text, it only overflows once quoted.
  const body = '"\\'.repeat(fake.adapter.maxEnvelopeChars);
  const message = { id: 'm-long', seq: 1, createdAt: 'now', from: { name: 'human', kind: 'human' as const, identity: { mode: 'human' as const, source: 'tui' as const } }, to: ['agy1'], addressing: 'direct' as const, replyTo: null, kind: 'chat' as const, body, clientMessageId: null };
  const envelope = buildEnvelope(fake.root, message, 'agy1', fake.adapter.maxEnvelopeChars);
  assert.equal(envelope.referenced, true);
  assert.ok(envelope.text.length <= fake.adapter.maxEnvelopeChars);
  const worst = '"'.repeat(fake.adapter.maxEnvelopeChars);
  assert.ok(windowsCommandLineLength(fake.adapter.executable!, [...fake.options.prefixArgs!, 'agentapi', 'send-message', CONV, worst]) <= 30_000, 'any text up to the cap fits once quoted');
  assert.equal((await fake.adapter.submit(request(envelope.text))).status, 'submitted');
  assert.equal(message.body.length, 2 * fake.adapter.maxEnvelopeChars, 'the original body is kept');
});

test('probe maps GetConversation as milestone answer 6 says', async (t) => {
  const cases: Array<[AgyConversationResult, string, string]> = [
    [{ status: 'ok', runState: 'RUN_STATE_IDLE' }, 'online', 'idle'],
    [{ status: 'ok', runState: 'RUN_STATE_RUNNING' }, 'online', 'busy'],
    [{ status: 'ok', runState: 'RUN_STATE_CANCELLING' }, 'online', 'busy'],
    [{ status: 'ok', runState: 'RUN_STATE_SOMETHING_NEW' }, 'unknown', 'unknown'],
    [{ status: 'ok', runState: null }, 'unknown', 'unknown'],
    [{ status: 'unreachable', detail: 'ECONNREFUSED' }, 'rebind_needed', 'unknown'],
    [{ status: 'unauthenticated', detail: 'HTTP 401' }, 'rebind_needed', 'unknown'],
    [{ status: 'not_found', detail: 'HTTP 404' }, 'rebind_needed', 'unknown'],
    [{ status: 'unreachable', detail: 'ETIMEDOUT' }, 'unknown', 'unknown'],
    [{ status: 'error', detail: 'HTTP 500' }, 'unknown', 'unknown'],
  ];
  for (const [result, liveness, activity] of cases) {
    const probe = await (await bound(t, 'ok', result)).adapter.probe(target);
    assert.equal(probe.liveness, liveness, JSON.stringify(result));
    assert.equal(probe.activity, activity, JSON.stringify(result));
    assert.doesNotMatch(JSON.stringify(probe), new RegExp(TOKEN));
  }
});

test('probe asks the session\'s own language server, with its handoff', async (t) => {
  const seen: unknown[] = [];
  const fake = await fakeAgy(t, { server: { getConversation: async (endpoint, id) => (seen.push({ ...endpoint, id }), { status: 'ok', runState: 'RUN_STATE_IDLE' }) } });
  fake.bindings.set(CONV, new AgyBinding('localhost:51656', TOKEN, '1.5.20'));
  await fake.adapter.probe(target);
  assert.deepEqual(seen, [{ address: 'localhost:51656', token: TOKEN, id: CONV }]);
});

test('review R1-3: the agy executable the room runs must be a qualified build, or nothing is sent', async (t) => {
  for (const version of ['1.6.0', 'no version here']) {
    const fake = await fakeAgy(t, { version });
    fake.bindings.set(CONV, new AgyBinding('localhost:51656', TOKEN, '1.5.20'));
    const result = await fake.adapter.submit(request());
    assert.equal(result.status, 'failed', version);
    assert.match(result.status === 'failed' ? result.error.message : '', /nothing was sent/, version);
    assert.deepEqual(await fake.runs(), [], `${version}: send-message never ran`);
  }
});
