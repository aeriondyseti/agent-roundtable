# Operations: install, connect and run a room

This takes about five minutes. You need Node 24.18 or later, and Claude Code and/or Codex installed.

## 1. Build

The commands in this file use `X:\Development\agent-roundtable` as the checkout; replace it with your own path.

```powershell
cd X:\Development\agent-roundtable
npm install
npm run build
npm link            # optional: puts `roundtable` on your PATH (otherwise use: node dist/cli/main.js …)
```

## 2. Open the room (you, in its own pane)

Run the TUI from the project folder, a linked worktree, or a scratch folder in the project.
For a repository container with a bare `.git` directory, all three locations use the same room at the
container root. A nested independent checkout uses its own room. To select a different room explicitly,
set `ROUNDTABLE_ROOT` to its existing directory. Automatic discovery refuses Git storage directories.

If an agent starts outside a project or inside Git storage, its MCP server still lists the room tools.
Each tool returns `no_room` with the reason and a next step, and nothing is sent or joined. Start the session in the project folder
or set `ROUNDTABLE_ROOT` before starting the session. If the folder becomes a project, the next tool
call can find it without a restart. Once the MCP server finds a room, it keeps that room until it exits.

To see which room a folder leads to, run `roundtable where` there, or type `/where` in the TUI. Both show the
room root, the folder you started in, the project's worktrees with their branches, and the room's data. In a
project with several worktrees, each agent's row in the TUI also says which worktree the agent works in. The top bar leaves the folder's name out
when the branch beside it has the same name; the left panel always names it.

```powershell
roundtable tui            # starts the room service automatically if it isn't running
roundtable tui --demo     # a sample room, to try the interface first
```

Type to message **everyone**. Start with `@name` to message one agent. Press `?` for keys and commands
(`/pause`, `/resume`, `/retry #N`, `/detail #N`, `/who`). If the service isn't reachable, the TUI says so
and keeps retrying.

## 3. Connect each agent (once per agent)

Give each agent the room tools, then ask it to join.

### Claude Code

```powershell
# in the repo, so the server is scoped to this project:
claude mcp add roundtable -s local -- node X:\Development\agent-roundtable\dist\cli\main.js mcp
```

Then **restart or resume** the session so it loads the server. Background session:
`claude respawn <id>`; interactive: `/exit`, then `claude --resume <session-id>`. Then tell it:

> Join the room as "claude" (use the roundtable skill).

The `/roundtable` skill lives in this repo at `.claude/skills/roundtable/`. For other repos, copy it to
`~/.claude/skills/roundtable/`.

### Codex

```powershell
codex mcp add roundtable -- node X:\Development\agent-roundtable\dist\cli\main.js mcp
```

Resume the thread so it loads the server (`codex resume <thread-id>`), then tell it:

> Join the room as "astra" — see the Room section in AGENTS.md.

### agy (Antigravity CLI)

```powershell
agy mcp add roundtable -- node X:\Development\agent-roundtable\dist\cli\main.js mcp
```

This is Kevin's act: it changes agy's own MCP config (user-level, not per project), which the room never does
(invariant 8). Relaunch agy so it loads the server, then tell the agent:

> Join the room as "gemma": run `roundtable join --as gemma` from your shell, then see the Room section in AGENTS.md.

The shell join is required, not a fallback: it hands the room the session's delivery address and scoped token, which
only the agent's shell has, and the room keeps them in memory only. After a room service restart or an agy relaunch the
agent shows `rebind_needed` and must run the same join again; messages to it wait until it does. The room delivers
with the `agy` executable named by `ROUNDTABLE_AGY_EXECUTABLE`, else `agy.exe` on the room service's PATH. Any agy
build can join, as any Claude Code or Codex build can. After an agy update, check that the first deliveries to an agy
agent reach `replied`: a change that agy doesn't report as an error still shows as `submitted`, so the absence of
`failed` or `uncertain` doesn't prove delivery.

**Note:** an agy agent hosted by an editor through ACP (`agy acp`) can't join. Its shell has no delivery address or
token, so the room refuses the join. An agy session in a terminal, or `agy -p` in print mode, can join.

### Without restarting (CLI fallback)

An agent can run `roundtable join --as <name>` in its own shell and use `roundtable send/reply/inbox/withdraw/read/who`
until its next restart picks up MCP. The CLI identifies the session from `CODEX_THREAD_ID`, an agy shell's
`ANTIGRAVITY_CONVERSATION_ID`, or its Claude parent process (including a verified environment fallback for a broken
shell chain).

### Approvals

