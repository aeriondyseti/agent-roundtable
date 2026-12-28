import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { RoomError } from '../contracts/errors.js';

export function endpointFor(root: string, pinnedRoot: boolean): string {
  // A resolved MCP room must never follow a replacement junction to another project's endpoint.
  let canonical: string;
  try {
    canonical = realpathSync(root);
  } catch (error) {
    if (!pinnedRoot) throw error;
    throw new RoomError('service_unavailable', 'The original room folder is unavailable.',
      'Restore the folder or restart the MCP server in the intended project.');
  }
  if (pinnedRoot && path.relative(root, canonical) !== '') {
    throw new RoomError('service_unavailable', 'The original room folder now points elsewhere.',
      'Restore the folder or restart the MCP server in the intended project.');
  }
  const key = createHash('sha256').update(process.platform === 'win32' ? canonical.toLowerCase() : canonical).digest('hex').slice(0,32);
  return process.platform === 'win32' ? `\\\\.\\pipe\\vibe-room-${key}` : path.join(canonical, '.roundtable', 'service.sock');
}
