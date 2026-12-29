# agent-roundtable: design

What is true now, edited in place. Invariants are rules: they live in `AGENTS.md`, not here. Decisions made during
the build are records in `docs/decisions/`. The pre-build reasoning, section by section, is in the reconciled
proposal (`git show v0.9.0:proposal.md`) and its reconciliation review
(`git show v0.9.0:claude-reconciliation.md`).

## Purpose

Kevin runs several coding agents (Claude Code and Codex sessions) in the same repository and wants them to
coordinate like a chat room that he can watch and direct from one terminal pane. The earlier system, claudex-pair,
failed because agents had to keep a listener armed and simply went idle.

**North star:** an addressed message reliably causes the recipient's harness to take a turn, through the harness's
own native messaging, and the model is **never** responsible for waking itself. Kevin sends one message to every
agent at once, watches the conversation and delivery state in a polished TUI, and can pause the room.

## Scope

In:
- **Harnesses:** Claude Code, Codex and agy (Antigravity CLI; ADR-0023), including several
  instances of each. Agents attach from sessions that are already running.
- **Registration:** agents self-register with `roundtable join` (CLI) or `roundtable_join` (MCP) into the room-root
  `session.toml`. Each `[participants.<name>]` holds **only** `harness` and `session_id`.
- **One room service per project** (a repository with all its worktrees, ADR-0026)**:** SQLite ledger, local named-pipe IPC, single owner, auto-started detached by any
  client. Linked worktrees share their repository's room.
- **Native delivery:** Claude through the session's messaging pipe; Codex through `codex queue` with an argument
  array; agy through `agy agentapi send-message` with an argument array, through the session's own language server.
  A full message envelope; oversized messages get a bounded preview plus a `roundtable read <id>` reference.
- **Agent access:** MCP tools (preferred) and a CLI fallback, with per-call caller identity.
- **Ink TUI in its own pane:** room messages, broadcast by default and `@name` to target; participant state, usage
  and workspace; per-recipient delivery detail; `/pause` and `/resume`; `/end` and `/reopen`; the activity view of each agent's tool calls.
- **Read-only observers:** Claude JSONL `usage` and Codex `token_count`, subscription usage per account, workspace
  (model, cwd, git), transcripts for the activity view, and the compactions that both transcripts record.
- **Compaction warning:** one notice to the others when an agent nears the context size at which it compacts; the size
  is learned from recorded compactions, never from the model's limit.
- **Compacting state:** `roundtable compaction-hook`, run by the harness's own `PreCompact` and `PostCompact` hooks, reports
  the start and the end. A missing end is settled by the transcript's record, or by a time limit (three minutes). A session
  that has never reported is unknown.
- **Slow mode:** while an agent compacts, an ordinary agent message to it is refused (`recipients_compacting`), or goes to
  the other recipients only and names who missed it. The dispatcher holds everything else for that agent (Kevin's and urgent
  messages, notices, what was queued before) by asking whether it is compacting, with no hold flag of its own, so pause and
  restarts don't interfere. The end is saved together with the release and with one notice to the others. The wait is limited
  to three minutes, because the longest of 107 Claude Code compactions measured in December 2026 took 161 seconds. If the agent joins
  again from a new session meanwhile, its compaction is dropped and the notice says so; what waited for the old session then
  needs a new message.
- **Ending a room:** Kevin ends it and reopens it, from the TUI or the CLI. A closed room says so wherever somebody looks, and earlier
  sessions stay readable (`sessions`, and `read` with a session's number).
- **Onboarding:** a `/roundtable` skill for Claude (`.claude/skills/roundtable/SKILL.md`) and the Room section of `AGENTS.md`
  for Codex and agy, plus the install recipe in `operations.md`.

Out:
- launching a session from the room (approved in ADR-0026, still to be built) and hosting background agents;
- steering, hard stop and approval relay;
- recalling a message the harness has already accepted;
- web UI, plugin distribution, file claims.

The qualified platform is native Windows. Other platforms and harness versions need qualification.

## Public API

Versions (semver, see `AGENTS.md`) are measured against these surfaces; breaking any of them is a breaking change:

- **The MCP tools** agents call: `roundtable_join`, `roundtable_send`, `roundtable_read`, `roundtable_who`, `roundtable_inbox`, `roundtable_withdraw`,
  `roundtable_rename` and `roundtable_kick`, with their parameters and results (`src/mcp/server.ts`).
- **The `roundtable` CLI:** its commands, flags, `--json` output and exit codes (2 input error, 3 service error, 4 agent send
  not sent, by the guard or because every agent it is for is compacting; nothing withdrawn; a rename to the current name;
  a kick or vote that changed nothing; ADR-0013) (`src/cli/commands.ts`).
  `roundtable where` lists the project worktrees without starting or querying the service. Its `--json` result
  has `root`, `cwd`, `dataDir`, `registry` and `worktrees`. The inventory has status `ok` with `entries`, or
  `unknown` with a reason. Each entry has its path, whether it lies outside the room root (`outside`), and
  either kind `branch` with a branch name or kind `detached` with a commit ID.
- **The native envelope** an agent receives: the first-line room header and its fields (`src/core/dispatch/envelope.ts`).
- **Stored data:** the `session.toml` registry format, and the room's `.roundtable/` data (the SQLite ledger schema,
  `settings.json`, `tui.json`), which a newer service must open or migrate.

