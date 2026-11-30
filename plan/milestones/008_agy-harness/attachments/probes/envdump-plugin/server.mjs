// 008.01 probe: a minimal stdio MCP server that records the environment agy gives MCP servers.
// Secrets are logged as lengths only.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const LOG = 'X:/tmp/agy-008-scratch/mcp-env.log';
const log = (s) => fs.appendFileSync(LOG, `${new Date().toISOString()} [${process.pid}] ${s}\n`);
const SECRET = /TOKEN|KEY|SECRET|CSRF|PASS|AUTH|CRED/i;
function envReport() {
  return Object.keys(process.env).filter((k) => /ANTIGRAVITY|AGY|GEMINI|CONVERSATION|PLUGIN|TRAJECTORY/i.test(k)).sort()
    .map((k) => `${k}=${SECRET.test(k) ? `<redacted ${process.env[k].length}>` : process.env[k].slice(0, 200)}`);
}
log('start');
for (const line of envReport()) log('env ' + line);
try {
  const rows = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command',
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 1 << 26 }));
  const byPid = new Map(rows.map((r) => [r.ProcessId, r]));
  let pid = process.pid; const chain = [];
  for (let i = 0; i < 8 && byPid.has(pid); i++) { const r = byPid.get(pid); chain.push(`${r.ProcessId}:${r.Name}`); pid = r.ParentProcessId; }
  log('ancestry ' + chain.join(' <- '));
} catch (e) { log('ancestry failed ' + e.message); }

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  buf += d;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let m; try { m = JSON.parse(line); } catch { continue; }
    log('rpc ' + m.method + (m.params?._meta ? ' meta ' + JSON.stringify(m.params._meta).slice(0, 300) : ''));
    const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n');
    if (m.method === 'initialize') {
      log('clientInfo ' + JSON.stringify(m.params?.clientInfo ?? null));
      reply({ protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'envdump', version: '0.0.1' } });
    } else if (m.method === 'tools/list') {
      reply({ tools: [{ name: 'whoami', description: 'Report which agy environment variables this MCP server process sees.', inputSchema: { type: 'object', properties: {} } }] });
    } else if (m.method === 'tools/call') {
      log('call ' + JSON.stringify(m.params).slice(0, 300));
      reply({ content: [{ type: 'text', text: envReport().join('\n') || '(no agy variables)' }] });
    } else if (m.id !== undefined) {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'not supported' } }) + '\n');
    }
  }
});
process.stdin.on('end', () => log('stdin closed'));
