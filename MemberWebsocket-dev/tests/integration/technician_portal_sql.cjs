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
  // The October template in this fixture predates these two production
  // columns; install the exact roster shapes needed by the new RPC.
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  await executeMigration(h.db,sqlPath);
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
  const a=(await admin('get')).applications[0];
  await admin('review',{applicationId:a.id,expectedVersion:99,status:'approved'},owner,t.id,'PLATFORM_CONFLICT');
  const review={applicationId:a.id,expectedVersion:a.version,status:'approved'};
  const accepted=await admin('review',review);
  assert.equal(accepted.applications[0].status,'approved');assert.equal(accepted.applications[0].technicianId,null);
  assert.equal(accepted.notification.recipientId,worker);assert.equal(accepted.notification.status,'approved');
  assert.equal((await admin('review',review)).notification,undefined,'replay cannot dispatch another LINE notification');
  assert.equal((await self('bootstrap')).schedule,null,'approved is not the same as linked');
  const techFromBefore=(await h.db.query(`select count(*)::int n from ${t.runtime_schema}.booking_technicians`)).rows[0].n;
  await h.db.query(`insert into ${t.runtime_schema}.booking_service_types(name) values('技師測試類型')`);
  const serviceId=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,duration_minutes,price_amount,is_active,created_by,service_type)
   values('服務',30,500,true,$1,'技師測試類型') returning id`,[owner])).rows[0].id;
  const p={requestId:crypto.randomUUID(),name:'技師甲',isActive:true,sortOrder:15,gender:'male',serviceIds:[serviceId],
   applicantId:a.id,expectedVersion:accepted.applications[0].version};
  const created=await admin('roster.create',p);
  const tech=created.technician;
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
   const result=(await tx.query(`insert into ${t.runtime_schema}.bookings
     (request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
     values($1,$2,$3,$4,$5,$6,$8,'pending',$7) returning id`,
    [crypto.randomUUID(),serviceId,member,date,start,end,tech.technicianId,options.duration||30])).rows[0];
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
  const updated=await admin('roster.update',edit);
  assert.equal(updated.updatedTechnicianId,tech.technicianId);
  assert.deepEqual(await admin('roster.update',edit),updated);
  assert.equal((await self('bootstrap')).application.linked,false);
  assert.equal((await self('bootstrap',{},replacement)).application.linked,true);
  assert.deepEqual((await self('bootstrap',{},replacement)).vacations,[],'new LINK principal cannot see previous leave reason');
  assert.deepEqual(await read(),{schedules:[],vacations:[]});
  assert.equal((await h.db.query('select count(*)::int n from platform_private.technician_vacations where archived_at is not null')).rows[0].n,1);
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
  const removed=await lifecycle('roster.remove',{p_expected_updated_at:unlinked.updatedAt,p_expected_application_id:null});
  assert.equal(removed.removed,true);
  assert.ok(!(await admin('get')).technicians.some(row=>row.technicianId===tech.technicianId));
  assert.equal((await h.db.query(`select technician_id from ${t.runtime_schema}.bookings where id=$1`,[bookingId])).rows[0].technician_id,tech.technicianId);
  await assert.rejects(h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=true where id=$1`,[tech.technicianId]),/TECHNICIAN_NOT_FOUND/);
  const sameName=await admin('roster.create',{...p,requestId:crypto.randomUUID(),applicantId:null});
  assert.notEqual(sameName.technician.technicianId,tech.technicianId,'name may be reused without rewriting historical rows');
  const removedLinkRow=(await admin('get')).applications.find(x=>x.id===b.id);
  await admin('review',{applicationId:b.id,expectedVersion:removedLinkRow.version,status:'suspended'});
  const oldIssued=new Date().toISOString();
  await admin('settings.save',{expectedVersion:routeVersion,settings:{...route,liffId:'2010999999-new',messagingChannelId:'2010777777'},envelope,botUserId:user('a')});
  assert.equal(await creds(routeVersion),null);
  await self('bootstrap',{},worker,'TECHNICIAN_REAUTH_REQUIRED',t.id,oldIssued);
  assert.equal((await self('bootstrap')).application.canReapply,true);
  assert.equal((await self('bootstrap',{},replacement)).application.canReapply,false);
  const invalidProof=(await admin('get')).applications.find(x=>x.id===b.id);
  await admin('review',{applicationId:b.id,expectedVersion:invalidProof.version,status:'approved'},
   owner,t.id,'TECHNICIAN_OA_REQUIRED');
  const renewed={displayName:'技師甲',oaVerified:true,verifiedMessagingChannelId:'2010777777',verifiedConfigRevision:routeVersion+1};
  assert.equal((await self('apply',renewed)).application.status,'pending');
  await self('apply',renewed,replacement,'TECHNICIAN_REVIEW_REQUIRED');
  const triggers=(await h.db.query(`select count(*)::int n from pg_trigger g join pg_class c on c.oid=g.tgrelid
    join pg_namespace n on n.oid=c.relnamespace where n.nspname in ($1,$2) and tgname='technician_availability_guard'`,
   [t.runtime_schema,other.runtime_schema])).rows[0].n;
  assert.equal(triggers,4);
  for(const sig of ['platform_technician_public(text)','platform_technician_credentials(uuid,text,integer)',
    'platform_technician_admin(text,uuid,timestamptz,text,jsonb)','platform_technician_request(uuid,text,text,timestamptz,text,jsonb)',
    'platform_technician_booking_availability(uuid,uuid[],date)','platform_technician_vacations_add_batch(uuid,text,text,timestamptz,jsonb)']){
   assert.deepEqual((await h.db.query("select has_function_privilege('anon',$1,'execute') anon,has_function_privilege('authenticated',$1,'execute') auth,has_function_privilege('service_role',$1,'execute') service",['public.'+sig])).rows[0],
    {anon:false,auth:false,service:true});
  }
 }finally{await h.db.close();}
});

