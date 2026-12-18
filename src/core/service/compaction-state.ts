// 013.01: who is compacting now. The room learns it only from the harness's own hooks (`roundtable compaction-hook`):
// a session that has never reported is unknown, never "not compacting" (invariant 3). A compaction always ends: by the
// harness's report, by the record in its transcript, or by the time limit, and the state keeps which.
import type { CompactingState, CompactionEnd } from '../../contracts/domain.js';

/** The state of each native binding that has reported, the latest report last. */
export type CompactingByScope = Record<string, CompactingState>;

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
    return this.states[scope];
  }

  started(scope: string): void {
    this.put(scope, { ...this.states[scope], since: this.deps.now().toISOString() });
  }

  ended(scope: string): void {
    // The transcript's record or the time limit got there first: it ended once.
    if (this.states[scope]?.since === null) return;
    this.settle(scope, { at: this.deps.now().toISOString(), by: 'report' });
  }

  /** The transcript records a compaction when it finishes: one recorded after this one started is its end. */
  recorded(scope: string, at: string): void {
    const since = this.states[scope]?.since;
    if (since && Date.parse(at) >= Date.parse(since)) this.settle(scope, { at, by: 'transcript' });
  }

  /** Settle what has passed the time limit. Returns the bindings it settled. */
  expire(): string[] {
    const now = this.deps.now();
    const over = Object.entries(this.states).flatMap(([scope, s]) => (s.since && Date.parse(s.since) + this.deps.limitMs <= now.getTime() ? [scope] : []));
    for (const scope of over) this.settle(scope, { at: now.toISOString(), by: 'time_limit' });
    return over;
  }

  /** When the next compaction in progress reaches the time limit; null when none is in progress. */
  nextLimit(): Date | null {
    const starts = Object.values(this.states).flatMap((s) => (s.since ? [Date.parse(s.since)] : []));
    return starts.length ? new Date(Math.min(...starts) + this.deps.limitMs) : null;
  }

  private settle(scope: string, ended: CompactionEnd): void {
    this.put(scope, { since: null, ended });
  }

  private put(scope: string, state: CompactingState): void {
    const others = Object.entries(this.states).filter(([s]) => s !== scope);
    const next = Object.fromEntries([...others, [scope, state]].slice(-KEEP));
    this.deps.save(next);
    this.states = next;
  }
}
