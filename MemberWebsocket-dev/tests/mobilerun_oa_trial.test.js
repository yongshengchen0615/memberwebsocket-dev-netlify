const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const {screen,native,nativeBatch}=require('./fixtures/mobilerun-native-quote.cjs');
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
const device='aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2';
const chat='合成櫃檯';
const permit=randomUUID(),lease=randomUUID(),reference=randomUUID();
const base={p_permit:permit,p_device:device},scope={...base,p_lease:lease};

// Real handler, phone, raw AndroidState parser, and worker-secret comparison.
// Only the database and HTTP transport are replaced with synthetic peers.
async function invoke({mode='observe',write,headers={},anonymous=false,env={},claim={},deviceChange,trialPermit=permit,nativeScreen,
  deny=0,fail=0,changed=false,finish,method='POST',cross=false,budget=null,elapsed={},landing,tapResult}={}){
  const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
  const {runOaTrial}=await import('../supabase/functions/mobilerun-booking-relay/oa-trial.mjs');
  const config={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
    MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',
    MOBILERUN_OA_TRIAL_ENABLED:'true',MOBILERUN_OA_TRIAL_CONFIRM_ENABLED:write,...env};
  const {sources:[{original}],row}=await nativeBatch(1,chat,[reference]);
  const expected=[{reference,messageSha256:createHash('sha256').update(original).digest('hex')}];
  const calls=[],reads=[],logs=[],trace=[];
  let live=0,handle,time=0;
  const rpc=async(name,args)=>{
    calls.push([name,{...args}]);
    trace.push(name.replace('mobilerun_oa_trial_',''));
    if(name==='mobilerun_oa_trial_begin')
      return {data:claim===null?null:{lease,chat,mode,references:[reference],...claim}};
    if(name==='mobilerun_oa_trial_live'){
      time+=elapsed['auth'+(++live)]??0;
      return {data:live!==deny};
    }
    if(name==='mobilerun_oa_trial_jump'){
      time+=elapsed.jump??0;
      return budget==='lost'?{error:{message:original}}:{data:budget};
    }
    if(name==='mobilerun_oa_trial_finish'){
      if(finish==='lost')return {error:{message:original}};
      return {data:finish??{matched:args.p_observed.length,confirmed:mode==='confirm'?args.p_observed.length:0,private:original}};
    }
    return {error:{message:'Unexpected RPC'}};
  };
  const fetchImpl=async(url,opts)=>{
    const ui=url.endsWith('/ui-state');
    reads.push({url,method:opts.method,body:opts.body,redirect:opts.redirect});
    const tap=url.endsWith('/tap');
    trace.push(ui?'screen':tap?'tap':'device');
    time+=elapsed[reads.length]??0;
    if(reads.length===fail)throw Error(original);
    if(tap)return tapResult===undefined?new Response(null,{status:204}):Response.json(tapResult);
    if(!ui)return Response.json({id:device,platform:'android',state:'ready',activeTaskId:null,...deviceChange?.(reads.length)});
    if(nativeScreen)return Response.json(nativeScreen());
    if(cross){
      if(reads.length<=4||landing==='unchanged')return Response.json(screen([row(0,2)],changed&&reads.length===4?'其他櫃檯':chat));
      const text=landing==='mismatch'?original+'乙':original;
      return Response.json(screen([native('chat_ui_row_text_message','',[380,180,1060,565],[
        native('chat_ui_message_text',text,[400,182,1040,562])],{contentDescription:text})],
        landing==='moved'&&reads.length===10?'其他櫃檯':chat));
    }
    const outgoing=native('chat_ui_row_text_message','',[380,180,1060,245],[
      native('chat_ui_message_text',original,[400,182,1040,242])]);
    return Response.json(screen([outgoing,row(0,1)],changed&&reads.length===4?'其他櫃檯':chat));
  };
  const log=(...args)=>logs.push(args);
  require('node:vm').runInNewContext(script,{
    Deno:{env:{get:k=>config[k]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:log,warn:log,error:log,log},
    createClient:()=>({rpc}),runOaTrial,mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl,now:()=>time}),
    handleRelayWebhook:()=>{log('webhook');return new Response();},
  });
  const req=new Request('https://fixture.invalid/relay?mode=confirm',{method,headers:{
    ...(anonymous?{}:{'x-relay-worker':'synthetic-worker'}),'x-oa-trial-permit':trialPermit,...headers},
    ...(method==='POST'?{body:JSON.stringify({mode:'confirm',jump:true,point:{x:1,y:2},p_allow_confirm:true,p_observed:[{reference}],deviceId:randomUUID()})}:{})});
  const response=await handle(req),body=await response.text();
  assert.deepEqual(logs,[]);
  assert.doesNotMatch(body,/合成|0900000000|預約|synthetic|mock|[0-9a-f]{8}/);
  return {status:response.status,body,calls,reads,expected,trace};
}

