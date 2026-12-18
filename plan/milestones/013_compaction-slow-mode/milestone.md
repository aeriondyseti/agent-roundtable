# 013 Warn before an agent compacts, and hold posts to it while it does

Promoted 2026-12-18 on Kevin's direct ask, from the idea "Compaction notice" (raised by Kevin 2026-09-28). The gate's
seventh answer, the decomposition into tasks, is the `013.NN_slug.md` files beside this one. Kevin answered
the open questions on 2026-12-18; his rulings are listed under answer 2. *(proposed)* marks an agent's call that he
can change.

Compacting is when a harness replaces an agent's conversation with a summary because its context is full.

## 1. The problem, and the evidence

Kevin, 2026-12-18, asked for "an automatic message when a participant reaches a certain threshold of context use to
all other participants that response from the soon-to-be-compacting agent may be slow and to wait for them to catch
up", and then for a "slow mode" while an agent compacts.

Compactions are frequent and long enough to matter. On Kevin's machine, over the 45 days to 2026-12-18, the Claude
Code transcripts held 107 of them. Most took about half a minute; seven that Claude Code hadn't prepared in advance
had a median of 86 seconds, and the longest took 161 seconds. Two Codex compactions took about 70 seconds each.

## 2. The narrowest behaviour that relieves it

Kevin's rulings, 2026-12-18:

- **Warning:** when an agent nears compaction, every other participant gets one message saying that its replies may be
  slow and to wait for it to catch up.
- **Slow mode:** while an agent compacts, other agents can't post to it, and are told why. They can keep working and
  keep posting to each other.
- **Posts to several agents, or to `all`:** they go to everyone who can get them, with a note to the sender naming the
  compacting agents that didn't. This saves the sender a round trip.
- **Urgent messages and Kevin's own** to a compacting agent wait until it's done. Only a stop request goes through.
- **Return:** when the agent is back, the others are advised to catch it up.
- **agy:** its missing compaction hook doesn't block this milestone, because agy support isn't official yet.

## 3. Out of scope

Slow mode and the warning for agy; installing hooks for Kevin; delaying or triggering a compaction; writing the
catch-up message for the agents; changing what a harness keeps when it compacts.

## 4. Decisions it touches or supersedes

- ADR-0016 (notices are system messages with no authority, delivered natively, and leave out the agent they are
  about): the warning and the return message are such notices. No conflict.
- ADR-0015 (the hold, and settings edited only by Kevin in `/settings`): the threshold is a new setting. Waiting for a
  compaction is a separate reason to hold, and the delivery hold's own timing doesn't change.
- ADR-0013 (urgent messages skip ahead): an urgent message to a compacting agent is accepted, waits like the rest, and
  goes first afterwards. This limits "urgent" in one case, on Kevin's word; 013.02 changes the record.
- Suggested record, written only on Kevin's instruction: that harness hooks may report state to the room, and never
  carry messages.

## 5. New invariants

- A hook only reports state. It never delivers, injects or blocks anything, and it never affects the harness's own
  compaction. (It extends invariant 2.)
- An agent counts as compacting only on a report from its own harness. Without one, its state is unknown and nothing is
  held.
- Slow mode always ends: by the harness's report, by evidence in the transcript, or by a time limit.

## 6. Interaction semantics and failure behaviour

**What each harness reports** (checked 2026-12-18 in the official docs, the installed programs and local session
records):

| Harness | Before compacting | After compacting | Context use |
| --- | --- | --- | --- |
| Claude Code | `PreCompact` hook | `PostCompact` hook; a `compact_boundary` transcript record | Read today |
| Codex 0.179.0 | `PreCompact` hook | `PostCompact` hook; a `compacted` rollout record | Read today |
| agy 1.6.0 | Nothing; its hooks don't include one | Nothing found | Not read |

Transcripts record a compaction only when it's over, so slow mode needs the hooks. Kevin installs them, because they
change a harness's configuration (invariant 8), and Codex also asks him to trust each new hook. An agent without the
hooks still gets the warning, but no slow mode.

