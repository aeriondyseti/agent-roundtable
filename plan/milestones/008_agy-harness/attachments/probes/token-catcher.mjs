// 008.01 probe: plays the room service. Receives an agy join over localhost, keeps the scoped token in memory only,
// then (after the joining command has ended) delivers through agy agentapi and samples runState. Never logs the token.
import http from 'node:http';
import { execFile } from 'node:child_process';
const t0 = Date.now();
const ts = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
const PORT = 47811;
const DELAY = Number(process.argv[2] ?? 20000);
let joined = null;

async function runState(j) {
  try {
    const r = await fetch(`http://${j.ls}/product.v1.ConversationService/GetConversation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': j.token },
      body: JSON.stringify({ conversationId: j.conv }),
    });
    const t = await r.text();
    return `${r.status} ${(t.match(/RUN_STATE_[A-Z]+/) ?? [t.slice(0, 80)])[0]}`;
  } catch (e) { return 'error ' + e.message; }
}
function send(j, text) {
  return new Promise((res) => {
    execFile('agy', ['agentapi', 'send-message', j.conv, text], {
      env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: j.ls, ANTIGRAVITY_CSRF_TOKEN: j.token }, timeout: 60000, encoding: 'utf8',
    }, (err, stdout, stderr) => res(`exit ${err ? err.code : 0} stdout ${JSON.stringify(stdout).slice(0, 200)} stderr ${JSON.stringify(stderr).slice(0, 200)}`));
  });
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const j = JSON.parse(body);
    joined = j;
    console.log(ts(), 'JOIN conv', j.conv, 'ls', j.ls, 'token', j.token ? `<${j.token.length} chars>` : 'MISSING', 'pid', j.pid);
    res.end('ok');
    console.log(ts(), 'runState at join', await runState(j));
    setTimeout(async () => {
      console.log(ts(), 'runState before send (joining command has ended)', await runState(j));
      console.log(ts(), 'SEND', await send(j, process.argv[3] ?? 'Reply with exactly the text ROOM-PING and nothing else. Do not use any tools.'));
      for (let i = 0; i < 25; i++) { console.log(ts(), 'runState', await runState(j)); await new Promise((r) => setTimeout(r, 1000)); }
      process.exit(0);
    }, DELAY);
  });
}).listen(PORT, '127.0.0.1', () => console.log(ts(), 'listening on', PORT, 'delay', DELAY));
setTimeout(() => { console.log(ts(), 'no join within 4 minutes'); process.exit(1); }, 240000);
