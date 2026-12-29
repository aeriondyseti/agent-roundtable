---
title: The mono parameter is no longer used by the bar renderers
where: [src/tui/topbar.ts, src/tui/sidepanel.ts]
source: task 6.8 review (lean)
date: 2026-09-28
confidence: 30
revisit-when: the next renderer cleanup in `src/tui`
---
# The mono parameter is no longer used by the bar renderers

`mono` is no longer used by `participantChip`, `participantLines`, `accountSegments` or `sidePanelLines`: the `!`
marker now shows in every theme. Task 014.06 changed both signatures (0da28f3) and left `mono` in place, so the
parameter is unused now too. Severity: low. Source: `git show v0.9.0:reviews/6.8.md`.

## Why it waits

Harmless; removing it touches many call sites and tests.

Suggested fix: drop the parameter in the next renderer cleanup in `src/tui` (`src/tui/topbar.ts:64`,
`src/tui/sidepanel.ts:215`).
