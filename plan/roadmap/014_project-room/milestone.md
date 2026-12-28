# 014 The project is the room

Promoted 2026-12-28 on Kevin's word. The gate's seventh answer, the decomposition into tasks, is the `014.NN_slug.md`
files beside this one, each with testable Done-when lines; their status is in their frontmatter.

This is the first of three milestones Kevin split one plan into on 2026-12-28: this one, then starting an agent from
the room (015), then a first message with a launch (016). Each ends in a release he can use by itself.

## 1. The problem, and the evidence

Kevin, 2026-12-28, in the room:

- **Leaving:** he types `/exit` to leave the TUI and it is not a command; `/quit` is.
- **The project as the room:** his repos use the container layout (a bare `.git\`, `main\` and one worktree per task).
  From any worktree the room already resolves to the container, but from the container folder itself, or a scratch
  folder in it, `resolveRoomRoot` (`src/core/registry/root.ts`) refuses ("Bare repository has no room checkout") and
  the MCP server ends without a reason (reproduced 2026-12-24 in `X:\Development\khala`). Sessions do start there.
  He wants the room to run in the container, so the agents in it reach every worktree and scratch file.
- **Outside any project** the MCP server also ends without a reason (reproduced 2026-12-24 in `C:\Users\you\Cowork`),
  and the harness only reports "Connection closed".

## 2. The narrowest behaviour that relieves it

- `/exit` does what `/quit` does. A mistyped command names the nearest one, and leaving prints one line that says
  leaving the TUI does not end the room.
- A TUI, CLI, MCP server or hook started in the container folder, or in a folder under it that is neither a worktree,
  nor inside the `.git` directory, nor a separate checkout of its own, uses the same room as the project's worktrees
  (ADR-0026).
- Where no room resolves, the MCP server starts anyway and each tool says why.
- `/where` and `roundtable where` say where the room is and which worktrees the project has, and the participant
  panel says which worktree each agent is in.

## 3. Out of scope

- Starting an agent from the room (milestone 015) and a first message with it (016).
- Any change to scrolling: Shift+Up, Shift+Down and the wheel are enough (Kevin, 2026-12-28).
- Creating, removing or switching worktrees from the room. `/where` only reads.
- A room for a folder outside every Git project. The MCP server says there is none; `ROUNDTABLE_ROOT` stays the
  way to choose one.
- Moving this repository itself to the container layout (the chore `move-to-container-layout`).

## 4. Decisions it touches or supersedes

- ADR-0026 (one room per project; the container is the room root): this milestone builds that half of it.
- ADR-0006 (the registry): `session.toml` stays at the room root, which for a container is the container folder.
- ADR-0025 (hooks only report): the compaction hook resolves the same root and still exits 0 and prints nothing.

No conflict with a rule in force.

## 5. New invariants

None. Invariant 3 decides two details: `/where` and the participant labels show a fact that can't be read as
unknown, and the parting line never says that the service or an agent is running.

## 6. Interaction semantics and failure behaviour

- **Which room.** The nearest Git project decides. In a container that is the container folder, from the container
  itself, from a scratch folder in it and from each worktree. An independent checkout nested inside a container keeps
  its own room. `ROUNDTABLE_ROOT` overrides everything, as before.
- **Refused, with the reason and the way out (`ROUNDTABLE_ROOT`):** a folder inside the `.git` directory, and a
  standalone bare repository.
- **No room here.** The MCP server answers `initialize` and lists its tools; each tool returns one plain error that
  says why there is no room and what to do. It never ends the process. The CLI and the TUI keep refusing with their
  error, as they do today.
- **Existing rooms.** A room that sits in a container's top folder today keeps its path, so its endpoint, ledger and
  history are unchanged.
- **Leaving.** `/exit`, `/quit` and Ctrl+C behave alike. The parting line has its own wording for a closed room, the
  demo and a lost connection.

## Task sizes

Kevin, 2026-12-28: each task stays under 500 lines. The limit is 499 lines of code, tests and fixtures together; docs
don't count. An owner who sees a task about to cross it stops and splits it with Kevin first. Estimates from the
planning (codex read the source for them):

| Task | Code | Tests and fixtures |
| --- | --- | --- |
| 014.01 `/exit`, hint, parting line | 80 | 120 |
| 014.02 project room root, container fixture | 60 | 220 |
| 014.03 MCP server without a room | 75 | 150 |
| 014.04 worktree inventory, `roundtable where` | 180 | 170 |
| 014.05 `/where` in the TUI | 100 | 135 |
| 014.06 worktree labels | 180 | 180 |
| 014.07 onboarding and acceptance | 120 | 100 |

014.01 and 014.02 depend on nothing and start together. 014.03 and 014.04 follow 014.02, with 014.04 first, so
014.05 and 014.06, which follow it, can start while 014.03 is built. 014.07 is last.

## Amendments
