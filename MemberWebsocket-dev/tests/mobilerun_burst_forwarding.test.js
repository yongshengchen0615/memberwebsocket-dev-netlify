'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const dir=path.resolve(__dirname,'../supabase/functions/mobilerun-booking-relay');
const source=readFileSync(path.join(dir,'index.ts'),'utf8');
const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
const room='合成房甲';
const payload={bookingDate:'2099-01-01',startTime:'10:00',partySize:1,
  participants:[{position:1,gender:'female',technicianName:'10',items:[{serviceTitle:'合成項目',quantity:1}]}],
  contact:{name:'合成甲',phone:'0000000000'},frontdeskContact:true};
const ref=id=>'TEST-'+id.replaceAll('-','').slice(0,16).toUpperCase();

// Run the deployed Edge entry point, provider adapter and queue. The mock
// ledger and HTTP endpoint are separate so a committed write can lose its ACK.
async function fixture(routes=[room]){
 const {relayTick}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/relay-device.mjs');
 const {MOBILERUN_TEST_DEVICE_ID:deviceId}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const scope=crypto.randomUUID(),calls=[],posts=[],ledger=[],logs=[];
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
  MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_OWNER_ID:'synthetic-owner',MOBILERUN_RELAY_WORKER_SECRET:'synthetic',MOBILERUN_API_KEY:'mock'};
 const fault={},state={phase:'owned',enabled:true,externalReadyOwner:false};
 let elapsed=0;
 const now=()=>elapsed;
 let lease,handler;
 const add=(destination,eventKind='created')=>ledger.push({id:crypto.randomUUID(),bookingId:crypto.randomUUID(),
  destination,eventKind,state:'queued',replyReference:crypto.randomUUID()});
 for(const r of routes)add(r);
 const active=()=>ledger.find(j=>['running','submitting'].includes(j.state));
 const db={rpc:async(name,args)=>{
  const key=args.p_action??name;
  calls.push(key);
  if(name==='mobilerun_relay_next_work')return {data:{tenantId:scope}};
  assert.equal(args.p_tenant,scope);
  if(name==='mobilerun_relay_acquire_work'){
   assert.equal(lease,undefined);
   lease=crypto.randomUUID();return {data:{lease}};
  }
  assert.equal(args.p_lease,lease);
  const job=active();
  if(fault[key]){
   const error=fault[key].shift();
   if(error==='throw')throw TypeError('fetch failed');
   if(error==='unexpected-type')throw TypeError('invalid field');
   if(error==='unexpected')throw Error('denied by policy');
   if(typeof error==='number')return {error:{message:'synthetic'},status:error};
   if(error==='fail')return {error:{message:'temporary failure'},status:503};
   if(error==='revoke')return {data:false};
  }
  if(key==='snapshot')return {data:job&&fault.staleLease?null:{...state,queued:ledger.filter(j=>j.state==='queued').length,
    active:job&&{...job,expired:fault.expired===true}}};
  if(key==='reconcile_start'){
   assert.equal(state.phase,'starting');
   state.phase='owned';return {data:'owned'};
  }
  if(key==='claim'||key==='mobilerun_relay_claim_warm'){
   assert.equal(job,undefined);
   const next=ledger.find(j=>j.state==='queued');
   const prior=ledger.find(j=>j.state==='sent'&&j.id===args.p_finished);
   next.state='submitting';
   const continuation=!!prior&&prior.destination===next.destination;
   return {data:{...next,continueCurrentRoom:fault.hint??continuation}};
  }
  if(key==='mobilerun_relay_claimed_payload'){
   assert.equal(job.id,args.p_job);
   return {data:{...payload,replyReference:job.replyReference}};
  }
  if(key==='mobilerun_relay_authorize_dispatch'){
   elapsed+=fault.authDelay??0;
   assert.deepEqual([args.p_chat,args.p_job,args.p_has_contact],[job.destination,job.id,true]);return {data:true};
  }
  if(key==='defer_unposted'){
   assert.equal(job.id,args.p_job);assert.equal(job.destination,args.p_value);
   assert.ok(!posts.some(p=>p.job===job.id),'a POST may not be retried');
   if(job.deferred||job.state!=='submitting'||job.taskId)return {data:false};
   job.deferred=true;job.state='queued';return {data:true};
  }
  if(key==='record_task'){
   assert.equal(args.p_job,job.id);assert.equal(job.state,'submitting');
   assert.equal(args.p_value,posts.at(-1).id);
   job.taskId=fault.conflicting?'other-task':args.p_value;job.state='running';
   if(fault.lostAck)throw Error('response lost after commit');
   return {data:true};
  }
  if(key==='mobilerun_relay_record_outcome'||key==='mobilerun_relay_quarantine_terminal'){
   assert.equal(job.id,args.p_job);
   job.state=args.p_status??'review';return {data:true};
  }
  if(key==='mobilerun_relay_stop_after_receipt'){
   assert.equal(ledger.some(j=>['running','submitting','queued'].includes(j.state)),false);
   if(ledger.some(j=>j.state==='review'&&!j.taskId))return {data:false};
   state.phase='stopping';return {data:true};
  }
  if(key==='mark_idle')return {data:true};
  if(key==='release'){lease=undefined;return {data:true};}
  assert.fail('unexpected SQL action '+key);
 }};
 async function provider(url,options){
  if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
  if(url.endsWith('/stop')){assert.equal(state.phase,'stopping');return Response.json({});}
  const job=active();
  if(url.endsWith('/tasks')){
   assert.equal(options.method,'POST');assert.equal(job.state,'submitting');
   const body=JSON.parse(options.body);
   assert.equal(body.deviceId,deviceId);
   const id=crypto.randomUUID();
   posts.push({id,body,job:job.id,signal:options.signal});
   if(fault.post)throw Error(typeof fault.post==='string'?fault.post:'ambiguous provider response');
   return Response.json({id:fault.invalidId??id});
  }
  assert.ok(url.endsWith('/tasks/'+job.taskId));assert.equal(options.method,'GET');
  if(fault.inspect){fault.inspect=false;throw Error('lost task read');}
  return Response.json({task:{id:job.taskId,deviceId,terminal:true,status:'completed',
    output:{outcome:'sent_observed',chat:job.destination,reference:ref(job.id)},...fault.task}});
 }
 vm.runInNewContext(script,{MOBILERUN_TEST_DEVICE_ID:deviceId,Response,crypto,TextEncoder,performance:{now},
  console:{info:x=>logs.push(x),warn:(...x)=>logs.push(x.join(' '))},
  Deno:{env:{get:key=>env[key]},serve:f=>handler=f},createClient:()=>db,
  mobilerunPhone:opts=>mobilerunPhone({...opts,fetchImpl:provider}),relayTick:opts=>relayTick({...opts,now})});
 const tick=async()=>{
  const response=await handler(new Request('https://fixture.invalid',{method:'POST',headers:{'x-relay-worker':'synthetic'}}));
  assert.equal(lease,undefined,'each tick releases its lease');
  return response.status;
 };
 return {fault,tick,ledger,posts,state,calls,logs,add};
}

