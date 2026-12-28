---
title: Show the agents' own TUIs inside the room
raised-by: Kevin
date: 2026-12-28
trigger: Kevin wants to see every session in one app, once the room can start sessions
---
# Show the agents' own TUIs inside the room

Kevin, 2026-12-28, in the room: "see if possible for roundtable to do something like tmux where it can show the
sessions' TUI inside, so I can see everything in one app."

The room's TUI would show each agent's own terminal UI in a pane, the way a terminal multiplexer does, so Kevin
doesn't switch between the room and one tab per agent.

Investigated on 2026-12-28, on Kevin's word: it is possible, at three sizes, and Kevin chose a direction. Nothing is
built or committed to.

## The direction Kevin chose

Kevin, 2026-12-28: a combination of ways 2 and 1. The room follows and shows the activity view for each agent, with
an option to open that agent directly in a terminal tab. If the tab can be marked, the option switches to the tab
when it is already open and creates it when it is not.

Marking works, by a probe on the same day: a tab opened with `--title <marker> --suppressApplicationTitle` keeps
that title although the program in it sets its own, and without the second flag the program's title wins. UI
Automation finds a tab by its exact title and selects it in about 25 ms, and reports nothing selected when no tab
has that title. `wt -w <name> focus-tab -t <index>` also selects a tab, by position.

Open points, for Kevin:

- What "create" means for a session whose tab is gone. Closing a tab ends its harness, and the room never resumes a
  session (invariant 8), so today it could only mean a new launch.
- A session started by hand has no marker. Its tab can be found only if its title happens to be known.
- UI Automation is reached through PowerShell, which takes about a second to start; the room has no such call yet.

## Three ways to do it

1. **The terminal's own panes (small).** A launch opens a split pane beside the room in Windows Terminal, where it
   would otherwise open a tab. Kevin sees each harness's real TUI, and a session keeps running when the room closes.
   Sessions started by hand stay where they are. Kevin uses Windows Terminal (2026-12-28).
2. **A wider activity view (medium).** `/activity @name` already reads each agent's transcript. It becomes
   side-by-side live panes that include the agent's text. It covers every session, is read-only, and is not the
   harness's own screen.
3. **Real panes inside the room (large, a milestone).** The room owns a pseudo-terminal for each agent (`node-pty`
   over ConPTY), keeps each screen in `@xterm/headless` and paints it with Ink. The unknowns: whether Ink redraws
   fast enough for a streaming TUI; passing keys, mouse, paste and resize through; who holds the pseudo-terminals,
   since ADR-0026 leaves sessions running when the TUI exits; and `node-pty` as the first native dependency. Only
   sessions the room launched can be shown. It needs a spike on the redraw question first.

## What a probe of Windows Terminal's panes found

Run on 2026-12-28 with Windows Terminal 1.25.3551.0; the full results are in
[wt-pane-probe-results.md](agent-tuis-inside-the-room/wt-pane-probe-results.md). What way 1 has to design around:

- `wt -w 0` goes to the window focused most recently, not the caller's, and splits that window's focused pane. So
  the TUI makes the call itself at the moment Kevin gives the command; the service can't.
- `wt` rebuilds one command line from its arguments: a double quote is dropped and joins what follows, an empty
  argument is dropped, `%NAME%` becomes that variable's value, and a raw `;` cuts the command. A new tab goes
  through the same parsing, so this also concerns the launch that task 015.02 plans.
- `wt` exits with 0 whatever happened, so only a confirmed join proves a launch.
- The pane's program inherits the caller's whole environment; the launcher has to clean it (invariant 5).
- The new pane takes focus; `focus-pane` can give it back to the room.
- A pane stays open when its program exits with an error, so a harness's error stays visible.

Related: ADR-0026 lets the room start a session in a terminal tab of its own, and the idea `background-agents` covers
agents that run with no terminal of their own.
