const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const migrations=path.resolve(__dirname,'../../supabase/migrations');
const executeMigration=(db,name)=>db.exec(fs.readFileSync(path.join(migrations,name),'utf8'));
const user=(n)=>'U'+n.repeat(32);
const tokenTime=()=>new Date(Date.now()+1000).toISOString(); // strictly past the route-change revocation marker, permitted 60s skew
const botId=user('b'), owner=user('2'), worker=user('4'), stranger=user('6');
const route={enabled:true,liffId:'2010999999-tech',loginChannelId:'2010999999',messagingChannelId:'2010888888',oaId:'@desk'};
const envelope={version:1,iv:'a'.repeat(16),data:'b'.repeat(48)};
const sqlPath='20261204161000_technician_line_portal.sql';
test('merchant can create and link a complete technician in one approval transaction',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'one-step-tech');
  const other=await h.approve(user('3'),'one-step-other');
  for(const tenant of [t,other])await h.db.exec(`alter table ${tenant.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  const legacyId=(await h.db.query(`insert into ${other.runtime_schema}.booking_technicians(name,created_by)
    values('歷史技師',$1) returning id`,[owner])).rows[0].id;
  for(const file of [sqlPath,'20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205090000_technician_review_provisioning.sql',
    '20261205154000_required_technician_gender.sql'])await executeMigration(h.db,file);
  const old=await h.db.query(`update ${other.runtime_schema}.booking_technicians set is_active=false
      where id=$1 returning name,gender,is_active`,[legacyId]);
  assert.deepEqual(old.rows,[{name:'歷史技師',gender:'unspecified',is_active:false}]);
  await assert.rejects(h.db.query(`update ${other.runtime_schema}.booking_technicians set name='新技師名' where id=$1`,[legacyId]),
    /INVALID_TECHNICIAN_GENDER/);
  assert.equal((await h.db.query(`update ${other.runtime_schema}.booking_technicians set gender='male' where id=$1 returning gender`,[legacyId])).rows[0].gender,'male');
  const params=(p_action,p_body={},p_actor=owner,p_tenant_id=t.id)=>
    ({p_actor,p_tenant_id,p_issued_at:tokenTime(),p_action,p_body});
  const rpc=async(name,args,error)=>{
   const r=await h.rpc(name,args);
   if(error){assert.match(r.error?.message||'missing expected error',error);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const legacy=(a,b)=>rpc('platform_technician_admin',params(a,b));
  const setup=(a,b,actor,tenant,err)=>rpc('platform_technician_review_provisioning',params(a,b,actor,tenant),err);
  await legacy('settings.save',{expectedVersion:1,settings:route,envelope,botUserId:botId});
  const self=(p_action,p_body={})=>rpc('platform_technician_request',{
    ...params(p_action,p_body,worker),p_channel_id:route.loginChannelId});
  await self('apply',{displayName:'新申請人',oaVerified:true,verifiedMessagingChannelId:route.messagingChannelId,verifiedConfigRevision:2});
  await h.db.exec(`insert into ${t.runtime_schema}.booking_service_types(name) values('核准項目類型')`);
  const {id:serviceId}=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,created_by,service_type)
     values('核准服務',$1,'核准項目類型') returning id`,[owner])).rows[0];
  const current=await setup('get');
  const a=current.applications[0];
  assert.deepEqual(current.reviewServices,[{id:serviceId,name:'核准服務'}]);
  const input={applicationId:a.id,expectedVersion:a.version,requestId:crypto.randomUUID(),status:'approved',
    roster:{name:'已建檔技師',gender:'female',sortOrder:12,serviceIds:[serviceId]}};
  await setup('approve',input,stranger,t.id,/BUSINESS_FORBIDDEN/);
  await setup('approve',input,owner,other.id,/BUSINESS_FORBIDDEN/);
  await setup('approve',{...input,expectedVersion:99},owner,t.id,/PLATFORM_CONFLICT/);
  await setup('approve',{...input,roster:{...input.roster,serviceIds:[crypto.randomUUID()]}},owner,t.id,/INVALID_TECHNICIAN_SERVICES/);
  await setup('approve',{...input,roster:{...input.roster,gender:'unspecified'}},owner,t.id,/INVALID_TECHNICIAN_GENDER/);
  assert.equal((await setup('get')).applications[0].status,'pending','bad input must roll back approval');
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.booking_technicians`)).rows[0].n,0);
  const result=await setup('approve',input);
  assert.equal(result.notification.recipientId,worker);
  assert.deepEqual(await setup('approve',input),{createdTechnicianId:result.createdTechnicianId});
  await setup('approve',{...input,roster:{...input.roster,name:'不同'}},owner,t.id,/PLATFORM_CONFLICT/);
  const stored=(await h.db.query(`select id,name,gender,sort_order,allowed_service_ids from ${t.runtime_schema}.booking_technicians`)).rows;
  assert.deepEqual(stored,[{id:result.createdTechnicianId,name:'已建檔技師',gender:'female',sort_order:12,allowed_service_ids:[serviceId]}]);
  assert.equal((await self('bootstrap')).application.linked,true);
  for(const file of ['20261204163000_technician_leave_calendar.sql','20261204204000_booking_roster_matching_primitives.sql',
    '20261205145000_technician_admin_leave_lock.sql','20261205152800_member_show_manual_technicians.sql'])
   await executeMigration(h.db,file);
  const early=fs.readFileSync(path.join(migrations,'20261205155000_technician_early_booking.sql'),'utf8');
  await h.db.exec(early.slice(early.indexOf('alter table'),early.indexOf('create function')));
  await executeMigration(h.db,'20261205163200_technician_availability_revision.sql');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_settings add column technician_hours_enabled boolean not null default true;
    update ${t.runtime_schema}.booking_settings set require_primary_technician=false,slot_interval_minutes=30`);
  const {leave_day:day,next_day:next}= (await h.db.query("select ((now() at time zone 'Asia/Taipei')::date+3)::text as leave_day,((now() at time zone 'Asia/Taipei')::date+4)::text as next_day")).rows[0];
  const list=async()=> (await rpc('platform_member_booking_date_technicians',{
    p_tenant_id:t.id,p_start_date:day,p_end_date:next})).available;
  const revisions=async()=> (await h.db.query(`select count(*)::int n from ${t.runtime_schema}.realtime_events
    where scope='member' and event_type='booking.technician.availability.changed'`)).rows[0].n;
  assert.deepEqual(await list(),{},'a newly approved technician without hours is not yet bookable');
  assert.equal((await self('schedule.save',{workStartTime:'09:00',workEndTime:'12:00'})).schedule.workStartTime,'09:00');
  assert.equal(await revisions(),1);
  assert.deepEqual(await list(),{[day]:['已建檔技師'],[next]:['已建檔技師']},'saving own hours makes the technician bookable without an admin leave save');
  await self('vacation.add',{startDate:day,endDate:day});
  assert.equal(await revisions(),2);
  assert.deepEqual(await list(),{[next]:['已建檔技師']},'saved self-leave only hides the leave date without an admin save');
  const linked=(await setup('get')).applications[0];
  await setup('approve',{...input,expectedVersion:linked.version,requestId:crypto.randomUUID()},owner,t.id,/TECHNICIAN_ALREADY_LINKED/);
  const {anon,service_role}=(await h.db.query(`select
    has_function_privilege('anon','public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)','execute') anon,
    has_function_privilege('service_role','public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)','execute') service_role`)).rows[0];
  assert.equal(anon,false);assert.equal(service_role,true);

  // This fixture starts from an older Blueprint. Replay the production
  // gender migration's real column-template portion before provisioning a
  // fresh shop through the normal merchant approval path.
  const blueprintSql=fs.readFileSync(path.join(migrations,'20261201103000_booking_service_type_gender_and_technician_eligibility.sql'),'utf8');
  const start=blueprintSql.indexOf('  SELECT snapshot INTO STRICT v_template',blueprintSql.indexOf('-- Future merchants inherit'));
  const end=blueprintSql.indexOf('  SELECT snapshot INTO STRICT v_template',start+1);
  assert.ok(start>=0&&end>start,'gender column-template migration anchor');
  await h.db.exec('do $fixture$ declare v_template jsonb; begin '+blueprintSql.slice(start,end)+' end $fixture$;');
  const fresh=await h.approve(user('7'),'gender-after-migration');
  const trigger=(await h.db.query(`select exists(select 1 from pg_trigger
     where tgrelid='${fresh.runtime_schema}.booking_technicians'::regclass
     and tgname='booking_technician_gender_required') ok`)).rows[0].ok;
  assert.equal(trigger,true,'normal provisioning installs the guard after creating the technician table');
  await assert.rejects(h.db.query(`insert into ${fresh.runtime_schema}.booking_technicians(name,created_by) values('缺少性別',$1)`,[owner]),
    /INVALID_TECHNICIAN_GENDER/);
  assert.equal((await h.db.query(`insert into ${fresh.runtime_schema}.booking_technicians(name,gender,created_by)
      values('有性別的新技師','female',$1) returning gender`,[owner])).rows[0].gender,'female');
 }finally{await h.db.close();}
});

