// The one list of everything a requalify run created, and what became of it.
import type { LedgerRecord } from './types.js';

export interface CleanupOutcome {
  state: 'cleaned' | 'left' | 'unknown';
  detail: string | null;
}

export class LedgerEntry {
  private cleanup: (() => Promise<CleanupOutcome>) | null = null;

  constructor(readonly record: LedgerRecord) {}

  /** The thing exists and reported this id. */
  attach(id: string): void {
    if (id.trim() === '') throw new Error(`${this.record.kind} ${this.record.label}: an id can't be blank`);
    this.record.id = id;
    this.record.state = 'created';
  }

  setCleanup(cleanup: () => Promise<CleanupOutcome>): void {
    this.cleanup = cleanup;
  }

  /** `bounded` gives the cleanup's outcome, or null when it did not finish in time. */
  async clean(bounded: (work: Promise<CleanupOutcome>) => Promise<CleanupOutcome | null>): Promise<void> {
    if (this.record.state === 'cleaned') return;
    if (this.cleanup === null) {
      const created = this.record.state === 'created';
      this.record.state = created ? 'left' : 'unknown';
      this.record.detail = created ? 'no cleanup was registered for it' : 'its creation was never confirmed';
      return;
    }
    try {
      const outcome = await bounded(this.cleanup());
      if (outcome === null) {
        this.record.state = 'unknown';
        this.record.detail = 'cleanup did not finish in time';
      } else if (this.record.id === null && outcome.state === 'cleaned') {
        // Nothing reported an id, so a cleanup that found nothing to stop proves nothing.
        this.record.state = 'unknown';
        this.record.detail = 'its creation was never confirmed';
      } else {
        this.record.state = outcome.state;
        this.record.detail = outcome.detail;
      }
    } catch (error) {
      this.record.state = 'unknown';
      this.record.detail = `cleanup failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

export class CleanupLedger {
  private readonly entries: LedgerEntry[] = [];

  /** Register before starting the thing, so a start that fails partway is already listed. */
  register(kind: string, label: string): LedgerEntry {
    const entry = new LedgerEntry({ kind, label, id: null, state: 'pending', detail: null });
    this.entries.push(entry);
    return entry;
  }

  /** Newest first: fixtures stop before the service they talk to, and the service before its folder. */
  async cleanAll(bounded: (work: Promise<CleanupOutcome>) => Promise<CleanupOutcome | null>): Promise<void> {
    // Work that outlived its check can still register something while cleanup runs, so look again until nothing is new.
    const seen = new Set<LedgerEntry>();
    for (;;) {
      const entry = this.entries.findLast((e) => !seen.has(e));
      if (entry === undefined) return;
      seen.add(entry);
      await entry.clean(bounded);
    }
  }

  records(): LedgerRecord[] {
    return this.entries.map((entry) => ({ ...entry.record }));
  }
}
