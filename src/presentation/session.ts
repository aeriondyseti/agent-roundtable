// 011.02: how a closed room is described. The service, the CLI, MCP and the TUI share it.
import type { PairingSession } from '../contracts/session.js';

/** Local date and time, to the minute: 2026-12-18 17:20. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** null while the room is open. `by` is the human's display name. */
export function closedText(session: PairingSession, by: string): string | null {
  if (session.endedAt !== null) return `${by} closed this room on ${formatDateTime(session.endedAt)}`;
  return session.endRequestedAt !== null ? `${by} is closing this room` : null;
}
