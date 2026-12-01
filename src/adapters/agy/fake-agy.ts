// Test support: an agy adapter whose `agy` is a node script, so no test ever runs the real agy on PATH (which would
// send into a live conversation). The script records its argv and the ANTIGRAVITY_* variables it was given.
import type { TestContext } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgyAdapter, type AgyOptions } from './adapter.js';
import { AgyBindings } from './bindings.js';
import type { AgyConversationResult, AgyLanguageServer } from './language-server.js';

/** ok: echoes the recipient; unauthenticated / unavailable: agy's rpc errors; timeout; failure: another nonzero
 * exit; wrong: echoes another conversation; silent: exit 0 with no output. */
export type FakeAgyMode = 'ok' | 'unauthenticated' | 'unavailable' | 'timeout' | 'failure' | 'wrong' | 'silent';

export interface FakeAgyRun {
  argv: string[];
  env: Record<string, string>;
}

const SCRIPT = `import fs from 'node:fs';
const args = process.argv.slice(2);
if (args[0] === '--version') { console.log(process.env.FAKE_AGY_VERSION ?? '1.5.20'); process.exit(0); }
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^ANTIGRAVITY_/i.test(k)));
fs.appendFileSync(process.env.FAKE_AGY_CAPTURE, JSON.stringify({ argv: args, env }) + '\\n');
const mode = process.env.FAKE_AGY_MODE;
const out = (o) => process.stdout.write(JSON.stringify(o, null, 2) + '\\n');
if (mode === 'timeout') await new Promise((r) => setTimeout(r, 5000));
if (mode === 'unauthenticated') { out({ response: {}, error: 'rpc error: code = Unauthenticated desc = unauthenticated: invalid CSRF token' }); process.exit(1); }
if (mode === 'unavailable') { out({ response: {}, error: 'rpc error: code = Unavailable desc = connection error' }); process.exit(1); }
if (mode === 'failure') { console.error('something else went wrong ' + (process.env.ANTIGRAVITY_CSRF_TOKEN ?? '')); process.exit(3); }
if (mode === 'silent') process.exit(0);
const recipient = mode === 'wrong' ? '00000000-0000-4000-8000-000000000000' : args[2];
out({ response: { sendMessage: { recipientId: recipient, content: args[3] } } });
`;

export async function fakeAgy(
  t: TestContext,
  options: { mode?: FakeAgyMode; probe?: AgyConversationResult; server?: AgyLanguageServer; timeoutMs?: number; version?: string } = {},
) {
  const root = await mkdtemp(path.join(tmpdir(), 'room-fake agy '));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 10 }));
  const script = path.join(root, 'fake agy.mjs');
  const capture = path.join(root, 'runs.jsonl');
  await writeFile(script, SCRIPT);
  const probe = options.probe ?? { status: 'ok', runState: 'RUN_STATE_IDLE' };
  const bindings = new AgyBindings();
  const agyOptions: AgyOptions = {
    bindings,
    server: options.server ?? { getConversation: async () => probe },
    qualifiedVersions: '1.5.20',
    maxEnvelopeChars: 15_000,
    executable: process.execPath,
    prefixArgs: [script],
    cwd: root,
    env: { ...process.env, FAKE_AGY_CAPTURE: capture, FAKE_AGY_MODE: options.mode ?? 'ok', FAKE_AGY_VERSION: options.version ?? '1.5.20' },
    timeoutMs: options.timeoutMs ?? (options.mode === 'timeout' ? 200 : 5000),
    commandLineBudget: 30000,
    maxOutputBytes: 65536,
  };
  const runs = async (): Promise<FakeAgyRun[]> => {
    try {
      return (await readFile(capture, 'utf8')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as FakeAgyRun);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw err;
    }
  };
  return { adapter: new AgyAdapter(agyOptions), options: agyOptions, bindings, root, runs };
}
