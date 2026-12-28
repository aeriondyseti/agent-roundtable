---
title: The acceptance report has no "received" or "turn start" time for agy
where: scripts/acceptance/agy-fixture.mjs
source: task 008.05 live run
date: 2026-12-18
confidence: 80
revisit-when: an agy delivery is slow or lost in a recorded run, and the report can't say where the time went
---
# The acceptance report has no "received" or "turn start" time for agy

For agy fixtures, the acceptance report shows enqueue and reply times but `—` for "received" and "turn start". The
fixture reads agy's print-mode stream, and a turn that arrives through `agy agentapi send-message` runs without any
`step_update` on that stream. Claude and Codex fixtures read their transcripts, so they have both times.

## Why it waits

Enqueue and reply are enough to show that delivery works and how long it takes end to end. The missing times only
matter when a slow or lost delivery needs explaining.

Suggested fix: read the fixture's own step store (`~/.gemini/antigravity-cli/conversations/<id>.db`, read-only),
as `scripts/acceptance/agy-checks.mjs` does for the `_meta` check, and take the first step after the message.
