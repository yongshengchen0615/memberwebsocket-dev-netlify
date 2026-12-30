const test=require('node:test'),assert=require('node:assert/strict');
const read='admin.platinum.get',save='admin.platinum.save',confirm='admin.platinum.confirm',spend='user.pointcard.platinum.exchange';
const shop={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{points:true,booking:true,membership:true},
 entitlements:{membershipTierEnabled:true,membershipTiers:['general','silver','gold','platinum']}};
const grants=['membership.manage','booking.complete','points.grant','membership.grant'];

test('AC450 role intersection is enforced at the action and the visible capability',async()=>{
 const {assertBusinessAction,actionFeatures,businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const capable=(operatorActionGrants,context=shop)=>businessBootstrap({},{...context,operatorActionGrants}).operatorCapabilities.platinumExchange===true;
 assert.equal(capable(grants),true);
 for(const action of [read,save,confirm,spend]){
  assertBusinessAction(shop,action);
  assert.deepEqual(actionFeatures(action),['points','membership','booking']);
  for(const key of ['membership','points','booking']){
   const changed={...shop,features:{...shop.features,[key]:false}};
   assert.throws(()=>assertBusinessAction(changed,action),{code:'FEATURE_DISABLED'});
   assert.equal(capable(grants,changed),false);
  }
  for(const entitlements of [{membershipTierEnabled:false,membershipTiers:['platinum']},{membershipTiers:['general']},null]){
   const changed={...shop,entitlements};
   assert.throws(()=>assertBusinessAction(changed,action),{code:'FEATURE_DISABLED'});
   assert.equal(capable(grants,changed),false);
  }
  if(action!==spend){
   assertOperatorAction(grants,'api',action,{});
   for(const denied of [...grants.map(g=>grants.filter(x=>x!==g)),[...grants,'membership.records-scoped']]){
    assert.equal(capable(denied),false);
    assert.throws(()=>assertOperatorAction(denied,'api',action,{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
   }
  }
 }
});
test('AC450 all platinum mutations are sensitive, not unbounded bootstrap reads',async()=>{
 const {partitionRateLimitParams}=await import('../supabase/functions/_shared/api-rate-policy.mjs');
 const input={p_principal_hash:'a'.repeat(64),p_is_write:true,p_cost:1,p_read_limit:90,p_write_limit:30};
 for(const action of [save,confirm,spend]){
  assert.equal((await partitionRateLimitParams('consume_api_rate_limit',input,action)).p_write_limit,12);
 }
});
