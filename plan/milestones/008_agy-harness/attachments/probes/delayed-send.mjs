// 008.01 probe: after a delay, send a message to a conversation through agy's own agentapi.
// Usage (from an agy shell): node delayed-send.mjs <recipientConversationId> <delayMs> <text>
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
const [recipient, delayMs, text, lingerMs = '0'] = process.argv.slice(2);
setTimeout(() => log('linger over, exiting'), Number(delayMs) + Number(lingerMs));
const log = (s) => fs.appendFileSync('X:/tmp/agy-008-scratch/send.log', `${new Date().toISOString()} ${s}\n`);
log(`start pid ${process.pid} recipient ${recipient} delay ${delayMs} ls ${process.env.ANTIGRAVITY_LS_ADDRESS ? 'set' : 'MISSING'}`);
setTimeout(() => {
  const exe = process.env.ANTIGRAVITY_AGENTAPI_EXE || 'agy';
  log('sending');
  try {
    const out = execFileSync(exe, ['agentapi', 'send-message', recipient, text], { encoding: 'utf8', timeout: 60000 });
    log(`exit 0 stdout ${JSON.stringify(out).slice(0, 500)}`);
  } catch (e) {
    log(`exit ${e.status} stdout ${JSON.stringify(e.stdout ?? '').slice(0, 300)} stderr ${JSON.stringify(e.stderr ?? '').slice(0, 300)}`);
  }
}, Number(delayMs));
