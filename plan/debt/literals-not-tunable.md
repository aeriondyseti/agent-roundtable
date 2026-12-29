---
title: MCP server and observer limits are literals, not tunables
where: [src/mcp/server.ts, src/mcp/identity.ts, src/mcp/main.ts, src/cli/identity.ts, src/cli/compaction-hook.ts, src/observer/jsonl-tail.ts]
source: tasks 2.4 and 2.5 reviews
date: 2026-09-28
confidence: 50
revisit-when: when a read limit blocks real use, or a usage read is seen hitting the 8 MiB bound
---
# MCP server and observer limits are literals, not tunables

These are literals, not `ROUNDTABLE_*` tunables (`AGENTS.md`, Conventions: tunables in config, not literals):
- `roundtable_read`'s default 20 and maximum 100 (`src/mcp/server.ts`). The room caps a page at `readPageSize` (50),
  so a limit above 50 returns 50; the tool's description says so.
- The ancestor walk depths, which are defaults in code, not config. The MCP walk checks depths 0 to 8
  (`src/mcp/identity.ts:135`). The CLI walk checks up to 16 processes (`src/cli/identity.ts:22`). The compaction
  hook's Codex fallback checks up to 17 (`src/cli/compaction-hook.ts:80`), and it first uses the shared Claude
  resolver. The walk stops at codex and gemini (008.02 changed the stop list, and agy is on it too).
  A deeper walk slightly raises the chance of passing an unrecognized harness executable on the way to a Claude
  ancestor. The node-based harness risk applies only to the CLI environment fallback, which excludes node.
- The process lookup timeout. `runMcpServer` calls `windowsProcessInfo()` with no argument (`src/mcp/main.ts:32`), so it
  uses the function's default. The CLI and the compaction hook pass only `config.claudeProcStartTimeoutMs`
  (`src/cli/commands.ts:145`, `src/cli/compaction-hook.ts:119`). All three share the same 10 s process cache
  (`src/mcp/identity.ts:195`). The 30 s setting, `claudeProcStartCacheMs`, goes to the Claude registry only
  (`src/core/service/default-adapters.ts:9`).
- The observer's `MAX_READ_BYTES` (8 MiB per read, `src/observer/jsonl-tail.ts`), an internal safety bound with a test
  parameter.

Severity: low. Sources: `git show v0.9.0:reviews/2.4.md` and `git show v0.9.0:reviews/2.5.md`. Merged from two items
(MCP limits; the observer's read size) at grooming on 2026-11-30. The walk-depth item `identity-walk-depth-literal`
(source: `git show v0.9.0:reviews/2.6.md`) was merged in at grooming on 2026-12-28, on Kevin's ruling; the depths
above are the corrected values. The agy tunables that 008.04 added are in `src/core/config.ts` and are not part of
this item.

## Why it waits

Sensible defaults; no user has needed to change them, and no user-facing behaviour depends on the read bound.

Suggested fix: add `mcp*` keys to `RoomConfig` and pass them, with the existing `claudeProcStart*` keys, from
`runMcpServer`; add `usageReadChunkBytes` and pass it through `UsageObserverOptions`. For the walk, consider an
allowlist of intermediate executables, so an unrecognized harness executable does not extend the walk.
