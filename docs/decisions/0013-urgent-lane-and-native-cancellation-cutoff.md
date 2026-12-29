---
id: ADR-0013
status: active
date: 2026-09-28
made-in: "7.2"
supersedes: []
superseded-by:
tags: [delivery, crossing-guard]
---
# Urgent Room queue lane and native cancellation cutoff (M7)

## Context and Problem Statement

Kevin delegated crossing-guard ergonomics and explicitly set native acceptance as too late to recall.

## Decision Outcome

Withdrawal races the broker's synchronous dispatch claim; in-flight or uncertain submissions never return successful
cancellation. Tombstones are terminal, history and dedup identities remain, and no harness queue/history is edited.
SQLite schema version 2 adds the withdrawn state; older service builds cannot open that schema, so downgrade requires
restoring a pre-upgrade backup rather than using the migrated DB.

Urgent messages require a reason, bypass only freshness, and take priority over ordinary broker-pending messages.
FIFO holds within each lane. This is an intentional exception to invariant 4's single FIFO: it does not preempt an
in-flight submission, accepted native message, or human Pause. The dispatcher rechecks the lane head after
asynchronous probing and before claiming submission. The lane is persisted on each new delivery. No promise of
immediate model processing or automatic interruption is made.

An urgent message doesn't reach an agent that is compacting its context. It is accepted, waits until the compaction is over
(or until the room stops waiting for its end), and then goes first. Kevin's own messages wait in the same way. Only a stop
request is delivered during a compaction.

- The surfaces always route agent sends through `guarded_send`. There is no silent fallback to `send` on an older
  service, because an unknown method there is a generic `bad_request`, indistinguishable from a real input error.
- The CLI exits **4** when the guard refused a send (nothing queued) or a withdraw cancelled nothing. This is
  distinct from input errors (2) and service errors (3).

## More Information

The old log gave this record no status line, author or sprint; it is converted as accepted (it shipped in v0.8.0
and invariant 4 cites it). The task is inferred from the old roadmap, whose 7.2 Done-when asked for this ADR.

Decision-makers, as first recorded: Kevin, Astra.

## Changes

- 2026-12-18: an urgent message, and one from Kevin, waits for an agent that is compacting; a stop request doesn't (Kevin's ruling).
- 2026-12-28: the guarded-send rule and CLI exit 4 moved in from ADR-0014, which is retired (Kevin's ruling: retire it if the parts that still apply fit another record).