test('AC-952-OA-EDGE-01 default off and isolated from callbacks, relay work and retired diagnostics',async()=>{
  for(const [opts,status] of [
    [{env:{MOBILERUN_OA_TRIAL_ENABLED:undefined}},404],[{env:{MOBILERUN_RELAY_ENABLED:'false'}},404],
    [{env:{SUPABASE_URL:'https://other.invalid'}},404],[{method:'GET'},405],
    [{anonymous:true},401],[{headers:{'x-relay-worker':'untrusted'}},401],
    [{headers:{'x-relay-native-proof':permit}},410],[{headers:{'x-mobilerun-signature':'unused'}},400],
    [{headers:{'x-mobilerun-timestamp':'1'}},400],
    [{headers:{'x-oa-trial-permit':''}},409],[{headers:{'x-oa-trial-permit':permit+','+permit}},409],
  ]){
    const result=await invoke(opts);
    assert.equal(result.status,status,JSON.stringify(opts));
    assert.deepEqual([result.calls,result.reads,result.body],[[],[],'']);
  }
});

test('AC-952-OA-EDGE-02 server-only scope, two GET readings, recheck authority at every boundary and return counts only',async()=>{
  for(const [mode,write] of [['observe',undefined],['observe','true'],['confirm','true']]){
    const {status,body,calls,reads,expected,trace}=await invoke({mode,write});
    assert.equal(status,200);
    assert.deepEqual(JSON.parse(body),{matched:1,confirmed:mode==='confirm'?1:0});
    assert.deepEqual(trace,['begin','live','device','live','screen','live','device','live','screen','live','device','live','finish']);
    assert.deepEqual(reads,['','/ui-state','','/ui-state',''].map(path=>({
      url:'https://api.mobilerun.ai/v1/devices/'+device+path,method:'GET',redirect:'error',body:undefined,
    })));
    assert.deepEqual(calls[0],['mobilerun_oa_trial_begin',{...base,p_allow_confirm:write==='true'}]);
    for(const call of calls.slice(1,-1))assert.deepEqual(call,['mobilerun_oa_trial_live',scope]);
    assert.deepEqual(calls.at(-1),['mobilerun_oa_trial_finish',{...scope,p_observed:expected}]);
  }
});

test('AC-952-OA-EDGE-03 no reads when unavailable, malformed or missing additional confirmation switch',async()=>{
  for(const opts of [{claim:null},{claim:{lease:null}},{mode:'confirm'},{mode:'confirm',write:'1'},{mode:'unknown'},
    {claim:{chat:''}},{claim:{references:[]}},{claim:{references:[reference,reference]}},
    {claim:{references:['bad']}},{claim:{references:Array.from({length:11},()=>randomUUID())}},
    {env:{MOBILERUN_API_KEY:undefined}}]){
    const {status,reads,calls}=await invoke(opts);
    assert.ok(status>=400);
    assert.deepEqual(reads,[]);
    if(opts.claim===null||opts.claim?.lease===null)assert.equal(calls.length,1);
    else assert.deepEqual(calls.slice(1),[['mobilerun_oa_trial_finish',{...scope,p_observed:[]}]]);
  }
});

