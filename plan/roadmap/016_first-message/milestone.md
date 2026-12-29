# 016 A first message with a launch

Promoted 2026-12-28 on Kevin's word. The gate's seventh answer, the decomposition into tasks, is the `016.NN_slug.md`
file beside this one, with testable Done-when lines; its status is in its frontmatter.

This is the third of three milestones Kevin split one plan into on 2026-12-28: the project as the room (014),
starting an agent from the room (015), then this one. Before it starts, its task is sized again against the limit of
499 lines of code, tests and fixtures, and split with Kevin where it would cross it.

## 1. The problem, and the evidence

Kevin, 2026-12-28, in the room, wants to give a new agent its role in the command that starts it:

```
/start claude "note-taker" --model haiku --message "You take notes and documentation. You do not edit code."
```

Without it he waits for the join and then types the message.

## 2. The narrowest behaviour that relieves it

`--message "<text>"` on `/start` and `roundtable start`. The room holds the text with the pending launch and sends it
once, as Kevin's message, after it confirms that launch's own join.

## 3. Out of scope

- A message read from a file (`--file`), until Kevin asks for it.
- A message per agent for several agents in one command (the idea `start-several-agents`).
- Keeping a pending message across a room-service restart: pending launches are in memory only.

## 4. Decisions it touches or supersedes

- ADR-0026 (launching from the room) and ADR-0024 (pairing sessions): a held message never crosses into another
  pairing session.
- ADR-0013 and ADR-0015 (lanes, the hold and batching): once the message is sent, it is an ordinary human message.

No conflict with a rule in force.

## 5. New invariants

None. Invariants 2 and 4 apply from the moment of the send: one delivery, one owner, persisted before it is
acknowledged. Invariant 11: nothing held for a launch crosses into another pairing session. Invariant 3: before the
join the message is "waiting for the join", never "queued" or "sent".

## 6. Interaction semantics and failure behaviour

- The text is kept exactly and shown as waiting on the pending row.
- It is sent once, after the room confirms this launch's join, and only to the session whose join completed the
  launch.
- It is dropped, with a visible notice that shows its text, and never sent later, when the join is never confirmed,
  when the room ends first, and when the room service restarts while the launch is pending.
- It is never sent to another session that took the name first, that reused the name after a timeout, or whose
  delayed automatic join arrives after the room was ended and reopened.

## Amendments

### 2026-12-28: development and planning paused (Kevin's word)

Kevin, 2026-12-28, relayed by liaison: "Oh, pause those instead. Can we finish M009 without my live presence?" Liaison
reads "those" as the launch work, milestones 015 and 016. Development and planning here are on hold until Kevin
approves them. Nothing in the milestone's tasks or answers changes.
