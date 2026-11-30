# agy 1.5.20: what could carry room messages (survey, 2026-11-30)

A desk survey with no model calls and no session touched. It is the starting point for 008.01, not evidence that
anything qualifies. **Outcome:** 008.01's live probes settled the open questions below. ACP runs a second writer
and is not a transport. The transport is the undocumented `agy agentapi send-message`, found after this survey, through the
recipient's own agy process. See that task's Notes and Evidence.

## What was run

- `agy --version` → `1.5.20`; `agy --help`; `agy help remote-control|conversations|acp|mcp`; `agy changelog`.
- `node attachments/acp-list-probe.mjs <cwd>` (deleted since; it is in git at `2c02a99`): spawns `agy acp`, sends
  `initialize` and `session/list`, prints capabilities and session metadata, kills the server. It never sends
  `session/prompt`, `load` or `resume`. 008.01's `attachments/probes/acp-client.mjs list` replaces it, with a filter
  to the probe folder, so it does not print what this survey saw.

## Findings

**ACP addresses the CLI's own conversations.** `initialize` answered `Antigravity ACP Server 1.5.20`,
`protocolVersion: 1`, with `loadSession: true` and `sessionCapabilities` `resume`, `close`, `load`, `list` and
`additionalDirectories`, plus `_meta.antigravity.systemPrompt.append`. `session/list` returned the CLI's saved
conversations (`sessionId`, `cwd`, `title`, `updatedAt`), the same ids as
`~/.gemini/antigravity-cli/conversations/<id>.db`. The changelog says `session/list` hides other apps' (the desktop
app's) conversations, and that `session/load` can attach "to a running session" and replay its pending permission
prompts. Whether "running" covers a conversation open in a separate interactive `agy` process is the open question.
If it does, `session/resume` plus `session/prompt` is a `codex queue` analogue. If it doesn't, it forks the
conversation.

**Remote Control queues messages into a live session.** `agy remote-control start|status|stop` registers a daemon;
`agy --remote-control` connects a CLI session to it. The changelog describes a queued-messages card in the browser
view ("Sends after agent finishes working", `Send Now`), so a message sent to a busy session waits for the turn to
end. It is native, but it was only seen through Google's browser view; no local endpoint was found.

**Presence files.** `~/.gemini/antigravity-cli/presence/<conversation-id>.lock`, zero bytes, one per conversation
that has been opened. Whether a live process holds a lock on it (a liveness signal) is untested.

**Not transports.** Print mode (`agy -p --conversation <id>`) starts its own process on the conversation (a
resume, invariant 8). Hooks (`hooks.json`) would be a second delivery path (invariant 2) and cannot wake an idle
session. `--input-format stream-json` drives a session the caller launched, which is the launching the room
leaves out.

**Identity today.** `src/mcp/identity.ts` and `src/cli/identity.ts` stop the parent walk at an `agy` or `gemini`
ancestor and treat it as another harness. Node is deliberately not a stop, because agy and gemini run under node.
No agy environment variable naming the conversation was looked for yet.

## The predecessor

claudex-pair (its agy pairing instructions, in the claudex-pair repository) ran agy as a third pair agent through
`pair wait` in a background task, re-armed on every timeout. That is model-side waking, which the room exists to
remove.
