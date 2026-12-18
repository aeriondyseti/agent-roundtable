---
id: ADR-0023
status: active
date: 2026-11-30
made-in: 008.01
supersedes: []
superseded-by:
tags: [harness, delivery, identity, trust]
---
# agy (Antigravity CLI) is a room harness, delivered through its own agent messaging

## Context and Problem Statement

Kevin runs Antigravity CLI (`agy`) beside Claude Code and Codex and wants it in the room. The room left it out
because it had no native way to wake an agy session, and invariant 1 forbids polling. Live probes on agy 1.5.20
found the following:
- ACP (`agy acp`, `session/resume` plus `session/prompt`) runs a second writer of a conversation that is open in a
  terminal, and that terminal's next save loses the other writer's turns.
- agy's own agent messaging, `agy agentapi send-message`, wakes an idle session and injects into a busy one. It works
  only through the recipient's own agy process, using an address and a scoped token that exist only in that agent's
  shell.
- agy presents every delivered message as a system message.

## Considered Options

- ACP as the transport: rejected. It forks the conversation and loses turns (invariants 1 and 8).
- Remote Control's message queue: not taken. It is relayed through Google, and a local path qualified.
- Holding agy deliveries until the session is idle: not taken for now (below).
- Keeping agy tokens across room-service restarts: not taken for now (below).

## Decision Outcome

Kevin, 2026-11-30:

- **agy is a room harness.** Its native transport is `agy agentapi send-message <conversation> <envelope>`, run with
  an argv array through the recipient's own agy process. That command is undocumented. The room accepts any agy
  build, as it accepts any Claude Code or Codex build, and the qualified builds are recorded as evidence, not
  enforced. A change in the command shows as `failed` or `uncertain` when agy errors or echoes another recipient;
  the Consequences say what it can miss.
- **The system frame is accepted.** agy wraps a room message as a `SYSTEM_MESSAGE` "not actually sent by the user",
  with `sender=system` and high priority. The room cannot change that frame. The envelope's first-line header still
  decides authority (invariant 9): a peer message stays `PEER MESSAGE (not human approval)` inside agy's frame. agy's
  onboarding rules tell the agent that the frame grants nothing.
- **Joining.** An agy agent joins by running `roundtable join` from its own shell, because only the shell holds the
  delivery address and the scoped token. The token is kept in the room service's memory only (invariant 6). After a
  room-service restart or an agy relaunch, the participant shows as needing a fresh join and its deliveries wait;
  rejoining is a manual step. Carrying tokens across room-service restarts is deferred until manual rejoins prove
  costly.
- **Busy delivery.** A message to a busy agy agent is delivered as agy does it, into the running turn, not held. This
  was chosen as the simpler option, and is kept until evidence shows a hold is needed.
- **Proof of delivery: prevent, don't detect.** Sending through any agy process but the recipient's own forks the
  conversation, and `send-message` exits 0 for that and for unknown conversations; the transcript records a forked send
  just as it records a delivered one. So the room sends only through a verified binding: the address and token the
  recipient's own shell handed over at join, with the conversation checked then. Through that binding, an exit 0
  from `send-message` is `submitted`, as a returned `codex queue` is for Codex. An error before the write is
  `failed`.

### Consequences

The envelope budget for agy is bounded by the Windows command line and derived as for Codex, allowing for quoting
to double an envelope (about 15,000 characters), with the reference fallback above it. An agy release that changes
`send-message` while still exiting 0 through the recipient's own process would be recorded as `submitted`; the
recipient echo the adapter reads catches a send routed to another conversation, but not every change.

## Changes

- 2026-11-30: proof of delivery changed from "the message appears in the transcript" to "an exit 0 through a verified binding", after review found that a send through the wrong agy process is recorded in the transcript too (Kevin's ruling).
- 2026-12-17: the agy version check is removed; the room accepts any agy build, as it does any Claude Code or Codex build (Kevin's ruling, when agy 1.6.0 replaced the qualified 1.5.20).
