const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const target='20261226034000_booking_activity_exclusive_member_plan.sql';
const uid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');
test('AC505-057 PG17 selected second exclusive owns the actual slot grid, holds and locked transaction plan',async(t)=>{
 const {db}=await database();
 const [tid,other,a,b,c,member,exempt,restricted,svc]=[10,11,20,21,22,30,31,32,40].map(uid);
 const s='business_'+tid.replaceAll('-',''),o='business_'+other.replaceAll('-','');
 try{
  const shifts=migration('20261204161000_technician_line_portal.sql').match(/create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0];
  await db.exec(`
   create schema platform_private;create schema ${s};create schema ${o};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz,owner_line_user_id text);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create function public.platform_provision_business(p_tenant_id uuid) returns void language sql as $$select null::void$$;
   insert into platform_private.admin_qualifications values('owner','approved');
   insert into platform_private.tenants values('${tid}','${s}','active','{"booking":true}',null,'owner'),('${other}','${o}','active','{"booking":true}',null,'owner');
  `);
  for(const schema of [s,o])await db.exec(`
   create table ${schema}.booking_settings(id int,work_start_time time,work_end_time time,slot_interval_minutes int,
    require_primary_technician bool,primary_technician_id uuid,max_party_size int,technician_hours_enabled bool);
   create table ${schema}.booking_services(id uuid,duration_minutes int,is_active bool,deleted_at timestamptz,female_requires_female_technician bool);
   create table ${schema}.booking_technicians(id uuid,gender text,allowed_service_ids uuid[],is_active bool);
   create table ${schema}.bookings(id uuid,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,request_id text);
   create table ${schema}.booking_participant_reservations(booking_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);
   insert into ${schema}.booking_settings values(1,'09:00','17:00',30,true,null,4,false);
  `);
  await db.exec(`insert into ${s}.booking_services values('${svc}',30,true,null,true),
    ('00000000-0000-4000-8000-000000000010',10,true,null,false);
   insert into ${s}.booking_technicians values('${a}','male',null,true),('${b}','female',null,true),('${c}','male',null,true);
   insert into platform_private.technician_schedules values('${tid}','${a}','09:00','12:00',null),
    ('${tid}','${b}','22:00','02:00',null),('${tid}','${c}','22:00','02:00',null);`);
  await db.exec(shifts);
  for(const name of ['20261204193000_admin_technician_leave_calendar.sql','20261204204000_booking_roster_matching_primitives.sql',
   '20261204204100_booking_roster_candidate_plan.sql','20261204204200_booking_roster_civil_date_cards.sql',
   '20261205113000_booking_all_technicians_leave_dates.sql','20261205150000_booking_hours_from_rosters.sql',
   '20261205152800_member_show_manual_technicians.sql'])await db.exec(migration(name));
  const stateAndWriter=migration('20261205145000_technician_admin_leave_lock.sql'),originalPortal=migration('20261204161000_technician_line_portal.sql');
  for(const [sql,name] of [[stateAndWriter,'platform_private.technician_availability_state'],
   [stateAndWriter,'platform_private.technician_availability_write_by_authority'],
   [originalPortal,'public.platform_technician_booking_availability'],
   [originalPortal,'platform_private.technician_booking_guard']]){
   const start=sql.indexOf('function '+name+'('),end=sql.indexOf('$fn$;',start);
   assert.ok(start>=0&&end>start,'canonical prerequisite '+name);
   await db.exec('create '+sql.slice(start,end+5));
  }
  await db.exec(migration('20261204204300_booking_roster_lock_plan.sql'));
  await db.exec(`alter table platform_private.technician_vacations add column id uuid default gen_random_uuid(),add column source text default 'technician',add column reason text default '';
    create unique index tech_schedule_active on platform_private.technician_schedules(tenant_id,technician_id) where archived_at is null;
    alter table ${s}.booking_settings add column slot_buffer_minutes integer default 0;
    alter table ${s}.booking_technicians add column name text,add column sort_order int default 0;
    alter table ${o}.booking_settings add column slot_buffer_minutes integer default 0;
    alter table ${o}.booking_technicians add column name text,add column sort_order int default 0;`);
  await db.exec(migration('20261205155000_technician_early_booking.sql'));
  await db.exec(migration('20261205163170_onsite_booking_roster_capacity.sql'));
  const helper=migration('20261204204600_booking_roster_internal_base_writers.sql').match(/create function platform_private\.booking_roster_replace_once[\s\S]+?\$[a-z]*\$;/)[0];
  await db.exec(helper);
  await db.exec(migration('20261205161700_booking_daily_roster_range.sql'));
  await db.exec(`create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed bool);
   alter table ${s}.booking_settings add column primary_technician_ids uuid[];
   alter table ${o}.booking_settings add column primary_technician_ids uuid[];
   create table ${s}.members(id uuid,status text,membership_status text,booking_allowed_technician_ids uuid[],booking_require_primary_technician bool);
   create table ${o}.members(id uuid,status text,membership_status text,booking_allowed_technician_ids uuid[],booking_require_primary_technician bool);
   update ${s}.booking_settings set require_primary_technician=true,primary_technician_id='${a}',primary_technician_ids=array['${a}','${b}']::uuid[];
   insert into ${s}.members values('${member}','active','active',array['${a}','${b}','${c}']::uuid[],null),
    ('${exempt}','active','active',array['${c}']::uuid[],false),('${restricted}','active','active',array['${a}']::uuid[],null);
   insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date) values('${tid}','${a}','2099-04-01','2099-04-02');`);
  await db.exec(migration('20261205164400_member_suspended_technician_roster.sql'));
  await db.exec(migration('20261205164410_member_suspended_technician_dates.sql'));
  await db.exec(migration('20261224006100_member_optional_date_projection.sql'));
  await db.exec(migration('20261204204500_booking_roster_phone_clock.sql').split('create function platform_private.install_booking_roster_phone_clock')[0]);
  await db.exec(migration('20261224006200_member_optional_booking_plan.sql'));
  const file=path.resolve(__dirname,'../../../supabase/migrations',target);
  if(fs.existsSync(file))await db.exec(migration(target));
  const p=(id,gender='male')=>({gender,technicianId:id,items:[{serviceId:svc,quantity:1}]});
  const one=async(q,args=[])=>(await db.query(q,args)).rows[0].v;
  const legacy=(people,time='2099-04-01T22:00')=>one('select platform_private.booking_roster_candidate_plan($1,$2,$3,null,0) v',[tid,time,people]);
  const plan=(people,time='2099-04-01T22:00',who=member,shop=tid)=>one('select platform_private.booking_roster_exclusive_member_candidate_plan($1,$2,$3,$4,null,0) v',[who,shop,time,people]);
  await t.test('canonical scalar rejects second exclusive; new plan uses second exclusive selected by the本人 and retains companions',async()=>{
   assert.equal(await legacy([p(b,'female')]),null,'baseline scalar clock is on leave');
   assert.deepEqual(await plan([p(b,'female')]),[b]);
   assert.deepEqual(await plan([p(b,'female'),p(c)]),[b,c]);
   assert.deepEqual(await plan([p(b,'female')],'2099-04-02T00:30'),[b]);
   assert.equal(await plan([p(c),p(b,'female')]),null,'companion does not satisfy first member');
   assert.equal(await plan([p(b),p(c,'female')]),null,'female-only service still rejects male technician');
   assert.equal(await plan([p(b),p(b)]),null,'duplicate assignments remain rejected');
  });
  await t.test('authoritative roster, suspension, same-tenant and Member360 exception',async()=>{
   assert.equal(await plan([p(b)],'2099-04-01T22:00',restricted),null);
   await db.exec(`insert into platform_private.technician_applications values('${tid}','${b}','suspended',false)`);
   assert.equal(await plan([p(b)]),null);
   await db.exec('delete from platform_private.technician_applications');
   await assert.rejects(plan([p(b)],'2099-04-01T22:00',member,other),/MEMBER_PRIMARY_POLICY_CHANGED/);
   assert.deepEqual(await one('select platform_private.booking_roster_optional_member_candidate_plan($1,$2,$3,$4,null,0) v',[exempt,tid,'2099-04-01T22:00',[p(c)]]),[c]);
  });
  await t.test('existing reservation and shopwide phone hold retain the canonical overlap fence',async()=>{
   await db.exec(`insert into ${s}.booking_participant_reservations values(gen_random_uuid(),'${b}',true,'2099-04-01 22:00','2099-04-01 22:30')`);
   assert.equal(await plan([p(b)]),null);
   await db.exec(`delete from ${s}.booking_participant_reservations;
    insert into ${s}.bookings values(gen_random_uuid(),null,1,'confirmed','2099-04-02 00:00','2099-04-02 01:00','PHONE-505')`);
   assert.equal(await plan([p(b)],'2099-04-02T00:30'),null);
   await db.exec(`delete from ${s}.bookings`);
  });
  await t.test('same slot concurrent claims serialize through canonical lock and only one persists',async()=>{
   await db.exec(`create function ${s}.reserve_exclusive(p_booking uuid,p_people jsonb) returns uuid language plpgsql as $$
    declare picked uuid[];
    begin
     picked:=platform_private.booking_roster_exclusive_member_lock_plan('${member}','${tid}','2099-04-01 22:00',p_people,null);
     insert into ${s}.booking_participant_reservations values(p_booking,picked[1],true,'2099-04-01 22:00','2099-04-01 22:30');
     return p_booking;
    end $$;`);
   const left=await db.connect(),right=await db.connect();
   const reserve=session=>session.query(`select ${s}.reserve_exclusive($1,$2)`,[crypto.randomUUID(),JSON.stringify([p(b)])]);
   const outcomes=await Promise.allSettled([reserve(left),reserve(right)]);
   assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1);
   assert.equal(outcomes.filter(x=>x.status==='rejected'&&/BOOKING_TECHNICIAN_UNAVAILABLE/.test(x.reason?.message)).length,1);
   assert.equal((await db.query(`select count(*)::int n from ${s}.booking_participant_reservations`)).rows[0].n,1);
  });
 }finally{await db.close();}
});
