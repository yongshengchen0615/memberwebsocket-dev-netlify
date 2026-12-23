const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/',name),'utf8');

test('private PostgreSQL roster matching preserves named staff and the Taipei shift grid',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create schema platform_private; create role anon; create role authenticated;');
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261204204000_booking_roster_matching_primitives.sql'),'utf8'));
  const result=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  const who=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
  const [a,b,c]=[1,2,3].map(who);
  const match=x=>result('select platform_private.booking_roster_match($1::jsonb) v',[JSON.stringify(x)]);
  assert.deepEqual(await match([[a,b],[a]]),[b,a]);
  assert.deepEqual(await match([[a,b],[b,c],[a]]),[b,c,a]);
  assert.equal(await match([[a],[a]]),null);
  assert.equal(await match([[a],[]]),null);
  assert.equal(await match([[null]]),null);
  assert.equal(await match({0:[a]}),null);
  const grid=(time,open='18:10',close='02:00',step=30)=>result(
   'select platform_private.booking_roster_start_on_grid($1::timestamp,$2::time,$3::time,$4) v',
   ['2026-12-05T'+time,open,close,step]);
  assert.equal(await grid('00:10'),true);
  assert.equal(await grid('00:00'),false);
  assert.equal(await grid('02:00'),false);
  assert.equal(await grid('18:10'),true);
  assert.equal(await grid('18:10:01'),false);
  assert.equal(await grid('18:10','18:10','02:00',0),false);
  assert.equal(await grid('18:10','18:10','18:10'),false);
  assert.equal(await result("select has_function_privilege('authenticated','platform_private.booking_roster_match(jsonb)','execute') v"),false);
 } finally {await db.close();}
});

