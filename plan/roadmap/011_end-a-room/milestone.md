# 011 End a room, and reopen it

Promoted 2026-12-18 on Kevin's direct ask. The gate's seventh answer, the decomposition into tasks, is the
`011.NN_slug.md` files beside this one. Answers 1 to 6 are drafts for Kevin to confirm. Kevin's own rulings are
listed under answer 2; everything marked *(proposed)* is an agent's call that he can change.

The background is `attachments/session-end-spec-2026-09-29.md`, a detailed spec that was never built. This
milestone keeps its design except where it says otherwise.

## 1. The problem, and the evidence

Kevin, 2026-12-18: "I need a way to shut a room down; to declare that the work is done, and clear its state so nobody
thinks that room is still active." He asked for the same thing on 2026-09-29.

Today nothing does that. `roundtable shutdown` and the TUI's `/restart` stop only the service process: participants,
queued messages, pause state and history all stay, and the next client to connect starts the service again
(`ensureService`, `src/ipc/client.ts`). A finished room looks the same as a working one.

## 2. The narrowest behaviour that relieves it

Kevin ends a room, and it stays closed until he reopens it.

Kevin's rulings:

- Only he can end a room (2026-09-29).
- Every agent is removed, and undelivered messages are cancelled (2026-09-29, 2026-12-18).
- The messages stay in the database as the archive, so the room must tell one stretch of work from the next
  (2026-09-29).
- The next stretch starts clean, with nothing carried over; an agent that was removed can join it (2026-09-29).
- An ended room stays closed until he reopens it, and agents can't join before that. The service stops, and anyone
  who looks sees that Kevin closed the room, and when. Old history stays readable (2026-12-18). This replaces the
  2026-09-29 spec's rule that a new empty session opens at once.

A stretch of work from opening to end is called a **pairing session**, to keep it apart from a harness's own
session. Each message belongs to one pairing session.

## 3. Out of scope

Reopening an *old* pairing session to continue it; browsing past sessions in the TUI (the CLI reads them); export;
automatic retention or pruning; scheduled ends, or ends that an agent requests; touching any agent's native session.

## 4. Decisions it touches or supersedes

- ADR-0016 (the registry is the truth for who is in the room; notices; cancelled deliveries keep a tombstone): the
  end uses the same rules. No conflict.
- ADR-0013 and ADR-0015 (delivery lanes, hold and settings): scoped to the current pairing session. Room settings
  and TUI preferences are kept.
- ADR-0008 (the service follows the operating system endpoint): unchanged.
- Suggested record, written only on Kevin's instruction: "Pairing sessions and ending a room". It changes the ledger's
  data shape and what "clear" means, so it looks like a pillar. A draft is on the branch `spec/session-end`
  (`DECISIONS.md`, its ADR-0017).

## 5. New invariants

- At most one pairing session is open. When none is open, the room is closed: it accepts no join and no send, and
  it delivers nothing.
- Nothing queued in one pairing session is ever delivered in another.
- Ending or reopening a room never deletes a message or a delivery.

## 6. Interaction semantics and failure behaviour

- **End.** `/end` in the TUI shows what it will do (members removed, undelivered messages cancelled) and needs a
  second Enter; Esc cancels. `roundtable end` prints the same preview and acts only with `--yes`. The request names
  the pairing session it ends, so a stale confirmation can't end a later one.
- **Farewell** *(proposed, from the 2026-09-29 spec)*. Each agent gets one last notice that Kevin ended the room, that
  it was removed, and that no reply is needed. This costs each agent one turn. The end waits a bounded time for it.
- **Closed.** A join, send, rename or kick is refused with `room_closed`, which says who closed the room and when, and
  that only Kevin can reopen it. `roundtable who` and the TUI show "closed by Kevin" with the date instead of an
  empty room. A service started by such a lookup runs no delivery and no monitoring, and stops once no client is
  connected *(proposed)*.
- **Reopen.** `/reopen` in the TUI, or `roundtable reopen`, human only. It starts a new, empty pairing session.
- **Failure.** The end is a durable intent with phases, so a crash or restart partway finishes it exactly once, with no
  second farewell. A delivery already handed to a harness keeps its observed result, `uncertain` included. An old
  service binary refuses the new ledger version instead of misreading it.
