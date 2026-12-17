// Raw key identity (6.13). Ink's useInput collapses keys the composer must tell apart: both BS (0x08) and DEL (0x7F)
// become `backspace` with ctrl=false, and a standalone LF (0x0A) arrives as an unnamed, empty input. Kevin's live
// Windows Terminal probe (Astra, room #233): Enter = CR, Ctrl+Enter = LF, Backspace = DEL, Ctrl+Backspace = BS.
// So the app keeps the raw bytes of the key being handled (from Ink's own input emitter — no node_modules patch, no
// second input path) and classifies them here. CSI-u forms (ESC[13;5u, ESC[127;5u) are already decoded by Ink.
//
// The TUI turns on the Kitty keyboard protocol where the terminal has it (run.tsx), because only then is Shift+Enter
// (ESC[13;2u) different from Enter. It also gives the number pad its own codes, which Ink names but gives no input, so
// `useKeys` turns those back into the keys they stand for. Every key handler in the TUI goes through `useKeys`.
import { useEffect, useRef, type MutableRefObject } from 'react';
import { useInput, useStdin, type Key } from 'ink';
import type { EventEmitter } from 'node:events';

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

/** A terminal's answer to the protocol query (ESC[?<flags>u). One that comes after Ink stopped waiting is not typing. */
export function isProtocolReply(raw: string | null): boolean {
  return /^\u001B\[\?\d+u$/.test(raw ?? '');
}

/**
 * The raw bytes of the key currently being handled. Call this BEFORE useInput in the same component: listeners run in
 * registration order, so the ref is up to date when the useInput handler reads it.
 */
export function useRawKey(): MutableRefObject<string | null> {
  const last = useRef<string | null>(null);
  const { internal_eventEmitter: emitter } = useStdin() as unknown as { internal_eventEmitter?: EventEmitter };
  useEffect(() => {
    if (!emitter) return;
    const onInput = (data: string) => {
      last.current = data;
    };
    emitter.on('input', onInput);
    return () => {
      emitter.removeListener('input', onInput);
    };
  }, [emitter]);
  return last;
}

/**
 * Ink's useInput, with the protocol's differences undone: number pad keys act as the keys they stand for, and what is
 * never an action is dropped (a key release, the terminal's late protocol reply, and Super or Hyper combinations, which
 * terminals otherwise keep to themselves). The handler also gets the raw bytes, for `classifyRawKey`.
 */
export function useKeys(handler: (input: string, key: Key, raw: string | null) => void): void {
  const rawKey = useRawKey();
  useInput((input, key) => {
    const raw = rawKey.current;
    // Acting on press and release would insert, delete or submit twice (Astra's 6.13 cross-review).
    if (key.eventType === 'release' || key.super || key.hyper || isProtocolReply(raw)) return;
    const pad = keypadKey(raw);
    if (pad) handler(pad.input, { ...key, ...pad.key }, raw);
    else handler(input, key, raw);
  });
}
