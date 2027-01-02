const {test}=require('node:test');
const assert=require('node:assert/strict');
const {registerHooks}=require('node:module');

const read='admin.membership-rewards.get', save='admin.membership-rewards.save';
const features={membership:true,points:true};
const tenantId='01234567-89ab-4def-8123-123456789abc';
const shop={id:tenantId,slug:'fixture-shop',features,status:'active',runtime_schema:'business_'+tenantId.replaceAll('-','')};
const setting={source:'membership_join',enabled:true,points:[{cardId:'card-a',amount:2}]};
const input={setting,requestId:crypto.randomUUID(),expectedVersion:0};
const response={settings:[{...setting,version:1},{source:'referral',enabled:false,version:0}],alreadyApplied:false};

test('AC449-REWARD authority is the intersection of membership management and the actual grant',async()=>{
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {actionFeatures}=await import('../supabase/functions/_shared/business-policy.mjs');
 const manager='membership.manage',points='points.grant',time='membership.grant';
 const minutes={...input,setting:{source:'referral',enabled:true,serviceMinutes:30}};
 const pause={...input,setting:{source:'referral',enabled:false}};
 assert.deepEqual(actionFeatures(read),['membership']);
 assert.deepEqual(actionFeatures(save,input),['membership','points']);
 assert.deepEqual(actionFeatures(save,minutes),['membership']);
 const allowed=(details,action,body)=>assertOperatorAction(details,'api',action,body);
 for(const role of [[],[points],[time],['membership.grant-presets'],['events.manage']]){
  assert.throws(()=>allowed(role,read,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
  assert.throws(()=>allowed(role,save,input),{code:'OPERATOR_ACTION_FORBIDDEN'});
 }
 for(const role of [[manager],[manager,time],[manager,points]]){
  allowed(role,read,{});allowed(role,save,pause);
  if(role.includes(points))allowed(role,save,input);
  else assert.throws(()=>allowed(role,save,input),{code:'OPERATOR_ACTION_FORBIDDEN'});
  if(role.includes(time))allowed(role,save,minutes);
  else assert.throws(()=>allowed(role,save,minutes),{code:'OPERATOR_ACTION_FORBIDDEN'});
 }
});

test('AC449-REWARD feature stays off in the release even when a caller supplies its own enable flag',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {membershipRewardInput}=await import('../supabase/functions/_shared/membership-reward-settings.mjs');
 assert.notEqual(businessBootstrap({},shop).operatorCapabilities.membershipSettings.rewards,true);
 assert.throws(()=>membershipRewardInput({...input,action:save,membershipRewardsEnabled:true},features),{status:403});
});

test('AC449-REWARD staged capability validates the two independent settings without sending actor or tenant',async()=>{
 const {normalizeMembershipReward}=await import('../supabase/functions/_shared/membership-reward-settings.mjs');
 const check=(payload,scope=features)=>normalizeMembershipReward({action:save,...payload},scope);
 assert.deepEqual(check({...input,actor:'other',business:'other'}),input);
 assert.deepEqual(normalizeMembershipReward({action:read},features),{});
 for(const source of ['membership_join','referral']){
  for(const enabled of [true,false]){
   for(const reward of [{serviceMinutes:1},{serviceMinutes:1440},{points:[{cardId:'a',amount:100}]}]){
    const payload={...input,setting:{source,enabled,...reward}};
    assert.deepEqual(check(payload),payload);
   }
  }
  const pause={...input,setting:{source,enabled:false}};
  assert.deepEqual(check(pause,{membership:true}),pause);
 }
 for(const patch of [{source:'birthday'},{source:'referral',enabled:true},{...setting,serviceMinutes:1},{...setting,enabled:1},
   {...setting,points:[]},{...setting,points:[...setting.points,...setting.points]},
   {...setting,points:[{cardId:'card-a',amount:2,tenantId}]},{...setting,actor:'other'},
   ...[0,1.5,1441,'10'].map(serviceMinutes=>({source:'referral',enabled:true,serviceMinutes})),
   ...[0,-1,1.5,101,'10'].map(amount=>({...setting,points:[{cardId:'card-a',amount}]}))]){
  assert.throws(()=>check({...input,setting:patch}),{code:'INVALID_MEMBERSHIP_REWARD'});
 }
 for(const patch of [{expectedVersion:2147483647},{expectedVersion:null},{expectedVersion:-1},{expectedVersion:1.5},{requestId:'bad'},{setting:null}]){
  assert.throws(()=>check({...input,...patch}),{status:400});
 }
 assert.throws(()=>check(input,{membership:true}),{status:403});
 assert.throws(()=>check(input,{points:true}),{status:403});
});

// Isolate an enabled build in this test file, without a runtime switch or
// enabling a route from user data. Resolve relative imports normally.
test('AC449-REWARD native administration verifies the workbench and returns current settings only',async t=>{
 const hooks=registerHooks({resolve(specifier,ctx,next){
  const r=next(specifier,ctx);
  if(/\/(membership-reward-settings|business-policy)\.mjs$/.test(r.url))return {...r,url:r.url+'?fixture449'};
  return r;
 },load(url,ctx,next){
  const r=next(url,ctx);
  if(!url.endsWith('/membership-reward-settings.mjs?fixture449'))return r;
  return {...r,source:r.source.toString().replace('const membershipRewardsEnabled = false','const membershipRewardsEnabled = true')};
 }});
 t.after(()=>hooks.deregister());
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs?fixture449');
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 assert.equal(businessBootstrap({},shop).operatorCapabilities.membershipSettings.rewards,true);
 assert.notEqual(businessBootstrap({},{...shop,operatorActionGrants:['points.grant']}).operatorCapabilities.membershipSettings.rewards,true);
 const origin='https://fixture.test',business=shop.slug;
 let tenant={tenantId,actor:'fixture-root',business,features},result={data:response};
 const calls=[],write=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail(),db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:tenant}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='consume_api_rate_limit'){write.push(args.p_is_write);return {data:true};}
   if(name==='platform_business_context_v2')return {data:{...shop,version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019'}};
   assert.equal(name,'platform_root_native_membership_reward_settings');
   assert.equal(args.p_slug,business);assert.deepEqual(Object.keys(args).sort(),['p_input','p_session_hash','p_slug']);
   calls.push(args.p_input);return result;
 }}});
 const send=(patch={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:read,surface:'admin',workbenchSession:'a'.repeat(64),business,...patch})}));
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 tenant.settingsOnly=true;assert.equal((await send()).status,403);tenant.settingsOnly=false;
 assert.equal((await send({action:save,...input,actor:'other'})).status,400);
 assert.equal(calls.length,0);
 assert.deepEqual((await (await send()).json()).data,response);
 assert.deepEqual((await (await send({action:save,...input})).json()).data,response);
 assert.deepEqual(write.slice(-2),[false,true]);
 assert.deepEqual(calls,[{},input]);
 for(const [error,status] of [['PLATFORM_CONFLICT',409],['PLATFORM_REQUEST_CONFLICT',409],['MEMBERSHIP_REWARD_CARD_UNAVAILABLE',409],['BUSINESS_FORBIDDEN',403],['INVALID_MEMBERSHIP_REWARD',400]]){
  result={error:{message:error}};
  assert.equal((await send({action:save,...input})).status,status);
 }
 result={data:{...response,settings:[response.settings[0],response.settings[0]]}};
 assert.equal((await send({action:save,...input})).status,503);
});

