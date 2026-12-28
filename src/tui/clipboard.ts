// The clipboard (012.01), through the terminal: OSC 52 asks it to put a text on the system clipboard. One path and no
// fallback to a system command, so a copy is never written twice. The terminal doesn't say whether it did it.

/** The sequence that asks the terminal to put `text` on the clipboard. */
export function clipboardSequence(text: string): string {
  return `\u001B]52;c;${Buffer.from(text, 'utf8').toString('base64')}\u0007`;
}
