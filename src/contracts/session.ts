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

/**
 * What an agent was doing when an end was asked for (011.04). Only an agent that is seen doing something holds the end:
 * `settled` is idle, or not running at all; `unknown` means that the room couldn't tell.
 */
export type SettledState = 'settled' | 'busy' | 'waiting_permission' | 'compacting' | 'unknown';
export interface AgentSettled {
  name: string;
  state: SettledState;
}

/** What an end would do, checked at that moment. It changes nothing. */
export interface EndCheck {
  session: PairingSession;
  agents: AgentSettled[];
  /** Messages that an end would cancel, one per recipient. */
  undelivered: number;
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
