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
