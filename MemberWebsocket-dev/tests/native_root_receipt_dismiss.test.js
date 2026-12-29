const {test}=require('node:test');
const assert=require('node:assert/strict');

test('only a current admin workbench may dispatch the same-business receipt dismissal',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const tenantId='01234567-89ab-4def-8123-123456789abc', business='fixture-shop', origin='https://fixture.test';
  const receiptId='BR-'+'e'.repeat(32), expectedUpdatedAt='2026-12-20T18:30:00.123456Z', workbenchSession='a'.repeat(64);
  const writes=[]; let features={booking:true,points:true}, response={data:true}, rateLimit=true;
  const handler=createPlatformHandler({allowedOrigins:new Set([origin]),
    verifyIdentity:()=>assert.fail('no merchant login for native workbench'),
    db:{rpc:async(name,args)=>{
      if(name==='platform_root_merchant_workbench_session')return args.p_slug===business
        ? {data:{tenantId,business,actor:'U'+'b'.repeat(32),features}}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
      if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,true);return {data:rateLimit};}
      assert.equal(name,'platform_root_native_receipt_dismiss');
      writes.push(args);return response;
    }}});
  const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
    body:JSON.stringify({action:'admin.booking.receipt.dismiss',business,workbenchSession,surface:'admin',receiptId,expectedUpdatedAt,...extra})}));
  const ok=await send();
  assert.equal(ok.status,200);
  assert.deepEqual((await ok.json()).data,{dismissed:true});
  assert.equal(writes[0].p_expected,expectedUpdatedAt);
  assert.equal(writes[0].p_receipt_id,receiptId);
  assert.equal(writes[0].p_slug,business);
  assert.match(writes[0].p_session_hash,/^[a-f0-9]{64}$/);
  assert.notEqual(writes[0].p_session_hash,workbenchSession);
  assert.deepEqual(Object.keys(writes[0]).sort(),['p_expected','p_receipt_id','p_session_hash','p_slug']);
  for(const args of [{bookingId:tenantId},{actor:'invalid'},{receiptId:'bad'},{expectedUpdatedAt:'2026-02-30T01:00:00Z'}])
    assert.equal((await send(args)).status,400);
  assert.equal((await send({surface:'frontdesk'})).status,403);
  assert.equal((await send({business:'another-shop'})).status,401);
  features.points=false;
  assert.equal((await send()).status,403);
  features.points=true;
  rateLimit=false;
  assert.equal((await send()).status,429);
  assert.equal(writes.length,1);
  rateLimit=true;
  response={error:{message:'RECEIPT_NOT_PENDING'}};
  assert.equal((await send()).status,409);
  response={data:null};
  assert.equal((await send()).status,503);
  assert.equal(writes.length,3);
});

test('root snapshot dismissal follows booking plus events or calendar without points',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const origin='https://fixture.test', business='fixture-shop', writes=[];
  let features, settingsOnly=false;
  const handler=createPlatformHandler({allowedOrigins:new Set([origin]),db:{rpc:async(name,args)=>{
    if(name==='platform_root_merchant_workbench_session')return {data:{business,tenantId:'01234567-89ab-4def-8123-123456789abc',actor:'U'+'b'.repeat(32),features,settingsOnly}};
    if(name==='consume_api_rate_limit')return {data:true};
    assert.equal(name,'platform_root_native_receipt_dismiss');
    writes.push(args.p_slug);
    return {data:true};
  }}});
  const send=()=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
    body:JSON.stringify({action:'admin.booking.receipt.dismiss',business,workbenchSession:'a'.repeat(64),surface:'admin',receiptId:'BR-'+'e'.repeat(32),expectedUpdatedAt:'2026-12-20T18:30:00.123456Z'})}));
  for(const grant of ['events','calendar']){
    features={booking:true,membership:false,points:false,[grant]:true};
    assert.equal((await send()).status,200,grant);
  }
  features={booking:false,calendar:true};
  assert.equal((await send()).status,403);
  features={booking:true,events:true};
  settingsOnly=true;
  assert.equal((await send()).status,403);
  assert.deepEqual(writes,[business,business]);
});
