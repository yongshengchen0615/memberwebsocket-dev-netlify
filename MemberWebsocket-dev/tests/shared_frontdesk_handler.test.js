const {test}=require('node:test');
const assert=require('node:assert/strict');
const origin='https://app.example',user='U'+'a'.repeat(32),channel='32101';
const tenant='c37c3a8a-0c18-4dac-8d47-02e508cec964',booking='3030de04-77f0-40eb-804b-a3a53ec9e846';
const issued=Date.now();
const {createSharedFrontdeskHandler}=require('../supabase/functions/_shared/shared-frontdesk-handler.mjs');
const {sharedFrontdeskRoot,sharedFrontdeskMerchant}=require('../supabase/functions/_shared/shared-frontdesk-platform.mjs');
const request=(action,fields={},site=origin)=>new Request('https://edge.example/frontdesk-shared-api',{method:'POST',
 headers:{Origin:site,'Content-Type':'application/json'},body:JSON.stringify({action,...fields})});
const setup=(invoke,verify=async (token,audience)=>{
 assert.equal(token,'verified-fixture');assert.equal(audience,channel);return {lineUserId:user,issuedAtMs:issued,displayName:'Test staff'};
})=>{
 const calls=[];
 const handler=createSharedFrontdeskHandler({db:{rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='platform_shared_frontdesk_public')return {data:{enabled:true,liffId:channel+'-shared',loginChannelId:channel}};
  if(name==='consume_api_rate_limit')return {data:true};
  return invoke(name,args);
 }},allowedOrigins:new Set([origin]),verifyIdentity:verify});
 return {handler,calls};
};
test('shared portal projects safe settings and does not authenticate public visitors',async()=>{
 const {handler,calls}=setup(async()=>assert.fail('unexpected RPC'),async()=>assert.fail('public needs no token'));
 assert.equal((await handler(request('shared-frontdesk.public',{},'https://evil.example'))).status,403);
 assert.equal(calls.length,0);
 assert.deepEqual((await (await handler(request('shared-frontdesk.public'))).json()).data,{enabled:true,liffId:channel+'-shared',idlePolicyVersion:1});
});
test('shared apply uses only verified current LINE identity and does not grant stores',async()=>{
 const {handler}=setup(async(name,args)=>{
  assert.equal(name,'platform_shared_frontdesk_apply');
  assert.deepEqual(args,{p_actor:user,p_channel_id:channel,p_issuer:'https://access.line.me',
   p_display_name:'Test staff',p_issued_at:new Date(issued).toISOString()});
  return {data:{status:'pending',displayName:'Test staff'}};
 });
 const dto=await (await handler(request('shared-frontdesk.apply',{idToken:'verified-fixture',actor:'spoof',tenantId:tenant,status:'approved',canReview:true}))).json();
 assert.deepEqual(dto.data,{status:'pending',displayName:'Test staff'});
});
test('shared bookings and writes pass explicit slug plus server-selected actor; revoked store cannot mutate',async()=>{
 let permitted=false;
 const {handler,calls}=setup(async(name,args)=>{
  if(name==='platform_dispatch_booking'){assert.deepEqual(args,{p_tenant_id:tenant});return {data:true};}
  assert.equal(name,'platform_shared_frontdesk_request');
  assert.equal(args.p_slug,'shop-a');
  assert.equal(args.p_actor,user);
  assert.equal(args.p_channel_id,channel);
  assert.equal(Object.hasOwn(args,'p_tenant_id'),false);
  assert.equal(Object.hasOwn(args.p_body,'tenantId'),false);
  assert.equal(Object.hasOwn(args.p_body,'canConfirm'),false);
  if (!permitted) return {error:{message:'SHARED_FRONTDESK_STORE_FORBIDDEN'}};
  return {data:{booking:{id:booking},dispatchTenantId:tenant}};
 });
 const input={idToken:'verified-fixture',business:'shop-a',bookingId:booking,requestId:tenant,expectedUpdatedAt:new Date(issued).toISOString(),status:'confirmed',tenantId:'forged',canConfirm:true};
 const denied=await handler(request('shared-frontdesk.booking.update',input));
 assert.equal(denied.status,403);
 assert.equal(calls.some(x=>x.name==='platform_dispatch_booking'),false);
 permitted=true;
 const ok=await handler(request('shared-frontdesk.booking.update',input));
 assert.deepEqual((await ok.json()).data,{booking:{id:booking}});
 assert.equal(calls.filter(x=>x.name==='platform_dispatch_booking').length,1);
});
test('shared root configuration exposes only allowed input and merchant delegated accounts cannot set consent',async()=>{
 let calls=0;
 const db={rpc:async(name,args)=>{
  calls++;
  if (name==='platform_root_shared_frontdesk'){
   assert.deepEqual(args.p_body,{requestId:tenant,expectedVersion:1,loginChannelId:channel,liffId:channel+'-shared',enabled:true});
   return {error:{message:'PLATFORM_ROOT_REQUIRED'}};
  }
  assert.equal(name,'platform_shared_frontdesk_merchant_consent');
  assert.equal(args.p_tenant_id,tenant);
  assert.equal(args.p_enabled,true);
  return {data:{enabled:true,rootConfigured:true}};
 }};
 await assert.rejects(sharedFrontdeskRoot({db,actor:user,body:{action:'platform.root.frontdesk-shared.portal.save',
   requestId:tenant,expectedVersion:1,loginChannelId:channel,liffId:channel+'-shared',enabled:true,channelAccessToken:'never forward'}}),
   e=>e.status===403);
 const workspace={id:tenant,ownerLineUserId:user,features:{booking:true,frontdesk:true},capabilities:{dataPlaneVerified:true}};
 const actor='U'+'b'.repeat(32);
 assert.deepEqual(await sharedFrontdeskMerchant({db,actor,tenant:workspace,body:{action:'platform.frontdesk.shared-ops.get'}}),{canManage:false});
 await assert.rejects(sharedFrontdeskMerchant({db,actor,tenant:workspace,body:{action:'platform.frontdesk.shared-ops.save',enabled:true}}),e=>e.status===403);
 assert.deepEqual(await sharedFrontdeskMerchant({db,actor:user,tenant:workspace,body:{action:'platform.frontdesk.shared-ops.save',enabled:true}}),{canManage:true,enabled:true,rootConfigured:true});
 assert.equal(calls,2);
});
test('shared notification verification binds the own LINE subject and current route without projecting credentials',async()=>{
 let matching=false;
 const calls=[];
 const handle=createSharedFrontdeskHandler({allowedOrigins:new Set([origin]),
  verifyIdentity:async()=>({lineUserId:user,issuedAtMs:issued}),
  openNotificationCredentials:async(id,route)=>{assert.equal(id,tenant);assert.equal(route.key,'root:7');return {channelAccessToken:'sealed-token-only'};},
  fetchImpl:async(url,options)=>{
   assert.equal(url,'https://api.line.me/v2/bot/profile/'+user);
   assert.equal(options.headers.Authorization,'Bearer sealed-token-only');
   return Response.json({userId:matching?user:'U'+'b'.repeat(32)});
  },
  db:{rpc:async(name,args)=>{
   calls.push(name);
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_shared_frontdesk_public')return {data:{enabled:true,liffId:'32101-shared',loginChannelId:channel}};
   assert.equal(args.p_actor,user);
   assert.equal(args.p_slug,'shop-a');
   assert.equal(args.p_issuer,'https://access.line.me');
   if(name==='platform_shared_frontdesk_notification_route')
    return {data:{enabled:true,tenantId:tenant,recipientId:user,key:'root:7',oaId:'@frontdesk',envelope:{opaque:true}}};
   assert.equal(name,'platform_shared_frontdesk_notification_verify');
   assert.equal(args.p_source_key,'root:7');
   assert.equal(args.p_profile_user_id,user);
   return {data:{verified:true}};
  }},
 });
 const input={idToken:'verified-fixture',business:'shop-a',recipientId:'forged',key:'forged'};
 const denied=await (await handle(request('shared-frontdesk.notifications.verify',input))).json();
 assert.equal(denied.data.verified,false);
 assert.equal(denied.data.oaId,'@frontdesk');
 assert.equal(calls.includes('platform_shared_frontdesk_notification_verify'),false);
 matching=true;
 const success=await (await handle(request('shared-frontdesk.notifications.verify',input))).json();
 assert.deepEqual(success.data,{verified:true});
 assert.equal(JSON.stringify(success).includes('sealed-token-only'),false);
});

