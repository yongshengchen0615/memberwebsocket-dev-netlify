const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const sql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261217201700_mobilerun_booking_relay_queue.sql'),'utf8');
const cancelSql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261218001500_mobilerun_cancel_request_snapshot.sql'),'utf8');
const routingSql=readFileSync(resolve(__dirname,'../../supabase/migrations/20261218030128_mobilerun_destination_routes.sql'),'utf8');
const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002';
const first='20000000-0000-4000-8000-000000000001',second='20000000-0000-4000-8000-000000000002',third='20000000-0000-4000-8000-000000000003';
test('relay SQL: queue does not lose an arrival or duplicate a claim around shutdown',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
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
  assert.equal(await get("select has_function_privilege('authenticated','platform_private.mobilerun_relay_enqueue(uuid,uuid,timestamptz,text)','execute') v"),false);
 }finally{await db.close();}
});

test('relay SQL: only an empty idle lane may stop, and a late arrival waits for confirmed power-off',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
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
    status text,start_at timestamp,party_size int,technician_id uuid,member_id uuid,service_recipient_member_id uuid);
   create table ${schema}.booking_technicians(id uuid,name text);
   create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
   create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int);
   create table ${schema}.members(id uuid,salutation text,phone text,surname text);
   create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);`);
  await db.query("insert into platform_private.tenants values ($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61'),($3,null,'other')",[A,schema,B]);
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(sql,args=[]) => (await db.query(sql,args)).rows[0]?.v;
  const run=(action,lease=null,id=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[A,action,lease,id,value]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values ($1,true),($2,true)",[A,B]);
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 09:30',1,null,$2)`,[first,B]);
  await db.query(`insert into ${schema}.members values ($1,'mr','0912345678','合成王')`,[B]);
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
  assert.equal(payload.participants[0].gender,'male');
  await db.query(`update ${schema}.members set salutation='ms' where id=$1`,[B]);
  assert.equal((await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,job.id])).participants[0].gender,'male','job facts are captured before later edits');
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
  await audit('member','BOOKING_CANCELLATION_REQUESTED');
  assert.equal(await count(),2,'successful member cancellation request must queue immediately');
  assert.equal(await get(`select status v from ${schema}.bookings where id=$1`,[first]),'pending');
  await db.transaction(async tx=>{
   await tx.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_CANCELLED_DIRECT',$1)`,[first]);
   await tx.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[first]);
  });
  await audit('admin','BOOKING_CANCELLATION_APPROVED');
  assert.equal(await count(),2,'later approval must not duplicate the cancellation');
  await audit('member','BOOKING_CANCELLED_DIRECT');
  assert.equal(await count(),2,'one cancellation distinct from creation');
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await run('reserve_stop',lease),false,'queued cancellation prevents shutdown');
  const cancelled=await run('claim',lease);
  assert.equal(cancelled.eventKind,'cancelled');
  assert.notEqual(cancelled.id,job.id);
  assert.ok(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,cancelled.id]));
  assert.equal(await run('reserve_stop',lease),false,'sending cancellation prevents shutdown');
  assert.equal(await run('record_task',lease,cancelled.id,'provider-2'),true);
  assert.equal(await run('finish',lease,cancelled.id,'sent'),true);
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 10:30',1,null,$2)`,[second,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'腳底60分',1)`,[second]);
  const auditSecond=(role,action)=>db.query(`insert into ${schema}.booking_audit_events values($1,'success','booking',$2,$3)`,[role,action,second]);
  await auditSecond('member','BOOKING_REQUESTED');
  await auditSecond('member','BOOKING_CANCELLATION_REQUESTED');
  await db.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[second]);
  await auditSecond('admin','BOOKING_CANCELLATION_APPROVED');
  assert.equal(await count(),4,'rapid cancellation must leave exactly two independent notifications');
  for(const kind of ['created','cancelled']){
   const pending=await run('claim',lease);
   assert.equal(pending.eventKind,kind,'send creation before cancellation');
   const facts=await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,pending.id]);
   assert.equal(facts?.participants[0]?.items[0]?.serviceTitle,'腳底60分','rapid state change must not erase event facts');
   assert.doesNotMatch(JSON.stringify(facts),/0912345678/);
   assert.equal(await run('record_task',lease,pending.id,'provider-'+kind),true);
   assert.equal(await run('finish',lease,pending.id,'sent'),true);
  }
  assert.equal(await get('select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where event_payload is not null'),0,'finished jobs no longer hold the event payload');
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 11:30',1,null,$2)`,[third,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓90分',1)`,[third]);
  await db.transaction(async tx=>{
   await tx.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_CANCELLED_DIRECT',$1)`,[third]);
   await tx.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1`,[third]);
  });
  assert.equal(await count(),5,'legacy direct cancellation queues even when its audit is written before updating status');
  const direct=await run('claim',lease);
  assert.equal(direct.eventKind,'cancelled');
  assert.ok(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,direct.id]));
  assert.equal(await run('record_task',lease,direct.id,'provider-direct'),true);
  assert.equal(await run('finish',lease,direct.id,'sent'),true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  const approved='20000000-0000-4000-8000-000000000004';
  const other='20000000-0000-4000-8000-000000000005';
  await db.query("insert into platform_private.mobilerun_relay_acceptance(tenant_id,member_id,expires_at) values($1,$2,clock_timestamp()+interval '20 minutes')",[A,B]);
  for(const [id,owner] of [[other,A],[approved,B]]){
   await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,technician_id,member_id) values($1,now(),'member','pending','2026-12-21 12:30',1,null,$2)`,[id,owner]);
   await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'指壓90分',1)`,[id]);
   await db.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_REQUESTED',$1)`,[id]);
  }
  assert.equal(await count(),6,'the acceptance window must not queue another member');
  const acceptance=await run('claim',lease);
  const loadAcceptance=()=>get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,acceptance.id]);
  assert.equal((await loadAcceptance()).contact.name,'合成王小姐');
  assert.equal((await loadAcceptance()).contact.phone,'0912345678');
  assert.equal(await get("select has_table_privilege('authenticated','platform_private.mobilerun_relay_acceptance','update') v"),false);
  await db.query("update platform_private.mobilerun_relay_acceptance set expires_at=clock_timestamp()-interval '1 second' where tenant_id=$1",[A]);
  assert.equal(await loadAcceptance(),null,'expired scope does not fall back to sending');
  assert.equal(await run('finish',lease,acceptance.id,'review'),true);
  await db.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[A]);
  assert.equal(await run('reserve_stop',lease),true,'all new and cancelled notifications have finished');
  assert.equal(await run('release',lease),true);

  // Isolated test fixture only: close the expired single-contact grant.
  await db.query("delete from platform_private.mobilerun_relay_acceptance where tenant_id=$1",[A]);
  await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['甲櫃檯','乙櫃檯']]);
  await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  const sample='20000000-0000-4000-8000-000000000006';
  await db.query(`insert into ${schema}.bookings(id,updated_at,contact_source,status,start_at,party_size,member_id) values($1,now(),'member','cancelled','2026-12-21 13:30',1,$2)`,[sample,B]);
  await db.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'隔離測試',1)`,[sample]);
  await db.query(`insert into ${schema}.booking_audit_events values('admin','success','booking','BOOKING_CANCELLATION_APPROVED',$1)`,[sample]);
  assert.equal(await count(),6,'administrative approval alone never sends a member-origin notification');
  await db.query(`update ${schema}.bookings set status='pending' where id=$1`,[sample]);
  await db.query(`insert into ${schema}.booking_audit_events values('member','success','booking','BOOKING_REQUESTED',$1),('member','success','booking','BOOKING_CANCELLATION_REQUESTED',$1)`,[sample]);
  assert.equal(await count(),10,'two destinations for each member event');
  const fanout=(await db.query('select event_kind,chat_name,event_payload from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 order by event_kind,chat_name',[sample])).rows;
  assert.deepEqual(fanout.map(row=>[row.event_kind,row.chat_name]),[
   ['cancelled','乙櫃檯'],['cancelled','甲櫃檯'],['created','乙櫃檯'],['created','甲櫃檯'],
  ]);
  assert.ok(fanout.every(row=>row.event_payload?.participants?.[0]?.items?.[0]?.serviceTitle==='隔離測試'));
  assert.doesNotMatch(JSON.stringify(fanout),/0912345678|合成王/);
 }finally{await db.close();}
});

test('AC-885-004 route snapshots never share implicitly or reuse a revoked target',async()=>{
 const db=new PGlite();
 try {
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  const list=(tenant,rev,names)=>get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',[tenant,rev,names]);
  const mode=(tenant,epoch,value)=>get('select platform_private.mobilerun_save_route_mode($1,$2,$3) v',[tenant,epoch,value]);
  const snapshot=async tenant=>(await db.query('select * from platform_private.mobilerun_destination_targets($1) order by chat_name',[tenant])).rows;
  async function allowed(tenant,target){
   return get('select platform_private.mobilerun_destination_is_current($1,$2,$3) v',[tenant,target.route_epoch,target.destination_id]);
  }
  const common=await list(null,null,['共用櫃檯']);
  const firstRev=await list(A,null,['甲櫃檯','乙櫃檯']);
  await list(B,null,['他店櫃檯']);
  assert.deepEqual(await snapshot(A),[],'no default shared list');
  const dedicated=await mode(A,null,'dedicated');
  const old=await snapshot(A);
  assert.equal(old.length,2);
  assert.equal(await allowed(A,old[0]),true);
  assert.equal(await allowed(B,old[0]),false);
  assert.deepEqual(await snapshot(B),[]);
  const nextRev=await list(A,firstRev,[old[0].chat_name,'新櫃檯']);
  assert.equal(await allowed(A,old[0]),true,'unchanged target does not needlessly lose queued work');
  assert.equal(await allowed(A,old[1]),false);
  const restored=await list(A,nextRev,old.map(d=>d.chat_name));
  assert.equal(await allowed(A,old[1]),false,'adding a removed name issues a fresh identity');
  assert.equal((await snapshot(A)).length,2);
  const shared=await mode(A,dedicated,'shared');
  const sharedTargets=await snapshot(A);
  assert.deepEqual(sharedTargets.map(t=>t.chat_name),['共用櫃檯']);
  await mode(A,shared,'dedicated');
  assert.equal(await allowed(A,old[0]),false,'a previous epoch is not resurrected');
  assert.equal(await allowed(A,sharedTargets[0]),false);
  await assert.rejects(list(null,null,['舊副本']),/RELAY_CONFIG_CONFLICT/);
  await assert.rejects(list(A,restored,['同名','同名']),/RELAY_DESTINATIONS_INVALID/);
  await assert.rejects(list(A,restored,['不安全\n名稱']),/RELAY_DESTINATIONS_INVALID/);
  await list(null,common,[]);
  await mode(B,null,'shared');
  assert.deepEqual(await snapshot(B),[],'empty shared list does not fall back to the dedicated list');
  for(const role of ['anon','authenticated','service_role']){
   assert.equal(await get("select has_function_privilege($1,'platform_private.mobilerun_save_destination_list(uuid,uuid,text[])','execute') v",[role]),false);
  }
 }finally{await db.close();}
});

test('AC-885-005 freezes both destinations per event, dedupes and never backfills after edits',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql);
  await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase,idle_since) values($1,true,'owned',now()-interval '2 minutes'),($2,false,'off',null)",[A,B]);
  const list=(rev,names)=>get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',[A,rev,names]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  const rev=await list(null,['甲櫃檯','乙櫃檯']);
  const enqueue=(booking,kind,scoped=false)=>get('select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),$3,$4,$5) v',
    [A,booking,kind,JSON.stringify({bookingDate:'2026-12-24',startTime:'08:30'}),scoped]);
  const rows=async(booking,kind)=>(await db.query(
    'select id,destination_id,chat_name,route_epoch from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and event_kind=$3 order by chat_name',
    [A,booking,kind])).rows;
  assert.equal(await enqueue(first,'created'),true);
  const issued=await rows(first,'created');
  assert.equal(issued.length,2);
  assert.ok(issued.every(entry=>entry.route_epoch===epoch&&entry.destination_id));
  assert.equal(await enqueue(first,'cancelled'),true);
  assert.equal((await rows(first,'cancelled')).length,2);
  assert.equal(await enqueue(first,'created'),false);
  const rev2=await list(rev,['乙櫃檯','丙櫃檯']);
  assert.equal(await enqueue(first,'created'),false);
  assert.deepEqual(await rows(first,'created'),issued);
  assert.equal(await enqueue(second,'created',true),false,'real contact grants cannot fan out');
  assert.equal((await rows(second,'created')).length,0);
  const rev3=await list(rev2,[]);
  assert.equal(await enqueue(third,'created'),false);
  await list(rev3,['新加櫃檯']);
  assert.equal(await enqueue(third,'created'),false,'old event that had no destination is never backfilled');
  assert.equal((await rows(third,'created')).length,0);
  const lease=await get('select platform_private.mobilerun_relay_acquire($1) v',[A]);
  assert.ok(lease);
  assert.equal(await get('select platform_private.mobilerun_relay_reserve_stop($1,$2) v',[A,lease]),false,'pending siblings fence the common device');
 }finally{await db.close();}
});

test('AC-885-006 dispatch requires live authorization and persists a scoped outcome',async()=>{
 const db=new PGlite();
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql); await db.exec(cancelSql);
  await db.exec(routingSql);
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query("insert into platform_private.tenants(id,runtime_schema,slug) values($1,'business_0870f970075f444dba5388374ffc2706','m-ff3d6e0d817f4cb2adb813d01b798e61'),($2,'other','other')",[A,B]);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[A]);
  const rev=await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['甲店','乙店']]);
  await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  await get("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created',$3::jsonb,false) v",[A,first,JSON.stringify({bookingDate:'2099-03-01'})]);
  const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[A]);
  const worker=(action,id=null,value=null)=>get('select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[A,action,lease,id,value]);
  const one=await worker('claim');
  assert.ok(one.destination);
  const admit=(id,name,l=lease,tenant=A)=>get('select public.mobilerun_relay_authorize_destination($1,$2,$3,$4) v',[tenant,l,id,name]);
  const payload=(id,l=lease)=>get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[A,l,id]);
  const outcome=(job,state,reason)=>get('select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[A,lease,job,state,reason]);
  assert.equal(await admit(one.id,one.destination),true);
  assert.equal(await admit(one.id,'第三間'),false);
  assert.equal(await admit(one.id,one.destination,B),false);
  assert.equal(await admit(one.id,one.destination,lease,B),false);
  assert.equal((await payload(one.id)).bookingDate,'2099-03-01');
  assert.equal(await get('select public.mobilerun_relay_payload($1,$2,$3) v',[A,lease,one.id]),null,'old worker cannot dispatch new jobs to the legacy room');

  await get('select platform_private.mobilerun_save_destination_list($1,$2,$3) v',
    [A,rev,['甲店','乙店'].filter(name=>name!==one.destination)]);
  assert.equal(await admit(one.id,one.destination),false,'a removed destination fails just before sending');
  assert.equal(await payload(one.id),null);
  assert.equal(await outcome(one.id,'cancelled','route_revoked'),true);
  const two=await worker('claim');
  assert.notEqual(two.destination,one.destination);
  assert.equal(await worker('record_task',two.id,'verified-task-id'),true);
  assert.equal((await worker('snapshot')).active.destination,two.destination);
  assert.equal(await outcome(two.id,'review','chat_not_found'),true);
  assert.equal(await outcome(two.id,'sent',null),false);
  assert.deepEqual((await db.query('select status,failure_reason,event_payload from platform_private.mobilerun_booking_relay_jobs order by status')).rows,[
   {status:'cancelled',failure_reason:'route_revoked',event_payload:null},
   {status:'review',failure_reason:'chat_not_found',event_payload:null},
  ]);
  assert.equal(await get("select has_function_privilege('authenticated','public.mobilerun_relay_authorize_destination(uuid,uuid,uuid,text)','execute') v"),false);
 }finally{await db.close();}
});

test('AC-885-007 only current platform root may read or atomically change route settings',async()=>{
 const db=new PGlite();
 const root='U'+ 'a'.repeat(32), merchant='U'+'b'.repeat(32);
 try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
   create schema platform_private;
   create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);
   create table public.admins(id uuid primary key,line_user_id text,role text,status text);
   create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);`);
  await db.exec(sql);await db.exec(cancelSql);await db.exec(routingSql);
  await db.query('insert into platform_private.tenants(id) values($1),($2)',[A,B]);
  await db.query("insert into public.admins values($1,$3,'admin','active'),($2,$4,'admin','active')",[A,B,root,merchant]);
  await db.query('insert into platform_private.super_admins values($1,$2,true,true)',[A,root]);
  const call=async (actor,tenant,action,m=null,epoch=null,rev=null,names=null)=>(await db.query(
   'select public.platform_mobilerun_route_settings($1,$2,$3,$4,$5,$6,$7) v',
   [actor,tenant,action,m,epoch,rev,names])).rows[0]?.v;
  await assert.rejects(call(merchant,A,'read'),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(call(merchant,null,'save',null,null,null,['未授權']),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(call(root,'10000000-0000-4000-8000-000000000003','read'),/PLATFORM_TENANT_NOT_FOUND/);
  const shared=await call(root,null,'save',null,null,null,['共同櫃檯']);
  assert.deepEqual(shared.names,['共同櫃檯']);
  const t=await call(root,A,'save','dedicated',null,null,['專用櫃檯']);
  assert.equal(t.mode,'dedicated');
  assert.deepEqual(t.names,['專用櫃檯']);
  assert.deepEqual((await call(root,B,'read')).names,[]);
  await assert.rejects(call(root,A,'save','shared',null,t.revision,['應回滾']),/RELAY_CONFIG_CONFLICT/);
  assert.deepEqual((await call(root,A,'read')).names,['專用櫃檯'],'stale mode rolls back list edit too');
  await db.query('insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled) values($1,true)',[A]);
  await db.query("select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created',$3::jsonb,false)",[A,first,JSON.stringify({privateSecret:'must-not-return'})]);
  const reports=async(actor,tenant,chat=null)=>(await db.query(
   'select public.platform_mobilerun_route_reports($1,$2,$3,null,null) v',[actor,tenant,chat])).rows[0]?.v;
  await assert.rejects(reports(merchant,A),/PLATFORM_ADMIN_REQUIRED/);
  assert.deepEqual((await reports(root,B)).rows,[]);
  assert.deepEqual((await reports(root,A,'不匹配')).rows,[]);
  const results=(await reports(root,A,'專用櫃檯')).rows;
  assert.equal(results.length,1);
  assert.equal(results[0].bookingId,first);
  assert.equal(results[0].status,'queued');
  assert.equal(results[0].destination,'專用櫃檯');
  assert.deepEqual(results[0].eventProgress,{total:1,sent:0,pending:1,complete:false});
  assert.doesNotMatch(JSON.stringify(results),/privateSecret|must-not-return|event_payload|provider_task_id/);
  await db.query('update platform_private.super_admins set enabled=false where admin_id=$1',[A]);
  await assert.rejects(call(root,A,'read'),/PLATFORM_ADMIN_REQUIRED/);
  const signature='public.platform_mobilerun_route_settings(text,uuid,text,text,uuid,uuid,text[])';
  const [has]=(await db.query("select has_function_privilege('authenticated',$1,'execute') as member,has_function_privilege('service_role',$1,'execute') as edge",[signature])).rows;
  assert.deepEqual(has,{member:false,edge:true});
 }finally{await db.close();}
});

