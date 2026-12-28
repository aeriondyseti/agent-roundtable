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
5. Run `node scripts/acceptance/project-room.mjs --container <that path>`. Every line says `ok`, and the last line
   of the JSON says `"passed": true`.
6. Delete the container's parent folder (`vpfix-container-…`).

**Note:** accepting trust for a throwaway folder is your call. If you'd rather not, say so, and the Claude half
stays unchecked.

## Your own TUI from a container folder

Use any repository container (a folder that holds a bare `.git` and one folder per worktree), with the new build.

1. In Windows Terminal, go to the container folder and run `roundtable tui`.
2. Type `/where`. It shows the container as the room root, and each worktree with its branch.
3. Ask one agent to join from one worktree and another from a second worktree. Each row says `in <folder>`.
4. Type `/exi` and press Enter. The TUI answers "Did you mean /exit?".
5. Type `/exit`. The TUI closes, and the terminal shows one line that says the room is still open and how to come
   back.

Done when Kevin says that both behave, or drops the Claude half. A fault becomes a fix on a branch of its own.
