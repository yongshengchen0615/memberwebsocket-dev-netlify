const { test } = require('node:test');
const assert = require('node:assert/strict');

const actor = 'U' + '4'.repeat(32);
const channel = '2010999999';
const tenant = '10000000-0000-4000-8000-000000000001';
const booking = '10000000-0000-4000-8000-000000000004';
const topic = 'frontdesk-alert:' + 'b'.repeat(64);
const accessTopic='frontdesk-access:'+'b'.repeat(64);
const allowedOrigins = new Set(['https://desk.test']);
const idle = { key: 'e'.repeat(64), operation: 'touch' };

async function fixture(shared, denied = false, listenAlert, expired = false, onAccessRead = ()=>{}) {
 const { createFrontdeskHandler } = await import('../supabase/functions/_shared/frontdesk-handler.mjs');
 const { createSharedFrontdeskHandler } = await import('../supabase/functions/_shared/shared-frontdesk-handler.mjs');
 const calls = [];
 const db = { rpc: async (name, args) => {
  calls.push({ name, args });
  if (name === 'consume_api_rate_limit' || name === 'platform_frontdesk_browser_idle_session') return { data: true };
  if (name === 'platform_frontdesk_context') return { data: { id: tenant, frontdesk: { loginChannelId: channel } } };
  if (name === 'platform_shared_frontdesk_public') return { data: { enabled: true, loginChannelId: channel } };
  if (name === 'platform_frontdesk_access_snapshot'){
   const wasDenied=typeof denied==='function'?denied():denied;
   onAccessRead();
   return wasDenied?{error:{message:'FRONTDESK_REVIEW_REQUIRED'}}:
    {data:{complete:true,rows:[{key:'c'.repeat(64),kind:'new'}],topic:accessTopic}};
  }
  if (name === 'platform_frontdesk_alert_snapshot') return denied
   ? { error: { message: 'SHARED_FRONTDESK_STORE_FORBIDDEN' } }
   : { data: { complete: true, rows: [{ key: 'a'.repeat(64), kind: 'modification' }], topic } };
  if (name === 'platform_frontdesk_request' || name === 'platform_shared_frontdesk_request') return { data: { revision: '123' } };
  return { error: { message: 'UNEXPECTED_RPC:' + name } };
 } };
 const create = shared ? createSharedFrontdeskHandler : createFrontdeskHandler;
 const handler = create({ db, allowedOrigins, listenAlert, verifyIdentity: async (token, audience) => {
  assert.equal(token, 'verified-token');
  assert.equal(audience, channel);
  return { lineUserId: actor, issuedAtMs: 1780000000000, expiresAtMs: Date.now() + (expired ? -1 : 3600000) };
 } });
 const post = body => handler(new Request('https://api.test', { method: 'POST', headers: { Origin: 'https://desk.test' },
  body: JSON.stringify({ business: 'shop-a', idToken: 'verified-token', action: (shared ? 'shared-frontdesk' : 'frontdesk') + '.sync.status', ...body }) }));
 return { calls, post };
}

test('AC-FD-ALERT-SNAPSHOT-001: all three opt-in scopes use one guarded background RPC', async () => {
 for (const [shared, target, surface] of [[false, undefined, 'local'], [false, 'shop-b', 'source'], [true, undefined, 'shared']]) {
  const { calls, post } = await fixture(shared);
  const options = { frontdeskIdle: idle, alertSnapshot: { bookingId: booking }, actor: 'forged', tenantId: 'forged' };
  if (target) options.targetBusiness = target;
  const response = await post(options);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, { alertSnapshot: { complete: true, rows: [{ key: 'a'.repeat(64), kind: 'modification' }] } });
  const read = calls.find(c => c.name === 'platform_frontdesk_alert_snapshot');
  assert.deepEqual(read?.args, {
   p_surface: surface, p_source: shared ? null : tenant, p_slug: shared ? 'shop-a' : target ?? null,
   p_actor: actor, p_channel_id: channel, p_issued_at: new Date(1780000000000).toISOString(), p_booking_id: booking
  });
  const idleCheck = calls.findIndex(c => c.name === 'platform_frontdesk_browser_idle_session');
  assert.ok(idleCheck >= 0 && idleCheck < calls.indexOf(read));
  assert.equal(calls[idleCheck].args.p_operation, 'check', 'background snapshot must not extend idle');
  assert.ok(!calls.some(c => c.name === 'platform_frontdesk_request' || c.name === 'platform_shared_frontdesk_request'));
 }
});

