# 015 Start an agent from the room

Promoted 2026-12-28 on Kevin's word. The gate's seventh answer, the decomposition into tasks, is the `015.NN_slug.md`
files beside this one, each with testable Done-when lines; their status is in their frontmatter.

This is the second of three milestones Kevin split one plan into on 2026-12-28: the project as the room (014), this
one, then a first message with a launch (016). The task files here were drafted before 014 was planned in detail:
before this milestone starts, each task is sized again against the limit of 499 lines of code, tests and fixtures,
and split with Kevin where it would cross it.

## 1. The problem, and the evidence

Kevin, 2026-12-28, in the room: to add an agent he opens a terminal, changes to the right folder, starts the harness
and asks it to join. He wants to start a session from the room and have it join by itself (ADR-0026).

## 2. The narrowest behaviour that relieves it

`/start <harness> <name> [--model <model>] [--effort <effort>]`, and `roundtable start` with the same arguments, open
a visible terminal tab in the folder the command was given in, start the harness there and ask it to join as
`<name>`. The room shows the launch as started, then as joined once the room confirms that this launch's own session
joined, or as "join unconfirmed" after a time limit.

If only one harness can prove its join (015.01), that one ships through the TUI and the CLI, and the other is refused
with a clear reason until it can.

## 3. Out of scope

- A first message with the launch (`--message`, milestone 016).
- Background (headless) sessions, stopping or restarting a session, and relaying approvals: the harness keeps its
  permissions and the session's lifetime (ADR-0026; the idea `background-agents` holds the rest).
- Launching agy. It is refused with the reason, before anything is started: an agy join needs the handoff from its own
  shell (ADR-0023).
- Several agents in one command (deferred by Kevin; the idea `start-several-agents`).
- A global settings file. Model aliases live in `src/core/config.ts` with an environment override (Kevin, 2026-12-28).
- Agents launching agents. Only the human can launch.

## 4. Decisions it touches or supersedes

- ADR-0026 (launching from the room): this milestone builds it.
- ADR-0024 (pairing sessions): a launch belongs to the pairing session it was made in; the automatic join of a launch
  that arrives after the room was ended and reopened is refused, and a fresh manual join still works.
- ADR-0016 (names): a launch never takes over or rebinds an existing name.
- ADR-0023 (agy): the reason agy is refused.
- ADR-0006 (the registry): a launch writes nothing to `session.toml`; the launched session's own join does.

No conflict with a rule in force.

## 5. New invariants

None. The existing ones decide the design:

- Invariant 5: the room never binds a session it started. The launched agent joins through the harness's existing
  identity checks, and a child's environment never carries the parent's harness identity or token variables.
- Invariant 8: the room starts a new session on Kevin's command and never stops, restarts, resumes or forks one, and
  changes no harness config or permission.
- Invariant 3: "a tab was opened" is never shown as "joined", and neither is a join by the same name from another
  session. Only a verified join that the room can tie to this launch completes it.

## 6. Interaction semantics and failure behaviour

- **Arguments.** `<harness>` and `<name>` are required and are the only positional arguments. Everything optional is
  a flag: `--model` and `--effort` (Kevin, 2026-12-28). A third positional word, an unknown flag, or a flag given
  twice is refused before a tab opens. A model alias from the room's map is replaced by its full name, and the full
  name is shown before the launch; any other value is passed to the harness unchanged. Without a model or an effort,
  the harness uses its own default.
- **Names.** A name follows the room's rule (lowercase letters, digits, `-`, `_`). Tab after the harness offers the
  first free name, counting participants and pending launches. A name in use, or pending, is refused, and it is
  checked again at the moment of the launch.
- **Where it starts.** In the folder where the TUI or CLI was started. The room root is resolved separately and
  passed to the new session, so it joins this room.
- **Which join counts.** A launch is completed only by a verified native join that carries evidence of this launch:
  its harness, its pairing session and the launch itself, not the name alone. Another session that joins under the
  name first is an ordinary join, and the launch stays pending and ends as "join unconfirmed". A manual join works as
  it always did.
- **What Kevin sees.** The new tab (Windows Terminal by default), and in the room a pending row: "started, not joined
  yet", then the participant once it joins. After the time limit (a tunable) the row says "join unconfirmed" and stays
  until Kevin dismisses it or the agent joins. A launch is never retried automatically.
- **Failures.** A terminal that cannot be opened, a harness that is not installed, an unknown harness, agy, and a
  closed room are each refused with the reason, with nothing started. A model or effort the harness refuses shows in
  its tab as the harness's own error, and the row ends as "join unconfirmed".

## Amendments

### 2026-12-28: development and planning paused (Kevin's word)

Kevin, 2026-12-28, relayed by liaison: "Oh, pause those instead. Can we finish M009 without my live presence?" Liaison
reads "those" as this milestone and 016. Development and planning here are on hold until Kevin approves them. Nothing
in the milestone's tasks or answers changes.