test('candidate SQL selects actual evening staff without trusting the old shop window and excludes leave and existing reservations',async()=>{
 const db=new PGlite();
 try {
  const tenant='10000000-0000-4000-8000-000000000010';
  const other='10000000-0000-4000-8000-000000000011';
  const a='10000000-0000-4000-8000-000000000020',b='10000000-0000-4000-8000-000000000021';
  const svc='10000000-0000-4000-8000-000000000030';
  const booked='10000000-0000-4000-8000-000000000040';
  const s='business_'+tenant.replaceAll('-','');
  const shifts=migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0];
  await db.exec(`
   create schema platform_private; create schema ${s}; create role anon; create role authenticated; create role service_role;
   create table platform_private.tenants (id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
   create table platform_private.technician_schedules (tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations (tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings (id int, work_start_time time,work_end_time time,slot_interval_minutes int,require_primary_technician bool,primary_technician_id uuid,max_party_size int);
   create table ${s}.booking_services (id uuid, duration_minutes int,is_active bool,female_requires_female_technician bool);
   create table ${s}.booking_technicians (id uuid, gender text, allowed_service_ids uuid[], is_active bool);
   create table ${s}.bookings (id uuid,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,request_id text);
   create table ${s}.booking_participant_reservations (booking_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);
   insert into platform_private.tenants values ('${tenant}','${s}','active','{"booking":true}',null);
   insert into ${s}.booking_settings values (1,'10:00','18:00',30,false,'${a}',4);
   insert into ${s}.booking_services values ('${svc}',60,true,true);
   insert into ${s}.booking_technicians values ('${a}','male',null,true),('${b}','female',null,true);
   insert into platform_private.technician_schedules values
     ('${tenant}','${a}','19:00','22:00',null),('${tenant}','${b}','19:00','22:00',null);
  `);
  await db.exec(shifts);
  await db.exec(migration('20261204204000_booking_roster_matching_primitives.sql'));
  await db.exec(migration('20261204204100_booking_roster_candidate_plan.sql'));
  await db.exec(migration('20261204204500_booking_roster_phone_clock.sql'));
  await db.exec(migration('20261204204300_booking_roster_lock_plan.sql'));
  const p=(gender,technicianId=null)=>({gender,technicianId,items:[{serviceId:svc,quantity:1}]});
  const plan=async (participants,date='2026-12-05T19:00',excluded=null,buffer=0,id=tenant,staff=null)=>(await db.query(
   'select to_jsonb(platform_private.booking_roster_candidate_plan($1,$2,$3,$4,$5,$6)) v',
   [id,date,JSON.stringify(participants),excluded,buffer,staff])).rows[0].v;
  const locked=async (participants,excluded=null,id=tenant)=>(await db.query(
   "select to_jsonb(platform_private.booking_roster_lock_plan($1,'2026-12-05T19:00',$2,$3)) v",
   [id,JSON.stringify(participants),excluded])).rows[0].v;
  assert.deepEqual(await plan([p('male'),p('female')]),[a,b]);
  assert.deepEqual(await locked([p('male'),p('female')]),[a,b]);
  assert.equal(await plan([p('female')],'2026-12-05T19:00',null,0,tenant,[a]),null);
  await db.exec(`update ${s}.booking_services set is_active=false where id='${svc}'`);
  const saved=[{...p('female',b),items:[{serviceId:svc,quantity:1,unitDurationMinutes:60}]}];
  assert.equal(await plan(saved),null);
  assert.deepEqual((await db.query(
    "select platform_private.booking_roster_candidate_plan($1,'2026-12-05T19:00',$2,null,0,null,true,0) v",
    [tenant,JSON.stringify(saved)])).rows[0].v,[b]);
  await db.exec(`update ${s}.booking_services set is_active=true where id='${svc}'`);
  assert.deepEqual(await plan([p('female')],'2026-12-05T19:00',null,0,tenant,[b]),[b]);
  assert.equal((await db.query("select has_function_privilege('service_role','platform_private.booking_roster_lock_plan(uuid,timestamp,jsonb,uuid,boolean,integer)','execute') v")).rows[0].v,false);
  await assert.rejects(locked([p('male')],null,other),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.equal(await plan([p('female'),p('female')]),null);
  assert.equal(await plan([p('female',a)]),null);
  assert.equal(await plan([p('male')],'2026-12-05T19:10'),null);
  assert.equal(await plan([p('male')],'2026-12-05T21:30'),null);
  assert.equal(await plan([p('male')],'2026-12-05T15:00'),null);
  assert.equal(await plan([p('male')],'2026-12-05T19:00',null,0,other),null);
  await db.exec(`insert into ${s}.bookings values
    ('${booked}','${b}',1,'confirmed','2026-12-05T20:00','2026-12-05T21:00','BOOK-test')`);
  assert.deepEqual(await plan([p('female')]),[b]);
  await db.exec(`update ${s}.bookings set end_at='2026-12-05T21:30';
    insert into ${s}.booking_participant_reservations values ('${booked}','${b}',true,'2026-12-05T20:00','2026-12-05T21:00');`);
  assert.equal(await plan([p('female',b)],'2026-12-05T21:00'),null);
  const fullHeader=(await db.query(
    "select platform_private.booking_roster_candidate_plan($1,'2026-12-05T19:00',$2,null,0,null,false,30) v",
    [tenant,JSON.stringify([p('female',b)])])).rows[0].v;
  assert.equal(fullHeader,null);
  await db.exec(`delete from ${s}.booking_participant_reservations`);
  assert.equal(await plan([p('female')],'2026-12-05T19:00',null,10),null);
  assert.deepEqual(await plan([p('female')],'2026-12-05T19:00',booked,10),[b]);
  await db.exec(`alter table ${s}.booking_settings add column slot_buffer_minutes int not null default 10;`);
  await assert.rejects(locked([p('female')]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.deepEqual(await locked([p('female')],booked),[b]);
  await db.exec(`update ${s}.bookings set request_id='PHONE-test',technician_id=null`);
  assert.deepEqual(await plan([p('male')]),[a]);
  await assert.rejects(locked([p('male')]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await db.exec(`delete from ${s}.bookings`);
  await db.exec(`insert into platform_private.technician_vacations values ('${tenant}','${b}','2026-12-05','2026-12-05',null)`);
  assert.equal(await plan([p('female')]),null);
  await db.exec(`update ${s}.booking_settings set require_primary_technician=true`);
  assert.equal(await plan([p('male')]),null);
  assert.deepEqual(await plan([p('male',a)]),[a]);
  await db.exec(migration('20261205163170_onsite_booking_roster_capacity.sql'));
  // The customer only chose a technician for explicitly named positions.
  // An onsite position must not require or consume one of the listed staff.
  await db.exec(`update ${s}.booking_settings set require_primary_technician=false`);
  await db.exec(`insert into ${s}.bookings values
    ('${booked}','${a}',1,'confirmed','2026-12-05T19:00','2026-12-05T20:00','BOOK-test')`);
  assert.deepEqual(await plan([p('male'),p('female')]),[null,null]);
  assert.deepEqual(await locked([p('male'),p('female')]),[null,null]);
  assert.equal(await plan([p('male',a),p('female')]),null,'the named technician remains protected');
  assert.equal(await plan([p('female',b)]),null,'a named technician on leave remains protected');
  await db.exec(`delete from ${s}.bookings`);
  assert.deepEqual(await locked([p('male',a),p('female')]),[a,null]);
  assert.equal(await plan([p('male',a),p('male',a)]),null,'explicit duplicate technician still conflicts');
  assert.equal(await plan([p('male')],'2026-12-05T19:10'),null,'onsite must follow the existing time grid');
  await db.exec(`update ${s}.booking_settings set require_primary_technician=true`);
  assert.equal(await plan([p('male'),p('female')]),null,'onsite cannot bypass required primary');
  assert.deepEqual(await plan([p('male',a),p('female')]),[a,null]);
  // AC-ADMIN-REGISTER-004: a new roster-mode phone booking only blocks
  // the named practitioner's actual assignment; old PHONE holds block all.
  await db.exec(`alter table ${s}.bookings add column roster_civil_date boolean not null default false;
    update ${s}.booking_settings set require_primary_technician=false;
    delete from platform_private.technician_vacations;
    insert into ${s}.bookings values
      ('${booked}','${a}',1,'confirmed','2026-12-05T19:00','2026-12-05T20:00','PHONE-new-named',true);
    insert into ${s}.booking_participant_reservations values ('${booked}','${a}',true,'2026-12-05T19:00','2026-12-05T20:00');`);
  await db.exec(migration('20261211221933_distinguish_roster_phone_booking_capacity.sql').split('create function platform_private.install_admin_roster_phone_hold')[0]);
  assert.deepEqual(await locked([p('female',b)]),[b],'a phone roster assignment must not close the whole shop');
  await assert.rejects(locked([p('male',a)]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await db.exec(`update ${s}.bookings set roster_civil_date=false,technician_id=null,request_id='PHONE-legacy';`);
  await assert.rejects(locked([p('female',b)]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  // A booking only satisfies the policy when its actual participant plan
  // reserves the primary. A header/default or a different named guest is not enough.
  await db.exec(`delete from ${s}.booking_participant_reservations;
    delete from ${s}.bookings;
    update ${s}.booking_settings set require_primary_technician=true`);
  assert.deepEqual(await locked([p('male',a)]),[a]);
  await assert.rejects(locked([p('female',b)]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(locked([p('female',a)]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.deepEqual(await locked([p('female',b),p('male',a)]),[b,a]);
  await db.exec(`insert into ${s}.booking_participant_reservations values
    ('${booked}','${a}',true,'2026-12-05T19:00','2026-12-05T20:00')`);
  await assert.rejects(locked([p('female',b),p('male',a)]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
 } finally {await db.close();}
});

test('admin roster phone clock keeps old shopwide holds but does not double-block a named reservation',async()=>{
 const db=new PGlite(),tenant='10000000-0000-4000-8000-000000000010',schema='business_'+tenant.replaceAll('-','');
 try {
  await db.exec(`
   create role anon; create role authenticated; create role service_role;
   create schema platform_private; create schema ${schema};
   create table platform_private.tenants(id uuid,runtime_schema text);
   insert into platform_private.tenants values('${tenant}','${schema}');
   create table ${schema}.booking_settings(id integer,work_start_time time,work_end_time time,technician_hours_enabled boolean);
   insert into ${schema}.booking_settings values(1,'19:00','02:00',true);
   create table ${schema}.bookings(id uuid primary key default gen_random_uuid(), status text,
    request_id text, booking_date date,start_time time,total_duration_minutes int,
    roster_civil_date boolean not null default false,start_at timestamp,end_at timestamp);
   create function ${schema}.booking_slot_start_at(d date,t time,opens time,closes time) returns timestamp
    language sql immutable as 'select d+t+case when closes<opens and t<closes then interval ''1 day'' else interval ''0 day'' end';
  `);
  const historic=migration('20261029194400_admin_phone_overlapping_booking.sql').match(
   /create or replace function public\.booking_guard_phone_time_conflict[\s\S]+?\$guard\$;/)[0];
  await db.exec(historic.replaceAll('public.',schema+'.'));
  await db.exec(`create trigger bookings_phone_no_overlap before insert on ${schema}.bookings
   for each row execute function ${schema}.booking_guard_phone_time_conflict();`);
  await db.exec(migration('20261204204500_booking_roster_phone_clock.sql'));
  await db.query('select platform_private.install_booking_roster_phone_clock($1,$2)',[tenant,schema]);
  const save=(request,clock,roster)=>db.query(`insert into ${schema}.bookings
    (request_id,status,booking_date,start_time,total_duration_minutes,roster_civil_date,start_at,end_at)
    values($1,'confirmed','2098-12-06',$2,60,$3,date '2098-12-06'+$2::time,date '2098-12-06'+$2::time+interval '1 hour')
    returning id`,[request,clock,roster]);
  await save('PHONE-legacy','19:00',false);
  await assert.rejects(save('PHONE-older-conflict','19:30',true),/PHONE_BOOKING_CONFLICT/);
  const upgrade=migration('20261211221933_distinguish_roster_phone_booking_capacity.sql');
  await db.exec(upgrade.slice(upgrade.indexOf('create function platform_private.install_admin_roster_phone_hold'),upgrade.indexOf('do $existing$')));
  await db.query('select platform_private.install_admin_roster_phone_hold($1,$2)',[tenant,schema]);
  const installed=async()=> (await db.query('select pg_get_functiondef($1::regprocedure) body',[
    schema+'.booking_guard_phone_time_conflict()'])).rows[0].body;
  const def=await installed();
  await db.query('select platform_private.install_admin_roster_phone_hold($1,$2)',[tenant,schema]);
  assert.equal(await installed(),def);
  await assert.rejects(save('PHONE-new-conflict','19:30',true),/BOOKING_SLOT_TAKEN/);
  await save('PHONE-roster','21:00',true);
  await save('BOOK-other-staff','21:00',true);
  await assert.rejects(save('PHONE-old-conflict','21:30',false),/PHONE_BOOKING_CONFLICT/);
  await db.exec(`update ${schema}.booking_settings set technician_hours_enabled=false`);
  await assert.rejects(save('BOOK-legacy-conflict','21:30',false),/BOOKING_SLOT_TAKEN/);
  assert.equal((await db.query(`select count(*)::int n from ${schema}.bookings`)).rows[0].n,3);
 } finally {await db.close();}
});

test('date-card roster hints use the same civil date as evening and overnight slots',async()=>{
 const db=new PGlite();
 try {
  const tenant='10000000-0000-4000-8000-000000000010';
  const s='business_'+tenant.replaceAll('-','');
  const a='10000000-0000-4000-8000-000000000020',b='10000000-0000-4000-8000-000000000021';
  await db.exec(`
   create schema platform_private; create schema ${s};
   create role anon; create role authenticated; create role service_role;
   create table platform_private.tenants(id uuid, runtime_schema text, status text, features jsonb, expires_at timestamptz,owner_line_user_id text);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings(id int,work_start_time time,work_end_time time,require_primary_technician bool);
   create table ${s}.booking_technicians(id uuid,name text,sort_order int,is_active bool);
   create function public.platform_booking_technician_leave_calendar(uuid,date,date)
    returns jsonb language sql as 'select ''[]''::jsonb';
   insert into platform_private.tenants values ('${tenant}','${s}','active','{"booking":true}',null,'owner');
   insert into platform_private.admin_qualifications values ('owner','approved');
   insert into platform_private.technician_applications values ('${tenant}','${a}','approved'),('${tenant}','${b}','approved');
   insert into ${s}.booking_settings values (1,'10:00','18:00',false);
   insert into ${s}.booking_technicians values ('${a}','Evening',1,true),('${b}','No shift',2,true);
   insert into platform_private.technician_schedules values ('${tenant}','${a}','19:00','02:00',null);
   insert into platform_private.technician_vacations values ('${tenant}','${a}','2026-12-06','2026-12-06',null);
  `);
  const names=async()=>(await db.query(
   "select public.platform_member_booking_date_technicians($1,'2026-12-05','2026-12-07')->'available' v",[tenant])).rows[0].v;
  await db.exec(migration('20261204204200_booking_roster_civil_date_cards.sql'));
  assert.deepEqual(await names(),{'2026-12-05':['No shift'],'2026-12-06':['No shift'],'2026-12-07':['No shift']});
  await db.exec(`alter table ${s}.booking_settings add column technician_hours_enabled boolean not null default false;`);
  assert.deepEqual(await names(),{'2026-12-05':['No shift'],'2026-12-06':['No shift'],'2026-12-07':['No shift']});
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=true;`);
  assert.deepEqual(await names(),{'2026-12-05':['Evening'],'2026-12-07':['Evening']});
  await db.exec(`update ${s}.booking_settings set require_primary_technician=true;`);
  assert.deepEqual(await names(),{});
 } finally {await db.close();}
});

test('booking writes can mark civil midnight without rewriting legacy start dates',async()=>{
 const db=new PGlite();
 try {
  const tenant='10000000-0000-4000-8000-000000000010';
  const s='business_'+tenant.replaceAll('-','');
  await db.exec(`
    create schema platform_private; create schema ${s};
    create role anon; create role authenticated; create role service_role;
    create table platform_private.tenants(id uuid,runtime_schema text);
    create table public.booking_settings(id int);
    insert into platform_private.tenants values ('${tenant}','${s}');
    create function public.platform_provision_business(uuid) returns void language plpgsql as $$begin end$$;
    create table ${s}.booking_settings (id int,work_start_time time,work_end_time time);
    insert into ${s}.booking_settings values (1,'18:00','02:00');
    create table ${s}.bookings(id int,booking_date date,start_time time,starts_next_day boolean default false,
      start_at timestamp generated always as (booking_date + start_time + case when starts_next_day then interval '1 day' else interval '0 days' end) stored);
    insert into ${s}.bookings(id,booking_date,start_time,starts_next_day) values (1,'2026-12-04','01:00',true);
    create function ${s}.set_booking_start_day() returns trigger language plpgsql as $$begin return new;end$$;
    create trigger set_booking_start_day before insert or update of booking_date,start_time on ${s}.bookings
      for each row execute function ${s}.set_booking_start_day();
    create function ${s}.enforce_booking_advance_window() returns trigger language plpgsql as $$
      declare v_today date; v_settings ${s}.booking_settings%rowtype;
      begin
      v_today:=${s}.booking_business_date(
      clock_timestamp() AT TIME ZONE 'Asia/Taipei',
      v_settings.work_start_time,v_settings.work_end_time);
      return new;
      end$$;
  `);
  await db.exec(migration('20261204204400_booking_roster_civil_clock.sql'));
  assert.equal((await db.query(`select technician_hours_enabled v from ${s}.booking_settings`)).rows[0].v,false);
  await db.exec(`
   insert into ${s}.bookings(id,booking_date,start_time,roster_civil_date)
    values (2,'2026-12-04','00:30',true),(3,'2026-12-04','00:30',false);
   update ${s}.booking_settings set work_end_time='22:00';
   update ${s}.bookings set booking_date=booking_date where id=1;
  `);
  const results=await db.query(`select start_at::text s from ${s}.bookings order by id`);
  assert.deepEqual(results.rows.map(r=>r.s),['2026-12-05 01:00:00','2026-12-04 00:30:00','2026-12-05 00:30:00']);
  const guards=await db.query("select has_function_privilege('service_role','public.platform_provision_business_before_roster_civil_clock(uuid)','execute') v");
  assert.equal(guards.rows[0].v,false);
  await db.query("select public.platform_provision_business($1)",[tenant]);
 } finally {await db.close();}
});

test('phone occupancy compares the real local date of roster bookings across midnight',async()=>{
 const db=new PGlite();
 const t='10000000-0000-4000-8000-000000000010',s='business_'+t.replaceAll('-','');
 try {
  await db.exec(`create schema platform_private;create schema ${s};create role anon;create role authenticated;create role service_role;
    create table platform_private.tenants(id uuid,runtime_schema text);
    insert into platform_private.tenants values ('${t}','${s}');
    create table ${s}.booking_settings(id int,work_start_time time,work_end_time time,technician_hours_enabled boolean);
    insert into ${s}.booking_settings values (1,'18:00','02:00',true);
    create table ${s}.bookings(id int, status text,request_id text,booking_date date,start_time time,total_duration_minutes int,
      start_at timestamp,end_at timestamp,roster_civil_date bool not null default false);
    create function ${s}.booking_slot_start_at(date,time,time,time) returns timestamp language sql as $$
      select $1+$2+case when $4<$3 and $2<$4 then interval '1 day' else interval '0 days' end
    $$;
    insert into ${s}.bookings values
      (1,'confirmed','PHONE-fixture','2030-01-04','00:15',45,'2030-01-05 00:15','2030-01-05 01:00',false);
  `);
  const old=migration('20261029194400_admin_phone_overlapping_booking.sql')
    .match(/create or replace function public\.booking_guard_phone_time_conflict\(\)[\s\S]+?\$guard\$;/)[0];
  await db.exec(old.replaceAll('public.',s+'.'));
  await db.exec(migration('20261204204500_booking_roster_phone_clock.sql'));
  await db.query('select platform_private.install_booking_roster_phone_clock($1,$2)',[t,s]);
  await db.exec(`create trigger enforce_phone before insert or update on ${s}.bookings for each row execute function ${s}.booking_guard_phone_time_conflict();`);
  const write=(id,request,date,start,end,hours)=>db.query(`insert into ${s}.bookings values
    ($1,'pending',$2,$3,$4,30,$5,$6,$7)`,[id,request,date,start.slice(11),start,end,hours]);
  await assert.rejects(write(2,'BOOK-new','2030-01-05','2030-01-05T00:30','2030-01-05T01:00',true),/BOOKING_SLOT_TAKEN/);
  await write(3,'BOOK-new2','2030-01-05','2030-01-05T01:00','2030-01-05T01:30',true);
  await assert.rejects(write(4,'PHONE-new','2030-01-04','2030-01-05T01:00','2030-01-05T01:30',false),/PHONE_BOOKING_CONFLICT/);
  await assert.rejects(db.query("select platform_private.booking_roster_lock_local_dates($1,'2030-01-01','2030-01-10',0)",[t]),/INVALID_BOOKING_SLOT/);
  assert.equal((await db.query("select has_function_privilege('service_role','platform_private.booking_roster_lock_local_dates(uuid,timestamp,timestamp,integer)','execute') as v")).rows[0].v,false);
 } finally {await db.close();}
});

test('private group clock variants use the living tenant contract without changing the legacy RPC',async()=>{
 const h=await require('./business-runtime-fixture.cjs')();
 try {
  const t=await h.approve('U'+'8'.repeat(32),'roster-clock-fixture'), s=t.runtime_schema;
  const query=(sql,args=[])=>h.db.query(sql,args);
  const one=async(sql,args=[]) => (await query(sql,args)).rows[0];
  await h.db.exec(`alter table ${s}.bookings add column roster_civil_date boolean not null default false`);
  await h.db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql'));
  await query('select platform_private.install_booking_roster_internal_base_writers($1,$2)',[t.id,s]);
  const tech=(await one(`insert into ${s}.booking_technicians(name) values('技師') returning id`)).id;
  await query(`update ${s}.booking_settings set primary_technician_id=$1,work_start_time='09:00',work_end_time='18:00'`,[tech]);
  const user='U'+'9'.repeat(32);
  const mid=(await one(`insert into ${s}.members(line_user_id,member_code) values($1,'ROSTER-MEMBER') returning id`,[user])).id;
  const terms=(await one(`insert into ${s}.membership_terms(version,title,body,status,activated_at,created_by,updated_by)
    values('v1','測試條款','同意','active',now(),$1,$1) returning id`,[t.owner_line_user_id])).id;
  const consent=await one(`select ${s}.accept_membership_terms($1,$2,'v1',true,'1990-01-01','+886912345678','測試','mr') joined`,[user,terms]);
  assert.equal(consent.joined,true);
  await query(`insert into ${s}.booking_service_types(name) values('技師項目')`);
  const service=(await one(`insert into ${s}.booking_services(title,created_by,service_type) values('項目',$1,'技師項目') returning id`,[t.owner_line_user_id])).id;
  const parts=JSON.stringify([{technicianId:tech,items:[{serviceId:service,quantity:1}]}]);
  const date=(await one("select ((now() at time zone 'Asia/Taipei')::date+2)::text date")).date;
  const create=(name,key,time)=>one(`select b.id,b.start_at::text,b.updated_at,b.roster_civil_date from ${s}.${name}($1,$2,$3,$4,$5,$6) b`,[key,mid,date,time,tech,parts]);
  await assert.rejects(create('create_group_booking_request','BOOK-legacy-closed','20:30'),/INVALID_BOOKING_SLOT/);
  const b=await create('create_group_booking_roster_base','BOOK-roster-create','20:30');
  assert.equal(b.start_at,date+' 20:30:00');
  assert.equal(b.roster_civil_date,true);
  const update=()=>one(`select b.id,b.start_at::text,b.roster_civil_date
    from ${s}.update_group_booking_roster_base($1,$2,$3,$4,$5,$6,$7,$8,$9) b`,
   [b.id,b.updated_at,user,'BOOK-roster-update',mid,date,'21:00',tech,parts]);
  assert.deepEqual(await update(),{id:b.id,start_at:date+' 21:00:00',roster_civil_date:true});
  assert.deepEqual(await update(),{id:b.id,start_at:date+' 21:00:00',roster_civil_date:true});
  await h.db.exec(migration('20261204204700_booking_roster_reservation_persistence.sql'));
  const reserve=(booking,selections,plan)=>query('select platform_private.booking_roster_persist_assignments($1,$2,$3,$4)',[t.id,booking,selections,plan]);
  await reserve(b.id,parts,[tech]);
  const reserved=await one(`select p.technician_id selected,r.technician_id allocated,r.start_at::text starts
    from ${s}.booking_participant_reservations r join ${s}.booking_participants p on p.id=r.participant_id
    where r.booking_id=$1`,[b.id]);
  assert.deepEqual(reserved,{selected:tech,allocated:tech,starts:date+' 21:00:00'});
  await query(`update ${s}.booking_settings set require_primary_technician=false`);
  const unspecified=JSON.stringify([{items:[{serviceId:service,quantity:1}]}]);
  const flexible=await one(`select b.id from ${s}.create_group_booking_roster_base('BOOK-flexible',$1,$2,'22:30',null,$3) b`,[mid,date,unspecified]);
  await reserve(flexible.id,unspecified,[tech]);
  assert.deepEqual(await one(`select p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p
    join ${s}.booking_participant_reservations r on r.participant_id=p.id where p.booking_id=$1`,[flexible.id]),
    {selected:null,allocated:tech});
  await assert.rejects(reserve(flexible.id,parts,['10000000-0000-4000-8000-000000000001']),/INVALID_BOOKING_RESERVATION/);
  assert.equal((await one("select has_function_privilege('service_role','platform_private.booking_roster_persist_assignments(uuid,uuid,jsonb,uuid[])','execute') p")).p,false);
  // Exercise the composition against the tenant tables, not a mocked RPC.
  await h.db.exec(`
    alter table ${s}.booking_services add column female_requires_female_technician boolean not null default false;
    alter table ${s}.booking_technicians add column gender text not null default 'unspecified';
    alter table ${s}.booking_technicians add column allowed_service_ids uuid[];
    alter table ${s}.booking_participants add column gender text, add column member_note text not null default '';
    alter table ${s}.booking_settings add column technician_hours_enabled boolean not null default false;
    create table platform_private.technician_schedules (tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
    create table platform_private.technician_vacations (tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
  `);
  const next=(await one('select $1::date+1 as day',[date])).day;
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null)",[t.id,tech]);
  await h.db.exec(migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for (const file of [
    '20261204204000_booking_roster_matching_primitives.sql',
    '20261204204100_booking_roster_candidate_plan.sql',
    '20261204204500_booking_roster_phone_clock.sql',
    '20261204204300_booking_roster_lock_plan.sql',
    '20261204204800_booking_roster_atomic_writers.sql',
    '20261204204900_booking_roster_benefit_bridge.sql',
    '20261204205000_booking_roster_admin_replan.sql',
    '20261204205100_booking_roster_admin_edit_bridge.sql',
  ]) await h.db.exec(migration(file));
  await query('select platform_private.install_booking_roster_atomic_writers($1,$2)',[t.id,s]);
  const atomic=(key,time,owner=mid,items=unspecified,day=next)=>one(`select b.id,b.start_at::text,b.updated_at,b.technician_id
    from ${s}.create_group_booking_roster_atomic($1,$2,$3,$4,null,$5) b`,[key,owner,day,time,items]);
  await assert.rejects(atomic('BOOK-atomic-disabled','20:00'),/BOOKING_ROSTER_DISABLED/);
  await query(`update ${s}.booking_settings set technician_hours_enabled=true`);
  const annotated=JSON.stringify([{gender:'female',memberNote:' 測試備註 ',items:[{serviceId:service,quantity:1}]}]);
  const held=await atomic('BOOK-atomic-first','20:00',mid,annotated);
  assert.deepEqual(await one(`select gender,member_note from ${s}.booking_participants where booking_id=$1`,[held.id]),
    {gender:'female',member_note:'測試備註'});
  assert.equal(held.technician_id,null);
  assert.equal(await atomic('BOOK-atomic-first','00:00').then(x=>x.id),held.id);
  const other='10000000-0000-4000-8000-000000000009';
  await assert.rejects(atomic('BOOK-atomic-first','20:00',other),/REQUEST_ID_CONFLICT/);
  await assert.rejects(atomic('BOOK-atomic-second','20:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  const move=(expected,owner=mid,key='BOOK-atomic-move')=>one(`select b.id,b.start_at::text,b.updated_at
    from ${s}.update_group_booking_roster_atomic($1,$2,$3,$4,$5,$6,'21:30',null,$7) b`,
    [held.id,expected,user,key,owner,next,unspecified]);
  await assert.rejects(move(held.updated_at,other),/BOOKING_NOT_EDITABLE/);
  await assert.rejects(move('2001-01-01'),/BOOKING_CONFLICT/);
  const moved=await move(held.updated_at);
  assert.match(moved.start_at,/ 21:30:00$/);
  assert.deepEqual(await move(held.updated_at),moved);
  assert.equal((await one(`select r.start_at::text from ${s}.booking_participant_reservations r where r.booking_id=$1 and r.is_active`,[held.id])).start_at,moved.start_at);
  assert.ok(await atomic('BOOK-atomic-after-move','20:00'));
  await h.db.exec(`alter table ${s}.bookings add column reminder_enabled boolean not null default false,
    add column reminder_time time not null default '18:00'`);
  for(const name of ['create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2','update_booking_bundle_with_benefits_reminder','create_friend_booking_with_reminder']){
   const sql=migration('20261031090000_member_booking_reminder_choice.sql').match(
    new RegExp('create or replace function public[.]'+name+'[(][\\s\\S]+?end [$]reminder_wrapper[$];'))[0];
   await h.db.exec(sql.replaceAll('public.',s+'.'));
   if(name.startsWith('update_'))await h.db.exec(sql);
  }
  await query('select platform_private.install_booking_roster_benefit_bridge($1,$2)',[t.id,s]);
  await h.db.exec(migration('20261205164540_member_booking_edit_comparison.sql').split('do $rollout$')[0]);
  await query('select platform_private.install_member_booking_edit_comparison($1)',[s]);
  await query('select platform_private.install_member_booking_edit_comparison($1)',[s]); // rollout replay
  await query("select platform_private.install_member_booking_edit_comparison('public')");
  const clonedScope=(await one(`select replace(pg_get_functiondef(
    'public.update_group_booking_with_benefits_reminder_v2(uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb,boolean,time)'::regprocedure
   ),'public.',$1||'.') def`,[s])).def;
  assert.ok(clonedScope.includes("member_booking_edit_previous(split_part('"+s+".bookings'"));
  assert.ok(clonedScope.includes("member_booking_edit_store(split_part('"+s+".bookings'"));


  const memberBooking=(key,slot,benefits='[]',reminder=true)=>one(`select b.id,b.start_at::text,b.reminder_enabled,b.updated_at
    from ${s}.create_group_booking_with_benefits_reminder_v2($1,$2,$3,$4,$5,'','member',null,null,null,$6,$7,'18:00') b`,
    [key,mid,next,slot,parts,benefits,reminder]);
  await assert.rejects(memberBooking('BOOK-roster-benefit','19:00','{}'),/INVALID_BOOKING_BENEFITS/);
  assert.equal((await one(`select count(*)::int n from ${s}.bookings where request_id='BOOK-roster-benefit'`)).n,0);
  const wrapped=await memberBooking('BOOK-roster-benefit','19:00');
  assert.equal(wrapped.reminder_enabled,true);
  assert.match(wrapped.start_at,/ 19:00:00$/);
  assert.deepEqual(await memberBooking('BOOK-roster-benefit','19:00'),wrapped);
  await assert.rejects(memberBooking('BOOK-roster-benefit','19:00','[]',false),/REQUEST_ID_CONFLICT/);
  const wrappedMove=await one(`select b.id,b.start_at::text,b.reminder_enabled from ${s}.update_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,'BOOK-roster-move-benefit',$4,$5,'22:30',$6,'','member',null,null,null,'[]',false,'18:00') b`,
    [wrapped.id,wrapped.updated_at,user,mid,next,unspecified]);
  assert.deepEqual(wrappedMove,{id:wrapped.id,start_at:moved.start_at.replace('21:30','22:30'),reminder_enabled:false});
  const editedAudit=await one(`select id,metadata->'memberEditComparisonV1' as comparison
    from ${s}.booking_audit_events where target_type='booking' and target_id=$1::text
     and action='BOOKING_UPDATED' and actor_role='member' and result='success'
    order by id desc limit 1`,[wrapped.id]);
  assert.ok(editedAudit?.id,'the real member edit has a completed audit');
  assert.ok(editedAudit.comparison,'the confirmed member edit audit must freeze both sides');
  assert.match(editedAudit.comparison.before.startAt,/19:00/);
  assert.match(editedAudit.comparison.after.startAt,/22:30/);
  assert.equal(editedAudit.comparison.before.participants.length,1);
  assert.equal(editedAudit.comparison.after.participants.length,1);
  assert.doesNotMatch(JSON.stringify(editedAudit.comparison),/lineUserId|memberId|phone/i);
  const editKey=`${wrapped.id}:modified:${editedAudit.id}`;
  const notice=await one('select platform_private.member_booking_edit_line($1,$2,$3) message',[s,wrapped.id,editKey]);
  assert.match(notice.message,/【原預約】[\s\S]*19:00[\s\S]*【修改後預約】[\s\S]*22:30/);
  const projected=await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,wrapped.id]);
  assert.equal(projected.value.available,true);
  assert.deepEqual(projected.value.before,editedAudit.comparison.before);
  assert.deepEqual(projected.value.after,editedAudit.comparison.after);
  assert.equal((await one('select platform_private.member_booking_edit_line($1,$2,$3) message',[s,held.id,editKey])).message,null);
  const editAgain=(req,stamp,actor=user)=>one(`select b.id,b.updated_at from ${s}.update_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,$4,$5,$6,'22:30',$7,'改單備註','member',null,null,null,'[]',false,'18:00') b`,
    [wrapped.id,stamp,actor,req,mid,next,unspecified]);
  const moveVersion=(await one(`select updated_at from ${s}.bookings where id=$1`,[wrapped.id])).updated_at;
  const changed=await editAgain('BOOK-roster-move-note',moveVersion);
  assert.equal((await editAgain('BOOK-roster-move-note',moveVersion)).id,changed.id);
  const latest=(await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,wrapped.id])).value;
  assert.equal(latest.after.note,'改單備註');
  assert.deepEqual(latest.before,editedAudit.comparison.after);
  assert.equal((await one('select platform_private.member_booking_edit_line($1,$2,$3) message',[s,wrapped.id,editKey])).message,notice.message);
  await assert.rejects(editAgain('BOOK-roster-conflicting-note',wrapped.updated_at),/BOOKING_CONFLICT/);
  assert.deepEqual((await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,wrapped.id])).value,latest);
  const futureBeforeRollback=(await one(`select start_at::text,updated_at from ${s}.bookings where id=$1`,[wrapped.id]));
  const tomorrow=(await one("select ((now() at time zone 'Asia/Taipei')::date+1)::text as day")).day;
  await assert.rejects(query(`select b.id from ${s}.update_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,'BOOK-roster-rollback-frozen',$4,$5,'20:00',$6,'不應保存','member',null,null,null,'[]',true,'00:00') b`,
    [wrapped.id,futureBeforeRollback.updated_at,user,mid,tomorrow,unspecified]),/REMINDER_TIME_PASSED/);
  assert.deepEqual(await one(`select start_at::text,updated_at from ${s}.bookings where id=$1`,[wrapped.id]),futureBeforeRollback);
  assert.deepEqual((await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,wrapped.id])).value,latest);

  const legacyDay=(await one('select $1::date+2 as day',[next])).day;
  await query(`update ${s}.booking_settings set technician_hours_enabled=false`);
  const legacyItems=JSON.stringify([{serviceId:service,quantity:1},{serviceId:"00000000-0000-4000-8000-000000000010",quantity:1}]);
  const legacyEdit=await one(`select b.id,b.updated_at from ${s}.create_booking_bundle_request(
    'BOOK-legacy-member-edit',$1,$2,'10:00',$3,'單人舊備註') b`,[mid,legacyDay,legacyItems]);
  await query(`select b.id from ${s}.update_booking_bundle_with_benefits_reminder($1,$2,$3,
    'BOOK-legacy-edited',$4,$5,'11:00',$6,'單人新備註','[]',false,'18:00') b`,
    [legacyEdit.id,legacyEdit.updated_at,user,mid,legacyDay,legacyItems]);
  const legacyComparison=(await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,legacyEdit.id])).value;
  assert.match(legacyComparison.before.startAt,/10:00/);
  assert.match(legacyComparison.after.startAt,/11:00/);
  assert.equal(legacyComparison.before.participants[0].items[0].title,'項目');
  assert.equal(legacyComparison.before.note,'單人舊備註');
  assert.equal(legacyComparison.after.note,'單人新備註');
  await query(`update ${s}.booking_settings set technician_hours_enabled=true`);
  await query(`update ${s}.booking_settings set max_party_size=2`);
  const partner=(await one(`insert into ${s}.booking_technicians(name) values('06') returning id`)).id;
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null)",[t.id,partner]);
  const twoPeople=JSON.stringify([{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]},
    {gender:'female',technicianId:partner,memberNote:'一起來',items:[{serviceId:service,quantity:1}]}]);
  const multi=await one(`select b.id,b.updated_at from ${s}.create_group_booking_with_benefits_reminder_v2(
    'BOOK-roster-compare-two',$1,$2,'19:00',$3,'','member',null,null,null,'[]',false,'18:00') b`,[mid,legacyDay,twoPeople]);
  await query(`select b.id from ${s}.update_group_booking_with_benefits_reminder_v2($1,$2,$3,
    'BOOK-roster-compare-one',$4,$5,'21:00',$6,'','member',null,null,null,'[]',false,'18:00') b`,
    [multi.id,multi.updated_at,user,mid,legacyDay,parts]);
  const multiComparison=(await one('select platform_private.member_booking_edit_comparison($1,$2,null) value',[s,multi.id])).value;
  assert.deepEqual(multiComparison.before.participants.map(p=>p.technician),['技師','06']);
  assert.equal(multiComparison.before.participants[1].note,'一起來');
  assert.deepEqual(multiComparison.after.participants.map(p=>p.technician),['技師']);
  await query(`delete from platform_private.technician_schedules where tenant_id=$1 and technician_id=$2`,[t.id,partner]);
  await query(`update ${s}.booking_settings set max_party_size=1`);

  // Use the real projection definitions with an isolated stand-in for an
  // already verified delivery route. Reviewer, notify-only and foreign claims
  // differ before the comparison layer is invoked and must remain distinct.
  await h.db.exec(migration('20261120114500_frontdesk_line_booking_details.sql'));
  const sharedDefinition=migration('20261205163150_frontdesk_edit_notice_comparison.sql').match(
    /create or replace function platform_private\.shared_frontdesk_review_message[\s\S]+?\$fn\$;/)[0];
  await h.db.exec(sharedDefinition);
  const reviewer='U'+'4'.repeat(32),notifyOnly='U'+'5'.repeat(32),borrowed='U'+'6'.repeat(32);
  await h.db.exec(`create function public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer) returns jsonb
    language sql as $$select jsonb_build_object('allowed',$1='${t.id}'::uuid and $2 not like 'DENIED%',
      'permissionMode',case when $2='${notifyOnly}' then 'notify_only' else 'review' end,
      'mode',case when $2='${borrowed}' then 'borrowed' else 'custom' end)$$;`);
  const wiring=migration('20261205164540_member_booking_edit_comparison.sql').split('do $projection$')[1];
  await h.db.exec('do $projection$'+wiring);
  await h.db.exec('do $projection$'+wiring);
  const web=(id)=>one('select platform_private.frontdesk_booking_json($1,$2) value',[s,id]);
  assert.deepEqual((await web(wrapped.id)).value.memberEditComparison,latest);
  assert.deepEqual((await web(held.id)).value.memberEditComparison,{available:false},'legacy modification has no fabricated side');
  const shared=(await one('select platform_private.shared_frontdesk_review_message($1,$2,$3) line',[s,wrapped.id,editKey])).line;
  assert.equal(shared,notice.message,'shared reviewer sees the matching event, not the latest live booking');
  const oldAudit=(await one(`select max(id) id from ${s}.booking_audit_events where target_id=$1::text and action='BOOKING_UPDATED'`,[held.id])).id;
  assert.match((await one('select platform_private.shared_frontdesk_review_message($1,$2,$3) line',[s,held.id,`${held.id}:modified:${oldAudit}`])).line,/未保留原預約資料/);
  await query(`alter table ${s}.notice_outbox drop constraint notice_outbox_channel_check`);

  const enqueueClaim=(actor,key=editKey)=>one(`insert into ${s}.notice_outbox(booking_id,event_key,recipient,channel,message_text,status,attempt_count,next_attempt_at)
    values($1,$2,$3,'frontdesk','原有管理端通知','sending',1,now()+interval '5 minutes') returning id`,[wrapped.id,key,actor]).then(row=>row.id);
  const lease=await enqueueClaim(reviewer);
  const claim=(tenant,actor,attempt,outboxId=lease)=>one('select public.platform_frontdesk_notification_claim_route($1,$2,$3,$4) value',
    [tenant,actor,outboxId,attempt]).then(row=>row.value);
  assert.equal((await claim(t.id,reviewer,1)).memberBookingEditMessage,notice.message);
  assert.equal((await claim(t.id,reviewer,2)).memberBookingEditMessage,undefined);
  assert.equal((await claim(crypto.randomUUID(),reviewer,1)).memberBookingEditMessage,undefined);
  const notifyContext=await claim(t.id,notifyOnly,1,await enqueueClaim(notifyOnly));
  assert.equal(notifyContext.memberBookingEditEvent,true);
  assert.equal(notifyContext.memberBookingEditMessage,undefined);
  const borrowedContext=await claim(t.id,borrowed,1,await enqueueClaim(borrowed));
  assert.equal(borrowedContext.memberBookingEditEvent,undefined);
  assert.equal(borrowedContext.memberBookingEditMessage,undefined);
  assert.equal((await claim(t.id,'DENIED',1)).allowed,false);
  const adminAudit=(await one(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result)
    values($2,'admin','BOOKING_ITEMS_UPDATED','booking',$1::text,'success') returning id`,[wrapped.id,reviewer])).id;
  const adminKey=`${wrapped.id}:modified:${adminAudit}`;
  const adminContext=await claim(t.id,reviewer,1,await enqueueClaim(reviewer,adminKey));
  assert.equal(adminContext.memberBookingEditEvent,undefined);
  assert.equal((await one('select platform_private.shared_frontdesk_review_message($1,$2,$3) line',[s,wrapped.id,adminKey])).line,'原有管理端通知');
  assert.equal((await one("select has_function_privilege('authenticated','public.platform_frontdesk_notification_claim_route(uuid,text,uuid,integer)','execute') allowed")).allowed,false);





  const friendUser='U'+'7'.repeat(32);
  const friend=(await one(`insert into ${s}.members(line_user_id,member_code)
    values($1,'ROSTER-FRIEND') returning id`,[friendUser])).id;
  assert.equal((await one(`select ${s}.accept_membership_terms($1,$2,'v1',true,'1990-01-01','+886912345679','友人','ms') joined`,[friendUser,terms])).joined,true);
  const makeFriendBooking=()=>one(`select b.id,b.member_id,b.service_recipient_member_id,b.reminder_enabled
    from ${s}.create_friend_booking_with_reminder($1,'ROSTER-FRIEND','BOOK-roster-friend',$2,'19:00',$3,
      '','member',null,null,null,'[]',true,'18:00') b`,[user,next,parts]);
  await assert.rejects(makeFriendBooking(),/FRIEND_ACCEPTED_REQUIRED/);
  await query(`insert into ${s}.member_friendships(member_a,member_b,requested_by,status)
     values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid),$1,'accepted')`,[mid,friend]);
  const friendBooking=await makeFriendBooking();
  assert.equal(friendBooking.member_id,mid);
  assert.equal(friendBooking.service_recipient_member_id,friend);
  assert.equal(friendBooking.reminder_enabled,true);
  assert.deepEqual(await makeFriendBooking(),friendBooking);
  const replan=(kind, edits)=>one('select * from platform_private.booking_roster_admin_replan($1,$2,$3,$4)',
    [t.id,friendBooking.id,kind,JSON.stringify(edits)]);
  assert.deepEqual((await replan('technicians',[{position:1,technicianId:null}])).technician_plan,[tech]);
  assert.deepEqual((await replan('items',[{position:1,items:[{serviceId:service,quantity:1}]}])).technician_plan,[tech]);
  const frozen=await one(`select i.unit_duration_minutes as minutes from ${s}.booking_participant_items i
     join ${s}.booking_participants p on p.id=i.participant_id where p.booking_id=$1`,[friendBooking.id]);
  await query(`update ${s}.booking_services set duration_minutes=90 where id=$1`,[service]);
  const grandfathered=await replan('technicians',[{position:1,technicianId:tech}]);
  assert.deepEqual(grandfathered.technician_plan,[tech]);
  assert.equal(grandfathered.selections[0].items[0].unitDurationMinutes,frozen.minutes);
  await query(`update ${s}.booking_services set is_active=false where id=$1`,[service]);
  assert.deepEqual((await replan('technicians',[{position:1,technicianId:tech}])).technician_plan,[tech]);
  await assert.rejects(replan('items',[{position:1,items:[{serviceId:service,quantity:1}]}]),/BOOKING_SERVICE_DISABLED|BOOKING_TECHNICIAN_UNAVAILABLE/);
  await query(`update ${s}.booking_services set is_active=true where id=$1`,[service]);
  await assert.rejects(replan('items',[{position:1,items:[{serviceId:service,quantity:1}]}]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await query(`update ${s}.booking_services set duration_minutes=$2 where id=$1`,[service,frozen.minutes]);
  await assert.rejects(replan('technicians',[{position:2,technicianId:tech}]),/INVALID_BOOKING_PARTICIPANTS/);
  await assert.rejects(replan('technicians',[{position:1,technicianId:other}]),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.equal((await one("select has_function_privilege('service_role','platform_private.booking_roster_admin_replan(uuid,uuid,text,jsonb)','execute') p")).p,false);
  assert.deepEqual(await makeFriendBooking(),friendBooking);
  // The October fixture predates the existing phone guard. Apply the real
  // guard before asserting that the new provisioning wrapper composes it.
  const phoneGuard=migration('20261029194400_admin_phone_overlapping_booking.sql')
    .match(/create or replace function public\.booking_guard_phone_time_conflict\(\)[\s\S]+?\$guard\$;/)[0];
  await h.db.exec(phoneGuard.replaceAll('public.',s+'.'));
  await h.db.exec(migration('20261204205200_booking_roster_write_provisioning.sql'));
  const wrapper=await one("select has_function_privilege('service_role','public.platform_provision_business_before_roster_writers(uuid)','execute') p");
  assert.equal(wrapper.p,false);
  assert.equal((await one(`select technician_hours_enabled from ${s}.booking_settings`)).technician_hours_enabled,true);
  await query(`update ${s}.booking_settings set technician_hours_enabled=false`);
  const legacy=await memberBooking('BOOK-legacy-unchanged','15:30', '[]', false);
  const originalClock=await one(`select roster_civil_date from ${s}.bookings where id=$1`,[legacy.id]);
  assert.equal(originalClock.roster_civil_date,false);
  await assert.rejects(memberBooking('BOOK-legacy-cutoff','21:00','[]',false),/INVALID_BOOKING_SLOT/);
  await query(`update ${s}.booking_settings set technician_hours_enabled=true`);

  const version=(await one(`select updated_at from ${s}.bookings where id=$1`,[friendBooking.id])).updated_at;
  const adminWrite=(kind,actor,expected,edits)=>one(`select b.id,b.updated_at,b.technician_id
    from ${s}.admin_update_booking_participant_${kind}_request($1,$2,$3,$4) b`,
    [friendBooking.id,expected,actor,JSON.stringify(edits)]);
  await assert.rejects(adminWrite('technicians',user,version,[{position:1,technicianId:null}]),/ADMIN_REQUIRED/);
  await query(`update ${s}.booking_services set is_active=false where id=$1`,[service]);
  const edited=await adminWrite('technicians',t.owner_line_user_id,version,[{position:1,technicianId:null}]);
  await query(`update ${s}.booking_services set is_active=true where id=$1`,[service]);
  assert.equal(edited.technician_id,null);
  const heldAfterEdit=()=>one(`select p.technician_id selected,r.technician_id allocated
    from ${s}.booking_participants p join ${s}.booking_participant_reservations r on r.participant_id=p.id
    where p.booking_id=$1 and r.is_active`,[friendBooking.id]);
  assert.deepEqual(await heldAfterEdit(),{selected:null,allocated:tech});
  await adminWrite('items',t.owner_line_user_id,edited.updated_at,[{position:1,items:[{serviceId:service,quantity:1}]}]);
  assert.deepEqual(await heldAfterEdit(),{selected:null,allocated:tech});
  const atomicPermission=await one("select has_function_privilege('service_role',$1,'execute') p",
    [`${s}.create_group_booking_roster_atomic(text,uuid,date,time,uuid,jsonb,text,text,text,text,text)`]);
  assert.equal(atomicPermission.p,false);
  const permission=await one("select has_function_privilege('service_role',$1,'execute') p",[`${s}.create_group_booking_roster_base(text,uuid,date,time,uuid,jsonb,text,text,text,text,text)`]);
  assert.equal(permission.p,false);
  await h.db.exec(migration('20261205163171_onsite_booking_roster_persistence.sql'));
  await h.db.exec(migration('20261205163174_release_old_onsite_capacity_holds.sql'));
  assert.equal((await one(`select is_active from ${s}.booking_participant_reservations where booking_id=$1`,[flexible.id])).is_active,false);
  assert.equal((await one(`select is_active from ${s}.booking_participant_reservations where booking_id=$1`,[b.id])).is_active,true);
  await assert.rejects(reserve(flexible.id,unspecified,[tech]),/INVALID_BOOKING_RESERVATION/,
    'a fabricated concrete plan cannot reserve onsite capacity');
  await reserve(flexible.id,unspecified,[null]);
  assert.deepEqual(await one(`select p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p
    left join ${s}.booking_participant_reservations r on r.participant_id=p.id and r.is_active where p.booking_id=$1`,[flexible.id]),
    {selected:null,allocated:null});
  await reserve(b.id,parts,[tech]);
  assert.equal((await one(`select count(*)::int n from ${s}.booking_participant_reservations where booking_id=$1 and is_active`,[b.id])).n,1);
  await h.db.exec(migration('20261205163170_onsite_booking_roster_capacity.sql'));
  const at='21:30';
  const named=await atomic('BOOK-new-named',at,mid,parts);
  const onsiteA=await atomic('BOOK-onsite-new-a',at);
  const onsiteB=await atomic('BOOK-onsite-new-b',at);
  assert.notEqual(onsiteA.id,onsiteB.id);
  assert.equal((await one(`select count(*)::int n from ${s}.booking_participant_reservations
     where booking_id=any($1::uuid[]) and is_active`,[[onsiteA.id,onsiteB.id]])).n,0);
  assert.equal((await one(`select count(*)::int n from ${s}.booking_participant_reservations where booking_id=$1 and is_active`,[named.id])).n,1);
  await assert.rejects(atomic('BOOK-new-named-conflict',at,mid,parts),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  await h.db.exec(migration('20261205164532_member_onsite_female_policy.sql'));
  const female=JSON.stringify([{gender:'female',items:[{serviceId:service,quantity:1}]}]);
  const male=JSON.stringify([{gender:'male',items:[{serviceId:service,quantity:1}]}]);
  await assert.rejects(atomic('BOOK-unrestricted-female-onsite',at,mid,female),/BOOKING_ONSITE_UNAVAILABLE/);
  await query(`update ${s}.booking_services set female_requires_female_technician=true where id=$1`,[service]);
  await assert.rejects(atomic('BOOK-restricted-male-onsite',at,mid,male),/BOOKING_ONSITE_UNAVAILABLE/);
  const allowed=await atomic('BOOK-restricted-female-onsite',at,mid,female);
  assert.equal(allowed.technician_id,null);
  assert.equal((await one(`select count(*)::int n from ${s}.booking_participant_reservations where booking_id=$1 and is_active`,[allowed.id])).n,0);
  await query(`update ${s}.booking_settings set allow_member_onsite_female=false`);
  await assert.rejects(atomic('BOOK-female-onsite-now-closed',at,mid,female),/BOOKING_ONSITE_UNAVAILABLE/);
  assert.equal((await atomic('BOOK-restricted-female-onsite',at,mid,female)).id,allowed.id,'committed replay is returned without a new allocation');
  await assert.rejects(one(`select ${s}.update_group_booking_roster_atomic($1,$2,$3,'BOOK-onsite-update-closed',$4,$5,'21:30',null,$6)`,
    [allowed.id,allowed.updated_at,user,mid,next,female]),/BOOKING_ONSITE_UNAVAILABLE/);
  assert.equal((await one(`select request_id from ${s}.bookings where id=$1`,[allowed.id])).request_id,'BOOK-restricted-female-onsite');
  const clearDay=(await one('select $1::date+1 as day',[next])).day;
  const namedStillAllowed=await atomic('BOOK-closed-named-guest','19:00',mid,JSON.stringify([{technicianId:tech,gender:'male',items:[{serviceId:service,quantity:1}]}]),clearDay);
  assert.equal(namedStillAllowed.technician_id,tech);
  // Reprovisioning an existing tenant leaves the saved toggle and guard intact.
  await query('select platform_private.install_booking_roster_atomic_writers($1,$2)',[t.id,s]);
  assert.equal((await one(`select allow_member_onsite_female from ${s}.booking_settings`)).allow_member_onsite_female,false);
  await assert.rejects(atomic('BOOK-reprovisioned-female-onsite',at,mid,female),/BOOKING_ONSITE_UNAVAILABLE/);
  await h.db.exec(migration('20261205164537_member_onsite_general_policy.sql'));
  assert.deepEqual(await one(`select allow_member_onsite_female,allow_member_onsite_general from ${s}.booking_settings`),
    {allow_member_onsite_female:false,allow_member_onsite_general:false});
  await assert.rejects(atomic('BOOK-regular-onsite-off',at,mid,male),/BOOKING_ONSITE_UNAVAILABLE/);
  await query(`update ${s}.booking_settings set allow_member_onsite_general=true`);
  const generalOnly=await atomic('BOOK-regular-onsite-on',at,mid,male);
  assert.equal(generalOnly.technician_id,null);
  await assert.rejects(atomic('BOOK-general-not-female-bypass',at,mid,female),/BOOKING_ONSITE_UNAVAILABLE/);
  await query(`update ${s}.booking_settings set allow_member_onsite_female=true`);
  assert.equal((await atomic('BOOK-both-on-female',at,mid,female)).technician_id,null);
  assert.equal((await atomic('BOOK-both-on-general',at,mid,male)).technician_id,null);
  await query(`update ${s}.booking_settings set allow_member_onsite_general=false`);
  assert.equal((await atomic('BOOK-female-on-general-off',at,mid,female)).technician_id,null);
  await assert.rejects(atomic('BOOK-female-not-general-bypass',at,mid,male),/BOOKING_ONSITE_UNAVAILABLE/);
  assert.equal((await atomic('BOOK-regular-onsite-on',at,mid,male)).id,generalOnly.id);
  await query('select platform_private.install_booking_roster_atomic_writers($1,$2)',[t.id,s]);
  assert.equal((await atomic('BOOK-dual-reprovisioned-female',at,mid,female)).technician_id,null);
  await assert.rejects(atomic('BOOK-dual-reprovisioned-general',at,mid,male),/BOOKING_ONSITE_UNAVAILABLE/);

  // Member opt-out uses a separate trusted writer and retains the actual named allocation.
  await h.db.exec(`create table if not exists platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
    create table if not exists platform_private.admin_qualifications(applicant_line_user_id text,status text);
    insert into platform_private.admin_qualifications select distinct owner_line_user_id,'approved' from platform_private.tenants;
    alter table ${s}.members add column if not exists booking_require_primary_technician boolean;
    alter table ${s}.members add column if not exists booking_allowed_technician_ids uuid[]`);
  await h.db.exec(migration('20261205164400_member_suspended_technician_roster.sql').split('-- The Edge adapter')[0]);
  await h.db.exec(migration('20261224006100_member_optional_date_projection.sql'));
  await h.db.exec(migration('20261224006200_member_optional_booking_plan.sql'));
  await h.db.exec(migration('20261224006300_member_optional_booking_writers.sql'));
  await query(`update ${s}.booking_settings set primary_technician_id=$1,require_primary_technician=true`,[partner]);
  await query(`update ${s}.members set booking_require_primary_technician=false,booking_allowed_technician_ids=array[$1::uuid] where id=$2`,[tech,mid]);
  const optionalDay=(await one('select $1::date+5 as day',[next])).day;
  const optionalParts=JSON.stringify([{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]}]);
  const optional=(key,slot)=>one(`select b.id,b.updated_at,b.technician_id,b.start_time::text from ${s}.create_group_booking_with_benefits_reminder_v2(
    $1,$2,$3,$4,$5,'','member',null,null,null,'[]',false,'18:00') b`,[key,mid,optionalDay,slot,optionalParts]);
  const optionalBooking=await optional('BOOK-optional-roster','19:00');
  assert.equal(optionalBooking.technician_id,tech);
  assert.deepEqual(await one(`select p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p
    join ${s}.booking_participant_reservations r on r.participant_id=p.id and r.is_active where p.booking_id=$1`,[optionalBooking.id]),{selected:tech,allocated:tech});
  assert.equal((await optional('BOOK-optional-roster','19:00')).id,optionalBooking.id);
  await assert.rejects(optional('BOOK-optional-roster-conflict','19:00'),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_SLOT_TAKEN/);
  const optionalUpdate=await one(`select b.id,b.technician_id,b.start_time::text from ${s}.update_group_booking_with_benefits_reminder_v2($1,$2,$3,
    'BOOK-optional-roster-edit',$4,$5,'20:30',$6,'','member',null,null,null,'[]',false,'18:00') b`,[optionalBooking.id,optionalBooking.updated_at,user,mid,optionalDay,optionalParts]);
  assert.equal(optionalUpdate.technician_id,tech);assert.equal(optionalUpdate.start_time,'20:30:00');
  await query(`update ${s}.booking_settings set primary_technician_id=$1,max_party_size=2,allow_member_onsite_general=true`,[tech]);
  await query("insert into platform_private.technician_schedules values($1,$2,'19:00','23:30',null)",[t.id,partner]);
  const guestDay=(await one('select $1::date+1 as day',[optionalDay])).day;
  const guestParts=JSON.stringify([{gender:'male',technicianId:tech,items:[{serviceId:service,quantity:1}]},{gender:'male',technicianId:null,items:[{serviceId:service,quantity:1}]}]);
  const guest=await one(`select b.id from ${s}.create_group_booking_with_benefits_reminder_v2('BOOK-optional-primary-guest',$1,$2,'19:00',$3,'','member',null,null,null,'[]',false,'18:00') b`,[mid,guestDay,guestParts]);
  const guestAssignments=(await query(`select p.technician_id selected,r.technician_id allocated from ${s}.booking_participants p left join ${s}.booking_participant_reservations r on r.participant_id=p.id and r.is_active where p.booking_id=$1 order by p.position`,[guest.id])).rows;
  assert.equal(guestAssignments[0].allocated,tech);assert.equal(guestAssignments[1].selected,null);assert.equal(guestAssignments[1].allocated,null,'onsite remains unassigned until actual arrangement');
  await query(`update ${s}.booking_settings set primary_technician_id=$1,max_party_size=1,allow_member_onsite_general=false`,[partner]);
  await query(`update ${s}.members set booking_require_primary_technician=true where id=$1`,[mid]);
  await assert.rejects(optional('BOOK-required-again','19:00'),/BOOKING_TECHNICIAN_UNAVAILABLE|BOOKING_PRIMARY/);
  assert.equal((await one(`select require_primary_technician from ${s}.booking_settings where id=1`)).require_primary_technician,true);



 } finally {await h.db.close();}
});

test('collective leave requires a nonempty active roster and covers every portion of the business day',async()=>{
 const db=new PGlite();
 try{
  const tenant='10000000-0000-4000-8000-000000000101',other='10000000-0000-4000-8000-000000000102';
  const a='10000000-0000-4000-8000-000000000103',b='10000000-0000-4000-8000-000000000104',c='10000000-0000-4000-8000-000000000105';
  const s='business_'+tenant.replaceAll('-',''),d='2030-12-01',next='2030-12-02';
  await db.exec(`
   create schema platform_private;create schema ${s};create role anon;create role authenticated;create role service_role;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,expires_at timestamptz,features jsonb,owner_line_user_id text);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings(id int,work_start_time time,work_end_time time,technician_hours_enabled bool,require_primary_technician bool);
   create table ${s}.booking_technicians(id uuid primary key,is_active bool,allowed_service_ids uuid[]);
   create table ${s}.booking_services(id uuid,is_active bool,deleted_at text);
   create function public.platform_admin_booking_primary_technician_leave_calendar(uuid,date,date) returns jsonb
    language sql as $$select '[{"startDate":"2030-12-01","endDate":"2030-12-01","displayName":"never expose"}]'::jsonb$$;
   insert into platform_private.tenants values('${tenant}','${s}','active',null,'{"booking":true}','owner');
   insert into platform_private.admin_qualifications values('owner','approved');
   insert into ${s}.booking_settings values(1,'09:00','19:00',false,false);
   insert into ${s}.booking_technicians values('${a}',true,null),('${b}',true,null),('${c}',true,'{}');
  `);
  await db.exec(migration('20261205113000_booking_all_technicians_leave_dates.sql'));
  const get=async(id=tenant)=>(await db.query('select public.platform_member_booking_technician_closed_dates($1,$2,$3) v',[id,d,next])).rows[0].v;
  const leave=async(id,tech,day)=>db.query('insert into platform_private.technician_vacations values($1,$2,$3,$3,null)',[id,tech,day]);
  assert.deepEqual(await get(),{primaryDates:[],allDates:[]});
  await leave(tenant,a,d);await leave(other,b,d);
  assert.deepEqual((await get()).allDates,[],'one working technician or foreign vacation does not hide a date');
  await leave(tenant,b,d);
  assert.deepEqual((await get()).allDates,[d],'a technician explicitly offering no services does not retain the card');
  assert.deepEqual((await get(other)).allDates,[]);
  await db.exec(`update ${s}.booking_settings set work_start_time='19:00',work_end_time='02:00'`);
  assert.deepEqual((await get()).allDates,[],'the uncovered overnight portion retains the date');
  await leave(tenant,a,next);await leave(tenant,b,next);
  assert.deepEqual((await get()).allDates,[d]);
  await db.exec(`update ${s}.booking_settings set technician_hours_enabled=true`);
  assert.deepEqual((await get()).allDates,[],'empty roster with no configured shift is not proof of collective leave');
  await db.query("insert into platform_private.technician_schedules values($1,$2,'19:00','02:00',null)",[tenant,a]);
  assert.deepEqual((await get()).allDates,[d,next],'roster mode uses civil dates');
  await db.exec(`update ${s}.booking_settings set require_primary_technician=true`);
  assert.deepEqual(await get(),{primaryDates:[d],allDates:[]});
  assert.equal((await db.query("select has_function_privilege('anon','public.platform_member_booking_technician_closed_dates(uuid,date,date)','execute') yes")).rows[0].yes,false);
 } finally {await db.close();}
});

test('merchant roster clock migrates from a common primary boundary to per-day optional-primary ranges',async()=>{
 const db=new PGlite();
 try{
  const tid='10000000-0000-4000-8000-000000000011',empty='10000000-0000-4000-8000-000000000012';
  const disabled='10000000-0000-4000-8000-000000000013',disabledSchema='business_'+disabled.replaceAll('-','');
  const owner='U'+'1'.repeat(32),s='business_'+tid.replaceAll('-',''),emptySchema='business_'+empty.replaceAll('-','');
  const a='10000000-0000-4000-8000-000000000021',b='10000000-0000-4000-8000-000000000022';
  const service='10000000-0000-4000-8000-000000000033';
  const shifts=migration('20261204161000_technician_line_portal.sql').match(
   /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0];
  await db.exec(`
   create schema platform_private; create schema ${s};create schema ${emptySchema};create schema ${disabledSchema};create role anon;create role authenticated;create role service_role;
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



 } finally{await db.close();}
});

test('member roster omits a personally suspended technician, not an unlinked or LINE-migration technician',async()=>{
 const db=new PGlite();
 const uid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const [tenant,other,a,b,c,d,e]=[10,11,20,21,22,23,24].map(uid);
 const s='business_'+tenant.replaceAll('-','');
 try {
  await db.exec(`
    create schema platform_private; create schema ${s};
    create role anon; create role authenticated; create role service_role;
    create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
    create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean not null);
    create table ${s}.booking_technicians(id uuid primary key,name text,is_active bool,sort_order int,
      gender text,allowed_service_ids uuid[],created_at timestamptz,updated_at timestamptz);
    insert into platform_private.tenants values
      ('${tenant}','${s}','active','{"booking":true}',null),
      ('${other}','${s}','active','{"booking":true}',null);
    insert into ${s}.booking_technicians
      select x,'技師 '||n,n<>4,n,'female',null,now(),now()
      from unnest(array['${a}','${b}','${c}','${d}','${e}']::uuid[]) with ordinality as r(x,n);
    insert into platform_private.technician_applications values
      ('${other}','${b}','suspended',false),
      ('${tenant}','${a}','suspended',false),
      ('${tenant}','${c}','suspended',true),
      ('${tenant}','${d}','suspended',false);
  `);
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql'));
  const list=async id=>{
   const {rows}=await db.query('select public.platform_member_booking_active_technicians($1) v',[id]);
   return rows[0].v.map(row=>row.id);
  };
  assert.deepEqual(await list(tenant),[b,c,e]);
  assert.deepEqual(await list(other),[],'a tenant cannot project another schema');
  await db.exec(`update platform_private.technician_applications set status='approved' where tenant_id='${tenant}'`);
  assert.deepEqual(await list(tenant),[a,b,c,e],'reapproval preserves manual roster inactivity');
  const acl=await db.query(`select has_function_privilege('authenticated',
    'public.platform_member_booking_active_technicians(uuid)','execute') v`);
  assert.equal(acl.rows[0].v,false);
 } finally {await db.close();}
});

test('member reminder contracts roll back new assignments after suspension but preserve old bookings and replay',async()=>{
 const db=new PGlite();
 const uid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
 const [tenant,a,b,m]=[10,20,21,30].map(uid);
 const s='business_'+tenant.replaceAll('-','');
 try{
  await db.exec(`
   create schema platform_private;create schema ${s};create role service_role;create role anon;create role authenticated;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed boolean);
   create table ${s}.bookings(id uuid primary key default gen_random_uuid(),member_id uuid,request_id text unique,
    technician_id uuid,start_at timestamp,end_at timestamp,reminder_enabled boolean default false,reminder_time time default '18:00');
   create table ${s}.booking_participant_reservations(booking_id uuid,technician_id uuid,start_at timestamp,end_at timestamp,is_active boolean);
   create table ${s}.booking_settings(id int primary key,require_primary_technician boolean,primary_technician_id uuid);
   create table ${s}.events(event_type text);
   create function ${s}.emit_realtime_invalidation(text[],text) returns void language sql as
    $$insert into ${s}.events values($2)$$;
   create function public.platform_provision_business(uuid) returns void language sql as $$select null::void$$;
   create function ${s}.booking_price_context_time() returns void language sql as $$select null::void$$;
   insert into platform_private.tenants values ('${tenant}','${s}','active','{"booking":true}',null);
   insert into platform_private.technician_applications values('${tenant}','${a}','approved',false);
   create function ${s}.fixture_book(text,uuid,date,time,jsonb,uuid default null) returns ${s}.bookings
    language plpgsql as $$declare result ${s}.bookings; slot_start timestamp; finish_at timestamp;
    begin
     if $6 is null then select * into result from ${s}.bookings where member_id=$2 and request_id=$1;
      if found then return result;end if;
     end if;
     slot_start:=$3+$4;finish_at:=slot_start+interval '30 minutes';
     if $6 is null then
      insert into ${s}.bookings(member_id,request_id,technician_id,start_at,end_at)
       values($2,$1,nullif($5->0->>'technicianId','')::uuid,slot_start,finish_at) returning * into result;
     else
      update ${s}.bookings b set request_id=$1,technician_id=nullif($5->0->>'technicianId','')::uuid,
       start_at=slot_start,end_at=finish_at where b.id=$6 and b.member_id=$2 returning * into result;
      delete from ${s}.booking_participant_reservations where booking_id=result.id;
     end if;
     if jsonb_array_length($5)>1 then
      insert into ${s}.booking_participant_reservations(booking_id,technician_id,start_at,end_at,is_active)
       select result.id,nullif(x->>'technicianId','')::uuid,slot_start,finish_at,true from jsonb_array_elements($5) x;
     end if;
     insert into ${s}.events values('fixture.booking');
     return result;
    end$$;
  `);
  const original=migration('20261031090000_member_booking_reminder_choice.sql');
  const contracts=[
   ['create_booking_bundle','text,uuid,date,time,jsonb,text,jsonb','$1,$2,$3,$4,$5',''],
   ['update_booking_bundle','uuid,timestamptz,text,text,uuid,date,time,jsonb,text,jsonb','$4,$5,$6,$7,$8,$1',''],
   ['create_group_booking','text,uuid,date,time,jsonb,text,text,text,text,text,jsonb','$1,$2,$3,$4,$5','_v2'],
   ['update_group_booking','uuid,timestamptz,text,text,uuid,date,time,jsonb,text,text,text,text,text,jsonb','$4,$5,$6,$7,$8,$1','_v2'],
  ];
  for(const [name,sig,args,v] of contracts){
   await db.exec(`create function ${s}.${name}_with_benefits_request${v}(${sig}) returns ${s}.bookings
      language sql as $$select ${s}.fixture_book(${args})$$`);
   const header='create or replace function public.'+name+'_with_benefits_reminder'+v+'(';
   const start=original.indexOf(header);
   assert.ok(start>=0);
   let definition=original.slice(start,original.indexOf('end $reminder_wrapper$;',start)+22)
    .replaceAll('public.',s+'.');
   // Deployed tenant variants already have a server guard before their
   // original reminder checks, and use uppercase BEGIN. Preserve both.
   if(name.startsWith('update_')) definition=definition.replace('\nbegin\n',`\nBEGIN\n  PERFORM ${s}.booking_price_context_time();\n`);
   await db.exec(definition);
  }
  const installer=migration('20261204204600_booking_roster_internal_base_writers.sql').match(
   /create function platform_private\.booking_roster_replace_once[\s\S]+?\$[a-z]*\$;/)[0];
  await db.exec(installer);
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql'));
  await db.exec(migration('20261205164420_member_suspended_technician_writes.sql'));
  const p=(...techs)=>JSON.stringify(techs.map(technicianId=>({technicianId})));
  const create=(id,techs,group=false)=>db.query(group
   ? `select (${s}.create_group_booking_with_benefits_reminder_v2($1,$2,'2099-04-01','10:00',$3,'','member','','','','[]',false,'18:00')).id`
   : `select (${s}.create_booking_bundle_with_benefits_reminder($1,$2,'2099-04-01','10:00',$3,'','[]',false,'18:00')).id`,
   [id,m,techs]);
  const edit=(id,req,techs,start)=>db.query(`select (${s}.update_group_booking_with_benefits_reminder_v2(
   $1,now(),'user',$2,$3,'2099-04-01',$4,$5,'','member','','','','[]',false,'18:00')).id`,[id,req,m,start,techs]);
  const originalId=(await create('BOOK-original',p(a))).rows[0].id;
  await db.exec("update platform_private.technician_applications set status='suspended'");
  await assert.rejects(create('BOOK-later',p(a)),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(create('BOOK-group-later',p(b,a),true),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await db.exec(`insert into ${s}.booking_settings values(1,true,'${a}')`);
  await assert.rejects(create('BOOK-legacy-required',p(null)),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await db.exec(`delete from ${s}.booking_settings`);
  await assert.rejects(edit(originalId,'BOOK-moved',p(a),'11:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  const rows=(await db.query(`select request_id from ${s}.bookings`)).rows;
  assert.deepEqual(rows,[{request_id:'BOOK-original'}]);
  assert.equal((await create('BOOK-original',p(a))).rows[0].id,originalId);
  assert.equal((await edit(originalId,'BOOK-kept',p(a),'10:00')).rows[0].id,originalId);
  assert.ok((await create('BOOK-coworker',p(b))).rows[0].id);
  await db.exec("update platform_private.technician_applications set reapply_allowed=true");
  assert.ok((await create('BOOK-route-change',p(a))).rows[0].id);
  const events=await db.query(`select event_type,count(*)::int n from ${s}.events group by event_type order by event_type`);
  assert.deepEqual(events.rows,[{event_type:'booking.technician.availability.changed',n:2},{event_type:'fixture.booking',n:4}]);
 }finally{await db.close();}
});

test('AC-ADMIN-REGISTER-004/005: roster phone registration atomically stores named and onsite positions, with scoped replay and no notification',async()=>{
 const makeFixture=require('./fixtures/admin-roster-registration.cjs');
 const h=await makeFixture();
 try {
  const {db,q,t,s,owner,tech,svc,one,b,day,part,people,nonce,base,create}=h;
  const assignments=migration('20261205161900_technician_booking_completion.sql');
  await db.exec(assignments.slice(assignments.indexOf('create function platform_private.technician_booking_assignments'),
    assignments.indexOf('-- Mirror assertBusinessRpc')));
  await db.exec(migration('20261205162500_frontdesk_conflict_identity.sql').split('-- All desk list')[0]);
  await db.exec(migration('20261205164551_technician_booking_day_copy_projection.sql'));
  const saved=await create();
  assert.equal(saved.status,'confirmed');
  assert.equal((await h.state(saved.id)).member_id,null);
  assert.equal((await h.state(saved.id)).roster_civil_date,true);
  assert.equal((await h.state(saved.id)).contact_surname,'');
  assert.deepEqual(await q('select position,gender,technician_id from S.booking_participants where booking_id=$1 order by position',[saved.id]),[
   {position:1,gender:'male',technician_id:tech},{position:2,gender:'female',technician_id:null}]);
  assert.deepEqual(await q('select technician_id from S.booking_participant_reservations where booking_id=$1 and is_active',[saved.id]),[{technician_id:tech}]);
  assert.equal((await one('select quantity from S.booking_items where booking_id=$1 and service_id=$2',[saved.id,svc])).quantity,2);
  assert.equal((await one('select count(*)::int n from S.notice_outbox where booking_id=$1',[saved.id])).n,0);
  const techDay=id=>one('select platform_private.technician_booking_day($1,$2,null,$3) v',[s,id,day]).then(x=>x.v);
  const assignedDay=await techDay(tech);
  assert.equal(assignedDay.bookings.length,1);
  assert.deepEqual(assignedDay.bookings[0].assignments.map(person=>[person.position,person.items]),[[1,['QA service']]]);
  assert.doesNotMatch(JSON.stringify(assignedDay),/contactPhone|"phone"/);
  assert.deepEqual((await techDay(b)).bookings,[],'unassigned roster staff see none of this booking');
  assert.equal((await create()).id,saved.id,'identical replay does not duplicate any record');
  await assert.rejects(create(base,[part('male',tech)],owner),/REQUEST_ID_CONFLICT/);
  await assert.rejects(create(nonce(),people,h.memberLine),/ADMIN_REQUIRED/);
  await assert.rejects(create(nonce(),people,owner,'10000000-0000-4000-8000-000000000011'),/ADMIN_REQUIRED/);
  await assert.rejects(create(nonce(),[part('male',null)]),/BOOKING_PRIMARY_TECHNICIAN_REQUIRED|BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(create(nonce(),[part('male',tech)]),/BOOKING_SLOT_TAKEN|BOOKING_TECHNICIAN_UNAVAILABLE/);
  const unclaimed=nonce();
  await assert.rejects(q("select S.admin_create_phone_booking_request($1,$2,$3,'18:00','QA','mr','0912123456',$4,'')",
    [nonce(),owner,day,[{serviceId:svc,quantity:1}]]),/BOOKING_ROSTER_REQUIRED/);
  await q('update S.booking_settings set require_primary_technician=false where id=1');
  await assert.rejects(create(nonce(),[{gender:'male',items:[{serviceId:svc,quantity:1}]}],owner,t.id,'20:00'),
    /BOOKING_TECHNICIAN_REQUIRED/);
  const other=await create(unclaimed,[part('male',b)]);
  assert.notEqual(other.id,saved.id,'the named booking never blocks a different technician');
  const blocked=nonce();
  await q('insert into platform_private.technician_vacations values($1,$2,$3,$3,null)',[t.id,b,day]);
  await assert.rejects(create(blocked,[part('male',b)],owner,t.id,'20:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  assert.equal((await one('select count(*)::int n from S.bookings where request_id=$1',[blocked])).n,0,'failed assignment leaves no booking');
  const hasAccess=role=>one("select has_function_privilege($1,$2,'execute') ok",[
   role,s+'.admin_create_roster_phone_booking(text,text,date,time,text,text,text,jsonb,text)']).then(r=>r.ok);
  assert.equal(await hasAccess('anon'),false);
  assert.equal(await hasAccess('authenticated'),false);
  assert.equal(await hasAccess('service_role'),true);
  const actualRetry=await db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   return (await tx.query(`select ${s}.admin_create_roster_phone_booking($1,$2,$3,$4,$5,$6,$7,$8,$9) v`,
    [base,owner,day,'18:00','','mr',null,people,'QA'])).rows[0].v;
  });
  assert.equal(actualRetry.id,saved.id,'same tenant profile exposed to existing PostgREST service role');
  await q("insert into platform_private.technician_applications values($1,$2,'suspended',false)",[t.id,tech]);
  await assert.rejects(create(nonce(),[part('male',tech)],owner,t.id,'20:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
  await q('delete from platform_private.technician_applications where tenant_id=$1',[t.id]);
  await q("update S.bookings set status='cancelled',cancelled_by=$2 where id=$1",[saved.id,owner]);
  const freed=await create(nonce(),[part('male',tech)]);
  assert.notEqual(freed.id,saved.id,'cancellation releases the assigned position but does not replace other staff');
  await q("update S.booking_settings set technician_hours_enabled=false");
  assert.equal((await create()).status,'cancelled','an identical replay survives unrelated store configuration changes');
  await assert.rejects(create(nonce()),/BOOKING_ROSTER_DISABLED/);
 }finally{await h.db.close();}
});

test('AC-ROOT-REGISTER: native registration is atomic, same-shop, attributed to root, and replay-safe',async()=>{
 const h=await require('./fixtures/admin-roster-registration.cjs')({secondShop:'root-registration-second'});
 try {
  const {db,q,t,s,root,owner,one,day,people,nonce,tech,part,create,secondShop:other}=h;
  await db.exec(migration('20261205163260_root_merchant_entry_read_only.sql'));
  await db.exec(migration('20261205164000_root_merchant_settings_authority.sql').split('-- Use the established narrow root summary')[0]);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
   await db.exec(migration(file));
  await db.exec(migration('20261215071500_root_native_booking_technician_edit.sql')
   .split('create function platform_private.root_booking_tech_access(')[1]
   .split('create function public.platform_root_native_booking_technicians_update(')[0]
   .replace(/^/,'create function platform_private.root_booking_tech_access('));
  await db.exec(migration('20261215220000_root_native_booking_edit_list.sql'));
  for(const schema of [s,other.runtime_schema]) await db.exec(`alter table ${schema}.bookings
   add column if not exists cancellation_requested_at timestamptz,add column if not exists cancellation_reviewed_at timestamptz`);
  const session='a'.repeat(64);
  await db.query(`insert into platform_private.root_native_workbench_sessions
    (session_hash,actor,issued_at,tenant_id,surface,expires_at) values($1,$2,clock_timestamp(),$3,'admin',clock_timestamp()+interval '5 minutes')`,[session,root,t.id]);
  const register=async(request,selection=people,{shop=t.slug,hash=session,date=day,time='18:00',surname='測試',note='QA',phone=null}={})=>
   db.transaction(async tx=>{
    await tx.exec('set local role service_role');
    return (await tx.query(`select public.platform_root_native_phone_booking_create($1,$2,$3,$4,$5,$6,'mr',$7,$8,$9,$10) v`,
     [shop,hash,request,date,time,surname,phone,selection===null?[{serviceId:h.svc,quantity:1}]:null,selection,note])).rows[0].v;
   });
  await db.exec(migration('20261220123000_root_native_phone_registration.sql'));
  const rid=nonce();
  await assert.rejects(register(rid,people,{shop:other.slug}),/WORKBENCH_SESSION_INVALID/);
  await assert.rejects(register(rid,people,{hash:'b'.repeat(64)}),/WORKBENCH_SESSION_INVALID/);
  const saved=await register(rid);
  const row=await h.state(saved.bookingId);
  assert.equal(saved.status,'confirmed');
  assert.equal(row.confirmed_by,root);
  assert.equal(row.member_id,null);
  assert.equal(row.roster_civil_date,true);
  assert.equal((await one('select count(*)::int n from S.admins where line_user_id=$1',[root])).n,0);
  assert.equal((await one('select count(*)::int n from S.booking_audit_events where target_id=$1 and actor_line_user_id=$2',[row.id,root])).n,1);
  assert.equal((await one('select count(*)::int n from S.notice_outbox where booking_id=$1',[row.id])).n,0);
  assert.equal((await register(rid)).bookingId,row.id);
  await assert.rejects(register(rid,people,{note:'changed'}),/REQUEST_ID_CONFLICT/);
  await assert.rejects(register(nonce(),[part('male',tech)]),/BOOKING_SLOT_TAKEN|BOOKING_TECHNICIAN_UNAVAILABLE/);
  await assert.rejects(create(nonce(),people,root),/ADMIN_REQUIRED/);
  await assert.rejects(create(rid,people,owner),/REQUEST_ID_CONFLICT/);
  for(const command of [
   'platform_private.phone_registration_roster_core(uuid,text,text,date,time,text,text,text,jsonb,text,boolean)',
   s+'.phone_registration_legacy_core(text,text,date,time,text,text,text,jsonb,text,boolean)',
  ])for(const role of ['anon','authenticated','service_role'])
   assert.equal((await one("select has_function_privilege($1,$2,'execute') allowed",[role,command])).allowed,false);
  await q('select platform_private.install_root_phone_registration($1)',[t.id]);
  await q('update S.booking_settings set technician_hours_enabled=false where id=1');
  assert.equal((await register(rid)).bookingId,row.id,'existing roster retry survives a configuration switch');
  const legacy=nonce();
  const simple=await register(legacy,null,{time:'20:00',phone:'0900000000'});
  const simpleRow=await h.state(simple.bookingId);
  assert.equal(simpleRow.confirmed_by,root);
  assert.equal(simpleRow.roster_civil_date,false);
  assert.equal((await register(legacy,null,{time:'20:00',phone:'0900000000'})).bookingId,simpleRow.id);
  const readback=await one('select public.platform_root_native_booking_edit_list($1,$2,$3) v',[t.slug,session,day]).then(r=>r.v);
  assert.deepEqual(readback.bookings.map(b=>b.bookingId),[row.id,simpleRow.id]);
  for(const booking of readback.bookings){
   assert.equal(booking.bookingSource,'phone');
   assert.deepEqual(booking.editCapabilities,{technician:false,items:false});
   assert.equal(Object.hasOwn(booking,'contactPhone'),false);
  }
  assert.equal(readback.groups[row.id].participants.length,2);
  const permission=role=>one("select has_function_privilege($1,'public.platform_root_native_phone_booking_create(text,text,text,date,time,text,text,text,jsonb,jsonb,text)','execute') allowed",[role]).then(x=>x.allowed);
  assert.equal(await permission('anon'),false);
  assert.equal(await permission('authenticated'),false);
  assert.equal(await permission('service_role'),true);
  await q("update platform_private.tenants set features=features||'{\"booking\":false}' where id=$1",[t.id]);
  await assert.rejects(register(rid),/PLATFORM_FEATURE_DISABLED/);
  await q("update platform_private.tenants set features=features||'{\"booking\":true}',access_revoked_before=clock_timestamp() where id=$1",[t.id]);
  await assert.rejects(register(rid),/BUSINESS_FORBIDDEN|WORKBENCH_SESSION_INVALID/);
  await q("update platform_private.root_native_workbench_sessions set expires_at=clock_timestamp()-interval '1 second' where session_hash=$1",[session]);
  await assert.rejects(register(rid),/WORKBENCH_SESSION_INVALID/);
  assert.equal((await one('select count(*)::int n from S.bookings')).n,2);
  assert.equal((await one('select count(*)::int n from '+other.runtime_schema+'.bookings')).n,0);
 }finally{await h.db.close();}
});
