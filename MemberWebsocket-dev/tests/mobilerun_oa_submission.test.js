const test=require('node:test'),assert=require('node:assert/strict');
const {createHash,randomUUID}=require('node:crypto');
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
const reference='c7b8801d-5970-4fbe-a53d-77a82d019e61';
const permit='62538ccb-c582-4128-9da8-32845b6df982';

// Exercise the real Edge adapter and phone formatter. All RPCs and device I/O
// end inside this fixture. An HTTP acknowledgement is not a delivery receipt.
async function dispatch({kind='created',ref=reference,frontdesk=true,contact=true,scenario='ok',flags={},capture=permit,group=false}={}){
  const {relayTick}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
  const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
    MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',...flags};
  let job={id:randomUUID(),bookingId:randomUUID(),eventKind:kind,destination:group?'合成一般群組':frontdesk?'合成官方櫃檯':'櫃檯通知(測試)'};
  const facts={replyReference:ref,bookingDate:'2030-05-20',startTime:'08:30',partySize:1,
    ...(contact?{contact:{name:'合成會員',phone:'0900000000'}}:{}),frontdeskContact:frontdesk,
    participants:[{position:1,items:[{serviceTitle:'測試項目',quantity:1}]}]};
  let lease=randomUUID();
  const tenant=randomUUID(),tasks=[],writes=[],logs=[],checks=[],forwarded=[];
  const db={rpc:async(name,args)=>{
    if(name==='mobilerun_relay_next_work')return {data:{tenantId:tenant}};
    if(name==='mobilerun_relay_acquire_work')return {data:{lease}};
    if(name==='mobilerun_relay_worker'&&args.p_action==='snapshot')return {data:{phase:'owned',queued:1}};
    if(name==='mobilerun_relay_worker'&&args.p_action==='claim')return {data:job};
    if(name==='mobilerun_relay_claimed_payload')return {data:facts};
    if(name==='mobilerun_relay_capture_permit'){
      checks.push({...args});
      if(scenario==='unreachable')throw Error('unreachable');
      if(scenario==='rpc-error')return {data:permit,error:{message:'denied'}};
      if(scenario==='missing')return {};
      return {data:capture};
    }
    if(name==='mobilerun_relay_authorize_dispatch')return {data:scenario!=='denied'};
    writes.push([name,{...args}]);
    if(name==='mobilerun_llm_source_worker'){
      if(group)return {data:null};
      if(scenario==='prepare-error')throw Error('unavailable');
      if(scenario==='prepare-invalid')return {data:'true'};
    }
    if((name==='mobilerun_relay_record_submission'||args.p_action==='record_task')&&scenario==='lost')return {error:{message:'unknown'}};
    if(name==='mobilerun_relay_record_submission'&&scenario==='revoked')return {data:false};
    return {data:true};
  }};
  let handle;
  const {createDirectLineReader}=await import('../supabase/functions/mobilerun-booking-relay/direct-line.mjs');
  const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
  const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
require('node:vm').runInNewContext(script,{
    MOBILERUN_TEST_DEVICE_ID,createDirectLineReader,createLlmSourceCapture,createLlmPreparedRecovery,
    Deno:{env:{get:k=>env[k]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:line=>logs.push(line)},
    createClient:()=>db,relayTick,mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl:async(url,opts)=>{
      if(opts.method==='GET')return Response.json({id:options.deviceId,platform:'android',state:'ready',activeTaskId:null});
      forwarded.push(opts.body);
      tasks.push(JSON.parse(opts.body).task);
      if(scenario==='timeout')throw Error('timeout');
      return Response.json({id:'fixture-task',output:{replyReference:'untrusted',messageSha256:'a'.repeat(64)}});
    }}),
  });
  async function run(){
    const req=new Request('https://fixture.invalid/relay',{method:'POST',headers:{'x-relay-worker':env.MOBILERUN_RELAY_WORKER_SECRET}});
    assert.equal((await handle(req)).status,204);
    assert.equal(writes.pop()[1].p_action,'release');
    assert.doesNotMatch(JSON.stringify(logs),/合成會員|0900000000|測試項目|合成官方櫃檯|untrusted|c7b8801d/);
    assert.doesNotMatch(JSON.stringify([logs,forwarded]),/capturePermit|62538ccb/i);
    return {job,tenant,lease,tasks:tasks.splice(0),writes:writes.splice(0),checks:checks.splice(0)};
  }
  const result=await run();
  return {...result,nextJob:async nextCapture=>{
    job={...job,id:randomUUID(),bookingId:randomUUID()};
    lease=randomUUID();facts.replyReference=randomUUID();capture=nextCapture;
    return run();
  }};
}

