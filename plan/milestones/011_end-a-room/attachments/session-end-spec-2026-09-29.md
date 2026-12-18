# Session-end spec, draft 2 (2026-09-29), kept as background

This is `docs/SESSION-END-SPEC.md` from the unmerged branch `spec/session-end`, word for word after this note, apart from docs-check markers. It <!-- docs-check-ignore -->
predates the rename, so `room`, `.room/` and `room_join` mean `roundtable`, `.roundtable/` and `roundtable_join`.
Where it and `milestone.md` differ, `milestone.md` wins; the main difference is that an ended room now stays closed
until Kevin reopens it.

---

# Room pairing sessions: ending a session (Milestone 9)

Status: **draft 2, proposed** (Claude owns this spec; Astra to cross-review and agree the ownership in §7). Sources:
- Kevin, 2026-09-29: a feature that ends a room session, clearing the history and kicking all active members.
  Follow-up decisions: keep the ended session's history as an archive; **only Kevin** can end a session; the next
  session is a **clean start** with no effect carried over (a removed agent can simply rejoin).
- Kevin, 2026-09-29 (refinement): the messages stored in the database serve as the archive; what is needed is a way to
  tell one **room pairing session** from the next.

Draft 2 replaces draft 1's separate archive directory (`VACUUM INTO` copy, manifest, transcript) and history wipe with
session tagging in the one ledger. Calls marked *(proposed)* are Claude's product defaults for points Kevin didn't
specify; each can be changed.

**Terminology.** A **pairing session** is the room's own period of collaboration, from a start to an end. It is not a
harness session: `session_id` in `session.toml` stays the native Claude/Codex session of one participant. In code the
room's identifier is always `pairingSessionId` (`pairing_session` in SQL), never a bare `sessionId`.

## 1. Principles

- **Human only.** Ending is a human operation (`requireHuman`: TUI or CLI clients, never MCP). No agent can end,
  propose or vote to end a pairing session.
- **The ledger is the archive.** Messages and their deliveries are never deleted or moved. Each belongs to exactly
  one pairing session; ending a session closes it and opens the next. Past sessions stay readable by id.
- **Clean start.** The live room shows only the current pairing session. The new session inherits no members,
  participant rows, aliases, kick proposals or intents, inbox snapshots/baselines, crossing records, observer cursors,
  pause state or stop request, and nothing queued in the old session is ever delivered in the new one. Any agent,
  including one that was removed, joins with `room_join` like a first join. There are no rejoin blocks.
- **Room configuration is not session state.** `.room/settings.json` and `.room/tui.json` are kept. <!-- docs-check-ignore -->
- **Hands off the harnesses** (invariant 8). Ending removes room registrations only; agents' native sessions keep running.
- **Honest state.** Undelivered deliveries are closed with a visible `session_end` tombstone, never resent; uncertain
  attempts stay uncertain. Nothing is reported that wasn't observed.
- **Crash-safe and single-shot.** An end is a durable intent that completes exactly once, including across a service
  restart, and never ends the *next* pairing session by mistake.

## 2. Pairing sessions in the ledger (schema v3)

- New table `pairing_sessions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE, started_at, ended_at NULL,
  ended_by NULL)`. Exactly one row has `ended_at IS NULL`: the current session. Ids are opaque (`ps-<time36>-<uuid8>`);
  surfaces show them as "session N" using `seq`.
- `messages` gains `pairing_session TEXT NOT NULL`, stamped at enqueue with the current session (in the same
  transaction). Deliveries belong to their message's session.
- Dedup uniqueness becomes `(pairing_session, sender_scope, client_key)` so a client key reused in a later session is
  not deduplicated against the old one.
- **Migration 2→3** (one transaction): create the table, insert session 1 with `started_at` = the earliest message time
  (or now), stamp every existing message with it, and rebuild the unique index. A pre-M9 binary refuses a v3 ledger
  through the existing `user_version` guard, which is safe.
- **Scoping:** every live read is filtered to the current session: `read`, `subscribe` replay, `deliveries`, TUI
  history, inbox coverage and snapshots, guarded send freshness, stop-request lookup and the dispatcher's queue. Past
  sessions are read only through explicit, read-only history calls (§5).
- Message `seq` keeps increasing across sessions, so ids and seqs are never reused.

## 3. The end operation

IPC method `end_session { pairingSessionId, clientRequestId }`, human only. `pairingSessionId` must be the current
session, or the call is refused with `session_changed` (a stale or repeated confirmation never ends the new session). A
retry with the same `clientRequestId` returns the original outcome.

