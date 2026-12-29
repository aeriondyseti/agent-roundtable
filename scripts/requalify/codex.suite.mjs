// Opt-in only: node dist/requalify/main.js --harness codex
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { launchPair, sharedChecks, exchange } from '../../dist/requalify/scenarios.js';
import { buildEnvelope } from '../../dist/core/dispatch/envelope.js';
import { loadConfig } from '../../dist/core/config.js';
import { joinParticipant } from '../../dist/core/registry/registry.js';
import { RoomService } from '../../dist/core/service/service.js';
import { CodexAdapter, codexOptionsFrom } from '../../dist/adapters/codex/adapter.js';
import { start } from './codex-thread.mjs';

const check = (id,title,run) => ({ id,title,required:true,removesFixture:false,run,
  launchMode:'daemon thread',transport:'codex queue',trials:1,
  affects:'Codex adapter', nextStep:'Check the selected executable, thread model, queue receipt and observed envelope.' });
const live = (what,value,observedAt) => ({kind:'live',what,value,observedAt});
const pass = evidence => ({outcome:'pass',evidence,detail:''});

async function argv({session,signal,now}) {
  const [a,b] = session.fixtures;
  const text = 'Reply ack. Test data: "quotes" \\ $ & |\nUnicode — 東京 🌌';
  const r = await exchange(session,a,text,signal);
  const receipt = await session.receipt(r.message.id,a);
  if (!receipt || receipt !== r.receipt || !r.turn.messages.get(r.message.id)?.startsWith(text+'\n--\n') ||
      r.delivery.referenced || await b.turn(r.message.id) !== null) throw new Error('Queue receipt or argv mismatch');
  return pass([live('queue argv and matching receipt',receipt,now())]);
}

async function boundary({session,signal,now}) {
  // Above the limit, delivery carries only a preview. The fixture must not reply to an uncovered reference.
  const fx = session.fixtures[1];
  const body = 'SIZE TEST ' + 'q'.repeat(fx.limit);
  const {message} = await session.client.request('send',{caller:{kind:'human'},to:[fx.name],body,clientMessageId:randomUUID()});
  const format = text => buildEnvelope(fx.root,{...message,body:text},fx.name,fx.limit);
  const n = fx.limit - format('').text.length;
  if (n <= 0 || format(body.slice(0,n)).referenced || !format(body.slice(0,n+1)).referenced)
    throw new Error('Unexpected envelope boundary');
  for (;;) {
    signal.throwIfAborted();
    const t = await fx.turn(message.id);
    if (t?.endedAt != null) {
      const [d] = (await session.client.request('deliveries',{messageId:message.id})).deliveries;
      const envelope = t.messages.get(message.id);
      const stored = (await session.client.request('read',{messageId:message.id})).items[0]?.message;
      const receipt = await session.receipt(message.id,fx);
      if (!receipt || !d?.referenced || !envelope?.includes('[Referenced content:') || envelope.includes(body) ||
          stored?.body !== body || d.attempts.length !== 1) throw new Error('Unverified reference fallback');
      return pass([live('referenced beyond envelope limit',String(fx.limit),now()),
        {kind:'simulated',what:'full and one over, body lengths',value:n + ' and ' + (n+1),observedAt:now()}]);
    }
    await sleep(session.pollMs,undefined,{signal});
  }
}

// Exercise the dispatcher in a different ledger. Never inject faults into the daemon or a real delivery.
export async function simulatedFailure(root, ledger) {
  const folder = ledger.register('folder','simulated failure');
  const dir = mkdtempSync(join(root,'failure-'));
  folder.attach(dir);
  folder.setCleanup(async () => { rmSync(dir,{recursive:true,force:true}); return {state:'cleaned',detail:null}; });
  const sessionId = randomUUID();
  await joinParticipant(dir,'probe',{harness:'codex',session_id:sessionId});
  let attempts = 0;
  const adapter = {harness:'codex',maxEnvelopeChars:loadConfig().codexMaxEnvelopeChars,
    runtimeContext:{harness:'codex',executable:'simulated',home:dir},
    probe:async () => ({liveness:'online',activity:'unknown'}),
    submit:async () => { attempts++; throw new Error('simulated lost acknowledgement'); }};
  const room = new RoomService(dir,[adapter],{sendHoldMs:0});
  try {
    const {message} = await room.handle({v:1,type:'request',id:'probe',method:'send',
      params:{caller:{kind:'human'},to:['probe'],body:'simulated'}},'cli');
    await room.dispatcher.idle();
    await room.dispatcher.idle();
    const row = room.ledger.delivery(message.id,'probe');
    if (row.state !== 'uncertain' || attempts !== 1) throw new Error('Ambiguous submit was replayed or misreported');
  } finally { await room.close(); }
}

async function failure({session,signal,now}) {
  const fx = session.fixtures[0];
  const observed = await exchange(session,fx,'receipt control: reply ack',signal);
  if (observed.delivery.attempts.length !== 1) throw new Error('Unexpected delivery retry');
  const adapter = new CodexAdapter(codexOptionsFrom(loadConfig(),fx.root));
  // NUL cannot enter an argv array. The adapter must reject it before spawning any process.
  const result = await adapter.submit({target:{harness:'codex',sessionId:fx.sessionId},envelope:'\0'});
  if (result.status !== 'failed' || result.error.code !== 'bad_request') throw new Error('Pre-submit rejection missing');
  await simulatedFailure(fx.root,session.ledger);
  return pass([live('single submitted control',observed.receipt,observed.enqueue),
    {kind:'simulated',what:'invalid argv rejected before launch',value:result.error.code,observedAt:now()},
    {kind:'simulated',what:'lost acknowledgement',value:'uncertain, one attempt',observedAt:now()}]);
}

export const suite = {
  async launch(ledger,signal,model) {
    return {...await launchPair({ledger,signal,model,harness:'codex',start}), ledger};
  },
  checks:[
    check('models','Created and observed models',async ({session,now}) => pass(session.fixtures.map(f =>
      live(f.name + ' created and turn model',f.model + ' / ' + f.turnModel,now())))),
    ...sharedChecks('codex'),
    check('argv','Quotes, newlines and Unicode',argv),
    check('failure','Pre-submit rejection and simulated ambiguity',failure),
    check('boundary','Envelope boundary and reference fallback',boundary),
    ...['resume','approval','interrupt','observer'].map(id => ({
      ...check(id,id,async () => ({outcome:'not_tested',evidence:[],detail:'Outside this qualification run'})),required:false,
    })),
  ],
};