for(const loss of ['before commit','after commit','conflicting running task','repeated failure']){
 test('AC-895-R5-01 accepted provider task survives binding loss: '+loss,async()=>{
  const f=await fixture();
  if(loss==='before commit')f.fault.record_task=['fail'];
  if(loss==='repeated failure')f.fault.record_task=['fail','fail'];
  if(loss==='after commit'||loss==='conflicting running task')f.fault.lostAck=true;
  if(loss==='conflicting running task')f.fault.conflicting=true;
  assert.equal(await f.tick(),loss==='repeated failure'?503:204);
  assert.equal(f.posts.length,1);
  assert.equal(f.calls.filter(k=>k==='record_task').length,['before commit','repeated failure'].includes(loss)?2:1);
  assert.ok(!f.calls.includes('mobilerun_relay_record_outcome'),'unacknowledged binding must not overwrite a running job');
  if(loss==='repeated failure'){
    assert.equal(f.ledger[0].state,'submitting');await f.tick();assert.equal(f.posts.length,1);return;
  }
  assert.equal(f.ledger[0].state,'running');
  if(f.fault.conflicting){assert.equal(f.ledger[0].taskId,'other-task');return;}
  assert.equal(f.ledger[0].taskId,f.posts[0].id);
  assert.equal(await f.tick(),204);
  assert.equal(f.ledger[0].state,'sent');
  assert.equal(f.posts.length,1);
 });
}

