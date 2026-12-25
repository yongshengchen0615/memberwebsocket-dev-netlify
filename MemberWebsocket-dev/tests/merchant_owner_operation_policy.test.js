const test=require('node:test'),assert=require('node:assert/strict');
const policy=()=>import('../supabase/functions/_shared/merchant-operator-policy.mjs');

test('explicit owner permissions intersect with merchant opening and do not change the merchant object',async()=>{
 const {configuredOwnerAdminScope,assertOperatorAction}=await policy();
 const venue=Object.freeze({membership:true,points:true,booking:true,technician:false});
 const saved={version:2,featureGrants:{membership:true,points:true},actionGrants:['membership.member-status','membership.records-scoped']};
 const access=configuredOwnerAdminScope(venue,saved);
 assert.equal(access.version,2);
 assert.equal(access.features.membership,true);
 assert.equal(access.features.booking,false);
 assert.equal(venue.booking,true);
 assert.equal(access.features.technician,false);
 assert.doesNotThrow(()=>assertOperatorAction(access.actionGrants,'api','admin.member.update',{}));
 assert.throws(()=>assertOperatorAction(access.actionGrants,'api','admin.member.remove',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertOperatorAction(access.actionGrants,'api','admin.member-records.list',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 const reopened=configuredOwnerAdminScope({...venue,points:false},saved);
 assert.equal(reopened.features.points,false);
 assert.throws(()=>configuredOwnerAdminScope({membership:false,points:false,booking:true},saved),
  {status:403,code:'BUSINESS_ADMIN_REQUIRED'});
});

test('absent owner policy preserves legacy; a versioned reset preserves the concurrency fence',async()=>{
 const {configuredOwnerAdminScope}=await policy();
 const tenant={membership:true};
 assert.equal(configuredOwnerAdminScope(tenant,undefined),null);
 assert.equal(configuredOwnerAdminScope(tenant,null),null);
 assert.deepEqual(configuredOwnerAdminScope(tenant,{version:4,featureGrants:null,actionGrants:null}),{
  version:4,features:null,actionGrants:null,
 });
 for(const malformed of [{version:0,featureGrants:null,actionGrants:null},
  {version:'1',featureGrants:null,actionGrants:null},{version:1,featureGrants:null,actionGrants:[]},
  {version:1,featureGrants:{membership:true}},{version:1,featureGrants:{membership:true},actionGrants:['membership.invalid']}])
  assert.throws(()=>configuredOwnerAdminScope(tenant,malformed),{status:503,code:'BUSINESS_ACCESS_UNAVAILABLE'});
});

test('AC-IDLE-FLP-ADMIN-SCOPED: approved read-only explicit grants allow session lifecycle only',async()=>{
 const {configuredOwnerAdminScope,operatorFeatureScope,assertOperatorAction}=await policy();
 const features={membership:true,points:true};const owner=configuredOwnerAdminScope(features,{version:2,featureGrants:{membership:true},actionGrants:[]});
 const operator={membership:true,_grantVersion:1,_actionGrants:['membership.member-status']};
 assert.ok(operatorFeatureScope(features,operator).membership);
 for(const grants of [owner.actionGrants,operator._actionGrants]){
  for(const action of ['admin.session.claim','admin.session.status','admin.session.logout'])assert.doesNotThrow(()=>assertOperatorAction(grants,'api',action,{}));
  assert.throws(()=>assertOperatorAction(grants,'api','admin.member.remove',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
  assert.throws(()=>assertOperatorAction(grants,'api','admin.session.forged',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 }
 assert.equal(operatorFeatureScope(features,{membership:false}),null);
});
