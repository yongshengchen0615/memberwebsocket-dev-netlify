const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migrate=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const tenant='10000000-0000-4000-8000-000000000002',admin='10000000-0000-4000-8000-000000000001',schema='business_'+tenant.replaceAll('-',''),root='U'+'a'.repeat(32);

async function relayFixture(t,rooms=['Z先設定','A後設定']){
 const {db}=await database();t.after(()=>db.close());
 await db.exec(`create schema platform_private;create schema ${schema};
  create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz);
  create table public.admins(id uuid primary key,line_user_id text,role text,status text);
  create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
  create table ${schema}.booking_audit_events(actor_role text,result text,target_type text,action text,target_id text);
  create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
  create schema net;create table net.calls(body jsonb);
  create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
  returns bigint language sql as $$ insert into net.calls values($2);select 1::bigint $$;`);
 for(const file of ['20261217201700_mobilerun_booking_relay_queue.sql','20261218001500_mobilerun_cancel_request_snapshot.sql','20261218030128_mobilerun_destination_routes.sql','20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql','20261219001500_mobilerun_shared_dispatch.sql','20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql','20261219003000_mobilerun_shop_activation.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql','20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql','20261219113200_mobilerun_recent_room_queue.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql','20261222073300_mobilerun_explicit_route_switch.sql','20261222074000_mobilerun_merchant_forwarding_quota.sql'])await db.exec(migrate(file));
 const a=await db.connect(),b=await db.connect();
 assert.notEqual((await a.query('select pg_backend_pid() pid')).rows[0].pid,(await b.query('select pg_backend_pid() pid')).rows[0].pid);
 const q=(c,sql,args=[])=>(c.query(sql,args)).then(r=>r.rows[0]?.v);
 await a.query("insert into platform_private.tenants values($1,$2,'synthetic','active','合成商家',null)",[tenant,schema]);
 await a.query("insert into public.admins values($1,$2,'admin','active')",[admin,root]);
 await a.query('insert into platform_private.super_admins values($1,$2,true,true)',[admin,root]);
 await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,tenant,rooms]);
 const quota=(c,action='read',value=null,revision=null)=>q(c,'select public.platform_mobilerun_quota_settings($1,$2,$3,$4,$5) v',[root,tenant,action,value,revision]);
 const worker=(c,action,lease=null,id=null,value=null)=>q(c,'select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[tenant,action,lease,id,value]);
 return {db,a,b,q,quota,worker};
}

