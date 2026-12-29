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
    this.record.id = id;
    this.record.state = 'created';
  }

  setCleanup(cleanup: () => Promise<CleanupOutcome>): void {
    this.cleanup = cleanup;
  }

  async clean(): Promise<void> {
    if (this.record.state === 'cleaned') return;
    if (this.cleanup === null) {
      const created = this.record.state === 'created';
      this.record.state = created ? 'left' : 'unknown';
      this.record.detail = created ? 'no cleanup was registered for it' : 'its creation was never confirmed';
      return;
    }
    try {
      const outcome = await this.cleanup();
      this.record.state = outcome.state;
      this.record.detail = outcome.detail;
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
  async cleanAll(): Promise<void> {
    for (const entry of [...this.entries].reverse()) await entry.clean();
  }

  records(): LedgerRecord[] {
    return this.entries.map((entry) => ({ ...entry.record }));
  }
}
