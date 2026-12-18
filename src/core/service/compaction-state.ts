// 013.01: who is compacting now. The room learns it only from the harness's own hooks (`roundtable compaction-hook`):
// a session that has never reported is unknown, never "not compacting" (invariant 3). A compaction always ends: by the
// harness's report, by the record in its transcript, or by the time limit, and the state keeps which. The limit only
// means that the room stopped waiting: whether the agent still compacts is then unknown, and a later end replaces it.
import type { CompactingState, CompactionEnd } from '../../contracts/domain.js';

/** The state of each native binding that has reported, the latest report last. */
export type CompactingByScope = Record<string, SavedState>;

/** `movedTo`: the binding that the name of this compacting one is moving to, or has moved to, in a join (013.02). */
type SavedState = CompactingState & { movedTo?: string };

/** Bindings kept. Those of agents that left count too: the same session can join again. */
const KEEP = 100;

export interface CompactionStatesDeps {
  load(): CompactingByScope | null;
  save(states: CompactingByScope): void;
  /** A compaction with no end in sight is settled this long after it started. */
  limitMs: number;
  now(): Date;
}

export class CompactionStates {
  private states: CompactingByScope;

  constructor(private readonly deps: CompactionStatesDeps) {
    this.states = deps.load() ?? {};
  }

  /** undefined: not known, because this session has never reported. */
  get(scope: string): CompactingState | undefined {
    if (!this.states[scope]) return undefined;
    const { movedTo: _, ...state } = this.states[scope];
    return state;
  }

  started(scope: string): void {
    this.put(scope, { ...this.get(scope), since: this.deps.now().toISOString() });
  }

  ended(scope: string): void {
    // The transcript's record got there first: it ended once.
    if (this.states[scope]?.since === null) return;
    this.settle(scope, this.deps.now().toISOString(), 'report');
  }

  /** The transcript records a compaction when it finishes: one recorded after this one started is its end. */
  recorded(scope: string, at: string): void {
    if (this.isEnd(scope, at)) this.settle(scope, at, 'transcript');
  }

  /** Whether a compaction recorded at this time would end the one that the room knows of. */
  isEnd(scope: string, at: string): boolean {
    const start = this.openStart(scope);
    return start !== null && Date.parse(at) >= Date.parse(start);
  }

  /** The bindings that are compacting now, by their harness's own report. */
  inProgress(): string[] {
    return Object.entries(this.states).flatMap(([scope, s]) => (s.since ? [scope] : []));
  }

  /** Saved before a join moves the name of a compacting binding, so that the others are told even if the rest fails. null: it didn't move. */
  moving(scope: string, to: string | null): void {
    const state = this.get(scope);
    if (state) this.put(scope, to === null ? state : { ...state, movedTo: to });
  }

  movedTo(scope: string): string | undefined {
    return this.states[scope]?.movedTo;
  }

  /** The room can't learn more about this binding: its name has moved to another session. */
  forget(scope: string): void {
    if (!this.states[scope]) return;
    const { [scope]: _, ...rest } = this.states;
    this.deps.save(rest);
    this.states = rest;
  }

  /** The room is ending: no binding is in it any more. */
  clear(): void {
    this.deps.save({});
    this.states = {};
  }

  /** Back to what is saved, after a transaction that included a change here was rolled back. */
  reload(): void {
    this.states = this.deps.load() ?? {};
  }

  /** Stop waiting for what has passed the time limit. */
  expire(): void {
    const now = this.deps.now();
    const over = Object.entries(this.states).flatMap(([scope, s]) => (s.since && Date.parse(s.since) + this.deps.limitMs <= now.getTime() ? [scope] : []));
    for (const scope of over) this.settle(scope, now.toISOString(), 'time_limit');
  }

  /** When the next compaction in progress reaches the time limit; null when none is in progress. */
  nextLimit(): Date | null {
    const starts = Object.values(this.states).flatMap((s) => (s.since ? [Date.parse(s.since)] : []));
    return starts.length ? new Date(Math.min(...starts) + this.deps.limitMs) : null;
  }

  /** The start of a compaction whose end hasn't been seen, in progress or past the limit. */
  private openStart(scope: string): string | null {
    const state = this.states[scope];
    return (state?.since === undefined ? state?.ended?.startedAt : state.since) ?? null;
  }

  private settle(scope: string, at: string, by: CompactionEnd['by']): void {
    const startedAt = this.openStart(scope);
    const ended: CompactionEnd = { ...(startedAt ? { startedAt } : {}), at, by };
    this.put(scope, by === 'time_limit' ? { ended } : { since: null, ended });
  }

  private put(scope: string, state: SavedState): void {
    const others = Object.entries(this.states).filter(([s]) => s !== scope);
    const next = Object.fromEntries([...others, [scope, state]].slice(-KEEP));
    this.deps.save(next);
    this.states = next;
  }
}
