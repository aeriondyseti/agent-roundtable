---
title: A mouse report split after its first byte acts as Esc
where: src/tui/mouse.ts
source: task 012.01 review
date: 2026-12-18
confidence: 60
revisit-when: when a draft is seen cleared by the mouse in a terminal without the Kitty keyboard protocol, for example over a slow SSH link
---
# A mouse report split after its first byte acts as Esc

In a terminal without the Kitty keyboard protocol, a mouse report whose first byte (ESC) arrives more than 20 ms before
the rest acts as the Esc key: it clears the draft or closes an overlay. The rest of the report is taken out, unless it
is cut a second time right after its "[": that "[" can be a typed key too, so it and what follows reach the composer.

## Why it waits

The byte is the same one the Esc key sends, so nothing can tell them apart when it arrives, and every arrow key has the
same problem. With the protocol on (Windows Terminal 1.25) it can't happen. No split has been seen in use.

Suggested fix: wait longer than Ink's 20 ms before a lone ESC acts, at the price of a slower Esc key.