test('merchant source actions bind verified tenant and actor and leave delegation to database',async()=>{
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{version:23}};}};
 const rootBody={action:'platform.root.frontdesk-shared.source.save',requestId:booking,
  expectedVersion:22,tenantId:tenant,liffId:'untrusted',envelope:'untrusted'};
 await sharedFrontdeskRoot({db,actor:user,body:rootBody});
 assert.deepEqual(calls[0],{name:'platform_root_merchant_frontdesk_shared_source',
  args:{p_actor:user,p_action:'save',p_body:{requestId:booking,expectedVersion:22,tenantId:tenant}}});
 const workspace={id:tenant,ownerLineUserId:user,features:{booking:true,frontdesk:true},capabilities:{dataPlaneVerified:true}};
 const method={action:'platform.frontdesk.shared-ops.source.save',enabled:true,sourceVersion:23,displayName:'  B 店  ',displayNameVersion:0,tenantId:'untrusted'};
 const delegate='U'+'b'.repeat(32);
 await assert.rejects(sharedFrontdeskMerchant({db,actor:delegate,tenant:workspace,body:{...method,displayName:' '}}),e=>e.code==='MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID');
 await assert.rejects(sharedFrontdeskMerchant({db,actor:delegate,tenant:workspace,body:{...method,sourceVersion:undefined}}),e=>e.status===400);
 await sharedFrontdeskMerchant({db,actor:delegate,tenant:workspace,issuedAt:new Date(issued).toISOString(),body:{...method,actor:user}});
 assert.deepEqual(calls[1],{name:'platform_merchant_frontdesk_labeled_choice',
  args:{p_actor:delegate,p_tenant_id:tenant,p_issued_at:new Date(issued).toISOString(),
   p_action:'save',p_enabled:true,p_source_version:23,p_display_name:'B 店',p_display_name_version:0}});
 assert.equal(calls.length,2);
 await assert.rejects(sharedFrontdeskMerchant({db:{rpc:async()=>({error:{message:'BUSINESS_FORBIDDEN'}})},
   actor:delegate,tenant:workspace,body:method}),e=>e.status===403&&e.code==='BUSINESS_FORBIDDEN');
});

