const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261217201700_mobilerun_booking_relay_queue.sql'),'utf8');
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002';
const first='20000000-0000-4000-8000-000000000001',second='20000000-0000-4000-8000-000000000002';
test('relay SQL: queue does not lose an arrival or duplicate a claim around shutdown',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase,idle_since) values($1,true,'owned',now()-interval '2 minutes'),($2,false,'off',null)",[A,B]);
  const enqueue=(tenant,booking)=>get('select platform_private.mobilerun_relay_enqueue($1,$2,now()) v',[tenant,booking]);
  const claim=lease=>get('select platform_private.mobilerun_relay_claim($1,$2) v',[A,lease]);
  const stop=lease=>get('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,lease]);
  assert.equal(await enqueue(B,first),false);
  assert.equal(await enqueue(A,first),true);
  assert.equal(await enqueue(A,first),false);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  assert.ok(lease);
  assert.equal(await get('select platform_private.mobilerun_relay_acquire($1) v',[A]),null);
  assert.equal(await claim(B),null);
  const owned=await claim(lease);
  assert.ok(owned);
  assert.equal(await claim(lease),null);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await stop(lease),false,'sending counts as work');
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[owned]);
  assert.equal(await stop(lease),true);
  assert.equal(await enqueue(A,second),true,'late arrival after stop reservation remains pending');
  assert.equal(await claim(lease),null,'do not send while the phone is stopping');
  assert.equal(await get("select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where status='queued'"),1);
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_relay_enqueue(uuid,uuid,timestamptz)','execute') v"),false);
 }finally{await db.close();}
});

test('relay SQL: only an empty idle lane may stop, and a late arrival waits for confirmed power-off',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1)',[A]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)",[A]);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  const laneCall=(fn,...args)=>get('select platform_private.mobilerun_relay_'+fn+'('+[A,lease,...args].map((_,i)=>'$'+(i+1)).join(',')+') v',[A,lease,...args]);
  const enqueue=booking=>get('select platform_private.mobilerun_relay_enqueue($1,$2,now()) v',[A,booking]);
  assert.equal(await laneCall('reserve_start'),false,'an empty queue must not boot the phone');
  assert.equal(await enqueue(first),true);
  assert.equal(await laneCall('reserve_start'),true);
  assert.equal(await laneCall('reserve_start'),false,'start reservation cannot be reused');
  assert.equal(await laneCall('claim'),null);
  assert.equal(await laneCall('reconcile_device','ready'),true);
  const job=await laneCall('claim');
  assert.ok(job);
  assert.equal(await laneCall('reserve_stop'),false);
  await db.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where id=$1",[job]);
  assert.equal(await laneCall('mark_idle'),true);
  assert.equal(await laneCall('reserve_stop'),false,'initial idle grace is not skipped');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await laneCall('reserve_stop'),true);
  assert.equal(await enqueue(second),true);
  assert.equal(await laneCall('reconcile_device','ready'),false,'the phone cannot be reclaimed while shutdown is pending');
  assert.equal(await laneCall('reserve_start'),false);
  assert.equal(await laneCall('claim'),null);
  assert.equal(await laneCall('reconcile_device','stopped'),true);
  assert.equal(await laneCall('reserve_start'),true);
 }finally{await db.close();}
});

test('actual member audit → queued booking → scoped payload → one durable provider receipt',async()=>{
 const db=new PGlite();
 const schema='business_0870f970075f444dba5388374ffc2706';
 try{
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);
   create schema ${schema};
   create table ${schema}.bookings(id uuid primary key, updated_at timestamptz, contact_source text,
    status text,start_at timestamp,party_size int,technician_id uuid,member_id uuid);
   create table ${schema}.booking_technicians(id uuid,name text);
   create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
   create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.members(id uuid,salutation text,phone text);
   create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
  await db.query("insert into platform_private.tenants values ($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61'),($3,null,'other')",[A,schema,B]);
  await db.exec(sql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  const run=(action,lease=null,id=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[A,action,lease,id,value]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values ($1,true),($2,true)",[A,B]);
  await db.query(`insert into ${schema}.bookings values($1,now(),'member','pending','2026-12-21 09:30',1,null,$2)`,[first,B]);
  await db.query(`insert into ${schema}.members values ($1,'先生','0912345678')`,[B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓60分',1)`,[first]);
  const audit=(role,action)=>db.query(`insert into ${schema}.booking_audit_events values($1,'success','booking',$2,$3)`,[role,action,first]);
  const count=()=>get('select count(*)::int v from platform_private.mobilerun_booking_relay_jobs');
  await audit('admin','BOOKING_REQUESTED');
  await audit('member','BOOKING_UPDATED');
  assert.equal(await count(),0);
  await audit('member','BOOKING_REQUESTED');
  await audit('member','BOOKING_REQUESTED');
  assert.equal(await count(),1);
  assert.equal(await get('select public.mobilerun_relay_test_tenant() v'),A);
  const lease=await run('acquire');
  assert.ok(lease);
  assert.equal(await run('resume',lease),true);
  assert.equal(await run('reconcile',lease,null,'ready'),true);
  const job=await run('claim',lease);
  const payload=await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,job.id]);
  assert.equal(payload.bookingDate,'2026-12-21');
  assert.equal(payload.participants[0].items[0].serviceTitle,'指壓60分');
  assert.doesNotMatch(JSON.stringify(payload),/0912345678/);
  assert.equal(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[B,lease,job.id]),null);
  assert.equal(await run('record_task',lease,job.id,'provider-1'),true);
  assert.equal((await run('snapshot',lease)).active.checkDue,false);
  const receipt=(tenant)=>get("select public.mobilerun_relay_webhook_wake($1,'provider-1') v",[tenant]);
  assert.equal(await receipt(B),false);
  assert.equal(await receipt(A),true);
  assert.equal(await receipt(A),false);
  assert.equal((await run('snapshot',lease)).active.checkDue,true);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_worker(uuid,text,uuid,uuid,text)','execute') v"),false);
  assert.equal(await run('finish',lease,job.id,'sent'),true);
  assert.equal((await run('snapshot',lease)).active,null);
  assert.equal(await run('release',lease),true);
 }finally{await db.close();}
});