Within a major version, a newer Roundtable service must keep working with older Roundtable clients: the TUI, the CLI and
the MCP server. If a change breaks that compatibility, it requires a major release. Across major versions, compatibility
isn't guaranteed. A pipe rename that prevents an older client from finding the newer service counts as a breaking change.
The IPC protocol between the service and its clients (`src/contracts/ipc.ts`) ships in the same package, and this rule
covers it.

## Architecture

```
 Kevin ── roundtable tui (Ink) ─┐
 agents ─ MCP server ───────────┼── named-pipe IPC ──► room service (single owner, detached)
 agents ─ roundtable CLI ───────┘                          │  SQLite ledger (.roundtable/room.db)
                                                           │  registry ◄── session.toml (room root)
                                                           ├── dispatcher (per-recipient serialized)
                                                           │     ├── Claude adapter → cc-msg named pipe
                                                           │     ├── Codex adapter  → `codex queue` (argv)
                                                           │     └── agy adapter    → `agy agentapi send-message` (argv)
                                                           └── observers (read-only transcript and usage readers)
```

| Component | Responsibility |
| --- | --- |
| `src/contracts/` | Shared types: the owner of cross-module shapes |
| `src/core/` (service) | Owns all behaviour: message persistence, recipient resolution, dedup, delivery states, pause and stop, recovery, the event stream |
| `src/core/registry/` | Room-root resolution (the git common dir) and the `session.toml` read and atomic write |
| `src/adapters/claude/`, `src/adapters/codex/`, `src/adapters/agy/` | Native submission and liveness only. Version-sensitive details are isolated here |
| `src/ipc/` | The named-pipe client and server. The TUI, CLI and MCP server are thin clients |
| `src/mcp/` | Official MCP SDK server; resolves caller identity per call, forwards to the service |
| `src/cli/` | The `roundtable` command |
| `src/tui/` | Ink app; presentation only |
| `src/observer/` | Readers with cursors and freshness labels |

Key design choices:

1. **Native wake, one path.** The Claude pipe, `codex queue` and `agy agentapi send-message` are the only normal
   delivery paths. No hook reinjection, no doorbell, no polling by the model.
