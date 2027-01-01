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

// Start each new scenario from the shipped forwarding worker, including
// the historical migrations and the retirement fence for the shared lane.
async function installTestBaseline(db){
 await db.exec(`alter table platform_private.tenants add column features jsonb default '{"booking":true}'`);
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
  '20261226000100_mobilerun_reply_bind_claim_cycle.sql','20261226010300_mobilerun_reply_retired.sql'
 ])await db.exec(migrate(file));
}

async function installForwarding(db){
 const disabled=async()=>assert.equal((await db.query('select platform_private.mobilerun_reply_verified() enabled')).rows[0].enabled,false);
 await disabled();
 await db.exec(migrate('20261226203500_mobilerun_ordered_forwarding.sql'));
 await db.exec(migrate('20270101012500_mobilerun_same_room_continuation.sql'));
 await db.exec(migrate('20270101013500_line895_relay_room_continuity.sql'));
 await disabled();
}

test('PostgreSQL 17 AC-895-R4-07 independent root settings use one version per shop and count only authorized destinations',async t=>{
 const {db,a,b,q,enqueue}=await sharedRelayFixture(t,['Z先設定','A後設定']);
 const old=await enqueue();
 const other=crypto.randomUUID(),staff='U'+'b'.repeat(32);
 await a.query("insert into platform_private.tenants values($1,$2,'synthetic-other','active','合成乙',null)",[other,'business_'+other.replaceAll('-','')]);
 await installForwarding(db);
 assert.equal(await q(a,"select force_all_rooms v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,old]),false);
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
 await db.exec(migrate('20261219050500_mobilerun_member_booking_contact.sql'));
 await db.exec(migrate('20261222084301_mobilerun_female_onsite_snapshot.sql'));
 await installTestBaseline(db);
 await installForwarding(db);
 const balance=async(remaining,reserved)=>{
  const current=await quota(b);
  assert.deepEqual([current.remaining,current.reserved,current.available],[remaining,reserved,remaining-reserved]);
 };
 const audit=(c,id,action)=>c.query(`insert into ${schema}.booking_audit_events values('member','success','booking',$2,$1)`,[id,action]);
 const book=async(c=a)=>{
  const id=crypto.randomUUID();
  await c.query(`insert into ${schema}.bookings values($1,now(),'member','pending','2099-01-01 09:30',1,null,null,null,null,'合成','0000000000')`,[id]);
  await c.query(`insert into ${schema}.booking_items values(gen_random_uuid(),$1,now(),'合成腳底',1,null)`,[id]);
  await audit(c,id,'BOOKING_REQUESTED');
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

async function orderedWorker({a,b,q,worker},id){
 const lease=await worker(a,'acquire');
 let prior;
 const start=async()=>{
  assert.equal(await worker(a,'resume',lease),true);
  assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
  prior=null;
 };
 await start();
 const next=()=>prior?q(b,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[tenant,lease,prior]):worker(a,'claim',lease);
 const send=async(room,kind,booking=id)=>{
  const job=await next();
  assert.deepEqual([job?.bookingId,job?.destination,job?.eventKind],[booking,room,kind]);
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,lease,job.id,room]),true);
  assert.equal(await worker(a,'record_task',lease,job.id,'synthetic-'+job.id),true);
  assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
  prior=job.id;
  return job.id;
 };
 return {lease,next,send,start};
}

// A verified previous receipt in room two is a hint for ordinary forwarding.
// It must not override a forced event's order. Conversely, the ordering of
// a forced cancellation must survive an observed device stop and new cycle.
for(const mode of ['ordinary','forced creation','forced pair','restart','cancel then restart'])
test('PostgreSQL 17 AC-895-R4-11 warm room versus saved order: '+mode,async t=>{
 const rooms=['Z先設定','A後設定'];
 const {a,b,q,worker,book,cancel}=await roomPairFixture(t,rooms);
 const restart=mode.endsWith('restart'),paired=restart||mode==='forced pair';
 const warm=restart?null:await book();
 const hint=()=>q(b,`select d.chat_name v from platform_private.mobilerun_warm_room() r
   join platform_private.mobilerun_destination_bindings d on d.id=r.destination_id where r.tenant_id=$1`,[tenant]);
 if(mode!=='ordinary')await q(a,'select public.platform_mobilerun_force_all_rooms($1,$2,true,null) v',[root,tenant]);
 const initial=warm??await book();
 const {lease,next,send,start}=await orderedWorker({a,b,q,worker},initial);
 if(warm){
  for(const room of rooms)await send(room,'created');
  assert.equal(await hint(),rooms[1]);
 }
 const id=warm?await book():initial;
 if(paired&&mode!=='cancel then restart')assert.equal(await cancel(b,id),1);
 const [first,second]=mode==='ordinary'?[rooms[1],rooms[0]]:rooms;
 await send(first,'created',id);
 if(mode==='cancel then restart')assert.equal(await cancel(b,id),1);
 if(restart){
  assert.equal(await worker(a,'reconcile',lease,null,'stopped'),true);
  await start();
  assert.equal(await hint(),undefined,'the previous room hint cannot survive a cold start');
 }
 if(paired)await send(first,'cancelled',id);
 await send(second,'created',id);
 if(paired)await send(second,'cancelled',id);
 assert.equal(await next(),null);
 assert.equal(await worker(a,'claim',lease),null);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

// Observe the actual claim sequence, not just a final count per destination.
// Deliberately reverse lexical order and use the normal warm worker handoff.
for(const [mode,credits] of [['ordered',4],['last reserved',2],['regranted',1],['rebound',1]])
test('PostgreSQL 17 AC-895-R4-11 room order and cancellation ownership: '+mode,async t=>{
 const rooms=['Z先設定','A後設定'];
 const {a,b,q,quota,worker,balance,book,cancel,jobs}=await roomPairFixture(t,rooms);
 const limit=await quota(a,'unlimited-off',0);
 await quota(a,'increase',credits,limit.revision);
 await q(a,'select public.platform_mobilerun_force_all_rooms($1,$2,true,null) v',[root,tenant]);
 const id=await book();
 if(mode!=='last reserved')assert.equal(await cancel(b,id),1);
 const {lease,next,send}=await orderedWorker({a,b,q,worker},id);
 const first=await send(rooms[0],'created');
 if(mode==='ordered'||mode==='last reserved'){
  if(mode==='ordered'){
   await balance(3,3);
   await send(rooms[0],'cancelled');
  }else{
   // Room B already owns the only remaining credit. Room A cannot take
   // that reservation for a cancellation of its earlier successful send.
   await balance(1,1);
   assert.equal(await cancel(b,id),1);
   await balance(1,1);
  }
  const second=await send(rooms[1],'created');
  await balance(credits===2?0:1,credits===2?0:1);
  const last=await send(rooms[1],'cancelled');
  const final=await jobs(),linked=final.find(row=>row.id===last);
  assert.equal(linked.paired_original_id,second);
  assert.equal(linked.quota_state,credits===2?'included':'charged');
  assert.equal(final.filter(row=>row.status==='sent').length,credits===2?3:4);
 }else{
  await balance(0,0);
  const leg=(await jobs()).find(j=>j.paired_original_id===first);
  assert.deepEqual([leg.chat_name,leg.status,leg.quota_state],[rooms[0],'queued','included']);
  const target=()=>q(b,'select destination_id v from platform_private.mobilerun_destination_targets($1) where chat_name=$2',[tenant,rooms[0]]);
  const original=await target();
  let route=await q(b,"select public.platform_mobilerun_route_settings($1,$2,'read',null,null,null,null) v",[root,tenant]);
  const save=names=>q(b,'select public.platform_mobilerun_save_route_switch($1,$2,$3,$4,$5,true) v',[root,tenant,route.epoch,route.revision,names]);
  if(mode==='rebound')route=await save([rooms[1]]);
  else assert.equal((await b.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1 and destination_id=$2',[tenant,original])).rowCount,1);
  await save(rooms);
  const restored=await target();
  assert.ok(restored);
  assert.equal(restored===original,mode==='regranted');
  assert.equal(await q(b,'select platform_private.mobilerun_current_contact_grant($1,$2,$3,null,clock_timestamp()) v',[tenant,restored,route.epoch]),true);
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,lease,leg.id,leg.chat_name]),false);
  assert.deepEqual((await jobs()).filter(j=>j.status==='sent').map(j=>j.id),[first]);
 }
 assert.equal(await next(),null);
 assert.equal(await worker(a,'claim',lease),null);
 assert.equal(await cancel(a,id),0);
 await balance(0,0);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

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
 await db.exec(`create schema ${otherSchema};
  create table ${otherSchema}.booking_audit_events (like ${schema}.booking_audit_events);
  create table ${schema}.bookings(id uuid primary key,status text);
  create table ${otherSchema}.bookings(id uuid primary key,status text);`);
 await a.query("insert into platform_private.tenants(id,runtime_schema,slug,status,name) values($1,$2,'synthetic-b','active','合成乙店')",[other,otherSchema]);
 await q(a,'select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,other,['合成乙群']]);
 await installTestBaseline(db);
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
 await installForwarding(db);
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
 await installForwarding(db);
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
 await installForwarding(db);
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

async function installSourceCheck(db){
 await db.exec(`alter table ${schema}.bookings
   add column updated_at timestamptz default clock_timestamp(),
   add column member_id uuid default gen_random_uuid(), add column contact_source text default 'member',
   add column request_id text default 'BOOK-synthetic', add column receipt_submission_id uuid,
   add column start_at timestamp default '2099-01-01 09:30', add column confirmed_at timestamptz,
   add column reminder_enabled boolean default true, add column reminder_lead_hours int default 2,
   add column reminder_time time,
   add column cancellation_requested_at timestamptz, add column cancellation_reviewed_at timestamptz;
  create table ${schema}.notice_outbox(booking_id uuid,channel text,event_key text,status text);`);
 await db.exec(migrate('20261205164553_booking_reminder_lead_hours.sql').split('-- Tenant provisioning')[0]);
 await db.exec(migrate('20261227081500_mobilerun_quote_source_check.sql'));
}

test('PostgreSQL 17 AC-952-QUOTE-SOURCE only a unique, current sent original passes the private read check',async t=>{
 const room='合成甲群';
 const fixture=await sharedRelayFixture(t,[room]);
 const {db,a,b,q,other}=fixture;
 await installForwarding(db);
 await installSourceCheck(db);

 // Existing #895 server-side route, grant, claim and receipt, using only
 // this disposable database. No phone, synthetic lease or reply activation.
 const rows=[];
 let sender;
 for(let i=0;i<10;i++){
  const id=crypto.randomUUID();
  const version=await q(a,`insert into ${schema}.bookings(id,status) values($1,'pending') returning updated_at v`,[id]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created','{}',false) v",[tenant,id,version]),true);
  sender??=await orderedWorker(fixture,id);
  const job=await sender.send(room,'created',id);
  const row=(await b.query(`select e.reply_reference,j.destination_id,j.route_epoch
   from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_dispatch_events e
    using(tenant_id,booking_id,event_kind) where j.id=$1 and j.event_payload is null`,[job])).rows[0];
  rows.push([row.reply_reference,tenant,id,row.destination_id,row.route_epoch,room,version]);
 }
 const fn='platform_private.mobilerun_quote_source_matches';
 for(const role of ['anon','authenticated','service_role'])
  assert.equal(await q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn+'(uuid,uuid,uuid,uuid,uuid,text,timestamptz)']),false);
 const args=rows[0],id=args[2];
 const check=(params=args,c=a)=>q(c,`select ${fn}($1,$2,$3,$4,$5,$6,$7) v`,params);
 await a.query('begin read only');
 try{
  // Bind synthetic native headings to the actual UUIDs generated by
  // the #895 enqueue trigger, never to the UUID of a booking or job.
  const {nativeBatch}=require('../../fixtures/mobilerun-native-quote.cjs');
  for(const order of [[2,0,4,3,1],[7,3,8,1,4,2,9,6,5,0]]){
   const references=rows.slice(0,order.length).map(r=>r[0]);
   const {row,read}=await nativeBatch(order.length,room,references);
   const visible=order.map((i,pos)=>row(i,pos,pos%2?'確認預約':'預約成功'));
   const hints=read(visible);
   assert.deepEqual(hints,references);
   for(const ref of hints)assert.equal(await check(rows.find(r=>r[0]===ref)),true);
   visible[0].children[1].text='取消';
   assert.deepEqual(read(visible),references.filter(ref=>ref!==references[order[0]]));
  }
  for(const [index,value] of [rows[1][0],other,rows[1][2],crypto.randomUUID(),crypto.randomUUID(),room+' ','2001-01-01'].entries()){
   assert.equal(await check(args.with(index,value)),false);
   assert.equal(await check(args.with(index,null)),false);
  }
 }finally{await a.query('rollback');}

 // A different tenant's event with the same 40-bit display code counts
 // even without a job. Neither a stale booking nor a stale grant may pass.
 const reject=async(sql,params=[id])=>{
  await a.query('begin');
  try{
   assert.equal((await a.query(sql,params)).rowCount,1);
   assert.equal(await check(),false,sql);
  }finally{await a.query('rollback');}
 };
 const foreign=await fixture.enqueue(other);
 await reject(`update platform_private.mobilerun_dispatch_events
  set reply_reference=(left($1::text,11)||'ff-4fff-bfff-ffffffffffff')::uuid where booking_id=$2`,[args[0],foreign]);
 await reject("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'cancelled')",[tenant,id]);
 await reject('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[tenant]);
 await reject('update platform_private.mobilerun_route_modes set epoch=gen_random_uuid() where tenant_id=$1',[tenant]);
 await reject('update platform_private.mobilerun_destination_bindings set chat_name=$1 where id<>$2',[room,args[3]]);
 await reject('update platform_private.mobilerun_destination_bindings set active=false where id=$1',[args[3]]);
 await reject('update platform_private.mobilerun_booking_relay_lanes set enabled=false where tenant_id=$1',[tenant]);
 await reject("update platform_private.tenants set expires_at=now() where id=$1",[tenant]);
 await reject("update platform_private.mobilerun_booking_relay_jobs set provider_task_id=null where booking_id=$1");
 await reject("update platform_private.mobilerun_booking_relay_jobs set status='review' where booking_id=$1");
 for(const change of ["status='cancelled'","status='confirmed'",'confirmed_at=now()','updated_at=now()',
  'cancellation_requested_at=now()',"start_at='2001-01-01'",'member_id=null','receipt_submission_id=gen_random_uuid()',
  "start_at=timezone('Asia/Taipei',now())+interval '1 hour'"])
  await reject(`update ${schema}.bookings set ${change} where id=$1`);
 await reject(`insert into ${schema}.booking_audit_events values('admin','success','booking','BOOKING_CONFIRMED',$1)`);
 for(const status of ['pending','sending','accepted','failed','skipped'])
  await reject(`insert into ${schema}.notice_outbox values($1::uuid,'member',$1::text||':confirmed:earlier',$2)`,[id,status]);
 assert.equal(await check(args,b),true);
 assert.equal(await q(b,'select platform_private.mobilerun_reply_verified() v'),false);
 assert.equal(await q(b,'select count(*)::int v from platform_private.mobilerun_reply_scans'),0);
 assert.equal(await q(b,`select count(*)::int v from ${schema}.notice_outbox`),0);
});

// Control for #952 only. The normal, authorized merchant transaction owns
// confirmation and the outbox. No recognition path or transport runs here.
test('PostgreSQL 17 AC-952-QUOTE-CONTROL one member confirmation, separate late reminder and no replay',async t=>{
 const physical=await database(),{db}=physical;
 t.after(()=>db.close());
 const h=await require('../fixtures/booking-event-setup.cjs')({...physical,fullPlatform:true});
 await db.exec(migrate('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
 await db.exec(migrate('20261213001500_root_native_booking_confirmation.sql'));
 await db.exec(`create schema booking_notifications;
  create table booking_notifications.config(like public.notice_config including all);
  create table booking_notifications.outbox(like public.notice_outbox including all);
  alter table public.booking_settings add column if not exists reminder_enabled boolean not null default false,
   add column if not exists reminder_time time not null default '18:00';`);
 await db.exec(migrate('20261031090000_member_booking_reminder_choice.sql'));
 await db.exec(migrate('20261031095500_business_booking_reminder_rollout.sql').split('-- Isolated booking-only tick:')[0]);
 await db.exec(migrate('20261205164553_booking_reminder_lead_hours.sql'));
 await db.exec(migrate('20261224004900_booking_reminder_late_confirmation.sql'));
 assert.equal((await db.query("select count(*)::int n from pg_extension where extname='pg_net'")).rows[0].n,0);
 const issued=(await db.query('select clock_timestamp() issued')).rows[0].issued;
 const left=await db.connect(),right=await db.connect();
 for(const c of [left,right])await c.query('set role service_role');
 const notice=id=>h.q(`select event_key,recipient,status,attempt_count,accepted_at from S.notice_outbox
  where booking_id=$1 and channel='member' order by event_key`,[id]);
 const confirm=(c,id,version,actor=h.owner)=>c.query(
  "select public.platform_admin_confirm_booking($1,$2,$3,$4,$5,'') result",[h.t.id,actor,issued,id,version]);
 const late=await h.make();
 // Model time passing on a synthetic pending booking. Start is still in
 // the future, but the three-hour reminder point has already passed.
 await h.q(`with slot as (select date_trunc('hour',now() at time zone 'Asia/Taipei')+interval '2 hours' as at)
  update S.bookings set booking_date=slot.at::date,start_time=slot.at::time,end_time=(slot.at+make_interval(mins=>total_duration_minutes))::time,
   reminder_enabled=true,reminder_lead_hours=3 from slot where id=$1`,[late]);
 const future=await h.make();
 await h.q('update S.bookings set booking_date=booking_date+1,reminder_enabled=true,reminder_lead_hours=3 where id=$1',[future]);
 const off=await h.make();
 assert.equal((await h.state(off)).reminder_enabled,false);
 for(const id of [late,future,off]){
  const version=(await h.state(id)).updated_at;
  const attempt=c=>confirm(c,id,version);
  await assert.rejects(confirm(left,id,version,h.memberLine),/BUSINESS_FORBIDDEN|ADMIN_REQUIRED/);
  await assert.rejects(confirm(left,id,'2001-01-01'),/BOOKING_CONFLICT/);
  for(const change of ["expires_at=now()","access_revoked_before=clock_timestamp()"]){
   await assert.rejects(db.transaction(async tx=>{
    await tx.query('update platform_private.tenants set '+change+' where id=$1',[h.t.id]);
    await tx.exec('set local role service_role');
    await attempt(tx);
   }),/BUSINESS_FORBIDDEN/);
  }
  await assert.rejects(db.transaction(async tx=>{
   await tx.exec('set local role service_role');
   await attempt(tx);
   await tx.exec('reset role');
   const immediate=await tx.query(`select event_key from ${h.s}.notice_outbox where booking_id=$1 and channel='member'`,[id]);
   assert.deepEqual(immediate.rows,id===late?[{event_key:id+':reminder:day_before'}]:[],'confirmation waits for commit');
   throw Error('ROLLBACK_CONTROL');
  }),/ROLLBACK_CONTROL/);
  assert.equal((await h.state(id)).status,'pending');
  assert.deepEqual(await notice(id),[]);
  const results=await Promise.allSettled([attempt(left),attempt(right)]);
  assert.deepEqual(results.map(r=>r.value?.rows[0].result??r.reason.message).sort(),['BOOKING_CONFLICT',id].sort());
  await assert.rejects(attempt(right),/BOOKING_CONFLICT/);
  const committed=await h.state(id);
  assert.equal(committed.status,'confirmed');
  await assert.rejects(confirm(left,id,committed.updated_at),/BOOKING_CONFLICT/);
  const audit=await h.q("select actor_role,action from S.booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[id]);
  assert.deepEqual(audit,[{actor_role:'admin',action:'BOOKING_CONFIRMED'}]);
  const rows=await notice(id);
  assert.equal(rows.length,id===late?2:1);
  assert.ok(rows[0].event_key.startsWith(id+':confirmed:'));
  if(id===late)assert.equal(rows[1].event_key,id+':reminder:day_before');
  for(const n of rows)assert.deepEqual([n.recipient,n.status,n.attempt_count,n.accepted_at],[h.memberLine,'pending',0,null]);
  await h.q('select S.notice_sync_day_before_reminders()');
  assert.deepEqual(await notice(id),rows);
 }
});

test('PostgreSQL 17 AC-952-OA-BOUND exact submission survives sent cleanup, never supplies confirmation authority',async t=>{
 const room='合成櫃檯';
 const fixture=await sharedRelayFixture(t,[room]);
 const {db,a,b,q,other}=fixture;
 await installForwarding(db);
 await installSourceCheck(db);
 await db.exec(migrate('20261227092000_mobilerun_oa_submission.sql'));
 const record='public.mobilerun_relay_record_submission';
 const verify='platform_private.mobilerun_quote_submission_matches';
 for(const role of ['anon','authenticated','service_role']){
  const can=fn=>q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn]);
  assert.equal(await can(record+'(uuid,uuid,uuid,text,jsonb)'),role==='service_role');
  assert.equal(await can(verify+'(uuid,uuid,uuid,uuid,uuid,text)'),false);
 }
 const {nativeBatch,screen}=require('../../fixtures/mobilerun-native-quote.cjs');
 const {nativeSubmissionDigests}=await import('../../../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const hash=text=>require('node:crypto').createHash('sha256').update(text).digest('hex');
 const rows=[];
 const check=(row,c=a)=>q(c,`select ${verify}($1,$2,$3,$4,$5,$6) v`,row);
 const facts={bookingDate:'2030-01-20',startTime:'12:20'};
 let sender;
 // The input uses the real, correct event and digest for each job. An
 // incorrect display code must preserve task tracking but leave no binding.
 const malformed=[
  ({displayCode:c})=>c.slice(0,8),({displayCode:c})=>c.slice(0,9),
  ({displayCode:c})=>c+'0',({displayCode:c})=>c.slice(0,9)+'…',
  ({replyReference:r})=>r,({replyReference:r})=>r.replaceAll('-',''),
 ];
 const revoked=12+malformed.length;
 for(let i=0;i<=revoked;i++){
  const bookingId=crypto.randomUUID();
  const version=await q(a,`insert into ${schema}.bookings(id,status) values($1,'pending') returning updated_at v`,[bookingId]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",
   [tenant,bookingId,version,facts]),true);
  sender??=await orderedWorker(fixture,bookingId);
  const job=await sender.next();
  assert.equal(job.bookingId,bookingId);
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,sender.lease,job.id,room]),true);
  const j=(await a.query(`select e.reply_reference,j.destination_id,j.route_epoch from platform_private.mobilerun_booking_relay_jobs j
    join platform_private.mobilerun_dispatch_events e using(tenant_id,booking_id,event_kind) where j.id=$1`,[job.id])).rows[0];
  const replyReference=j.reply_reference;
  const {sources}=await nativeBatch(1,room,[replyReference]);
  const messageSha256=hash(sources[0].original);
  const input={bookingId,destination:room,eventKind:'created',replyReference,displayCode:replyReference.replaceAll('-','').slice(0,10),...facts,messageSha256};
  const row=[tenant,job.id,j.destination_id,j.route_epoch,replyReference,messageSha256];
  const write=(c,task,submission,lease=sender.lease)=>q(c,`select ${record}($1,$2,$3,$4,$5) v`,[tenant,lease,job.id,task,submission]);
  const task='synthetic-'+job.id;
  if(i===0){
   assert.equal(await write(b,task,input,crypto.randomUUID()),false);
   await a.query('set role service_role');await b.query('set role service_role');
   const won=await Promise.all([write(a,task,input),write(b,task,input)]);
   assert.deepEqual(won.sort(),[false,true]);
   await a.query('reset role');await b.query('reset role');
  }else if(i===11){
   assert.equal(await fixture.worker(a,'record_task',sender.lease,job.id,task),true);
  }else{
   if(i===10)input.replyReference=rows[0][4];
   if(i>=12&&i<revoked)input.displayCode=malformed[i-12](input);
   if(i===revoked)await b.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[tenant]);
   assert.equal(await write(a,task,input),true);
  }
  assert.equal(await check(row),false);
  assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,sender.lease,job.id]),true);
  assert.equal(await write(a,task,input),false);
  const kept=(await a.query('select event_payload,octet_length(submission_binding) n from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id])).rows[0];
  assert.deepEqual(kept,{event_payload:null,n:i<10?32:null});
  assert.equal(await check(row,b),i<10);
  if(i<10)rows.push(row);
  if(i>=12&&i<revoked){
   assert.equal(await q(b,"select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and booking_id=$2 and event_kind='created'",[tenant,bookingId]),replyReference);
   assert.equal(await q(b,"select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where tenant_id=$1 and booking_id=$2 and status='sent'",[tenant,bookingId]),1);
  }
  if(i===9){
   for(const order of [[1,3,2,4,0],[4,8,5,2,9,3,0,6,1,7]]){
    const refs=rows.slice(0,order.length).map(r=>r[4]);
    const {sources,row:make}=await nativeBatch(order.length,room,refs);
    const visible=order.map((id,pos)=>{
     const native=make(id,pos,id%2?'預約成功':'確認預約');
     const [quote,reply]=native.children;
     quote.className='android.widget.LinearLayout';
     const desc=Array.from('回覆預約通知用的訊息。預約通知用的原始訊息：'+sources[id].original);
     quote.contentDescription=reply.contentDescription=desc.slice(0,119).join('')+'…';
     return native;
    });
    const read=()=>nativeSubmissionDigests(screen(visible,room),room,refs);
    const observed=await read();
    assert.deepEqual(observed.map(o=>o.reference),refs);
    assert.deepEqual(await read(),observed);
    for(const {reference,messageSha256} of observed){
     const n=refs.indexOf(reference);
     assert.equal(await check(rows[n].with(5,messageSha256)),true);
     assert.equal(await check(rows[n].with(5,hash(sources[n].original+' '))),false);
    }
    const changed=visible[0].children[0].children[0];
    changed.text=changed.text.slice(0,-1)+'乙';
    const mismatch=(await read()).find(o=>o.reference===refs[order[0]]);
    assert.ok(mismatch);
    assert.equal(await check(rows[order[0]].with(5,mismatch.messageSha256)),false);
   }
   for(const [idx,v] of [other,rows[1][1],crypto.randomUUID(),crypto.randomUUID(),rows[1][4],rows[1][5]].entries()){
    assert.equal(await check(row.with(idx,v)),false);
    assert.equal(await check(row.with(idx,null)),false);
   }
   await a.query('begin');
   try{
    await a.query("update platform_private.mobilerun_booking_relay_jobs set provider_task_id='replaced' where id=$1",[job.id]);
    assert.equal(await check(row),false);
   }finally{await a.query('rollback');}
   await b.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[bookingId]);
   assert.equal(await check(row),false);
  }
 }
 assert.equal(await check(rows[0]),false);
 assert.equal(await q(b,'select platform_private.mobilerun_reply_verified() v'),false);
 assert.equal(await q(b,`select count(*)::int v from ${schema}.notice_outbox`),0);
});

// The shared fixture loads the canonical confirmation function, the system
// audit patch and the retirement fence. Model only the missing tenant columns
// and the deferred member outbox contract. Nothing in this fixture delivers.
async function supervisedOaFixture(t,size,reminders){
 const room='合成櫃檯',recipient='U'+'b'.repeat(32),member=crypto.randomUUID();
 const fixture=await sharedRelayFixture(t,[room]);
 const {db,a,b,q,worker}=fixture;
 await installForwarding(db);
 await installSourceCheck(db);
 await db.exec(`alter table platform_private.tenants add column access_revoked_before timestamptz;
  create table ${schema}.members(id uuid primary key,line_user_id text unique,status text default 'active');
  alter table ${schema}.bookings add column admin_note text default '合成備註',add column confirmed_by text;
  alter table ${schema}.booking_audit_events add column actor_line_user_id text,add column metadata jsonb;
  alter table ${schema}.notice_outbox add column id uuid default gen_random_uuid(),
    add column message_text text default '【預約確認】',add column recipient text,add column attempt_count integer default 0,
    add column accepted_at timestamptz,add unique(event_key,channel,recipient);
  create function ${schema}.notice_enqueue() returns trigger language plpgsql as $$
  begin
   if old.status='pending' and new.status='confirmed' then
    insert into ${schema}.notice_outbox(booking_id,event_key,channel,recipient,status)
     select new.id,new.id::text||':confirmed:'||new.updated_at::text,'member',line_user_id,'pending'
     from ${schema}.members where id=new.member_id and line_user_id ~ '^U[0-9a-f]{32}$'
     on conflict(event_key,channel,recipient) do nothing;
   end if;
   return null;
  end $$;
  create constraint trigger bookings_enqueue_line_notification after insert or update on ${schema}.bookings
   deferrable initially deferred for each row execute function ${schema}.notice_enqueue();`);
 await db.exec(migrate('20261227092000_mobilerun_oa_submission.sql'));
 await db.exec(migrate('20261227100500_mobilerun_oa_supervised_trial.sql'));
 await db.exec(migrate('20261227102000_mobilerun_oa_preserve_reminders.sql'));
 await db.exec(migrate('20261227102200_mobilerun_oa_native_jump.sql'));
 await db.exec(migrate('20261227115700_mobilerun_oa_retention.sql'));
 await db.exec(migrate('20261227121600_mobilerun_oa_capture_scope.sql'));
 await db.exec(migrate('20261227123300_mobilerun_oa_prearm.sql'));
 if(reminders)await installOaReminderFixture(db);
 await a.query(`insert into ${schema}.members(id,line_user_id) values($1,$2)`,[member,recipient]);
 const {nativeBatch}=require('../../fixtures/mobilerun-native-quote.cjs');
 const jobs=[],observed=[],bookings=[],facts={bookingDate:'2030-01-20',startTime:'12:20'};
 let sender,destination,epoch;
 for(let i=0;i<size;i++){
  const bookingId=crypto.randomUUID();
  const version=reminders
   ?await q(a,`insert into ${schema}.bookings(id,status,member_id,start_at,reminder_enabled,reminder_lead_hours)
     values($1,'pending',$2,timezone('Asia/Taipei',now())+make_interval(hours=>$3),$4::integer is not null,$4)
     returning updated_at v`,[bookingId,member,reminders[i].startHours,reminders[i].leadHours])
   :await q(a,`insert into ${schema}.bookings(id,status,member_id) values($1,'pending',$2) returning updated_at v`,[bookingId,member]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",
    [tenant,bookingId,version,facts]),true);
  const queued=await q(a,"select id v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 and route_mode='dedicated'",[bookingId]);
  const permit=await q(a,"select platform_private.mobilerun_oa_arm_capture($1,$2,$3,$4,$5) v",[root,tenant,queued,bookingId,recipient]);
  assert.ok(permit);
  sender??=await orderedWorker(fixture,bookingId);
  const job=await sender.next();
  assert.equal(job.bookingId,bookingId);
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,sender.lease,job.id,room]),true);
  const row=(await a.query(`select e.reply_reference,j.destination_id,j.route_epoch from platform_private.mobilerun_booking_relay_jobs j
    join platform_private.mobilerun_dispatch_events e using(tenant_id,booking_id,event_kind) where j.id=$1`,[job.id])).rows[0];
  destination??=row.destination_id;epoch??=row.route_epoch;
  const reference=row.reply_reference;
  const {sources}=await nativeBatch(1,room,[reference]);
  const messageSha256=require('node:crypto').createHash('sha256').update(sources[0].original).digest('hex');
  const capturePermit=await q(b,"select public.mobilerun_relay_capture_permit($1,$2,$3) v",[tenant,sender.lease,job.id]);
  assert.equal(capturePermit,permit);
  const input={capturePermit,bookingId,destination:room,eventKind:'created',replyReference:reference,
    displayCode:reference.replaceAll('-','').slice(0,10),...facts,messageSha256};
  assert.equal(await q(a,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',
    [tenant,sender.lease,job.id,'synthetic-'+job.id,input]),true);
  assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,sender.lease,job.id]),true);
  jobs.push(job.id);bookings.push(bookingId);observed.push({reference,messageSha256});
 }
 if(sender)assert.equal(await worker(a,'release',sender.lease),true);
 const device=crypto.randomUUID(),oa='@synthetic';
 const witness=(actor=root,ids=jobs)=>q(a,'select platform_private.mobilerun_oa_witness($1,$2,$3,$4,$5,$6,$7,$8) v',
   [actor,device,tenant,destination,epoch,oa,ids,recipient]);
 const approve=(id,account=oa,to=recipient)=>q(a,'select platform_private.mobilerun_oa_approve($1,$2,$3,$4) v',[root,id,account,to]);
 const begin=(permit,allow=false,phone=device)=>q(b,'select public.mobilerun_oa_trial_begin($1,$2,$3) v',[permit,phone,allow]);
 const live=(permit,lease)=>q(b,'select public.mobilerun_oa_trial_live($1,$2,$3) v',[permit,device,lease]);
 const finish=(c,permit,lease,rows=observed)=>q(c,'select public.mobilerun_oa_trial_finish($1,$2,$3,$4) v',
   [permit,device,lease,JSON.stringify(rows)]);
 const peer=await db.connect();
 await b.query('set role service_role');await peer.query('set role service_role');
 const untouched=async()=>{
  assert.equal(await q(a,`select count(*)::int v from ${schema}.bookings where status='pending' and confirmed_by is null and confirmed_at is null`),size);
  assert.equal(await q(a,`select count(*)::int v from ${schema}.booking_audit_events where action='BOOKING_CONFIRMED'`),0);
  assert.equal(await q(a,`select count(*)::int v from ${schema}.notice_outbox`),0);
 };
 return {fixture,a,b,peer,q,room,device,recipient,jobs,bookings,observed,witness,approve,begin,live,finish,untouched};
}

