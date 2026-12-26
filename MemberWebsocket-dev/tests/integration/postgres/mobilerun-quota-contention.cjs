const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const database=require('./database.cjs');
const migrate=name=>fs.readFileSync(path.resolve(__dirname,'../../../supabase/migrations',name),'utf8');
const tenant='10000000-0000-4000-8000-000000000002',admin='10000000-0000-4000-8000-000000000001',schema='business_'+tenant.replaceAll('-',''),root='U'+'a'.repeat(32);

test('PostgreSQL 17 AC-RELAY-QUOTA-005 parallel events and terminal receipts cannot overspend or double top up',async t=>{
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
 await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,tenant,['Z先設定','A後設定']]);
 const quota=(c,action='read',value=null,revision=null)=>q(c,'select public.platform_mobilerun_quota_settings($1,$2,$3,$4,$5) v',[root,tenant,action,value,revision]);
 await quota(a,'set',1);
 const event=c=>q(c,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,now(),'created','{}',false) v",[tenant,crypto.randomUUID()]);
 assert.deepEqual(await Promise.all([event(a),event(b)]),[true,true]);
 const queued=(await a.query("select chat_name,quota_state from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='queued'",[tenant])).rows;
 assert.deepEqual(queued,[{chat_name:'Z先設定',quota_state:'reserved'}]);
 assert.equal((await a.query("select count(*)::int n from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and status='cancelled' and failure_reason='quota_exhausted'",[tenant])).rows[0].n,3);
 const read1=await quota(a);assert.deepEqual([read1.remaining,read1.reserved,read1.available],[1,1,0]);
 const worker=(c,action,lease=null,id=null,value=null)=>q(c,'select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[tenant,action,lease,id,value]);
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
