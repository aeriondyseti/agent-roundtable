---
title: The service accepts only its own protocol version
where: src/ipc/server.ts
source: review of the compatibility rule in ADR-0018, filed at grooming 2026-12-28 (Fable, corrected by Astra)
date: 2026-12-28
confidence: 50
revisit-when: PROTOCOL_VERSION is next raised, or a change alters what an older client receives (such as a new event)
---
# The service accepts only its own protocol version

Within a major version, a newer service must keep working with older clients (ADR-0018). The service rejects any
client whose protocol version differs from its own (`src/ipc/server.ts:48`). Every earlier client within the same major
version counts, even when several protocol versions exist. Today every release from v1.0.0 to v2.0.0 uses protocol 1.

Matching protocol numbers don't prove compatibility. Each older client must also handle what the newer service sends.
For example, v1.1.0 publishes `session.updated` on room end (`src/core/service/service.ts:587`) to all subscribers
(`src/ipc/server.ts:128`). The v1.0.0 TUI accepts the event frame and dispatches it, but `applyEvent` has no matching
case or default, so it returns undefined instead of a view (`src/tui/state.ts:57,65-90`). Both versions use protocol 1.
This was seen in source, not in a live test. Compatibility checks must include older clients receiving new events.

## Why it waits

The service serves only its own protocol version today, and a change to the protocol or to the events a client receives
is the point where this matters.

Suggested fix: when the protocol is raised, serve every earlier protocol version within the same major version, and add
checks for older clients receiving new events.
