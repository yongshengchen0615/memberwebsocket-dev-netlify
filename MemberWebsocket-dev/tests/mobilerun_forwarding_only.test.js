const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'../supabase/functions/mobilerun-booking-relay');
const source=fs.readFileSync(path.join(root,'index.ts'),'utf8');
const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
const device='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
function worker(work){
  let serve;
  const calls=[],phones=[],ticks=[],flags=[];
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',
    MOBILERUN_RELAY_WORKER_SECRET:'worker',MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_API_KEY:'fixture',
    MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:'true',
    MOBILERUN_OA_TRIAL_ENABLED:'true',MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:'true'};
  const db={rpc:async(name,args)=>{calls.push(name);return {data:name==='mobilerun_relay_next_work'?work:null};}};
  vm.runInNewContext(script,{Response,TextEncoder,crypto,console,Deno:{env:{get:k=>{flags.push(k);return env[k];}},serve:f=>serve=f},
    MOBILERUN_TEST_DEVICE_ID:device,createClient:()=>db,mobilerunPhone:opts=>{phones.push(opts.deviceId);return {};},
    relayTick:async opts=>ticks.push(opts),handleRelayWebhook:async(_,handler)=>{
      await handler.accept({taskId:'old-scan'});return new Response(null,{status:204});
    }});
  return {calls,phones,ticks,flags,run:(headers={'x-relay-worker':'worker'})=>serve(new Request('https://fixture.invalid',
    {method:'POST',headers,body:JSON.stringify({mode:'confirm',deskPending:true})}))};
}
test('AC513-OFF-1 no work and stale scan webhooks cannot wake either phone despite old flags',async()=>{
 const h=worker(null);
 assert.equal((await h.run({'x-relay-worker':'wrong'})).status,401);
 assert.equal((await h.run()).status,204);
 assert.equal((await h.run({})).status,204);
 assert.deepEqual(h.calls,['mobilerun_relay_next_work','mobilerun_relay_webhook_wake_task']);
 assert.deepEqual(h.phones,[]);assert.deepEqual(h.ticks,[]);
 assert.equal(h.flags.some(f=>/LLM|TRIAL|OPENAI/.test(f)),false);
});
test('AC513-OFF-2 retired proof, trial and confirmation requests cannot fall through to ordinary work',async()=>{
 const h=worker({tenantId:'shop'});
 for(const header of ['x-relay-native-proof','x-oa-trial-permit']){
   assert.equal((await h.run({[header]:'stale'})).status,401);
   assert.equal((await h.run({[header]:'stale','x-relay-worker':'worker'})).status,410);
 }
 assert.deepEqual(h.calls,[]);assert.deepEqual(h.phones,[]);assert.deepEqual(h.ticks,[]);
});
test('AC513-OFF-3 even an old DB handoff hint wires only the relay phone and ordinary queue',async()=>{
 const h=worker({tenantId:'shop',deskPending:true,llmHourly:true,llmExternal:true,replyRelevant:true});
 assert.equal((await h.run()).status,204);
 assert.deepEqual(h.calls,['mobilerun_relay_next_work']);assert.deepEqual(h.phones,[device]);
 assert.equal(h.ticks.length,1);
 const tick=h.ticks[0];
 for(const name of ['hourlyRunner','scanRunner','deskTick'])assert.equal(name in tick,false);
 for(const name of ['replySnapshot','prepareSource','sealSource','capturePermit'])assert.equal(name in tick.queue,false);
});
test('AC513-OFF-4 deployed relay dependency graph contains no reader, desk, screenshot or model worker',()=>{
 const seen=new Set();
 function visit(file){
  if(seen.has(file))return;seen.add(file);
  const body=fs.readFileSync(file,'utf8');
  assert.doesNotMatch(body,/5866182a-5645-41e3-b7c8-2f00391cfc25|platform_dispatch_booking|mobilerun_desk_worker|mobilerun_llm_|submitDesk\(|openDesk\(|MOBILERUN_LLM_/);
  for(const [,dep] of body.matchAll(/(?:^|\n)import[^;]*?['"](\.[^'"]+)['"]/g)){
   assert.doesNotMatch(dep,/(?:desk-worker|scan-worker|direct-line|oa-trial|source-worker|gpt-vision|llm-reply-classifier)\.mjs$/);
   visit(path.resolve(path.dirname(file),dep));
  }
 }
 visit(path.join(root,'index.ts'));assert.ok(seen.size>3);
});
test('AC513-OFF-5 the live adapter accepts only Phone 1 and exposes no browsing or confirmation operation',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/relay-device.mjs');
 const options={key:'fixture',deviceId:device,fetchImpl:()=>assert.fail('offline')};
 assert.throws(()=>mobilerunPhone({...options,deviceId:crypto.randomUUID()}),/RELAY_DEVICE_MISMATCH/);
 const api=mobilerunPhone(options);
 assert.deepEqual(Object.keys(api).sort(),['inspect','resume','status','stop','submit']);
});

async function forwardingFixture(){
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/relay-device.mjs');
 const {formatRelayBooking,classifyRelayTask}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const posts=[];
 const state={authorized:true,checks:0};
 const phone=mobilerunPhone({deviceId:device,key:'fixture',sourceOwnerId:'test-owner',
   authorizeDestination:async()=>{state.checks++;return state.authorized;},fetchImpl:async(_,options)=>{
     if(options.method==='GET')return Response.json({task:state.receipt});
     posts.push(JSON.parse(options.body).task);
     return Response.json({id:'task-'+posts.length});
   }});
 async function submit(destination,eventKind,sameRoom){
   const id=crypto.randomUUID(),reference='TEST-'+id.replaceAll('-','').slice(0,16).toUpperCase();
   const entry={id,reference,destination,eventKind,continueCurrentRoom:sameRoom,dispatchLease:'lease',frontdeskFormat:true,ordinaryFormat:true,allowContact:true,
     booking:{reference,eventKind,replyReference:crypto.randomUUID(),bookingDate:'2030-02-02',startTime:'09:00',
       name:'合成',phone:'0000000000',partySize:1,participants:[{position:1,gender:'male',technicianName:'10',items:[{serviceTitle:'合成',quantity:1}]}]}};
   const taskId=await phone.submit(entry,formatRelayBooking(entry.booking,entry),false,{continueCurrentRoom:sameRoom});
   state.receipt={id:taskId,deviceId:device,ownerId:'test-owner',source:'api',status:'completed',succeeded:true,terminal:true,
     task:posts.at(-1),createdAt:'2030-01-01T01:00:00Z',finishedAt:'2030-01-01T01:00:09Z',output:null,
     message:'outcome: sent_observed\nreference: '+reference+'\nchat: '+destination};
   return async(kind=entry.eventKind)=>classifyRelayTask({...entry,eventKind:kind},await phone.inspect(taskId));
 }
 return {posts,state,submit};
}
test('AC-895-R5-ROOM five plus two dispatches only need two fresh chat lookups, with seven authorization checks',async()=>{
 const {posts,state,submit}=await forwardingFixture();
 for(const [room,count] of [['合成甲',5],['合成乙',2]]){
   for(let i=0;i<count;i++)await submit(room,i===count-1?'cancelled':'created',i>0);
 }
 assert.equal(posts.filter(p=>p.includes('Find exactly one existing chat')).length,2);
 assert.equal(posts.filter(p=>p.includes('without searching again')).length,5);
 for(const prompt of posts){
   assert.match(prompt,/draft/i);assert.match(prompt,/Verify a new outgoing bubble/);
   assert.match(prompt,/Never send twice/);
 }
 assert.equal(posts.filter(p=>p.includes('預約識別碼')).length,5);
 assert.equal(state.checks,7);
 state.authorized=false;
 await assert.rejects(submit('合成乙','created',true),/UNAUTHORIZED/);
 assert.equal(posts.length,7);
});
for(const eventKind of ['created','cancelled'])test('AC-895-R5-RECEIPT authenticated three-field completion for '+eventKind,async()=>{
 const {posts,state,submit}=await forwardingFixture();
 for(const warm of [false,true]){
  const inspect=await submit('合成甲',eventKind,warm);
  const good=state.receipt;
  assert.equal(await inspect(),'sent');
  assert.equal(await inspect(eventKind==='created'?'cancelled':'created'),'review');
  const prefix='Verify the chat header and compose this exact message, then send once only: ';
  const body=JSON.parse(good.task.split('\n').find(line=>line.startsWith(prefix)).slice(prefix.length));
  const changedKind=eventKind==='created'?body.replace(/^預約識別碼：.{10}\n\n/,'-----取消預約-----\n'):
    body.replace('-----取消預約-----\n','預約識別碼：abcdef1234\n\n');
  for(const malformed of [body.slice(0,body.indexOf('預約人：')),body.split('電話：')[0],body.split('預約技師：')[0],
    body.replace('預約人數：1','預約人數：2'),body+'\n預約識別碼：abcdef1234',body.replace('預約日期：','-----取消預約-----\n預約日期：'),changedKind]){
    state.receipt={...good,task:good.task.replace(JSON.stringify(body),JSON.stringify(malformed))};
    assert.equal(await inspect(),'review');
  }
  const output={outcome:'sent_observed',chat:'合成甲',reference:good.message.split('\n')[1].slice(11)};
  state.receipt={...good,output};
  assert.equal(await inspect(),'sent');
  for(const changed of [{output,succeeded:false},{output,ownerId:'wrong'},{source:'dashboard'},{ownerId:'other'},{succeeded:false},{status:'failed'},{createdAt:'invalid'},
    {task:good.task+' extra'},{message:good.message+' extra'},{message:good.message+'\nextra'},
    {message:good.message.replace('sent_observed','uncertain')},{message:good.message.replace('TEST-','TEST-1')},
    {output:{outcome:'uncertain'}},{output:{}},{task:good.task.split('\n').slice(0,-1).join('\n')}]){
    state.receipt={...good,...changed};
    assert.equal(await inspect(),'review');
  }
 }
 assert.equal(posts.length,2);
});
