# 008 agy (Antigravity CLI) as a room harness

Promoted 2026-11-30 on Kevin's word; `fast-tracked`. The gate's seventh answer, the decomposition into tasks, is the
`008.NN_slug.md` files beside this one, each with testable Done-when lines; their status is in their frontmatter. A
fast-tracked milestone needs only answer 1 plus one task to start; its first task (008.01) fills in the rest before
any code, and Kevin confirms them.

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

Empty until 008.01 qualifies a transport. Draft, for Kevin to confirm then: an agy session joins with
`roundtable_join`, receives addressed messages as turns through agy's native transport, sends and reads through the
same MCP tools, and shows in `roundtable who` and the TUI with honest (possibly `unknown`) usage and activity.

## 3. Out of scope

Empty until 008.01. Draft: launching agy sessions for the room; agy usage and activity observers beyond what is
cheap and read-only (unknown is shown as unknown, invariant 3); the Antigravity desktop app's conversations, which
`agy acp` already hides.

## 4. Decisions it touches or supersedes

Empty until 008.01. Adding a third native transport and widening `Harness` changes a public surface (the
`session.toml` `harness` value, the envelope's harness budget, the CLI's `--json`), so it likely earns a decision
record on Kevin's instruction once the transport is chosen. `docs/reference/design.md` Scope moves agy from Out to
In in the task that lands the adapter.

## 5. New invariants

Empty until 008.01. Invariants 1 and 8 name the Claude pipe and `codex queue`; the agy transport joins that list,
and invariant 5 needs the verified way an agy MCP caller is tied to its conversation id.

## 6. Interaction semantics and failure behaviour

Empty until 008.01.
