const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const migrations=path.resolve(__dirname,'../../supabase/migrations');
const executeMigration=(db,name)=>db.exec(fs.readFileSync(path.join(migrations,name),'utf8'));
const user=(n)=>'U'+n.repeat(32);
const tokenTime=()=>new Date(Date.now()+1000).toISOString(); // strictly past the route-change revocation marker, permitted 60s skew
const botId=user('b'), owner=user('2'), worker=user('4'), replacement=user('5'), stranger=user('6');
const route={enabled:true,liffId:'2010999999-tech',loginChannelId:'2010999999',messagingChannelId:'2010888888',oaId:'@desk'};
const envelope={version:1,iv:'a'.repeat(16),data:'b'.repeat(48)};
const sqlPath='20261204161000_technician_line_portal.sql';
test('technician portal with real PostgreSQL semantics: merchant isolation, proof, approval, pairing, availability, revocation',async()=>{
 const h=await fixture();
 try {
  const t=await h.approve(owner,'technician-demo');
  // The October template predates the production roster and participant
  // gender columns. Mirror those fields for the day projection.
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[];
    alter table ${t.runtime_schema}.booking_participants add column gender text`);
  await executeMigration(h.db,sqlPath);
  await executeMigration(h.db,'20261205163240_technician_application_page_title.sql');
  await executeMigration(h.db,'20261204163000_technician_leave_calendar.sql');
  await executeMigration(h.db,'20261204193000_admin_technician_leave_calendar.sql');
  await executeMigration(h.db,'20261204200000_technician_roster_lifecycle.sql');
  await executeMigration(h.db,'20261204162000_technician_booking_notices.sql');
  await executeMigration(h.db,'20261204192800_technician_notices_without_expiration.sql');
  // business-platform-fixture loads the feature contract before approving tenants.
  await executeMigration(h.db,'20261204201000_merchant_technician_feature_grant.sql');
  await executeMigration(h.db,'20261204202000_technician_calendar_grant.sql');
  await executeMigration(h.db,'20261204203000_technician_vacation_calendar_batch.sql');
  await executeMigration(h.db,'20261205091000_admin_technician_availability.sql');
  await executeMigration(h.db,'20261205164535_admin_technician_line_assignment.sql');
  // The legacy fixture does not install the December root entitlement column.
  await h.db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
  await executeMigration(h.db,'20261205163260_root_merchant_entry_read_only.sql');
  await executeMigration(h.db,'20261205164210_root_native_workbench_authority.sql');
  await executeMigration(h.db,'20261205164220_root_native_workbench_handoff.sql');
  await executeMigration(h.db,'20261205164240_root_native_admin_workspace.sql');
  await executeMigration(h.db,'20261210232310_admin_technician_pending_review_count.sql');
  const entranceProjection=fs.readFileSync(path.join(migrations,'20261205164546_project_suspended_technician_roster_entrances.sql'),'utf8');
  await h.db.exec(entranceProjection.split('-- Native root reads')[0]);
  await executeMigration(h.db,'20261205162700_merchant_operator_action_grants.sql');
  const operatorGuards=fs.readFileSync(path.join(migrations,'20261205162800_merchant_operator_action_platform_rpc.sql'),'utf8');
  await executeMigration(h.db,'20261205090000_technician_review_provisioning.sql');
  await h.db.exec(operatorGuards.split('\n').filter(line=>!line.includes("('public.platform_") ||
    line.includes("('public.platform_technician_admin(") || line.includes("('public.platform_technician_review_provisioning(")).join('\n'));
  // New tenants get the same guards via the actual provisioner, not only the migration sweep.
  const other=await h.approve(user('3'),'technician-other');
  const rpc=async(name,args,error)=>{
   const r=await h.rpc(name,args);
   if(error){assert.match(r.error?.message||JSON.stringify(r.data),new RegExp(error));return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const publicInfo=()=>rpc('platform_technician_public',{p_slug:t.slug});
  const admin=(p_action,p_body={},p_actor=owner,p_tenant_id=t.id,error)=>rpc('platform_technician_admin',
   {p_actor,p_tenant_id,p_issued_at:tokenTime(),p_action,p_body},error);
  const self=(p_action,p_body={},p_actor=worker,error,p_tenant_id=t.id,p_issued_at=tokenTime())=>rpc('platform_technician_request',
   {p_tenant_id,p_actor,p_channel_id:route.loginChannelId,p_issued_at,p_action,p_body},error);
  const creds=(p_revision,p_tenant_id=t.id,p_messaging_channel_id=route.messagingChannelId)=>rpc('platform_technician_credentials',
   {p_tenant_id,p_revision,p_messaging_channel_id});
  assert.equal((await publicInfo()).enabled,false);
  const sourceBefore=(await h.db.query('select module_line from platform_private.tenants where id=$1',[t.id])).rows[0].module_line;
  const configured=await admin('settings.save',{expectedVersion:1,settings:route,envelope,botUserId:botId});
  assert.equal(configured.version,2);assert.equal(configured.technician.hasChannelAccessToken,true);
  assert.equal(configured.technician.envelope,undefined);assert.equal((await publicInfo()).enabled,true);
  assert.equal((await publicInfo()).tenantId,t.id);assert.equal((await publicInfo()).envelope,undefined);
  assert.equal((await publicInfo()).applicationPageTitle,null);
  await h.db.query('update platform_private.tenants set site_title=$2 where id=$1',[t.id,'經絡預約服務站']);
  const title=(await publicInfo());
  assert.equal(title.applicationPageTitle,'經絡預約服務站');
  assert.notEqual(title.name,title.applicationPageTitle);
  assert.equal((await rpc('platform_technician_public',{p_slug:other.slug})).applicationPageTitle,null);
  assert.deepEqual((await h.db.query('select module_line from platform_private.tenants where id=$1',[t.id])).rows[0].module_line,sourceBefore);
  assert.deepEqual(await creds(2),{envelope});assert.equal(await creds(1),null);
  await admin('settings.save',{expectedVersion:1,settings:route,envelope,botUserId:botId},user('3'),other.id,'TECHNICIAN_CHANNEL_CONFLICT');
  await admin('get',{},stranger,t.id,'BUSINESS_FORBIDDEN');
  await admin('get',{},owner,other.id,'BUSINESS_FORBIDDEN');
  await self('apply',{displayName:'偽造'},worker,'TECHNICIAN_OA_REQUIRED');
  let routeVersion=2;
  const apply=(name,actor=worker,revision=routeVersion)=>self('apply',{
   displayName:name,status:'approved',technicianId:crypto.randomUUID(),
   oaVerified:true,verifiedMessagingChannelId:route.messagingChannelId,verifiedConfigRevision:revision
  },actor);
  const pending=await apply('技師甲');
  assert.deepEqual(pending.application,{status:'pending',displayName:'技師甲',linked:false,canReapply:false});
  assert.equal((await apply('重播')).application.displayName,'技師甲');
  await self('schedule.save',{workStartTime:'09:00',workEndTime:'17:00'},worker,'TECHNICIAN_LINK_REQUIRED');
  await self('bootstrap',{},worker,'TECHNICIAN_UNAVAILABLE',other.id);
  // The count is the only response, and queries the current route not old identity channels.
  const pendingCount=(p_tenant_id=t.id)=>rpc('platform_technician_pending_review_count',{p_tenant_id});
  const otherChannel='2010555555';
  await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values ($1,$2,$3,'Do not expose old channel',$4,1),($5,$2,$6,'Do not expose other shop',$4,1)`,
    [t.id,otherChannel,user('7'),route.messagingChannelId,other.id,user('8')]);
  assert.equal(await pendingCount(),1);
  assert.equal(await pendingCount(other.id),0);
  // This native session uses the real existing root handoff and target check.
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[t.id]);
  const p_handoff_hash='a'.repeat(64),p_session_hash='b'.repeat(64);
  await rpc('platform_root_merchant_workbench_handoff',{p_actor:h.root,p_slug:t.slug,p_surface:'admin',
    p_handoff_hash,p_issued_at:tokenTime(),p_token_expires_at:new Date(Date.now()+60000).toISOString()});
  await rpc('platform_root_merchant_workbench_exchange',{p_slug:t.slug,p_surface:'admin',p_handoff_hash,p_session_hash});
  const nativeSummary=(p_slug=t.slug,error)=>rpc('platform_root_native_admin_settings',{
    p_slug,p_session_hash,p_action:'admin.bootstrap',p_input:{}},error);
  assert.equal((await nativeSummary()).pendingTechnicianReviewCount,1);
  await nativeSummary(other.slug,'WORKBENCH_SESSION_INVALID');
  const rollbackProbe=new Error('synthetic technician grant rollback');
  await assert.rejects(h.db.transaction(async tx=>{
   await tx.query("update platform_private.tenants set features=jsonb_set(features,'{technician}','false') where id=$1",[t.id]);
   const stopped=(await tx.query('select public.platform_technician_pending_review_count($1) count',[t.id])).rows[0].count;
   const nativeStopped=(await tx.query("select public.platform_root_native_admin_settings($1,$2,'admin.bootstrap','{}') result",
    [t.slug,p_session_hash])).rows[0].result;
   assert.equal(stopped,null);
   assert.equal(nativeStopped.pendingTechnicianReviewCount,null);
   throw rollbackProbe;
  }),error=>error===rollbackProbe);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[t.id]);
  const rights=(await h.db.query("select has_function_privilege('anon','public.platform_technician_pending_review_count(uuid)','EXECUTE') anon, has_function_privilege('authenticated','public.platform_technician_pending_review_count(uuid)','EXECUTE') authenticated")).rows[0];
  assert.deepEqual(rights,{anon:false,authenticated:false});
  const pendingProjection=await admin('get');
  assert.deepEqual(pendingProjection.rosterLineAccounts,[]);
  const a=pendingProjection.applications[0];
  await admin('review',{applicationId:a.id,expectedVersion:99,status:'approved'},owner,t.id,'PLATFORM_CONFLICT');
  const review={applicationId:a.id,expectedVersion:a.version,status:'approved'};
  const accepted=await admin('review',review);
  assert.equal(await pendingCount(),0);
  assert.equal(accepted.applications[0].status,'approved');assert.equal(accepted.applications[0].technicianId,null);
  assert.equal(accepted.notification.recipientId,worker);assert.equal(accepted.notification.status,'approved');
  assert.equal((await admin('review',review)).notification,undefined,'replay cannot dispatch another LINE notification');
  assert.equal((await self('bootstrap')).schedule,null,'approved is not the same as linked');
  assert.deepEqual((await admin('get')).rosterLineAccounts,[{id:a.id,displayName:'技師甲',technicianId:null,assignable:true}]);
  assert.deepEqual((await admin('get',{},user('3'),other.id)).rosterLineAccounts,[]);
  const techFromBefore=(await h.db.query(`select count(*)::int n from ${t.runtime_schema}.booking_technicians`)).rows[0].n;
  await h.db.query(`insert into ${t.runtime_schema}.booking_service_types(name) values('技師測試類型')`);
  const serviceId=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,duration_minutes,price_amount,is_active,created_by,service_type)
   values('服務',30,500,true,$1,'技師測試類型') returning id`,[owner])).rows[0].id;
  const p={requestId:crypto.randomUUID(),name:'技師甲',isActive:true,sortOrder:15,gender:'male',serviceIds:[serviceId],
   applicantId:a.id,expectedVersion:accepted.applications[0].version};
  const created=await admin('roster.create',p);
  const tech=created.technician;
  assert.deepEqual((await admin('get')).rosterLineAccounts,[{id:a.id,displayName:'技師甲',technicianId:tech.technicianId,assignable:false}]);
  await admin('roster.create',{...p,requestId:crypto.randomUUID(),name:'另一個技師'},owner,t.id,'TECHNICIAN_ALREADY_LINKED');
  assert.equal(tech.technicianId,created.createdTechnicianId);assert.deepEqual(tech.allowedServiceIds,[serviceId]);
  assert.deepEqual(await admin('roster.create',p),created,'lost successful response may replay the committed roster');
  await admin('roster.create',{...p,name:'其他名稱'},owner,t.id,'PLATFORM_CONFLICT');
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.booking_technicians`)).rows[0].n,techFromBefore+1);
  assert.equal((await self('bootstrap')).application.linked,true);
  assert.deepEqual((await self('schedule.save',{workStartTime:'18:00',workEndTime:'02:00'})).schedule,
   {workStartTime:'18:00',workEndTime:'02:00'});
  await self('schedule.save',{workStartTime:'25:00',workEndTime:'02:00'},worker,'PLATFORM_INVALID_INPUT');
  const day=(await h.db.query("select (((now() at time zone 'Asia/Taipei')::date+7)::text) d")).rows[0].d;
  const later=(await h.db.query('select (($1::date+1)::text) d',[day])).rows[0].d;
  const plusTwo=(await h.db.query('select (($1::date+2)::text) d',[day])).rows[0].d;
  const leave={startDate:later,endDate:later,reason:'已核准的私人原因'};
  const leaveId=(await self('vacation.add',leave)).vacations[0].id;
  assert.equal((await self('vacation.add',leave)).vacations[0].id,leaveId,'same leave is idempotent');
  const calendarArgs={p_tenant_id:t.id,p_start_date:day,p_end_date:plusTwo};
  const marker={technicianId:tech.technicianId,displayName:'技師甲',startDate:later,endDate:later};
  assert.equal((await h.db.query('select expires_at from platform_private.tenants where id=$1',[t.id])).rows[0].expires_at,null);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=false where id=$1`,[tech.technicianId]);
  assert.deepEqual(await rpc('platform_booking_technician_leave_calendar',calendarArgs),[]);
  assert.deepEqual(await rpc('platform_admin_booking_technician_leave_calendar',calendarArgs),[marker]);
  assert.deepEqual(await rpc('platform_admin_booking_technician_leave_calendar',{...calendarArgs,p_tenant_id:other.id}),[]);
  for(const role of ['anon','authenticated','service_role']){
   const {allowed}=(await h.db.query("select has_function_privilege($1,'public.platform_admin_booking_technician_leave_calendar(uuid,date,date)','execute') as allowed",[role])).rows[0];
   assert.equal(allowed,role==='service_role');
  }
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=true where id=$1`,[tech.technicianId]);
  assert.deepEqual(await rpc('platform_booking_technician_leave_calendar',calendarArgs),[marker]);
  await self('vacation.add',{...leave,startDate:day},worker,'TECHNICIAN_VACATION_OVERLAP');
  await self('vacation.remove',{vacationId:leaveId},stranger,'TECHNICIAN_LINK_REQUIRED');
  const read=async(p_tenant_id=t.id)=>rpc('platform_technician_booking_availability',{
   p_tenant_id,p_technician_ids:[tech.technicianId],p_date:day
  });
  assert.deepEqual(await read(),{schedules:[{technicianId:tech.technicianId,workStartTime:'18:00',workEndTime:'02:00'}],
   vacations:[{technicianId:tech.technicianId,startDate:later,endDate:later}]});
  assert.deepEqual(await read(other.id),{schedules:[],vacations:[]});
  const member=(await h.db.query(`insert into ${t.runtime_schema}.members(line_user_id,display_name,member_code)
   values($1,'測試','TMP-TECH-SQL') returning id`,[user('9')])).rows[0].id;
  // A root-level switch takes effect even with existing sessions and leaves
  // the catalog, ordinary booking grant, and saved scheduling constraints intact.
  const grant=async(features,p_actor=h.root,denial)=>{
   const {version}=(await h.db.query('select version from platform_private.tenants where id=$1',[t.id])).rows[0];
   return rpc('platform_update_tenant_features',{p_actor,p_tenant_id:t.id,p_expected_version:version,
    p_features:features,p_request_id:crypto.randomUUID(),p_payload_hash:'a'.repeat(64)},denial);
  };
  const legacy=t.features;
  await grant({...legacy,technician:false},owner,'PLATFORM_ADMIN_REQUIRED');
  const oldGrantToken=new Date(Date.now()-100).toISOString();
  assert.equal((await grant({...legacy,technician:false})).features.technician,false);
  assert.equal((await grant(legacy)).features.technician,false,'older clients cannot clear an explicit denial');
  await rpc('platform_technician_public',{p_slug:t.slug},'TECHNICIAN_UNAVAILABLE');
  await admin('get',{},owner,t.id,'TECHNICIAN_UNAVAILABLE');
  await self('bootstrap',{},worker,'TECHNICIAN_UNAVAILABLE');
  await rpc('platform_technician_credentials',{p_tenant_id:t.id,p_revision:2,p_messaging_channel_id:route.messagingChannelId},'TECHNICIAN_UNAVAILABLE');
  await rpc('platform_technician_roster_lifecycle',{
   p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action:'roster.remove',
   p_technician_id:tech.technicianId,p_expected_updated_at:tokenTime(),
   p_expected_application_id:null,p_request_id:crypto.randomUUID(),
  },'TECHNICIAN_UNAVAILABLE');
  assert.equal((await read()).schedules.length,1);
  assert.deepEqual(await rpc('platform_admin_booking_technician_leave_calendar',calendarArgs),[]);
  assert.deepEqual(await rpc('platform_booking_technician_leave_calendar',calendarArgs),[marker]);
  assert.equal((await h.db.query('select features from platform_private.tenants where id=$1',[other.id])).rows[0].features.technician,undefined);
  assert.equal((await grant({...legacy,technician:true})).features.technician,true);
  routeVersion=3;
  assert.equal(await creds(2),null,'old queued deliveries cannot use the restored release');
  assert.deepEqual(await creds(routeVersion),{envelope});
  await self('bootstrap',{},worker,'TECHNICIAN_REAUTH_REQUIRED',t.id,oldGrantToken);
  assert.equal((await self('bootstrap')).application.linked,true);
  // AC-TECH-GROUP: exercise the tenant's production booking write RPC.
  // No caller-side filtering or fake reservation can hide a broken guard.
  const groupWorker=user('7');
  await apply('共同時段技師',groupWorker);
  const groupApplicant=(await admin('get')).applications.find(x=>x.displayName==='共同時段技師');
  const groupApproved=await admin('review',{applicationId:groupApplicant.id,expectedVersion:groupApplicant.version,status:'approved'});
  const groupTech=(await admin('roster.create',{...p,requestId:crypto.randomUUID(),name:'共同時段技師',
   applicantId:groupApplicant.id,expectedVersion:groupApproved.applications.find(x=>x.id===groupApplicant.id).version})).technician;
  await self('schedule.save',{workStartTime:'09:00',workEndTime:'15:00'});
  await self('schedule.save',{workStartTime:'13:00',workEndTime:'20:00'},groupWorker);
  const originalSettings=(await h.db.query(`select work_start_time,work_end_time,slot_interval_minutes,max_party_size,
   primary_technician_id,require_primary_technician from ${t.runtime_schema}.booking_settings where id=1`)).rows[0];
  await h.db.query(`update ${t.runtime_schema}.booking_settings set work_start_time='08:00',work_end_time='21:00',
   slot_interval_minutes=15,max_party_size=2,primary_technician_id=$1,require_primary_technician=true where id=1`,[tech.technicianId]);
  const terms=(await h.db.query(`insert into ${t.runtime_schema}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
   values('group-test','測試條款','測試用途','active',now(),$1,$1) returning id`,[owner])).rows[0].id;
  await h.db.query(`select ${t.runtime_schema}.accept_membership_terms($1,$2,'group-test',true,'1990-01-01','+886912345678','測試','mr')`,
   [user('9'),terms]);
  const participants=[tech.technicianId,groupTech.technicianId].map(technicianId=>({
   technicianId,items:[{serviceId,quantity:1}]
  }));
  const createGroup=(start)=>h.db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(`select id,party_size from ${t.runtime_schema}.create_group_booking_request_v2($1,$2,$3,$4,$5)`,
    [crypto.randomUUID(),member,plusTwo,start,JSON.stringify(participants)])).rows[0];
  });
  const counts=async()=> (await h.db.query(`select
   (select count(*)::int from ${t.runtime_schema}.bookings) bookings,
   (select count(*)::int from ${t.runtime_schema}.booking_participants) participants,
   (select count(*)::int from ${t.runtime_schema}.booking_participant_items) items,
   (select count(*)::int from ${t.runtime_schema}.booking_participant_reservations) reservations`)).rows[0];
  const beforeMismatch=await counts();
  for(const outside of ['12:30','14:45','15:00']){
   await assert.rejects(createGroup(outside),/BOOKING_TECHNICIAN_UNAVAILABLE/);
   assert.deepEqual(await counts(),beforeMismatch,`group at ${outside} must not leave even its first valid participant`);
  }
  const open=await createGroup('13:00');
  const closing=await createGroup('14:30');
  assert.equal(open.party_size,2);
  assert.equal(closing.party_size,2);
  const reservations=(await h.db.query(`select booking_id,technician_id,start_time,end_time
    from ${t.runtime_schema}.booking_participant_reservations where booking_id=any($1::uuid[])`,[[open.id,closing.id]])).rows;
  for(const [id,start,end] of [[open.id,'13:00:00','13:30:00'],[closing.id,'14:30:00','15:00:00']]){
   const rows=reservations.filter(row=>row.booking_id===id);
   assert.deepEqual(new Set(rows.map(row=>row.technician_id)),new Set(participants.map(p=>p.technicianId)));
   assert.ok(rows.every(row=>row.start_time===start&&row.end_time===end),'all assigned technicians use the common start and finish by closing');
  }
  await executeMigration(h.db,'20261205161900_technician_booking_completion.sql');
  const identityMigration=fs.readFileSync(path.join(migrations,'20261205162500_frontdesk_conflict_identity.sql'),'utf8');
  const projectionMigration=fs.readFileSync(path.join(migrations,'20261205162600_technician_conflict_display_name.sql'),'utf8');
  // The portal fixture uses the actual workspace RPC without the desk/LINE routes.
  await h.db.exec(identityMigration.slice(0,identityMigration.indexOf('do $desk$')));
  await h.db.exec(projectionMigration.slice(0,projectionMigration.indexOf('do $notice$')));
  await executeMigration(h.db,'20261205163230_technician_booking_outcomes.sql');
  await executeMigration(h.db,'20261205164430_technician_booking_day.sql');
  await executeMigration(h.db,'20261205164534_technician_booking_month.sql');
  await executeMigration(h.db,'20261205164551_technician_booking_day_copy_projection.sql');
  const sharedNoShow=fs.readFileSync(path.join(migrations,'20261221000000_root_native_booking_no_show.sql'),'utf8');
  await h.db.exec(sharedNoShow.split('create function platform_private.install_shared_booking_no_show')[0]);
  await executeMigration(h.db,'20261223061000_booking_no_show_start_boundary.sql');
  await executeMigration(h.db,'20261223063000_technician_no_show_start_boundary.sql');
  // Check the two-person group while both technicians still have the shared shift.
  const readCopyDay=(p_actor)=>rpc('platform_technician_booking_workspace',{
   p_tenant_id:t.id,p_actor,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),p_action:'booking.day',p_body:{date:plusTwo},
  });
  const copySchema=t.runtime_schema;
  await h.db.query(`update ${copySchema}.booking_participants set gender='female' where booking_id=$1 and position=2`,[open.id]);
  await h.db.query(`update ${copySchema}.booking_technicians set name='06' where id=$1`,[groupTech.technicianId]);
  await h.db.query(`update ${copySchema}.bookings set status='confirmed' where id=$1`,[open.id]);
  try {
    const first=(await readCopyDay(worker)).bookings[0];
    const second=(await readCopyDay(groupWorker)).bookings[0];
    assert.equal(first.partySize,2);
    assert.equal(second.partySize,2);
    assert.deepEqual(first.assignments.map(a=>[a.position,a.technicianName]),[[1,'技師甲']]);
    assert.deepEqual(second.assignments.map(a=>[a.position,a.gender,a.technicianName]),[[2,'female','06']]);
    assert.deepEqual(Object.keys(second).sort(),['assignments','bookingName','partySize','status']);
    assert.deepEqual(Object.keys(second.assignments[0]).sort(),['endAt','gender','items','position','startAt','technicianName']);
  } finally {
    await h.db.query(`update ${copySchema}.booking_technicians set name='共同時段技師' where id=$1`,[groupTech.technicianId]);
  }
  await h.db.query(`update ${t.runtime_schema}.bookings set status='rejected' where id=any($1::uuid[])`,[[open.id,closing.id]]);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set work_start_time=$1,work_end_time=$2,
   slot_interval_minutes=$3,max_party_size=$4,primary_technician_id=$5,require_primary_technician=false where id=1`,
   [originalSettings.work_start_time,originalSettings.work_end_time,originalSettings.slot_interval_minutes,
    originalSettings.max_party_size,originalSettings.primary_technician_id]);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set require_primary_technician=$1 where id=1`,
   [originalSettings.require_primary_technician]);
  await self('schedule.save',{workStartTime:'18:00',workEndTime:'02:00'});
  const booking=(date,start,end,options={})=>h.db.transaction(async tx=>{
   // Keep unrelated bundle/notification triggers out of this fixture: the
   // guard itself is a real constraint trigger, set immediate for isolation.
   await tx.exec('set constraints all deferred');
   if(options.historical) await tx.exec('alter table '+t.runtime_schema+'.bookings disable trigger booking_enforce_advance_window; alter table '+t.runtime_schema+'.bookings disable trigger bookings_zz_enforce_live_clock');
   const result=(await tx.query(`insert into ${t.runtime_schema}.bookings
     (request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
     values($1,$2,$3,$4,$5,$6,$8,$9,$7) returning id`,
    [crypto.randomUUID(),serviceId,member,date,start,end,tech.technicianId,options.duration||30,options.historical||'pending'])).rows[0];
   if(options.participantEnd){
    const participant=(await tx.query(`insert into ${t.runtime_schema}.booking_participants(booking_id,position,technician_id)
      values($1,1,$2) returning id`,[result.id,tech.technicianId])).rows[0].id;
    await tx.query(`insert into ${t.runtime_schema}.booking_participant_reservations
      (participant_id,booking_id,technician_id,booking_date,start_time,end_time)
      values($1,$2,$3,$4,$5,$6)`,[participant,result.id,tech.technicianId,date,start,options.participantEnd]);
    await tx.query(`insert into ${t.runtime_schema}.booking_participant_items
     (participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
     values($1,$2,'服務',30,500,1)`,[participant,serviceId]);
   }
   await tx.exec(`set constraints ${t.runtime_schema}.technician_availability_guard immediate`);
   // Create valid companion items for the original booking invariants.
   await tx.query(`insert into ${t.runtime_schema}.booking_items
    (booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
    values($1,$2,'服務',30,500,1)`,[result.id,serviceId]);
   await tx.query(`insert into ${t.runtime_schema}.booking_items
    (booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
    select $1,id,title,duration_minutes,price_amount,1 from ${t.runtime_schema}.booking_services
    where id='00000000-0000-4000-8000-000000000010'`,[result.id]);
   if(options.historical) await tx.exec('set constraints all immediate; alter table '+t.runtime_schema+'.bookings enable trigger booking_enforce_advance_window; alter table '+t.runtime_schema+'.bookings enable trigger bookings_zz_enforce_live_clock');
   return result.id;
  });
  await assert.rejects(booking(day,'15:00','15:30'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(booking(day,'23:45','00:15'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(booking(later,'18:00','18:30'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(booking(day,'23:45','00:25',{duration:40,participantEnd:'00:15'}),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  // Group service ends before midnight, the parent includes store time and
  // crosses to a leave day. Only the individual's service consumes that tech.
  const groupId=await booking(day,'23:15','00:05',{duration:50,participantEnd:'23:45'});
  const bookingId=await booking(plusTwo,'18:00','18:30');

  const workspace=(p_action,p_body,p_actor=worker,error,p_tenant_id=t.id)=>rpc('platform_technician_booking_workspace',{
   p_tenant_id,p_actor,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),p_action,p_body
  },error);
  const schema=t.runtime_schema;
  const savedPrimary=(await h.db.query(`select primary_technician_id,require_primary_technician from ${schema}.booking_settings where id=1`)).rows[0];
  await h.db.query(`update ${schema}.booking_settings set primary_technician_id=$1 where id=1`,[tech.technicianId]);
  await h.db.query(`update ${schema}.bookings set status='confirmed' where id=$1`,[bookingId]);
  const upcoming=(await workspace('booking.list',{status:'confirmed'})).bookings;
  assert.deepEqual(upcoming.map(x=>[x.id,x.canComplete]),[[bookingId,false]]);
  assert.deepEqual(upcoming[0].assignments[0].items,['服務']);
  assert.equal(Object.hasOwn(upcoming[0],'phone'),false);
  assert.equal(Object.hasOwn(upcoming[0],'memberId'),false);
  const upcomingVersion={bookingId,expectedUpdatedAt:upcoming[0].updatedAt};
  assert.equal(upcoming[0].canNoShow,false);
  await workspace('booking.no_show',upcomingVersion,worker,'BOOKING_NO_SHOW_TOO_EARLY');

  await workspace('booking.preview',upcomingVersion,worker,'BOOKING_NOT_FINISHED_YET');
  await workspace('booking.complete',upcomingVersion,stranger,'TECHNICIAN_LINK_REQUIRED');
  await workspace('booking.list',{status:'confirmed'},worker,'TECHNICIAN_UNAVAILABLE',other.id);
  await workspace('booking.list',{status:'pending'},worker,'PLATFORM_INVALID_INPUT');
  const expectedMonth=plusTwo.slice(0,7)+'-01';
  const monthly=(month,who=worker,error,tenant=t.id)=>workspace('booking.month',{month},who,error,tenant);
  const flagged=await monthly(expectedMonth);
  assert.deepEqual(Object.keys(flagged).sort(),['dates','month']);
  assert.equal(flagged.month,expectedMonth);
  assert.ok(flagged.dates.includes(plusTwo));
  assert.ok(!(await monthly(expectedMonth,groupWorker)).dates.includes(plusTwo));
  await monthly(expectedMonth,stranger,'TECHNICIAN_LINK_REQUIRED');
  await monthly(expectedMonth,worker,'TECHNICIAN_UNAVAILABLE',other.id);
  await monthly('2026-02-02',worker,'PLATFORM_INVALID_INPUT');
  await monthly('2026-13-01',worker,'PLATFORM_INVALID_INPUT');
  await workspace('booking.month',{month:expectedMonth,technicianId:tech.technicianId},worker,'PLATFORM_INVALID_INPUT');
  const daily=(date,who=worker,error,tenant=t.id)=>workspace('booking.day',{date},who,error,tenant);
  assert.deepEqual(await daily(plusTwo),{date:plusTwo,complete:true,bookings:[{
    bookingName:upcoming[0].bookingName,status:'confirmed',partySize:1,assignments:upcoming[0].assignments.map(a=>({...a,position:1,gender:null,technicianName:'技師甲'}))
  }]});
  assert.deepEqual((await daily(plusTwo,groupWorker)).bookings,[]);
  await daily(plusTwo,stranger,'TECHNICIAN_LINK_REQUIRED');
  await daily(plusTwo,worker,'TECHNICIAN_UNAVAILABLE',other.id);
  await daily('2026-02-30',worker,'PLATFORM_INVALID_INPUT');
  await workspace('booking.day',{date:plusTwo,technicianId:tech.technicianId},worker,'PLATFORM_INVALID_INPUT');
  const historyDay=(await h.db.query("select ((now() at time zone 'Asia/Taipei')::date-2)::text d")).rows[0].d;
  const past=await booking(historyDay,'18:00','18:30',{participantEnd:'18:30',historical:'confirmed'});
  const pastRow=(await workspace('booking.list',{status:'confirmed'})).bookings.find(x=>x.id===past);
  assert.ok(pastRow.canComplete);
  const pastVersion={bookingId:past,expectedUpdatedAt:pastRow.updatedAt};
  assert.equal((await workspace('booking.list',{status:'confirmed'},groupWorker)).bookings.length,0);
  await workspace('booking.complete',pastVersion,groupWorker,'TECHNICIAN_BOOKING_NOT_AVAILABLE');
  const preview=await workspace('booking.preview',pastVersion);
  assert.deepEqual(preview.items,[{position:1,name:'服務',minutes:30,quantity:1,price:500}]);
  assert.equal(preview.totalAmount,500);
  await workspace('booking.complete',{...pastVersion,expectedUpdatedAt:'2020-01-01T00:00:00Z'},worker,'BOOKING_CONFLICT');
  const provisioningFeatures=(await h.db.query('select features from platform_private.tenants where id=$1',[t.id])).rows[0].features;
  // Test revocation in-place without changing the application's issued-at fence;
  // the purpose here is to exercise the downstream transaction with valid tech auth.
  const scopedFeature=async(feature,enabled)=>h.db.query("update platform_private.tenants set features=jsonb_set(features,array[$2::text],to_jsonb($3::boolean)) where id=$1",[t.id,feature,enabled]);
  const stillConfirmed=async()=>assert.equal((await h.db.query('select status from '+schema+'.bookings where id=$1',[past])).rows[0].status,'confirmed');
  await scopedFeature('membership',false);
  await workspace('booking.complete',pastVersion,worker,'FEATURE_DISABLED');
  await stillConfirmed();
  await scopedFeature('membership',true);
  const revokedEvent=(await h.db.query("insert into "+schema+".event_tickets(event_ticket_id,title,ticket_type,created_by,updated_by) values('TECH-REVOKED-EVENT','Test coupon','coupon',$1,$1) returning id",[owner])).rows[0].id;
  await h.db.query("insert into "+schema+".event_ticket_claims(claim_id,event_ticket_id,member_id,ticket_type,ticket_title) values('synthetic-revoked',$1,$2,'coupon','Test coupon')",[revokedEvent,member]);
  for(const [benefitKind,feature] of [['points','points'],['event','events'],['calendar','calendar']]){
   await h.db.query("insert into "+schema+".booking_benefit_selections(booking_id,member_id,benefit_kind,benefit_ref,status) values($1,$2,$3,'synthetic-revoked','pending')",[past,member,benefitKind]);
   await scopedFeature(feature,false);
   await workspace('booking.complete',pastVersion,worker,'FEATURE_DISABLED');
   await stillConfirmed();
   await scopedFeature(feature,true);
   await h.db.query("delete from "+schema+".booking_benefit_selections where booking_id=$1 and benefit_ref='synthetic-revoked'",[past]);
  }
  const pointCard=(await h.db.query("insert into "+schema+".point_cards(card_id,title,created_by,updated_by) values('TECH-SQL-REVOKE','Test reward',$1,$1) returning id",[owner])).rows[0].id;
  await h.db.query("update "+schema+".booking_items set service_type='技師測試類型' where booking_id=$1 and service_id=$2",[past,serviceId]);
  await h.db.query("insert into "+schema+".booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) select id,$1,30 from "+schema+".booking_service_types where name='技師測試類型'",[pointCard]);
  await scopedFeature('points',false);
  await workspace('booking.complete',pastVersion,worker,'FEATURE_DISABLED');
  await stillConfirmed();
  await h.db.query("delete from "+schema+".booking_service_type_rewards where point_card_id=$1",[pointCard]);
  await h.db.query("update platform_private.tenants set features=$2 where id=$1",[t.id,provisioningFeatures]);
  assert.deepEqual(await workspace('booking.complete',pastVersion),{bookingId:past,completed:true});
  assert.equal((await h.db.query(`select status from ${schema}.bookings where id=$1`,[past])).rows[0].status,'completed');
  assert.equal((await h.db.query(`select count(*)::int n from ${schema}.booking_completion_settlements where booking_id=$1`,[past])).rows[0].n,1);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='TECHNICIAN_BOOKING_COMPLETED' and detail->>'bookingId'=$1",[past])).rows[0].n,1);
  await workspace('booking.complete',pastVersion,worker,'TECHNICIAN_BOOKING_NOT_AVAILABLE|BOOKING_CONFLICT');
  const completionNotices=(await h.db.query("select channel,recipient from "+schema+".notice_outbox where booking_id=$1 and event_key like '%:completed:%'",[past])).rows;
  assert.deepEqual(completionNotices,[{channel:'member',recipient:user('9')}],'one canonical notification to the booking member');
  const cancelled=await booking(historyDay,'19:00','19:30',{participantEnd:'19:30',historical:'cancelled'});
  assert.deepEqual((await workspace('booking.list',{status:'cancelled'})).bookings.map(x=>[x.id,x.canComplete]),[[cancelled,false]]);
  // This reduced tenant fixture predates the production rejection column.
  await h.db.exec(`alter table ${schema}.bookings add column if not exists rejection_reason text`);
  const originalConflict=await booking(historyDay,'20:00','20:30',{participantEnd:'20:30',historical:'rejected'});
  const shiftedConflict=await booking(historyDay,'21:00','21:30',{participantEnd:'21:30',historical:'confirmed'});
  await h.db.query(`update ${schema}.bookings set rejection_reason='unrecorded_phone_booking',rejected_by=$2,rejected_at=now()
    where id=$1`,[originalConflict,owner]);
  await h.db.query(`update ${schema}.bookings set member_id=null,request_id=$2,contact_source='custom',
    contact_surname='不可顯示的舊名稱',contact_salutation='mr',admin_note='修改後內部備註' where id=$1`,
    [shiftedConflict,'PHONE-'+shiftedConflict]);
  await h.db.query(`insert into ${schema}.booking_audit_events
    (target_type,target_id,actor_role,actor_line_user_id,action,result,metadata) values
    ('booking',$1,'admin',$3,'BOOKING_PHONE_CREATED','success','{"source":"phone","durationMinutes":30}'),
    ('booking',$2,'admin',$3,'BOOKING_REJECTED','success','{"rejectionReason":"unrecorded_phone_booking"}')`,
    [shiftedConflict,originalConflict,owner]);
  const displayedConflict=(await workspace('booking.list',{status:'confirmed'})).bookings.find(row=>row.id===shiftedConflict);
  assert.equal(displayedConflict.bookingName,'櫃檯人員預約');
  assert.deepEqual(displayedConflict.assignments[0].items,['服務']);
  assert.equal(displayedConflict.canComplete,false);
  assert.equal(displayedConflict.canNoShow,false);
  const dailyHistory=(await daily(historyDay)).bookings;
  assert.deepEqual(dailyHistory.map(x=>[x.bookingName,x.status]),[['會員','cancelled'],['櫃檯人員預約','confirmed']]);
  const largeDate=(await h.db.query('select ($1::date-2)::text d',[historyDay])).rows[0].d;
  const nextDate=(await h.db.query('select ($1::date+1)::text d',[largeDate])).rows[0].d;
  for (let i=30;i>=0;i--){
   const m=['00','15','30','45'][i%4];
   await booking(largeDate,'22:'+m,'23:'+m,{duration:60,historical:'cancelled'});
  }
  await booking(largeDate,'23:45','00:15',{historical:'cancelled'});
  const largeDay=(await daily(largeDate)).bookings;
  assert.equal(largeDay.length,32);
  assert.equal(largeDay[0].assignments[0].startAt,largeDate+'T22:00:00');
  assert.equal(largeDay.at(-1).assignments[0].endAt,nextDate+'T00:15:00');
  assert.deepEqual((await daily(nextDate)).bookings,[largeDay.at(-1)]);
  const monthOf=day=>day.slice(0,7)+'-01';
  assert.ok(!(await monthly(monthOf(largeDate))).dates.includes(largeDate));
  assert.ok(!(await monthly(monthOf(nextDate))).dates.includes(nextDate));

  const conflictVersion={bookingId:shiftedConflict,expectedUpdatedAt:displayedConflict.updatedAt};
  await workspace('booking.no_show',conflictVersion,worker,'TECHNICIAN_BOOKING_NOT_AVAILABLE');
  await workspace('booking.complete',conflictVersion,worker,'TECHNICIAN_BOOKING_NOT_AVAILABLE');

  // A real in-progress booking is eligible for no-show but not settlement.
  // Temporary synthetic hours cover the current clock; restore after marking.
  // booking_date is the local BUSINESS opening date, not necessarily the
  // local calendar date of the service. If a midnight booking follows an
  // overnight shift opening at 23:55, its business day is the previous day.
  const clockFixture=async(ts=null)=>(await h.db.query(`with slot as (
      select coalesce($1::timestamp,date_bin(interval '5 minutes',now() at time zone 'Asia/Taipei','2000-01-01'::timestamp)-interval '10 minutes') ts)
      select (ts-interval '5 minutes')::date::text as "day",to_char(ts,'HH24:MI') as "start",to_char(ts+interval '30 minutes','HH24:MI') finish,
        to_char(ts-interval '5 minutes','HH24:MI') shift_start,to_char(ts+interval '35 minutes','HH24:MI') shift_end,ts::text expected_start from slot`,[ts])).rows[0];
  // Exercise the very same fixture calculation at either side of midnight
  // even when CI runs in daylight; don't skip or weaken the live assertion.
  for(const ts of ['2026-12-25 23:55:00','2026-12-26 00:00:00','2026-12-26 00:05:00']){
   const slot=await clockFixture(ts);
   const aligned=(await h.db.query(`select ${schema}.booking_slot_start_at($1::date,$2::time,$3::time,$4::time)=$5::timestamp as ok`,[slot.day,slot.start,slot.shift_start,slot.shift_end,ts])).rows[0].ok;
   assert.equal(aligned,true,'synthetic service instant must align with its business opening day at '+ts);
  }
  const nowSlot=await clockFixture();
  const oldHours=(await h.db.query(`select work_start_time,work_end_time from ${schema}.booking_settings where id=1`)).rows[0];
  await h.db.query(`update platform_private.technician_schedules set work_start_time=$3,work_end_time=$4 where tenant_id=$1 and technician_id=$2 and archived_at is null`,[t.id,tech.technicianId,nowSlot.shift_start,nowSlot.shift_end]);
  await h.db.query(`update ${schema}.booking_settings set work_start_time=$1,work_end_time=$2 where id=1`,[nowSlot.shift_start,nowSlot.shift_end]);
  await h.db.query(`update ${schema}.booking_no_show_policy set enabled=true,threshold_count=100,lookback_days=90,duration_count=1,duration_unit='weeks',grace_minutes=5,contact_text='synthetic fixture' where id`);
  try{
   const live=await booking(nowSlot.day,nowSlot.start,nowSlot.finish,{participantEnd:nowSlot.finish,historical:'confirmed'});
   assert.equal((await h.db.query(`select start_at=$2::timestamp as ok from ${schema}.bookings where id=$1`,[live,nowSlot.expected_start])).rows[0].ok,true,'in-progress fixture must represent the actual local time');
   const row=(await workspace('booking.list',{status:'confirmed'})).bookings.find(x=>x.id===live);
   assert.ok(row,'in-progress booking is visible to its paired technician');
   assert.deepEqual([row.canNoShow,row.canComplete],[true,false]);
   const version={bookingId:live,expectedUpdatedAt:row.updatedAt};
   await workspace('booking.preview',version,worker,'BOOKING_NOT_FINISHED_YET');
   assert.deepEqual(await workspace('booking.no_show',version),{bookingId:live,noShow:true});
   assert.equal((await h.db.query(`select e.occurred_at=(b.start_at at time zone 'Asia/Taipei') ok from ${schema}.booking_no_show_events e join ${schema}.bookings b on b.id=e.booking_id where b.id=$1`,[live])).rows[0].ok,true);
  }finally{
   await h.db.query(`update ${schema}.booking_no_show_policy set enabled=false where id`);
   await h.db.query(`update platform_private.technician_schedules set work_start_time='18:00',work_end_time='02:00' where tenant_id=$1 and technician_id=$2 and archived_at is null`,[t.id,tech.technicianId]);
   await h.db.query(`update ${schema}.booking_settings set work_start_time=$1,work_end_time=$2 where id=1`,[oldHours.work_start_time,oldHours.work_end_time]);
  }
  const absent=await booking(historyDay,'22:00','22:30',{participantEnd:'22:30',historical:'confirmed'});
  const absentRow=(await workspace('booking.list',{status:'confirmed'})).bookings.find(row=>row.id===absent);
  assert.equal(absentRow.canNoShow,true);
  const absentVersion={bookingId:absent,expectedUpdatedAt:absentRow.updatedAt};
  await workspace('booking.no_show',absentVersion,groupWorker,'TECHNICIAN_BOOKING_NOT_AVAILABLE');
  await workspace('booking.no_show',absentVersion,worker,'TECHNICIAN_UNAVAILABLE',other.id);
  await workspace('booking.no_show',{...absentVersion,expectedUpdatedAt:'2020-01-01T00:00:00Z'},worker,'BOOKING_CONFLICT');
  // The cancellation guard blocks both types of outcome while review is pending.
  await h.db.query(`update ${schema}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status='confirmed' where id=$1`,[absent,user('9')]);
  const pendingCancel=(await workspace('booking.list',{status:'confirmed'})).bookings.find(row=>row.id===absent);
  assert.deepEqual([pendingCancel.canComplete,pendingCancel.canNoShow],[false,false]);
  await workspace('booking.no_show',{bookingId:absent,expectedUpdatedAt:pendingCancel.updatedAt},worker,'BOOKING_CANCELLATION_PENDING');
  await h.db.query(`update ${schema}.bookings set cancellation_requested_at=null,cancellation_requested_by=null,cancellation_source_status=null,cancellation_reviewed_at=now(),cancellation_reviewed_by=$2,cancellation_decision='rejected' where id=$1`,[absent,owner]);
  absentVersion.expectedUpdatedAt=(await workspace('booking.list',{status:'confirmed'})).bookings.find(row=>row.id===absent).updatedAt;

  assert.deepEqual(await workspace('booking.no_show',absentVersion),{bookingId:absent,noShow:true});
  await workspace('booking.no_show',absentVersion,worker,'TECHNICIAN_BOOKING_NOT_AVAILABLE|BOOKING_CONFLICT');
  assert.deepEqual((await h.db.query(`select status,no_show_by from ${schema}.bookings where id=$1`,[absent])).rows,[{status:'no_show',no_show_by:worker}]);
  assert.deepEqual((await h.db.query(`select marked_by from ${schema}.booking_no_show_events where booking_id=$1`,[absent])).rows,[{marked_by:worker}]);
  assert.equal((await h.db.query(`select count(*)::int n from ${schema}.booking_completion_settlements where booking_id=$1`,[absent])).rows[0].n,0);
  assert.equal((await h.db.query(`select count(*)::int n from ${schema}.notice_outbox where booking_id=$1 and event_key like '%:no_show:%'`,[absent])).rows[0].n,0);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='TECHNICIAN_BOOKING_NO_SHOW' and detail->>'bookingId'=$1",[absent])).rows[0].n,1);

  await h.db.query(`insert into ${schema}.admins(line_user_id,display_name,role,status) values($1,'測試管理員','admin','active')
    on conflict(line_user_id) do update set role='admin',status='active'`,[owner]);
  await h.db.query(`update ${schema}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=now()
    where id=$1`,[shiftedConflict,owner]);
  const cancelledConflict=(await workspace('booking.list',{status:'cancelled'})).bookings.find(row=>row.id===shiftedConflict);
  assert.equal(cancelledConflict.bookingName,'櫃檯人員預約','origin is retained after a status change');
  const overnight=await booking(largeDate,'23:45','00:15',{historical:'confirmed'});
  assert.ok((await monthly(monthOf(largeDate))).dates.includes(largeDate));
  assert.ok((await monthly(monthOf(nextDate))).dates.includes(nextDate));
  await h.db.query(`update ${schema}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=now()
    where id=$1`,[overnight,owner]);
  assert.ok(!(await monthly(monthOf(nextDate))).dates.includes(nextDate));

  await h.db.query(`update ${schema}.bookings set status='pending' where id=$1`,[bookingId]);
  await h.db.query('update '+schema+'.booking_settings set primary_technician_id=$1,require_primary_technician=false where id=1',[savedPrimary.primary_technician_id]);
  await h.db.query('update '+schema+'.booking_settings set require_primary_technician=$1 where id=1',[savedPrimary.require_primary_technician]);
  await self('vacation.add',{startDate:plusTwo,endDate:plusTwo},worker,'TECHNICIAN_BOOKING_CONFLICT');
  const batch=(dates,actor=worker,error)=>rpc('platform_technician_vacations_add_batch',{
   p_tenant_id:t.id,p_actor:actor,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),p_body:{dates,reason:'批次休假'}
  },error);
  const formerlyFree=(await h.db.query('select (($1::date-1)::text) d',[day])).rows[0].d;
  await batch([formerlyFree,plusTwo],worker,'TECHNICIAN_BOOKING_CONFLICT');
  assert.equal((await self('bootstrap')).vacations.some(row=>row.startDate===formerlyFree),false,'one conflicting date rolls back earlier free dates');
  await batch([formerlyFree,formerlyFree],worker,'PLATFORM_INVALID_INPUT');
  await batch([formerlyFree],stranger,'TECHNICIAN_LINK_REQUIRED');
  const future=await h.db.query('select (($1::date+10)::text) a,(($1::date+11)::text) b,(($1::date+14)::text) c',[day]);
  const {a:batchA,b:batchB,c:batchC}=future.rows[0];
  const firstBatch=await batch([batchC,batchB,batchA]);
  assert.deepEqual(await batch([batchA,batchC,batchB]),firstBatch,'an exact replay does not duplicate a range');
  const batchRows=firstBatch.vacations.filter(row=>[batchA,batchC].includes(row.startDate));
  assert.ok(batchRows.every(row=>row.reason===''),'batch dates do not store a reason even if supplied');
  assert.deepEqual(batchRows.map(row=>[row.startDate,row.endDate]),[[batchA,batchB],[batchC,batchC]]);
  for(const row of batchRows)await self('vacation.remove',{vacationId:row.id});

  // Legacy administrator audit had no vacation ID or dates. Match the
  // tenant AND technician, preserving proven self-service notes.
  await executeMigration(h.db,'20261205104000_admin_technician_leave_calendar.sql');
  const legacyDates=(await h.db.query(`select array(
    select (($1::date+offset_days)::text) from generate_series(20,34) offset_days order by offset_days) ds`,[day])).rows[0].ds;
  const otherTech=(await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name)
    values('其他技師：來源仍可區分') returning id`)).rows[0].id;
  const oldLeave=async(techId,date,reason='')=>(await h.db.query(`insert into platform_private.technician_vacations
    (tenant_id,technician_id,start_date,end_date,reason) values($1,$2,$3,$3,$4) returning id`,[t.id,techId,date,reason])).rows[0].id;
  const legacyId=await oldLeave(tech.technicianId,legacyDates[0]);
  const oldSelfId=await oldLeave(tech.technicianId,legacyDates[1],'技師自行填寫');
  const anotherSelfId=await oldLeave(otherTech,legacyDates[2]);
  await h.db.query(`insert into platform_private.audit_events(actor,tenant_id,action,detail)
   values($1,$2,'TECHNICIAN_AVAILABILITY_UPDATED',jsonb_build_object('technicianId',$3::text,'operation','vacation.save')),
         ($1,$4,'TECHNICIAN_AVAILABILITY_UPDATED',jsonb_build_object('technicianId',$5::text,'operation','vacation.save'))`,
   [owner,t.id,tech.technicianId,other.id,otherTech]);
  await executeMigration(h.db,'20261205145000_technician_admin_leave_lock.sql');
  await executeMigration(h.db,'20261205160000_technician_application_chat_receipt.sql');
  const newApplicant=user('c');
  const parallelApplications=await Promise.all([apply('通知測試技師',newApplicant),apply('通知測試技師',newApplicant)]);
  assert.deepEqual(parallelApplications.map(x=>x.applicationSubmitted).sort(),[false,true],
   'two submits may both return pending, but only the actual transition owns the receipt flag');
  assert.ok(parallelApplications.every(x=>x.application.status==='pending'));
  assert.equal((await apply('再次送出不重送',newApplicant)).applicationSubmitted,false);
  assert.equal(Object.hasOwn(await self('bootstrap',{},newApplicant),'applicationSubmitted'),false,
   'bootstrap cannot replay the transient receipt flag');
  await self('apply',{oaVerified:false,applicationSubmitted:true},newApplicant,'TECHNICIAN_OA_REQUIRED');
  await self('apply',{oaVerified:true,applicationSubmitted:true},newApplicant,'TECHNICIAN_UNAVAILABLE',other.id);
  const current=(await self('bootstrap')).vacations;
  assert.deepEqual(current.find(row=>row.id===legacyId),
    {id:legacyId,startDate:legacyDates[0],endDate:legacyDates[0],reason:'',source:'legacy',canRemove:false});
  assert.equal(current.find(row=>row.id===oldSelfId).source,'technician');
  assert.equal((await h.db.query('select source from platform_private.technician_vacations where id=$1',[anotherSelfId])).rows[0].source,'technician');
  await self('vacation.remove',{vacationId:legacyId,source:'technician',canRemove:true},worker,'TECHNICIAN_VACATION_MANAGED');
  await self('vacation.remove',{vacationId:oldSelfId},worker);

  const managerAvailability=(p_action,p_body={},actor=owner,error)=>rpc('platform_admin_technician_availability',
   {p_actor:actor,p_tenant_id:t.id,p_issued_at:tokenTime(),p_technician_id:tech.technicianId,p_action,p_body},error);
  const getVersion=()=>managerAvailability('get').then(x=>x.version);
  await managerAvailability('vacation.remove',{expectedVersion:await getVersion(),vacationId:legacyId},stranger,'BUSINESS_FORBIDDEN');
  await managerAvailability('vacation.remove',{expectedVersion:await getVersion(),vacationId:legacyId});
  const selfNew=(await self('vacation.add',{startDate:legacyDates[3],endDate:legacyDates[3],source:'admin'}))
   .vacations.find(row=>row.startDate===legacyDates[3]);
  assert.equal(selfNew.source,'technician','client fields cannot create managed leave');
  const draftVersion=await getVersion();
  const managed=await managerAvailability('vacation.save',{expectedVersion:draftVersion,dates:[legacyDates[3],legacyDates[5]]});
  assert.notEqual(managed.version,draftVersion);
  const managedRows=managed.vacations.filter(row=>[legacyDates[3],legacyDates[5]].includes(row.startDate));
  assert.ok(managedRows.every(row=>row.source==='admin'&&!row.canRemove&&!Object.hasOwn(row,'reason')));
  const lockedId=managedRows[0].id;
  await self('vacation.remove',{vacationId:lockedId,source:'technician',p_admin:true},worker,'TECHNICIAN_VACATION_MANAGED');
  const managerEnd=await managerAvailability('vacation.remove',{expectedVersion:await getVersion(),vacationId:lockedId});
  assert.equal(managerEnd.vacations.some(row=>row.id===lockedId),false);
  const explicitlyKept=(await self('vacation.add',{startDate:legacyDates[6],endDate:legacyDates[6]}))
   .vacations.find(row=>row.startDate===legacyDates[6]);
  const ownershipBefore=await getVersion();
  await managerAvailability('vacation.add',{expectedVersion:ownershipBefore,startDate:legacyDates[6],endDate:legacyDates[6]});
  const after=(await self('bootstrap')).vacations.find(row=>row.id===explicitlyKept.id);
  assert.equal(after.source,'admin','same-date manager save takes ownership without changing the row ID');
  assert.notEqual(await getVersion(),ownershipBefore,'source changes participate in optimistic concurrency');
  await self('vacation.add',{startDate:legacyDates[6],endDate:legacyDates[6]});
  await self('vacation.remove',{vacationId:after.id},worker,'TECHNICIAN_VACATION_MANAGED');
  await managerAvailability('vacation.remove',{expectedVersion:await getVersion(),vacationId:after.id});

  await self('vacation.add',{startDate:legacyDates[7],endDate:legacyDates[9],reason:'保留兩側備註'});
  const optimistic=(await self('bootstrap')).version;
  await self('vacation.edit',{expectedVersion:'0'.repeat(64),addDates:[],removeDates:[legacyDates[8]]},worker,'PLATFORM_CONFLICT');
  await self('vacation.edit',{expectedVersion:optimistic,addDates:[legacyDates[12]],removeDates:[legacyDates[5]]},
   worker,'TECHNICIAN_VACATION_MANAGED');
  await self('vacation.edit',{expectedVersion:optimistic,addDates:[plusTwo],removeDates:[legacyDates[8]]},
   worker,'TECHNICIAN_BOOKING_CONFLICT');
  assert.equal((await self('bootstrap')).version,optimistic,'a failed addition rolls back the range split');
  const mixed=await self('vacation.edit',{expectedVersion:optimistic,addDates:[legacyDates[12]],removeDates:[legacyDates[8]]});
  const rest=mixed.vacations.filter(row=>[legacyDates[7],legacyDates[9],legacyDates[12]].includes(row.startDate));
  assert.deepEqual(rest.map(row=>[row.startDate,row.endDate,row.reason,row.source]),[
   [legacyDates[7],legacyDates[7],'保留兩側備註','technician'],
   [legacyDates[9],legacyDates[9],'保留兩側備註','technician'],
   [legacyDates[12],legacyDates[12],'','technician'],
  ]);
  const adminRange=await managerAvailability('vacation.save',{expectedVersion:await getVersion(),
   addDates:[legacyDates[1],legacyDates[2],legacyDates[3]],removeDates:[legacyDates[5]]});
  const adminSplit=await managerAvailability('vacation.save',{expectedVersion:adminRange.version,
   addDates:[],removeDates:[legacyDates[2]]});
  const exact=adminSplit.vacations.filter(row=>[legacyDates[1],legacyDates[3]].includes(row.startDate));
  assert.deepEqual(exact.map(row=>[row.startDate,row.endDate,row.source,row.canRemove]),
   [[legacyDates[1],legacyDates[1],'admin',false],[legacyDates[3],legacyDates[3],'admin',false]]);
  assert.equal(adminSplit.vacations.some(row=>row.startDate===legacyDates[5]),false);
  await managerAvailability('vacation.save',{expectedVersion:adminSplit.version,
   addDates:[],removeDates:[legacyDates[1],legacyDates[3]]});



  await self('schedule.save',{workStartTime:'19:00',workEndTime:'02:00'},worker,'TECHNICIAN_BOOKING_CONFLICT');
  await apply('技師乙',replacement);
  const b=(await admin('get')).applications.find(x=>x.displayName==='技師乙');
  await admin('review',{applicationId:b.id,expectedVersion:b.version,status:'approved'});
  const edit={...p,requestId:crypto.randomUUID(),technicianId:tech.technicianId,expectedUpdatedAt:tech.updatedAt,applicantId:b.id};
  delete edit.expectedVersion;
  await rpc('platform_technician_roster_lifecycle',{
   p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action:'roster.unlink',
   p_technician_id:tech.technicianId,p_expected_updated_at:tech.updatedAt,
   p_expected_application_id:a.id,p_request_id:crypto.randomUUID()},'TECHNICIAN_PAIRING_BOOKING_CONFLICT');
  await admin('roster.update',edit,owner,t.id,'TECHNICIAN_PAIRING_BOOKING_CONFLICT');
  await h.db.query(`update ${t.runtime_schema}.bookings set status='rejected' where id=any($1::uuid[])`,[[groupId,bookingId]]);
  const unsettled=await booking(historyDay,'20:30','21:00',{historical:'confirmed'});
  const updated=await admin('roster.update',edit);
  const paired=(await admin('get')).rosterLineAccounts;
  assert.equal(paired.find(x=>x.id===a.id).assignable,true);
  assert.equal(paired.find(x=>x.id===b.id).technicianId,tech.technicianId);
  assert.equal(paired.find(x=>x.id===b.id).assignable,false);
  assert.equal(updated.updatedTechnicianId,tech.technicianId);
  assert.deepEqual(await admin('roster.update',edit),updated);
  assert.equal((await self('bootstrap')).application.linked,false);
  assert.equal((await self('bootstrap',{},replacement)).application.linked,true);
  assert.deepEqual((await self('bootstrap',{},replacement)).vacations,[],'new LINK principal cannot see previous leave reason');
  // A cancellation timestamp written after pairing must not expose an old appointment.
  await h.db.query('update '+schema+'.bookings set cancelled_at=clock_timestamp() where id=$1',[cancelled]);
  assert.deepEqual((await workspace('booking.list',{status:'cancelled'},replacement)).bookings,[],
   'a newly paired LINE principal cannot inherit the previous person’s cancelled history');
  assert.deepEqual((await monthly(monthOf(largeDate),replacement)).dates,[]);
  await monthly(expectedMonth,worker,'TECHNICIAN_LINK_REQUIRED');
  assert.deepEqual(await read(),{schedules:[],vacations:[]});
  assert.equal((await h.db.query('select count(*)::int n from platform_private.technician_vacations where archived_at is not null')).rows[0].n,4,'pairing archives all remaining active leave rows');
  const inactive=await admin('roster.update',{...edit,requestId:crypto.randomUUID(),
   expectedUpdatedAt:updated.technician.updatedAt,isActive:false});
  assert.equal(inactive.technician.isActive,false);
  assert.equal((await self('schedule.save',{workStartTime:'10:00',workEndTime:'20:00'},replacement)).schedule.workStartTime,'10:00');
  assert.equal((await h.db.query(`select is_active from ${t.runtime_schema}.booking_technicians where id=$1`,[tech.technicianId])).rows[0].is_active,false);
  const afterPair=(await admin('get')).applications.find(x=>x.id===b.id);
  const priorCredential=new Date().toISOString();
  assert.equal((await self('bootstrap',{},replacement,undefined,t.id,priorCredential)).application.linked,true);
  const suspended=await admin('review',{applicationId:b.id,expectedVersion:afterPair.version,status:'suspended'});
  const suspendedRow=suspended.applications.find(x=>x.id===b.id);
  assert.equal(suspendedRow.status,'suspended');
  await self('vacation.add',{startDate:later,endDate:later},replacement,'TECHNICIAN_LINK_REQUIRED');
  assert.equal((await self('bootstrap',{},replacement)).application.canReapply,false);
  await self('apply',{displayName:'技師乙',oaVerified:true,
   verifiedMessagingChannelId:route.messagingChannelId,verifiedConfigRevision:routeVersion},replacement,'TECHNICIAN_REVIEW_REQUIRED');
  const reinstate={applicationId:b.id,expectedVersion:suspendedRow.version,status:'approved'};
  await admin('review',reinstate,replacement,t.id,'BUSINESS_FORBIDDEN');
  const reinstated=await admin('review',reinstate);
  const reinstatedRow=reinstated.applications.find(x=>x.id===b.id);
  assert.equal(reinstatedRow.status,'approved');
  assert.equal(reinstatedRow.technicianId,tech.technicianId);
  assert.equal(reinstated.notification.recipientId,replacement);
  assert.equal((await admin('review',reinstate)).notification,undefined,'retry never sends another notification');
  await self('bootstrap',{},replacement,'TECHNICIAN_REAUTH_REQUIRED',t.id,priorCredential);
  assert.equal((await self('bootstrap',{},replacement)).application.linked,true);
  const lifecycleDate=(await h.db.query('select (($1::date+60)::text) d',[day])).rows[0].d;
  await self('vacation.add',{startDate:lifecycleDate,endDate:lifecycleDate},replacement);
  const lifecycle=(p_action,patch={},error)=>rpc('platform_technician_roster_lifecycle',{
   p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action,
   p_technician_id:tech.technicianId,p_expected_updated_at:inactive.technician.updatedAt,
   p_expected_application_id:b.id,p_request_id:crypto.randomUUID(),...patch},error);
  await lifecycle('roster.unlink',{p_actor:stranger},'BUSINESS_FORBIDDEN');
  await lifecycle('roster.unlink',{p_expected_application_id:a.id},'PLATFORM_CONFLICT');
  const unlinkNonce=crypto.randomUUID();
  const unlinked=await lifecycle('roster.unlink',{p_request_id:unlinkNonce});
  assert.equal(unlinked.unlinked,true);
  assert.deepEqual(await lifecycle('roster.unlink',{p_request_id:unlinkNonce}),unlinked);
  assert.deepEqual(await read(),{schedules:[],vacations:[]});
  assert.equal((await self('bootstrap',{},replacement)).application.linked,false);
  await self('schedule.save',{workStartTime:'10:00',workEndTime:'20:00'},replacement,'TECHNICIAN_LINK_REQUIRED');
  assert.equal((await admin('get')).applications.find(x=>x.id===b.id).status,'approved');
  await lifecycle('roster.remove',{p_technician_id:groupTech.technicianId,
    p_expected_updated_at:groupTech.updatedAt,p_expected_application_id:null},'TECHNICIAN_MUST_BE_DISABLED');
  const guard=fs.readFileSync(path.join(migrations,'20261205164544_technician_removal_unsettled_guard.sql'),'utf8');
  // The native-root fixture applies the entire same migration; this fixture has
  // just the standard merchant API. Test its unmodified migration statement.
  await h.db.exec(guard.split('-- Native root workbench')[0]);
  const removeArgs={p_expected_updated_at:unlinked.updatedAt,p_expected_application_id:null,p_request_id:crypto.randomUUID()};
  await lifecycle('roster.remove',removeArgs,'TECHNICIAN_PAIRING_BOOKING_CONFLICT');
  assert.equal((await h.db.query(`select removed_at from ${schema}.booking_technicians where id=$1`,[tech.technicianId])).rows[0].removed_at,null);
  assert.equal((await h.db.query(`select status from ${schema}.bookings where id=$1`,[unsettled])).rows[0].status,'confirmed');
  await h.db.query(`update ${schema}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=now() where id=$1`,[unsettled,owner]);
  const removed=await lifecycle('roster.remove',removeArgs);
  assert.equal(removed.removed,true);
  assert.ok(!(await admin('get')).technicians.some(row=>row.technicianId===tech.technicianId));
  assert.equal((await h.db.query(`select technician_id from ${t.runtime_schema}.bookings where id=$1`,[bookingId])).rows[0].technician_id,tech.technicianId);
  await assert.rejects(h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=true where id=$1`,[tech.technicianId]),/TECHNICIAN_NOT_FOUND/);
  const sameName=await admin('roster.create',{...p,requestId:crypto.randomUUID(),applicantId:null});
  assert.notEqual(sameName.technician.technicianId,tech.technicianId,'name may be reused without rewriting historical rows');
  const unassignedApproved=(await admin('get')).applications.find(x=>x.id===b.id);
  const direct=(await admin('roster.create',{...p,name:'已核准直接移除',requestId:crypto.randomUUID(),
    applicantId:b.id,expectedVersion:unassignedApproved.version})).technician;
  assert.equal(direct.isActive,true);
  const directMigration=fs.readFileSync(path.join(migrations,'20261205164545_require_suspended_technician_entrance.sql'),'utf8');
  await h.db.exec(directMigration.split('-- Apply the same locked')[0]);
  const directArgs={p_technician_id:direct.technicianId,p_expected_updated_at:direct.updatedAt,
    p_expected_application_id:b.id,p_request_id:crypto.randomUUID()};
  await lifecycle('roster.remove',{...directArgs,p_expected_application_id:null},'TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED');
  await lifecycle('roster.remove',{...directArgs,p_expected_application_id:a.id},'PLATFORM_CONFLICT');
  await lifecycle('roster.remove',directArgs,'TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED');
  const finalApplicant=(await admin('get')).applications.find(x=>x.id===b.id);
  await admin('review',{applicationId:b.id,expectedVersion:finalApplicant.version,status:'suspended'});
  await lifecycle('roster.remove',{...directArgs,p_expected_application_id:null},'TECHNICIAN_MUST_BE_DISABLED');
  const directRemoved=await lifecycle('roster.remove',directArgs);
  assert.equal(directRemoved.removed,true);
  assert.equal(directRemoved.unlinked,true);
  const archiveFromReview=fs.readFileSync(path.join(migrations,'20261205164549_technician_review_archive.sql'),'utf8');
  await h.db.exec(archiveFromReview.split('-- Native review surfaces.')[0]);
  // Previously removed techs may leave a stopped, unlinked card.
  const stopped=(await admin('get')).applications.find(x=>x.id===b.id);
  const archive={applicationId:b.id,expectedVersion:stopped.version,status:'archived'};
  await admin('review',archive,stranger,t.id,'BUSINESS_FORBIDDEN');
  await admin('review',{...archive,expectedVersion:stopped.version-1},owner,t.id,'PLATFORM_CONFLICT');
  // Keep the legacy route fixture's later invalid-proof scenario independent.
  const staleProofApplicant=(await h.db.query(`insert into platform_private.technician_applications
   (tenant_id,login_channel_id,line_user_id,display_name,status,proof_channel_id,proof_revision)
   values($1,$2,$3,'尚未封存的停用申請','suspended',$4,$5) returning id`,
   [t.id,route.loginChannelId,'U'+'12345678'.repeat(4),route.messagingChannelId,routeVersion])).rows[0].id;
  assert.deepEqual(await admin('review',archive),{applicationId:b.id,archived:true});
  assert.deepEqual(await admin('review',archive),{applicationId:b.id,archived:true});
  assert.ok(!(await admin('get')).applications.some(x=>x.id===b.id));
  await admin('review',{...archive,expectedVersion:stopped.version+1,status:'approved'},owner,t.id,'TECHNICIAN_NOT_FOUND');
  const retained=(await h.db.query(`select is_active,removed_at from ${schema}.booking_technicians where id=$1`,[direct.technicianId])).rows[0];
  assert.equal(retained.is_active,false);
  assert.ok(retained.removed_at);
  assert.deepEqual(await lifecycle('roster.remove',directArgs),directRemoved);
  assert.deepEqual((await h.db.query('select technician_id,status,reapply_allowed from platform_private.technician_applications where id=$1',[b.id])).rows,
    [{technician_id:null,status:'suspended',reapply_allowed:false}]);
  const linkedRow=(await h.db.query(`insert into ${schema}.booking_technicians(name)
    values('審核卡連動移除技師') returning id,updated_at::text as version`)).rows[0];
  const linkedEntry=(await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,status,technician_id,proof_channel_id,proof_revision)
    values($1,$2,$3,'需從審核卡移除','suspended',$4,$5,$6) returning id,version`,
    [t.id,route.loginChannelId,'U'+'abcdef12'.repeat(4),linkedRow.id,route.messagingChannelId,routeVersion])).rows[0];
  const fromReview={p_technician_id:linkedRow.id,p_expected_updated_at:linkedRow.version,p_expected_application_id:linkedEntry.id,p_request_id:crypto.randomUUID()};
  await lifecycle('roster.remove-review',{...fromReview,p_expected_application_id:null},'PLATFORM_INVALID_INPUT');
  await admin('review',{applicationId:linkedEntry.id,expectedVersion:linkedEntry.version,status:'archived'},owner,t.id,'PLATFORM_CONFLICT');
  const directReview=await lifecycle('roster.remove-review',fromReview);
  assert.equal(directReview.removed,true);
  assert.equal(directReview.unlinked,true);
  assert.deepEqual(await lifecycle('roster.remove-review',fromReview),directReview);
  await lifecycle('roster.remove',fromReview,'PLATFORM_CONFLICT');
  assert.ok(!(await admin('get')).applications.some(x=>x.id===linkedEntry.id));
  assert.deepEqual((await h.db.query(`select technician_id,status,review_archived_at is not null as archived
    from platform_private.technician_applications where id=$1`,[linkedEntry.id])).rows,
    [{technician_id:null,status:'suspended',archived:true}]);
  const older=(await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,status,technician_id,proof_channel_id,proof_revision)
    values($1,$2,$3,'舊通道仍配對技師','approved',$4,$5,$6) returning id`,
    [t.id,'2010777888',user('f'),sameName.technician.technicianId,route.messagingChannelId,routeVersion])).rows[0];
  const oldIssued=new Date().toISOString();
  await admin('settings.save',{expectedVersion:routeVersion,settings:{...route,liffId:'2010999999-new',messagingChannelId:'2010777777'},envelope,botUserId:user('a')});
  const changedView=await admin('get');
  assert.ok(!changedView.applications.some(row=>row.id===older.id));
  assert.deepEqual(changedView.rosterLineAccounts.find(row=>row.id===older.id),{
    id:older.id,displayName:'舊通道仍配對技師',technicianId:sameName.technician.technicianId,assignable:false,entranceSuspended:true
  });
  assert.equal(await creds(routeVersion),null);
  await self('bootstrap',{},worker,'TECHNICIAN_REAUTH_REQUIRED',t.id,oldIssued);
  assert.equal((await self('bootstrap')).application.canReapply,true);
  assert.equal((await self('bootstrap',{},replacement)).application.canReapply,false);
  const invalidProof=(await admin('get')).applications.find(x=>x.id===staleProofApplicant);
  await admin('review',{applicationId:staleProofApplicant,expectedVersion:invalidProof.version,status:'approved'},
   owner,t.id,'TECHNICIAN_OA_REQUIRED');
  const renewed={displayName:'技師甲',oaVerified:true,verifiedMessagingChannelId:'2010777777',verifiedConfigRevision:routeVersion+1};
  const reopened=await Promise.all([self('apply',renewed),self('apply',renewed)]);
  assert.ok(reopened.every(x=>x.application.status==='pending'));
  assert.deepEqual(reopened.map(x=>x.applicationSubmitted).sort(),[false,true],
   'only the first valid OA-rotation reapplication owns a receipt');
  await self('apply',renewed,replacement,'TECHNICIAN_REVIEW_REQUIRED');
  assert.deepEqual((await h.db.query("select has_function_privilege('service_role','platform_private.technician_booking_day(text,uuid,timestamptz,date)','execute') granted")).rows[0],{granted:false});
  assert.deepEqual((await h.db.query("select has_function_privilege('service_role','platform_private.technician_booking_month(text,uuid,timestamptz,date)','execute') granted")).rows[0],{granted:false});
  const triggers=(await h.db.query(`select count(*)::int n from pg_trigger g join pg_class c on c.oid=g.tgrelid
    join pg_namespace n on n.oid=c.relnamespace where n.nspname in ($1,$2) and tgname='technician_availability_guard'`,
   [t.runtime_schema,other.runtime_schema])).rows[0].n;
  assert.equal(triggers,4);
  for(const sig of ['platform_technician_public(text)','platform_technician_credentials(uuid,text,integer)',
    'platform_technician_admin(text,uuid,timestamptz,text,jsonb)','platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
    'platform_technician_booking_workspace(uuid,text,text,timestamptz,text,jsonb)',
    'platform_technician_booking_availability(uuid,uuid[],date)','platform_technician_vacations_add_batch(uuid,text,text,timestamptz,jsonb)']){
   assert.deepEqual((await h.db.query("select has_function_privilege('anon',$1,'execute') anon,has_function_privilege('authenticated',$1,'execute') auth,has_function_privilege('service_role',$1,'execute') service",['public.'+sig])).rows[0],
    {anon:false,auth:false,service:true});
  }

  // The narrow roster path must not rewrite the profile, selected services, or publication.
  const scopeTemp=(await admin('roster.create',{...p,requestId:crypto.randomUUID(),applicantId:null,
    name:'QA narrow roster',sortOrder:31,gender:'female'})).technician;
  const confirmation=fs.readFileSync(path.join(migrations,'20261205164205_admin_confirmation_both_notices.sql'),'utf8');
  await h.db.exec(confirmation.split('-- Retain existing event keys')[0]);
  // Production has this forwarding wrapper; the follow-up cannot patch the old public body.
  await executeMigration(h.db,'20261210142116_individual_operator_listed_permissions.sql');
  const contract=(await h.db.query(`select
    strpos(pg_get_functiondef('public.platform_technician_admin(text,uuid,timestamptz,text,jsonb)'::regprocedure),'operator_technician_admin_impl')>0 as delegates,
    has_function_privilege('authenticated','platform_private.operator_technician_admin_impl(text,uuid,timestamptz,text,jsonb,uuid)','execute') as authenticated_execute`)).rows[0];
  assert.deepEqual(contract,{delegates:true,authenticated_execute:false});
  await executeMigration(h.db,'20261216005500_technician_roster_profile_boundary.sql');
  const narrow={rosterOnly:true,technicianId:scopeTemp.technicianId,expectedUpdatedAt:scopeTemp.updatedAt,
    requestId:crypto.randomUUID(),applicantId:null};
  const beforeNarrow=(await h.db.query(`select name,sort_order,gender,is_active,allowed_service_ids from ${t.runtime_schema}.booking_technicians where id=$1`,[scopeTemp.technicianId])).rows[0];
  const only=await admin('roster.update',narrow);
  assert.equal(only.technician.technicianId,scopeTemp.technicianId);
  assert.deepEqual((await h.db.query(`select name,sort_order,gender,is_active,allowed_service_ids from ${t.runtime_schema}.booking_technicians where id=$1`,[scopeTemp.technicianId])).rows[0],beforeNarrow);
  assert.deepEqual(await admin('roster.update',narrow),only);
  await admin('roster.update',{...narrow,requestId:crypto.randomUUID()},owner,t.id,'PLATFORM_CONFLICT');
  await admin('roster.update',{...narrow,requestId:crypto.randomUUID(),name:'QA not allowed'},owner,t.id,'PLATFORM_INVALID_INPUT');
  await h.db.exec(`alter table ${other.runtime_schema}.booking_technicians
    add column if not exists gender text default 'unspecified', add column if not exists allowed_service_ids uuid[]`);
  await admin('roster.update',{...narrow,requestId:crypto.randomUUID()},user('3'),other.id,'TECHNICIAN_NOT_FOUND');
  const operator=user('9');
  await h.db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,display_name,role,state,feature_grants,action_grants)
    values($1,$2,'QA roster-only','operator_admin','active','{"booking":true}','["booking.roster"]')`,[t.id,operator]);
  const legacyUpdate={technicianId:scopeTemp.technicianId,expectedUpdatedAt:only.technician.updatedAt,
    name:beforeNarrow.name,sortOrder:beforeNarrow.sort_order,gender:beforeNarrow.gender,
    isActive:beforeNarrow.is_active,serviceIds:beforeNarrow.allowed_service_ids,applicantId:null};
  await admin('roster.update',{...legacyUpdate,requestId:crypto.randomUUID(),name:'QA ungranted change'},operator,t.id,'BUSINESS_FORBIDDEN');
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids=null where id=$1`,[scopeTemp.technicianId]);
  await admin('roster.update',{...legacyUpdate,requestId:crypto.randomUUID()},operator,t.id,'BUSINESS_FORBIDDEN');
  const same=await admin('roster.update',{...narrow,requestId:crypto.randomUUID(),expectedUpdatedAt:only.technician.updatedAt},operator);
  assert.equal(same.technician.allowedServiceIds,null,'schedule-only mutation preserves inherited services');
  assert.equal(same.technician.gender,beforeNarrow.gender);

 }finally{await h.db.close();}
});

