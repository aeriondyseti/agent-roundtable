---
title: Let an agent restart the room service
raised-by: Kevin
date: 2026-12-28
trigger: Kevin pulls it into a milestone when planning reaches it
---
# Let an agent restart the room service

Kevin, 2026-12-28: "I think I would like for an agent to be able to use the CLI to restart if needed. So if we do any
kind of checks there, that's security we don't need." He wants to handle these situations:

- **MCP too old?** It just works, unless a major version has dropped.
- **Server too old?** An agent can shut it down and restart it with a command that joins the room, or with whatever
  works without new commands.

Kevin also said: "File it as an idea, but I reserve the right to pull it into the next milestone when we get to
planning it."

Nothing is built. Agents don't restart the service today, and `AGENTS.md` says so.

## What the code does today

- `roundtable shutdown` is refused unless the caller is the human (`src/core/service/service.ts:462`, `requireHuman`
  in `src/core/service/validation.ts:40`). In an agent's shell the CLI resolves the caller to that agent, so the
  command is refused.
- After an update, `roundtable shutdown` followed by `roundtable_join` starts the new service. The client spawns
  the built service entry point from disk when none is running (`src/ipc/client.ts:67-80`).
- A newer client with a different protocol version can't reach an older service to stop it, because the service checks
  the protocol at hello, before it accepts shutdown (`src/ipc/server.ts:48`).

## Points to settle

- **Which command.** There is no `restart` command today, only `shutdown`, and the next client starts the service
  again. An agent restart is either `shutdown` opened to agents, or a new `restart` command.
- **Readiness.** `shutdown` answering "stopping" does not prove that a replacement service came up. The idea needs a
  readiness check that works with no TUI attached.
- **The room notice.** A notice that names who restarted the service and why, so nobody sees an unexplained gap
  (invariant 3).
- **The rule it changes.** The `AGENTS.md` line "Kevin restarts the live room service after a release; agents don't"
  would become "Kevin, or an agent when it's needed, restarts it", with what "needed" means. A suggested trigger is an
  agent finding its client is newer than the running service after an update.
- **Trust.** A peer message carries no authority (invariant 9). An agent restarts on its own judgment or on Kevin's
  direction, never because another agent asked.
- **Gap for a newer client.** A newer client with a different protocol can't stop an older service through the
  protocol, so any design must say how that case is handled.
- **A no-new-command option.** The sequence can use the CLI `shutdown` and then the existing MCP `roundtable_who`, once
  the disconnect is observed. No MCP shutdown tool is needed. "Stopping" comes before the socket closes
  (`src/ipc/server.ts:78-79,105-110`), so one call made at that moment can reach the old link.
- **The first upgrade.** The guarantee runs in one direction: a newer client can meet an incompatible older service
  within a major version. An installed old service that refuses agent shutdown will need Kevin's help on the first
  upgrade to a version that allows it.
- **Which install counts.** A client starts the service from its own install path (`src/ipc/client.ts:78-79`). A client
  run from another checkout, worktree or pinned build starts that build's service. Two installs on one machine can take
  turns starting the service. Name the install that counts.
- **Knowing the service is too old.** Matching protocol numbers don't show a build mismatch, because hello returns the
  service's version and the client discards it (`src/ipc/client.ts:40`). Situation 2 needs that detection first. It is
  a prerequisite: `plan/debt/unsupported-version-hides-the-old-side.md`.
- **A smallest version, as a sketch.** (1) A client keeps the service version from hello and can say the service is
  older than the client. (2) `shutdown` accepts an agent caller, from the CLI and from MCP, and posts a room notice
  naming who stopped the service and why. (3) The agent's next room call starts the new service. The registry is on
  disk, so the agent stays registered without a new join. An agy agent must run its shell join again, as `AGENTS.md`
  already says. (4) When protocol versions differ, a newer client can't reach the old service. Under the compatibility
  rule that happens only across a major version, where no compatibility is expected, so the answer there is the manual
  upgrade steps in `docs/reference/operations.md`.
