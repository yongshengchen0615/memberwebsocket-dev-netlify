const {test}=require('node:test');
const assert=require('node:assert/strict');

test('AC-RELAY-ROOT-ROOMS-002: Edge authorizes native admin session, bounds batches, publishes revision only to root',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc';
 const bookingId='01234567-89ab-4def-8123-123456789abd';
 let enabled=true,settingsOnly=false,revoked=false,relayRevision='r1';
 const calls=[];
 const create=(projectUrl,forwardingReady=false)=>createPlatformHandler({forwardingReady,allowedOrigins:new Set([origin]),publicSupabaseUrl:projectUrl,
  verifyIdentity:async()=>({sub:'U'+'3'.repeat(32)}),
  readNativeSyncRevision:async()=> 'native',
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session')return revoked?{error:{message:'WORKBENCH_SESSION_INVALID'}}:
    {data:{actor:'U'+'3'.repeat(32),business,tenantId,features:{booking:enabled},settingsOnly}};
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_root_mobilerun_sent_rooms'){
    assert.equal(args.p_slug,business);assert.match(args.p_session_hash,/^[a-f0-9]{64}$/);
    calls.push(args.p_bookings);return {data:{revision:relayRevision,rooms:args.p_bookings.length?{[bookingId]:{created:['A']}}:{},receipts:args.p_bookings.length?{[bookingId]:{created:[{name:'A',sentAt:'2026-12-23T01:02:15Z'}]}}:{}}};
   }
   if(name==='platform_mobilerun_merchant_usage')return {data:{expiresAt:null,forwardingQuota:null}};
   throw Error('unexpected '+name);
  }}
 });
 const handler=create('https://bmwhojszsnxliekkhrka.supabase.co');
 const send=(action,payload={},overrides={},endpoint=handler)=>endpoint(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,business,surface:'admin',workbenchSession:'a'.repeat(64),...payload,...overrides})}));
 const action='admin.booking.relay.sent-rooms';
 let response=await send(action,{bookingIds:[bookingId,bookingId]});
 assert.equal(response.status,200);
 assert.deepEqual((await response.json()).data,{revision:'r1',rooms:{[bookingId]:{created:['A']}},receipts:{[bookingId]:{created:[{name:'A',sentAt:'2026-12-23T01:02:15Z'}]}}});
 assert.deepEqual(calls,[[bookingId]]);
 const sync=await send('admin.sync.status');
 assert.equal((await sync.json()).data.relayDeliveryRevision,'r1');
 assert.deepEqual(calls,[[bookingId],[]]);
 for(const invalid of [[],['not-uuid'],Array(201).fill(bookingId)]){
  assert.equal((await send(action,{bookingIds:invalid})).status,400);
 }
 assert.equal((await send(action,{bookingIds:[bookingId],tenantId:'other'})).status,400);
 assert.equal((await send(action,{bookingIds:[bookingId]},{surface:'frontdesk'})).status,403);
 const ordinary=await send(action,{bookingIds:[bookingId]},{workbenchSession:undefined,idToken:'ordinary'});
 assert.notEqual(ordinary.status,200);
 assert.deepEqual(calls,[[bookingId],[]]);
 enabled=false;
 assert.deepEqual((await (await send(action,{bookingIds:[bookingId]})).json()).data,{revision:null,rooms:{}});
 enabled=true;settingsOnly=true;
 assert.deepEqual((await (await send(action,{bookingIds:[bookingId]})).json()).data,{revision:null,rooms:{}});
 settingsOnly=false;revoked=true;
 assert.equal((await send(action,{bookingIds:[bookingId]})).status,401);
 revoked=false;
 let production=await send(action,{bookingIds:[bookingId]}, {},create('https://dbuquirnaskrwcamdxki.supabase.co'));
 assert.deepEqual((await production.json()).data,{revision:null,rooms:{}});
 assert.deepEqual(calls,[[bookingId],[]]);
 const live=create('https://dbuquirnaskrwcamdxki.supabase.co',true);
 const liveHistory=await send(action,{bookingIds:[bookingId]},{},live);
 assert.deepEqual((await liveHistory.json()).data.receipts[bookingId].created,[{name:'A',sentAt:'2026-12-23T01:02:15Z'}]);
 revoked=true;
 assert.equal((await send(action,{bookingIds:[bookingId]},{},live)).status,401);
 assert.deepEqual(calls,[[bookingId],[],[bookingId]]);
});
