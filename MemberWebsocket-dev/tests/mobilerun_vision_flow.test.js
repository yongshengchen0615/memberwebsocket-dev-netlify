const {test}=require('node:test');
const assert=require('node:assert/strict');
const root='../supabase/functions/mobilerun-booking-relay/';
const reference='10aabbcc-1234-4f00-8000-001122334455',bookingCode='10aabbcc12',chat='測試櫃檯';
const jobId='d1234567-1234-4234-8234-123456789012',taskId='b1234567-1234-4234-8234-123456789012';
const scanId='c1234567-1234-4234-8234-123456789012',deviceId='a1234567-1234-4234-8234-123456789012';
const msg='a'.repeat(64),ownerId='fixture',lease='fixture-lease';
const original={bookingCode,source:'outgoing_original',intent:'uncertain',replyText:''};
const quote={bookingCode,source:'incoming_quote',intent:'confirmed',replyText:'好的，幫您訂好了'};
const snapshot={phase:'owned',enabled:true,queued:0,externalReadyOwner:false},device={state:'ready',busy:false};
const ticket={jobId,taskId,chat,reference,transportReference:'TEST-D123456712344234',bookingDate:'2099-01-01',
 startTime:'09:00',jobCreatedAt:'2026-12-28T17:19:00Z',jobSentAt:'2026-12-28T17:21:09Z',
 terminalWitness:true,terminalObservedAt:'2026-12-28T17:21:08Z'};
