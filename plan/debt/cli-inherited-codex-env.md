---
title: The CLI trusts an inherited CODEX_THREAD_ID before walking the process chain
where: src/cli/identity.ts
source: task 008.02 review (finding H2, pre-existing on unchanged lines)
date: 2026-11-30
confidence: 55
revisit-when: an agy (or Claude) session started from a Codex shell posts as the Codex participant, or the next change to cliCaller
---
# The CLI trusts an inherited CODEX_THREAD_ID before walking the process chain

`cliCaller` returns `codex-env` as soon as `CODEX_THREAD_ID` or `CODEX_SESSION_ID` is set, before it walks the process
chain. Both are inherited, so a harness started from a Codex shell (agy, or Claude) carries them, and its CLI calls are
verified as the Codex thread. With agy supported (008.02) this is a plausible flow: a Codex agent handing work to
agy in its own shell. The MCP path refuses the equivalent mixed metadata. Severity: medium for that flow.

## Why it waits

It is older than 008.02 (unchanged lines) and no case has been seen in use.

Suggested fix: when a Codex variable is set, walk the chain too, and let the nearest harness executable decide;
refuse with `identity_mismatch` when the nearest harness is not Codex.