test('AC-900 contact data is scoped to the authorized booking and current destination',async()=>{
 const db=new PGlite();
 const schema='business_0870f970075f444dba5388374ffc2706';
 try{
  await db.exec('create role anon; create role authenticated; create role service_role; create schema platform_private; create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text);');
  await db.exec(sql); await db.exec(cancelSql); await db.exec(routingSql);
  await db.exec(readFileSync(resolve(__dirname,'../../supabase/migrations/20261218085800_mobilerun_contact_authorization.sql'),'utf8'));
  await db.exec(`create schema ${schema};
   create table ${schema}.bookings(id uuid primary key, member_id uuid, contact_source text,
    contact_surname text, contact_salutation text, contact_phone text);
   create table ${schema}.members(id uuid primary key, surname text, salutation text, phone text, display_name text);`);
  await db.exec('alter table platform_private.tenants add column name text');
  const get=async(text,args=[]) => (await db.query(text,args)).rows[0]?.v;
  await db.query('insert into platform_private.tenants(id,runtime_schema,slug) values($1,$2,$3),($4,$5,$6)',[A,schema,'m-ff3d6e0d817f4cb2adb813d01b798e61',B,'other','other']);
  await db.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[A]);
  await db.query("update platform_private.tenants set name='合成商家' where id=$1",[A]);
  await db.query(`insert into ${schema}.members values($1,'不同會員','mr','0900000000','不同會員')`,[B]);
  await db.query(`insert into ${schema}.bookings values($1,$2,'member','合成林','ms','0912000000')`,[first,B]);
  const epoch=await get("select platform_private.mobilerun_save_route_mode($1,null,'dedicated') v",[A]);
  await get('select platform_private.mobilerun_save_destination_list($1,null,$2) v',[A,['合成櫃檯一','合成櫃檯二']]);
  const destinations=(await db.query('select * from platform_private.mobilerun_destination_targets($1)',[A])).rows;
  const allowed=destinations.find(d=>d.chat_name==='合成櫃檯一');
  await db.query("insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,booking_id,granted_at,expires_at) values($1,$2,$3,$4,now()-interval '1 second',now()+interval '5 minutes')",[A,allowed.destination_id,epoch,first]);
  for(const kind of ['created','cancelled']){
   assert.equal(await get('select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),$3,$4,false) v',[A,first,kind,JSON.stringify({partySize:1})]),true);
   const lease=await get("select public.mobilerun_relay_worker($1,'acquire') v",[A]);
   for(let i=0;i<2;i++){
    const job=await get("select public.mobilerun_relay_worker($1,'claim',$2) v",[A,lease]);
    const payload=await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[A,lease,job.id]);
    assert.equal(await get('select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[B,lease,job.id]),null);
    if(job.destination==='合成櫃檯一'){
     assert.deepEqual(payload.contact,{name:'合成林小姐',phone:'0912000000'});
     assert.equal(payload.frontdeskBusiness,'合成商家');
    }
    else assert.equal(payload.contact,undefined);
    const authorized=()=>get('select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[A,lease,job.id,job.destination]);
    assert.equal(await authorized(),job.destination==='合成櫃檯一');
    if(job.destination==='合成櫃檯一'&&kind==='cancelled'){
     await db.query("update platform_private.mobilerun_contact_grants set granted_at=now()-interval '2 seconds',expires_at=now()-interval '1 second'");
     assert.equal(await authorized(),false,'an expired grant cannot submit previously loaded contact');
    }
    assert.equal(await get("select public.mobilerun_relay_worker($1,'finish',$2,$3,'review') v",[A,lease,job.id]),true);
   }
   await get("select public.mobilerun_relay_worker($1,'release',$2) v",[A,lease]);
  }
 }finally{await db.close();}
});
