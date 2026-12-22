const {test}=require('node:test');
const assert=require('node:assert/strict');

test('root snapshot registration sends only the verified shop, session and review payload to the canonical adapter',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
  const tenantId='01234567-89ab-4def-8123-123456789abc', business='fixture-shop', origin='https://fixture.test';
  const receiptId='BR-'+'e'.repeat(32), workbenchSession='a'.repeat(64), expectedUpdatedAt='2026-12-20T10:01:01.123456Z';
  const serviceId='01234567-89ab-4def-8123-123456789890', priceVersion='01234567-89ab-4def-8123-123456789891';
  const payload={receiptId,expectedUpdatedAt,bookingDate:'2026-12-20',startTime:'09:00',
    participants:[{items:[{serviceId,quantity:1,minutes:30}]}],benefits:[],pricePublishing:true,expectedPrices:[{serviceId,priceVersion,priceAmount:300}]};
  const calls=[];let outcome={receiptId,bookingId:serviceId,settlement:{serviceMinutes:30}};
  const features={booking:true,points:true,membership:true};
  const handler=createPlatformHandler({allowedOrigins:new Set([origin]),
    verifyIdentity:()=>assert.fail('no merchant login used'),
    registerNativeSnapshot:async(tenant,args,review)=>{calls.push({tenant,args,review});return outcome;},
    db:{rpc:async(name,args)=>{
      if(name==='platform_root_merchant_workbench_session')return args.p_slug===business
        ? {data:{tenantId,business,actor:'U'+'b'.repeat(32),features}}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
      if(name==='platform_business_context_v2'){assert.deepEqual(args,{p_actor:null,p_slug:business});return {data:{
        id:tenantId,slug:business,features,entitlements:DEFAULT_ENTITLEMENTS,
        status:'active',runtime_schema:'business_'+tenantId.replaceAll('-',''),isolation_verified_at:'2025-01-01',
        isolation_version:'business-v1-20261019',version:1,
      }};}
      assert.equal(name,'consume_api_rate_limit');assert.equal(args.p_is_write,true);return {data:true};
    }}});
  const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
    body:JSON.stringify({action:'admin.booking.receipt.register',business,workbenchSession,surface:'admin',...payload,...extra})}));
  const ok=await send();
  assert.equal(ok.status,200);
  assert.deepEqual((await ok.json()).data,outcome);
  assert.deepEqual(calls[0].review,{participants:payload.participants,benefits:[],expectedPrices:payload.expectedPrices});
  assert.equal(calls[0].tenant.tenantId,tenantId);
  assert.equal(calls[0].args.p_expected,expectedUpdatedAt);
  assert.equal(calls[0].args.p_receipt_id,receiptId);
  assert.equal(calls[0].args.p_date,payload.bookingDate);
  assert.equal(calls[0].args.p_time,payload.startTime);
  assert.equal(calls[0].args.p_slug,business);
  assert.match(calls[0].args.p_session_hash,/^[a-f0-9]{64}$/);
  assert.notEqual(calls[0].args.p_session_hash,workbenchSession);
  assert.deepEqual(Object.keys(calls[0].args).sort(),['p_date','p_expected','p_note','p_receipt_id','p_session_hash','p_slug','p_time']);
  for(const extra of [{bookingId:serviceId},{tenantId},{memberId:serviceId},{participants:[]},{benefits:{}},
    {pricePublishing:false},{startTime:'24:00'},{bookingDate:'2026-02-30'},{expectedPrices:[{serviceId,priceVersion,priceAmount:-100}]}])
    assert.equal((await send(extra)).status,400,JSON.stringify(extra));
  assert.equal((await send({business:'another-shop'})).status,401);
  assert.equal((await send({surface:'frontdesk'})).status,403);
  features.membership=false;
  features.points=false;
  assert.equal((await send()).status,403,'no snapshot module is enabled');
  assert.equal(calls.length,1);
  features.events=true;
  outcome={receiptId,bookingId:serviceId,settlement:{serviceMinutes:0,rewards:[]}};
  assert.equal((await send()).status,200,'events-only neutral registration reaches the same canonical transaction');
  assert.equal(calls.length,2);
  assert.equal(calls[1].tenant.features.points,false);
  outcome={receiptId:'BR-'+'f'.repeat(32),bookingId:serviceId};
  assert.equal((await send()).status,503);
});
