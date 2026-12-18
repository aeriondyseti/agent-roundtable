---
title: Ctrl shortcuts don't work on a non-Latin keyboard layout when the terminal has the Kitty protocol
where: src/tui/raw-keys.ts
source: review of 010.01 (D2)
date: 2026-12-18
confidence: 90
revisit-when: when someone uses the TUI with a non-Latin keyboard layout
---
# Ctrl shortcuts don't work on a non-Latin keyboard layout

With the Kitty keyboard protocol on, the terminal reports Ctrl+letter with the layout's own letter. On a Russian layout in
Windows Terminal 1.25, Ctrl+C arrives as `ESC[1089;5u`, which matches no shortcut, so it doesn't quit the TUI; Ctrl+W, B,
T, H, J, M and I do nothing either. `/quit` works, as does switching to a Latin layout.

## Why it waits

Kevin types only English (2026-12-18).

Suggested fix: ask for the protocol's alternate keys too, and use the US-layout key when the letter isn't Latin. Commit
239f577 did that. It broke WezTerm with `enable_kitty_keyboard=true`, which then sends Shift+punctuation and modified
Backspace in the alternate form, so the decoder must also read the shifted character and the named keys.