// Bind the shipped reminder sync/dispatch guard to this disposable tenant
// exactly as in the rollout. Use the real lead-hours and late-trigger installers.
async function installOaReminderFixture(db){
 const choice=migrate('20261031090000_member_booking_reminder_choice.sql');
 const relative=migrate('20261205164553_booking_reminder_lead_hours.sql');
 const late=migrate('20261224004900_booking_reminder_late_confirmation.sql');
 await db.exec(`alter table ${schema}.members add column is_test_account boolean not null default false;
  alter table ${schema}.notice_outbox alter column status set default 'pending',
   add column first_attempt_at timestamptz,add column last_error text,
   add column next_attempt_at timestamptz,add column reminder_start_at timestamp;
  create unique index reminder_once on ${schema}.notice_outbox(event_key) where event_key ~ ':reminder:day_before$';
  create table ${schema}.notice_config(id boolean primary key,enabled boolean);
  insert into ${schema}.notice_config values(true,true);
  create function public.platform_dispatch_booking(uuid) returns void language plpgsql as $$begin return;end$$;`);
 await db.exec(choice.slice(choice.indexOf('create or replace function booking_notifications.sync_day_before_reminders()'))
  .replaceAll('booking_notifications.',schema+'.notice_').replaceAll('public.',schema+'.'));
 await db.exec(relative.slice(relative.indexOf('CREATE FUNCTION platform_private.install_booking_reminder_lead_hours('),
  relative.indexOf('DO $apply$')));
 await db.exec(late.split('DO $apply$')[0]);
 await db.exec(`select platform_private.install_booking_reminder_lead_hours('${schema}');
  select platform_private.install_late_booking_reminder('${schema}');`);
}

