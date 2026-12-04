const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migration=(name)=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const tenant='10000000-0000-4000-8000-000000000010',s='business_'+tenant.replaceAll('-','');
const staff='10000000-0000-4000-8000-000000000020',svc='10000000-0000-4000-8000-000000000030';

test('parallel roster reservations and cross-midnight telephone occupancy share authoritative locks',async()=>{
 const {db}=await database();
 try{
  await db.exec(`
   create schema platform_private; create schema ${s};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table ${s}.booking_settings(id int,slot_interval_minutes int,require_primary_technician bool,primary_technician_id uuid,max_party_size int,slot_buffer_minutes int);
   create table ${s}.booking_services(id uuid,duration_minutes int,is_active bool,female_requires_female_technician bool);
   create table ${s}.booking_technicians(id uuid,gender text,allowed_service_ids uuid[],is_active bool);
   create table ${s}.bookings(id uuid,technician_id uuid,party_size int,status text,start_at timestamp,end_at timestamp,request_id text);
   create table ${s}.booking_participant_reservations(booking_id uuid,technician_id uuid,is_active bool,start_at timestamp,end_at timestamp);
   insert into platform_private.tenants values ('${tenant}','${s}','active','{"booking":true}',null);
   insert into ${s}.booking_settings values(1,30,false,null,4,0);
   insert into ${s}.booking_services values('${svc}',60,true,false);
   insert into ${s}.booking_technicians values('${staff}','male',null,true);
   insert into platform_private.technician_schedules values('${tenant}','${staff}','19:00','02:00',null);
  `);
  await db.exec(migration('20261204161000_technician_line_portal.sql').match(
    /create function platform_private\.technician_shift_contains[\s\S]+?\$fn\$;/)[0]);
  for(const name of ['20261204204000_booking_roster_matching_primitives.sql','20261204204100_booking_roster_candidate_plan.sql',
    '20261204204500_booking_roster_phone_clock.sql','20261204204300_booking_roster_lock_plan.sql'])await db.exec(migration(name));
  // Lightweight writer around the real locking/candidate SQL. The tenant's
  // complete create, replay, admin and reminder contracts run in the SQL fixture.
  await db.exec(`
   create function ${s}.reserve(p_booking uuid,p_start timestamp,p_people jsonb) returns uuid language plpgsql as $$
   declare picked uuid[];
   begin
     picked:=platform_private.booking_roster_lock_plan('${tenant}',p_start,p_people,null);
     insert into ${s}.booking_participant_reservations values(p_booking,picked[1],true,p_start,p_start+interval '1 hour');
     return p_booking;
   end
   $$;`);
  const one=await db.connect(),two=await db.connect(),phone=await db.connect();
  const people=JSON.stringify([{items:[{serviceId:svc,quantity:1}]}]);
  const reserve=(session,instant)=>session.query(`select ${s}.reserve($1,$2,$3)`,[crypto.randomUUID(),instant,people]);
  await one.query("set statement_timeout='5s'");
  await two.query("set statement_timeout='5s'");
  const claims=await Promise.allSettled([reserve(one,'2099-01-08 20:00'),reserve(two,'2099-01-08 20:00')]);
  assert.equal(claims.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(claims.filter(x=>x.status==='rejected'&&/BOOKING_TECHNICIAN_UNAVAILABLE/.test(x.reason?.message)).length,1);
  const rows=(await db.query(`select count(*)::int n from ${s}.booking_participant_reservations`)).rows;
  assert.equal(rows[0].n,1);

  await phone.query('begin');
  let overnight;
  try{
   await phone.query("select platform_private.booking_roster_lock_local_dates($1,'2099-01-08 23:45','2099-01-09 00:45',0)",[tenant]);
   await phone.query(`insert into ${s}.bookings values(gen_random_uuid(),null,1,'confirmed',
     '2099-01-08 23:45','2099-01-09 00:45','PHONE-overnight')`);
   overnight=assert.rejects(reserve(two,'2099-01-09 00:00'),/BOOKING_TECHNICIAN_UNAVAILABLE/);
   await phone.query('commit');
  }finally{await phone.query('rollback');if(overnight) await overnight;}
  assert.ok((await reserve(two,'2099-01-09 01:00')).rows.length,'non-overlapping overnight capacity remains usable');
 }finally{await db.close();}
});
