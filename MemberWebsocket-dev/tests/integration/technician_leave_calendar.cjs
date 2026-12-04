const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const migration=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261204163000_technician_leave_calendar.sql'),'utf8');
test('calendar projects only active same-merchant technician names and intersecting dates',async()=>{
 const db=new PGlite();
 const a='11111111-1111-4111-8111-111111111111',b='22222222-2222-4222-8222-222222222222';
 const id='33333333-3333-4333-8333-333333333333',inactive='44444444-4444-4444-8444-444444444444';
 const schemaA='business_'+'a'.repeat(32),schemaB='business_'+'b'.repeat(32);
 try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private; create schema ${schemaA}; create schema ${schemaB};
   create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,expires_at timestamptz,owner_line_user_id text,features jsonb);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,reason text,archived_at timestamptz);
   create table ${schemaA}.booking_technicians(id uuid primary key,name text,is_active boolean,sort_order integer);
   create table ${schemaB}.booking_technicians(like ${schemaA}.booking_technicians);
   insert into platform_private.admin_qualifications values('eligible','approved');
   insert into platform_private.tenants values ('${a}','${schemaA}','active','2099-01-01','eligible','{"booking":true}'),
    ('${b}','${schemaB}','active','2099-01-01','eligible','{"booking":true}');
   insert into ${schemaA}.booking_technicians values('${id}','技師甲',true,1),('${inactive}','停用名冊',false,2);
   insert into ${schemaB}.booking_technicians values('${id}','另一商家',true,1);
   insert into platform_private.technician_vacations values
    ('${a}','${id}','2030-01-01','2030-01-03','私密原因',null),
    ('${a}','${id}','2030-01-07','2030-01-09','不在本月',null),
    ('${a}','${id}','2030-01-03','2030-01-03','前一位已換綁','2030-01-02'),
    ('${a}','${inactive}','2030-01-03','2030-01-04','停用不公開',null),
    ('${b}','${id}','2030-01-03','2030-01-04','不同商家同UUID',null);
  `);
  await db.exec(migration);
  const get=async (tenant,start,end)=>(await db.query('select platform_booking_technician_leave_calendar($1,$2,$3) as data',[tenant,start,end])).rows[0].data;
  assert.deepEqual(await get(a,'2030-01-03','2030-01-06'),[{technicianId:id,displayName:'技師甲',startDate:'2030-01-01',endDate:'2030-01-03'}]);
  assert.deepEqual(await get(b,'2030-01-03','2030-01-06'),[{technicianId:id,displayName:'另一商家',startDate:'2030-01-03',endDate:'2030-01-04'}]);
  await assert.rejects(get(a,'2030-01-07','2030-01-06'),/PLATFORM_INVALID_INPUT/);
  await assert.rejects(get(a,'2030-01-01','2032-01-01'),/PLATFORM_INVALID_INPUT/);
  await db.query("update platform_private.tenants set features='{\"booking\":false}' where id=$1",[a]);
  assert.deepEqual(await get(a,'2030-01-03','2030-01-06'),[]);
  for(const role of ['anon','authenticated','service_role']){
   const r=(await db.query("select has_function_privilege($1,'public.platform_booking_technician_leave_calendar(uuid,date,date)','execute') as allowed",[role])).rows[0];
   assert.equal(r.allowed,role==='service_role');
  }
 }finally{await db.close();}
});
