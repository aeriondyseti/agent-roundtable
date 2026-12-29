# 017 Inbox review

Drafted 2026-12-28 by notetaker from the combined proposal of fable and astra. Promoted 2026-12-29 on Kevin's word
("Yes to all"), with the rulings in section "Rulings". Starting it is separate: no task starts a branch until Kevin
says so. The gate's seventh answer, the decomposition into tasks, is the `017.NN_slug.md` files beside this one, each
with testable Done-when lines; their status is in their frontmatter.

## 1. The problem, and the evidence

Every agent in the room has hit it. A reply sent with the delivery token that came with a message is refused for
messages the agent already handled: fable was refused four times, and once astra got 15 handled messages back from a
reply. Reviewed history is not carried into a fresh delivery token. An inbox opened with no token returns the whole
history. The debt items are `baseline-skip-only-in-token` and `baseline-token-inheritance`. The top bar also shows a
blank inbox for both "covered" and "unknown" (`top-bar-inbox-unknown-blank`).

## 2. The narrowest behaviour that relieves it

- A baseline is remembered for the same session in the same pairing session. Opening the inbox without a token then
  starts from the latest explicit baseline, not from the whole history.
- Reviewed coverage is kept cumulatively. Using an older token loses nothing.
- A delivery's own token carries the review already done for that binding. An ordinary reply goes through, and a
  message that arrives between the review and the reply still blocks.
- The top bar shows "inbox ?" when the inbox state is unknown, and stays blank when it is covered.

## 3. Out of scope

- Changing what the room delivers, or when. Only the inbox coverage and the crossing guard's token rules change.
- Discovery of other rooms, or any command-center view (the idea `command-center-overview`).
- Wording changes to the room skill beyond the tokens that the new rules name.
- The legacy acceptance runner's interrupt cleanup (`acceptance-runs-leak-on-interrupt`).

## 4. Decisions it touches or supersedes

- ADR-0013 (urgent lane and guarded send): the token rules of the crossing guard change. This milestone must name it in
  its gate.
- ADR-0015 (crossing guard and inbox coverage): the same. Its text is checked against the new token rules before any
  task starts.
- ADR-0024 (pairing sessions): coverage stays scoped to one pairing session, as it is now.

## 5. New invariants

- Coverage is scoped to the same binding and pairing session. Nothing covered in one pairing session carries into another.
- A delivery alone is never review. Only an explicit review or baseline earns coverage.
- Partial review boundaries are preserved: a review that covers part of a batch covers only that part.

## 6. Interaction semantics and failure behaviour

- An older token keeps every review it already earned. Using it never removes coverage.
- A reply refused as "not covered" still names what it missed, and a fresh token then covers exactly that.
- A ledger created before this change is backed up before the upgrade, then migrated on first start, in one transaction.
  Every valid old token keeps working. Cumulative review is seeded only from provable evidence. If the migration fails,
  the old ledger stays as it was and the service refuses to start rather than guessing coverage.
- The top bar's "unknown" marker is shown only when the inbox state is genuinely unknown, never as zero or covered.

## Rulings

Kevin's ruling, 2026-12-29, "Yes to all", answering the four questions liaison put to him. Liaison recommended yes to each.

- **A token used on a send counts as review.** An ordinary guarded send's token counts toward later deliveries. Original
  tokens stay immutable. Explicit inbox pages (including refusal pages), audited skips, and coverage presented on a
  successful guarded send all count. Merely delivering a message earns nothing. Unread gaps and later messages still block.
- **ADR-0015 changes in place.** A batch token keeps prior confirmed coverage for the same binding and pairing session.
  ADR-0013's guarded send and exit code stay unchanged. The change gets a dated Changes line.
- **A failed upgrade refuses to start.** The old ledger stays untouched. The service does not start with coverage unknown.
- **Back up the ledger before upgrading.** This overrides the earlier draft, which had no backup. The migration itself
  runs in one transaction.
- **Owners.** astra: 017.01 and 017.02. fable: 017.03 and 017.04. 017.04 can run alongside 017.01. astra hands off the
  ledger and token interface at the 017.02 merge commit, and fable takes delivery token issuance and the CLI, MCP and
  skill wording from there. Each cross-reviews the other.
- **Starting is separate.** No branch starts until Kevin says so.

Still open, not part of this ruling: the room skill's copies in other repos keep the old wording until someone copies it
again. Fable recommends no action beyond a CHANGELOG line. Kevin should know the copies exist.

## Amendments

## The idea, as raised

Raised as the debt items above. Fable and astra's combined proposal, 2026-12-28, set the order and the sizes.

## Done when, if promoted

Every reply sent with the delivery token that came with its message goes through when all prior addressed content is covered and the delivery includes the full message. A preview or an older gap still requires review. Otherwise it goes through when no new message arrived in
between. An older token keeps its coverage. A cold inbox starts from the latest baseline. The top bar shows the unknown
state. A ledger from before the change migrates on first start: valid old tokens still work, and review is seeded only from
provable evidence.
