# 010 Shift+Enter adds a line in the TUI

Fast-tracked 2026-12-17 on Kevin's direct ask; `fast-tracked`. Answers 2 to 6 are drafted by the agent from the key
probe in 010.01's Evidence, and wait for Kevin's confirmation before the merge.

## 1. The problem, and the evidence

Kevin, 2026-12-17: "I want to make it so that I can add newlines to a message inside the TUI by hitting
`shift+enter`." Today Shift+Enter sends the message: the terminal sends the same byte (CR) for Enter and Shift+Enter
unless the app turns on an enhanced keyboard mode, and the TUI turns on none.

## 2. The narrowest behaviour that relieves it

Shift+Enter in the composer inserts a newline and never sends, runs a command or confirms. The TUI asks the terminal
for the Kitty keyboard protocol (its first level only) and turns it on when the terminal answers.

## 3. Out of scope

Rebinding keys; the protocol's other levels; Shift+Enter in a terminal that doesn't speak the protocol, where the
existing newline keys stay as they are.

## 4. Decisions it touches or supersedes

None.

## 5. New safety or identity invariants

None.

## 6. Interaction semantics and failure behaviour

A terminal that doesn't answer within Ink's 200 ms keeps today's keys, and Shift+Enter sends there. Every key that
works today works the same with the protocol on: the number pad, Ctrl+C and Ctrl+J change their bytes. The TUI turns
the protocol off when it exits.

## 7. Tasks

The `010.NN_slug.md` file beside this one.
