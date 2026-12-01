import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { AgyAdapter } from './adapter.js';
import { AgyBinding, AgyBindings } from './bindings.js';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isLocalAgyAddress, loopbackAgyLanguageServer, loopbackPost, type AgyConversationResult, type AgyLanguageServer, type LoopbackPost, type LoopbackResponse } from './language-server.js';
import { agyVersion, isQualifiedAgyVersion } from './version.js';

const CONV = '3563e98e-a0f7-4f51-8e2f-d8a3ee0582b0';
const TOKEN = 'secret-token-0123456789abcdef-012345';
const target = { harness: 'agy' as const, sessionId: CONV };
const handoff = { address: 'localhost:51656', token: TOKEN, version: 'cli-1.5.20' };
/** An executable that does not exist: these adapters can never run the real agy. */
const NEVER_RUNS = {
  qualifiedVersions: '1.5.20',
  maxEnvelopeChars: 15_000,
  executable: path.join(tmpdir(), 'no-such-agy-dir', 'agy.exe'),
  cwd: tmpdir(),
  timeoutMs: 1000,
  commandLineBudget: 30000,
  maxOutputBytes: 65536,
};

function adapter(result: AgyConversationResult = { status: 'ok', runState: 'RUN_STATE_IDLE' }) {
  const calls: Array<{ address: string; token: string; conversationId: string }> = [];
  const server: AgyLanguageServer = {
    async getConversation(endpoint, conversationId) {
      calls.push({ ...endpoint, conversationId });
      return result;
    },
  };
  const bindings = new AgyBindings();
  return { a: new AgyAdapter({ ...NEVER_RUNS, bindings, server }), bindings, calls };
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
  const seen: Array<{ address: string; path: string; token: string | undefined }> = [];
  let next: LoopbackResponse = { status: 200, body: JSON.stringify({ id: CONV.toUpperCase(), state: { runState: 'RUN_STATE_RUNNING' } }) };
  const post: LoopbackPost = async (address, path, headers) => {
    seen.push({ address, path, token: headers['x-antigravity-csrf-token'] });
    return next;
  };
  const server = loopbackAgyLanguageServer(1000, post);
  assert.deepEqual(await server.getConversation({ address: 'localhost:51656', token: TOKEN }, CONV), { status: 'ok', runState: 'RUN_STATE_RUNNING' });
  assert.deepEqual(seen, [{ address: 'localhost:51656', path: '/product.v1.ConversationService/GetConversation', token: TOKEN }]);
  next = { status: 401, body: '{"code":"unauthenticated"}' };
  assert.equal((await server.getConversation({ address: 'localhost:51656', token: 'wrong' }, CONV)).status, 'unauthenticated');
  next = { status: 200, body: JSON.stringify({ id: '00000000-0000-4000-8000-000000000000' }) };
  assert.equal((await server.getConversation({ address: 'localhost:51656', token: TOKEN }, CONV)).status, 'not_found');
  next = { status: 307, body: '' };
  assert.deepEqual(await server.getConversation({ address: 'localhost:51656', token: TOKEN }, CONV), { status: 'error', detail: 'unexpected redirect' });
  const before = seen.length;
  assert.equal((await server.getConversation({ address: 'example.com:443', token: TOKEN }, CONV)).status, 'error');
  assert.equal(seen.length, before, 'no request leaves the machine');
});

test('review J3: a network error never carries the token, only a code', async () => {
  const echoing: LoopbackPost = async () => {
    throw new TypeError(`Headers.append: "${TOKEN}" is an invalid header value.`);
  };
  const failed = await loopbackAgyLanguageServer(1000, echoing).getConversation({ address: 'localhost:51656', token: TOKEN }, CONV);
  assert.equal(failed.status, 'unreachable');
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(TOKEN));
  const refused: LoopbackPost = async () => {
    throw Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });
  };
  assert.deepEqual(await loopbackAgyLanguageServer(1000, refused).getConversation({ address: 'localhost:1', token: TOKEN }, CONV), { status: 'unreachable', detail: 'ECONNREFUSED' });
});

test('review K1, J1: the real client talks to the loopback server directly and never follows its redirect', async (t) => {
  const hits: Array<{ path: string | undefined; token: string | string[] | undefined; body: string }> = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      hits.push({ path: req.url, token: req.headers['x-antigravity-csrf-token'], body });
      if (req.url === '/redirect-me') return void res.writeHead(307, { location: 'http://example.com/' }).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: CONV, state: { runState: 'RUN_STATE_IDLE' } }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>((r) => srv.close(() => r())));
  const port = (srv.address() as { port: number }).port;
  const server = loopbackAgyLanguageServer(2000);
  assert.deepEqual(await server.getConversation({ address: `127.0.0.1:${port}`, token: TOKEN }, CONV), { status: 'ok', runState: 'RUN_STATE_IDLE' });
  assert.deepEqual(hits, [{ path: '/product.v1.ConversationService/GetConversation', token: TOKEN, body: JSON.stringify({ conversationId: CONV }) }]);
  const redirected = await loopbackPost(`127.0.0.1:${port}`, '/redirect-me', { 'x-antigravity-csrf-token': TOKEN }, '{}', 2000);
  assert.equal(redirected.status, 307, 'the 307 is returned to the caller, not followed');
  assert.equal(hits.length, 2);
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

test('fix check on K1: one deadline for the whole exchange, and an oversized answer is cut off', async (t) => {
  const srv = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/huge') return void res.end('x'.repeat(2 * 1024 * 1024));
      const drip = setInterval(() => res.write(' '), 100); // a byte at a time: the socket never goes idle
      res.on('close', () => clearInterval(drip));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }));
  const port = (srv.address() as { port: number }).port;
  const started = Date.now();
  await assert.rejects(loopbackPost(`127.0.0.1:${port}`, '/drip', {}, '{}', 500), (err: Error & { code?: string }) => err.code === 'ETIMEDOUT');
  assert.ok(Date.now() - started < 3000, 'the trickle cannot hold it past the deadline');
  await assert.rejects(loopbackPost(`127.0.0.1:${port}`, '/huge', {}, '{}', 5000), (err: Error & { code?: string }) => err.code === 'ERESPONSETOOLARGE');
});
