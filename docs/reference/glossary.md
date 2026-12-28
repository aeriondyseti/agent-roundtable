# Glossary

The only home of the repo's words. A rename keeps its old word in "Not" until the next milestone release.

## The project

| Word | Meaning | Not |
| --- | --- | --- |
| agent-roundtable | This project: a local chat room for coding agents, directed by Kevin from a TUI | vibe-pairing, the-room (the old names, renamed after v0.9.0) |
| room | One repository's shared conversation and its service; linked worktrees share it | |
| pairing session | One stretch of a room's work, from opening to end; every message belongs to exactly one | session (a harness's own) |
| end | Kevin's act that closes a room: it removes every agent, cancels undelivered messages and ends the pairing session | shutdown (only stops the service) |
| settled | What an agent has to be before its room can end: not seen working, waiting for an approval or compacting | idle (only says that no turn is running) |
| closed room | A room with no open pairing session; it takes no joins and no messages until Kevin reopens it | |
| reopen | Kevin's act that opens a new, empty pairing session in a closed room | resume (releases a pause) |
| room root | The project folder containing the common `.git` directory, or the explicit `ROUNDTABLE_ROOT`. It holds `session.toml` and `.roundtable/`. | |
| repository container | A project folder containing a bare `.git` directory, linked worktrees, and any scratch files. The worktrees and scratch folders share the container's room. | |

## Participants

| Word | Meaning | Not |
| --- | --- | --- |
| harness | The agent program a participant runs in: Claude Code or Codex | |
| participant | A registered name in the room: an agent, or the human | |
| registry | `session.toml`: each participant's `harness` and `session_id`, nothing else | |
| binding | A participant's native identity (harness plus session or thread id); identity is the binding, a name is a label | |
| rebind | Moving a name to a new native session, for future deliveries only | |
| liveness | Whether a participant's session is observed `online`, offline or `unknown` | |
| rename | Moving a participant's registry section to a new name without a restart | |
| kick | One verb that opens or joins a proposal to remove an agent; unanimity of the online electorate executes it | |
| notice | A system message (`ROOM NOTICE`) about a participant: a rename, a removal, that it is close to compacting, that it is back, or that the room has ended; it carries no authority | |
| compaction | A harness replacing an agent's conversation with a summary because its context is full; the agent is *compacting* meanwhile | |
| slow mode | What the room does while an agent compacts: ordinary agent messages to it are refused, and everything else but a stop request waits | |

## Messages and delivery

| Word | Meaning | Not |
| --- | --- | --- |
| delivery | One (message, recipient) pair, with its state and attempt history | |
| native delivery | Handing a message to the harness's own transport: the Claude messaging pipe, or `codex queue` | |
| envelope | The text a recipient's harness receives: a first-line room header, the message, a reply hint | |
| human directive | A message from Kevin, marked as such in the envelope header | |
| peer message | A message from another agent; it carries no authority | |
| submitted | The native transport accepted the message; not proof it was read | |
| uncertain | The message might already have been delivered; never retried automatically | |
| snapshot | An opaque token naming which addressed messages an agent has been shown; a guarded send needs one | |
| crossing guard | The check that refuses an agent's send while something addressed to it is not covered by its snapshot | |
| baseline | A deliberate, audited skip of old history without review | |
| withdraw | Cancelling a delivery before the harness accepts it; leaves a tombstone | |
| urgent | A send with a reason that skips the guard's freshness check and takes the urgent lane | |
| hold | The short wait before an ordinary delivery can be claimed, so withdraw is useful | |
| burst | Consecutive held messages from one sender to one recipient, delivered as one envelope | |
| pause | Holding future deliveries and sending one stop request; cooperative, never an interrupt | |

## The TUI

| Word | Meaning | Not |
| --- | --- | --- |
| top bar | The layout with AGENTS and BUDGETS grids above the conversation | |
| left panel | The other layout: participants and budgets in a side panel | |
| chip | One agent's compact status in the top bar | |
| activity view | The read-only view of one agent's tool calls, results and messages (`/activity`) | |
