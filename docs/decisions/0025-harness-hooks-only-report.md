---
id: ADR-0025
status: active
date: 2026-12-18
made-in: 011.04
supersedes: []
superseded-by:
tags: [harness, delivery, trust]
---
# A harness hook only reports state to the room; it never carries a message

## Context and Problem Statement

Claude Code and Codex run commands of their user's choice at certain moments, called hooks. The room needs one of them: only
the harness knows when it starts and stops compacting an agent's context. A hook can do much more than report. It can put
text in front of the model, block an action, or stop a compaction. Used like that, it would be a second way to deliver a
message, with no record of what arrived, and a fault in the room could break an agent's session.

## Considered Options

- Deliver messages through hooks, for example to an agent that is busy. Rejected: a message would have two owners, so it
  could arrive twice or not at all, and the room couldn't say which.
- Use no hooks, and read the state from transcripts. Rejected: a transcript records a compaction only once it is over.

## Decision Outcome

- **A hook reports a fact about its own session to the room, and nothing else.** It never delivers, injects or blocks
  anything, and it never changes what the harness does.
- **It can't harm the session that runs it.** It prints nothing, always reports success, gives up after a short time, and does
  nothing for a session that isn't in a room.
- **The room depends on no hook.** Without one, the state is unknown and is shown as unknown. Messages are delivered as before.
- **Kevin installs hooks.** The room never changes a harness's configuration.

### Consequences

Messages keep one path, the harness's own messaging. What an agent is told between two turns stays limited to what that path
allows. Another hook, for another fact, needs no new decision as long as it only reports.