test('AC449-REWARD acknowledge the submitted source at the committed version, or a newer replay only',async()=>{
 const {membershipRewardResult:readResult}=await import('../supabase/functions/_shared/membership-reward-settings.mjs');
 const first=response.settings[0];
 const result=(row,alreadyApplied=false,request=input)=>readResult({data:{settings:[row,response.settings[1]],alreadyApplied}},request);
 for(const replay of [true,false]){
  for(const bad of [{source:'membership_join',version:0,enabled:false}, {...first,version:0},
      {...first,enabled:false},{...first,points:[{cardId:'other-card',amount:2}]},
      {...first,points:[{cardId:'card-a',amount:3}]},{source:first.source,version:1,enabled:true,serviceMinutes:30}]){
   assert.throws(()=>result(bad,replay),{code:'API_RESPONSE_UNCERTAIN'});
  }
  assert.throws(()=>result(first,replay,{...input,expectedVersion:1}),{code:'API_RESPONSE_UNCERTAIN'});
 }
 assert.throws(()=>result({...first,version:2}),{code:'API_RESPONSE_UNCERTAIN'});
 assert.equal(result({...first,version:2,enabled:false},true).settings[0].version,2);
 assert.deepEqual(result(first),response);
 const pause={...input,setting:{source:first.source,enabled:false}};
 assert.equal(result({...first,enabled:false},false,pause).settings[0].enabled,false);
 assert.throws(()=>result(first,true,{}),{code:'PLATFORM_DATABASE_UNAVAILABLE'});
});

test('AC518: membership management and both features gate the merchant and native settings workbench',async()=>{
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {actionFeatures,businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const get='admin.member-join-technicians.get',save='admin.member-join-technicians.save';
 const enabled={membership:true,booking:true},scope={...shop,features:enabled};
 for(const action of [get,save]){
  assert.deepEqual(actionFeatures(action),['membership','booking']);
  assertOperatorAction(['membership.manage'],'api',action,{});
  for(const role of [[],['membership.terms'],['booking.settings'],['membership.grant']])
    assert.throws(()=>assertOperatorAction(role,'api',action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 }
 const access=ctx=>businessBootstrap({},ctx).operatorCapabilities.membershipSettings.joinTechnicians===true;
 assert.ok(access(scope));
 assert.equal(access({...scope,operatorActionGrants:[]}),false);
 assert.equal(access(shop),false);
 const origin='https://fixture.test',business=shop.slug,calls=[],writes=[];
 const tenant={tenantId,actor:'fixture-root',business,features:enabled};
 const result={enabled:true,version:1,alreadyApplied:false,technicians:[]};
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail(),db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:tenant}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='consume_api_rate_limit'){writes.push(args.p_is_write);return {data:true};}
   if(name==='platform_business_context_v2')return {data:{...scope,version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019'}};
   assert.equal(name,'platform_root_native_member_join_technicians');
   assert.equal(args.p_slug,business);assert.deepEqual(Object.keys(args).sort(),['p_input','p_session_hash','p_slug']);
   calls.push(args.p_input);return {data:result};
 }}});
 const send=(patch={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:get,surface:'admin',workbenchSession:'a'.repeat(64),business,...patch})}));
 const payload={setting:{enabled:true,visibleTechnicianIds:[]},requestId:crypto.randomUUID(),expectedVersion:0};
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 tenant.settingsOnly=true;assert.equal((await send()).status,403);tenant.settingsOnly=false;
 tenant.features={membership:true};assert.equal((await send()).status,403);tenant.features=enabled;
 assert.equal((await send({action:save,...payload,actor:'other'})).status,400);
 assert.equal(calls.length,0);
 assert.deepEqual((await (await send()).json()).data,result);
 assert.deepEqual((await (await send({action:save,...payload})).json()).data,result);
 assert.deepEqual(writes.slice(-2),[false,true]);
 assert.deepEqual(calls,[{},payload]);
});
