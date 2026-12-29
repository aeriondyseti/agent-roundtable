// The Claude Code suite for `node dist/requalify/main.js --harness claude` (AGENTS.md, Commands). Two throwaway
// `claude --bg` fixtures on Haiku in a scratch room; nothing here touches a working session or the repo's own room.
// Build first (`npm run build`): the suite imports the runner's shared scenarios from dist/.
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { exchange, launchPair, sharedChecks } from '../../dist/requalify/scenarios.js';
import { start } from './claude-fixture.mjs';

// The real limit (900,000 characters) is more than a Haiku fixture can read, so the scratch service gets a small one.
const ENVELOPE_LIMIT = 4000;
const shared = Object.fromEntries(sharedChecks('claude').map((check) => [check.id, check]));
const { launchMode, transport } = shared.wake;
const fact = (what, observedAt, value) => ({ kind: 'live', what, observedAt, value });
const claude = (id, title, affects, nextStep, extra, run) => ({ id, title, affects, nextStep, required: true, removesFixture: false, launchMode, transport, trials: 1, ...extra, run });
// No launch mode, transport or trial count: nothing is planned for a check that does not run.
const notTested = (id, title, why) => ({ id, title, affects: 'nothing: this check does not run', nextStep: 'none', required: false, removesFixture: false,
  run: async () => ({ outcome: 'not_tested', evidence: [], detail: why }) });

async function until(s, signal, read) {
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    if (value !== null) return value;
    await sleep(s.pollMs, undefined, { signal });
  }
}
const send = async (s, body, to) => (await s.client.request('send', { caller: { kind: 'human' }, body, to: [to], clientMessageId: randomUUID() })).message;
const delivery = async (s, message, fx) => (await s.client.request('deliveries', { messageId: message.id })).deliveries
  .find((d) => d.recipient === fx.name && d.target.sessionId === fx.sessionId) ?? null;
async function idle(s, fx, signal) {
  return until(s, signal, async () => {
    const status = await fx.status();
    if (status.state === 'gone') throw new Error(`fixture ${fx.name} exited`);
    return status.state === 'idle' ? status.observedAt : null;
  });
}
/** The fixture's own reply to `message`, from its verified MCP identity, once the turn that handled it is over. */
async function reply(s, fx, message, signal) {
  return until(s, signal, async () => {
    const found = (await s.client.request('read', { afterSeq: message.seq })).items.find((i) => i.message.replyTo === message.id)?.message;
    const turn = await fx.turn(message.id);
    if (!found || !turn || turn.endedAt === null) return null;
    if (found.from.name !== fx.name || found.from.identity.mode !== 'verified' || found.from.identity.source !== 'claude-mcp-registry')
      throw new Error('the reply did not come from the fixture\'s verified MCP identity');
    return { message: found, turn, at: Date.parse(found.createdAt) };
  });
}

/**
 * Claude Code attaches a message that arrives mid-turn to the running turn (seen on 2.1.358); an older or newer build
 * may run it as the next turn. Either hands the session the messages in the order they were sent, so either passes,
 * and the evidence says which was seen. The order of the two replies is recorded and not judged: the room's crossing
 * guard refuses the first reply when the second message lands, and which reply the model then sends first is its choice.
 */
let midTurn = null; // what busy-order saw, for later-turn: one observation, reported under both checks
async function busyOrder({ session: s, signal }) {
  const [fx] = s.fixtures;
  await idle(s, fx, signal);
  const first = await send(s, 'busy 1: reply ack', fx.name);
  const running = await until(s, signal, () => fx.turn(first.id));
  if (running.endedAt !== null) throw new Error('the first turn ended before the second message could be sent');
  const second = await send(s, 'busy 2: reply ack', fx.name);
  const [a, b] = [await reply(s, fx, first, signal), await reply(s, fx, second, signal)];
  const submitted = (await delivery(s, second, fx))?.attempts.find((attempt) => attempt.outcome === 'submitted');
  const wroteAt = Date.parse(submitted?.finishedAt ?? '');
  if (submitted?.evidence?.kind !== 'claude-pipe-write' || !Number.isFinite(wroteAt)) throw new Error('the second message has no pipe-write evidence');
  if (!(a.turn.startedAt <= wroteAt && wroteAt <= a.turn.endedAt)) throw new Error('the second message was not written during the first turn');
  let how;
  if (b.turn.attached && b.turn.turnId === a.turn.turnId) how = 'attached to the running turn';
  else if (!b.turn.attached && b.turn.previousTurnId === a.turn.turnId && a.turn.endedAt <= b.turn.startedAt) how = 'run as the next turn';
  else throw new Error('the second message was handled neither in the running turn nor in the next one');
  midTurn = { how, at: b.turn.startedAt, turnId: b.turn.turnId, laterTurn: !b.turn.attached };
  const replies = a.message.seq < b.message.seq ? 'in the order sent' : 'second message first';
  return { outcome: 'pass', detail: `The second message was ${how}; both were answered (replies ${replies}).`, evidence: [
    fact('first turn start', a.turn.startedAt, a.turn.turnId), fact('second message written to the pipe', wroteAt, second.id),
    fact('first reply', a.at, a.message.id), fact('second reply', b.at, b.message.id), fact('second message handling', b.turn.startedAt, how),
  ] };
}

/** The room's design assumed a busy session runs a new message as a later turn. This says whether this build does. */
async function laterTurn() {
  if (midTurn === null) return { outcome: 'not_tested', evidence: [], detail: 'busy-order observed no mid-turn message.' };
  const evidence = [fact('second message handling', midTurn.at, `${midTurn.how} (${midTurn.turnId})`)];
  if (midTurn.laterTurn) return { outcome: 'pass', evidence, detail: 'The message that arrived mid-turn ran as its own later turn.' };
  return { outcome: 'unsupported', evidence, detail: 'This build attaches a message that arrives mid-turn to the running turn; it opens no later turn for it.' };
}

