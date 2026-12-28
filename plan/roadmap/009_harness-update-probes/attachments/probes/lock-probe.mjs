// Read-only liveness probe: can a presence lock be opened for reading / read-write? Never writes or deletes.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
const dir = path.join(os.homedir(), '.gemini', 'antigravity-cli', 'presence');
for (const id of process.argv.slice(2)) {
  const f = path.join(dir, `${id}.lock`);
  for (const flags of ['r', 'r+']) {
    try { const fd = fs.openSync(f, flags); fs.closeSync(fd); console.log(id.slice(0, 8), flags, 'opened'); }
    catch (e) { console.log(id.slice(0, 8), flags, 'refused', e.code); }
  }
}
