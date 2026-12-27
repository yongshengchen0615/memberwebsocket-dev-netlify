// AC-952-SCHEDULE. Two synthetic shops, real local booking/relay transactions.
// Move only the private deadlines to model early opportunities and missed ticks.
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const setup=require('./recognition-setup.cjs');
const jobs='platform_private.mobilerun_booking_relay_jobs';
const lanes='platform_private.mobilerun_booking_relay_lanes';
const settings='platform_private.mobilerun_recognition_settings';
const runtime='platform_private.mobilerun_reply_runtime';
const origins='platform_private.mobilerun_recognition_origins';

async function confirmation({db,one},scope,receipt){
 await db.query(`update ${origins} set last_check=clock_timestamp()-interval '5 ms'
  where job_id=$1 and operation=$2`,[scope.jobId,scope.operationId]);
 const [firstAt,jumpAt,secondAt]=await one(`select jsonb_build_array(clock_timestamp()-interval '2 ms',
  clock_timestamp()-interval '1 ms',clock_timestamp()) v`);
 const replyId=crypto.randomUUID();
 const frame=(role,value)=>{
  const pixels=Buffer.alloc(100*50*3,value);
  return {
   [role+'Image']:{width:100,height:50,rgb:pixels.toString('base64')},
   [role+'Proof']:{role,frameId:crypto.randomUUID(),operationId:scope.operationId,replyReference:scope.replyReference,
    replyId,sha256:createHash('sha256').update(pixels).digest('hex')}
  };
 };
 return {...scope,...receipt,firstAt,jumpAt,secondAt,replyId,result:'confirmed',...frame('quote',8),...frame('original',9)};
}

async function secondShop({approve,owner,one,db,root}){
 const {id,runtime_schema:s}=await approve(owner,'other-recognition-schedule');
 const line='U'+'7'.repeat(32);
 const member=await one(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
  values($1,'QA-OTHER','ABCD123457','active','active',true) returning id v`,[line]);
 await db.query(`update ${s}.members set is_test_account=false where id=$1`,[member]);
 await db.exec(`update ${s}.booking_settings set require_primary_technician=false,primary_technician_id=null,work_start_time='08:00',work_end_time='22:00';
  insert into ${s}.booking_service_types(name) values('QA');
  alter table ${s}.booking_participants add column if not exists gender text;
  alter table ${s}.booking_services add column if not exists female_requires_female_technician boolean`);
 const service=await one(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
    values('QA service',30,100,'QA',$1) returning id v`,[owner]);
 const route=await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,id,['合成二店']]);
 assert.equal(route.activation.enabled,true);
 assert.equal((await one("select public.platform_mobilerun_recognition($1,$2,'save',true,90,null) v",[root,id])).enabled,true);
 const booking=await one(`select (${s}.create_group_booking_request_v2($1,$2,current_date+3,'10:00',$3,'')).id v`,
  ['BOOK-'+crypto.randomUUID(),member,[{technicianId:null,items:[{serviceId:service,quantity:1}]}]]);
 await db.query(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}'::jsonb)`,[line,booking]);
 return id;
}

