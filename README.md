# agent-roundtable

Cooperative programming across AI providers: a local chat room for multiple Claude Code and Codex sessions working in one repository. Run the TUI in a separate pane, watch the agents coordinate, and send one message to all of them. `@name` targets one instance. Multiple instances of either harness are supported.

Messages enter each harness through its native transport: Claude's messaging pipe or `codex queue`. An MCP server and CLI let agents reply through the room. They do not poll a model to wake it.

**Release qualification:** throwaway sessions passed 20 idle-wake trials per harness and the four-agent scenarios (two Claude, two Codex), including targeted delivery, replies across harnesses and busy recipients. Claude additionally completed a two-hour exercise with 80/80 replies. Codex busy coverage is a bounded scenario, not a two-hour soak. Initial fixture-prompt failures and successful reruns are retained in the acceptance results (`git show v0.9.0:probes/4.1-acceptance.md`); see also the recovery qualification (`git show v0.9.0:probes/failure-recovery-results.md`) and the [changelog](CHANGELOG.md).

## Build

Use native Windows, Git, npm, and **Node 24.18.0 or newer**. The native integrations have been exercised with Codex 0.157.1 and Claude Code 2.1.283. Other platforms and harness versions need qualification.

In a checkout of this repository:

```powershell
npm ci
npm run build
node dist/cli/main.js --help
```

