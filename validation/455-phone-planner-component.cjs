const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/',name),'utf8');

test('merchant roster clock migrates from a common primary boundary to per-day optional-primary ranges',async()=>{
 const {db,rolesCreated}=await require('./postgres/database.cjs')();
 try{
  const tid='10000000-0000-4000-8000-000000000011',empty='10000000-0000-4000-8000-000000000012';
  const disabled='10000000-0000-4000-8000-000000000013',disabledSchema='business_'+disabled.replaceAll('-','');
  const owner='U'+'1'.repeat(32),s='business_'+tid.replaceAll('-',''),emptySchema='business_'+empty.replaceAll('-','');
  const a='10000000-0000-4000-8000-000000000021',b='10000000-0000-4000-8000-000000000022';
  const service='10000000-0000-4000-8000-000000000033';
  const shifts=migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0];
  await db.exec(`
   create schema platform_private; create schema ${s};create schema ${emptySchema};create schema ${disabledSchema};${rolesCreated?'':'create role anon;create role authenticated;create role service_role;'}
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz,owner_line_user_id text);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create function public.platform_provision_business(p_tenant_id uuid) returns void language sql as $$select null::void$$;
   insert into platform_private.admin_qualifications values('${owner}','approved');
   insert into platform_private.tenants values('${tid}','${s}','active','{"booking":true}',null,'${owner}'),
    ('${empty}','${emptySchema}','active','{"booking":true}',null,'${owner}'),
    ('${disabled}','${disabledSchema}','active','{"booking":true,"technician":false}',null,'${owner}');
  `);
  for(const schema of [s,emptySchema,disabledSchema])await db.exec(`
   create table ${schema}.booking_settings(id int, work_start_time time, work_end_time time, slot_interval_minutes int,
     require_primary_technician bool,primary_technician_id uuid,max_party_size int,technician_hours_enabled bool);
   create table ${schema}.booking_services(id uuid,duration_minutes int,is_active bool,deleted_at timestamptz,female_requires_female_technician bool);
   create table ${schema}.booking_technicians(id uuid,gender text,allowed_service_ids uuid[],is_active bool);
   create table ${schema}.bookings(id uuid,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,request_id text);
   create table ${schema}.booking_participant_reservations(booking_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);
   insert into ${schema}.booking_settings values(1,'09:00','17:00',30,true,null,4,false);
  `);
  await db.exec(`
    insert into ${s}.booking_services values('${service}',30,true,null,false),
     ('00000000-0000-4000-8000-000000000010',10,true,null,false);
    insert into ${s}.booking_technicians values('${a}','female',null,true),('${b}','male',null,true);
    insert into platform_private.technician_schedules values('${tid}','${a}','01:00','03:00',null),('${tid}','${b}','03:00','05:00',null);
  `);
  await db.exec(shifts);
  await db.query(`update ${disabledSchema}.booking_settings set require_primary_technician=false`);
  for(const name of ['20261204193000_admin_technician_leave_calendar.sql','20261204204000_booking_roster_matching_primitives.sql',
    '20261204204100_booking_roster_candidate_plan.sql','20261204204200_booking_roster_civil_date_cards.sql',
    '20261205113000_booking_all_technicians_leave_dates.sql','20261205150000_booking_hours_from_rosters.sql',
    '20261205152800_member_show_manual_technicians.sql'])await db.exec(migration(name));
  const one=async(q,p=[])=>(await db.query(q,p)).rows[0];
  const summary=async(tenant=tid)=>(await one('select public.platform_booking_roster_hours_summary($1) v',[tenant])).v;
  const dates=async(tenant=tid)=>(await one("select public.platform_member_booking_technician_closed_dates($1,'2099-04-01','2099-04-02') v",[tenant])).v;
  const plan=async(start,tech=b)=>(await one('select platform_private.booking_roster_candidate_plan($1,$2,$3,null,0) v',[tid,
   '2099-04-01T'+start,[{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]}]])).v;
  assert.deepEqual(await one(`select work_start_time,work_end_time,technician_hours_enabled,require_primary_technician from ${s}.booking_settings`),
   {work_start_time:'09:00:00',work_end_time:'17:00:00',technician_hours_enabled:true,require_primary_technician:false});
  assert.deepEqual(await summary(),{source:'roster',startTime:'01:00',endTime:'05:00',endsNextDay:false});
  await db.query("update platform_private.technician_schedules set work_start_time='09:07',work_end_time='18:00' where tenant_id=$1 and technician_id=$2",[tid,a]);
  assert.deepEqual(await summary(),{source:'roster',startTime:'03:00',endTime:'05:00',endsNextDay:false},
   'invalid shift must not expand the opening or closing bounds when a valid shift remains');
  assert.deepEqual((await dates()).allDates,[]);
  assert.equal(await plan('09:07',a),null);
  assert.deepEqual(await plan('03:00',b),[b]);
  await db.query("update platform_private.technician_schedules set work_start_time='09:00',work_end_time='11:00' where tenant_id=$1 and technician_id=$2",[tid,b]);
  assert.deepEqual(await plan('10:00',a),[a],'09:07 technician can take a slot on the 09:00 coworker’s grid');
  await db.query(`update ${s}.booking_technicians set allowed_service_ids='{}' where id=$1`,[b]);
  assert.deepEqual(await plan('10:00',a),[a],'a non-serving coworker still anchors the grid');
  assert.deepEqual((await dates()).allDates,[],'the month still has valid candidates when only the off-grid worker can serve');
  assert.deepEqual(await summary(),{source:'roster',startTime:'09:07',endTime:'18:00',endsNextDay:false});
  await db.query(`update ${s}.booking_settings set primary_technician_id=$1`,[b]);
  assert.deepEqual(await summary(),{source:'primary',startTime:'09:00',endTime:'11:00',endsNextDay:false});
  await db.query("insert into platform_private.technician_vacations values($1,$2,'2099-04-01','2099-04-01',null)",[tid,b]);
  assert.equal(await plan('10:00',a),null,'a designated optional primary cannot anchor on their leave day');
  assert.deepEqual((await dates()).primaryDates,['2099-04-01']);
  await db.query(`update ${s}.booking_settings set primary_technician_id=null`);
  assert.deepEqual(await plan('10:00',a),[a],'a non-primary anchors even on leave when the worker is on duty');
  assert.deepEqual((await dates()).allDates,[],'no-primary month dates agree with the shared grid and actual worker');
  await db.query('delete from platform_private.technician_vacations where tenant_id=$1 and technician_id=$2',[tid,b]);
  await db.query(`update ${s}.booking_technicians set allowed_service_ids=null where id=$1`,[b]);
  await db.query("update platform_private.technician_schedules set work_start_time='03:00',work_end_time='05:00' where tenant_id=$1 and technician_id=$2",[tid,b]);
  await db.query(`update ${s}.booking_settings set primary_technician_id=$1`,[a]);
  assert.deepEqual(await summary(),{source:'primary',startTime:null,endTime:null,endsNextDay:false});
  assert.deepEqual((await dates()).primaryDates,['2099-04-01','2099-04-02'],'an invalid chosen primary closes every date');
  await db.query(`update ${s}.booking_settings set primary_technician_id=null`);
  await db.query("update platform_private.technician_schedules set archived_at=now() where tenant_id=$1 and technician_id=$2",[tid,b]);
  assert.deepEqual(await summary(),{source:'roster',startTime:null,endTime:null,endsNextDay:false});
  assert.deepEqual((await dates()).allDates,['2099-04-01','2099-04-02'],'only an invalid shift closes every date');
  assert.equal(await plan('09:10',a),null);
  await db.query("update platform_private.technician_schedules set archived_at=null where tenant_id=$1 and technician_id=$2",[tid,b]);
  await db.query("update platform_private.technician_schedules set work_start_time='01:00',work_end_time='03:00' where tenant_id=$1 and technician_id=$2",[tid,a]);
  assert.deepEqual(await plan('03:00'),[b]);
  assert.deepEqual(await plan('02:30',a),[a],'adjacent shifts cover the shop time after the named service');
  assert.equal(await plan('04:30'),null,'no booking can finish after the last shift');
  assert.equal(await plan('05:00'),null);
  await db.query("update platform_private.technician_schedules set work_start_time='03:30' where tenant_id=$1 and technician_id=$2",[tid,b]);
  assert.equal(await plan('02:30',a),null,'a gap cannot cover the shop time');
  await db.query("update platform_private.technician_schedules set work_start_time='03:00' where tenant_id=$1 and technician_id=$2",[tid,b]);
  assert.deepEqual((await dates(empty)).allDates,['2099-04-01','2099-04-02']);
  assert.equal((await summary(empty)).startTime,null);
  const clockSettings=async(schema)=>one(`select work_start_time,work_end_time,technician_hours_enabled,require_primary_technician from ${schema}.booking_settings`);
  const legacyClock={work_start_time:'09:00:00',work_end_time:'17:00:00',technician_hours_enabled:false,require_primary_technician:false};
  assert.deepEqual(await clockSettings(disabledSchema),legacyClock,"migration must retain the disabled merchant's legacy clock");
  assert.equal(await summary(disabled),null);
  assert.deepEqual(await dates(disabled),{primaryDates:[],allDates:[]},'disabled tenant uses the original calendar contract');
  await db.query('select public.platform_provision_business($1)',[disabled]);
  assert.deepEqual(await clockSettings(disabledSchema),legacyClock,'provisioning cannot enable an explicitly disabled technician module');
  await db.query(`update ${disabledSchema}.booking_settings set technician_hours_enabled=true`);
  await db.query('select public.platform_provision_business($1)',[disabled]);
  assert.deepEqual(await clockSettings(disabledSchema),legacyClock,'an earlier opt-in cannot retain roster hours when the technician feature is off');
  assert.equal(await summary(disabled),null);
  assert.deepEqual(await dates(disabled),{primaryDates:[],allDates:[]});
  await db.query(`update ${s}.booking_settings set primary_technician_id=$1`,[a]);
  assert.deepEqual(await summary(),{source:'primary',startTime:'01:00',endTime:'03:00',endsNextDay:false});
  assert.equal(await plan('03:00'),null,'even optional primary controls the shared booking clock');
  assert.equal(await plan('02:30',a),null,'store time must also fit within the primary shift');
  await db.query("update platform_private.technician_schedules set work_start_time='02:00' where tenant_id=$1 and technician_id=$2",[tid,b]);
  assert.deepEqual(await plan('02:00'),[b],'optional primary does not force that technician for the service');
  await db.query("insert into platform_private.technician_vacations values($1,$2,'2099-04-01','2099-04-01',null)",[tid,a]);
  assert.equal(await plan('02:00'),null);
  assert.deepEqual((await dates()).primaryDates,['2099-04-01']);
  await db.query("update platform_private.technician_schedules set work_start_time='22:00',work_end_time='02:00' where tenant_id=$1 and technician_id=$2",[tid,a]);
  assert.deepEqual(await summary(),{source:'primary',startTime:'22:00',endTime:'02:00',endsNextDay:true});
  assert.equal((await one("select has_function_privilege('anon','public.platform_booking_roster_hours_summary(uuid)','execute') ok")).ok,false);
  // Use the exact deployed portal projection and writer, even in this compact
  // roster fixture, so this test detects migration anchors drifting.
  const stateAndWriter=migration('20261205145000_technician_admin_leave_lock.sql');
  const originalPortal=migration('20261204161000_technician_line_portal.sql');
  for(const [sql,name] of [[stateAndWriter,'platform_private.technician_availability_state'],
    [stateAndWriter,'platform_private.technician_availability_write_by_authority'],
    [originalPortal,'public.platform_technician_booking_availability'],
    [originalPortal,'platform_private.technician_booking_guard']]){
   const start=sql.indexOf('function '+name+'(');
   assert.ok(start>=0);
   const end=sql.indexOf('$fn$;',start);
   assert.ok(end>start);
   await db.exec('create '+sql.slice(start,end+5));
  }
  await db.exec(migration('20261204204300_booking_roster_lock_plan.sql'));
  await db.exec(`alter table platform_private.technician_vacations add column id uuid default gen_random_uuid(), add column source text default 'technician', add column reason text default ''`);
  await db.exec('create unique index tech_schedule_active on platform_private.technician_schedules(tenant_id,technician_id) where archived_at is null');
  await db.exec(`alter table ${s}.booking_settings add column slot_buffer_minutes integer default 15`);
  await db.exec(`alter table ${s}.booking_technicians add column name text,add column sort_order int default 0`);
  await db.query(`update ${s}.booking_technicians set name=case when id=$1 then '較早上班的技師' else '手動新增技師' end`,[a]);
  await db.exec(migration('20261205155000_technician_early_booking.sql'));
  const state=async tech=>(await one(`select platform_private.technician_availability_state(t,$2) v from platform_private.tenants t where t.id=$1`,[tid,tech])).v.schedule;
  const save=(tech,config,isAdmin=false)=>one(`select platform_private.technician_availability_write_by_authority(t,$2,'schedule.save',$3,$4) from platform_private.tenants t where t.id=$1`,[tid,tech,config,isAdmin]);
  const hours={workStartTime:'09:00',workEndTime:'12:00'};
  await db.exec('delete from platform_private.technician_vacations');
  await save(a,hours);
  assert.deepEqual(await state(a),{...hours,earlyBookingMinutes:0,bookingBufferMinutes:15,maxEndOverrunMinutes:0});
  assert.equal(await plan('08:30',a),null);
  await assert.rejects(save(a,{...hours,earlyBookingMinutes:181}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(save(a,{...hours,bookingBufferMinutes:121}),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(save(a,{...hours,maxEndOverrunMinutes:'15'}),/PLATFORM_INVALID_INPUT/);
  const custom={...hours,earlyBookingMinutes:30,bookingBufferMinutes:20,maxEndOverrunMinutes:15};
  await save(a,custom);
  assert.deepEqual(await state(a),custom);
  assert.deepEqual(await summary(),{source:'primary',startTime:'08:30',endTime:'12:00',endsNextDay:false});
  assert.equal(await plan('08:00',a),null);
  assert.deepEqual(await plan('08:30',a),[a]);
  assert.deepEqual(await plan('11:30',a),[a],'10 min of overrun is permitted');
  assert.equal(await plan('12:00',a),null,'overrun never offers a start at or after closing');
  await save(a,{...hours,earlyBookingMinutes:0,bookingBufferMinutes:0,maxEndOverrunMinutes:0},true);
  assert.deepEqual(await state(a),custom,'manager cannot overwrite the personal early, gap or overrun values');
  await save(b,{...hours,earlyBookingMinutes:0,bookingBufferMinutes:0,maxEndOverrunMinutes:0});
  assert.equal(await plan('08:30',b),null,'the second technician has no early allowance');
  assert.deepEqual(await plan('09:00',b),[b]);
  await db.query(`insert into ${s}.booking_participant_reservations values(gen_random_uuid(),$1,true,'2099-04-01 10:15','2099-04-01 10:35')`,[a]);
  assert.equal(await plan('09:30',a),null,'20 minutes buffer protects existing appointment');
  assert.deepEqual(await plan('09:30',b),[b],'other technicians keep their own gap');
  await db.exec(`delete from ${s}.booking_participant_reservations`);
  await db.query(`insert into ${s}.bookings values(gen_random_uuid(),null,1,'confirmed','2099-04-01 10:50','2099-04-01 11:10','PHONE-roster-gap')`);
  assert.equal(await plan('10:00',a),null,'assignee-specific gap reaches an existing shopwide phone booking');
  assert.deepEqual(await plan('10:00',b),[b],'the same phone booking does not block an earlier non-overlapping booking with an explicit zero gap');
  await db.exec(migration('20261205163170_onsite_booking_roster_capacity.sql'));
  const planOnsite=async (start,excluded=null)=>(await one(
   'select to_jsonb(platform_private.booking_roster_candidate_plan($1,$2,$3,$4,25)) v',
   [tid,'2099-04-01T'+start,[{gender:'female',items:[{serviceId:service,quantity:1}]}],excluded])).v;
  assert.deepEqual(await planOnsite('10:00'),[null],'no worker buffer on an onsite appointment ending before a phone booking');
  assert.equal(await planOnsite('10:30'),null,'the shopwide phone fence also covers all-onsite previews');
  const phoneId=(await one(`select id from ${s}.bookings where request_id='PHONE-roster-gap'`)).id;
  assert.deepEqual(await planOnsite('10:30',phoneId),[null],'the excluded booking does not block its own preview');
  assert.equal(await plan('10:00',a),null,'named-specific buffer still applies after the onsite change');
  await db.exec(`create trigger early_test_guard after insert on ${s}.booking_participant_reservations
    for each row execute function platform_private.technician_booking_guard('${tid}')`);
  await db.query(`insert into ${s}.booking_participant_reservations values(gen_random_uuid(),$1,true,'2099-04-01 08:30','2099-04-01 09:00')`,[a]);
  await assert.rejects(db.query(`insert into ${s}.booking_participant_reservations values(gen_random_uuid(),$1,true,'2099-04-01 08:30','2099-04-01 09:00')`,[b]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(save(a,{...custom,earlyBookingMinutes:0}),/TECHNICIAN_BOOKING_CONFLICT/);
  assert.deepEqual(await state(a),custom,'a failed preference change cannot invalidate a confirmed existing booking');
  await db.query("insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) values($1,$2,'2099-04-01','2099-04-01')",[tid,a]);
  assert.equal(await plan('08:30',a),null,'leave still blocks early availability');
  assert.equal((await dates()).primaryDates[0],'2099-04-01');
  await db.exec(`update ${s}.booking_settings set primary_technician_id=null`);
  const available=(await one(`select public.platform_member_booking_date_technicians($1,'2099-04-01','2099-04-01') v`,[tid])).v.available;
  assert.deepEqual(available,{'2099-04-01':['手動新增技師']},'after both migrations, date cards still include manual staff and exclude staff on leave');
  assert.deepEqual(await plan('09:00',b),[b],'the unaffected manual schedule is still bookable after both migrations');
  const reserve=(startAt,endAt)=>db.query(`insert into ${s}.booking_participant_reservations
    values(gen_random_uuid(),$1,true,$2,$3)`,[a,'2099-04-02 '+startAt,'2099-04-02 '+endAt]);
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=false`);
  assert.equal(await summary(),null,'legacy shop still exposes the legacy clock, not saved personal settings');
  await assert.rejects(reserve('08:30','09:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(reserve('11:30','12:10'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await reserve('09:00','09:30');
  await reserve('11:30','12:00');
  await assert.rejects(save(a,{...custom,workStartTime:'09:15'}),/TECHNICIAN_BOOKING_CONFLICT/);
  await assert.rejects(save(a,{...custom,workEndTime:'11:50'}),/TECHNICIAN_BOOKING_CONFLICT/);
  assert.deepEqual(await state(a),custom,'opting out does not erase preferences');
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=true`);
  await reserve('08:30','09:00');
  await reserve('11:30','12:10');
  await db.exec(`delete from ${s}.booking_participant_reservations;delete from ${s}.bookings;
    delete from platform_private.technician_vacations`);
  await db.query(`update ${s}.booking_technicians set allowed_service_ids='{}' where id=$1`,[b]);
  await save(a,{workStartTime:'07:07',workEndTime:'08:55',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  await save(b,{workStartTime:'09:00',workEndTime:'12:00',earlyBookingMinutes:0,maxEndOverrunMinutes:60});
  const card=async()=>(await one(`select public.platform_member_booking_date_technicians($1,'2099-04-01','2099-04-01') v`,[tid])).v.available;
  assert.deepEqual(await card(),{},'no worker can serve before the common grid opens');
  assert.deepEqual((await dates()).allDates,['2099-04-01','2099-04-02']);
  await save(b,{workStartTime:'09:00',workEndTime:'12:00',earlyBookingMinutes:60,maxEndOverrunMinutes:60});
  assert.deepEqual(await card(),{'2099-04-01':['較早上班的技師']},'early common-grid anchors open the date for the worker who can serve');
  assert.deepEqual((await dates()).allDates,[]);
  assert.deepEqual(await plan('08:00',a),[a]);
  assert.equal(await plan('08:05',a),null,'early overlap does not change the nominal 30-minute phase');
  await save(a,{workStartTime:'12:07',workEndTime:'12:55',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  assert.deepEqual(await card(),{},'one technician’s overtime cannot anchor a new slot past nominal closing');
  assert.deepEqual((await dates()).allDates,['2099-04-01','2099-04-02']);
  assert.equal(await plan('12:30',a),null);
  const validation=await one(`select
   platform_private.technician_shift_contains('2099-04-01 23:50','2099-04-02 00:30','00:30','08:00',60,0) prior,
   platform_private.technician_shift_contains('2099-04-02 00:00','2099-04-02 00:30','00:30','08:00',60,0) midnight`);
  assert.deepEqual(validation,{prior:false,midnight:true});
  // Apply the next forward migration to the current, already-provisioned fixture.
  const helper=migration('20261204204600_booking_roster_internal_base_writers.sql').match(
   /create function platform_private\.booking_roster_replace_once[\s\S]+?\$[a-z]*\$;/)[0];
  await db.exec(helper);
  await db.exec(migration('20261205161700_booking_daily_roster_range.sql'));
  await db.query(`update ${s}.booking_technicians set allowed_service_ids=null where id=$1`,[b]);
  await save(a,{workStartTime:'01:00',workEndTime:'03:00',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  await save(b,{workStartTime:'04:00',workEndTime:'05:30',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  await db.query(`update ${s}.booking_settings set primary_technician_id=$1,require_primary_technician=false`,[a]);
  assert.deepEqual((await dates()).hoursByDate['2099-04-01'],{startTime:'01:00',endTime:'05:30',endsNextDay:false});
  assert.equal(await plan('03:30',b),null,'the opening envelope does not make gaps bookable');
  assert.deepEqual(await plan('04:00',b),[b],'optional primary does not restrict another shift');
  await db.query("insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) values($1,$2,'2099-04-01','2099-04-01')",[tid,a]);
  assert.deepEqual(await plan('04:00',b),[b],'the primary taking leave does not prevent booking other staff');
  assert.deepEqual((await dates()).hoursByDate['2099-04-01'],{startTime:'04:00',endTime:'05:30',endsNextDay:false});
  assert.deepEqual(await card(),{'2099-04-01':['手動新增技師']});
  await db.query(`update ${s}.booking_settings set require_primary_technician=true`);
  assert.deepEqual((await dates()).primaryDates,['2099-04-01']);
  assert.equal((await dates()).hoursByDate['2099-04-01'],undefined);
  assert.equal(await plan('04:00',b),null,'required primary must still participate');
  await db.query(`update ${s}.booking_settings set require_primary_technician=false`);
  await save(b,{workStartTime:'22:00',workEndTime:'02:00',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  assert.deepEqual((await dates()).hoursByDate['2099-04-02'],{startTime:'00:00',endTime:'02:00',endsNextDay:true});
  await db.exec(`create table platform_private.technician_applications(
    tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean not null);
    delete from platform_private.technician_vacations;
    insert into platform_private.technician_applications values ('${tid}','${a}','suspended',false)`);
  await save(b,{workStartTime:'04:00',workEndTime:'05:30',earlyBookingMinutes:0,maxEndOverrunMinutes:0});
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql'));
  await db.exec(migration('20261205164410_member_suspended_technician_dates.sql'));
  assert.deepEqual(await card(),{'2099-04-01':['手動新增技師']},'date cards do not show a manually suspended technician');
  assert.deepEqual((await dates()).hoursByDate['2099-04-01'],{startTime:'04:00',endTime:'05:30',endsNextDay:false});
  await db.exec(`update ${s}.booking_settings set require_primary_technician=true`);
  assert.deepEqual((await dates()).primaryDates,['2099-04-01','2099-04-02']);
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=false`);
  assert.deepEqual((await dates()).primaryDates,['2099-04-01','2099-04-02'],'the explicit primary is barred on the legacy clock');
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=true`);
  await db.exec(`update platform_private.technician_applications set status='approved';update ${s}.booking_settings set require_primary_technician=false`);
  assert.deepEqual(await card(),{'2099-04-01':['手動新增技師','較早上班的技師']});
  assert.deepEqual((await dates()).hoursByDate['2099-04-01'],{startTime:'01:00',endTime:'05:30',endsNextDay:false});

  // AC-BOOK-MONTH-LEAVE-002: monthly readiness reports only same-shop saved facts.
  await db.exec(`alter table platform_private.technician_schedules add column id uuid unique default gen_random_uuid()`);
  const migrationName=fs.readdirSync(path.resolve(__dirname,'../../supabase/migrations/'))
   .find(name=>name.endsWith('_booking_month_technician_leave_ready.sql'));
  if(migrationName) await db.exec(migration(migrationName));
  const ready=async (month='2099-04',shop=tid)=>(await one(
   'select public.platform_member_booking_technician_closed_dates($1,$2::date,$2::date) v',
   [shop,month+'-01'])).v.technicianLeaveMonthReady;
  assert.equal(await ready(),false,'normal work hours are not explicit monthly leave setup');
  const leave=(shop,staff,start,end)=>db.query(`insert into platform_private.technician_vacations
   (tenant_id,technician_id,start_date,end_date) values($1,$2,$3,$4)`,[shop,staff,start,end]);
  await leave(empty,b,'2099-03-31','2099-04-01');
  assert.equal(await ready(),false,'even a matching roster ID cannot leak another business’s setting');
  await leave(tid,a,'2099-03-31','2099-04-01');
  await db.exec("update platform_private.technician_applications set status='suspended'");
  assert.equal(await ready(),false,'a suspended account cannot open the month');
  await db.exec("update platform_private.technician_applications set status='approved'");
  assert.equal(await ready(),true,'a saved interval that overlaps the full month opens the month');
  assert.equal(await ready('2099-05'),false);
  await db.query('update platform_private.technician_vacations set archived_at=now() where tenant_id=$1',[tid]);
  assert.equal(await ready(),false);
  await db.query(`insert into platform_private.technician_no_leave_months(schedule_id,month_start)
   select id,'2099-04-01' from platform_private.technician_schedules where tenant_id=$1 and technician_id=$2`,[tid,b]);
  assert.equal(await ready(),true,'an explicit no-leave month is different from missing input');
  assert.equal(await ready('2099-05'),false,'explicit confirmation is month-scoped');
  await db.query('update platform_private.technician_schedules set archived_at=now() where tenant_id=$1 and technician_id=$2',[tid,b]);
  assert.equal(await ready(),false,'an archived schedule cannot carry a stale confirmation into a re-pairing');
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=false`);
  assert.notEqual(await ready(),false,'legacy store clock does not impose a new scheduling prerequisite');

  // Real optional member-specific hour envelope ignores the designated main's leave,
  // retains authorized roster filtering, and does not change merchant-wide dates.
  await db.exec(`create table ${s}.members(id uuid primary key,status text,membership_status text,booking_allowed_technician_ids uuid[],booking_require_primary_technician boolean);
   update ${s}.booking_settings set technician_hours_enabled=true,require_primary_technician=true,primary_technician_id='${a}';
   update platform_private.technician_schedules set archived_at=null where tenant_id='${tid}' and technician_id='${b}';
   insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) values('${tid}','${a}','2099-04-01','2099-04-01');`);
  const optId=crypto.randomUUID();
  await db.query(`insert into ${s}.members values($1,'active','active',array[$2::uuid],false)`,[optId,b]);
  await db.exec(migration('20261224006100_member_optional_date_projection.sql'));
  const optDates=async(id=optId)=>(await one(`select public.platform_member_optional_booking_closed_dates($1,$2,'2099-04-01','2099-04-02') v`,[tid,id])).v;
  const optionalMemberDates=await optDates();
  assert.deepEqual(optionalMemberDates.primaryDates,[]);
  assert.deepEqual(optionalMemberDates.allDates,[]);
  assert.deepEqual(optionalMemberDates.hoursByDate['2099-04-01'],{startTime:'04:00',endTime:'05:30',endsNextDay:false});
  assert.deepEqual(optionalMemberDates.rosterHours,{source:'roster',startTime:'04:00',endTime:'05:30',endsNextDay:false});
  assert.equal(optionalMemberDates.technicianLeaveMonthReady,true);
  await save(b,{workStartTime:'04:00',workEndTime:'05:30',earlyBookingMinutes:30,maxEndOverrunMinutes:0});
  assert.equal((await optDates()).rosterHours.startTime,'03:30','early opening retains the nominal grid phase and member-only envelope');
  await save(b,{workStartTime:'04:00',workEndTime:'05:30',earlyBookingMinutes:0,maxEndOverrunMinutes:0});

  assert.deepEqual((await dates()).primaryDates,['2099-04-01']);
  await db.exec(migration('20261204204500_booking_roster_phone_clock.sql').split('create function platform_private.install_booking_roster_phone_clock')[0]);
  await db.exec(migration('20261224006200_member_optional_booking_plan.sql'));
  const memberPlan=async(tech=b,start='2099-04-01T04:00')=>(await one(`select platform_private.booking_roster_optional_member_candidate_plan($1,$2,$3,$4,null,0) v`,[optId,tid,start,[{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]}]])).v;
  assert.equal(await plan('04:00',b),null,'the merchant required plan is unchanged');
  assert.deepEqual(await memberPlan(),[b]);
  assert.equal(await memberPlan(a,'2099-04-02T01:00'),null,'unassigned technician is not a candidate even on duty');
  const locked=(await one(`select platform_private.booking_roster_optional_member_lock_plan($1,$2,$3,$4,null) v`,[optId,tid,'2099-04-01T04:00',[{gender:'male',technicianId:b,items:[{serviceId:service,quantity:1}]}]])).v;
  assert.deepEqual(locked,[b]);
  await db.query(`update ${s}.members set booking_require_primary_technician=true where id=$1`,[optId]);
  await assert.rejects(memberPlan(),/MEMBER_PRIMARY_POLICY_CHANGED/);
  await assert.rejects(optDates(),/MEMBER_PRIMARY_POLICY_CHANGED/);
  await db.query(`update ${s}.members set booking_require_primary_technician=false,booking_allowed_technician_ids='{}' where id=$1`,[optId]);
  assert.deepEqual((await optDates()).allDates,['2099-04-01','2099-04-02']);



  // #455 diagnostic only: all earlier original assertions ran unchanged.
  // Use the exact existing compact component, not the real writer or shared
  // TEST. Add the same current legacy/civil discriminator used by the
  // existing sibling phone-capacity test, then install only its exact planner patch.
  await db.exec(`alter table ${s}.bookings add column roster_civil_date boolean not null default false`);
  await db.exec(migration('20261211221933_distinguish_roster_phone_booking_capacity.sql').split('create function platform_private.install_admin_roster_phone_hold')[0]);
  await db.exec(`delete from ${s}.bookings;delete from ${s}.booking_participant_reservations;
    delete from platform_private.technician_vacations;
    update platform_private.technician_applications set status='approved';
    update ${s}.booking_settings set require_primary_technician=false,primary_technician_id=null,technician_hours_enabled=true;
    update ${s}.booking_technicians set allowed_service_ids=null;
    update platform_private.technician_schedules set archived_at=null,work_start_time='09:00',work_end_time='12:00',
      early_booking_minutes=0,max_end_overrun_minutes=0,booking_buffer_minutes=0 where tenant_id='${tid}';
    update platform_private.technician_schedules set booking_buffer_minutes=20 where tenant_id='${tid}' and technician_id='${a}'`);
  const date='2099-04-03';
  const openParts=tech=>[{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]}];
  const prepared=(clock,tech)=>[tid,clock,JSON.stringify(openParts(tech)),null,0,null,false,10];
  const physicalPlan=async(args)=>(await db.query('select platform_private.booking_roster_candidate_plan($1,$2,$3,$4,$5,$6,$7,$8) v',args)).rows[0].v;
  const insertPhone=async(start,end,roster=false)=>db.query(`insert into ${s}.bookings(id,technician_id,party_size,status,start_at,end_at,request_id,roster_civil_date) values(gen_random_uuid(),null,1,'confirmed',$1,$2,'PHONE-'||gen_random_uuid()::text,$3)`,[start,end,roster]);
  await insertPhone(date+' 10:50',date+' 11:10');
  assert.equal(await physicalPlan(prepared(date+' 10:00',a)),null,'20-minute personal buffer remains protective');
  assert.deepEqual(await physicalPlan(prepared(date+' 10:00',b)),[b],'zero personal buffer remains bookable');
  assert.deepEqual(await physicalPlan(prepared(date+' 10:00',null)),[null],'unassigned service uses actual overlap only');
  assert.equal(await physicalPlan(prepared(date+' 10:30',null)),null,'legacy phone protects onsite actual overlap');
  const def=(await one("select pg_get_functiondef('platform_private.booking_roster_candidate_plan(uuid,timestamp,jsonb,uuid,integer,uuid[],boolean,integer)'::regprocedure) d")).d;
  const body=def.match(/execute format\(\$sql\$([\s\S]+?)\$sql\$,s\)/i);
  assert.ok(body,'extract the exact installed dynamic SQL; do not reproduce it');
  const formatted=(await one('select format($1::text,$2::text) q',[body[1],s])).q;
  const finalFence=/and not exists \(\s*select 1 from [^\n]+\.bookings b\s*where b\.request_id like 'PHONE-%' and not b\.roster_civil_date and b\.status[\s\S]*?and b\.end_at>\$2\s*\)/g;
  const fences=[...formatted.matchAll(finalFence)];
  assert.equal(fences.length,1,'match only the final unbuffered fence; candidate-specific buffered fence remains');
  // The alternative is only an EXPLAIN/read experiment. No function or
  // migration is modified. A named candidate already passed the nonnegative
  // buffer fence; onsite-only still executes the original physical overlap.
  const alternative=formatted.replace(finalFence,m=>'and (exists (select 1 from group_rows where requested is not null) OR '+m.slice(4)+')');
  // Exact typed signature of the installed PL/pgSQL dynamic parameters.
  const params=['uuid','timestamp','jsonb','uuid','integer','uuid[]','boolean','integer'];
  const typed=sql=>sql.replace(/\$(\d+)\b/g,(_,n)=>'(
  const cases=[
   ['a20-blocked',prepared(date+' 10:00',a)],
   ['b0-free',prepared(date+' 10:00',b)],
   ['onsite-free',prepared(date+' 10:00',null)],
   ['onsite-blocked',prepared(date+' 10:30',null)]
  ];
  for(const [name,args] of cases){const expected=await physicalPlan(args);assert.deepEqual(await raw(formatted,args),expected,name);assert.deepEqual(await raw(alternative,args),expected,name);}
  const scans=(node,rows=[])=>{
    if(node['Relation Name']==='bookings')rows.push({node:node['Node Type'],loops:node['Actual Loops']||0,
      rows:node['Actual Rows']||0,removed:node['Rows Removed by Filter']||0,hit:node['Shared Hit Blocks']||0,read:node['Shared Read Blocks']||0,timeMs:node['Actual Total Time']||0});
    for(const child of node.Plans||[])scans(child,rows);return rows;
  };
  const explain=async(sql,args)=>{
    const result=Object.values((await db.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+typed(sql),args)).rows[0])[0][0];
    return {executionMs:result['Execution Time'],planningMs:result['Planning Time'],bookingScans:scans(result.Plan)};
  };
  const sample=[];
  for(const count of [0,500,2000]){
    await db.exec(`delete from ${s}.bookings where request_id like 'PHONE-far-%'`);
    if(count)await db.query(`insert into ${s}.bookings(id,technician_id,party_size,status,start_at,end_at,request_id,roster_civil_date)
      select gen_random_uuid(),null,1,'confirmed',timestamp '2098-04-01 09:00'+n*interval '1 minute',
      timestamp '2098-04-01 09:30'+n*interval '1 minute','PHONE-far-'||n,false from generate_series(1,$1::int) n`,[count]);
    await db.exec(`ANALYZE ${s}.bookings`);
    for(let round=0;round<3;round++){
      for(const [name,args] of cases){const pair={count,round,name};
        if(round%2){pair.alternative=await explain(alternative,args);pair.original=await explain(formatted,args);}
        else{pair.original=await explain(formatted,args);pair.alternative=await explain(alternative,args);}
        sample.push(pair);
      }
    }
  }
  await db.exec(`delete from ${s}.bookings;update platform_private.technician_schedules set work_start_time='22:00', work_end_time='02:00',booking_buffer_minutes=0 where tenant_id='${tid}'`);
  await insertPhone('2099-04-04 00:00','2099-04-04 00:30');
  for(const staff of [b,null]){
   const args=prepared('2099-04-03 23:30',staff);
   assert.equal(await physicalPlan(args),null,'cross-midnight legacy phone holds');
   assert.equal(await raw(formatted,args),null);assert.equal(await raw(alternative,args),null);
  }
  await db.exec(`update ${s}.bookings set roster_civil_date=true`);
  assert.deepEqual(await physicalPlan(prepared('2099-04-03 23:30',b)),[b],'civil roster phone no longer imposes a full-shop hold');
  assert.deepEqual(await raw(alternative,prepared('2099-04-03 23:30',b)),[b]);
  console.log('AC455_SYNTHETIC_PLANNER_QUERY_PLANS',JSON.stringify(sample));

 } finally{await db.close();}
});
+n+'::'+params[Number(n)-1]+')');
  const raw=async(sql,args)=>{const rows=(await db.query(typed(sql),args)).rows;return rows.length?Object.values(rows[0])[0]:null;};
  const cases=[
   ['a20-blocked',prepared(date+' 10:00',a)],
   ['b0-free',prepared(date+' 10:00',b)],
   ['onsite-free',prepared(date+' 10:00',null)],
   ['onsite-blocked',prepared(date+' 10:30',null)]
  ];
  for(const [name,args] of cases){const expected=await physicalPlan(args);assert.deepEqual(await raw(formatted,args),expected,name);assert.deepEqual(await raw(alternative,args),expected,name);}
  const scans=(node,rows=[])=>{
    if(node['Relation Name']==='bookings')rows.push({node:node['Node Type'],loops:node['Actual Loops']||0,
      rows:node['Actual Rows']||0,removed:node['Rows Removed by Filter']||0,hit:node['Shared Hit Blocks']||0,read:node['Shared Read Blocks']||0,timeMs:node['Actual Total Time']||0});
    for(const child of node.Plans||[])scans(child,rows);return rows;
  };
  const explain=async(sql,args)=>{
    const result=Object.values((await db.query('EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) '+sql,args)).rows[0])[0][0];
    return {executionMs:result['Execution Time'],planningMs:result['Planning Time'],bookingScans:scans(result.Plan)};
  };
  const sample=[];
  for(const count of [0,500,2000]){
    await db.exec(`delete from ${s}.bookings where request_id like 'PHONE-far-%'`);
    if(count)await db.query(`insert into ${s}.bookings(id,technician_id,party_size,status,start_at,end_at,request_id,roster_civil_date)
      select gen_random_uuid(),null,1,'confirmed',timestamp '2098-04-01 09:00'+n*interval '1 minute',
      timestamp '2098-04-01 09:30'+n*interval '1 minute','PHONE-far-'||n,false from generate_series(1,$1::int) n`,[count]);
    await db.exec(`ANALYZE ${s}.bookings`);
    for(let round=0;round<3;round++){
      for(const [name,args] of cases){const pair={count,round,name};
        if(round%2){pair.alternative=await explain(alternative,args);pair.original=await explain(formatted,args);}
        else{pair.original=await explain(formatted,args);pair.alternative=await explain(alternative,args);}
        sample.push(pair);
      }
    }
  }
  await db.exec(`delete from ${s}.bookings;update platform_private.technician_schedules set work_start_time='22:00', work_end_time='02:00',booking_buffer_minutes=0 where tenant_id='${tid}'`);
  await insertPhone('2099-04-04 00:00','2099-04-04 00:30');
  for(const staff of [b,null]){
   const args=prepared('2099-04-03 23:30',staff);
   assert.equal(await physicalPlan(args),null,'cross-midnight legacy phone holds');
   assert.equal(await raw(formatted,args),null);assert.equal(await raw(alternative,args),null);
  }
  await db.exec(`update ${s}.bookings set roster_civil_date=true`);
  assert.deepEqual(await physicalPlan(prepared('2099-04-03 23:30',b)),[b],'civil roster phone no longer imposes a full-shop hold');
  assert.deepEqual(await raw(alternative,prepared('2099-04-03 23:30',b)),[b]);
  console.log('AC455_SYNTHETIC_PLANNER_QUERY_PLANS',JSON.stringify(sample));

 } finally{await db.close();}
});
