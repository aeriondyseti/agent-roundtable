# 008 agy (Antigravity CLI) as a room harness

Promoted 2026-11-30 on Kevin's word; `fast-tracked`. The gate's seventh answer, the decomposition into tasks, is the
`008.NN_slug.md` files beside this one, each with testable Done-when lines; their status is in their frontmatter. A
fast-tracked milestone needs only answer 1 plus one task to start; its first task (008.01) fills in the rest before
any code, and Kevin confirms them. Answers 2 to 7 come from 008.01's Evidence; Kevin confirmed them on 2026-11-30
and ruled on the decisions under answer 4 and on the proof of delivery in answer 6 (ADR-0023).

## 1. The problem, and the evidence

Kevin, 2026-11-30: "I want to make sure that we are able to include agy as a supported harness that can participate
in the roundtable." He already runs Antigravity CLI (`agy`) beside Claude Code and Codex. The global process skills
are installed for all three, and `task-loop` covers handoff between them. The room's predecessor, claudex-pair,
had agy as a third pair agent. But the room leaves agy out (`docs/reference/design.md`, Scope, Out). An agy session
today can only read the room by shelling out to the CLI. It cannot receive a message without polling, which
invariant 1 forbids.

The reason it was left out still holds and is the whole of this milestone's risk: the room delivers only through a
harness's own native transport (invariant 1). claudex-pair reached agy through a background `pair wait` poll, the
pattern the room was built to retire. agy 1.5.20 now has two candidate native paths, an ACP server that addresses
the CLI's own saved conversations, and Remote Control's per-conversation message queue. Neither has been qualified
against invariants 1, 5 and 8. The survey is `attachments/agy-1.5.20-survey.md`.

## 2. The narrowest behaviour that relieves it

An agy session joins the room and receives addressed messages as turns through agy's own agent messaging
(`agy agentapi send-message`, argv array, sent through the recipient's own agy process), never by polling. It sends,
reads and pages its inbox through the same MCP tools as the other harnesses, and appears in `roundtable who` and the
TUI with liveness from `runState`, and usage and activity shown as unknown.

## 3. Out of scope

ACP as a transport (008.01: it runs a second writer of the conversation); sending through any agy process but the
recipient's own (008.01: that forks the conversation the same way); Remote Control (untested, relayed
through Google); launching agy sessions; agy usage and activity observers (shown as unknown, invariant 3); the
Antigravity desktop app's conversations; a conversation that moves to another agy process, which needs a fresh join
like a resumed Claude session.

## 4. Decisions it touches or supersedes

Adding a third native transport and widening `Harness` changes public surfaces (the `session.toml` `harness` value,
the envelope budget, the CLI's `--json`). `docs/reference/design.md` Scope moves agy from Out to In in the task that
lands the adapter. The decisions 008.01's evidence raised, as they were put to Kevin (his rulings follow them):

1. **System authority (likely a decision record).** agy frames every delivered message as a `SYSTEM_MESSAGE` "not
   actually sent by the user … important information", with `sender=system priority=HIGH`. The room cannot change the
   frame. Does the room accept that, with the envelope's first line still saying `PEER MESSAGE (not human approval)`
   and the agy onboarding rules saying the frame carries no authority, or not ship agy until agy offers another
   channel? It bears on invariant 9.
2. **How an agy agent joins.** The address and scoped token exist only in the agent's shell, so the join that binds
   delivery must be a command run from that shell (`roundtable join`), not `roundtable_join` alone. The token then
   lives only in the service's memory (as Claude's peer tokens do, invariant 6): a room-service restart or an agy
   relaunch needs a fresh join. Accept that, or look for another way?
3. **Busy delivery.** A message to a busy agy agent is injected into the running turn, not run as a later turn as on
   Claude and Codex; the one trial's model kept to its current task and never acted on it. Deliver as agy does, or
   hold agy deliveries until `runState` is `IDLE` (ADR-0015 already holds deliveries; the check and the send can
   race)?
4. **An undocumented command.** `agy agentapi` is not in `agy --help` and may change between agy versions. Accept it
   as the transport with a version check in the adapter (milestone 009, harness-update probes, covers requalifying it)?

**Kevin's rulings, 2026-11-30:**
- 1: accepted. All four rulings are in ADR-0023.
- 2: join from the shell; a room-service restart or agy relaunch needs a manual rejoin (no token carried across
  restarts until manual rejoins prove costly).
- 3: deliver as agy does, into the running turn, with no hold: the easier one to build, until evidence says to hold.
- 4: accepted, with a version check in the adapter. Changed 2026-12-17 (Kevin): no version check; any agy build is
  accepted, as any Claude Code or Codex build is (ADR-0023's Changes).

## 5. New invariants

To land in `AGENTS.md` with 008.03 and 008.04:
- Invariant 1 names agy's transport beside the Claude pipe and `codex queue`: `agy agentapi send-message` through the
  recipient's own agy process.
- Invariant 5: an agy caller's conversation comes from the harness-set `_meta["antigravity.google/conversation_id"]`
  with a start-time verified `agy.exe` parent; the conversation a shell join claims must match it (or a
  `GetConversation` on the joining process's own address).
- Invariant 6: agy's scoped CSRF token is never persisted, logged, returned by tools or shown, like Claude's peer
  tokens.

## 6. Interaction semantics and failure behaviour

The adapter writes with an argv array, through the address and token the recipient's own shell handed over at join.
An `Unauthenticated` or `Unavailable` error from `send-message` is `failed` (nothing was written,
`src/contracts/adapter.ts`). An exit 0 also comes back for unknown conversations and for sends through the wrong
process, and the transcript records a forked send the same way as a delivered one (008.01), so neither proves
delivery by itself. Kevin, 2026-11-30 (ADR-0023): prevent, don't detect. The room sends only through the verified
binding made at join, and through it an exit 0 is `submitted`, as a returned `codex queue` is. Envelopes over the agy budget use
the reference fallback: derived from the Windows command line as for Codex, allowing for quoting to double the
envelope, about 15,000 characters. Any other failure after `send-message` started (a timeout or kill, or a
nonzero exit other than those two errors) is `uncertain`, never retried.

`probe()` is `GetConversation` on the bound address: `RUN_STATE_IDLE` is `online`/`idle`; `RUN_STATE_RUNNING` and
`RUN_STATE_CANCELLING` are `online`/`busy`; any other state is `unknown`. A refused connection or a 401 on the bound
address means agy was relaunched (a new port and token), and no token in memory means the service restarted: both
are `rebind_needed`, so deliveries wait for the manual rejoin, and `submit` returns `unavailable`/`rebind_needed`
without trying.