const trial={MOBILERUN_OA_TRIAL_ENABLED:'true'};
test('AC-952-OA-01 exact submitted text, full reference and scope use a single task write',async t=>{
  const digest=t.mock.method(crypto.subtle,'digest');
  const {job,tenant,lease,tasks,writes,checks}=await dispatch({flags:trial});
  assert.deepEqual(checks,[{p_tenant:tenant,p_lease:lease,p_job:job.id}]);
  assert.equal(digest.mock.callCount(),1);
  assert.equal(tasks.length,1);
  const line=tasks[0].split('\n').find(t=>t.startsWith('Verify the chat header and compose this exact message, then send once only: '));
  const text=JSON.parse(line.slice(line.indexOf(': ')+2));
  assert.ok(text.startsWith('預約識別碼：c7b8801d59\n\n預約日期：2030-05-20\n預約時間：08:30\n'));
  assert.deepEqual(writes,[['mobilerun_relay_record_submission',{p_tenant:tenant,p_lease:lease,p_job:job.id,p_task:'fixture-task',
    p_submission:{capturePermit:permit,bookingId:job.bookingId,destination:job.destination,eventKind:'created',replyReference:reference,
      displayCode:'c7b8801d59',bookingDate:'2030-05-20',startTime:'08:30',messageSha256:createHash('sha256').update(text,'utf8').digest('hex')}}]]);
  assert.doesNotMatch(JSON.stringify(writes),/合成會員|0900000000|測試項目|untrusted/);
});

test('AC-952-OA-02 cancellations, legacy and non-dedicated jobs retain record_task',async t=>{
  const digest=t.mock.method(crypto.subtle,'digest');
  for(const input of [{kind:'cancelled'},{ref:null},{frontdesk:false},{contact:false}]){
    const {job,tenant,lease,tasks,writes,checks}=await dispatch({...input,flags:trial});
    assert.deepEqual(checks,[]);
    assert.equal(digest.mock.callCount(),0);
    assert.equal(tasks.length,1);
    assert.deepEqual(writes,[['mobilerun_relay_worker',{p_tenant:tenant,p_action:'record_task',p_lease:lease,p_job:job.id,p_value:'fixture-task'}]]);
  }
});

