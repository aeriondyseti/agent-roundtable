# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Releases up to 0.9.0 were written up from the tags and their merged records when the changelog was created on
2026-11-03. Versions `0.0.1`–`0.0.23` each count one merged sprint; from `0.1.0` to `0.9.0` the minor rose for
each feature-sized release (Milestone 6's features, then Milestones 7 and 8) and the patch for follow-ups. Neither
scheme is semver; versions follow semver from the next release.

## [Unreleased]

## [2.1.1] - 2026-12-29

### Changed

- A reply sent with a delivery's own token is no longer refused over messages the agent already reviewed. The token
  now covers that delivery and the agent's confirmed review: inbox pages returned to it, skips it asked for, and tokens
  of ordinary sends that went through (an urgent send confirms nothing). A message that arrived since, and one never reviewed, still stop the reply and are named.
  The envelope's `snapshot:` line says so. Copies of the room skill in other repos keep the old wording until they are
  copied again; agents that follow it still work (017.03).
- The room keeps confirmed inbox coverage across pages and successful guarded sends, even when an agent uses
  an older snapshot. Upgrading the ledger backs it up first. If either step fails, startup stops (017.02).
- The top bar shows a dim `inbox ?` for an online agent whose inbox state the room doesn't know, in the grid and in the
  compact chips. Before, it showed nothing, the same as for a covered inbox. A covered inbox still shows nothing. An
  agent's state is unknown until the room has an inbox snapshot for it. At a width where a compact chip would be cut, the
  chip now leaves the context reading out, so a stale reading never loses its `?` (017.04).
- If an agent loses its inbox token, opening the inbox starts after its latest explicit baseline for the same
  native session and pairing session (017.01). A baseline from before the upgrade may still require its original token.

## [2.1.0] - 2026-12-28

### Added

- A requalify command, `node dist/requalify/main.js --harness claude|codex`, for checking a harness after it updates.
  It reports each check as pass, fail, unsupported or not tested, lists everything the run created and whether it was
  cleaned up, and compares the result with the last accepted baseline (009.01).
- The Codex suite checks two disposable Luna threads, native queue receipts, turn order, and the envelope limit.
  It reports simulated failure cases separately from live delivery evidence (009.04).

- The requalify runner checks idle wake, routing, verified MCP replies, consecutive turns, and unavailable recipients
  in an isolated pair. It tracks scratch resources through partial starts and interruptions (009.05).

- The Claude Code checks for the requalify command: `node dist/requalify/main.js --harness claude` now runs against two
  throwaway Haiku sessions. It checks idle wake and routing, a verified relay, a message that arrives mid-turn, the
  envelope limit with its reference fallback, an unavailable recipient, and that a delivery to a stopped session claims
  no write. It reports pipe failures, resume, identity rotation and approval waits as not tested (009.03).
- `npm run requalify:claude` and `npm run requalify:codex` run the requalify command for one harness.
- The first accepted requalify baselines: Claude Code 2.1.358 and Codex 0.180.0.
- A requalify run shows that it's working. It prints a line when the fixtures, each check and cleanup start and
  finish, with the elapsed time and the time limit, and while it waits it says what it's waiting on. These lines go to
  stderr, so stdout is still the report (requalify-runs-without-progress).

### Fixed

- Acceptance trials no longer count a wake without confirmed idle. Single-harness scenarios no longer assume a
  Claude fixture. The legacy report distinguishes submission order from evidence of distinct turns (009.05).

## [2.0.0] - 2026-12-28

### Added

- An MIT license (`LICENSE`).

### Removed

- The opt-in Claude usage-endpoint provider (`ROUNDTABLE_CLAUDE_USAGE_API`, `ROUNDTABLE_CLAUDE_USAGE_TIMEOUT_MS`). It
  read Claude Code's login token to call an endpoint that isn't a documented API. Claude plan usage now comes only
  from ccstatusline's cache and the statusline tap, and the room no longer reads Claude Code's login token. A room
  that had the option on may leave a `claude-usage-cache-*.json` file in `~/.vibe-pairing`, which is safe to delete.

## [1.2.0] - 2026-12-28

### Added

- `roundtable where` shows the room root, the invoking folder, the data paths, and the project’s worktrees.
  Use `--json` for the same details in scripts. The command works without a running service (014.04).

- `/exit` leaves the TUI, as `/quit` does (014.01).
- A mistyped command names the nearest command, such as "Did you mean /exit?". `ROUNDTABLE_TUI_COMMAND_HINT_DISTANCE`
  sets how many edits count as near (2) (014.01).
- After you leave the TUI, the terminal shows one line that says leaving did not end the room and how to come back
  (014.01).
- `/where` in the TUI shows what `roundtable where` prints: the room root, the folder the TUI was started in, the
  project's worktrees and the room's data (014.05).
- In a project with several worktrees, each agent's row in the top bar and the left panel says which worktree it
  works in, or that it is in the project folder or outside the project (014.06).
- Open the same room from a repository container, its scratch folders, or any linked worktree. A nested
  repository keeps its own room (014.02).

- The README, the operations guide and the room skill describe one room for a whole project (014.07).

### Fixed

- The MCP server stays available outside a project and inside Git storage. Tools explain how to find a room
  and retry discovery on the next call (014.03).

## [1.1.0] - 2026-12-28

### Added

- agy (Antigravity CLI) sessions are recognised as callers: over MCP from the conversation id agy sends with every
  tool call (only when agy launched the room's MCP server), and from the CLI in an agy shell. An agy agent can join
  the room (008.02).
- `roundtable join` from an agy shell hands the room the session's delivery address and token. The room checks that
  the session's own server confirms the conversation, and keeps them in memory only. Any agy build can join, as any
  Claude Code or Codex build can. After a room restart or an agy relaunch the agent shows
  `rebind_needed` and messages to it wait until it joins again from its shell. `roundtable_join` from agy says so
  (008.03).
- Messages reach agy agents through their own agy process (`agy agentapi send-message`), into a running turn if the
  agent is busy, and the room shows an agy agent idle or busy from its conversation's run state. A refused token or a
  closed agy shows `rebind_needed` until the agent joins again from its shell. New tunables:
  `ROUNDTABLE_AGY_EXECUTABLE`, `ROUNDTABLE_AGY_COMMAND_LINE_BUDGET` and `ROUNDTABLE_AGY_MAX_OUTPUT_BYTES` (008.04).
- agy is a supported harness: `docs/reference/operations.md` says how to add the room to agy and how an agy agent
  joins, and the Room section of `AGENTS.md` covers agy agents, including the system-message frame agy puts around a
  room message, which carries no authority. An agy agent hosted through ACP can't join. The acceptance scripts run
  agy fixtures on the cheapest Gemini model (`smoke-agy.mjs`, `run.mjs --agy`, and `agy-checks.mjs` for the `_meta`
  and long-idle checks) (008.05).
- Shift+Enter adds a line to the message in the TUI, in a terminal that has the Kitty keyboard protocol (Windows
  Terminal 1.25 does); the hint line says so there. In other terminals it still sends; Ctrl+Enter, Alt+Enter and a
  trailing backslash work as before. New tunable: `ROUNDTABLE_TUI_KEYBOARD_QUERY_MS` (010.01).
- Drag with the mouse in the TUI's conversation or an overlay to highlight text; letting go copies it to the
  clipboard. A wrapped message copies as one line and the left panel is never part of it. The wheel scrolls both. The
  terminal's own selection now needs Shift+drag; `ROUNDTABLE_TUI_MOUSE=off` gives the mouse back to the terminal. New
  tunable: `ROUNDTABLE_TUI_WHEEL_ROWS` (012.01, 012.02).
- `/who` and `/settings` scroll when they don't fit the window, with PgUp and PgDn or the wheel, and say how many lines
  are below (012.02).
- When a Claude Code or Codex agent nears the size at which it compacts its context, every other participant gets one
  notice that its replies may be slow and to wait for it to catch up. The room learns the size from compactions in the
  agents' transcripts, and `/who` shows it. Set the threshold in `/settings` (90% by default, 0 is off). New tunables:
  `ROUNDTABLE_COMPACTION_SIZES`, `ROUNDTABLE_COMPACTION_IDLE_MS` and `ROUNDTABLE_COMPACTION_WARNING_PERCENT` (013.03).
- `/who`, `roundtable who` and `roundtable_who` show an agent that is compacting its context, and since when. This needs two hooks in
  your Claude Code or Codex configuration, which run the new `roundtable compaction-hook` command; the entries are in
  `docs/reference/operations.md`. Without them, the state is shown as unknown. New tunables:
  `ROUNDTABLE_COMPACTION_LIMIT_MS` and `ROUNDTABLE_COMPACTION_HOOK_TIMEOUT_MS` (013.01).
- Slow mode: while an agent compacts (known from the same hooks), another agent's ordinary message to it comes back NOT SENT with
  the reason, and a message to several agents goes to the others and names who missed it. Your messages and urgent ones
  wait and arrive when the agent is back; only a stop request goes through. The others then get one notice that the agent
  is back and should be caught up (013.02).
- You can end a room when its work is done: `/end` in the TUI, or `roundtable end`. Both show first who would be removed and
  what would be cancelled; a second Enter, or `--yes`, confirms. The room refuses to end while an agent is working, waiting for an
  approval or compacting, names it and says what to do. Only you can end or reopen a room. An end removes every
  agent, cancels what was never delivered, tells each agent it can reach once to continue in its own harness until it is
  asked to join again, and stops the service. The room then stays closed: it refuses joins and messages, and the TUI,
  `roundtable who` and the agents' tools say that you closed it and when. An agent that tries is told not to retry. No message is
  deleted, and your settings stay. `/reopen` or `roundtable reopen` opens it again, with no agents and no messages carried over.
  New tunables: `ROUNDTABLE_END_CHECK_MS`, `ROUNDTABLE_END_FAREWELL_MS` and `ROUNDTABLE_CLOSED_ROOM_IDLE_MS` (011.02, 011.03,
  011.04).
- `roundtable sessions` lists every stretch of a room's work, from its opening to its end, and `roundtable read --session <n>`
  reads the messages of one (011.03).
- A result or an error in the TUI that doesn't fit one row wraps onto up to four (011.03, 011.04).

### Changed

- The room database has a new format, and the first start of this version upgrades it in place: every message so far
  belongs to the room's first pairing session (a stretch of work from opening to end). An older version refuses the
  upgraded database. To be able to go back, before you install this version: close the TUI, which would start the
  service again, run `roundtable shutdown`, then copy the whole `.roundtable` folder, since recent messages can still be
  in the files beside the database. To go back, replace the whole folder with the copy (011.01).
- After a `baseline`, the `roundtable_inbox` result, its description and the room skill tell the agent to keep the
  snapshot it returns: the skip lives only in that token, and without it a cold inbox starts over from the whole
  history (007.07).

### Fixed

- The context use shown for a Claude Code agent is no longer about twice the real one after a response that consulted an
  advisor model (013.03).
- `roundtable_read` without `after`: when the room returned fewer messages than the requested limit (it caps a page
  at `ROUNDTABLE_READ_PAGE_SIZE`, 50 by default), the "older messages exist" hint stepped back by the requested
  limit and skipped messages; it now steps back by what was returned, and near the first message only over what exists,
  so it never repeats the page. The tool's description says a page may hold fewer than asked.

## [1.0.0] - 2026-11-13

### Added

- `scripts/rename-local-checkout.ps1`: a guarded migration of a local checkout from the old `vibe-pairing` folder,
  with a `-Plan` mode. It stops the running room service gracefully, repairs linked worktrees, and updates the room
  MCP registrations and the global npm link.

### Changed

- **BREAKING:** the project is renamed from vibe-pairing to agent-roundtable, and every name people and agents type
  follows it. The CLI is `roundtable` (was `room`); the MCP server is `roundtable` (was `vibe-pairing-room`) and its
  tools are `roundtable_*` (were `room_*`); settings are `ROUNDTABLE_*` (were `ROOM_*`); the state directory is
  `.roundtable/` (was `.room/`); the envelope header opens with `[roundtable …]`. The package name, the sender name
  on Claude pipe frames, the TUI header, the usage endpoint's User-Agent and the paths in the docs follow. No old
  name is kept as an alias and earlier state is not migrated.
- Versions follow semver from this release, the first 1.x; earlier versions counted sprints and milestones.
- The project's docs follow the shared docs process: `AGENTS.md`, `docs/decisions/` (one record per decision),
  `docs/reference/` (design, glossary, operations) and `plan/`. The onboarding guide is now
  `docs/reference/operations.md`.

## [0.9.0] - 2026-09-28

Milestone 8: participant lifecycle (tasks 8.1–8.4).

### Added

- Rename without restart: an agent renames itself with `room_rename` or `room rename`, and the human renames anyone
  with `room rename OLD NEW` or `/rename` in the TUI. Queued deliveries move to the new name with their targets
  unchanged; the old name is refused with a "renamed to" hint, and a notice tells the other agents.
- Kick by unanimous consent: `room_kick { name, reason }` opens or joins a proposal. It executes as soon as every
  agent that was online when it opened has agreed, and expires after 10 minutes otherwise; the human's own kick
  executes at once. A kicked agent's queued deliveries are cancelled, never redirected, and its session is untouched
  and may rejoin.
- Room notices: renames, kick proposals, expiries and removals are posted as system messages (`ROOM NOTICE`)
  without authority.
- TUI: `/rename old new` and `/kick name reason`; chips and the side panel flag "offline · N queued" and "rebind
  needed · N queued"; kicked deliveries are marked, with a legend.

### Fixed

- Ghost participants: who is in the room now follows the registry, departed names are pruned once, and a startup
  reconcile relabels queued deliveries left under a departed name.

## [0.8.1] - 2026-09-28

Task 7.6.

### Added

- A short hold before delivery (half a second by default), so a message can still be withdrawn. Urgent messages and
  stop requests skip it.
- Same-sender batching: consecutive held messages from one sender to one recipient go as one native envelope, each
  message whole.
- Room settings in `.room/settings.json`, read live by the service and edited by the human from the TUI's
  `/settings`; `ROOM_*` environment variables still override them. A bad settings file never blocks delivery and is
  repaired by the next save.

## [0.8.0] - 2026-09-28

Milestone 7: crossing guard, withdraw and urgent sends (tasks 7.1–7.4), released as one combined merge.

### Added

- The crossing guard: an agent's send carries a snapshot token and is refused ("not sent", with what was missed and
  the exact retry) while something addressed to the agent isn't covered by it. Human sends are never guarded.
- `room_inbox` and `room inbox`: what is addressed to you and not yet covered, with a fresh snapshot, and an audited
  `baseline` to skip old history without review.
- Withdraw: `room_withdraw` and `room withdraw` cancel a message for recipients whose session hasn't accepted it yet,
  reported per recipient. Once accepted, it is too late.
- Urgent sends with a required reason, which skip the guard's freshness check and take a priority lane; pause still
  holds them.
- TUI: URGENT and its reason, a mark for sends refused as stale, withdrawn deliveries struck through per recipient,
  and "N not covered" on agent chips and the side panel.

### Changed

- The service rejects unguarded agent sends, and the CLI exits 4 when a send is refused or a withdraw
  cancels nothing. The ledger moves to schema version 2; an older service cannot open it, so a downgrade needs a
  pre-upgrade backup.

## [0.7.6] - 2026-09-28

Task 6.18.

### Fixed

- The frame always fits the terminal: rows are budgeted by priority, the highlighted suggestion stays visible, the
  header never wraps, tiny panels show summaries, and the top bar trims with a notice. At 12 rows the "/" list used to
  push the header and the To: row off screen.

## [0.7.5] - 2026-09-28

### Removed

- The outer pane divider added in 0.7.4, at Kevin's request after visual testing; content gets its full size back.

## [0.7.4] - 2026-09-28

Task 6.17.

### Added

- An outer pane divider: one cyan bottom row in the left-panel layout, or a right column in the top-bar layout.

## [0.7.3] - 2026-09-28

Task 6.16.

### Changed

- The side panel gets the top bar's AGENTS and BUDGETS sections, with one shared label column so bars, numbers and
  resets align; agents come before budget detail, attention states first, and every model's usage window is shown.

## [0.7.2] - 2026-09-28

Task 6.15.

### Changed

- Bars are one flat surface: a solid state-coloured fill and a solid dim track with the number over both, no stipple.
  Without colour: an inverse fill and a ░ track.

## [0.7.1] - 2026-09-28

Task 6.14.

### Changed

- The percentage sits inside the bar, htop/btop style: a reverse-video fill in the state colour, a dim track and a
  centred, aligned number. Bars take the largest size that fits.

## [0.7.0] - 2026-09-28

Task 6.13.

### Added

- Composer word keys: Ctrl+Left/Right to move by word, Ctrl+Backspace and Ctrl+W to delete a word, Ctrl+Enter for a
  new line (per terminal).
- The composer grows with the draft, up to 12 visual rows, then scrolls; it never covers the bottom bar.

### Fixed

- While typing, the conversation no longer briefly shrinks below its minimum height.

## [0.6.2] - 2026-09-28

Task 6.12.

### Changed

- Model-specific limits (Fable weekly, or any model window such as a 5h one) show as columns on their account's row;
  bars shrink, then become numbers, to fit.

## [0.6.1] - 2026-09-28

Task 6.11.

### Fixed

- A space after the reset arrow (`↻ 1h53m`), which renders about 1.5 cells wide in some terminals.

## [0.6.0] - 2026-09-28

Task 6.10.

### Added

- `/compact` and Ctrl+T for compact lines, remembered; paging in help.

### Changed

- The top bar is two labelled grids, AGENTS and BUDGETS, with aligned values, resets and caveats. Bars take state
  colours (green, amber from 70%, red above 90%), a missing value is "—", and an activity dot shows who is working.
  It falls back to wrapping lines when it doesn't fit.

## [0.5.1] - 2026-09-28

Task 6.9.

### Fixed

- Shutdown is bounded: slow observations get a short grace (`ROOM_MONITOR_STOP_GRACE_MS`) and are then abandoned
  without writing, and the detached service exits once closed.

## [0.5.0] - 2026-09-28

Task 6.8.

### Added

- A layout toggle between the top bar and a left panel (`/layout`, Ctrl+B), remembered in `.room/tui.json`.
- ccstatusline-style usage bars with fixed group colours, and honest `n/a`, stale and `!` markers in both layouts.

## [0.4.0] - 2026-09-28

Task 6.7.

### Added

- Workspace in the top bar: each chip shows the agent's model and branch (with a dirty mark), and `/who` shows its
  working directory, worktree, branch, staged, modified and untracked counts, ahead and behind, and the observation's
  age. Read-only, with bounded git sampling.

## [0.3.1] - 2026-09-28

Task 6.6b.

### Changed

- Claude plan usage comes first from ccstatusline's own cache, with no extra calls and no credentials. The opt-in
  usage endpoint is throttled like ccstatusline (about one call per 5 minutes per profile, shared between room
  services, backing off after a 429), and the statusline tap is the last fallback.

## [0.3.0] - 2026-09-28

Task 6.6.

### Added

- Subscription usage per account in the TUI: 5h and weekly windows (plus Claude's Fable weekly) with reset times.
  Codex usage is read from its running daemon; Claude's from a statusline tap or the opt-in usage endpoint
  (`ROOM_CLAUDE_USAGE_API=on`).

### Changed

- A top bar of participant chips replaces the sidebar.

## [0.2.2] - 2026-09-28

Task 6.5.

### Added

- `npm run tui` and `npm run tui:demo` open this repository's room from the checkout.

## [0.2.1] - 2026-09-28

Task 6.4.

### Added

- Typing `/` lists the TUI's commands above the composer, filtered as you type: Tab completes, ↑/↓ move, Enter runs.

## [0.2.0] - 2026-09-28

Task 6.1.

### Added

- The activity view: `/activity @name` shows an agent's tool calls, results and messages, read-only from its Claude
  or Codex transcript, with persisted cursors, a bounded window with paging, and honest coverage labels. Nothing it
  observes feeds back into delivery.

## [0.1.3] - 2026-09-28

Task 6.3c.

### Fixed

- A `room_send` with missing, non-string or empty text names the required field, and an invalid request is never
  dispatched.

## [0.1.2] - 2026-09-28

Task 6.3b.

### Added

- A live probe of the frames a Claude messaging pipe sends back (`scripts/probes/pipe-frames.mjs`). It found none
  for user frames, so delivery evidence stays the pipe write; no behaviour changed.

## [0.1.1] - 2026-09-28

Task 6.3a.

### Fixed

- Inherited Git environment variables can no longer redirect room discovery into another repository; linked
  worktrees still share one room, and a bare repository needs an explicit `ROOM_ROOT`.

## [0.1.0] - 2026-09-28

Task 5.3, and the release of the MVP (Milestones 0–4) plus polish (Milestone 5).

### Added

- A README quickstart checked from a clean clone, and a first-run experience for `room tui`.
- Release qualification on throwaway sessions: 20 idle-wake trials each for the Claude pipe and Codex queue, a
  two-hour mixed exercise on Claude fixtures, a bounded busy-Codex scenario, and the four-agent scenarios passing on
  re-run, with the first failures kept in the record.

### Changed

- `room doctor` is the one-command, read-only setup check that explains failures.

## [0.0.23] - 2026-09-28

Task 4.1.

### Added

- The room end to end on live agents: Claude and Astra moved from pair-poc onto the real room, and the four-agent
  acceptance fixture (two Claude, two Codex) passed its broadcast, targeting, cross-harness reply, busy-recipient and
  CLI checks.

## [0.0.22] - 2026-09-28

Task 2.3b.

### Fixed

- A human terminal launched from the Windows desktop (Explorer) is recognised as the human, so `room shutdown` and
  other human commands work from it.

## [0.0.21] - 2026-09-28

Task 5.1c.

### Added

- `/restart` in the TUI: a graceful service restart after a second Enter to confirm; the TUI reconnects and starts
  the new service.

## [0.0.20] - 2026-09-28

Task 2.1b.

### Added

- Observed Codex activity: active, idle and approval states read from the shared Codex daemon, without starting a
  daemon or loading a thread; unavailable stays unknown.

## [0.0.19] - 2026-09-28

Task 5.1b.

### Fixed

- An idle Claude session shows as idle instead of "status unknown".

## [0.0.18] - 2026-09-28

Task 5.1.

### Added

- TUI polish: colour and monochrome themes, a help overlay, key hints, wrapped messages and code blocks, empty and
  first-run states, runtime context in `/detail`, and `ROOM_TUI_*` tunables for layout, history and reconnect.

## [0.0.17] - 2026-09-28

Task 5.2.

### Added

- Agent ergonomics: tool and CLI errors say what to do next, replies default to the original sender, `room doctor`
  gives remediation hints, and the envelope is easier to read.

## [0.0.16] - 2026-09-28

Task 4.2.

### Added

- Failure and recovery qualification: service restart with pending work, concurrent startup, ambiguous-submit
  recovery, the pause stop request, oversized messages, a linked-worktree room, and rebinding that never redirects
  earlier deliveries.

## [0.0.15] - 2026-09-28

Task 2.5b.

### Added

- The participant monitor: the service keeps each participant's liveness, activity and context usage current.

## [0.0.14] - 2026-09-28

Task 2.3.

### Added

- The `room` CLI: `send` (from arguments, stdin or a file), `read`, `who`, `join`, `doctor`, `pause`, `resume` and
  `shutdown`, with the caller's identity detected from its Codex thread or Claude process, and useful exit codes.

## [0.0.13] - 2026-09-28

Task 2.6.

### Added

- Onboarding: the Claude `/room` skill, the Codex room instructions, an install recipe (`claude mcp add`,
  `codex mcp add`) and the move from pair-poc. A verified environment fallback identifies a Claude caller when its
  shell chain is broken.

## [0.0.12] - 2026-09-28

Task 2.1.

### Added

- The Codex adapter: delivery through `codex queue` as an argument array, a 24K envelope budget with a reference
  fallback for oversized messages, and the queue id recorded as evidence.

## [0.0.11] - 2026-09-28

Task 2.4.

### Added

- The MCP front end (`room mcp`): `room_send`, `room_read`, `room_who` and `room_join`, with the caller's identity
  resolved on every call.

## [0.0.10] - 2026-09-28

Task 3.3.

### Added

- TUI participants with state, pending count and usage freshness; `/detail` for a message's delivery attempts and
  errors; usage in the panel and `/who`; a narrow layout.

## [0.0.9] - 2026-09-28

Task 1.3.

### Added

- Ordered per-recipient dispatch with delivery states (queued, submitted, replied, failed, uncertain) and a held
  flag, and a cooperative pause that holds deliveries and sends one stop request; crash recovery marks in-flight
  attempts uncertain and never resubmits them on its own.

## [0.0.8] - 2026-09-28

Task 3.2.

### Added

- The TUI composer and commands: a To: indicator (broadcast by default), `@name` completion, multi-line messages,
  `/pause`, `/resume`, `/who`, `/retry` and `/help`; `room tui` opens the real room.

## [0.0.7] - 2026-09-28

Task 1.2.

### Added

- The room service and its named-pipe IPC: a single owner, detached auto-start from any client, clean shutdown and
  an event stream.

## [0.0.6] - 2026-09-28

Task 3.1.

### Added

- The TUI shell: the conversation with senders, recipients, replies and delivery ticks, scrollback that never jumps,
  follow-live and reconnect; `room tui --demo`.

## [0.0.5] - 2026-09-28

Task 2.5.

### Added

- A read-only usage observer for Claude JSONL `usage` and Codex `token_count`, with restartable cursors and
  `unavailable` (never zero) when a source is missing.

## [0.0.4] - 2026-09-28

Task 2.2.

### Added

- The Claude adapter: delivery through the session's messaging pipe, found by session id and validated, with
  "rebind needed", offline, failed and uncertain outcomes; tokens are never logged.

## [0.0.3] - 2026-09-28

Task 1.1.

### Added

- The SQLite room ledger: a message and its deliveries commit together, client retries deduplicate, and attempt
  history is kept.

## [0.0.2] - 2026-09-28

Task 0.2.

### Added

- The shared room root (linked worktrees share one room, `ROOM_ROOT` overrides it) and the minimal `session.toml`
  registry, with locked atomic writes, duplicate rejection and migration of the old hand-written file.

## [0.0.1] - 2026-09-28

Task 0.1.

### Added

- The repository skeleton, the shared contract types and `room --version`.

[Unreleased]: https://github.com/aeriondyseti/agent-roundtable/compare/v2.1.1...HEAD
[2.1.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v1.2.0...v2.0.0
[1.2.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.8.1...v0.9.0
[0.8.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.6...v0.8.0
[0.7.6]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.5...v0.7.6
[0.7.5]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.4...v0.7.5
[0.7.4]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.3...v0.7.4
[0.7.3]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.2...v0.7.3
[0.7.2]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.1...v0.7.2
[0.7.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.6.2...v0.7.0
[0.6.2]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.3.1...v0.4.0
[0.3.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.1.3...v0.2.0
[0.1.3]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.23...v0.1.0
[0.0.23]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.22...v0.0.23
[0.0.22]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.21...v0.0.22
[0.0.21]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.20...v0.0.21
[0.0.20]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.19...v0.0.20
[0.0.19]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.18...v0.0.19
[0.0.18]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.17...v0.0.18
[0.0.17]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.16...v0.0.17
[0.0.16]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.15...v0.0.16
[0.0.15]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.14...v0.0.15
[0.0.14]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.13...v0.0.14
[0.0.13]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.12...v0.0.13
[0.0.12]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.11...v0.0.12
[0.0.11]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.10...v0.0.11
[0.0.10]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.9...v0.0.10
[0.0.9]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.8...v0.0.9
[0.0.8]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.7...v0.0.8
[0.0.7]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.6...v0.0.7
[0.0.6]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.5...v0.0.6
[0.0.5]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/aeriondyseti/agent-roundtable/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/aeriondyseti/agent-roundtable/releases/tag/v0.0.1