test('AC-952-OA-EDGE-04 revoked scope, changed screen, busy phone or transport failure never submits observations',async()=>{
  const cases=[{changed:true,limit:5}];
  for(let n=1;n<=6;n++){
    cases.push({deny:n,limit:n-1});
    if(n<=5)cases.push({fail:n,limit:n});
  }
  for(const change of [{activeTaskId:undefined},{activeTaskId:''},{activeTaskId:'busy'},{state:'stopped'},
    {id:randomUUID()},{platform:'ios'}]){
    for(const limit of [1,3,5])cases.push({deviceChange:n=>n===limit?change:{},limit});
  }
  for(const opts of cases){
    const {status,reads,calls,body}=await invoke({...opts,mode:'confirm',write:'true'});
    assert.equal(reads.length,opts.limit);
    assert.deepEqual(calls.filter(([name])=>name.endsWith('_finish')),[['mobilerun_oa_trial_finish',{...scope,p_observed:[]}]]);
    if(opts.changed)assert.deepEqual(JSON.parse(body),{matched:0,confirmed:0});
    else assert.ok(status>=400);
  }
});

test('AC-952-OA-EDGE-05 never retry an uncertain finish, never pass through unexpected response data',async()=>{
  for(const finish of ['lost',{matched:2,confirmed:0},{matched:1,confirmed:1},{matched:0,confirmed:-1},{matched:'1',confirmed:0}]){
    const {status,body,calls}=await invoke({finish});
    assert.ok(status>=400);
    assert.equal(body,'');
    assert.equal(calls.filter(([name])=>name.endsWith('_finish')).length,1);
  }
});

test('AC-952-OA-EDGE-06 phone adapter itself requires explicit permission even outside the HTTP worker',async()=>{
  const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
  let requests=0;
  const phone=mobilerunPhone({deviceId:device,key:'mock',fetchImpl:async()=>{requests++;throw Error('unexpected');}});
  for(const invalid of [false,null,undefined,1,'true']){
    await assert.rejects(phone.observeOaPair(chat,[reference],async()=>invalid),/TRIAL_SCOPE_INACTIVE/);
  }
  assert.equal(requests,0);
});

const jump={env:{MOBILERUN_OA_TRIAL_JUMP_ENABLED:'true'},cross:true,budget:30000};
test('AC-952-OA-EDGE-07 only the exact off-screen original can be reached once with independent authorization',async()=>{
  for(const mode of ['observe','confirm']){
    const {status,body,calls,reads,expected,trace}=await invoke({...jump,mode,write:mode==='confirm'?'true':undefined});
    assert.equal(status,200);
    assert.deepEqual(JSON.parse(body),{matched:1,confirmed:mode==='confirm'?1:0});
    const pair=['live','device','live','screen','live','device','live','screen','live','device'];
    assert.deepEqual(trace,['begin',...pair,'jump','live','tap',...pair,'live','finish']);
    assert.deepEqual(calls.filter(([name])=>name.endsWith('_jump')),[['mobilerun_oa_trial_jump',{...scope,p_source:expected[0]}]]);
    assert.deepEqual(calls.at(-1),['mobilerun_oa_trial_finish',{...scope,p_observed:expected}]);
    assert.deepEqual(reads.filter(r=>r.method!=='GET'),[{url:'https://api.mobilerun.ai/v1/devices/'+device+'/tap',
      method:'POST',body:JSON.stringify({x:340,y:667}),redirect:'error'}]);
  }
});

