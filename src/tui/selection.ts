// Highlighting and copying drawn lines (012.01). Works on the line model, not on the screen: a selection is a range of
// cells over a list of lines, and what it copies is the text those lines were cut from (Segment.source).
import { useRef, useState } from 'react';
import { cols, splitGraphemes, type Line, type SegmentSource } from './format.js';
import type { MouseEvent } from './mouse.js';

/** A cell of a list of lines. */
export interface Cell {
  row: number;
  col: number;
}

/** The cells from `from` to `to`, both included, in reading order. */
export interface CellRange {
  from: Cell;
  to: Cell;
}

interface Glyph {
  text: string;
  /** The segment it is in, and where in that segment's text. */
  seg: number;
  at: number;
  col: number;
  width: number;
}

function glyphsOf(line: Line): Glyph[] {
  const out: Glyph[] = [];
  let col = 0;
  line.forEach((segment, seg) => {
    let at = 0;
    for (const text of splitGraphemes(segment.text)) {
      const width = cols(text);
      out.push({ text, seg, at, col, width });
      at += text.length;
      col += width;
    }
  });
  return out;
}

/**
 * The whole characters of `line` with a cell in the columns from `from` up to `to`. In a line with a source, only the
 * source's characters can be selected: the indent and a code block's gutter aren't the message's.
 */
function selectedGlyphs(line: Line, from: number, to: number): Glyph[] {
  const source = line.findIndex((s) => s.source);
  return glyphsOf(line).filter((g) => (source < 0 || g.seg === source) && g.col < to && g.col + Math.max(1, g.width) > from);
}

type Columns = [from: number, to: number];

/** The columns of `row` inside `range` (`to` excluded), or null when the row is outside it. */
function columnsIn(range: CellRange, row: number): Columns | null {
  if (row < range.from.row || row > range.to.row) return null;
  return [row === range.from.row ? range.from.col : 0, row === range.to.row ? range.to.col + 1 : Infinity];
}

/** `line`, the `row`-th of its list, with its characters inside `range` in reverse video. */
export function highlighted(line: Line, row: number, range: CellRange): Line {
  return highlightedIn(line, columnsIn(range, row));
}

function highlightedIn(line: Line, columns: Columns | null): Line {
  if (!columns) return line;
  const chosen = selectedGlyphs(line, ...columns);
  const first = chosen[0];
  const last = chosen.at(-1);
  if (!first || !last) return line;
  return line.flatMap((segment, seg) => {
    if (seg < first.seg || seg > last.seg) return [segment];
    const from = seg === first.seg ? first.at : 0;
    const to = seg === last.seg ? last.at + last.text.length : segment.text.length;
    return [
      { ...segment, text: segment.text.slice(0, from) },
      { ...segment, text: segment.text.slice(from, to), inverse: !segment.inverse },
      { ...segment, text: segment.text.slice(to) },
    ].filter((s) => s.text !== '');
  });
}

/**
 * The text `range` copies: rows cut from one text give that part of it, with its own line breaks and spaces; other rows
 * give what is drawn. Empty when there is only blank space in it.
 */
export function selectedText(lines: readonly Line[], range: CellRange): string {
  type Part = { body: SegmentSource['body'] | null; start: number; end: number; text: string };
  const parts: Part[] = [];
  for (let row = range.from.row; row <= range.to.row; row++) {
    const line = lines[row] ?? [];
    const chosen = selectedGlyphs(line, ...columnsIn(range, row)!);
    const first = chosen[0];
    const last = chosen.at(-1);
    const source = first && line[first.seg]!.source;
    // A row of only wide spaces is drawn empty; the rows around it take in what it stands for.
    if (!first && line.some((s) => s.source)) continue;
    if (source) {
      const [start, end] = source.range(first.at, last!.at + last!.text.length);
      parts.push({ body: source.body, start, end, text: source.body.text.slice(start, end) });
    } else {
      parts.push({ body: null, start: 0, end: 0, text: chosen.map((g) => g.text).join('').trimEnd() });
    }
  }
  // A drag that starts or ends beside the text, or on a blank row, takes no line break from there.
  const blank = (p: Part) => p.text.trim() === '';
  const from = parts.findIndex((p) => !blank(p));
  const to = parts.findLastIndex((p) => !blank(p));
  const joined: Part[] = [];
  for (const part of from < 0 ? [] : parts.slice(from, to + 1)) {
    const prev = joined.at(-1);
    if (part.body && prev?.body === part.body) {
      prev.end = Math.max(prev.end, part.end);
      prev.text = part.body.text.slice(prev.start, prev.end);
    } else joined.push(part);
  }
  return joined.map((p) => p.text).join('\n');
}

/** A list of lines on screen: which of them show, and where. */
export interface Pane {
  /** Names the list and its wrapping; a highlight belongs to one id and goes when it changes. */
  id: string;
  lines: readonly Line[];
  /** One per line, stable while lines are added around it. */
  keys: readonly string[];
  /** The lines shown are `first` up to `end`; the first is drawn on the window's row `top`. */
  first: number;
  end: number;
  top: number;
  /** The window's column of a line's first cell. */
  left: number;
  /** Drawn under the lines, and never part of a copy: a "more" marker or a hint. */
  foot: readonly Line[];
  /** The part of the window where a drag can start. */
  area: { top: number; left: number; width: number; height: number };
}

