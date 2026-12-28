# Windows Terminal pane probe: results

Run on 2026-12-28 on Kevin's PC, Windows Terminal 1.25.3551.0, Node 26.15.0. Two runs; the second is the one to trust,
because it takes a UI Automation snapshot (pane rectangles and focus per window) after each action.

The probe opened its own window, ran a marker program in each pane in place of a harness, and read the panes through
UI Automation. Its scripts are not in this repository; this file holds the results.

## What `wt` does

- `wt -w 0 split-pane` goes to the window that was focused most recently, not the caller's window. With a second
  window in front, the pane opened there, although the caller ran in the first window.
- `wt -w <name> split-pane` goes to the named window and brings it to the front.
- A split always divides the focused pane of the active tab, not the caller's pane.
- The new pane takes keyboard focus.
- `-V`, `-H` and `-s 0.3` work; the new pane gets the 30%.
- `focus-pane -t 0`, `move-focus right` and `swap-pane left` work from outside.
- `wt` returns in 30 to 50 ms with exit code 0 every time: for a split that happened, a split refused for lack of
  room, and an option that doesn't exist. The program starts 100 to 200 ms later.
- A pane closes when its program exits with 0 and stays open when it exits with 1.
- The pane's program gets the caller's environment, including a variable set only for that call.
- `-d` takes a folder with a space.
- Arguments: spaces, non-ASCII letters, backslashes, `& | > ^` and `--flag=x y` arrive intact. A `;` written as
  `\;` arrives as `;`. A double quote is dropped and joins the arguments after it. An empty argument is dropped.
  `%NAME%` is replaced by that environment variable's value.
- A raw `;` cuts the command there; the rest ran as a new tab that failed and stayed open.
- An option that doesn't exist showed no dialog and opened a pane anyway.
- Run 1 only: after four vertical splits of one pane, further splits did nothing, with exit code 0.

## Tabs with a marker title

A second probe on the same day opened four tabs in its own window; each program set its own title.

- `new-tab --title rt:alpha --suppressApplicationTitle` kept the title `rt:alpha`.
- `new-tab --title rt:gamma`, without the second flag, showed the program's own title.
- UI Automation listed the tabs by title, selected the one named `rt:alpha` in 24 ms, and selected nothing for a
  title that no tab had.
- `wt -w <name> focus-tab -t 1` selected the second tab.
- The window closed by itself when the last program exited with 0.

## Not settled

- Callers with no console landed in whichever window was in front at that moment, with or without the `WT_*`
  variables. The front window changed between calls for a reason the log doesn't show.
- What ran in the pane that the nonexistent option opened.

## About the probe itself

Node doesn't see a pane's real size unless it reads keyboard input, so the sizes that the markers report are
unreliable. The snapshots are the ground truth. A snapshot shows only the active tab's panes.