test('PostgreSQL 17 AC-952-OA-REMINDER one confirmation each, with immediate, scheduled and opted-out reminders',async t=>{
 const {a,b,peer,q,recipient,bookings,witness,approve,begin,finish,untouched}=await supervisedOaFixture(t,3,[
  {startHours:1,leadHours:3},{startHours:6,leadHours:3},{startHours:1,leadHours:null},
 ]);
 const [late,future]=bookings;
 const dry=await witness();
 assert.ok(dry);
 const read=await begin(dry);
 assert.deepEqual(await finish(b,dry,read.lease),{matched:3,confirmed:0});
 await untouched();
 const permit=await approve(dry);
 const {lease}=await begin(permit,true);
 assert.deepEqual(await finish(b,permit,lease),{matched:3,confirmed:3});
 const notices=async()=>(await a.query(`select n.id,n.booking_id,n.event_key,n.status,n.channel,n.recipient,n.attempt_count,n.accepted_at,
    n.next_attempt_at<=now() due,n.next_attempt_at=platform_private.booking_reminder_due(b.start_at,b.reminder_time,b.reminder_lead_hours) on_schedule
   from ${schema}.notice_outbox n join ${schema}.bookings b on b.id=n.booking_id order by n.event_key`)).rows;
 const check=(rows,scheduled)=>{
  const reminders=rows.filter(r=>r.event_key.endsWith(':reminder:day_before'));
  const confirmations=rows.filter(r=>r.event_key.startsWith(r.booking_id+':confirmed:'));
  assert.deepEqual(confirmations.map(r=>r.booking_id).sort(),bookings.toSorted());
  assert.deepEqual(reminders.map(r=>r.booking_id).sort(),scheduled?[late,future].sort():[late]);
  assert.equal(rows.length,confirmations.length+reminders.length);
  for(const r of rows)assert.deepEqual([r.channel,r.recipient,r.status,r.attempt_count,r.accepted_at],['member',recipient,'pending',0,null]);
  for(const r of reminders)assert.deepEqual([r.event_key,r.due,r.on_schedule],[r.booking_id+':reminder:day_before',r.booking_id===late,true]);
 };
 const initial=await notices();
 check(initial,false);
 const sync=()=>a.query(`select ${schema}.notice_sync_day_before_reminders()`);
 await sync();
 const scheduled=await notices();
 check(scheduled,true);
 assert.deepEqual(scheduled.filter(r=>r.event_key!==future+':reminder:day_before'),initial);
 assert.equal(await finish(peer,permit,lease),null);
 await sync();
 assert.deepEqual(await notices(),scheduled);
 assert.equal(await q(a,`select count(*)::int v from ${schema}.booking_audit_events where action='BOOKING_CONFIRMED'`),3);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

for(const size of [5,10])test('PostgreSQL 17 AC-952-OA-TRIAL '+size+' witnessed submissions, separate approval and one atomic receipt',async t=>{
 const {a,b,peer,q,room,recipient,jobs,bookings,observed,witness,approve,begin,live,finish,untouched}=await supervisedOaFixture(t,size);
 for(const role of ['anon','authenticated','service_role']){
  const can=fn=>q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn]);
  assert.equal(await q(a,`select has_table_privilege($1,'platform_private.mobilerun_oa_trials','select,insert,update,delete') v`,[role]),false);
  for(const fn of ['mobilerun_oa_scope(platform_private.mobilerun_oa_trials)',
    'mobilerun_oa_available(platform_private.mobilerun_oa_trials)','mobilerun_oa_confirm(platform_private.mobilerun_oa_trials,jsonb)',
    'mobilerun_oa_witness(text,uuid,uuid,uuid,uuid,text,uuid[],text)','mobilerun_oa_approve(text,uuid,text,text)',
    'confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)'])
   assert.equal(await can('platform_private.'+fn),false);
  for(const fn of ['begin(uuid,uuid,boolean)','live(uuid,uuid,uuid)','finish(uuid,uuid,uuid,jsonb)'])
   assert.equal(await can('public.mobilerun_oa_trial_'+fn),role==='service_role');
 }
 await assert.rejects(witness(recipient),/PLATFORM_ADMIN_REQUIRED/);
 assert.equal(await witness(root,jobs.with(-1,jobs[0])),null);
 assert.equal(await witness(root,jobs.with(-1,crypto.randomUUID())),null);
 const dry=await witness();
 assert.ok(dry);
 assert.equal(await witness(),null);
 assert.equal(await approve(dry),null);
 assert.equal(await begin(dry,false,crypto.randomUUID()),null);
 const read=await begin(dry);
 const refs=observed.map(r=>r.reference).sort();
 assert.deepEqual(read,{lease:read.lease,mode:'observe',chat:room,references:read.references});
 assert.deepEqual(read.references.toSorted(),refs);
 assert.equal(await live(dry,read.lease),true);
 assert.equal(await begin(dry),null);
 assert.equal(await finish(peer,dry,crypto.randomUUID()),null);
 assert.deepEqual(await finish(b,dry,read.lease,observed.toReversed()),{matched:size,confirmed:0});
 assert.equal(await live(dry,read.lease),false);
 assert.equal(await finish(peer,dry,read.lease),null);
 await untouched();
 assert.equal(await approve(dry,'@other'),null);
 assert.equal(await approve(dry,'@synthetic','U'+'c'.repeat(32)),null);
 const permit=await approve(dry);
 assert.ok(permit);assert.notEqual(permit,dry);
 assert.equal(await approve(dry),null);
 assert.equal(await begin(permit,false),null);
 const claim=await begin(permit,true);
 assert.deepEqual(claim,{lease:claim.lease,mode:'confirm',chat:room,references:claim.references});
 assert.deepEqual(claim.references.toSorted(),refs);
 const {lease}=claim;
 assert.equal(await live(permit,lease),true);

 // Roll each failure probe back to the same still-unconsumed claim. A late
 // failure on the final reference must not leave even the first confirmed.
 const probe=async (rows,change)=>{
  await a.query('begin');
  try{
   if(change)await change();
   await a.query('set local role service_role');
   assert.deepEqual(await finish(a,permit,lease,rows),{matched:0,confirmed:0});
   await a.query('reset role');
   await untouched();
  }finally{await a.query('rollback');}
 };
 await probe([]);
 await probe(observed.slice(1));
 await probe(observed.with(-1,observed[0]));
 await probe(observed.with(-1,{...observed.at(-1),reference:crypto.randomUUID()}));
 await probe(observed.with(-1,{...observed.at(-1),messageSha256:observed[0].messageSha256}));
 await probe(observed,()=>a.query("update platform_private.mobilerun_booking_relay_jobs set provider_task_id='replaced' where id=$1",[jobs.at(-1)]));
 await probe(observed,()=>a.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[tenant]));
 await probe(observed,()=>a.query('update platform_private.tenants set access_revoked_before=clock_timestamp() where id=$1',[tenant]));
 await probe(observed,()=>a.query('update platform_private.super_admins set enabled=false where admin_id=$1',[admin]));
 await probe(observed,()=>a.query(`update ${schema}.members set line_user_id=$1`,['U'+'c'.repeat(32)]));
 await probe(observed,()=>a.query(`update ${schema}.bookings set updated_at=updated_at+interval '1 second' where id=$1`,[bookings.at(-1)]));
 await probe(observed,()=>a.query(`alter table ${schema}.bookings disable trigger bookings_enqueue_line_notification`));
 // The private confirmation rejects a >500-character note. Fail the last
 // write in the server's order, after earlier deferred notices were flushed.
 const last=bookings[observed.findIndex(o=>o.reference===claim.references.at(-1))];
 await probe(observed,()=>a.query(`update ${schema}.bookings set admin_note=repeat('x',501) where id=$1`,[last]));
 const success={matched:size,confirmed:size};
 await b.query('begin');
 try{
  assert.deepEqual(await finish(b,permit,lease),success);
  await untouched();
 }finally{await b.query('rollback');}
 await untouched();
 assert.equal(await live(permit,lease),true);
 const receipts=await Promise.all([finish(b,permit,lease),finish(peer,permit,lease,observed.toReversed())]);
 assert.deepEqual(receipts.filter(Boolean),[success]);
 assert.equal(receipts.filter(v=>v===null).length,1);
 assert.equal(await finish(b,permit,lease),null);
 assert.equal(await live(permit,lease),false);
 assert.equal(await begin(permit,true),null);
 const ids=bookings.toSorted();
 const selectIds=async sql=>(await a.query(sql)).rows.map(r=>r.id).sort();
 assert.deepEqual(await selectIds(`select id from ${schema}.bookings where status='confirmed' and confirmed_at is not null
  and confirmed_by='system:line-quoted-reply' and admin_note='合成備註'`),ids);
 assert.deepEqual(await selectIds(`select target_id id from ${schema}.booking_audit_events where actor_role='system'
  and actor_line_user_id='system:line-quoted-reply' and metadata->>'source'='line-quoted-reply'
  and action='BOOKING_CONFIRMED' and target_type='booking' and result='success'`),ids);
 const notices=(await a.query(`select n.booking_id id from ${schema}.notice_outbox n join ${schema}.bookings b on b.id=n.booking_id
   where n.event_key=b.id::text||':confirmed:'||b.updated_at::text and n.channel='member' and n.recipient=$1
    and n.status='pending' and n.attempt_count=0 and n.accepted_at is null`,[recipient])).rows;
 assert.deepEqual(notices.map(r=>r.id).sort(),ids);
 assert.equal(await q(a,`select count(*)::int v from ${schema}.notice_outbox`),size);
 assert.equal(await q(a,'select platform_private.mobilerun_reply_verified() v'),false);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

test('PostgreSQL 17 AC-952-OA-TRIAL only B is quoted among A/B/C, expiry and a new cancellation stop confirmation',async t=>{
 const {a,b,q,room,device,recipient,bookings,observed,witness,approve,begin,finish,untouched}=await supervisedOaFixture(t,3);
 const {nativeBatch,native,screen}=require('../../fixtures/mobilerun-native-quote.cjs');
 const {mobilerunPhone}=await import('../../../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {runOaTrial}=await import('../../../supabase/functions/mobilerun-booking-relay/oa-trial.mjs');
 const {sources,row}=await nativeBatch(3,room,observed.map(o=>o.reference));
 const page=()=>{
  const messages=sources.map(({original},i)=>{
   const y=185+i*180;
   return native('chat_ui_row_text_message','',[380,y,1060,y+175],[
    native('chat_ui_message_text',original,[400,y+2,1040,y+166])],{contentDescription:original});
  });
  messages.push(native('chat_ui_row_text_message','',[10,750,670,820],[
   native('chat_ui_message_text','確認預約',[20,760,440,800])]),row(1,4));
  return screen(messages,room);
 };
 let reads=0;
 const fetchImpl=async(url,opts)=>{
  assert.equal(opts.method,'GET');reads++;
  return Response.json(url.endsWith('/ui-state')?page():{id:device,platform:'android',state:'ready',activeTaskId:null});
 };
 const run=(permit,allowConfirm=false)=>runOaTrial({
  permit,deviceId:device,allowConfirm,phoneFactory:()=>mobilerunPhone({key:'mock',deviceId:device,fetchImpl}),
  rpc:(name,args)=>{
   assert.match(name,/^mobilerun_oa_trial_(begin|live|finish)$/);
   const values=Object.values(args).map(v=>Array.isArray(v)?JSON.stringify(v):v);
   return q(b,'select public.'+name+'('+values.map((v,i)=>'$'+(i+1)).join(',')+') v',values);
  },
 });
 const dry=await witness();
 assert.deepEqual(await run(dry),{matched:1,confirmed:0});
 await untouched();
 const permit=await approve(dry);
 assert.ok(permit);
 for(const change of [
  ()=>a.query('update platform_private.mobilerun_oa_trials set expires_at=clock_timestamp()'),
  ()=>a.query(`update ${schema}.bookings set cancellation_requested_at=clock_timestamp() where id=$1`,[bookings[1]]),
  ()=>a.query(`update ${schema}.bookings set status='cancelled' where id=$1`,[bookings[1]]),
  ()=>a.query(`update ${schema}.members set status='inactive'`),
 ]){
  await a.query('begin');
  try{
   await change();
   assert.equal(await q(a,'select public.mobilerun_oa_trial_begin($1,$2,true) v',[permit,device]),null);
  }finally{await a.query('rollback');}
 }
 await a.query('begin');
 try{
  const grant=await q(a,'select public.mobilerun_oa_trial_begin($1,$2,true) v',[permit,device]);
  assert.deepEqual(await finish(a,permit,grant.lease,[observed[0]]),{matched:0,confirmed:0});
 }finally{await a.query('rollback');}
 await untouched();
 assert.deepEqual(await run(permit,true),{matched:1,confirmed:1});
 assert.equal(await begin(permit,true),null);
 assert.equal(reads,10);
 assert.deepEqual((await a.query(`select id from ${schema}.bookings where status='confirmed'`)).rows,[{id:bookings[1]}]);
 assert.deepEqual((await a.query(`select booking_id from ${schema}.notice_outbox`)).rows,[{booking_id:bookings[1]}]);
 assert.equal(await q(a,`select count(*)::int v from ${schema}.bookings where status='pending'`),2);
 assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_oa_trials'),0);

 // Simulate LINE accepting the push but the client losing the response.
 // The real delivery adapter must reuse this one outbox row's retry key.
 const {deliver}=await import('../../../supabase/functions/booking-line-notifications/delivery.ts');
 const [notice]=(await a.query(`select * from ${schema}.notice_outbox`)).rows;
 const attempts=[],accepted=new Set();
 const mockLine=async(url,options)=>{
  const key=new Headers(options.headers).get('X-Line-Retry-Key');
  const {to,messages}=JSON.parse(options.body);
  attempts.push([key,to,messages.length]);
  if(accepted.has(key))return new Response(null,{status:409,headers:{'x-line-accepted-request-id':'mock-accepted'}});
  accepted.add(key);
  throw Error('synthetic lost response');
 };
 const first=await deliver({...notice,attempt_count:1},'mock',mockLine);
 assert.equal(first.accepted,false);assert.equal(first.retryable,true);
 const second=await deliver({...notice,attempt_count:2},'mock',mockLine);
 assert.equal(second.accepted,true);assert.equal(second.lineRequestId,'mock-accepted');
 assert.equal(accepted.size,1);
 assert.deepEqual(attempts,[[notice.id,recipient,1],[notice.id,recipient,1]]);
 assert.equal((await deliver(notice,'mock',async()=>new Response(null,{status:409}))).accepted,false);
});

test('PostgreSQL 17 AC-952-OA-JUMP a fresh owner decision for each one-shot native jump, never a receipt',async t=>{
 const {a,b,peer,q,device,observed,witness,approve,begin,finish,untouched}=await supervisedOaFixture(t,1);
 const permit=await witness();
 const authorize=(p,oa='@synthetic')=>q(a,'select platform_private.mobilerun_oa_allow_jump($1,$2,$3) v',[root,p,oa]);
 const jump=(c,p,lease,proof=observed[0])=>q(c,'select public.mobilerun_oa_trial_jump($1,$2,$3,$4) v',
  [p,device,lease,JSON.stringify(proof)]);
 for(const role of ['anon','authenticated','service_role']){
  const can=fn=>q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn]);
  assert.equal(await can('platform_private.mobilerun_oa_allow_jump(text,uuid,text)'),false);
  assert.equal(await can('public.mobilerun_oa_trial_jump(uuid,uuid,uuid,jsonb)'),role==='service_role');
 }
 assert.equal(await authorize(permit,'@other'),false);
 assert.equal(await authorize(permit),true);
 assert.equal(await authorize(permit),false);
 const {lease}=await begin(permit);
 assert.equal(await jump(b,permit,crypto.randomUUID()),null);
 for(const proof of [{...observed[0],point:{x:100,y:222}},
  {...observed[0],reference:crypto.randomUUID()},{...observed[0],messageSha256:'0'.repeat(64)}]){
  await a.query('begin');
  try{
   assert.equal(await jump(a,permit,lease,proof),null);
   assert.equal(await jump(a,permit,lease),null);
  }finally{await a.query('rollback');}
 }
 const budgets=await Promise.all([jump(b,permit,lease),jump(peer,permit,lease)]);
 assert.equal(budgets.filter(v=>v===null).length,1);
 assert.equal(budgets.filter(v=>Number.isInteger(v)&&v>0&&v<=45000).length,1);
 await untouched();
 assert.deepEqual(await finish(b,permit,lease),{matched:1,confirmed:0});
 const write=await approve(permit);
 const confirm=await begin(write,true);
 assert.equal(await jump(b,write,confirm.lease),null);
 assert.equal(await authorize(write),false,'cannot grant navigation after claiming');
 assert.deepEqual(await finish(b,write,confirm.lease,[]),{matched:0,confirmed:0});
 await untouched();
});