async function trial(){
 const {createLineVision}=await import(root+'vision-worker.mjs');
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import(root+'source-worker.mjs');
 const {createLlmScanRunner}=await import(root+'scan-worker.mjs');
 const h={images:0,model:0,nav:0,finish:[],notices:0,logged:[],events:[],time:45000,idle:true,active:true,
  screen:'chat',title:chat,foreground:'line',observations:[original],witness:true,verified:true,accept:true,source:ticket};
 const phone={
  verifyVisionIdle:async auth=>h.idle&&await auth(),visionForeground:async auth=>{
   assert.ok(await auth());h.afterForeground?.();
   return h.foreground===null?null:{state:h.foreground,keyboardVisible:h.foreground==='line'||h.keyboard===true,keyboardTopRatio:h.top};
  },
  readProviderSubmissionCorroboration:async (s,auth)=>await auth()&&s.taskId===taskId&&s.destination===chat&&s.reference===ticket.transportReference&&
   s.replyReference===reference&&s.ownerId===ownerId&&s.terminalWitness===true&&h.verified?{reference,messageSha256:msg}:null,
  submitConfiguredNavigation:async(_s,auth)=>{if(await auth())h.nav++;return 'nav-1';},
  inspectConfiguredNavigation:async()=>({state:'ready'})
 };
 h.phone=phone;
 const vision=createLineVision({phone,deviceId,key:'phone-fixture',apiKey:'vision-fixture',origin:async()=>h.source,
  onDiagnostic:e=>h.logged.push(e),capture:async opts=>{
   h.images++;h.cut=opts.keyboardTopRatio;assert.equal(opts.privacyCrop,true);assert.equal(opts.key,'phone-fixture');assert.equal(opts.deviceId,deviceId);
   h.afterCapture?.();return {dataUrl:'data:image/png;base64,fixture',width:720,height:1240};
  },read:async opts=>{
   h.model++;assert.equal(opts.apiKey,'vision-fixture');assert.ok(!JSON.stringify(opts).includes(bookingCode));
   h.afterRead?.();if(h.error)throw Error(h.error);
   return {screen:h.screen,chatTitle:h.title,observations:h.observations,keyboardVisible:true,responseId:'resp_12345678_'+h.model};
  }});
 const s=createLlmSourceCapture({phone,reader:vision,recordWitness:async()=>h.witness,call:async (action,l,j,t,r,m,c)=>{
  if(action==='scope')return h.active?{chat,reference,remainingMs:h.time}:null;
  if(action==='seal'){assert.equal(m,msg);h.seal=c;return true;}return false;
 }});
 h.send=()=>s.sealSource(lease,jobId,taskId,{chat,reference:ticket.transportReference,displayCode:bookingCode,messageSha256:msg},snapshot);
 const recovery=createLlmPreparedRecovery({phone,reader:vision,ownerId,call:async (action,l,j,t,r,m,c)=>{
  if(['claim','scope'].includes(action))return {...ticket,remainingMs:h.time,canNavigate:true,navTaskId:h.nav?'nav-1':null};
  if(action==='seal')h.seal=c;
  return true;
 }});
 h.recover=()=>recovery.tick({lease,snapshot,device});
 const runner=createLlmScanRunner({phone,ownerId,reader:vision,dispatchNotice:async()=>h.notices++,
  call:async(action,l,id,task,intent,rh,mh,ch)=>{
   h.events.push(action);
   if(action==='scope')return h.active&&h.row?{...h.row,remainingMs:h.time}:null;
   if(action==='claim')return h.row={scanId,reference,chat,remainingMs:h.time,expiresAt:'2099-01-01T00:00:00Z',
    conversationSha256:h.seal,status:'claimed',taskId:null,navTaskId:null};
   if(action==='bind_navigation'){h.row.status='navigating';h.row.navTaskId=task;return true;}
   if(action==='complete_navigation'){h.row.status='claimed';return {...h.row};}
   if(action==='bind'){h.binding={task,rh};h.row.status='running';h.row.taskId=task;h.afterBind?.();return true;}
   if(action==='finish'){h.finish.push({task,intent,rh,mh,ch});return h.accept;}
   return action==='discard';
  }});
 h.scan=(snap=snapshot)=>runner.tick({lease,snapshot:snap,device});
 return h;
}
test('AC513-VFLOW-01: visible keyboard does not block the witnessed source or GPT quote, finish binds one original and one dispatch',async()=>{
 const h=await trial();assert.equal(await h.send(),true);assert.match(h.seal,/^[a-f0-9]{64}$/);
 h.observations=[{...quote,bookingCode:'1111111111'},quote];
 assert.equal(await h.scan(),'llm_scan_confirmed');assert.equal(h.finish.length,1);assert.equal(h.notices,1);
 assert.match(h.binding.task,/^vision-[a-f0-9]{64}$/);assert.match(h.binding.rh,/^[a-f0-9]{64}$/);
 assert.deepEqual(h.finish[0],{...h.binding,intent:'confirmed',mh:msg,ch:h.seal});
 assert.equal(h.images,2);assert.equal(h.model,2);assert.equal(h.nav,0);
 assert.doesNotMatch(JSON.stringify(h.logged),/resp_|10aabbcc|測試|fixture|幫您/);
});
test('AC513-VFLOW-02: mismatches, conflicts and rejected writes never notify',async()=>{
 for(const change of [{observations:[original]},{observations:[quote,quote]},{observations:[quote,{...quote,intent:'not_confirmed'}]},
  {observations:[{...quote,bookingCode:'abcdef1234'}]},{title:'其他店'},{source:{...ticket,terminalWitness:false}},
  {source:{...ticket,reference:jobId}},{verified:false},{seal:'e'.repeat(64)},{screen:'other'},{idle:false},
  {afterRead:'revoke'},{afterBind:'revoke'},{error:'sensitive fixture'},{accept:false},{time:5010}]){
  const h=await trial();assert.ok(await h.send());Object.assign(h,{observations:[quote]},change);
  for(const k of ['afterRead','afterBind'])if(h[k])h[k]=()=>{h.active=false;};
  await h.scan();assert.equal(h.notices,0,JSON.stringify(change));assert.equal(h.finish.length,change.accept===false?1:0);
  assert.doesNotMatch(JSON.stringify(h.logged),/sensitive|fixture|幫您/);
 }
 for(const intent of ['uncertain','not_confirmed']){
  const h=await trial();assert.ok(await h.send());h.observations=[{...quote,intent}];await h.scan();
  assert.equal(h.notices,0);assert.ok(h.finish.every(x=>x.intent===intent&&x.mh==null));
 }
});
test('AC513-VFLOW-03: authenticated handoff survives UI timeout, failed or external handoffs cannot send pixels',async()=>{
 const h=await trial();h.foreground=null;assert.equal(await h.send(),true);assert.equal(h.model,1);
 for(const change of [{witness:false},{idle:false},{afterCapture:'revoke'},{foreground:'other'},{time:4000}]){
  const x=await trial();Object.assign(x,change);if(x.afterCapture)x.afterCapture=()=>{x.active=false;};
  assert.equal(await x.send(),false);assert.equal(x.model,0);
 }
 const ext=await trial();await ext.scan({...snapshot,externalReadyOwner:true});assert.equal(ext.images,0);assert.equal(ext.nav,0);
 const quota=await trial();quota.error='vision_quota';assert.equal(await quota.send(),false);assert.equal(quota.model,1);
 assert.ok(quota.logged.some(x=>x.reason==='vision_quota'));
});
test('AC513-VFLOW-04: managed cold navigation uses a new image only after navigation completes',async()=>{
 for(const mode of ['recover','scan']){
  const h=await trial();
  if(mode==='scan'){assert.ok(await h.send());h.observations=[quote];}
  h.foreground='launcher';const before=h.images;
  assert.match(await h[mode](),/navigation_submitted$/);assert.equal(h.images,before);assert.equal(h.nav,1);
  h.foreground='line';assert.match(await h[mode](),/source_recovered|scan_confirmed/);
  assert.equal(h.images,before+1);assert.equal(h.nav,1);
 }
});
test('AC513-VFLOW-05: cold foreground timeout cannot leak a screen and can use one managed navigation',async()=>{
 for(const mode of ['recover','scan']){
  const h=await trial();
  if(mode==='scan'){assert.ok(await h.send());h.observations=[quote];}
  h.foreground=null;const before=h.images;
  assert.match(await h[mode](),/navigation_submitted$/);
  assert.equal(h.images,before);assert.equal(h.nav,1);
  assert.match(await h[mode](),/source_recovered|scan_confirmed/);
  assert.equal(h.images,before+1);assert.equal(h.nav,1);
 }
});
test('AC513-VFLOW-06: the TEST edge uses the direct Mobilerun reader across send, recovery and scan',()=>{
 const {readFileSync}=require('node:fs');
 const source=readFileSync(require('node:path').resolve(__dirname,root,'index.ts'),'utf8');
 assert.doesNotMatch(source,/OPENAI_API_KEY|createLineVision|gpt-vision|vision-worker/);
 assert.match(source,/createDirectLineReader/);
 assert.match(source,/mobilerun_llm_vision_source/);
 for(const factory of ['createLlmSourceCapture','createLlmPreparedRecovery','createLlmScanRunner'])
   assert.ok(source.includes(factory+'({phone,reader,'));
});
test('AC513-VFLOW-07: block pixels from other chats and verify idle and budget before navigation',async()=>{
 for(const foreground of ['different_room','unknown_room','launcher',null]){
  const h=await trial();h.foreground=foreground;h.time=18000;
  assert.equal(await h.recover(),null);assert.equal(h.nav,0);assert.equal(h.images,0);
  h.time=44000;h.afterForeground=()=>{h.idle=false;};
  assert.equal(await h.recover(),null);assert.equal(h.nav,0);assert.equal(h.images,0);
  h.idle=true;h.afterForeground=null;
  assert.equal(await h.recover(),'llm_recovery_navigation_submitted');assert.equal(h.nav,1);assert.equal(h.images,0);
 }
 const x=await trial();x.foreground='different_room';assert.equal(await x.send(),false);assert.equal(x.images,0);
 const y=await trial();y.top=.59;assert.ok(await y.send());assert.equal(y.cut,.59);
});
test('AC513-VFLOW-08: signed TEST request alone wires one direct reader even if a screenshot credential is present',async()=>{
 const {readFileSync}=require('node:fs'),{resolve}=require('node:path');
 const source=readFileSync(resolve(__dirname,root,'index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
  MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'worker-fixture',MOBILERUN_API_KEY:'phone-fixture',
  MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:'true',
  MOBILERUN_RELAY_OWNER_ID:ownerId,OPENAI_API_KEY:'vision-fixture'};
 const requests=[],readers=[],logs=[],envReads=[];
 let serve,options;
 const db={rpc:async(name,args)=>{
  requests.push({name,args});
  if(name==='mobilerun_relay_next_work')return {data:{tenantId:'tenant'}};
  if(name==='mobilerun_llm_vision_source')return {data:ticket};
  throw Error('unexpected RPC');
 }};
 const wire=x=>{readers.push(x.reader);return {};};
 const reader={kind:'mobilerun'};
 require('node:vm').runInNewContext(script,{
  Deno:{env:{get:key=>{envReads.push(key);return env[key];}},serve:fn=>{serve=fn;}},Response,crypto,TextEncoder,console:{info:v=>logs.push(v),warn:v=>logs.push(v),error:v=>logs.push(v)},
  MOBILERUN_TEST_DEVICE_ID:deviceId,createClient:()=>db,relayTick:async()=>{},mobilerunPhone:()=>({}),
  createLlmSourceCapture:wire,createLlmScanRunner:wire,createLlmPreparedRecovery:wire,
  createDirectLineReader:opts=>{options=opts;return reader;}
 });
 const run=key=>serve(new Request('https://test.invalid/relay',{method:'POST',headers:{'x-relay-worker':key}}));
 assert.equal((await run('wrong')).status,401);assert.equal(requests.length,0);
 const result=await run(env.MOBILERUN_RELAY_WORKER_SECRET);
 assert.equal(result.status,204);assert.equal(await result.text(),'');assert.equal(readers.length,3);
 assert.ok(readers.every(v=>v===reader));assert.equal(options.apiKey,undefined);
 assert.equal(options.key,undefined);assert.equal(options.deviceId,deviceId);
 assert.ok(!envReads.includes('OPENAI_API_KEY'));assert.equal(await options.origin(lease,scanId),ticket);
 assert.deepEqual({...requests[1].args},{p_tenant:'tenant',p_lease:lease,p_device:deviceId,p_scan:scanId});
 assert.doesNotMatch(JSON.stringify([requests,logs]),/vision-fixture|phone-fixture/);
});
test('AC513-VFLOW-09: external ownership only inspects an already bound legacy task, never claims or takes a screenshot',async()=>{
 const {createLlmScanRunner}=await import(root+'scan-worker.mjs');
 const {relayTextSha256}=await import(root+'display-reference.mjs');
 const replyText=quote.replyText,replySha256=await relayTextSha256(replyText);
 let current=null,inspection=0;const calls=[];
 const runner=createLlmScanRunner({ownerId,reader:{},call:async action=>{calls.push(action);return current;},
  phone:{observeConfiguredReplyCandidates:async()=>[{source:'native_quote_preview',reference,replyText}],
   inspectSemanticModel:async()=>{inspection++;return {state:'completed',intent:'not_confirmed',bookingCode,replySha256};}}});
 const tick=()=>runner.tick({lease,snapshot:{...snapshot,externalReadyOwner:true},device});
 assert.equal(await tick(),null);assert.deepEqual(calls,['scope']);
 current={scanId,chat,reference,status:'running',taskId,remainingMs:44000,expiresAt:'2099-01-01T00:00:00Z',conversationSha256:msg};
 await tick();assert.equal(inspection,1);assert.deepEqual(calls,['scope','scope','finish']);
});

test('AC513-VFLOW-10: an omitted title and a keyboard can recover via the authorized chat handoff',async()=>{
 const h=await trial();h.foreground='unknown_room';h.keyboard=true;
 assert.ok(await h.send());h.observations=[quote];
 assert.equal(await h.scan(),'llm_navigation_submitted');assert.equal(h.images,1);
 assert.equal(await h.scan(),'llm_scan_confirmed');assert.equal(h.images,2);assert.equal(h.notices,1);
});

test('AC513-VFLOW-11: recovery accepts a message-only handoff but never treats it as evidence of the room, original or reply',async()=>{
 const {mobilerunPhone}=await import(root+'phone.mjs');
 const {native,screen}=require('./fixtures/mobilerun-native-quote.cjs');
 for(const scenario of ['ok','wrong-task-chat','draft','wrong-screen','no-code']){
  const h=await trial();let nav,inspected=0;
  const adapter=mobilerunPhone({key:'fixture',deviceId,fetchImpl:async(url,options)=>{
   if(url.endsWith('/tasks')){
    assert.equal(options.method,'POST');nav=JSON.parse(options.body);h.nav++;return Response.json({id:'nav-1'});
   }
   if(url.endsWith('/tasks/nav-1')){
    inspected++;
    return Response.json({task:{id:'nav-1',ownerId,deviceId,task:nav.task,source:'api',terminal:true,
     status:'completed',succeeded:true,output:null,message:'outcome: ready\nchat: '+(scenario==='wrong-task-chat'?'另一房':chat)}});
   }
   assert.ok(url.endsWith('/ui-state?filter=true'));
   if(!nav)return Response.json({phone_state:{keyboardVisible:false,isEditable:false,packageName:'com.android.launcher3'}});
   const input=native('chat_input',scenario==='draft'?'未送出草稿':'',[90,1320,900,1430],[],{className:'android.widget.EditText'});
   return Response.json(screen([input],chat));
  }});
  for(const key of ['visionForeground','submitConfiguredNavigation','inspectConfiguredNavigation'])h.phone[key]=adapter[key];
  h.observations=scenario==='no-code'?[]:[quote];
  if(scenario==='wrong-screen')h.title='另一房';
  assert.equal(await h.recover(),'llm_recovery_navigation_submitted');
  assert.equal(h.images,0);assert.equal(h.model,0);
  const outcome=await h.recover();
  assert.equal(inspected,1);assert.equal(h.nav,1);assert.equal(h.notices,0);
  assert.equal(h.images,['draft','wrong-task-chat'].includes(scenario)?0:1);
  assert.equal(h.model,h.images);
  if(scenario==='draft')assert.deepEqual(h.logged,[{stage:'screenshot',reason:'foreground_input'}]);
  assert.doesNotMatch(JSON.stringify(h.logged),/另一房|未送出草稿|測試櫃檯|幫您/);
  if(scenario==='ok'){
   assert.equal(outcome,'llm_source_recovered');
   assert.equal(await h.scan(),'llm_scan_confirmed');assert.equal(h.images,2);assert.equal(h.notices,1);
  }else{assert.equal(outcome,null);assert.equal(h.seal,undefined);}
 }
});
