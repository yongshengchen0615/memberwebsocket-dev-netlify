const test=require('node:test');
const assert=require('node:assert/strict');

async function makeFixture({root=false,applicant=false}={}){
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const db={rpc:async(name,args)=>{calls.push({name,args});
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_is_super_admin')return {data:root};
   if(name==='platform_root_admin_line_assignments')return {data:[]};
   if(name==='platform_root_notification_recipient_logins')return {data:[]};
   if(name==='platform_list_tenants')return {data:[]};
   return {error:{message:'unexpected RPC: '+name}};
 }};
 const identity={lineUserId:'U'+'1'.repeat(32),displayName:'fixture',issuedAtMs:Date.now()-1000};
 const handler=createPlatformHandler({db,verifyIdentity:async()=>identity,
   verifyApplicantIdentity:async()=>identity,allowedOrigins:new Set(),encryptionKey:async()=>new Uint8Array(32)});
 const call=async(action,payload={})=>{
   const response=await handler(new Request('https://local.test',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,idToken:'synthetic',...payload})
   }));
   return {status:response.status,body:await response.json()};
 };
 return {call,calls};
}

test('AC-001: anonymous/non-root cannot list root-managed LINE assignments',async()=>{
 const f=await makeFixture();
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,403);
 assert.equal(res.body.error?.code,'PLATFORM_ADMIN_REQUIRED');
 assert.ok(!f.calls.some(item=>item.name==='platform_root_admin_line_assignments'));
});
test('AC-003: root can read sanitized assignment summary',async()=>{
 const f=await makeFixture({root:true});
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,200);
 assert.deepEqual(res.body.data.assignments,[]);
 assert.ok(!JSON.stringify(res).includes('channelAccessToken'));
});
test('AC-004: malformed root setup rejected before credential or data access',async()=>{
 const f=await makeFixture({root:true});
 for(const input of [
  {adminChannelId:'invalid',notificationMode:'disabled'},
  {adminChannelId:'2011234567',notificationMode:'custom',notificationChannelId:'oops'},
  {adminChannelId:'2011234567',notificationMode:'disabled',notificationChannelId:'2019876543'},
 ]){
  const res=await f.call('platform.root.admin-line.save',{
   tenantId:'00000000-0000-4000-8000-000000000001',
   requestId:'00000000-0000-4000-8000-000000000002',
   expectedVersion:1,...input
  });
  assert.equal(res.status,400);
 }
 assert.ok(!f.calls.some(c=>c.name==='platform_list_tenants'));
});
test('AC-005: merchant cannot submit any staged admin LIFF configuration, even valid-shaped values',async()=>{
 const f=await makeFixture();
 for(const adminLiffId of ['invalid','https://example.org','2012345678-no valid']) {
  const res=await f.call('platform.assigned-liff.confirm',{
   requestId:'00000000-0000-4000-8000-000000000002',
   expectedVersion:1,adminLiffId
  });
  assert.equal(res.status,403);
  assert.equal(res.body.error?.code,'PLATFORM_ROOT_LINE_MANAGED');
 }
 assert.ok(!f.calls.some(c=>c.name==='platform_confirm_assigned_admin_liff'));
});
test('AC-006: root management does not require or change merchant LINE identity at bootstrap',async()=>{
 const f=await makeFixture({root:false});
 const res=await f.call('platform.root.admin-line.assignments');
 assert.equal(res.status,403);
 assert.ok(f.calls.every(c=>!['platform_save_my_line','platform_save_shared_login_for_merchant'].includes(c.name)));
});

