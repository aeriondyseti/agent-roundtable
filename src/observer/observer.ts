// Read-only usage observer (task 2.5). Never writes harness files (invariant 8); never reports usage it
// didn't observe (invariant 3): missing sources are `unavailable`, old readings are `stale`.
import { claudeTranscriptPaths, codexRolloutPath } from './locate.js';
import { unhandledHarness, type Harness, type TargetSnapshot, type UsageSnapshot } from '../contracts/domain.js';
import { readNew, type TailCursor } from './jsonl-tail.js';
import { parseClaudeRecord, parseCodexRecord, type TokenCounters } from './parsers.js';

export interface UsageObserverOptions {
  /** `<claudeConfigDir>/projects` — one sub-directory per working directory, holding `<sessionId>.jsonl`. */
  claudeProjectsDir: string;
  /** `<codexHome>/sessions` — `YYYY/MM/DD/rollout-*-<threadId>.jsonl`. */
  codexSessionsDir: string;
  staleMs: number;
  /** Known context-window sizes by model id, used when a transcript doesn't record the limit. */
  contextLimits?: Readonly<Record<string, number>>;
  now?: () => number;
}

/** Serializable per-file state, persisted by the service (usage_cursors) so a restart doesn't re-read everything. */
export interface UsageCursor {
  harness: Harness;
  sessionId: string;
  path: string;
  offset: number;
  counters: TokenCounters;
  context: ContextReading | null;
  lastAt: string | null;
  /** Claude: last message id counted (streamed records repeat it on consecutive lines). */
  lastMessageId: string | null;
}

interface ContextReading {
  tokens: number;
  limit: number | null;
  at: string | null;
}

interface FileState {
  cursor: TailCursor;
  counters: TokenCounters;
  context: ContextReading | null;
  lastAt: string | null;
  lastMessageId: string | null;
  seenIds: Set<string>;
  sawUsage: boolean;
}

