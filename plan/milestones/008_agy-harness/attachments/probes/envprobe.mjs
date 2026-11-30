// 008.01 probe, run by agy from its own shell. Never prints the CSRF token, only its length.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';

const SECRET = /TOKEN|KEY|SECRET|CSRF|PASS|AUTH|CRED/i;
const names = Object.keys(process.env).filter((k) => /ANTIGRAVITY|AGY|GEMINI|CONVERSATION|PLUGIN|TRAJECTORY|CASCADE/i.test(k)).sort();
console.log('== env');
for (const k of names) console.log(k, SECRET.test(k) ? `<redacted, ${process.env[k].length} chars>` : process.env[k]);

console.log('== ancestry');
try {
  const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  const byPid = new Map(rows.map((r) => [r.ProcessId, r]));
  let pid = process.pid;
  for (let i = 0; i < 12 && byPid.has(pid); i++) { const r = byPid.get(pid); console.log(' ', r.ProcessId, r.Name); pid = r.ParentProcessId; }
} catch (e) { console.log('ancestry failed', e.message); }

const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
const conv = process.env.ANTIGRAVITY_CONVERSATION_ID;
async function rpc(method, body) {
  const r = await fetch(`http://${addr}/product.v1.ConversationService/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': csrf },
    body: JSON.stringify(body),
  });
  return { status: r.status, text: (await r.text()).slice(0, 300) };
}
if (addr && csrf) {
  console.log('== GetConversation (self)');
  const g = await rpc('GetConversation', { conversationId: conv });
  try { const c = JSON.parse(g.text.length < 300 ? g.text : '{}'); console.log(g.status, 'runState', c.conversation?.state?.runState ?? c.state?.runState ?? '(see raw)'); } catch { console.log(g.status); }
  console.log(' raw', g.text.replace(/"title":"[^"]*"/g, '"title":"…"'));
  console.log('== method existence (empty bodies, cannot deliver)');
  for (const m of ['SendMessage', 'SendUserMessage', 'SubmitPrompt', 'SendPrompt', 'QueueMessage', 'AddUserInput', 'SendInput', 'ContinueConversation', 'StartTurn', 'CancelConversation', 'InterruptConversation', 'NoSuchMethodXyz']) {
    try { const r = await rpc(m, {}); console.log(' ', m, r.status, r.text.slice(0, 120)); } catch (e) { console.log(' ', m, 'error', e.message); }
  }
  // Detached runState monitor: token stays in this child's memory only.
  const target = process.argv[2] ?? conv;
  const mon = `
    const end = Date.now() + 240000; const fs = require('fs');
    const log = (s) => fs.appendFileSync(${JSON.stringify('X:/tmp/agy-008-scratch/runstate.log')}, new Date().toISOString() + ' ' + s + '\\n');
    log('monitor start target ' + ${JSON.stringify(target)});
    (async () => { while (Date.now() < end) {
      try { const r = await fetch('http://' + process.env.ANTIGRAVITY_LS_ADDRESS + '/product.v1.ConversationService/GetConversation', { method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'x-antigravity-csrf-token': process.env.ANTIGRAVITY_CSRF_TOKEN },
        body: JSON.stringify({ conversationId: ${JSON.stringify(target)} }) });
        const t = await r.text(); const m = t.match(/RUN_STATE_[A-Z]+/); log(r.status + ' ' + (m ? m[0] : t.slice(0, 80)));
      } catch (e) { log('error ' + e.message); }
      await new Promise((r) => setTimeout(r, 2000)); } log('monitor end'); })();`;
  const child = spawn(process.execPath, ['-e', mon], { detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  console.log('== monitor pid', child.pid, 'logging to X:/tmp/agy-008-scratch/runstate.log');
} else console.log('no LS address or token in env');