test('merchant can create and link a complete technician in one approval transaction',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'one-step-tech');
  const other=await h.approve(user('3'),'one-step-other');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  for(const file of [sqlPath,'20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205090000_technician_review_provisioning.sql'])await executeMigration(h.db,file);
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
  assert.equal((await setup('get')).applications[0].status,'pending','bad input must roll back approval');
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.booking_technicians`)).rows[0].n,0);
  const result=await setup('approve',input);
  assert.equal(result.notification.recipientId,worker);
  assert.deepEqual(await setup('approve',input),{createdTechnicianId:result.createdTechnicianId});
  await setup('approve',{...input,roster:{...input.roster,name:'不同'}},owner,t.id,/PLATFORM_CONFLICT/);
  const stored=(await h.db.query(`select id,name,gender,sort_order,allowed_service_ids from ${t.runtime_schema}.booking_technicians`)).rows;
  assert.deepEqual(stored,[{id:result.createdTechnicianId,name:'已建檔技師',gender:'female',sort_order:12,allowed_service_ids:[serviceId]}]);
  assert.equal((await self('bootstrap')).application.linked,true);
  assert.equal((await self('schedule.save',{workStartTime:'09:00',workEndTime:'12:00'})).schedule.workStartTime,'09:00');
  const linked=(await setup('get')).applications[0];
  await setup('approve',{...input,expectedVersion:linked.version,requestId:crypto.randomUUID()},owner,t.id,/TECHNICIAN_ALREADY_LINKED/);
  const {anon,service_role}=(await h.db.query(`select
    has_function_privilege('anon','public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)','execute') anon,
    has_function_privilege('service_role','public.platform_technician_review_provisioning(text,uuid,timestamptz,text,jsonb)','execute') service_role`)).rows[0];
  assert.equal(anon,false);assert.equal(service_role,true);
 }finally{await h.db.close();}
});

test('TECH-AVAIL delegation schedules an unlinked roster record and retains concurrent and booking guards',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'admin-availability');
  const second=await h.approve(user('3'),'availability-other');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[]`);
  for(const file of [sqlPath,'20261204163000_technician_leave_calendar.sql',
    '20261204193000_admin_technician_leave_calendar.sql','20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205091000_admin_technician_availability.sql'])
   await executeMigration(h.db,file);
  const {id:tech}=(await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name) values('手動新增') returning id`)).rows[0];
  const run=async(p_action,p_body={},p_actor=owner,p_tenant_id=t.id,expected,p_technician_id=tech)=>{
   const r=await h.rpc('platform_admin_technician_availability',{
    p_actor,p_tenant_id,p_issued_at:tokenTime(),p_technician_id,p_action,p_body});
   if(expected){assert.match(r.error?.message||'missing error',expected);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const defs=await run('get');
  assert.match(defs.version,/^[a-f0-9]{64}$/);
  assert.deepEqual(defs.vacations,[]);
  await run('get',{},stranger,t.id,/BUSINESS_FORBIDDEN/);
  await run('get',{},user('3'),second.id,/TECHNICIAN_NOT_FOUND/);
  const work={workStartTime:'18:00',workEndTime:'02:00',expectedVersion:defs.version};
  const saved=await run('schedule.save',work);
  assert.deepEqual(saved.schedule,{workStartTime:'18:00',workEndTime:'02:00'});
  await run('schedule.save',work,owner,t.id,/PLATFORM_CONFLICT/);
  const {leave_day:day,later}=(await h.db.query("select (timezone('Asia/Taipei',now())::date+4)::text as leave_day,(timezone('Asia/Taipei',now())::date+5)::text later")).rows[0];
  const leave=await run('vacation.add',{expectedVersion:saved.version,startDate:day,endDate:day,reason:'not trusted'});
  assert.equal(leave.vacations[0].startDate,day);
  assert.equal(Object.hasOwn(leave.vacations[0],'reason'),false);
  const query=(name,args)=>h.rpc(name,args).then(r=>{if(r.error)throw r.error;return r.data;});
  const p_date={p_tenant_id:t.id,p_start_date:day,p_end_date:later};
  assert.equal((await query('platform_admin_booking_technician_leave_calendar',p_date))[0].technicianId,tech);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set primary_technician_id=$1 where id=1`,[tech]);
  assert.equal((await query('platform_admin_booking_primary_technician_leave_calendar',p_date))[0].technicianId,tech);
  await h.db.exec(`update ${t.runtime_schema}.booking_settings set require_primary_technician=false,work_start_time='09:00',work_end_time='22:00'`);
  const available=(await query('platform_member_booking_date_technicians',p_date)).available;
  assert.equal(available[day],undefined);
  assert.deepEqual(available[later],['手動新增']);
  assert.equal((await h.db.query('select count(*)::int n from platform_private.technician_applications where tenant_id=$1',[t.id])).rows[0].n,0);
  // Real overlapping occupancy: no need for LINE linkage to keep the DB guard.
  await h.db.query(`insert into ${t.runtime_schema}.booking_service_types(name) values('測試')`);
  const {id:service}=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,created_by,service_type)
    values('時段測試',$1,'測試') returning id`,[owner])).rows[0];
  const {id:member}=(await h.db.query(`insert into ${t.runtime_schema}.members(line_user_id,member_code) values($1,'TECH-AVAIL-QA') returning id`,[user('a')])).rows[0];
  const {id:terms}=(await h.db.query(`insert into ${t.runtime_schema}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
    values('avail-test','技師測試條款','測試用途','active',now(),$1,$1) returning id`,[owner])).rows[0];
  await h.db.query(`select ${t.runtime_schema}.accept_membership_terms($1,$2,'avail-test',true,'1990-01-01','+12025550123','測試','mr')`,[user('a'),terms]);
  await h.db.query(`select id from ${t.runtime_schema}.create_group_booking_request_v2($1,$2,$3,$4,$5)`,
    [crypto.randomUUID(),member,later,'19:00',JSON.stringify([{technicianId:tech,items:[{serviceId:service,quantity:1}]}])]);
  await run('vacation.add',{expectedVersion:leave.version,startDate:later,endDate:later},owner,t.id,/TECHNICIAN_BOOKING_CONFLICT/);
  await run('schedule.save',{expectedVersion:leave.version,workStartTime:'09:00',workEndTime:'17:00'},owner,t.id,/TECHNICIAN_BOOKING_CONFLICT/);
  assert.equal((await run('get')).version,leave.version);
  const empty=await run('vacation.remove',{expectedVersion:leave.version,vacationId:leave.vacations[0].id});
  assert.deepEqual(empty.vacations,[]);
 }finally{await h.db.close();}
});
