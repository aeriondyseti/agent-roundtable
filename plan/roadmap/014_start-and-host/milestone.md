# 014 Start and host a room from the project

Promoted 2026-12-28 on Kevin's word. The gate's seventh answer, the decomposition into tasks, is the `014.NN_slug.md`
files beside this one, each with testable Done-when lines; their status is in their frontmatter.

## 1. The problem, and the evidence

Kevin, 2026-12-28, in the room, asked for three things and then approved the smaller ones around them:

- **Leaving:** he types `/exit` to leave the TUI and it is not a command; `/quit` is.
- **Starting an agent:** to add an agent he opens a terminal, changes to the right folder, starts the harness and asks
  it to join. He wants to start a session from the room and have it join by itself.
- **The project as the room:** his repos use the container layout (a bare `.git\`, `main\` and one worktree per task).
  From any worktree the room already resolves to the container, but from the container folder itself, or a scratch
  folder in it, `resolveRoomRoot` (`src/core/registry/root.ts`) refuses ("Bare repository has no room checkout") and the
  MCP server ends without a reason (reproduced 2026-12-24 in `X:\Development\khala`). Sessions do start there.

## 2. The narrowest behaviour that relieves it

- `/exit` does what `/quit` does. A mistyped command names the nearest one, and leaving prints one line that says leaving
  the TUI does not end the room.
- A TUI, CLI, MCP server or hook started in the container folder, or in a folder under it that is neither a worktree,
  nor inside the `.git` directory, nor a separate checkout of its own, uses the same room as the project's worktrees
  (ADR-0026). `/where` says where the room is, and the participant
  panel says which worktree each agent is in. Where no room resolves, the MCP server starts anyway and each tool says why.
- `/start <harness> <name> [--model <model>] [--effort <effort>] [--message "<text>"]`, and `roundtable start` with
  the same arguments, open a visible terminal tab in the folder the command was given in, start
  the harness there and ask it to join as `<name>`. The room shows the launch as started, then as joined once the room
  confirms that this launch's own session joined, or as "join unconfirmed" after a time limit. A first message is sent once, after the join.

## 3. Out of scope

- Background (headless) sessions, stopping or restarting a session, and relaying approvals: the harness keeps its
  permissions and the session's lifetime (ADR-0026; the idea `background-agents` holds the rest).
- Launching agy. It is refused with the reason, before anything is started: an agy join needs the handoff from its own
  shell (ADR-0023).
- Several harnesses in one command (deferred by Kevin; the idea `start-several-agents`).
- A global settings file. Model aliases live in `src/core/config.ts` with an environment override (Kevin, 2026-12-28).
- Any change to scrolling: Shift+Up, Shift+Down and the wheel are enough (Kevin, 2026-12-28).
- Agents launching agents. Only the human can launch.

## 4. Decisions it touches or supersedes

- ADR-0026 (launching from the room; one room per project): this milestone builds it.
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
- Invariant 11: nothing held for a launch (a first message) crosses into another pairing session.

## 6. Interaction semantics and failure behaviour

- **Arguments.** `<harness>` and `<name>` are required and are the only positional arguments. Everything optional is
  a flag: `--model`, `--effort` and `--message` (Kevin, 2026-12-28). A third positional word, an unknown flag, or a
  flag given twice is refused before a tab opens. A model
  alias from the room's map is replaced by its full name, and the full name is shown before the launch; any other
  value is passed to the harness unchanged. Without a model or an effort, the harness uses its own default.
- **Names.** A name follows the room's rule (lowercase letters, digits, `-`, `_`). Tab after the harness offers the
  first free name, counting participants and pending launches. A name in use, or pending, is refused, and it is
  checked again at the moment of the launch.
- **Where it starts.** In the folder where the TUI or CLI was started. The room root is resolved separately and
  passed to the new session, so it joins this room.
- **Which join counts.** A launch is completed only by a verified native join that carries evidence of this launch:
  its harness, its pairing session and the launch itself, not the name alone. Another session that joins under the
  name first is an ordinary join: the launch stays pending, ends as "join unconfirmed", and its first message is never
  sent to that session. A manual join works as it always did.
- **What Kevin sees.** The new tab, and in the room a pending row: "started, not joined yet", then the participant
  once it joins. After the time limit (a tunable) the row says "join unconfirmed" and stays until Kevin dismisses it
  or the agent joins. A launch is never retried automatically.
- **Failures.** A terminal that cannot be opened, a harness that is not installed, an unknown harness, agy, and a
  closed or paused-for-end room are each refused with the reason, with nothing started. A model or effort the harness
  refuses shows in its tab as the harness's own error, and the row ends as "join unconfirmed".
- **A first message.** `--message "<text>"` is kept exactly and shown as waiting. It is sent once, as Kevin's message,
  after the room confirms this launch's join. If that join is never confirmed, or the room ends first, it is dropped
  with a visible notice and never sent later, and never to another session that took the name.

## Amendments