2. **The service owns behaviour.** Clients (TUI, CLI, MCP) never write the database or call adapters directly.
3. **The ledger is the truth.** A message and all its per-recipient deliveries commit in one transaction before the
   service reports it accepted.
   - Delivery states: `queued → submitted → replied`, plus `failed`, `uncertain`, `withdrawn` (a terminal
     tombstone), and an independent `held` flag.
   - `submitted` records its evidence kind (Codex queue id, Claude pipe write, or agy `agentapi send-message` with
     the recipient conversation agy echoed).
   - Every message belongs to one pairing session (ADR-0024), and its deliveries with it. At most one session is open.
     Reads, replay, inbox coverage, snapshots, dedup and the dispatcher's queue see the open session only; message
     order numbers keep rising across sessions.
   - An explicit inbox baseline records which messages the agent deliberately skipped. A separate pointer to that
     snapshot lets an inbox request without a token start after the latest skip. The pointer follows the native
     session through a rename or service restart. A new session using the same name inherits nothing. A guarded
     send still checks the supplied token. The display snapshot never grants permission to send.
   - Within one pairing session the service remembers each binding's confirmed coverage. An inbox page, including
     one returned with a refusal, confirms only the content it returns. The service also remembers audited skips
     and the snapshot used for a successful ordinary guarded send. A skip stays distinct from review. Receiving an envelope alone adds nothing to this record.
     A delivery's own token is a new token whose parent is that record, so it covers the delivery and the confirmed
     coverage, and the crossing guard stops a reply with it only over a message that is new or was never reviewed
     (a reply can still be refused for another reason, such as every recipient compacting). Using it on an ordinary
     guarded send that goes through is what adds the delivery to the record; an urgent send adds nothing.
     Presenting an older token never removes coverage or changes what that token proves. For a partial message,
     only the longest returned prefix counts. The guard still requires all parts.
   - An end is refused (`agents_not_settled`) while an agent is seen working, waiting for an approval or compacting. The
     service asks each adapter at that moment, for at most `endCheckMs` and outside the request queue, so that a compaction
     reported meanwhile counts. Nothing is delivered until the end is decided, and an agent that joins meanwhile is
     asked too. An agent that is offline, or that can't be read, doesn't hold the end: otherwise one unreadable session would
     keep a room open for good. There is no way to force an end; a kick removes an agent that never settles. `end_check` gives
     the same answer without ending anything, for the question that the TUI and the CLI ask first. An end that is already
     decided isn't checked again.
   - An end (`end_room`) is saved as an intent first, so a crash or a failure partway is finished later by repeating its
     steps: send each agent one farewell, and nothing else, for at most `endFarewellMs`; wait for attempts under way;
     clear the registry; then, in one transaction, cancel what is left (`session_end`), clear the operational rows and
     close the session. What waited for another try after an uncertain one ends as `uncertain`: it may have arrived. An
     agent that can't be reached in that time gets no farewell, and the outcome says so. An end names the
     session it ends, and repeating it returns the first outcome. The saved compaction sizes are the only observations that
     outlive a session.
   - `who` and the `session.updated` event carry the latest session: its `endRequestedAt` says that the room is closing, its
     `endedAt` that it is closed.
   - The service that ended a room stops. One started in a closed room, by somebody who looks, runs no delivery and no
     monitoring, and stops when no client has been connected for `closedRoomIdleMs`. `reopen_room` opens a new session
     in it. The same service never reopens the room that it ended, so a TUI reconnects in between.
   - Reading another session than the open one takes its number (`read` with `session`). Nothing else does.
4. **Caller identity is derived, never trusted from input.**
   - Codex MCP: `params._meta.threadId` on each call.
   - Claude MCP: the parent pid's `~/.claude/sessions` entry, with `CLAUDE_CODE_SESSION_ID` as a cross-check.
   - agy MCP: `params._meta["antigravity.google/conversation_id"]` on each call, accepted only when the MCP server's
     parent process is agy.
   - CLI: `CODEX_THREAD_ID`; `ANTIGRAVITY_CONVERSATION_ID` with agy as an ancestor; or a walk up the process tree to a
     Claude session. A declared `--as` name is a fallback only when detection is unavailable.
5. **Minimal registry.** `session.toml` holds only harness and session id. Everything else (pids, pipes, keys,
   executables, cwd) is derived at send time, except agy's delivery address and scoped token, which only the agent's
   own shell holds: `roundtable join` from that shell hands them to the service, whose agy adapter checks the
   conversation, then keeps them in memory only (ADR-0023). As for Claude Code and Codex, any agy build may join. A
   transport change shows as `failed` or `uncertain` only when agy errors or echoes another recipient; one that still
   exits 0 shows as `submitted`. After a
   service restart or an agy relaunch the participant shows `rebind_needed`, its deliveries wait held, and the same
   session's next join from its shell releases them.
6. **Pause is cooperative.** It holds future deliveries and sends one stop-request message, which is exempt from the
   hold. It never claims an agent has stopped.
7. **Stack.** TypeScript (strict, ESM) on Node 24, built with `tsc`; `node:sqlite`, Ink and React, the
   official MCP SDK; `node:test`. Tunables live in `src/core/config.ts`, overridable by `ROUNDTABLE_*` environment
   variables.

Runtime data lives under `<room>/.roundtable/` and the registry in `<room>/session.toml`, both git-ignored. The room root
is the project directory containing the common `.git` directory, or the explicit `ROUNDTABLE_ROOT`.
In a repository container, the container folder, its scratch folders, and its linked worktrees share one room
(ADR-0026). A nested checkout with its own Git repository has its own room. Automatic discovery refuses Git
storage directories, including standalone bare repositories.

The MCP server keeps the first room root it resolves, even when reconnecting to the service.
It refuses to reconnect if a junction or symbolic link redirects that path to a different room.
If discovery fails at startup, initialization and tool listing still work. Room tools retry discovery
on each call and return `no_room` before identifying the caller or starting a service if discovery still fails.

