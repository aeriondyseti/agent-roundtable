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
/**
 * When the room's write of `message` to the fixture's pipe settled, which is after the write itself. Throws unless
 * that write is settled and is the only claim.
 */
async function pipeWrite(s, message, fx) {
  const attempts = (await delivery(s, message, fx))?.attempts ?? [];
  const done = attempts.find((attempt) => attempt.outcome === 'submitted');
  const at = Date.parse(done?.finishedAt ?? '');
  if (attempts.some((attempt) => attempt.outcome === 'uncertain' || attempt.outcome === 'in_flight') || done?.evidence?.kind !== 'claude-pipe-write' || !Number.isFinite(at))
    throw new Error(`message ${message.id} has no settled pipe-write receipt`);
  return at;
}
/**
 * The fixture's own reply to `message`: from its verified MCP identity, addressed to the sender alone, and sent inside
 * the turn that handled the message, after the session got it. Waits until that turn is over.
 */
async function reply(s, fx, message, signal) {
  return until(s, signal, async () => {
    const found = (await s.client.request('read', { afterSeq: message.seq })).items.find((i) => i.message.replyTo === message.id)?.message;
    const turn = await fx.turn(message.id);
    if (!found || !turn || turn.endedAt === null) return null;
    if (found.from.name !== fx.name || found.from.identity.mode !== 'verified' || found.from.identity.source !== 'claude-mcp-registry')
      throw new Error('the reply did not come from the fixture\'s verified MCP identity');
    if (found.addressing !== 'direct' || found.to.length !== 1 || found.to[0] !== message.from.name) throw new Error('the reply was not addressed to the sender alone');
    const at = Date.parse(found.createdAt);
    if (!(turn.receivedAt <= at && turn.startedAt <= at && at <= turn.endedAt)) throw new Error('the reply was not sent inside the turn that handled its message');
    return { message: found, turn, at };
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
  const [settledFirst, settledSecond] = [await pipeWrite(s, first, fx), await pipeWrite(s, second, fx)];
  if (a.turn.attached || a.turn.turnId !== running.turnId) throw new Error('the first message was not handled by the turn it opened');
  // The second message was sent after turn one was seen running, so anything earlier is contradictory evidence.
  if (settledSecond < a.turn.startedAt) throw new Error('the second message\'s write settled before the first turn started');
  if (!(a.turn.receivedAt < b.turn.receivedAt)) throw new Error('the session got the second message before the first');
  const evidence = [
    fact('first message write settled', settledFirst, first.id), fact('first turn start', a.turn.startedAt, a.turn.turnId),
    fact('second message write settled', settledSecond, second.id), fact('first reply', a.at, a.message.id), fact('second reply', b.at, b.message.id),
  ];
  // A receipt settles after its write, so one that settled after turn one ended does not say when the write happened.
  // An attachment carries its own time; a next turn has only the receipt, and without it the case is not shown.
  if (!b.turn.attached && b.turn.previousTurnId === a.turn.turnId && a.turn.endedAt <= b.turn.startedAt && settledSecond > a.turn.endedAt)
    return { outcome: 'not_tested', evidence, detail: 'The second message ran as the next turn, and its write settled after the first turn ended, so nothing shows it arrived mid-turn.' };
  let how;
  if (b.turn.attached && b.turn.turnId === a.turn.turnId && a.turn.startedAt <= b.turn.receivedAt && b.turn.receivedAt <= a.turn.endedAt) how = 'attached to the running turn';
  else if (!b.turn.attached && b.turn.previousTurnId === a.turn.turnId && a.turn.endedAt <= b.turn.startedAt) how = 'run as the next turn';
  else throw new Error('the second message was handled neither in the running turn nor in the next one');
  midTurn = { how, at: b.turn.receivedAt, turnId: b.turn.turnId, laterTurn: !b.turn.attached };
  const replies = a.message.seq < b.message.seq ? 'in the order sent' : 'second message first';
  return { outcome: 'pass', detail: `The second message was ${how}. Replies came ${replies}; that order is the model's and is not judged.`,
    evidence: [...evidence, fact('second message reached the session', b.turn.receivedAt, `${how} (${b.turn.turnId})`)] };
}

/** The room's design assumed a busy session runs a new message as a later turn. This says whether this build does. */
async function laterTurn() {
  if (midTurn === null) return { outcome: 'not_tested', evidence: [], detail: 'busy-order observed no mid-turn message.' };
  const evidence = [fact('second message handling', midTurn.at, `${midTurn.how} (${midTurn.turnId})`)];
  if (midTurn.laterTurn) return { outcome: 'pass', evidence, detail: 'The message that arrived mid-turn ran as its own later turn.' };
  return { outcome: 'unsupported', evidence, detail: 'This build attaches a message that arrives mid-turn to the running turn; it opens no later turn for it.' };
}

/** The room's envelope as the session got it: from the header to the end of the room's own footer. */
function envelopeOf(prompt) {
  const start = prompt.indexOf('[roundtable ');
  const footer = prompt.indexOf('The human sees all room messages.', start);
  if (start < 0 || footer < 0) throw new Error('the session\'s prompt holds no complete room envelope');
  return prompt.slice(start, footer + 'The human sees all room messages.'.length);
}

/**
 * Under the limit the session gets the whole body. Over it, the session gets an envelope no longer than the limit: a
 * cut of the body, then the label saying it is only a preview; and the whole body stays readable from the room. Both
 * are read from what Claude handed to the session, not from what the room says it sent.
 */
async function envelopeBudget({ session: s, signal }) {
  const [fx] = s.fixtures;
  const label = '\n[Referenced content: this is only a preview.';
  const small = `budget under: reply ack\n${'word '.repeat(200)}END-OF-BODY`;
  const under = await exchange(s, fx, small, signal);
  const whole = envelopeOf(under.turn.prompt);
  if (under.delivery.referenced || !whole.includes(`]\n${small}\n`) || whole.includes(label)) throw new Error('a body under the limit did not reach the session whole');
  const body = `budget over: reply ack\n${'word " ✓\n'.repeat(ENVELOPE_LIMIT / 5)}END-OF-BODY`;
  const over = await exchange(s, fx, body, signal);
  const cut = envelopeOf(over.turn.prompt);
  const preview = cut.slice(cut.indexOf(']\n') + 2, cut.indexOf(label));
  if (!over.delivery.referenced || !cut.includes(label)) throw new Error('a body over the limit was not sent as a labelled preview');
  if (cut.length > ENVELOPE_LIMIT) throw new Error(`the envelope the session got is ${cut.length} characters, over the limit of ${ENVELOPE_LIMIT}`);
  if (preview.length === 0 || !body.startsWith(preview) || cut.includes('END-OF-BODY')) throw new Error('the preview is not a cut of the body');
  const kept = (await s.client.request('read', { messageId: over.message.id })).items[0]?.message.body;
  if (kept !== body) throw new Error('the full body is not readable from the room');
  return { outcome: 'pass', detail: `Checked against a limit of ${ENVELOPE_LIMIT} characters set for the scratch room, not the real limit.`, evidence: [
    fact('whole body reached the session', under.turn.receivedAt, `${whole.length} characters, ${under.message.id}`),
    fact('labelled preview reached the session', over.turn.receivedAt, `${cut.length} characters with ${preview.length} of a ${body.length}-character body, ${over.message.id}`),
    fact('reply to the referenced message', Date.parse(over.reply.createdAt), over.reply.id),
  ] };
}

/**
 * Runs after `unavailable` stopped the second fixture. The room hands a recipient its deliveries one at a time, so only
 * the oldest one waiting for the stopped session has been considered: this reads that one, the message `unavailable`
 * sent. It must be held as offline with no attempt that claims, or might still make, a write. A pipe error in the
 * middle of a write is a different failure, and no check here causes one.
 */
async function stoppedSession({ session: s, now }) {
  const victim = s.fixtures[1];
  if ((await victim.status()).state !== 'gone') throw new Error('the stopped fixture is still in Claude\'s session registry');
  const rows = [];
  for (let afterSeq = 0, more = true; more;) {
    const page = await s.client.request('read', { afterSeq, includeDeliveries: true });
    rows.push(...page.items.flatMap((item) => item.deliveries).filter((d) => d.recipient === victim.name && d.target.sessionId === victim.sessionId && d.state === 'queued'));
    [afterSeq, more] = [page.lastSeq, page.hasMore];
  }
  const considered = rows.filter((d) => d.waiting === 'offline' || d.waiting === 'rebind_needed');
  if (considered.length === 0) throw new Error('no delivery to the stopped session is held as offline');
  const claims = (d) => d.repliedBy !== null || d.attempts.some((attempt) => ['submitted', 'uncertain', 'in_flight'].includes(attempt.outcome));
  if (rows.some(claims)) throw new Error('a delivery to a stopped session has an attempt that claims a write, or a reply');
  const [held] = considered;
  return { outcome: 'pass', detail: 'The delivery the room considered for the exited session is held, and nothing claims a write.', evidence: [
    fact('delivery held', now(), `${held.messageId}: ${held.state}, waiting ${held.waiting}, ${held.attempts.length} attempt(s), none claiming a write`),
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
    claude('stopped-session', 'A delivery to a session that exited claims no write', adapter, 'Read the attempts of the deliveries held for the stopped session.', { removesFixture: true }, stoppedSession),
    notTested('write-failure', 'A pipe failure before or after the write is reported honestly', 'A broken pipe can\'t be caused on a live session without interfering with it; the adapter\'s tests cover both cases with a scripted pipe.'),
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
