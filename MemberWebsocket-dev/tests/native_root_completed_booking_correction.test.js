'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('native correction is scoped, versioned and preview-bound, without retry or excess response fields',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const bookingId='70000000-0000-4000-8000-0000000000ac',memberId='70000000-0000-4000-8000-0000000000ab';
 const serviceId='70000000-0000-4000-8000-0000000000ad',version='2099-01-08T02:00:00.123456+00:00';
 const actor='U'+'8'.repeat(32),features={booking:true};
 let scope={tenantId,actor,business,features},config={id:tenantId,slug:business,runtime_schema:'business_'+tenantId.replaceAll('-',''),
  status:'active',version:5,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',features};
 const adjustment={before:{serviceMinutes:60,rewards:[],friendRewards:[],friendRewardMinutes:0},
  after:{serviceMinutes:90,rewards:[],friendRewards:[],friendRewardMinutes:0},serviceMinutesDelta:30,pointDeltas:[]};
 const booking={bookingId,updatedAt:version,status:'completed',memberId};
 let response={data:{adjustment,booking:{...booking,privateNote:'omit'},unrelated:true}},calls=[],limits=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('must not assume an ordinary admin identity'),
  db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='platform_business_context_v2')return {data:config};
   if(name==='consume_api_rate_limit'){limits.push(args.p_is_write);return {data:true};}
   assert.equal(name,'platform_root_native_completed_booking_correct');calls.push(args);return response;
  }}});
 const participants=[{position:1,items:[{serviceId,quantity:1,minutes:90}]}];
 const send=(apply=false,fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:'admin.booking.completed.'+(apply?'correct':'preview'),surface:'admin',
   workbenchSession:'a'.repeat(64),business,bookingId,expectedUpdatedAt:version,participants,requestId:'correction_fixture',
   reason:'修正實際服務時長',...(apply?{expectedPreview:adjustment}:{}),...fields})}));
 assert.equal((await send(true,{actor})).status,400);
 assert.equal((await send(false,{expectedPreview:adjustment})).status,400);
 assert.equal((await send(true,{expectedPreview:null})).status,400);
 assert.equal((await send(false,{participants:[...participants,...participants]})).status,400);
 assert.equal((await send(false,{participants:[{...participants[0],items:[{serviceId,quantity:9,minutes:80}]}]})).status,400);
 assert.equal((await send(false,{expectedUpdatedAt:'2099-02-31T02:00:00Z'})).status,400);
 assert.equal((await send(false,{surface:'frontdesk'})).status,403);
 assert.equal((await send(false,{business:'other-shop'})).status,401);
 config={...config,runtime_schema:'business_other'};
 assert.equal((await send()).status,403);
 config={...config,runtime_schema:'business_'+tenantId.replaceAll('-','')};
 scope={...scope,settingsOnly:true};
 assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};
 assert.equal(calls.length,0);
 const preview=await send();
 assert.equal(preview.status,200);assert.equal(preview.headers.get('cache-control'),'no-store');
 assert.deepEqual((await preview.json()).data,{adjustment,booking});
 assert.equal(calls[0].p_apply,false);assert.equal(calls[0].p_expected_preview,null);assert.equal(limits.at(-1),false);
 assert.equal((await send(true)).status,200);
 assert.equal(limits.at(-1),true);assert.equal(calls[1].p_apply,true);
 assert.equal(calls[1].p_slug,business);assert.equal(calls[1].p_expected,version);
 assert.equal(calls[1].p_expected_config_version,5);assert.deepEqual(calls[1].p_participants,participants);
 assert.deepEqual(calls[1].p_expected_preview,adjustment);
 const reordered={pointDeltas:adjustment.pointDeltas,after:adjustment.after,before:adjustment.before,serviceMinutesDelta:30};
 response={data:{booking,adjustment:{...reordered,alreadyApplied:true}}};
 assert.equal((await send(true)).status,200,'authoritative idempotent result and JSON object key ordering');
 
 assert.notEqual(calls[1].p_session_hash,'a'.repeat(64));assert.equal('p_actor' in calls[1],false);
 response={error:{message:'CORRECTION_PREVIEW_STALE'}};
 const stale=await send(true);assert.equal(stale.status,409);
 assert.equal((await stale.json()).error.code,'CORRECTION_PREVIEW_STALE');
 response={data:{adjustment:{...adjustment,after:{...adjustment.after,serviceMinutes:91}},booking}};
 assert.equal((await send(true)).status,503,'a mismatched result is not a success');
 response={data:{adjustment,booking:{...booking,updatedAt:'2099-01-08T02:00:00.123457+00:00'}}};
 assert.equal((await send()).status,503,'preview must match the precise original booking version');
 response={data:{adjustment,booking:{...booking,bookingId:memberId}}};
 assert.equal((await send(true)).status,503,'must not return another booking');
 assert.equal(calls.length,7,'no automatic retry');
});
