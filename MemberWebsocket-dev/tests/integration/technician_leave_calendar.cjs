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

test('date-card names require an active approved pairing, overlapping work and no leave',async()=>{
 const db=new PGlite();
 const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const schema='business_'+'a'.repeat(32);
 const id=n=>`33333333-3333-4333-8333-33333333333${n}`;
 const get=async(t=tenant)=>(await db.query("select platform_member_booking_date_technicians($1,'2030-01-01','2030-01-02') as data",[t])).rows[0].data;
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create schema platform_private;create schema ${schema};
   create table platform_private.tenants(id uuid,runtime_schema text,status text,expires_at timestamptz,owner_line_user_id text,features jsonb);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz);
   create table platform_private.technician_schedules(tenant_id uuid,technician_id uuid,work_start_time time,work_end_time time,archived_at timestamptz);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text);
   create table ${schema}.booking_technicians(id uuid,name text,is_active boolean,sort_order int);
   create table ${schema}.booking_settings(id int,require_primary_technician boolean,work_start_time time,work_end_time time);
   insert into ${schema}.booking_settings values(1,false,'20:00','02:00');
   insert into platform_private.admin_qualifications values('owner','approved');
   insert into platform_private.tenants values('${tenant}','${schema}','active',null,'owner','{"booking":true}');
   insert into ${schema}.booking_technicians values('${id(1)}','王技師',true,1),('${id(2)}','林技師',true,2),
    ('${id(3)}','停用',false,3),('${id(4)}','未配對',true,4),('${id(5)}','待審核',true,5),('${id(6)}','不重疊',true,6);
   insert into platform_private.technician_applications values
     ('${tenant}','${id(1)}','approved'),('${tenant}','${id(2)}','approved'),('${tenant}','${id(3)}','approved'),
     ('${other}','${id(4)}','approved'),('${tenant}','${id(5)}','pending'),('${tenant}','${id(6)}','approved');
   insert into platform_private.technician_schedules values
     ('${tenant}','${id(1)}','23:00','01:00',null),
     ('${tenant}','${id(2)}','00:30','02:00',null),
     ('${tenant}','${id(6)}','05:00','08:00',null);
   insert into platform_private.technician_vacations values
     ('${tenant}','${id(1)}','2030-01-01','2030-01-01',null),
     ('${tenant}','${id(2)}','2030-01-02','2030-01-02',null),
     ('${tenant}','${id(1)}','2030-01-02','2030-01-02','2030-01-01'),
     ('${other}','${id(1)}','2030-01-02','2030-01-02',null);
  `);
  await db.exec(migration);
  const load=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  await db.exec(load('20261204195000_member_booking_date_technicians.sql'));
  assert.deepEqual((await get()).available,{'2030-01-02':['王技師']},
    'all eligible staff off on the first business date, including next-day leave for the morning-only shift');
  await db.query('delete from platform_private.technician_vacations where tenant_id=$1 and technician_id=$2',[tenant,id(2)]);
  assert.deepEqual((await get()).available,{'2030-01-01':['林技師'],'2030-01-02':['王技師','林技師']});
  assert.deepEqual((await get(other)).available,{});
  await db.exec(`update ${schema}.booking_settings set require_primary_technician=true`);
  assert.deepEqual((await get()).available,{});
  await db.exec(`update ${schema}.booking_settings set require_primary_technician=false;
    update platform_private.technician_applications set technician_id=null where technician_id='${id(1)}' and tenant_id='${tenant}'`);
  assert.deepEqual((await get()).available,{'2030-01-01':['林技師'],'2030-01-02':['林技師']});
  const result=await db.query(`select has_function_privilege('anon','public.platform_member_booking_date_technicians(uuid,date,date)','execute') as allowed`);
  assert.equal(result.rows[0].allowed,false);
 }finally{await db.close();}
});

test('booking calendar returns only the approved pairing of the configured primary on the authorized merchant',async()=>{
 const db=new PGlite();
 const tenant='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
 const s='business_'+tenant.replaceAll('-','');
 const first='33333333-3333-4333-8333-333333333331',second='33333333-3333-4333-8333-333333333332';
 const get=async(id=tenant)=>(await db.query("select platform_admin_booking_primary_technician_leave_calendar($1,'2030-01-04','2030-01-06') as l",[id])).rows[0].l;
 try {
  await db.exec(`create role anon;create role authenticated;create role service_role;
   create schema platform_private;create schema ${s};
   create table platform_private.tenants(id uuid,runtime_schema text,status text,expires_at timestamptz,owner_line_user_id text,features jsonb);
   create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
   create table platform_private.technician_vacations(tenant_id uuid,technician_id uuid,start_date date,end_date date,archived_at timestamptz,reason text);
   create table platform_private.technician_applications(tenant_id uuid,technician_id uuid,status text);
   create table ${s}.booking_technicians(id uuid,name text,sort_order int,removed_at timestamptz);
   create table ${s}.booking_settings(id int,primary_technician_id uuid,require_primary_technician boolean);
   insert into platform_private.tenants values
     ('${tenant}','${s}','active',null,'owner','{"booking":true}'),
     ('${other}','${s}','active',null,'owner','{"booking":true}');
   insert into platform_private.admin_qualifications values('owner','approved');
   insert into ${s}.booking_technicians values('${first}','主要技師',1,null),('${second}','其他技師',2,null);
   insert into ${s}.booking_settings values (1,'${first}',false);
   insert into platform_private.technician_applications values ('${tenant}','${first}','approved'),('${tenant}','${second}','approved'),('${other}','${first}','approved');
   insert into platform_private.technician_vacations values
     ('${tenant}','${first}','2030-01-03','2030-01-04',null,'private'),
     ('${tenant}','${first}','2030-01-05','2030-01-05','2030-01-01','retired'),
     ('${tenant}','${second}','2030-01-06','2030-01-06',null,'other tech'),
     ('${other}','${first}','2030-01-06','2030-01-06',null,'other shop');
  `);
  await db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261204203500_booking_primary_technician_calendar.sql'),'utf8'));
  assert.deepEqual(await get(),[{technicianId:first,displayName:'主要技師',startDate:'2030-01-03',endDate:'2030-01-04'}]);
  assert.deepEqual(await get(other),[]);
  await db.exec(`update platform_private.technician_applications set status='pending' where tenant_id='${tenant}' and technician_id='${first}'`);
  assert.deepEqual(await get(),[]);
  await db.exec(`update ${s}.booking_settings set primary_technician_id='${second}'`);
  assert.equal((await get())[0].displayName,'其他技師');
  await db.exec(`update platform_private.technician_applications set technician_id=null where tenant_id='${tenant}' and technician_id='${second}'`);
  assert.deepEqual(await get(),[]);
  await db.exec(`update ${s}.booking_settings set primary_technician_id=null`);
  assert.deepEqual(await get(),[]);
  assert.equal((await db.query("select has_function_privilege('authenticated','public.platform_admin_booking_primary_technician_leave_calendar(uuid,date,date)','execute') as v")).rows[0].v,false);
 }finally{await db.close();}
});
