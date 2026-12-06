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
 assert.equal((sql.match(/grant_record\.tenant_id=t\.id/g)||[]).length,2,'both runtime grant reads must qualify tenant column');
 assert.doesNotMatch(sql,/where tenant_id=t\.id and login_line_user_id=actor/,'PLPGSQL name resolution must never choose a local tenant variable');
 assert.match(sql,/join platform_private\.admin_qualifications owner_q on owner_q\.id=a\.qualification_id/,'owner qualification alias must not collide with PLPGSQL record q');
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
 assert.match(handler,/integrations','testing','usage/);
 const ui=fs.readFileSync(path.join(base,'platform/app.js'),'utf8');
 assert.match(ui,/tenantFeatures\?\.\[key\]!==true/);
 assert.match(ui,/expectedVersion:item.version/);
 for(const label of ['整合服務','測試','使用紀錄'])assert.ok(ui.includes(label));
 const request=fs.readFileSync(path.join(base,'admin/merchant-admin-request.js'),'utf8');
 assert.match(request,/\['operator_admin','owner'\]\.includes\(data\.data\?\.role\)/);
 const admin=fs.readFileSync(path.join(base,'admin/app.js'),'utf8');
 assert.match(admin,/adminOperatorRequest/);
 const adminHtml=fs.readFileSync(path.join(base,'admin/index.html'),'utf8');
 const platformHtml=fs.readFileSync(path.join(base,'platform/index.html'),'utf8');
 const runtimeLoader=fs.readFileSync(path.join(base,'admin/productized-workspace.js'),'utf8');
 const applyPage=fs.readFileSync(path.join(base,'admin/merchant-admin-request.html'),'utf8');
 assert.match(adminHtml,/operator-review=20261203-635-remove-1/,'admin entry must invalidate cached operator code');
 assert.match(runtimeLoader,/operator-review=20261203-635-remove-1/,'merchant dynamic loader must invalidate cached operator code');
 assert.match(platformHtml,/operator-review=20261203-637-merchant-dialog-1/,'root entry must invalidate cached merchant dialog assets');
 assert.match(applyPage,/申請商家管理員身分/);
 assert.match(applyPage,/merchant-admin-request\.js\?v=20261204-auto-review-1/);
 assert.match(applyPage,/總管理員必須逐項核准/);

});

async function operatorApiFixture(root){
 const actor='U'+'1'.repeat(32),target='U'+'2'.repeat(32);
 const tenantId='00000000-0000-4000-8000-000000000111',calls=[];
 const db={rpc:async(name,args)=>{
  calls.push({name,args});
  if(name==='consume_api_rate_limit')return {data:true};
  if(name==='platform_is_super_admin')return {data:root};
  if(name==='platform_root_merchant_operators')return {data:[{tenantId,lineUserId:target,status:'pending'}]};
  if(name==='platform_root_review_merchant_operator')return {data:{status:args.p_decision,version:2}};
  return {error:{message:'unexpected RPC: '+name}};
 }};
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const handler=createPlatformHandler({
  db,verifyIdentity:async()=>({lineUserId:actor,displayName:'root',issuedAtMs:Date.now()}),
  verifyApplicantIdentity:async()=>({lineUserId:actor,displayName:'root',issuedAtMs:Date.now()}),
  allowedOrigins:new Set(),publicSupabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',
  encryptionKey:async()=>Buffer.alloc(32,42).toString('base64'),
 });
 const call=async(action,payload={})=>{
  const res=await handler(new Request('https://test.example/',{method:'POST',headers:{'content-type':'application/json'},
   body:JSON.stringify({action,idToken:'synthetic',...payload})}));
  return {status:res.status,body:await res.json()};
 };
 return {actor,target,tenantId,calls,call};
}
test('AC-634-007: non-root cannot list or approve another merchant operator',async()=>{
 const f=await operatorApiFixture(false);
 for(const action of ['platform.root.merchant-operator.list','platform.root.merchant-operator.review']){
  const res=await f.call(action,{tenantId:f.tenantId,targetLineUserId:f.target,
    expectedVersion:1,decision:'active',features:{booking:true}});
  assert.equal(res.status,403,action+JSON.stringify(res.body));
  assert.equal(res.body.error.code,'PLATFORM_ADMIN_REQUIRED');
 }
 assert.equal(f.calls.filter(c=>c.name.startsWith('platform_root_merchant')).length,0);
});
test('AC-634-008: root sees pending applications without notification-recipient authority',async()=>{
 const f=await operatorApiFixture(true);
 const response=await f.call('platform.root.merchant-operator.list');
 assert.equal(response.status,200,JSON.stringify(response));
 assert.equal(response.body.data.operators.length,1);
 assert.equal(response.body.data.operators[0].status,'pending');
});
test('AC-634-009: root must select explicit true-only tenant features',async()=>{
 const f=await operatorApiFixture(true);
 const invalid=[{}, {booking:false},{superAdmin:true},{booking:true,points:'true'}];
 for(const features of invalid){
  const response=await f.call('platform.root.merchant-operator.review',{
   tenantId:f.tenantId,targetLineUserId:f.target,expectedVersion:1,decision:'active',features,
  });
  assert.equal(response.status,400,JSON.stringify(response));
 }
 assert.equal(f.calls.filter(c=>c.name==='platform_root_review_merchant_operator').length,0);
});
test('AC-634-010: root approval and suspension pass the actual verified actor and CAS version',async()=>{
 const f=await operatorApiFixture(true);
 const payload={tenantId:f.tenantId,targetLineUserId:f.target,expectedVersion:1};
 const approve=await f.call('platform.root.merchant-operator.review',{
  ...payload,decision:'active',features:{booking:true},
 });
 assert.equal(approve.status,200,JSON.stringify(approve));
 const revoke=await f.call('platform.root.merchant-operator.review',{...payload,decision:'suspended'});
 assert.equal(revoke.status,200,JSON.stringify(revoke));
 const writes=f.calls.filter(c=>c.name==='platform_root_review_merchant_operator');
 assert.equal(writes.length,2);
 for(const write of writes){
  assert.equal(write.args.p_actor,f.actor);
  assert.equal(write.args.p_tenant_id,f.tenantId);
  assert.equal(write.args.p_target,f.target);
  assert.equal(write.args.p_expected_version,1);
 }
 assert.deepEqual(writes[0].args.p_features,{booking:true});
 assert.deepEqual(writes[1].args.p_features,{});
});

