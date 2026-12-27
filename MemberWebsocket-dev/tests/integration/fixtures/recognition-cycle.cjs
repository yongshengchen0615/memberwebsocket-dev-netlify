// AC-952-CYCLE. SQL and relay code are real, only provider IO is simulated.
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const assert=require('node:assert/strict');
const jobs='platform_private.mobilerun_booking_relay_jobs';
const lanes='platform_private.mobilerun_booking_relay_lanes';
const origins='platform_private.mobilerun_recognition_origins';
const setup=require('./recognition-setup.cjs');

module.exports=async function cycle(){
 const {relayTick}=await import('../../../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const {recognitionWorker}=await import('../../../supabase/functions/mobilerun-booking-relay/recognition.mjs');
 const h=await setup();
 const {db,s,t,one,reference,job,booking,memberLine,lease}=h;
 try{
  await db.exec(readFileSync(resolve(__dirname,'../../../supabase/migrations/20261227145100_mobilerun_recognition_worker.sql'),'utf8'));
  const worker=(l,a,id=null,p=null)=>one('select public.mobilerun_recognition_worker($1,$2,$3,$4,$5) v',[t.id,l,a,id,p]);
  const normal=(l,a)=>one('select public.mobilerun_relay_worker($1,$2,$3) v',[t.id,a,l]);
  const next=()=>one('select public.mobilerun_relay_next_tenant() v');
  const notices=()=>one(`select count(*)::int v from ${s}.notice_outbox where booking_id=$1 and channel='member' and event_key like '%:confirmed:%'`,[booking]);
  const rpc='public.mobilerun_recognition_worker(uuid,uuid,text,uuid,jsonb)';
  for(const role of ['anon','authenticated','service_role']){
   assert.equal(await one("select has_function_privilege($1,$2,'EXECUTE') v",[role,rpc]),role==='service_role');
   assert.equal(await one("select has_table_privilege($1,$2,'SELECT') v",[role,origins]),false);
  }
  const taskId=crypto.randomUUID(),messageSha256='a'.repeat(64);
  const record={taskId,messageSha256,replyReference:reference};
  const prepare=()=>db.exec(`update ${lanes} set phase='starting';update ${lanes} set phase='owned';
   update ${jobs} set status='submitting',provider_task_id=null,updated_at=clock_timestamp() where id='${job}'`);
  await db.exec('begin');
  await prepare();
  assert.equal(await worker(lease,'record',job,record),true);
  assert.equal(await one(`select count(*)::int v from ${origins}`),0);
  await db.exec('rollback');
  await db.exec("update platform_private.mobilerun_reply_runtime set recognition_until=clock_timestamp()+interval '2 hours'");
  assert.equal(await worker(lease,'origin',job),null,'no backfill');
  await prepare();
  const sentAt=await one("select clock_timestamp()::text v");
  assert.equal(await worker(lease,'record',job,record),true);
  assert.equal(await worker(lease,'record',job,record),false);
  assert.equal(await worker(lease,'origin',job),null,'a task is not a receipt');
  assert.equal(await one("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[t.id,lease,job]),true);
  const scope=await worker(lease,'origin',job);
  assert.equal(scope.reference,reference.replaceAll('-','').slice(0,10));
  const receipt={...scope,sentAt,messageSha256,direction:'outgoing',receiptId:'receipt',nativeId:'original',roomId:'room',accountId:'account'};
  for(const bad of [{messageSha256:'b'.repeat(64)},{taskId:crypto.randomUUID()},{sentAt:'2000-01-01'},{direction:'incoming'},
    {reference:'abc1234567'},{tenantId:crypto.randomUUID()},{routeEpoch:crypto.randomUUID()}]){
   assert.equal(await worker(lease,'seal',job,{...receipt,...bad}),false);
  }
  let cancelDuringRead=false,ready=true;
  const seen=[];
  const request=async(action,p)=>{
   if(action==='ready')return {deviceId:scope.deviceId,available:ready};
   if(action==='receipt')return receipt;
   assert.deepEqual(['accountId','roomId','nativeId','receiptId'].filter(k=>k in p),[]);
   assert.equal(p.originKey,require('node:crypto').createHash('sha256').update(
    ['normal-line-origin/v1',p.replyReference,receipt.accountId,receipt.roomId,receipt.nativeId,receipt.receiptId].join('\n')).digest('hex'));
   seen.push(p);
   if(seen.length===1)return {status:'blocked'};
   // Model 5ms of capture latency in this isolated fixture so the first
   // frame follows the claim even on a sub-millisecond in-process DB.
   await db.query(`update ${origins} set last_check=clock_timestamp()-interval '5 ms'
    where job_id=$1 and operation=$2`,[job,p.operationId]);
   const [firstAt,jumpAt,secondAt]=await one(`select jsonb_build_array(clock_timestamp()-interval '2 ms',
    clock_timestamp()-interval '1 ms',clock_timestamp()) v`);
   const image={width:100,height:50,rgb:'A'.repeat(20000)};
   const original={width:100,height:25,rgb:'B'.repeat(10000)};
   const proof=(role,img)=>({role,operationId:p.operationId,replyReference:p.replyReference,
    replyId:'incoming',frameId:crypto.randomUUID(),
    sha256:require('node:crypto').createHash('sha256').update(Buffer.from(img.rgb,'base64')).digest('hex')});
   const observation={...p,...receipt,status:'observed',firstAt,jumpAt,secondAt,quoteImage:image,originalImage:original,
    quoteProof:proof('quote',image),originalProof:proof('original',original),
    replyText:'已幫你訂好',replyId:'incoming'};
   assert.equal(await worker(queue.lease,'finish',job,{...observation,roomId:'another',result:'confirmed'}),null);
   assert.equal(await worker(lease,'finish',job,{...observation,result:'confirmed'}),null);
   for(const invalid of [
    {firstAt:new Date(Date.parse(firstAt)-1000).toISOString()},
    {accountId:'another'},{nativeId:'another'},{receiptId:'another'},{originKey:'0'.repeat(64)},
    {originalImage:image,originalProof:proof('original',image)},
    {quoteProof:proof('original',image)},
    {originalProof:{...observation.originalProof,operationId:crypto.randomUUID()}},
    {originalProof:{...observation.originalProof,frameId:observation.quoteProof.frameId}},
    {originalProof:{...observation.originalProof,sha256:'a'.repeat(64)}},
    {replyReference:p.replyReference.slice(0,11)+crypto.randomUUID().slice(11)}]){
    assert.equal(await worker(queue.lease,'finish',job,{...observation,...invalid,result:'confirmed'}),null);
   }
   if(cancelDuringRead){
    await db.query(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1`,[booking,memberLine]);
    assert.equal(await worker(queue.lease,'stop',job,{operationId:crypto.randomUUID()}),false);
    assert.equal(await one(`select count(*)::int v from ${origins} where deadline>clock_timestamp()`),1);
   }
   return observation;
  };
  const recognition=recognitionWorker({request,worker,deviceId:scope.deviceId,classify:async text=>{assert.equal(text,'已幫你訂好');return {result:'confirmed'};}});
  await recognition.receipt(lease,job,taskId);
  assert.equal(await worker(lease,'seal',job,receipt),null);
  assert.equal(await one(`select count(*)::int v from information_schema.columns
    where table_schema='platform_private' and table_name='mobilerun_recognition_origins'
    and column_name in ('native_id','room_id','receipt_id','account_id')`),0);
  assert.equal(await one(`select count(*)::int v from ${origins} where origin_key is not null and binding is null`),1);
  // On ordinary withdrawals the same transaction must discard the
  // optional reader state, including while the next cron tick is paused.
  const live=()=>one(`select count(*)::int v from ${origins}
    where task_id is not null or ref is not null or epoch is not null
     or binding is not null or recipient_key is not null or origin_key is not null`);
  for(const action of [
   'update platform_private.tenants set access_revoked_before=clock_timestamp()',
   'update platform_private.mobilerun_destination_bindings set active=false',
   'update platform_private.mobilerun_route_modes set epoch=gen_random_uuid()',
   'delete from platform_private.mobilerun_contact_grants',
   'update platform_private.mobilerun_contact_grants set expires_at=clock_timestamp()',
   'update platform_private.mobilerun_recognition_settings set enabled=false',
   `update ${lanes} set enabled=false`,
   `insert into platform_private.mobilerun_dispatch_events(tenant_id,booking_id,event_kind)
    values('${t.id}','${booking}','cancelled')`
  ]){
   await db.exec('begin');
   assert.equal(await live(),1);
   await db.exec(action);
   assert.equal(await live(),0,action);
   assert.equal(await worker(lease,'claim'),null);
   assert.equal(await one(`select count(*)::int v from ${origins}
     where native_key is not null and receipt_key is not null`),1);
   await db.exec('rollback');
  }
  await db.exec('begin');
  await db.query(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1`,[booking,memberLine]);
  await db.query(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    values($1,'member','BOOKING_CANCELLATION_REQUESTED','booking',$2,'success','{}'::jsonb)`,[memberLine,booking]);
  await db.exec('set constraints all immediate');
  assert.equal(await live(),0,'the deferred audit clears only the original, not a relay cancellation');
  assert.equal(await one(`select count(*)::int v from ${jobs} where event_kind='cancelled'`),0);
  await db.exec('rollback');
  assert.equal(await live(),1);
  assert.equal(await one('select platform_private.mobilerun_relay_stop_blocked() v'),true);
  const actions=[];
  const phone={state:'ready',status:async()=>({state:phone.state,busy:false}),
   resume:async()=>{actions.push('start');phone.state='ready';},stop:async()=>{actions.push('stop');phone.state='stopped';}};
  const queue={recognition,lease,acquire:async()=>queue.lease??(queue.lease=(await one('select public.mobilerun_relay_acquire_work($1) v',[t.id])).lease),
   release:async l=>{await normal(l,'release');queue.lease=null;},snapshot:l=>normal(l,'snapshot'),
   reconcileDevice:l=>one("select public.mobilerun_relay_worker($1,'reconcile',$2,null,'stopped_observed') v",[t.id,l]),
   reconcileReady:l=>one("select public.mobilerun_relay_worker($1,'reconcile_start',$2,null,'ready_observed') v",[t.id,l])};
  const tick=()=>relayTick({queue,phone});
  assert.equal(await tick(),'reserve_stop');
  assert.equal(await notices(),0);
  assert.equal((await h.state(booking)).status,'pending');
  assert.equal(await tick(),'reconciled');
  assert.equal(await next(),null);
  await db.exec(`update platform_private.mobilerun_recognition_settings set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id='${t.id}'`);
  assert.equal(await next(),t.id);
  assert.equal((await one('select public.mobilerun_relay_next_work() v')).readerRequired,true);
  await db.exec('begin');
  await db.query('update platform_private.tenants set access_revoked_before=clock_timestamp() where id=$1',[t.id]);
  assert.equal(await next(),null,'tenant access revoked before scheduling');
  await db.exec('select platform_private.mobilerun_recognition_clear()');
  assert.equal(await one(`select count(*)::int v from ${origins} where origin_key is not null or recipient_key is not null`),0);
  await db.exec('rollback');
  await db.exec('begin');
  await db.exec("update platform_private.mobilerun_reply_runtime set recognition_until=null");
  assert.equal(await next(),null,'no recognition-only wakeups without runtime authorization');
  await db.exec('rollback');
  await db.exec('begin');
  await db.query(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1`,[booking,memberLine]);
  assert.equal(await next(),null,'cancellation before start prevents recognition boot');
  await db.exec('select platform_private.mobilerun_recognition_clear()');
  assert.equal(await one(`select count(*)::int v from ${origins} where origin_key is not null or recipient_key is not null`),0);
  await db.exec('rollback');
  await db.exec('begin');
  ready=false;
  assert.equal(await tick(),'wait');
  assert.equal((await h.settings()).ready,false);
  assert.deepEqual(actions,['stop']);
  await db.exec('rollback');
  ready=true;
  await db.exec('begin');
  cancelDuringRead=true;
  assert.equal(await tick(),'resume');
  assert.equal(await tick(),'reserve_stop','cancellation after the signed read still permits an immediate safe stop');
  assert.deepEqual(actions,['stop','start','stop']);
  assert.equal(await notices(),0);
  assert.equal((await h.state(booking)).status,'pending');
  assert.equal(await one(`select count(*)::int v from ${origins} where deadline>clock_timestamp()`),0);
  await db.exec('rollback');
  cancelDuringRead=false;
  actions.splice(1);
  assert.equal(await tick(),'resume');
  assert.equal(await tick(),'reserve_stop');
  assert.equal(await notices(),1);
  assert.equal((await h.state(booking)).status,'confirmed');
  assert.equal(await one(`select count(*)::int v from ${origins} where origin_key is null and recipient_key is null
   and ref is null and task_id is null and reply_key is not null and native_key is not null`),1);
  assert.deepEqual(actions,['stop','start','stop']);
  assert.notEqual(seen[0].operationId,seen[1].operationId);
  assert.equal(await tick(),'reconciled');
  assert.equal(await next(),null);
  assert.equal(await notices(),1);
  assert.equal(await worker(await queue.acquire(),'suspend'),true);
  assert.equal((await h.settings()).ready,false);
  await queue.release(queue.lease);
  assert.equal(await one('select count(*)::int v from net.calls'),0);
 }finally{await db.close();}
};
