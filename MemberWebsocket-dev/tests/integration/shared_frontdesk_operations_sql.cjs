const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const sql=(name)=>readFileSync(path.join(__dirname,'../../supabase/migrations',name),'utf8');
const user=(value)=>'U'+value.repeat(32);
const issued=()=>new Date(Date.now()+300).toISOString();
const issuer='https://access.line.me';
const channel='2010111222',rotated='2010111333';

test('shared frontdesk foundation: root-only explicit grants, current Login identity, per-merchant scope and disabled operations',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const owner=user('2'),ownerB=user('3'),staff=user('4'),operator=user('8');
  const a=await h.approve(owner,'frontdesk-shared-a'),b=await h.approve(ownerB,'frontdesk-shared-b');
  // Exact historical frontdesk eligibility and rejection function definitions
  // are used without unrelated history/workflow DDL from those migrations.
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
    '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql'])await h.db.exec(sql(name));
  const regular=sql('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(regular.slice(regular.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),
   regular.indexOf('-- Add nullable snapshots')));
  const vacation=sql('20261124134500_frontdesk_vacation_technicians.sql');
  await h.db.exec(vacation.slice(vacation.indexOf('do $rejection_policy_field$'),
   vacation.indexOf('-- Service-role only.')));
  await h.db.exec(sql('20261124163000_rejection_reason_removal.sql'));
  const simpler=sql('20261124163500_rejection_reasons_saved_or_removed.sql');
  await h.db.exec(simpler.slice(simpler.indexOf('do $simplify_policy$'),
   simpler.indexOf('do $simplify_rejection_selection$')));
  const modification=sql('20261124233000_frontdesk_modification_review_and_rejection_reasons.sql');
  await h.db.exec(modification.slice(modification.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),
   modification.indexOf('-- Preserve existing merchant policy exactly')));
  const sentinel={booking:{frontdesk:{enabled:true,loginChannelId:'2010111999',liffId:'2010111999-local',
   messagingChannelId:'2010222333',sharedOutboundOnly:true,rejectionSettings:{sentinel:'merchant-owned'}}}};
  await h.db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb,
   module_line=$1 where id=any($2::uuid[])`,[sentinel,[a.id,b.id]]);
  await h.db.exec(sql('20261204190000_shared_frontdesk_operations_foundation.sql'));
  const call=async(name,args={},error)=>{
   const r=await h.rpc(name,args);
   if(error){assert.match(r.error?.message||JSON.stringify(r.data),new RegExp(error));return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const rootCall=(p_action,p_body={},p_actor=h.root,error)=>call('platform_root_shared_frontdesk',{p_action,p_body,p_actor},error);
  const mutate=async(action,body={},version=null,actor=h.root,error)=>{
   const expectedVersion=version??(await rootCall('get')).version;
   return rootCall(action,{...body,expectedVersion,requestId:crypto.randomUUID()},actor,error);
  };
  const idArgs=(override={})=>({p_actor:staff,p_channel_id:channel,p_issuer:issuer,p_issued_at:issued(),...override});
  const apply=(override={},error)=>call('platform_shared_frontdesk_apply',{...idArgs(override),p_display_name:'共用櫃檯同仁'},error);
  const stores=(override={},error)=>call('platform_shared_frontdesk_stores',idArgs(override),error);
  const resolve=(tenant=a,scope='read',override={},error)=>call('platform_shared_frontdesk_resolve',
   {...idArgs(override),p_tenant_id:tenant.id,p_scope:scope},error);
  const consent=(tenant=a,actor=owner,enabled=null,error)=>call('platform_shared_frontdesk_merchant_consent',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issued(),p_action:enabled===null?'get':'save',p_enabled:enabled
  },error);
  assert.deepEqual(await call('platform_shared_frontdesk_public'),{enabled:false});
  assert.deepEqual((await rootCall('get')).stores.map(x=>x.enabled),[false,false]);
  assert.deepEqual((await rootCall('get')).staff,[]);
  assert.deepEqual(await consent(),{enabled:false,rootConfigured:false,rootEnabled:false,active:false,sharedLiffId:null});
  await apply({},'SHARED_FRONTDESK_UNAVAILABLE');

  await h.db.query('select public.platform_record_access_request($1,$2)',[operator,'平台管理操作員']);
  await h.db.query('update platform_private.super_admins set enabled=true where line_user_id=$1',[operator]);
  assert.equal((await h.db.query('select public.platform_is_super_admin($1) allowed',[operator])).rows[0].allowed,true);
  await rootCall('get',{},operator,'PLATFORM_ROOT_REQUIRED');
  await rootCall('get',{},owner,'PLATFORM_ROOT_REQUIRED');
  // The browser consults the same singleton predicate, not the broader platform policy.
  const bootstrap=await h.call({action:'platform.bootstrap'});
  assert.equal(bootstrap.status,200);
  assert.equal(bootstrap.body.data.canManageSharedFrontdesk,true);
  const rootSettings=await h.call({action:'platform.root.frontdesk-shared.get'});
  assert.equal(rootSettings.status,200);
  assert.equal(rootSettings.body.data.version,(await rootCall('get')).version);
  await h.call({action:'platform.bootstrap'},'manager'); // Register the verified fixture manager.
  await h.db.query('update platform_private.super_admins set enabled=true where line_user_id=$1',[owner]);
  const delegate=await h.call({action:'platform.bootstrap',canManageSharedFrontdesk:true},'manager');
  assert.equal(delegate.status,200);
  assert.equal(delegate.body.data.canManageSharedFrontdesk,false);
  const denied=await h.call({action:'platform.root.frontdesk-shared.get'},'manager');
  assert.equal(denied.status,403);
  assert.equal(denied.body.error.code,'PLATFORM_ROOT_REQUIRED');
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[owner]);
  const start={enabled:true,loginChannelId:channel,liffId:channel+'-shared'};
  await mutate('portal.save',start,null,owner,'PLATFORM_ROOT_REQUIRED');
  await mutate('portal.save',start);
  assert.deepEqual(await call('platform_shared_frontdesk_public'),{enabled:true,liffId:start.liffId,loginChannelId:channel});
  await apply({p_issuer:'https://untrusted.example'},'SHARED_FRONTDESK_AUTH_INVALID');
  await apply({p_channel_id:'2010111999'},'SHARED_FRONTDESK_AUTH_INVALID');
  assert.deepEqual(await apply(),{status:'pending',displayName:'共用櫃檯同仁'});
  await stores({},'SHARED_FRONTDESK_STAFF_NOT_APPROVED');
  const person=(await rootCall('get')).staff[0];
  assert.equal(person.status,'pending');assert.equal(person.lineUserId,undefined);
  const storePolicy={tenantId:a.id,enabled:true,shareStaffRoster:true,shareRejectionPolicy:true,
   allowConfirm:true,allowReject:true,allowNotify:true};
  const grant={tenantId:a.id,staffId:person.id,canReview:true,canNotify:false};
  await mutate('grant.save',grant,null,h.root,'SHARED_FRONTDESK_STORE_NOT_OPTED_IN');
  const storeCommit=await mutate('store.save',storePolicy);
  assert.equal(storeCommit.tenantId,a.id);
  await mutate('grant.save',grant,null,h.root,'SHARED_FRONTDESK_STAFF_NOT_APPROVED');
  const rootVersion=(await rootCall('get')).version;
  const approval={staffId:person.id,staffVersion:person.version,status:'approved',
   expectedVersion:rootVersion,requestId:crypto.randomUUID()};
  const approved=await rootCall('staff.review',approval);
  assert.deepEqual(await rootCall('staff.review',approval),approved);
  await rootCall('staff.review',{...approval,status:'rejected'},h.root,'PLATFORM_REQUEST_CONFLICT');
  assert.deepEqual(await stores(),{stores:[]},'shared OA, shared staff status and store opt-in do not grant access separately');
  await resolve(a,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await mutate('grant.save',grant);
  assert.deepEqual(await stores(),{stores:[]},'even root opt-in and a staff grant cannot bypass merchant consent');
  await resolve(a,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await consent(a,h.root,true,'PLATFORM_QUALIFICATION_REQUIRED');
  await consent(a,ownerB,true,'PLATFORM_TENANT_NOT_FOUND');
  assert.deepEqual(await consent(a,owner,true),{enabled:true,rootConfigured:true,rootEnabled:true,active:true,sharedLiffId:start.liffId});
  assert.equal((await rootCall('get')).stores.find(x=>x.tenantId===a.id).merchantOptedIn,true);
  assert.deepEqual(await stores(),{stores:[{business:a.slug,name:a.name,canConfirm:true,canReject:true,canNotify:false}]});
  assert.deepEqual(await resolve(a,'confirm'),{business:a.slug,name:a.name,scope:'confirm'});
  await resolve(a,'notify',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await resolve(b,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await resolve(a,'confirm',{p_actor:owner},'SHARED_FRONTDESK_STAFF_NOT_APPROVED');
  // Even approved shared users with merchant grants cannot call the existing
  // local operation with the shared LINE audience. No booking execution is wired.
  await call('platform_frontdesk_request',{
   p_actor:staff,p_channel_id:channel,p_issued_at:issued(),
   p_tenant_id:a.id,p_action:'bookings',p_body:{}
  },'FRONTDESK_AUTH_INVALID');
  const reasons=(await rootCall('get')).rejectionPolicy;
  reasons.dropdownTitle='共用拒絕原因';
  reasons.modification.dropdownTitle='共用改期拒絕原因';
  await mutate('rejection-policy.save',{rejectionPolicy:reasons},null,operator,'PLATFORM_ROOT_REQUIRED');
  await mutate('rejection-policy.save',{rejectionPolicy:reasons});
  const rejection=await resolve(a,'reject');
  assert.equal(rejection.sharedRejectionPolicy.dropdownTitle,reasons.dropdownTitle);
  assert.equal(rejection.sharedRejectionPolicy.modification.dropdownTitle,reasons.modification.dropdownTitle);
  assert.equal((await resolve(a,'read')).sharedRejectionPolicy,undefined);

  // Re-enabling an entitlement must not revive old LINE sessions, including
  // merchants that only have a shared portal (no local frontdesk config).
  const bookingOps=sql('20261204191000_shared_frontdesk_booking_operations.sql');
  await h.db.exec(bookingOps.slice(0,bookingOps.indexOf('-- Resolve the actual reason')));
  const entryDDL=sql('20261215104500_frontdesk_access_invalidation.sql');
  await h.db.exec(entryDDL.slice(entryDDL.indexOf('create function public.platform_shared_frontdesk_review_entry'),
   entryDDL.indexOf('-- Dedicated private access topic')));
  const waitingURL='https://waiting.example.test/review';
  const reviewEntry=(slug=a.slug,override={})=>call('platform_shared_frontdesk_review_entry',{...idArgs(override),p_slug:slug});
  await h.db.query("update platform_private.tenants set module_line=jsonb_set(module_line,'{booking,frontdesk,pendingRedirectUrl}',to_jsonb($2::text),true) where id=$1",[a.id,waitingURL]);
  assert.equal((await reviewEntry()).pendingRedirectUrl,undefined);
  assert.equal((await reviewEntry(b.slug)).pendingRedirectUrl,undefined);
  for (const feature of ['booking','frontdesk']) {
   const beforeDisable=new Date().toISOString();
   await h.db.query("update platform_private.tenants set features=jsonb_set(features,array[$2::text],'false') where id=$1",[a.id,feature]);
   assert.deepEqual(await stores(),{stores:[]});
   assert.equal((await reviewEntry()).pendingRedirectUrl,waitingURL,feature+' disabled');
   await h.db.query("update platform_private.tenants set features=jsonb_set(features,array[$2::text],'true') where id=$1",[a.id,feature]);
   assert.deepEqual(await stores({p_issued_at:beforeDisable}),{stores:[]});
   assert.equal((await reviewEntry(a.slug,{p_issued_at:beforeDisable})).pendingRedirectUrl,waitingURL);
   assert.equal((await reviewEntry()).pendingRedirectUrl,undefined);
   await resolve(a,'confirm',{p_issued_at:beforeDisable},'SHARED_FRONTDESK_AUTH_INVALID');
   assert.equal((await resolve(a,'confirm')).business,a.slug);
  }
  await h.db.query("update platform_private.tenants set module_line=$2 where id=$1",[a.id,sentinel]);

  // Operations scoped to a store and permission bit; store deletion/revocation
  // cannot be bypassed via an old list response, an old token or another OA.
  const oldToken=new Date().toISOString();
  await consent(a,owner,false);
  assert.deepEqual(await stores(),{stores:[]});
  await resolve(a,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await consent(a,owner,true);
  await resolve(a,'confirm',{p_issued_at:oldToken},'SHARED_FRONTDESK_AUTH_INVALID');
  assert.equal((await resolve(a,'confirm')).business,a.slug);
  await mutate('grant.save',{...grant,canReview:false,canNotify:true});
  assert.deepEqual(await stores(),{stores:[{business:a.slug,name:a.name,canConfirm:false,canReject:false,canNotify:true}]});
  await resolve(a,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  assert.deepEqual(await resolve(a,'notify'),{business:a.slug,name:a.name,scope:'notify'});
  await mutate('grant.save',grant);
  await resolve(a,'confirm',{p_issued_at:oldToken},'SHARED_FRONTDESK_AUTH_INVALID');
  await mutate('store.save',{...storePolicy,allowConfirm:false});
  await resolve(a,'confirm',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  assert.equal((await resolve(a,'reject')).business,a.slug);
  await mutate('store.save',{...storePolicy,enabled:false});
  assert.deepEqual(await stores(),{stores:[]});
  await resolve(a,'reject',{},'SHARED_FRONTDESK_STORE_FORBIDDEN');
  await mutate('store.save',storePolicy);
  const oldStaff=(await rootCall('get')).staff[0];
  await mutate('staff.review',{staffId:person.id,staffVersion:oldStaff.version,status:'suspended'});
  await stores({},'SHARED_FRONTDESK_STAFF_NOT_APPROVED');
  await mutate('staff.review',{staffId:person.id,staffVersion:oldStaff.version+1,status:'approved'});
  assert.equal((await resolve(a,'confirm')).business,a.slug);
  await resolve(a,'confirm',{p_issued_at:oldToken},'SHARED_FRONTDESK_AUTH_INVALID');
  await h.db.query("update platform_private.tenants set status='suspended' where id=$1",[a.id]);
  assert.deepEqual(await stores(),{stores:[]});
  await resolve(a,'confirm',{},'FRONTDESK_UNAVAILABLE');
  await h.db.query("update platform_private.tenants set status='active' where id=$1",[a.id]);
  await mutate('portal.save',{enabled:true,loginChannelId:rotated,liffId:rotated+'-shared'});
  await stores({},'SHARED_FRONTDESK_AUTH_INVALID');
  await mutate('portal.save',start);
  await stores({},'SHARED_FRONTDESK_STAFF_NOT_APPROVED','rotating back cannot revive shared staff proof or grants');
  assert.deepEqual(await apply(),{status:'pending',displayName:'共用櫃檯同仁'});
  assert.notEqual((await rootCall('get')).staff[0].id,person.id);

  const current=(await h.db.query('select module_line from platform_private.tenants where id=any($1::uuid[])',[[a.id,b.id]])).rows;
  assert.deepEqual(current.map(x=>x.module_line),[sentinel,sentinel]);
  for(const role of ['anon','authenticated','service_role']){
   assert.equal((await h.db.query("select has_table_privilege($1,'platform_private.shared_frontdesk_grants','SELECT') allowed",[role])).rows[0].allowed,false);
   assert.equal((await h.db.query("select has_function_privilege($1,'public.platform_shared_frontdesk_public()','EXECUTE') allowed",[role])).rows[0].allowed,role==='service_role');
  }
 }finally{await h.db.close();}
});

test('copy entrance: exact merchant feature, saved preference, root consent and effective source route',async()=>{
 const {PGlite}=require('@electric-sql/pglite');const db=new PGlite();
 const a='10000000-0000-4000-8000-000000000001',b='10000000-0000-4000-8000-000000000002';
 const schema='business_'+a.replaceAll('-',''),other='business_'+b.replaceAll('-','');
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create schema platform_private;create schema ${schema};create schema ${other};
   create table platform_private.tenants(id uuid primary key,slug text,owner_line_user_id text,status text,runtime_schema text,features jsonb,expires_at timestamptz,module_line jsonb);
   create table platform_private.admin_qualifications(applicant_line_user_id text primary key,status text);
   insert into platform_private.admin_qualifications values('owner-a','approved'),('owner-b','approved');
   insert into platform_private.tenants values
    ('${a}','shop-a','owner-a','active','${schema}','{"booking":true,"frontdesk":true}',now()+interval '1 day','{"booking":{"frontdesk":{"enabled":true,"liffId":"2010111999-local","loginChannelId":"2010111999"}}}'),
    ('${b}','shop-b','owner-b','active','${other}','{"booking":true,"frontdesk":true}',now()+interval '1 day','{"booking":{"frontdesk":{"enabled":true,"liffId":"2010111998-other","loginChannelId":"2010111998"}}}');
   create table ${schema}.booking_settings(id int primary key,append_frontdesk_copy_link boolean not null);
   create table ${other}.booking_settings(id int primary key,append_frontdesk_copy_link boolean not null);
   insert into ${schema}.booking_settings values(1,true);insert into ${other}.booking_settings values(1,false);
   create table platform_private.shared_frontdesk_portal(singleton boolean,enabled boolean,liff_id text,login_channel_id text);
   insert into platform_private.shared_frontdesk_portal values(true,true,'2010111222-shared','2010111222');
   create table platform_private.shared_frontdesk_stores(tenant_id uuid,enabled boolean);
   create table platform_private.shared_frontdesk_merchant_consents(tenant_id uuid,enabled boolean);
   -- Existing source eligibility has its own integration suite. Inject only
   -- its already-authorized return contract for resolving the public URL.
   create table platform_private.fixture_effective_source(tenant_id uuid,route jsonb);
   create function platform_private.merchant_frontdesk_shared_active(t platform_private.tenants) returns jsonb
   language sql as $$select route from platform_private.fixture_effective_source where tenant_id=t.id$$;
  `);
  const tenantFn=sql('20261119150000_frontdesk_independent_feature_grant.sql');
  await db.exec(tenantFn.slice(tenantFn.indexOf('create or replace function platform_private.frontdesk_tenant'),tenantFn.indexOf('create or replace function public.platform_frontdesk_admin')));
  const migration='20261224006700_booking_copy_frontdesk_route.sql';
  if(require('node:fs').existsSync(path.join(__dirname,'../../supabase/migrations',migration)))await db.exec(sql(migration));
  const read=async id=>(await db.query('select public.platform_booking_copy_frontdesk($1) r',[id])).rows[0].r;
  const expected=route=>({business:'shop-a',appendFrontdeskCopyLink:true,frontdeskCopyRoute:route});
  const local='https://liff.line.me/2010111999-local?business=shop-a';
  assert.deepEqual(await read(a),expected(local));
  assert.deepEqual(await read(b),{business:'shop-b',appendFrontdeskCopyLink:false,frontdeskCopyRoute:''});
  await db.query('insert into platform_private.shared_frontdesk_stores values($1,true)',[a]);
  assert.deepEqual(await read(a),expected(local),'root grant alone not active');
  await db.query('insert into platform_private.shared_frontdesk_merchant_consents values($1,true)',[a]);
  assert.deepEqual(await read(a),expected('https://liff.line.me/2010111222-shared?business=shop-a'));
  await db.query('insert into platform_private.fixture_effective_source values($1,$2)',[a,{business:'shop-b',liffId:'2010111998-other',loginChannelId:'2010111998',envelope:'private',staff:'private'}]);
  assert.deepEqual(await read(a),expected('https://liff.line.me/2010111998-other?business=shop-b&targetBusiness=shop-a'));
  await db.query("update platform_private.fixture_effective_source set route=route||'{\"liffId\":\"bad\"}'::jsonb where tenant_id=$1",[a]);
  assert.deepEqual(await read(a),expected(''),'invalid authoritative source cannot fall back');
  await db.exec('delete from platform_private.fixture_effective_source;update platform_private.shared_frontdesk_merchant_consents set enabled=false');
  assert.deepEqual(await read(a),expected(local));
  await db.exec(`update ${schema}.booking_settings set append_frontdesk_copy_link=false`);
  assert.deepEqual(await read(a),{business:'shop-a',appendFrontdeskCopyLink:false,frontdeskCopyRoute:''});
  await db.exec(`update platform_private.tenants set features='{"booking":true,"frontdesk":false}' where id='${a}'`);
  await assert.rejects(read(a),/FRONTDESK_UNAVAILABLE/);
  await assert.rejects(read('10000000-0000-4000-8000-000000000099'),/FRONTDESK_UNAVAILABLE/);
  const grants=(await db.query("select has_function_privilege('anon','public.platform_booking_copy_frontdesk(uuid)','execute') a,has_function_privilege('authenticated','public.platform_booking_copy_frontdesk(uuid)','execute') b,has_function_privilege('service_role','public.platform_booking_copy_frontdesk(uuid)','execute') s")).rows[0];
  assert.deepEqual(grants,{a:false,b:false,s:true});
 }finally{await db.close()}
});
