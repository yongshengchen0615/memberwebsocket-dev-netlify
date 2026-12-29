'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('native no-show uses scoped write, exact version and excludes caller actor and stale results',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32),schema='business_'+tenantId.replaceAll('-','');
 const bookingId='70000000-0000-4000-8000-000000000037',version='2099-01-08T02:00:00.123456+00:00';
 let action='admin.booking.status.no-show';const features={booking:true};
 let scope={tenantId,actor,business,features},config={id:tenantId,slug:business,runtime_schema:schema,
   status:'active',version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',entitlements:DEFAULT_ENTITLEMENTS,features};
 const data={booking:{bookingId,status:'no_show'},alreadyApplied:false};
 let result={data},count=0,expectedNote='已核對';
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not ordinary identity'),
 db:{rpc:async(name,args)=>{
  if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
  if(name==='platform_business_context_v2')return {data:config};
  if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,true);return {data:true};}
  assert.equal(name,action.endsWith('-restore')?'platform_root_native_booking_no_show_restore':'platform_root_native_booking_no_show');count++;
  assert.deepEqual(args,{p_slug:business,p_session_hash:await sha(JSON.stringify(['workbench-session',origin,'a'.repeat(64)])),p_booking:bookingId,p_expected:version,p_note:expectedNote});
  return result;
 }}});
 async function sha(v){return Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(v))).toString('hex');}
 const send=(fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,surface:'admin',workbenchSession:'a'.repeat(64),business,bookingId,
    expectedUpdatedAt:version,adminNote:' 已核對 ',...fields})}));
 for(const patch of [{actor},{bookingId:'bad'},{expectedUpdatedAt:'2099-01-08'},{expectedUpdatedAt:'2099-01-08T02:00:00.1234567Z'},
   {adminNote:'x'.repeat(501)},{status:'confirmed'}])assert.equal((await send(patch)).status,400);
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 scope={...scope,settingsOnly:true};assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};config={...config,runtime_schema:'other'};assert.equal((await send()).status,403);
 assert.equal(count,0);
 config={...config,runtime_schema:schema};
 const response=await send();assert.equal(response.status,200);assert.deepEqual((await response.json()).data,data);
 result={error:{message:'BOOKING_NO_SHOW_TOO_EARLY'}};
 const early=await send();assert.equal(early.status,409);assert.equal((await early.json()).error.code,'BOOKING_NO_SHOW_TOO_EARLY');
 result={data:{booking:{bookingId,status:'confirmed'},alreadyApplied:false}};
 const uncertain=await send();assert.equal(uncertain.status,503);assert.equal((await uncertain.json()).error.code,'API_RESPONSE_UNCERTAIN');
 action='admin.booking.status.no-show-restore';
 assert.equal((await send({actor})).status,400);
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 result={data:{booking:{bookingId,status:'confirmed'},alreadyApplied:false}};
 expectedNote='';
 assert.equal((await send({adminNote:undefined})).status,200);
 assert.equal((await send({adminNote:' '})).status,200);
 expectedNote='已核對';
 const restored=await send();assert.equal(restored.status,200);assert.deepEqual((await restored.json()).data,result.data);
 result={data:{booking:{bookingId,status:'no_show'},alreadyApplied:false}};assert.equal((await send()).status,503);
});
