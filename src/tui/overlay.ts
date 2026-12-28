// What an overlay (/help, /who, /where, /detail, /activity, /settings) puts on screen (012.02): rows of the line model, so one
// selection highlights and copies in all of them, and a long one is paged.
import { lineText, type Line } from './format.js';

/** Lines with a key each, stable while lines are added around them: a highlight follows its keys. */
export interface Rows {
  lines: Line[];
  keys: string[];
}

/** Draws an overlay's rows, highlight included, with `foot` (a marker or hint, never part of a copy) under them. */
export type DrawOverlay = (id: string, rows: Rows, foot: readonly Line[]) => Line[];

/** Rows for lines with no identity of their own: a highlight stays on its text, and goes when that text does. */
export function rowsOf(lines: Line[]): Rows {
  const seen = new Map<string, number>();
  const keys = lines.map((line) => {
    const text = lineText(line);
    const n = seen.get(text) ?? 0;
    seen.set(text, n + 1);
    return `${n}/${text}`;
  });
  return { lines, keys };
}

export function sliceRows(rows: Rows, from: number, to: number): Rows {
  return { lines: rows.lines.slice(from, to), keys: rows.keys.slice(from, to) };
}

/** How many of `count` lines show at once in `height` rows: one row is the "more" marker's when they don't all fit. */
export function pageRoom(count: number, height: number): number {
  return count <= height ? height : Math.max(1, height - 1);
}

/** The page of `rows` that starts `offset` lines down, its "more" marker, and the largest offset there is. */
export function pageOf(rows: Rows, offset: number, height: number): { rows: Rows; foot: Line[]; max: number } {
  const count = rows.lines.length;
  const room = pageRoom(count, height);
  const max = Math.max(0, count - room);
  const first = Math.min(Math.max(0, offset), max);
  const below = Math.max(0, count - first - room);
  return {
    rows: sliceRows(rows, first, first + room),
    foot: below > 0 ? [[{ text: `↓ ${below} more line${below === 1 ? '' : 's'} · PgDn`, color: 'cyan' }]] : [],
    max,
  };
}
