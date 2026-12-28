---
title: The parting line can state a room state from before a reconnect
where: src/tui/parting.ts, src/tui/state.ts
source: task 014.01 review
date: 2026-12-28
confidence: 80
revisit-when: when someone gets a wrong parting line, or the view gains a flag for "confirmed since the last connect"
---
# The parting line can state a room state from before a reconnect

After a reconnect the view reads `connected` before the new snapshot arrives, and a failed reload sets only a notice.
`roomAtLeave` then trusts the pairing session from before the outage. If the room was closed or reopened during the
outage and Kevin leaves before a successful reload, the terminal's parting line names the old state. Severity: low:
one wrong line at exit, in a short window.

## Why it waits

The view has no flag that says the session was confirmed after the latest connect (`loaded` is never reset, and
`notice` has other uses). A fix adds one to `state.ts`, cleared on any status that isn't `connected` and set by a
snapshot or `session.updated`, and must handle a load that started before the disconnect and lands after it.