test('AC-003/006: real AES-GCM envelope is sent only to root RPC, while staged Channel leaves the live Login unchanged',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[];
 const id='00000000-0000-4000-8000-000000000111';
 const existing={
  id,name:'測試商家',slug:'test-merchant',owner_line_user_id:'U'+'2'.repeat(32),
  status:'active',version:7,expires_at:null,credentials_configured:false,
  line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},
  module_line:{},features:{booking:true,membership:true,points:false,events:false,
   calendar:false,integrations:false,testing:false,usage:false,frontdesk:false}
 };
 const key=Buffer.alloc(32,42).toString('base64');
 let sealed=null;
 const db={rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='consume_api_rate_limit')return {data:true};
  if(name==='platform_is_super_admin')return {data:true};
  if(name==='platform_list_tenants')return {data:[existing]};
  if(name==='platform_root_configure_admin_line'){
    sealed=args.p_envelope;
    assert.equal(args.p_tenant_id,id);
    assert.equal(args.p_login_channel_id,'2012905119');
    assert.equal(args.p_notification_channel_id,'2999999999');
    assert.ok(sealed?.iv&&sealed?.data);
    assert.ok(!JSON.stringify(sealed).includes('secret-token'));
    return {data:{...existing,version:8}};
  }
  assert.fail('unexpected rpc: '+name);
 }};
 const handler=createPlatformHandler({
  db,verifyIdentity:async()=>({lineUserId:'U'+'1'.repeat(32),
   displayName:'root',issuedAtMs:Date.now()-1000}),
  allowedOrigins:new Set(),encryptionKey:async()=>key,
  fetchImpl:async(url)=>{assert.equal(url,'https://api.line.me/v2/oauth/verify');
   return Response.json({client_id:'2999999999',expires_in:3600});}
 });
 const credential='secret-token-that-is-long-enough';
 const response=await handler(new Request('https://local.test',{
  method:'POST',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({action:'platform.root.admin-line.save',idToken:'test',
   tenantId:id,requestId:'00000000-0000-4000-8000-000000000112',
   expectedVersion:7,adminChannelId:'2012905119',
   notificationMode:'custom',notificationChannelId:'2999999999',channelAccessToken:credential})
 }));
 const data=await response.json();
 assert.equal(response.status,200,JSON.stringify(data));
 assert.equal(data.data.tenant.line.adminChannelId,'2010791619','staging must not switch live Login');
 assert.ok(!JSON.stringify(data).includes(credential));
 assert.ok(!JSON.stringify(data).includes(sealed.data));
 assert.equal(calls.filter(c=>c.name==='platform_root_configure_admin_line').length,1);
 const {openCredentials}=await import('../supabase/functions/_shared/platform-crypto.mjs');
 assert.deepEqual(await openCredentials(id+':booking:notify:admin',sealed,key),{channelAccessToken:credential});
});

test('AC-003 negative: LINE token for another Messaging Channel never reaches a privileged write',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const id='00000000-0000-4000-8000-000000000111';
 const calls=[];
 const handler=createPlatformHandler({
  db:{rpc:async(name,args)=>{calls.push(name);
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_is_super_admin')return {data:true};
   if(name==='platform_list_tenants')return {data:[{id,version:1,features:{booking:true},
    line_config:{adminChannelId:'2010791619'},module_line:{}}]};
   assert.fail('unexpected privileged write '+name);
  }},
  verifyIdentity:async()=>({lineUserId:'U'+'1'.repeat(32),issuedAtMs:Date.now()-1000}),
  allowedOrigins:new Set(),encryptionKey:async()=>Buffer.alloc(32,42).toString('base64'),
  fetchImpl:async()=>Response.json({client_id:'different-channel',expires_in:3600})
 });
 const response=await handler(new Request('https://local.test',{method:'POST',
  headers:{'Content-Type':'application/json'},
  body:JSON.stringify({action:'platform.root.admin-line.save',idToken:'test',tenantId:id,
   requestId:'00000000-0000-4000-8000-000000000112',expectedVersion:1,
   adminChannelId:'2012905119',notificationMode:'custom',notificationChannelId:'2999999999',
   channelAccessToken:'secret-token-that-is-long-enough'})
 }));
 assert.equal(response.status,400);
 assert.equal((await response.json()).error.code,'LINE_NOTIFICATION_INVALID');
 assert.ok(!calls.includes('platform_root_configure_admin_line'));
});

test('AC-002: canonical LIFF Endpoints use only pinned test/production deployment origins',async()=>{
 const {canonicalMerchantAdminEndpoint}=await import('../supabase/functions/_shared/platform-auth.mjs');
 const testUrl=new URL(canonicalMerchantAdminEndpoint('https://bmwhojszsnxliekkhrka.supabase.co','shop-1'));
 assert.equal(testUrl.origin,'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app');
 assert.equal(testUrl.pathname,'/admin/');
 assert.equal(testUrl.searchParams.get('business'),'shop-1');
 const productionUrl=new URL(canonicalMerchantAdminEndpoint('https://dbuquirnaskrwcamdxki.supabase.co','shop-1'));
 assert.equal(productionUrl.origin,'https://memberwebsocket-dev-netlify.netlify.app');
 assert.notEqual(productionUrl.origin,testUrl.origin);
 assert.throws(()=>canonicalMerchantAdminEndpoint('https://untrusted.example','shop-1'),{code:'CANONICAL_ENDPOINT_UNAVAILABLE'});
 assert.throws(()=>canonicalMerchantAdminEndpoint('https://bmwhojszsnxliekkhrka.supabase.co','../other?business=x'),{code:'CANONICAL_ENDPOINT_UNAVAILABLE'});
});

