---
title: Check the mouse copy in Windows Terminal
---
# Check the mouse copy in Windows Terminal

Kevin's act: a live check of 012.01 and 012.02. A real drag in Windows Terminal and the real clipboard need his hands; only a
pseudo-terminal with a caught clipboard sequence has been tested. The check replaces what is on the clipboard.

In Windows Terminal, run the sample room (no service, no live room):

```
cd X:\Development\agent-roundtable.012.02_select-in-the-overlays; npm run tui:demo
```

1. Drag over some message text and let go. The text stays highlighted, the bottom line says "Sent N characters to the
   clipboard", and Ctrl+V in another window pastes that text.
2. Do the same over a message that wraps over two rows. It pastes as one line.
3. Turn the mouse wheel. The conversation scrolls.
4. Type `/help` and press Enter. A drag copies and the wheel scrolls there too, and Esc closes it.
5. Press Ctrl+C to quit, then drag in the shell. The terminal's own selection works as it always did.

Done when Kevin says that all five behave. A fault becomes a fix on a branch of its own. The worktree in the command
stays until then.
