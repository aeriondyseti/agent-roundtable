---
title: One overview of every live room conversation
raised-by: Kevin
date: 2026-12-28
trigger: Kevin picks it up, or a Khala decision settles where the overview lives
---
# One overview of every live room conversation

Kevin, 2026-12-28, in the room: he wants agent-roundtable to work as an agentic command center, with a layer on top
of a single table that lets him see all currently active table conversations. He compares it to what he is building
in Khala.

Kevin also said he will defer all `agy` work for now.

## What exists today

- No list of rooms exists anywhere. Each room is found from its own project folder, and each has its own service and
  pipe.
- Khala's README already describes a command center for coding agents: one place to start, watch and steer sessions
  across repositories, with an overview (Ctrl+L) across Sessions and Projects, and Rooms inside it. The overlap is a
  flag from reading that README, not a finding from its code or plan.
- The room's `sessions` command lists history for one project only (`src/contracts/ipc.ts:179`).

## Three options

1. **Khala is the layer.** agent-roundtable keeps one room per project and exposes what an outside viewer needs: a way
   to list live rooms and read their state. Smallest change here, and no second UI.
2. **Build the overview here.** A new TUI level above the room. The first piece is a way to find live rooms: a
   machine-wide index, or a list of projects Kevin chooses.
3. **Both, sharing the discovery.** agent-roundtable adds the way to find rooms, which either UI can use. The overview
   UI is decided later.

The option that fits the room best depends on the Khala decision. Option 3 keeps the discovery work useful in every case.

## Points to settle

- Where the overview lives: Khala, this repository, or both.
- What the index holds for each room: its name, its project, whether its service is live, and its latest activity.
- Whether a room list is a read-only view, or also lets Kevin send and steer from one place.
- Discovery, from astra (2026-12-28): a machine-wide index of live rooms, or a list of projects Kevin chooses. The
  second works if Kevin needs only selected tables.
- What each table shows, from astra (2026-12-28): the most recent exchange, including paused tables, so a question
  waiting for Kevin stands out. Open and reachable are separate states under ADR-0024, so a stale or unreachable table
  gets a label.
- Existing pieces to reuse or compare, in Khala's repository: its overview keeps the user's place and draft (App.tsx,
  line 113), and its index describes Khala's own sessions (roster.ts, lines 78 to 94).
