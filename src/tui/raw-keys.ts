// Raw key identity (6.13). Ink's useInput collapses keys the composer must tell apart: both BS (0x08) and DEL (0x7F)
// become `backspace` with ctrl=false, and a standalone LF (0x0A) arrives as an unnamed, empty input. Kevin's live
// Windows Terminal probe (Astra, room #233): Enter = CR, Ctrl+Enter = LF, Backspace = DEL, Ctrl+Backspace = BS.
// So the app keeps the raw bytes of the key being handled (from Ink's own input emitter — no node_modules patch, no
// second input path) and classifies them here. CSI-u forms (ESC[13;5u, ESC[127;5u) are already decoded by Ink.
//
// The TUI turns on the Kitty keyboard protocol where the terminal has it (run.tsx), because only then is Shift+Enter
// (ESC[13;2u) different from Enter. It also changes the bytes of other keys (the number pad, Ctrl+Enter, Ctrl+H), so
// `useKeys` turns those back into what they were. Every key handler in the TUI goes through `useKeys`.
//
// Mouse reports (012.01) come on the same input. `useKeys` takes them out, so no key handler sees one; `useMouse` gets them.
import { createContext, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, type MutableRefObject } from 'react';
import { useInput, useStdin, useStdout, type Key } from 'ink';
import type { EventEmitter } from 'node:events';
import { MOUSE_OFF, MOUSE_ON, mouseReader, type InputParts, type MouseEvent } from './mouse.js';

export type RawKey = 'ctrl-enter' | 'ctrl-backspace' | null;

/**
 * Classify the raw bytes of one key event. LF alone means Ctrl+Enter (terminals send CR for Enter). BS means
 * Ctrl+Backspace only where that's been qualified (Windows Terminal: `bsIsCtrlBackspace`), because other terminals send
 * BS for a plain Backspace. DEL is always a plain Backspace. Multi-character input (a paste) is never a shortcut.
 */
export function classifyRawKey(raw: string | null, opts: { bsIsCtrlBackspace: boolean }): RawKey {
  if (raw === '\n') return 'ctrl-enter';
  if (raw === '\b' && opts.bsIsCtrlBackspace) return 'ctrl-backspace';
  return null;
}

/** Whether BS is Ctrl+Backspace in this terminal: Windows Terminal sets WT_SESSION (qualified by Kevin's probe). */
export function bsIsCtrlBackspaceIn(env: NodeJS.ProcessEnv = process.env): boolean {
  return typeof env.WT_SESSION === 'string' && env.WT_SESSION !== '';
}

/** What the Kitty protocol's number pad codes stand for: typed text, or the key of the same name. */
const KEYPAD: Readonly<Record<number, { input: string } | { key: keyof Key }>> = {
  57399: { input: '0' },
  57400: { input: '1' },
  57401: { input: '2' },
  57402: { input: '3' },
  57403: { input: '4' },
  57404: { input: '5' },
  57405: { input: '6' },
  57406: { input: '7' },
  57407: { input: '8' },
  57408: { input: '9' },
  57409: { input: '.' },
  57410: { input: '/' },
  57411: { input: '*' },
  57412: { input: '-' },
  57413: { input: '+' },
  57414: { key: 'return' },
  57415: { input: '=' },
  57416: { input: ',' },
  57417: { key: 'leftArrow' },
  57418: { key: 'rightArrow' },
  57419: { key: 'upArrow' },
  57420: { key: 'downArrow' },
  57421: { key: 'pageUp' },
  57422: { key: 'pageDown' },
  57423: { key: 'home' },
  57424: { key: 'end' },
  57426: { key: 'delete' },
};

