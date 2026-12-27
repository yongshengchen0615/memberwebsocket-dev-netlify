const test=require('node:test'),assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
const reference='c7b8801d-5970-4fbe-a53d-77a82d019e61';

// Exercise the real Edge adapter and phone formatter. All RPCs and device I/O
// end inside this fixture. An HTTP acknowledgement is not a delivery receipt.
async function dispatch({kind='created',ref=reference,frontdesk=true,contact=true,scenario='ok',flags={}}={}){
  const {relayTick}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
  const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
    MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',...flags};
  const job={id:randomUUID(),bookingId:randomUUID(),eventKind:kind,destination:frontdesk?'合成官方櫃檯':'櫃檯通知(測試)'};
  const facts={replyReference:ref,bookingDate:'2030-05-20',startTime:'08:30',partySize:1,
    ...(contact?{contact:{name:'合成會員',phone:'0900000000'}}:{}),frontdeskContact:frontdesk,
    participants:[{position:1,items:[{serviceTitle:'測試項目',quantity:1}]}]};
  const tenant=randomUUID(),lease=randomUUID(),tasks=[],writes=[],logs=[];
  const db={rpc:async(name,args)=>{
    if(name==='mobilerun_relay_next_work')return {data:{tenantId:tenant}};
    if(name==='mobilerun_relay_acquire_work')return {data:{lease}};
    if(name==='mobilerun_relay_worker'&&args.p_action==='snapshot')return {data:{phase:'owned',queued:1}};
    if(name==='mobilerun_relay_worker'&&args.p_action==='claim')return {data:job};
    if(name==='mobilerun_relay_claimed_payload')return {data:facts};
    if(name==='mobilerun_relay_authorize_dispatch')return {data:scenario!=='denied'};
    writes.push([name,{...args}]);
    if((name==='mobilerun_relay_record_submission'||args.p_action==='record_task')&&scenario==='lost')return {error:{message:'unknown'}};
    return {data:true};
  }};
  let handle;
  require('node:vm').runInNewContext(script,{
    Deno:{env:{get:k=>env[k]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:line=>logs.push(line)},
    createClient:()=>db,relayTick,mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl:async(url,opts)=>{
      if(opts.method==='GET')return Response.json({id:options.deviceId,platform:'android',state:'ready',activeTaskId:null});
      tasks.push(JSON.parse(opts.body).task);
      if(scenario==='timeout')throw Error('timeout');
      return Response.json({id:'fixture-task',output:{replyReference:'untrusted',messageSha256:'a'.repeat(64)}});
    }}),
  });
  const req=new Request('https://fixture.invalid/relay',{method:'POST',headers:{'x-relay-worker':env.MOBILERUN_RELAY_WORKER_SECRET}});
  assert.equal((await handle(req)).status,204);
  assert.equal(writes.pop()[1].p_action,'release');
  assert.doesNotMatch(JSON.stringify(logs),/合成會員|0900000000|測試項目|合成官方櫃檯|untrusted|c7b8801d/);
  return {job,tenant,lease,tasks,writes};
}

const trial={MOBILERUN_OA_TRIAL_ENABLED:'true'};
test('AC-952-OA-01 exact submitted text, full reference and scope use a single task write',async()=>{
  const {job,tenant,lease,tasks,writes}=await dispatch({flags:trial});
  assert.equal(tasks.length,1);
  const line=tasks[0].split('\n').find(t=>t.startsWith('Verify the chat header and compose this exact message, then send once only: '));
  const text=JSON.parse(line.slice(line.indexOf(': ')+2));
  assert.ok(text.startsWith('預約識別碼：c7b8801d59\n\n預約日期：2030-05-20\n預約時間：08:30\n'));
  assert.deepEqual(writes,[['mobilerun_relay_record_submission',{p_tenant:tenant,p_lease:lease,p_job:job.id,p_task:'fixture-task',
    p_submission:{bookingId:job.bookingId,destination:job.destination,eventKind:'created',replyReference:reference,
      displayCode:'c7b8801d59',bookingDate:'2030-05-20',startTime:'08:30',messageSha256:createHash('sha256').update(text,'utf8').digest('hex')}}]]);
  assert.doesNotMatch(JSON.stringify(writes),/合成會員|0900000000|測試項目|untrusted/);
});

test('AC-952-OA-02 cancellations, legacy and non-dedicated jobs retain record_task',async()=>{
  for(const input of [{kind:'cancelled'},{ref:null},{frontdesk:false},{contact:false}]){
    const {job,tenant,lease,tasks,writes}=await dispatch({...input,flags:trial});
    assert.equal(tasks.length,1);
    assert.deepEqual(writes,[['mobilerun_relay_worker',{p_tenant:tenant,p_action:'record_task',p_lease:lease,p_job:job.id,p_value:'fixture-task'}]]);
  }
});

test('AC-952-OA-03 no fallback submission after missing authority, malformed reference or ambiguous write',async()=>{
  for(const [input,attempts,expected] of [[{scenario:'denied'},0,'cancelled'],[{ref:'c7b8801d59'},0,'review'],
    [{scenario:'timeout'},1,'review'],[{scenario:'lost'},1,'review']]){
    const {tasks,writes}=await dispatch({...input,flags:trial});
    assert.equal(tasks.length,attempts);
    if(input.scenario==='lost')assert.equal(writes.shift()[0],'mobilerun_relay_record_submission');
    assert.equal(writes.length,1);
    assert.equal(writes[0][0],'mobilerun_relay_record_outcome');
    assert.equal(writes[0][1].p_status,expected);
  }
});

test('AC-952-OA-04 byte-exact matching does not merge spelling, newlines or replacement characters',async()=>{
  const {relayTextSha256}=await import('../supabase/functions/mobilerun-booking-relay/display-reference.mjs');
  const variants=['合成 é\n','合成 e\u0301\n','合成 é\r\n','合成 é','合成 \uFFFD\n'];
  const digests=await Promise.all(variants.map(relayTextSha256));
  assert.deepEqual(digests,variants.map(value=>createHash('sha256').update(value,'utf8').digest('hex')));
  assert.equal(new Set(digests).size,variants.length);
  await assert.rejects(relayTextSha256('合成 \ud800\n'),/RELAY_INVALID_TEXT/);
});

test('AC-952-OA-05 only an explicit trial opt-in records submission evidence for a dedicated relay',async()=>{
  for(const flags of [{},...['false','TRUE','1','true '].map(value=>({MOBILERUN_OA_TRIAL_ENABLED:value})),
    {MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:'true',MOBILERUN_OA_TRIAL_JUMP_ENABLED:'true'}]){
    const {job,tenant,lease,tasks,writes}=await dispatch({flags});
    assert.equal(tasks.length,1);
    assert.deepEqual(writes,[['mobilerun_relay_worker',{p_tenant:tenant,p_action:'record_task',p_lease:lease,p_job:job.id,p_value:'fixture-task'}]]);
  }
  const {tasks,writes}=await dispatch({scenario:'lost'});
  assert.equal(tasks.length,1);
  assert.deepEqual(writes.map(([name,args])=>[name,args.p_action??args.p_status]),[
    ['mobilerun_relay_worker','record_task'],['mobilerun_relay_record_outcome','review']
  ]);
  assert.ok(writes.every(([,args])=>!('p_submission' in args)));
});
