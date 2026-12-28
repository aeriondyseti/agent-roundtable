---
title: Move the checkout into the container layout
---
# Move the checkout into the container layout

Kevin's act: move `X:\Development\agent-roundtable\` to the container layout (the bare repository plus `main\` and one
worktree per task), as `AGENTS.md` (Git) describes. The move changes absolute paths, so, as with the earlier rename
(`scripts/rename-local-checkout.ps1`): stop the room service and close the TUI first, then re-register the room MCP
server in each harness, redo the global `npm link`, and re-establish Codex project trust for the new path.

Where the room's files go is settled (ADR-0026): the room root of a container is the container folder itself
(`src/core/registry/root.ts`), so `session.toml` and `.roundtable/` stay beside `main\`, not in it. This checkout's
folder becomes the container folder, so its room keeps its path, its identity and its history. The same holds for
every other repo that runs a room once it moves.

Done when the checkout is `X:\Development\agent-roundtable\main\`, the room opens from it and from the container
folder with its history, and both
harnesses reach the room's MCP tools.
