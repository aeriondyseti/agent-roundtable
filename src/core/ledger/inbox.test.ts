import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Ledger} from './ledger.js';
import {InboxStore} from './inbox.js';

test('inbox coverage has holes, survives restart, and is isolated by room and binding',t=>{
  const root=mkdtempSync(join(tmpdir(),'vp-inbox-'));let ledger=new Ledger(root);
  t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true,maxRetries:10});});
  const post=(body:string)=>ledger.enqueue({sender:{name:'human',kind:'human',identity:{mode:'human',source:'tui'}},senderScope:'human',body,requestedRecipients:['a'],recipients:[{name:'a',target:{harness:'codex',sessionId:'one'}}],addressing:'direct'});
  const a=post('old'),b=post('new');let store=new InboxStore(ledger);
  const token=store.envelopeToken('codex:one',b.message.id);
  assert.equal(store.uncovered('codex:one',token),1);
  assert.equal(store.uncovered('codex:two',token),null);
  const page=store.review('codex:one',{snapshot:token});
  assert.equal(page.items.length,1);assert.equal(page.items[0]?.kind,'full_message');
  if(page.items[0]?.kind==='full_message')assert.equal(page.items[0].value.message.id,a.message.id);
  assert.equal(page.remaining,0);assert.ok(page.snapshot.length<=40);
  ledger.close();ledger=new Ledger(root);store=new InboxStore(ledger);
  assert.equal(store.uncovered('codex:one',page.snapshot),0);
  post('arrived later');assert.equal(store.uncovered('codex:one',page.snapshot),1);
  const otherRoot=mkdtempSync(join(tmpdir(),'vp-inbox-other-'));const other=new Ledger(otherRoot);
  try{assert.equal(new InboxStore(other).uncovered('codex:one',page.snapshot),null);}finally{other.close();rmSync(otherRoot,{recursive:true,force:true,maxRetries:10});}
});

test('oversized Unicode bodies need every part; continuation is snapshot-bound; baseline is explicit exemption',t=>{
  const root=mkdtempSync(join(tmpdir(),'vp-inbox-'));const ledger=new Ledger(root);
  t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true,maxRetries:10});});
  const body='😀\n"\\'.repeat(12000);
  ledger.enqueue({sender:{name:'human',kind:'human',identity:{mode:'human',source:'tui'}},senderScope:'human',body,requestedRecipients:['a'],recipients:[{name:'a',target:{harness:'codex',sessionId:'one'}}],addressing:'direct'});
  const store=new InboxStore(ledger,8192,512);let page=store.review('codex:one',{limit:1});let reconstructed='';let count=0;
  while(true){
    for(const item of page.items){assert.equal(item.kind,'message_part');if(item.kind==='message_part'){reconstructed+=item.text;assert.equal(item.partIndex,++count);assert.ok(!item.text.includes('\ufffd'));}}
    if(!page.hasMore)break;
    assert.equal(store.uncovered('codex:one',page.snapshot),1);
    assert.throws(()=>store.review('codex:one',{cursor:page.nextCursor!}),/does not match/);
    page=store.review('codex:one',{snapshot:page.snapshot,cursor:page.nextCursor!,limit:1});
  }
  assert.equal(reconstructed,body);assert.equal(store.uncovered('codex:one',page.snapshot),0);
  const baseline=store.review('codex:one',{baseline:{reason:'Deliberate migration of old history'}});
  assert.equal(baseline.items.length,0);assert.equal(baseline.baseline?.exemptedCount,1);
  assert.equal(store.uncovered('codex:one',baseline.snapshot),0);
  assert.throws(()=>store.review('codex:one',{snapshot:baseline.snapshot,baseline:{reason:'x'}}),/cannot be combined/);
});

