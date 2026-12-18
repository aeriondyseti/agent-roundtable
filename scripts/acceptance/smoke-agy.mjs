// Smoke: one throwaway agy fixture (headless print mode, stream-json) joins a scratch room from its shell, gets one human message
// through the room's agy adapter (`agy agentapi send-message`), and replies through the room CLI. Prints evidence.
//
//   VP_FIXTURE_BASE=X:\tmp\agy-fixtures node scripts/acceptance/smoke-agy.mjs
//
// The base must be outside every git repository (C:\Users\you is one). KEEP=1 leaves the fixture and room running.
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { makeRoot } from './claude-fixture.mjs';
import { start } from './agy-fixture.mjs';

if (!process.env.VP_FIXTURE_BASE) throw new Error('set VP_FIXTURE_BASE to a scratch folder outside every repository');
const distRoot = resolve(process.env.VP_DIST ?? 'dist');
const dist = join(distRoot, 'cli', 'main.js');
const { RoomClient } = await import(pathToFileURL(join(distRoot, 'ipc', 'client.js')).href);
const root = makeRoot('agy-smoke');
console.log('room root', root);
const client = await RoomClient.connect(root, { client: 'tui' });
const who = async () => (await client.request('who', {})).participants;
const whoIs = async (name, sid) => (await who()).some((p) => p.name === name && p.sessionId === sid);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
let fx;
try {
  fx = await start({ name: 'fxg', root, dist, whoIs, who, log });
  log('joined', fx.name, fx.sessionId, 'agy pid', fx.pid);
  const me = (await who()).find((p) => p.name === 'fxg');
  log('room sees', JSON.stringify({ harness: me?.harness, liveness: me?.liveness, activity: me?.activity }));
  for (let i = 0; i < 60 && fx.status() !== 'idle'; i++) await new Promise((r) => setTimeout(r, 500));
  log('status before send', fx.status());
  const sent = await client.request('send', { caller: { kind: 'human' }, body: 'smoke 1: reply ack', to: ['fxg'], clientMessageId: `agy-smoke-${Date.now()}` });
  const id = sent.message.id; const t0 = Date.parse(sent.message.createdAt);
  const deadline = Date.now() + 180_000;
  let reply = null; let deliveries = null;
  while (Date.now() < deadline && !reply) {
    await new Promise((r) => setTimeout(r, 500));
    deliveries = (await client.request('deliveries', { messageId: id })).deliveries;
    const page = await client.request('read', { afterSeq: sent.message.seq, limit: 20 });
    reply = page.items.find((i) => i.message.replyTo === id)?.message ?? null;
  }
  const d = deliveries?.[0];
  console.log(JSON.stringify({
    delivery: d && { state: d.state, waiting: d.waiting, attempts: d.attempts.map((a) => ({ outcome: a.outcome, evidence: a.evidence, error: a.error?.message ?? null })) },
    times: await fx.times(id, t0), t0,
    reply: reply && { ms: Date.parse(reply.createdAt) - t0, body: reply.body, from: reply.from },
    agySteps: fx.events.filter((e) => e.at >= t0 - 1000).map((e) => `${e.event}:${e.stepType ?? ''}:${e.state ?? ''}`),
  }, null, 1));
} finally {
  if (process.env.KEEP !== '1') {
    try { await fx?.stop(); log('fixture stopped and its conversation deleted'); } catch (e) { console.error('fixture stop failed:', e.message); }
    try { await client.request('shutdown', { caller: { kind: 'human' } }); } catch (e) { console.error('scratch room shutdown failed:', e.message); }
  }
  client.close();
}