test('AC-OPERATOR-LISTED-006: delegated technician review is atomic and does not grant general roster or LINE management',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'operator-tech-approval');
  const other=await h.approve(user('3'),'operator-tech-other');
  const reviewer=user('6'), clerk=user('7');
  for(const tenant of [t,other])await h.db.exec(`alter table ${tenant.runtime_schema}.booking_technicians add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  for(const file of [sqlPath,'20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205090000_technician_review_provisioning.sql',
    '20261205154000_required_technician_gender.sql','20261205162700_merchant_operator_action_grants.sql'])
   await executeMigration(h.db,file);
  const scopeGuards=fs.readFileSync(path.join(migrations,'20261205162800_merchant_operator_action_platform_rpc.sql'),'utf8')
    .split('\n').filter(line=>!line.includes("('public.platform_")||
      line.includes("('public.platform_technician_admin(")||line.includes("('public.platform_technician_review_provisioning(")).join('\n');
  await h.db.exec(scopeGuards);
  const confirmation=fs.readFileSync(path.join(migrations,'20261205164205_admin_confirmation_both_notices.sql'),'utf8');
  await h.db.exec(confirmation.split('-- Retain existing event keys')[0]);
  await executeMigration(h.db,'20261210142116_individual_operator_listed_permissions.sql');
  const features={membership:true,booking:true};
  await h.db.query('update platform_private.tenants set features=features||$2::jsonb where id=$1',[t.id,features]);
  for(const actor of [reviewer,clerk]) await h.db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員測試','operator_admin','active',1,$3)`,[t.id,actor,features]);
  const rpc=async(name,args,expected)=>{
   const r=await h.rpc(name,args);
   if(expected){assert.match(r.error?.message||'missing expected error',expected);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const grant=(actor,version,details) => rpc('platform_root_review_merchant_operator',{
   p_actor:h.root,p_tenant_id:t.id,p_target:actor,p_expected_version:version,p_decision:'active',
   p_features:{...features,_actionGrants:details}});
  await grant(reviewer,1,['booking.technician-review','membership.records-scoped']);
  await grant(clerk,1,['membership.records','membership.records-scoped']);
  await grant(reviewer,2,['booking.technician-review']); // Old UI cannot accidentally turn records back on.
  const authorization=(actor,tenant=t)=>rpc('platform_operator_authorization',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:tokenTime()});
  assert.deepEqual((await authorization(reviewer))._actionGrants,['booking.technician-review','membership.records-scoped']);
  assert.deepEqual((await authorization(clerk))._actionGrants,['membership.records','membership.records-scoped']);
  assert.equal(await authorization(reviewer,other),null);
  const admin=(name,p_action,p_body={},p_actor=owner,p_tenant_id=t.id,expected)=>rpc(name,{
   p_actor,p_tenant_id,p_issued_at:tokenTime(),p_action,p_body},expected);
  await admin('platform_technician_admin','settings.save',{expectedVersion:1,settings:route,envelope,botUserId:botId});
  await rpc('platform_technician_request',{p_tenant_id:t.id,p_actor:worker,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),
   p_action:'apply',p_body:{displayName:'新申請技師',oaVerified:true,verifiedMessagingChannelId:route.messagingChannelId,verifiedConfigRevision:2}});
  await h.db.exec(`insert into ${t.runtime_schema}.booking_service_types(name) values('預約項目類型')`);
  const {id:serviceId}=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,created_by,service_type)
   values('預約服務',$1,'預約項目類型') returning id`,[owner])).rows[0];
  const {applications}=await admin('platform_technician_review_provisioning','get',{},reviewer);
  const [app]=applications;
  const roster={name:'新技師',gender:'female',sortOrder:12,serviceIds:[serviceId]};
  const payload={applicationId:app.id,expectedVersion:app.version,requestId:crypto.randomUUID(),status:'approved',roster};
  await admin('platform_technician_review_provisioning','approve',payload,clerk,t.id,/BUSINESS_FORBIDDEN/);
  await admin('platform_technician_review_provisioning','approve',payload,reviewer,other.id,/BUSINESS_FORBIDDEN/);
  await admin('platform_technician_admin','settings.save',{},reviewer,t.id,/BUSINESS_FORBIDDEN/);
  await admin('platform_technician_admin','roster.create',{...roster,applicantId:app.id,isActive:true,requestId:crypto.randomUUID()},reviewer,t.id,/BUSINESS_FORBIDDEN/);
  const result=await admin('platform_technician_review_provisioning','approve',payload,reviewer);
  assert.equal(result.notification.recipientId,worker);
  assert.ok(result.createdTechnicianId);
  assert.deepEqual(await admin('platform_technician_review_provisioning','approve',payload,reviewer),{createdTechnicianId:result.createdTechnicianId});
  await grant(reviewer,3,[]);
  await admin('platform_technician_review_provisioning','approve',payload,reviewer,t.id,/BUSINESS_FORBIDDEN/);
  const a=(await h.db.query(`select has_function_privilege('anon','platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)','execute') as allowed`)).rows[0];
  assert.equal(a.allowed,false);
 }finally{await h.db.close();}
});

test('Owner technician roster and leave settings keep read and write permissions separate',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'owner-tech-scope');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  for(const file of [sqlPath,'20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205090000_technician_review_provisioning.sql',
    '20261205154000_required_technician_gender.sql','20261205162700_merchant_operator_action_grants.sql',
    '20261211092000_merchant_owner_operation_grants.sql'])await executeMigration(h.db,file);
  const sql=name=>fs.readFileSync(path.join(migrations,name),'utf8');
  await h.db.exec(sql('20261204123000_frontdesk_operator_settings_access.sql').split('-- Preserve deployed frontdesk')[0]);
  const scopeGuards=sql('20261205162800_merchant_operator_action_platform_rpc.sql').split('\n')
    .filter(line=>!line.includes("('public.platform_")||line.includes("('public.platform_technician_admin(")
     ||line.includes("('public.platform_technician_review_provisioning(")||line.includes("('public.platform_admin_technician_availability(")).join('\n');
  const availSql=sql('20261205145000_technician_admin_leave_lock.sql');
  const avail=availSql.slice(availSql.indexOf('create or replace function public.platform_admin_technician_availability('));
  await h.db.exec(avail.slice(0,avail.indexOf('end $fn$;')+'end $fn$;'.length));
  await h.db.exec(scopeGuards);
  await h.db.exec(sql('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
  await executeMigration(h.db,'20261210142116_individual_operator_listed_permissions.sql');
  const leaveSql=sql('20261205163000_technician_self_leave_policy.sql');
  await h.db.exec(leaveSql.split('create function platform_private.technician_leave_validate_policy')[0]);
  const leave=leaveSql.slice(leaveSql.indexOf('create function public.platform_admin_technician_leave_policy('));
  await h.db.exec(leave.slice(0,leave.indexOf('end $fn$;')+'end $fn$;'.length));
  await executeMigration(h.db,'20261211094600_merchant_owner_central_permissions.sql');
  await executeMigration(h.db,'20261211094700_merchant_owner_technician_permissions.sql');
  const replacement=sql('20261204204600_booking_roster_internal_base_writers.sql');
  const helper=replacement.indexOf('create function platform_private.booking_roster_replace_once');
  await h.db.exec(replacement.slice(helper,replacement.indexOf('$fn$;',replacement.indexOf('$fn$',helper)+4)+5));
  await executeMigration(h.db,'20261214061500_merchant_owner_technician_availability_grant.sql');
  const definition=(await h.db.query("select pg_get_functiondef('public.platform_admin_technician_availability(text,uuid,timestamptz,uuid,text,jsonb)'::regprocedure) as source")).rows[0].source;
  assert.match(definition,/if p_action<>'get' and not platform_private\.merchant_owner_permission_allows\([\s\S]*?array\['booking'\],array\['booking\.roster'\]\)/);
  assert.match(definition,/require_operator_action\(p_actor,p_tenant_id,p_issued_at,case when p_action<>'get' then 'booking\.roster' end\)/);

  await h.db.query("update platform_private.tenants set features=features||'{\"membership\":true,\"booking\":true}'::jsonb where id=$1",[t.id]);
  const args=action=>({p_action:action,p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_body:{}});
  const r=(rpc,action,extra={})=>h.rpc(rpc,{...args(action),...extra});
  const change=(v,f,a)=>h.rpc('platform_root_save_merchant_owner_permissions',{
    p_actor:h.root,p_tenant_id:t.id,p_target:owner,p_expected_version:v,p_features:f,p_actions:a});
  assert.equal((await change(0,{booking:true},['booking.technician-review'])).error,null);
  assert.equal((await r('platform_technician_admin','get')).data?.canEditSettings,false);
  assert.equal((await r('platform_admin_technician_leave_policy','get')).data?.canSave,false);
  assert.match((await r('platform_admin_technician_leave_policy','save')).error?.message||'',/BUSINESS_FORBIDDEN/);
  assert.match((await r('platform_technician_admin','settings.save')).error?.message||'',/BUSINESS_FORBIDDEN/);
  assert.equal((await change(1,{membership:true},[])).error,null);
  const params={p_technician_id:crypto.randomUUID()};
  for(const [rpc,extra] of [['platform_technician_admin',{}],['platform_admin_technician_leave_policy',{}],['platform_admin_technician_availability',params]])
   assert.match((await r(rpc,'get',extra)).error?.message||'',/BUSINESS_FORBIDDEN/);
  assert.equal((await change(2,null,null)).error,null);
  // The released RPC is a wrapper; install against the same wrapped and
  // owner-scoped function chain, not the older standalone technician RPC.
  await executeMigration(h.db,'20261216005500_technician_roster_profile_boundary.sql');
  await executeMigration(h.db,'20261221050000_technician_line_setting_acl.sql');
  const routeSave=(version,settings)=>r('platform_technician_admin','settings.save',{
    p_body:{expectedVersion:version,settings,envelope,botUserId:botId}});
  const saved=await routeSave(1,route);
  assert.equal(saved.error,null);assert.equal(saved.data.version,2);
  await h.db.query(`insert into platform_private.merchant_setting_grants
   (tenant_id,admin_line_user_id,member_line,client_title,version) values ($1,$2,false,true,1)`,[t.id,owner]);
  const baseline=await r('platform_technician_admin','get',{p_body:{}});
  assert.equal(baseline.error,null);assert.equal(baseline.data.canEditSettings,false);
  assert.equal(baseline.data.version,2);
  const denied=await routeSave(2,{...route,enabled:false});
  assert.match(denied.error?.message||'',/MERCHANT_SETTING_FORBIDDEN/);
  const publicBefore=(await h.rpc('platform_technician_public',{p_slug:t.slug})).data;
  assert.equal(publicBefore.enabled,true);
  await h.db.query('update platform_private.merchant_setting_grants set member_line=true,version=2 where tenant_id=$1 and admin_line_user_id=$2',[t.id,owner]);
  const recovered=await r('platform_technician_admin','get');
  assert.equal(recovered.data.canEditSettings,true);assert.equal(recovered.data.version,2);
  const final=await routeSave(2,{...route,enabled:false});
  assert.equal(final.error,null);assert.equal(final.data.version,3);
  assert.equal((await h.rpc('platform_technician_public',{p_slug:t.slug})).data.enabled,false);
  const privileges=await h.db.query(`select has_function_privilege('anon','public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)','execute') as wrapper,
    has_function_privilege('authenticated','platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)','execute') as implementation`);
  assert.deepEqual(privileges.rows[0],{wrapper:false,implementation:false});
  assert.equal((await r('platform_technician_admin','get')).data?.canEditSettings,true);
  assert.equal((await r('platform_admin_technician_leave_policy','get')).data?.canSave,true);
  assert.equal((await change(3,{booking:true},['booking.technician-review'])).error,null);
  assert.equal((await r('platform_technician_admin','get')).data?.canEditSettings,false);
  assert.match((await routeSave(3,route)).error?.message||'',/BUSINESS_FORBIDDEN/);
  assert.equal((await change(4,null,null)).error,null);
 }finally{await h.db.close();}
});