for(const key of ['mobilerun_relay_claimed_payload','mobilerun_relay_authorize_dispatch']){
 test('AC-895-R5-02 a failed pre-submit read may recover once: '+key,async()=>{
  const f=await fixture();
  f.fault[key]=['throw'];
  assert.equal(await f.tick(),204);assert.equal(f.calls.filter(k=>k===key).length,2);
  assert.equal(f.posts.length,1);assert.equal(f.ledger[0].state,'running');
  const revoked=await fixture();
  revoked.fault.mobilerun_relay_authorize_dispatch=['fail','revoke'];
  await revoked.tick();
  assert.equal(revoked.posts.length,0);assert.equal(revoked.ledger[0].state,'cancelled');
  const persistent=await fixture();
  persistent.fault[key]=['throw','throw','throw'];
  await persistent.tick();
  assert.equal(persistent.calls.filter(k=>k===key).length,2);assert.equal(persistent.posts.length,0);
 });
}
test('AC-895-R5-03 never resubmit after uncertain write, late read, or lost task receipt',async()=>{
 const f=await fixture([room,room]);
 f.fault.post=true;await f.tick();
 assert.equal(f.ledger[0].state,'review');
 f.fault.post=false;await f.tick();
 f.fault.inspect=true;assert.equal(await f.tick(),503);
 assert.equal(f.ledger[1].state,'running');
 await f.tick();assert.equal(f.ledger[1].state,'sent');
 assert.deepEqual(f.posts.map(p=>p.job),f.ledger.map(j=>j.id));
 assert.equal(f.posts.length,2);
});
test('AC-895-R5-04 same-room hints never cross a room, failed receipt, reconnect, revoked grant or merchant',async()=>{
 const f=await fixture([room,room,room,room,room,'合成房乙','合成房乙']);
 for(let i=0;i<8;i++)assert.equal(await f.tick(),204);
 assert.deepEqual(f.ledger.map(j=>j.state),Array(7).fill('sent'));
 assert.equal(f.state.phase,'stopping');
 assert.deepEqual(f.posts.map(p=>p.job),f.ledger.map(j=>j.id));
 const isWarm=p=>p.body.task.includes('without searching again');
 assert.deepEqual(f.posts.map(isWarm),[false,true,true,true,true,false,true]);
 for(const [i,p] of f.posts.entries()){
  assert.ok(p.body.task.includes(ref(f.ledger[i].id)));
  assert.match(p.body.task,/new outgoing bubble/);
  assert.match(p.body.task,/Never send twice/);
  if(isWarm(p))assert.match(p.body.task,/reconnect.*search/i);
  assert.equal(p.body.executionTimeout,115);assert.equal(p.body.maxSteps,18);
 }
 assert.equal(f.calls.filter(k=>k==='mobilerun_relay_authorize_dispatch').length,7);
 assert.ok(!f.calls.includes('defer_unposted'));
 assert.equal(f.logs.filter(x=>x.includes('"verifyCurrentRoom":true')).length,5);
 assert.doesNotMatch(f.logs.join('\n'),/TEST-|合成|0000000000/);
 for(const reason of ['changed','denied','reconnect','legacy','delayed','uncertain','contradiction','revoked']){
  const b=await fixture([room,reason==='changed'?'合成房乙':room]);
  b.fault.hint=true;await b.tick();
  if(reason==='denied')b.fault.hint=false;
  if(reason==='legacy')b.state.externalReadyOwner=true;
  if(reason==='delayed')b.fault.expired=true;
  if(reason==='reconnect')b.fault.inspect=true;
  if(reason==='uncertain')b.fault.task={status:'failed'};
  if(reason==='contradiction')b.fault.task={succeeded:false};
  if(reason==='revoked')b.fault.mobilerun_relay_authorize_dispatch=['revoke'];
  if(reason==='reconnect'){assert.equal(await b.tick(),503);b.fault.hint=false;}
  await b.tick();
  if(reason==='uncertain'||reason==='contradiction'){
   assert.equal(b.ledger[0].state,'review');
   await b.tick();
  }
  if(reason==='revoked'){assert.equal(b.posts.length,1);assert.equal(b.ledger[1].state,'cancelled');continue;}
  assert.equal(b.posts.length,2);assert.equal(b.posts.some(isWarm),false,reason);
 }
});
test('AC-895-R5-07 restart rechecks readiness, stale claims expire to review and a cancellation gets its own receipt',async()=>{
 const f=await fixture([room,room]);
 f.state.phase='starting';f.fault.staleLease=true;f.fault.record_task=['fail'];
 assert.equal(await f.tick(),503);
 assert.equal(f.calls.filter(k=>k==='record_task').length,1);
 assert.equal(f.calls.filter(k=>k==='reconcile_start').length,1);
 assert.equal(f.ledger[0].state,'submitting');
 f.fault.staleLease=false;f.fault.expired=true;
 await f.tick();assert.equal(f.ledger[0].state,'review');
 f.fault.expired=false;
 f.add(room,'cancelled');
 f.ledger[2].bookingId=f.ledger[1].bookingId;
 f.ledger[2].replyReference=f.ledger[1].replyReference;
 for(let i=0;i<3;i++)assert.equal(await f.tick(),204);
 assert.equal(f.state.phase,'owned','unbound POST still prevents this cycle from stopping');
 assert.deepEqual(f.ledger.map(j=>j.state),['review','sent','sent']);
 assert.equal(f.posts.length,3);
 assert.match(f.posts[2].body.task,/without searching again/);
 assert.match(f.posts[2].body.task,/-----取消預約-----/);
 assert.ok(f.posts[2].body.task.includes(ref(f.ledger[2].id)));
 assert.ok(!f.posts[2].body.task.includes(ref(f.ledger[1].id)));
 assert.equal(f.calls.filter(k=>k==='mobilerun_relay_stop_after_receipt').length,1);
});
test('AC-895-R5-08 malformed provider IDs are unknown, not bindings',async()=>{
 for(const invalidId of [5,['valid-looking'],{},'']){
  const f=await fixture();
  f.fault.invalidId=invalidId;
  assert.equal(await f.tick(),204);
  assert.equal(f.ledger[0].state,'review');assert.equal(f.posts.length,1);
  assert.ok(!f.calls.includes('record_task'));
 }
});
test('AC-895-R5-09 dynamic POST deadline leaves a binding margin after delayed authorization',async t=>{
 const deadlines=new WeakMap();
 t.mock.method(AbortSignal,'timeout',ms=>{
  const signal=new AbortController().signal;
  deadlines.set(signal,ms);return signal;
 });
 for(const warm of [false,true])for(const [delay,budget] of [[24999,15000],[25000,15000],[26000,14000],[35000,5000],[35001,0],[44000,0],[45237,0]]){

  const f=await fixture([room,room]);
  if(warm)assert.equal(await f.tick(),204);
  f.fault.authDelay=delay;
  if(warm)f.fault.mobilerun_relay_authorize_dispatch=['throw'];
  const allowed=budget>0;
  assert.equal(await f.tick(),delay<45000?204:503);
  assert.equal(f.calls.filter(k=>k==='mobilerun_relay_authorize_dispatch').length,warm?3:1);
  assert.equal(f.posts.length,Number(warm)+Number(allowed));
  if(allowed)assert.equal(deadlines.get(f.posts.at(-1).signal),budget);
  const canDefer=!allowed&&delay<45000;
  assert.equal(f.ledger[Number(warm)].state,allowed?'running':canDefer?'queued':'submitting');
  assert.equal(f.calls.filter(k=>k==='defer_unposted').length,Number(canDefer));
  assert.equal(f.calls.filter(k=>k==='mobilerun_relay_record_outcome').length,Number(warm));
  if(canDefer){
   f.fault.authDelay=0;
   for(let i=0;i<(warm?2:3);i++)assert.equal(await f.tick(),204);
   assert.equal(f.state.phase,'stopping');
   assert.deepEqual(f.posts.map(p=>p.job),f.ledger.map(j=>j.id));
  }
 }
});
test('AC-895-R5-10 only network failures can retry a read, never denials or application errors',async()=>{
 for(const op of ['mobilerun_relay_authorize_dispatch','mobilerun_relay_claimed_payload']){
  for(const cause of [0,502,503,504,400,401,403,409,429,500,'unexpected','unexpected-type']){
   const f=await fixture();
   f.fault[op]=[cause];
   await f.tick();
   const retry=[0,502,503,504].includes(cause);
   assert.equal(f.calls.filter(k=>k===op).length,retry?2:1,op+' '+cause);
   assert.equal(f.posts.length,retry?1:0);
  }
 }
 const f=await fixture();
 f.fault.mobilerun_relay_claimed_payload=[503];f.fault.mobilerun_relay_authorize_dispatch=[503];
 await f.tick();
 assert.equal(f.posts.length,0);
 assert.equal(f.calls.filter(k=>k==='mobilerun_relay_authorize_dispatch').length,1);
});
test('AC-895-R5-11 structured success with a conflicting owner or source and bare text never confirm',async()=>{
 for(const fields of [{source:'dashboard'},{ownerId:'unrelated'},{output:null}]){
  const f=await fixture();
  await f.tick();
  f.fault.task={source:'api',ownerId:'synthetic-owner',succeeded:true,
   message:'outcome: sent_observed\nreference: '+ref(f.ledger[0].id)+'\nchat: '+room,...fields};
  await f.tick();
  assert.equal(f.ledger[0].state,'review');
  assert.equal(f.posts.length,1);
 }
});

test('AC-895-R5-13 deferral requires the internal pre-POST cutoff and a live first claim',async()=>{
 const f=await fixture();
 f.fault.authDelay=36000;
 assert.equal(await f.tick(),204);
 assert.equal(f.ledger[0].state,'queued');assert.equal(f.posts.length,0);
 assert.equal(await f.tick(),503);
 assert.equal(f.ledger[0].state,'submitting');assert.equal(f.posts.length,0);
 f.fault.expired=true;await f.tick();
 assert.equal(f.ledger[0].state,'review');assert.equal(f.posts.length,0);
 const u=await fixture();
 u.fault.post='RELAY_DISPATCH_WINDOW_CLOSED';
 await u.tick();
 assert.equal(u.ledger[0].state,'review');
 assert.equal(u.posts.length,1);
 assert.ok(!u.calls.includes('defer_unposted'));
});
