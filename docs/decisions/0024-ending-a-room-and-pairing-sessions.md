---
id: ADR-0024
status: active
date: 2026-12-18
made-in: trunk
supersedes: []
superseded-by:
tags: [lifecycle, ledger]
---
# Only Kevin ends a room; it stays closed until he reopens it, and its messages are kept

## Context and Problem Statement

Kevin needs to declare that a room's work is done and clear its state, so that nobody thinks the room is still active.
Stopping the service doesn't do that: participants, queued messages and history stay, and the next client starts the
service again.

## Considered Options

- Open a new, empty session as soon as one ends. Rejected by Kevin: the room would look empty, never closed.
- Delete the history, or copy it to a separate archive and wipe the ledger. Rejected by Kevin: the stored messages are
  the archive.
- One database file per stretch of work. Rejected: more moving parts for the service, the TUI and the observers.
- Start message numbers again in each stretch. Rejected: a client that lags behind could confuse two of them.

## Decision Outcome

- **A room's work is divided into pairing sessions.** A pairing session runs from the room's opening to its end. The
  name keeps it apart from a harness's native session. Every message belongs to exactly one, and at most one is open.
- **Only Kevin ends or reopens a room,** from the TUI or the CLI. Agents can't end it, propose it or vote on it. The
  request names the pairing session it ends, so an old confirmation can't end a later one.
- **A room ends only when its agents are settled.** An agent that is seen working, waiting for an approval in the middle of
  a turn, or compacting its context holds the end, and the refusal names it. Kevin settles a room with a pause, or kicks an
  agent that never stops. An agent that isn't running, or whose state can't be read, doesn't hold it.
- **Ending clears the room, not the record.** Every agent is removed from the registry, undelivered messages are
  cancelled with a visible tombstone and never sent, and pause, proposals and inbox state are cleared. No message or
  delivery is deleted. Past pairing sessions stay readable. Room settings and TUI preferences are kept.
- **Each agent gets one farewell notice:** this room session is over; continue working in your own harness until you
  are asked to join again. Agents' native sessions are never touched.
- **An ended room is closed.** The service stops. The room accepts no join and no send, delivers nothing, and shows
  that Kevin closed it and when. It stays closed until he reopens it.
- **Reopening starts clean.** A new, empty pairing session opens with nothing carried over. An agent that was removed
  can join it.
- **An end completes exactly once,** even if the service crashes partway.

### Consequences

The ledger's format changes, so a service build from before this decision refuses to open the new ledger. The ledger
grows without limit; nothing prunes old pairing sessions.

## Changes

- 2026-12-18: an end waits until every agent is settled, which includes not compacting (Kevin's ruling).