test('PostgreSQL 17 AC-952-OA-RETENTION idle tick removes stale comparison data and expired dry receipts without another witness',async t=>{
 const {a,b,q,jobs,observed,witness,begin,finish,approve,untouched}=await supervisedOaFixture(t,3);
 const tick=()=>a.query('select platform_private.mobilerun_relay_tick_when_needed()');
 const kept=async()=>q(a,`select array_agg(submission_binding is not null order by array_position($1::uuid[],id)) v
    from platform_private.mobilerun_booking_relay_jobs where id=any($1::uuid[])`,[jobs]);
 const counts=()=>q(a,'select count(*)::int v from platform_private.mobilerun_oa_trials');
 const state=async()=>{
  const snapshots=[];
  for(const sql of [
   "select to_jsonb(j)-'submission_binding' v from platform_private.mobilerun_booking_relay_jobs j order by id",
   'select * from platform_private.mobilerun_dispatch_events order by booking_id',
   'select * from platform_private.mobilerun_merchant_quotas order by tenant_id',
   'select * from platform_private.mobilerun_merchant_quota_changes order by tenant_id,id',
   'select * from platform_private.mobilerun_booking_relay_lanes order by tenant_id'
  ])snapshots.push((await a.query(sql)).rows);
  return snapshots;
 };
 const age=(id,minutes)=>a.query("update platform_private.mobilerun_booking_relay_jobs set updated_at=clock_timestamp()-make_interval(mins=>$2) where id=$1",[id,minutes]);
 await age(jobs[0],29);
 const dry=await witness(root,[jobs[0]]);
 assert.ok(dry);
 const {lease}=await begin(dry);
 assert.deepEqual(await finish(b,dry,lease,[observed[0]]),{matched:1,confirmed:0});
 assert.equal(await q(a,"select expires_at-witnessed_at=interval '2 minutes' and finished_at is not null and cardinality(matched)=1 v from platform_private.mobilerun_oa_trials"),true);
 await age(jobs[1],31);
 await age(jobs[2],33);
 const before=await state();
 await tick();
 assert.deepEqual(await kept(),[true,true,false]);
 assert.equal(await counts(),1);
 assert.deepEqual(await state(),before);
 await a.query('update platform_private.mobilerun_oa_trials set expires_at=clock_timestamp() where permit=$1',[dry]);
 assert.equal(await approve(dry),null);
 await tick();
 assert.equal(await counts(),0);
 await tick();
 assert.deepEqual(await state(),before);
 assert.deepEqual(await kept(),[true,true,false]);
 assert.equal(await witness(root,[jobs[2]]),null);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
 await untouched();
});

