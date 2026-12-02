const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ACTOR = 'U' + 'a'.repeat(32);
const TENANT_ID = 'f1111111-1111-4111-8111-111111111111';
const ORIGIN = 'https://allowed.test';

function httpRequest(action, business) {
  return new Request('https://test.test/functions/v1/' + (business ? 'frontdesk-api' : 'platform-api'), {
    method: 'POST',
    headers: {Origin: ORIGIN, 'Content-Type': 'application/json'},
    body: JSON.stringify({action, idToken: 'verified-line-token', ...(business ? {business} : {})}),
  });
}

test('AC-LINE-NAME-001: verified active admin nickname changes are persisted on authentication', async () => {
  const {requireActiveAdminContract} = await import('../supabase/functions/_shared/auth-contract.ts');
  let saved = '舊管理員名稱';
  let writes = 0;
  const db = {from(table) {
    assert.equal(table, 'admins');
    return {
      select() {
        return {eq() {return {maybeSingle: async () => ({data: {id: 'admin-id', role: 'admin', status: 'active', display_name: saved}, error: null})};}};
      },
      update(patch) {
        return {eq: async () => {
          writes++;
          saved = patch.display_name;
          return {error: null};
        }};
      }
    };
  }};
  const error = (status, code, message) => Object.assign(new Error(message), {status, code});
  const identity = {lineUserId: ACTOR, displayName: 'LINE 新名稱'};
  const changed = await requireActiveAdminContract({supabase: db, identity, createError: error});
  assert.equal(changed.display_name, 'LINE 新名稱');
  assert.equal(saved, 'LINE 新名稱');
  assert.equal(writes, 1);
  await requireActiveAdminContract({supabase: db, identity, createError: error});
  assert.equal(writes, 1, 'identical names must not trigger additional writes');
});

test('AC-LINE-NAME-002: missing LINE name and failed cosmetic write preserve existing admin identity', async () => {
  const {requireActiveAdminContract} = await import('../supabase/functions/_shared/auth-contract.ts');
  let writes = 0;
  const db = {from() {return {
    select() {return {eq() {return {maybeSingle: async () => ({data: {id:'admin-id',role:'admin',status:'active',display_name:'既有名稱'},error:null})};}};},
    update() {return {eq: async () => {writes++;return {error: {message:'temporarily unavailable'}};}};}
  };}};
  const createError = (status, code, message) => Object.assign(new Error(message), {status, code});
  for (const displayName of ['', 'LINE 使用者', 'LINE 管理員']) {
    const admin = await requireActiveAdminContract({supabase: db, identity:{lineUserId: ACTOR, displayName}, createError});
    assert.equal(admin.display_name, '既有名稱');
  }
  assert.equal(writes, 0);
  const failed = await requireActiveAdminContract({supabase: db, identity:{lineUserId:ACTOR,displayName:'變更後名稱'},createError});
  assert.equal(failed.display_name, '既有名稱', 'failed update must not be claimed as saved');
  assert.equal(writes, 1);
});

test('AC-LINE-NAME-003: approved frontdesk nickname refreshes on authenticated bootstrap', async () => {
  const {createFrontdeskHandler} = await import('../supabase/functions/_shared/frontdesk-handler.mjs');
  let name = '原櫃檯名稱';
  const calls = [];
  const db = {rpc: async (action, args) => {
    calls.push([action, args]);
    if (action === 'consume_api_rate_limit') return {data:true,error:null};
    if (action === 'platform_frontdesk_context') return {data:{id:TENANT_ID,frontdesk:{loginChannelId:'2010999999'}},error:null};
    if (action === 'platform_sync_verified_frontdesk_name') {name=args.p_display_name;return {data:true,error:null};}
    if (action === 'platform_frontdesk_request') return {data:{staff:{displayName:name,status:'approved',permissionMode:'review'}},error:null};
    throw Error('Unexpected RPC: ' + action);
  }};
  const handler = createFrontdeskHandler({
    db,allowedOrigins:new Set([ORIGIN]),
    verifyIdentity: async () => ({lineUserId:ACTOR,displayName:'最新櫃檯名稱',issuedAtMs:Date.now()}),
  });
  const response = await handler(httpRequest('frontdesk.bootstrap','shop-a'));
  const body = await response.json();
  assert.equal(response.status,200);
  assert.equal(body.data.staff.displayName,'最新櫃檯名稱');
  assert.equal(body.data.staff.status,'approved');
  const update = calls.find(([action]) => action === 'platform_sync_verified_frontdesk_name');
  assert.ok(update, 'verified login must run the scoped nickname sync');
  assert.equal(update[1].p_tenant_id,TENANT_ID);
  assert.equal(update[1].p_actor,ACTOR);
  assert.equal(update[1].p_channel_id,'2010999999');
  assert.ok(calls.findIndex(([action])=>action==='platform_sync_verified_frontdesk_name')
    < calls.findIndex(([action])=>action==='platform_frontdesk_request'));
});

