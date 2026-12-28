const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const secret='fake-test-secret';
const now=1797511200000;
const event={schemaVersion:1,id:'54aaa7d1-63dc-474c-b819-01b8d4778acf',ownerId:'test-org',type:'task.run.completed',data:{taskId:'job-321',internal:'do not persist this'}};
function req(body=JSON.stringify(event),timestamp=now,signedBody=body){
 return new Request('https://test.invalid/relay',{method:'POST',body,headers:{
  'X-Mobilerun-Timestamp':String(timestamp),'X-Mobilerun-Signature':'sha256='+createHmac('sha256',secret).update(timestamp+'.'+signedBody).digest('hex'),
 }});
}
test('signed callbacks durably enqueue just the allowed identifiers, without trusting send success',async()=>{
 const {handleRelayWebhook}=await import('../supabase/functions/mobilerun-booking-relay/webhook.mjs');
 let accepted=[];
 const opts={secret,ownerId:'test-org',now,accept:async e=>{accepted.push(e);}};
 assert.equal((await handleRelayWebhook(req(),opts)).status,202);
 assert.deepEqual(accepted,[{eventId:event.id,taskId:'job-321'}]);
 assert.equal((await handleRelayWebhook(req(JSON.stringify({...event,ownerId:'not-it'})),opts)).status,204);
 assert.equal((await handleRelayWebhook(req(JSON.stringify({...event,type:'task.run.running'})),opts)).status,204);
 assert.equal((await handleRelayWebhook(req(JSON.stringify({...event,data:{}})),opts)).status,204);
 assert.equal(accepted.length,1);
 assert.equal((await handleRelayWebhook(req(),{...opts,accept:async()=>{throw Error('storage offline');}})).status,503);
});
test('rejects altered, stale and oversized payloads before enqueue',async()=>{
 const {handleRelayWebhook}=await import('../supabase/functions/mobilerun-booking-relay/webhook.mjs');
 const opts={secret,ownerId:'test-org',now,accept:async()=>assert.fail('unexpected event')};
 assert.equal((await handleRelayWebhook(req(JSON.stringify(event)+' ',now,JSON.stringify(event)),opts)).status,400);
 assert.equal((await handleRelayWebhook(req(JSON.stringify(event),now-300001),opts)).status,400);
 assert.equal((await handleRelayWebhook(req('x'.repeat(65537)),opts)).status,413);
});
test('Mobilerun dashboard test delivery has a test-prefixed ID and never wakes the relay',async()=>{
 const {handleRelayWebhook}=await import('../supabase/functions/mobilerun-booking-relay/webhook.mjs');
 const testEvent={...event,id:'test_d92026e3bf8a339c',type:'webhook.test'};
 const body=JSON.stringify(testEvent);
 const opts={secret,ownerId:'test-org',now,accept:async()=>assert.fail('dashboard test must not wake worker')};
 assert.equal((await handleRelayWebhook(req(body),opts)).status,204);
 assert.equal((await handleRelayWebhook(req(JSON.stringify({...testEvent,ownerId:'wrong-org'})),opts)).status,403);
 assert.equal((await handleRelayWebhook(req(body,now,body+' '),opts)).status,400);
 assert.equal((await handleRelayWebhook(req(JSON.stringify({...testEvent,type:'task.run.completed'})),opts)).status,400);
});

test('AC-RELAY-MULTI-005 only authenticated task IDs reach shared worker callbacks',()=>{
 const source=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 assert.match(source,/const ordinaryWork = deviceHint\?await rpc\('mobilerun_relay_ready_hint_work',\{p_ready:readyHint\}\):await rpc\('mobilerun_relay_next_work'\);/);
 assert.match(source,/const work=ordinaryWork\?\?\(scanEnabled&&\(!deviceHint\|\|readyHint\)\s*\?await rpc\('mobilerun_llm_hourly_next_work',\{p_device:deviceId,p_external:deviceHint\}\):null\);\s*const id = work\?\.tenantId;/);
 assert.match(source,/rpc\('mobilerun_relay_acquire_work',\{p_tenant:id\}\)/);
 assert.match(source,/handleRelayWebhook\(request,[\s\S]*accept:async \(\{taskId\}[\s\S]*rpc\('mobilerun_relay_webhook_wake_task',\{p_task:taskId\}\)/);
 assert.doesNotMatch(source,/rpc\('mobilerun_relay_(?:test_tenant|webhook_wake)'/);
 assert.match(source,/rpc\('mobilerun_relay_webhook_wake_device',\{p_event:eventId,p_ready:readyHint\}\);\s*if\(wake\)wakeWorker\(true,readyHint\)/);
 assert.match(source,/reserveResume: \(l: string\) => deviceHint\?Promise.resolve\(false\):call\('resume',l\)/);
});

test('AC-RELAY-DEVICE-001 accepts only fresh signed state hints about the configured device',async()=>{
 const {handleRelayWebhook}=await import('../supabase/functions/mobilerun-booking-relay/webhook.mjs');
 const deviceId='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',timestamp=new Date(now).toISOString();
 const deviceEvent={...event,occurredAt:timestamp,type:'device.state.changed',data:{id:deviceId,state:'ready',previousState:'starting',updatedAt:timestamp,opaque:'not persisted'}};
 const accepted=[];
 const opts={secret,ownerId:event.ownerId,deviceId,now,accept:async()=>assert.fail('must not use task callback'),acceptDevice:async hint=>accepted.push(hint)};
 const send=(value,extra={})=>handleRelayWebhook(req(JSON.stringify(value)),{...opts,...extra});
 assert.equal((await send(deviceEvent)).status,202);
 assert.equal((await send({...deviceEvent,data:{...deviceEvent.data,state:'stopped',previousState:'ready'}})).status,202);
 assert.deepEqual(accepted,[{eventId:event.id,readyHint:true},{eventId:event.id,readyHint:false}]);
 for(const change of [
  {...deviceEvent,ownerId:'foreign'},
  {...deviceEvent,occurredAt:new Date(now-300001).toISOString()},
  {...deviceEvent,occurredAt:new Date(now+300001).toISOString()},
  {...deviceEvent,occurredAt:undefined},
  {...deviceEvent,data:{...deviceEvent.data,id:'10000000-0000-4000-8000-000000000099'}},
  {...deviceEvent,data:{...deviceEvent.data,state:'starting'}},
  {...deviceEvent,data:{...deviceEvent.data,updatedAt:new Date(now-300001).toISOString()}},
  {...deviceEvent,data:{...deviceEvent.data,updatedAt:'not-a-timestamp'}},
  {...deviceEvent,data:{...deviceEvent.data,previousState:{}}},
  {...deviceEvent,data:[]}
 ])assert.equal((await send(change)).status,204);
 assert.equal(accepted.length,2);
 assert.equal((await send({...deviceEvent,id:[event.id]})).status,400);
 assert.equal((await handleRelayWebhook(req(JSON.stringify(deviceEvent)+' ',now,JSON.stringify(deviceEvent)),opts)).status,400);
 assert.equal((await send(deviceEvent,{acceptDevice:async()=>{throw Error('store unavailable');}})).status,503);
 assert.equal((await send(deviceEvent,{deviceId:undefined})).status,204);
});
