// Combined, fully offline test. Run at the repository root on the named SHA.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const {spawn,execFileSync}=require('node:child_process');
const root=process.cwd(),M=root+'/MemberWebsocket-dev';
const at='b74308b154eb8789979682e227c6ad6f6f529b4f';
const hash=s=>require('node:crypto').createHash('sha256').update(s).digest('hex');
const uuid=()=>crypto.randomUUID();
const negative=process.env.WITHHOLD==='1';
const room=process.env.ROOM;
const expected=negative?[0,0,0]:room?({CAB:[1,1,1],CA:[1,0,1],B:[0,1,0],CABB:[1,0,1]})[room]:[1,1,1];
const targets=[];
test((room?'same viewport with native quotes in '+room+' order':negative?'withhold on negation, mismatched image and cancellation':'same three replies')+' with reverse receipt binding, real SQL + signed WSGI + OpenCV/PaddleOCR and synthetic source',async()=>{
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),at);
 const h=await require(M+'/tests/integration/fixtures/recognition-setup.cjs')();
 const {db,s,t,one,lease}=h;
 const cp=spawn(process.env.PYTHON,['-B',path.join(__dirname,'local_source.py')],{stdio:['pipe','pipe','inherit']});
 try{
 const out=require('node:readline').createInterface({input:cp.stdout})[Symbol.asyncIterator]();
 assert.equal((await out.next()).value,'ready');
 const J='platform_private.mobilerun_booking_relay_jobs',L='platform_private.mobilerun_booking_relay_lanes';
 await db.exec(fs.readFileSync(M+'/supabase/migrations/20261227145100_mobilerun_recognition_worker.sql','utf8'));
 const base=M+'/supabase/functions/mobilerun-booking-relay/';
 const {recognitionTransport,recognitionWorker}=await import(base+'recognition.mjs');
 const {relayTick}=await import(base+'queue.mjs');
 const all=[{booking:h.booking,line:h.memberLine}];
 for(const i of [1,2]){
  const line='U'+String(i+3).repeat(32);
  const m=await one(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
    values($1,$2,$3,'active','active',true) returning id v`,[line,'QA-CYCLE-'+i,'CDEF12345'+i]);
  await db.query(`update ${s}.members set is_test_account=false where id=$1`,[m]);
  const booking=await one(`select (${s}.create_group_booking_request_v2($1,$2,current_date+3,$3,$4,'')).id v`,
   ['BOOK-'+uuid(),m,12+i+':00',[{technicianId:null,items:[{serviceId:h.svc,quantity:1}]}]]);
  await db.query(`insert into ${s}.booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
   values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}'::jsonb)`,[line,booking]);
  all.push({booking,line});
 }
 await db.exec(`update platform_private.mobilerun_reply_runtime set recognition_until=clock_timestamp()+interval '2 hours';
   update ${L} set phase='starting';update ${L} set phase='owned',lease_until=clock_timestamp()+interval '45 seconds';`);
 const worker=(l,a,id=null,p=null)=>one('select public.mobilerun_recognition_worker($1,$2,$3,$4,$5) v',[t.id,l,a,id,p]);
 const normal=(l,a)=>one('select public.mobilerun_relay_worker($1,$2,$3) v',[t.id,a,l]);
 const receipts=new Map(),events=[],accepted=[],attempts=[],verdicts=[];
 const transport=recognitionTransport('https://local.invalid/internal/line-reply','fixture-'.repeat(5),async(url,{body,headers,signal})=>{
  const {id,action,scope}=JSON.parse(body);
  const ledger=receipts.get(scope.taskId);
  const start=performance.now();
  cp.stdin.write(JSON.stringify({body,proof:headers['x-line-proof'],permit:scope,ledger,negative,room})+'\n');
  const {body:payload,status,headers:meta,taps,targets:clicked}=JSON.parse((await out.next()).value);
  assert.equal(signal.aborted,false);
  targets.push(...clicked);
  events.push([action,Math.round(performance.now()-start),taps]);
  return new Response(payload,{status,headers:meta});
 });
 const recognition=recognitionWorker({request:transport,worker:async(l,a,id,p)=>{
  const cancelled=negative&&a==='finish'&&id===all[2].id;
  if(cancelled){
    await db.query(`update ${s}.bookings set cancellation_requested_at=now(),cancellation_requested_by=$2,cancellation_source_status=status where id=$1`,[all[2].booking,all[2].line]);
  }
  const result=await worker(l,a,id,p);
  if(a==='finish'){
   assert.equal(result,cancelled?null:true);
   verdicts.push(cancelled&&result===null?'cancelled':p.result);
   assert.equal(await worker(l,a,id,p),null);
   if(result===true&&p.result==='confirmed')accepted.push(id);
  }
  return result;
 }});
 for(const [i,item] of all.entries()){
  const id=await one(`select id v from ${J} where booking_id=$1 and event_kind='created'`,[item.booking]);
  assert.ok(id);
  const reference='12345678-9'+i+uuid().slice(11);
  await db.query("update platform_private.mobilerun_dispatch_events set reply_reference=$2 where booking_id=$1 and event_kind='created'",[item.booking,reference]);
  await db.query(`update ${J} set status='submitting',provider_task_id=null,updated_at=clock_timestamp() where id=$1`,[id]);
  const sentAt=await one('select clock_timestamp()::text v'),taskId=uuid();
  const digest=hash('合成測試 '+reference);
  assert.equal(await recognition.record(lease,id,taskId,reference,digest),true);
  assert.equal(await one("select public.mobilerun_relay_record_outcome($1,$2,$3,'sent',null) v",[t.id,lease,id]),true);
  const scope=await worker(lease,'origin',id);
  assert.ok(scope);
  receipts.set(taskId,{...scope,accountId:'account',nativeId:uuid(),roomId:'room',receiptId:uuid(),
   messageSha256:digest,direction:'outgoing',sentAt});
  Object.assign(item,{id,taskId});
 }
 for(const item of [...all].reverse())await recognition.receipt(lease,item.id,item.taskId);
 assert.equal(await one("select count(*)::int v from platform_private.mobilerun_recognition_origins where origin_key is not null"),3);
 await normal(lease,'release');
 const queue={recognition,acquire:async()=> (await one('select public.mobilerun_relay_acquire_work($1) v',[t.id])).lease,
   release:l=>normal(l,'release'),snapshot:l=>normal(l,'snapshot')};
 let stops=0;
 const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>{stops++;}};
 for(const i of [0,1,2])attempts.push(await relayTick({queue,phone}));
 assert.deepEqual(attempts,['recognition','recognition','reserve_stop']);
 assert.equal(stops,1);
 const wanted=all.filter((v,i)=>expected[i]);
 assert.deepEqual(accepted,wanted.map(v=>v.id));
 if(room)assert.deepEqual(targets,['A','B','C'].filter((letter,i)=>expected[i]));
 assert.deepEqual(verdicts,negative?['review','failed','cancelled']:expected.map(x=>x?'confirmed':'failed'));
 for(const item of all){
  assert.equal((await h.state(item.booking)).status,wanted.includes(item)?'confirmed':'pending');
  const notices=await h.q("select recipient,status from S.notice_outbox where channel='member' and booking_id=$1 and event_key like '%:confirmed:%'",[item.booking]);
  assert.deepEqual(notices,!wanted.includes(item)?[]:[{recipient:item.line,status:'pending'}]);
 }
 assert.equal(await one('select count(*)::int v from net.calls'),0);
 assert.equal(await one("select count(*)::int v from platform_private.mobilerun_recognition_records where result='confirmed'"),wanted.length);
 console.log(JSON.stringify({sha:at,events,attempts,verdicts,distinctRecipients:accepted.length,outbox:expected,room,targets,replaysAccepted:0,externalHTTP:0,stops}));
 }finally{cp.stdin.end();await db.close();}
});