test('AC-LINE-NAME-004: frontdesk cosmetic sync failure does not deny valid login', async () => {
  const {createFrontdeskHandler} = await import('../supabase/functions/_shared/frontdesk-handler.mjs');
  let attempted=0;
  const db = {rpc: async (action) => {
    if (action === 'consume_api_rate_limit') return {data:true,error:null};
    if (action === 'platform_frontdesk_context') return {data:{id:TENANT_ID,frontdesk:{loginChannelId:'2010999999'}},error:null};
    if (action === 'platform_sync_verified_frontdesk_name') {attempted++;throw Error('simulated database outage');}
    if (action === 'platform_frontdesk_request') return {data:{staff:{status:'approved',displayName:'舊櫃檯名稱'}},error:null};
    throw Error('Unexpected RPC');
  }};
  const handler = createFrontdeskHandler({db,allowedOrigins:new Set([ORIGIN]),verifyIdentity:async()=>({
    lineUserId:ACTOR,displayName:'LINE 新名稱',issuedAtMs:Date.now(),
  })});
  const previous=console.warn;
  console.warn=()=>{};
  try{
    const response=await handler(httpRequest('frontdesk.bootstrap','shop-a'));
    assert.equal(response.status,200);
    assert.equal((await response.json()).data.staff.displayName,'舊櫃檯名稱');
    assert.equal(attempted,1);
  }finally{console.warn=previous;}
});

test('AC-LINE-NAME-005: admin qualification bootstrap refreshes nickname without new permissions', async () => {
  const {createPlatformHandler} = await import('../supabase/functions/_shared/platform-handler.mjs');
  let storedName='舊姓名';
  let updates=0;
  const db={rpc:async (action,args) => {
    if(action==='consume_api_rate_limit')return {data:true,error:null};
    if(action==='platform_sync_verified_admin_name'){
      assert.equal(args.p_actor,ACTOR);
      storedName=args.p_display_name;
      updates++;
      return {data:true,error:null};
    }
    if(action==='platform_my_admin_qualification')
      return {data:{displayName:storedName,status:'approved'},error:null};
    throw Error('Unexpected RPC: '+action);
  }};
  const handler=createPlatformHandler({db,allowedOrigins:new Set([ORIGIN]),verifyIdentity:async()=>({
    lineUserId:ACTOR,displayName:'新姓名',issuedAtMs:Date.now(),
  })});
  const response=await handler(httpRequest('platform.qualification.bootstrap'));
  assert.equal(response.status,200);
  const payload=await response.json();
  assert.equal(payload.data.qualification.displayName,'新姓名');
  assert.equal(payload.data.qualification.status,'approved');
  assert.equal(updates,1);
});

test('AC-LINE-NAME-006: legacy member endpoints never overwrite real names with fallback placeholder', () => {
  for(const filename of ['api/index.ts','member-profile-api/index.ts']){
    const source=fs.readFileSync(path.join(__dirname,'../supabase/functions',filename),'utf8');
    assert.match(source,/identity\.displayName\s*!==\s*"LINE 使用者"/);
  }
});

test('AC-LINE-NAME-007: booking bootstrap can refresh a member nickname without opening the member card', () => {
  const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-api/index.ts'),'utf8');
  const bootstrap=source.indexOf('if (action === "user.booking.bootstrap")');
  const update=source.indexOf('.update({ display_name: latestName })',bootstrap);
  const hydrated=source.indexOf('userBootstrap(supabase,member,body)',bootstrap);
  assert.ok(bootstrap>0&&update>bootstrap&&hydrated>update,
    'member name sync must happen only at booking bootstrap and before the response');
  assert.match(source.slice(bootstrap,hydrated),/latestName\s*!==\s*"LINE 使用者"/,
    'fallback LINE label must not overwrite a known booking member name');
  assert.match(source.slice(bootstrap,hydrated),/if\s*\(!synced\.error\s*&&\s*synced\.data\)/,
    'failed nickname writes must not claim a saved state');
});
