const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const migrations=path.resolve(__dirname,'../../supabase/migrations');
const executeMigration=(db,name)=>db.exec(fs.readFileSync(path.join(migrations,name),'utf8'));
const user=(n)=>'U'+n.repeat(32);
const tokenTime=()=>new Date(Date.now()+1000).toISOString(); // strictly past the route-change revocation marker, permitted 60s skew
const owner=user('2'), stranger=user('6');
const sqlPath='20261204161000_technician_line_portal.sql';
test('TECH-AVAIL delegation schedules an unlinked roster record and retains concurrent and booking guards',async()=>{
 const h=await fixture();
 try{
  const t=await h.approve(owner,'admin-availability');
  const second=await h.approve(user('3'),'availability-other');
  await h.db.exec(`alter table ${t.runtime_schema}.booking_technicians
    add column gender text not null default 'unspecified',add column allowed_service_ids uuid[];
    alter table ${second.runtime_schema}.booking_technicians add column allowed_service_ids uuid[]`);
  for(const file of [sqlPath,'20261204163000_technician_leave_calendar.sql','20261204204000_booking_roster_matching_primitives.sql',
    '20261204193000_admin_technician_leave_calendar.sql','20261204200000_technician_roster_lifecycle.sql',
    '20261204201000_merchant_technician_feature_grant.sql','20261205091000_admin_technician_availability.sql','20261205104000_admin_technician_leave_calendar.sql','20261205145000_technician_admin_leave_lock.sql','20261205152800_member_show_manual_technicians.sql'])
   await executeMigration(h.db,file);
  // This older fixture stops before the early-booking functions. Use the
  // deployed schedule-column definition before applying the new trigger.
  const early=fs.readFileSync(path.join(migrations,'20261205155000_technician_early_booking.sql'),'utf8');
  await h.db.exec(early.slice(early.indexOf('alter table'),early.indexOf('create function')));
  await executeMigration(h.db,'20261205163200_technician_availability_revision.sql');
  const {id:tech}=(await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name) values('手動新增') returning id`)).rows[0];
  const run=async(p_action,p_body={},p_actor=owner,p_tenant_id=t.id,expected,p_technician_id=tech)=>{
   const r=await h.rpc('platform_admin_technician_availability',{
    p_actor,p_tenant_id,p_issued_at:tokenTime(),p_technician_id,p_action,p_body});
   if(expected){assert.match(r.error?.message||'missing error',expected);return;}
   if(r.error)throw r.error;
   return r.data;
  };
  const fixtureDate=async(n)=>(await h.db.query("select (timezone('Asia/Taipei',now())::date+$1::int)::text as iso_day",[n])).rows[0].iso_day;
  await h.db.query(`insert into ${t.runtime_schema}.booking_service_types(name) values('測試')`);
  const {id:service}=(await h.db.query(`insert into ${t.runtime_schema}.booking_services(title,created_by,service_type)
    values('時段測試',$1,'測試') returning id`,[owner])).rows[0];
  const {leave_day:day,later}=(await h.db.query("select (timezone('Asia/Taipei',now())::date+4)::text as leave_day,(timezone('Asia/Taipei',now())::date+5)::text later")).rows[0];
  const query=(name,args)=>h.rpc(name,args).then(r=>{if(r.error)throw r.error;return r.data;});
  const p_date={p_tenant_id:t.id,p_start_date:day,p_end_date:later};
  const names=async()=> (await query('platform_member_booking_date_technicians',p_date)).available;
  await h.db.exec(`alter table ${t.runtime_schema}.booking_settings add column technician_hours_enabled bool not null default false;
    update ${t.runtime_schema}.booking_settings set require_primary_technician=false,work_start_time='09:00',work_end_time='22:00',slot_interval_minutes=30`);
  assert.deepEqual(await names(),{[day]:['手動新增'],[later]:['手動新增']},'legacy shop hours apply even without a LINE account or personal schedule');
  await h.db.exec(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=true`);
  assert.deepEqual(await names(),{},'a roster-hours shop should not advertise an unscheduled technician');
  const defs=await run('get');
  assert.match(defs.version,/^[a-f0-9]{64}$/);
  assert.deepEqual(defs.vacations,[]);
  await run('get',{},stranger,t.id,/BUSINESS_FORBIDDEN/);
  await run('get',{},user('3'),second.id,/TECHNICIAN_NOT_FOUND/);
  const work={workStartTime:'18:00',workEndTime:'02:00',expectedVersion:defs.version};
  const emitted=async tenant=>(await h.db.query(`select scope,event_type from ${tenant.runtime_schema}.realtime_events
    where event_type='booking.technician.availability.changed' order by id`)).rows;
  assert.deepEqual(await emitted(t),[]);
  let saved=await run('schedule.save',work);
  const scopedEvent=['admin','member'];
  assert.deepEqual((await emitted(t)).map(e=>e.scope).sort(),scopedEvent,'committed schedule creates the member and admin revision');
  assert.deepEqual(await emitted(second),[],'a different business receives no schedule notification');
  await run('schedule.save',{...work,expectedVersion:saved.version});
  assert.equal((await emitted(t)).length,2,'identical saved hours do not create another revision');

  assert.deepEqual(saved.schedule,{workStartTime:'18:00',workEndTime:'02:00'});
  await run('schedule.save',work,owner,t.id,/PLATFORM_CONFLICT/);
  assert.deepEqual(await names(),{[day]:['手動新增'],[later]:['手動新增']},'saved schedules are public without a LINE account');
  const {id:oddTech}=(await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name) values('非五分鐘格線') returning id`)).rows[0];
  const oddBase=await run('get',{},owner,t.id,undefined,oddTech);
  const oddSaved=await run('schedule.save',{workStartTime:'09:07',workEndTime:'18:00',expectedVersion:oddBase.version},
    owner,t.id,undefined,oddTech);
  assert.equal(oddSaved.schedule.workStartTime,'09:07','previously valid schedule writes are not rewritten or blocked by the projection');
  assert.deepEqual(await names(),{[day]:['手動新增'],[later]:['手動新增']},'nonintersecting 09:07 shift cannot use the common grid');
  saved=await run('schedule.save',{...work,workStartTime:'09:00',workEndTime:'18:00',expectedVersion:saved.version});
  const withSharedTick=await names();
  for(const visible of Object.values(withSharedTick))assert.deepEqual(new Set(visible),new Set(['手動新增','非五分鐘格線']),
   'overlapping 09:07 staff may use the 09:00 staff’s common 10:00 tick');
  await h.db.query("update platform_private.technician_schedules set work_end_time='09:08' where tenant_id=$1 and technician_id=$2",[t.id,oddTech]);
  assert.deepEqual(await names(),{[day]:['手動新增'],[later]:['手動新增']},'a small overlap without an actual grid tick is not enough');
  await h.db.query("update platform_private.technician_schedules set work_end_time='18:00' where tenant_id=$1 and technician_id=$2",[t.id,oddTech]);
  const beforeLeave=(await emitted(t)).length;
  const providerLeave=await run('vacation.add',{expectedVersion:saved.version,startDate:day,endDate:day});
  assert.equal((await emitted(t)).length,beforeLeave+2,'saved leave emits one revision per audience');
  assert.deepEqual(await emitted(second),[]);

  assert.deepEqual((await names())[day],['非五分鐘格線'],'with no primary, an off-duty coworker still anchors the common grid');
  assert.deepEqual(new Set((await names())[later]),new Set(['手動新增','非五分鐘格線']));
  saved=await run('vacation.remove',{expectedVersion:providerLeave.version,vacationId:providerLeave.vacations[0].id});
  const workerBase=await run('get',{},owner,t.id,undefined,oddTech);
  const workerLeave=await run('vacation.add',{expectedVersion:workerBase.version,startDate:day,endDate:day},owner,t.id,undefined,oddTech);
  assert.deepEqual((await names())[day],['手動新增'],'a technician on leave cannot borrow a coworker grid tick');
  await run('vacation.remove',{expectedVersion:workerLeave.version,vacationId:workerLeave.vacations[0].id},owner,t.id,undefined,oddTech);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids='{}' where id=$1`,[tech]);
  assert.deepEqual(await names(),{[day]:['非五分鐘格線'],[later]:['非五分鐘格線']},'a non-serving technician may anchor ticks but is not listed');
  await h.db.query(`update ${t.runtime_schema}.booking_settings set primary_technician_id=$1 where id=1`,[tech]);
  assert.deepEqual(await names(),{[day]:['非五分鐘格線'],[later]:['非五分鐘格線']},'optional designated primary may anchor bookings served by another technician');
  const primaryLeave=await run('vacation.add',{expectedVersion:saved.version,startDate:day,endDate:day});
  assert.deepEqual(await names(),{[later]:['非五分鐘格線']},'the designated primary cannot anchor a day when on leave');
  saved=await run('vacation.remove',{expectedVersion:primaryLeave.version,vacationId:primaryLeave.vacations[0].id});
  await h.db.exec(`update ${t.runtime_schema}.booking_settings set primary_technician_id=null`);
  await h.db.query("update platform_private.technician_schedules set work_start_time='22:15',work_end_time='02:00' where tenant_id=$1 and technician_id=$2",[t.id,tech]);
  await h.db.query("update platform_private.technician_schedules set work_start_time='00:07',work_end_time='00:20' where tenant_id=$1 and technician_id=$2",[t.id,oddTech]);
  assert.deepEqual(await names(),{[day]:['非五分鐘格線'],[later]:['非五分鐘格線']},
   '22:15 + 30-minute common grid reaches 00:15 on the next civil day; the non-serving anchor is not listed');
  await h.db.query("update platform_private.technician_schedules set work_start_time='09:07',work_end_time='18:00' where tenant_id=$1 and technician_id=$2",[t.id,oddTech]);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids=null where id=$1`,[tech]);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=false where id=$1`,[tech]);
  assert.deepEqual(await names(),{},'only a 09:07 shift must not produce a bookable name');
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=false where id=$1`,[oddTech]);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=true where id=$1`,[tech]);
  saved=await run('schedule.save',{...work,expectedVersion:(await run('get')).version});
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids='{}' where id=$1`,[tech]);
  assert.deepEqual(await names(),{},'technicians without a bookable service are not advertised');
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids=ARRAY[$2::uuid],is_active=false where id=$1`,[tech,service]);
  assert.deepEqual(await names(),{},'disabled technicians are not advertised');
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=true where id=$1`,[tech]);
  assert.deepEqual((await query('platform_member_booking_date_technicians',{...p_date,p_tenant_id:second.id})).available,{});
  const leave=await run('vacation.add',{expectedVersion:saved.version,startDate:day,endDate:day,reason:'not trusted'});
  assert.equal(leave.vacations[0].startDate,day);
  assert.equal(leave.vacations[0].source,'admin');
  assert.equal(Object.hasOwn(leave.vacations[0],'reason'),false);
  assert.equal((await query('platform_admin_booking_technician_leave_calendar',p_date))[0].technicianId,tech);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set primary_technician_id=$1 where id=1`,[tech]);
  assert.equal((await query('platform_admin_booking_primary_technician_leave_calendar',p_date))[0].technicianId,tech);
  await h.db.exec(`update ${t.runtime_schema}.booking_settings set require_primary_technician=false,work_start_time='09:00',work_end_time='22:00'`);
  const available=(await query('platform_member_booking_date_technicians',p_date)).available;
  assert.equal(available[day],undefined);
  assert.deepEqual(available[later],['手動新增']);
  assert.equal((await h.db.query('select count(*)::int n from platform_private.technician_applications where tenant_id=$1',[t.id])).rows[0].n,0);
  // Real overlapping occupancy: no need for LINE linkage to keep the DB guard.
  await h.db.exec(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=false`);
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
  const freeEarly=await fixtureDate(1),next=await fixtureDate(2),otherDay=await fixtureDate(7);
  const beforeBatch=(await emitted(t)).length;
  await run('vacation.save',{expectedVersion:empty.version,dates:[freeEarly,later]},owner,t.id,/TECHNICIAN_BOOKING_CONFLICT/);
  assert.equal((await emitted(t)).length,beforeBatch,'a rolled-back batch leaves no visible revision');
  assert.deepEqual((await run('get')).vacations,[],'a later conflict rolls the earlier selected range back');
  await run('vacation.save',{expectedVersion:empty.version,dates:[next,next]},owner,t.id,/PLATFORM_INVALID_INPUT/);
  await run('vacation.save',{expectedVersion:empty.version,dates:[freeEarly]},stranger,t.id,/BUSINESS_FORBIDDEN/);
  const monthSelection=await run('vacation.save',{expectedVersion:empty.version,dates:[otherDay,next,freeEarly],reason:'do not persist'});
  assert.deepEqual(monthSelection.vacations.map(({startDate,endDate})=>[startDate,endDate]),[[freeEarly,next],[otherDay,otherDay]]);
  assert.equal(monthSelection.vacations.some(row=>'reason' in row),false);
  assert.ok(monthSelection.vacations.every(row=>row.source==='admin'&&!row.canRemove));
  assert.equal((await emitted(t)).length,beforeBatch+2,'distinct leave ranges emit only one revision per audience');
  assert.deepEqual(await emitted(second),[]);
  await run('vacation.save',{expectedVersion:empty.version,dates:[otherDay]},owner,t.id,/PLATFORM_CONFLICT/);

  // Bring this isolated fixture's public date projection to the deployed
  // member-scoped contract. The legacy closure variants are tested separately.
  const installerSource=fs.readFileSync(path.join(migrations,'20261204204600_booking_roster_internal_base_writers.sql'),'utf8');
  await h.db.exec(installerSource.slice(0,installerSource.indexOf('create function platform_private.install_booking_roster_internal_base_writers')));
  await executeMigration(h.db,'20261205164400_member_suspended_technician_roster.sql');
  const memberDates=fs.readFileSync(path.join(migrations,'20261205164410_member_suspended_technician_dates.sql'),'utf8');
  const currentProjection=memberDates.indexOf(" d:=pg_get_functiondef('public.platform_member_booking_date_technicians");
  await h.db.exec(memberDates.slice(0,memberDates.indexOf(' -- For the old shop clock'))+memberDates.slice(currentProjection));
  await executeMigration(h.db,'20261205164539_member_booking_date_selectable_staff.sql');
  await executeMigration(h.db,'20261205164541_member_booking_date_working_staff.sql');
  await executeMigration(h.db,'20261223041000_member_booking_working_staff_ids.sql');
  const newTech=async name=>(await h.db.query(`insert into ${t.runtime_schema}.booking_technicians(name) values($1) returning id`,[name])).rows[0].id;
  const manual=await newTech('手動新增可約'),unscheduled=await newTech('還沒設班表'),away=await newTech('同日休假');
  const late=await fixtureDate(14),following=await fixtureDate(15);
  const publicRoster=async()=>query('platform_member_booking_date_technicians',{p_tenant_id:t.id,p_start_date:late,p_end_date:following});
  const manualBefore=await run('get',{},owner,t.id,undefined,manual);
  const awayBefore=await run('get',{},owner,t.id,undefined,away);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set is_active=false where id=$1`,[oddTech]);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=true,require_primary_technician=false,primary_technician_id=$1`,[tech]);
  assert.ok(!(await publicRoster()).selectable[late].includes(manual),'without real hours do not offer phantom slots');
  await run('schedule.save',{...work,expectedVersion:manualBefore.version},owner,t.id,undefined,manual);
  const awaySaved=await run('schedule.save',{...work,expectedVersion:awayBefore.version},owner,t.id,undefined,away);
  await run('vacation.add',{expectedVersion:awaySaved.version,startDate:late,endDate:late},owner,t.id,undefined,away);
  const optional=await publicRoster();
  assert.ok(optional.selectable[late].includes(manual));
  assert.ok(optional.available[late].includes('手動新增可約'));
  assert.ok(!optional.selectable[late].includes(away));
  assert.ok(!optional.selectable[late].includes(unscheduled));
  assert.ok(optional.selectable[following].includes(away));
  const linked=await newTech('已綁定同樣顯示'), offGrid=await newTech('有班但不在預約格');
  const availableShift=await run('get',{},owner,t.id,undefined,linked);
  const offGridShift=await run('get',{},owner,t.id,undefined,offGrid);
  await run('schedule.save',{...work,expectedVersion:availableShift.version},owner,t.id,undefined,linked);
  await run('schedule.save',{workStartTime:'09:07',workEndTime:'18:00',expectedVersion:offGridShift.version},owner,t.id,undefined,offGrid);
  await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision,technician_id,status)
    values($1,'2010888877',$2,'合成 LINE 名稱','2010888878',1,$3,'approved')`,[t.id,user('8'),linked]);
  await h.db.query(`update ${t.runtime_schema}.booking_technicians set allowed_service_ids='{}' where id=$1`,[offGrid]);
  const working=await publicRoster();
  assert.ok(working.working?.[late]?.includes('手動新增可約'),'date card must list the unlinked working technician');
  assert.ok(working.working[late].includes('已綁定同樣顯示'),'use the manager roster name, not LINE display');
  assert.ok(working.workingIds[late].includes(offGrid),'working IDs include informational staff independently of slot eligibility');
  assert.ok(working.workingIds[late].includes(manual));
  assert.ok(!working.workingIds[late].includes(away));
  assert.ok(working.workingIds[following].includes(away));
  assert.ok(working.working[late].includes('有班但不在預約格'),'on-duty dates do not depend on a service or a per-shop slot grid');
  assert.ok(!working.selectable[late].includes(offGrid),'a display-only name must not change slot eligibility');
  assert.ok(!working.working[late].includes('同日休假'));
  assert.ok(!working.working[late].includes('還沒設班表'));
  assert.ok(working.working[following].includes('同日休假'));
  await h.db.query(`update platform_private.technician_applications set status='suspended',reapply_allowed=false where tenant_id=$1 and technician_id=$2`,[t.id,linked]);
  assert.ok(!(await publicRoster()).working[late].includes('已綁定同樣顯示'),'individual suspension remains authoritative');
  await h.db.query(`update platform_private.technician_applications set status='approved' where tenant_id=$1 and technician_id=$2`,[t.id,linked]);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=false`);
  assert.ok((await publicRoster()).working[late].includes('手動新增可約'),'legacy shop clock does not require LINE either');
  assert.ok((await publicRoster()).working[late].includes('還沒設班表'),'legacy store hours still apply when there is no individual schedule');
  await h.db.query(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=true`);


  await h.db.query(`update ${t.runtime_schema}.booking_settings set require_primary_technician=true`);
  const required=await publicRoster();
  assert.deepEqual(required.available,{},'required-primary mode retains old public badges');
  assert.deepEqual(required.workingIds,{},'required-primary mode does not advertise optional staff IDs');
  assert.deepEqual(required.working,{},'required-primary mode never advertises optional roster day badges');
  assert.ok(required.selectable[late].includes(tech),'required primary on duty is selectable');
  assert.ok(required.selectable[late].includes(manual),'scheduled manually added companion needs no LINE binding');
  assert.ok(!required.selectable[late].includes(away),'companions on leave are absent with primary required');
  assert.ok(required.selectable[following].includes(away));
  const primaryBeforeLeave=await run('get');
  await run('vacation.add',{expectedVersion:primaryBeforeLeave.version,startDate:late,endDate:late});
  assert.equal((await publicRoster()).selectable[late],undefined,'primary leave cannot be bypassed by the manual companion');

  // Individual optional designation must use only the verified member's allowed roster.
  await h.db.exec(`alter table ${t.runtime_schema}.members add column if not exists booking_allowed_technician_ids uuid[];
   alter table ${t.runtime_schema}.members add column if not exists booking_require_primary_technician boolean;
   alter table ${second.runtime_schema}.members add column if not exists booking_allowed_technician_ids uuid[];
   alter table ${second.runtime_schema}.members add column if not exists booking_require_primary_technician boolean`);
  await h.db.exec(early.slice(early.indexOf('create function platform_private.technician_early_open'),early.indexOf('create function platform_private.technician_shift_contains(')));
  await executeMigration(h.db,'20261224006100_member_optional_date_projection.sql');
  const optionalMember=(await h.db.query(`insert into ${t.runtime_schema}.members(line_user_id,member_code,status,membership_status,is_test_account,booking_allowed_technician_ids,booking_require_primary_technician)
    values($1,'MEMBER-OPTIONAL-CALENDAR','active','active',true,array[$2::uuid],false) returning id`,['U'+crypto.randomUUID().replaceAll('-',''),manual])).rows[0].id;
  const requiredMember=(await h.db.query(`insert into ${t.runtime_schema}.members(line_user_id,member_code,status,membership_status,is_test_account,booking_allowed_technician_ids,booking_require_primary_technician)
    values($1,'MEMBER-REQUIRED-CALENDAR','active','active',true,array[$2::uuid,$3::uuid],true) returning id`,['U'+crypto.randomUUID().replaceAll('-',''),tech,manual])).rows[0].id;
  const optionalDates=async(m=optionalMember,tenant=t.id)=>(await h.db.query(`select public.platform_member_optional_booking_date_technicians($1,$2,$3,$4) as data`,[tenant,m,late,following])).rows[0].data;
  const memberDatesOptional=await optionalDates();
  assert.deepEqual(memberDatesOptional.selectable[late],[manual]);
  assert.deepEqual(memberDatesOptional.available[late],['手動新增可約']);
  assert.deepEqual(memberDatesOptional.workingIds[late],[manual]);
  assert.deepEqual(memberDatesOptional.working[late],['手動新增可約']);
  assert.equal((await publicRoster()).selectable[late],undefined,'global required rule unchanged for other members');
  await assert.rejects(optionalDates(requiredMember),/MEMBER_PRIMARY_POLICY_CHANGED/);
  await assert.rejects(optionalDates(optionalMember,second.id),/MEMBER_PRIMARY_POLICY_CHANGED/);
  await h.db.query(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=false`);
  assert.deepEqual((await optionalDates()).selectable[late],[manual],'legacy hours preserve authorized staff only');
  await h.db.query(`update ${t.runtime_schema}.booking_settings set technician_hours_enabled=true`);


  // New manager setup is part of the profile transaction, not a follow-up
  // client request. A rejected leave must also roll back written work hours.
  await executeMigration(h.db,'20261205164547_admin_technician_initial_availability.sql');
  const createBody={
   requestId:'a0a00000-0000-4000-8000-000000000001',name:'一次設定測試',gender:'male',sortOrder:99,isActive:true,serviceIds:[service],requireSetup:true,
   availability:{workStartTime:'18:00',workEndTime:'02:00',vacationDates:['2026-02-30']},
  };
  const create=p_body=>h.rpc('platform_technician_admin',{p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action:'roster.create',p_body});
  const profiles=()=>h.db.query(`select id from ${t.runtime_schema}.booking_technicians where name=$1`,[createBody.name]);
  const revBefore=(await emitted(t)).length;
  assert.match((await create(createBody)).error?.message||'created without a valid leave date',/PLATFORM_INVALID_INPUT/);
  assert.equal((await profiles()).rows.length,0,'failed setup must not write an incomplete profile');
  assert.equal((await emitted(t)).length,revBefore,'failed setup must not publish stale availability');
  const incomplete=(await h.db.query(`select to_jsonb(updated_at)#>>'{}' as version from ${t.runtime_schema}.booking_technicians where id=$1`,[unscheduled])).rows[0];
  const editBody={...createBody,availability:undefined,requireSetup:true,requestId:'a0a00000-0000-4000-8000-000000000002',
    technicianId:unscheduled,expectedUpdatedAt:incomplete.version};
  const update=p_body=>h.rpc('platform_technician_admin',{p_actor:owner,p_tenant_id:t.id,p_issued_at:tokenTime(),p_action:'roster.update',p_body});
  assert.match((await update(editBody)).error?.message||'updated incomplete profile',/TECHNICIAN_SETUP_REQUIRED/);
  assert.equal((await profiles()).rows.length,0,'editing an incomplete profile must not save partial changes');
  const noLeave={...createBody,availability:{...createBody.availability,vacationDates:[]}};
  const first=await create(noLeave);
  if(first.error)throw first.error;
  assert.equal((await profiles()).rows.length,1);
  const setup=await run('get',{},owner,t.id,undefined,first.data.technician.technicianId);
  assert.deepEqual(setup.schedule,{workStartTime:'18:00',workEndTime:'02:00'});
  assert.deepEqual(setup.vacations,[]);
  assert.deepEqual((await create(noLeave)).data,first.data,'a retry does not repeat setup');
  assert.deepEqual(setup.profileSetup,{hoursConfigured:true,leaveConfigured:true});
  const id=first.data.technician.technicianId;
  const savedVersion=first.data.technician.updatedAt;
  const edit={...editBody,technicianId:id,expectedUpdatedAt:savedVersion,name:'一次設定後改名'};
  assert.match((await update({...edit,availability:{...noLeave.availability,expectedVersion:'0'.repeat(64)}})).error.message,/PLATFORM_CONFLICT/);
  assert.equal((await profiles()).rows.length,1,'a stale availability version rolls back the profile edit');
  const success=await update(edit);
  if(success.error)throw success.error;
  assert.equal(success.data.technician.name,edit.name);
  const afterEdit=await run('get',{},owner,t.id,undefined,id);
  assert.deepEqual(afterEdit.schedule,setup.schedule,'editing the profile does not rewrite its schedule');
  const stagedExisting=await run('vacation.add',{expectedVersion:afterEdit.version,startDate:late,endDate:late},owner,t.id,undefined,id);
  const priorVersion=stagedExisting.version;
  const combined={
   ...edit,requestId:'a0a00000-0000-4000-8000-000000000003',
   name:'一次更新資料班表與休假',expectedUpdatedAt:success.data.technician.updatedAt,
   availability:{workStartTime:'19:00',workEndTime:'03:00',vacationDates:[following],removeVacationDates:[late],expectedVersion:priorVersion},
  };
  const stale=await update({...combined,availability:{...combined.availability,expectedVersion:'0'.repeat(64)}});
  assert.match(stale.error?.message||'',/PLATFORM_CONFLICT/);
  assert.deepEqual(await run('get',{},owner,t.id,undefined,id),stagedExisting,'failed save leaves schedule and vacation intact');
  const savedTogether=await update(combined);
  if(savedTogether.error) throw savedTogether.error;
  assert.equal(savedTogether.data.technician.name,combined.name);
  assert.deepEqual((await update(combined)).data,savedTogether.data,'replay does not repeat side effects');
  const reopened=await run('get',{},owner,t.id,undefined,id);
  assert.deepEqual(reopened.schedule,{workStartTime:'19:00',workEndTime:'03:00'});
  assert.ok(reopened.vacations.some(v=>v.startDate===following));
  assert.ok(!reopened.vacations.some(v=>v.startDate===late));
  const pairing=await newTech('更換 LINE 並補齊班表');
  await h.db.query(`insert into platform_private.technician_routes(tenant_id,messaging_channel_id,envelope,bot_user_id,config)
   values($1,'2010888878','{}','U'||repeat('3',32),'{"enabled":true,"loginChannelId":"2010888877","messagingChannelId":"2010888878","identityRevision":1}')`,[t.id]);
  const approved=async (who,technician)=>(await h.db.query(`insert into platform_private.technician_applications
   (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision,technician_id,status)
   values($1,'2010888877',$2,'合成換綁','2010888878',1,$3,'approved') returning id`,[t.id,who,technician])).rows[0].id;
  const oldApp=await approved(user('9'),pairing),newApp=await approved(user('b'),null);
  const oldRoster=(await h.db.query(`select updated_at::text as at from ${t.runtime_schema}.booking_technicians where id=$1`,[pairing])).rows[0];
  const beforePair=await run('schedule.save',{
   ...work,expectedVersion:(await run('get',{},owner,t.id,undefined,pairing)).version,
  },owner,t.id,undefined,pairing);
  assert.deepEqual(beforePair.profileSetup,{hoursConfigured:true,leaveConfigured:false});
  const reassign={...combined,technicianId:pairing,applicantId:newApp,expectedUpdatedAt:oldRoster.at,
   requestId:crypto.randomUUID(),name:'換綁且完成設定',
   availability:{workStartTime:'15:00',workEndTime:'23:00',vacationDates:[following],expectedVersion:beforePair.version}};
  const stalePair=await update({...reassign,availability:{...reassign.availability,expectedVersion:'0'.repeat(64)}});
  assert.match(stalePair.error?.message||'',/PLATFORM_CONFLICT/);
  assert.deepEqual(await run('get',{},owner,t.id,undefined,pairing),beforePair);
  const pairResult=await update(reassign);
  if(pairResult.error)throw pairResult.error;
  assert.deepEqual((await update(reassign)).data,pairResult.data);
  const activeAfterPair=await run('get',{},owner,t.id,undefined,pairing);
  assert.deepEqual(activeAfterPair.schedule,{workStartTime:'15:00',workEndTime:'23:00'});
  assert.deepEqual(activeAfterPair.vacations.map(v=>v.startDate),[following]);
  assert.deepEqual(activeAfterPair.profileSetup,{hoursConfigured:true,leaveConfigured:true});
  const bindings=await h.db.query('select id,technician_id from platform_private.technician_applications where id in ($1,$2)',[oldApp,newApp]);
  assert.deepEqual(new Map(bindings.rows.map(r=>[r.id,r.technician_id])),new Map([[oldApp,null],[newApp,pairing]]));
  assert.equal((await h.db.query('select count(*)::int n from platform_private.technician_schedules where technician_id=$1 and archived_at is not null',[pairing])).rows[0].n,1);
  const localAudit=await h.db.query(`select action from ${t.runtime_schema}.booking_audit_events where target_id=$1 order by created_at`,[id]);
  assert.deepEqual(localAudit.rows.map(row=>row.action),['BOOKING_TECHNICIAN_CREATED','BOOKING_TECHNICIAN_UPDATED','BOOKING_TECHNICIAN_UPDATED']);
  const migrationsNow=fs.readdirSync(migrations);
  const datedRead=migrationsNow.find(f=>f.endsWith('_booking_month_technician_leave_ready.sql'));
  await h.db.exec(fs.readFileSync(path.join(migrations,datedRead),'utf8').split('-- The existing, service-only calendar')[0]);
  const datedWrite=migrationsNow.find(f=>f.endsWith('_admin_confirm_no_leave_month.sql'));
  if(datedWrite)await h.db.exec(fs.readFileSync(path.join(migrations,datedWrite),'utf8').split('-- The native root route')[0]);
  const month=(await h.db.query("select to_char(date_trunc('month',now() at time zone 'Asia/Taipei')+interval '3 month','YYYY-MM') v")).rows[0].v;
  const monthDay=month+'-01';
  const initial=await run('get',{},owner,t.id,undefined,id);
  assert.deepEqual(initial.noLeaveMonths,[],'past initial setup is not a monthly confirmation');
  const request={month,confirmed:true,expectedVersion:initial.version};
  await run('vacation.month-confirm',request,stranger,t.id,/BUSINESS_FORBIDDEN/,id);
  await run('vacation.month-confirm',request,user('3'),second.id,/TECHNICIAN_NOT_FOUND/,id);
  const result=await run('vacation.month-confirm',request,owner,t.id,undefined,id);
  assert.deepEqual(result.noLeaveMonths,[month]);
  assert.deepEqual(result.vacations,initial.vacations,'confirmation does not insert a vacation or change dates');
  await run('vacation.month-confirm',{...request,confirmed:false},owner,t.id,/PLATFORM_CONFLICT/,id);
  const reset=await run('vacation.month-confirm',{...request,confirmed:false,expectedVersion:result.version},owner,t.id,undefined,id);
  assert.deepEqual(reset.noLeaveMonths,[]);
  const confirmed=await run('vacation.month-confirm',{...request,expectedVersion:reset.version},owner,t.id,undefined,id);
  const realLeave=await run('vacation.add',{expectedVersion:confirmed.version,startDate:monthDay,endDate:monthDay},owner,t.id,undefined,id);
  assert.deepEqual(realLeave.noLeaveMonths,[],'a real vacation consumes the no-leave declaration');
  await run('vacation.month-confirm',{...request,expectedVersion:realLeave.version},owner,t.id,/TECHNICIAN_VACATION_OVERLAP/,id);


 }finally{await h.db.close();}
});

