'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('AC-513-NOTIFY-01 verified existing root workbench confirmation wakes only its actual merchant outbox',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const origin='https://fixture.test', actor='U'+'8'.repeat(32), workbenchSession='b'.repeat(64);
 const merchants=[
  {business:'fixture-a',tenantId:'01234567-89ab-4def-8123-123456789abc'},
  {business:'fixture-b',tenantId:'11234567-89ab-4def-8123-123456789abc'}
 ];
 const bookingId='70000000-0000-4000-8000-000000000abc',version='2099-01-08T02:00:00.123456+08:00';
 const digest=Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['workbench-session',origin,workbenchSession])))).toString('hex');
 for(const merchant of merchants){
  const {business,tenantId}=merchant,features={booking:true};
  const scope={...merchant,actor,features},config={id:tenantId,slug:business,runtime_schema:'business_'+tenantId.replaceAll('-',''),
    status:'active',version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',entitlements:DEFAULT_ENTITLEMENTS,features};
  let result={data:{booking:{bookingId,status:'confirmed'}}}, failure=false, calls=[];
  const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not ordinary identity'),
   db:{rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==='platform_root_merchant_workbench_session')return args.p_slug===business&&args.p_session_hash===digest?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
    if(name==='platform_business_context_v2')return {data:config};
    if(name==='consume_api_rate_limit')return {data:true};
    if(name==='platform_root_native_booking_confirm'){
     assert.deepEqual(args,{p_slug:business,p_session_hash:digest,p_booking:bookingId,p_expected:version,p_note:''});
     return result;
    }
    if(name==='platform_dispatch_booking'){
     assert.deepEqual(args,{p_tenant_id:tenantId});
     if(failure)throw Error('synthetic dispatcher failure');
     return{data:true};
    }
    assert.fail(name);
   }}});
  const send=(patch={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
   body:JSON.stringify({action:'admin.booking.status.update',surface:'admin',workbenchSession,business,bookingId,expectedUpdatedAt:version,status:'confirmed',...patch})}));
  assert.equal((await send({recipient:'U'+'f'.repeat(32)})).status,400);
  assert.equal((await send({business:'other-shop'})).status,401);
  assert.ok(!calls.some(c=>c.name==='platform_dispatch_booking'));
  calls=[];
  let response=await send();assert.equal(response.status,200);
  assert.deepEqual((await response.json()).data,result.data);
  assert.deepEqual(calls.filter(c=>c.name==='platform_dispatch_booking'),[{name:'platform_dispatch_booking',args:{p_tenant_id:tenantId}}]);
  assert.ok(calls.findIndex(c=>c.name==='platform_root_native_booking_confirm')<calls.findIndex(c=>c.name==='platform_dispatch_booking'));
  calls=[];result={error:{message:'BOOKING_CONFLICT'}};
  assert.equal((await send()).status,409);assert.ok(!calls.some(c=>c.name==='platform_dispatch_booking'));
  calls=[];result={data:{booking:{bookingId:'another-id',status:'confirmed'}}};
  const uncertain=await send();assert.equal(uncertain.status,503);assert.ok(!calls.some(c=>c.name==='platform_dispatch_booking'));
  calls=[];result={data:{booking:{bookingId,status:'confirmed'}}};failure=true;
  response=await send();assert.equal(response.status,200);assert.deepEqual((await response.json()).data,result.data);
  assert.equal(calls.filter(c=>c.name==='platform_root_native_booking_confirm').length,1);
 }
});

