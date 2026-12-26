// Synthetic PostgreSQL 17 only. No phone, scheduler, public endpoint or confirmation.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const disposable=require('../MemberWebsocket-dev/tests/integration/postgres/database.cjs');
const migration=suffix=>readFileSync(resolve(__dirname,'../MemberWebsocket-dev/supabase/migrations/202612'+suffix+'.sql'),'utf8');
const one=async(c,sql,args=[])=>(await c.query(sql,args)).rows[0]?.v;
const schema=t=>'business_'+t.replaceAll('-','');
const worker=(c,t,action,lease=null,job=null,value=null)=>
 one(c,'select public.mobilerun_relay_worker($1,$2,$3,$4,$5) v',[t,action,lease,job,value]);
const progress=async c=>{
 const {postgresReplyProgress}=await import('../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/reply-progress.mjs');
 return postgresReplyProgress(c.query.bind(c));
};
const scope=s=>({tenantId:s.tenant,bookingId:s.booking,jobId:s.job,leaseId:s.lease,operationId:s.operation,
 routeEpoch:s.epoch,destinationId:s.destination,bookingVersion:s.version,providerTaskId:s.task,replyReference:s.reference});
const claim=async(c,s)=>(await progress(c)).claim(scope(s));
const finish=async(c,s,status,reply=null,original=null)=>(await progress(c)).finish(scope(s),status,
 {replyFrameId:reply,originalFrameId:original});
const lookup=async(c,s)=>(await progress(c)).lookup(scope(s));
const state=(s,status)=>({status,operationId:s.operation,jobId:s.job});