test('AC-952-OA-03 no fallback submission after missing authority, malformed reference or ambiguous write',async()=>{
  for(const [input,attempts,expected] of [[{scenario:'denied'},0,'cancelled'],[{ref:'c7b8801d59'},0,'review'],
    [{scenario:'timeout'},1,'review'],[{scenario:'lost'},1,'review'],[{scenario:'revoked'},1,'review']]){
    const {tasks,writes}=await dispatch({...input,flags:trial});
    assert.equal(tasks.length,attempts);
    if(input.scenario==='lost'||input.scenario==='revoked')assert.equal(writes.shift()[0],'mobilerun_relay_record_submission');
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

test('AC-952-OA-05 only an explicit trial opt-in records submission evidence for a dedicated relay',async t=>{
  const digest=t.mock.method(crypto.subtle,'digest');
  for(const flags of [{},...['false','TRUE','1','true '].map(value=>({MOBILERUN_OA_TRIAL_ENABLED:value})),
    {MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:'true',MOBILERUN_OA_TRIAL_JUMP_ENABLED:'true'}]){
    const {job,tenant,lease,tasks,writes,checks}=await dispatch({flags});
    assert.deepEqual(checks,[]);
    assert.equal(digest.mock.callCount(),0);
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

test('AC-952-OA-06 unavailable or malformed capture permit never fingerprints or changes ordinary forwarding',async t=>{
  const digest=t.mock.method(crypto.subtle,'digest');
  const invalid=[null,false,true,'',' '+permit,permit+'\n',permit.toUpperCase(),permit.slice(0,10),[permit],{permit}];
  for(const input of [...invalid.map(capture=>({capture})),{scenario:'missing'},{scenario:'rpc-error'},{scenario:'unreachable'}]){
    const {job,tenant,lease,tasks,writes,checks}=await dispatch({...input,flags:trial});
    assert.equal(digest.mock.callCount(),0);
    assert.deepEqual(checks,[{p_tenant:tenant,p_lease:lease,p_job:job.id}]);
    assert.equal(tasks.length,1);
    assert.deepEqual(writes,[['mobilerun_relay_worker',{p_tenant:tenant,p_action:'record_task',p_lease:lease,p_job:job.id,p_value:'fixture-task'}]]);
  }
});

test('AC-952-OA-07 one worker and one chat cannot carry a permit to the next claimed booking',async t=>{
  const digest=t.mock.method(crypto.subtle,'digest');
  const first=await dispatch({flags:trial});
  const second=await first.nextJob(null);
  assert.equal(first.tenant,second.tenant);
  assert.equal(first.job.destination,second.job.destination);
  assert.notEqual(first.job.id,second.job.id);
  for(const {job,tenant,lease,tasks,writes,checks} of [first,second]){
    assert.deepEqual(checks,[{p_tenant:tenant,p_lease:lease,p_job:job.id}]);
    assert.equal(tasks.length,1);
    assert.equal(writes.length,1);
  }
  assert.equal(first.writes[0][1].p_submission.capturePermit,permit);
  assert.deepEqual(second.writes,[['mobilerun_relay_worker',{p_tenant:second.tenant,p_action:'record_task',
    p_lease:second.lease,p_job:second.job.id,p_value:'fixture-task'}]]);
  assert.equal(digest.mock.callCount(),1);
});


test('AC513-GROUP-01 normal group creation and cancellation forward once even with source capture enabled but no approved stable OA identity',async()=>{
 const flags={MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true'};
 for(const kind of ['created','cancelled']){
  const {tasks,writes}=await dispatch({group:true,kind,flags});
  assert.equal(tasks.length,1);assert.match(tasks[0],/合成一般群組/);
  assert.deepEqual(writes.map(([name,args])=>[name,args.p_action]),kind==='created'
   ?[['mobilerun_llm_source_worker','prepare'],['mobilerun_relay_worker','record_task']]
   :[['mobilerun_relay_worker','record_task']]);
 }
});

test('AC513-HANDOFF-01 only prepared new originals request a safe empty-editor handoff inside the one relay task',async()=>{
 const flags={MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true'};
 const {tasks,writes}=await dispatch({flags});
 assert.equal(tasks.length,1);
 const lines=tasks[0].split('\n'),handoff=lines.filter(line=>line.startsWith('After verifying the new outgoing bubble'));
 assert.equal(handoff.length,1);
 assert.ok(lines.indexOf(handoff[0])>lines.findIndex(line=>line.startsWith('Never send twice.')));
 assert.match(handoff[0],/same exact chat.*empty.*dismiss.*keyboard.*once/i);
 assert.match(handoff[0],/draft.*activity.*stop/i);
 assert.match(handoff[0],/empty composer.*focused by this task alone.*keyboard you opened.*visible.*dedicated hide-keyboard control/i);
 assert.match(handoff[0],/except for that one hide-keyboard action.*never.*button or other control/i);
 assert.match(handoff[0],/recheck.*same chat.*keyboard is hidden.*empty composer.*focused by this task/i);
 assert.match(handoff[0],/non-interactive blank chat background.*tap it once.*release focus.*do not retry/i);
 assert.match(handoff[0],/never.*Back.*message.*link.*button/i);
 assert.match(handoff[0],/keep the verified delivery outcome/i);
 assert.match(handoff[0],/no focused editor.*original.*visible/i);
 assert.match(handoff[0],/never.*send.*again/i);
 assert.deepEqual(writes.map(([name,args])=>[name,args.p_action]),[['mobilerun_llm_source_worker','prepare'],['mobilerun_relay_worker','record_task']]);
 for(const input of [{flags,kind:'cancelled'},{flags,ref:null},{flags,group:true},{flags,scenario:'prepare-error'},{flags,scenario:'prepare-invalid'},{}]){
  const ordinary=await dispatch(input);
  assert.equal(ordinary.tasks.length,1);
  assert.doesNotMatch(ordinary.tasks[0],/dismiss.*keyboard/i);
  assert.doesNotMatch(ordinary.tasks[0],/release focus|tap it once/i);
 }
 const blocked=await dispatch({flags,scenario:'denied'});
 assert.deepEqual(blocked.tasks,[]);
 const uncertain=await dispatch({flags,scenario:'timeout'});
 assert.equal(uncertain.tasks.length,1);
 assert.equal(uncertain.writes.at(-1)[1].p_status,'review');
});
