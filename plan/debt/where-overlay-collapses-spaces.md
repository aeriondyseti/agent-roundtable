---
title: /where shows a path with two spaces in a row as one space
where: src/tui/app.tsx (whereRows), src/tui/format.ts (wrapRows)
source: task 014.05 review
date: 2026-12-28
confidence: 55
revisit-when: when a room or worktree path has consecutive spaces, or the TUI gains a wrapper that keeps text exactly
---
# /where shows a path with two spaces in a row as one space

`/where` wraps each line of `roundtable where` with the prose wrapper, which draws a run of spaces as one space. A
folder named `two  spaces` is shown as `two spaces`, which is a different path; the CLI prints it exactly. A mouse
copy from the overlay still gives the original text. Severity: low.

## Why it waits

Such paths are rare, and the fix is a wrapper that breaks long text without touching its spaces, which the TUI
doesn't have yet.
