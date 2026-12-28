# 009 Harness-update compatibility probes

Promoted 2026-11-30 at grooming, on Kevin's word, from the idea of the same name (raised by Kevin 2026-09-28). The
gate's seventh answer, the decomposition into tasks, is the `009.NN_slug.md` files beside this one. Answers 1 to 6
are drafts for Kevin to confirm.

## 1. The problem, and the evidence

The room depends on harness behaviour that no harness documents as stable: Claude's messaging pipe and its frames,
`codex queue` and its argv, and now agy's undocumented `agentapi send-message` (ADR-0023). Each harness updates
often: Claude Code was qualified at 2.1.283 and was at 2.1.358 on 2026-12-28; Codex was qualified at 0.157.1 and was at
0.180.0 then. Nothing re-checks
the room's assumptions after an update; the qualification evidence is scattered across `scripts/acceptance/`,
`scripts/probes/`, git history (for example `git show v0.9.0:probes/4.1-acceptance.md`) and 008.01's probes (now in
`attachments/probes/`). agy matters most: its transport is undocumented, and the room accepts any agy build (ADR-0023),
so a build that changed the transport is found only when a delivery goes wrong. agy was checked live on 1.5.20 and on
1.6.0, and was at 1.6.4 on 2026-12-28. The existing scripts can be rerun one by one, but no single command compares a
new build with the last qualified baseline.

## 2. The narrowest behaviour that relieves it

One documented command requalifies one harness at a time against throwaway fixtures, and writes a report that says,
per check, pass, fail, unsupported or not tested, compared with the last qualified baseline (the harness versions it
was qualified on). It does not change any harness's config, and it gates nothing: the room keeps no list of
qualified builds (ADR-0023), so the report is evidence for Kevin.

## 3. Out of scope

Background-hosting and interrupt checks (the idea `background-agents`); running automatically when a new version is
detected (a later `roundtable doctor` hint); usage and activity observer checks beyond "still parses"; any change
to how the room delivers.

## 4. Decisions it touches or supersedes

ADR-0023 (the room accepts any agy build, and the qualified builds are recorded as evidence: this is how that evidence
is produced); ADR-0013, ADR-0014 and ADR-0015 (the delivery,
guard and hold behaviour the checks assert). No conflict with a rule in force.

## 5. New invariants

None. The suite follows the existing rule for live checks: throwaway fixtures only, never a working agent's session
(`AGENTS.md`, Hands off harness state), and secrets never leave memory (invariant 6).

## 6. Interaction semantics and failure behaviour

Kevin runs the command; it prints the report and writes it beside the last baseline. An ambiguous result can never
pass. A failed check names the adapter or invariant it affects and the next diagnostic step. Every session and
process the run created is listed and cleaned up, and the report says so; a run that cannot clean up says what it
left. Nothing secret is written: tokens and keys are redacted before anything is logged.

## Amendments

### 2026-12-28: the agy version check is gone (Kevin's word)

008.05 removed the agy version check and the `ROUNDTABLE_AGY_QUALIFIED_VERSIONS` tunable on Kevin's ruling of
2026-12-17 (ADR-0023, Changes). Kevin, 2026-12-28: make the amendments this needs.

- Changed: answer 1 no longer says the adapter refuses an unqualified agy build; the problem for agy is that a changed
  transport is found only when a delivery goes wrong. Its harness versions are the ones installed on 2026-12-28.
- Changed: answer 2 no longer leaves a qualified-versions tunable for Kevin to edit; the report is evidence and gates
  nothing.
- Changed: answer 4 cites ADR-0023 as it reads now.
- Changed: 008.01's probes and the agy 1.5.20 survey are in this milestone's `attachments/`, moved when milestone 008
  finished.

## The idea, as raised

A repeatable probe suite to run whenever Claude Code or Codex updates, checking that the harness behaviour the room
depends on still holds. Reuse the existing identity, messaging and background probe evidence instead of assuming
internal protocols remain stable across versions.

## Candidate checks

- Native delivery wakes an idle session, busy messages run in order as later turns, and an offline recipient does
  not stall other recipients. Record enqueue, turn-start and reply times separately.
- Exact routing with multiple instances of each harness; no cross-session delivery. MCP caller identity remains
  correct across concurrent sessions, resume and identity rotation; stale bindings are detected.
- Claude registry, process-start, pipe and key resolution and framing; Codex queue argv quoting, Unicode, envelope
  budget and returned native id. Never log authentication material.
- Honest submission evidence, ambiguous-error handling, no automatic duplicate resend, service restart recovery,
  and cooperative pause semantics. Explicitly distinguish room invariants from harness facts.
- Approval waits and refusals remain visible without treating submission as processing or bypassing harness
  permissions. Optional observer checks verify usage formats, cursors and unavailable states.
- Background hosting and interrupt checks remain optional until that feature is adopted; baseline MCP and
  native-delivery checks should not require the background architecture.

## Execution and output

Use isolated throwaway sessions and fixtures, never a user's active thread. Record harness and build versions, OS
and Node version, launch mode, transport, trial counts and cleanup results. Emit a concise human report plus
machine-readable results (pass, fail, unsupported or not tested); keep raw evidence with secrets redacted and
compare against the last qualified baseline. A preflight smoke suite should finish quickly; an explicit extended
mode can repeat trials and exercise crash and recovery. A changed assumption should identify the adapter or
invariant affected and the next diagnostic step, without silently changing config, permissions or delivery paths.
Run on demand initially; detecting a new harness version can later offer the suite through `roundtable doctor`.

## Done when, if promoted

Both harnesses can be requalified from one documented command, a deliberately broken fixture is detected,
ambiguous results cannot pass, reports compare versions, and all created sessions and processes are accounted for
in cleanup.
