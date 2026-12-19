// 011.02, 011.03: how the end of a room is described. The service, the CLI, MCP and the TUI share it.
import { RoomError, toErrorInfo } from '../contracts/errors.js';
import type { AgentSettled, EndCheck, EndRoomOutcome, SettledState, PairingSession, SessionSummary } from '../contracts/session.js';

/** Local date and time, to the minute: 2026-12-18 17:20. */
export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  const two = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

/** null while the room is open. `by` is the human's display name. */
export function closedText(session: PairingSession, by: string): string | null {
  if (session.endedAt !== null) return `${by} closed this room on ${formatDateTime(session.endedAt)}`;
  return session.endRequestedAt !== null ? `${by} is closing this room` : null;
}

/**
 * Why a message can't be found by its id or number once the room is closed: it belongs to an ended session. Whoever asked
 * may be about to reply to it, so this says what a refused send says. null while the room is open, or still closing.
 */
export function closedReadError(session: PairingSession | undefined, by: string): RoomError | null {
  if (session === undefined || session.endedAt === null) return null;
  return new RoomError('room_closed', `${closedText(session, by)}. It takes no messages and no joins.`,
    `Retrying or polling doesn't help. Only the human can reopen it, with /reopen in the TUI or \`roundtable reopen\`; an agent continues in its own harness until it is asked to join again. To read a message of an ended session, use the CLI: roundtable read <id> --session <n> (the last one is ${session.seq}).`);
}

/** Why the room can't be ended yet: it names each agent that holds the end. null when none does. */
export function notSettledError(agents: readonly AgentSettled[]): RoomError | null {
  const doing = agents.flatMap(({ name, state }) => {
    switch (state) {
      case 'settled':
      case 'unknown':
        return [];
      case 'busy':
        return [`${name} is working`];
      case 'waiting_permission':
        return [`${name} is waiting for an approval`];
      case 'compacting':
        return [`${name} is compacting its context`];
    }
  });
  if (doing.length === 0) return null;
  const any = (state: SettledState) => agents.some((a) => a.state === state);
  const advice = [
    ...(any('busy') ? ['/pause asks every agent to stop (already paused: `roundtable pause --resend-stop`).'] : []),
    ...(any('waiting_permission') ? ["Answer the approval in that agent's own session."] : []),
    ...(any('compacting') ? ['A compaction ends by itself.'] : []),
    '/kick removes an agent that never settles.',
  ];
  return new RoomError('agents_not_settled', `The room can't be ended yet: ${doing.join('; ')}.`, advice.join(' '));
}

/** What an end would do now, on one line. */
export function endPreviewText({ agents, undelivered }: EndCheck): string {
  // The count comes first: a narrow terminal may cut the names.
  const who = agents.length === 0 ? 'no agent is in it' : `removes ${count(agents.length, 'agent')}: ${agents.map((a) => a.name).join(', ')}`;
  const unknown = agents.filter((a) => a.state === 'unknown').map((a) => a.name);
  return `Cancels ${count(undelivered, 'undelivered message')}; ${who}.${unknown.length ? ` Can't tell whether these are working: ${unknown.join(', ')}.` : ''}`;
}

/**
 * An end is saved before the service waits for anything, and then goes on without whoever asked. So a lost or late answer
 * says nothing about the room, unlike a refusal by the service. `again`: how to ask once more.
 */
export function endError(error: unknown, again: string): RoomError {
  if (!(error instanceof RoomError)) return new RoomError('internal', toErrorInfo(error).message);
  if (error.code !== 'service_unavailable' || /^(The room is closing|not connected)/i.test(error.message)) return error;
  return new RoomError('service_unavailable', `Whether the room has ended isn't known: no answer came from the service.`, `The end may still be going on. ${again} shows where it stands.`);
}

/** What an end did. The first line stands alone. */
export function endedText(outcome: EndRoomOutcome, by: string): string {
  const { session, removed, cancelled, uncertain } = outcome;
  const lines = [`${closedText(session, by)}. ${removed.length ? `Removed ${removed.join(', ')}` : 'No agent was in it'}; ${count(cancelled, 'undelivered message')} cancelled.`];
  if (uncertain) lines.push(`${count(uncertain, 'message')} waiting for another try may have arrived the first time.`);
  const said = (wanted: (state: string) => boolean) => outcome.farewells.filter((f) => wanted(f.state)).map((f) => f.name).join(', ');
  const unknown = said((s) => s === 'uncertain');
  const missed = said((s) => s !== 'uncertain' && s !== 'submitted' && s !== 'replied');
  if (missed) lines.push(`Not told, because they couldn't be reached in time: ${missed}.`);
  if (unknown) lines.push(`Unknown whether they were told: ${unknown}.`);
  return lines.join('\n');
}

export function sessionsText(sessions: readonly SessionSummary[]): string {
  return sessions
    .map((s) => `${s.seq}  ${formatDateTime(s.startedAt)} to ${s.endedAt === null ? (s.endRequestedAt === null ? 'now (open)' : 'now (closing)') : formatDateTime(s.endedAt)}  ${count(s.messages, 'message')}`)
    .join('\n');
}
