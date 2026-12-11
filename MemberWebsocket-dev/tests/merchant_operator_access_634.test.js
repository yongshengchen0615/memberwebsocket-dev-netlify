const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const base=path.join(__dirname,'..');
const fixture={status:'active',runtime_schema:'business_'+ 'a'.repeat(32),
 expires_at:'2099-01-01T00:00:00Z',features:{membership:true,points:true,events:true,calendar:true,booking:true,frontdesk:true}};
test('AC-634-001: approved tenant owner path remains independent of delegated operator',()=>{
 const runtime=fs.readFileSync(path.join(base,'supabase/functions/_shared/business-runtime.ts'),'utf8');
 assert.match(runtime,/const isOperator=identity\.lineUserId!==c\.owner_line_user_id/);
 assert.match(runtime,/if\(isOperator\)\{/);
 assert.match(runtime,/else\{\s*const ownerAccess=configuredOwnerAdminScope/);
 assert.match(runtime,/platform_recheck_owner_admin_revision/);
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
 assert.match(root,/const mine=operators\.filter\(item=>item\.tenantId===selectedTenantId&&item\.lineUserId!==selectedOwnerId\)/,'root modal must filter to the selected tenant and omit the owner from ordinary-manager mutations');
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

test('AC-OPERATOR-LISTED-001: discrete membership and booking grants do not inherit other writes',async()=>{
 const {assertOperatorAction,validOperatorActionGrants}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const permit=(grant,action,body={},endpoint='api')=>assert.doesNotThrow(()=>assertOperatorAction([grant],endpoint,action,body));
 const deny=(grant,action,body={},endpoint='api')=>assert.throws(()=>assertOperatorAction([grant],endpoint,action,body),{code:'OPERATOR_ACTION_FORBIDDEN'});
 const features={membership:true,booking:true};
 assert.equal(validOperatorActionGrants(['membership.tiers','membership.terms','booking.messages','booking.risk','booking.customer'],features),true);
 assert.equal(validOperatorActionGrants(['booking.messages'],{membership:true}),false);
 permit('membership.tiers','admin.member-tiers.save');
 deny('membership.tiers','admin.terms.activate');
 deny('membership.tiers','admin.member.update');
 permit('membership.terms','admin.terms.draft.save');
 permit('membership.terms','admin.terms.activate');
 deny('membership.terms','admin.member-tiers.save');
 permit('booking.messages','admin.booking.messages.save',{},'booking-admin-api');
 deny('booking.messages','admin.booking.settings.save',{},'booking-admin-api');
 deny('booking.messages','admin.booking.risk.save',{},'booking-api');
 permit('booking.risk','admin.booking.risk.save',{},'booking-api');
 permit('booking.risk','admin.booking.risk.release',{},'booking-api');
 deny('booking.risk','admin.booking.messages.save',{},'booking-admin-api');
 permit('booking.customer','admin.booking.status.update',{status:'confirmed'},'booking-admin-api');
 permit('booking.customer','admin.booking.items.update',{},'booking-admin-api');
 permit('booking.customer','admin.booking.cancellation',{action:'admin.approve'},'booking-cancellation-api');
 deny('booking.customer','admin.booking.status.complete',{},'booking-api');
 deny('booking.customer','admin.booking.settings.save',{},'booking-admin-api');
 deny('booking.customer','admin.booking.risk.save',{},'booking-api');
 // The existing umbrella grants retain—not transfer—the old scope.
 permit('membership.manage','admin.member-tiers.save');
 permit('membership.manage','admin.terms.activate');
 permit('booking.settings','admin.booking.messages.save',{},'booking-admin-api');
 permit('booking.settings','admin.booking.risk.save',{},'booking-api');
 deny('booking.edit','admin.booking.status.update',{status:'confirmed'},'booking-admin-api');
});

test('AC-OPERATOR-LISTED-002: a narrow offer editor accepts only complete authorized field groups',async()=>{
 const {selectOperatorOfferFields}=await import('../supabase/functions/_shared/operator-offer-rules.mjs');
 const amount={minBookingAmountMode:'selected_services',minBookingAmount:500,minBookingServiceIds:['service-a']};
 const party={minBookingPartySize:2,maxBookingPartySize:2};
 const period={startsOn:'2026-12-20',endsOn:'',validityMode:'relative',validityDays:30};
 const result=selectOperatorOfferFields('events',amount,['events.amount']);
 assert.deepEqual(result.fields.sort(),Object.keys(amount).sort());
 assert.deepEqual(result.permissions,['events.amount']);
 assert.deepEqual(selectOperatorOfferFields('calendar',party,['calendar.party']).permissions,['calendar.party']);
 assert.deepEqual(selectOperatorOfferFields('events',period,['events.validity']).permissions,['events.validity']);
 assert.throws(()=>selectOperatorOfferFields('events',amount,['calendar.amount']),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>selectOperatorOfferFields('events',{...amount,...party},['events.amount']),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>selectOperatorOfferFields('calendar',period,['calendar.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('events',{...amount,status:'active'},['events.amount']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('events',{...party,quota:0},['events.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('calendar',{...party,itemType:'event'},['calendar.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('events',{minBookingAmount:50},['events.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('events',JSON.parse('{"__proto__":{"minBookingAmount":50}}'),['events.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.throws(()=>selectOperatorOfferFields('events',{},['events.manage']),{code:'INVALID_OFFER_RULE_FIELDS'});
});

test('AC-OPERATOR-LISTED-003: new offer actions stay in the correct feature and normalize only the submitted groups',async()=>{
 const {assertOperatorAction,validOperatorActionGrants}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 const {normalizeOperatorOfferFields}=await import('../supabase/functions/_shared/operator-offer-rules.mjs');
 const tenant={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{events:true,calendar:true}};
 const event='admin.event-tickets.rules.save', calendar='admin.calendar-items.rules.save';
 const tier={allowedTierKeys:['gold'],visibilityPolicy:'higher_preview'};
 const amount={minBookingAmountMode:'selected_services',minBookingAmount:890,minBookingServiceIds:['service-a']};
 const helpers={serviceIds:async values=>values.filter(id=>id==='service-a'),serviceGroups:async values=>values};
 assert.equal(validOperatorActionGrants(['events.tiers','calendar.amount'],tenant.features),true);
 assert.doesNotThrow(()=>assertOperatorAction(['events.tiers'],'api',event,{rules:tier}));
 assert.doesNotThrow(()=>assertOperatorAction(['events.manage'],'api',event,{rules:tier}));
 assert.throws(()=>assertOperatorAction(['events.tiers'],'api',calendar,{rules:tier}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertOperatorAction(['events.tiers'],'api','admin.event-tickets.save',{eventTicket:tier}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertOperatorAction(['calendar.tiers'],'api','admin.calendar-items.batch',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.throws(()=>assertBusinessAction(tenant,event,{rules:amount}),{code:'FEATURE_DISABLED'});
 assert.doesNotThrow(()=>assertBusinessAction({...tenant,features:{...tenant.features,booking:true}},event,{rules:amount}));
 const merchantBookingOnly={...tenant,operatorMerchantFeatures:{...tenant.features,booking:true}};
 assert.doesNotThrow(()=>assertBusinessAction(merchantBookingOnly,event,{rules:amount}));
 assert.throws(()=>assertBusinessAction(merchantBookingOnly,'admin.booking.list',{}),{code:'FEATURE_DISABLED'});
 assert.deepEqual(await normalizeOperatorOfferFields('events',tier,helpers),{allowed_tier_keys:['gold'],visibility_policy:'higher_preview'});
 assert.deepEqual(await normalizeOperatorOfferFields('calendar',amount,helpers),{min_booking_amount_mode:'selected_services',min_booking_amount:890,min_booking_service_ids:['service-a']});
 await assert.rejects(normalizeOperatorOfferFields('calendar',{...amount,minBookingServiceIds:['unavailable']},helpers),{code:'INVALID_OFFER_RULE_FIELDS'});
 await assert.rejects(normalizeOperatorOfferFields('events',{startsOn:'2026-02-29',endsOn:'',validityMode:'relative',validityDays:9},helpers),{code:'INVALID_OFFER_RULE_FIELDS'});
 assert.deepEqual(await normalizeOperatorOfferFields('events',{startsOn:'2026-12-11',endsOn:'',validityMode:'relative',validityDays:5},helpers),{starts_on:'2026-12-11',ends_on:null,validity_mode:'relative',validity_days:5});
});

test('AC-OPERATOR-LISTED-004: scoped offer writes use target identity and version in both the lookup and the atomic update',async()=>{
 const {saveOperatorOfferRules}=await import('../supabase/functions/_shared/operator-offer-rules.mjs');
 const version='2026-12-10T00:00:00.000Z', calls=[];
 let row={id:'internal',updated_at:version,min_booking_party_size:0,max_booking_party_size:0,title:'原名稱',status:'active'};
 const db={from(table){
  const call={table,where:[]};calls.push(call);
  return {
   select(fields){call.select=fields;return this;},
   eq(field,value){call.where.push(['eq',field,value]);return this;},
   is(field,value){call.where.push(['is',field,value]);return this;},
   update(patch){call.patch=patch;return this;},
   async maybeSingle(){return {data:call.patch?(row?{...row,...call.patch}:null):row,error:null};},
  };
 }};
 const config={db,feature:'events',id:'EVT-A',version,rules:{minBookingPartySize:2,maxBookingPartySize:2},actor:'actor',
  helpers:{serviceIds:async x=>x,serviceGroups:async x=>x},now:()=>Date.parse(version)};
 const value=await saveOperatorOfferRules(config);
 assert.equal(value.row.title,'原名稱');
 assert.equal(value.row.status,'active');
 assert.deepEqual(calls[1].patch,{min_booking_party_size:2,max_booking_party_size:2,updated_at:'2026-12-10T00:00:00.001Z',updated_by:'actor'});
 assert.ok(calls.every(call=>call.table==='event_tickets'&&call.where.some(([op,key,val])=>op==='eq'&&key==='updated_at'&&val===version)));
 assert.ok(calls[1].where.some(([op,key,val])=>op==='eq'&&key==='id'&&val==='internal'));
 assert.ok(calls.every(call=>call.where.some(([op,key,val])=>op==='is'&&key==='deleted_at'&&val===null)));
 calls.length=0;
 assert.equal((await saveOperatorOfferRules({...config,rules:{minBookingPartySize:0,maxBookingPartySize:0}})).unchanged,true);
 assert.equal(calls.length,1);
 row=null;
 await assert.rejects(saveOperatorOfferRules({...config,feature:'calendar'}),{code:'CONFLICT'});
 assert.equal(calls.at(-1).table,'calendar_items');
 assert.ok(calls.at(-1).where.some(([op,key,val])=>op==='eq'&&key==='item_type'&&val==='event'));
 assert.ok(calls.at(-1).where.some(([op,key,val])=>op==='is'&&key==='source_event_ticket_id'&&val===null));
});

test('AC-OPERATOR-LISTED-005: explicitly scoped usage records can be withheld without removing legacy member access',async()=>{
 const {assertOperatorAction,validOperatorActionGrants}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {businessBootstrap,assertBusinessAction}=await import('../supabase/functions/_shared/business-policy.mjs');
 const noRecords=['membership.records-scoped','membership.manage'];
 const records=['membership.records-scoped','membership.records'];
 const features={membership:true};
 assert.equal(validOperatorActionGrants(records,features),true);
 assert.doesNotThrow(()=>assertOperatorAction([],'api','admin.member-records.list',{}));
 assert.doesNotThrow(()=>assertOperatorAction(records,'api','admin.member-records.list',{}));
 assert.throws(()=>assertOperatorAction(noRecords,'api','admin.member-records.list',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.doesNotThrow(()=>assertOperatorAction(noRecords,'api','admin.members.list',{}));
 assert.throws(()=>assertOperatorAction(records,'api','admin.member.update',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
 assert.equal(businessBootstrap({members:[{synthetic:true}]},{features,operatorActionGrants:noRecords}).operatorCapabilities.memberRecords,false);
 assert.equal(businessBootstrap({},{features,operatorActionGrants:records}).operatorCapabilities.memberRecords,true);
 assert.equal(businessBootstrap({},{features:{membership:false},operatorActionGrants:records}).operatorCapabilities.memberRecords,false);
 const closed={status:'active',runtime_schema:'business_'+'a'.repeat(32),features:{membership:false,booking:true},operatorActionGrants:['membership.terms']};
 assert.throws(()=>assertBusinessAction(closed,'admin.terms.activate',{}),{code:'FEATURE_DISABLED'});
});

test('AC-OPERATOR-LISTED-010: offer rules receive only the tenant service picker data they need',async()=>{
 const {businessBootstrap,businessResponse}=await import('../supabase/functions/_shared/business-policy.mjs');
 const services=[{serviceId:'synthetic-service',title:'服務甲',isActive:true,serviceType:'type',testHidden:'not a picker field'}];
 const features={calendar:true,events:true,booking:false};
 const scope={features,operatorMerchantFeatures:{booking:true},operatorActionGrants:['calendar.services','calendar.amount']};
 const data={bookingServices:services,bookingServiceTypes:['type']};
 const result=businessBootstrap(data,scope);
 assert.deepEqual(result.bookingServices,[{serviceId:'synthetic-service',title:'服務甲',isActive:true,serviceType:'type'}]);
 assert.deepEqual(result.bookingServiceTypes,[]);
 assert.equal(result.features.booking,false);
 for(const noPicker of [
   {...scope,operatorMerchantFeatures:{booking:false}},
   {...scope,operatorActionGrants:['calendar.party']},
   {...scope,operatorActionGrants:['calendar.tiers']},
 ]) assert.deepEqual(businessBootstrap(data,noPicker).bookingServices,[]);
 assert.deepEqual(businessBootstrap(data,{...scope,operatorActionGrants:['events.services']}).bookingServices,result.bookingServices);
 assert.equal(Object.hasOwn(businessResponse(data,scope,'admin.event-tickets.list'),'bookingServices'),false,'an unrelated refresh does not replace the permitted catalogue');
 assert.deepEqual(businessResponse(data,{...scope,operatorActionGrants:['events.manage']},'admin.event-tickets.list').bookingServices,services);
});
