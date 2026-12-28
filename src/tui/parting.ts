// The line the terminal shows after the human leaves the TUI. Pure: run.tsx prints it once Ink has let go of the
// terminal. It says only what the TUI observed (invariant 3): never that the service or an agent is running.

import type { RoomView } from './state.js';

/** What the TUI knew about the room at the moment the human left. */
export type RoomAtLeave = 'open' | 'closing' | 'closed' | 'unknown';

/** Unknown unless the TUI was connected and had been told the pairing session's state. */
export function roomAtLeave(view: Pick<RoomView, 'connection' | 'session'>): RoomAtLeave {
  if (view.connection.state !== 'connected' || view.session === undefined) return 'unknown';
  if (view.session.endedAt !== null) return 'closed';
  return view.session.endRequestedAt === null ? 'open' : 'closing';
}

export function partingLine(leaving: { demo: boolean; room: RoomAtLeave }): string {
  if (leaving.demo) return 'You left the demo. To open it again, run `roundtable tui --demo`.';
  switch (leaving.room) {
    case 'open':
      return 'You left the TUI. Leaving does not end the room. To come back, run `roundtable tui`. To close the room, run `roundtable end`.';
    case 'closing':
      return 'You left the TUI. The room was closing. To see it, run `roundtable tui`.';
    case 'closed':
      return 'You left the TUI. The room is closed. To reopen it, run `roundtable reopen`, or `roundtable tui` and then /reopen.';
    case 'unknown':
      return 'You left the TUI. To come back, run `roundtable tui`.';
  }
}