test('AC-FD-ALERT-SNAPSHOT-002: missing idle, malformed scope, and denied access are not empty queues', async () => {
 for (const shared of [false, true]) {
  const { calls, post } = await fixture(shared, true);
  for (const body of [{ alertSnapshot: {} }, { alertSnapshot: null, frontdeskIdle: idle },
   { alertSnapshot: { bookingId: 'not-a-uuid' }, frontdeskIdle: idle },
   { alertSnapshot: { business: 'shop-b' }, frontdeskIdle: idle }]) {
   assert.equal((await post(body)).status, 400);
  }
  assert.ok(!calls.some(c => c.name === 'platform_frontdesk_alert_snapshot'));
  const denied = await post({ alertSnapshot: {}, frontdeskIdle: idle });
  assert.equal(denied.status, 403);
  assert.equal((await denied.json()).data, undefined);
  const old = await post({});
  assert.deepEqual((await old.json()).data, { revision: '123' }, 'old revision contract is unchanged');
 }
});

test('AC-FD-ALERT-SNAPSHOT-003: stream opens only after authorization and repeats the live idle gate', async () => {
 for (const shared of [false, true]) {
  const open = [], closed = [];
  let upstream;
  const listenAlert = (scope, callbacks) => {
   open.push(scope);
   upstream = callbacks;
   return () => closed.push(scope);
  };
  const input = { frontdeskIdle: idle, alertSnapshot: { listen: true, bookingId: booking } };
  const denied = await fixture(shared, true, listenAlert);
  assert.equal((await denied.post(input)).status, 403);
  const expired = await fixture(shared, false, listenAlert, true);
  assert.equal((await expired.post(input)).status, 401);
  assert.deepEqual(open, []);
  const live = await fixture(shared, false, listenAlert);
  const response = await live.post(input);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /ndjson/);
  assert.deepEqual(open, [topic]);
  const watch = response.body.getReader();
  const first = watch.read();
  upstream.ready();
  const frame = Buffer.from((await first).value).toString('utf8');
  assert.ok(!frame.includes(topic));
  assert.deepEqual(JSON.parse(frame), {
   type: 'snapshot', alertSnapshot: { complete: true, rows: [{ key: 'a'.repeat(64), kind: 'modification' }] },
  });
  assert.equal(JSON.parse(Buffer.from((await watch.read()).value)).type, 'snapshot');
  const next = watch.read();
  upstream.change();
  await next;
  const checks = live.calls.filter(c => c.name === 'platform_frontdesk_browser_idle_session');
  assert.equal(checks.length, 3, 'opening, initial catch-up and update each recheck idle');
  assert.ok(checks.every(c => c.args.p_operation === 'check'));
  await watch.cancel();
  assert.deepEqual(closed, [topic]);
 }
});

test('AC-FD-ALERT-SNAPSHOT-004: notification-only identity can watch revocation without any booking frames',async()=>{
 for(const shared of [false,true]){
  let revoked=false,upstream,reads=0;
  const caughtUp=Promise.withResolvers();
  const live=await fixture(shared,()=>revoked,(key,callbacks)=>{
   assert.equal(key,accessTopic);upstream=callbacks;return ()=>{};
  },false,()=>{if(++reads===2)caughtUp.resolve();});
  const alertSnapshot={listen:true,accessOnly:true};
  const input={frontdeskIdle:idle,alertSnapshot};
  assert.equal((await live.post({...input,alertSnapshot:{...alertSnapshot,bookingId:booking}})).status,400);
  if(!shared)assert.equal((await live.post({...input,targetBusiness:'shop-b'})).status,400);
  const response=await live.post(input);
  assert.equal(response.status,200);
  const reader=response.body.getReader();
  const decode=async()=>JSON.parse(Buffer.from((await reader.read()).value).toString('utf8'));
  assert.deepEqual(await decode(),{type:'snapshot',alertSnapshot:{complete:true,rows:[]}});
  const access=live.calls.find(x=>x.name==='platform_frontdesk_access_snapshot');
  assert.equal(access.args.p_surface,shared?'shared':'local');
  assert.ok(!live.calls.some(x=>x.name==='platform_frontdesk_alert_snapshot'));
  upstream.ready();
  await caughtUp.promise;
  assert.equal(live.calls.filter(x=>x.name==='platform_frontdesk_access_snapshot').length,2);
  revoked=true;upstream.change();
  assert.deepEqual(await decode(),{type:'revoked',status:403});
  assert.equal((await reader.read()).done,true);
 }
});

