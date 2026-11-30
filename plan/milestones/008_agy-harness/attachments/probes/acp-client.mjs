// ACP probe client for agy. Throwaway conversations only.
//   node acp-client.mjs list <cwd>
//   node acp-client.mjs prompt <cwd> <sessionId> <resume|load|none> <text|@file>
//   node acp-client.mjs new <cwd> <text> [mcpJson]
// Permission requests are answered "cancelled"; other agent->client requests get method-not-found.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [mode, cwd, a3, a4, a5] = process.argv.slice(2);
const t0 = Date.now();
const ts = () => `+${((Date.now() - t0) / 1000).toFixed(2)}s`;
const child = spawn('agy', ['acp'], { stdio: ['pipe', 'pipe', 'pipe'], cwd });
console.log(ts(), 'acp pid', child.pid);
let buf = '';
const pending = new Map();
let nextId = 1;
const agentText = [];
child.stdout.setEncoding('utf8');
child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log(ts(), 'NONJSON', line.slice(0, 200)); continue; }
    if (msg.method && msg.id !== undefined) {
      console.log(ts(), 'AGENT-REQUEST', msg.method, JSON.stringify(msg.params).slice(0, 300));
      const result = msg.method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : undefined;
      const reply = result ? { jsonrpc: '2.0', id: msg.id, result } : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'not supported by probe' } };
      child.stdin.write(JSON.stringify(reply) + '\n');
    } else if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method === 'session/update') {
      const u = msg.params?.update ?? {};
      const kind = u.sessionUpdate;
      if (kind === 'agent_message_chunk' && u.content?.type === 'text') agentText.push(u.content.text);
      else if (kind === 'user_message_chunk') console.log(ts(), 'USER', JSON.stringify(u.content?.text ?? u.content).slice(0, 160));
      else console.log(ts(), 'UPDATE', kind, JSON.stringify(u).slice(0, 240));
    } else console.log(ts(), 'NOTIFY', JSON.stringify(msg).slice(0, 300));
  }
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => process.stderr.write(`[stderr ${ts()}] ` + d.slice(0, 400)));

function call(method, params, timeoutMs = 180000) {
  const id = nextId++;
  console.log(ts(), '->', method);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((res, rej) => {
    pending.set(id, (m) => { console.log(ts(), '<-', method, m.error ? 'ERROR ' + JSON.stringify(m.error) : JSON.stringify(m.result).slice(0, 400)); res(m); });
    setTimeout(() => rej(new Error('timeout ' + method)), timeoutMs);
  });
}
const text = (s) => (s?.startsWith('@') ? fs.readFileSync(s.slice(1), 'utf8') : s);

try {
  await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  if (mode === 'list') {
    const r = await call('session/list', { cwd });
    for (const s of r.result?.sessions ?? []) if (s.cwd?.toLowerCase().includes('agy-008')) console.log('  SESSION', JSON.stringify(s));
  } else if (mode === 'prompt') {
    const sessionId = a3;
    if (a4 === 'resume') await call('session/resume', { sessionId, cwd, mcpServers: [] });
    if (a4 === 'load') await call('session/load', { sessionId, cwd, mcpServers: [] });
    const body = text(a5);
    console.log(ts(), 'prompt chars', body.length);
    await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: body }] });
    console.log(ts(), 'AGENT TEXT:', JSON.stringify(agentText.join('')).slice(0, 600));
  } else if (mode === 'replay') {
    // session/load replays stored history as session/update notifications; no prompt is sent.
    await call('session/load', { sessionId: a3, cwd, mcpServers: [] });
    await new Promise((r) => setTimeout(r, 1500));
    console.log(ts(), 'REPLAYED AGENT TEXT:', JSON.stringify(agentText.join(' | ')).slice(0, 800));
  } else if (mode === 'new') {
    const mcpServers = a4 ? JSON.parse(a4) : [];
    const r = await call('session/new', { cwd, mcpServers });
    const sessionId = r.result?.sessionId;
    console.log(ts(), 'new session', sessionId);
    await call('session/prompt', { sessionId, prompt: [{ type: 'text', text: a3 }] });
    console.log(ts(), 'AGENT TEXT:', JSON.stringify(agentText.join('')).slice(0, 600));
  }
} catch (e) {
  console.log(ts(), 'ERR', e.message);
} finally {
  child.kill();
  setTimeout(() => process.exit(0), 500);
}