Order (all under the service's mutating queue):

1. **Intent.** In one transaction: check the id, write a durable `session_end` intent into `room_state`
   (`{pairingSessionId, requestedAt, clientRequestId, phase: 'draining'}`), and hold every queued, non-in-flight
   delivery (as pause does). From here new sends, joins, renames, kicks, withdraws and guarded sends are refused with
   `session_ending`.
2. **Farewell notice** *(proposed)*. One `ROOM NOTICE` to every registered agent: "Kevin ended this room pairing
   session. Your registration was removed; nothing further will be delivered from this session. To take part in the
   next session, call room_join." Exempt from the hold (like a stop request) and delivered natively, so nobody polls.
   The end waits for each notice attempt's result, bounded by `ROOM_SESSION_END_NOTICE_MS` (default 5000); an attempt
   still in flight at the bound stays `uncertain`. This never blocks the end.
3. **Drain.** Wait for every other in-flight attempt to reach a result (bounded by the adapters' own timeouts).
   Queued and held deliveries are not sent.
4. **Clear membership.** Remove every participant section from `session.toml` under the registry lock (atomic
   replace; the file stays valid). Set `phase: 'registry_cleared'`.
5. **Close and open.** In one transaction:
   - withdraw every remaining queued/held delivery of the ended session with `withdrawalCause: 'session_end'`;
   - set `ended_at`/`ended_by = 'human'` on the ended session and insert the new one;
   - delete the operational (non-history) rows: `participants`, `participant_aliases`, `kick_proposals`,
     `human_kick_intents`, `crossing_records`, `crossing_display`, `usage_cursors`;
   - reset `room_state` to unpaused with no stop request; clear the intent.
6. **Announce.** Emit `session.ended { endedPairingSessionId, pairingSessionId, counts }`, then `participant.removed`
   for each removed name (still the single emitter path), then `room.updated`. Return the same data to the caller.

**Recovery.** At startup, before the dispatcher runs, a leftover intent resumes from its phase: `draining` at step 3 (no
second notice), `registry_cleared` at step 5. Each step is idempotent.

**Afterwards.** An agent whose binding was removed gets the ordinary "not joined" error, with the hint "The room pairing
session was ended; call room_join to join the new session." Inbox tokens from an ended session are refused as
`session_changed`, never silently accepted.

## 4. Retention

Everything stays in `.room/room.db` indefinitely *(proposed)*; nothing prunes old sessions. Growth is logged as tech <!-- docs-check-ignore -->
debt, to revisit if the ledger becomes large. Peer tokens are never persisted (invariant 6), so history holds no secrets.

## 5. Surfaces

- **TUI:** `/end`. The first Enter shows: "End session N: remove M members (names); K undelivered will be closed, not
  sent. History stays in the room database. Enter again to end, Esc to cancel." It uses the existing `pendingConfirm`
  flow (as `/restart` does) and sends the session id it displayed. While ending, the status row reads "Ending
  session… waiting for N in-flight deliveries". On `session.ended` the conversation view resets (the reducer is
  cleared and `lastSeq` rebased) and one note reads "Session N ended · session N+1 started". The header shows the
  current session number. Chips and panels empty.
- **CLI:** `room end` prints the preview and acts only with `--yes` (exit 4 without it). `room sessions` lists pairing
  sessions (number, id, started, ended, message count, members seen). `room read --session <N|id>` reads a past
  session's history, read-only. The human-only gate applies as for `pause`/`shutdown`.
- **MCP:** no end tool. `room_who` reports the current pairing session. `session_ending` and `session_changed` carry
  plain-language hints. The room skill and ONBOARDING explain that a pairing session can end and how to rejoin.
- **Tombstones:** deliveries closed by an end render as "not sent: session ended" in `room sessions`/`read --session`
  output and `/detail` of history (only reachable for past sessions).

## 6. Out of scope (for IDEAS.md)

Browsing past sessions inside the TUI; resuming or reopening an ended session; exporting a session; automatic
retention/pruning; scheduled or agent-requested ends.

## 7. Ownership *(proposed; to agree with Astra at the M8→M9 boundary)*

Following the M7/M8 split:
- **Astra, core (9.1):** schema v3 (`pairing_sessions`, message stamping, dedup scope, migration), current-session
  scoping of every live read, the `end_session` operation with intent, notice, drain, registry clear, close/open and
  recovery; IPC contract; `session_ending`/`session_changed` errors; the `session_end` withdrawal cause.
- **Claude, surfaces (9.2):** TUI `/end` with preview, progress, view reset and session number; CLI `room end`,
  `room sessions`, `room read --session`; MCP hints and `room_who` session; notice text; skill, ONBOARDING and README.
- Contracts (`src/contracts/`) are changed by the core owner with a heads-up; Claude cross-reviews core, Astra
  cross-reviews surfaces. One combined release, **v0.10.0**.

## 8. Acceptance

- **Authority:** an MCP (agent) `end_session` is refused; TUI and CLI (human) succeed; a stale id is refused with
  `session_changed`; a repeated `clientRequestId` returns the first outcome.
- **History kept:** after an end, every message and delivery of the ended session is still in the ledger, unchanged
  except queued/held deliveries now withdrawn with `session_end`; `room read --session` shows it in full.
- **Clean start:** the live room shows no old messages; the registry has no participants; operational tables are empty;
  the room is unpaused; settings and TUI prefs unchanged; a removed agent rejoins with `room_join` and sends and receives
  normally; old inbox tokens are refused; nothing queued in the old session is ever delivered; a client key reused in
  the new session is not deduplicated against the old one.
- **Migration:** a v2 ledger with history upgrades to v3 as session 1 with all messages stamped and dedup preserved.
- **Crash safety:** fault injection at each phase boundary, then restart, completes the end exactly once with no second
  notice and no lost history.
- **Honest delivery:** in-flight attempts finish with their observed result; farewell notices record their observed
  outcome (`uncertain` at the bound).
- **Surfaces:** TUI preview, confirm, cancel, progress and reset; CLI `--yes` gate, `room sessions`, `read --session`; MCP
  hints; no harness session touched (fake adapters).
- `npm test` green, including a fixture integration test: two agents and the human, end, rejoin, send.
