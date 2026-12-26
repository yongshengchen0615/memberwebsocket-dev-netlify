// Synthetic PostgreSQL 17 only. No phone, scheduler, public endpoint or confirmation.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:uuid,createHash}=require('node:crypto');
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
 routeEpoch:s.epoch,destinationId:s.destination,bookingVersion:s.version,providerTaskId:s.task,replyReference:s.reference,
 roomId:s.roomId,nativeReplyId:s.nativeReplyId,nativeMessageId:s.nativeMessageId});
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
 return async(booking=uuid(),submitted=false)=>{
  const facts={bookingDate:'2099-03-01',startTime:'09:30'};
  const version=await one(c,`insert into ${name}.bookings(id,updated_at,status,contact_source) values($1,clock_timestamp(),'pending','member') returning updated_at::text v`,[booking]);
  assert.equal(await one(c,`select platform_private.mobilerun_relay_enqueue_snapshot($1,$2,$3,'created',$4,false) v`,
   [tenant,booking,version,{text:'同一則合成預約',...facts}]),true);
  const scopes=[];
  for(let i=0;i<rooms.length;i++){
   const job=await worker(c,tenant,'claim',lease);
   assert.equal(job.bookingId,booking);
   assert.ok(rooms.includes(job.destination));
   const task='task-'+uuid();
   const binding=(await c.query(`select j.destination_id destination,j.route_epoch epoch,e.reply_reference reference
     from platform_private.mobilerun_booking_relay_jobs j join platform_private.mobilerun_dispatch_events e
      using(tenant_id,booking_id,event_kind) where j.id=$1`,[job.id])).rows[0];
   if(submitted){
    const displayCode=binding.reference.replaceAll('-','').slice(0,10);
    const body='預約識別碼：'+displayCode+'\n\n預約日期：'+facts.bookingDate+'\n預約時間：'+facts.startTime+'\n同一則合成預約';
    const input={...facts,bookingId:booking,eventKind:'created',destination:job.destination,replyReference:binding.reference,
      displayCode,messageSha256:createHash('sha256').update(body).digest('hex')};
    assert.equal(await one(c,'select public.mobilerun_relay_record_submission($1,$2,$3,$4,$5) v',
      [tenant,lease,job.id,task,input]),true);
    assert.equal(await one(c,'select submission_sha256 v from platform_private.mobilerun_booking_relay_jobs where id=$1',[job.id]),input.messageSha256);
   }else assert.equal(await worker(c,tenant,'record_task',lease,job.id,task),true);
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
  '19001000_mobilerun_shared_device','19002000_mobilerun_multishop_payload','24090100_mobilerun_booking_reply_reference',
  '26170000_mobilerun_submission_fingerprint']){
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

 await t.test('AC952-PROGRESS-02 different native replies keep independent frame pairs without replaying or overwriting',async sub=>{
  await worker(b,other,'release',otherShop.lease);
  await b.query("update platform_private.mobilerun_booking_relay_lanes set phase='off' where tenant_id=$1",[other]);
  const fresh=uuid(),dispatch=await activate(a,fresh,[rooms[0]]);
  const [job]=await dispatch(booking,true),[notSubmitted]=await dispatch();
  const ids={roomId:'private-room-x',nativeMessageId:'private-original-x',nativeReplyId:'private-reply-1'};
  const original={...job,...ids},repeat={...original,operation:uuid()};
  const another={...repeat,nativeReplyId:'private-reply-2',operation:uuid()};
  const results=await Promise.all([claim(a,original),claim(c,repeat)]);
  assert.equal(results.filter(Boolean).length,1);
  const firstReply=results[0]?original:repeat;
  const firstFrames=[uuid(),uuid()],secondFrames=[uuid(),uuid()];
  assert.equal(await finish(a,firstReply,'captured',...firstFrames),'captured');
  assert.equal(await lookup(c,another),null,'a second event must not inherit the first evidence');
  assert.equal(await claim(c,another),true);
  assert.equal(await finish(c,{...another,nativeReplyId:ids.nativeReplyId},'captured',...secondFrames),null);
  assert.equal(await finish(c,another,'captured',...secondFrames),'captured');
  for(const [event,frames] of [[firstReply,firstFrames],[another,secondFrames]]){
   const expected={...state(event,'captured'),replyFrameId:frames[0],originalFrameId:frames[1]};
   assert.deepEqual(await lookup(b,{...event,operation:uuid()}),expected);
   assert.equal(await claim(b,{...event,operation:uuid()}),false);
   assert.equal(await finish(b,event,'pending'),null);
   assert.deepEqual(await lookup(c,event),expected);
  }
  assert.equal(await claim(a,{...job,operation:uuid()}),false,'legacy key cannot bypass a recorded event');
  assert.equal(await claim(a,{...notSubmitted,...ids,nativeReplyId:'private-new',nativeMessageId:'private-other'}),false);
  for(const changed of [{nativeReplyId:'third',nativeMessageId:'forged'},{roomId:'different'},{nativeReplyId:''},
    {nativeMessageId:undefined},{nativeReplyId:ids.nativeMessageId},{nativeReplyId:'x'.repeat(161)}]){
   const forged={...original,...changed,operation:uuid()};
   assert.equal(await claim(c,forged),false);
   assert.ok(!(await lookup(c,forged))?.replyFrameId);
  }
  const rows=await a.query('select * from platform_private.mobilerun_reply_progress where tenant_id=$1',[fresh]);
  assert.equal(rows.rowCount,2);
  assert.doesNotMatch(JSON.stringify(rows.rows),/private-reply-|private-original-|private-room-|合成/);
  assert.equal(await one(a,`select status v from ${schema(fresh)}.bookings where id=$1`,[booking]),'pending');
  await worker(a,fresh,'release',job.lease);
  await a.query("update platform_private.mobilerun_booking_relay_lanes set phase='off' where tenant_id=$1",[fresh]);
  const stranger=await activate(b,uuid(),[rooms[0]]);
  const [foreign]=await stranger(booking,true);
  assert.equal(await claim(b,{...foreign,...ids,nativeMessageId:'another-original'}),false,'shared room reply cannot transfer tenants');
  assert.equal(await claim(b,{...foreign,...ids,nativeReplyId:'another-reply'}),false,'same native original cannot serve another job');
  assert.equal(await claim(b,{...foreign,...ids,nativeReplyId:'another-reply',nativeMessageId:'another-original'}),true);
  assert.equal(await one(c,'select count(*)::int v from platform_private.mobilerun_reply_progress where tenant_id=$1',[fresh]),2);
   await sub.test('AC952-PROGRESS-03 PG17 leased worker: snapshot error releases owner, stale cleanup cannot release successor',async()=>{
   const {roomLeaseServices,runReplyWork}=await import('../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/reply-work.mjs');
   const tenant=foreign.tenant,deviceId='synthetic-device';
   assert.equal(await worker(b,tenant,'release',foreign.lease),true);
   const item={...scope(foreign),operationId:uuid(),deviceId,roomId:'room-1',chat:rooms[0],authorizationVersion:'v1',
    bookingVersion:new Date(foreign.version).toISOString(),displayCode:foreign.reference,messageSha256:'a'.repeat(64),
    bookingDate:'2099-03-01',startTime:'09:30'};
   const live=()=>one(c,'select lease_id v from platform_private.mobilerun_booking_relay_lanes where tenant_id=$1',[tenant]);
   for(const mode of ['snapshot-error','replaced','reentry']){
    const releases=[],reads=[];
    let current,successor;
    const queue={
     acquire:async()=>current=await worker(a,tenant,'acquire'),
     snapshot:async id=>{
      const snapshot=await worker(a,tenant,'snapshot',id);
      if(mode==='snapshot-error')throw Error('synthetic response lost');
      if(mode==='replaced'){
       await a.query("update platform_private.mobilerun_booking_relay_lanes set lease_until=clock_timestamp()-interval '1 second' where tenant_id=$1",[tenant]);
       successor=await worker(b,tenant,'acquire');
       return null;
      }
      return snapshot;
     },
     release:async id=>{releases.push(id);return worker(a,tenant,'release',id)},
    };
    const denied=async()=>false;
    const result=await runReplyWork([item],{...roomLeaseServices(tenant,queue),
     authorizeNavigation:denied,authorize:denied,claim:denied,stagePrivate:denied,
     progress:{claim:denied,finish:denied,lookup:async()=>{reads.push(current);return null}}},
     {id:deviceId,now:()=>performance.now()});
    assert.ok(current);assert.deepEqual(releases,[current]);
    assert.equal(result.nextIndex,0);
    assert.deepEqual(reads,mode==='reentry'?[current]:[]);
    if(mode==='replaced'){
     assert.ok(successor&&successor!==current);
     assert.equal(result.reason,'release');assert.equal(await live(),successor);
     assert.equal(await worker(b,tenant,'release',successor),true);
    }else{
     assert.equal(result.reason,mode==='reentry'?'authority_or_position':'lease');
     assert.equal(await live(),null);
    }
   }
  });
  await sub.test('AC952-LATE-01 PG17 unlinked history cannot admit a late reply or expose the earlier frames',async()=>{
   await b.query("update platform_private.mobilerun_booking_relay_lanes set phase='off' where tenant_id=$1",[foreign.tenant]);
   const tenant=uuid(),send=await activate(a,tenant,[rooms[0]]),shop=schema(tenant);
   // The ordinary progress path has no transaction-bound link to a
   // confirmation. Even a matching timestamp must not stand in for one.
   const cases=[
    ["confirmed, unchanged timestamp","status='confirmed'"],
    ["confirmed, new version","status='confirmed',updated_at=updated_at+interval '1 microsecond'"],
    ["cancelled","status='cancelled'"],
    ["cancellation pending","cancellation_requested_at=clock_timestamp()"],
    ["edited","updated_at=updated_at+interval '1 microsecond'"],
    ["grant revoked",null],
   ];
   const events=[];
   for(const [label,change] of cases){
    const [job]=await send(uuid(),true);
    const first={...job,roomId:'late-room',nativeMessageId:uuid(),nativeReplyId:uuid()};
    const frames=[uuid(),uuid()];
    assert.equal(await claim(a,first),true,label);
    assert.equal(await finish(a,first,'captured',...frames),'captured',label);
    assert.deepEqual(await lookup(c,first),{...state(first,'captured'),replyFrameId:frames[0],originalFrameId:frames[1]});
    events.push({first,label,change});
   }
   const previous=events[0].first.lease;
   assert.equal(await worker(a,tenant,'release',previous),true);
   const lease=await worker(b,tenant,'acquire');
   assert.ok(lease&&lease!==previous);
   for(const {first,label,change} of events){
    const late={...first,lease,operation:uuid(),nativeReplyId:uuid()};
    const snapshot=async()=> (await c.query(`select p.xmin::text as checkpoint, to_jsonb(p) as evidence,
      j.xmin::text as delivery, b.xmin::text as booking
     from platform_private.mobilerun_reply_progress p
     join platform_private.mobilerun_booking_relay_jobs j on j.id=p.job_id
     join ${shop}.bookings b on b.id=p.booking_id
     where p.tenant_id=$1 and p.booking_id=$2`,[tenant,first.booking])).rows;
    // An expired owner cannot take the second event even before the edit.
    assert.equal(await claim(a,{...late,lease:previous}),false,label);
    if(change)await a.query(`update ${shop}.bookings set ${change} where id=$1`,[first.booking]);
    else assert.equal((await a.query('delete from platform_private.mobilerun_contact_grants where tenant_id=$1',[tenant])).rowCount,1);
    const before=await snapshot();
    assert.equal(before.length,1,label);
    assert.equal(before[0].evidence.status,'captured',label);
    assert.equal(await lookup(c,late),null,label);
    assert.equal(await claim(b,late),false,label);
    assert.equal(await finish(b,late,'captured',uuid(),uuid()),null,label);
    assert.equal(await finish(b,{...late,operation:first.operation},'captured',uuid(),uuid()),null,label);
    assert.deepEqual(await lookup(c,{...first,lease}),state(first,'review'),label);
    assert.equal(await lookup(c,late),null,label);
    assert.deepEqual(await snapshot(),before,label);
   }
   assert.equal(await worker(b,tenant,'release',lease),true);
  });
 });
});
