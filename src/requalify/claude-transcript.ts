// What a Claude Code transcript shows about the turn that handled a room message (observed on 2.1.358).
//
// A message that arrives while the session is idle opens a turn: a `user` record with `turnPromptId`. One that arrives
// while a turn runs is attached to that turn as a `queued_command` attachment, and no later turn is opened for it.
// Tool results can quote message ids too (a `roundtable_read` answer), so only those two record kinds count.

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
}

interface Open { id: string; startedAt: number | null; lastAnswerAt: number | null; over: boolean }

function parse(line: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : null;
  } catch {
    return null; // a line still being written
  }
}

/** The turn that handled `messageId`, or null when this transcript shows none (yet, or because it went elsewhere). */
export function claudeTurn(transcript: string, messageId: string): ClaudeTurn | null {
  const turns: Open[] = [];
  let found: { index: number; attached: boolean } | null = null;
  for (const line of transcript.split('\n')) {
    if (line === '') continue;
    const record = parse(line);
    if (record === null) continue;
    const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
    const current = turns.at(-1);
    if (record.type === 'user' && typeof record.turnPromptId === 'string') {
      turns.push({ id: record.turnPromptId, startedAt: null, lastAnswerAt: null, over: false });
      if (found === null && line.includes(messageId)) found = { index: turns.length - 1, attached: false };
    } else if (record.type === 'assistant' && current && Number.isFinite(at)) {
      current.startedAt ??= at;
      current.lastAnswerAt = at;
    } else if (record.type === 'system' && record.subtype === 'turn_duration' && current) {
      current.over = true;
    } else if (record.type === 'attachment' && current && found === null && line.includes(messageId)
      && (record.attachment as { type?: unknown } | undefined)?.type === 'queued_command') {
      found = { index: turns.length - 1, attached: true };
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
  };
}

/** The model the session's answers name, or null when it has not answered yet. The first one is enough: a fixture never switches. */
export function claudeModel(transcript: string): string | null {
  for (const line of transcript.split('\n')) {
    if (!line.includes('"assistant"')) continue;
    const model = (parse(line)?.message as { model?: unknown } | undefined)?.model;
    if (typeof model === 'string' && model !== '') return model;
  }
  return null;
}
