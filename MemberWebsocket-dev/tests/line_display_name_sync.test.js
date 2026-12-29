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

async function frontdeskNameFixture({status='approved',profile={userId:ACTOR,displayName:'LINE 新名稱'},bootstrapError,providerError,writeError,apply=false}={}) {
  const {createFrontdeskHandler} = await import('../supabase/functions/_shared/frontdesk-handler.mjs');
  const {sealCredentials} = await import('../supabase/functions/_shared/platform-crypto.mjs');
  const key=Buffer.alloc(32, 7).toString('base64');
  const envelope=await sealCredentials(TENANT_ID+':booking:notify:frontdesk',{channelAccessToken:'tenant-local-oa-token'},key);
  const stored={id:'staff-a',displayName:'舊櫃檯名稱',status,permissionMode:'review',version:12,allowNotificationToggle:true};
  const calls=[];
  const db={rpc:async (action,args)=>{
    calls.push([action,args]);
    if(action==='consume_api_rate_limit')return{data:true,error:null};
    if(action==='platform_frontdesk_context')return{data:{id:TENANT_ID,frontdesk:{
      enabled:true,loginChannelId:'2010999999',messagingChannelId:'2010888888',revision:9}},error:null};
    if(action==='platform_notification_credentials')return{data:{frontdesk:{mode:'custom',envelope}},error:null};
    if(action==='platform_frontdesk_request'){
      if(bootstrapError)return{error:{message:'FRONTDESK_AUTH_INVALID'}};
      if(apply)stored.displayName=args.p_body.displayName;
      return{data:{staff:status?{...stored}:null},error:null};
    }
    if(action==='platform_sync_current_frontdesk_name'){
      if(writeError)throw Error('simulated database outage');
      stored.displayName=args.p_display_name;
      return{data:true,error:null};
    }
    throw Error('Unexpected RPC: '+action);
  }};
  const issuedAtMs=Date.now(),handler=createFrontdeskHandler({db,allowedOrigins:new Set([ORIGIN]),
    verifyIdentity:async(token,channel)=>{
      assert.equal(token,'verified-line-token');assert.equal(channel,'2010999999');
      return{lineUserId:ACTOR,displayName:'舊 ID Token 名稱',issuedAtMs};
    },
    encryptionKey:async()=>key,
    fetchImpl:async(url,options)=>{
      calls.push(['LINE',url,options.headers.Authorization]);
      assert.equal(url,'https://api.line.me/v2/bot/profile/'+ACTOR);
      assert.equal(options.headers.Authorization,'Bearer tenant-local-oa-token');
      if(providerError)throw Error('simulated provider outage');
      return new Response(JSON.stringify(profile),{status:200});
    }});
  const request=async(action='frontdesk.bootstrap',body={})=>handler(new Request('https://test.test/functions/v1/frontdesk-api',{
    method:'POST',headers:{Origin:ORIGIN},body:JSON.stringify({
      action,business:'shop-a',idToken:'verified-line-token',...body
    })}));
  return{calls,stored,issuedAtMs,request};
}

test('AC-LINE-NAME-003: existing LINE token cannot hide a renamed approved or pending frontdesk account',async()=>{
  for(const status of ['approved','pending']){
    const h=await frontdeskNameFixture({status});
    const response=await h.request('frontdesk.bootstrap',{displayName:'偽造名稱',actor:'U'+'e'.repeat(32),channel:'other'});
    assert.equal(response.status,200);
    assert.deepEqual((await response.json()).data.staff,{...h.stored,displayName:'LINE 新名稱'});
    assert.equal(h.stored.displayName,'LINE 新名稱');
    const order=h.calls.map(([action])=>action);
    assert.ok(order.indexOf('platform_frontdesk_request')<order.indexOf('LINE'));
    const update=h.calls.find(([action])=>action==='platform_sync_current_frontdesk_name');
    assert.deepEqual(update?.[1],{p_tenant_id:TENANT_ID,p_actor:ACTOR,p_channel_id:'2010999999',
      p_issued_at:new Date(h.issuedAtMs).toISOString(),p_display_name:'LINE 新名稱',
      p_expected_name:'舊櫃檯名稱',p_messaging_channel_id:'2010888888',p_revision:9});
    assert.equal(h.stored.version,12);assert.equal(h.stored.status,status);assert.equal(h.stored.permissionMode,'review');
  }
});

test('AC-LINE-NAME-004: no effect on authorization or current data if live profile unavailable or invalid',async()=>{
  const previous=console.warn;console.warn=()=>{};
  try{
    for(const options of [{providerError:true},{writeError:true},
      {profile:{userId:'U'+'c'.repeat(32),displayName:'錯誤帳號'}},{profile:{userId:ACTOR,displayName:'LINE 使用者'}},
      {profile:{userId:ACTOR,displayName:'舊櫃檯名稱'}}]){
      const h=await frontdeskNameFixture(options),response=await h.request();
      assert.equal(response.status,200);
      assert.equal((await response.json()).data.staff.displayName,'舊櫃檯名稱');
      assert.equal(h.stored.displayName,'舊櫃檯名稱');
      assert.equal(h.calls.some(([name])=>name==='platform_sync_current_frontdesk_name'),options.writeError===true);
    }
  }finally{console.warn=previous;}
});

test('AC-LINE-NAME-008: authorization failures, unknown/inactive staff and booking-only refresh never look up profiles',async()=>{
  for(const [options,body,status] of [[{bootstrapError:true},{},401],[{status:null},{},200],
    [{status:'suspended'},{},200],[{status:'rejected'},{},200],[{},{syncLineName:false},200]]){
    const h=await frontdeskNameFixture(options);
    assert.equal((await h.request('frontdesk.bootstrap',body)).status,status);
    assert.equal(h.calls.some(([name])=>['LINE','platform_notification_credentials','platform_sync_current_frontdesk_name'].includes(name)),false);
  }
});

test('AC-LINE-NAME-009: new application takes the same-subject live OA name, never a browser-provided name',async()=>{
  const h=await frontdeskNameFixture({status:'pending',apply:true});
  const response=await h.request('frontdesk.apply',{displayName:'偽造名稱'});
  assert.equal(response.status,200);
  assert.equal((await response.json()).data.staff.displayName,'LINE 新名稱');
  const apply=h.calls.find(([action])=>action==='platform_frontdesk_request');
  assert.deepEqual(apply?.[1].p_body,{displayName:'LINE 新名稱',oaVerified:true,verifiedMessagingChannelId:'2010888888',verifiedConfigRevision:9});
  assert.equal(h.calls.filter(([name])=>name==='LINE').length,1);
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