test('AC-513-GRANT-01 supervised TEST authorization requires real verified root and exact approved reference scope; no notification action',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', actor='U'+'1'.repeat(32);
 const tenantId='01234567-89ab-4def-8123-123456789abc';
 const grantId='70000000-0000-4000-8000-000000000abc',codes=['c479e81f53','aebe5bdb8e','7167e04db6'];
 const issued=Date.now()-1000,expires=Date.now()+1200000;
 const fields={action:'platform.root.mobilerun.llm-supervised.authorize',idToken:'synthetic',tenantId,business:'fixture-shop',room:'fixture desk',codes};
 let calls=[],root=true;
 const handler=(url)=>createPlatformHandler({allowedOrigins:new Set([origin]),publicSupabaseUrl:url,
 verifyIdentity:async()=>({lineUserId:actor,displayName:'fixture',issuedAtMs:issued,expiresAtMs:expires}),
 db:{rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='consume_api_rate_limit')return{data:true};
  if(name==='platform_is_super_admin')return{data:root};
  if(name==='platform_root_merchant_workbench_handoff'){
   assert.deepEqual({...args,p_handoff_hash:'hash'},{p_actor:actor,p_slug:'fixture-shop',p_issued_at:new Date(issued).toISOString(),
    p_token_expires_at:new Date(expires).toISOString(),p_surface:'admin',p_handoff_hash:'hash'});
   assert.match(args.p_handoff_hash,/^[0-9a-f]{64}$/);return {data:{}};
  }
  if(name==='platform_root_merchant_workbench_exchange'){
   assert.equal(args.p_handoff_hash,calls.find(c=>c.name==='platform_root_merchant_workbench_handoff').args.p_handoff_hash);
   assert.match(args.p_session_hash,/^[0-9a-f]{64}$/);return {data:{}};
  }
  if(name==='platform_mobilerun_llm_supervised_authorize'){
   assert.deepEqual(args,{p_business:'fixture-shop',p_session_hash:calls.find(c=>c.name==='platform_root_merchant_workbench_exchange').args.p_session_hash,
    p_tenant:tenantId,p_room:'fixture desk',p_codes:codes});
   return {data:{grantId,expiresAt:new Date(expires).toISOString(),count:3}};
  }
  assert.fail(name);
 }}});
 const testHandler=handler('https://bmwhojszsnxliekkhrka.supabase.co');
 const send=(patch={},h=testHandler)=>h(new Request(origin+'/functions/v1/platform-api',{method:'POST',
 headers:{Origin:origin},body:JSON.stringify({...fields,...patch})}));
 root=false;assert.equal((await send()).status,403);root=true;
 assert.equal((await send({},handler('https://production.invalid'))).status,404);
 for(const x of [{codes:[]},{codes:[codes[0],codes[0]]},{codes:['123']},{room:''},{tenantId:'bad'},{actor:'forged'},{recipient:'forged'},{status:'confirmed'}])
  assert.equal((await send(x)).status,400,JSON.stringify(x));
 assert.ok(!calls.some(c=>c.name==='platform_mobilerun_llm_supervised_authorize'));
 const success=await send();assert.equal(success.status,200);
 assert.deepEqual((await success.json()).data,{grantId,expiresAt:new Date(expires).toISOString(),count:3});
 assert.equal(calls.filter(c=>c.name==='platform_mobilerun_llm_supervised_authorize').length,1);
 assert.ok(!calls.some(c=>c.name==='platform_dispatch_booking'));
});