test('PostgreSQL 17 AC-RELAY-QUOTA-005 parallel events and terminal receipts cannot overspend or double top up',async t=>{
 const {db,a,b,q,quota,worker}=await relayFixture(t);
 await quota(a,'set',1);
 const event=c=>q(c,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[tenant,crypto.randomUUID()]);
 assert.deepEqual(await Promise.all([event(a),event(b)]),[true,true]);
 const queued=(await a.query("select chat_name,quota_state from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='queued'",[tenant])).rows;
 assert.deepEqual(queued,[{chat_name:'Z先設定',quota_state:'reserved'}]);
 assert.equal((await a.query("select count(*)::int n from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='cancelled' and failure_reason='quota_exhausted'",[tenant])).rows[0].n,3);
 const read1=await quota(a);assert.deepEqual([read1.remaining,read1.reserved,read1.available],[1,1,0]);
 const lease=await worker(a,'acquire');assert.ok(lease);
 assert.equal(await worker(a,'resume',lease),true);assert.equal(await worker(a,'reconcile',lease,null,'ready'),true);
 const job=await worker(a,'claim',lease);assert.ok(job);assert.equal(job.destination,'Z先設定');
 assert.equal(await worker(a,'record_task',lease,job.id,'synthetic-task'),true);
 const finish=c=>q(c,'select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[tenant,lease,job.id,'sent',null]);
 assert.deepEqual((await Promise.all([finish(a),finish(b)])).toSorted(),[false,true]);
 const read2=await quota(a);assert.deepEqual([read2.remaining,read2.reserved,read2.available],[0,0,0]);
 const topups=await Promise.allSettled([quota(a,'topup',2,read2.revision),quota(b,'topup',2,read2.revision)]);
 assert.equal(topups.filter(r=>r.status==='fulfilled').length,1);
 assert.match(topups.find(r=>r.status==='rejected').reason.message,/RELAY_CONFIG_CONFLICT/);
 assert.equal((await quota(a)).remaining,2);
 assert.equal((await a.query("select count(*)::int n from platform_private.mobilerun_merchant_quota_changes where tenant_id=$1 and action='topup'",[tenant])).rows[0].n,1);
 assert.equal((await a.query("select count(*)::int n from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='queued'",[tenant])).rows[0].n,0,'no historic replay after refill');
 await db.exec(migrate('20261222114000_mobilerun_quota_delta.sql'));
 await t.test('AC-895-R4-07 independent root settings use one version per shop and count only authorized destinations',async()=>{
  const other=crypto.randomUUID(),staff='U'+'b'.repeat(32);
  await a.query("insert into platform_private.tenants values($1,$2,'synthetic-other','active','合成乙',null)",[other,'business_'+other.replaceAll('-','')]);
  await db.exec(migrate('20261226150500_mobilerun_force_room_settings.sql'));
  const read=(id=tenant,actor=root)=>q(a,'select public.platform_mobilerun_delivery_controls($1,$2) v',[actor,id]);
  const write=(c,on,revision=null,id=tenant,actor=root)=>q(c,'select public.platform_mobilerun_force_all_rooms($1,$2,$3,$4) v',[actor,id,on,revision]);
  const snapshot=async()=>q(a,`select jsonb_build_object('jobs',(select jsonb_agg(j order by id) from platform_private.mobilerun_booking_relay_jobs j),
   'route',public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null),
   'quota',public.platform_mobilerun_quota_settings($1,$2,'read',null,null),
   'grants',(select jsonb_agg(g order by destination_id) from platform_private.mobilerun_contact_grants g)) v`,[root,tenant]);
  const before=await snapshot();
  const empty={enabled:false,revision:null,eligibleRooms:0};
  assert.deepEqual((await read(other)).forceAllRooms,empty);
  assert.deepEqual(await read(),{quota:before.quota,forceAllRooms:{...empty,eligibleRooms:2}});
  assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_force_room_settings'),0,'reads must not seed settings');
  for(const role of ['anon','authenticated','service_role']){
   for(const fn of ['public.platform_mobilerun_delivery_controls(text,uuid)','public.platform_mobilerun_force_all_rooms(text,uuid,boolean,uuid)'])
    assert.equal(await q(a,"select has_function_privilege($1,$2,'EXECUTE') v",[role,fn]),role==='service_role');
   assert.equal(await q(a,"select has_table_privilege($1,'platform_private.mobilerun_force_room_settings','INSERT,SELECT,UPDATE,DELETE') v",[role]),false);
  }
  await assert.rejects(read(tenant,staff),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(write(a,true,null,tenant,staff),/PLATFORM_ADMIN_REQUIRED/);
  await assert.rejects(write(a,true,null,crypto.randomUUID()),/PLATFORM_TENANT_NOT_FOUND/);
  await assert.rejects(write(a,null),/RELAY_ROUTE_INVALID/);
  const race=async(enabled,revision)=>{
   const rows=await Promise.allSettled([write(a,enabled,revision),write(b,enabled,revision)]);
   assert.equal(rows.filter(x=>x.status==='fulfilled').length,1);
   assert.match(rows.find(x=>x.status==='rejected').reason.message,/RELAY_CONFIG_CONFLICT/);
   const value=rows.find(x=>x.status==='fulfilled').value;
   assert.equal(value.enabled,enabled);assert.equal(value.eligibleRooms,2);
   assert.match(value.revision,/^[0-9a-f-]{36}$/);assert.notEqual(value.revision,revision);
   assert.deepEqual((await read()).forceAllRooms,value);
   return value;
  };
  const first=await race(true,null),second=await race(false,first.revision);
  const saved=await write(a,true,second.revision);
  assert.deepEqual((await read(other)).forceAllRooms,empty);
  await assert.rejects(write(a,false,saved.revision,other),/RELAY_CONFIG_CONFLICT/);
  await assert.rejects(write(a,false,first.revision),/RELAY_CONFIG_CONFLICT/);
  assert.deepEqual(await snapshot(),before,'no changes to original route, quota, grants or historical jobs');
  await a.query('begin');
  try{
   const receipt=(id,kind='created')=>q(a,`insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
     values($1,$2,$3) returning force_all_rooms v`,[tenant,id,kind]);
   const pinned=crypto.randomUUID();
   assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_dispatch_events where force_all_rooms'),0,'old events never backfilled');
   assert.equal(await receipt(pinned),true);
   assert.equal(await receipt(pinned,'cancelled'),false);
   const off=await write(a,false,saved.revision);
   assert.equal(await receipt(crypto.randomUUID()),false);
   assert.equal(await q(a,"select force_all_rooms v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,pinned]),true,'toggling cannot rewrite the original policy');
   const restored=await write(a,true,off.revision);
   await a.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1 and destination_id=(select destination_id from platform_private.mobilerun_destination_targets($1) limit 1)',[tenant]);
   assert.deepEqual((await read()).forceAllRooms,{...restored,eligibleRooms:1},'single eligible room retains the saved preference');
   assert.equal(await receipt(crypto.randomUUID()),false,'a single authorized room always uses normal cancellation');
   await a.query('update platform_private.mobilerun_booking_relay_lanes set enabled=false where tenant_id=$1',[tenant]);
   assert.deepEqual((await read()).forceAllRooms,{...restored,eligibleRooms:0});
   await a.query('update platform_private.super_admins set enabled=false');
   await assert.rejects(write(a,false,restored.revision),/PLATFORM_ADMIN_REQUIRED/);
  }finally{await a.query('rollback');}
  assert.deepEqual((await read()).forceAllRooms,saved);
  await write(a,false,saved.revision);
 });
 const initial=await quota(a);
 const mutations=await Promise.allSettled([quota(a,'decrease',2,initial.revision),quota(b,'decrease',2,initial.revision)]);
 assert.equal(mutations.filter(x=>x.status==='fulfilled').length,1);
 assert.match(mutations.find(x=>x.status==='rejected').reason.message,/RELAY_CONFIG_CONFLICT/);
 let state=await quota(a);
 assert.deepEqual([state.remaining,state.reserved,state.available],[0,0,0]);
 await assert.rejects(quota(a,'decrease',1,state.revision),/RELAY_QUOTA_BELOW_RESERVED/);
 const refill=await Promise.allSettled([quota(a,'increase',2,state.revision),quota(b,'increase',2,state.revision)]);
 assert.equal(refill.filter(x=>x.status==='fulfilled').length,1);
 assert.match(refill.find(x=>x.status==='rejected').reason.message,/RELAY_CONFIG_CONFLICT/);
 state=await quota(a);
 assert.equal(state.remaining,2);
 await event(a);
 state=await quota(a);
 assert.deepEqual([state.remaining,state.reserved,state.available],[2,2,0]);
 const switched=await quota(a,'unlimited-on',0,state.revision);
 assert.equal(switched.unlimited,true);
 const job2=await worker(a,'claim',lease);
 assert.ok(job2);
 assert.equal(await worker(a,'record_task',lease,job2.id,'synthetic-delta-task'),true);
 const finish2=c=>q(c,'select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[tenant,lease,job2.id,'sent',null]);
 assert.deepEqual((await Promise.all([finish2(a),finish2(b)])).toSorted(),[false,true]);
 state=await quota(a);
 assert.equal(state.reserved,1);
 const restored=await quota(a,'unlimited-off',0,state.revision);
 assert.deepEqual([restored.remaining,restored.reserved,restored.available],[1,1,0]);
 assert.equal((await a.query('select count(*)::int n from platform_private.mobilerun_merchant_quotas where remaining<reserved or reserved<0')).rows[0].n,0);
 // Two native PostgreSQL connections race a last-receipt stop reservation
 // against a new authorized booking. Whichever wins the queue fence, the
 // arrival survives and cannot start while a stop is in flight.
 await db.exec(migrate('20261222143000_mobilerun_immediate_stop_after_receipt.sql'));
 const finalJob=await worker(a,'claim',lease);assert.ok(finalJob);
 assert.equal(await worker(a,'record_task',lease,finalJob.id,'synthetic-final-task'),true);
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,finalJob.id]),true);
 const drained=await quota(a);
 await quota(a,'increase',2,drained.revision);
 const stop=c=>q(c,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,lease,finalJob.id]);
 const [reserved,arrived]=await Promise.all([stop(a),event(b)]);
 assert.equal(arrived,true);
 assert.equal((await a.query("select count(*)::int n from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='queued'",[tenant])).rows[0].n,2);
 assert.equal(await q(a,'select phase v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[tenant]),reserved?'stopping':'owned');
 if(reserved)assert.equal(await worker(a,'claim',lease),null,'arrival must wait until stop reconciliation');
 assert.equal(await stop(b),false,'cannot reserve stop again when new jobs are queued');


});

test('PostgreSQL 17 AC-REPLY-LOCK: quoted confirmation never waits behind an in-flight member or route writer; receipts are idempotent',async t=>{
 const {db}=await database();t.after(()=>db.close());
 await db.exec(`create schema platform_private;create schema ${schema};
  create table platform_private.tenants(id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz,features jsonb default '{"booking":true}');
  create table public.admins(id uuid primary key,line_user_id text,role text,status text);
  create table platform_private.super_admins(admin_id uuid,line_user_id text,singleton boolean,enabled boolean);
  create table ${schema}.booking_audit_events(actor_line_user_id text,actor_role text,result text,target_type text,action text,target_id text,metadata jsonb);
  create table ${schema}.bookings(id uuid primary key,updated_at timestamptz not null,contact_source text,status text,start_at timestamp not null,
   member_id uuid,request_id text,cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz,admin_note text,confirmed_by text,confirmed_at timestamptz);
  create schema vault;create table vault.decrypted_secrets(name text,decrypted_secret text);
  create schema net;create table net.calls(body jsonb);
  create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int)
  returns bigint language sql as $$insert into net.calls values($2);select 1::bigint$$;`);
 for(const file of ['20261217201700_mobilerun_booking_relay_queue.sql','20261218001500_mobilerun_cancel_request_snapshot.sql','20261218030128_mobilerun_destination_routes.sql',
   '20261218085800_mobilerun_contact_authorization.sql','20261219000500_mobilerun_multishop_event_scope.sql','20261219001000_mobilerun_shared_device.sql',
   '20261219001500_mobilerun_shared_dispatch.sql','20261219002000_mobilerun_multishop_payload.sql','20261219002500_mobilerun_connect_shared_worker.sql',
   '20261219003000_mobilerun_shop_activation.sql','20261219003500_mobilerun_queue_cleanup.sql','20261219004000_mobilerun_shop_status.sql','20261219004500_mobilerun_self_serve_activation.sql',
   '20261219071000_mobilerun_legacy_contact_confirmation.sql','20261219083630_mobilerun_save_and_enable_route.sql','20261219103200_mobilerun_contact_failure_reason.sql',
   '20261219113200_mobilerun_recent_room_queue.sql','20261220003000_mobilerun_relay_queue_wait_observation.sql',
   '20261224090100_mobilerun_booking_reply_reference.sql','20261224090200_mobilerun_reply_scope.sql','20261224090300_mobilerun_reply_scan_queue.sql',
   '20261224090400_mobilerun_reply_review_receipt.sql','20261224090500_mobilerun_reply_scan_claim.sql','20261224090600_mobilerun_reply_wake_gate.sql',
   '20261224090700_mobilerun_reply_scope_fence.sql','20261224090800_mobilerun_reply_worker.sql','20261224090900_mobilerun_reply_review_summary.sql'])await db.exec(migrate(file));
 await db.exec(migrate('20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
 await db.exec(migrate('20261224091000_mobilerun_reply_confirmation.sql'));
 await db.exec(migrate('20261224120000_mobilerun_reply_inherit_rooms.sql'));
 await db.exec(migrate('20261224120100_mobilerun_reply_warm_cycle.sql'));
 await db.exec(migrate('20261224120200_mobilerun_reply_semantic_review.sql'));
 await db.exec(migrate('20261224120300_mobilerun_native_quote_diagnostic.sql'));
 await db.exec(migrate('20261225001000_mobilerun_native_covisible_proof.sql'));
 await db.exec(migrate('20261225001700_mobilerun_scoped_reply_confirmation_trial.sql'));
 assert.equal((await db.query('select native_quote_verified from platform_private.mobilerun_reply_runtime where singleton')).rows[0].native_quote_verified,false,'new migration never enables native capability');
 const a=await db.connect(),b=await db.connect();
 const q=(c,sql,args=[])=>(c.query(sql,args)).then(r=>r.rows[0]?.v);
 await a.query("insert into platform_private.tenants(id,runtime_schema,slug,status,name) values($1,$2,'synthetic','active','合成商家')",[tenant,schema]);
 await a.query("insert into public.admins values($1,$2,'admin','active')",[admin,root]);
 await a.query('insert into platform_private.super_admins values($1,$2,true,true)',[admin,root]);
 await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,tenant,['合成共用櫃檯']]);
 const room=await q(a,'select destination_id v from platform_private.mobilerun_destination_targets($1)',[tenant]);
 const current=await q(a,'select platform_private.mobilerun_reply_settings_write($1,true,30,null,null) v',[tenant]);
 assert.equal(current.enabled,true);
 await a.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=true where singleton");
 const prepare=async()=>{
  const booking=crypto.randomUUID(),version=await q(a,`insert into ${schema}.bookings
    (id,updated_at,contact_source,status,start_at,member_id,request_id,admin_note)
    values($1,clock_timestamp(),'member','pending','2099-01-01 09:30',$2,$3,'保留備註') returning updated_at::text v`,
   [booking,crypto.randomUUID(),'BOOK-'+crypto.randomUUID()]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created','{}',false) v",[tenant,booking,version]),true);
  await a.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=$2 where tenant_id=$1 and booking_id=$3",
   [tenant,crypto.randomUUID(),booking]);
  const ref=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,booking]);
  await a.query("update platform_private.mobilerun_reply_settings set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1",[tenant]);
  assert.equal(await q(a,'select platform_private.mobilerun_reply_plan_due() v'),1);
  const scan=await q(a,"select id v from platform_private.mobilerun_reply_scans where tenant_id=$1 and status='queued'",[tenant]);
  const lease=crypto.randomUUID(),task=crypto.randomUUID();
  await a.query("update platform_private.mobilerun_booking_relay_lanes set phase='owned',lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1",[tenant,lease]);
  await a.query("update platform_private.mobilerun_reply_scans set status='running',provider_task_id=$2 where id=$1",[scan,task]);
  return {booking,scan,lease,task,ref};
 };
 const finish=(c,x)=>q(c,'select public.mobilerun_reply_finish_verified($1,$2,$3,$4,$5::uuid[],$6::uuid[]) v',[tenant,x.lease,x.scan,x.task,[x.ref],[]]);
 await b.query("set statement_timeout='2s'");
 const locked=await prepare();
 // The ordinary writer already holds the booking row; it could need the
 // relay advisory lock at commit. A worker must not wait on that row.
 await a.query('begin');
 try{
  await a.query(`select id from ${schema}.bookings where id=$1 for update`,[locked.booking]);
  assert.equal(await finish(b,locked),true);
  assert.equal(await q(b,'select status v from platform_private.mobilerun_reply_scans where id=$1',[locked.scan]),'review');
  await a.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[locked.booking]);
  await a.query('commit');
 }catch(error){await a.query('rollback');throw error;}
 assert.equal(await q(b,`select status v from ${schema}.bookings where id=$1`,[locked.booking]),'cancelled');
 assert.equal(await q(b,`select count(*)::int v from ${schema}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[locked.booking]),0);
 // A real route activation acquires an audit-table lock before the shared
 // advisory lock. If held, preserve the active receipt for the next retry.
 const next=await prepare();
 await a.query('begin');
 try{
  await a.query(`lock table ${schema}.booking_audit_events in share row exclusive mode`);
  assert.equal(await finish(b,next),false);
  assert.equal(await q(b,'select status v from platform_private.mobilerun_reply_scans where id=$1',[next.scan]),'running');
  await a.query('commit');
 }catch(error){await a.query('rollback');throw error;}
 assert.deepEqual((await Promise.all([finish(a,next),finish(b,next)])).toSorted(),[false,true]);
 assert.equal(await q(a,`select status v from ${schema}.bookings where id=$1`,[next.booking]),'confirmed');
 assert.equal(await q(a,`select count(*)::int v from ${schema}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[next.booking]),1);
 // Two physical connections: remove the forwarding room while native reply
 // completion is waiting on the common queue lock. The committed revocation
 // must be visible to the stale worker and the booking must stay pending.
 const removed=await prepare();
 const cfg=await q(a,"select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,tenant]);
 await a.query('begin');
 let late;
 try{
  await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,$3,$4,$5::text[]) v',[root,tenant,cfg.epoch,cfg.revision,[]]);
  late=finish(b,removed);
  await a.query('commit');
 }catch(error){await a.query('rollback');if(late)await late.catch(()=>{});throw error;}
 await late;
 assert.equal(await q(a,`select status v from ${schema}.bookings where id=$1`,[removed.booking]),'pending');
 assert.equal(await q(a,`select count(*)::int v from ${schema}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[removed.booking]),0);
 assert.equal(await q(a,'select platform_private.mobilerun_reply_scan_scope($1) v',[removed.scan]),null);
 assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_reply_candidates($1,$2,20)',[tenant,room]),0);
 // Real physical connections race the one-time diagnostic grant, claim and
 // finalization. The old canonical merchant assertions above are unchanged;
 // create the isolated synthetic fixed TEST merchant after they complete.
 await a.query("update platform_private.mobilerun_reply_runtime set native_quote_verified=false where singleton");
 await a.query("update platform_private.mobilerun_booking_relay_lanes set phase='off',lease_id=null,lease_until=null,idle_since=null");
 await a.query("update platform_private.mobilerun_reply_scans set status='cancelled' where status in('queued','submitting','running')");
 await a.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where status in('queued','submitting','running')");
 const legacy='business_0870f970075f444dba5388374ffc2706',fixed=admin;
 await a.query(`create schema ${legacy};create table ${legacy}.bookings (like ${schema}.bookings including all);create table ${legacy}.booking_audit_events (like ${schema}.booking_audit_events including all)`);
 await a.query("insert into platform_private.tenants(id,runtime_schema,slug,status,name) values($1,$2,'m-ff3d6e0d817f4cb2adb813d01b798e61','active','合成指定TEST店')",[fixed,legacy]);
 await a.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'off')",[fixed]);
 const fixedRoute=await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,fixed,['櫃檯通知(測試)']]);
 const fixedDestination=await q(a,'select destination_id v from platform_private.mobilerun_destination_targets($1)',[fixed]);
 await q(a,'select platform_private.mobilerun_reply_settings_write($1,true,30,null,null) v',[fixed]);
 const fixedBooking=crypto.randomUUID(),fixedVersion=await q(a,`insert into ${legacy}.bookings(id,updated_at,contact_source,status,start_at,member_id,request_id,admin_note) values($1,clock_timestamp(),'member','pending','2099-01-01 09:30',$2,$3,'合成備註') returning updated_at::text v`,[fixedBooking,crypto.randomUUID(),'BOOK-'+crypto.randomUUID()]);
 assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created','{}',false) v",[fixed,fixedBooking,fixedVersion]),true);
 await a.query("update platform_private.mobilerun_booking_relay_jobs set status='sent',provider_task_id=gen_random_uuid()::text where tenant_id=$1 and booking_id=$2",[fixed,fixedBooking]);
 const fixedRef=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[fixed,fixedBooking]);
 const arm=c=>q(c,'select public.platform_mobilerun_native_diagnostic_arm($1,$2,$3,$4,$5) v',[root,fixed,fixedDestination,fixedRoute.epoch,fixedRef]);
 const permits=(await Promise.all([arm(a),arm(b)])).filter(Boolean);assert.equal(permits.length,1);
 await a.query("insert into vault.decrypted_secrets values('mobilerun_relay_worker_secret','synthetic-ci-worker-key')");
 const postsBefore=await q(a,'select count(*)::int v from net.calls');
 const dispatch=c=>q(c,'select public.platform_mobilerun_native_diagnostic_dispatch($1,$2,$3) v',[root,fixed,permits[0]]);
 assert.deepEqual((await Promise.all([dispatch(a),dispatch(b)])).toSorted(),[false,true]);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),postsBefore+1);
 const claim=c=>q(c,'select public.mobilerun_native_diagnostic_claim($1) v',[permits[0]]);
 const claims=(await Promise.all([claim(a),claim(b)])).filter(Boolean);assert.equal(claims.length,1);
 assert.equal(await q(b,'select public.mobilerun_relay_acquire_work($1) v',[fixed]),null);
 const proof={sameCredentialAccess:true,scopeOk:true,rawStructureOk:true,targetUnique:true,jumpVerified:true};
 const complete=c=>q(c,'select public.mobilerun_native_diagnostic_finish($1,$2,$3::jsonb) v',[permits[0],claims[0].lease,proof]);
 assert.deepEqual((await Promise.all([complete(a),complete(b)])).map(r=>r.jumpVerified).toSorted(),[false,true]);
 assert.equal(await q(a,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[fixed]),null);
 assert.equal(await q(a,`select status v from ${legacy}.bookings where id=$1`,[fixedBooking]),'pending');
 assert.equal(await q(a,'select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton'),false);
 const directPermit=await arm(a);assert.ok(directPermit);
 assert.equal(await q(a,'select public.platform_mobilerun_native_diagnostic_dispatch($1,$2,$3) v',[root,fixed,directPermit]),true);
 const directClaim=await q(a,'select public.mobilerun_native_diagnostic_claim($1) v',[directPermit]);assert.ok(directClaim);
 const directResult={...proof,jumpVerified:false,directVerified:true};
 const directComplete=c=>q(c,'select public.mobilerun_native_diagnostic_finish($1,$2,$3::jsonb) v',[directPermit,directClaim.lease,directResult]);
 const results=await Promise.all([directComplete(a),directComplete(b)]);
 assert.equal(results.filter(r=>r.directVerified===true).length,1);
 assert.ok(results.every(r=>r.jumpVerified===false));
 assert.equal(await q(a,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[fixed]),null);
 assert.equal(await q(a,`select status v from ${legacy}.bookings where id=$1`,[fixedBooking]),'pending');
 assert.equal(await q(a,'select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton'),false);
 // The scoped TEST trial has one proof, one scan, and one self-recipient.
 await a.query(`create table ${legacy}.members(id uuid primary key,line_user_id text not null)`);
 await a.query(`insert into ${legacy}.members select member_id,$2 from ${legacy}.bookings where id=$1`,[fixedBooking,root]);
 const trialArm=c=>q(c,'select public.platform_mobilerun_reply_trial_arm($1,$2) v',[root,directPermit]);
 const trials=(await Promise.all([trialArm(a),trialArm(b)])).filter(Boolean);assert.equal(trials.length,1);
 assert.equal(await q(a,'select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton'),false);
 const acquired=await q(a,'select public.mobilerun_relay_acquire_work($1) v',[fixed]);assert.equal(acquired.replyRelevant,true);
 const worker=(action,scan=null,task=null)=>q(a,'select public.mobilerun_reply_worker($1,$2,$3,$4,$5) v',[fixed,acquired.lease,action,scan,task]);
 assert.equal(await worker('resume'),true);assert.equal(await worker('ready'),true);
 const selected=await worker('claim');assert.equal(selected.id,trials[0]);assert.deepEqual(selected.references,[fixedRef]);
 const task=crypto.randomUUID();assert.equal(await worker('bind',selected.id,task),true);
 const trialFinish=c=>q(c,'select public.mobilerun_reply_finish_observed($1,$2,$3,$4,$5::uuid[],array[]::uuid[],$6::jsonb) v',[fixed,acquired.lease,selected.id,task,[fixedRef],{reference:fixedRef,decision:'success',text:'已安排'}]);
 await a.query('begin');try{
  await a.query(`select id from ${legacy}.members for update`);
  assert.equal(await trialFinish(b),false,'recipient row locked by another transaction must fail without waiting or notifying');
  assert.equal(await q(b,`select status v from ${legacy}.bookings where id=$1`,[fixedBooking]),'pending');
  await a.query('commit');
 }catch(error){await a.query('rollback');throw error;}
 assert.deepEqual((await Promise.all([trialFinish(a),trialFinish(b)])).toSorted(),[false,true]);
 assert.equal(await q(a,`select status v from ${legacy}.bookings where id=$1`,[fixedBooking]),'confirmed');
 assert.equal(await q(a,`select count(*)::int v from ${legacy}.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'`,[fixedBooking]),1);
 assert.equal(await q(a,'select native_quote_verified v from platform_private.mobilerun_reply_runtime where singleton'),false);
});

async function roomPairFixture(t,rooms){
 const {db,a,b,q,quota,worker}=await relayFixture(t,rooms);
 await db.exec(`create table ${schema}.bookings(id uuid primary key,updated_at timestamptz,contact_source text,status text,start_at timestamp,
    party_size int,technician_id uuid,member_id uuid,service_recipient_member_id uuid,contact_salutation text,contact_surname text,contact_phone text);
  create table ${schema}.booking_technicians(id uuid,name text);
  create table ${schema}.booking_participants(id uuid,booking_id uuid,position int,gender text,technician_id uuid);
  create table ${schema}.booking_participant_items(id uuid,participant_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
  create table ${schema}.booking_items(id uuid,booking_id uuid,created_at timestamptz,service_title text,quantity int,service_id uuid);
  create table ${schema}.booking_services(id uuid,female_requires_female_technician boolean);
  create table ${schema}.members(id uuid,salutation text,surname text,phone text);`);
 for(const file of [
  '20261219050500_mobilerun_member_booking_contact.sql',
  '20261222084301_mobilerun_female_onsite_snapshot.sql','20261222084302_mobilerun_start_empty_stop.sql',
  '20261222084303_mobilerun_cancelled_live_guard.sql','20261222105300_mobilerun_cancel_per_delivered_room.sql',
  '20261222114000_mobilerun_quota_delta.sql','20261222122300_mobilerun_relay_warm_claim.sql',
  '20261222122400_mobilerun_relay_phase_observation.sql','20261222143000_mobilerun_immediate_stop_after_receipt.sql',
  '20261224090100_mobilerun_booking_reply_reference.sql','20261226150500_mobilerun_force_room_settings.sql',
  '20261226153500_mobilerun_forced_room_pairs.sql'
 ])await db.exec(migrate(file));
 const balance=async(remaining,reserved)=>{
  const current=await quota(b);
  assert.deepEqual([current.remaining,current.reserved,current.available],[remaining,reserved,remaining-reserved]);
 };
 const audit=(c,id,action)=>c.query(`insert into ${schema}.booking_audit_events values('member','success','booking',$2,$1)`,[id,action]);
 const book=async()=>{
  const id=crypto.randomUUID();
  await a.query(`insert into ${schema}.bookings values($1,now(),'member','pending','2099-01-01 09:30',1,null,null,null,null,'合成','0000000000')`,[id]);
  await a.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'合成腳底',1,null)`,[id]);
  await audit(a,id,'BOOKING_REQUESTED');
  return id;
 };
 const jobs=async()=>(await b.query(`select id,booking_id,event_kind,chat_name,status,quota_state,paired_original_id,failure_reason,updated_at from platform_private.mobilerun_booking_relay_jobs
  where tenant_id=$1`,[tenant])).rows;
 const cancel=async(c,id)=>{
  await c.query('begin');
  try{
   const updated=await c.query(`update ${schema}.bookings set status='cancelled',updated_at=now() where id=$1 and status='pending'`,[id]);
   await audit(c,id,'BOOKING_CANCELLED_DIRECT');
   await c.query('commit');
   return updated.rowCount;
  }catch(error){await c.query('rollback');throw error;}
 };
 return {db,a,b,q,quota,worker,balance,book,jobs,cancel};
}

for(const scenario of ['off','single','paired','expired'])test('PostgreSQL 17 AC-895-R4-13 one credit, concurrent cancellation and repeated receipts: '+scenario,async t=>{
 const rooms=scenario==='single'?['Z先設定']:['Z先設定','A後設定'];
 const {db,a,b,q,quota,worker,balance,book,jobs,cancel}=await roomPairFixture(t,rooms);
 const limited=await quota(a,'unlimited-off',0);
 await quota(a,'increase',1,limited.revision);
 if(scenario!=='off')await q(a,'select public.platform_mobilerun_force_all_rooms($1,$2,true,null) v',[root,tenant]);
 const id=await book();
 const before=(await jobs()).filter(j=>j.status==='queued');
 assert.deepEqual(before.map(j=>[j.booking_id,j.event_kind,j.chat_name,j.quota_state]),[[id,'created',rooms[0],'reserved']]);
 await balance(1,1);
 // Two clients race the same direct cancellation. The losing writer replays
 // the audit event without changing the original cancellation timestamp.
 assert.deepEqual((await Promise.all([cancel(a,id),cancel(b,id)])).toSorted(),[0,1]);
 assert.equal(await q(b,`select status v from ${schema}.bookings where id=$1`,[id]),'cancelled');
 assert.equal(await q(b,"select count(*)::int v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='cancelled'",[tenant,id]),1);
 if(scenario==='off'||scenario==='single'){
  await balance(1,0);
  assert.ok((await jobs()).every(j=>j.status==='cancelled'));
  assert.equal((await jobs()).find(j=>j.id===before[0].id).quota_state,'released');
  return;
 }
 await balance(1,1);
 const lease=await worker(a,'acquire');assert.ok(lease);
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile',lease,null,'ready'),true);
 const send=async(c,job,kind)=>{
  assert.ok(job,kind);
  assert.deepEqual([job.bookingId,job.eventKind,job.destination],[id,kind,rooms[0]]);
  const payload=await q(c,'select public.mobilerun_relay_claimed_payload($1,$2,$3) v',[tenant,lease,job.id]);
  assert.equal(payload?.frontdeskContact,true);
  assert.equal(await q(c,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,lease,job.id,job.destination]),true);
  assert.equal(await worker(c,'record_task',lease,job.id,'synthetic-'+kind),true);
  const finish=client=>q(client,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]);
  assert.deepEqual((await Promise.all([finish(c),finish(b)])).toSorted(),[false,true]);
  await balance(0,0);
  return job.id;
 };
 const original=await send(a,await worker(a,'claim',lease),'created');
 assert.equal(original,before[0].id);
 assert.equal(await q(a,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,lease,original]),false);
 const other=await book();
 assert.ok((await jobs()).some(j=>j.booking_id===other&&j.status==='cancelled'),'another booking cannot use the pair at zero credit');
 const fresh=await db.connect();
 assert.notEqual(await q(fresh,'select pg_backend_pid() v'),await q(a,'select pg_backend_pid() v'));
 if(scenario==='expired'){
  const expired=await b.query(`update platform_private.mobilerun_contact_grants set granted_at=now()-interval '2 minutes',expires_at=now()-interval '1 minute'
   where tenant_id=$1 and destination_id=(select destination_id from platform_private.mobilerun_booking_relay_jobs where id=$2)`,[tenant,original]);
  assert.equal(expired.rowCount,1);
 }
 const next=await q(fresh,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[tenant,lease,original]);
 if(scenario==='expired')assert.equal(next,null);
 else await send(fresh,next,'cancelled');
 assert.equal(await worker(fresh,'claim',lease),null);
 const final=await jobs();
 assert.deepEqual(final.filter(j=>j.status==='sent').map(j=>j.event_kind).sort(),scenario==='expired'?['created']:['cancelled','created']);
 assert.deepEqual(final.filter(j=>j.quota_state==='charged').map(j=>j.id),[original]);
 assert.ok(final.filter(j=>j.booking_id!==id||j.chat_name!==rooms[0]).every(j=>j.status==='cancelled'));
 assert.equal(await q(fresh,`select status v from ${schema}.bookings where id=$1`,[id]),'cancelled');
 assert.equal(await q(fresh,'select count(*)::int v from net.calls'),0);
 await balance(0,0);
});

async function sharedRelayFixture(t,rooms=['合成甲群']){
 const {db,a,b,q,worker,quota}=await relayFixture(t,rooms);
 const other=crypto.randomUUID(),otherSchema='business_'+other.replaceAll('-','');
 await db.exec(`alter table platform_private.tenants add column features jsonb default '{"booking":true}';
  create schema ${otherSchema};
  create table ${otherSchema}.booking_audit_events (like ${schema}.booking_audit_events);
  create table ${schema}.bookings(id uuid primary key,status text);
  create table ${otherSchema}.bookings(id uuid primary key,status text);`);
 await a.query("insert into platform_private.tenants(id,runtime_schema,slug,status,name) values($1,$2,'synthetic-b','active','合成乙店')",[other,otherSchema]);
 await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,other,['合成乙群']]);
 await db.exec(migrate('20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
 for(const file of [
  '20261222084302_mobilerun_start_empty_stop.sql','20261222084303_mobilerun_cancelled_live_guard.sql',
  '20261222105300_mobilerun_cancel_per_delivered_room.sql','20261222114000_mobilerun_quota_delta.sql',
  '20261222122200_mobilerun_device_webhook_wake.sql','20261222122300_mobilerun_relay_warm_claim.sql',
  '20261222122400_mobilerun_relay_phase_observation.sql','20261222143000_mobilerun_immediate_stop_after_receipt.sql',
  '20261224090100_mobilerun_booking_reply_reference.sql','20261224090200_mobilerun_reply_scope.sql',
  '20261224090300_mobilerun_reply_scan_queue.sql','20261224090400_mobilerun_reply_review_receipt.sql',
  '20261224090500_mobilerun_reply_scan_claim.sql','20261224090600_mobilerun_reply_wake_gate.sql',
  '20261224090700_mobilerun_reply_scope_fence.sql','20261224090800_mobilerun_reply_worker.sql',
  '20261224090900_mobilerun_reply_review_summary.sql','20261224091000_mobilerun_reply_confirmation.sql',
  '20261224120000_mobilerun_reply_inherit_rooms.sql','20261224120100_mobilerun_reply_warm_cycle.sql',
  '20261224120200_mobilerun_reply_semantic_review.sql','20261224120300_mobilerun_native_quote_diagnostic.sql',
  '20261225001000_mobilerun_native_covisible_proof.sql','20261225001700_mobilerun_scoped_reply_confirmation_trial.sql',
  '20261225002350_mobilerun_reply_single_reference_round.sql','20261225002400_mobilerun_reply_capture_budget.sql',
  '20261226000100_mobilerun_reply_bind_claim_cycle.sql','20261226010300_mobilerun_reply_retired.sql',
  '20261226150500_mobilerun_force_room_settings.sql','20261226153500_mobilerun_forced_room_pairs.sql'
 ])await db.exec(migrate(file));
 const enqueue=async(shop=tenant)=>{
  const booking=crypto.randomUUID();
  await b.query(`insert into ${shop===tenant?schema:otherSchema}.bookings values($1,'pending')`,[booking]);
  assert.equal(await q(b,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[shop,booking]),true);
  return booking;
 };
 return {db,a,b,q,worker,quota,other,enqueue};
}

test('PostgreSQL 17 AC-895-R4-14 immediate cancellation stop, cross-shop unknown receipts and phone ownership',async t=>{
 const {db,a,b,q,worker,other,enqueue}=await sharedRelayFixture(t);
 const cancel=async booking=>{
  await b.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[booking]);
  await q(b,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'cancelled','{}',false) v",[tenant,booking]);
  assert.deepEqual((await b.query('select event_kind,status,failure_reason from platform_private.mobilerun_booking_relay_jobs where booking_id=$1',[booking])).rows,
   [{event_kind:'created',status:'cancelled',failure_reason:'booking_cancelled'}]);
 };
 const historical=await enqueue(other);
 await b.query("update platform_private.mobilerun_booking_relay_jobs set status='review',failure_reason='uncertain' where booking_id=$1",[historical]);
 const current=await enqueue(other);
 const otherLease=await q(b,"select public.mobilerun_relay_worker($1,'acquire') v",[other]);
 assert.equal(await q(b,"select public.mobilerun_relay_worker($1,'resume',$2) v",[other,otherLease]),true);
 assert.equal(await q(b,"select public.mobilerun_relay_worker($1,'reconcile_start',$2,null,'ready') v",[other,otherLease]),'owned');
 const otherJob=await q(b,"select public.mobilerun_relay_worker($1,'claim',$2) v",[other,otherLease]);
 assert.equal(otherJob.bookingId,current);
 await db.exec(migrate('20261226154000_mobilerun_stop_after_room_pairs.sql'));
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await q(a,"select has_function_privilege($1,'platform_private.mobilerun_relay_stop_blocked()','execute') v",[role]),false);
  assert.equal(await q(a,"select has_function_privilege($1,'public.mobilerun_relay_stop_after_receipt(uuid,uuid,uuid)','execute') v",[role]),role==='service_role');
 }
 // A job already in flight at migration time first becomes unknown afterwards.
 assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'review','uncertain') v",[other,otherLease,otherJob.id]),true);
 // The provider stops independently. An observation is not a stop reservation.
 assert.equal(await q(b,"select public.mobilerun_relay_worker($1,'reconcile',$2,null,'stopped') v",[other,otherLease]),true);
 assert.equal(await q(b,"select public.mobilerun_relay_worker($1,'release',$2) v",[other,otherLease]),true);
 await b.query("update platform_private.mobilerun_booking_relay_jobs set status=status where booking_id=$1",[historical]);
 const lease=await worker(a,'acquire');assert.ok(lease);
 const run=(action,value=null)=>worker(a,action,lease,null,value);
 const boot=async()=>{
  const booking=await enqueue();
  assert.equal(await run('resume'),true);
  return booking;
 };
 const ready=async()=> (await run('reconcile_start','ready_observed')).phase;
 const stopped=async()=>assert.equal((await run('reconcile','stopped_observed')).changed,true);
 await cancel(await boot());
 assert.equal(await ready(),'owned','an unknown other-shop result after migration prevents immediate startup stop');
 assert.equal(await run('claim'),null);
 await a.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[tenant]);
 assert.equal(await run('reserve_stop'),false,'normal idle stop also checks unresolved work');
 const actual=await enqueue();
 const claimed=await run('claim');assert.equal(claimed.bookingId,actual);
 assert.equal(await worker(a,'record_task',lease,claimed.id,'synthetic-sent'),true);
 assert.equal((await run('snapshot')).active.state,'running');
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,claimed.id]),true);
 const receipt=(key=lease)=>q(a,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,key,claimed.id]);
 assert.equal(await receipt(),false,'successful receipt cannot bypass an unknown other-shop result');
 assert.equal(await q(b,"select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where status='review' and failure_reason='uncertain'"),2);
 // Synthetic reconciliation only. No worker retry or provider call.
 await b.query("update platform_private.mobilerun_booking_relay_jobs set failure_reason='chat_not_found' where booking_id=$1",[current]);
 assert.equal(await receipt(crypto.randomUUID()),false);
 assert.equal(await receipt(),true,'known non-delivery and historical uncertainty do not pin a new phone cycle');
 await stopped();
 await cancel(await boot());
 assert.equal(await ready(),'stopping','single room cancellation during wake skips idle grace');
 await stopped();
 const owned=await boot();
 assert.equal(await ready(),'owned');
 assert.equal((await run('snapshot')).idleGraceElapsed,false,'prior-cycle cancellation does not remove normal grace');
 await cancel(owned);
 assert.equal((await run('snapshot')).idleGraceElapsed,true,'already awake, no idle wait after the only cancellation');
 assert.equal(await worker(a,'reserve_stop',crypto.randomUUID()),false);
 // Concurrent arrival is admitted while the owner has a stale, empty snapshot.
 await b.query('begin');
 const arrival=await enqueue(other);
 const reservation=run('reserve_stop');
 await b.query('commit');
 assert.equal(await reservation,false);

 for(const state of ['queued','submitting','running']){
  await b.query(`update platform_private.mobilerun_booking_relay_jobs set status=$2,
   provider_task_id=case when $2='running' then 'synthetic-arrival' end where booking_id=$1`,[arrival,state]);
  assert.equal(await run('reserve_stop'),false,'new other-shop '+state+' work prevents shutdown');
 }
 await b.query("update platform_private.mobilerun_booking_relay_jobs set status='sent' where booking_id=$1",[arrival]);
 assert.equal(await run('reserve_stop'),true);
 assert.equal(await run('reserve_stop'),false,'only one reservation');
 await stopped();
 const manual=await boot();
 assert.equal(await ready(),'owned');
 await cancel(manual);
 await b.query('update platform_private.mobilerun_reply_runtime set cycle_managed=false where singleton');
 assert.equal(await run('reserve_stop'),false,'an externally owned phone cannot be powered off');
 assert.equal((await run('snapshot')).phase,'off');
 assert.equal(await q(a,'select platform_private.mobilerun_reply_verified() v'),false);
 assert.equal(await q(a,"select public.mobilerun_reply_worker($1,$2,'reserve_stop_after_reply') v",[tenant,lease]),null);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

for(const [scenario,credits,roomsSent] of [
 ['both waiting',null,2],['first sent',4,2],['first running',4,2],['one eligible after revocation',4,0],
 ['switch off after creation',4,2],['switch on after creation',4,0],['one room already sent',2,1],
 ['two paid legs',2,1],['final odd point',3,2],['finite to unlimited and back',1,1],['finite again after first receipt',1,1],
 ['unlimited to finite after pairing',3,2],['disabled after pairing',4,0],['zero',0,0],
 ['first uncertain',4,1],['first definitively failed',4,1],['second uncertain',4,1]
])test('PostgreSQL 17 AC-895-R4-12 direct member cancellation, per room: '+scenario,async t=>{
 const rooms=scenario==='one room already sent'?['Z先設定']:['Z先設定','A後設定'];
 const {a,b,q,quota,worker,balance,book,jobs,cancel}=await roomPairFixture(t,rooms);
 const change=async(action,value=0)=>quota(a,action,value,(await quota(a)).revision);
 if(credits!==null){
  await change('unlimited-off');
  if(credits)await change('increase',credits);
 }
 const force=(on,rev=null)=>q(a,'select public.platform_mobilerun_force_all_rooms($1,$2,$3,$4) v',[root,tenant,on,rev]);
 const settings=await force(scenario!=='switch on after creation');
 if(scenario==='unlimited to finite after pairing')await change('unlimited-on');
 const id=await book();
 const pinned=await q(a,"select force_all_rooms v from platform_private.mobilerun_dispatch_events where booking_id=$1 and event_kind='created'",[id]);
 assert.equal(pinned,rooms.length>1&&settings.enabled);
 const lease=await worker(a,'acquire');
 const log=new Map(rooms.map(room=>[room,[]]));
 if(lease&&credits===0){
  assert.equal(await worker(a,'resume',lease),false,'no wake at zero credit');
 }else if(lease){
  assert.equal(await worker(a,'resume',lease),true);
  assert.equal(await worker(a,'reconcile',lease,null,'ready'),true);
 }
 const start=async()=>{
  const j=await worker(a,'claim',lease);
  if(!j)return null;
  assert.equal(j.bookingId,id);
  const order=log.get(j.destination);
  assert.equal(j.eventKind,order.length===0?'created':'cancelled');
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,lease,j.id,j.destination]),true);
  assert.equal(await worker(a,'record_task',lease,j.id,'synthetic-'+j.id),true);
  return j;
 };
 const finish=async(j,reason=null)=>{
  const result=()=>q(b,'select public.mobilerun_relay_record_outcome($1,$2,$3,$4,$5) v',[tenant,lease,j.id,reason?'review':'sent',reason]);
  assert.equal(await result(),true);
  assert.equal(await result(),false);
  if(!reason)log.get(j.destination).push(j.eventKind);
 };
 let active,firstSent;
 if(['first sent','one room already sent'].includes(scenario)){
  const j=await start();await finish(j);firstSent=(await jobs()).find(x=>x.id===j.id);
 }
 if(scenario==='first running')active=await start();
 if(scenario==='switch off after creation'||scenario==='switch on after creation')await force(!settings.enabled,settings.revision);
 if(scenario==='finite to unlimited and back'||scenario==='finite again after first receipt')await change('unlimited-on');
 if(scenario==='one eligible after revocation')await a.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1 and destination_id=(select destination_id from platform_private.mobilerun_booking_relay_jobs where booking_id=$2 and chat_name=$3)',[tenant,id,rooms[1]]);
 assert.equal(await cancel(a,id),1);assert.equal(await cancel(b,id),0);
 assert.equal(await q(b,'select status v from '+schema+'.bookings where id=$1',[id]),'cancelled');
 if(scenario==='finite again after first receipt'){
  await finish(await start());await change('unlimited-off');
  await balance(0,0);
 }
 if(scenario.includes('to finite')||scenario==='finite to unlimited and back')await change('unlimited-off');
 if(scenario==='disabled after pairing'){
  const route=await q(a,"select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,tenant]);
  await q(a,'select public.platform_mobilerun_save_route_switch($1,$2,$3,$4,$5,false) v',[root,tenant,route.epoch,route.revision,rooms]);
 }
 if(firstSent)assert.deepEqual((await jobs()).find(r=>r.id===firstSent.id),firstSent);
 if(credits!==null&&roomsSent>0&&scenario!=='finite again after first receipt')await balance(credits-(firstSent?1:0),credits-(firstSent?1:0));
 if(active)await finish(active);
 let review=null;
 for(let i=0;i<5&&lease;i++){
  const j=await start();
  if(!j)break;
  assert.ok(i<4,'at most one pair per room');
  const fail=!review&&(['first uncertain','first definitively failed'].includes(scenario)||
   (scenario==='second uncertain'&&j.eventKind==='cancelled'));
  if(fail)review=j;
  await finish(j,fail?(scenario.endsWith('uncertain')?'uncertain':'chat_not_found'):null);
 }
 const rows=await jobs();
 assert.equal([...log.values()].filter(messages=>messages.length===2).length,roomsSent);
 if(roomsSent&&roomsSent<2&&!review)assert.deepEqual(log.get(rooms[0]),['created','cancelled']);
 for(const row of rows.filter(r=>r.paired_original_id)){
  const original=rows.find(r=>r.id===row.paired_original_id);
  assert.deepEqual([original.chat_name,original.status,original.event_kind],[row.chat_name,'sent','created']);
 }
 assert.equal(rows.filter(r=>r.status==='queued').length,0);
 if(review){
  assert.equal(rows.find(r=>r.id===review.id).status,'review');
  assert.equal(rows.filter(r=>r.paired_original_id===review.id).length,0);
  if(scenario==='first uncertain')await balance(2,2);
  if(scenario==='second uncertain')await balance(1,1);
  if(scenario==='first definitively failed')await balance(2,0);
 }else if(credits!==null){
  const charged=roomsSent?credits:0;
  assert.equal(rows.filter(r=>r.quota_state==='charged').length,charged);
  await balance(credits-charged,0);
  if(credits&&roomsSent)assert.equal(rows.filter(r=>r.quota_state==='included').length,credits%2);
 }else assert.ok(rows.every(r=>!r.quota_state));
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

for(const [terminal,credits,paired=false,noArrival=false] of [
 ['completed',1],['failed',2],['cancelled',3],['completed',2,true],['failed',1,false,true]
])test('PostgreSQL 17 AC-895-R4-15 terminal ambiguity: '+terminal+', credits '+credits+(paired?', paired':', single room')+(noArrival?', disabled without new work':''),async t=>{
 const rooms=paired?['合成甲群','合成次群']:['合成甲群'];
 const {db,a,b,q,worker,quota,other,enqueue}=await sharedRelayFixture(t,rooms);
 await db.exec(migrate('20261226154000_mobilerun_stop_after_room_pairs.sql'));
 await db.exec(migrate('20261226161000_mobilerun_terminal_review_quarantine.sql'));
 const rpc='public.mobilerun_relay_quarantine_terminal';
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await q(a,"select has_function_privilege($1,$2,'execute') v",[role,rpc+'(uuid,uuid,uuid,text,text)']),role==='service_role');
 }
 const service=await db.connect();await service.query('set role service_role');
 const limited=await quota(a,'unlimited-off',0);
 await quota(a,'increase',credits,limited.revision);
 if(paired)await q(a,'select public.platform_mobilerun_force_all_rooms($1,$2,true,null) v',[root,tenant]);
 const booking=await enqueue();
 const cancelledAt=await q(b,'select clock_timestamp() v');
 const cancel=async(version=cancelledAt)=>{
  await b.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[booking]);
  return q(b,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'cancelled','{}',false) v",[tenant,booking,version]);
 };
 if(paired)assert.equal(await cancel(),true);
 const lease=await worker(a,'acquire');assert.ok(lease);
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const cycle=await q(a,'select phone_cycle v from platform_private.mobilerun_reply_runtime where singleton and cycle_managed');
 assert.ok(cycle);
 const job=await worker(a,'claim',lease);
 assert.deepEqual([job.bookingId,job.eventKind,job.destination],[booking,'created',rooms[0]]);
 const task='synthetic-terminal';
 const quarantine=({c=service,shop=tenant,key=lease,id=job.id,provider=task,status=terminal}={})=>
  q(c,`select ${rpc}($1,$2,$3,$4,$5) v`,[shop,key,id,provider,status]);
 const read=()=>q(b,'select to_jsonb(j) v from platform_private.mobilerun_booking_relay_jobs j where id=$1',[job.id]);
 const balance=async remaining=>{
  const {remaining:r,reserved,available}=await quota(b);
  const held=paired?2:1;
  assert.deepEqual([r,reserved,available],[remaining,held,remaining-held]);
 };
 assert.equal(await quarantine(),false,'submitting has no bound provider task');
 assert.equal(await worker(a,'record_task',lease,job.id,task),true);
 if(!paired&&credits===2)await cancel(); // original running, before terminal evidence
 const active=await read();
 assert.equal(active.status,'running');
 if(paired)assert.equal(active.pending_room_cancel.credit,'reserved');
 for(const invalid of [{shop:other},{key:crypto.randomUUID()},{id:crypto.randomUUID()},{provider:null},{provider:'wrong'},
  {status:null},{status:'running'},{status:'unknown'}])assert.equal(await quarantine(invalid),false);
 await b.query('begin');
 try{
  await b.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=now()-interval '1 second' where tenant_id=$1",[tenant]);
  assert.equal(await quarantine({c:b}),false,'expired original lease');
 }finally{await b.query('rollback');}
 assert.deepEqual(await read(),active);
 assert.equal(await worker(a,'mark_idle',lease),false);
 await balance(credits);
 // Competing provider callbacks have one durable winner. No terminal status
 // is a delivery receipt. Leave both the reservation and paired facts intact.
 assert.deepEqual((await Promise.all([quarantine(),quarantine({c:b})])).toSorted(),[false,true]);
 let isolated=await read();
 assert.deepEqual([isolated.status,isolated.failure_reason,isolated.stop_review_pending,isolated.quota_state,
  isolated.review_terminal_status,isolated.review_lease,isolated.review_device_cycle,isolated.provider_task_id],
  ['review','uncertain',false,'reserved',terminal,lease,cycle,task]);
 assert.deepEqual(isolated.pending_room_cancel,active.pending_room_cancel);
 if(credits===3){
  assert.equal(isolated.review_cancel_version,null);
  await cancel(); // cancellation arrived after terminal quarantine
  const updated=await read();
  assert.deepEqual(updated,{...isolated,review_cancel_version:updated.review_cancel_version});
  isolated=updated;
 }
 if(credits>1){
  assert.equal(await q(a,'select review_cancel_version=$2::timestamptz v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id,cancelledAt]),true);
  assert.equal(await cancel(await q(b,'select clock_timestamp() v')),false,'duplicate cancellation cannot overwrite the first version');
 }else assert.equal(isolated.review_cancel_version,null);
 const late=key=>q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,key,job.id]);
 assert.equal(await late(lease),false);
 assert.equal(await quarantine(),false);
 assert.equal(await worker(a,'claim',lease),null);
 assert.equal(await worker(a,'mark_idle',lease),true);
 // Even after the ordinary idle window, the observer cannot stop on its own lease.
 await a.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[tenant]);
 assert.equal(await worker(a,'reserve_stop',lease),false);
 assert.equal((await worker(a,'snapshot',lease)).phase,'owned');
 assert.deepEqual(await read(),isolated);
 await balance(credits);
 const target=credits===1||paired?other:tenant;
 if(target===other){
  const route=await q(a,"select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,tenant]);
  await q(a,'select public.platform_mobilerun_save_route_switch($1,$2,$3,$4,$5,false) v',[root,tenant,route.epoch,route.revision,rooms]);
  assert.equal((await worker(a,'snapshot',lease)).enabled,false);
 }
 if(noArrival){
  assert.equal(await worker(a,'release',lease),true);
  assert.equal((await q(b,'select public.mobilerun_relay_next_work() v')).tenantId,tenant);
  const final=(await q(b,'select public.mobilerun_relay_acquire_work($1) v',[tenant])).lease;
  assert.ok(final);assert.notEqual(final,lease);
  assert.equal(await worker(b,'reserve_stop',final),true,'no extra delivery needed to stop a disabled idle owner');
  assert.equal(await worker(b,'reconcile',final,null,'stopped'),true);
  assert.equal(await worker(b,'release',final),true);
  for(let i=0;i<3;i++){
   assert.equal(await q(b,'select public.mobilerun_relay_next_work() v'),null);
   assert.deepEqual(await read(),isolated);
   await balance(credits);
  }
  assert.equal(await q(b,'select count(*)::int v from net.calls'),0);
  return;
 }
 const work=await enqueue(target);
 const acquire=()=>q(b,'select public.mobilerun_relay_acquire_work($1) v',[target]);
 assert.equal(await acquire(),null);
 assert.equal(await worker(a,'release',lease),true);
 assert.equal((await q(b,'select public.mobilerun_relay_next_work() v')).tenantId,target);
 const next=(await acquire()).lease;
 assert.ok(next);assert.notEqual(next,lease);
 assert.equal(await late(lease),false);assert.equal(await late(next),false);
 assert.equal(await quarantine({key:next}),false);
 const run=(action,id=null,value=null)=>q(b,'select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[target,action,next,id,value]);
 const stop=id=>q(b,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[target,next,id]);
 const sent=async(item,prior=null)=>{
  const send=await run('claim');assert.equal(send.bookingId,item);
  if(prior)assert.equal(await stop(prior),false,'submitting prevents stop');
  assert.equal(await run('record_task',send.id,'synthetic-'+item),true);
  if(prior)assert.equal(await stop(prior),false,'running prevents stop');
  assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[target,next,send.id]),true);
  return send.id;
 };
 let last=await sent(work);
 if(credits===3){
  const arrival=await enqueue(target);
  assert.equal(await stop(last),false,'new queued work prevents stop');
  last=await sent(arrival,last);
 }
 assert.equal(await run('claim'),null,'the ambiguous send is never replayed');
 assert.equal(await stop(last),true,'a later lease can stop only after other work finishes');
 assert.equal(await run('reconcile',null,'stopped'),true);
 assert.equal(await run('release'),true);
 assert.equal(await q(b,'select public.mobilerun_relay_next_work() v'),null);
 assert.deepEqual(await read(),isolated);
 await balance(paired?2:1);
 assert.equal(await q(b,"select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 and event_kind='cancelled'",[booking]),0);
 assert.equal(await q(b,'select count(*)::int v from net.calls'),0);
});

test('PostgreSQL 17 AC-895-R4-15 an unverified timeout still blocks stop after lease handoff',async t=>{
 const {db,a,b,q,worker,enqueue}=await sharedRelayFixture(t);
 await db.exec(migrate('20261226154000_mobilerun_stop_after_room_pairs.sql'));
 await db.exec(migrate('20261226161000_mobilerun_terminal_review_quarantine.sql'));
 await enqueue();
 const lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const job=await worker(a,'claim',lease);
 assert.equal(await worker(a,'record_task',lease,job.id,'synthetic-timeout'),true);
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'review','uncertain') v",[tenant,lease,job.id]),true);
 assert.equal(await worker(a,'release',lease),true);
 const next=await worker(b,'acquire');assert.ok(next);
 assert.equal(await q(b,"select public.mobilerun_relay_quarantine_terminal($1,$2,$3,'synthetic-timeout','completed') v",[tenant,next,job.id]),false);
 assert.equal(await q(b,'select stop_review_pending and review_terminal_status is null v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id]),true);
 await b.query("update platform_private.mobilerun_booking_relay_lanes set idle_since=now()-interval '2 minutes' where tenant_id=$1",[tenant]);
 assert.equal(await worker(b,'reserve_stop',next),false);
 assert.equal(await worker(b,'claim',next),null);
});

test('PostgreSQL 17 AC-895-SUBMISSION-03 concurrent task records bind a single digest and preserve the quota and retired worker',async t=>{
 const {db,a,b,q,worker,quota}=await sharedRelayFixture(t);
 for(const file of ['20261226154000_mobilerun_stop_after_room_pairs.sql',
  '20261226161000_mobilerun_terminal_review_quarantine.sql','20261226170000_mobilerun_submission_fingerprint.sql'])await db.exec(migrate(file));
 const facts={bookingDate:'2099-01-01',startTime:'09:30'},bookingId=crypto.randomUUID();
 const limit=await quota(a,'unlimited-off',0);
 await quota(a,'increase',1,limit.revision);
 await b.query(`insert into ${schema}.bookings values($1,'pending')`,[bookingId]);
 assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created',$3,false) v",[tenant,bookingId,facts]),true);
 const lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const job=await worker(a,'claim',lease);
 const replyReference=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,bookingId]);
 const input={bookingId,eventKind:'created',destination:job.destination,replyReference,
  displayCode:replyReference.replaceAll('-','').slice(0,10),...facts};
 const record=(client,token)=>q(client,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',
  [tenant,lease,job.id,'task-'+token,{...input,messageSha256:token.repeat(64)}]);
 await a.query('set role service_role');await b.query('set role service_role');
 const results=await Promise.all([record(a,'a'),record(b,'b')]);
 assert.deepEqual(results.slice().sort(),[false,true]);
 await a.query('reset role');await b.query('reset role');
 const winner=results[0]?'a':'b';
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
 const actual=(await b.query('select provider_task_id,submission_reference,submission_code,submission_sha256,quota_state,event_payload from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id])).rows[0];
 assert.deepEqual(actual,{provider_task_id:'task-'+winner,submission_reference:replyReference,
  submission_code:input.displayCode,submission_sha256:winner.repeat(64),quota_state:'charged',event_payload:null});
 const current=await quota(a);
 assert.deepEqual([current.remaining,current.available,current.reserved],[0,0,0]);
 assert.equal(await worker(b,'claim',lease),null);
 assert.equal(await q(b,`select status v from ${schema}.bookings where id=$1`,[bookingId]),'pending');
});

async function manualReplyFixture(t,ready=true){
 const fixture=await sharedRelayFixture(t);
 const {db,a,q}=fixture;
 assert.equal(await q(a,"select current_setting('server_version_num')::int/10000 v"),17);
 for(const file of ['20261226154000_mobilerun_stop_after_room_pairs.sql','20261226161000_mobilerun_terminal_review_quarantine.sql',
  '20261226170000_mobilerun_submission_fingerprint.sql','20261226173500_mobilerun_reply_progress.sql',
  '20261226194000_mobilerun_private_reply_evidence.sql'])await db.exec(migrate(file));
 await db.exec(`alter table ${schema}.bookings add column updated_at timestamptz default now(),add column contact_source text default 'member',
  add column member_id uuid default gen_random_uuid(),add column receipt_submission_id uuid,add column request_id text default 'BOOK-synthetic',
  add column start_at timestamp default '2099-01-01 09:30',add column cancellation_requested_at timestamptz,add column cancellation_reviewed_at timestamptz`);
 const retention=migrate('20261226200500_mobilerun_manual_reply_retention.sql');
 if(!ready){
  const old=await q(a,`insert into platform_private.mobilerun_manual_reply_evidence
   (operation_id,tenant_id,job_id,lease_id,binding_sha256,observation_sha256,expires_ms,frames)
   values(gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),sha256('a'),sha256('b'),
   floor(extract(epoch from clock_timestamp())*1000)::bigint+300000,
   '{"first":{"width":1,"height":1,"rgb":"AAAA"},"second":{"width":1,"height":1,"rgb":"AQID"}}')
   returning operation_id v`,[tenant]);
  await a.query('begin');
  try{
   await a.query(retention);
   assert.equal(await q(a,'select job_id v from platform_private.mobilerun_manual_reply_retention'),null);
   assert.equal(await q(a,'select platform_private.mobilerun_manual_reply_ready(true) v'),false);
   assert.equal(await q(a,'select frames v from platform_private.mobilerun_manual_reply_evidence where operation_id=$1',[old]),null);
  }finally{await a.query('rollback');}
 }
 // No extension or live scheduler. Record the exact deployment command and
 // explicitly simulate its run metadata in this disposable PostgreSQL DB.
 await db.exec(`create schema cron;
  create table cron.job(jobid bigint generated always as identity primary key,jobname text unique,schedule text,command text,
   active boolean default true,database text default current_database(),username text default current_user);
  create table cron.job_run_details(jobid bigint,runid bigint generated always as identity primary key,
   status text,job_pid integer,start_time timestamptz,end_time timestamptz,command text);
  create function cron.schedule(text,text,text) returns bigint language sql as $$
   insert into cron.job(jobname,schedule,command) values($1,$2,$3) returning jobid
  $$;`);
 if(!ready){
  await a.query('begin');
  try{
   await a.query(retention);
   assert.equal(await q(a,'select count(*)::int v from cron.job'),0,'no scheduling without atomic disable support');
  }finally{await a.query('rollback');}
 }
 await db.exec(`create function cron.alter_job(job_id bigint,schedule text default null,command text default null,
  database text default null,username text default null,active boolean default null) returns void language sql as $$
  update cron.job set active=$6 where jobid=$1
 $$;`);
 await db.exec(retention);
 assert.deepEqual((await a.query('select jobname,active from cron.job')).rows,
  [{jobname:'mobilerun-manual-reply-retention',active:false}]);
 const enable=()=>a.query('select cron.alter_job(jobid,active=>true) from cron.job');
 const sweep=async(client,status='succeeded')=>{
  const command=await q(client,`select command v from cron.job where active and schedule='30 seconds'
    and jobname='mobilerun-manual-reply-retention'`);
  assert.equal(command,'select platform_private.mobilerun_manual_reply_sweep();');
  const run=await q(client,`insert into cron.job_run_details(jobid,status,job_pid,start_time,command)
   select jobid,'running',pg_backend_pid(),clock_timestamp(),command from cron.job where command=$1 returning runid v`,[command]);
  const removed=(await client.query(command)).rows[0].mobilerun_manual_reply_sweep;
  await client.query('update cron.job_run_details set end_time=clock_timestamp(),status=$1 where runid=$2',[status,run]);
  return removed;
 };
 if(ready){
  await enable();
  assert.equal(await sweep(a),0);
 }
 return {...fixture,sweep,enable};
}

test('PostgreSQL 17 AC952-SERVICE-PG-01 manual pairs consume one private operation and revalidate on every use',async t=>{
 const {db,a,b,q,worker,other,enqueue,quota}=await manualReplyFixture(t);
 const {relayEvidenceResponse}=await import('../../../supabase/functions/_shared/relay-evidence-response.mjs');
 const {createPrivateRelayEvidenceReader}=await import('../../../supabase/functions/_shared/relay-evidence-reader.mjs');
 const id=()=>crypto.randomUUID();
 const rpc='public.mobilerun_private_reply_evidence(text,uuid,text,uuid,uuid,uuid,jsonb)';
 const table='platform_private.mobilerun_manual_reply_evidence';
 assert.equal(await q(a,"select relrowsecurity v from pg_class where oid=$1::regclass",[table]),true);
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await q(a,"select has_function_privilege($1,$2,'EXECUTE') v",[role,rpc]),role==='service_role');
  assert.equal(await q(a,"select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') v",[role,table]),false);
  assert.equal(await q(a,`select count(*)::int v from pg_proc where pronamespace='platform_private'::regnamespace
   and proname like 'mobilerun_manual_reply_%' and has_function_privilege($1,oid,'EXECUTE')`,[role]),0);
 }
 const bookingId=id(),facts={bookingDate:'2099-01-01',startTime:'09:30'};
 const version=await q(a,`insert into ${schema}.bookings(id,status) values($1,'pending') returning updated_at::text v`,[bookingId]);
 assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",[tenant,bookingId,version,facts]),true);
 const initial=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',initial),true);
 assert.equal(await worker(a,'reconcile_start',initial,null,'ready'),'owned');
 const job=await worker(a,'claim',initial);
 const replyReference=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,bookingId]);
 const displayCode=replyReference.replaceAll('-','').slice(0,10),messageSha256='a'.repeat(64),providerTaskId='manual-test-task';
 const input={bookingId,eventKind:'created',destination:job.destination,replyReference,displayCode,messageSha256,...facts};
 assert.equal(await q(a,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',[tenant,initial,job.id,providerTaskId,input]),true);
 const c=await db.connect(),d=await db.connect();
 const call=(action,{actor=null,shop=tenant,delivery=job.id,lease=null,op=null,pair=null,client=c}={})=>
  q(client,'select public.mobilerun_private_reply_evidence($1,$2,$3,$4,$5,$6,$7) v',[action,shop,actor,delivery,lease,op,pair]);
 const read=(op=null,actor=root,shop=tenant,client=c)=>call('read',{op,actor,shop,delivery:null,client});
 for(const role of ['anon','authenticated']){
  await c.query('set role '+role);
  await assert.rejects(read(),{code:'42501'});
  await c.query('reset role');
 }
 for(const client of [c,d])await client.query('set role service_role');
 const op=id();
 assert.equal(await call('inspect',{lease:initial}),null);
 assert.equal(await call('begin',{op}),null);
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,initial,job.id]),true);
 assert.equal(await call('inspect',{lease:initial}),null,'a regular lease is not a manual permit');
 assert.equal(await call('begin',{op}),null,'never displace a running worker');
 assert.equal(await worker(a,'release',initial),true);
 const before=async()=>[await quota(a),await q(a,`select to_jsonb(b) v from ${schema}.bookings b where id=$1`,[bookingId]),
  await q(a,'select to_jsonb(j) v from platform_private.mobilerun_booking_relay_jobs j where id=$1',[job.id])];
 const baseline=await before();
 assert.equal(await call('begin',{op,shop:other}),null);
 assert.equal(await call('begin',{op,delivery:id()}),null);
 const live=()=>q(b,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[tenant]);
 assert.equal(await live(),null);
 const attempts=await Promise.all([call('begin',{op}),call('begin',{op,client:d})]);
 assert.equal(attempts.filter(Boolean).length,1);
 const lease=attempts.find(Boolean);
 assert.equal(await live(),lease);
 const scope=await call('inspect',{lease});
 const binding=await q(a,`select jsonb_build_object('bookingVersion',booking_version,'routeEpoch',route_epoch,'destinationId',destination_id) v
  from platform_private.mobilerun_booking_relay_jobs where id=$1`,[job.id]);
 assert.deepEqual(scope,{tenantId:tenant,jobId:job.id,bookingId,...binding,providerTaskId,chat:job.destination,
  replyReference,displayCode,messageSha256,...facts});
 const pair={scope,observationSha256:'b'.repeat(64)};
 const first={width:2,height:1,rgb:'AQIDBAUG'},second={width:1,height:1,rgb:'AAAA'};
 const complete={...pair,first,second};
 const claim=(extra={})=>call('claim',{lease,op,pair,...extra});
 const store=(extra={})=>call('store',{lease,op,pair:complete,...extra});
 assert.equal(await store(),false);
 assert.equal(await claim({op:id()}),false);
 assert.equal(await claim({lease:id()}),false);
 assert.equal(await claim({pair:{...pair,scope:{...scope,chat:'different'}}}),false);
 assert.equal(await claim({pair:{...pair,observationSha256:'synthetic message'}}),false);
 assert.equal(await claim({pair:{...pair,text:'synthetic message'}}),false);
 assert.equal((await Promise.all([claim(),claim({client:d})])).filter(Boolean).length,1);
 assert.equal(await claim(),false);
 assert.equal(await read(op),null,'no half pair');
 const deadline=()=>q(a,`select expires_ms::float8 v from ${table} where operation_id=$1`,[op]);
 const claimedDeadline=await deadline();
 for(const malformed of [{...complete,second:null},{...complete,second:first},{...complete,first:{...first,rgb:'invalid!'}},
  {...complete,first:{...first,width:'2'}},{...complete,first:{...first,raw:'extra'}},
  {...complete,first:{width:401,height:400,rgb:'AAAA'.repeat(401*400)}},
  {...complete,scope:{...scope,bookingVersion:version+'X'}},{...complete,observationSha256:'e'.repeat(64)}])
  assert.equal(await store({pair:malformed}),false);
 const storedAfter=await q(a,'select floor(extract(epoch from clock_timestamp())*1000)::float8 v');
 assert.equal((await Promise.all([store(),store({client:d})])).filter(Boolean).length,1);
 const storedDeadline=await deadline();
 assert.ok(storedDeadline>claimedDeadline&&storedDeadline>=storedAfter+300000);
 assert.equal(await store(),false);
 assert.equal(await deadline(),storedDeadline,'replay must never extend storage');
 assert.equal(await worker(a,'release',lease),true);
 assert.equal(await call('begin',{op}),null,'begin replay after release');
 assert.equal(await live(),null);
 const list=await read(),detail=await read(op);
 assert.deepEqual(relayEvidenceResponse(list,tenant,null),list);
 assert.deepEqual(relayEvidenceResponse(detail,tenant,op),detail);
 assert.deepEqual(list.items.map(x=>x.operationId),[op]);
 assert.equal(list.items[0].roomNumber,1);
 assert.equal(detail.expiresAt-detail.capturedAt,300000);
 assert.equal(detail.expiresAt,storedDeadline);
 const {items,...summary}=list;
 assert.deepEqual(detail,{...summary,...items[0],first,second});
 assert.doesNotMatch(JSON.stringify(list),/rgb|synthetic message|manual-test-task|合成/);
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 const reader=createPrivateRelayEvidenceReader({enabled:true,projectUrl,publicSupabaseUrl:projectUrl,
  db:{async rpc(name,args){
   assert.equal(name,'mobilerun_private_reply_evidence');
   const data=await q(d,`select public.mobilerun_private_reply_evidence(p_action=>$1,p_tenant=>$2,p_actor=>$3,p_operation=>$4) v`,
    [args.p_action,args.p_tenant,args.p_actor,args.p_operation]);
   return {data};
  }}});
 for(const [operationId,expected] of [[null,list],[op,detail]]){
  const actual=await reader({actor:root,tenantId:tenant,operationId});
  assert.deepEqual(relayEvidenceResponse(actual,tenant,operationId),expected);
 }
 assert.equal(await read(op,root,other),null);
 assert.equal(await read(op,'U'+'b'.repeat(32)),null);
 assert.equal(await read(null,null),null);
 const storage=()=>q(a,`select to_jsonb(e) v from ${table} e where operation_id=$1`,[op]);
 assert.doesNotMatch(JSON.stringify(await storage()),/synthetic message|manual-test-task|合成|nativeReply/);
 const next=id(),retry=await call('begin',{op:next});
 assert.ok(retry&&retry!==lease);
 assert.equal(await claim({op:next,lease:retry}),'duplicate','same observation cannot be re-claimed');
 assert.equal(await claim({op:next,lease:retry,pair:{...pair,observationSha256:'c'.repeat(64)}}),true);
 const retryStore={op:next,lease:retry,pair:{...complete,observationSha256:'c'.repeat(64)}};
 const temporary=async(sql,values,check)=>{
  await a.query('begin');
  try{
   await a.query(sql,values);
   await a.query('set local role service_role');
   await check();
  }finally{await a.query('rollback');}
 };
 const denied=async()=>{
  assert.equal(await read(op,root,tenant,a),null);
  assert.deepEqual((await read(null,root,tenant,a))?.items??[],[]);
  assert.equal(await call('inspect',{lease:retry,client:a}),null);
  assert.equal(await store({...retryStore,client:a}),false);
 };
 for(const change of ["status='confirmed'","status='cancelled'","cancellation_requested_at=now()",
   "updated_at=updated_at+interval '1 microsecond'","member_id=null"]){
  await temporary(`update ${schema}.bookings set ${change} where id=$1`,[bookingId],denied);
 }
 for(const sql of ['delete from platform_private.mobilerun_contact_grants where tenant_id=$1',
  "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()+interval '1 day' where tenant_id=$1",
  "update platform_private.mobilerun_route_modes set epoch=gen_random_uuid() where tenant_id=$1",
  "update platform_private.mobilerun_destination_lists set revision=gen_random_uuid() where tenant_id=$1",
  "update platform_private.mobilerun_booking_relay_lanes set enabled=false where tenant_id=$1",
  "update platform_private.tenants set features='{}' where id=$1"])await temporary(sql,[tenant],denied);
 await temporary("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'cancelled')",
  [tenant,bookingId],denied);
 await temporary("update platform_private.super_admins set enabled=false",[],async()=>{
  assert.equal(await read(op,root,tenant,a),null);
  assert.equal(await read(null,root,tenant,a),null);
 });
 // A conflicting ten-character prefix in another merchant blocks the list,
 // detail and store even though the full references are different.
 const twin=displayCode+'f'.repeat(22);
 const receipt=await q(a,"insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'created') returning reply_reference v",[other,id()]);
 const collide="update platform_private.mobilerun_dispatch_events set reply_reference=$1 where reply_reference=$2";
 await temporary(collide,[twin,receipt],denied);
 await temporary(`select id from ${schema}.bookings where id=$1 for update`,[bookingId],async()=>{
  assert.equal(await read(op),null,'a concurrent edit blocks access');
  assert.equal(await store(retryStore),false);
 });
 assert.deepEqual(await read(op),detail);
 assert.equal(await worker(a,'release',retry),true);
 assert.equal(await store(retryStore),false);
 await temporary("update platform_private.mobilerun_booking_relay_lanes set phase='off' where tenant_id=$1",[tenant],async()=>{
  assert.equal(await call('begin',{op:id(),client:a}),null);
 });
 for(const change of ['cycle_tenant=$1','cycle_managed=false','phone_cycle=null']){
  await temporary('update platform_private.mobilerun_reply_runtime set '+change,change.includes('$1')?[other]:[],async()=>{
   assert.equal(await call('begin',{op:id(),client:a}),null);
  });
 }
 await temporary(`insert into ${table}(operation_id,tenant_id,job_id,lease_id,binding_sha256,expires_ms)
  select gen_random_uuid(),tenant_id,job_id,gen_random_uuid(),binding_sha256,expires_ms
  from ${table},generate_series(1,18) where operation_id=$1`,[op],async()=>{
  assert.equal(await call('begin',{op:id(),client:a}),null,'at most 20 live permits per shop');
 });
 await temporary(`update platform_private.mobilerun_booking_relay_jobs set submission_reference=null,submission_code=null,
  submission_date=null,submission_time=null,submission_sha256=null where id=$1`,[job.id],async()=>{
  assert.equal(await call('begin',{op:id(),client:a}),null,'no legacy fingerprint backfill');
 });
 const purge=()=>call('purge',{delivery:null,shop:null});
 assert.equal(await purge(),0);
 await b.query(`update ${table} set expires_ms=1 where operation_id=$1`,[op]);
 assert.equal(await read(op),null);
 assert.deepEqual((await read()).items,[]);
 assert.ok((await storage()).frames,'root read does not perform cleanup');
 assert.equal(await purge(),1);
 assert.equal(await purge(),0);
 assert.equal((await storage()).frames,null);
 assert.equal(await call('begin',{op}),null,'purge cannot recycle the permit');
 const last=id(),newLease=await call('begin',{op:last});
 assert.ok(newLease);
 assert.equal(await claim({op:last,lease:newLease}),'duplicate','purge cannot revive an observation');
 assert.equal(await worker(a,'release',newLease),true);
 await enqueue(other);
 assert.equal(await call('begin',{op:id()}),null,'another merchant has ordinary work queued');
 assert.equal(await live(),null);
 assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_reply_progress'),0);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
 assert.deepEqual(await before(),baseline);
});

test('PostgreSQL 17 AC952-SERVICE-PG-02 submitted text → private worker → two unique observations → current root only',async t=>{
 const {db,a,q,worker,quota}=await manualReplyFixture(t);
 const {digest,quote,state,separatedOriginal,reviewService,band}=require('../../fixtures/relay-review.cjs');
 const {formatRelayBooking}=await import('../../../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const {relayEvidenceResponse}=await import('../../../supabase/functions/_shared/relay-evidence-response.mjs');
 const {createPrivateRelayEvidenceReader}=await import('../../../supabase/functions/_shared/relay-evidence-reader.mjs');
 const bookingId=crypto.randomUUID(),facts={bookingDate:'2099-01-01',startTime:'09:30'};
 const version=await q(a,`insert into ${schema}.bookings(id,status) values($1,'pending') returning updated_at::text v`,[bookingId]);
 assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",[tenant,bookingId,version,facts]),true);
 const initial=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',initial),true);
 assert.equal(await worker(a,'reconcile_start',initial,null,'ready'),'owned');
 const job=await worker(a,'claim',initial);
 const replyReference=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,bookingId]);
 const displayCode=replyReference.replaceAll('-','').slice(0,10);
 const body=formatRelayBooking({...facts,replyReference,eventKind:'created',reference:'TEST-01020304',name:'合成顧客',
  phone:'0900000000',partySize:1,participants:[{position:1,gender:'female',technicianName:'01',items:[{serviceTitle:'合成項目',quantity:1}]}]},
  {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 assert.match(body,/合成顧客/);
 const input={bookingId,eventKind:'created',destination:job.destination,replyReference,displayCode,messageSha256:digest(body),...facts};
 assert.equal(await q(a,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',[tenant,initial,job.id,'manual-service-task',input]),true);
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,initial,job.id]),true);
 assert.equal(await worker(a,'release',initial),true);
 const baseline=async()=>[await quota(a),await q(a,`select to_jsonb(b) v from ${schema}.bookings b where id=$1`,[bookingId]),
  await q(a,'select count(*) v from net.calls'),await q(a,'select count(*) v from platform_private.mobilerun_reply_progress')];
 const before=await baseline();
 const c=await db.connect();
 await c.query('set role service_role');
 const errors=[];
 const rpc=async(name,{p_tenant,p_job,p_lease,p_actor,p_operation,p_action,p_pair})=>{
  try{
   if(name==='mobilerun_relay_worker'&&p_action==='release')
    return await q(c,"select public.mobilerun_relay_worker($1,'release',$2) v",[p_tenant,p_lease]);
   assert.equal(name,'mobilerun_private_reply_evidence');
   return await q(c,'select public.mobilerun_private_reply_evidence($1,$2,$3,$4,$5,$6,$7) v',
    [p_action,p_tenant,p_actor,p_job,p_lease,p_operation,p_pair]);
  }catch(e){errors.push(e.code);throw e;}
 };
 const projectUrl='https://bmwhojszsnxliekkhrka.supabase.co';
 const reader=createPrivateRelayEvidenceReader({projectUrl,publicSupabaseUrl:projectUrl,enabled:true,
  db:{rpc:async(...args)=>({data:await rpc(...args)})}});
 const read=async(operationId=null,actor=root)=>relayEvidenceResponse(await reader({tenantId:tenant,actor,operationId}),tenant,operationId);
 const second=band(350,680,345,24);
 const shifted=quote(body,'預約成功');
 const shift=n=>{n.boundsInScreen.top+=400;n.boundsInScreen.bottom+=400;n.children.forEach(shift)};
 shift(shifted);
 const run=async(rows,y)=>reviewService({rpc,permit:{jobId:job.id,tenantId:tenant},before:state(rows,job.destination),
  after:state([separatedOriginal(body,24)],job.destination),frames:[band(40,y,348,68),second]});
 const first=await run([quote(body,'已幫您登記')],442);
 assert.deepEqual(errors,[]);
 assert.equal(first.status,204);
 const other=await run([shifted,quote(body,'已幫您登記')],842);
 assert.deepEqual(errors,[]);
 assert.equal(other.status,204);
 const repeat=await run([quote(body,'預約成功')],442);
 assert.equal(repeat.status,409);
 assert.equal(repeat.frame,0);
 assert.equal(repeat.tapped,false);
 const list=await read();
 assert.equal(list.items.length,2);
 for(const {operationId} of list.items){
  const detail=await read(operationId);
  assert.equal(detail.first.width,348);
  assert.equal(detail.second.width,345);
  assert.doesNotMatch(JSON.stringify(detail),/合成顧客|0900000000|manual-service-task|預約成功|已幫您登記/);
  assert.equal(await read(operationId,'U'+'f'.repeat(32)),null);
 }
 assert.equal(await q(a,"select count(distinct observation_sha256)::int v from platform_private.mobilerun_manual_reply_evidence where frames is not null"),2);
 assert.deepEqual(await baseline(),before);
 assert.deepEqual(errors,[]);
});

test('PostgreSQL 17 AC952-SERVICE-PG-03 autonomous TEST retention requires a current successful database sweep',async t=>{
 const {db,a,b,q,worker,quota,other,sweep,enable}=await manualReplyFixture(t,false);
 const evidence='platform_private.mobilerun_manual_reply_evidence',receipt='platform_private.mobilerun_manual_reply_retention';
 const id=()=>crypto.randomUUID(),booking=id(),op=id();
 const facts={bookingDate:'2099-01-01',startTime:'09:30'};
 const version=await q(a,`insert into ${schema}.bookings(id,status) values($1,'pending') returning updated_at::text v`,[booking]);
 assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",[tenant,booking,version,facts]),true);
 const owner=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',owner),true);
 assert.equal(await worker(a,'reconcile_start',owner,null,'ready'),'owned');
 const job=await worker(a,'claim',owner);
 const ref=await q(a,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,booking]);
 const input={...facts,bookingId:booking,eventKind:'created',destination:job.destination,replyReference:ref,
  displayCode:ref.replaceAll('-','').slice(0,10),messageSha256:'f'.repeat(64)};
 assert.equal(await q(a,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',[tenant,owner,job.id,'manual-expiry-task',input]),true);
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,owner,job.id]),true);
 assert.equal(await worker(a,'release',owner),true);
 const c=await db.connect();
 await c.query('set role service_role');
 const gateway=(action,lease=null,pair=null,key=op)=>q(c,`select public.mobilerun_private_reply_evidence($1,$2,null,$3,$4,$5,$6) v`,
  [action,tenant,job.id,lease,action==='inspect'?null:key,pair]);
 const purge=()=>q(c,"select public.mobilerun_private_reply_evidence('purge',null) v");
 assert.equal(await gateway('begin'),null,'no device lease before a verified maintenance run');
 const report=()=>q(a,`select to_jsonb(r) v from ${receipt} r`);
 const live=()=>q(a,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[tenant]);
 const snapshot=async()=>[await quota(a),await q(a,`select to_jsonb(b) v from ${schema}.bookings b where id=$1`,[booking]),
  await q(a,'select to_jsonb(j) v from platform_private.mobilerun_booking_relay_jobs j where id=$1',[job.id]),
  await q(a,'select count(*)::int v from net.calls')];
 const before=await snapshot();
 assert.equal(await q(a,"select relrowsecurity v from pg_class where oid=$1::regclass",[receipt]),true);
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await q(a,"select has_table_privilege($1,$2,'SELECT,INSERT,UPDATE,DELETE') v",[role,receipt]),false);
  assert.equal(await q(a,`select count(*)::int v from pg_proc where pronamespace='platform_private'::regnamespace
   and proname like 'mobilerun_manual_reply_%' and has_function_privilege($1,oid,'EXECUTE')`,[role]),0);
 }
 assert.equal(await purge(),0);
 assert.equal((await report()).sweeps,0);
 assert.equal((await report()).initial_removed,1);
 assert.equal((await report()).total_removed,1);
 assert.equal(await q(a,`select count(*)::int v from ${evidence} where frames is null and observation_sha256 is not null`),1);
 await enable();
 assert.equal(await gateway('begin'),null,'an enabled job alone does not establish successful cleanup');
 await a.query('select platform_private.mobilerun_manual_reply_sweep()');
 assert.equal(await gateway('begin'),null,'a manually invoked sweep is not a scheduler run');
 assert.equal(await sweep(a,'failed'),0);
 assert.equal(await gateway('begin'),null,'an unsuccessful run cannot open collection');
 assert.equal(await sweep(a),0);
 await b.query('select platform_private.mobilerun_manual_reply_sweep()');
 assert.equal(await gateway('begin'),null,'a different backend cannot borrow a previous successful run');
 await sweep(a);
 const ready=()=>q(a,'select platform_private.mobilerun_manual_reply_ready(true) v');
 assert.equal(await ready(),true);
 for(const mutation of [
  "update cron.job set active=false",
  "update cron.job set schedule='59 seconds'",
  "update cron.job set command='select 1'",
  "update cron.job set database='other'",
  "update cron.job set username='other'",
  "update cron.job_run_details set job_pid=0",
  "update cron.job_run_details set command='select 1'",
  "update cron.job_run_details set start_time=clock_timestamp()+interval '1 minute'",
  "alter schema cron rename to unavailable",
  `update ${receipt} set sweep_at=clock_timestamp()-interval '46 seconds'`,
 ]){
  await a.query('begin');
  try{await a.query(mutation);assert.equal(await ready(),false,mutation);}
  finally{await a.query('rollback');}
 }
 assert.equal(await live(),null);
 const lease=await gateway('begin');
 assert.ok(lease);
 const scope=await gateway('inspect',lease);
 const claim={scope,observationSha256:'b'.repeat(64)};
 const complete={...claim,first:{width:1,height:1,rgb:'AAAA'},second:{width:1,height:1,rgb:'AQID'}};
 await a.query('update cron.job set active=false');
 assert.equal(await gateway('inspect',lease),null);
 assert.equal(await gateway('claim',lease,claim),false);
 await a.query('update cron.job set active=true');
 assert.equal(await gateway('claim',lease,claim),true);
 await sweep(a,'failed');
 assert.equal(await gateway('store',lease,complete),false,'recheck after claim and before persisting pixels');
 assert.equal(await q(a,`select frames v from ${evidence} where operation_id=$1`,[op]),null);
 await sweep(a);
 assert.equal(await gateway('store',lease,complete),true);
 assert.equal(await worker(a,'release',lease),true);
 const saved=()=>q(a,`select to_jsonb(e) v from ${evidence} e where operation_id=$1`,[op]);
 const pair=await saved();
 assert.deepEqual(pair.frames,{first:complete.first,second:complete.second});
 assert.equal(await sweep(a),0,'do not erase a fresh pair');
 assert.deepEqual(await saved(),pair,'no clock extension on a sweep');
 // Stop the worker and review paths. Advance only synthetic expiry values.
 // Each sweep executes the exact SQL held by our inert scheduler.
 await a.query("update platform_private.mobilerun_booking_relay_lanes set enabled=false,phase='off' where tenant_id=$1",[tenant]);
 const due=`floor(extract(epoch from clock_timestamp())*1000)::bigint`;
 await a.query(`update ${evidence} set expires_ms=${due}+90000 where operation_id=$1`,[op]);
 assert.equal(await sweep(a),0);
 await a.query(`update ${evidence} set expires_ms=${due}+59000 where operation_id=$1`,[op]);
 await b.query('begin');
 try{
  await b.query(`select operation_id from ${evidence} where operation_id=$1 for update`,[op]);
  assert.equal(await sweep(a),0,'skip a concurrently locked row');
  assert.equal((await report()).pending,true);
  assert.equal(await ready(),false,'locked backlog closes admission');
 }finally{await b.query('rollback');}
 const pending=await saved();
 assert.ok(pending.frames);
 assert.equal(await sweep(a),1,'clean before the five-minute deadline without a worker tick');
 assert.deepEqual(await saved(),{...pending,frames:null},'only the pixel pair disappears');
 const success=await report();
 assert.equal(success.sweep_removed,1);
 assert.equal(success.total_removed,2);
 assert.equal(success.pending,false);
 assert.ok(success.last_removed_at);
 assert.doesNotMatch(JSON.stringify(success),/operation|tenant|frames|booking|AAAA|AQID/);
 assert.equal(await sweep(a),0);
 assert.equal((await report()).total_removed,2,'idempotent after cleanup');
 // Advance the retained tombstone past the original deadline, then
 // simulate global capacity independently of the per-shop cap.
 await a.query(`update ${evidence} set expires_ms=1 where frames is null`);
 const seed=(n,remaining)=>a.query(`insert into ${evidence}
  (operation_id,tenant_id,job_id,lease_id,binding_sha256,observation_sha256,expires_ms,frames)
  select gen_random_uuid(),$1,gen_random_uuid(),gen_random_uuid(),binding_sha256,observation_sha256,${due}+$2::integer,$3::jsonb
  from ${evidence},generate_series(1,$4) where operation_id=$5`,[other,remaining,pair.frames,n,op]);
 await seed(100,240000);
 assert.equal(await ready(),false,'a full sweep worth of live operations blocks reservations');
 assert.equal(await q(a,'select platform_private.mobilerun_manual_reply_ready(false) v'),true);
 await seed(1,240000);
 assert.equal(await q(a,'select platform_private.mobilerun_manual_reply_ready(false) v'),false);
 await a.query(`update ${evidence} set expires_ms=1 where frames is not null`);
 const count=()=>q(a,`select count(*)::int v from ${evidence} where frames is not null`);
 assert.equal(await sweep(a),100);
 assert.equal(await count(),1);
 assert.equal((await report()).pending,true);
 assert.equal(await ready(),false);
 assert.equal(await sweep(a),1);
 assert.equal(await count(),0);
 assert.equal((await report()).total_removed,103);
 assert.equal(await ready(),true);
 await seed(3,-1);
 const removed=await Promise.all([sweep(b),purge()]);
 assert.equal(removed[0]+removed[1],3,'concurrent sweep and fallback do not count twice');
 assert.equal(await count(),0);
 assert.equal((await report()).total_removed,106);
 assert.equal(await live(),null);
 assert.deepEqual(await snapshot(),before,'no booking, forwarding, quota or network changes');
});
