---
title: Small viewports crop overlays without a "more" marker
where: src/tui/app.tsx
source: task 6.18 review (lean)
date: 2026-09-28
confidence: 40
revisit-when: when the activity pane or the empty state is seen cropped on a short terminal, or the next task touches `EmptyState`
---
# Small viewports crop overlays without a "more" marker

In a very small viewport (2 or 3 rows: a 12-row terminal plus banner or feedback), the empty state and the
load-failed notice crop their content with no "more" marker. The activity pane marks a cut header, but has no room to
say how many lines are below. The other overlays do announce it. Severity: low. Source: `git show v0.9.0:reviews/6.18.md`.

## Why it waits

Pre-existing (they cropped under the old 3-row floor too), and only on minimum-size terminals.

Suggested fix: give `ActivityPane`'s header and `EmptyState` the pager treatment (`pageOf` in `src/tui/overlay.ts`).