// Two native tenants deliberately share a room title, booking UUID and text.
// Run the original event snapshot, worker and sent outcome for each delivery.
async function activate(c,tenant,rooms){
 const name=schema(tenant);
 await c.query(`create schema ${name};create table ${name}.bookings(
   id uuid primary key,updated_at timestamptz not null,status text,contact_source text,
   member_id uuid default gen_random_uuid(),receipt_submission_id uuid,request_id text default 'BOOK-synthetic',
   start_at timestamp default timezone('Asia/Taipei',clock_timestamp())+interval '2 days',
   cancellation_requested_at timestamptz,cancellation_reviewed_at timestamptz)`);
 await c.query("insert into platform_private.tenants values($1,$2,'synthetic','active','合成店',null)",[tenant,name]);
 await c.query("insert into platform_private.mobilerun_booking_relay_lanes(tenant_id,enabled,phase) values($1,true,'owned')",[tenant]);
 await c.query("select platform_private.mobilerun_save_route_mode($1,null,'dedicated')",[tenant]);
 await c.query('select platform_private.mobilerun_save_destination_list($1,null,$2)',[tenant,rooms]);
 await c.query(`insert into platform_private.mobilerun_contact_grants(tenant_id,destination_id,route_epoch,expires_at)
   select $1,destination_id,route_epoch,'infinity' from platform_private.mobilerun_destination_targets($1)`,[tenant]);
 const lease=await worker(c,tenant,'acquire');
 assert.ok(lease);
 return async(booking=uuid())=>{
  const version=await one(c,`insert into ${name}.bookings(id,updated_at,status,contact_source) values($1,clock_timestamp(),'pending','member') returning updated_at::text v`,[booking]);
  assert.equal(await one(c,`select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v`,
   [tenant,booking,version,{text:'同一則合成預約'}]),true);
  const scopes=[];
  for(let i=0;i<rooms.length;i++){
   const job=await worker(c,tenant,'claim',lease);
   assert.equal(job.bookingId,booking);
   assert.ok(rooms.includes(job.destination));
   const task='task-'+uuid();
   assert.equal(await worker(c,tenant,'record_task',lease,job.id,task),true);
   const binding=(await c.query(`select j.destination_id destination,j.route_epoch epoch,e.reply_reference reference
     from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_dispatch_events e
      using(tenant_id,booking_id,event_kind) where j.id=$1`,[job.id])).rows[0];
   const s={tenant,booking,lease,job:job.id,task,version,operation:uuid(),...binding};
   assert.ok(s.reference);
   assert.equal(await claim(c,s),false,'running is not a sent job');
   assert.equal(await one(c,"select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[tenant,lease,job.id]),true);
   scopes.push(s);
  }
  return scopes;
 };
}

test('AC952-PROGRESS-01 PG17 private one-time operation per tenant booking survives reconnects',async t=>{
 const progress=migration('26173500_mobilerun_reply_progress');
 const {db}=await disposable();t.after(()=>db.close());
 const a=await db.connect(),b=await db.connect();
 assert.equal(await one(a,"select current_setting('server_version_num')::int/10000 v"),17);
 assert.notEqual(await one(a,'select pg_backend_pid() v'),await one(b,'select pg_backend_pid() v'));
 await db.exec(`create schema platform_private;create table platform_private.tenants(
   id uuid primary key,runtime_schema text,slug text,status text,name text,expires_at timestamptz)`);
 for(const file of ['17201700_mobilerun_booking_relay_queue','18001500_mobilerun_cancel_request_snapshot',
  '18030128_mobilerun_destination_routes','18085800_mobilerun_contact_authorization','19000500_mobilerun_multishop_event_scope',
  '19001000_mobilerun_shared_device','19002000_mobilerun_multishop_payload','24090100_mobilerun_booking_reply_reference']){
  await db.exec(migration(file));
 }
 await assert.rejects(lookup(a,{tenant:uuid(),booking:uuid()}),{code:'42883'},'prior schema has no checkpoint lookup');
 await db.exec(progress);
 for(const role of ['anon','authenticated','service_role']){
  assert.equal(await one(a,"select has_table_privilege($1,'platform_private.mobilerun_reply_progress','SELECT,INSERT,UPDATE,DELETE') v",[role]),false);
  assert.equal(await one(a,`select count(*)::int v from pg_proc p where p.pronamespace='platform_private'::regnamespace
    and p.proname like 'mobilerun_reply_progress%' and has_function_privilege($1,p.oid,'EXECUTE')`,[role]),0);
 }
 assert.equal(await one(a,"select relrowsecurity v from pg_class where oid='platform_private.mobilerun_reply_progress'::regclass"),true);
 const tenant=uuid(),other=uuid(),booking=uuid(),rooms=['合成共用名稱','合成房二'];
 const send=await activate(a,tenant,rooms);
 const deliveries=await send(booking),first=deliveries[0];
 assert.equal(await lookup(a,first),null);
 for(const bad of [{tenant:other},{booking:uuid()},{job:uuid()},{lease:uuid()},{epoch:uuid()},{destination:deliveries[1].destination},
  {version:'2001-01-01T00:00:00Z'},{task:'not-the-task'},{reference:uuid()}]){
  assert.equal(await claim(a,{...first,...bad}),false);
 }
 // A pending database row alone is insufficient. Keep the timestamp unchanged
 // while exercising each independent decision gate.
 for(const condition of ["cancellation_requested_at=clock_timestamp()","member_id=null",
    "receipt_submission_id=gen_random_uuid()","request_id='OTHER-id'","start_at=timezone('Asia/Taipei',clock_timestamp())"]){
  await a.query('begin');
  try{
   await a.query(`update ${schema(tenant)}.bookings set ${condition} where id=$1`,[booking]);
   assert.equal(await claim(a,first),false,condition);
  }finally{await a.query('rollback');}
 }
 await a.query(`update ${schema(tenant)}.bookings set cancellation_requested_at=now(),cancellation_reviewed_at=now() where id=$1`,[booking]);
 await b.query("set lock_timeout='500ms'");
 const held=async(sql,values,check)=>{
  await a.query('begin');
  try{await a.query(sql,values);await check();}finally{await a.query('rollback');}
 };
 const mutex='select pg_advisory_xact_lock(1936588913,1)';
 await held(mutex,[],async()=>assert.equal(await claim(b,first),false));
 await held(`select 1 from ${schema(tenant)}.bookings where id=$1 for update`,[booking],async()=>assert.equal(await claim(b,first),false));
 const wins=await Promise.all([claim(a,first),claim(b,deliveries[1])]);
 assert.equal(wins.filter(Boolean).length,1);
 const won=deliveries[wins.indexOf(true)],lost=deliveries[wins.indexOf(false)];
 assert.equal(await claim(b,won),false,'even the same UUID is not a replay permit');
 assert.deepEqual(await lookup(b,lost),state(won,'claimed'));
 const reply=uuid(),original=uuid();
 assert.equal(await finish(b,lost,'captured',reply,original),null);
 const unavailable=async()=>assert.equal(await finish(b,won,'captured',reply,original),null);
 await held(mutex,[],unavailable);
 await held('select 1 from platform_private.mobilerun_reply_progress where operation_id=$1 for update',[won.operation],unavailable);
 assert.deepEqual(await lookup(b,lost),state(won,'claimed'));
 assert.equal(await finish(a,won,'captured',reply,original),'captured');
 assert.equal(await finish(b,won,'pending'),null);
 const saved={...state(won,'captured'),replyFrameId:reply,originalFrameId:original};
 const c=await db.connect();
 await c.query('begin read only');
 for(let i=0;i<3;i++)assert.deepEqual(await lookup(c,lost),saved);
 await c.query('commit');
 const [sameText]=await send();
 assert.equal(await claim(c,{...sameText,operation:won.operation}),false,'operation cannot move between bookings');
 assert.equal(await claim(c,sameText),true);
 assert.equal(await finish(a,sameText,'pending'),'pending');
 assert.equal(await claim(c,{...sameText,operation:uuid()}),false);
 const [duplicate]=await send(),[reused]=await send(),[changed]=await send();
 for(const s of [duplicate,reused,changed])assert.equal(await claim(c,s),true);
 const frame=uuid();
 assert.equal(await finish(c,duplicate,'captured',frame,frame),'review');
 assert.equal(await finish(c,reused,'captured',uuid(),reply),'review');
 await c.query(`update ${schema(tenant)}.bookings set updated_at=updated_at+interval '1 microsecond' where id=$1`,[changed.booking]);
 assert.equal(await finish(c,changed,'captured',uuid(),uuid()),'review','stale booking version');
 const [cancelled]=await send();
 await a.query("insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind) values($1,$2,'cancelled')",[tenant,cancelled.booking]);
 assert.equal(await claim(a,cancelled),false);
 const [interrupted]=await send();
 assert.equal(await claim(c,interrupted),true);
 await a.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[tenant]);
 assert.deepEqual(await lookup(c,interrupted),state(interrupted,'review'));
 const next=await worker(a,tenant,'acquire');
 assert.ok(next&&next!==interrupted.lease);
 assert.equal(await claim(b,{...interrupted,lease:next,operation:uuid()}),false);
 assert.equal(await finish(c,{...interrupted,lease:next},'captured',uuid(),uuid()),null);
 assert.equal(await finish(c,interrupted,'captured',uuid(),uuid()),'review');
 assert.deepEqual(await lookup(c,won),saved,'completed evidence survives handoff');
 assert.equal(await worker(a,tenant,'release',next),true);
 await a.query("update platform_private.mobilerun_booking_relay_lanes set phase='off' where tenant_id=$1",[tenant]);
 const second=await activate(b,other,[rooms[0]]);
 const [otherShop]=await second(booking);
 assert.equal(await claim(b,otherShop),true,'identical text and booking UUID in another merchant');
 const [revoked]=await second(),[future]=await second();
 assert.equal(await claim(b,revoked),true);
 assert.equal(await finish(b,otherShop,'captured',uuid(),uuid()),'captured');
 await b.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[other]);
 assert.equal(await claim(c,future),false);
 assert.equal(await finish(c,revoked,'captured',uuid(),uuid()),'review');
 assert.deepEqual(await lookup(c,otherShop),state(otherShop,'review'),'no frame disclosure after revocation');
 assert.equal(await one(c,`select count(*)::int v from ${schema(other)}.bookings where status<>'pending'`),0);
 const stored=await c.query('select * from platform_private.mobilerun_reply_progress');
 assert.equal(stored.rowCount,8);
 assert.doesNotMatch(JSON.stringify(stored.rows),/同一則合成預約|合成共用名稱|合成房二/);
});
