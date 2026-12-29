// What a Claude Code transcript shows about the turn that handled a room message (observed on 2.1.358).
//
// A message that arrives while the session is idle opens a turn: a `user` record with `turnPromptId`. One that arrives
// while a turn runs is attached to that turn as a `queued_command` attachment, and no later turn is opened for it.
// Tool results can quote message ids too (a `roundtable_read` answer), so only those two record kinds count, and only
// when the room's header for that message starts a line of the text Claude handed to the session.

export interface ClaudeTurn {
  turnId: string;
  /** null: this is the session's first turn. */
  previousTurnId: string | null;
  /** When the model began answering: the first assistant record of the turn. */
  startedAt: number;
  /** null while the turn is running. Claude writes a `turn_duration` record when a turn is over. */
  endedAt: number | null;
  /** The message did not open this turn: it was attached to it while it ran. */
  attached: boolean;
  /** When the session got the message: its prompt record, or its attachment. */
  receivedAt: number;
  /** The text Claude handed to the session for this message. */
  prompt: string;
}

interface Open { id: string; startedAt: number | null; lastAnswerAt: number | null; over: boolean }
interface Found { index: number; attached: boolean; receivedAt: number; prompt: string }

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
  } catch {
    return null; // a line still being written
  }
}

const time = (value: unknown): number => (typeof value === 'string' ? Date.parse(value) : Number.NaN);
/** The room's first-line header for this message. A quoted id elsewhere in a body is not a delivery. */
const delivers = (text: string, messageId: string): boolean => text.split('\n').some((line) => line.startsWith('[roundtable ') && line.split(' ')[2] === `#${messageId}`);

/** The turn that handled `messageId`, or null when this transcript shows none (yet, or because it went elsewhere). */
export function claudeTurn(transcript: string, messageId: string): ClaudeTurn | null {
  const turns: Open[] = [];
  let found: Found | null = null;
  for (const line of transcript.split('\n')) {
    if (line === '') continue;
    const record = parse(line);
    if (record === null) continue;
    const at = time(record.timestamp);
    const current = turns.at(-1);
    if (record.type === 'user' && typeof record.turnPromptId === 'string') {
      turns.push({ id: record.turnPromptId, startedAt: null, lastAnswerAt: null, over: false });
      const prompt = (record.message as { content?: unknown } | undefined)?.content;
      if (found === null && typeof prompt === 'string' && Number.isFinite(at) && delivers(prompt, messageId))
        found = { index: turns.length - 1, attached: false, receivedAt: at, prompt };
    } else if (record.type === 'assistant' && current && Number.isFinite(at)) {
      current.startedAt ??= at;
      current.lastAnswerAt = at;
    } else if (record.type === 'system' && record.subtype === 'turn_duration' && current) {
      current.over = true;
    } else if (record.type === 'attachment' && current && !current.over && found === null) {
      // Not attached to a turn that is over: such a record proves no handling, so the message stays unfound.
      const attachment = record.attachment as { type?: unknown; prompt?: unknown; timestamp?: unknown } | undefined;
      const receivedAt = Number.isFinite(time(attachment?.timestamp)) ? time(attachment?.timestamp) : at;
      if (attachment?.type === 'queued_command' && typeof attachment.prompt === 'string' && Number.isFinite(receivedAt) && delivers(attachment.prompt, messageId))
        found = { index: turns.length - 1, attached: true, receivedAt, prompt: attachment.prompt };
    }
  }
  if (found === null) return null;
  const turn = turns[found.index]!;
  if (turn.startedAt === null) return null; // the prompt is in, and the model has not begun
  return {
    turnId: turn.id,
    previousTurnId: turns[found.index - 1]?.id ?? null,
    startedAt: turn.startedAt,
    endedAt: turn.over ? turn.lastAnswerAt : null,
    attached: found.attached,
    receivedAt: found.receivedAt,
    prompt: found.prompt,
  };
}

export interface ClaudeBuild { model: string; version: string }

/**
 * Every distinct model and Claude Code version the session's answers name, in the order first seen. Empty until it
 * has answered. Claude's own notices (`<synthetic>`) are not model answers and are left out.
 */
export function claudeBuilds(transcript: string): ClaudeBuild[] {
  const builds: ClaudeBuild[] = [];
  for (const line of transcript.split('\n')) {
    if (!line.includes('"assistant"')) continue;
    const record = parse(line);
    const model = (record?.message as { model?: unknown } | undefined)?.model;
    if (record?.type !== 'assistant' || typeof model !== 'string' || model === '' || model === '<synthetic>') continue;
    const version = typeof record.version === 'string' ? record.version : '';
    if (!builds.some((b) => b.model === model && b.version === version)) builds.push({ model, version });
  }
  return builds;
}
