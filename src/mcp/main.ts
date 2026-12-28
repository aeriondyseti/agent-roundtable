// `roundtable mcp`: stdio MCP server for agents. Launch from the agent's harness config (see docs in 2.6):
//   claude mcp add roundtable -s local -- node <repo>/dist/cli/main.js mcp
//   codex mcp add roundtable -- node <repo>/dist/cli/main.js mcp
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultRegistryDeps, resolveClaudeConfigDir } from '../adapters/claude/registry.js';
import { RoomError } from '../contracts/errors.js';
import { loadConfig } from '../core/config.js';
import { resolveRoomRoot } from '../core/registry/root.js';
import { RoomClient } from '../ipc/client.js';
import { resolveCaller, windowsProcessInfo } from './identity.js';
import { createRoomMcpServer } from './server.js';

/** Share concurrent discovery and keep the first resolved project, even across IPC reconnects. */
function roomBinding(cwd: string, override: string | undefined) {
  let binding: Promise<string> | undefined;
  return () => binding ??= resolveRoomRoot(cwd, override).catch((error: unknown) => {
    binding = undefined;
    // Git and filesystem errors may contain raw command output and private paths.
    const reason = error instanceof RoomError ? error.message
      : override !== undefined ? 'The ROUNDTABLE_ROOT directory is unavailable.'
      : 'Git could not identify a project in this folder.';
    throw new RoomError('no_room', 'No room here. ' + reason);
  });
}

export async function runMcpServer(): Promise<void> {
  const config = loadConfig();
  const root = roomBinding(process.cwd(), config.roomRoot ?? undefined);
  // Preserve the project at startup when possible. Otherwise the next tool call retries discovery.
  await root().catch(() => undefined);
  const registry = defaultRegistryDeps(resolveClaudeConfigDir(config.claudeConfigDir), config.claudeProcStartTimeoutMs);
  const processInfo = windowsProcessInfo();
  const server = createRoomMcpServer({
    connect: async () => RoomClient.connect(await root(), { client: 'mcp', autoStart: true, pinnedRoot: true }),
    identify: async (meta) => {
      // Identity-sensitive tools identify before opening IPC. They report the same discovery error.
      await root();
      return resolveCaller(meta, { claudeRegistry: registry, processInfo, ownParentPid: process.ppid, env: process.env });
    },
  });
  await server.connect(new StdioServerTransport());
  // Exit when the host goes away: the room connection would otherwise keep this process alive as an orphan.
  const shutdown = () => {
    (server as typeof server & { closeRoom?: () => void }).closeRoom?.();
    void server.close().finally(() => process.exit(0));
  };
  process.stdin.once('end', shutdown);
  process.stdin.once('close', shutdown);
}