## The TUI's usage bars and top bar

How the TUI looks is paint: it is described here and held by its tests, not by a decision record (the bar records
ADR-0009 to ADR-0012 and ADR-0019 were retired at grooming on 2026-11-30, and this section carries their text).

Layouts:
- Two layouts, the top bar and the left panel, over one shared metric model (`bars.ts`, `accountWindows`,
  `workspaceSegments`), so the values can't diverge between them.
- In a project with several worktrees, an agent's row also says where it works (`worktree-label.ts`, shared by both
  layouts): the worktree's folder, the project folder, outside the project, or unknown. It compares Git's own path
  for the session's folder with the project's worktree list, which the TUI reads at the start and again when an
  agent's folder, branch or commit changes. An ordinary checkout shows no label.
- The viewer's choice lives in `tui.json` in the room's `.roundtable/` folder (a UI preference, not harness config). A
  narrow terminal falls back automatically without changing the preference.
- The top bar is two labelled grids, AGENTS and BUDGETS, with measured columns. Like pieces line up: values, reset
  times and caveats each get a column. The grid falls back to the wrapping lines when it doesn't fit in width or
  height, or while an overlay is open.
- Compact density is only ever explicit (`/compact`, Ctrl+T) and is remembered.

Colour and text:
- Bars take state colours: green below 70%, amber 70–90%, red above 90%, plus a bold "!" from 70%. Model, branch and
  reset are quiet. Agent names keep their per-agent colour, the colour their messages use in the conversation.
- Status is always textual (`n/a`, `(stale)`, `(last known)`, `?`, bold `!`), so NO_COLOR loses nothing. A missing
  value is "—".
- The "login unverified" caveat is hidden on screen (Kevin: almost always true); it stays in the data.

The bar:
- The number sits inside the bar, centred, padded per column so decimals align. Bar size is the largest that fits
  (monotonic in width); caveats go inline or wrap.
- A bar cell is a surface (`Segment.surface`). In colour, the fill is a solid background in the state colour
  (`STALE_FILL` grey when stale) with dark label text (`TEXT_ON_FILL`), and the track is a solid dim background
  (`TRACK_BG`, ansi256 237) with an explicit light foreground (`TEXT_ON_TRACK`); label glyphs have no background of
  their own. In monochrome, a reverse-video fill and a ░ track, so the extent (and a 0% bar) stays visible.
- Rendering is centralised in `surfaceStyle` and the app's `SegmentText`.

Tests assert bars through the monochrome rendering, plus rendered colour and mono frames: `src/tui/topbar.test.ts`,
`src/tui/topgrid.test.tsx`, `src/tui/layout.test.tsx`.

## Compaction: what the harnesses report

Probed on 2026-12-18 with Claude Code 2.1.353 and Codex 0.179.0. `scripts/acceptance/smoke-compaction.mjs` checks the hooks
again, for example after a harness update.

- Both harnesses run `PreCompact` before a compaction and `PostCompact` after it, automatic or manual. The transcript records
  it only when it's over, moments before `PostCompact`, so either can show the end first, and only the first counts. A
  cancelled compaction reports no end.
- A subagent's compaction runs the same hooks with the parent's `session_id` and its own `agent_id`, so a report with an
  `agent_id` is ignored.
- A Codex hook process has no `CODEX_THREAD_ID`; the session comes from the hook's input, and the harness from the process's
  ancestry.
- A hook's output matters: in Claude Code, exit code 2 blocks the compaction and stdout becomes instructions for the summary;
  in Codex, `continue: false` on stdout stops it. The command therefore always exits with 0 and prints nothing.
- The size at which an agent compacts depends on the model and on settings, and differs between sessions of one model (368,000
  and 968,000 tokens for Opus 5.5). The room takes the largest of the last three, and a session's own count before its model's.
- Manual compactions say nothing about that size. Neither do those of an idle session, which Claude Code can compact far below
  it; `compactionIdleMs` tells those apart.
- agy 1.6.0 has no compaction hook.

## The TUI's mouse

With `ROUNDTABLE_TUI_MOUSE` on, the terminal reports presses, drags, releases and the wheel to the TUI, which then does
the highlighting itself, because the terminal's own selection takes the TUI's wraps and the side panel with the text.
Kevin chose this on 2026-12-18 over Windows Terminal's `copyOnSelect` setting, knowing that the terminal's own selection
then needs Shift+drag in the TUI.