test('merchant-source notice names only the originating store and links to the selected entrance',()=>{
 const {sharedFrontdeskOperationsNotice}=require('../supabase/functions/booking-line-notifications/shared-frontdesk-notice.mjs');
 const result=sharedFrontdeskOperationsNotice({id:booking,attempt_count:1,message_text:'private job note'},{
  liffId:channel+'-local',business:'source-a',recipientId:user,bookingBusinessName:'商家 B',bookingId:booking,contact:'private data',
 });
 assert.match(result.message_text,/商家 B/);
 assert.doesNotMatch(result.message_text,/private/);
 assert.equal(result.frontdeskUri,'https://liff.line.me/'+channel+'-local?business=source-a');
 assert.doesNotMatch(result.frontdeskUri,/bookingId|contact/);
});

test('the shared booking editor uses the same normalized save wire contract',async()=>{
 const {handler,calls}=setup(async(name,args)=>{
  if(name==='platform_dispatch_booking')return {data:true};
  assert.equal(name,'platform_shared_frontdesk_request');
  assert.equal(args.p_action,'booking.edit.save');
  assert.equal(args.p_slug,'shop-b');
  assert.deepEqual(args.p_body.participants,[{position:1,technicianId:null,items:[{serviceId:booking,quantity:2}]}]);
  return {data:{changed:true,dispatchTenantId:tenant}};
 });
 const body={business:'shop-b',idToken:'verified-fixture',bookingId:booking,requestId:tenant,
  expectedUpdatedAt:new Date(issued).toISOString(),
  participants:[{position:1,technicianId:null,items:[{serviceId:booking,quantity:2}],actor:'untrusted'}]};
 const good=await handler(request('shared-frontdesk.booking.edit.save',body));
 assert.equal(good.status,200);
 assert.deepEqual((await good.json()).data,{changed:true});
 assert.equal(calls.filter(x=>x.name==='platform_dispatch_booking').length,1);
 const bad=await handler(request('shared-frontdesk.booking.edit.save',{...body,participants:[...body.participants,...body.participants]}));
 assert.equal(bad.status,400,'duplicate participants rejected before dispatch');
});

