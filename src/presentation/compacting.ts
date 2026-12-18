// 013.01: how `who` says whether an agent is compacting. CLI, MCP and TUI share it.
import type { ParticipantState } from '../contracts/domain.js';
import { formatTime } from '../tui/format.js';

/** null when the agent's harness has reported and it isn't compacting: there is nothing to say. */
export function compactingText(p: ParticipantState): string | null {
  if (p.compacting === undefined) return 'compacting unknown';
  if (p.compacting.since === undefined) return 'compaction end not seen';
  return p.compacting.since === null ? null : `compacting since ${formatTime(p.compacting.since)}`;
}