test('AC-885-008 relay settings RPCs are TEST-only and require the current platform root',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const tenant='00000000-0000-4000-8000-000000000111', actor='U'+'1'.repeat(32);
 const testUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 const calls=[];
 const run=async (url,root,action,input={})=>{
  const handler=createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{
    calls.push({name,args});
    if(name==='consume_api_rate_limit')return {data:true};
    if(name==='platform_is_super_admin')return {data:root};
    if(name==='platform_mobilerun_save_enabled_route')return {data:{activation:{state:'active'}}};
    if(name==='platform_mobilerun_desk_settings')return {data:{chat:args.p_chat,menu:args.p_menu,limit:args.p_limit,revision:tenant}};
    if(name==='platform_mobilerun_llm_hourly_settings')return {data:{enabled:args.p_enabled,revision:'00000000-0000-4000-8000-000000000222',intervalMinutes:60}};
    if(name==='platform_mobilerun_save_route_switch')return {data:{mode:args.p_enabled?'dedicated':'off',names:args.p_names,activation:{enabled:args.p_enabled}}};
    if(name==='platform_mobilerun_delivery_controls')return {data:{quota:{unlimited:false,remaining:2,reserved:1,available:1,revision:tenant},
     forceAllRooms:{enabled:false,revision:null,eligibleRooms:1}}};
    if(name==='platform_mobilerun_quota_settings')return {data:{unlimited:false,remaining:2,reserved:1,available:1,revision:tenant}};
    if(name==='platform_mobilerun_route_settings')return {data:{mode:'dedicated',names:['驗收櫃檯']}};
    if(name==='platform_mobilerun_activate_confirmed_shop')return {data:true};
    if(name==='platform_mobilerun_activate_shop')return {data:args.p_enabled};
    if(name==='platform_mobilerun_route_reports')return {data:{rows:[],hasMore:false}};
    return {error:{message:'unexpected rpc'}};
   }}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({action,idToken:'synthetic',...input})}));
 };
 const save='platform.root.mobilerun.settings.save';
 const payload={tenantId:tenant,mode:'dedicated',epoch:null,revision:null,names:['驗收櫃檯'],confirmRecipients:true};
 assert.equal((await run(testUrl,false,save,payload)).status,403);
 assert.equal((await run('https://production.fixture.test',true,save,payload)).status,404);
 assert.equal((await run(testUrl,true,save,{...payload,names:['測試','測試']})).status,400);
 assert.equal((await run(testUrl,true,save,{...payload,mode:'unknown'})).status,400);
 assert.equal((await run(testUrl,true,save,{...payload,confirmRecipients:false})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_route_settings'));
 const saved=await run(testUrl,true,save,payload);
 assert.equal(saved.status,200);
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_route_settings',args:{p_actor:actor,p_tenant:tenant,p_action:'save',p_mode:'dedicated',p_epoch:null,p_revision:null,p_names:['驗收櫃檯']}});
 const saveEnabled='platform.root.mobilerun.settings.saveEnabled';
 const singleSave={tenantId:tenant,epoch:null,revision:null,names:['驗收櫃檯']};
 assert.equal((await run(testUrl,false,saveEnabled,singleSave)).status,403);
 assert.equal((await run('https://production.fixture.test',true,saveEnabled,singleSave)).status,404);
 assert.equal((await run(testUrl,true,saveEnabled,{...singleSave,names:['A','A']})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_save_enabled_route'));
 assert.equal((await run(testUrl,true,saveEnabled,singleSave)).status,200);
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_save_enabled_route',args:{p_actor:actor,p_tenant:tenant,p_epoch:null,p_revision:null,p_names:['驗收櫃檯']}});
 const explicit={...singleSave,enabled:false};
 assert.equal((await run(testUrl,false,saveEnabled,explicit)).status,403);
 assert.equal((await run('https://production.fixture.test',true,saveEnabled,explicit)).status,404);
 assert.equal((await run(testUrl,true,saveEnabled,{...explicit,enabled:'false'})).status,400);
 assert.equal((await run(testUrl,true,saveEnabled,{...explicit,enabled:null})).status,400);
 assert.equal((await run(testUrl,true,saveEnabled,{...explicit,enabled:true,names:[]})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_save_route_switch'));
 const disabled=await run(testUrl,true,saveEnabled,explicit);
 assert.equal(disabled.status,200);
 assert.deepEqual(await disabled.json(),{ok:true,data:{mode:'off',names:['驗收櫃檯'],activation:{enabled:false}}});
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_save_route_switch',args:{p_actor:actor,p_tenant:tenant,p_epoch:null,p_revision:null,p_names:['驗收櫃檯'],p_enabled:false}});
 const bind='platform.root.mobilerun.settings.confirmSource';
 const source={tenantId:tenant,epoch:tenant,revision:tenant,chat:'驗收櫃檯',officialAccountId:'@synthetic123',confirmIdentity:true};
 assert.equal((await run(testUrl,true,bind,source)).status,404,'no separate source-identity approval action');
 const desk='platform.root.mobilerun.settings.desk';
 const settings={tenantId:tenant,chat:'測試入口',menu:'測試按鈕',limit:8,revision:null};
 assert.equal((await run(testUrl,false,desk,settings)).status,403);
 assert.equal((await run('https://production.fixture.test',true,desk,settings)).status,404);
 for(const bad of [{chat:'a\nb'},{menu:null},{menu:'https://example.test'},{limit:0},{limit:3.1},{limit:2147483648},{revision:'bad'}])
  assert.equal((await run(testUrl,true,desk,{...settings,...bad})).status,400);
 assert.equal((await run(testUrl,true,desk,settings)).status,200);
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_desk_settings',args:{p_actor:actor,p_tenant:tenant,p_revision:null,p_chat:'測試入口',p_menu:'測試按鈕',p_limit:8}});
 const hourly='platform.root.mobilerun.settings.hourly';
 const hourlyInput={tenantId:tenant,enabled:true,revision:tenant};
 assert.equal((await run(testUrl,false,hourly,hourlyInput)).status,403);
 assert.equal((await run('https://production.fixture.test',true,hourly,hourlyInput)).status,404);
 for(const bad of [{...hourlyInput,enabled:'true'},{...hourlyInput,revision:null}]){
  assert.equal((await run(testUrl,true,hourly,bad)).status,400);
 }
 assert.equal((await run(testUrl,true,hourly,hourlyInput)).status,200);
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_llm_hourly_settings',args:{p_actor:actor,p_action:'save',p_enabled:true,p_revision:tenant}});
 const quota='platform.root.mobilerun.quota';
 const topup={tenantId:tenant,operation:'increase',value:2,revision:tenant};
 assert.equal((await run(testUrl,false,quota,topup)).status,403);
 assert.equal((await run('https://production.fixture.test',true,quota,topup)).status,404);
 assert.equal((await run(testUrl,true,quota,{...topup,value:-1})).status,400);
 assert.equal((await run(testUrl,true,quota,{...topup,value:2.5})).status,400);
 assert.equal((await run(testUrl,true,quota,{...topup,revision:'bad'})).status,400);
 for(const [operation,value] of [['set',2],['topup',2],['increase',0],['decrease',0],['decrease',-1],['unlimited-on',1],['unlimited-off',1],['increase',2147483648]]) {
   assert.equal((await run(testUrl,true,quota,{...topup,operation,value})).status,400);
 }
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_quota_settings'));
 assert.equal((await run(testUrl,true,quota,topup)).status,200);
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_quota_settings',args:{p_actor:actor,p_tenant:tenant,p_action:'increase',p_value:2,p_expected_revision:tenant}});
 for(const [operation,value] of [['decrease',2],['unlimited-on',0],['unlimited-off',0]]) {
   assert.equal((await run(testUrl,true,quota,{...topup,operation,value})).status,200);
   assert.equal(calls.at(-1).args.p_action,operation);
 }
 const readQuota=await run(testUrl,true,'platform.root.mobilerun.settings.read',{tenantId:tenant,includeQuota:true});
 assert.equal(readQuota.status,200);
 const controls=(await readQuota.json()).data;
 assert.deepEqual(controls.forceAllRooms,{enabled:false,revision:null,eligibleRooms:1});
 assert.deepEqual(calls.at(-1),{name:'platform_mobilerun_delivery_controls',args:{p_actor:actor,p_tenant:tenant}});
 assert.deepEqual(controls.quota,{unlimited:false,remaining:2,reserved:1,available:1,revision:tenant});
 const results=await run(testUrl,true,'platform.root.mobilerun.reports',{tenantId:tenant,chat:'驗收櫃檯'});
 assert.equal(results.status,200);
 assert.deepEqual(await results.json(),{ok:true,data:{rows:[],hasMore:false}});
 const activate='platform.root.mobilerun.settings.activation';
 const params={tenantId:tenant,enabled:true,epoch:tenant,revision:tenant};
 assert.equal((await run(testUrl,false,activate,params)).status,403);
 assert.equal((await run('https://production.fixture.test',true,activate,params)).status,404);
 assert.equal((await run(testUrl,true,activate,{...params,revision:null})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_activate_shop'),'saving rooms never activates dispatch');
 assert.equal((await run(testUrl,true,activate,params)).status,200);
 assert.deepEqual(calls.findLast(x=>x.name==='platform_mobilerun_activate_shop').args,
  {p_actor:actor,p_tenant:tenant,p_enabled:true,p_expected_epoch:tenant,p_expected_revision:tenant});
 assert.equal((await run(testUrl,false,activate,{...params,confirmRecipients:true})).status,403);
 assert.equal((await run('https://production.fixture.test',true,activate,{...params,confirmRecipients:true})).status,404);
 assert.equal((await run(testUrl,true,activate,{...params,confirmRecipients:'true'})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_activate_confirmed_shop'));
 assert.equal((await run(testUrl,true,activate,{...params,confirmRecipients:true})).status,200);
 assert.deepEqual(calls.findLast(x=>x.name==='platform_mobilerun_activate_confirmed_shop').args,
  {p_actor:actor,p_tenant:tenant,p_expected_epoch:tenant,p_expected_revision:tenant,p_confirm_recipients:true});
 assert.equal(calls.at(-1).args?.p_action,'read','read confirmed settings after toggling');
});

test('AC-IDLE-FLP-ADMIN-002: platform ordinary merchant role marker requires real authority; verified root API remains exempt',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');const actor='U'+'2'.repeat(32),tenantId='10000000-0000-4000-8000-000000000002',key='a'.repeat(64),calls=[];let grant=true,active=true;
 const tenant={id:tenantId,slug:'shop-a',name:'合成',owner_line_user_id:actor,status:'active',runtime_schema:'business_'+tenantId.replaceAll('-',''),isolation_verified_at:'2026-01-01',isolation_version:'business-v1-20261019',features:{},line_config:{},portal_idle_policy:{member:null,admin:3}};
 const db={rpc:async(name,args)=>{calls.push({name,args});if(name==='platform_business_context')return{data:tenant};if(name==='consume_api_rate_limit'||name==='platform_is_super_admin')return{data:true};if(name==='platform_merchant_setting_context')return{data:grant?{tenant}:null};if(name==='platform_portal_idle_session')return{data:active};if(name==='platform_root_admin_line_assignments'||name==='platform_root_notification_recipient_logins'||name==='platform_list_tenants')return{data:[]};throw Error(name);}};
 const handler=createPlatformHandler({db,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),verifyApplicantIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),trustedAdminChannelId:async()=> '2010791619',encryptionKey:async()=>new Uint8Array(32)});
 const call=async(action,payload={})=>{const response=await handler(new Request('https://fixture.local',{method:'POST',body:JSON.stringify({action,idToken:'fixture',...payload})}));return{status:response.status,body:await response.json()};};
 const begin=await call('platform.admin.idle',{business:'shop-a',portalIdle:{key,operation:'begin'}});assert.equal(begin.status,200);assert.equal(calls.find(x=>x.name==='platform_portal_idle_session').args.p_tenant_id,tenantId);
 grant=false;const denied=await call('platform.admin.idle',{business:'shop-a',portalIdle:{key,operation:'touch'}});assert.equal(denied.status,403);assert.equal(calls.filter(x=>x.name==='platform_portal_idle_session').length,1);
 grant=true;active=false;const expired=await call('platform.admin.idle',{business:'shop-a',portalIdle:{key,operation:'check'}});assert.equal(expired.status,401);assert.equal(expired.body.error.code,'PORTAL_IDLE_EXPIRED');
 const root=await call('platform.root.admin-line.assignments');assert.equal(root.status,200,JSON.stringify({root,calls}));assert.equal(calls.filter(x=>x.name==='platform_portal_idle_session').length,2);
});

test('AC-IDLE-FLP-ADMIN-003: implicit single owner uses same configured idle gate as selected merchant',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const actor='U'+'2'.repeat(32),tenantId='10000000-0000-4000-8000-000000000002',key='a'.repeat(64),calls=[];
 const tenant={id:tenantId,slug:'shop-a',name:'合成',owner_line_user_id:actor,status:'active',runtime_schema:'business_'+tenantId.replaceAll('-',''),isolation_verified_at:'2026-01-01',isolation_version:'business-v1-20261019',features:{membership:true,points:false,events:false,calendar:false,booking:false,integrations:false,testing:false,usage:false},credentials_configured:true,line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin',memberChannelId:'2010787602',memberLiffId:'2010787602-member',messagingChannelId:'2010123456'},portal_idle_policy:{member:null,admin:3}};
 let active=false, qualified=true, ambiguous=false, hasApplication=true, hasPolicy=true;
 const db={rpc:async(name,args)=>{calls.push({name,args});
  if(name==='platform_business_context')return{data:tenant};
  if(name==='consume_api_rate_limit'||name==='platform_is_super_admin')return{data:true};
  if(name==='platform_my_application'||name==='platform_my_merchant_context'){
   if(ambiguous)return{error:{message:'PLATFORM_BUSINESS_SELECTION_REQUIRED'}};
   if(name==='platform_my_merchant_context'&&!qualified)return{error:{message:'TENANT_REAUTH_REQUIRED'}};
   return{data:hasApplication?{status:'approved',slug:tenant.slug,qualificationId:tenantId,tenant:{...tenant,portal_idle_policy:hasPolicy?tenant.portal_idle_policy:{member:null,admin:null}}}:null};
  }
  if(name==='platform_merchant_setting_context')return{data:{tenant,permissions:{memberLineSettings:true},owner:true}};
  if(name==='platform_portal_idle_session')return{data:active};
  if(['platform_save_my_line_for_merchant','platform_save_notification_route_for_merchant'].includes(name))return{data:tenant};
  if(name==='platform_root_admin_line_assignments'||name==='platform_root_notification_recipient_logins'||name==='platform_list_tenants')return{data:[]};
  throw Error(name);
 }};
 const handler=createPlatformHandler({db,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),verifyApplicantIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),trustedAdminChannelId:async()=> '2010791619',encryptionKey:async()=>new Uint8Array(32)});
 const call=async(action,payload={})=>{const response=await handler(new Request('https://fixture.local',{method:'POST',body:JSON.stringify({action,idToken:'fixture',...payload})}));return{status:response.status,body:await response.json()};};
 const portalIdle={key,operation:'check'}, params={portalIdle,requestId:tenantId,expectedVersion:1};
 const writes=[['platform.line.save',{line:tenant.line_config,credentials:{}},'platform_save_my_line_for_merchant'],['platform.notifications.save',{feature:'membership',purpose:'member',mode:'disabled'},'platform_save_notification_route_for_merchant']];
 for(const [action,extra] of [['platform.application.bootstrap',{}],...writes]){
  const expired=await call(action,{...params,...extra});assert.equal(expired.status,401,action);assert.equal(expired.body.error.code,'PORTAL_IDLE_EXPIRED');
  const omitted=await call(action,{requestId:tenantId,expectedVersion:1,...extra});assert.equal(omitted.status,401,action);assert.equal(omitted.body.error.code,'PORTAL_IDLE_REQUIRED');
 }
 assert.ok(!calls.some(c=>c.name.startsWith('platform_save_')),'expired and omitted writes must never reach storage');
 assert.equal((await call('platform.application.bootstrap',{business:'shop-a',portalIdle})).status,401);
 assert.equal((await call('platform.application.bootstrap')).body.error.code,'PORTAL_IDLE_REQUIRED');
 assert.ok(calls.filter(c=>c.name==='platform_portal_idle_session').every(c=>c.args.p_tenant_id===tenantId&&c.args.p_role==='admin'&&c.args.p_operation==='check'));
 active=true;const valid=await call('platform.application.bootstrap',{portalIdle});assert.equal(valid.status,200);assert.equal(valid.body.data.tenant.id,tenantId);assert.equal(valid.body.data.tenant.portal_idle_policy,undefined);
 for(const [action,extra,rpc] of writes){
  const first=await call(action,{...params,...extra});assert.equal(first.status,200,JSON.stringify(first.body));
  const original=calls.findLast(c=>c.name===rpc).args;
  const second=await call(action,{...params,...extra,portalIdle:{key:'c'.repeat(64),operation:'check'}});assert.equal(second.status,200,JSON.stringify(second.body));
  const replay=calls.findLast(c=>c.name===rpc).args;assert.equal(replay.p_payload_hash,original.p_payload_hash);
  assert.equal(replay.p_tenant_id,tenantId);assert.equal(replay.p_actor,actor);
  assert.ok(!JSON.stringify(replay).includes('portalIdle')&&!JSON.stringify(replay).includes('c'.repeat(64)),'marker never becomes business payload or hash input');
 }
 qualified=false;assert.notEqual((await call('platform.application.bootstrap',{portalIdle})).status,200);
 qualified=true;ambiguous=true;assert.notEqual((await call('platform.application.bootstrap',{portalIdle})).status,200);
 ambiguous=false;hasPolicy=false;assert.equal((await call('platform.application.bootstrap')).status,200);
 hasApplication=false;assert.equal((await call('platform.application.bootstrap')).status,200);
 active=false;assert.equal((await call('platform.root.admin-line.assignments')).status,200);
 assert.equal(calls.filter(c=>c.name.startsWith('platform_save_')).length,4,'only four explicitly valid writes reached storage');
});

test('AC-IDLE-FLP-IDENTITY-007: ordinary platform idle claim exposes only verified same-scope conflict after current operator authorization',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs'),actor='U'+'3'.repeat(32),owner='U'+'2'.repeat(32),tenantId='10000000-0000-4000-8000-000000000002',calls=[];
 const tenant={id:tenantId,slug:'shop-a',name:'合成',owner_line_user_id:owner,status:'active',runtime_schema:'business_'+tenantId.replaceAll('-',''),isolation_verified_at:'2026-01-01',isolation_version:'business-v1-20261019',features:{},line_config:{},portal_idle_policy:{member:null,admin:3}};
 let granted=false,changed=true,active=false;
 const db={rpc:async(name,args)=>{calls.push({name,args});
  if(name==='platform_business_context')return{data:tenant};
  if(name==='consume_api_rate_limit')return{data:true};
  if(name==='platform_operator_authorization')return{data:granted?{tenant}:null};
  if(name==='platform_portal_idle_session')return{data:active};
  if(name==='platform_portal_idle_identity_changed')return{data:changed};
  throw Error(name);
 }};
 const handler=createPlatformHandler({db,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),verifyApplicantIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),trustedAdminChannelId:async()=> '2010791619',encryptionKey:async()=>new Uint8Array(32)});
 const call=async(operation,key='a'.repeat(64))=>{const response=await handler(new Request('https://fixture.local',{method:'POST',body:JSON.stringify({action:'platform.admin.idle',idToken:'fixture',business:'shop-a',portalIdle:{key,operation}})}));return{status:response.status,body:await response.json()};};
 assert.equal((await call('begin')).status,403);assert.ok(!calls.some(c=>c.name==='platform_portal_idle_identity_changed'));
 granted=true;const conflict=await call('begin');assert.equal(conflict.status,409);assert.equal(conflict.body.error.code,'IDLE_IDENTITY_CHANGED');assert.ok(!JSON.stringify(conflict.body).includes(owner));
 assert.equal(calls.find(c=>c.name==='platform_portal_idle_identity_changed').args.p_actor,actor);
 changed=false;assert.equal((await call('begin')).status,401);const before=calls.filter(c=>c.name==='platform_portal_idle_identity_changed').length;
 assert.equal((await call('check')).status,401);assert.equal(calls.filter(c=>c.name==='platform_portal_idle_identity_changed').length,before);
 active=true;assert.equal((await call('begin','b'.repeat(64))).status,200);
});

