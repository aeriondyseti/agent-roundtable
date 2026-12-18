# 012 Copy text by highlighting it with the mouse

Promoted 2026-12-18 on Kevin's direct ask. The gate's seventh answer, the decomposition into tasks, is the
`012.NN_slug.md` files beside this one. Kevin read the plan on 2026-12-18 and had it started; *(proposed)* marks an
agent's call that he can change.

## 1. The problem, and the evidence

Kevin, 2026-12-18: "I'd like to make it so that when I highlight a piece of text with the mouse, it copies to the
clipboard, the way that Claude Code does." The TUI does nothing with the mouse today. The terminal's own selection
works on the screen's cells, so it takes the wraps the TUI added and, across rows, the side panel too.

## 2. The narrowest behaviour that relieves it

In the conversation and its overlays, drag to highlight and release to copy, as Claude Code's fullscreen view does
(<https://code.claude.com/docs/en/fullscreen>). Kevin chose this on 2026-12-18 over turning on Windows Terminal's
`copyOnSelect`, knowing that Windows Terminal's own selection then needs Shift+drag in this TUI.

The copied text is the message's text: no line breaks from wrapping, and nothing from the side panel.

## 3. Out of scope

Clicking buttons, chips or links; placing the composer's cursor with the mouse; selecting in the composer, the top
bar or the side panel (Shift+drag covers them); double-click and triple-click selection; right-click paste;
scrolling while dragging past an edge.

## 4. Decisions it touches or supersedes

None of the active records covers the TUI's input. No record is needed: this can change whenever Kevin prefers.

## 5. New invariants

None. One rule for the code: the TUI turns mouse reporting off on every way out, crashes included, as it must for
any terminal mode it turns on.

## 6. Interaction semantics and failure behaviour

- **Drag** highlights whole characters between press and release, within the pane where the drag began. A press with
  no drag copies nothing and clears the highlight.
- **Release** copies, and the highlight stays until the next press, key or scroll *(proposed)*. The status line says
  how many characters were sent to the clipboard. A terminal doesn't confirm a clipboard write made with an escape
  sequence, so the wording claims no more than that.
- **Wheel.** A terminal that reports the mouse to a program also hands it the wheel, so the wheel scrolls the
  conversation or the open overlay. Without this, the feature would take wheel scrolling away.
- **New messages during a drag** don't move the highlight onto other text.
- **Off switch** *(proposed)*: `ROUNDTABLE_TUI_MOUSE=off` leaves the mouse to the terminal. A terminal with no mouse
  reporting behaves as it does today.

## Prior art

Checked by web search on 2026-12-18. Claude Code does this in its own modified copy of Ink; bug reports there show
where it goes wrong: terminals that ignore the clipboard sequence, and one copy written to the clipboard twice.
`ink-terminal` (an alpha package) has a selection API, but it would replace Ink. The plan is to build on the Ink we
have, with the terminal's SGR mouse reports (button, drag and wheel events with cell positions) and the OSC 52
clipboard sequence.
