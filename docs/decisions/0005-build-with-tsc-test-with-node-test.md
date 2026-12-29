---
id: ADR-0005
status: active
date: 2026-09-28
made-in: trunk
supersedes: []
superseded-by:
tags: [build, dependencies]
---
# Storage, transport and process launching use Node built-ins

## Context and Problem Statement

We want few dependencies.

## Decision Outcome

- Storage, transport and process launching use Node built-ins: `node:sqlite`, `node:net` and `node:child_process`.
- The package lists are in `package.json`, and the toolchain (compile, test and lint) is in `AGENTS.md`; neither is part of
  this record.

### Consequences

The rule covers the code that stores, transports and launches. Parsing and display code may use packages, as the
service does today for TOML and string width.

## More Information

Decision-makers, as first recorded: Claude.

## Changes

- 2026-12-28: retitled and trimmed to the built-ins rule for storage, transport and process launching; the toolchain moved to `AGENTS.md`, as Kevin ruled.