// AC-895-R4 independent merchant switch. No real services.
{
const tenantId='00000000-0000-4000-8000-000000000111',actor='U'+'1'.repeat(32);
const revision='00000000-0000-4000-8000-000000000112',previous='00000000-0000-4000-8000-000000000113';
const testUrl='https://bmwhojszsnxliekkhrka.supabase.co';
const write={tenantId,enabled:true,revision:null};
async function invoke(input,{root=true,url=testUrl,ack=null,legacy=false}={}){
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const calls=[];
  const handler=createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),
    verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
    db:{rpc:async(name,args)=>{
      if(name==='consume_api_rate_limit')return {data:true};
      if(name==='platform_is_super_admin')return {data:root};
      calls.push({name,args});
      if(legacy&&name==='platform_mobilerun_route_settings')return {data:{mode:'off',names:[]}};
      if(legacy&&name==='platform_mobilerun_delivery_controls')return {error:{code:'PGRST202'}};
      if(legacy&&name==='platform_mobilerun_quota_settings'&&args.p_action==='read')return {data:{available:3}};
      if(name==='platform_mobilerun_force_all_rooms')return {data:ack??{enabled:args.p_enabled,revision,eligibleRooms:1}};
      throw Error('unexpected settings side effect');
    }}});
  const response=await handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action:'platform.root.mobilerun.settings.forceAllRooms',idToken:'synthetic',...input})}));
  return {status:response.status,calls,body:await response.json()};
}
test('AC-895-R4-01 independent root save carries no route or quota writes',async()=>{
  const a=await invoke(write);
  assert.equal(a.status,200);
  assert.deepEqual(a.calls,[{name:'platform_mobilerun_force_all_rooms',args:{p_actor:actor,p_tenant:tenantId,p_enabled:true,p_expected_revision:null}}]);
  assert.deepEqual(a.body.data,{enabled:true,revision,eligibleRooms:1});
});
test('AC-895-R4-02 non-root is denied before settings writes',async()=>{
  const a=await invoke(write,{root:false});assert.equal(a.status,403);assert.deepEqual(a.calls,[]);
});
test('AC-895-R4-03 non-TEST environment stays disabled',async()=>{
  const a=await invoke(write,{url:'https://fixture.test'});assert.equal(a.status,404);assert.deepEqual(a.calls,[]);
});
test('AC-895-R4-04 require explicit boolean, tenant and valid revision',async()=>{
  for(const patch of [{revision:undefined},{enabled:undefined},{enabled:1},{enabled:'false'},{tenantId:null},{revision:'unknown'}]){
    const a=await invoke({...write,...patch});assert.equal(a.status,400);assert.deepEqual(a.calls,[]);
  }
});

