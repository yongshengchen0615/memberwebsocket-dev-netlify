const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const script=require('node:module').stripTypeScriptTypes(fs.readFileSync(path.join(__dirname,
 '../supabase/functions/line-booking-forwarder/index.ts'),'utf8').replace(/^import .*$/gm,''));
const deviceId='10000000-0000-4000-8000-000000000111',ownerId='synthetic-owner';
const env={SUPABASE_URL:'https://dbuquirnaskrwcamdxki.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',
 LINE_FORWARD_ENABLED:'true',LINE_FORWARD_DEVICE_ID:deviceId,LINE_FORWARD_OWNER_ID:ownerId,
 LINE_FORWARD_WORKER_SECRET:'w'.repeat(40),LINE_FORWARD_WEBHOOK_SECRET:'h'.repeat(40),LINE_FORWARD_PROVIDER_KEY:'fixture-provider'};
const destination='合成乙',reference='LINE-0123456789AB4DEF';
const id='01234567-89ab-4def-8123-123456789abd';
const job={id,eventKind:'created',destination};
const payload={bookingDate:'2099-01-01',startTime:'09:30',partySize:1,contact:{name:'合成',phone:'0000000000'},
 frontdeskContact:true,replyReference:id,adminNote:'PRIVATE_NOTE',
 participants:[{position:1,gender:'female',technicianName:'合成',items:[{serviceTitle:'合成服務',quantity:1}]}]};

