import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Delivery, Harness, RoomMessage } from '../contracts/domain.js';
import type { RoomClient } from '../ipc/client.js';
import type { CleanupLedger } from './ledger.js';
import { modelMatches } from './runner.js';
import { scratch } from './scratch.js';
import type { Check, CheckContext, Evidence, LaunchedFixture } from './types.js';

type Supported = Extract<Harness, 'codex' | 'claude'>;
type Turn = { turnId: string; previousTurnId: string | null; startedAt: number; endedAt: number | null };
interface Fixture extends LaunchedFixture {
  harness: Supported;
  sessionId: string;
  status(): Promise<{state: 'idle' | 'busy' | 'gone' | 'unknown'; observedAt: number}>;
  turn(messageId: string): Promise<Turn | null>;
  stop(): Promise<void>;
}
interface Pair {
  client: Pick<RoomClient, 'request'>;
  fixtures: [Fixture, Fixture];
  pollMs: number;
  now(): number;
  receipt(messageId: string, fixture: Fixture): Promise<string | null>;
}
type Launch = { ledger: CleanupLedger; signal: AbortSignal; model: string };
type Start = (args: Launch & { name: string; root: string; dist: string; whoIs(name: string, id: string): Promise<boolean> }) => Promise<Fixture>;
const identity = { claude: 'claude-mcp-registry', codex: 'codex-mcp-meta' } as const;
const transport = { claude: 'Claude messaging pipe', codex: 'codex queue' };
const launchMode = { claude: 'claude --bg', codex: 'daemon thread' };

export async function launchPair({ ledger, signal, model, harness, start }: Launch & {harness: Supported; start: Start}): Promise<Pair> {
  const { root, client, dist, pollMs } = await scratch(ledger, signal);
  const whoIs = async (name: string, id: string) => (await client.request('who', {})).participants
    .some((p) => p.name === name && p.sessionId === id && p.harness === harness);
  const create = async (name: string) => {
    signal.throwIfAborted();
    const fx = await start({ name, root, dist, whoIs, ledger, signal, model });
    if (!ledger.records().some((r) => r.label === name && r.id !== null && r.id === fx.sessionId)) {
      const missing = ledger.register('untracked session', name);
      missing.attach(fx.sessionId);
      missing.setCleanup(async () => { await fx.stop(); return {state:'cleaned', detail:null}; });
      throw new Error('Fixture did not register its native session for cleanup');
    }
    signal.throwIfAborted();
    if (fx.name !== name || fx.harness !== harness || !modelMatches(fx.model, model) || !(await whoIs(name, fx.sessionId)))
      throw new Error('Wrong fixture binding or model');
    return fx;
  };
  const fixtures: [Fixture, Fixture] = [await create('fxa'), await create('fxb')];
  if (fixtures[0].sessionId === fixtures[1].sessionId) throw new Error('Expected distinct sessions');
  return { client, fixtures, pollMs, now:Date.now, async receipt(messageId, fx) {
    const rows = (await client.request('deliveries', {messageId})).deliveries;
    const evidence = rows.find((d) => target(d, fx))?.attempts.find((a) => a.outcome === 'submitted')?.evidence;
    return evidence?.kind === 'codex-queue' ? evidence.nativeId : null;
  }};
}

const target = (d: Delivery, fx: Fixture) => d.recipient === fx.name && d.target.sessionId === fx.sessionId && d.target.harness === fx.harness;
function verified(m: RoomMessage, fx: Fixture) {
  if (m.from.name !== fx.name || m.from.identity.mode !== 'verified' || m.from.identity.source !== identity[fx.harness])
    throw new Error('Expected a verified MCP sender');
}

/** Wait only inside the opt-in probe. The runner supplies a deadline for each check. */
async function observe<T>(s: Pair, signal: AbortSignal, read: () => Promise<T | null>): Promise<T> {
  for (;;) {
    signal.throwIfAborted();
    const value = await read();
    signal.throwIfAborted();
    if (value !== null) return value;
    await sleep(s.pollMs, undefined, {signal});
  }
}
const idle = (s: Pair, fx: Fixture, signal: AbortSignal) => observe(s, signal, async () => {
  const since = s.now();
  const status = await fx.status();
  if (status.state === 'idle' && !(since <= status.observedAt && status.observedAt <= s.now()))
    throw new Error('Stale or future idle observation');
  if (status.state === 'gone') throw new Error('Fixture exited');
  return status.state === 'idle' && Number.isFinite(status.observedAt) ? status.observedAt : null;
});