test('AC-635-013: only authenticated platform root may remove, and the actor is never frontend-supplied',async()=>{
 const nonroot=await operatorApiFixture(false);
 const invalid=await nonroot.call('platform.root.merchant-operator.review',{
  tenantId:nonroot.tenantId,targetLineUserId:nonroot.target,expectedVersion:1,decision:'removed'
 });
 assert.equal(invalid.status,403,JSON.stringify(invalid));
 assert.equal(nonroot.calls.filter(c=>c.name==='platform_root_review_merchant_operator').length,0);
 const root=await operatorApiFixture(true);
 const result=await root.call('platform.root.merchant-operator.review',{
  tenantId:root.tenantId,targetLineUserId:root.target,expectedVersion:1,
  decision:'removed',actor:'U'+'9'.repeat(32)
 });
 assert.equal(result.status,200,JSON.stringify(result));
 const command=root.calls.find(c=>c.name==='platform_root_review_merchant_operator');
 assert.equal(command.args.p_actor,root.actor,'RPC actor must come from verified LINE token');
 assert.equal(command.args.p_decision,'removed');
 assert.deepEqual(command.args.p_features,{});
 assert.equal(command.args.p_expected_version,1);
});
test('AC-635-014: removing an operator rejects submitted feature grants and stale versions',async()=>{
 const root=await operatorApiFixture(true);
 for(const payload of [
  {tenantId:root.tenantId,targetLineUserId:root.target,expectedVersion:1,decision:'removed',features:{booking:true}},
  {tenantId:root.tenantId,targetLineUserId:root.target,expectedVersion:0,decision:'removed'},
  {tenantId:root.tenantId,targetLineUserId:root.target,expectedVersion:1,decision:'destroy'},
 ]){
  const response=await root.call('platform.root.merchant-operator.review',payload);
  assert.equal(response.status,400,JSON.stringify(response));
 }
 assert.equal(root.calls.filter(c=>c.name==='platform_root_review_merchant_operator').length,0);
});
test('AC-635-015: archived removal is transactional, retains audit, and reapplication stays pending',()=>{
 const sql=fs.readFileSync(path.join(base,'supabase/migrations/20261203194500_root_operator_review_remove.sql'),'utf8');
 assert.match(sql,/state in \('pending','active','suspended','removed'\)/);
 assert.match(sql,/g\.state='removed' then raise exception 'PLATFORM_APPLICATION_NOT_FOUND'/);
 assert.match(sql,/MERCHANT_OPERATOR_REMOVED/);
 assert.match(sql,/state='pending',feature_grants='\{\}'::jsonb/);
 assert.match(sql,/where platform_private\.merchant_admin_grants\.state='removed'/);
 assert.match(sql,/where tenant_id=t\.id and login_line_user_id=p_target/);
 assert.match(sql,/merchant_notification_recipients/);
 assert.match(sql,/delete from platform_private\.merchant_notification_challenges/);
 assert.match(sql,/insert into platform_private\.audit_events/);
 for(const sqlFn of ['platform_root_review_merchant_operator','platform_merchant_admin_access_request'])
  assert.match(sql,new RegExp('revoke all on function public\\.'+sqlFn));
 const html=fs.readFileSync(path.join(base,'platform/app.js'),'utf8');
 assert.match(html,/let refreshMerchantOperatorReview=/);
 assert.match(html,/void refreshMerchantOperatorReview\(\)/);
 assert.match(html,/el\('platformWorkspace'\)\?\.append\(panel\)/,'root review modal must remain inside authenticated workspace');
 assert.match(html,/panel\.showModal\(\)/,'merchant review opens only after the selected tenant button is pressed');
 assert.match(html,/dataset\.removeMerchantOperator='true'/);
 assert.match(html,/statuses=\{pending:'待審核',active:'已核准',suspended:'已停權',removed:'已移除'\}/);
});