/** The text and key a number pad code stands for, or null when the raw bytes aren't one. Modifiers stay in Ink's key. */
export function keypadKey(raw: string | null): { input: string; key: Partial<Key> } | null {
  const match = /^\u001B\[(\d+)(?:[:;][\d:;]*)?u$/.exec(raw ?? '');
  const pad = match ? KEYPAD[Number(match[1])] : undefined;
  if (!pad) return null;
  return 'input' in pad ? { input: pad.input, key: {} } : { input: '', key: { [pad.key]: true } };
}

/** A terminal's answer to the startup query (keyboard-protocol.ts). One that comes after the wait ended is not typing. */
export function isProtocolReply(raw: string | null): boolean {
  return /^\u001B\[\?[\d;]*[uc]$/.test(raw ?? '');
}

/** Whether the terminal's Kitty keyboard protocol is on (run.tsx asks for it): a lone ESC byte then isn't the Esc key. */
export const KeyboardProtocolContext = createContext(false);

/** Calls `listener` with the raw bytes of each of Ink's input events, split into the mouse's part and what was typed. */
function useInputParts(listener: (raw: string, parts: InputParts) => void): void {
  const { internal_eventEmitter: emitter } = useStdin() as unknown as { internal_eventEmitter?: EventEmitter };
  const protocol = useContext(KeyboardProtocolContext);
  const handle = useEffectEvent(listener);
  useEffect(() => {
    if (!emitter) return;
    const read = mouseReader(!protocol);
    const onInput = (raw: string) => handle(raw, read(raw));
    emitter.on('input', onInput);
    return () => {
      emitter.removeListener('input', onInput);
    };
  }, [emitter, protocol]);
}

/**
 * The raw bytes of the key currently being handled, and the part of them that was typed. Call this BEFORE useInput in the
 * same component: listeners run in registration order, so the ref is up to date when the useInput handler reads it.
 */
function useRawKey(): MutableRefObject<{ raw: string; typed: string | null } | null> {
  const last = useRef<{ raw: string; typed: string | null } | null>(null);
  useInputParts((raw, { typed }) => {
    last.current = { raw, typed };
  });
  return last;
}

/**
 * The mouse, while `handler` isn't null: turns the terminal's reports on, and off again on every way out. Ink unmounts the
 * app when it quits, when a component throws and when the process ends on an uncaught error or a signal.
 */
export function useMouse(handler: ((event: MouseEvent) => void) | null): void {
  const { stdout } = useStdout();
  const { stdin } = useStdin();
  const on = handler !== null && stdout.isTTY;
  useLayoutEffect(() => {
    if (!on) return;
    stdout.write(MOUSE_ON);
    return () => {
      // Ink has often left raw mode by now, and the Windows console host before Windows Terminal's current one passes
      // mouse modes on to the terminal only in raw mode: the mouse would stay taken after the TUI is gone.
      const back = stdin.isTTY && !stdin.isRaw;
      if (back) stdin.setRawMode(true);
      stdout.write(MOUSE_OFF);
      if (back) stdin.setRawMode(false);
    };
  }, [on, stdin, stdout]);
  useInputParts((_raw, { mouse }) => {
    if (mouse) handler?.(mouse);
  });
}

/** The wheel, for an overlay that scrolls itself: `handler` gets 1 for a step up and -1 for one down. `useMouse` turns it on. */
export function useWheel(handler: (direction: 1 | -1) => void): void {
  useInputParts((_raw, { mouse }) => {
    if (mouse?.kind === 'wheel') handler(mouse.direction);
  });
}

/** One key as a handler sees it: Ink's text and key, and the raw bytes `classifyRawKey` reads. */
export interface KeyPress {
  input: string;
  key: Key;
  raw: string | null;
}

/** The Ctrl+letter keys that are another key's byte (BS, Tab, LF, CR, ESC) until the protocol spells them out. */
const CTRL_ALIASES: Readonly<Record<string, { raw: string; key: Partial<Key> }>> = {
  h: { raw: '\b', key: { backspace: true } },
  i: { raw: '\t', key: { tab: true } },
  j: { raw: '\n', key: {} },
  m: { raw: '\r', key: { return: true } },
  '[': { raw: '\u001B', key: { escape: true } },
};

/**
 * The key as it would be without the protocol, so each one acts the same either way; only Shift+Enter keeps its
 * modifier. Null for what is never an action: a key release (acting on press and release would insert, delete or submit
 * twice, Astra's 6.13 cross-review), a late protocol reply, Ctrl+Alt with a letter (it must not pass for the Ctrl
 * shortcut), and Super or Hyper combinations, which terminals otherwise keep to themselves.
 */
export function withoutProtocol(press: KeyPress): KeyPress | null {
  const { raw } = press;
  const pad = keypadKey(raw);
  const input = (pad ?? press).input;
  const key = { ...press.key, ...pad?.key };
  if (key.eventType === 'release' || key.super || key.hyper || isProtocolReply(raw)) return null;
  if (key.ctrl) {
    // Ctrl+Enter (with Alt or not) is LF, which is no named key: only the composer gives it a meaning (classifyRawKey).
    if (key.return) return { input: '', key: { ...key, ctrl: false, meta: false, return: false }, raw: '\n' };
    if (key.meta && input !== '') return null;
    const alias = CTRL_ALIASES[input];
    if (alias) return { input: '', key: { ...key, ctrl: false, ...alias.key }, raw: alias.raw };
  }
  return { input, key, raw };
}

/** Ink's useInput through `withoutProtocol`. The handler also gets the raw bytes, for `classifyRawKey`. */
export function useKeys(handler: (input: string, key: Key, raw: string | null) => void): void {
  const rawKey = useRawKey();
  useInput((input, key) => {
    const event = rawKey.current;
    if (event && event.typed === null) return; // all of it was the mouse's
    const typed = event && event.typed !== event.raw ? besideReport(event.typed!, key) : { input, key, raw: event?.raw ?? null };
    const press = withoutProtocol(typed);
    if (press) handler(press.input, press.key, press.raw);
  });
}

/** What was typed in the same input event as a mouse report. Ink read the two as one key, so its `key` says nothing. */
function besideReport(typed: string, key: Key): KeyPress {
  const none = Object.fromEntries(Object.keys(key).map((k) => [k, false])) as unknown as Key;
  const escape = typed === '\u001B';
  return { input: escape ? '' : typed, key: { ...none, eventType: undefined, escape }, raw: typed };
}
