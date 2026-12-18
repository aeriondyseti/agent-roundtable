// `roundtable compaction-hook` (013.01): run by a harness's PreCompact and PostCompact hooks, it tells the room that
// this session started or finished compacting. The harness waits for it, and reads its exit code and output: exit code 2
// stops a Claude Code compaction, and stdout can change the summary or stop Codex. So it always exits 0, prints nothing,
// gives up after a short limit, and never starts the room service.
import { loadConfig } from '../core/config.js';
import { resolveRoomRoot } from '../core/registry/root.js';
import { readRegistry, type Registry } from '../core/registry/registry.js';
import { defaultRegistryDeps, resolveClaudeConfigDir } from '../adapters/claude/registry.js';
import { RoomClient } from '../ipc/client.js';
import type { NativeEvidence } from '../contracts/ipc.js';
import { HARNESS_EXECUTABLE, UNSUPPORTED_HARNESS, resolveCaller, windowsProcessInfo, type IdentityDeps } from '../mcp/identity.js';

export const COMPACTION_HOOK_USAGE = `roundtable compaction-hook

For the PreCompact and PostCompact hooks of Claude Code and Codex: tells the room when this session starts and finishes
compacting its context. It reads the hook's input on stdin, always exits 0 and prints nothing. In a repository with no
running room, or a session that hasn't joined it, it does nothing. The hook entries are in docs/reference/operations.md.`;

const PHASES: Readonly<Record<string, 'start' | 'end'>> = { PreCompact: 'start', PostCompact: 'end' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CompactionHookDeps {
  input(): Promise<string>;
  cwd: string;
  identity: IdentityDeps;
  roomRoot(cwd: string): Promise<string>;
  registry(root: string): Promise<Registry>;
  /** Must not start the service. */
  connect(root: string): Promise<Pick<RoomClient, 'request' | 'close'>>;
}

/** One hook call. Returns whether the room recorded it; throws on anything unexpected. */
export async function reportCompaction(deps: CompactionHookDeps): Promise<boolean> {
  const input = JSON.parse(await deps.input()) as Record<string, unknown> | null;
  const phase = PHASES[String(input?.['hook_event_name'])];
  const session = input?.['session_id'];
  if (!input || !phase || typeof session !== 'string' || !UUID.test(session)) return false;
  // A subagent compacts its own context, and its hooks carry the parent's session id.
  if (input['agent_id'] !== undefined && input['agent_id'] !== null) return false;
  const sessionId = session.toLowerCase();
  // Cheap checks first: the identity check reads the process table, and most sessions aren't in a room.
  const root = await joinedRoom(sessionId, [deps.identity.env['CLAUDE_PROJECT_DIR'], input['cwd'], deps.cwd], deps);
  if (root === null) return false;
  const native = await hookSession(sessionId, deps.identity);
  if (!native) return false;
  const link = await deps.connect(root);
  try {
    return (await link.request('compaction_report', { native, phase })).recorded;
  } finally {
    link.close();
  }
}

/**
 * The first of these folders' rooms that the session has joined. The input's folder follows the agent's `cd`, perhaps into
 * another repository, while its room is the one of the folder it started in.
 */
async function joinedRoom(sessionId: string, folders: readonly unknown[], deps: CompactionHookDeps): Promise<string | null> {
  for (const folder of new Set(folders)) {
    if (typeof folder !== 'string' || !folder) continue;
    try {
      const root = await deps.roomRoot(folder);
      if (Object.values(await deps.registry(root)).some((b) => b.session_id.toLowerCase() === sessionId)) return root;
    } catch {
      // Not a repository, or a registry that can't be read: the next folder may still be the one.
    }
  }
  return null;
}

/**
 * The session the hook input names, when this process really is one of its hooks; else null. Claude Code: the live
 * session that owns this process has that id. Codex gives its hooks no session of their own in the environment, but every
 * shell an agent runs has CODEX_THREAD_ID: without it, Codex itself started this process, and its input is Codex's word.
 */
export async function hookSession(sessionId: string, deps: IdentityDeps): Promise<NativeEvidence | null> {
  const claude = await resolveCaller(undefined, { ...deps, allowEnvFallback: true });
  if (claude.ok) return claude.native.sessionId.toLowerCase() === sessionId ? { harness: 'claude', sessionId, source: 'claude-hook' } : null;
  const seen = new Set<number>();
  for (let pid: number | null = deps.ownParentPid; pid && !seen.has(pid) && seen.size <= (deps.maxAncestors ?? 16); ) {
    seen.add(pid);
    const info = await deps.processInfo(pid);
    if (!info) return null;
    if (info.name && HARNESS_EXECUTABLE.codex.test(info.name)) {
      const shell = [deps.env['CODEX_THREAD_ID'], deps.env['CODEX_SESSION_ID']].filter((id): id is string => !!id);
      return shell.every((id) => id.toLowerCase() === sessionId) ? { harness: 'codex', sessionId, source: 'codex-hook' } : null;
    }
    // The nearest harness is the one that ran the hook; never look past it.
    if (info.name && (UNSUPPORTED_HARNESS.test(info.name) || Object.values(HARNESS_EXECUTABLE).some((re) => re.test(info.name!)))) return null;
    pid = info.ppid;
  }
  return null;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString('utf8');
}

/** Never returns when run as a hook: it ends the process with exit code 0, at the latest when the limit passes. */
export async function runCompactionHook(argv: string[]): Promise<void> {
  if (argv[0] === '--help' || argv[0] === '-h') {
    console.log(COMPACTION_HOOK_USAGE);
    return;
  }
  const done = () => process.exit(0);
  process.on('uncaughtException', done);
  process.on('unhandledRejection', done);
  try {
    const config = loadConfig();
    setTimeout(done, config.compactionHookTimeoutMs);
    await reportCompaction({
      input: readStdin,
      cwd: process.cwd(),
      identity: {
        env: process.env,
        ownParentPid: process.ppid,
        processInfo: windowsProcessInfo(config.claudeProcStartTimeoutMs),
        claudeRegistry: defaultRegistryDeps(resolveClaudeConfigDir(config.claudeConfigDir), config.claudeProcStartTimeoutMs),
      },
      roomRoot: (cwd) => resolveRoomRoot(cwd, config.roomRoot ?? undefined),
      registry: readRegistry,
      connect: (root) => RoomClient.connect(root, { client: 'cli', autoStart: false }),
    });
  } catch {
    // Nothing here is worth disturbing a compaction for; the room settles a missing report by itself.
  }
  done();
}