test('PostgreSQL 17 AC-952-OA-RETENTION exact owner revocation cannot release a live lane or affect a rotated permit',async t=>{
 const {a,b,q,recipient,device,witness,approve,begin,finish,live,untouched}=await supervisedOaFixture(t,1);
 for(const role of ['anon','authenticated','service_role']){
  for(const fn of ['mobilerun_oa_prune()','mobilerun_oa_revoke(text,uuid,uuid)'])
   assert.equal(await q(a,"select has_function_privilege($1,$2,'execute') v",[role,'platform_private.'+fn]),false);
 }
 const revoke=(p,d=device,actor=root)=>q(a,'select platform_private.mobilerun_oa_revoke($1,$2,$3) v',[actor,p,d]);
 const dry=await witness();
 const reading=await begin(dry);
 assert.deepEqual(await finish(b,dry,reading.lease),{matched:1,confirmed:0});
 const next=await approve(dry);
 assert.ok(next);
 assert.equal(await q(a,"select expires_at<=clock_timestamp()+interval '45 seconds' v from platform_private.mobilerun_oa_trials"),true);
 assert.equal(await revoke(dry),false);
 assert.equal(await revoke(next,crypto.randomUUID()),false);
 await assert.rejects(revoke(next,device,recipient),/PLATFORM_ADMIN_REQUIRED/);
 const {lease}=await begin(next,true);
 assert.equal(await live(next,lease),true);
 const lane=()=>q(a,'select to_jsonb(l) v from platform_private.mobilerun_booking_relay_lanes l where tenant_id=$1',[tenant]);
 const captured=await lane();
 assert.equal(captured.lease_id,lease);
 assert.equal(await revoke(next),true);
 assert.equal(await revoke(next),false);
 assert.equal(await live(next,lease),false);
 assert.equal(await begin(next,true),null);
 assert.equal(await finish(b,next,lease),null);
 assert.deepEqual(await lane(),captured);
 assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_oa_trials'),0);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
 await untouched();
});