const ZERO: TokenCounters = Object.freeze({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

/** Where each harness's usage comes from (exhaustive: a new harness must name its source). */
export const USAGE_SOURCE: Record<Harness, UsageSnapshot['source']> = {
  claude: 'claude-transcript',
  codex: 'codex-token-count',
  agy: 'agy-transcript',
};

export class UsageObserver {
  private readonly files = new Map<string, FileState>(); // key: `${harness}\0${sessionId}\0${path}`
  private readonly codexPathCache = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly options: UsageObserverOptions) {
    this.now = options.now ?? Date.now;
  }

  async snapshot(target: TargetSnapshot): Promise<UsageSnapshot> {
    const harness = target.harness;
    const source = USAGE_SOURCE[harness];
    let paths: string[];
    // Claude counters are per-response and summed across the session's files; Codex reports a running total.
    let combine: (withUsage: FileState[]) => TokenCounters;
    switch (harness) {
      case 'claude':
        paths = await this.claudePaths(target.sessionId);
        if (paths.length === 0) return unavailable(source, 'no Claude transcript found for this session');
        combine = (withUsage) => withUsage.reduce((acc, s) => addCounters(acc, s.counters), { ...ZERO });
        break;
      case 'codex':
        paths = await this.codexPaths(target.sessionId);
        if (paths.length === 0) return unavailable(source, 'no Codex rollout found for this thread');
        combine = (withUsage) => newestBy(withUsage, (s) => s.lastAt).counters;
        break;
      case 'agy':
        // agy records per-step token counts in its transcript; no reader for them yet (unknown is shown as unknown).
        return unavailable(source, 'agy usage is not read yet');
      default:
        return unhandledHarness(harness);
    }
    const states: FileState[] = [];
    for (const path of paths) states.push(await this.advance(target, path));
    const withUsage = states.filter((s) => s.sawUsage);
    if (withUsage.length === 0) return unavailable(source, 'no usage recorded yet');

    const cumulative = combine(withUsage);
    const latest = newestBy(withUsage, (s) => s.context?.at ?? s.lastAt);
    const lastAt = newestBy(withUsage, (s) => s.lastAt).lastAt;
    const stale = lastAt === null || this.now() - Date.parse(lastAt) > this.options.staleMs;
    return {
      source,
      status: stale ? 'stale' : 'ok',
      observedAt: lastAt,
      cumulative: { ...cumulative },
      context: latest.context
        ? {
            usedTokens: latest.context.tokens,
            limitTokens: latest.context.limit,
            percent: latest.context.limit ? Math.round((latest.context.tokens / latest.context.limit) * 1000) / 10 : null,
          }
        : null,
      ...(stale ? { reason: lastAt === null ? 'reading has no timestamp' : 'no new usage recently' } : {}),
    };
  }

  exportCursors(): UsageCursor[] {
    return [...this.files.entries()].map(([key, s]) => {
      const [harness, sessionId] = key.split('\0') as [Harness, string];
      return {
        harness,
        sessionId,
        path: s.cursor.path,
        offset: s.cursor.offset,
        counters: { ...s.counters },
        context: s.context ? { ...s.context } : null,
        lastAt: s.lastAt,
        lastMessageId: s.lastMessageId,
      };
    });
  }

  restoreCursors(cursors: readonly UsageCursor[]): void {
    for (const c of cursors) {
      this.files.set(fileKey(c.harness, c.sessionId, c.path), {
        cursor: { path: c.path, offset: c.offset },
        counters: { ...c.counters },
        context: c.context ? { ...c.context } : null,
        lastAt: c.lastAt,
        lastMessageId: c.lastMessageId,
        seenIds: new Set(c.lastMessageId ? [c.lastMessageId] : []),
        sawUsage: c.lastAt !== null || c.context !== null || c.counters.output > 0 || c.counters.input > 0,
      });
    }
  }

  private async advance(target: TargetSnapshot, path: string): Promise<FileState> {
    const key = fileKey(target.harness, target.sessionId, path);
    let state = this.files.get(key);
    if (!state) {
      state = freshState(path);
      this.files.set(key, state);
    }
    // Drain the file in bounded chunks.
    for (;;) {
      const before = state.cursor.offset;
      const read = await readNew(state.cursor);
      if (read.restarted) {
        const cursor: TailCursor = state.cursor;
        state = { ...freshState(path), cursor };
        this.files.set(key, state);
      }
      for (const record of read.records) {
        const harness = target.harness;
        switch (harness) {
          case 'claude':
            applyClaude(state, record, this.options.contextLimits ?? {});
            break;
          case 'codex':
            applyCodex(state, record);
            break;
          case 'agy':
            break; // not read yet: snapshot() returns before reading any agy file
          default:
            unhandledHarness(harness);
        }
      }
      if (!read.exists || state.cursor.offset === before) break;
    }
    return state;
  }

  private async claudePaths(sessionId: string): Promise<string[]> {
    return claudeTranscriptPaths(this.options.claudeProjectsDir, sessionId);
  }

  private async codexPaths(threadId: string): Promise<string[]> {
    const path = await codexRolloutPath(this.options.codexSessionsDir, threadId, this.codexPathCache);
    return path ? [path] : [];
  }
}

function applyClaude(state: FileState, record: unknown, limits: Readonly<Record<string, number>>): void {
  const parsed = parseClaudeRecord(record);
  if (!parsed) return;
  state.sawUsage = true;
  if (parsed.messageId !== state.lastMessageId && !state.seenIds.has(parsed.messageId)) {
    state.counters = addCounters(state.counters, parsed.sample.counters);
    state.seenIds.add(parsed.messageId);
  }
  state.lastMessageId = parsed.messageId;
  if (parsed.sample.contextTokens !== null) {
    const known = parsed.model !== null && Object.hasOwn(limits, parsed.model) ? limits[parsed.model]! : null;
    state.context = { tokens: parsed.sample.contextTokens, limit: parsed.sample.contextLimit ?? known, at: parsed.sample.at };
  }
  if (parsed.sample.at) state.lastAt = parsed.sample.at;
}

function applyCodex(state: FileState, record: unknown): void {
  const sample = parseCodexRecord(record);
  if (!sample) return;
  state.sawUsage = true;
  state.counters = { ...sample.counters }; // cumulative total: latest wins
  if (sample.contextTokens !== null) state.context = { tokens: sample.contextTokens, limit: sample.contextLimit, at: sample.at };
  if (sample.at) state.lastAt = sample.at;
}

function freshState(path: string): FileState {
  return { cursor: { path, offset: 0 }, counters: { ...ZERO }, context: null, lastAt: null, lastMessageId: null, seenIds: new Set(), sawUsage: false };
}

function unavailable(source: UsageSnapshot['source'], reason: string): UsageSnapshot {
  return { source, status: 'unavailable', observedAt: null, cumulative: null, context: null, reason };
}

function addCounters(a: TokenCounters, b: TokenCounters): TokenCounters {
  return { input: a.input + b.input, output: a.output + b.output, cacheRead: a.cacheRead + b.cacheRead, cacheWrite: a.cacheWrite + b.cacheWrite };
}

function newestBy<T>(items: T[], at: (item: T) => string | null): T {
  return items.reduce((best, item) => ((at(item) ?? '') > (at(best) ?? '') ? item : best));
}

function fileKey(harness: Harness, sessionId: string, path: string): string {
  return `${harness}\0${sessionId}\0${path}`;
}
