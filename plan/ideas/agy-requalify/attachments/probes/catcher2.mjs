// 008.01 probe, second room-service stand-in: busy-recipient order, direct RPC, failure modes, envelope budget.
// The scoped token stays in memory; nothing secret is logged.
import http from 'node:http';
import { execFile } from 'node:child_process';
const t0 = Date.now();
const ts = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(ts(), ...a);

async function rpc(j, path, body, token = j.token) {
  try {
    const r = await fetch(`http://${j.ls}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': token },
      body: JSON.stringify(body),
    });
    // Full body: runState must be matched before anything is shortened (the 008.01 run cut it first, so its
    // catcher2.log runState lines carry no state). Shorten only for logging, with short().
    return { status: r.status, text: await r.text() };
  } catch (e) { return { status: 'error', text: e.message }; }
}
const short = (r) => JSON.stringify({ status: r.status, text: r.text.slice(0, 240) });
const runState = async (j) => { const r = await rpc(j, 'product.v1.ConversationService/GetConversation', { conversationId: j.conv }); return `${r.status} ${(r.text.match(/RUN_STATE_[A-Z]+/) ?? [r.text.slice(0, 80)])[0]}`; };
function agentapi(j, conv, text, token = j.token) {
  return new Promise((res) => execFile('agy', ['agentapi', 'send-message', conv, text], {
    env: { ...process.env, ANTIGRAVITY_LS_ADDRESS: j.ls, ANTIGRAVITY_CSRF_TOKEN: token }, timeout: 60000, encoding: 'utf8', maxBuffer: 1 << 24,
  }, (err, stdout, stderr) => res(`exit ${err ? (err.code ?? err.message) : 0} stdout ${JSON.stringify(stdout).slice(0, 160)} stderr ${JSON.stringify(stderr).slice(0, 200)}`)));
}
const direct = (j, conv, content) => rpc(j, 'exa.language_server_pb.LanguageServerService/SendAgentMessage', { recipientId: conv, content });
async function watch(j, seconds) { for (let i = 0; i < seconds; i++) { log('runState', await runState(j)); await sleep(1000); } }

async function tests(j) {
  log('== failure modes (nothing deliverable)');
  log('bad token GetConversation', short(await rpc(j, 'product.v1.ConversationService/GetConversation', { conversationId: j.conv }, 'not-the-token')));
  log('bad token agentapi', await agentapi(j, j.conv, 'never delivered', 'not-the-token'));
  log('unknown conversation agentapi', await agentapi(j, '00000000-0000-4000-8000-000000000000', 'nobody is there'));
  log('unknown conversation direct', short(await direct(j, '00000000-0000-4000-8000-000000000000', 'nobody is there')));
  log('dead address agentapi', await agentapi({ ...j, ls: 'localhost:1' }, j.conv, 'never delivered'));

  log('== busy recipient: A starts a 15 s command, B arrives while A runs');
  log('runState before A', await runState(j));
  log('SEND A', await agentapi(j, j.conv, 'Run this exact shell command in the foreground and wait for it: node -e "setTimeout(()=>{},15000)" . Then reply with exactly the text BUSY-A-DONE and nothing else.'));
  await sleep(5000);
  log('runState before B', await runState(j));
  const b = await direct(j, j.conv, 'Reply with exactly the text ROOM-PING-B-DIRECT and nothing else. Do not use any tools.');
  log('SEND B (direct RPC)', short(b));
  if (b.status !== 200) log('SEND B (agentapi fallback)', await agentapi(j, j.conv, 'Reply with exactly the text ROOM-PING-B-AGENTAPI and nothing else. Do not use any tools.'));
  await watch(j, 40);

  log('== budget');
  const pad = (n) => ('0123456789abcdefghijklmnopqrstuvwxyz\n').repeat(Math.ceil(n / 37)).slice(0, n);
  const head = 'Reply with exactly the text BIG-ARGV-OK followed by a space and the last line of the padding below, and nothing else. Do not use any tools.\n';
  const tailMark = '\nEND-OF-PADDING-30K';
  log('SEND 30k via argv', await agentapi(j, j.conv, head + pad(30000 - head.length - tailMark.length) + tailMark));
  await watch(j, 20);
  const head2 = head.replace('BIG-ARGV-OK', 'BIG-DIRECT-OK');
  const tail2 = '\nEND-OF-PADDING-120K';
  const big = head2 + pad(120000 - head2.length - tail2.length) + tail2;
  log('SEND 120k direct', big.length, short(await direct(j, j.conv, big)));
  await watch(j, 25);
}

http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', async () => {
    const j = JSON.parse(body);
    log('JOIN conv', j.conv, 'ls', j.ls, 'token', j.token ? `<${j.token.length} chars>` : 'MISSING');
    res.end('ok');
    await sleep(15000);
    await tests(j);
    log('done');
    process.exit(0);
  });
}).listen(47811, '127.0.0.1', () => log('listening'));
setTimeout(() => { log('timeout'); process.exit(1); }, 600000);