test('partial coverage keeps original chunk boundaries after restart/config changes',t=>{
 const root=mkdtempSync(join(tmpdir(),'vp-inbox-'));let ledger=new Ledger(root);
 t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true,maxRetries:10});});
 const body='A'.repeat(512)+'B'.repeat(512)+'C'.repeat(8000);
 ledger.enqueue({sender:{name:'human',kind:'human',identity:{mode:'human',source:'tui'}},senderScope:'human',body,requestedRecipients:['a'],recipients:[{name:'a',target:{harness:'codex',sessionId:'one'}}],addressing:'direct'});
 let store=new InboxStore(ledger,8192,512);let page=store.review('codex:one',{limit:1});let text='';
 for(const item of page.items)if(item.kind==='message_part')text+=item.text;
 ledger.close();ledger=new Ledger(root);store=new InboxStore(ledger,8192,1024);
 while(page.hasMore){page=store.review('codex:one',{snapshot:page.snapshot,cursor:page.nextCursor!,limit:1});for(const item of page.items)if(item.kind==='message_part')text+=item.text;}
 assert.equal(text,body);assert.equal(store.uncovered('codex:one',page.snapshot),0);
});

test('unchanged review reuses its token and growing coverage stores deltas rather than copied history',t=>{
 const root=mkdtempSync(join(tmpdir(),'vp-inbox-'));const ledger=new Ledger(root);t.after(()=>{ledger.close();rmSync(root,{recursive:true,force:true,maxRetries:10});});
 const post=(body:string)=>ledger.enqueue({sender:{name:'human',kind:'human',identity:{mode:'human',source:'tui'}},senderScope:'human',body,requestedRecipients:['a'],recipients:[{name:'a',target:{harness:'codex',sessionId:'one'}}],addressing:'direct'});
 post('one');const store=new InboxStore(ledger);const first=store.review('codex:one');
 assert.equal(store.review('codex:one',{snapshot:first.snapshot}).snapshot,first.snapshot);
 const secondMessage=post('two');const second=store.review('codex:one',{snapshot:first.snapshot});
 const raw=ledger.crossing<{parent:string;covered:string[]}>(second.snapshot,'codex:one','snapshot')!;
 assert.equal(raw.parent,first.snapshot);assert.deepEqual(raw.covered,[secondMessage.message.id]);
 assert.equal(new InboxStore(ledger).uncovered('codex:one',second.snapshot),0);
 ledger.discardCrossing(second.snapshot,'codex:one','snapshot');assert.equal(store.uncovered('codex:one',second.snapshot),null);
});

test('017.03: a delivery that carries a partly reviewed message whole completes it, without changing the review', t => {
  const root = mkdtempSync(join(tmpdir(), 'vp-inbox-'));
  const ledger = new Ledger(root);
  t.after(() => { ledger.close(); rmSync(root, { recursive: true, force: true, maxRetries: 10 }); });
  const post = (body: string) => ledger.enqueue({ sender: { name: 'human', kind: 'human', identity: { mode: 'human', source: 'tui' } }, senderScope: 'human', body, requestedRecipients: ['a'], recipients: [{ name: 'a', target: { harness: 'codex', sessionId: 'one' } }], addressing: 'direct' });
  const scope = 'codex:one';
  const long = post('long body. '.repeat(4000)).message.id;
  const store = new InboxStore(ledger, 8192, 512);
  const first = store.review(scope, { limit: 1 });
  assert.equal(first.items[0]?.kind, 'message_part');
  assert.ok(first.hasMore, 'only the first part was returned');
  const reviewed = store.reviewedToken(scope)!;
  assert.ok(store.snapshot(scope, reviewed)!.parts[long], 'the review holds part progress for the long message');
  assert.equal(store.uncovered(scope, reviewed), 1);
  const short = post('short').message.id;
  const other = store.envelopeToken(scope, short);
  assert.ok(store.snapshot(scope, other)!.parts[long], 'a delivery of another message keeps the progress, and the gap');
  assert.equal(store.uncovered(scope, other), 1);
  const whole = store.envelopeToken(scope, [long, short]);
  assert.deepEqual(store.snapshot(scope, whole)!.parts, {}, 'the whole body arrived: no part progress is left for it');
  assert.equal(store.uncovered(scope, whole), 0);
  assert.equal(store.reviewedToken(scope), reviewed, 'issuing a delivery token never moves the review');
  assert.ok(store.snapshot(scope, reviewed)!.parts[long], 'and the review itself is unchanged');
});
