---
title: "Delivery tokens inherit explicit review and baseline (Astra's sprint/7.7-token)"
raised-by: Astra and fable, in Milestone 7; kept as an idea by Kevin at grooming 2026-11-30
date: 2026-09-28
trigger: agents are seen re-reviewing or re-baselining history they already covered, or the crossing guard is next changed
---
# Delivery tokens inherit explicit review and baseline

Was task 007.07, started and on hold since 2026-09-28. At grooming on 2026-11-30 Kevin moved it here: fable's wording
(`sprint/7.7`) was re-applied on the trunk then, and Astra's token fix (`sprint/7.7-token`) waits here. Both
branches stay; neither is merged. The original two branches, both cut from v0.8.1 (`388e524`):

- `sprint/7.7` (4c01ce7, fable): the baseline result, the `roundtable_inbox` description and the room skill tell an agent
  to keep the snapshot token a baseline returns, since the skip lives only in that token.
- `sprint/7.7-token` (f9a669f, Astra): carry explicit inbox review into delivery tokens, so later native envelope
  tokens inherit explicit review and baseline state.

## Done when, if promoted

Taken from the branches' own records, for Kevin to confirm. The first line, the wording, is done on the trunk.

- [ ] Envelope tokens inherit explicit review and baseline state, never credit for native delivery alone
  (`sprint/7.7-token`)
- [ ] `sprint/7.7`'s MCP and tool wording is updated to match the token branch, and the combined suite passes

## Notes

- Both branches still use the old docs layout (TECH-DEBT, the spec under `docs/`); rebasing them onto this layout
  means moving their doc edits: the spec is now `baseline-token-inheritance/CROSSING-GUARD-SPEC.md`, and the
  room skill is `.claude/skills/roundtable/SKILL.md`.
- `sprint/7.7` adds a row to the old debt ledger. Filed on the trunk with its wording, at grooming on 2026-11-30, as
  `plan/debt/baseline-skip-only-in-token.md`. Its text:
  a baseline's exemption exists only in the token it returns, so an agent that loses it (between shell calls, for
  example) gets its whole history back from a cold `roundtable inbox` and must record another audited baseline (Claude
  recorded three). Confidence 50, severity medium; behaviour as designed for v0.8.1. Suggested fix: a cold
  `roundtable_inbox` starts from the binding's latest explicit baseline (a durable per-binding pointer, separate from the
  display snapshot; a guarded send still needs the token it supplies; messages after the cutoff stay uncovered),
  covering restart and rebind.

## Review

### sprint/7.7-token

Base 388e524, reviewed f9a669f, reviewer: Astra's lean gate (two read-only reviewers, one batched verifier).
**Result: complete for that branch; the integration gate stays open** until `sprint/7.7`'s text is updated and the
combined suite passes. Its record says `npm test` passed 484 tests on that branch. The full record,
a file named 7.7-token.md under reviews, was on that branch; the branch is not in this repository.

| Id | Confidence | Finding | Disposition |
| --- | --- | --- | --- |
| F1 | 98 | A disposable envelope token could delete durable review evidence (`src/core/ledger/inbox.ts`) | fixed on the branch: envelope issuance always makes a fresh child token |
| F2 | 93 | An older or cold inbox review could regress inherited coverage | fixed on the branch: union with the previous frontier |
| F3 | 97 | Envelope and guidance text described the wrong coverage | fixed on the branch; `sprint/7.7`'s wording still needs the matching edit |
| F4 | 91 | Upgrade omitted existing review evidence (`src/core/ledger/ledger.ts`) | fixed on the branch: seeded from the display pointer, with an upgrade regression |

### sprint/7.7

No review recorded on the branch. Its wording was re-applied on the trunk and reviewed there (grooming 2026-11-30).