test('AC-895-R4-05 explicitly disabling preserves the expected revision and uses one write',async()=>{
  const a=await invoke({tenantId,enabled:false,revision:previous});
  assert.equal(a.status,200);
  assert.deepEqual(a.calls,[{name:'platform_mobilerun_force_all_rooms',args:{p_actor:actor,p_tenant:tenantId,p_enabled:false,p_expected_revision:previous}}]);
  assert.deepEqual(a.body.data,{enabled:false,revision,eligibleRooms:1});
});
test('AC-895-R4-06 mismatched or incomplete save acknowledgement requires reread',async()=>{
  for(const ack of [{enabled:false,revision,eligibleRooms:2},{enabled:true},{enabled:true,revision:'unknown',eligibleRooms:1},{enabled:true,revision,eligibleRooms:-1},{enabled:true,revision,eligibleRooms:21}]){
    const a=await invoke(write,{ack});assert.equal(a.status,409);assert.equal(a.calls.length,1);
  }
});
test('AC-895-R4-10 older DB can still return quota without inventing a switch state',async()=>{
  const a=await invoke({action:'platform.root.mobilerun.settings.read',tenantId,includeQuota:true},{legacy:true});
  assert.equal(a.status,200);
  assert.deepEqual(a.body.data,{mode:'off',names:[],quota:{available:3},forceAllRooms:null});
  assert.deepEqual(a.calls.map(c=>c.name),['platform_mobilerun_route_settings','platform_mobilerun_delivery_controls','platform_mobilerun_quota_settings']);
});
}

