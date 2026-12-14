const test = require('node:test');
const assert = require('node:assert/strict');

const operations = Object.freeze({
 'membership.member-status': 'admin.member.update',
 'membership.member-removal': 'admin.member.remove',
 'membership.member-logout': 'admin.member.force-logout',
 'membership.grant-presets': 'admin.grant-message-presets.save',
});
const enabled = {membership:true, points:true};
const forbidden = {code:'OPERATOR_ACTION_FORBIDDEN'};

test('each membership operation can be delegated independently of other member actions', async () => {
 const {assertOperatorAction, validOperatorActionGrants} =
  await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 for (const [permission, action] of Object.entries(operations)) {
  assert.equal(validOperatorActionGrants([permission], enabled), true, permission);
  assert.equal(validOperatorActionGrants([permission], {membership:false, points:true}), false);
  assert.doesNotThrow(() => assertOperatorAction([permission], 'api', action, {}));
  for (const unrelated of [...Object.values(operations), 'admin.member-tiers.save', 'admin.terms.draft.save']) {
   if (action !== unrelated) assert.throws(() => assertOperatorAction([permission], 'api', unrelated, {}), forbidden);
  }
  assert.throws(() => assertOperatorAction([permission], 'booking-admin-api', action, {}), forbidden);
  assert.throws(() => assertOperatorAction([], 'api', action, {}), forbidden);
  assert.doesNotThrow(() => assertOperatorAction(null, 'api', action, {}));
  assert.doesNotThrow(() => assertOperatorAction(['membership.manage'], 'api', action, {}));
 }
});

test('membership write capability never grants usage records or overrides a closed membership module', async () => {
 const {assertOperatorAction} = await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {assertBusinessAction, businessBootstrap} = await import('../supabase/functions/_shared/business-policy.mjs');
 const capabilities = {
  'membership.member-status': 'status',
  'membership.member-removal': 'remove',
  'membership.member-logout': 'forceLogout',
  'membership.grant-presets': 'grantPresets',
 };
 for (const [permission, capability] of Object.entries(capabilities)) {
  const grants = [permission,'membership.records-scoped'];
  assert.throws(() => assertOperatorAction(grants, 'api', 'admin.member-records.list', {}), forbidden);
  const context = {status:'active',runtime_schema:'business_'+'a'.repeat(32),expires_at:'2099-01-01T00:00:00Z',features:enabled,operatorActionGrants:grants};
  let visible = businessBootstrap({},context).operatorCapabilities;
  assert.equal(visible.memberRecords,false);
  for (const key of Object.values(capabilities)) assert.equal(visible.memberActions?.[key], key === capability);
  const closed = {...context,features:{...enabled,membership:false},operatorActionGrants:grants};
  assert.throws(() => assertBusinessAction(closed,operations[permission],{}),{code:'FEATURE_DISABLED'});
  visible = businessBootstrap({},closed).operatorCapabilities;
  for (const key of Object.values(capabilities)) assert.equal(visible.memberActions?.[key], false);
 }
});

test('member grant controls follow the unchanged points, service-time and combined-service permissions',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const features={membership:true,points:true,booking:true};
 const points={points:[{cardId:'fixture-card',amount:2}]};
 const time={serviceTime:{minutes:60}};
 const both={...points,...time};
 for(const [grants,expected] of [
  [[],{points:false,serviceTime:false,byService:false}],
  [['points.grant'],{points:true,serviceTime:false,byService:false}],
  [['membership.grant'],{points:false,serviceTime:true,byService:false}],
  [['points.grant','membership.grant'],{points:true,serviceTime:true,byService:true}],
  [null,{points:true,serviceTime:true,byService:true}],
 ]){
  assert.deepEqual(businessBootstrap({},{features,operatorActionGrants:grants}).operatorCapabilities.memberGrantOptions,expected);
  for(const [action,payload,allowed] of [
   ['admin.member-grants.add',points,expected.points],
   ['admin.member-grants.add',time,expected.serviceTime],
   ['admin.member-grants.add',both,expected.byService],
   ['admin.service-grants.add',{},expected.byService],
  ]){
   const check=()=>assertOperatorAction(grants,'api',action,payload);
   if(allowed)assert.doesNotThrow(check);else assert.throws(check,forbidden);
  }
 }
 assert.deepEqual(businessBootstrap({},{features:{...features,booking:false},operatorActionGrants:null}).operatorCapabilities.memberGrantOptions,{points:true,serviceTime:true,byService:false});
});

test('bootstrap exposes tier editing and application terms access independently',async()=>{
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const capabilities=(operatorActionGrants,features=enabled)=>businessBootstrap({},{features,operatorActionGrants}).operatorCapabilities.membershipSettings;
 assert.deepEqual(capabilities(['membership.records']),{tiers:false,terms:false});
 assert.deepEqual(capabilities(['membership.tiers']),{tiers:true,terms:false});
 assert.deepEqual(capabilities(['membership.terms']),{tiers:false,terms:true});
 assert.deepEqual(capabilities(['membership.manage']),{tiers:true,terms:true});
 assert.deepEqual(capabilities(['membership.manage'],{membership:false,points:true}),{tiers:false,terms:false});
 assert.deepEqual(capabilities(null,{membership:false,points:true}),{tiers:false,terms:true});
 assert.deepEqual(capabilities(null,{}),{tiers:false,terms:false});
});
