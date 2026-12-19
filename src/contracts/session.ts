// ADR-0024: a room's work is divided into pairing sessions, from opening to end. Never a harness's native session, whose
// id is always called `sessionId`.
import type { DeliveryState } from './domain.js';

export interface PairingSession {
  /** Counts up from 1; how people refer to a session. */
  seq: number;
  id: string;
  startedAt: string;
  /** When the human decided to end it; null if they haven't. From then on the room accepts nothing, also if finishing the end takes a while. */
  endRequestedAt: string | null;
  /** null while it is open. The room is closed when its latest session has ended. */
  endedAt: string | null;
  endedBy: 'human' | null;
}

/** One row of the room's history. */
export interface SessionSummary extends PairingSession {
  messages: number;
}

export interface EndRoomOutcome {
  session: PairingSession;
  /** The agents that were in the room. */
  removed: string[];
  /** Undelivered messages that were cancelled, counted per recipient, without the farewell notice. */
  cancelled: number;
  /** Messages that waited for another try after one with an unknown outcome: they may have arrived, so they count apart. */
  uncertain: number;
  /**
   * What was seen of each agent's farewell notice. `withdrawn`: it wasn't sent, because the agent couldn't be
   * reached in time, for example because it was offline, compacting or still busy with an earlier delivery.
   */
  farewells: { name: string; state: DeliveryState }[];
}
