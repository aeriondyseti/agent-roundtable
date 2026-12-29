---
title: "Background agents: the TUI as the single point of control"
raised-by: Kevin
date: 2026-09-28
trigger: Kevin wants agents to run without terminals of their own, or a harness makes headless hosting its default
---
# Background agents: the TUI as the single point of control

Was task 006.02, planned and never started; moved back to ideas at grooming on 2026-11-30, on Kevin's word.

Raised 2026-09-28 by Kevin. Agents run backgrounded, with no terminal UI of their own. The room TUI becomes the one
place to watch, direct and control every connected agent.

What it would pull forward (each agent's own terminal covers these today):

| Need | Why | Candidate mechanism |
| --- | --- | --- |
| Seeing the work | With no terminals, a messages-only view leaves Kevin blind to tool calls | The transcript observer (the activity view, task 6.1) becomes required |
| Permission prompts | No pane to answer them, so the agent stalls | Pre-approved policies (allowlists, auto modes) or passing approvals through the TUI |
| Hard stop | Pause is only a request, and there's no Esc key | `claude stop`; Codex `turn/interrupt` through the app-server |
| Lifecycle | ADR-0026 leaves each launched session under its harness's control | The room would also manage background sessions and stop them |

Design guidance meanwhile (no commitment): keep the delivery adapters independent of how the agent is hosted (don't
assume a TUI is attached), so this remains possible.

## Done when, if promoted

- [ ] Agents can be registered while running headless
- [ ] The TUI shows their state, with approval or attach hand-off
- [ ] Interrupts or stops work where the harness supports it; everything else is gated on the check results below

## Notes

The old roadmap marked owners and Done-when as provisional, to be refined before execution.

### Check results (2026-09-28, while the idea was parked)

All checks used throwaway sessions and threads. Details: `background-agents/claude-background-results.md` and
`background-agents/codex-background-results.md` (runner `probes/codex-background-check.mjs`).

| Capability, with no TUI | Claude Code 2.1.283 (`--bg`) | Codex 0.157.1 (app-server daemon) |
| --- | --- | --- |
| Host the agent | ✅ `claude --bg -n <name>` | ✅ daemon `thread/start`, or adopt with `thread/resume` |
| Wake on a message | ✅ pipe message | ✅ `codex queue` consumed while idle (about 0.2 s to turn start); busy → next turn |
| Watch the work | ✅ live transcript JSONL; registry `status`/`waitingFor`; `claude agents --json` | ✅ rollout JSONL grows with tool calls, results, tokens and interruptions |
| Approve a permission prompt | ❌ only through `claude attach` or agent view; a priority `now` message *denies* it | ✅ the approval request reaches subscribed app-server clients and survives disconnects (replayed on reconnect); cancel verified, **grant not tested** |
| Soft interrupt (keep the session) | ❌ no external path | ✅ `turn/interrupt` cancelled a running turn in about 0.2 s; the thread resumes |
| Hard stop | ✅ `claude stop <id>` in under 1 s; resumes on the same id | (`turn/interrupt` suffices) |
| Headless per-message fallback | — | `codex exec resume` keeps the id when the thread is unowned, but **fails** when the daemon or a TUI holds it |

Takeaways:
- Codex is the more controllable background harness: approvals and soft interrupt both go through its app-server.
- Claude's gap is approvals. Pre-scope permissions (`--allowedTools` / `--permission-mode`) or hand off to
  `claude attach` when `waitingFor` shows a prompt.
- Untested: long-idle expiry, daemon restart, the documented 30-minute unload grace, and repeated-trial
  reliability.

What was known before the checks: a pipe message wakes a `--bg` Claude session, and the Claude participant in this
project was itself a background session driven by messages
(`git show v0.9.0:findings-claude-messaging.md`). `codex queue` items only ran once a TUI had the thread loaded
(`git show v0.9.0:findings-codex-messaging.md`); a guaranteed but less elegant fallback is `codex exec resume
<thread> "<message>"`, serialized, one per message, for background-only agents.

Original questions, which the two attached reports answer for the versions tested:
1. Codex: does a daemon-hosted thread consume `codex queue` items on its own, and how do you move a thread onto the
   daemon (or background it)?
2. Claude: what happens to a permission prompt in a `--bg` session?
3. Hard stop: `claude stop` and Codex `turn/interrupt`, including the effect on the session's resumability.
4. Observation: transcript tailing for background sessions of both harnesses.
