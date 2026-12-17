// Does this terminal have the Kitty keyboard protocol? Asked once, before Ink reads stdin. Ink's own detection (its
// `auto` mode) listens beside its input reader and puts what it heard back, so a key typed while it waits acts twice.
import type { ReadStream } from 'node:tty';

/** Ask for the protocol's state, then for the device attributes, which every terminal answers: no wait on a plain "no". */
const QUERY = '\u001B[?u\u001B[c';
const PROTOCOL_REPLY = /\u001B\[\?\d+u/g;
const ATTRIBUTES_REPLY = /\u001B\[\?[\d;]*c/g;

export type QueryInput = Pick<ReadStream, 'isTTY' | 'setRawMode' | 'on' | 'removeListener' | 'pause' | 'unshift'>;
export type QueryOutput = { isTTY?: boolean; write(text: string): unknown };

/**
 * Whether the terminal answers the protocol query, waiting at most `timeoutMs`. Anything else typed meanwhile goes back
 * on stdin once, for the app. Leaves stdin paused and in raw mode, ready for Ink; asks nothing when either end isn't a
 * terminal.
 */
export function hasKeyboardProtocol(stdin: QueryInput, stdout: QueryOutput, timeoutMs: number): Promise<boolean> {
  if (!stdin.isTTY || !stdout.isTTY) return Promise.resolve(false);
  return new Promise((resolve) => {
    // latin1 keeps every byte, so typed UTF-8 goes back unchanged.
    let heard = '';
    const finish = () => {
      clearTimeout(timer);
      stdin.removeListener('data', onData);
      stdin.pause();
      const typed = heard.replace(PROTOCOL_REPLY, '').replace(ATTRIBUTES_REPLY, '');
      // Ctrl+C quits, whatever was typed around it. Ink only knows it as a chunk of its own, so it goes back alone.
      if (typed !== '') stdin.unshift(Buffer.from(typed.includes('\u0003') ? '\u0003' : typed, 'latin1'));
      resolve(heard.search(PROTOCOL_REPLY) !== -1);
    };
    const onData = (chunk: Buffer | string) => {
      heard += Buffer.from(chunk as Buffer).toString('latin1');
      if (heard.search(ATTRIBUTES_REPLY) !== -1) finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    stdin.setRawMode(true);
    stdin.on('data', onData);
    stdout.write(QUERY);
  });
}