test('AC-952-OA-EDGE-08 no navigation for same screen, missing switch, multiple jobs, changed UI or stale target',async()=>{
  for(const opts of [{cross:false},{env:{}},{env:{MOBILERUN_OA_TRIAL_JUMP_ENABLED:'1'}},
    {claim:{references:[reference,randomUUID()]}},{changed:true},{elapsed:{4:2000}},{elapsed:{5:2000}}]){
    const {reads,calls}=await invoke({...jump,...opts});
    assert.equal(reads.length,5);
    assert.ok(!calls.some(([name])=>name.endsWith('_jump')));
    assert.equal(calls.at(-1)[1].p_observed.length,opts.cross===false?1:0);
  }
});

test('AC-952-OA-EDGE-09 require fresh scope and bounded integer time left after reserve round trip and final live check',async()=>{
  for(const opts of [{budget:null},{budget:'lost'},{budget:22999},{budget:'30000'},{budget:true},{budget:27000.2},
    {budget:45001},{elapsed:{jump:2000}},{elapsed:{jump:1000,auth6:1000}},{elapsed:{jump:-1}},
    {budget:23100,elapsed:{jump:50,auth6:51}},{deny:6}]){
    const {reads,calls}=await invoke({...jump,...opts});
    assert.equal(reads.length,5,JSON.stringify(opts));
    assert.equal(calls.filter(([name])=>name.endsWith('_jump')).length,1);
    assert.deepEqual(calls.at(-1),['mobilerun_oa_trial_finish',{...scope,p_observed:[]}]);
  }
  const boundary=await invoke({...jump,budget:23100,elapsed:{jump:50,auth6:50,4:1899}});
  assert.equal(boundary.reads.length,11);
  assert.equal(boundary.calls.at(-1)[1].p_observed.length,1);
});

test('AC-952-OA-EDGE-10 no repeat or positive proof after uncertain tap, revocation, timeout or unstable landing',async()=>{
  const cases=[{tapResult:{success:false},limit:6},{elapsed:{6:30000},limit:6},{elapsed:{11:30000},limit:11},
    {landing:'unchanged'},{landing:'mismatch'},{landing:'moved'}];
  for(let n=6;n<=11;n++)cases.push({fail:n,limit:n},{deny:n+1,limit:n});
  for(const n of [7,9,11])cases.push({deviceChange:i=>i===n?{activeTaskId:'busy'}:{},limit:n});
  for(const opts of cases){
    const {reads,calls}=await invoke({...jump,...opts,mode:'confirm',write:'true'});
    assert.equal(reads.length,opts.limit??11,JSON.stringify(opts));
    assert.equal(reads.filter(r=>r.method!=='GET').length,1);
    assert.equal(calls.filter(([name])=>name.endsWith('_jump')).length,1);
    assert.deepEqual(calls.filter(([name])=>name.endsWith('_finish')),[['mobilerun_oa_trial_finish',{...scope,p_observed:[]}]]);
  }
});

