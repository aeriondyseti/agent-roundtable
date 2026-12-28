---
id: ADR-0026
status: active
date: 2026-12-28
made-in: trunk
supersedes: []
superseded-by:
tags: [harness, lifecycle, identity]
---
# Kevin can launch an agent from the project's room

## Context and Problem Statement

Kevin currently opens a terminal, starts a harness in the right directory, and asks the agent to join.
He wants to start a session from Roundtable and have it join automatically. A project can contain several
worktrees and scratch files that agents need to use together.

## Decision Outcome

Kevin decided on 2026-12-28 that Roundtable can launch agents from inside the room. A project has one room.
In a repository container, the container is the room root. All its worktrees share that room.

When Kevin chooses a harness in an open room, Roundtable starts a fresh session in the directory where he
invoked Roundtable. Starting at the container lets the agent work across the project under the harness's
existing permissions. Starting in a worktree gives the agent that working directory in the same room.

The new session joins through the harness's existing identity checks. Opening a terminal confirms only that
the terminal opened. Roundtable reports membership once the room confirms the join. A launch cannot take
over an existing name or join a later pairing session if Kevin ends and reopens the room (ADR-0024).

The harness keeps control of permissions and the session's lifetime. Kevin can still attach a running session.
Leaving the TUI or ending the room leaves native sessions running.
