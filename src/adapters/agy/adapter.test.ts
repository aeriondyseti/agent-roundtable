import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { AgyAdapter } from './adapter.js';
import { AgyBinding, AgyBindings } from './bindings.js';
import { fetchAgyLanguageServer, isLocalAgyAddress, type AgyConversationResult, type AgyLanguageServer } from './language-server.js';
import { agyVersion, isQualifiedAgyVersion } from './version.js';

const CONV = '3563e98e-a0f7-4f51-8e2f-d8a3ee0582b0';
const TOKEN = 'secret-token-0123456789abcdef-012345';
const target = { harness: 'agy' as const, sessionId: CONV };
const handoff = { address: 'localhost:51656', token: TOKEN, version: 'cli-1.5.20' };

function adapter(result: AgyConversationResult = { status: 'ok', runState: 'RUN_STATE_IDLE' }) {
  const calls: Array<{ address: string; token: string; conversationId: string }> = [];
  const server: AgyLanguageServer = {
    async getConversation(endpoint, conversationId) {
      calls.push({ ...endpoint, conversationId });
      return result;
    },
  };
  const bindings = new AgyBindings();
  return { a: new AgyAdapter({ bindings, server, qualifiedVersions: '1.5.20', maxEnvelopeChars: 15_000 }), bindings, calls };
}

test('agy versions: the cli- prefix is dropped, and only listed builds qualify', () => {
  assert.equal(agyVersion('cli-1.5.20'), '1.5.20');
  assert.equal(isQualifiedAgyVersion('cli-1.5.20', '1.5.20'), true);
  assert.equal(isQualifiedAgyVersion('cli-1.5.21', '1.5.20, 1.5.19'), false);
  assert.equal(isQualifiedAgyVersion('cli-1.5.19', '1.5.20, 1.5.19'), true);
  assert.equal(isQualifiedAgyVersion('cli-1.5.20', ''), false);
});

test('agy addresses: only this machine\'s loopback', () => {
  for (const ok of ['localhost:51656', '127.0.0.1:1', '[::1]:65535']) assert.equal(isLocalAgyAddress(ok), true, ok);
  for (const bad of ['example.com:51656', '10.0.0.2:80', 'localhost', 'localhost:0', 'localhost:70000', 'http://localhost:1', 'localhost:1/x']) assert.equal(isLocalAgyAddress(bad), false, bad);
});

test('a verified handoff is held only once committed; until then the session needs a rejoin', async () => {
  const { a, calls } = adapter();
  const commit = await a.acceptHandoff(target, handoff);
  assert.deepEqual(calls, [{ address: 'localhost:51656', token: TOKEN, conversationId: CONV }]);
  assert.equal((await a.probe(target)).liveness, 'rebind_needed', 'not held before the join succeeds');
  const before = await a.submit({ target, envelope: 'e', messageId: 'm', recipient: 'agy1', attempt: 1 });
  assert.deepEqual(before.status === 'unavailable' && before.reason, 'rebind_needed');
  commit();
  assert.notEqual((await a.probe(target)).liveness, 'rebind_needed');
});

test('handoffs that do not verify are refused, and nothing is held', async () => {
  const { a, bindings } = adapter();
  await assert.rejects(a.acceptHandoff(target, { ...handoff, version: 'cli-1.5.21' }), /agy 1\.5\.21 is not qualified.*1\.5\.20/);
  await assert.rejects(a.acceptHandoff(target, { ...handoff, address: 'example.com:51656' }), /must be this machine/);
  await assert.rejects(a.acceptHandoff(target, { address: 'localhost:1', version: 'cli-1.5.20' }), /ANTIGRAVITY_CSRF_TOKEN/);
  await assert.rejects(a.acceptHandoff(target, 'nope'), /ANTIGRAVITY_LS_ADDRESS/);
  await assert.rejects(a.acceptHandoff({ harness: 'codex', sessionId: CONV }, handoff), /only for an agy session/);
  for (const result of [{ status: 'unauthenticated', detail: 'HTTP 401' }, { status: 'not_found', detail: 'x' }, { status: 'unreachable', detail: 'ECONNREFUSED' }] as const) {
    const refused = adapter(result);
    await assert.rejects(refused.a.acceptHandoff(target, handoff), (err: Error) => {
      assert.match(err.message, /did not confirm this conversation/);
      assert.doesNotMatch(err.message, new RegExp(TOKEN), 'the token never appears in an error');
      return true;
    });
  }
  assert.equal(bindings.get(CONV), undefined);
});