test('a reviewed source card adds the shop label to the local text, without granting a notify-only deep link',async()=>{
 const {sharedFrontdeskOperationsNotice}=await import('../supabase/functions/booking-line-notifications/shared-frontdesk-notice.mjs');
 const route={liffId:'32101-source',business:'shop-a',recipientId:user,bookingBusinessName:'B',
  reviewMessage:'【修改預約】\n預約日期：2099-01-01\n預約技師：測試',
  reviewTargetBusiness:'shop-b'};
 const job={id:tenant,recipient:user,event_key:'x',attempt_count:1};
 const reviewed=sharedFrontdeskOperationsNotice(job,route);
 assert.equal(reviewed.message_text,route.reviewMessage.replace('\n','\n商家：B\n'));
 assert.equal(reviewed.frontdeskTargetBusiness,'shop-b');
 const generic=sharedFrontdeskOperationsNotice(job,{...route,reviewMessage:null,reviewTargetBusiness:null});
 assert.equal(generic.frontdeskTargetBusiness,undefined);
 assert.doesNotMatch(generic.message_text,/2099|預約技師/);
});

test('a source can save its own desk label with a verified tenant and without updating route selection',async()=>{
 const {sharedFrontdeskMerchant}=await import('../supabase/functions/_shared/shared-frontdesk-platform.mjs');
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});return {data:{isSource:true,displayName:args.p_display_name}};}};
 const workspace={id:tenant,ownerLineUserId:user,features:{booking:true,frontdesk:true},capabilities:{dataPlaneVerified:true}};
 const body={action:'platform.frontdesk.shared-ops.source.label.save',enabled:true,
  sourceVersion:9,displayName:'  共用櫃檯 A  ',displayNameVersion:4,tenantId:booking};
 const payload={db,tenant:workspace,actor:user,issuedAt:new Date(issued).toISOString()};
 await assert.rejects(sharedFrontdeskMerchant({...payload,body:{...body,sourceVersion:2147483648}}),e=>e.status===400);
 await assert.rejects(sharedFrontdeskMerchant({...payload,body:{...body,displayName:'  '}}),e=>e.status===400);
 assert.equal(calls.length,0);
 assert.deepEqual(await sharedFrontdeskMerchant({...payload,body}),{canManage:true,isSource:true,displayName:'共用櫃檯 A'});
 assert.deepEqual(calls,[{name:'platform_merchant_frontdesk_labeled_choice',args:{
  p_actor:user,p_tenant_id:tenant,p_issued_at:payload.issuedAt,p_action:'label.save',
  p_enabled:null,p_source_version:9,p_display_name:'共用櫃檯 A',p_display_name_version:4
 }}]);
});

test('AC-FD-IDLE-SHARED: background requests cannot extend the server idle deadline',async()=>{
 const {handler,calls}=setup(async(name,args)=>{
  if(name==='platform_frontdesk_browser_idle_session')return {data:true};
  if(name==='platform_shared_frontdesk_request')return {data:{revision:1}};
  assert.fail('unexpected RPC '+name);
 });
 const response=await handler(request('shared-frontdesk.sync.status',{idToken:'verified-fixture',business:'shop-a',
  frontdeskIdle:{key:'b'.repeat(64),operation:'touch'}}));
 assert.equal(response.status,200);
 const gate=calls.find(x=>x.name==='platform_frontdesk_browser_idle_session');
 assert.equal(gate?.args.p_operation,'check');
 assert.equal(gate.args.p_channel,channel);
 assert.equal(gate.args.p_actor,user);
});

test('shared review entries use a verified association and sanitize the destination',async()=>{
 let candidate='https://waiting.example.test/review', selected;
 const {handler,calls}=setup(async(name,args)=>{
  assert.equal(name,'platform_shared_frontdesk_review_entry');
  assert.equal(args.p_actor,user);
  assert.equal(args.p_slug,selected);
  assert.equal(args.p_channel_id,channel);
  return {data:{staff:{status:'suspended'},stores:[],pendingRedirectUrl:candidate}};
 });
 selected='shop-a';
 const body={idToken:'verified-fixture',reviewBusiness:selected};
 const read=async()=> (await (await handler(request('shared-frontdesk.bootstrap',body))).json()).data;
 assert.equal((await read()).pendingRedirectUrl,'https://waiting.example.test/review');
 candidate='https://waiting.example.test/frontdesk-shared/';
 assert.equal(Object.hasOwn(await read(),'pendingRedirectUrl'),false);
 const before=calls.length;
 assert.equal((await handler(request('shared-frontdesk.apply',body))).status,400);
 assert.equal(calls.length,before);
});
