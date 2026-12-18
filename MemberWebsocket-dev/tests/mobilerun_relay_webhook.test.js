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
 assert.match(source,/const id = await rpc\('mobilerun_relay_next_tenant'\);/);
 assert.match(source,/handleRelayWebhook\(request,[\s\S]*accept:async \(\{taskId\}[\s\S]*rpc\('mobilerun_relay_webhook_wake_task',\{p_task:taskId\}\)/);
 assert.doesNotMatch(source,/rpc\('mobilerun_relay_(?:test_tenant|webhook_wake)'/);
});