for (const [first,unanswered,title] of [
  [1,2,'AC-952-OA-EDGE-11 interleaved A/B/C: native replies B then A never select latest C or a plain confirmation'],
  [2,1,'AC-952-OA-EDGE-12 interleaved A/B/C: C then A then repeated C, leave B pending'],
]) test(title,async()=>{
  const {deliver}=await import('../supabase/functions/booking-line-notifications/delivery.ts');
  // Same visible contact, time and service. Only the tenth display digit differs.
  const {sources,row}=await nativeBatch(3,chat);
  const jobs=sources.map(({reference,original},i)=>({
    proof:{reference,messageSha256:createHash('sha256').update(original).digest('hex')},
    recipient:'U'+'abc'[i].repeat(32),noticeId:randomUUID(),status:'pending',
  }));
  const text=(position,value,sent=false)=>{
    const x=sent?380:10,y=200+position*205;
    return native('chat_ui_row_text_message','',[x,y,x+670,y+198],[
      native('chat_ui_message_text',value,[x+10,y+4,x+650,y+190])]);
  };
  const page=stage=>()=>{
    const unrelated=row(0,7,'已安排好');
    unrelated.children[0].children[0].text=unrelated.children[1].contentDescription='請問有停車位嗎？';
    return screen([
      text(0,sources[0].original,true),text(1,'今天有營業嗎？'),
      text(2,sources[1].original,true),text(3,'請稍候'),
      text(4,sources[2].original,true),text(5,first===2?'預約成功':'確認預約'),
      ...(stage>=1?[row(first,6,'已幫您登記')]:[]),unrelated,
      ...(stage>=2?[row(0,8,'預約成功')]:[]),stage===3?row(first,9,'預約成功'):text(9,'已經確認'),
    ],chat);
  };

  // Each member has a separate scope. The real handler reads two fresh trees;
  // RPC grants, consumed-permit responses and the notification outbox are
  // test doubles. Assert exact observations before modeling a member dispatch.
  const sent=[];
  const statuses=()=>jobs.map(job=>job.status);
  async function phase(stage,index,mode,expected){
    const trialPermit=randomUUID(),claim={lease:randomUUID(),references:[jobs[index].proof.reference]};
    const options={mode,trialPermit,claim,nativeScreen:page(stage),write:mode==='confirm'?'true':undefined};
    const {calls,reads,status,body}=await invoke(options);
    assert.equal(status,200);
    assert.equal(reads.filter(r=>r.url.endsWith('/ui-state')).length,2);
    assert.ok(reads.every(r=>r.method==='GET'));
    assert.deepEqual(calls.filter(([name])=>name.endsWith('_finish')),[
      ['mobilerun_oa_trial_finish',{p_permit:trialPermit,p_device:device,p_lease:claim.lease,p_observed:expected}],
    ]);
    assert.deepEqual(JSON.parse(body),{matched:expected.length,confirmed:mode==='confirm'?expected.length:0});
    if(mode!=='confirm')return;
    const replay=await invoke({...options,claim:null});
    assert.equal(replay.status,409);
    assert.deepEqual(replay.reads,[]);
    assert.deepEqual(replay.calls,[calls[0]]);
    const [proof]=calls.at(-1)[1].p_observed;
    const job=jobs.find(j=>j.proof.reference===proof.reference);
    assert.equal(job.status,'pending');
    job.status='confirmed';
    const result=await deliver({id:job.noticeId,channel:'member',recipient:job.recipient,attempt_count:1,
      message_text:'【預約確認】\n預約日期：2030-01-20\n預約時間：12:20'},'synthetic',async(_,opts)=>{
      const {to,messages}=JSON.parse(opts.body);
      sent.push({to,count:messages.length,key:new Headers(opts.headers).get('X-Line-Retry-Key')});
      return Response.json({});
    });
    assert.equal(result.accepted,true);
    return options;
  }
  for(const i of [0,1,2])await phase(0,i,'observe',[]);
  await phase(1,0,'observe',[]);
  await phase(1,unanswered,'observe',[]);
  await phase(1,first,'observe',[jobs[first].proof]);
  assert.deepEqual(sent,[]);
  assert.deepEqual(statuses(),['pending','pending','pending']);
  const consumed=await phase(1,first,'confirm',[jobs[first].proof]);
  assert.deepEqual(statuses(),first===1?['pending','confirmed','pending']:['pending','pending','confirmed']);
  await phase(2,unanswered,'observe',[]);
  await phase(2,0,'observe',[jobs[0].proof]);
  await phase(2,0,'confirm',[jobs[0].proof]);
  if(first===2){
    // A fresh scan for B sees the duplicate native quote of C. A spent
    // authorization for C must fail even if the screen has changed.
    await phase(3,unanswered,'observe',[]);
    const duplicate=await invoke({...consumed,nativeScreen:page(3),claim:null});
    assert.equal(duplicate.status,409);
    assert.deepEqual(duplicate.reads,[]);
    assert.equal(duplicate.calls.length,1);
  }
  assert.deepEqual(statuses(),first===1?['confirmed','confirmed','pending']:['confirmed','pending','confirmed']);
  assert.deepEqual(sent,[first,0].map(i=>({to:jobs[i].recipient,count:1,key:jobs[i].noticeId})));
});