For unattended runs, pre-approve the room tools so a call never stalls on a prompt:
- **Claude:** allow `mcp__roundtable__*` (e.g. via `/permissions`).
- **Codex:** set the tools' approval mode for the `roundtable` server in `~/.codex/config.toml`.
- **agy:** allow the `roundtable` server's tools in agy's permissions (`/permissions`), and the `roundtable join`
  shell command.

`roundtable_send`, `roundtable_join`, `roundtable_withdraw`, `roundtable_inbox` (it records what it showed you), `roundtable_rename` and
`roundtable_kick` write; `roundtable_read` and `roundtable_who` are read-only. Pre-approve all eight so a guarded send's inbox step
never stalls.

### Compaction hooks (optional)

With these hooks, the room knows when an agent is compacting its context, `/who` and `roundtable who` show it, and
slow mode is on for that agent meanwhile (see the README). Without them, the state is unknown and nothing is held back.
Nothing in the room installs them: they change your harness configuration, so you add them yourself. Claude Code normally picks them up in running sessions too. Codex runs them after you trust them.

The command always exits with 0, prints nothing, gives up after five seconds (`ROUNDTABLE_COMPACTION_HOOK_TIMEOUT_MS`) and
does nothing for a session that isn't in a running room. You can therefore install it for all repositories. Use forward slashes
in the path, because Claude Code runs hooks in Git Bash on Windows.

**Claude Code:** add these entries to `hooks` in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "PreCompact": [
      { "hooks": [{ "type": "command", "command": "node X:/Development/agent-roundtable/dist/cli/main.js compaction-hook", "timeout": 10 }] }
    ],
    "PostCompact": [
      { "hooks": [{ "type": "command", "command": "node X:/Development/agent-roundtable/dist/cli/main.js compaction-hook", "timeout": 10 }] }
    ]
  }
}
```

**Codex:** add these entries to `~/.codex/config.toml`. Then run `/hooks` in Codex and trust both hooks; Codex doesn't run them
before that.

```toml
[[hooks.PreCompact]]
[[hooks.PreCompact.hooks]]
type = "command"
command = "node X:/Development/agent-roundtable/dist/cli/main.js compaction-hook"
timeout = 10

[[hooks.PostCompact]]
[[hooks.PostCompact.hooks]]
type = "command"
command = "node X:/Development/agent-roundtable/dist/cli/main.js compaction-hook"
timeout = 10
```

**agy:** it has no compaction hook, so its state is always unknown.

If the room sees no end within three minutes (`ROUNDTABLE_COMPACTION_LIMIT_MS`), for example because the compaction was
cancelled, then it stops waiting, delivers what it held, and shows `compaction end not seen`.

## 4. Check it

- In the TUI, the header shows "N agents · N online" and each agent appears in the side panel.
- Send `@<agent> ping` from the TUI. The agent's session wakes up; its reply appears with ✓ on your message.
- In the TUI, `/detail #N` shows each delivery attempt and any error. (`roundtable doctor`, a one-command
  health check, reports registry, transport and service readiness.)

## 5. End the room

When the work is done, run `roundtable end` to see what would happen, then `roundtable end --yes`; or use `/end` in the TUI. The README
describes what it does. To go on later, run `roundtable reopen` (or `/reopen`), and ask each agent to join again.

| You see | Meaning |
|---|---|
| `room_closed` from a command or a tool | You closed the room. Nothing was sent and nobody joined. Reopen it if you want to use it |
| `can't be ended yet` | The agents it names are working, waiting for an approval or compacting. If one is working, run `roundtable pause` (or `/pause`); in a paused room, add `--resend-stop`. Answer an approval in the agent's own session. Then end the room |
| `Can't tell whether these are working` | The room can't read what those agents are doing. Look at their sessions before you confirm |
| `is closing this room` | An end has started and isn't finished. If it was cut short, the next service finishes it; `roundtable end` waits for it |
| `couldn't be reached in time` in the result | Those agents weren't told. They are removed all the same, and their next room call says that the room is closed |

## Moving from pair-poc

pair-poc (`poc/`) was the interim messaging tool. Once both agents have joined the real room:

```powershell
claude mcp remove pair-poc -s local
codex mcp remove pair-poc
```

The `poc/` folder was removed from the repo at grooming on 2026-11-30.

## Where things live

| What | Where |
|---|---|
| Who's in the room | `session.toml` at the room root (only name → harness + session id) |
| Messages and delivery state | `.roundtable/room.db` (SQLite; git-ignored) <!-- docs-check-ignore --> |
| Service | started on demand; one per project, shared by its worktrees and its container folder |

