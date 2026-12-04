const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const tenantA='10000000-0000-4000-8000-000000000001',tenantB='10000000-0000-4000-8000-000000000002';
const tech='20000000-0000-4000-8000-000000000001',tech2='20000000-0000-4000-8000-000000000002';
const app='30000000-0000-4000-8000-000000000001',app2='30000000-0000-4000-8000-000000000002';
const booking='40000000-0000-4000-8000-000000000001',booking2='40000000-0000-4000-8000-000000000002',booking3='40000000-0000-4000-8000-000000000003';
const staffA='U'+'b'.repeat(32),staffB='U'+'c'.repeat(32),owner='U'+'a'.repeat(32);
const schemaA='business_'+'a'.repeat(32),schemaB='business_'+'b'.repeat(32);
const migrations=['20261204162000_technician_booking_notices.sql','20261204192800_technician_notices_without_expiration.sql'].map(name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
async function setup(db){
 await db.exec(`create role anon;create role authenticated;create role service_role;create schema platform_private;
 create table platform_private.tenants(id uuid primary key,runtime_schema text,status text,expires_at timestamptz,
   owner_line_user_id text,features jsonb);
 create table platform_private.admin_qualifications(applicant_line_user_id text,status text);
 create table platform_private.technician_routes(tenant_id uuid,messaging_channel_id text,envelope jsonb,config jsonb);
 create table platform_private.technician_applications(id uuid,tenant_id uuid,technician_id uuid,login_channel_id text,
  line_user_id text,status text,version int,proof_revision int,proof_channel_id text);
 create function public.platform_technician_credentials(p_tenant_id uuid,p_messaging_channel_id text,p_revision int)
 returns jsonb language sql as $$select jsonb_build_object('envelope',envelope)
  from platform_private.technician_routes where tenant_id=p_tenant_id and messaging_channel_id=p_messaging_channel_id
  and config->>'enabled'='true' and to_jsonb(p_revision)=config->'revision'$$;
 insert into platform_private.admin_qualifications values('${owner}','approved');
 insert into platform_private.tenants values('${tenantA}','${schemaA}','active',null,'${owner}','{"booking":true}'),
 ('${tenantB}',null,'active','2099-12-31','${owner}','{"booking":true}');`);
 for(const s of [schemaA,schemaB])await db.exec(`create schema ${s};
  create table ${s}.booking_technicians(id uuid primary key,is_active boolean);
  create table ${s}.members(id uuid primary key,is_test_account boolean);
  create table ${s}.bookings(id uuid primary key,technician_id uuid,party_size int,start_at timestamp,end_at timestamp,
   status text,member_id uuid,service_recipient_member_id uuid,contact_name text,phone text);
  create table ${s}.booking_participant_reservations(id uuid default gen_random_uuid() primary key,booking_id uuid,technician_id uuid,
   is_active boolean,start_at timestamp,end_at timestamp);
  create table ${s}.notice_outbox(id uuid primary key default gen_random_uuid(),booking_id uuid,event_key text,channel text,recipient text,
   message_text text,status text default 'pending',attempt_count integer default 0,unique(event_key,channel,recipient),
   constraint notice_outbox_channel_check check(channel in ('admin','member','frontdesk')));
  insert into ${s}.booking_technicians values('${tech}',true),('${tech2}',true);`);
 for(const sql of migrations)await db.exec(sql);
 // Parent installer must also run for a merchant provisioned after this migration.
 await db.query('update platform_private.tenants set runtime_schema=$1 where id=$2',[schemaB,tenantB]);
 await db.exec(`insert into platform_private.technician_routes values
  ('${tenantA}','123456','{"scope":"A"}','{"enabled":true,"loginChannelId":"123455","revision":1,"identityRevision":1}'),
  ('${tenantB}','123466','{"scope":"B"}','{"enabled":true,"loginChannelId":"123465","revision":1,"identityRevision":1}');
 insert into platform_private.technician_applications values
  ('${app}','${tenantA}','${tech}','123455','${staffA}','approved',1,1,'123456'),
  ('${app2}','${tenantB}','${tech}','123465','${staffB}','approved',1,1,'123466');`);
}
async function insert(db,s,id,party=1,status='pending',memberId=null){
 await db.query(`insert into ${s}.bookings(id,technician_id,party_size, start_at,end_at,status,member_id,contact_name,phone)
   values($1,$2,$3,'2099-04-01 23:30','2099-04-02 01:30',$4,$5,'絕密會員名字','0900000000')`,
   [id,tech,party,status,memberId]);
}
async function queue(db,s){return (await db.query(`select id,booking_id,channel,recipient,message_text,status from ${s}.notice_outbox order by booking_id`)).rows;}
async function claim(db,s,id){await db.query(`update ${s}.notice_outbox set status='sending',attempt_count=1 where id=$1`,[id]);}
async function delivery(db,tenant,id,attempt=1){
 return (await db.query('select public.platform_technician_booking_delivery($1,$2,$3) result',[tenant,id,attempt])).rows[0].result;
}
test('confirmed future assignment atomically queues one private notice, with no tenant or customer disclosure',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await insert(db,schemaA,booking);assert.equal((await queue(db,schemaA)).length,0);
  await db.query(`update ${schemaA}.bookings set status='confirmed' where id=$1`,[booking]);
  await db.query(`update ${schemaA}.bookings set phone='0912345678' where id=$1`,[booking]);
  const [job]=await queue(db,schemaA);
  assert.ok(job,'confirmed bookings with no merchant expiry do not silently lose notifications');
  assert.deepEqual({...job,id:null},{id:null,booking_id:booking,channel:'technician',recipient:staffA,
   message_text:'技師預約已確認',status:'pending'});
  assert.equal((await queue(db,schemaA)).length,1,'unrelated edits must not replay');
  await claim(db,schemaA,job.id);
  assert.equal(await delivery(db,tenantB,job.id),null);
  assert.equal(await delivery(db,tenantA,job.id,2),null);
  assert.deepEqual(await delivery(db,tenantA,job.id),{recipientId:staffA,startAt:'2099-04-01 23:30',endAt:'2099-04-02 01:30',envelope:{scope:'A'}});
  await db.query('update platform_private.technician_applications set version=version+1,line_user_id=$1 where id=$2',[staffB,app]);
  assert.equal(await delivery(db,tenantA,job.id),null,'old job cannot follow a reassigned LINE identity');
  await db.query('update platform_private.technician_applications set version=1,line_user_id=$1 where id=$2',[staffA,app]);
  await db.query(`update ${schemaA}.bookings set status='cancelled' where id=$1`,[booking]);
  assert.equal(await delivery(db,tenantA,job.id),null,'cancelled booking is not dispatched');
  await db.query("update platform_private.tenants set expires_at='2000-01-01' where id=$1",[tenantA]);
  await insert(db,schemaA,booking2,1,'confirmed');
  assert.equal((await queue(db,schemaA)).length,1,'expired tenants do not enqueue');
  const acl=(await db.query("select has_function_privilege('anon','public.platform_technician_booking_delivery(uuid,uuid,integer)','execute') AS anon,has_function_privilege('service_role','public.platform_technician_booking_delivery(uuid,uuid,integer)','execute') AS service")).rows[0];
  assert.deepEqual(acl,{anon:false,service:true});
 }finally{await db.close();}
});
test('group reservations project only assigned dates, stale route and test-member bookings do not send',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await insert(db,schemaB,booking2,2,'confirmed');
  assert.equal((await queue(db,schemaB)).length,0,'a group without explicit assignments cannot infer fallback tech');
  await db.query(`insert into ${schemaB}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,'2099-04-02 00:10','2099-04-02 01:30'),($1,$3,true,'2099-04-02 00:10','2099-04-02 00:40')`,[booking2,tech,tech2]);
  const jobs=await queue(db,schemaB);
  assert.equal(jobs.length,1,'unpaired coworker must not receive another person’s notice');
  await claim(db,schemaB,jobs[0].id);
  assert.deepEqual(await delivery(db,tenantB,jobs[0].id),{recipientId:staffB,startAt:'2099-04-02 00:10',endAt:'2099-04-02 01:30',envelope:{scope:'B'}});
  await db.query("update platform_private.technician_routes set config=jsonb_set(config,'{revision}','2') where tenant_id=$1",[tenantB]);
  assert.equal(await delivery(db,tenantB,jobs[0].id),null);
  await db.query(`insert into ${schemaB}.members values($1,true)`,[booking3]);
  await insert(db,schemaB,booking3,1,'confirmed',booking3);
  assert.equal((await queue(db,schemaB)).length,1,'synthetic test booking excluded');
 }finally{await db.close();}
});
test('roster-held capacity does not notify before the desk confirms and stale allocations drop after reassignment',async()=>{
 const db=new PGlite();try{
  await setup(db);
  await db.query(`insert into platform_private.technician_applications
    values(gen_random_uuid(),$1,$2,'123455',$3,'approved',1,1,'123456')`,[tenantA,tech2,staffB]);
  await insert(db,schemaA,booking);
  await db.exec(`alter table ${schemaA}.bookings add column roster_civil_date boolean not null default false;`);
  await db.query(`update ${schemaA}.bookings set roster_civil_date=true,technician_id=null where id=$1`,[booking]);
  const hold=(worker)=>db.query(`insert into ${schemaA}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
    values($1,$2,true,'2099-04-01 23:30','2099-04-02 00:30')`,[booking,worker]);
  await hold(tech);
  assert.deepEqual(await queue(db,schemaA),[],'a private capacity hold is not company confirmation');
  await db.query(`update ${schemaA}.bookings set status='confirmed' where id=$1`,[booking]);
  const [first]=await queue(db,schemaA);
  await claim(db,schemaA,first.id);
  assert.equal((await delivery(db,tenantA,first.id)).recipientId,staffA);
  await db.transaction(async tx=>{
   await tx.query(`delete from ${schemaA}.booking_participant_reservations where booking_id=$1`,[booking]);
   await tx.query(`insert into ${schemaA}.booking_participant_reservations(booking_id,technician_id,is_active,start_at,end_at)
     values($1,$2,true,'2099-04-01 23:30','2099-04-02 00:30')`,[booking,tech2]);
  });
  assert.equal(await delivery(db,tenantA,first.id),null,'previous recipients cannot get the superseded assignment');
  const second=(await queue(db,schemaA)).find(job=>job.recipient===staffB);
  await claim(db,schemaA,second.id);
  assert.equal((await delivery(db,tenantA,second.id)).recipientId,staffB);
  await db.query(`update ${schemaA}.bookings set status='cancelled' where id=$1`,[booking]);
  assert.equal(await delivery(db,tenantA,second.id),null);
 }finally{await db.close();}
});
