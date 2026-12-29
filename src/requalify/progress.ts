// Lines that show a run is still working. The runner says what starts and finishes; whoever owns the timer calls `tick`
// between those, so a slow stage looks different from a hung one.

import { safeText } from './diagnostics.js';

export type Progress =
  /** `limitMs` null: nothing limits this stage as a whole. */
  | { kind: 'started'; what: string; limitMs: number | null }
  | { kind: 'finished'; what: string; result: string }
  | { kind: 'note'; text: string };

export interface ProgressPrinter {
  event(event: Progress): void;
  /** Prints what the run is waiting on, for how long, and its limit. Prints nothing between stages. */
  tick(): void;
}

/** A suite is an untyped file, so its names are data: no token shapes, and nothing that starts a new line or moves the cursor. */
const plain = (text: string): string => safeText(text).replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
const seconds = (ms: number): string => `${Math.round(ms / 1000)} s`;

export function progressPrinter(print: (line: string) => void, now: () => number): ProgressPrinter {
  const begun = now();
  let current: { what: string; since: number; limitMs: number | null } | null = null;
  const line = (text: string): void => {
    const elapsed = Math.floor((now() - begun) / 1000);
    print(`[${Math.floor(elapsed / 60)}:${String(elapsed % 60).padStart(2, '0')}] ${plain(text)}`);
  };
  return {
    event(event) {
      if (event.kind === 'note') { line(event.text); return; }
      if (event.kind === 'started') {
        current = { what: event.what, since: now(), limitMs: event.limitMs };
        line(`${event.what}: started${event.limitMs === null ? '' : ` (limit ${seconds(event.limitMs)})`}`);
        return;
      }
      const took = current?.what === event.what ? ` after ${seconds(now() - current.since)}` : '';
      current = null;
      line(`${event.what}: ${event.result}${took}`);
    },
    tick() {
      if (current === null) return;
      line(`${current.what}: still running, ${seconds(now() - current.since)}${current.limitMs === null ? '' : ` of ${seconds(current.limitMs)}`}`);
    },
  };
}