- Reports arrive among the typed keys. `mouse.ts` takes them out, and `useKeys` is the only place keys are read, so no
  key handler sees one. The exception is a report cut right after its first byte in a terminal without the Kitty keyboard
  protocol: that byte is the Esc key's, and acts as it.
- A selection is a range over the line model, not over the screen (`selection.ts`). Each row cut from a message knows
  where its characters are in the message (`Segment.source`), so a copy is the message's own text: no wraps, gutters or
  collapsed spaces. Control characters copy as the visible symbols they are drawn as.
- While the button is down the view stays where it is, so a new message moves nothing under the mouse. A
  wheel step ends the drag, so a release that got lost can't hold the view.
- An overlay hands over the rows it has on screen (`overlay.ts`), and the same selection draws and copies them. During a
  drag it is drawn as it was pressed, and the status line says that the view is held. Every line must be drawn as
  exactly one row, or the rows under it aren't where the mouse is.
- The copy goes to the terminal as an OSC 52 sequence, with no system command as a fallback, so it is never written
  twice. A terminal doesn't confirm the write, so the status line says "sent".
- The frame is as tall as the window, so window cells are frame cells and the alternate screen isn't needed.
- The TUI turns mouse reports off on every way out, with raw mode on, because the Windows system console host drops the
  sequence otherwise. Any terminal mode it turns on needs the same.

## What is built

As of v0.9.0 (details per release in `CHANGELOG.md`):
- The MVP (v0.1.0): registry, ledger, service and IPC, dispatcher with pause, both native adapters, CLI, MCP front
  end, usage observer, TUI with participants and delivery detail, onboarding, live acceptance.
- The activity view of each agent's tool calls and results (v0.2.0).
- Subscription usage per account, workspace (model, branch, git status), two layouts and the bar design
  (v0.3.0–v0.7.6).
- The crossing guard (snapshot-guarded sends), withdraw and urgent sends (v0.8.0); the delivery hold, same-sender
  batching and room settings (v0.8.1).
- Participant lifecycle: registry-driven participants, rename without restart, kick by unanimous consent (v0.9.0).

Qualification evidence from the build is kept in git, for example `git show v0.9.0:probes/4.1-acceptance.md`
(live acceptance), `git show v0.9.0:probes/failure-recovery-results.md` (recovery),
`git show v0.9.0:probes/claude-identity-results.md` (Claude MCP identity) and
`git show v0.9.0:probes/claude-pipe-frames.md` (the Claude pipe sends no receipt frames).

The requalify runner (`src/requalify/`) re-checks those assumptions after a harness updates, for each harness that has a
suite file (the path is in `AGENTS.md`, Commands). It runs that suite
of checks against throwaway fixtures, records each check as pass, fail, unsupported or not tested, and compares the
result with the last accepted baseline in `probes/requalify/`. A pass needs evidence observed on a live session; a check
that throws, times out or answers anything else is a failure. The report gates nothing: the room keeps no list of
qualified builds, and the report is evidence for Kevin. The command is in `AGENTS.md`, Commands.

The shared checks use two disposable sessions of the selected harness in a scratch room. They compare native
receipts with the intended session and verify the MCP sender of each reply. A busy trial needs a second submission
during the first turn and a reply in each of two consecutive turns. Legacy acceptance fixtures only prove submission
order. Cleanup runs in reverse registration order. An unknown or leftover resource prevents baseline acceptance.

The Codex suite starts two disposable Luna threads through the local daemon. It verifies the creating version before
the first prompt, then compares the observed models, turn boundaries and native queue receipts. It checks a full
envelope at the configured limit and a reference one character over. Its failure check pairs a live control delivery
with two simulated cases, invalid input and a lost acknowledgement. It deletes its own threads and closes its proxies.
The shared daemon stays running.

The Claude Code suite starts its two sessions with `claude --bg` on Haiku, with four room tools allowed by a launch
flag and no settings changed. It reads turns from the session's transcript. Claude Code 2.1.358 does not run a message
that arrives mid-turn as a later turn: it attaches the message to the running turn, so the session still gets both in
the order they were sent. So the Claude suite has its own check for that case, which passes on either behaviour and
reports which one it saw. It records the order of the two replies without judging it, because that order is the
model's choice. An optional check reports `unsupported` when no later turn opens. The envelope check reads what Claude
handed to the session, and runs against a small limit set for the scratch room only, because a Haiku session cannot
read a body near the real limit. A session counts as cleaned up only when Claude's session registry could be read in
full and no longer lists it.