test('AC-513-GRANT-02 root relay panel offers one-time approval, not a client-side confirmation or notification',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const html=fs.readFileSync(path.join(__dirname,'../platform/index.html'),'utf8');
 const ui=fs.readFileSync(path.join(__dirname,'../platform/mobilerun-settings.js'),'utf8');
 assert.match(html,/llm-supervised=20261228-2/);
 assert.match(ui,/一次性後端確認授權/);
 assert.match(ui,/request\(prefix\+'llm-supervised\.authorize'/);
 assert.doesNotMatch(ui,/request\(prefix\+'llm-supervised\.confirm'/);
});

test('AC-513-EXEC-01 verified root requests a scoped TEST batch through the backend service runtime',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', actor='U'+'2'.repeat(32), tenantId='01234567-89ab-4def-8123-123456789abc';
 const grantId='70000000-0000-4000-8000-000000000abc',codes=['c479e81f53','aebe5bdb8e','7167e04db6'];
 const now=Date.now(),expires=now+300000;
 const fields={action:'platform.root.mobilerun.llm-supervised.execute',idToken:'synthetic',tenantId,business:'fixture-shop',room:'fixture desk',codes};
 let calls=[],root=true,grantResult=true,uncertain=null;
 const build=(url)=>createPlatformHandler({allowedOrigins:new Set([origin]),publicSupabaseUrl:url,
  verifyIdentity:async()=>({lineUserId:actor,displayName:'fixture',issuedAtMs:now-1000,expiresAtMs:expires}),
  db:{rpc:async(name,args)=>{
   calls.push({name,args});
   if(name==='consume_api_rate_limit')return{data:true};
   if(name==='platform_is_super_admin')return{data:root};
   if(name==='platform_root_merchant_workbench_handoff'){
    assert.equal(args.p_actor,actor);assert.equal(args.p_slug,'fixture-shop');return{data:{}};
   }
   if(name==='platform_root_merchant_workbench_exchange')return{data:{}};
   if(name==='platform_mobilerun_llm_supervised_authorize'){
    assert.deepEqual(args,{p_business:'fixture-shop',p_session_hash:calls.find(c=>c.name==='platform_root_merchant_workbench_exchange').args.p_session_hash,
      p_tenant:tenantId,p_room:'fixture desk',p_codes:codes});
    return{data:grantResult?{grantId,count:3,expiresAt:new Date(expires).toISOString()}:null};
   }
   if(name==='platform_mobilerun_llm_supervised_confirm'){
    assert.equal(args.p_grant,grantId);
    if(args.p_code===uncertain)throw Error('synthetic ambiguous transport');
    return{data:{status:'confirmed',noticeQueued:true}};
   }
   assert.fail(name);
  }}});
 const handler=build('https://bmwhojszsnxliekkhrka.supabase.co');
 const send=(patch={},h=handler)=>h(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},body:JSON.stringify({...fields,...patch})}));
 const confirmations=()=>calls.filter(c=>c.name==='platform_mobilerun_llm_supervised_confirm').map(c=>c.args.p_code);
 root=false;assert.equal((await send()).status,403);root=true;
 assert.equal((await send({},build('https://production.invalid'))).status,404);
 for(const patch of [{codes:[]},{codes:[codes[0],codes[0]]},{recipient:'forged'},{grantId},{room:''}]) assert.equal((await send(patch)).status,400);
 assert.deepEqual(confirmations(),[]);
 grantResult=false;assert.equal((await send()).status,409);assert.deepEqual(confirmations(),[]);
 grantResult=true;calls=[];
 let res=await send();assert.equal(res.status,200);
 assert.deepEqual((await res.json()).data,{results:codes.map(code=>({code,status:'confirmed',noticeQueued:true}))});
 assert.deepEqual(confirmations(),codes);
 calls=[];uncertain=codes[1];res=await send();assert.equal(res.status,200);
 assert.deepEqual((await res.json()).data,{results:[{code:codes[0],status:'confirmed',noticeQueued:true},{code:codes[1],status:'unknown'},{code:codes[2],status:'not_attempted'}]});
 assert.deepEqual(confirmations(),codes.slice(0,2));
});

test('AC-513-EXEC-02 root relay panel exposes explicit batch execution separately from authorization',()=>{
 const fs=require('node:fs'),path=require('node:path');
 const ui=fs.readFileSync(path.join(__dirname,'../platform/mobilerun-settings.js'),'utf8');
 assert.match(ui,/授權並由後端確認與通知/);
 assert.match(ui,/request\(prefix\+'llm-supervised\.execute'/);
 assert.match(ui,/先核對實際預約與通知紀錄/);
 assert.match(ui,/request\(prefix\+'llm-supervised\.authorize'/);
});
