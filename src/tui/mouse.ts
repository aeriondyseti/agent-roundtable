// Mouse reports (012.01): the modes that turn them on, and taking them out of the key input. Asked for, the terminal
// sends each press, drag, release and wheel step as ESC[<button;column;rowM (m for a release) among the typed keys.

/** Report presses, releases, the wheel and movement with a button down (1002), in the SGR form (1006). */
export const MOUSE_ON = '\u001B[?1002h\u001B[?1006h';
export const MOUSE_OFF = '\u001B[?1006l\u001B[?1002l';

/** `row` and `col` are cells of the terminal window, from 0. */
export type MouseEvent =
  | { kind: 'press' | 'drag' | 'release'; button: 'left' | 'other'; row: number; col: number }
  /** One step of the wheel: 1 is up (towards older messages), -1 down. */
  | { kind: 'wheel'; direction: 1 | -1 };

const REPORT = /^\u001B\[<(\d+);(\d+);(\d+)([Mm])/;
const REPORT_START = /^\u001B\[(<[\d;]*)?$/;

/** The event of one report. Null for what the TUI has no use for: sideways wheels and extra buttons. */
function decode(code: number, col: number, row: number, final: string): MouseEvent | null {
  // The bits: 0-1 the button, 2-4 Shift, Alt and Ctrl, 5 movement, 6 the wheel, 7 extra buttons.
  const button = code & 3;
  if (code & 128) return null;
  if (code & 64) return button > 1 ? null : { kind: 'wheel', direction: button === 0 ? 1 : -1 };
  const kind = final === 'm' ? 'release' : code & 32 ? 'drag' : 'press';
  return { kind, button: button === 0 ? 'left' : 'other', row: row - 1, col: col - 1 };
}

/** What one input event holds: a mouse event, and what was typed. `typed` is null when nothing in it is for a key handler. */
export interface InputParts {
  mouse: MouseEvent | null;
  typed: string | null;
}

/**
 * Reads input events one after another and takes the mouse reports out. Ink joins a report that comes in pieces, but
 * gives up after 20 ms and passes on what it has, so this holds a started report until the rest comes.
 */
export function mouseReader(): (raw: string) => InputParts {
  let held = '';
  return (raw) => {
    const afterEscape = held === '\u001B';
    // Esc pressed right before a report: Ink reads the two as one sequence.
    const escape = raw.startsWith('\u001B\u001B[<') ? '\u001B' : '';
    const joined = escape ? raw.slice(1) : held + raw;
    held = '';
    const report = REPORT.exec(joined);
    if (report) {
      return { mouse: decode(Number(report[1]), Number(report[2]), Number(report[3]), report[4]!), typed: escape + joined.slice(report[0].length) || null };
    }
    // After a real Esc key only a report's first digits count as one, so a "[" typed next is still a "[".
    if (afterEscape ? /^\u001B\[<\d[\d;]*$/.test(joined) : REPORT_START.test(joined)) {
      held = joined;
      return { mouse: null, typed: escape || null };
    }
    if (raw === '\u001B') held = raw; // the Esc key, or the first byte of a report: it acts as Esc either way
    return { mouse: null, typed: raw };
  };
}
