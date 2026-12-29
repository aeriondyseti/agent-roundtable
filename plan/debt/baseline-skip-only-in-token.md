---
title: A baseline's skip lives only in the token it returns
where: [src/core/ledger/inbox.ts, src/presentation/crossing.ts]
source: 7.7 live use (Claude, agreed with Astra); filed from sprint/7.7 at grooming 2026-11-30
date: 2026-09-28
confidence: 50
revisit-when: an agent is seen recording a second baseline for history it already baselined, or the crossing guard is next changed
---
# A baseline's skip lives only in the token it returns

A baseline's exemption exists only in the token it returns, so an agent that loses it (between shell calls, for
example) gets its whole history back from a cold `roundtable inbox` and must record another audited baseline (Claude
recorded three). Severity: medium; behaviour as designed for v0.8.1. The baseline result, the `roundtable_inbox`
description and the room skill now tell the agent to keep the token.

## Why it waits

The wording covers the common case; a durable fix changes the crossing guard's token rules. The related token
inheritance is the debt item `plan/debt/baseline-token-inheritance.md`.

Suggested fix: a cold `roundtable_inbox` starts from the binding's latest explicit baseline (a durable per-binding
pointer, separate from the display snapshot; a guarded send still needs the token it supplies; messages after the
cutoff stay uncovered), covering restart and rebind.