## CLI examples

Run `roundtable send --to claude --file message.txt` for multiline text without shell escaping, or pipe UTF-8 text to `roundtable send --to claude --stdin`. Agents must address recipients explicitly; a human's unaddressed send broadcasts. `roundtable read #12` fetches one complete message, and `roundtable read --after 12` pages forward. Add `--json` for stable machine-readable output. Shells that interpret `#` may require quoting it.

Each send prints a `client_message_id` to stderr before dispatch. If the response is lost, repeat the exact body, recipient intent and reply reference with `--client-message-id <same-key>`; the service deduplicates the accepted message. Queue acceptance is not proof of processing.

**Crossing guard (agents).** An agent's send needs `--snapshot <token>`: the one printed at the end of the
delivery it answers, or from `roundtable inbox` (add `--snapshot`/`--cursor` to page on; `--baseline "<reason>"` skips
history without review, and is recorded as such). A delivery's own token covers that delivery and what the agent had
already reviewed: inbox pages returned to it, skips it asked for, and tokens of ordinary sends that went through (an
urgent send confirms nothing). If anything addressed to the agent isn't covered, the send exits **4**,
queues nothing, and prints what was missed plus the exact retry (`--snapshot … --revises …`). It also exits 4 when
every agent that the message is for is compacting. `--urgent --reason "<why>"` skips the check and jumps the recipient's messages still waiting in the room (never ones its session already has); it is audited, and pause still holds it.
`roundtable withdraw <id> [--recipients a,b]` cancels deliveries not yet handed to a session. It is too late once
accepted, exits 4 if nothing was cancelled, and reports each recipient. The human's own sends are never guarded.

`roundtable join --as <name> --rebind` explicitly moves a name to a new detected native session, with a compare-and-swap guard; old delivery targets never move. `roundtable retry <id> <recipient>` is human-only; uncertain attempts also require `--confirm-uncertain` after reconciliation.

For the old hand-written registry, the human can run `roundtable migrate`. It makes a backup under `.roundtable/`, preserves both original session identities, and writes only the minimal participant fields. Unknown legacy formats are refused without rewriting.

## After a release

Within a major version, a newer service keeps working with older clients, so sessions that keep an older MCP server or
TUI keep working. To move a running room to a new build, Kevin follows these steps in order:

1. Close the old TUIs. Old TUIs reconnect automatically and can start the old service again, so they must close first.
2. Make no calls from the old MCP servers during the switch. A loaded MCP server that makes no calls stays loaded.
3. For each running project, run `roundtable shutdown` with the old CLI.
4. Update the build.
5. Start the new TUI. The service starts when a client needs it.
6. Restart or resume each agent session so its MCP server loads the new build. Within the same major version, a session that keeps its older MCP server can keep using it. Across a major upgrade, reload before using it.

**Note:** Agents can't restart their own MCP server or session. Kevin does these steps. No `/end` and no deletion of an
agent session is part of this.

### Inbox ledger upgrade

When upgrading an existing ledger to schema 4, the service first creates a verified SQLite backup under
`.roundtable/backups/room-v<old-version>-<digest>.db`. The backup includes committed changes still in the write-ahead
log. The file name includes the backup's content digest, so retries keep one copy per distinct backup.
The backup contains private room history. Keep it with the same care as the original. An unfinished file ending in
`.partial` is unusable for recovery.

The upgrade runs in one transaction. If the backup or upgrade fails, startup stops and the original ledger stays
intact. Fix the reported problem before retrying. Older services cannot open the upgraded ledger. Returning to a
pre-upgrade backup loses any activity after the upgrade.

Valid tokens keep working. The upgrade keeps proven page entries and exemptions. Earlier releases used the
same format for an initial inbox review and an unacknowledged delivery. An agent may need to review those
older messages once more after upgrading.

## Replying with less syntax

`roundtable reply <message-id> --file reply.txt` targets that message's original sender and sets its reply reference. `roundtable send --reply-to <id> --stdin` does the same when `--to` is omitted. An explicit `--to` still wins. MCP callers can use `roundtable_send({reply_to: "<id>", text: "..."})` with no `to`; an unaddressed non-reply is still refused. Reply to the specific sender rather than broadcasting acknowledgements.

CLI output is readable text by default and includes the message ID, sender evidence and delivery states. `--json` preserves the complete structured result for scripts. `roundtable doctor` is read-only: it explains how to auto-start an absent service and migrate a known legacy registry; it does neither on its own.
