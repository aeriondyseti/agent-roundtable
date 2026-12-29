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
  const envelope = r.turn.messages.get(r.message.id);
  if (!receipt || receipt !== r.receipt || !envelope?.slice(envelope.indexOf('\n')+1).startsWith(text+'\n--\n') ||
      r.delivery.referenced || await b.turn(r.message.id) !== null) throw new Error('Queue receipt or argv mismatch');
  return pass([live('queue argv and matching receipt',receipt,now())]);
}

async function boundary({session,signal,now}) {
  // Above the limit, delivery carries only a preview. The fixture must not reply to an uncovered reference.
  const fx = session.fixtures[1];
  const {items} = await session.client.request('read',{limit:1});
  const sample = {...items[0].message, from:{name:'human',kind:'human',identity:{mode:'human'}}, body:'',
    replyTo:null, crossing:undefined, to:[fx.name], addressing:'direct'};
  const n = fx.limit - buildEnvelope(fx.root,sample,fx.name,fx.limit).text.length;
  if (n < 'SIZE TEST '.length) throw new Error('No room for size probe');
  const evidence = [];
  for (const size of [n,n+1]) {
    const body = 'SIZE TEST '.padEnd(size,'q');
    signal.throwIfAborted();
    const {message} = await session.client.request('send',{caller:{kind:'human'},to:[fx.name],body,clientMessageId:randomUUID()});
    const expected = buildEnvelope(fx.root,message,fx.name,fx.limit);
    if (expected.referenced !== (size > n) || (size === n && expected.text.length !== fx.limit))
      throw new Error('Unexpected envelope boundary');
    for (;;) {
      signal.throwIfAborted();
      const t = await fx.turn(message.id);
      if (t?.endedAt != null) {
        const [d] = (await session.client.request('deliveries',{messageId:message.id})).deliveries;
        const stored = (await session.client.request('read',{messageId:message.id})).items[0]?.message;
        const receipt = await session.receipt(message.id,fx);
        if (!receipt || d?.state !== 'submitted' || d.repliedBy || d.referenced !== expected.referenced ||
            t.messages.get(message.id) !== expected.text || stored?.body !== body || d.attempts.length !== 1)
          throw new Error('Unverified native envelope, reference or storage');
        evidence.push(live(size === n ? 'exact envelope limit' : 'reference one over',fx.limit + ' ' + receipt,now()));
        break;
      }
      await sleep(session.pollMs,undefined,{signal});
    }
  }
  return pass(evidence);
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
  return {...pass([live('single submitted control',observed.receipt,observed.enqueue),
    {kind:'simulated',what:'invalid argv rejected before launch',value:result.error.code,observedAt:now()},
    {kind:'simulated',what:'lost acknowledgement',value:'uncertain, one attempt',observedAt:now()}]),
    detail:'Live control delivery. Invalid argv and lost acknowledgement are simulated.'};
}

export const suite = {
  async launch(ledger,signal,model,harnessVersion) {
    let halted = null;
    const pair = await launchPair({ledger,signal,model,harness:'codex',
      start:args => start({...args,harnessVersion,halt:reason=>{halted=reason;}})});
    for (const fx of pair.fixtures) {
      const turn = fx.turn.bind(fx);
      fx.turn = async id => {
        const found = await turn(id);
        if (found) {
          const {items} = await pair.client.request('read',{messageId:id});
          const expected = buildEnvelope(fx.root,items[0].message,fx.name,fx.limit).text.split('\n')[0];
          if (found.messages.get(id).split('\n')[0] !== expected) throw new Error('Native envelope header mismatch');
        }
        return found;
      };
    }
    return {...pair, ledger, halted:()=>halted};
  },
  checks:[
    check('models','Daemon version and join models',async ({session}) => pass(session.fixtures.map(f =>
      live(f.name + ' created and join model',f.cliVersion + ' ' + f.model + ' / ' + f.turnModel,f.modelAt)))),
    ...sharedChecks('codex'),
    check('argv','Quotes, newlines and Unicode',argv),
    check('failure','Pre-submit rejection and simulated ambiguity',failure),
    check('boundary','Envelope boundary and reference fallback',boundary),
    ...['resume','approval','interrupt','observer'].map(id => ({
      ...check(id,id,async () => ({outcome:'not_tested',evidence:[],detail:'Outside this qualification run'})),required:false,
    })),
  ].map(c => ({...c, async run(ctx) {
    if (ctx.session.halted()) return {outcome:'not_tested',evidence:[],detail:'Stopped: ' + ctx.session.halted()};
    return c.run(ctx);
  }})),
};