test('primary technician selection immediately derives the booking rule for existing and new merchants',async()=>{
 const h=await fixture();
 try {
  const chosen=await h.approve(owner,'primary-selector-existing');
  const unassigned=await h.approve(user('3'),'primary-selector-unassigned');
  const {id}=(await h.db.query(`insert into ${chosen.runtime_schema}.booking_technicians(name) values('既有選擇') returning id`)).rows[0];
  const read=async t=>(await h.db.query(`select primary_technician_id as tech,require_primary_technician as required
    from ${t.runtime_schema}.booking_settings where id=1`)).rows[0];
  await h.db.query(`update ${chosen.runtime_schema}.booking_settings set primary_technician_id=$1,require_primary_technician=false where id=1`,[id]);
  await h.db.exec(`update ${unassigned.runtime_schema}.booking_settings set primary_technician_id=null,require_primary_technician=false;
    update ${unassigned.runtime_schema}.booking_settings set require_primary_technician=true`);
  assert.deepEqual(await read(chosen),{tech:id,required:false});
  assert.deepEqual(await read(unassigned),{tech:null,required:true});
  const migration='20261205164550_booking_primary_selection_policy.sql';
  await executeMigration(h.db,migration);
  assert.deepEqual(await read(chosen),{tech:id,required:true},'no merchant re-save required');
  assert.deepEqual(await read(unassigned),{tech:null,required:false},'no primary means no requirement');
  const otherTech=(await h.db.query(`insert into ${chosen.runtime_schema}.booking_technicians(name) values('非主要技師') returning id`)).rows[0].id;
  const validate=(...participants)=>h.db.query(`select ${chosen.runtime_schema}.validate_group_booking_technicians($1::jsonb) as tech`,
   [JSON.stringify(participants.map(technicianId=>({technicianId})))]);
  await assert.rejects(validate(otherTech),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED/,'server disallows a new booking without the selected person');
  assert.equal((await validate(otherTech,id)).rows[0].tech,id,'the second guest can choose the primary');
  assert.equal((await validate(null,id)).rows[0].tech,id,'the first can be unassigned only when another explicitly selects the primary');
  await h.db.exec(`update ${chosen.runtime_schema}.booking_settings set require_primary_technician=false`);
  assert.deepEqual(await read(chosen),{tech:id,required:true},'older writes cannot override the selected technician');
  await h.db.exec(`update ${chosen.runtime_schema}.booking_settings set primary_technician_id=null,require_primary_technician=true`);
  assert.deepEqual(await read(chosen),{tech:null,required:false},'old protection must not silently restore a cleared technician');
  assert.equal((await validate(otherTech)).rows[0].tech,otherTech,'clearing selection restores optional booking');
  const newer=await h.approve(user('4'),'primary-selector-new');
  const {id:newerId}=(await h.db.query(`insert into ${newer.runtime_schema}.booking_technicians(name) values('新商家選擇') returning id`)).rows[0];
  await h.db.query(`update ${newer.runtime_schema}.booking_settings set primary_technician_id=$1,require_primary_technician=false`,[newerId]);
  assert.deepEqual(await read(newer),{tech:newerId,required:true});
  assert.deepEqual(await read(unassigned),{tech:null,required:false},'no cross-merchant configuration');
 }finally{await h.db.close();}
});
