---
title: The MCP server crashes when a session starts where there is no room
where: src/mcp/main.ts
source: a Claude Code session in C:\Users\you\Cowork that listed the server as failed
date: 2026-12-24
confidence: 95
revisit-when: when an agent needs the room from a container folder, or when `plan/ideas/room-root-is-the-worktree.md` is taken up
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

Suggested fix: start the server anyway, and have each room tool answer with the reason and what to do. For a container folder,
decide which folder is the room's root; the idea `room-root-is-the-worktree` is about the same question.