test('PostgreSQL 17 AC-952-OA-RETENTION stalled observation and locked stale jobs can be swept without scheduling or network access',async t=>{
 const {a,b,peer,q,jobs,witness,begin,live,finish,untouched}=await supervisedOaFixture(t,2);
 const permit=await witness(root,[jobs[0]]);
 const {lease}=await begin(permit);
 const prune=()=>a.query('select platform_private.mobilerun_oa_prune()');
 const check=()=>q(a,'select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where submission_binding is not null');
 await a.query("update platform_private.mobilerun_booking_relay_jobs set updated_at=clock_timestamp()-interval '33 minutes' where id=$1",[jobs[1]]);
 // An unrelated writer must not hold up the relay tick or be overwritten.
 await peer.query('reset role');
 await peer.query('begin');
 try{
  await peer.query('select id from platform_private.mobilerun_booking_relay_jobs where id=$1 for update',[jobs[1]]);
  await a.query("set lock_timeout='1s'");
  await prune();
  assert.equal(await check(),2);
  assert.equal(await live(permit,lease),true);
 }finally{
  await peer.query('rollback');await peer.query('set role service_role');
  await a.query('reset lock_timeout');
 }
 await a.query('update platform_private.mobilerun_oa_trials set expires_at=clock_timestamp()');
 assert.equal(await live(permit,lease),false);
 await prune();
 assert.equal(await check(),1);
 assert.equal(await q(a,'select count(*)::int v from platform_private.mobilerun_oa_trials'),0);
 assert.equal(await finish(b,permit,lease),null);
 assert.equal(await q(a,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[tenant]),lease);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
 await untouched();
});

test('PostgreSQL 17 AC-952-OA-CAPTURE one approved job only, same tenant, recipient, worker and destination', async t=>{
 const {a,b,q,room,recipient,fixture}=await supervisedOaFixture(t,0);
 const scope='platform_private.mobilerun_oa_capture';
 const arm='platform_private.mobilerun_oa_arm_capture';
 const revoke='platform_private.mobilerun_oa_disarm_capture';
 const read='public.mobilerun_relay_capture_permit';
 const can=(role,fn)=>q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn]);
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await q(a,"select has_table_privilege($1,$2,'select,insert,update,delete') v",[role,scope]),false);
  for(const fn of [arm+'(text,uuid,uuid,uuid,text)',revoke+'(text,uuid)',
    'platform_private.mobilerun_oa_capture_valid(platform_private.mobilerun_oa_capture,text)'])
   assert.equal(await can(role,fn),false);
  assert.equal(await can(role,read+'(uuid,uuid,uuid)'),role==='service_role');
 }
 const member=await q(a,`select id v from ${schema}.members where line_user_id=$1`,[recipient]);
 const selectJob=async()=>{
  const booking=crypto.randomUUID(),facts={bookingDate:'2030-01-20',startTime:'12:20'};
  const version=await q(a,`insert into ${schema}.bookings(id,status,member_id) values($1,'pending',$2) returning updated_at v`,[booking,member]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",
    [tenant,booking,version,facts]),true);
  const job=await q(a,'select id v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1 and route_mode=\'dedicated\'',[booking]);
  const ref=await q(a,'select reply_reference v from platform_private.mobilerun_dispatch_events where booking_id=$1',[booking]);
  const issue=(to=recipient,bid=booking)=>q(a,`select ${arm}($1,$2,$3,$4,$5) v`,[root,tenant,job,bid,to]);
  return {job,booking,issue,body:{bookingId:booking,destination:room,eventKind:'created',replyReference:ref,
    displayCode:ref.replaceAll('-','').slice(0,10),...facts,messageSha256:'1'.repeat(64)}};
 };
 const revokeOne=permit=>q(a,`select ${revoke}($1,$2) v`,[root,permit]);
 const count=()=>q(a,`select count(*)::int v from ${scope}`);
 const first=await selectJob(),second=await selectJob();
 assert.equal(await second.issue('U'+'a'.repeat(32)),null);
 assert.equal(await second.issue(recipient,first.booking),null);
 const permit=await second.issue();
 assert.ok(permit);
 assert.equal(await first.issue(),null);
 const sender=await orderedWorker(fixture,first.booking);
 const peek=(entry,lease=sender.lease)=>q(b,`select ${read}($1,$2,$3) v`,[tenant,lease,entry.job]);
 const claim=async entry=>{
  assert.equal((await sender.next()).id,entry.job);
  assert.equal(await q(b,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,sender.lease,entry.job,room]),true);
 };
 const submit=async(entry,grant,expected)=>{
  const task='synthetic-'+entry.job;
  const record=()=>q(b,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',
   [tenant,sender.lease,entry.job,task,{...entry.body,capturePermit:grant}]);
  assert.equal(await record(),true);
  assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,sender.lease,entry.job]),true);
  assert.equal(await record(),false);
  assert.equal(await peek(entry),null);
  assert.equal(await entry.issue(),null);
  assert.deepEqual((await a.query('select status,provider_task_id,submission_binding is not null bound from platform_private.mobilerun_booking_relay_jobs where id=$1',[entry.job])).rows[0],
   {status:'sent',provider_task_id:task,bound:expected});
 };
 await claim(first);
 assert.equal(await peek(first),null);
 assert.equal(await peek(second),null);
 await submit(first,permit,false);
 assert.equal(await count(),1);
 await claim(second);
 assert.equal(await peek(second,crypto.randomUUID()),null);
 assert.equal(await peek(second),permit);
 await submit(second,permit,true);
 assert.equal(await count(),0);
 for(const mode of ['revoke','expire','mismatch','recipient']){
  const next=await selectJob(),token=await next.issue();
  assert.ok(token);
  await claim(next);
  assert.equal(await peek(next),token);
  if(mode==='revoke'){
   assert.equal(await revokeOne(permit),false);
   assert.equal(await revokeOne(token),true);
  }
  if(mode==='expire')await a.query(`update ${scope} set expires_at=clock_timestamp()`);
  if(mode==='recipient')await a.query(`update ${schema}.members set line_user_id=$1`,['U'+'c'.repeat(32)]);
  if(mode!=='mismatch')assert.equal(await peek(next),null);
  await submit(next,mode==='mismatch'?permit:token,false);
  assert.equal(await count(),0);
 }
 await a.query(`update ${schema}.members set line_user_id=$1`,[recipient]);
 const last=await selectJob();
 assert.ok(await last.issue());
 await a.query(`update ${scope} set expires_at=clock_timestamp()`);
 await a.query('select platform_private.mobilerun_oa_prune()');
 assert.equal(await count(),0);
 assert.equal(await q(a,`select count(*)::int v from ${schema}.notice_outbox`),0);
});

