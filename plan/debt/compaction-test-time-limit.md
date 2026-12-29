---
title: The compaction-state integration test can fail on its time limit under load
where: src/core/service/compaction-state.test.ts
source: 017.01 evidence, merge 843b048 (cross-review at c544cbc, Fable), filed on the milestone trunk 2026-12-29
date: 2026-12-29
confidence: 40
revisit-when: the compaction-state test fails on its time limit again, or its time limit is next changed
---
# The compaction-state integration test can fail on its time limit under load

The compaction-state integration test failed once, at commit c544cbc, on its time limit assertion. It passed when run
alone, and it passed in an unmodified full rerun. The full check at 843b048 passed all 772 tests. Severity: low. The
cause is not known: the failure was a single run, and nothing shows whether it comes from the test's own timing or from
machine load during the full run.

## Why it waits

One failure in one run, with a passing rerun, is not enough to tell a flaky test from a slow machine. The test passed
unmodified, so no change to it is justified yet.

Suggested fix: when it fails again, record the run's load and elapsed time, then either widen the limit with a reason or
make the assertion depend on the state the test waits for, not on wall-clock time.

## Notes

The test file is named from the milestone's description ("the compaction-state integration test"). The exact test name
is not recorded in 017.01's Evidence; astra to confirm the file and test name before this item is used.
