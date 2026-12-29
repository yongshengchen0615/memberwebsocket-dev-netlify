const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migrations=path.resolve(__dirname,'../../../supabase/migrations');
const read=name=>fs.readFileSync(path.join(migrations,name),'utf8');
const migration='20261226033000_booking_activity_exclusive_dates.sql';
const uid=n=>'10000000-0000-4000-8000-'+String(n).padStart(12,'0');

test('AC505-053 PG17 multi-designation dates use verified member and merchant, not the first scalar only',async(t)=>{
 const {db}=await database();
 const [tenant,other,a,b,c,x,m,exempt,restricted,foreign,service]=[10,11,20,21,22,23,30,31,32,33,40].map(uid);
 const s='business_'+tenant.replaceAll('-',''),o='business_'+other.replaceAll('-','');
 try{
  await db.exec(`
   create schema platform_private;create schema ${s};create schema ${o};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,features jsonb,expires_at timestamptz,owner_line_user_id text);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_schedules(id uuid default gen_random_uuid(),tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,early_booking_minutes int default 0,archived_at timestamptz);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text,reapply_allowed bool);
   create table platform_private.technician_no_leave_months(schedule_id uuid,month_start date);
   insert into platform_private.admin_qualifications values('owner','approved');
   insert into platform_private.tenants values('${tenant}','${s}','active','{"booking":true}',null,'owner'),('${other}','${o}','active','{"booking":true}',null,'owner');
  `);
  for(const schema of [s,o])await db.exec(`
   create table ${schema}.booking_settings(id int,work_start_time time,work_end_time time,slot_interval_minutes int,require_primary_technician bool,primary_technician_id uuid,primary_technician_ids uuid[],technician_hours_enabled bool);
   create table ${schema}.booking_technicians(id uuid,name text,sort_order int,is_active bool,allowed_service_ids uuid[],removed_at timestamptz);
   create table ${schema}.booking_services(id uuid,is_active bool,deleted_at timestamptz);
   create table ${schema}.members(id uuid,status text,membership_status text,booking_allowed_technician_ids uuid[],booking_require_primary_technician bool);
   insert into ${schema}.booking_services values('${service}',true,null);
  `);
  await db.exec(`
   insert into ${s}.booking_settings values(1,'09:00','19:00',30,true,'${a}',array['${a}','${b}']::uuid[],true);
   insert into ${o}.booking_settings values(1,'09:00','19:00',30,true,'${x}',array['${x}']::uuid[],true);
   insert into ${s}.booking_technicians values('${a}','A',1,true,null,null),('${b}','B',2,true,null,null),('${c}','C',3,true,null,null);
   insert into ${o}.booking_technicians values('${x}','Foreign',1,true,null,null);
   insert into ${s}.members values('${m}','active','active',null,null),('${exempt}','active','active',null,false),('${restricted}','active','active',array['${b}','${c}']::uuid[],null);
   insert into ${o}.members values('${foreign}','active','active',null,null);
   insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)
   values('${tenant}','${a}','10:00','12:00'),('${tenant}','${b}','22:00','02:00'),('${tenant}','${c}','10:00','12:00'),('${other}','${x}','09:00','19:00');
   insert into platform_private.technician_vacations values('${tenant}','${a}','2099-04-01','2099-04-01',null),('${other}','${b}','2099-04-01','2099-04-02',null);
  `);
  // Exact production functions, not fixture implementations, supply roster grid,
  // early opening, suspension, optional/authorized projection and leave readiness.
  await db.exec(read('20261204204000_booking_roster_matching_primitives.sql'));
  for(const [file,fn] of [
   ['20261205152800_member_show_manual_technicians.sql','platform_private.technician_shift_has_booking_grid'],
   ['20261205155000_technician_early_booking.sql','platform_private.technician_early_open'],
   ['20261205164400_member_suspended_technician_roster.sql','platform_private.member_booking_technician_suspended'],
   ['20261211191734_booking_month_technician_leave_ready.sql','platform_private.booking_technician_leave_month_ready'],
  ]){
   const sql=read(file),start=sql.indexOf('create function '+fn+'(');
   assert.ok(start>=0,'canonical definition '+fn);
   const tail=sql.slice(start),closing=tail.match(/\$[a-zA-Z_]*\$;/);
   assert.ok(closing,'canonical closing '+fn);
   await db.exec(tail.slice(0,closing.index+closing[0].length));
  }
  await db.exec(read('20261224006100_member_optional_date_projection.sql'));
  await db.exec(read(migration));
  const get=async(member=m,shop=tenant)=>(await db.query(
    'select public.platform_member_exclusive_booking_dates($1,$2,$3,$4) v',[shop,member,'2099-04-01','2099-04-02'])).rows[0].v;
  await t.test('second exclusive worker on duty keeps first date open, including overnight carryover',async()=>{
   const v=await get();
   assert.deepEqual(v.primaryDates,[]);
   assert.ok(v.selectable['2099-04-01'].includes(b));
   assert.ok(v.selectable['2099-04-02'].includes(b));
   assert.equal(v.workingIds['2099-04-01'].includes(a),false);
   assert.ok(v.workingIds['2099-04-01'].includes(c));
   assert.equal(v.available['2099-04-01'].includes('Foreign'),false);
   assert.equal(v.rosterHours.source,'roster');
   assert.ok(v.hoursByDate['2099-04-01']);
   const args=[tenant,m,'2099-04-01','2099-04-02'];
   const dates=(await db.query('select public.platform_member_booking_date_technicians($1,$2,$3,$4) v',args)).rows[0].v;
   const closed=(await db.query('select public.platform_member_booking_technician_closed_dates($1,$2,$3,$4) v',args)).rows[0].v;
   assert.deepEqual(dates.selectable,v.selectable);
   assert.deepEqual(closed.primaryDates,v.primaryDates);
   assert.equal(Object.hasOwn(closed,'workingIds'),false,'closure only returns dates and hours');
  });
  await t.test('suspension and member roster restriction cannot reopen with ordinary coworker only',async()=>{
   await db.exec(`insert into platform_private.technician_applications values('${tenant}','${b}','suspended',false)`);
   const v=await get(restricted);
   assert.deepEqual(v.primaryDates,['2099-04-01','2099-04-02']);
   assert.deepEqual(v.selectable,{});
   const all=await get();
   assert.deepEqual(all.primaryDates,['2099-04-01']);
   await db.exec('delete from platform_private.technician_applications');
  });
  await t.test('Member360 exemption and scalar/empty configuration leave legacy path unchanged',async()=>{
   assert.equal(await get(exempt),null);
   await db.exec(`update ${s}.booking_settings set primary_technician_ids=array['${a}']::uuid[]`);
   assert.equal(await get(),null);
   await db.exec(`update ${s}.booking_settings set primary_technician_ids=array['${a}','${b}']::uuid[]`);
  });
  await t.test('tenant and member authority stays server-side',async()=>{
   await assert.rejects(get(foreign),/MEMBER_PRIMARY_POLICY_CHANGED/);
   await assert.rejects(get(m,other),/MEMBER_PRIMARY_POLICY_CHANGED/);
   assert.equal((await db.query("select has_function_privilege('anon','public.platform_member_exclusive_booking_dates(uuid,uuid,date,date)','execute') v")).rows[0].v,false);
  });
 }finally{await db.close();}
});