// A designated recipient must also be eligible under the actual notification
// policy. A valid quote cannot substitute for a suppressed confirmation notice.
test('PostgreSQL 17 AC-952-OA-CAPTURE test-member outbox suppression rolls the entire confirmation back',async t=>{
 const {fixture:{db},a,b,q,witness,approve,begin,finish,untouched}=await supervisedOaFixture(t,1);
 const policy=migrate('20260920161928_test_member_line_notification_boundary.sql');
 const boundary=policy.indexOf('create or replace function booking_notifications.prevent_test_member_outbox()');
 assert.ok(boundary>0);
 await db.exec(`alter table ${schema}.members add column is_test_account boolean not null default true;`);
 await db.exec(policy.slice(boundary).replaceAll('booking_notifications.',schema+'.notice_').replaceAll('public.',schema+'.'));
 const dry=await witness();
 const read=await begin(dry);
 assert.deepEqual(await finish(b,dry,read.lease),{matched:1,confirmed:0});
 const permit=await approve(dry);
 const {lease}=await begin(permit,true);
 assert.deepEqual(await finish(b,permit,lease),{matched:0,confirmed:0});
 await untouched();
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

test('PostgreSQL 17 AC-952-OA-PREARM exact member request binds in the enqueue transaction before any claim',async t=>{
 const {a,b,q,recipient,fixture:{db}}=await supervisedOaFixture(t,0);
 await b.query('reset role');
 await db.exec(`alter table ${schema}.members add column is_test_account boolean not null default false;
  alter table ${schema}.bookings add column created_at timestamptz default clock_timestamp();`);
 const arm='platform_private.mobilerun_oa_prepare_capture',table='platform_private.mobilerun_oa_capture';
 const route=(await a.query('select * from platform_private.mobilerun_destination_targets($1)',[tenant])).rows[0];
 const request=()=> 'BOOK-'+crypto.randomUUID();
 const key=request(),wrong=request();
 const member=await q(a,`select id v from ${schema}.members where line_user_id=$1`,[recipient]);
 const extra=crypto.randomUUID();
 await a.query(`insert into ${schema}.members(id,line_user_id) values($1,$2)`,[extra,'U'+'f'.repeat(32)]);
 const prepare=(code=key,to=recipient,epoch=route.route_epoch)=>q(a,`select ${arm}($1,$2,$3,$4,$5,$6) v`,
  [root,tenant,route.destination_id,epoch,code,to]);
 const pending=()=>q(a,`select count(*)::int v from ${table} where job_id is null`);
 const create=async(code,owner=member)=>{
  const id=crypto.randomUUID();
  const version=await q(a,`insert into ${schema}.bookings(id,status,member_id,request_id) values($1,'pending',$2,$3) returning updated_at v`,[id,owner,code]);
  assert.equal(await q(a,"select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v",
   [tenant,id,version,{bookingDate:'2030-01-20',startTime:'12:20'}]),true);
  return q(a,'select id v from platform_private.mobilerun_booking_relay_jobs where booking_id=$1',[id]);
 };
 for(const role of ['anon','authenticated','service_role']){
  for(const fn of [arm+'(text,uuid,uuid,uuid,text,text)','platform_private.mobilerun_oa_bind_prepared()'])
   assert.equal(await q(a,"select has_function_privilege($1,$2,'execute') v",[role,fn]),false);
 }
 assert.equal(await prepare('BOOK-manual'),null);
 assert.equal(await prepare(key,recipient,crypto.randomUUID()),null);
 assert.equal(await prepare(key,'U'+'9'.repeat(32)),null);
 await a.query(`update ${schema}.members set is_test_account=true where id=$1`,[extra]);
 assert.equal(await prepare(key,'U'+'f'.repeat(32)),null);
 const until=await prepare();
 assert.ok(until);
 assert.equal(await prepare(wrong),null);
 assert.equal(await pending(),1);
 assert.equal(await q(a,`select position($1 in row_to_json(c)::text)=0 and position($2 in row_to_json(c)::text)=0 v from ${table} c`,[key,recipient]),true);
 const normal=await create(wrong);
 assert.equal(await pending(),1);
 await a.query('begin');
 const job=await create(key);
 assert.notEqual(job,normal);
 assert.equal(await q(a,`select job_id v from ${table}`),job);
 assert.equal(await q(b,'select pg_try_advisory_xact_lock(1936588913,1) v'),false);
 // The separate worker sees neither a claimable job nor an uncommitted permit.
 assert.equal(await q(b,'select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job]),0);
 await a.query('rollback');
 assert.equal(await pending(),1);
 await a.query('begin');
 const committed=await create(key);
 const fresh=await q(a,`select permit v from ${table} where job_id=$1`,[committed]);
 assert.ok(fresh);assert.notEqual(fresh,until);
 await a.query('commit');
 assert.equal(await q(b,`select j.id v from ${table} c join platform_private.mobilerun_booking_relay_jobs j
  on j.id=c.job_id where j.status='queued' and c.request_binding is null`),committed);
 assert.equal(await q(a,'select platform_private.mobilerun_oa_disarm_capture($1,$2) v',[root,until]),false);
 assert.equal(await q(a,'select platform_private.mobilerun_oa_disarm_capture($1,$2) v',[root,fresh]),true);
 assert.equal(await prepare(),null);
 assert.equal(await prepare(wrong),null);
 const expired=request();
 assert.ok(await prepare(expired));
 await a.query(`update ${table} set expires_at=clock_timestamp()`);
 await create(expired);
 assert.equal(await pending(),1);
 await a.query('select platform_private.mobilerun_oa_prune()');
 const revoked=request();
 const before=await prepare(revoked);
 assert.ok(before);
 assert.equal(await q(a,'select platform_private.mobilerun_oa_disarm_capture($1,$2) v',[root,before]),true);
 await create(revoked);
 assert.equal(await q(a,`select count(*)::int v from ${table}`),0);
 const different=request();
 assert.ok(await prepare(different));
 await create(different,extra);
 assert.equal(await pending(),1);
 assert.equal(await q(a,"select count(*)::int v from platform_private.mobilerun_booking_relay_jobs where status='queued' and submission_binding is null"),5);
 assert.equal(await q(a,`select count(*)::int v from ${schema}.notice_outbox`),0);
});

test('PostgreSQL 17 AC-513-SUPERVISED exact operator grant, scoped sent source, once-only canonical confirmation and real member outbox',async t=>{
 const {fixture:{db},a,b,q,room,recipient,bookings,observed,untouched}=await supervisedOaFixture(t,3);
 // Synthetic session boundary only; the new migration must invoke the
 // existing checked workbench contract, not accept a supplied root actor.
 const hash='c'.repeat(64);
 await db.exec(`alter table platform_private.tenants add column if not exists module_line jsonb default '{}';
  create table ${schema}.notice_config(id boolean primary key,enabled boolean);
  insert into ${schema}.notice_config values(true,true);
  create table public.synthetic_llm_sessions(hash text primary key,expires timestamptz,actor text);
  insert into public.synthetic_llm_sessions values('${hash}',clock_timestamp()+interval '20 minutes','${root}');
  create function public.platform_root_merchant_workbench_session(p_slug text,p_surface text,p_hash text)
  returns jsonb language plpgsql security definer set search_path='' as $$
  declare s public.synthetic_llm_sessions;t platform_private.tenants;
  begin
    select * into strict s from public.synthetic_llm_sessions where hash=p_hash and expires>clock_timestamp();
    perform platform_private.mobilerun_require_platform_root(s.actor);
    select * into strict t from platform_private.tenants where slug=p_slug and status='active';
    if p_surface<>'admin' then raise exception 'WORKBENCH_SESSION_INVALID';end if;
    return jsonb_build_object('business',t.slug,'tenantId',t.id,'actor',s.actor,'features',t.features,'sessionExpiresAt',s.expires);
  end $$;
  create function platform_private.lock_root_native_workbench_session_target(p_slug text,p_surface text,p_hash text,p_tenant uuid,p_schema text)
  returns jsonb language plpgsql set search_path='' as $$
  declare auth jsonb;
  begin auth:=public.platform_root_merchant_workbench_session(p_slug,p_surface,p_hash);
   if auth->>'tenantId'<>p_tenant::text or not exists(select 1 from platform_private.tenants where id=p_tenant and runtime_schema=p_schema) then
     raise exception 'BUSINESS_FORBIDDEN';end if;
   return auth;
  end $$;
  create table public.synthetic_llm_wakes(tenant_id uuid);
  create function public.platform_dispatch_booking(p_tenant_id uuid) returns boolean language plpgsql as $$
  begin insert into public.synthetic_llm_wakes values(p_tenant_id); return true;end $$;`);
 // This disposable fixture explicitly installs migrations; execute the new
 // migration after its synthetic workbench and dispatcher dependencies exist.
 await db.exec(migrate('20261228024925_supervised_llm_reply_confirmation.sql'));
 assert.ok(await q(a,"select to_regprocedure('public.platform_mobilerun_llm_supervised_authorize(text,text,uuid,text,text[])') v"));
 const authorize=(codes,selectedRoom=room,selectedTenant=tenant,sessionHash=hash)=>q(b,
  'select public.platform_mobilerun_llm_supervised_authorize($1,$2,$3,$4,$5) v',
  ['synthetic',sessionHash,selectedTenant,selectedRoom,codes]);
 const execute=(grant,code)=>q(b,'select public.platform_mobilerun_llm_supervised_confirm($1,$2) v',[grant,code]);
 const codes=observed.map(x=>x.reference.replaceAll('-','').slice(0,10));
 await assert.rejects(authorize(codes,room,tenant,'bad'));
 assert.equal(await authorize(codes,'other room'),null);
 assert.equal(await authorize(codes,room,crypto.randomUUID()),null);
 assert.equal(await authorize([codes[0],codes[0]]),null);
 assert.equal(await authorize(['0000000000']),null);
 await a.query(`update ${schema}.notice_config set enabled=false`);
 assert.equal(await authorize(codes),null);
 await a.query(`update ${schema}.notice_config set enabled=true`);
 const grant=await authorize(codes);assert.ok(grant?.grantId);
 assert.equal(grant.count,3);
 await untouched();
 assert.equal(await execute(grant.grantId,'0000000000'),null);
 await a.query(`update ${schema}.notice_config set enabled=false`);
 assert.equal(await execute(grant.grantId,codes[0]),null);
 await untouched();
 await a.query(`update ${schema}.notice_config set enabled=true`);
 for(const code of [codes[2],codes[0],codes[1]]){
  assert.deepEqual(await execute(grant.grantId,code),{status:'confirmed',noticeQueued:true});
  assert.equal(await execute(grant.grantId,code),null);
 }
 const notices=(await a.query(`select booking_id,recipient,status,channel from ${schema}.notice_outbox order by booking_id`)).rows;
 assert.deepEqual(notices.map(x=>x.booking_id),bookings.toSorted());
 assert.ok(notices.every(x=>x.recipient===recipient&&x.status==='pending'&&x.channel==='member'));
 assert.equal(await q(a,`select count(*)::int v from ${schema}.booking_audit_events where actor_role='admin' and actor_line_user_id=$1 and action='BOOKING_CONFIRMED'`,[root]),3);
 assert.equal(await q(a,'select count(*)::int v from public.synthetic_llm_wakes where tenant_id=$1',[tenant]),3);
 assert.equal(await q(a,"select has_function_privilege('anon','public.platform_mobilerun_llm_supervised_confirm(uuid,text)','execute') v"),false);
 assert.equal(await q(a,"select has_function_privilege('authenticated','public.platform_mobilerun_llm_supervised_authorize(text,text,uuid,text,text[])','execute') v"),false);
});

// Exercise the same two leased claim paths as the deployed single phone.
// The provider is synthetic. All event admission, arbitration, authorization,
// receipt accounting and stop decisions below run in real PostgreSQL.
for(const n of [10,30])test('PostgreSQL 17 AC-895-R5-05: two-room burst of '+n+' plus arrivals during delivery',async t=>{
 const rooms=['合成甲群','合成乙群'];
 const {db,a,b,q,quota,balance,worker,book,jobs}=await roomPairFixture(t,rooms);
 if(n===10){
  const limit=await quota(a,'unlimited-off',0);
  await quota(a,'increase',2*n,limit.revision);
 }
 // Independent transactions and physical sessions, including the member
 // booking rows and audit trigger, race for the same shop and quota.
 const burst=count=>Promise.all(Array.from({length:count},()=>db.transaction(book)));
 const bookings=await burst(n);
 if(n===10)await balance(2*n,2*n);
 const admitted=await jobs();
 assert.equal(admitted.length,2*n);
 assert.ok(admitted.every(j=>j.status==='queued'));
 assert.equal(await q(a,"select count(*)::int v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and event_kind='created'",[tenant]),n);
 const leases=await Promise.all([worker(a,'acquire'),worker(b,'acquire')]);
 assert.equal(leases.filter(Boolean).length,1);
 let lease=leases.find(Boolean);
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 let job=await worker(a,'claim',lease);
 const seen=new Set(),route=[];
 const stop=id=>q(b,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,lease,id]);
 const next=id=>q(b,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[tenant,lease,id]);
 for(let i=0;i<2*bookings.length;i++){
  assert.ok(job,'the next delivery must not disappear at a batch boundary');
  assert.ok(rooms.includes(job.destination)&&bookings.includes(job.bookingId));
  const key=job.bookingId+'/'+job.destination;
  assert.ok(!seen.has(key));seen.add(key);
  assert.equal(job.continueCurrentRoom===true,route.at(-1)===job.destination);
  route.push(job.destination);
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[tenant,lease,job.id,job.destination]),true);
  assert.equal(await worker(a,'record_task',lease,job.id,'mock-'+job.id),true);
  if(i===0){
   const {active}=await worker(b,'snapshot',lease);
   assert.deepEqual([active.id,active.destination,active.state,active.taskId],[job.id,job.destination,'running','mock-'+job.id]);
   assert.equal(await worker(b,'record_task',lease,job.id,'different'),false);
   assert.equal((await worker(a,'snapshot',lease)).active.taskId,active.taskId);
  }
  if(i===4&&n===30){
   bookings.push(...await burst(5));
   assert.equal((await jobs()).length,70);
  }
  assert.equal(await worker(b,'claim',lease),null);
  assert.equal(await worker(a,'release',lease),true);
  lease=await worker(b,'acquire');
  assert.ok(lease);
  const receipt=c=>q(c,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]);
  assert.equal(await receipt(a),true);
  assert.equal(await receipt(b),false,'a second receipt cannot count');
  if(i===4||i===19&&n===30)assert.equal(await stop(job.id),false);
  const finished=job.id;
  job=await next(finished);
  if(seen.size===2*bookings.length){
   assert.equal(job,null);
   assert.equal(await stop(finished),true);
  }
 }
 assert.equal(seen.size,bookings.length*2);
 assert.deepEqual(route,rooms.flatMap(room=>Array(bookings.length).fill(room)));
 const durable=await jobs();
 assert.equal(durable.length,seen.size);
 assert.ok(durable.every(j=>j.status==='sent'&&j.quota_state===(n===10?'charged':null)));
 if(n===10)await balance(0,0);
 assert.equal(await q(a,'select count(*)::int v from net.calls'),0);
});

