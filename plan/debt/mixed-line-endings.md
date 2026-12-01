---
title: Source files mix CRLF and LF line endings, with nothing to normalise them
where: [src/, .gitattributes]
source: task 008.03 (found while editing service.ts)
date: 2026-11-30
confidence: 70
revisit-when: a diff shows a whole file changed only by line endings, or an edit tool fails to match text because of them
---
# Source files mix CRLF and LF line endings, with nothing to normalise them

There is no `.gitattributes` and `core.autocrlf` is false, so files keep whatever endings their editor wrote. A dozen
files under `src/` mix CRLF and LF lines (`git ls-files --eol` shows `i/mixed`), among them `src/core/ledger/ledger.ts`,
`src/core/settings.ts`, `src/core/config.ts`, `src/cli/commands.test.ts` and `src/adapters/codex/adapter.test.ts`.
008.02 added six LF lines to the otherwise CRLF `src/core/service/service.ts`; 008.03 made that file CRLF throughout again.
Severity: low (no runtime effect), but exact-text edits miss and diffs grow noisy.

## Why it waits

Normalising every file is a large, noisy diff with no behaviour change; it belongs in a change of its own.

Suggested fix: add `.gitattributes` with `* text=auto eol=lf`, then one commit that renormalises
(`git add --renormalize .`), reviewed as whitespace-only.
