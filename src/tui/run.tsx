import React from 'react';
import { render } from 'ink';
import { App, type AppProps } from './app.js';
import { clipboardSequence } from './clipboard.js';
import { hasKeyboardProtocol } from './keyboard-protocol.js';
import { partingLine, type RoomAtLeave } from './parting.js';
import type { RoomSource } from './source.js';
import type { RoomLocation } from '../contracts/workspace.js';

export type TuiOptions = Omit<AppProps, 'source' | 'humanName' | 'shiftEnter' | 'copyText' | 'onLeave' | 'readLocation'> & {
  /** The longest wait for the terminal's answer about its keyboard protocol (config: tuiKeyboardQueryMs). */
  keyboardQueryMs: number;
  /** Use the mouse: highlight to copy, and the wheel (config: tuiMouse). False leaves it to the terminal. */
  mouse: boolean;
  /** The sample room (`tui --demo`): the parting line then says nothing about a room. */
  demo: boolean;
  /** Reads where the room is, for /where. */
  readLocation: () => Promise<RoomLocation>;
};

/**
 * Render the TUI full-screen until the user quits (/quit, /exit or Ctrl+C). Resolves when the app exits. After the
 * human leaves, and once Ink has let go of the terminal, it prints the parting line; an exit for any other reason
 * (a crash, a signal) prints none.
 *
 * The Kitty keyboard protocol (its first level, where the terminal has it) lets the composer tell Shift+Enter from
 * Enter. With it on, Ctrl+C no longer arrives as the 0x03 byte that Ink's exitOnCtrlC looks for, so the app handles
 * Ctrl+C itself, in both forms.
 */
export async function runTui(source: RoomSource, humanName: string, { keyboardQueryMs, mouse, demo, ...options }: TuiOptions): Promise<void> {
  const protocol = await hasKeyboardProtocol(process.stdin, process.stdout, keyboardQueryMs);
  const copyText = mouse ? (text: string) => void process.stdout.write(clipboardSequence(text)) : undefined;
  // undefined = the human has not left; null would mean something else, so it isn't used here.
  let left: RoomAtLeave | undefined;
  const onLeave = (room: RoomAtLeave) => {
    left = room;
  };
  const instance = render(<App source={source} humanName={humanName} {...options} shiftEnter={protocol} copyText={copyText} onLeave={onLeave} />, {
    exitOnCtrlC: false,
    kittyKeyboard: { mode: protocol ? 'enabled' : 'disabled', flags: ['disambiguateEscapeCodes'] },
  });
  await instance.waitUntilExit();
  // The app fills the terminal's height, so Ink leaves the cursor at the end of the last row: start a new one.
  if (left !== undefined) process.stdout.write(`\n${partingLine({ demo, room: left })}\n`);
}
