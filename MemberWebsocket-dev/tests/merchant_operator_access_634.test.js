const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const base=path.join(__dirname,'..');
const fixture={status:'active',runtime_schema:'business_'+ 'a'.repeat(32),
 expires_at:'2099-01-01T00:00:00Z',features:{membership:true,points:true,events:true,calendar:true,booking:true,frontdesk:true}};
test('AC-634-001: approved tenant owner path remains independent of delegated operator',()=>{
 const runtime=fs.readFileSync(path.join(base,'supabase/functions/_shared/business-runtime.ts'),'utf8');
 assert.match(runtime,/const isOperator=identity\.lineUserId!==c\.owner_line_user_id/);
 assert.match(runtime,/if\(isOperator\)\{/);
 assert.match(runtime,/platform_my_merchant_context/);
});
test('AC-634-002: an approved operator receives only explicitly permitted features',async()=>{
 const {operatorFeatureScope}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 const features=operatorFeatureScope(fixture.features,{booking:true});
 assert.equal(features.booking,true);
 for(const feature of ['membership','points','events','calendar','frontdesk'])assert.equal(features[feature],false);
 assert.doesNotThrow(()=>assertBusinessAction({...fixture,features},'admin.booking.list'));
 assert.throws(()=>assertBusinessAction({...fixture,features},'admin.member-records.list'),e=>e.code==='FEATURE_DISABLED');
 assert.throws(()=>assertBusinessAction({...fixture,features},'admin.pointcards.list'),e=>e.code==='FEATURE_DISABLED');
});
test('AC-634-003: notification-only, pending and empty grants cannot become operators',async()=>{
 const {operatorFeatureScope}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 for(const value of [null,undefined,[],{}, {booking:false},{unused:true}])
  assert.equal(operatorFeatureScope(fixture.features,value),null);
 const runtime=fs.readFileSync(path.join(base,'supabase/functions/_shared/business-runtime.ts'),'utf8');
 assert.match(runtime,/platform_operator_authorization/);
 assert.match(runtime,/BUSINESS_ADMIN_REQUIRED/);
});
test('AC-634-004: tenant scope and inherited props never confer an extra feature',async()=>{
 const {operatorFeatureScope}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const grants=Object.create({membership:true});grants.booking=true;
 const features=operatorFeatureScope(fixture.features,grants);
 assert.equal(features.booking,true);assert.equal(features.membership,false);
 assert.equal(operatorFeatureScope({booking:false},{booking:true}),null);
});
test('AC-634-005: sensitive authorization stays root-only and independently revoked in SQL',()=>{
 const sql=fs.readFileSync(path.join(base,'supabase/migrations/20261203175500_merchant_operator_admin_access.sql'),'utf8');
 assert.match(sql,/platform_is_super_admin\(p_actor\)/);
 assert.match(sql,/p_expected_version/);
 assert.match(sql,/login_line_user_id=p_target for update/);
 assert.match(sql,/revoked_before/);
 assert.match(sql,/require_runtime_admin_request/);
 assert.match(sql,/current_user<>'service_role'/);
 assert.match(sql,/merchant_admin_grants/);
 assert.match(sql,/feature_grants/);
 assert.match(sql,/status='revoked'/);
 for(const sqlFn of ['platform_operator_authorization','platform_root_merchant_operators','platform_root_review_merchant_operator'])
  assert.match(sql,new RegExp('revoke all on function public\\.'+sqlFn));
});
test('AC-634-006: root-only endpoint and per-feature UI require admin token',()=>{
 const handler=fs.readFileSync(path.join(base,'supabase/functions/_shared/platform-handler.mjs'),'utf8');
 const root=handler.indexOf('platform_is_super_admin'),review=handler.indexOf("if(body.action==='platform.root.merchant-operator.review')");
 assert.ok(root>=0&&review>root);
 assert.match(handler,/platform_root_review_merchant_operator/);
 const ui=fs.readFileSync(path.join(base,'platform/app.js'),'utf8');
 assert.match(ui,/tenantFeatures\?\.\[key\]!==true/);
 assert.match(ui,/expectedVersion:item.version/);
 const request=fs.readFileSync(path.join(base,'admin/merchant-admin-request.js'),'utf8');
 assert.match(request,/role==='operator_admin'/);
 const admin=fs.readFileSync(path.join(base,'admin/app.js'),'utf8');
 assert.match(admin,/adminOperatorRequest/);
});