async function send(s: Pair, body: string, to: string[] | null, signal: AbortSignal) {
  signal.throwIfAborted();
  return (await s.client.request('send', {caller: {kind:'human'}, body, to, clientMessageId: randomUUID()})).message;
}

function submission(delivery: Delivery, fx: Fixture) {
  const submitted = delivery.attempts.find((a) => a.outcome === 'submitted');
  if (!submitted?.finishedAt || !submitted.evidence) throw new Error('Missing submission evidence');
  const proof = submitted.evidence;
  const byHarness: Record<Supported, string | false | null | undefined> = {
    codex: proof.kind === 'codex-queue' && proof.nativeId?.trim(),
    claude: proof.kind === 'claude-pipe-write' && Number.isSafeInteger(proof.pid) && proof.pid > 0 && String(proof.pid),
  };
  const receipt = byHarness[fx.harness];
  if (!receipt) throw new Error('Missing matching native receipt');
  const enqueue = Date.parse(submitted.finishedAt);
  if (!Number.isFinite(enqueue)) throw new Error('Invalid submission time');
  return {receipt, enqueue};
}

async function answered(s: Pair, fx: Fixture, message: RoomMessage, signal: AbortSignal) {
  const delivery = await observe(s, signal, async () => {
    const rows = (await s.client.request('deliveries', {messageId: message.id})).deliveries;
    const row = rows.find((d) => target(d, fx));
    if (!row || rows.length !== message.to.length || (message.addressing === 'direct' && rows.length !== 1))
      throw new Error('Unexpected recipient or native target');
    if (!['queued', 'submitted', 'replied'].includes(row.state)) throw new Error('Delivery ' + row.state);
    return row.repliedBy && !row.attempts.some((a) => a.outcome === 'in_flight') ? row : null;
  });
  const reply = (await s.client.request('read', {messageId: delivery.repliedBy})).items[0]?.message;
  if (!reply || reply.replyTo !== message.id || reply.id !== delivery.repliedBy) throw new Error('Missing matching reply');
  verified(reply, fx);
  if (reply.addressing !== 'direct' || reply.to.length !== 1 || reply.to[0] !== message.from.name)
    throw new Error('Reply was not addressed to its original sender');
  const {receipt, enqueue} = submission(delivery, fx);
  const turn = await observe(s, signal, async () => {
    const t = await fx.turn(message.id);
    return t && t.endedAt !== null ? t : null;
  });
  if (!turn.turnId || !Number.isFinite(turn.startedAt) || !Number.isFinite(turn.endedAt) || turn.endedAt! < turn.startedAt)
    throw new Error('Invalid turn boundaries');
  if (!(turn.startedAt >= Date.parse(message.createdAt))) throw new Error('Turn predates the message');
  const repliedAt = Date.parse(reply.createdAt);
  if (!(turn.startedAt <= repliedAt && repliedAt <= turn.endedAt!)) throw new Error('Reply outside the observed turn');
  return { message, delivery, reply, turn, receipt, enqueue };
}

export async function exchange(s: Pair, fx: Fixture, body: string, signal: AbortSignal) {
  await idle(s, fx, signal);
  return answered(s, fx, await send(s, body, [fx.name], signal), signal);
}

type Trial = Awaited<ReturnType<typeof exchange>>;
const fact = (what: string, observedAt: number, value: string): Evidence => ({kind:'simulated', what, observedAt, value});
const times = (r: Trial) => [fact('enqueue', r.enqueue, r.message.id + ' receipt ' + r.receipt), fact('turn start', r.turn.startedAt, r.turn.turnId),
  fact('verified reply', Date.parse(r.reply.createdAt), r.reply.id)];

async function wake({session: s, signal}: CheckContext<Pair>) {
  const [a,b] = s.fixtures;
  const result: Evidence[] = [];
  const other: [Fixture,string][] = [];
  for (const fx of [a,b]) {
    const at = await idle(s, fx, signal);
    const r = await answered(s, fx, await send(s, 'wake: reply ack', [fx.name], signal), signal);
    if (r.message.addressing !== 'direct' || await (fx === a ? b : a).turn(r.message.id) !== null) throw new Error('Cross-session delivery');
    other.push([fx === a ? b : a, r.message.id]);
    result.push(fact('idle', at, fx.name), ...times(r));
  }
  for (const [fx, id] of other) if (await fx.turn(id) !== null) throw new Error('Delayed cross-session delivery');
  return result;
}