module.exports=async function schedule(){
 const h=await setup();
 const {db,one,s,booking,memberLine,m}=h;
 try{
  await db.exec(readFileSync(resolve(__dirname,'../../../supabase/migrations/20261227145100_mobilerun_recognition_worker.sql'),'utf8'));
  const a=h.t.id,b=await secondShop(h);
  const receipts=new Map();
  let lease=crypto.randomUUID();
  const worker=(id,action,job=null,data=null)=>one('select public.mobilerun_recognition_worker($1,$2,$3,$4,$5) v',[id,lease,action,job,data]);
  const next=warm=>one('select (platform_private.mobilerun_recognition_next($1)).tenant_id v',[warm]);
  const anchor=id=>one(`select next_check_at::text v from ${settings} where tenant_id=$1`,[id]);
  const reserve=async(id,phase='off')=>{
   await db.exec(`update ${lanes} set phase='off',lease_id=null,lease_until=null`);
   await db.query(`update ${lanes} set phase=$3,lease_id=$2,lease_until=clock_timestamp()+interval '45 seconds' where tenant_id=$1`,[id,lease,phase]);
  };
  const rollback=async fn=>{
   await db.exec('begin');
   try{await fn();}finally{await db.exec('rollback');}
  };
  const otherLine='U'+'9'.repeat(32);
  const rebind=line=>db.query(`update ${s}.members set line_user_id=$2 where id=$1`,[m,line]);
  const originalAudit=`target_type='booking' and target_id=$1 and actor_role='member' and action='BOOKING_REQUESTED'`;
  const unchanged=()=>one(`select b.updated_at=j.booking_version and b.status='pending'
   and not exists(select 1 from ${s}.notice_outbox where booking_id=b.id and channel='member' and event_key like '%:confirmed:%') v
   from ${s}.bookings b join ${jobs} j on j.booking_id=b.id where b.id=$1`,[booking]);
  await db.exec(`update ${runtime} set recognition_until=clock_timestamp()+interval '4 hours'`);
  for(const id of [a,b]){
   await reserve(id,'starting');
   await db.query(`update ${lanes} set phase='owned' where tenant_id=$1`,[id]);
   const job=await one(`update ${jobs} set status='submitting',provider_task_id=null,updated_at=clock_timestamp()
    where tenant_id=$1 and event_kind='created' returning id v`,[id]);
   const replyReference=await one("select reply_reference v from platform_private.mobilerun_dispatch_events where tenant_id=$1 and event_kind='created'",[id]);
   const sentAt=await one('select clock_timestamp()::text v');
   const taskId=crypto.randomUUID(),messageSha256='a'.repeat(64);
   // Neither a missing original request nor a later matching audit can
   // substitute for the actual requesting member. Preserve ordinary relay.
   if(id===a)for(const change of [
    ()=>rebind(otherLine),
    ()=>db.query(`delete from ${s}.booking_audit_events where ${originalAudit}`,[booking]),
    async()=>{
     await db.query(`update ${s}.booking_audit_events set actor_line_user_id=$2 where ${originalAudit}`,[booking,otherLine]);
     await db.query(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
      values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}')`,[memberLine,booking]);
    }
   ])await rollback(async()=>{
    await change();
    assert.equal(await unchanged(),true);
    assert.equal(await worker(id,'record',job,{replyReference,taskId,messageSha256}),true);
    assert.equal(await one(`select count(*)::int v from ${origins} where job_id=$1`,[job]),0,'no trusted recipient');
   });
   assert.equal(await worker(id,'record',job,{replyReference,taskId,messageSha256}),true);
   if(id===a){
    const source=await one(`select to_jsonb(x) v from ${origins} x where job_id=$1`,[job]);
    assert.match(source.recipient_key,/^\\x[0-9a-f]{64}$/);
    for(const raw of [m,memberLine])assert.ok(!JSON.stringify(source).includes(raw));
   }
   assert.equal(await one("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[id,lease,job]),true);
   const scope=await worker(id,'origin',job);
   assert.equal(scope.replyReference,replyReference);
   receipts.set(id,{receiptId:crypto.randomUUID(),nativeId:crypto.randomUUID(),roomId:crypto.randomUUID(),accountId:'account'});
   assert.equal(await worker(id,'seal',job,{...scope,sentAt,messageSha256,direction:'outgoing',...receipts.get(id)}),true);
  }
  assert.equal(await next(false),null,'both first checks are still ahead');
  await rollback(async()=>{
   await reserve(a,'owned');
   await db.query(`update ${settings} set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1`,[a]);
   const scope=await worker(a,'claim');
   assert.equal(scope.tenantId,a);
   assert.ok(!('recipientKey' in scope));
   const data=await confirmation(h,scope,receipts.get(a));
   const finish=()=>worker(a,'finish',scope.jobId,data);
   // First prove this exact observation would confirm and enqueue once.
   await db.exec('savepoint eligible');
   assert.equal(await finish(),true);
   assert.equal(await one(`select count(*)::int v from ${s}.notice_outbox
    where booking_id=$1 and channel='member' and recipient=$2 and event_key like '%:confirmed:%'`,[booking,memberLine]),1);
   await db.exec('rollback to savepoint eligible');
   for(const line of [otherLine,memberLine]){
    await rebind(line);
    assert.equal(await unchanged(),true,'rebinding alone does not invalidate the booking version');
    assert.equal(await finish(),null,'rebind invalidates the operation even after restoring LINE');
    assert.equal(await unchanged(),true);
   }
  });
  // One early warm pass in A, a very late check in B. B advances on
  // its own original 90-minute grid. No immediate catch-up pass.
  assert.equal(await one(`select bool_and(next_check_at=updated_at+make_interval(mins=>interval_minutes)) v from ${settings}`),true);
  const first=await anchor(a);
  const future=await one(`update ${settings} set next_check_at=clock_timestamp()-interval '95 minutes'
    where tenant_id=$1 returning (next_check_at+interval '180 minutes')::text v`,[b]);
  const read=async id=>{
   const scope=await worker(id,'claim');
   assert.equal(scope.tenantId,id);
   assert.equal(await worker(id,'finish',scope.jobId,{...scope,result:'failed'}),true);
  };
  assert.equal(await next(true),b);
  await rollback(async()=>{
   const lost=await worker(b,'claim');
   assert.equal(lost.tenantId,b);
   assert.equal(await anchor(b),future);
   assert.equal(await worker(b,'claim'),null);
   assert.equal(await worker(b,'stop'),false);
   assert.equal(await next(false),null);
   await db.query(`update ${origins} set deadline=clock_timestamp()-interval '1 second' where job_id=$1`,[lost.jobId]);
   assert.equal(await worker(b,'finish',lost.jobId,{...lost,result:'failed'}),null);
   assert.equal(await worker(b,'claim'),null,'no retry on the same boot after a lost operation');
   assert.equal(await next(false),null,'no catch-up cold start');
   assert.equal(await anchor(b),future,'lost check leaves the next original boundary in place');
   await db.query(`update ${settings} set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1`,[b]);
   assert.equal(await next(false),b,'next boundary remains eligible');
  });
  await read(b);
  assert.equal(await anchor(b),future);
  assert.equal(await next(true),a);
  assert.equal(await worker(b,'stop'),false,'A must still get its warm check');
  const cycle=await one(`select phone_cycle v from ${runtime}`);
  await one("select public.mobilerun_relay_worker($1,'release',$2) v",[b,lease]);
  assert.equal(await one('select public.mobilerun_relay_next_tenant() v'),a);
  lease=(await one('select public.mobilerun_relay_acquire_work($1) v',[a])).lease;
  assert.ok(lease);
  assert.equal(await one(`select phone_cycle v from ${runtime}`),cycle,'handoff preserves the managed boot');
  await read(a);
  assert.equal(await anchor(a),first,'early check did not move the fixed time');
  await db.query(`update ${settings} set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1`,[a]);
  assert.equal(await next(true),null,'one read per original on this boot, even at a new boundary');
  assert.equal(await worker(a,'stop'),true);
  await one("select public.mobilerun_relay_worker($1,'reconcile',$2,null,'stopped_observed') v",[a,lease]);
  assert.equal(await next(false),a);
  await reserve(a);
  await rollback(async()=>{
   // Put all non-booking deadlines beyond the synthetic appointment.
   // The actual booking starts in three days, independently of grants.
   await db.exec(`update ${runtime} set recognition_until=clock_timestamp()+interval '5 days';
    update ${origins} set expires_at=clock_timestamp()+interval '5 days';
    update platform_private.tenants set expires_at=clock_timestamp()+interval '5 days';
    update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()+interval '5 days'`);
   const valid=days=>one(`select platform_private.mobilerun_recognition_valid(x,make_interval(days=>$2),true) v
    from ${origins} x where tenant_id=$1`,[a,days]);
   assert.equal(await valid(1),true);
   assert.equal(await valid(4),false);
  });
  // Shrink the window between advisory selection and the atomic start.
  for(const query of [
   `update ${runtime} set recognition_until=clock_timestamp()+interval '30 seconds'`,
   `update ${origins} set expires_at=clock_timestamp()+interval '30 seconds'`,
   "update platform_private.tenants set expires_at=clock_timestamp()+interval '30 seconds'",
   "update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()+interval '30 seconds'",
   `update ${settings} set enabled=false`,
   `update ${origins} set origin_key=null`,
   `update ${origins} set recipient_key=null`
  ])await rollback(async()=>{
   await db.exec(query);
   assert.equal(await next(false),null,query);
   assert.equal(await worker(a,'start'),false,query);
  });
  await rollback(async()=>{
   await rebind(otherLine);
   await rebind(memberLine);
   assert.equal(await unchanged(),true);
   assert.equal(await next(false),null);
   assert.equal(await worker(a,'start'),false,'no wake after rebind and restoration');
  });
  await rollback(async()=>{
   await db.query(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1`,[booking,memberLine]);
   assert.equal(await next(false),null);
   assert.equal(await worker(a,'start'),false);
  });
  await rollback(async()=>{
   await db.query(`update ${runtime} set cycle_managed=false,phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_tenant=$1`,[a]);
   assert.equal(await worker(a,'start'),false,'cannot replace a live external owner');
   await reserve(a,'owned');
   assert.equal(await next(true),null);
   assert.equal(await worker(a,'claim'),null);
   assert.equal(await worker(a,'stop'),false);
   await reserve(a);
   assert.equal(await one("select public.mobilerun_reply_worker($1,$2,'observe_external_stop') v",[a,lease]),true);
   assert.equal(await worker(a,'start'),true,'a verified stop releases the external cycle');
  });
  await rollback(async()=>{
   await db.query(`update ${runtime} set cycle_managed=false,phone_cycle=gen_random_uuid(),cycle_started_at=clock_timestamp(),cycle_tenant=$1`,[b]);
   const observe=(id,l)=>one("select public.mobilerun_reply_worker($1,$2,'observe_external_stop') v",[id,l]);
   const scheduled=()=>one('select public.mobilerun_relay_next_tenant() v');
   assert.equal(await next(false),a);
   assert.equal(await observe(a,lease),false,'the due shop cannot release the other owner');
   await one("select public.mobilerun_relay_worker($1,'release',$2) v",[a,lease]);
   await db.exec('savepoint owner_expired');
   await db.query("update platform_private.tenants set expires_at=clock_timestamp() where id=$1",[b]);
   assert.equal(await scheduled(),null,'a lapsed owner does not gain a lease through another tenant');
   await db.exec('rollback to savepoint owner_expired');
   assert.equal(await scheduled(),b,'reconcile the external owner before scheduling another shop');
   const ownerLease=(await one('select public.mobilerun_relay_acquire_work($1) v',[b])).lease;
   for(const action of ['start','claim','stop']){
    assert.ok(!await one('select public.mobilerun_recognition_worker($1,$2,$3,null,null) v',[b,ownerLease,action]));
   }
   assert.equal(await observe(b,ownerLease),true,'trusted worker observed the actual external stop');
   await one("select public.mobilerun_relay_worker($1,'release',$2) v",[b,ownerLease]);
   assert.equal(await scheduled(),a,'the pending shop retains its original due time');
  });
  await rollback(async()=>{
   await db.query(`update ${lanes} set lease_until=clock_timestamp()+interval '3 seconds' where tenant_id=$1`,[a]);
   assert.equal(await worker(a,'start'),false);
  });
  await rollback(async()=>{
   const old=await one(`update ${runtime} set cycle_managed=true,phone_cycle=gen_random_uuid(),
    cycle_started_at=clock_timestamp(),cycle_tenant=$1 returning phone_cycle v`,[a]);
   assert.equal(await worker(a,'start'),true,'stopped managed cycle cannot strand the next valid reservation');
   assert.notEqual(await one(`select phone_cycle v from ${runtime}`),old);
  });
  await rollback(async()=>{
   await h.settings('save',true,5,h.revision);
   assert.equal(await one(`select next_check_at=updated_at+interval '5 minutes' v from ${settings} where tenant_id=$1`,[a]),true);
   assert.equal(await next(false),null,'prior revision cannot schedule a wake');
  });
  assert.equal(await worker(a,'start'),true);
  await db.query(`update ${lanes} set phase='owned' where tenant_id=$1`,[a]);
  await read(a);
  assert.equal(await next(true),b);
  assert.equal(await next(false),null);
  assert.equal(await one('select count(*)::int v from net.calls'),0);
 }finally{await db.close();}
};
