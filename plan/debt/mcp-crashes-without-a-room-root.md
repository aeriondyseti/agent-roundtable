---
title: The MCP server crashes when a session starts where there is no room
where: src/mcp/main.ts
source: a Claude Code session in C:\Users\you\Cowork that listed the server as failed
date: 2026-12-24
confidence: 95
revisit-when: when an agent needs the room from a container folder or starts outside a project
---
# The MCP server crashes when a session starts where there is no room

`runMcpServer` calls `resolveRoomRoot` before it answers the client, and an error there ends the process. The client only
reports "Connection closed", so nobody sees the reason. Severity: medium. It happens in two places, both reproduced on
2026-12-24 by sending `initialize` to `roundtable mcp`:

- **A folder outside any Git repository,** such as `C:\Users\you\Cowork`: `git rev-parse` fails with "not a git repository".
- **A container folder,** such as `X:\Development\khala`, which holds a bare repository and its worktrees: "Bare repository has
  no room checkout; set ROUNDTABLE_ROOT explicitly." Most of Kevin's repos are containers, and sessions do start there.

## Why it waits

Kevin, 2026-12-24: add it as debt. A session started inside a checkout doesn't reach either error.

Use the container as the project room root (ADR-0026). If no room root resolves, the MCP server could still
start and have each room tool explain why it can't connect and what to do.
