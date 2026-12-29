---
title: A version mismatch does not say which side is old
where: src/ipc/client.ts
source: review of the compatibility rule in ADR-0018, filed at grooming 2026-12-28 (Fable, corrected by Astra)
date: 2026-12-28
confidence: 50
revisit-when: the next change to the hello handshake, or a newer client is seen failing against an older service
---
# A version mismatch does not say which side is old

When the service rejects a client's protocol version, the error is `unsupported_version`, and it does not say which side
is old. Build numbers alone don't trigger a refusal. A successful hello returns the service's version, but the client discards it
(`src/ipc/client.ts:40`). A rejected handshake never returns the service's version (`src/ipc/server.ts:48-50`), so
keeping the version from successful replies cannot fix this case alone.

## Why it waits

A mismatch is rare while the protocol is unchanged. The message is easy to add when the handshake changes.

Suggested fix: when the handshake is rejected, state the client's version and the service's version when the service can
report it. When it cannot, say that the service's version is unknown and tell the user to check the running service.
Report only versions actually observed.
