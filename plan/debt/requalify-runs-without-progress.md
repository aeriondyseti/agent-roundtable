---
title: A requalify run prints nothing until it ends
where: src/requalify/runner.ts, src/requalify/main.ts
source: Kevin, running it, 2026-12-28
date: 2026-12-28
confidence: 90
revisit-when: now; Kevin asked for it to be noted for after his first runs
---
# A requalify run prints nothing until it ends

`npm run requalify:claude` and `requalify:codex` start live fixtures and print nothing until the run finishes, so a
slow run looks the same as a hung one. This breaks Kevin's standing rule that a script that may run for more than
about a minute shows that it's still working.

A fix prints a line per stage and per check, with the elapsed time, and while it waits on something says what it's
waiting for, for how long, and the timeout.
