# 010 Shift+Enter adds a line in the TUI

Fast-tracked 2026-12-17 on Kevin's direct ask; `fast-tracked`. Answers 2 to 6 are drafted by the agent from the key
probe in 010.01's Evidence. Kevin was asked to confirm the scope, and said to merge (2026-12-18).

## 1. The problem, and the evidence

Kevin, 2026-12-17: "I want to make it so that I can add newlines to a message inside the TUI by hitting
`shift+enter`." Today Shift+Enter sends the message: the terminal sends the same byte (CR) for Enter and Shift+Enter
unless the app turns on an enhanced keyboard mode, and the TUI turns on none.

## 2. The narrowest behaviour that relieves it

Shift+Enter in the composer inserts a newline and never sends, runs a command or confirms. The TUI asks the terminal
for the Kitty keyboard protocol (its first level only) and turns it on when the terminal has it.

## 3. Out of scope

Rebinding keys; the protocol's other levels; Shift+Enter in a terminal that doesn't speak the protocol, where the
existing newline keys stay as they are.

## 4. Decisions it touches or supersedes

None.

## 5. New safety or identity invariants

None.

## 6. Interaction semantics and failure behaviour

The TUI asks once at startup, before Ink reads the keyboard. A terminal that says no, or doesn't answer within
`tuiKeyboardQueryMs`, keeps today's keys, and Shift+Enter sends there; the hint line and the help offer Shift+Enter only
where it works. Every key the TUI uses acts the same with the protocol on, though many change their bytes: the number
pad, Ctrl+Enter, Ctrl+C, and the Ctrl+letter keys that stand for Backspace, Tab, LF, Enter and Esc. The TUI
turns the protocol off when it exits. On a non-Latin keyboard layout the Ctrl shortcuts don't work with the protocol on
(Kevin, 2026-12-18: he types only English; debt).

## 7. Tasks

The `010.NN_slug.md` file beside this one.