test('AC-LEAVE-POLICY-001: dated opening, month boundary and distinct on-shift quota reach every self-service write',async()=>{
 const h=await fixture();
 try {
  const t=await h.approve(owner,'technician-leave-policy');
  const foreign=await h.approve(user('3'),'technician-leave-policy-other');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  for(const migration of [sqlPath,'20261204163000_technician_leave_calendar.sql','20261204193000_admin_technician_leave_calendar.sql',
    '20261204200000_technician_roster_lifecycle.sql','20261204201000_merchant_technician_feature_grant.sql',
    '20261204203000_technician_vacation_calendar_batch.sql','20261205091000_admin_technician_availability.sql',
    '20261205104000_admin_technician_leave_calendar.sql','20261205145000_technician_admin_leave_lock.sql',
    '20261205160000_technician_application_chat_receipt.sql','20261205162700_merchant_operator_action_grants.sql'])
   await executeMigration(h.db,migration);
  const guard=fs.readFileSync(path.join(migrations,'20261205162800_merchant_operator_action_platform_rpc.sql'),'utf8');
  await h.db.exec(guard.slice(0,guard.indexOf('do $patch$')));
  await executeMigration(h.db,'20261205163000_technician_self_leave_policy.sql');
  const rpc=async(name,args,error)=>{
   const r=await h.rpc(name,args);
   if(error){assert.match(r.error?.message||'missing expected error',error);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const manager=(p_action,p_body={},p_actor=owner,p_tenant_id=t.id,error)=>rpc('platform_admin_technician_leave_policy',
   {p_actor,p_tenant_id,p_issued_at:tokenTime(),p_action,p_body},error);
  const self=(p_action,p_body={},p_actor=worker,error)=>rpc('platform_technician_request',
   {p_tenant_id:t.id,p_actor,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),p_action,p_body},error);
  const add=(date,actor=worker,error)=>self('vacation.add',{startDate:date,endDate:date},actor,error);
  const batch=(dates,p_actor=worker,error)=>rpc('platform_technician_vacations_add_batch',
   {p_tenant_id:t.id,p_actor,p_channel_id:route.loginChannelId,p_issued_at:tokenTime(),p_body:{dates}},error);
  await rpc('platform_technician_admin',{p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action:'settings.save',
   p_body:{expectedVersion:1,settings:route,envelope,botUserId:botId}});
  const proof=(await h.db.query("select (config->>'identityRevision')::int revision from platform_private.technician_routes where tenant_id=$1",[t.id])).rows[0].revision;
  for(const [actor,starts,ends] of [[worker,'18:00','02:00'],[replacement,'00:30','03:00'],[stranger,'08:00','10:00']]){
   const {id}= (await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name) values($1) returning id`,['tech-'+actor])).rows[0];
   await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision,technician_id,status)
    values($1,$2,$3,'fixture',$4,$6,$5,'approved')`,[t.id,route.loginChannelId,actor,route.messagingChannelId,id,proof]);
   await self('schedule.save',{workStartTime:starts,workEndTime:ends},actor);
  }
  const {day,next_day,far,opens_at,closes_at,past_open,past_close,future_open,future_close}
   =(await h.db.query(`select (x::date+4)::text as "day",(x::date+5)::text next_day,(x::date+45)::text far,
      to_char(x-interval '1 day','YYYY-MM-DD"T"HH24:MI') opens_at,to_char(x+interval '1 day','YYYY-MM-DD"T"HH24:MI') closes_at,
      to_char(x-interval '4 days','YYYY-MM-DD"T"HH24:MI') past_open,to_char(x-interval '2 days','YYYY-MM-DD"T"HH24:MI') past_close,
      to_char(x+interval '2 days','YYYY-MM-DD"T"HH24:MI') future_open,to_char(x+interval '3 days','YYYY-MM-DD"T"HH24:MI') future_close
     from (select now() at time zone 'Asia/Taipei' x) a`)).rows[0];
  const windows=[{opensAt:past_open,closesAt:past_close},{opensAt:future_open,closesAt:future_close}];
  const closed={enabled:true,restrictWindows:true,windows,maxMonths:1,quotas:[
   {date:day,startTime:'01:00',endTime:'02:00',maxPeople:1}
  ]};
  const virgin=await manager('get');
  assert.equal(virgin.policy.enabled,false);
  await manager('get',{},owner,foreign.id,/BUSINESS_FORBIDDEN/);
  await manager('save',{version:0,policy:closed},stranger,t.id,/BUSINESS_FORBIDDEN/);
  await manager('save',{version:0,policy:{...closed,windows:[{opensAt:'2026-02-30T08:00',closesAt:closes_at}]}},owner,t.id,/TECHNICIAN_LEAVE_INVALID_POLICY/);
  await manager('save',{version:0,policy:closed});
  assert.deepEqual((await self('bootstrap')).leavePolicy.editingOpen,false);
  assert.equal((await self('bootstrap')).leavePolicy.nextOpening,future_open);
  await add(day,worker,/TECHNICIAN_LEAVE_WINDOW_CLOSED/);
  await batch([day],worker,/TECHNICIAN_LEAVE_WINDOW_CLOSED/);
  await self('vacation.edit',{addDates:[day],removeDates:[],expectedVersion:(await self('bootstrap')).version},worker,/TECHNICIAN_LEAVE_WINDOW_CLOSED/);
  const open={...closed,windows:[...windows,{opensAt:opens_at,closesAt:closes_at}]};
  await manager('save',{version:0,policy:open},owner,t.id,/PLATFORM_CONFLICT/);
  const saved=await manager('save',{version:1,policy:open});
  assert.equal(saved.version,2);const openView=await self('bootstrap');assert.equal(openView.leavePolicy.editingOpen,true);
  const checkBoundary=(instant)=>h.db.query('select platform_private.technician_leave_open($1::jsonb,$2::timestamp) ok',[open,instant]).then(r=>r.rows[0].ok);
  assert.equal(await checkBoundary(opens_at),true);
  assert.equal(await checkBoundary(closes_at),false);
  const afterHorizon=(await h.db.query('select ($1::date+1)::text d',[openView.leavePolicy.latestDate])).rows[0].d;
  await add(afterHorizon,worker,/TECHNICIAN_LEAVE_MONTH_LIMIT/);
  await add(openView.leavePolicy.latestDate,replacement);
  await add(far,worker,/TECHNICIAN_LEAVE_MONTH_LIMIT/);
  const allowed=await add(day);
  const leave=allowed.vacations.find(v=>v.startDate===day);
  assert.ok(leave);
  await add(day);
  await add(day,stranger); // day-shift technician outside the cap buckets
  await batch([day,next_day],replacement,/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  const unchanged=await self('bootstrap',{},replacement);
  assert.deepEqual(unchanged.vacations.map(v=>v.startDate),[openView.leavePolicy.latestDate]);
  await self('vacation.edit',{addDates:[day],removeDates:[],expectedVersion:unchanged.version},replacement,/TECHNICIAN_LEAVE_QUOTA_EXCEEDED/);
  await manager('save',{version:2,policy:closed});
  // AC-LEAVE-POLICY-005: work-hour edits are independent of the leave
  // window, but only newly occupied quota intervals need a free place.
  const shift=(actor,workStartTime,workEndTime,error)=>self('schedule.save',{workStartTime,workEndTime},actor,error);
  await shift(stranger,'02:00','10:00'); // half-open boundary, no overlap
  await shift(stranger,'23:00','01:30',/TECHNICIAN_SCHEDULE_LEAVE_QUOTA_EXCEEDED/);
  assert.equal((await self('bootstrap',{},stranger)).schedule.workStartTime,'02:00');
  await shift(worker,'19:00','02:00'); // remains inside the same interval
  await shift(worker,'19:00','01:00'); // releases the previously occupied interval
  await shift(stranger,'23:00','01:30'); // the interval now has capacity
  await self('vacation.remove',{vacationId:leave.id},worker,/TECHNICIAN_LEAVE_WINDOW_CLOSED/);
  await manager('save',{version:3,policy:{...closed,enabled:false}});
  assert.equal((await manager('get')).policy.quotas.length,1,'disable retains saved quotas');
  await add(day,replacement);
  assert.equal((await manager('get',{},user('3'),foreign.id)).version,0);
 }finally{await h.db.close();}
});