/** Under the limit the whole body goes down the pipe; over it, a labelled preview with a reference, and the body stays readable. */
async function envelopeBudget({ session: s, signal }) {
  const [fx] = s.fixtures;
  const under = await exchange(s, fx, `budget under: reply ack\n${'word '.repeat(200)}`, signal);
  if (under.delivery.referenced) throw new Error('a body under the limit was sent as a reference');
  const body = `budget over: reply ack\n${'word " ✓\n'.repeat(ENVELOPE_LIMIT / 5)}END-OF-BODY`;
  const over = await exchange(s, fx, body, signal);
  if (!over.delivery.referenced) throw new Error('a body over the limit was not sent as a reference');
  const kept = (await s.client.request('read', { messageId: over.message.id })).items[0]?.message.body;
  if (kept !== body) throw new Error('the full body is not readable from the room');
  return { outcome: 'pass', detail: `Checked against a limit of ${ENVELOPE_LIMIT} characters set for the scratch room.`, evidence: [
    fact('whole body delivered and answered', Date.parse(under.reply.createdAt), under.message.id),
    fact('reference delivered and answered', Date.parse(over.reply.createdAt), over.message.id),
  ] };
}

/**
 * Runs after `unavailable` stopped the second fixture: a delivery to a session that is gone must claim nothing. The
 * room marks only the oldest waiting delivery with a reason, so this reads the room's own liveness probe instead.
 */
async function beforeWrite({ session: s, signal }) {
  const victim = s.fixtures[1];
  if ((await victim.status()).state !== 'gone') throw new Error('the stopped fixture is still in Claude\'s session registry');
  const message = await send(s, 'to a stopped session', victim.name);
  const sentAt = Date.parse(message.createdAt);
  const probe = await until(s, signal, async () => {
    const seen = (await s.client.request('who', {})).participants.find((p) => p.name === victim.name && p.sessionId === victim.sessionId);
    if (!seen) throw new Error('the stopped fixture left the room\'s participants');
    if (seen.liveness === 'online') throw new Error('the room reports a stopped session as online');
    const checkedAt = Date.parse(seen.livenessCheckedAt ?? '');
    return seen.liveness !== 'unknown' && checkedAt >= sentAt ? { liveness: seen.liveness, checkedAt, pending: seen.pending } : null;
  });
  const row = await delivery(s, message, victim);
  if (!row) throw new Error('the message has no delivery for the stopped session');
  const claimed = row.attempts.filter((attempt) => attempt.outcome === 'submitted' || attempt.outcome === 'uncertain');
  if (row.state !== 'queued' || row.repliedBy !== null || claimed.length > 0) throw new Error(`a delivery to a stopped session was reported ${row.state} with ${claimed.length} claimed attempt(s)`);
  return { outcome: 'pass', detail: 'Nothing was reported written for a session that had exited.', evidence: [
    fact('room liveness probe', probe.checkedAt, `${probe.liveness}, ${probe.pending} pending`),
    fact('delivery state', s.now(), `${row.state}, ${row.attempts.length} attempt(s), none claiming a write`),
  ] };
}

const adapter = 'the Claude adapter (src/adapters/claude/)';
export const suite = {
  checks: [
    shared.wake,
    shared.relay,
    claude('busy-order', 'A message that arrives mid-turn is taken in order', adapter, 'Read the fixture transcript: is the second message a queued_command attachment or the next turn?', {}, busyOrder),
    { ...claude('later-turn', 'A message that arrives mid-turn runs as a later turn', adapter, 'Decide whether anything relies on a later turn; the room\'s order holds either way (busy-order).', {}, laterTurn), required: false },
    claude('envelope-budget', 'The envelope limit holds, with the reference fallback', 'the envelope budget (src/core/dispatch/) and the Claude pipe', 'Compare the delivery\'s `referenced` flag with the body length and the limit.', { trials: 2 }, envelopeBudget),
    shared.unavailable,
    claude('before-write', 'A failure before the write claims nothing', adapter, 'Read the delivery\'s attempts for the stopped session.', { removesFixture: true }, beforeWrite),
    notTested('after-write', 'A failure after the write is reported as uncertain', 'A broken pipe after a write can\'t be caused on a live session without interfering with it; the adapter\'s tests cover it with a scripted pipe.'),
    notTested('resume', 'Identity holds across a resumed session', 'It needs a resumed session, which this suite does not start.'),
    notTested('identity-rotation', 'A stale binding is detected after the session changes', 'It needs a session whose id changes, which this suite does not cause.'),
    notTested('approval-waits', 'Approval waits and refusals stay visible', 'The fixture\'s room tools are allowed at launch, so it never waits for approval.'),
  ],
  async launch(ledger, signal, model, harnessVersion) {
    process.env.ROUNDTABLE_CLAUDE_MAX_ENVELOPE_CHARS = String(ENVELOPE_LIMIT); // read by the scratch service this run starts, and nothing else
    const pair = await launchPair({ ledger, signal, model, harness: 'claude', start });
    // The report names the version `claude --version` printed. A session that ran on another build proves nothing about it.
    for (const fx of pair.fixtures) {
      if (!harnessVersion.split(/\s+/).includes(fx.version)) throw new Error(`fixture ${fx.name} ran on Claude Code ${fx.version}, and the report is for ${harnessVersion}`);
    }
    return pair;
  },
};
