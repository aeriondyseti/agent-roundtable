---
title: Start several agents with one command
raised-by: claude-code/claude
date: 2026-12-28
trigger: Kevin finds himself typing the same two or three /start lines each time he opens a room
---
# Start several agents with one command

One command that starts more than one agent, for example a saved set per project ("the usual three"), or several
`/start` requests on one line.

Raised while planning the milestone that adds `/start`; Kevin deferred it on 2026-12-28. The first form proposed,
`/start claude codex`, no longer fits: `/start` takes `<harness> <name>` and flags, so a second word is a name.

Points to settle if promoted:

- The form: a named set kept in the room's settings, or a separator between requests.
- Each launch succeeds or fails by itself, so the result has to report each one.
- With a first message per agent, the boundary between one request and the next must be explicit, so a message that
  starts with a harness name never starts another agent (codex, 2026-12-28).
