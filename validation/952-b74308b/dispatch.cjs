// #952 ordinary TEST request, real index.ts handler / queue / phone adapter / SQL.
// No sockets. Supply an in-memory Deno.serve harness, named-argument PGlite RPC,
// simulated provider HTTP and signed local WSGI pipes with synthetic identities.
const {test}=require('node:test'),assert=require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {execFileSync,spawn}=require('node:child_process');
const {stripTypeScriptTypes}=require('node:module');
const {randomUUID:uuid,createHash}=require('node:crypto');
const sha='b74308b154eb8789979682e227c6ad6f6f529b4f';
const M=process.cwd()+'/MemberWebsocket-dev';
const F=M+'/supabase/functions/mobilerun-booking-relay/';
const D=M+'/supabase/migrations/';
const read=p=>readFileSync(p,'utf8');
const J='platform_private.mobilerun_booking_relay_jobs';
test('ordinary queued requests through worker and transaction, no external IO',async()=>{
 assert.equal(execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),sha);
 const h=await require(M+'/tests/integration/fixtures/booking-event-setup.cjs')({fullPlatform:true});
 const {db,s,t,root}=h;
 const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0]?.v;
 const cp=spawn(process.env.PYTHON,['-B',__dirname+'/local_source.py'],{stdio:['pipe','pipe','inherit']});
 const out=require('node:readline').createInterface({input:cp.stdout})[Symbol.asyncIterator]();
 const delayed=process.env.DELAYED==='1';
 const originalFetch=global.fetch;
 const faults=[],timeline=[],tasks=new Map(),books=new Map(),ledger=new Map();
 try{
  global.fetch=async()=>{throw Error('no external IO');};
  await db.exec("create schema if not exists net;create table net.calls(body jsonb);"+
   "create function net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds int) returns bigint language sql as $$insert into net.calls values($2);select 1::bigint$$;"+
   "alter table "+s+".booking_participants add column if not exists gender text;"+
   "alter table "+s+".booking_services add column if not exists female_requires_female_technician boolean;"+
   "alter table platform_private.tenants add column if not exists access_revoked_before timestamptz;");
  await db.exec(read(D+'20261213001500_root_native_booking_confirmation.sql').split('-- Keep the production owner')[0]);
  for(const file of readdirSync(D).sort()){
   if(!/^\d{14}_mobilerun_.*\.sql$/.test(file)||file>'20261227145100_mobilerun_recognition_worker.sql')continue;
   if(/_(?:root_sent_room_history|root_sent_room_times)\.sql$/.test(file))continue;
   await db.exec(read(D+file));
  }
  const chat='合成櫃檯';
  const route=await one('select public.platform_mobilerun_save_enabled_route($1,$2,null,null,$3) v',[root,t.id,[chat]]);
  assert.equal(route.activation.enabled,true);
  await one("select public.platform_mobilerun_recognition($1,$2,'save',true,30,null) v",[root,t.id]);
  await db.exec("update platform_private.mobilerun_reply_runtime set recognition_until=clock_timestamp()+interval '2 hours'");
  const deviceId='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
  for(let i=0;i<3;i++){
   const line='U'+String(i+4).repeat(32),ref='12345678-9'+i+uuid().slice(11);
   const m=await one("insert into "+s+".members(line_user_id,member_code,invite_code,status,membership_status,is_test_account) values($1,$2,$3,'active','active',true) returning id v",[line,'QA-DISPATCH-'+i,'ACDE12345'+i]);
   await db.query("update "+s+".members set is_test_account=false,surname='測',phone=$2 where id=$1",[m,'+1202555011'+i]);
   const booking=await one("select ("+s+".create_group_booking_request_v2($1,$2,current_date+3,$3,$4,'')).id v",['BOOK-'+uuid(),m,12+i+':00',[{technicianId:null,items:[{serviceId:h.svc,quantity:1}]}]]);
   await db.query("insert into "+s+".booking_audit_events(actor_line_user_id,actor_role,action,target_type,target_id,result,metadata) values($1,'member','BOOKING_REQUESTED','booking',$2,'success','{}'::jsonb)",[line,booking]);
   // Hold the synthetic typeface input constant, as in the paired OCR test.
   await db.query("update platform_private.mobilerun_dispatch_events set reply_reference=$2 where booking_id=$1 and event_kind='created'",[booking,ref]);
   const job=await one("select to_jsonb(j) v from "+J+" j where booking_id=$1 and status='queued'",[booking]);
   assert.ok(job);
   books.set('TEST-'+job.id.replaceAll('-','').slice(0,16).toUpperCase(),{booking,line,job,ref});
  }
  assert.equal((await out.next()).value,'ready');
  const secret='fixture-'.repeat(5);
  const env={MOBILERUN_RELAY_WORKER_SECRET:secret,MOBILERUN_API_KEY:'local',MOBILERUN_RELAY_ENABLED:'true',
    MOBILERUN_TEST_READER_URL:'https://local.invalid/internal/line-reply',
    SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture-only'};
  const stats={resume:0,stop:0,submitted:0,contacts:0,sealed:0,observed:0,confirmed:0,ready:0};
  let phone='stopped',awaiting=delayed,misses=0;
  global.fetch=async(url,{method,headers,body,signal})=>{
   try{
    if(url===env.MOBILERUN_TEST_READER_URL){
      const {action,scope}=JSON.parse(body);
      const record=ledger.get(scope.taskId);
      if(action==='ready')stats.ready++;
      cp.stdin.write(JSON.stringify({body,proof:headers['x-line-proof'],permit:scope,ledger:record,awaiting})+'\n');
      const reply=JSON.parse((await out.next()).value);
      const payload=JSON.parse(reply.body);
      if(action==='observe'&&awaiting){
       assert.equal(payload.status,'blocked');
       assert.equal(reply.taps,0);
       misses++;
      }else if(action==='observe'){
       assert.equal(payload.status,'observed');
       assert.equal(reply.taps,1);
       stats.observed++;
      }
      assert.equal(signal.aborted,false);
      timeline.push(action);
      return new Response(reply.body,{status:reply.status,headers:reply.headers});
    }
    const host='https://api.mobilerun.ai/v1',route=host+'/devices/'+deviceId;
    if(method==='GET'&&url===route)return Response.json({id:deviceId,platform:'android',state:phone,activeTaskId:null});
    for(const action of ['resume','stop'])if(method==='POST'&&url===route+'/'+action){
     assert.equal(phone,action==='resume'?'stopped':'ready');
     phone=action==='resume'?'ready':'stopped';
     stats[action]++;
     timeline.push(action);
     return new Response(null,{status:204});
    }
    if(method==='POST'&&url===host+'/tasks'){
     assert.equal(phone,'ready');
     const req=JSON.parse(body);
     assert.equal(req.deviceId,deviceId);
     assert.equal(req.recordingEnabled,false);
     const reference=req.task.match(/TEST-[A-F0-9]{16}/)[0];
     const {job,ref}=books.get(reference);
     const text=JSON.parse(req.task.split('send once only: ')[1].split('\n')[0]);
     assert.ok(text.startsWith('預約識別碼：'+ref.replaceAll('-','').slice(0,10)+'\n\n預約日期：'));
     assert.ok(req.task.includes(JSON.stringify(chat)));
     const id=uuid();
     tasks.set(id,{id,deviceId,terminal:true,status:'completed',output:{reference,chat,outcome:'sent_observed'}});
     ledger.set(id,{taskId:id,deviceId,tenantId:t.id,jobId:job.id,destinationId:job.destination_id,
      routeEpoch:job.route_epoch,reference:ref.replaceAll('-','').slice(0,10),replyReference:ref,
      accountId:'testaccount',roomId:'testroom',nativeId:uuid(),receiptId:uuid(),direction:'outgoing',
      sentAt:await one("select clock_timestamp()::text v"),messageSha256:createHash('sha256').update(text).digest('hex')});
     timeline.push('submit');
     stats.submitted++;
     return Response.json({id});
    }
    if(method==='GET'&&url.startsWith(host+'/tasks/')&&tasks.has(url.split('/').pop())){
     timeline.push('inspect');
     return Response.json({task:tasks.get(url.split('/').pop())});
    }
    throw Error('unexpected request');
   }catch(e){faults.push(e);throw e;}
  };
  const client={rpc:async(name,args)=>{
   try{
    assert.match(name,/^mobilerun_[a-z_]+$/);
    const named=Object.keys(args).map((k,i)=>{assert.match(k,/^p_[a-z_]+$/);return k+'=> $'+(i+1);});
    const data=await one('select public.'+name+'('+named.join(',')+') v',Object.values(args));
    if(name==='mobilerun_relay_authorize_dispatch'&&data===true)stats.contacts++;
    if(args.p_action==='seal'&&data===true)stats.sealed++;
    if(args.p_action==='finish'&&data===true&&args.p_data.result==='confirmed'){
     stats.confirmed++;
     const row=await one('select public.platform_mobilerun_recognition_evidence($1,$2,$3) v',[root,t.id,args.p_data.operationId]);
     assert.equal(row.result,'confirmed');
     assert.equal(row.noticeStatus,'pending');
     assert.ok(row.first&&row.second&&row.first.rgb!==row.second.rgb);
    }
    return {data,error:null};
   }catch(e){faults.push(e);throw e;}
  }};
  let handle;
  const bindings={Deno:{env:{get:n=>env[n]},serve:fn=>{handle=fn;}},createClient:()=>client,
    console:{info:()=>{},warn:()=>{},error:()=>{}}};
  for(const mod of ['queue','recognition','phone','oa-trial','webhook'])Object.assign(bindings,await import(F+mod+'.mjs'));
  const src=stripTypeScriptTypes(read(F+'index.ts').replace(/^import .*;$/gm,''),{mode:'strip'});
  Function(...Object.keys(bindings),'"use strict";\n'+src)(...Object.values(bindings));
  const tick=async()=>{
   const res=await handle(new Request('https://local.invalid',{method:'POST',headers:{'x-relay-worker':secret}}));
   if(faults.length)throw faults[0];
   assert.equal(res.status,204);
  };
  const hinted=new Set();
  for(let i=0;i<16;i++){
   await tick();
   // Inject only the scheduled provider completion hint. The GET must
   // still verify the task, account device and send result before sealing.
   for(const id of tasks.keys())if(!hinted.has(id)){
    assert.equal(await one('select public.mobilerun_relay_webhook_wake_task($1) v',[id]),true);
    hinted.add(id);
   }
   if(stats.stop){await tick();break;}
  }
  if(delayed){
   assert.equal(misses,3);
   assert.equal(phone,'stopped');
   assert.equal(stats.confirmed,0);
   assert.equal(stats.stop,1);
   assert.equal(await one("select public.mobilerun_relay_next_work() v"),null);
   for(const {booking} of books.values()){
    assert.equal((await h.state(booking)).status,'pending');
    assert.equal(await one("select count(*)::int v from "+s+".notice_outbox where channel='member' and booking_id=$1 and event_key like '%:confirmed:%'",[booking]),0);
   }
   // Only advance the private fixture schedule, never sleep or change a product timeout.
   await db.query("update platform_private.mobilerun_recognition_settings set next_check_at=clock_timestamp()-interval '1 minute' where tenant_id=$1",[t.id]);
   awaiting=false;
   for(let i=0;i<8;i++){
    await tick();
    if(stats.stop===2){await tick();break;}
   }
  }
  console.log(JSON.stringify({sha,stats,timeline,phone,misses}));
  assert.deepEqual(stats,{resume:delayed?2:1,stop:delayed?2:1,submitted:3,contacts:3,sealed:3,observed:3,confirmed:3,ready:delayed?1:0});
  assert.equal(phone,'stopped');
  assert.equal(await one("select count(*)::int v from net.calls"),0);
  for(const {booking,line} of books.values()){
   assert.equal((await h.state(booking)).status,'confirmed');
   const notices=await h.q("select recipient,status from S.notice_outbox where channel='member' and booking_id=$1 and event_key like '%:confirmed:%'",[booking]);
   assert.deepEqual(notices,[{recipient:line,status:'pending'}]);
  }
  assert.equal(await one("select public.mobilerun_relay_next_work() v"),null);
  console.log('one pending confirmation per distinct member, no remaining work, no real phone, no delivery');
 }finally{
  global.fetch=originalFetch;
  cp.stdin.end();
  await db.close();
 }
});
