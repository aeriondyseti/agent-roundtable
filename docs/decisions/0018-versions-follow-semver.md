---
id: ADR-0018
status: active
date: 2026-11-03
made-in: trunk
supersedes: [ADR-0003]
superseded-by:
tags: [versions]
---
# Versions follow semver

## Context and Problem Statement

ADR-0003 numbered each merged sprint `0.0.N` and reserved the number over pair-poc at merge. The tags followed it
through `v0.0.23`; from `v0.1.0` to `v0.9.0` the minor rose for each feature-sized release (Milestone 6's
features, then Milestones 7 and 8) and the patch for follow-ups, which ADR-0003 does not describe. Seven commits on `main` since `v0.9.0` are untagged. Kevin's process (2026-11-03)
gives every repo one version format, plain semver, bumped by the kind of change; a repo whose tags are already
valid `vX.Y.Z` cuts over rather than retagging.

## Decision Outcome

- Versions are plain [semver](https://semver.org/), tagged `vMAJOR.MINOR.PATCH`, measured against the public API
  named in `docs/reference/design.md`.
- Cut over: every existing tag stays as it is. The first release under this record was `v1.0.0`, and its CHANGELOG
  entry says versions follow semver from there.
- Merged changes collect under `[Unreleased]` in CHANGELOG. A release, its version and its tag are cut only on
  Kevin's word.
- Versions are assigned by the release command (named in `AGENTS.md`) when a release is cut; nothing is reserved in
  advance, and no task id appears in a version.
- The version stays single-sourced in `package.json`.
- From 1.0.0 the public API named in `docs/reference/design.md` is covered by semver: a breaking change to it is a major
  version.
- Within a major version, a newer Roundtable service must keep working with older Roundtable clients: the TUI, the CLI and
  the MCP server. If a change breaks that compatibility, it requires a major release. Across major versions,
  compatibility isn't guaranteed.

### Consequences

Nothing that cites an old version breaks. The merge-request exchange that reserved the next `v0.0.N` is no longer
needed; the rule "one merge into `main` at a time, `npm test` on `main` after the merge" stays, in `AGENTS.md`.

## More Information

Drafted at the docs migration of 2026-11-03 from Kevin's global versioning rule, as a proposal. It became active at the
grooming of 2026-11-30 (commit 1f8b674). Altered in place on 2026-11-09 (still proposed): a
release is cut on Kevin's word, where the draft made every merged task a release. Altered in place on 2026-11-13
(still proposed): the next release is `v1.0.0`, where the draft named `v0.10.0`.

## Changes

- 2026-12-28: took in ADR-0022's rule (from 1.0.0, a breaking change to the public API is a major version); removed the bump rule for versions before 1.0.0 and the rule for moving to 1.0.0, which are finished; the title no longer says "from the next release" (Kevin's ruling; ADR-0022 is retired).
- 2026-12-28: added the compatibility rule for a newer service and older clients within a major version (Kevin's ruling).
