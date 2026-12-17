import React from 'react';
import { render } from 'ink';
import { App, type AppProps } from './app.js';
import type { RoomSource } from './source.js';

/**
 * Render the TUI full-screen until the user quits (Ctrl+C). Resolves when the app exits.
 *
 * The Kitty keyboard protocol (its first level, where the terminal answers Ink's query) lets the composer tell
 * Shift+Enter from Enter. With it on, Ctrl+C no longer arrives as the 0x03 byte that Ink's exitOnCtrlC looks for, so the
 * app handles Ctrl+C itself, in both forms.
 */
export async function runTui(source: RoomSource, humanName: string, options: Omit<AppProps, 'source' | 'humanName'> = {}): Promise<void> {
  const instance = render(<App source={source} humanName={humanName} {...options} />, {
    exitOnCtrlC: false,
    kittyKeyboard: { mode: 'auto', flags: ['disambiguateEscapeCodes'] },
  });
  await instance.waitUntilExit();
}
