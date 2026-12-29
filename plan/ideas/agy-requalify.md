---
title: Requalify agy
raised-by: Kevin
date: 2026-12-28
trigger: Kevin picks agy work back up
---
# Requalify agy

Task 009.02, planned under milestone 009 (harness-update probes, finished 2026-12-29; its work is in `CHANGELOG.md`), moved to ideas on Kevin's word on
2026-12-28, when he deferred agy work. It was planned to depend on 008.04 and 009.01 and to cite ADR-0023. The
survey and probes moved with it, into `agy-requalify/attachments/` beside this file.

## Scope

The agy checks in the same command, built from 008.01's probes (`agy-requalify/attachments/probes/`, moved here with this idea):
idle wake and busy delivery through the recipient's own process; a send through another process is never used;
the join handoff (the address, the version field it still requires, and the session's own language server confirming
the conversation); `GetConversation` liveness; the envelope budget after quoting. The report says whether a new agy
build behaves as the last qualified baseline did (agy 1.6.0, 008.05's live checks), from reply evidence and the echoed
recipient, never from an exit 0 alone. It is evidence for Kevin and gates nothing: the room accepts any agy build
(ADR-0023).

## Done when

- [ ] the command requalifies agy against throwaway agy sessions, with no keystrokes into any window
- [ ] the report says, for a given agy build, whether each ADR-0023 assumption still holds
- [ ] no agy token is written anywhere the report or its evidence can reach
- [ ] review complete; every confirmed finding fixed
- [ ] full check green
- [ ] recorded: CHANGELOG lines under Unreleased, debt, design and rules

## Amendments

### 2026-12-28: no version check to requalify (Kevin's word)

008.05 removed the agy version check on Kevin's ruling of 2026-12-17 (ADR-0023, Changes). Kevin, 2026-12-28: make the
amendments this needs. No Done-when line changes.

- Dropped: checking a version check at the join, and a report that lets Kevin add a build to the qualified versions.
- Changed: the report compares a new agy build with the last qualified baseline, as evidence only.
- Changed: the probes' path, after milestone 008 finished.
- Changed: Notes name 008.05's headless fixture, which settles how a run opens and prompts a throwaway agy session.

## Notes

008.01 drove agy through its TUI; a requalify run needs a scripted way to open and prompt a throwaway agy session.
008.05 built one: `scripts/acceptance/agy-fixture.mjs` hosts a headless agy fixture in print mode (stream-json), and
`smoke-agy.mjs` and `agy-checks.mjs` ran on it live on agy 1.6.0 (2026-12-18), the last qualified baseline. Start from
those. 008's task files, with the desktop-input lessons in 008.01's Notes, are in git:
`git show 8535c43:plan/milestones/008_agy-harness/008.01_agy-transport-and-identity.md`.

## Evidence

| Check | Command or step | Commit | Result |
| --- | --- | --- | --- |

## Review
