/** Parse only the owned fixture's rollout in memory. Native events, not model text, establish the turn. */
export interface CodexTurn {
  turnId: string;
  previousTurnId: string | null;
  startedAt: number;
  endedAt: number | null;
  model: string | null;
  messages: Map<string, string>;
}

export function fixtureTurns(text: string, thread: string, room: string, name: string): CodexTurn[] {
  const turns: CodexTurn[] = [];
  const sources = new Map<string, Set<string>>();
  let owned = false;
  const lines = text.split('\n');
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue;
    let row;
    try { row = JSON.parse(line); } catch {
      if (i === lines.length - 1) break; // A concurrent append may not have written the final newline yet.
      throw new Error('Malformed Codex fixture record');
    }
    const data = row?.payload;
    const input = row?.type === 'response_item' && data?.type === 'message' && data.role === 'user';
    const p = input ? {type:'user_message', message:data.content?.[0]?.text} : data;
    if (row?.type === 'session_meta') {
      if (p?.id !== thread) throw new Error('Wrong Codex fixture transcript');
      owned = true;
    }
    if (!owned || !p) continue;
    if (p.type === 'SubAgentActivity' || p.item?.type === 'SubAgentActivity' ||
        /^collab_agent_spawn/.test(p.type) || (p.type === 'function_call' && /(?:^|[.])spawn_agent$/.test(p.name)))
      throw new Error('Unexpected subagent activity in fixture');
    const at = Date.parse(row.timestamp);
    const current = turns.at(-1);
    if (row.type === 'turn_context' && typeof p.model === 'string') {
      if (p.model !== 'gpt-6-luna') throw new Error('Unexpected Codex turn model');
      if (current && (!p.turn_id || p.turn_id === current.turnId)) current.model = p.model;
    }
    if (row.type !== 'event_msg' && !input) continue;
    if (p.type === 'task_started') {
      if (!Number.isFinite(at) || typeof p.turn_id !== 'string' || !p.turn_id) throw new Error('Unknown Codex turn start');
      turns.push({turnId:p.turn_id, previousTurnId:current?.turnId ?? null, startedAt:at, endedAt:null, model:null, messages:new Map()});
    } else if (current && current.endedAt === null) {
      if (p.type === 'turn_aborted') throw new Error('Fixture turn aborted');
      if (p.type === 'task_complete') {
        if (!Number.isFinite(at) || (p.turn_id && p.turn_id !== current.turnId)) throw new Error('Unknown Codex turn end');
        current.endedAt = at;
      }
      if (p.type === 'user_message' && typeof p.message === 'string') {
        const header = /^\[roundtable ([0-9a-f]+) #(\S+) [^\n]* delivery_to=(\S+) addressing=(?:direct|broadcast)(?: reply_to=[^\]\n]+)?\]\r?\n/.exec(p.message);
        if (!header) continue;
        if (header[1] !== room || header[3] !== name) throw new Error('Wrong Codex delivery route');
        const id = header[2]!;
        // Codex can record one user input as both a response item and an event.
        // Only coalesce identical text from the other source within the same turn.
        const seen = sources.get(id);
        if (seen && (seen.has(row.type) || current.messages.get(id) !== p.message)) throw new Error('Duplicate native envelope');
        sources.set(id, (seen ?? new Set<string>()).add(row.type));
        current.messages.set(id, p.message);
      }
    }
  }
  if (!owned) throw new Error('Missing Codex session metadata');
  return turns;
}
