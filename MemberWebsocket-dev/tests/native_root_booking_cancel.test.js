'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('total-admin direct cancellation is an exact-version workbench command, distinct from cancellation review',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32),schema='business_'+tenantId.replaceAll('-','');
 const bookingId='70000000-0000-4000-8000-000000000abc',version='2099-01-08T02:00:00.123456+08:00';
 const action='admin.booking.status.cancel',features={booking:true};
 const workbenchSession='b'.repeat(64);
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['workbench-session',origin,workbenchSession])))).toString('hex');
 let scope={tenantId,actor,business,features},config={id:tenantId,slug:business,runtime_schema:schema,
   status:'active',version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',entitlements:DEFAULT_ENTITLEMENTS,features};
 const data={booking:{bookingId,status:'cancelled'}};
 let result={data},count=0,allowed=true;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not ordinary identity'),
 db:{rpc:async(name,args)=>{
  if(name==='platform_root_merchant_workbench_session'){
   assert.equal(args.p_session_hash,digest);
   assert.equal(args.p_surface,'admin');
   return args.p_slug===business?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
  }
  if(name==='platform_business_context_v2')return {data:config};
  if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,true);return {data:allowed};}
  assert.equal(name,'platform_root_native_booking_cancel');count++;
  assert.deepEqual(args,{p_slug:business,p_session_hash:digest,p_booking:bookingId,p_expected:version,p_note:'依約取消'});
  return result;
 }}});
 const send=(fields={},requestOrigin=origin)=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:requestOrigin},
  body:JSON.stringify({action,surface:'admin',workbenchSession,business,bookingId,expectedUpdatedAt:version,adminNote:' 依約取消  ',...fields})}));
 for(const patch of [{actor},{bookingId:'bad'},{expectedUpdatedAt:'2099-01-08'},{expectedUpdatedAt:'2099-01-08T02:00:00.1234567Z'},
   {expectedUpdatedAt:'2099-02-31T02:00:00Z'},{adminNote:'x'.repeat(501)},{status:'cancelled'},{decision:'approved'}])
   assert.equal((await send(patch)).status,400,JSON.stringify(patch));
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 assert.equal((await send({},'https://other.test')).status,403);
 scope={...scope,settingsOnly:true};assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};config={...config,runtime_schema:'other'};assert.equal((await send()).status,403);
 config={...config,runtime_schema:schema,isolation_verified_at:null};assert.equal((await send()).status,403);
 config={...config,isolation_verified_at:'2025-01-01'};
 allowed=false;assert.equal((await send()).status,429);
 assert.equal(count,0);
 allowed=true;
 const response=await send();assert.equal(response.status,200);assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual((await response.json()).data,data);
 const uppercase=await send({bookingId:bookingId.toUpperCase()});
 assert.equal(uppercase.status,200);assert.deepEqual((await uppercase.json()).data,data);
 for(const code of ['BOOKING_CONFLICT','BOOKING_CANCELLATION_PENDING','INVALID_BOOKING_TRANSITION']){
  result={error:{message:code}};
  const denied=await send();assert.equal(denied.status,409);
  assert.equal((await denied.json()).error.code,code);
 }
 for(const bad of [{booking:{bookingId,status:'confirmed'}},{booking:{bookingId:'another-id',status:'cancelled'}},null]){
  result={data:bad};
  const uncertain=await send();assert.equal(uncertain.status,503);
  assert.equal((await uncertain.json()).error.code,'API_RESPONSE_UNCERTAIN');
 }
 assert.equal(count,8,'each explicit request is sent only once, with no internal replay');
});