interface Mark {
  key: string;
  col: number;
}

interface Selection {
  pane: string;
  anchor: Mark;
  /** Null until the mouse moves to another cell: a press alone selects nothing. */
  focus: Mark | null;
  /** While the button is down, the pane as it was pressed: its view stays there, so no text moves under the mouse. */
  held: Pane | null;
  /** What the release copied: how many characters, and which columns of which lines, by key. Null until then. */
  copied: { characters: number; columns: ReadonlyMap<string, Columns> } | null;
}

export interface SelectionControl {
  /** The pane's shown lines, highlight included, and its foot. Call it on every render, with null when nothing can be selected. */
  draw(pane: Pane | null): Line[];
  /** The line the view of the pane `id` must end after while the button is down (an index), or null to show it as usual. */
  heldEnd(id: string, keys: readonly string[]): number | null;
  /** The pane `id` as it was when the button went down, while it is down: an overlay is drawn from it. */
  held(id: string): Pane | null;
  mouse(event: MouseEvent): void;
  /** A key, a paste or a scroll ends the highlight. */
  clear(): void;
  /** How many characters the highlight sent to the clipboard, or null while it has sent none. */
  readonly copied: number | null;
  /** Whether the button is down, so that the view is held. */
  readonly holding: boolean;
}

/** The mouse selection over one pane at a time. `copyText` gets the text once, on release. */
export function useSelection(copyText: (text: string) => void): SelectionControl {
  const [drawn, setDrawn] = useState<Selection | null>(null);
  // One read of stdin can hold a press, its drag and its release, so events work on the ref and not on the last render.
  const current = useRef<Selection | null>(null);
  const shown = useRef<Pane | null>(null);
  const set = (next: Selection | null) => {
    current.current = next;
    setDrawn(next);
  };

  const rangeIn = (pane: Pane, s: Selection): CellRange | null => {
    if (s.pane !== pane.id || !s.focus) return null;
    const a = { row: pane.keys.indexOf(s.anchor.key), col: s.anchor.col };
    const b = { row: pane.keys.indexOf(s.focus.key), col: s.focus.col };
    if (a.row < 0 || b.row < 0) return null;
    return a.row < b.row || (a.row === b.row && a.col <= b.col) ? { from: a, to: b } : { from: b, to: a };
  };

  /** The shown cell nearest to the mouse; past the top or bottom, the first or last one. */
  const markAt = (pane: Pane, event: { row: number; col: number }): Mark => {
    const row = pane.first + event.row - pane.top;
    if (row < pane.first) return { key: pane.keys[pane.first]!, col: 0 };
    const right = pane.area.left + pane.area.width - 1 - pane.left;
    if (row >= pane.end) return { key: pane.keys[pane.end - 1]!, col: right };
    return { key: pane.keys[row]!, col: Math.min(right, Math.max(0, event.col - pane.left)) };
  };

  return {
    draw(pane) {
      shown.current = pane;
      if (!pane) return [];
      const lines = pane.lines.slice(pane.first, pane.end);
      // Once copied, each line keeps its own highlight: an end of it can scroll out while the rest is on screen.
      const columns = drawn?.pane === pane.id ? drawn.copied?.columns : undefined;
      const range = drawn && !columns ? rangeIn(pane, drawn) : null;
      const marked = lines.map((line, i) => {
        const row = pane.first + i;
        return highlightedIn(line, columns ? (columns.get(pane.keys[row]!) ?? null) : range && columnsIn(range, row));
      });
      return [...marked, ...pane.foot];
    },
    heldEnd(id, keys) {
      if (drawn?.pane !== id || drawn.held === null) return null;
      const last = keys.indexOf(drawn.held.keys[drawn.held.end - 1]!);
      return last < 0 ? null : last + 1;
    },
    held: (id) => (drawn?.pane === id ? drawn.held : null),
    mouse(event) {
      const pane = shown.current;
      const s = current.current;
      if (event.kind === 'wheel') return;
      if (event.kind === 'press') {
        const { row, col, button } = event;
        const inside = pane !== null && pane.end > pane.first && row >= pane.area.top && row < pane.area.top + pane.area.height && col >= pane.area.left && col < pane.area.left + pane.area.width;
        if (button === 'left' && inside) set({ pane: pane.id, anchor: markAt(pane, event), focus: null, held: pane, copied: null });
        else if (s) set(null);
        return;
      }
      if (event.button !== 'left' || !s || s.held === null) return;
      if (!pane || pane.id !== s.pane) return set(null);
      const mark = markAt(pane, event);
      const moved = s.focus !== null || mark.key !== s.anchor.key || mark.col !== s.anchor.col;
      const next: Selection = { ...s, focus: moved ? mark : null };
      if (event.kind === 'drag') return set(next);
      const range = rangeIn(pane, next);
      const text = range ? selectedText(pane.lines, range) : '';
      if (!range || text === '') return set(null);
      copyText(text);
      const columns = new Map(pane.keys.slice(range.from.row, range.to.row + 1).map((key, i) => [key, columnsIn(range, range.from.row + i)!]));
      set({ ...next, held: null, copied: { characters: splitGraphemes(text).length, columns } });
    },
    clear() {
      if (current.current) set(null);
    },
    copied: drawn?.copied?.characters ?? null,
    holding: drawn !== null && drawn.held !== null,
  };
}
