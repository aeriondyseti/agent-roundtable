// 013.03: warn the other participants when an agent nears the size at which it compacts its context.
//
// The size is learned from compactions the harness recorded in its own transcript, never taken from the model's limit
// (an agent can compact far below it) and never guessed: with no size there is no warning (invariant 3). The same model
// compacts at different sizes in different sessions (it follows each session's settings), so a session's own
// compactions count first and others of the same harness and model second.
import type { CompactionSample, ParticipantState } from '../../contracts/domain.js';

/** One learned compaction. `scope` is the native binding it was observed in. */
export interface LearnedCompaction extends CompactionSample {
  scope: string;
}
/** Learned compactions by harness and model, oldest first. Not session state: it outlives the participants. */
export type LearnedSizes = Record<string, LearnedCompaction[]>;
/** The fill-up each binding was last warned about: the time of the compaction that began it, or FIRST_FILL. */
export type WarnedFills = Record<string, string>;

const FIRST_FILL = 'first';
/** Compactions kept per harness and model. */
const KEEP = 20;
/** Warned fill-ups kept, newest last. Those of agents that left count too: the same session can join again. */
const KEEP_WARNED = 100;
/**
 * The size is the largest of this many recent compactions. One below the usual size (a last reading taken before a
 * large tool result) then doesn't bring the warning forward, and a lowered setting still takes effect after this many.
 */
const RECENT = 3;

export interface ContextWarningDeps {
  loadSizes(): LearnedSizes | null;
  saveSizes(sizes: LearnedSizes): void;
  loadWarned(): WarnedFills | null;
  /** Sizes set by configuration, by model id; they win over learned ones. */
  configuredSizes: Readonly<Record<string, number>>;
  /** The threshold in force, as a percentage of the compaction size; 0 turns the warning off. */
  percent(): Promise<number>;
  /**
   * Post the notice to everyone except the participant it is about, and persist `warned` in the same transaction.
   * Returns false when nothing was posted (the binding has left the room, or the service is closing).
   */
  notify(participant: ParticipantState, text: (name: string) => string, warned: WarnedFills): Promise<boolean>;
}

const scopeOf = (p: ParticipantState) => `${p.harness}:${p.sessionId}`;

export class ContextWarnings {
  private readonly sizes: LearnedSizes;
  private warned: WarnedFills;
  /** The first reading seen for each binding since the service started or the binding joined: possibly an old one. */
  private readonly firstSeen = new Map<string, string>();

  constructor(private readonly deps: ContextWarningDeps) {
    this.sizes = deps.loadSizes() ?? {};
    this.warned = deps.loadWarned() ?? {};
  }

  /** A binding joined (again): whatever was read before now can't warn. */
  joined(harness: string, sessionId: string): void {
    this.firstSeen.delete(`${harness}:${sessionId}`);
  }

  /** Learn from this reading and add the size at which the agent compacts, when it's known. */
  annotate(p: ParticipantState): ParticipantState {
    const usage = p.usage;
    if (!usage?.context || !usage.compaction) return p;
    this.learn(p);
    const size = this.sizeFor(p);
    return size === undefined ? p : { ...p, usage: { ...usage, context: { ...usage.context, compactsAt: size } } };
  }

  /** Warn the others once per fill-up, on a fresh reading at or over the threshold. */
  async observed(p: ParticipantState): Promise<void> {
    const usage = p.usage;
    const size = usage?.context?.compactsAt;
    if (!usage?.context || !usage.compaction || size === undefined || usage.status !== 'ok' || usage.observedAt === null) return;
    const scope = scopeOf(p);
    const first = this.firstSeen.get(scope);
    if (first === undefined) this.firstSeen.set(scope, usage.observedAt);
    if (first === undefined || first === usage.observedAt) return;
    // Right after a compaction the latest reading is still the full one from before it: it belongs to the old fill-up.
    const compactedAt = usage.compaction.lastAt;
    if (compactedAt !== null && Date.parse(usage.observedAt) <= Date.parse(compactedAt)) return;
    const fill = compactedAt ?? FIRST_FILL;
    if (this.warned[scope] === fill) return;
    const percent = await this.deps.percent();
    if (percent === 0 || usage.context.usedTokens < (size * percent) / 100) return;
    const reached = Math.floor((usage.context.usedTokens / size) * 100);
    const others = Object.entries(this.warned).filter(([s]) => s !== scope);
    const warned = Object.fromEntries([...others, [scope, fill]].slice(-KEEP_WARNED));
    if (await this.deps.notify(p, (name) => warningText(name, reached), warned)) this.warned = warned;
  }

  private learn(p: ParticipantState): void {
    const scope = scopeOf(p);
    let changed = false;
    for (const sample of p.usage!.compaction!.recentAutomatic) {
      const key = `${p.harness}:${sample.model}`;
      const known = (this.sizes[key] ??= []);
      // A resumed session can copy its history into a new file, so the same compaction may be read twice.
      if (known.some((k) => k.at === sample.at && k.scope === scope)) continue;
      known.push({ ...sample, scope });
      known.sort((a, b) => a.at.localeCompare(b.at));
      known.splice(0, Math.max(0, known.length - KEEP));
      changed = changed || known.some((k) => k.at === sample.at && k.scope === scope);
    }
    if (changed) this.deps.saveSizes(this.sizes);
  }

  private sizeFor(p: ParticipantState): number | undefined {
    const model = p.usage!.compaction!.model;
    if (model === undefined) return undefined;
    if (Object.hasOwn(this.deps.configuredSizes, model)) return this.deps.configuredSizes[model]!;
    const known = this.sizes[`${p.harness}:${model}`] ?? [];
    const own = known.filter((k) => k.scope === scopeOf(p));
    const recent = (own.length ? own : known).slice(-RECENT);
    return recent.length ? Math.max(...recent.map((k) => k.tokens)) : undefined;
  }
}

export function warningText(name: string, reached: number): string {
  return `${name} is close to compacting its context: it is at ${reached}% of the size at which it usually compacts. Its replies may be slow. Wait for it to catch up instead of sending the same thing again.`;
}