async function relay({session: s, signal}: CheckContext<Pair>) {
  const [a,b] = s.fixtures;
  await idle(s, a, signal);
  const trigger = await send(s, 'RELAY ' + b.name, [a.name], signal);
  const triggerReceipt = await relayReceipt(s, trigger.id, a, signal);
  const ping = await observe(s, signal, async () => {
    const {items} = await s.client.request('read', {afterSeq: trigger.seq});
    return items.find(({message:m}) => m.from.name === a.name && m.to.includes(b.name) && m.body.trim().toLowerCase() === 'ping')?.message ?? null;
  });
  verified(ping, a);
  if (ping.addressing !== 'direct' || ping.to.length !== 1 || ping.to[0] !== b.name) throw new Error('Expected direct relay');
  const ack = await answered(s, b, ping, signal);
  const returned = await relayReceipt(s, ack.reply.id, a, signal);
  return [triggerReceipt, fact('verified relay', Date.parse(ping.createdAt), ping.id), ...times(ack), returned];
}

async function relayReceipt(s: Pair, messageId: string, fx: Fixture, signal: AbortSignal) {
  return observe(s, signal, async () => {
    const routes = (await s.client.request('deliveries', {messageId})).deliveries;
    const back = routes[0];
    if (routes.length !== 1 || !back || !target(back, fx)) throw new Error('Wrong native relay return route');
    if (back.state === 'queued') return null;
    if (back.state !== 'submitted') throw new Error('Relay acknowledgement did not settle as submitted');
    const {enqueue, receipt} = submission(back, fx);
    return fact('relay receipt', enqueue, receipt);
  });
}

async function busy({session: s, signal}: CheckContext<Pair>) {
  const [fx] = s.fixtures;
  await idle(s, fx, signal);
  const first = await send(s, 'busy 1: reply ack', [fx.name], signal);
  const start = await observe(s, signal, () => fx.turn(first.id));
  if (start.endedAt !== null) throw new Error('First turn already ended before the second send');
  const second = await send(s, 'busy 2: reply ack', [fx.name], signal);
  const a = await answered(s, fx, first, signal);
  const b = await answered(s, fx, second, signal);
  if (start.turnId !== a.turn.turnId || a.turn.turnId === b.turn.turnId || b.turn.previousTurnId !== a.turn.turnId || !(a.turn.startedAt <= b.enqueue &&
      b.enqueue < a.turn.endedAt! && a.turn.endedAt! <= b.turn.startedAt && a.reply.seq < b.reply.seq))
    throw new Error('No evidence of enqueue during turn one followed by a distinct ordered turn');
  return [...times(a), fact('first turn ended', a.turn.endedAt!, a.turn.turnId), ...times(b)];
}

async function unavailable({session: s, signal, now}: CheckContext<Pair>) {
  const [healthy, victim] = s.fixtures;
  await victim.stop();
  const msg = await send(s, 'offline target', [victim.name], signal);
  const held = async () => {
    const rows = (await s.client.request('deliveries', {messageId:msg.id})).deliveries;
    const row = rows.find((d) => target(d, victim));
    if (!row || row.state !== 'queued') throw new Error('Unavailable target did not stay queued');
    return row.waiting === 'offline' || row.waiting === 'rebind_needed' ? row.waiting : null;
  };
  const reason = await observe(s, signal, held);
  const observedAt = now();
  const ok = await exchange(s, healthy, 'healthy target: reply ack', signal);
  if (!(await held())) throw new Error('Unavailable target no longer held');
  return [...times(ok), fact('unavailable target', observedAt, reason)];
}

export function sharedChecks(harness: Supported): Check<Pair>[] {
  const check = (id: string, title: string, run: (ctx: CheckContext<Pair>) => Promise<Evidence[]>): Check<Pair> => ({
    id, title, required:true, removesFixture: run === unavailable, affects: transport[harness] + ' and MCP identity',
    nextStep: 'Compare the recipient binding, native receipt and observed turn boundaries.',
    launchMode: launchMode[harness], transport: transport[harness], trials: run === wake ? 2 : 1,
    async run(ctx) {
      const kind = ctx.session.fixtures.every((f) => f.kind === 'live') ? 'live' : 'simulated';
      const evidence = (await run(ctx)).map((e) => ({...e, kind}));
      return {outcome:'pass', evidence, detail:''};
    },
  });
  return [check('wake', 'Idle wake and exact targeting', wake), check('relay', 'Verified same-harness relay', relay),
    check('busy', 'Distinct turns in order', busy), check('unavailable', 'Unavailable target isolation', unavailable)];
}
