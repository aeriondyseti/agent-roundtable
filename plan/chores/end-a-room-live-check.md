---
title: End a room that has real agents in it
---
# End a room that has real agents in it

Kevin's act: a live check of ending a room. Only he ends a room, and only stand-in agents have been tested. It needs the
new build running in the room.

Use a room whose work is done, with at least one Claude Code and one Codex agent in it.

1. While an agent is working, type `/end`. The room refuses and names that agent.
2. Type `/pause`, wait until the agents have stopped, then type `/end` and press Enter again. The TUI says who was removed.
3. Look at each agent's session. It got one notice that the room session is over, and it goes on in its own harness.
4. Run `roundtable who`. It says that you closed the room, and when.
5. Type `/reopen`. Before any agent rejoins, check that the roster is empty with `roundtable who`. Run `roundtable sessions`
   to find the number of the session that ended, then run `roundtable read --session N` with that number. It still shows
   the old messages.
6. Ask an agent to rejoin and confirm it appears in the new session.

Done when Kevin says that all six steps behave. A fault becomes a fix on a branch of its own.
