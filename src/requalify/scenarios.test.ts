import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sharedChecks } from './scenarios.js';
import { judge } from './runner.js';

type Pair = Parameters<ReturnType<typeof sharedChecks>[number]['run']>[0]['session'];
type Fault = 'none' | 'late' | 'combined' | 'wrong target' | 'bad identity' | 'unknown' | 'missing receipt' | 'uncertain' | 'late reply' | 'gap' | 'stale' | 'simulated' | 'preexisting' | 'misdirected' | 'early' | 'wrong receipt' | 'broadcast' | 'failed ack' | 'later loss';
const iso = (ms: number) => new Date(ms).toISOString();

function script(harness: 'codex' | 'claude', fault: Fault) {
  const interrupt = new AbortController();
  const sessions = ['a','b'];
  const sent: string[] = [];
  let stopped = false; let early = true;
  const source = {codex:'codex-mcp-meta', claude:'claude-mcp-registry'}[harness];
  const fixture = (name: string) => ({
    name, kind:fault === 'simulated' ? 'simulated' : 'live', sessionId:name + '-id', model:'mock', harness,
    status: async () => {
      if (fault === 'unknown') interrupt.abort();
      return {state: fault === 'unknown' ? 'unknown' : 'idle', observedAt:fault === 'stale' ? -1 : 0};
    },
    stop: async () => { assert.equal(name, 'b'); stopped = true; },
    turn: async (id:string) => {
      if (id.startsWith('wake') && !id.endsWith(name)) return null;
      if (id === 'busy 1' && !sent.includes('busy 2')) return {turnId:id, startedAt:2, endedAt:null};
      if (id === 'busy 2') return {turnId:fault === 'combined' ? 'busy 1' : id, previousTurnId:fault === 'gap' ? 'extra' : 'busy 1', startedAt:10, endedAt:20};
      return {turnId:id, startedAt:2, endedAt:9};
    },
  });
  const from = (name:string) => ({name, identity:{mode:fault === 'bad identity' ? 'declared' : 'verified', source}});
  const request = async (method:string, p:{messageId:string; body:string; to:string[] | null}) => {
    const id = p.messageId;
    const to = id === 'ping' || id === 'wake b' ? 'b' : 'a';
    switch (method) {
      case 'send': {
        const label = p.body.startsWith('wake') ? 'wake ' + p.to![0] : p.body.split(':')[0]!;
        sent.push(label);
        return {message:{id:label, seq:1, createdAt:iso(fault === 'preexisting' ? 3 : 0), from:{name:'human'}, to:p.to ?? sessions, addressing:p.to ? 'direct' : 'broadcast'}};
      }
      case 'read': {
        if (!id) return {items:[{message:{id:'ping', createdAt:iso(1), from:from('a'), body:'ping', to:['b'], addressing:fault === 'broadcast' ? 'broadcast' : 'direct'}}]};
        const replyTo = id.slice(1);
        const second = replyTo === 'busy 2';
        return {items:[{message:{id, from:from(replyTo === 'ping' || replyTo === 'wake b' ? 'b' : 'a'),
          replyTo, to:[replyTo === 'ping' && fault !== 'misdirected' ? 'a' : 'human'], addressing:'direct', seq:second ? 4 : 3, createdAt:iso(second || fault === 'late reply' ? 15 : 6)}}]};
      }
      case 'deliveries': {
        const target = (name:string) => ({recipient:name, target:{harness, sessionId:fault === 'wrong target' ? 'other' : name + '-id'}});
        if (id === '!ping' && fault === 'failed ack') return {deliveries:[{...target('a'),state:'failed'}]};
        if (stopped && id === 'offline target') return {deliveries:[{...target('b'), state:fault === 'uncertain' || (fault === 'later loss' && sent.includes('healthy target')) ? 'uncertain' : 'queued',
          waiting:harness === 'codex' ? 'rebind_needed' : 'offline'}]};
        if (fault === 'early' && early) {
          early = false;
          return {deliveries:[{...target(to),state:'replied',repliedBy:'!' + id,attempts:[{outcome:'in_flight'}]}]};
        }
        const finishedAt = iso(id === 'busy 2' ? fault === 'late' ? 11 : 5 : 1);
        const row = {...target(to), state:id === '!ping' || id.startsWith('RELAY') ? 'submitted' : 'replied', repliedBy:'!' + id, attempts:[{outcome:'submitted',finishedAt,
          evidence:fault === 'missing receipt' ? null : harness === 'claude' && fault !== 'wrong receipt'
            ? {kind:'claude-pipe-write', pid:45} : {kind:'codex-queue', nativeId:'q'}}]};
        return {deliveries:[row]};
      }
      default: throw new Error('unexpected request ' + method);
    }
  };
  const session = {client:{request}, fixtures:sessions.map(fixture), pollMs:1, now:() => 0} as unknown as Pair;
  return {sent, run: async (id:string) => {
    const check = sharedChecks(harness).find((c) => c.id === id)!;
    return judge(await check.run({session, signal:interrupt.signal, now:() => 16}));
  }};
}

test('each harness works alone with a verified pair, distinct turns and a held unavailable delivery', async () => {
  for (const harness of ['claude','codex'] as const) {
    const {run} = script(harness,'none');
    const checks = sharedChecks(harness);
    assert.deepEqual(checks.filter((c) => c.removesFixture).map((c) => c.id), ['unavailable']);
    for (const check of checks) {
      const result = await run(check.id);
      assert.equal(result.outcome, 'pass', check.id);
      if (check.id === 'busy') assert.deepEqual(result.evidence.map((e) => e.observedAt), [1,2,6,9,5,10,15]);
    }
  }
});

test('missing idle, ambiguous identity, misrouting, false busy evidence and uncertain delivery never pass', async () => {
  const unknown = script('codex','unknown');
  await assert.rejects(unknown.run('wake'), /abort/i);
  assert.deepEqual(unknown.sent, []);
  assert.equal((await script('codex','simulated').run('wake')).outcome, 'fail');
  await assert.rejects(script('codex','stale').run('wake'), /Stale/);
  await assert.rejects(script('codex','late reply').run('busy'), /outside/);
  for (const fault of ['combined','late','gap'] as const) await assert.rejects(script('codex',fault).run('busy'), /distinct/);
  await assert.rejects(script('claude','wrong target').run('wake'), /recipient/);
  await assert.rejects(script('claude','bad identity').run('relay'), /verified/);
  await assert.rejects(script('codex','missing receipt').run('wake'), /submission/);
  assert.equal((await script('codex','early').run('wake')).outcome,'pass');
  await assert.rejects(script('claude','wrong receipt').run('wake'), /native receipt/);
  await assert.rejects(script('codex','preexisting').run('wake'), /predates/);
  await assert.rejects(script('codex','misdirected').run('relay'), /addressed/);
  await assert.rejects(script('codex','broadcast').run('relay'), /direct relay/);
  await assert.rejects(script('codex','failed ack').run('relay'), /acknowledgement/);
  await assert.rejects(script('codex','later loss').run('unavailable'), /queued/);
  await assert.rejects(script('codex','uncertain').run('unavailable'), /queued/);
});
