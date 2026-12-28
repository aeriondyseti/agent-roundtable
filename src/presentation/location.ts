import type { RoomLocation } from '../contracts/workspace.js';
import { sanitize } from '../tui/format.js';

/** Keep each filesystem value on one line even if it contains terminal controls. */
export function roomLocationLines(location: RoomLocation): string[] {
  const { root, cwd, dataDir, registry, worktrees } = location;
  const lines = [
    `Room root: ${root}`, `Working directory: ${cwd}`,
    `Room data: ${dataDir}`, `Registry: ${registry}`,
  ];
  if (worktrees.status === 'unknown') {
    lines.push(`Worktrees: unknown. ${worktrees.reason}`);
  } else if (worktrees.entries.length === 0) {
    lines.push('Worktrees: none');
  } else {
    lines.push('Worktrees:');
    for (const tree of worktrees.entries) {
      const ref = tree.kind === 'branch' ? `branch ${tree.branch}` : `detached at ${tree.commit}`;
      lines.push(`  ${tree.path} (${ref})${tree.outside ? ' [outside room root]' : ''}`);
    }
  }
  return lines.map(line => sanitize(line).replaceAll('\n', '␊').replaceAll('\t', '␉'));
}
