import { spawn } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../core/config.js';
import { RoomClient } from '../ipc/client.js';
import type { CleanupLedger } from './ledger.js';

/** Own the scratch child explicitly. Auto-start detaches it and loses the handle on a failed connection. */
export async function scratch(ledger: CleanupLedger, signal: AbortSignal) {
  signal.throwIfAborted();
  const config = loadConfig();
  const base = realpathSync(process.env.VP_FIXTURE_BASE ?? (process.env.CLAUDE_JOB_DIR ? join(process.env.CLAUDE_JOB_DIR, 'tmp') : tmpdir()));
  const folder = ledger.register('folder', 'scratch');
  const root = mkdtempSync(join(base, 'vpfix-requalify-'));
  folder.attach(root);
  let running = false;
  folder.setCleanup(async () => {
    if (running) return { state: 'left', detail: 'the scratch service may still be running' };
    rmSync(root, { recursive: true, force: true });
    return { state: 'cleaned', detail: null };
  });
  const service = ledger.register('service', 'scratch room');
  const child = spawn(process.execPath, [fileURLToPath(new URL('../core/service/main.js', import.meta.url)), root],
    { cwd: root, stdio: 'ignore', windowsHide: true });
  running = child.pid !== undefined;
  const closed = new Promise<void>((resolve) => {
    child.once('error', () => { /* Spawn failure is reported below. A failed kill does not prove exit. */ });
    child.once('close', () => { running = false; resolve(); });
  });
  if (!child.pid) throw new Error('Scratch service failed to start');
  service.attach(String(child.pid));
  let client: RoomClient | undefined;
  service.setCleanup(async () => {
    try {
      if (running && client) await client.request('shutdown', { caller: { kind: 'human' } });
    } catch {
      // A transport failure during shutdown may mean the child already exited. Check the owned process below.
      client?.close();
      client = undefined;
    }
    client?.close();
    if (running && !client) child.kill();
    await closed;
    return { state: 'cleaned', detail: null };
  });
  const until = Date.now() + config.serviceStartTimeoutMs;
  while (running && Date.now() < until) {
    signal.throwIfAborted();
    try {
      client = await RoomClient.connect(root, { client: 'tui', autoStart: false });
    } catch (error) {
      if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await sleep(config.servicePollMs, undefined, { signal });
      continue;
    }
    signal.throwIfAborted();
    return { client, root, dist: fileURLToPath(new URL('../cli/main.js', import.meta.url)), pollMs: config.servicePollMs };
  }
  throw new Error('Scratch room did not become ready');
}