test('PostgreSQL 17 AC-895-R5-06: no cross-shop continuation or reuse on aged FIFO, revoked grant and changed route',async t=>{
 const {db,a,b,q,worker,other,enqueue}=await sharedRelayFixture(t);
 await installForwarding(db);
 const first=await enqueue();
 const lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const job=await worker(a,'claim',lease);
 assert.equal(job.bookingId,first);
 assert.equal(await worker(a,'record_task',lease,job.id,'synthetic'),true);
 const older=await enqueue(other);
 await b.query("update platform_private.mobilerun_booking_relay_jobs set created_at=now()-interval '5 minutes' where booking_id=$1",[older]);
 await b.query("update platform_private.mobilerun_contact_grants set granted_at=now()-interval '6 minutes' where tenant_id=$1",[other]);
 const second=await enqueue();
 assert.equal(await q(a,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
 const warm=(s=tenant,l=lease,id=job.id)=>q(a,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[s,l,id]);
 assert.equal(await warm(other),null);
 assert.equal(await warm(tenant,crypto.randomUUID()),null);
 assert.equal(await warm(tenant,lease,crypto.randomUUID()),null);
 assert.equal(await warm(),null,'aged work in another shop wins');
 await b.query("update platform_private.mobilerun_booking_relay_jobs set status='cancelled' where booking_id=$1",[older]);
 for(const change of ['route','destination','moved','external','revoked']){
  await b.query('begin');
  try{
   if(change==='route')await b.query('update platform_private.mobilerun_booking_relay_jobs set route_epoch=gen_random_uuid() where id=$1',[job.id]);
   if(change==='destination')await b.query("update platform_private.mobilerun_booking_relay_jobs set chat_name='不同授權' where id=$1",[job.id]);
   if(change==='moved')await b.query("update platform_private.mobilerun_reply_runtime set cycle_started_at=clock_timestamp() where singleton");
   if(change==='external')await b.query('update platform_private.mobilerun_reply_runtime set cycle_managed=false where singleton');
   if(change==='revoked')await b.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[tenant]);
   const candidate=await q(b,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[tenant,lease,job.id]);
   if(change==='revoked')assert.equal(candidate,null);
   else {assert.equal(candidate.bookingId,second);assert.notEqual(candidate.continueCurrentRoom,true,change);}
  }finally{await b.query('rollback');}
 }
 assert.equal((await warm()).continueCurrentRoom,true);
 assert.equal(await q(a,"select has_function_privilege('authenticated','public.mobilerun_relay_claim_warm(uuid,uuid,uuid)','execute') v"),false);
});

test('PostgreSQL 17 AC-895-R5-12: a transferred lane can continue only after its own verified first delivery',async t=>{
 const {db,a,b,q,worker,other,enqueue}=await sharedRelayFixture(t);
 await installForwarding(db);
 const first=await enqueue(),second=await enqueue(other),third=await enqueue(other);
 const lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const finish=async(shop,token,job)=>{
  assert.equal(await q(a,'select public.mobilerun_relay_authorize_dispatch($1,$2,$3,$4,true) v',[shop,token,job.id,job.destination]),true);
  assert.equal(await q(a,"select public.mobilerun_relay_worker($1,'record_task',$2,$3,$4) v",[shop,token,job.id,'mock-'+job.id]),true);
  assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[shop,token,job.id]),true);
 };
 const one=await worker(a,'claim',lease);
 assert.equal(one.bookingId,first);
 await finish(tenant,lease,one);
 assert.equal(await worker(a,'release',lease),true);
 const {lease:next}=await q(b,'select public.mobilerun_relay_acquire_work($1) v',[other]);
 const warm=id=>q(a,'select public.mobilerun_relay_claim_warm($1,$2,$3) v',[other,next,id]);
 assert.equal(await warm(one.id),null,'different shop cannot inherit the old receipt');
 const two=await q(b,"select public.mobilerun_relay_worker($1,'claim',$2) v",[other,next]);
 assert.equal(two.bookingId,second);
 assert.notEqual(two.continueCurrentRoom,true);
 await finish(other,next,two);
 const three=await warm(two.id);
 assert.equal(three.bookingId,third);
 assert.equal(three.continueCurrentRoom,true);
 await finish(other,next,three);
 assert.equal(await q(b,'select count(*)::int v from net.calls'),0);
});

test('PostgreSQL 17 AC-895-R5-WAKE forwarding-only callback, expiry-safe lease rotation and independent event binding',async t=>{
 const {db,a,b,q,worker,book,cancel}=await roomPairFixture(t,['合成驗證']);
 // Exercise the forwarding-only TEST callback with the real dispatcher.
 // The retired desk/reader and their unrelated schema are not part of this fixture.
 const continuity=migrate('20270101013500_line895_relay_room_continuity.sql');
 await assert.rejects(db.exec(continuity),/LINE895_CLAIM_CONTRACT_CHANGED/);
 for(const role of ['anon','authenticated','service_role']){
   for(const sig of ['mobilerun_relay_worker(uuid,text,uuid,uuid,text)','mobilerun_relay_claim_warm(uuid,uuid,uuid)']){
     assert.equal(await q(a,"select has_function_privilege($1,$2,'execute') v",[role,'public.'+sig]),role==='service_role');
   }
 }
 const migration=migrate('20261231053844_line513_forwarding_only.sql');
 const callback=migration.slice(migration.indexOf('create or replace function public.mobilerun_relay_webhook_wake_task'),
   migration.indexOf('create or replace function public.platform_mobilerun_delivery_controls'));
 await db.exec(callback);
 const booking=await book();
 let lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 for(const kind of ['created','cancelled']){
   const job=await worker(a,'claim',lease);
   assert.deepEqual([job.bookingId,job.eventKind],[booking,kind]);
   const task='task-'+job.id;
   assert.equal(await worker(a,'record_task',lease,job.id,task),true);
   assert.equal((await worker(a,'snapshot',lease)).active.checkDue,false);
   assert.equal(await worker(a,'release',lease),true);
   const wake=()=>q(b,'select public.mobilerun_relay_webhook_wake_task($1) v',[task]);
   assert.equal(await wake(),true);assert.equal(await wake(),false);
   const newLease=(await q(b,'select public.mobilerun_relay_acquire_work($1) v',[tenant])).lease;
   assert.equal(await worker(a,'snapshot',lease),null);
   lease=newLease;
   const {active}=await worker(a,'snapshot',lease);
   assert.deepEqual([active.id,active.taskId,active.eventKind,active.checkDue],[job.id,task,kind,true]);
   assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
   assert.equal(await wake(),false);
   if(kind==='created')assert.equal(await cancel(b,booking),1);
   assert.equal(await q(a,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,lease,job.id]),kind==='cancelled');
 }
});

test('PostgreSQL 17 AC-895-R5-DEFER proven pre-POST cutoff preserves quota, only once under original lease',async t=>{
 const room='合成逾時群';
 const {a,b,q,worker,book,quota,balance,jobs}=await roomPairFixture(t,[room]);
 const finite=await quota(a,'unlimited-off',0);
 await quota(a,'increase',1,finite.revision);
 const id=await book();
 await balance(1,1);
 const lease=await worker(a,'acquire');
 assert.equal(await worker(a,'resume',lease),true);
 assert.equal(await worker(a,'reconcile_start',lease,null,'ready'),'owned');
 const j=await worker(a,'claim',lease);
 const defer=(key=lease,destination=room)=>worker(b,'defer_unposted',key,j.id,destination);
 assert.equal(await defer(crypto.randomUUID()),null);
 assert.equal(await defer(lease,'其他聊天室'),false);
 await b.query('begin');
 try{
   assert.equal(await worker(b,'release',lease),true);
   const replacement=await worker(b,'acquire');
   assert.ok(replacement);
   assert.equal(await defer(replacement),false,'new lease cannot attest an older claim');
 }finally{await b.query('rollback');}
 await b.query('begin');
 try{
   assert.equal(await worker(b,'record_task',lease,j.id,'bound-task'),true);
   assert.equal(await defer(),false,'already bound before any deferral');
 }finally{await b.query('rollback');}
 assert.equal(await defer(),true);
 assert.equal(await defer(),false);
 assert.equal((await jobs())[0].status,'queued');
 await balance(1,1);
 assert.equal(await worker(a,'reserve_stop',lease),false);
 assert.equal(await worker(a,'release',lease),true);
 const next=await worker(b,'acquire');
 const retried=await worker(a,'claim',next);
 assert.deepEqual([retried.id,retried.bookingId],[j.id,id]);
 assert.equal(await defer(next),false);
 assert.equal(await worker(a,'record_task',next,j.id,'synthetic-post'),true);
 assert.equal(await defer(next),false);
 assert.equal(await q(b,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,next,j.id]),true);
 assert.equal(await defer(next),false);
 await balance(0,0);
 assert.equal(await q(b,'select public.mobilerun_relay_stop_after_receipt($1,$2,$3) v',[tenant,next,j.id]),true);
});