test('AC516-API: TEST root can round-trip a global schedule; no fallback save, stale success or silent all-day reset',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const tenantId='00000000-0000-4000-8000-000000000111',actor='U'+'1'.repeat(32);
 const revision='00000000-0000-4000-8000-000000000222',next='00000000-0000-4000-8000-000000000333';
 const testOrigin='https://bmwhojszsnxliekkhrka.supabase.co';
 const action='platform.root.mobilerun.settings.hourly',rpc='platform_mobilerun_llm_window_settings';
 const first={start:'09:00',end:'13:00',intervalHours:1},second={start:'13:00',end:'19:00',intervalHours:2};
 const night={start:'22:30',end:'04:00',intervalHours:3};
 const body={tenantId,revision,enabled:true,windows:[second,first,night]},calls=[];
 let response={revision:next,enabled:true,intervalMinutes:60,windows:body.windows};
 async function send(input,{root=true,origin=testOrigin,operation=action}={}){
  const handler=createPlatformHandler({publicSupabaseUrl:origin,allowedOrigins:new Set(),
   verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{
    if(name==='consume_api_rate_limit')return {data:true};
    if(name==='platform_is_super_admin')return {data:root};
    calls.push({name,args});
    if(name==='platform_mobilerun_route_settings')return {data:{mode:'dedicated',names:['測試']}};
    if(name==='platform_mobilerun_delivery_controls')return {data:{llmHourly:response}};
    if(name===rpc)return {data:response};
    throw Error('unexpected RPC');
   }}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({action:operation,idToken:'synthetic',...input})}));
 }
 assert.equal((await send(body,{root:false})).status,403);
 assert.equal((await send(body,{origin:'https://production.fixture.test'})).status,404);
 for(const windows of [[],{},false,'', [null], [first,first], [first,{...second,start:'12:59'}],
  [night,{...first,start:'03:59'}], [night,{...first,end:'23:00'}],
  ...[{start:'9:00'},{end:'24:00'},{start:'00:60'},{end:'13:00\n'},{end:first.start},{intervalHours:0},
   {intervalHours:25},{intervalHours:1.5},{intervalHours:'1'},{intervalHours:null},{enabled:false}].map(x=>[{...first,...x}])]){
  assert.equal((await send({...body,windows})).status,400,JSON.stringify(windows));
 }
 for(const invalid of [{enabled:'true'},{tenantId:null},{revision:'bad'}])assert.equal((await send({...body,...invalid})).status,400);
 assert.deepEqual(calls,[],'denied or invalid input never reaches either write RPC');
 const result=await send(body);
 assert.equal(result.status,200);
 assert.deepEqual((await result.json()).data,response);
 assert.deepEqual(calls,[{name:rpc,args:{p_actor:actor,p_enabled:true,p_revision:revision,p_windows:body.windows}}]);
 const read=async()=> (await (await send({tenantId,includeQuota:true},{operation:'platform.root.mobilerun.settings.read'})).json()).data;
 const valid=response;
 response={...valid,privateValue:'hidden'};
 assert.deepEqual((await read()).llmHourly,valid);
 response={...valid,windows:[first,first]};
 assert.equal(Object.hasOwn(await read(),'llmHourly'),false);
 response={enabled:true,revision,intervalMinutes:60};
 assert.deepEqual((await read()).llmHourly,response,'old API still renders the legacy switch');
 for(const bad of [null,response,{...valid,windows:[first]},{...valid,enabled:false},{...valid,windows:null}]){
  response=bad;assert.equal((await send(body)).status,409,'missing or mismatched save receipt');
 }
 response={...valid,windows:null,enabled:false};
 assert.deepEqual((await (await send({...body,enabled:false,windows:null})).json()).data,response);
 assert.deepEqual(calls.at(-1),{name:rpc,args:{p_actor:actor,p_enabled:false,p_revision:revision,p_windows:null}});
 assert.equal(calls.filter(call=>call.name===rpc).length,7,'one write attempt per accepted input');
});

test('AC516-ASSETS: the platform entry invalidates both cached schedule assets',()=>{
 const html=require('node:fs').readFileSync(require('node:path').join(__dirname,'../platform/index.html'),'utf8');
 for(const asset of ['mobilerun-settings.js','platform.css']){
  const line=html.split('\n').find(x=>x.includes('./'+asset+'?'));
  assert.match(line,/recognition-windows=20261229-1/);
 }
});
