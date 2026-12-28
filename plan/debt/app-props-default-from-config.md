---
title: The TUI's App props default from DEFAULT_CONFIG instead of being passed
where: src/tui/app.tsx
source: task 014.01 review
date: 2026-12-28
confidence: 70
revisit-when: when a tunable is found ignored because a caller left its prop out, or the App tests get a shared render helper
---
# The TUI's App props default from DEFAULT_CONFIG instead of being passed

`App` takes its tunables as optional props that default from `DEFAULT_CONFIG` (`historyLimit`, `catchUpMaxPages`,
`panelWidth`, `panelBreakpoint`, `composerMaxRows`, `wheelRows`, and since 014.01 `commandHintDistance`), and
`onLeave` is optional. Kevin's coding standards say every parameter is passed. If `tui-command.ts` stopped passing
one, the build would still pass and the `ROUNDTABLE_*` override would be ignored. Severity: low.

## Why it waits

About 50 `<App` call sites in 16 test files render the component directly. Making the props required means a shared
render helper for those tests first, which is its own change.
