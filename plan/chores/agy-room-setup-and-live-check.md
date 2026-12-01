---
title: Connect agy to the room, and run the agy live checks
---
# Connect agy to the room, and run the agy live checks

Kevin's acts, from 008.05 (2026-11-30):

1. **Credits.** The agy account ran out of AI credits during 008.05's first live run (agy: "Your AI credits balance is
   too low to continue", 429 `RESOURCE_EXHAUSTED`). The live checks below need credits again.
2. **Install.** Add the room's MCP server to agy as `docs/reference/operations.md` (agy) says. It changes agy's own
   config, which the room never does (invariant 8). The `_meta` check needs it: the headless fixture host (print
   mode) has no per-session MCP servers.
3. **Live checks**, with `VP_FIXTURE_BASE` set to a scratch folder outside every repository (`X:\tmp\agy-fixtures`):
   `node scripts/acceptance/smoke-agy.mjs`, then `node scripts/acceptance/run.mjs --claude 1 --codex 1 --agy 1
   --trials 5 --scenarios`. Each run deletes the agy conversations it created; check `agy conversations list`.

Done when the 008.05 live Done-when lines have Evidence rows: join, idle wake, busy delivery, the mixed exchange with
trial counts, the `_meta` check and the longer token idle.