async function harness({overrides={},granted=true,active=false,kind='created',receipt={},lost=false}={}){
 const {productionForwarding}=await import('../supabase/functions/_shared/production-forwarding.mjs');
 const {relayTick}=await import('../supabase/functions/line-booking-forwarder/queue.mjs');
 const {mobilerunPhone}=await import('../supabase/functions/line-booking-forwarder/device.mjs');
 const {handleRelayWebhook}=await import('../supabase/functions/mobilerun-booking-relay/webhook.mjs');
 let serve;
 const calls=[],posts=[],logs=[],config={...env,...overrides};
 const fetchImpl=async(url,init)=>{
  const host='https://api.mobilerun.ai/v1';
  if(url===host+'/devices/'+config.LINE_FORWARD_DEVICE_ID&&init.method==='GET')return Response.json({id:config.LINE_FORWARD_DEVICE_ID,platform:'android',state:'ready',activeTaskId:null});
  if(url===host+'/tasks'&&init.method==='POST'){
   posts.push(JSON.parse(init.body));
   if(lost)throw Error('lost response');
   return Response.json({id:'mock-1'});
  }
  if(url===host+'/tasks/mock-1'&&init.method==='GET')return Response.json({task:{id:'mock-1',deviceId:config.LINE_FORWARD_DEVICE_ID,ownerId,source:'api',
   status:'completed',terminal:true,creditsUsed:0.25,output:{outcome:'sent_observed',chat:destination,reference},...receipt}});
  throw Error('unexpected request');
 };
 const db={rpc:async(name,args={})=>{
  const key=args.p_action||name.replace(/^mobilerun_relay_/,'');
  calls.push([key,args.p_status,args.p_reason]);
  const handlers={next_work:{tenantId:'synthetic'},acquire_work:{lease:'lease'},
   snapshot:{phase:'owned',enabled:true,queued:active?0:1,active:active?{...job,taskId:'mock-1',state:'running'}:null},
   claim:{...job,eventKind:kind},claimed_payload:payload,authorize_dispatch:granted,record_task:true,
   record_outcome:true,quarantine_terminal:true,stop_after_receipt:false,release:true};
  assert.ok(Object.hasOwn(handlers,key),key);
  return {data:handlers[key]};
 }};
 vm.runInNewContext(script,{Response,TextEncoder,crypto,performance,console:{info:v=>logs.push(v),warn:()=>{},error:()=>{}},
  Deno:{env:{get:k=>config[k]},serve:f=>serve=f},createClient:()=>db,relayTick,productionForwarding,handleRelayWebhook,
  mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl})});
 const run=(headers={'x-relay-worker':env.LINE_FORWARD_WORKER_SECRET})=>serve(new Request('https://fixture.invalid',
   {method:'POST',headers,body:JSON.stringify({tenantId:'untrusted',mode:'confirm',deviceId:'untrusted'})}));
 return {calls,posts,logs,run};
}
test('T528 only the configured production phone accepts authenticated work',async()=>{
 for(const overrides of [{LINE_FORWARD_ENABLED:'false'},{SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co'},
   {LINE_FORWARD_DEVICE_ID:'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2'},{LINE_FORWARD_DEVICE_ID:'5866182a-5645-41e3-b7c8-2f00391cfc25'},
   {LINE_FORWARD_WEBHOOK_SECRET:env.LINE_FORWARD_WORKER_SECRET},{LINE_FORWARD_OWNER_ID:''},{LINE_FORWARD_PROVIDER_KEY:''}]){
   const h=await harness({overrides});
   assert.equal((await h.run()).status,404);assert.equal(h.calls.length+h.posts.length,0);
 }
 const h=await harness();
 assert.equal((await h.run({'x-relay-worker':'wrong'})).status,401);
 assert.equal((await h.run({'x-relay-native-proof':'wrong'})).status,404);
 assert.equal((await h.run({})).status,400);assert.equal(h.calls.length+h.posts.length,0);
});
for(const kind of ['created','cancelled'])test('T528 one authorized provider task, no reader or confirmation: '+kind,async()=>{
 const h=await harness({kind});
 assert.equal((await h.run()).status,204);
 assert.deepEqual(h.calls.map(c=>c[0]),['next_work','acquire_work','snapshot','claim','claimed_payload','authorize_dispatch','record_task','release']);
 assert.equal(h.posts.length,1);
 const [{task,deviceId:actual,recordingEnabled}]=h.posts;
 assert.equal(actual,deviceId);assert.equal(recordingEnabled,false);
 assert.ok(task.includes(destination)&&task.includes(reference));
 assert.equal(task.includes('預約識別碼：0123456789'),kind==='created');
 assert.equal(task.includes('-----取消預約-----'),kind==='cancelled');
 assert.doesNotMatch(task,/PRIVATE_NOTE|untrusted/);
 assert.doesNotMatch(h.logs.join(''),/合成|0000000000|mock-1/);
});
test('T528 revocation before POST cancels, a lost POST goes to review without retry',async()=>{
 for(const granted of [false,true]){
  const h=await harness({granted,lost:true});
  assert.equal((await h.run()).status,204);
  assert.equal(h.posts.length,Number(granted));
  assert.deepEqual(h.calls.at(-2),['record_outcome',granted?'review':'cancelled',granted?'uncertain':'route_revoked']);
  assert.equal(h.calls.at(-1)[0],'release');
 }
});
test('T528 credits are measured separately and a conflicting owner cannot confirm delivery',async()=>{
 for(const receipt of [{},{ownerId:'different'},{source:'manual'},{output:{outcome:'sent_observed',reference,chat:'另一房'}}]){
  const h=await harness({active:true,receipt});
  assert.equal((await h.run()).status,204);assert.equal(h.posts.length,0);
  assert.ok(h.calls.some(c=>Object.keys(receipt).length?c[0]==='quarantine_terminal':c[0]==='record_outcome'&&c[1]==='sent'));
  const metrics=h.logs.map(line=>JSON.parse(line)).find(x=>x.event==='mobilerun_relay_provider_task_metrics');
  assert.equal(metrics.taskCredits,0.25);
  assert.doesNotMatch(h.logs.join(''),/合成|0000000000|mock-1/);
 }
});

test('T528 production handover is opt-in, Phone 1 only, with no fallback',async()=>{
 const {MOBILERUN_TEST_DEVICE_ID:phone1}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const transfer={LINE_FORWARD_DEVICE_HANDOVER:'phone-1',LINE_FORWARD_DEVICE_ID:phone1};
 for(const kind of ['created','cancelled']){
  const h=await harness({kind,overrides:transfer});
  assert.equal((await h.run()).status,204);
  assert.deepEqual(h.posts.map(post=>post.deviceId),[phone1]);
  assert.equal(h.calls.at(-1)[0],'release');
 }
 for(const patch of [
   {SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co'},
   {LINE_FORWARD_ENABLED:'false'}, {LINE_FORWARD_DEVICE_HANDOVER:undefined},
   {LINE_FORWARD_DEVICE_HANDOVER:'phone-2'}, {LINE_FORWARD_DEVICE_HANDOVER:''},
   {LINE_FORWARD_DEVICE_ID:'5866182a-5645-41e3-b7c8-2f00391cfc25'},
   {LINE_FORWARD_DEVICE_ID:deviceId}, {LINE_FORWARD_DEVICE_ID:undefined},
   {LINE_FORWARD_DEVICE_ID:deviceId,LINE_FORWARD_DEVICE_HANDOVER:'typo'},
   {LINE_FORWARD_WORKER_SECRET:''},{LINE_FORWARD_OWNER_ID:''},
   {LINE_FORWARD_WEBHOOK_SECRET:env.LINE_FORWARD_WORKER_SECRET},
 ]){
  const h=await harness({overrides:{...transfer,...patch}});
  assert.equal((await h.run()).status,404);
  assert.equal(h.calls.length+h.posts.length,0);
 }
 const h=await harness({overrides:transfer,granted:false});
 assert.equal((await h.run()).status,204);
 assert.equal(h.posts.length,0);
 assert.deepEqual(h.calls.at(-2),['record_outcome','cancelled','route_revoked']);
});

test('T528 transferred phone checks its own binding again at the provider boundary',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/line-booking-forwarder/device.mjs');
 const {MOBILERUN_TEST_DEVICE_ID:phone1}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const opts={sourceOwnerId:ownerId,key:env.LINE_FORWARD_PROVIDER_KEY,authorizeDestination:async()=>true};
 assert.throws(()=>mobilerunPhone({...opts,deviceId:phone1}));
 assert.throws(()=>mobilerunPhone({...opts,deviceId,handover:'phone-1'}));
 assert.throws(()=>mobilerunPhone({...opts,deviceId:phone1,handover:'phone-2'}));
 const overrides={LINE_FORWARD_DEVICE_HANDOVER:'phone-1',LINE_FORWARD_DEVICE_ID:phone1};
 const ok=await harness({overrides,active:true});
 assert.equal((await ok.run()).status,204);
 assert.ok(ok.calls.some(c=>c[0]==='record_outcome'&&c[1]==='sent'));
 const h=await harness({overrides,active:true,receipt:{deviceId}});
 // A mismatched hardware receipt stops the worker and releases its lease.
 assert.equal((await h.run()).status,503);
 assert.equal(h.calls.at(-1)[0],'release');
 assert.equal(h.posts.length,0);
 assert.ok(!h.calls.some(c=>c[0]==='record_outcome'&&c[1]==='sent'));
});