test('the token never shows when a handoff is serialised or inspected', () => {
  const binding = new AgyBinding('localhost:51656', TOKEN, '1.5.20');
  const bindings = new AgyBindings();
  bindings.set(CONV, binding);
  for (const shown of [JSON.stringify(binding), JSON.stringify(bindings), inspect(binding), inspect(bindings), inspect({ bindings }), String(binding)]) {
    assert.doesNotMatch(shown, new RegExp(TOKEN), shown);
  }
  assert.equal(bindings.get(CONV.toUpperCase())?.endpoint.token, TOKEN, 'held in memory, looked up by conversation id');
});

test('the language-server client sends the token only to a loopback address and reads the run state', async () => {
  const seen: Array<{ url: string; token: string | null }> = [];
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  let next = reply(200, { id: CONV.toUpperCase(), state: { runState: 'RUN_STATE_RUNNING' } });
  const fake = (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), token: new Headers(init?.headers).get('x-antigravity-csrf-token') });
    return next;
  }) as typeof fetch;
  const server = fetchAgyLanguageServer(1000, fake);
  assert.deepEqual(await server.getConversation({ address: 'localhost:51656', token: TOKEN }, CONV), { status: 'ok', runState: 'RUN_STATE_RUNNING' });
  assert.deepEqual(seen, [{ url: 'http://localhost:51656/product.v1.ConversationService/GetConversation', token: TOKEN }]);
  next = reply(401, { code: 'unauthenticated' });
  assert.equal((await server.getConversation({ address: 'localhost:51656', token: 'wrong' }, CONV)).status, 'unauthenticated');
  next = reply(200, { id: '00000000-0000-4000-8000-000000000000' });
  assert.equal((await server.getConversation({ address: 'localhost:51656', token: TOKEN }, CONV)).status, 'not_found');
  const before = seen.length;
  assert.equal((await server.getConversation({ address: 'example.com:443', token: TOKEN }, CONV)).status, 'error');
  assert.equal(seen.length, before, 'no request leaves the machine');
});

test('review J1, J3: no redirect is followed, and a network error never carries the token', async () => {
  let redirect: RequestInit['redirect'];
  const redirecting = (async (_url: string | URL | Request, init?: RequestInit) => {
    redirect = init?.redirect;
    return new Response(null, { status: 307, headers: { location: 'http://example.com/' } });
  }) as typeof fetch;
  const r = await fetchAgyLanguageServer(1000, redirecting).getConversation({ address: 'localhost:51656', token: TOKEN }, CONV);
  assert.equal(redirect, 'manual', 'fetch is told not to follow redirects');
  assert.deepEqual(r, { status: 'error', detail: 'unexpected redirect' });
  const echoing = (async () => {
    throw new TypeError(`Headers.append: "${TOKEN}" is an invalid header value.`);
  }) as typeof fetch;
  const failed = await fetchAgyLanguageServer(1000, echoing).getConversation({ address: 'localhost:51656', token: TOKEN }, CONV);
  assert.equal(failed.status, 'unreachable');
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(TOKEN));
  const refused = (async () => {
    throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
  }) as typeof fetch;
  assert.deepEqual(await fetchAgyLanguageServer(1000, refused).getConversation({ address: 'localhost:51656', token: TOKEN }, CONV), { status: 'unreachable', detail: 'ECONNREFUSED' });
});

test('review J3: a token that is not plain visible ASCII is refused before any request', async () => {
  const { a, calls } = adapter();
  for (const token of ['Qz9\r\nX-Evil: 1', 'Qz9 en', 'Qz9'.repeat(86)]) {
    await assert.rejects(a.acceptHandoff(target, { ...handoff, token }), (err: Error) => {
      assert.match(err.message, /not a plain token/);
      assert.doesNotMatch(err.message, /Qz9/);
      return true;
    });
  }
  assert.equal(calls.length, 0);
});
