---
title: Check a room in a project folder, with a real Claude agent and your own TUI
---
# Check a room in a project folder, with a real Claude agent and your own TUI

Kevin's acts: two live checks of milestone 014 that an agent can't do. Claude Code refuses to start in a Git project
it doesn't trust, and only you may accept that prompt. Only you can look at the TUI in Windows Terminal.

## The Claude half of the project-room check

The Codex half passed with two Codex fixtures. The Claude fixture never started ("Workspace not trusted").

1. Run `npm test` in the checkout. It builds `dist/`.
2. Set `VP_FIXTURE_BASE` to a scratch folder outside every repository, such as `X:\tmp`, and use that terminal
   for steps 3 and 5.
3. Run `node scripts/acceptance/project-room.mjs --keep`. It makes a throwaway container, fails at the Claude
   fixture, and prints the path of the container it left.
4. Run `claude` once in that container's `main` folder, accept the trust prompt, and leave Claude.
5. Run `node scripts/acceptance/project-room.mjs --container <that path>`. No line says `FAIL`, and the JSON at
   the end starts with `"passed": true`.
6. Delete the container's parent folder (`vpfix-container-…`).

**Note:** accepting trust for a throwaway folder is your call. If you'd rather not, say so, and the Claude half
stays unchecked.

## Your own TUI from a container folder

Use any repository container (a folder that holds a bare `.git` and one folder per worktree), with the new build.

1. In Windows Terminal, go to the container folder and run `roundtable tui`.
2. Type `/where`. It shows the container as the room root, and each worktree with its branch.
3. Ask one agent to join from one worktree and another from a second worktree. Type `/layout left`: in the
   left panel, each agent's block has a row that says `in <folder>`. (The top bar leaves the folder out when it has
   the same name as the branch shown.)
4. Type `/exti` and press Enter. The TUI answers "Did you mean /exit?".
5. Type `/exit`. The TUI closes, and the terminal shows one line that says the room is still open and how to come
   back.

## One call to confirm

In an ordinary checkout with one worktree, no agent row gets a label, not even `worktree ?` for an agent whose folder
the room can't read (every agy agent). The task's line "an unknown cwd shows as unknown" therefore holds only in a
project with several worktrees. Say if you want `worktree ?` in ordinary checkouts too.

Done when Kevin says that both behave, or drops the Claude half. A fault becomes a fix on a branch of its own.