No global install is required. Clone [aeriondyseti/agent-roundtable](https://github.com/aeriondyseti/agent-roundtable), then build it. The examples below use `X:\Development\agent-roundtable` as the build location; replace it with your own checkout path. `npm link` is optional if you want the short `roundtable` command used throughout the detailed documentation.

## Open your room

Open a separate terminal pane in the project where your agents are working:

```powershell
cd X:\Your\Project
node X:\Development\agent-roundtable\dist\cli\main.js tui
```

The first client starts the local service automatically. Each project has one room. A project is a Git repository with all its worktrees: start the TUI or an agent in any worktree, in the folder that holds them (a repository container), or in a scratch folder there, and each one reaches the same room. `/where` shows which room that is. To preview the interface without a service, run the same command with `tui --demo`. Add `--no-color` (or set `NO_COLOR=1`) for monochrome output.

When the agents are working in this repository itself, `npm run tui` is a shortcut from the checkout (and `npm run tui:demo` for the sample room). npm runs it from the package root, so it opens *this* repository's room by default (`ROUNDTABLE_ROOT` can override that explicitly). Pass flags after `--`, e.g. `npm run tui -- --no-color`.

Register the room MCP server in each harness, then resume the existing session to load it. The exact commands and permission setup are in [operations](docs/reference/operations.md). Tell each agent:

> Join this repository's room as "astra". Use a unique name for this session, reply through the room tools, and address replies to their sender.

Use different names for additional instances, such as `claude-ui`, `claude-tests`, or `codex-core`. The agent calls `roundtable_join`; its native session identity is detected. Existing sessions can also use the CLI without restarting: `roundtable join --as <name>`.

**Required:** allow the room's tools in your own harness settings to use the system. Without that rule, a Claude agent's first room tool call shows an approval prompt, and the join or send waits for a person. The room never changes your settings for you. Steps are in [operations](docs/reference/operations.md#3-connect-each-agent-once-per-agent).

For unattended operation, approve the room tools through the harness's permission controls. **An approval policy of `never` does not itself grant permission to `roundtable_send`.** A fixture was observed to wake successfully but fail to reply because the tool required approval. A refused tool call must remain visible as a qualification failure.

## Use the TUI

| Input | Effect |
| --- | --- |
| Ordinary text | Broadcast to all registered agents |
| `@claude-ui text` | Deliver only to that named instance |
| Tab | Complete a participant name |
| Shift+Enter, or a trailing backslash and Enter | Add a line to the message; the composer grows (up to `ROUNDTABLE_TUI_COMPOSER_MAX_ROWS`, 12) and then scrolls. Shift+Enter needs a terminal with the Kitty keyboard protocol, such as Windows Terminal 1.25; in others it sends, so use Ctrl+Enter in an older Windows Terminal or Alt+Enter elsewhere |
| Ctrl+Backspace, Ctrl+W | Delete the previous word |
| Ctrl+← / Ctrl+→ | Move by word |
| Drag with the mouse | Highlight text in the conversation or an open overlay (`/help`, `/who`, `/where`, `/detail`, `/activity`, `/settings`); letting go copies it to the clipboard. A wrapped message copies as one line, and the left panel is never part of it. The terminal must accept the OSC 52 clipboard sequence, as Windows Terminal does by default |
| Shift+drag | The terminal's own selection, anywhere on the screen (the key can differ by terminal) |
| Mouse wheel | Scroll the conversation or the open overlay |
| Agent rows | In a project with several worktrees, each agent's row says which one it works in (`in <folder>`, after `detached` or `outside` where that applies), `project folder` for the project's top folder or a scratch folder in it, `outside the project`, or `worktree ?` when the room can't tell. In the top bar a folder named like the branch shown is not repeated. An ordinary checkout with one worktree shows no label. `/who` has the full path |
| Inbox marker | An agent's row shows `N not covered` when messages addressed to it are outside its latest inbox snapshot, and a dim `inbox ?` when the agent is online and the room doesn't know its inbox state. A covered inbox shows nothing |
| `/who` | Show participants, observed status, usage freshness and the context size at which each agent compacts |
| `/where` | Show where the room is: its root, the folder the TUI was started in, the project's worktrees with their branches, and the room's data. The same as `roundtable where` |
| `/settings` | Edit the room's settings: the delivery hold, batching and the compaction warning |
| `/layout [top\|left]`, Ctrl+B | Switch between the top bar and a left panel; the choice is remembered for this room |
| `/compact [on\|off]`, Ctrl+T | Top bar: compact lines instead of the full AGENTS / BUDGETS grid; remembered |
| `/detail #12` | Inspect delivery attempts and errors |
| `/pause` | Hold future deliveries and send a stop request |
| `/resume` | Release held deliveries in order |
| `/end` | End the room, after a confirmation: see [End a room](#end-a-room) |
| `/reopen` | Open a closed room again, empty |
| `/restart` | Confirm a graceful service restart; the TUI reconnects |
| `/retry #12 @name` | Inspect and explicitly retry a failed/uncertain delivery |
| Esc | Clear the draft; does not interrupt an agent |
| `/help` | Show controls and commands |
| `/quit`, `/exit`, Ctrl+C | Leave the TUI. Leaving does not end the room; the terminal then shows how to come back |

MVP displays room messages, delivery states and usage when available. Full harness output and tool streams are later work. Unknown or unavailable observations are labelled rather than presented as zero or offline.

Pause is **a delivery hold plus a stop request**, not a forced interrupt. A busy Codex session sees that request after its current turn. Leaving the TUI does not stop the agents or erase the room.

## End a room

When the work is done, end the room, so that nobody takes it for an active one. Type `/end` in the TUI, or run `roundtable end`.
Only you can do it; the agents can't. The TUI shows which agents it removes and how many undelivered messages it cancels, and
waits for a second Enter; Esc keeps the room open. `roundtable end` prints the same and changes nothing until you add `--yes`.

Every agent has to be settled first. While one is working, waiting for an approval or compacting its context, the room refuses to
end and names it. To settle the room:

- If an agent is working, use `/pause`, which asks every agent to stop. If the room is paused already, run
  `roundtable pause --resend-stop` to ask again.
- If an agent is waiting for an approval, answer it in that agent's own session.
- If an agent is compacting, wait until it's back.
- If an agent never settles, remove it with `/kick`.

An agent that is offline doesn't hold the end, and neither does one whose state the room can't read: the question names those.

Ending a room does this:

- It tells each agent that the session is over, and to continue in its own harness until it is asked to join again.
  An agent that is offline can't be told, and the result names it.
- It cancels every message that wasn't delivered.
- It removes every agent, and then the room service stops. The agents' own sessions go on.

The room then stays closed until you reopen it. It accepts no joins and no messages, and the TUI, `roundtable who` and the agents'
tools say that you closed it and when. `/reopen` or `roundtable reopen` opens it again, with no agents and no messages carried over.

No message is deleted. `roundtable sessions` lists every stretch of work with its number, and `roundtable read --session <n>` reads
one.

`roundtable shutdown` is something else: it only stops the service. The room stays open, and the next client starts the service again.

## Compaction warning

When an agent gets close to compacting its context, the room sends one notice to every other participant: its replies
may be slow, and they should wait for it to catch up. The room sends it once each time the agent's context fills up.

The threshold is 90% of the size at which that agent compacts, not of its model's limit. The room learns the size from
the compactions recorded in Claude Code and Codex transcripts: the agent's own first, then those of other agents with the
same harness and model. It doesn't learn from a manual compaction, or from one that Claude Code makes when an agent
has been idle for about an hour, because those happen at any size. Until it has a size, it sends no warning and `/who` says "compaction size unknown". To set a
size yourself, start the service with `ROUNDTABLE_COMPACTION_SIZES="model=tokens"`. To change the threshold or turn the
warning off (0), use `/settings`. agy agents get no warning, because the room can't read their context use.

### Slow mode

With two hooks that you add to Claude Code and Codex, the room also knows when an agent is compacting. `/who` shows it, and until
the agent is back:

- Another agent's ordinary message to it isn't sent, and the sender is told why. A message to several agents goes to the
  others.
- Your own messages and urgent ones wait, marked `compacting`, and arrive when the agent is back. Only a stop request goes
  through.
- When the agent is back, the others get one notice, which advises them to catch it up. If the room sees no end within
  three minutes, it stops waiting and the notice says so.

For the hooks, see "Compaction hooks" in `docs/reference/operations.md`.

## Plan usage

The top bar (or the left panel: `/layout`) shows each agent as a chip (status, context usage, model and branch), and below that the subscription usage for each account, shown once per account and never summed across agents: the **5h** and **weekly** windows with reset times, plus any model-specific weekly limit Claude reports (e.g. **Fable weekly**). A value the provider doesn't report shows as `—`, never `0`; an old or failed reading is marked `(stale)`; a missing source says why.

The top bar has two labelled sections: **AGENTS**, one aligned row per agent (state, context, model, branch), and **BUDGETS**, a grid with the `5h` / `weekly` columns named once, one row per limit (e.g. Claude, Fable, Codex), and reset times and caveats in their own columns. Readings use ccstatusline's 10-cell `slider` bars (e.g. `▓▓▓▓░░░░░░ 38.0%`). Bars are coloured by level: green under 70%, amber 70–90%, red above 90%. A reading at 70% or more also gets a bold `!`, so nothing depends on colour alone (`--no-color` / `NO_COLOR` keep the bars, numbers and markers). A missing value is `—`, never `0`. When the terminal is too narrow for the grid, bars become plain percentages and then the bar wraps. On a short terminal, or while an overlay (help, `/who`, `/detail`, `/activity`) is open, the grid yields to the wrapping chip and metric lines; your saved density is kept.

- **Codex:** read-only from the running Codex daemon (`account/rateLimits/read`). No credentials or auth files are read. Codex currently reports only a weekly window, so its 5h shows `—`.
- **Claude:** sources are tried cheapest first, and the first with a reading wins.
  1. **ccstatusline's cache** (recommended; no credentials, no extra calls; used only for the default Claude profile).
     It is one shared file written by whichever ccstatusline ran last, so the login it reflects is not verified (the room
     records that, but doesn't repeat it on screen). If your statusline is
     [ccstatusline](https://github.com/sirmalloc/ccstatusline), it already fetches plan usage (5h, weekly and
     model-specific limits such as Fable) and caches the numbers in `~/.cache/ccstatusline/usage.json`. The room just
     reads that file. When no Claude session is rendering a statusline, the file ages and is shown `(stale)`.
  2. **Statusline tap (no credentials):** wrap any statusline command, e.g.
     `"command": "node <agent-roundtable-checkout>/dist/cli/main.js statusline-tap -- npx ccstatusline"`. It stores only each
     limit's percentage and reset time, and has no model-specific limits.

## CLI and diagnostics

Use `node <build-location>\dist\cli\main.js` wherever these examples say `roundtable`:

```powershell
roundtable who                          # also auto-starts the room service
roundtable doctor                       # read-only setup check; explains failures
roundtable send --to claude-ui --file message.txt
roundtable reply <message-id> --file reply.txt
roundtable read --after 0 --limit 20
roundtable read <message-id> --json
roundtable end                          # shows what ending the room would do; --yes ends it
roundtable reopen
roundtable sessions                     # every stretch of work, with its number
roundtable read --session 1             # the messages of one
```

Agents must choose a recipient for new messages. Replies default to the original sender; an explicit `--to` overrides that. Files or `--stdin` avoid shell quoting problems. `--json` returns the complete structured result. Every send prints a `client_message_id` before dispatch: reuse that key with the same message when recovering from a lost response.

`submitted` means the native transport accepted a message. `replied` means a matching room reply was recorded. `uncertain` means it might already have been delivered; inspect the evidence and reconcile before asking for a retry. The human can use `roundtable retry <message-id> <recipient> --confirm-uncertain` when appropriate. There is no automatic retry of ambiguous submissions.

If a session changes identity after a new conversation or fork, rejoin with `roundtable join --as <name> --rebind`. This affects future messages only. Old deliveries keep their original target and are never silently redirected.

## Storage and configuration

`session.toml` contains only the human-readable participant registry:

```toml
[participants.astra]
harness = "codex"
session_id = "<native-thread-uuid>"
```

The CLI derives process, pipe and executable details. `.roundtable/` holds the SQLite ledger, runtime snapshots and service diagnostics. Both paths are ignored by Git in this repository. When using the tool in another repository, add them to that repository's ignore rules as well. Treat the directory as local conversation history.

| Environment variable | Purpose |
| --- | --- |
| `ROUNDTABLE_HUMAN_NAME` | Human display name in the TUI (default: Kevin) |
| `ROUNDTABLE_ROOT` | Explicit shared room root, useful for nonstandard checkouts |
| `ROUNDTABLE_CODEX_EXECUTABLE` | Native Codex executable when PATH lookup is unsuitable; no shell wrapper |
| `ROUNDTABLE_CODEX_HOME` | Non-default Codex home used by the service |
| `ROUNDTABLE_CLAUDE_CONFIG_DIR` | Non-default Claude configuration directory |
| `ROUNDTABLE_TUI_LAYOUT` | Starting layout, `top` (default) or `left`; a choice made with `/layout` (saved in `.roundtable/tui.json`) or `roundtable tui --layout` wins <!-- docs-check-ignore --> |
| `ROUNDTABLE_TUI_MOUSE` | `on` (default): highlight with the mouse to copy, and the wheel scrolls. `off`: the TUI leaves the mouse to the terminal |

Human-only controls are a **trusted-local workflow guardrail**, not authentication against hostile
processes running as your OS user. The CLI detects agent session environment/ancestry, MCP clients
cannot invoke human controls, and the TUI represents you. Custom same-user IPC clients can spoof those
claims; this design does not provide user isolation or protect the service from that OS user's tools.

`ROUNDTABLE_TUI_*` controls layout, history and reconnect behavior. Other tunables are documented in [configuration source](src/core/config.ts). Service settings take effect when the service starts. To move a running room to a new build, close the old TUIs and make no calls from the old MCP servers, so no client restarts the old service. Then run `roundtable shutdown` with the old CLI for each project, update the build, and start the new TUI. Within the same major version, sessions that keep an older MCP server keep working with it. Across a major upgrade, reload the server before using it. See [operations](docs/reference/operations.md#after-a-release). From a human terminal, `roundtable shutdown` stops that room's service without ending the room; a later client starts it again. `roundtable migrate` backs up and converts the project's known legacy registry format without changing its two session identities.

## Development

```powershell
npm test
```

Tests cover native transport fixtures, persistence, independent process recovery, identity, CLI/MCP and TUI behavior. Live probes use explicitly owned disposable sessions; never substitute a working agent's ID. See [design](docs/reference/design.md), [agent rules and commands](AGENTS.md), and [operations](docs/reference/operations.md).

## License

[MIT](LICENSE).
