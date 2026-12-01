---
title: The service rejects the CLI's claude-env-verified identity
where: [src/core/service/validation.ts, src/cli/identity.ts]
source: task 008.02 (found while making the harness branches exhaustive)
date: 2026-11-30
confidence: 60
revisit-when: a Claude agent's CLI call from a Git Bash or MSYS shell fails with "Identity source does not match the harness", or the next change to the CLI identity fallback
---
# The service rejects the CLI's claude-env-verified identity

`cliCaller` (`src/cli/identity.ts`) returns a native identity with source `claude-env-verified` when the process
chain breaks (Git Bash/MSYS fork emulation) and `CLAUDE_PID` plus `CLAUDE_CODE_SESSION_ID` verify. The service's
`nativeEvidence` (`src/core/service/validation.ts`) accepts only `claude-ancestry` and `claude-mcp-registry` for
Claude, so it refuses that identity with "Identity source does not match the harness". The fallback can never
succeed end to end. Severity: low (it only matters when the chain breaks). 008.02 kept the accepted list unchanged
and noted this in a comment.

## Why it waits

008.02 was scoped to agy and to making the harness branches explicit, not to changing which Claude sources the
service accepts; no failure has been reported in use.

Suggested fix: add `claude-env-verified` to Claude's accepted sources in `IDENTITY_SOURCES`, with a service test that
a CLI call carrying it is attributed to the bound Claude participant.