test('AC-635-018: multiple managers in the same tenant keep separate feature-grant identities',()=>{
 const root=fs.readFileSync(path.join(base,'platform/app.js'),'utf8');
 const db=fs.readFileSync(path.join(base,'supabase/migrations/20261203194500_root_operator_review_remove.sql'),'utf8');
 const original=fs.readFileSync(path.join(base,'supabase/migrations/20261203175500_merchant_operator_admin_access.sql'),'utf8');
 assert.match(root,/const mine=operators\.filter\(item=>item\.tenantId===selectedTenantId\)/,'root modal must filter by selected tenant before rendering users');
 assert.match(root,/section\.dataset\.merchantOperatorTenant=selectedTenantId/,'visible manager list must carry only selected tenant identity');
 assert.match(root,/managerButton\.dataset\.merchantOperatorOpen=tenant\.id/,'each merchant card owns its review entry');
 assert.match(root,/dataset\.operatorLineUserId=item\.lineUserId/,'each manager row must preserve its LINE identity');
 assert.match(root,/features\.dataset\.operatorGrantOwner=item\.lineUserId/,'grant input belongs to one manager');
 assert.match(root,/tenantId:item\.tenantId,targetLineUserId:item\.lineUserId/,'approval must target a composite tenant+LINE key');
 assert.match(root,/item\.featureGrants\?\.\[key\]===true/,'checkboxes must show each manager own grants');
 assert.match(root,/item\.tenantFeatures\?\.\[key\]!==true/,'business disabled features must not be selectable');
 assert.match(root,/filter\.addEventListener\('change',render\)/,'status filtering must be local to the merchant modal');
 assert.match(root,/selectedTenantId!==item\.tenantId/,'a stale modal cannot write a different merchant');
 assert.match(db,/where tenant_id=t\.id and login_line_user_id=p_target for update/);
 assert.match(db,/if g\.version<>p_expected_version then raise exception 'PLATFORM_CONFLICT'/);
 assert.match(original,/grant_record\.tenant_id=t\.id and grant_record\.login_line_user_id=actor/);
});

test('AC-DETAILS-001: a delegated reviewer can review but cannot edit, settle or change booking rules',async()=>{
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const check=(action,body={},endpoint='booking-admin-api')=>assertOperatorAction(['booking.review'],endpoint,action,body);
 for(const action of ['admin.booking.list','admin.booking.manage.bootstrap','admin.booking.reject-walkin'])
  assert.doesNotThrow(()=>check(action));
 assert.doesNotThrow(()=>check('admin.booking.status.update',{status:'confirmed'}));
 for(const action of ['admin.booking.status.complete','admin.booking.completed.correct','admin.booking.items.update','admin.booking.settings.save','admin.booking.new-unknown.read'])
  assert.throws(()=>check(action),{code:'OPERATOR_ACTION_FORBIDDEN'});
});
test('AC-DETAILS-002: legacy, explicit empty and extension routing remain distinct',async()=>{
 const {assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 assert.doesNotThrow(()=>assertOperatorAction(null,'api','admin.member.remove',{}));
 assert.doesNotThrow(()=>assertOperatorAction([],'api','admin.summary',{}));
 assert.throws(()=>assertOperatorAction([],'api','admin.member.remove',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.doesNotThrow(()=>assertOperatorAction([],'pointcard-extension-api','admin.pointcard.settings.save',{operation:'admin.settings.get'}));
 assert.throws(()=>assertOperatorAction([],'pointcard-extension-api','admin.pointcard.settings.save',{operation:'admin.settings.save'}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertOperatorAction(['booking.review'],'booking-cancellation-api','admin.booking.cancellation',{action:'admin.approve'}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.doesNotThrow(()=>assertOperatorAction(['booking.edit'],'booking-cancellation-api','admin.booking.cancellation',{action:'admin.approve'}));
});