test('AC-FD-ALERT-SNAPSHOT-005: only typed view scope can cross the authorized alert adapter',async()=>{
 const {frontdeskAlertProjection}=await import('../supabase/functions/_shared/frontdesk-alert-snapshot.mjs');
 const scope={allowConfirmedBookings:false,allowModificationReview:true};
 assert.deepEqual(frontdeskAlertProjection({complete:true,rows:[],bookingViews:{...scope,other:'private'},topic}),
  {complete:true,rows:[],bookingViews:scope});
 assert.deepEqual(frontdeskAlertProjection({complete:true,rows:[],topic}),{complete:true,rows:[]},'older server response stays compatible');
 for(const bookingViews of [null,{}, {allowConfirmedBookings:'false',allowModificationReview:true}]){
  assert.throws(()=>frontdeskAlertProjection({complete:true,rows:[],bookingViews}),error=>error.status===503);
 }
});

test('overflow forwards only a typed confirmation bit, not private topics or records', async () => {
 const { frontdeskAlertProjection } = await import('../supabase/functions/_shared/frontdesk-alert-snapshot.mjs');
 for (const hasPendingConfirmation of [true,false]) {
  assert.deepEqual(frontdeskAlertProjection({complete:false,rows:[],hasPendingConfirmation,topic}),
   {complete:false,rows:[],hasPendingConfirmation});
 }
 assert.throws(()=>frontdeskAlertProjection({complete:false,rows:[],hasPendingConfirmation:'true'}),e=>e.status===503);
 assert.throws(()=>frontdeskAlertProjection({complete:true,rows:[],hasPendingConfirmation:true}),e=>e.status===503);
});

test('AC-IDLE-FLP-FD-API: configured source frontdesk requires modern marker and denies booking reads after expiry',async()=>{
 const {createFrontdeskHandler}=await import('../supabase/functions/_shared/frontdesk-handler.mjs');const calls=[];let expired=false,revoked=false;
 const handler=createFrontdeskHandler({allowedOrigins,verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:1780000000000}),db:{rpc:async(name,args)=>{
  calls.push({name,args});if(name==='platform_frontdesk_context')return{data:{id:tenant,slug:'shop-a',name:'QA',portalIdleMinutes:5,frontdesk:{enabled:true,liffId:'2010999999-desk',loginChannelId:channel}}};
  if(name==='consume_api_rate_limit')return{data:true};if(name==='platform_portal_idle_session')return{data:!expired};if(name==='platform_frontdesk_request')return{data:{staff:{status:revoked?'suspended':'approved'}}};return{error:{message:'UNEXPECTED_RPC:'+name}};
 }}});
 const post=body=>handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://desk.test'},body:JSON.stringify({business:'shop-a',idToken:'verified-token',...body})}));
 const get=await post({action:'frontdesk.public'});const settings=(await get.json()).data.frontdesk;assert.equal(settings.idlePolicyVersion,2);assert.equal(settings.portalIdleMinutes,5);
 const missing=await post({action:'frontdesk.bootstrap',frontdeskIdle:{key:'a'.repeat(64),operation:'begin'}});assert.equal(missing.status,401);assert.equal((await missing.json()).error.code,'PORTAL_IDLE_REQUIRED');
 const proof={key:'b'.repeat(64),operation:'begin'};assert.equal((await post({action:'frontdesk.bootstrap',portalIdle:proof})).status,200);
 const session=calls.find(c=>c.name==='platform_portal_idle_session');assert.equal(session.args.p_tenant_id,tenant);assert.equal(session.args.p_role,'frontdesk');
 const prior=calls.length;assert.equal((await post({action:'frontdesk.idle',portalIdle:{...proof,operation:'touch'}})).status,200);
 assert.deepEqual(calls.slice(prior).filter(c=>['platform_frontdesk_request','platform_portal_idle_session'].includes(c.name)).map(c=>c.name),['platform_frontdesk_request','platform_portal_idle_session']);
 revoked=true;const count=calls.filter(c=>c.name==='platform_portal_idle_session').length;assert.equal((await post({action:'frontdesk.idle',portalIdle:{...proof,operation:'touch'}})).status,403);assert.equal(calls.filter(c=>c.name==='platform_portal_idle_session').length,count);revoked=false;
 expired=true;const denied=await post({action:'frontdesk.bookings',portalIdle:{...proof,operation:'check'}});assert.equal(denied.status,401);assert.equal((await denied.json()).error.code,'PORTAL_IDLE_EXPIRED');
 assert.equal(calls.filter(c=>c.name==='platform_frontdesk_request').length,3);
});

