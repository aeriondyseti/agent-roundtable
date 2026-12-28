---
title: An interrupted acceptance run leaves its fixtures and says nothing
where: scripts/acceptance/project-room.mjs, scripts/acceptance/run.mjs, scripts/acceptance/codex-fixture.mjs
source: review of 014.07
date: 2026-12-28
confidence: 75
revisit-when: an interrupted run leaves a session behind, or the acceptance scripts are next changed
---
# An interrupted acceptance run leaves its fixtures and says nothing

The live scripts stop their fixtures in a `finally` block. Ctrl+C skips it: the `claude --bg` session, the Codex
thread, the detached room service and the scratch folder all stay, and the run prints nothing about them.

A fixture whose start fails can also leave something that the run can't name. `codex-fixture.mjs` writes a failed
`thread/delete` only to its events file, and a `thread/start` that times out may still create a thread whose id the
script never learns. `project-room.mjs` now says that such a fixture "may still be running", without an id.

## Why it waits

These are opt-in checks run by hand, the fixtures are throwaway sessions with `vpfix-` names, and a leak costs a
manual stop. A fix needs a signal handler in each script and cleanup details carried on the fixtures' errors.
