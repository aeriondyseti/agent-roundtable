---
title: MCP server and observer limits are literals, not tunables
where: [src/mcp/server.ts, src/mcp/identity.ts, src/mcp/main.ts, src/observer/jsonl-tail.ts]
source: tasks 2.4 and 2.5 reviews
date: 2026-09-28
confidence: 50
revisit-when: when 008.04 adds agy tunables to `src/core/config.ts` (do these with them), or a usage read is seen hitting the 8 MiB bound
---
# MCP server and observer limits are literals, not tunables

These are literals, not `ROUNDTABLE_*` tunables (`AGENTS.md`, Conventions: tunables in config, not literals):
- `roundtable_read`'s default 20 and maximum 100 (`src/mcp/server.ts`). The room caps a page at `readPageSize` (50),
  so a limit above 50 returns 50; the tool's description says so.
- The ancestor walk depth 8 (`src/mcp/identity.ts`).
- `runMcpServer` calls `windowsProcessInfo()` with a literal 5 s timeout and 10 s cache (`src/mcp/main.ts`), while the
  CLI already passes `config.claudeProcStartTimeoutMs` and the config's cache is 30 s, so the same lookup is cached
  differently in the two places.
- The observer's `MAX_READ_BYTES` (8 MiB per read, `src/observer/jsonl-tail.ts`), an internal safety bound with a test
  parameter.

Severity: low. Sources: `git show v0.9.0:reviews/2.4.md` and `git show v0.9.0:reviews/2.5.md`. Merged from two items
(MCP limits; the observer's read size) at grooming on 2026-11-30.

## Why it waits

Sensible defaults; no user has needed to change them, and no user-facing behaviour depends on the read bound.

Suggested fix: add `mcp*` keys to `RoomConfig` and pass them, with the existing `claudeProcStart*` keys, from
`runMcpServer`; add `usageReadChunkBytes` and pass it through `UsageObserverOptions`.