test('AC-IDLE-FLP-ROUTED-API: shared and source desk selection uses verified identity and background alerts never renew',async()=>{
 for(const shared of [false,true]){
  const {createFrontdeskHandler}=await import('../supabase/functions/_shared/frontdesk-handler.mjs');const {createSharedFrontdeskHandler}=await import('../supabase/functions/_shared/shared-frontdesk-handler.mjs');
  const calls=[];let active=true,configured=true;const db={rpc:async(name,args)=>{calls.push({name,args});
  if(name==='consume_api_rate_limit')return{data:true};if(name==='platform_frontdesk_context')return{data:{id:tenant,slug:'shop-a',frontdesk:{loginChannelId:channel,liffId:channel+'-desk'},portalIdleMinutes:null,portalIdleRouting:true}};if(name==='platform_shared_frontdesk_public')return{data:{enabled:true,liffId:channel+'-shared',loginChannelId:channel,portalIdleRouting:true}};
  if(name==='platform_routed_frontdesk_idle')return{data:args.p_operation==='policy'?{configured}:{active,minutes:5,remainingMs:300000}};
  if(name==='platform_frontdesk_alert_snapshot')return{data:{complete:true,rows:[],topic}};throw Error(name);}};
  const handler=(shared?createSharedFrontdeskHandler:createFrontdeskHandler)({db,allowedOrigins,verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000})});
  const post=async(action,fields)=>handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://desk.test'},body:JSON.stringify({action:(shared?'shared-frontdesk':'frontdesk')+'.'+action,business:shared?'shop-b':'shop-a',...(!shared?{targetBusiness:'shop-b'}:{}),idToken:'verified-fixture',...fields})}));
  const denied=await post('sync.status',{frontdeskIdle:idle,alertSnapshot:{}});assert.equal(denied.status,401);assert.equal(calls.some(x=>x.name==='platform_frontdesk_alert_snapshot'),false);
  const chosen=await post('idle',{portalIdle:{key:idle.key,operation:'select'},actor:'forged'});assert.equal(chosen.status,200);assert.deepEqual((await chosen.json()).data.portalIdleState,{minutes:5,remainingMs:300000});
  const selected=calls.findLast(x=>x.name==='platform_routed_frontdesk_idle').args;assert.equal(selected.p_actor,actor);assert.equal(selected.p_source,shared?null:tenant);assert.equal(selected.p_target_slug,'shop-b');assert.equal(selected.p_operation,'select');
  const check=await post('sync.status',{portalIdle:idle,alertSnapshot:{}});assert.equal(check.status,200);assert.equal(calls.findLast(x=>x.name==='platform_routed_frontdesk_idle').args.p_operation,'check');
  active=false;const expired=await post('sync.status',{portalIdle:{...idle,operation:'check'},alertSnapshot:{}});assert.equal(expired.status,401);assert.equal(calls.filter(x=>x.name==='platform_frontdesk_alert_snapshot').length,1);
 }
});

test('AC-434-002: existing scope stream reports an edit-only revocation and rejects malformed permissions',async()=>{
 const {frontdeskAlertProjection}=await import('../supabase/functions/_shared/frontdesk-alert-snapshot.mjs');
 const view={allowConfirmedBookings:true,allowModificationReview:true,allowBookingEdit:false};
 const snapshot=bookingViews=>frontdeskAlertProjection({complete:true,rows:[],bookingViews});
 assert.deepEqual(snapshot({...view,restricted:'private'}).bookingViews,view);
 for(const value of [0,'false',null])assert.throws(()=>snapshot({...view,allowBookingEdit:value}),err=>err.status===503);
});