**Warning.**

- It is measured against the size at which that agent really compacts, not the model's limit. Opus 5.5 compacts near
  368,000 tokens and the room counts its limit as 1,000,000, so a percentage of the limit would never be reached.
- The room learns that size from compactions it has observed for the same harness and model, or takes it from config.
  With neither, it sends no warning and shows that the size is unknown; it never guesses.
- The default is 90% of that size, editable in `/settings`, and 0 turns the warning off *(proposed)*.
- It fires once per fill-up, and again only after context use has dropped back. A service restart doesn't repeat it.
- It costs every other agent a turn. It also makes their inbox snapshots out of date, so a reply they were writing
  comes back NOT SENT once.

**Slow mode.**

- An agent's post that only compacting agents would get comes back NOT SENT. It says who is compacting and since when, that
  nothing was queued, and that a message will come when that agent is back, so there's no need to poll.
- A post that also reaches others, by name or with `all`, is sent to them. The result names the compacting agents that
  did not get it; the message is not queued for them.
- Kevin's messages, urgent ones and room notices are accepted and wait until the compaction ends. The TUI
  says what they are waiting for. Messages already queued for that agent wait too. A stop request never waits.
- When it ends, the other agents get one notice: the agent is back, it works from a summary of its earlier context,
  and they should catch it up on anything it needs *(proposed: to every other agent, as for the warning)*.

**Failure.**

- If no end is reported, slow mode ends after a time limit, three minutes by default *(proposed)*; the longest
  compaction measured was 161 seconds. The notice then says that the end wasn't observed.
- If the room isn't running, or the session hasn't joined it, the hook does nothing and says nothing.
- A service restart during a compaction keeps the state and its time limit.

## Prior art

Checked by web search on 2026-12-18. Both harnesses offer the hooks for saving state or shaping the summary; no
tool was found that uses them to tell other agents to wait. The closest common pattern is a chat service's presence
state: a "do not disturb" that holds messages.

Sources: <https://code.claude.com/docs/en/hooks>, <https://learn.chatgpt.com/docs/hooks.md>, and agy's bundled
`hooks.md`. An open request asks agy for the same hooks:
<https://github.com/google-antigravity/antigravity-cli/issues/1317>.

## The idea, as raised

Kevin's rulings under answer 2 replace it where they differ: other agents' posts are refused instead of held, and a
warning message goes out as well as the state.

Raised by Kevin as a room directive. A pre-compaction hook tells the other agents that this agent is compacting its
context, so they hold off on messages for about a minute. A message that lands mid-compaction waits behind the
compaction, or is compacted away with the rest of the context before the agent really reads it.

### Notes for scoping

- **Make it room state, not a chat message.** The hook reports "compacting" to the room as participant activity
  (`compacting`, with a started-at time and an expected end), rather than sending a message that asks peers to hold
  off. Then:
  - the TUI and `roundtable who` show it;
  - the dispatcher holds deliveries to that agent until compaction ends (plus a small grace period), instead of every
    sender having to remember to wait (the north star: nobody polls or re-arms);
  - senders' results say "held: recipient is compacting".
- **Ending:** a post-compaction signal (Claude's SessionStart with source `compact`, if available, or the first
  post-compaction transcript record seen by the activity reader). It needs a hard timeout (about 2 minutes), so a
  lost end signal can't hold messages forever. Unknown stays unknown: without the start signal, nothing is inferred.
- **Invariants:**
  - The hook only reports state; it must never deliver or inject messages (one delivery path).
  - Installing a hook is a harness configuration change, so Kevin installs it himself; the room only documents the
    command (hands off the harnesses).
- **Harness coverage:** Claude Code has a `PreCompact` hook. Codex's equivalent (if any) needs a probe. Without a
  hook, the activity reader might detect compaction records in the transcript, after the fact.
- **Interplay with the crossing guard and delivery hold:**
  - the delivery hold and batching would naturally extend to "hold while compacting, then deliver as one batch";
  - the crossing guard already stops a stale post-compaction reply, since the refused send returns what was missed.
