---
title: A delivery token covers only the messages it carries, not the review before it
where: src/core/ledger/inbox.ts
source: sprint/7.7-token review (Astra's branch, lean gate); moved from the idea of the same name at Kevin's word, 2026-12-28
date: 2026-09-28
confidence: 50
revisit-when: agents are seen re-reviewing or re-baselining history they already covered, or the crossing guard is next changed
---
# A delivery token covers only the messages it carries, not the review before it

Native envelope tokens cover only the messages they carry. `envelopeToken` issues a token with `covered` set to the
delivered message ids and `exempted` empty (`src/core/ledger/inbox.ts:53-57`). So an agent that reviewed history
explicitly, or recorded a baseline, and then receives a native delivery gets no credit for that earlier review from the
envelope token. The branch `sprint/7.7-token` (f9a669f) carried explicit review into these tokens, but neither branch
is in this repository, so the fix has not shipped. That branch's review fixed four other findings (a fresh child token
per envelope, a union with the previous frontier, wording, and the upgrade seed); those fixes are historical, and any
new implementation must recheck them against current `main`.

This is a different case from `baseline-skip-only-in-token.md`. That item covers opening the inbox with no token at all
(`src/core/ledger/inbox.ts:87-88`), which returns the whole history. This item covers a fresh delivery token, issued
after a message arrives, losing the prior explicit review and baseline coverage of the same binding. Astra saw it in the
room: a reply sent with its delivery token brought back 15 older items. Fable saw it too: a reply sent with a delivery's
own token was refused first on four replies, each time for messages Fable had already answered or acted on. By the
fourth refusal the message re-sent the full text of seven handled messages. Fable now carries the cumulative token from
`roundtable_inbox` or the last refusal instead. This matches the revisit trigger: agents re-reviewing history they
already covered.

Any fix must keep coverage scoped to the same binding and pairing session, preserve partial review boundaries, and
never treat delivery alone as review.

## Why it waits

The shipped wording tells agents what to keep, and the fix changes the token rules in the crossing guard. It needs the
combined `sprint/7.7` wording to match.

Suggested fix: carry explicit review and baseline state into envelope tokens, as `sprint/7.7-token` did, never giving a
token credit for native delivery alone. Then update the `sprint/7.7` MCP and tool wording to match, and run the
combined suite.

Related: `plan/milestones/017_inbox-review/017.01_baseline-skip-only-in-token.md` (the cold inbox case). The history below is the original idea,
moved here with its review table and `attachments/CROSSING-GUARD-SPEC.md`.

## History

Was task 007.07, started and on hold since 2026-09-28. At grooming on 2026-11-30 Kevin moved it to Ideas: fable's wording
(`sprint/7.7`) was re-applied on the trunk then, and Astra's token fix (`sprint/7.7-token`) waited there. Neither branch is in this repository, and neither is merged. The original two branches, both cut from v0.8.1 (`388e524`):

- `sprint/7.7` (4c01ce7, fable): the baseline result, the `roundtable_inbox` description and the room skill tell an agent
  to keep the snapshot token a baseline returns, since the skip lives only in that token.
- `sprint/7.7-token` (f9a669f, Astra): carry explicit inbox review into delivery tokens, so later native envelope
  tokens inherit explicit review and baseline state.

### Done when, if promoted

Taken from the branches' own records, for Kevin to confirm. The first line, the wording, is done on the trunk.

- [ ] Envelope tokens inherit explicit review and baseline state, never credit for native delivery alone
  (`sprint/7.7-token`)
- [ ] `sprint/7.7`'s MCP and tool wording is updated to match the token branch, and the combined suite passes

### Notes

- `sprint/7.7` adds a row to the old debt ledger. Filed on the trunk with its wording, at grooming on 2026-11-30, as
  `plan/milestones/017_inbox-review/017.01_baseline-skip-only-in-token.md`. Its text:
  a baseline's exemption exists only in the token it returns, so an agent that loses it (between shell calls, for
  example) gets its whole history back from a cold `roundtable inbox` and must record another audited baseline (Claude
  recorded three). Confidence 50, severity medium; behaviour as designed for v0.8.1. Suggested fix: a cold
  `roundtable_inbox` starts from the binding's latest explicit baseline (a durable per-binding pointer, separate from the
  display snapshot; a guarded send still needs the token it supplies; messages after the cutoff stay uncovered),
  covering restart and rebind.

### Review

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
