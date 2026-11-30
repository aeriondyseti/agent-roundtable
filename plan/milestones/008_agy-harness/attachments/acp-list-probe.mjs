// Read-only probe of `agy acp`: initialize + session/list. Never prompts, loads or resumes a session.
import { spawn } from 'node:child_process';

const child = spawn('agy', ['acp'], { stdio: ['pipe', 'pipe', 'pipe'], shell: false });
let buf = '';
const pending = new Map();
let nextId = 1;
child.stdout.setEncoding('utf8');
child.stdout.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.log('NONJSON', line.slice(0, 200)); continue; }
    if (msg.id !== undefined && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
    else console.log('NOTIFY', JSON.stringify(msg).slice(0, 400));
  }
});
child.stderr.setEncoding('utf8');
child.stderr.on('data', (d) => process.stderr.write('[stderr] ' + d.slice(0, 300)));

function call(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  return new Promise((res, rej) => {
    pending.set(id, res);
    setTimeout(() => rej(new Error('timeout ' + method)), 20000);
  });
}

try {
  const init = await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } });
  console.log('INIT', JSON.stringify(init, null, 1).slice(0, 3000));
  const list = await call('session/list', { cwd: process.argv[2] ?? process.cwd() });
  const sessions = list.result?.sessions ?? [];
  console.log('LIST error=', JSON.stringify(list.error ?? null), 'count=', sessions.length);
  for (const s of sessions.slice(0, 8)) console.log('  ', JSON.stringify({ ...s, title: s.title ? '[title]' : undefined }).slice(0, 300));
  console.log('LIST keys', JSON.stringify(Object.keys(list.result ?? {})));
} catch (e) {
  console.log('ERR', e.message);
} finally {
  child.kill();
}
