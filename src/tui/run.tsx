import React from 'react';
import { render } from 'ink';
import { App, type AppProps } from './app.js';
import { clipboardSequence } from './clipboard.js';
import { hasKeyboardProtocol } from './keyboard-protocol.js';
import type { RoomSource } from './source.js';

export type TuiOptions = Omit<AppProps, 'source' | 'humanName' | 'shiftEnter' | 'copyText'> & {
  /** The longest wait for the terminal's answer about its keyboard protocol (config: tuiKeyboardQueryMs). */
  keyboardQueryMs: number;
  /** Use the mouse: highlight to copy, and the wheel (config: tuiMouse). False leaves it to the terminal. */
  mouse: boolean;
};

/**
 * Render the TUI full-screen until the user quits (Ctrl+C). Resolves when the app exits.
 *
 * The Kitty keyboard protocol (its first level, where the terminal has it) lets the composer tell Shift+Enter from
 * Enter. With it on, Ctrl+C no longer arrives as the 0x03 byte that Ink's exitOnCtrlC looks for, so the app handles
 * Ctrl+C itself, in both forms.
 */
export async function runTui(source: RoomSource, humanName: string, { keyboardQueryMs, mouse, ...options }: TuiOptions): Promise<void> {
  const protocol = await hasKeyboardProtocol(process.stdin, process.stdout, keyboardQueryMs);
  const copyText = mouse ? (text: string) => void process.stdout.write(clipboardSequence(text)) : undefined;
  const instance = render(<App source={source} humanName={humanName} {...options} shiftEnter={protocol} copyText={copyText} />, {
    exitOnCtrlC: false,
    kittyKeyboard: { mode: protocol ? 'enabled' : 'disabled', flags: ['disambiguateEscapeCodes'] },
  });
  await instance.waitUntilExit();
}
