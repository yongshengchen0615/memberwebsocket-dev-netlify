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
