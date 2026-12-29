import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fixtureTurns} from './codex.js';

const line = (at: number, type: string, payload: object) => JSON.stringify({timestamp:new Date(at).toISOString(),type,payload}) + '\n';
const event = (at:number, type:string, payload:object) => line(at,'event_msg',{type,...payload});
const meta = line(0,'session_meta',{id:'thread'});
const start = (id:string, at:number) => event(at,'task_started',{turn_id:id}) +
  line(at,'turn_context',{turn_id:id,model:'gpt-6-luna'});
const msg = (id:string) => '[roundtable 123abc #' + id + ' HUMAN DIRECTIVE from=human to=fxa delivery_to=fxa addressing=direct]\nbody';
const read = (text:string) => fixtureTurns(text,'thread','123abc','fxa');

test('associate only exact native headers with their observed turn, even with another ID in the body', () => {
  const text = meta + start('a',1) + event(2,'user_message',{message:msg('m1') + '\n' + msg('m2')}) +
    event(3,'task_complete',{turn_id:'a'}) + start('b',4) + event(5,'user_message',{message:msg('m2')});
  const [a,b] = read(text + '{"partial":');
  assert.deepEqual([a?.turnId,a?.startedAt,a?.endedAt,a?.model],['a',1,3,'gpt-6-luna']);
  assert.deepEqual([...a!.messages.keys()],['m1']);
  assert.deepEqual([b?.previousTurnId,b?.endedAt,b?.messages.get('m2')],['a',null,msg('m2')]);
  const response = line(2,'response_item',{type:'message',role:'user',content:[{type:'input_text',text:msg('m3')}]});
  assert.equal(read(meta + start('c',1) + response)[0]?.messages.get('m3'),msg('m3'));
  const eventCopy = event(3,'user_message',{message:msg('m3')});
  const mirrored = meta + start('c',1) + response + eventCopy;
  assert.equal(read(mirrored)[0]?.messages.size,1);
  assert.throws(() => read(mirrored + eventCopy), /Duplicate/);
  assert.throws(() => read(mirrored + start('d',4) + response), /Duplicate/);
  assert.deepEqual(read(meta + event(1,'user_message',{message:msg('missing')})),[]);
});

test('reject wrong model, wrong thread or route, duplicate envelopes and missing turn evidence', () => {
  const text = meta + start('a',1) + event(2,'user_message',{message:msg('m1')});
  assert.throws(() => read(text + event(3,'collab_agent_spawn_begin',{})), /subagent/);
  assert.throws(() => read(text + line(3,'response_item',{type:'function_call',name:'spawn_agent'})), /subagent/);
  assert.throws(() => read(text.replace('gpt-6-luna','other')), /model/);
  assert.throws(() => read(text.replace('thread','somebody')), /transcript/);
  assert.throws(() => read(text.replace('delivery_to=fxa','delivery_to=fxb')), /route/);
  assert.throws(() => read(text + event(3,'user_message',{message:msg('m1')})), /Duplicate/);
  assert.throws(() => read(meta + event(1,'task_started',{})), /start/);
  assert.throws(() => read(text + event(3,'task_complete',{turn_id:'other'})), /end/);
});
