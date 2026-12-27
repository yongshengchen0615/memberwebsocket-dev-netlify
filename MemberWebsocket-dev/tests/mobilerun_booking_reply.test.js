const test=require('node:test'),assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/reply.mjs');
const a='c7b8801d-5970-4fbe-a53d-77a82d019e61',b='d7b8801d-5970-4fbe-a53d-77a82d019e61',c='e7b8801d-5970-4fbe-a53d-77a82d019e61';
const anchor=(ref,over={})=>({jumpAction:'native_quote',chatAfterJump:'合成櫃檯',originalOutgoing:true,
 originalReferenceLine:'預約識別碼：'+ref,...over});
const candidate=(ref=a,over={})=>({reference:ref,quoteObserved:true,inbound:true,originalCreated:true,
 anchor:anchor(ref),classification:'success',replyText:'幫您安排好了',...over});
const scope={chat:'合成櫃檯',references:[a,b]};
test('only exact inbound quoted new booking with in-scope reference and affirmative semantics can advance',async()=>{
 const {verifiedReplyDecisions}=await load();
 const result=verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(),candidate(b,{replyText:'時段已幫您保留'})]});
 assert.deepEqual(result,[{reference:a,decision:'success'},{reference:b,decision:'success'}]);
 // No personal identity lookup: all other members of the configured room are trusted.
 assert.deepEqual(verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,{replyText:'已經幫客人完成登記囉'})]}),[{reference:a,decision:'success'}]);
});
test('unquoted, outgoing, wrong room, wrong shop and cancellation quote are ignored before classification',async()=>{
 const {verifiedReplyDecisions}=await load();
 const val={outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,{quoteObserved:false}),candidate(b,{inbound:false}),candidate(c),candidate(a,{originalCreated:false})]};
 assert.deepEqual(verifiedReplyDecisions(scope,val),[]);
 assert.deepEqual(verifiedReplyDecisions(scope,{...val,chat:'另一群',observations:[candidate()]}),[]);
 assert.deepEqual(verifiedReplyDecisions(scope,{...val,chatUnique:false,observations:[candidate()]}),[]);
});
test('model success claim never overrides explicit non-success or ambiguity and competing replies are not auto-confirmed',async()=>{
 const {verifiedReplyDecisions}=await load();
 for(const replyText of ['收到','OK','這筆不成功','預約失敗','這筆未成立','這筆沒約成功','not confirmed yet','not booked','這筆還未預約成功','這筆未成功','沒有預約成功','這單沒有登記','還沒有確認','這筆不能確認','這筆未確認','尚未預約成功','已登記嗎？','如果有空就幫你登記','幫您詢問','取消預約','客滿','改成10:30','尚未完成登記','晚點通知您']){
  assert.deepEqual(verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,{replyText})]}),[{reference:a,decision:'review'}],replyText);
 }
 assert.deepEqual(verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(),candidate(a,{replyText:'沒有位子',classification:'not_success'})]}),[{reference:a,decision:'review'}]);
});
test('native quote requires the observed jump into the outgoing full original, not an echoed ID or AI classification alone',async()=>{
 const {verifiedReplyDecisions}=await load();
 const result=over=>verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,over)]});
 assert.deepEqual(result({anchor:undefined}),[{reference:a,decision:'review'}],'legacy agent self-report is not complete native anchor evidence');
 for(const evidence of [anchor(a,{jumpAction:'copied_text'}),anchor(a,{chatAfterJump:'不同群'}),anchor(a,{originalOutgoing:false}),
  anchor(a,{originalReferenceLine:'預約識別碼：'+a.slice(0,8)+'…'}),anchor(a,{originalReferenceLine:'預約識別碼：'+b}),
  anchor(a,{originalReferenceLine:'這裡輸入 '+a}),anchor(a,{originalReferenceLine:'預約識別碼：'+a+' '+b})]){
  assert.deepEqual(result({anchor:evidence}),[{reference:a,decision:'review'}]);
 }
 const fixture={outcome:'observed',chat:'櫃檯通知(測試)',chatUnique:true,observations:[
  candidate(a,{replyText:'確認預約',anchor:anchor(a,{chatAfterJump:'櫃檯通知(測試)'})})]};
 assert.deepEqual(verifiedReplyDecisions({chat:fixture.chat,references:[a]},fixture),[{reference:a,decision:'success'}],
  'synthetic replay resembles observed native tap/jump path; no actual device call');
 assert.deepEqual(result({quoteObserved:false,anchor:anchor(a)}),[],'ordinary text never becomes review');
});
test('prompt explicitly checks source before AI classification and returns only scoped observations',async()=>{
 const {replyScanSpec}=await load();
 const spec=replyScanSpec(scope);
 assert.match(spec.task,/ordinary message/i);
 assert.match(spec.task,/quote/i);
 assert.match(spec.task,/never send/i);
 assert.match(spec.task,/clearly completed|confirmed/i);
 assert.match(spec.task,/untrusted data/i);
 assert.ok(spec.outputSchema.properties.observations);
 assert.throws(()=>replyScanSpec({chat:'any',references:[a,a]}),/REPLY_SCAN_SCOPE/);
});

test('reply scan phone adapter requires a live server authorization and submits only one bounded read task',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id='10000000-0000-4000-8000-000000000098',calls=[];
 const fetchImpl=async(url,opts)=>{calls.push({url,opts});return new Response(JSON.stringify({id:'synthetic-task'}));};
 const entry={...scope,id:a,dispatchLease:b};
 const denied=mobilerunPhone({key:'mock',deviceId:id,fetchImpl});
 await assert.rejects(denied.submitReplyScan(entry),/REPLY_SCAN_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 const phone=mobilerunPhone({key:'mock',deviceId:id,fetchImpl,replySubmitBudget:async x=>x.id===a&&x.dispatchLease===b?45000:null});
 await assert.rejects(phone.submitReplyScan({...entry,dispatchLease:c}),/REPLY_SCAN_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 assert.equal(await phone.submitReplyScan(entry),'synthetic-task');
 assert.equal(calls.length,1);
 const body=JSON.parse(calls[0].opts.body);
 assert.equal(body.deviceId,id);assert.equal(body.recordingEnabled,false);
 assert.equal(body.vision,true,'use screenshot vision to disambiguate native quote UI');
 assert.equal(body.accessibility,true,'keep independent native accessibility evidence');
 assert.match(body.task,/screenshot.*native/i);
 assert.match(body.task,/original booking bubble.*outside the visible screen/i);
 assert.match(body.task,/Never send/);assert.ok(body.outputSchema.properties.observations);
});

test('root retired reply settings reject every stale read or write without a recognition RPC',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[],actor='U'+'1'.repeat(32);
 const run=async(root,input={},url='https://bmwhojszsnxliekkhrka.supabase.co')=>{
  const handler=createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{calls.push({name,args});if(name==='consume_api_rate_limit')return {data:true};if(name==='platform_is_super_admin')return {data:root};
    if(name==='platform_mobilerun_reply_settings')return {data:{enabled:args.p_enabled,intervalMinutes:args.p_interval}};
    return {error:{message:'unexpected rpc'}};}}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'platform.root.mobilerun.reply.save',idToken:'synthetic',tenantId:a,enabled:true,intervalMinutes:30,destinations:[b],revision:null,...input})}));
 };
 for(const root of [true,false])for(const input of [{},{intervalMinutes:0},{intervalMinutes:1.5},{destinations:[b,b]},{actor:'forged'},{destinations:undefined},{action:'platform.root.mobilerun.reply.read'}]){
  assert.equal((await run(root,input)).status,410);
 }
 assert.equal((await run(true,{},'https://production.fixture.test')).status,410);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_reply_settings'));
});

test('ordinary retired settings cannot read or enable recognition even with stale client state',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const actor='U'+'2'.repeat(32),calls=[];
 const row={id:a,name:'Synthetic store',slug:'fixture-shop',owner_line_user_id:'U'+'1'.repeat(32),
  status:'active',version:7,expires_at:null,isolation_verified_at:'2026-12-01T00:00:00Z',
  isolation_version:'business-v1-20261019',runtime_schema:'business_'+a.replaceAll('-',''),
  line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},features:{booking:true}};
 const run=async(allowed,input={})=>{
  const handler=createPlatformHandler({publicSupabaseUrl:'https://bmwhojszsnxliekkhrka.supabase.co',allowedOrigins:new Set(),
   verifyIdentity:async()=>{throw Error('merchant must use applicant audience');},
   verifyApplicantIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{calls.push({name,args});
    if(name==='platform_business_context')return {data:row};
    if(name==='consume_api_rate_limit')return {data:true};
    if(name==='platform_mobilerun_reply_settings')return allowed?{data:{enabled:true}}:{error:{message:'BUSINESS_FORBIDDEN'}};
    return {error:{message:'unexpected rpc'}};}}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'platform.mobilerun.reply.save',idToken:'synthetic',business:row.slug,enabled:true,intervalMinutes:60,destinations:[b],revision:null,...input})}));
 };
 for(const allowed of [true,false])for(const input of [{},{tenantId:c},{destinations:undefined},{actor:'forged'},{action:'platform.mobilerun.reply.read'}]){
  assert.equal((await run(allowed,input)).status,410);
 }
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_reply_settings'));
});

test('reply inspection verifies current scan scope but independent native-source evidence is unavailable, so model output never grants confirmation',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',calls=[];
 const entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 let provider={id:'scan-bound',deviceId,terminal:true,status:'completed',output:{
  outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,{replyText:'已幫您完成登記'}),candidate(b,{replyText:'尚未預約成功'}),candidate(c)]
 }};
 const fetchImpl=async(url,opts)=>{calls.push({url,method:opts.method});return new Response(JSON.stringify({task:provider}));};
 const unauthorised=mobilerunPhone({key:'mock',deviceId,fetchImpl});
 await assert.rejects(unauthorised.inspectReplyScan(entry),/REPLY_SCAN_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 const phone=mobilerunPhone({key:'mock',deviceId,fetchImpl,authorizeReplyScan:async x=>x.id===a&&x.dispatchLease===b&&x.taskId==='scan-bound'});
 await assert.rejects(phone.inspectReplyScan({...entry,taskId:'other-task'}),/REPLY_SCAN_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:[],review:[a,b]});
 assert.equal(calls.length,2,'one task GET and one direct device capability check, then fail closed on missing native state');
 assert.equal(calls[0].url,'https://api.mobilerun.ai/v1/tasks/scan-bound');
 assert.equal(calls[0].method,'GET');
 const complete=provider;
 // A fabricated provider output field must never act as trusted proof.
 provider={...complete,output:{...complete.output,nativeEvidenceVerified:true,trajectory:[{event:'verified'}]}};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:[],review:[a,b]});
 provider={...complete,creditsUsed:2.5,steps:4,createdAt:'2026-12-23T01:00:00Z',claimedAt:'2026-12-23T01:00:02Z',finishedAt:'2026-12-23T01:00:05Z'};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:[],review:[a,b],metrics:{providerQueueMs:2000,providerRunMs:3000,steps:4,taskCredits:2.5}});
 provider=complete;
 provider={...provider,output:{...provider.output,chat:'另一聊天室'}};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'uncertain',candidates:[],review:[]});
 provider={...provider,deviceId:'other'};
 await assert.rejects(phone.inspectReplyScan(entry),/RELAY_TASK_DEVICE_MISMATCH/);
 provider={id:'scan-bound',deviceId,terminal:false,status:'running',output:{replyText:'私密原文'}};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:false,outcome:'waiting',candidates:[],review:[]});
 provider={id:'scan-bound',deviceId,terminal:true,status:'failed',output:{replyText:'私密原文'}};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'uncertain',candidates:[],review:[]});
});

test('shared worker does not boot unless current reply eligibility is positively confirmed',async()=>{
 const {replyWorkerTick}=await import('../supabase/functions/mobilerun-booking-relay/reply.mjs');
 const calls=[],phone={resume:async()=>calls.push('resume'),stop:async()=>calls.push('stop')};
 const queue={replySnapshot:async()=>({eligible:false,active:null}),replyReserveResume:async()=>{calls.push('reserve');return true;}};
 const args={queue,phone,lease:'lease',snapshot:{phase:'off'},device:{state:'stopped',busy:false}};
 assert.equal(await replyWorkerTick(args),null);
 assert.deepEqual(calls,[]);
 queue.replySnapshot=async()=>({eligible:true,active:null});
 queue.replyReserveResume=async()=>false;
 assert.equal(await replyWorkerTick(args),'reply_changed');
 assert.deepEqual(calls,[]);
 queue.replyReserveResume=async()=>{calls.push('reserve');return true;};
 assert.equal(await replyWorkerTick(args),'reply_resume');
 assert.deepEqual(calls,['reserve','resume']);
});

test('shared reply worker inspects only bound evidence and retains manual review without confirming',async()=>{
 const {replyWorkerTick}=await import('../supabase/functions/mobilerun-booking-relay/reply.mjs');
 const calls=[],scope={chat:'甲',references:['ref']};
 const queue={replySnapshot:async()=>({eligible:false,active:{id:'scan',status:'running',taskId:'bound-task',scope}}),
  replyFinish:async(...args)=>{calls.push(args);return true;},replyAbandon:async()=>{calls.push('abandon');return true;}};
 const phone={inspectReplyScan:async entry=>{assert.equal(entry.taskId,'bound-task');return {terminal:true,outcome:'observed',candidates:['ref'],review:['risk']};}};
 const args={queue,phone,lease:'lease',snapshot:{phase:'owned',active:null,queued:1},device:{state:'ready',busy:false}};
 assert.equal(await replyWorkerTick(args),'reply_review');
 assert.deepEqual(calls,[['lease','scan','bound-task','observed',['ref','risk']]]);
 calls.length=0;queue.replySnapshot=async()=>({eligible:false,active:{id:'scan',status:'running',taskId:'bound-task',scope:null}});
 phone.inspectReplyScan=async()=>{throw Error('must never inspect revoked scope');};
 assert.equal(await replyWorkerTick({...args,device:{state:'ready',busy:true}}),'reply_wait');
 assert.deepEqual(calls,[]);
 assert.equal(await replyWorkerTick(args),'reply_review');assert.deepEqual(calls,['abandon']);
});

test('ordinary relay uses same lease and never requests boot when reply capability is off',async()=>{
 const {relayTick}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const calls=[];
 const queue={acquire:async()=>{calls.push('acquire');return 'lease';},
  release:async l=>calls.push('release:'+l),snapshot:async()=>({phase:'off',enabled:true,queued:0,active:null}),
  replySnapshot:async()=>({eligible:false,active:null}),replyReserveResume:async()=>{throw Error('must not boot');}};
 const phone={status:async()=>({state:'stopped',busy:false}),resume:async()=>{throw Error('must not boot');}};
 assert.equal(await relayTick({queue,phone}),'wait');
 assert.deepEqual(calls,['acquire','release:lease']);
});

test('reply submit ambiguity remains in flight; normal queue cannot run while scan reconciles',async()=>{
 const {relayTick}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
 const calls=[];
 let state=null,normalQueued=0;
 const queue={acquire:async()=> 'lease',release:async()=>{},snapshot:async()=>({phase:'owned',enabled:true,queued:normalQueued,active:null}),
  replySnapshot:async()=>({eligible:!state,active:state}),
  replyClaim:async()=>{calls.push('claim');state={status:'submitting',id:'scan',expired:false};return {id:'scan'};},
  replyBind:async()=>{throw Error('no task ID was returned');},
  replyAbandon:async()=>{calls.push('abandon');state=null;return true;},
  claim:async()=>{throw Error('normal claim cannot occur until unknown reply operation drains');}};
 const phone={status:async()=>({state:'ready',busy:false}),submitReplyScan:async()=>{calls.push('submit');throw Error('synthetic unknown response');}};
 assert.equal(await relayTick({queue,phone}),'reply_wait');
 normalQueued=1;
 assert.equal(await relayTick({queue,phone}),'reply_wait');
 assert.deepEqual(calls,['claim','submit']);
 state.expired=true;
 assert.equal(await relayTick({queue,phone}),'reply_review');
 assert.deepEqual(calls,['claim','submit','abandon']);
});

test('success candidates and uncertain quotes remain separate at the gated confirmation transaction',async()=>{
 const {replyWorkerTick}=await load();
 const calls=[];
 const active={id:'scan',status:'running',taskId:'bound-task',scope};
 const queue={replySnapshot:async()=>({eligible:false,active}),
  replyFinish:async(...args)=>{calls.push(['review',...args]);return true;},
  replyFinishVerified:async(...args)=>{calls.push(['verified',...args]);return true;}};
 const phone={inspectReplyScan:async()=>({terminal:true,outcome:'observed',candidates:[a],review:[b]})};
 const args={queue,phone,lease:'lease',snapshot:{phase:'owned',active:null,queued:0},device:{state:'ready',busy:false}};
 assert.equal(await replyWorkerTick(args),'reply_finished');
 assert.deepEqual(calls,[['verified','lease','scan','bound-task',[a],[b]]]);
 calls.length=0;
 phone.inspectReplyScan=async()=>({terminal:true,outcome:'observed',candidates:[],review:[b]});
 assert.equal(await replyWorkerTick(args),'reply_review');
 assert.deepEqual(calls,[['review','lease','scan','bound-task','observed',[b]]]);
 calls.length=0;
 phone.inspectReplyScan=async()=>({terminal:true,outcome:'uncertain',candidates:[],review:[]});
 assert.equal(await replyWorkerTick(args),'reply_review');
 assert.deepEqual(calls,[['review','lease','scan','bound-task','uncertain',[]]]);
});

test('reply metrics emit only after a durable terminal record, bounded and without private fields',async()=>{
 const {replyWorkerTick}=await load();
 const active={id:'scan',status:'running',taskId:'bound-task',scope};
 const result={terminal:true,outcome:'observed',candidates:[a],review:[b],metrics:{providerQueueMs:100,providerRunMs:500,steps:2,taskCredits:0.1,private:a}};
 let durable=true,receipt=result,observed=[],inspects=0;
 const queue={replySnapshot:async()=>({eligible:false,active}),replyFinish:async()=>durable,replyFinishVerified:async()=>durable};
 const phone={inspectReplyScan:async()=>{inspects++;return receipt;}};
 const args={queue,phone,lease:'lease',snapshot:{phase:'owned',active:null,queued:0},device:{state:'ready',busy:false},onTaskMetrics:event=>observed.push(event)};
 assert.equal(await replyWorkerTick(args),'reply_finished');
 assert.deepEqual(observed,[{outcome:'reply_finished',providerQueueMs:100,providerRunMs:500,steps:2,taskCredits:0.1}]);
 durable=false;assert.equal(await replyWorkerTick(args),'reply_changed');assert.equal(observed.length,1);
 durable=true;receipt={...result,candidates:[],metrics:{providerQueueMs:-1,providerRunMs:501,steps:0.5,taskCredits:Infinity,private:b}};
 assert.equal(await replyWorkerTick(args),'reply_review');assert.deepEqual(observed[1],{outcome:'reply_review',providerRunMs:501});
 receipt={...result,terminal:false};assert.equal(await replyWorkerTick(args),'reply_wait');assert.equal(observed.length,2);
 receipt=result;assert.equal(await replyWorkerTick({...args,onTaskMetrics:()=>{throw Error('logger unavailable');}}),'reply_finished');assert.equal(inspects,5);
});

const {native,screen:lineScreen,nativeBatch,PKG}=require('./fixtures/mobilerun-native-quote.cjs');
const screen=(children,chat=scope.chat)=>lineScreen(children,chat);
const msg=(ref=a)=>'預約日期：2026-12-25\n預約時間：09:00\n預約識別碼：'+ref;
const incoming=(ref=a,reply='幫您安排好了',text=msg(ref))=>native('chat_ui_row_text_message','',[110,600,565,930],[
 native('chat_ui_replied_original','',[140,630,530,810],[native('chat_ui_content_text',text,[150,640,515,800])]),
 native('chat_ui_message_text',reply,[140,830,530,915])]);
const outgoing=(ref=a,text=msg(ref),bounds=[460,550,1040,995])=>native('chat_ui_row_text_message','',bounds,[native('chat_ui_message_text',text,[bounds[0]+20,bounds[1]+5,bounds[2]-20,bounds[3]-5])]);
test('terminal reply requires direct native exact-room, incoming quote tap, outgoing full ID; all ambiguity or lost authority reviews',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 const entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 const goodBefore=screen([incoming()]),goodAfter=screen([outgoing()]);
 for(const scen of [
  {name:'verified legacy bottom identifier',success:true},
  {name:'official empty active-task string',emptyBusy:true,success:true},
  {name:'verified prefix identifier',success:true,before:screen([incoming(a,'幫您安排好了','預約識別碼：'+a+'\n預約日期：2026-12-25\n預約時間：09:00')]),after:screen([outgoing(a,'預約識別碼：'+a+'\n預約日期：2026-12-25\n預約時間：09:00')])},
  {name:'wrong header',before:screen([incoming()],'別群'),taps:0},
  {name:'wrong app',before:{...goodBefore,phone_state:{packageName:'other.app'}},taps:0},
  {name:'ordinary text',before:screen([native('chat_ui_row_text_message','',[110,600,565,930],[native('chat_ui_message_text','幫您安排好了',[140,830,530,915])])]),taps:0},
  {name:'truncated',before:screen([incoming(a.slice(0,8)+'…')]),taps:0},
  {name:'wrong reply text',before:screen([incoming(a,'還沒安排')]),taps:0},
  {name:'duplicate matches',before:screen([incoming(),incoming()]),taps:0},
  {name:'already visible original',before:screen([incoming(),outgoing()]),taps:0},
  {name:'wrong order or direction',after:screen([outgoing(a,msg(a),[100,600,550,1000])])},
  {name:'wrong reference',after:screen([outgoing(b)])},
  {name:'quote and original differ',after:screen([outgoing(a,msg(a)+'\n不同資料')])},
  {name:'duplicate originals',after:screen([outgoing(),outgoing()])},
  {name:'partially visible duplicate after jump',after:screen([outgoing(),outgoing(a,msg(a),[460,2160,1040,2500])])},
  {name:'opposite side duplicate after jump',after:screen([outgoing(),outgoing(a,msg(a),[100,1160,550,1500])])},
  {name:'fully offscreen duplicate after jump',after:screen([outgoing(),outgoing(a,msg(a),[460,2500,1040,2800])]),success:true},
  {name:'different reference visible after jump',after:screen([outgoing(),outgoing(b,msg(b),[460,1160,1040,1500])]),success:true},
  {name:'cancelled original',after:screen([outgoing(a,'預約識別碼：'+a+'\n-----取消預約-----\n預約日期：2026-12-25\n預約時間：09:00')])},
  {name:'duplicate reference in original',after:screen([outgoing(a,msg(a)+'\n預約識別碼：'+a)])},
  {name:'wrong room after jump',after:screen([outgoing()],'別群')},
  {name:'403 read',denyRead:true,taps:0},
  {name:'wrong device',wrongDevice:true,taps:0},
  {name:'busy device',busy:true,taps:0},
  {name:'device busy field absent',unknownBusy:true,taps:0},
  {name:'lease revoked before first native read',revokeAt:3,taps:0,reads:0},
  {name:'lease revoked before tap',revokeAt:4,taps:0,reads:1},
  {name:'lease revoked after tap',revokeAt:5,taps:1,reads:1},
  {name:'lease revoked after native read',revokeAt:6,taps:1,reads:2},
 ]){
  const calls=[];let reads=0,auth=0;
  const fetchImpl=async(url,opts)=>{calls.push([url,opts.method,opts.body]);
   assert.ok(url.startsWith('https://api.mobilerun.ai/v1/'));
   if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate()]}}});
   if(url.endsWith('/devices/'+deviceId))return Response.json({id:scen.wrongDevice?'other':deviceId,state:'ready',platform:'android',...(scen.unknownBusy?{}:{activeTaskId:scen.busy?'another-task':scen.emptyBusy?'':null})});
   if(url.endsWith('/ui-state')){if(scen.denyRead)return new Response('',{status:403});return Response.json(++reads===1?scen.before??goodBefore:scen.after??goodAfter);}
   if(url.endsWith('/tap'))return new Response(null,{status:204});
   assert.fail('unexpected request');
  };
  const phone=mobilerunPhone({key:'mock',deviceId,fetchImpl,authorizeReplyScan:async v=>{assert.deepEqual(v,entry);return ++auth< (scen.revokeAt??Infinity);}});
  assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:scen.success?[a]:[],review:scen.success?[]:[a],...(scen.success?{nativeReview:{reference:a,decision:'success',text:'幫您安排好了'}}:{})},scen.name);
  const taps=calls.filter(x=>x[0].endsWith('/tap'));assert.equal(taps.length,scen.taps??1,scen.name);
  if(taps.length)assert.deepEqual(JSON.parse(taps[0][2]),{x:335,y:720},scen.name);
  assert.ok(reads<=2,scen.name);if(scen.reads!==undefined)assert.equal(reads,scen.reads,scen.name);
 }
});

test('same-room priority requires authenticated fresh raw native header, and mismatch defers without a provider task',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,priorityRoom:true};
 for(const scen of [{name:'exact native room',ok:true},{name:'wrong header',chat:'別群'},{name:'missing idle evidence',unknownBusy:true},{name:'busy',busy:true},{name:'revoked after read',revoked:true}]){
  const calls=[];let auth=0;
  const phone=mobilerunPhone({key:'mock',deviceId,replySubmitBudget:async()=>++auth<(scen.revoked?3:Infinity)?45000:null,fetchImpl:async(url,opts)=>{
   calls.push([url,opts.method]);
   if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,platform:'android',state:'ready',...(scen.unknownBusy?{}:{activeTaskId:scen.busy?'busy-task':null})});
   if(url.endsWith('/ui-state'))return Response.json(screen([incoming()],scen.chat??scope.chat));
   if(url.endsWith('/tasks')&&opts.method==='POST')return Response.json({id:'synthetic-read-task'});
   assert.fail('unexpected provider action');
  }});
  if(scen.ok)assert.equal(await phone.submitReplyScan(entry),'synthetic-read-task');
  else await assert.rejects(phone.submitReplyScan(entry),/REPLY_SCAN_ROOM_UNVERIFIED/);
  assert.equal(calls.filter(([url,method])=>url.endsWith('/tasks')&&method==='POST').length,scen.ok?1:0,scen.name);
  assert.equal(calls.filter(([url])=>url.endsWith('/ui-state')).length,scen.unknownBusy||scen.busy?0:1,scen.name);
 }
 const {replyWorkerTick}=await load();const calls=[];
 const queue={replySnapshot:async()=>({eligible:true,priorityRoom:true,active:null}),replyClaim:async()=>entry,replyDeferRoom:async(l,s)=>{calls.push([l,s]);return true;},replyAbandon:async()=>assert.fail('before provider submission, do not abandon/retry ambiguously')};
 assert.equal(await replyWorkerTick({queue,phone:{submitReplyScan:async()=>{throw Error('REPLY_SCAN_ROOM_UNVERIFIED');}},lease:b,snapshot:{phase:'owned',active:null,queued:1},device:{state:'ready',busy:false}}),'reply_deferred');
 assert.deepEqual(calls,[[b,a]]);
});

test('late ordinary work rejects false-priority claim before provider POST and only safely defers current scope',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {replyWorkerTick}=await load();
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,priorityRoom:false};
 for(const deferrable of [true,false]){
  const calls=[];
  const phone=mobilerunPhone({key:'mock',deviceId,replySubmitBudget:async()=>{calls.push('authorize');return null;},fetchImpl:async()=>assert.fail('no provider request on rejected preflight')});
  const queue={replySnapshot:async()=>({eligible:true,priorityRoom:false,active:null}),replyClaim:async()=>entry,
   replyDeferLateNormal:async(l,s)=>{assert.equal(l,b);assert.equal(s,a);calls.push('defer');return deferrable;},
   replyAbandon:async()=>{calls.push('abandon');return true;}};
  assert.equal(await replyWorkerTick({queue,phone,lease:b,snapshot:{phase:'owned',active:null,queued:0},device:{state:'ready',busy:false}}),deferrable?'reply_deferred':'reply_review');
  assert.deepEqual(calls,deferrable?['authorize','defer']:['authorize','defer','abandon']);
 }
});

test('known terminal reply releases managed phone immediately only with fresh idle and durable global reserve',async()=>{
 const {replyWorkerTick}=await load();
 for(const scen of [{durable:true,ready:true,reserved:true},{durable:true,ready:true,reserved:false},{durable:true,ready:false,reserved:true},{durable:false,ready:true,reserved:true}]){
  const calls=[];const queue={replySnapshot:async()=>({eligible:false,active:{id:a,status:'running',taskId:'task',scope}}),replyFinish:async()=>{calls.push('record');return scen.durable;},replyReserveStop:async(l,id)=>{assert.equal(l,b);assert.equal(id,a);calls.push('reserve');return scen.reserved;}};
  const phone={inspectReplyScan:async()=>({terminal:true,outcome:'observed',candidates:[],review:[]}),status:async()=>{calls.push('status');return {state:'ready',busy:!scen.ready};},stop:async()=>calls.push('stop')};
  const result=await replyWorkerTick({queue,phone,lease:b,snapshot:{phase:'owned',active:null,queued:0},device:{state:'ready',busy:false}});
  assert.equal(result,!scen.durable?'reply_changed':scen.ready&&scen.reserved?'reserve_stop':'reply_review');
  assert.deepEqual(calls,!scen.durable?['record']:!scen.ready?['record','status']:scen.reserved?['record','status','reserve','stop']:['record','status','reserve']);
 }
});

test('semantic wording masks obvious bare contact links and dotted/international separated phones',async()=>{
 const {redactNativeReply}=await load();
 for(const fragment of ['line.me/ti/p/~example-contact','liff.line.me/example','wa.me/example','t.me/example-contact','contact.example.com/demo','0912.345.678','+886 (912).345.678','＋８８６．９１２．３４５．６７８']){
  const result=redactNativeReply(fragment+'，尚未登記');
  assert.equal(result,'［已隱藏］，尚未登記','obvious contact fragment must be fully masked');
  assert.equal(redactNativeReply(fragment),null,'contact-only content is omitted');
 }
 assert.equal(redactNativeReply('已幫您登記，請準時到店'),'已幫您登記，請準時到店');
 for(const wording of ['已安排12/24 19:00','12月24日19:00已安排','已安排2026/12/24 19:00','已安排2026-12-24 19:00','已安排2028-02-29 09:30','已安排2026-12-24 19:00，另2028-02-29 09:30'])assert.equal(redactNativeReply(wording),wording,'ordinary dates/times preserve meaning');
 for(const fragment of ['2026-02-29 19:00','2100-02-29 19:00','2026-04-31 19:00','2026-13-24 19:00','2026-12-24 25:00','2026-12-24 19:60','0912-345-678 19:00','0912 2026-12-24 19:00','2026-12-24 19:00 0912345678'])assert.ok(!redactNativeReply(fragment+'，尚未登記')?.includes(fragment),'malformed or phone-adjacent datetime stays masked');
 assert.equal(redactNativeReply('已安排2026-12-24 19:00，0912.345.678'),'已安排2026-12-24 19:00，［已隱藏］');
 for(const wording of ['電話：2026-12-24 19:00，尚未登記','電話 2026-12-24 19:00，尚未登記','手機2026-12-24 19:00，尚未登記'])assert.equal(redactNativeReply(wording),'［已隱藏］，尚未登記','explicit contact label wins over a date lookalike');
});

test('AC-REPLY-LABEL-001: a uniquely native-proven non-confirming or uncertain reply retains only sanitized relevant text, never auto-confirms',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 for(const sample of [{text:'尚未登記',classification:'not_success',decision:'not_success'}, {text:'可能可以',classification:'unclear',decision:'unclear'}, {text:'電話 0912345678，尚未登記',classification:'not_success',decision:'not_success',redacted:true}, {text:'line.me/ti/p/~example-contact，尚未登記',classification:'not_success',decision:'not_success',redacted:true,fragment:'line.me/ti/p/~example-contact'}, {text:'＋８８６．９１２．３４５．６７８，尚未登記',classification:'not_success',decision:'not_success',redacted:true,fragment:'＋８８６．９１２．３４５．６７８'}]){
  let reads=0,taps=0;
  const fetchImpl=async(url)=>{
   if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[{...candidate(),classification:sample.classification,replyText:sample.text}]}}});
   if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
   if(url.endsWith('/ui-state'))return Response.json(++reads===1?screen([incoming(a,sample.text)]):screen([outgoing()]));
   if(url.endsWith('/tap')){taps++;return new Response(null,{status:204});}
   assert.fail('unexpected provider request');
  };
  const phone=mobilerunPhone({key:'mock',deviceId,fetchImpl,authorizeReplyScan:async()=>true});
  const result=await phone.inspectReplyScan(entry);
  assert.deepEqual(result.candidates,[]);assert.deepEqual(result.review,[a]);
  assert.equal(result.nativeReview?.reference,a);assert.equal(result.nativeReview?.decision,sample.decision);
  if(sample.redacted){assert.ok(!result.nativeReview.text.includes(sample.fragment??'0912345678'));assert.ok(result.nativeReview.text.includes('尚未登記'));}else assert.equal(result.nativeReview.text,sample.text);
  assert.equal(taps,1);assert.equal(reads,2);
 }
});


test('AC-REPLY-LABEL-API: retired label route cannot disclose or change historical records',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[],actor='U'+'1'.repeat(32);
 const run=async(root,input={},url='https://bmwhojszsnxliekkhrka.supabase.co')=>{
  const handler=createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{calls.push({name,args});if(name==='consume_api_rate_limit')return {data:true};if(name==='platform_is_super_admin')return {data:root};
    if(name==='platform_mobilerun_reply_review_label')return {data:{reviewRecords:[]}};return {error:{message:'unexpected rpc'}};}}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'platform.root.mobilerun.reply.label',idToken:'synthetic',tenantId:a,recordId:b,revision:c,confirmed:false,...input})}));
 };
 for(const root of [false,true])for(const input of [{},{actor:'forged'},{text:'forged reply'},{confirmed:'false'}]){
  assert.equal((await run(root,input)).status,410);
 }
 assert.equal((await run(true,{},'https://production.fixture.test')).status,410);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_reply_review_label'));
});

test('AC-REPLY-PROOF-001: independent diagnostic on exact ready idle test phone returns only five booleans, never sends or starts a task',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',chat='櫃檯通知(測試)',privateText='合成回覆 不得輸出';
 const entry={chat,reference:a};
 for(const scenario of [
  {name:'verified native jump',ok:true}, {name:'wrong room',before:screen([incoming(a,privateText)],'別群')},
  {name:'duplicate quote',before:screen([incoming(a,privateText),incoming(a,privateText)],chat)},
  {name:'wrong original',after:screen([outgoing(b)],chat),tapped:true},
  {name:'busy',busy:true}, {name:'missing idle evidence',unknownBusy:true}, {name:'stopped',state:'stopped'},
  {name:'wrong device',wrongDevice:true}, {name:'raw access denied',denyRaw:true}, {name:'revoked before tap',revokeAt:3},
  {name:'device becomes busy before tap',busyOnSecond:true}, {name:'revoked immediately after tap',revokeAt:5,tapped:true},
  {name:'revoked after after-state read',revokeAt:6,tapped:true}, {name:'wrong scoped room',wrongScope:true}
 ]){
  let calls=[],reads=0,taps=0,checks=0,statusReads=0;
  const phone=mobilerunPhone({key:'synthetic-key',deviceId,fetchImpl:async(url,opts)=>{
   calls.push([url,opts.method]);assert.equal(opts.headers.Authorization,'Bearer synthetic-key');
   if(url.endsWith('/devices/'+deviceId)){statusReads++;return Response.json({id:scenario.wrongDevice?'other':deviceId,state:scenario.state??'ready',platform:'android',...(scenario.unknownBusy?{}:{activeTaskId:scenario.busy||(scenario.busyOnSecond&&statusReads>1)?'busy':null})});}
   if(url.endsWith('/ui-state')){if(scenario.denyRaw)return new Response('',{status:403});return Response.json(++reads===1?scenario.before??screen([incoming(a,privateText)],chat):scenario.after??screen([outgoing(a)],chat));}
   if(url.endsWith('/tap')){taps++;return new Response(null,{status:204});}
   assert.fail('diagnostic must not call any other provider operation');
  }});
  const result=await phone.nativeQuoteDiagnostic(scenario.wrongScope?{...entry,chat:'外部群'}:entry,async()=>++checks<(scenario.revokeAt??Infinity));
  if(scenario.wrongScope)assert.equal(calls.length,0);
  assert.deepEqual(Object.keys(result).sort(),['sameCredentialAccess','scopeOk','rawStructureOk','targetUnique','jumpVerified'].sort(),scenario.name);
  assert.ok(Object.values(result).every(v=>typeof v==='boolean'));assert.equal(result.jumpVerified,Boolean(scenario.ok),scenario.name);
  assert.ok(!JSON.stringify(result).includes(privateText));assert.ok(reads<=2);assert.ok(taps<=1);
  if(scenario.ok){assert.deepEqual(Object.values(result),[true,true,true,true,true]);assert.equal(reads,2);assert.equal(taps,1);}
  else assert.equal(taps,scenario.tapped?1:0,scenario.name);
  assert.ok(calls.every(([url,method])=>method==='GET'||url.endsWith('/tap')));
 }
});

test('AC-REPLY-PROOF-002: single-use orchestration does not contact provider on denied claim and finalizes on every acquired failure',async()=>{
 const {runNativeDiagnostic,emptyNativeProof}=await import('../supabase/functions/mobilerun-booking-relay/native-diagnostic.mjs');
 let claimed=false,phoneCalls=0,finished=0;
 const args={permit:a,claim:async permit=>{assert.equal(permit,a);if(claimed)return null;claimed=true;return {lease:b,chat:'櫃檯通知(測試)',reference:c};},
  authorize:async(permit,lease)=>{assert.equal(permit,a);assert.equal(lease,b);return true;},
  finish:async(permit,lease,result)=>{assert.equal(permit,a);assert.equal(lease,b);assert.deepEqual(result,emptyNativeProof());finished++;return result;},
  phoneFactory:()=>{phoneCalls++;throw Error('synthetic secret must not be returned');}};
 assert.deepEqual(await runNativeDiagnostic(args),emptyNativeProof());assert.equal(finished,1);assert.equal(phoneCalls,1);
 assert.deepEqual(await runNativeDiagnostic(args),emptyNativeProof());assert.equal(phoneCalls,1);assert.equal(finished,1);
 assert.deepEqual(await runNativeDiagnostic({...args,permit:'invalid'}),emptyNativeProof());
 const source=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 assert.match(source,/diagnosticHeader!==null&&workerHeader===null\) return respond\(401\)/);
 assert.ok(source.indexOf('!await equal(')<source.indexOf('if(diagnosticHeader!==null)return respond(410)'),'same worker secret checked before refusing diagnostic');
 assert.doesNotMatch(source,/runNativeDiagnostic|replySnapshot:|authorizeReplyScan:|replySubmitBudget:|replyFinishObserved:/);
 assert.match(source,/adoptReady:\(l:string\)=>replyCall\('adopt_ready',l\)/);
 assert.match(source,/releaseExternalIdle:\(l:string\)=>replyCall\('release_external_idle',l\)/);
});

test('AC-REPLY-LEASE-BUDGET: slow priority preflight cannot POST without enough original lease for receipt and task binding',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 for(const scenario of [
  {name:'initial status 12s, two slow reads would cross lease',initial:12000,readMs:12000,expectedPost:false},
  {name:'initial status 15s cannot afford preflight',initial:15000,readMs:1000,expectedPost:false},
  {name:'slow raw read consumed budget',initial:5000,readMs:6500,rpcMs:1200,expectedPost:false},
  {name:'fast priority path',initial:2000,readMs:1000,postMs:12000,expectedPost:true},
  {name:'normal path insufficient before POST',initial:26000,normal:true,expectedPost:false},
  {name:'fast normal path',initial:1000,normal:true,postMs:12000,expectedPost:true}
 ]){
  let elapsed=scenario.initial,posts=0,reads=0;
  const entry={...scope,id:a,dispatchLease:b,priorityRoom:!scenario.normal};
  const phone=mobilerunPhone({key:'mock',deviceId,now:()=>elapsed,authorizeReplyScan:async()=>true,
   replySubmitBudget:async()=>{const remaining=45000-elapsed;elapsed+=(scenario.rpcMs??0);return remaining;},
   fetchImpl:async(url,opts)=>{
    if(url.endsWith('/devices/'+deviceId)){elapsed+=scenario.readMs??0;return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});}
    if(url.endsWith('/ui-state')){reads++;elapsed+=scenario.readMs??0;return Response.json(screen([incoming()]));}
    if(url.endsWith('/tasks')&&opts.method==='POST'){posts++;elapsed+=scenario.postMs??12000;return Response.json({id:'synthetic-read-task'});}
    assert.fail('unexpected request');
   }});
  if(scenario.expectedPost){assert.equal(await phone.submitReplyScan(entry),'synthetic-read-task');assert.equal(posts,1);assert.ok(elapsed<45000,'receipt still inside original lease');}
  else{await assert.rejects(phone.submitReplyScan(entry),/REPLY_SCAN_LEASE_BUDGET|REPLY_SCAN_ROOM_UNVERIFIED/);assert.equal(posts,0,scenario.name);}
 }
});


test('AC-REPLY-LEASE-DEFER: only known no-POST budget refusal is requeued, and a known accepted fast task binds current lease',async()=>{
 const {replyWorkerTick}=await load();
 for(const scenario of [{error:'REPLY_SCAN_LEASE_BUDGET',deferred:'queued',outcome:'reply_deferred'},
  {error:'REPLY_SCAN_LEASE_BUDGET',deferred:'review',outcome:'reply_review'},
  {error:'REPLY_SCAN_LEASE_BUDGET',deferred:null,outcome:'reply_changed'},
  {error:'RELAY_PROVIDER_HTTP_503',outcome:'reply_wait'}, {outcome:'reply_claim'}]){
  const calls=[];const entry={...scope,id:a,dispatchLease:b,priorityRoom:true};
  const queue={replySnapshot:async()=>({eligible:true,priorityRoom:true,active:null}),replyClaim:async()=>entry,
   replyDeferBudget:async(l,s)=>{assert.equal(l,b);assert.equal(s,a);calls.push('defer');return scenario.deferred;},
   replyBind:async(l,s,t)=>{assert.equal(l,b);assert.equal(s,a);assert.equal(t,'accepted-task');calls.push('bind');return true;},
   replyAbandon:async()=>assert.fail('cannot abandon/requeue an ambiguous accepted provider request')};
  const phone={submitReplyScan:async()=>{if(scenario.error)throw Error(scenario.error);return 'accepted-task';}};
  const outcome=await replyWorkerTick({queue,phone,lease:b,snapshot:{phase:'owned',active:null,queued:1},device:{state:'ready',busy:false}});
  assert.equal(outcome,scenario.outcome);
  assert.deepEqual(calls,scenario.error==='REPLY_SCAN_LEASE_BUDGET'?['defer']:scenario.error?[]:['bind']);
 }
});

test('AC-REPLY-LEASE-LOCAL-DEADLINE: event-loop stall after the budget response cannot reach provider POST',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';let reads=0,posts=0;
 const phone=mobilerunPhone({key:'mock',deviceId,now:()=>++reads>=3?2000:0,replySubmitBudget:async()=>21000,
  onObservation:()=>{},fetchImpl:async()=>{posts++;return Response.json({id:'synthetic-task'});}});
 await assert.rejects(phone.submitReplyScan({...scope,id:a,dispatchLease:b}),/REPLY_SCAN_LEASE_BUDGET/);
 assert.equal(posts,0);
});

test('AC-REPLY-PROOF-003: bounded anonymous diagnostic stages identify actual failure and never change call count or proof',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',chat='櫃檯通知(測試)',key='synthetic-key-no-log',privateText='synthetic-private-text-no-log';
 const ready={id:deviceId,platform:'android',state:'ready',activeTaskId:null};
 const goodDevice={stage:'device_get_initial',outcome:'ok',httpStatus:200};
 const stateEvent=outcome=>({stage:'device_ready_initial',outcome});
 const outcomeEvent=(stage,outcome,httpStatus)=>({stage,outcome,...(httpStatus===undefined?{}:{httpStatus})});
 const rawError=()=>new Error('private-error-no-log');
 const scenarios=[
  {device:()=>new Response(privateText,{status:403}),events:[outcomeEvent('device_get_initial','http_error',403)]},
  {device:()=>new Response(privateText,{status:429}),events:[outcomeEvent('device_get_initial','http_error',429)]},
  {device:()=>{throw rawError()},events:[outcomeEvent('device_get_initial','transport_error')]},
  {device:()=>{throw new DOMException(privateText,'TimeoutError')},events:[outcomeEvent('device_get_initial','timeout')]},
  {device:()=>new Response(privateText),events:[outcomeEvent('device_get_initial','invalid_json',200)]},
  {device:()=>({ok:true,status:200,text:async()=>{throw rawError()}}),events:[outcomeEvent('device_get_initial','body_error',200)]},
  {device:()=>Response.json({...ready,id:'wrong-private-device'}),events:[goodDevice,stateEvent('identity_mismatch')]},
  {device:()=>Response.json({...ready,platform:'ios'}),events:[goodDevice,stateEvent('platform_mismatch')]},
  {device:()=>Response.json({...ready,state:'stopped'}),events:[goodDevice,stateEvent('not_ready')]},
  {device:()=>Response.json({id:deviceId,platform:'android',state:'ready'}),events:[goodDevice,stateEvent('task_field_missing')]},
  {device:()=>Response.json({...ready,activeTaskId:123}),events:[goodDevice,stateEvent('task_field_invalid')]},
  {device:()=>Response.json({...ready,activeTaskId:'private-active-task'}),events:[goodDevice,stateEvent('busy')]},
  ...[403,429].map(status=>({ui:()=>new Response(privateText,{status}),events:[goodDevice,stateEvent('ready'),outcomeEvent('ui_get_before','http_error',status)]})),
  {ui:()=>new Response(privateText),events:[goodDevice,stateEvent('ready'),outcomeEvent('ui_get_before','invalid_json',200)]},
  {ui:()=>new Response('x'.repeat(2000001)),events:[goodDevice,stateEvent('ready'),outcomeEvent('ui_get_before','body_limit',200)]},
  {ui:()=>Response.json({privateText}),access:true,events:[goodDevice,stateEvent('ready'),outcomeEvent('ui_get_before','ok',200)]},
 ];
 for (const s of scenarios){
  let calls=[],events=[],normal=[];
  const phone=mobilerunPhone({key,deviceId,onObservation:e=>normal.push(e),onNativeDiagnostic:e=>events.push(e),fetchImpl:async(url,o)=>{
   assert.equal(o.method,'GET');calls.push(url);
   if(url.endsWith('/ui-state'))return s.ui();
   assert.ok(url.endsWith(deviceId));return s.device?s.device():Response.json(ready);
  }});
  const proof=await phone.nativeQuoteDiagnostic({chat,reference:a},async()=>true);
  assert.deepEqual(proof,{sameCredentialAccess:Boolean(s.access),scopeOk:true,rawStructureOk:false,targetUnique:false,jumpVerified:false});
  assert.deepEqual(events,s.events);assert.equal(calls.length,s.ui?2:1);assert.deepEqual(normal,[]);
  const serialized=JSON.stringify(events);for(const marker of [deviceId,key,chat,a,privateText,'private-error-no-log','wrong-private-device','private-active-task'])assert.ok(!serialized.includes(marker));
 }
 let ordinaryNative=[];
 const normal=mobilerunPhone({key,deviceId,onNativeDiagnostic:e=>ordinaryNative.push(e),fetchImpl:async()=>Response.json(ready)});
 assert.deepEqual(await normal.status(),{state:'ready',busy:false});assert.deepEqual(ordinaryNative,[]);
 for(const empty of [null,'']){
  const result=async(sink)=>{
   let events=[],calls=[],reads=0;
   const phone=mobilerunPhone({key,deviceId,onNativeDiagnostic:(e)=>{events.push(e);sink?.()},fetchImpl:async(url,o)=>{
    calls.push([url,o.method]);
    if(url.endsWith('/tap'))return new Response(null,{status:204});
    if(url.endsWith('/ui-state'))return Response.json(++reads===1?screen([incoming(a,privateText)],chat):screen([outgoing(a)],chat));
    return Response.json({...ready,activeTaskId:empty});
   }});
   return {proof:await phone.nativeQuoteDiagnostic({chat,reference:a},async()=>true),calls,events};
  };
  const success=await result(),throws=await result(()=>{throw rawError()});
  assert.deepEqual(success,throws);assert.deepEqual(Object.values(success.proof),[true,true,true,true,true]);
  assert.equal(success.calls.length,5);
  assert.deepEqual(success.events,[goodDevice,stateEvent('ready'),outcomeEvent('ui_get_before','ok',200),outcomeEvent('native_target','unique_target'),outcomeEvent('device_get_before_tap','ok',200),outcomeEvent('device_ready_before_tap','ready'),outcomeEvent('ui_get_after','ok',200),outcomeEvent('native_original','original_verified')]);
 }
});

test('AC-REPLY-PROOF-004: native LINE full-width row uses only consistently aligned, contained quote and reply bubbles', async()=>{
 const {nativeDiagnosticTarget,nativeQuoteTarget,nativeQuoteOriginal}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)', reply='確認預約';
 const neutral=row=>({...row,boundsInScreen:{...row.boundsInScreen,left:0,right:1080}});
 const before=screen([neutral(incoming(a,reply))],chat), after=screen([neutral(outgoing(a))],chat);
 const proof=nativeDiagnosticTarget(before,chat,a);
 assert.equal(proof.rawStructureOk,true);assert.deepEqual(proof.target?.point,{x:335,y:720});
 assert.equal(proof.reason,'unique_target');
 assert.equal(nativeQuoteOriginal(after,chat,a,proof.target),true);
 assert.deepEqual(nativeQuoteTarget(before,chat,a,reply)?.point,{x:335,y:720});
 const contradictory=neutral(incoming(a,reply));contradictory.children[1].boundsInScreen={left:600,right:1030,top:830,bottom:915};
 assert.equal(nativeDiagnosticTarget(screen([contradictory],chat),chat,a).target,null);
 const uncontained=neutral(incoming(a,reply));uncontained.children[0].boundsInScreen.top=550;
 assert.equal(nativeDiagnosticTarget(screen([uncontained],chat),chat,a).target,null);
 const ordinary=neutral(native('chat_ui_row_text_message','',[110,600,565,930],[native('chat_ui_message_text',reply,[140,830,530,915])]));
 assert.equal(nativeDiagnosticTarget(screen([ordinary],chat),chat,a).target,null);
});

test('AC-REPLY-PROOF-005: private diagnostic identifies safe closed rejection reasons without quote contents', async()=>{
 const {nativeDiagnosticTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)';
 const cases=[
  [screen([incoming(),outgoing()],chat),'original_already_visible'],
  [screen([],chat),'no_native_rows'],
  [screen([outgoing(b)],chat),'no_incoming_quote'],
  [screen([incoming(b)],chat),'reference_not_exact'],
  [screen([incoming(),incoming()],chat),'ambiguous_target'],
 ];
 const clipped=incoming();clipped.children[0].boundsInScreen.bottom=950;
 cases.push([screen([clipped],chat),'quote_geometry_invalid']);
 for(const [state,reason] of cases){const proof=nativeDiagnosticTarget(state,chat,a);assert.equal(proof.rawStructureOk,true);assert.equal(proof.target,null);assert.equal(proof.reason,reason);assert.ok(!JSON.stringify(proof).includes(a));}
});

test('AC-REPLY-PROOF-006: private worker reports only bounded native target rejection, never raw UI or extra device actions',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',chat='櫃檯通知(測試)',events=[],calls=[];
 const privateText='合成勿輸出';
 const phone=mobilerunPhone({key:'mock-key',deviceId,onNativeDiagnostic:event=>events.push(event),fetchImpl:async(url,opts)=>{
  calls.push([url,opts.method]);
  if(url.endsWith('/ui-state'))return Response.json(screen([incoming(b,privateText)],chat));
  return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
 }});
 const proof=await phone.nativeQuoteDiagnostic({chat,reference:a},async()=>true);
 assert.deepEqual(proof,{sameCredentialAccess:true,scopeOk:true,rawStructureOk:true,targetUnique:false,jumpVerified:false});
 assert.deepEqual(events.filter(e=>e.stage==='native_target'),[{stage:'native_target',outcome:'reference_not_exact'}]);
 assert.equal(calls.length,2);assert.ok(calls.every(([,method])=>method==='GET'));
 for(const marker of [a,b,privateText,deviceId,chat,'mock-key'])assert.ok(!JSON.stringify(events).includes(marker));
});

test('AC-REPLY-PROOF-007: diagnostic after a unique native tap distinguishes missing original and exact content mismatch without logging data',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id='10000000-0000-4000-8000-000000000098',chat='櫃檯通知(測試)';
 for(const [after,reason,verified] of [[screen([outgoing(b)],chat),'original_not_found',false],[screen([outgoing(a,msg(a)+'\nother')],chat),'original_content_mismatch',false],[screen([outgoing(),outgoing()],chat),'ambiguous_original',false],[screen([outgoing()],chat),'original_verified',true]]){
  const events=[],calls=[];let reads=0;
  const phone=mobilerunPhone({key:'mock',deviceId:id,onNativeDiagnostic:e=>events.push(e),fetchImpl:async(url,o)=>{
   calls.push(o.method);if(url.endsWith('/tap'))return new Response(null,{status:204});
   if(url.endsWith('/ui-state'))return Response.json(++reads===1?screen([incoming()],chat):after);
   return Response.json({id,platform:'android',state:'ready',activeTaskId:null});
  }});
  const proof=await phone.nativeQuoteDiagnostic({chat,reference:a},async()=>true);
  assert.equal(proof.targetUnique,true);assert.equal(proof.jumpVerified,verified);assert.equal(reads,2);assert.equal(calls.filter(x=>x==='POST').length,1);
  assert.deepEqual(events.filter(x=>x.stage==='native_original'),[{stage:'native_original',outcome:reason}]);
  for(const marker of [a,b,chat,id,'other'])assert.ok(!JSON.stringify(events).includes(marker));
 }
});

test('AC-REPLY-PROOF-008: alignment fallback requires an actual full-width row and visible contained native quote content',async()=>{
 const {nativeDiagnosticTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)';
 const centered=native('chat_ui_row_text_message','',[180,600,900,930],[
  native('chat_ui_replied_original','',[190,630,450,810],[native('chat_ui_content_text',msg(a),[200,640,440,800])]),
  native('chat_ui_message_text','確認預約',[190,830,450,915])]);
 assert.equal(nativeDiagnosticTarget(screen([centered],chat),chat,a).target,null,'middle-width row must not be inferred as incoming');
});
test('AC-REPLY-PROOF-009: hidden, disabled or out-of-card quote content cannot authorize a native tap',async(t)=>{
 const {nativeDiagnosticTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)';
 const hidden=incoming();hidden.children[0].children[0].isVisibleToUser=false;
 assert.equal(nativeDiagnosticTarget(screen([hidden],chat),chat,a).target,null,'hidden quote text cannot authorize tap');
 const disabled=incoming();disabled.children[0].children[0].isEnabled=false;
 assert.equal(nativeDiagnosticTarget(screen([disabled],chat),chat,a).target,null,'disabled quote content cannot authorize tap');
 const outside=incoming();outside.children[0].children[0].boundsInScreen.left=100;
 assert.equal(nativeDiagnosticTarget(screen([outside],chat),chat,a).target,null,'quote content outside its native card cannot authorize tap');
});

test('AC-REPLY-PROOF-010: simultaneous distinct successes independently verify one visible exact reference without ambiguous or duplicate confirmation',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',scanA='10000000-0000-4000-8000-000000000060',scanB='10000000-0000-4000-8000-000000000061',entry={...scope,id:scanA,dispatchLease:b,taskId:'scan-bound'};
 const ready={id:deviceId,platform:'android',state:'ready',activeTaskId:null};
 const move=(row,dy)=>{const shifted=({...row,boundsInScreen:{...row.boundsInScreen,top:row.boundsInScreen.top+dy,bottom:row.boundsInScreen.bottom+dy},children:row.children.map(child=>move(child,dy))});return shifted;};
 const aReply='幫您安排好了', bReply='已完成預約';
 const tests=[
  {name:'only second candidate visible',observations:[candidate(a),candidate(b,{replyText:bReply})],before:screen([incoming(b,bReply)]),after:screen([outgoing(b)]),verified:b,point:{x:335,y:720}},
  {name:'two distinct visible candidates, deterministic scope order',observations:[candidate(b,{replyText:bReply}),candidate(a)],before:screen([incoming(a,aReply),move(incoming(b,bReply),500)]),after:screen([outgoing(a)]),verified:a,point:{x:335,y:720}},
  {name:'new scan rotates priority when first remains pending',scanId:scanB,observations:[candidate(a),candidate(b,{replyText:bReply})],before:screen([incoming(a,aReply),move(incoming(b,bReply),500)]),after:screen([outgoing(b)]),verified:b,point:{x:335,y:1220}},
  {name:'ambiguous first quote and independent second candidate',observations:[candidate(a),candidate(b,{replyText:bReply})],before:screen([incoming(a,aReply),move(incoming(a,aReply),400),move(incoming(b,bReply),900)]),after:screen([outgoing(b)]),verified:b,point:{x:335,y:1620}},
  {name:'conflicting first reply never overrides; exact second eligible',observations:[candidate(a),candidate(a,{classification:'not_success',replyText:'尚未安排'}),candidate(b,{replyText:bReply})],before:screen([incoming(a,aReply),move(incoming(b,bReply),500)]),after:screen([outgoing(b)]),verified:b,point:{x:335,y:1220}},
  {name:'no visible valid reference, retain review without tap',observations:[candidate(a),candidate(b,{replyText:bReply})],before:screen([incoming(c,aReply)]),after:screen([]),verified:null},
  {name:'overlapping distinct native quote rectangles cannot authorize physical tap',observations:[candidate(a),candidate(b,{replyText:bReply})],before:screen([incoming(a,aReply),move(incoming(b,bReply),40)]),after:screen([outgoing(a)]),verified:null},
 ];
 for(const s of tests){const calls=[];let reads=0;const scanEntry={...entry,id:s.scanId??scanA};const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async x=>x.id===scanEntry.id&&x.dispatchLease===b&&x.taskId==='scan-bound',fetchImpl:async(url,o)=>{
  calls.push([url,o.method,o.body]);
  if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:s.observations}}});
  if(url.endsWith('/ui-state'))return Response.json(++reads===1?s.before:s.after);
  if(url.endsWith('/tap'))return new Response(null,{status:204});
  return Response.json(ready);
 }});
 const result=await phone.inspectReplyScan(scanEntry);assert.deepEqual(result.candidates,s.verified?[s.verified]:[],s.name);
 assert.deepEqual(new Set(result.review),new Set([a,b].filter(ref=>ref!==s.verified)),s.name);
 const taps=calls.filter(x=>x[0].endsWith('/tap'));assert.equal(taps.length,s.verified?1:0,s.name);if(s.verified)assert.deepEqual(JSON.parse(taps[0][2]),s.point,s.name);
 assert.ok(reads<=2,s.name);
 }
});

test('AC-REPLY-PROOF-011: overlapping native quote excluded by semantic model still prevents ambiguous target tap',async()=>{
 const {nativeQuoteTarget,nativeDiagnosticTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)';
 const shift=(row,dy)=>({...row,boundsInScreen:{...row.boundsInScreen,top:row.boundsInScreen.top+dy,bottom:row.boundsInScreen.bottom+dy},children:row.children.map(child=>shift(child,dy))});
 const state=screen([incoming(b,'已完成預約'),shift(incoming(a,'確認預約'),40)],chat);
 assert.equal(nativeQuoteTarget(state,chat,b,'已完成預約'),null,'other native card intersects the target, independently of model selection');
 assert.equal(nativeDiagnosticTarget(state,chat,b).target,null);
 const proof=nativeDiagnosticTarget(screen([incoming(b,'已完成預約'),shift(incoming(a,'確認預約'),450)],chat),chat,b);
 assert.ok(proof.target,'separate non-intersecting quote in same chat is not ambiguity');
});

test('AC-REPLY-PROOF-012: overlapping duplicate reference remains ambiguous even when another copy is clear',async()=>{
 const {nativeQuoteTarget,nativeDiagnosticTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)',reply='幫您安排好了';
 const shift=(row,dy)=>({...row,boundsInScreen:{...row.boundsInScreen,top:row.boundsInScreen.top+dy,bottom:row.boundsInScreen.bottom+dy},children:row.children.map(child=>shift(child,dy))});
 const state=screen([incoming(a,reply),shift(incoming(a,reply),450),shift(incoming(b,'確認預約'),500)],chat);
 assert.equal(nativeQuoteTarget(state,chat,a,reply),null,'an overlapping duplicate must not be removed from the uniqueness check');
 const proof=nativeDiagnosticTarget(state,chat,a);
 assert.equal(proof.target,null);
 assert.equal(proof.reason,'ambiguous_target');
});

test('AC-REPLY-PROOF-013: native scroll viewport distinguishes truly offscreen originals from visible quote targets',async()=>{
 const {nativeDiagnosticTarget,nativeDiagnosticOriginal,nativeQuoteTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)',reply='幫您安排好了';
 const list=(rows,bounds=[0,500,1080,2000])=>screen([native('chat_ui_message_list','',bounds,rows,{isScrollable:true})],chat);
 const outside=list([outgoing(a,msg(a),[460,200,1040,450]),incoming(a,reply)]);
 const target=nativeDiagnosticTarget(outside,chat,a).target;
 assert.ok(target,'a full original outside a verified native scroll viewport is not already visible');
 assert.ok(nativeQuoteTarget(outside,chat,a,reply));
 assert.equal(nativeDiagnosticOriginal(list([outgoing(a)]),chat,a,target).verified,true,'tap must reveal complete original inside viewport');
 assert.equal(nativeDiagnosticOriginal(outside,chat,a,target).verified,false,'unchanged clipped original is not a verified jump');
 const partial=list([outgoing(a,msg(a),[460,350,1040,700]),incoming(a,reply)]);
 assert.equal(nativeDiagnosticTarget(partial,chat,a).target,null,'any partially visible original remains a blocker');
 assert.equal(nativeDiagnosticTarget(list([incoming(a,reply)],[0,700,1080,2000]),chat,a).target,null,'clipped quote is never tappable');
});

test('AC-REPLY-PROOF-014: a visible partial duplicate or unknown native viewport never creates false uniqueness',async()=>{
 const {nativeDiagnosticTarget,nativeDiagnosticOriginal}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)',reply='幫您安排好了';
 const shift=(row,dy)=>({...row,boundsInScreen:{...row.boundsInScreen,top:row.boundsInScreen.top+dy,bottom:row.boundsInScreen.bottom+dy},children:row.children.map(child=>shift(child,dy))});
 const list=(rows,bounds=[0,700,1080,2000])=>screen([native('chat_ui_message_list','',bounds,rows,{isScrollable:true})],chat);
 const duplicate=list([incoming(a,reply),shift(incoming(a,reply),500)]);
 assert.equal(nativeDiagnosticTarget(duplicate,chat,a).target,null,'partially clipped duplicate cannot turn another exact match into a unique target');
 const original=outgoing(a);original.children=[native('chat_ui_contents','',[0,0,1250,2000],original.children,{isScrollable:true})];
 assert.equal(nativeDiagnosticTarget(screen([original,incoming()],chat),chat,a).target,null,'invalid scroll ancestry of original is not evidence of absence');
 const target=nativeDiagnosticTarget(screen([incoming()],chat),chat,a).target;assert.ok(target);
 assert.equal(nativeDiagnosticOriginal(list([outgoing(a)]),chat,a,target).verified,false,'partial original after tap cannot verify the complete original');
});

test('AC-REPLY-PROOF-015: independently authenticate co-visible original and incoming native quote without pretending a jump',async()=>{
 const {nativeDiagnosticTarget,nativeQuoteTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)',reply='幫您安排好了',full=msg(a);
 const orig=()=>outgoing(a,full,[460,185,1040,540]);
 const good=screen([orig(),incoming(a,reply)],chat);
 const direct=nativeDiagnosticTarget(good,chat,a);
 assert.equal(direct.reason,'co_visible_verified');assert.equal(direct.directVerified,true);assert.equal(direct.target,null);
 assert.equal(nativeQuoteTarget(good,chat,a,reply)?.directVerified,true);
 assert.equal(nativeQuoteTarget(good,chat,a,'其他回覆'),null);
 const list=(rows,bounds)=>screen([native('chat_ui_message_list','',bounds,rows,{isScrollable:true})],chat);
 const cases=[
  screen([outgoing(),incoming(a,reply)],chat), // physically overlapping
  screen([orig(),incoming(a,reply,full+'\n不同資料')],chat),
  screen([orig(),incoming(a,reply),orig()],chat),
  screen([orig(),incoming(a,reply),incoming(a,'尚未安排')],chat),
  screen([orig(),incoming(a,reply),incoming(a,reply)],chat),
  screen([orig(),native('chat_ui_row_text_message','',[110,600,565,930],[native('chat_ui_message_text',reply,[140,830,530,915])])],chat),
  screen([outgoing(a,full,[460,1000,1040,1300]),incoming(a,reply)],chat), // wrong order
  list([orig(),incoming(a,reply)],[0,400,1080,2000]), // partially clipped original
  screen([orig(),incoming(a,reply)],'其他群'),
 ];
 for(const state of cases){assert.notEqual(nativeDiagnosticTarget(state,chat,a).directVerified,true);assert.equal(nativeQuoteTarget(state,chat,a,reply),null);}
});

test('AC-REPLY-PROOF-016: co-visible diagnostics prove distinct mode with two native reads, no tap, and recheck live authority',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',chat='櫃檯通知(測試)',reply='幫您安排好了',full=msg(a);
 const good=screen([outgoing(a,full,[460,185,1040,540]),incoming(a,reply)],chat);
 for(const scen of [{ok:true},{after:screen([outgoing(a,full+'\n變更',[460,185,1040,540]),incoming(a,reply,full+'\n變更')],chat)},{after:screen([outgoing(a,full,[460,185,1040,540]),incoming(a,'尚未安排')],chat)},{after:screen([incoming(a,reply)],chat)},{revokeAt:5}]){
   let reads=0,checks=0,events=[],calls=[];
   const phone=mobilerunPhone({key:'mock',deviceId,onNativeDiagnostic:e=>events.push(e),fetchImpl:async(url,o)=>{
      calls.push([url,o.method]);assert.equal(o.method,'GET');
      if(url.endsWith('/ui-state'))return Response.json(++reads===1?good:scen.after??good);
      return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
   }});
   const proof=await phone.nativeQuoteDiagnostic({chat,reference:a},async()=>++checks<(scen.revokeAt??Infinity));
   assert.equal(proof.jumpVerified,false);
   assert.equal(proof.directVerified,Boolean(scen.ok));
   assert.equal(reads,2);
   assert.ok(calls.every(([,m])=>m==='GET'));
   assert.ok(!JSON.stringify(events).includes(full));assert.ok(!JSON.stringify(events).includes(reply));
 }
});

test('AC-REPLY-PROOF-017: co-visible normal semantic scan requires unchanged independently proven native evidence, never taps',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 const reply='幫您安排好了',full=msg(a);
 const good=screen([outgoing(a,full,[460,185,1040,540]),incoming(a,reply)]);
 for(const scen of [{ok:true},{after:screen([incoming(a,reply)])},{after:screen([outgoing(a,full+'\n變更',[460,185,1040,540]),incoming(a,reply,full+'\n變更')])},{revokeAt:4}]){
   let reads=0,checks=0;
   const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>++checks<(scen.revokeAt??Infinity),fetchImpl:async(url,o)=>{
     assert.equal(o.method,'GET');
     if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a)]}}});
     if(url.endsWith('/ui-state'))return Response.json(++reads===1?good:scen.after??good);
     return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
   }});
   const result=await phone.inspectReplyScan(entry);
   assert.deepEqual(result.candidates,scen.ok?[a]:[]);
   if(scen.ok)assert.equal(result.nativeReview?.reference,a);
 }
});

test('AC-REPLY-PROOF-018: signed orchestration preserves optional co-visible boolean separately from jump, rejects contradictory or malformed mode',async()=>{
 const {runNativeDiagnostic,emptyNativeProof}=await import('../supabase/functions/mobilerun-booking-relay/native-diagnostic.mjs');
 const proven={sameCredentialAccess:true,scopeOk:true,rawStructureOk:true,targetUnique:true,jumpVerified:false,directVerified:true};
 for(const sample of [proven,{...proven,jumpVerified:true},{...proven,directVerified:'true'},{...proven,scopeOk:false}]){
  let received;
  const actual=await runNativeDiagnostic({permit:a,claim:async()=>({lease:b,chat:'櫃檯通知(測試)',reference:c}),authorize:async()=>true,finish:async(_p,_l,result)=>{received=result;return result;},phoneFactory:()=>({nativeQuoteDiagnostic:async()=>sample})});
  if(sample===proven){assert.deepEqual(received,proven);assert.deepEqual(actual,proven);}
  else {assert.notEqual(actual.directVerified,true);assert.notEqual(actual.jumpVerified,true);}
 }
});

test('AC-REPLY-PROOF-019: directly visible proof cannot ignore screen-edge duplicate native anchors',async()=>{
 const {nativeDiagnosticTarget,nativeQuoteTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='櫃檯通知(測試)',reply='幫您安排好了',full=msg(a);
 const original=()=>outgoing(a,full,[460,185,1040,540]);
 const quote=()=>incoming(a,reply);
 const shift=(node,dy)=>({...node,boundsInScreen:{...node.boundsInScreen,top:node.boundsInScreen.top+dy,bottom:node.boundsInScreen.bottom+dy},children:node.children.map(child=>shift(child,dy))});
 const cases=[
  screen([original(),quote(),shift(original(),-300)],chat),
  screen([original(),quote(),shift(original(),2050)],chat),
  screen([original(),quote(),shift(quote(),-700)],chat),
  screen([original(),quote(),shift(quote(),1670)],chat),
 ];
 for(const state of cases){assert.notEqual(nativeDiagnosticTarget(state,chat,a).directVerified,true);assert.equal(nativeQuoteTarget(state,chat,a,reply),null);}
 const entirelyOffscreen=screen([original(),quote(),shift(original(),-600),shift(quote(),2000)],chat);
 assert.equal(nativeDiagnosticTarget(entirelyOffscreen,chat,a).directVerified,true,'fully outside screen is not visible ambiguity');
});

test('AC-REPLY-CAPTURE-001: authorized provider task uses one bounded native LINE capture preview only for candidate discovery',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',calls=[];
 const phone=mobilerunPhone({key:'mock',deviceId,replySubmitBudget:async()=>45000,fetchImpl:async(url,opts)=>{
   calls.push(JSON.parse(opts.body));return Response.json({id:'synthetic-task'});
 }});
 await phone.submitReplyScan({...scope,id:a,dispatchLease:b,allowCapture:true});
 assert.equal(calls.length,1,'reuse existing bounded provider task');
 const task=calls[0];assert.equal(task.maxSteps,30);assert.equal(task.executionTimeout,115);
 assert.equal(task.vision,true);assert.equal(task.accessibility,true);assert.equal(task.recordingEnabled,false);
 assert.match(task.task,/at most one LINE built-in chat capture/i);
 assert.match(task.task,/latest up to 10 message bubbles/i);
 assert.match(task.task,/preview only.*never save, download, share/i);
 assert.match(task.task,/candidate discovery only/i);
 assert.match(task.task,/close the capture preview.*exact chat header/i);
 assert.match(task.task,/unavailable.*fall back to the existing native quote flow/i);
 assert.match(task.task,/never.*screenshot.*as.*native anchor/i);
 assert.deepEqual(Object.keys(task.outputSchema.properties).sort(),['chat','chatUnique','observations','outcome']);
});

test('AC-REPLY-CAPTURE-002: image-only success never passes normal or review candidate authority',async()=>{
 const {verifiedReplyDecisions,nativeReviewCandidates}=await load();
 for(const observation of [candidate(a,{anchor:undefined}),candidate(a,{anchor:anchor(a,{jumpAction:'screenshot'})})]){
   const output={outcome:'observed',chat:scope.chat,chatUnique:true,observations:[observation]};
   const decisions=verifiedReplyDecisions(scope,output);
   assert.deepEqual(decisions,[{reference:a,decision:'review'}]);
   assert.deepEqual(nativeReviewCandidates(scope,output,decisions),[]);
 }
});

test('AC-REPLY-THREE-ONLY-B: three original reservations, only middle quoted reply and no inference from other messages',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const scoped={chat:scope.chat,references:[a,b,c],id:'10000000-0000-4000-8000-000000000060',dispatchLease:b,taskId:'scan-bound'};
 const deviceId='10000000-0000-4000-8000-000000000098',ready={id:deviceId,platform:'android',state:'ready',activeTaskId:null};
 const wording='已幫您保留好了';
 const scenarios=[{name:'only B quote',obs:[candidate(b,{replyText:wording})],expected:[b]},
 {name:'B quote plus ordinary A and own C',obs:[candidate(a,{quoteObserved:false}),candidate(b,{replyText:wording}),candidate(c,{inbound:false})],expected:[b]},
 {name:'no replies',obs:[],expected:[]},{name:'plain B text and own A reply',obs:[candidate(b,{quoteObserved:false}),candidate(a,{inbound:false})],expected:[]}];
 for(const scenario of scenarios){let reads=0,taps=0;const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async entry=>entry.id===scoped.id&&entry.dispatchLease===b&&entry.taskId===scoped.taskId,fetchImpl:async(url,opts)=>{
  if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:scenario.obs}}});
  if(url.endsWith('/ui-state'))return Response.json(++reads===1?screen([incoming(b,wording),outgoing(a,msg(a),[460,30,1040,490]),outgoing(c,msg(c),[460,1100,1040,1500])]):screen([outgoing(b)]));
  if(url.endsWith('/tap')){taps++;return new Response(null,{status:204});}return Response.json(ready);
 }});const result=await phone.inspectReplyScan(scoped);assert.deepEqual(result.candidates,scenario.expected,scenario.name);assert.deepEqual(result.review,[],scenario.name);assert.equal(taps,scenario.expected.length,scenario.name);assert.equal(reads,scenario.expected.length*2,scenario.name);}
});

test('AC-REPLY-PROOF-020: a model direction disagreement can proceed only through stable co-visible outgoing native original proof',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 const full=msg(a),reply='幫您安排好了';
 const original=outgoing(a,full,[460,185,1040,540]),good=screen([original,incoming(a,reply)]);
 const undecided=candidate(a,{anchor:anchor(a,{originalOutgoing:false})});
 for(const s of [
  {name:'independent two-read positive',ok:true,reads:2},
  {name:'only quote visible, no speculative tap',before:screen([incoming(a,reply)]),reads:1},
  {name:'original actually incoming',before:screen([outgoing(a,full,[100,185,550,540]),incoming(a,reply)]),reads:1},
  {name:'duplicate incoming original',before:screen([original,outgoing(a,full,[100,185,550,540]),incoming(a,reply)]),reads:1},
  {name:'native source disappears',after:screen([incoming(a,reply)]),reads:2},
  {name:'quote and body mismatch',before:screen([original,incoming(a,reply,full+'\n不同資料')]),reads:1},
  {name:'contradictory wording',obs:[{...undecided,replyText:'尚未安排'}],reads:0},
  {name:'duplicate observation',obs:[undecided,undecided],reads:0},
  {name:'wrong original reference',obs:[{...undecided,anchor:anchor(b,{originalOutgoing:false})}],reads:0},
  {name:'missing direction',obs:[{...undecided,anchor:anchor(a,{originalOutgoing:undefined})}],reads:0},
  {name:'revoked after first read',revokeAt:4,reads:1},
  {name:'revoked after two reads',revokeAt:5,reads:2},
 ]){
  let reads=0,checks=0;
  const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>++checks<(s.revokeAt??Infinity),fetchImpl:async(url,o)=>{
   assert.equal(o.method,'GET',s.name);
   if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,terminal:true,status:'completed',output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:s.obs??[undecided]}}});
   if(url.endsWith('/ui-state'))return Response.json(++reads===1?s.before??good:s.after??good);
   return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
  }});
  const result=await phone.inspectReplyScan(entry);
  assert.deepEqual(result.candidates,s.ok?[a]:[],s.name);
  assert.deepEqual(result.review,s.ok?[]:[a],s.name);
  assert.equal(reads,s.reads,s.name);
  assert.equal(result.nativeReview?.decision,s.ok?'success':undefined,s.name);
 }
});

test('AC-REPLY-PROOF-021: three scoped bookings and only middle direction-disputed native quote confirms the middle booking',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,references:[a,b,c],id:a,dispatchLease:b,taskId:'scan-bound'};
 const wording='已幫您保留好了';
 const state=screen([outgoing(b,msg(b),[460,185,1040,540]),incoming(b,wording),outgoing(c,msg(c),[460,1100,1040,1500])]);
 let reads=0;
 const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>true,fetchImpl:async(url,o)=>{
  assert.equal(o.method,'GET');
  if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,status:'completed',terminal:true,output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a),candidate(b,{replyText:wording,anchor:anchor(b,{originalOutgoing:false})}),candidate(c,{quoteObserved:false})]}}});
  if(url.endsWith('/ui-state')){reads++;return Response.json(state);}
  return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
 }});
 const result=await phone.inspectReplyScan(entry);
 assert.deepEqual(result.candidates,[b]);
 assert.deepEqual(result.review,[a]);
 assert.equal(result.nativeReview?.reference,b);
 assert.equal(reads,2);
});

test('AC-REPLY-PROOF-022: visible row direction cannot override an explicitly opposite native bubble',async()=>{
 const {nativeQuoteTarget}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const wording='幫您安排好了',chat=scope.chat;
 // The row leans left but its actual message text is positively right-
 // aligned. It must not serve as the incoming quote anchor.
 const contradictory=native('chat_ui_row_text_message','',[0,600,930,930],[
   native('chat_ui_replied_original','',[140,630,530,810],[native('chat_ui_content_text',msg(a),[150,640,515,800])]),
   native('chat_ui_message_text',wording,[700,830,920,915])]);
 assert.equal(nativeQuoteTarget(screen([contradictory]),chat,a,wording),null);
 // The original row leans right, yet the actual body is left-aligned.
 // A separate valid incoming reply must not make that a genuine sent message.
 const wrongOriginal=native('chat_ui_row_text_message','',[150,185,1080,540],[
   native('chat_ui_message_text',msg(a),[155,190,475,535])]);
 assert.equal(nativeQuoteTarget(screen([wrongOriginal,incoming(a,wording)]),chat,a,wording),null);
});

test('AC-REPLY-PROOF-023: prioritize co-visible full original and reply without artificial scroll before jump fallback',async()=>{
 const {replyScanSpec}=await load();const instructions=replyScanSpec(scope).task;
 assert.match(instructions,/Prefer leaving the full original and its actual incoming quote fully visible together/i);
 assert.match(instructions,/Only if co-visible proof is not possible,.*original booking bubble.*outside the visible screen/i);
 assert.match(instructions,/at most one per scan/i);
});

test('AC-REPLY-PROOF-024: normal worker emits only closed native-proof reasons for observed reply, never raw text or identifiers',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const key='secret-never-log',deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 const text='已登記',obs=candidate(a,{replyText:text});
 const checks=[{name:'visible ordinary text without quote',ui:screen([outgoing(a,msg(a),[460,185,1040,540])]),reason:'no_incoming_quote'},
   {name:'wrong semantic text from native quote',ui:screen([incoming(a,'其他合法字')]),reason:'reply_text_invalid'}];
 for(const c of checks){const events=[];let reads=0;const phone=mobilerunPhone({key,deviceId,authorizeReplyScan:async()=>true,onNativeDiagnostic:e=>events.push(e),fetchImpl:async(url,o)=>{
   assert.equal(o.method,'GET');
   if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,status:'completed',terminal:true,output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[obs]}}});
   if(url.endsWith('/ui-state')){reads++;return Response.json(c.ui);}return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
 }});
 const out=await phone.inspectReplyScan(entry);assert.deepEqual(out.candidates,[]);assert.deepEqual(out.review,[a]);assert.equal(reads,1);
 assert.ok(events.some(e=>e.stage==='native_target'&&e.outcome===c.reason),c.name);
 assert.ok(events.every(e=>Object.keys(e).every(k=>['stage','outcome','httpStatus'].includes(k))));
 for(const sensitive of [key,deviceId,entry.id,entry.taskId,scope.chat,text,'其他合法字'])assert.ok(!JSON.stringify(events).includes(sensitive));
 }
});

test('AC-REPLY-CAPTURE-003: follow-up or unmarked room claims use native quotes only, no second LINE capture',async()=>{
 const {replyScanSpec}=await load();
 for(const allowCapture of [true,false,undefined,null,'true',1]){
  const {task}=replyScanSpec({...scope,references:[a],allowCapture});
  assert.equal(task.includes('attempt at most one LINE built-in chat capture'),allowCapture===true);
  if(allowCapture!==true)assert.match(task,/do not open LINE.*capture/i);
  assert.match(task,/actual LINE quote-card/);
  assert.match(task,/complete 預約識別碼/);
  assert.match(task,/Ignore any ordinary message/);
 }
});

test('AC-REPLY-STALE-001: only an expired bound task missing at provider with a fresh idle device releases to review',async()=>{
 const {replyWorkerTick}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 for(const [status,expired,busy,fresh,release] of [
  [404,true,false,null,true],[410,true,false,'',true],[404,false,false,null,false],
  [404,true,true,null,false],[404,true,false,'other-task',false],[404,true,false,undefined,false],
  [404,true,false,'offline',false],[503,true,false,null,false],[403,true,false,null,false],
 ]){
  const calls=[];
  const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>true,fetchImpl:async(url,opts)=>{
   assert.equal(opts.method,'GET');
   if(url.endsWith('/tasks/scan-bound'))return new Response(null,{status});
   if(url.endsWith('/devices/'+deviceId)){
    calls.push('device');
    if(fresh==='offline')return new Response(null,{status:503});
    return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:fresh});
   }
   assert.fail('unexpected device operation');
  }});
  const queue={replySnapshot:async()=>({active:{id:a,status:'running',expired,taskId:'scan-bound',scope}}),
   replyAbandon:async(l,id)=>{assert.equal(l,b);assert.equal(id,a);calls.push('review');return true;}};
  const out=await replyWorkerTick({queue,phone,lease:b,snapshot:{phase:'owned'},device:{state:'ready',busy}});
  assert.equal(out,release?'reply_review':'reply_wait');
  assert.deepEqual(calls,release?['device','review']:expired&&!busy&&[404,410].includes(status)?['device']:[]);
 }
});

test('AC-REPLY-HANDOFF-001: both task modes end on a stable normal chat without keyboard, overlay or input',async()=>{
 const {replyScanSpec}=await load();
 for(const allowCapture of [true,false]){
  const {task}=replyScanSpec({...scope,allowCapture});
  assert.match(task,/before returning observed.*normal LINE chat.*exact header/i);
  assert.match(task,/dismiss.*keyboard.*without typing.*sending/i);
  assert.match(task,/search results.*preview.*menu.*overlay/i);
  assert.match(task,/no focused editor.*stable/i);
  assert.match(task,/chat_not_found.*chat itself.*reference/i);
  assert.match(task,/within the existing step budget/i);
 }
});

test('AC-REPLY-HANDOFF-002: invalid native screen is scoped to read stage, fail-closed, anonymous and bounded',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const key='test-key-should-stay-private',deviceId='10000000-0000-4000-8000-000000000098';
 const entry={...scope,id:a,dispatchLease:b,taskId:'scan-bound'};
 const both=()=>screen([outgoing(a,msg(a),[460,185,1040,540]),incoming()]);
 const check=async(states,stage,reason,expectedTaps,primary)=>{
  const events=[],calls=[];let reads=0;
  const phone=mobilerunPhone({key,deviceId,authorizeReplyScan:async()=>true,onNativeDiagnostic:e=>events.push(e),fetchImpl:async(url,o)=>{
    calls.push([o.method,url.split('/').pop()]);
    if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,status:'completed',terminal:true,output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(),candidate(b)]}}});
    if(url.endsWith('/ui-state'))return Response.json(states[reads++]);
    if(url.endsWith('/tap'))return Response.json({});
    return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
  }});
  const out=await phone.inspectReplyScan(entry);
  assert.deepEqual(out.candidates,[]);assert.deepEqual(out.review,[a,b]);assert.equal(out.nativeReview,undefined);
  assert.equal(reads,states.length);assert.deepEqual(calls.filter(([method])=>method!=='GET'),expectedTaps?[['POST','tap']]:[]);
  assert.ok(events.some(e=>e.outcome===primary),primary);
  assert.deepEqual(events.filter(e=>e.stage.startsWith('native_screen_')),[{stage,outcome:reason}]);
  for(const value of [key,deviceId,a,b,scope.chat,'私人資料',candidate().replyText,entry.taskId])assert.ok(!JSON.stringify(events).includes(value));
 };
 const cases=[
  ['state_missing',()=>null],['state_missing',s=>{delete s.phone_state;}],
  ['app_mismatch',s=>{s.phone_state.packageName='私人資料';}],
  ['input_unknown',s=>{delete s.phone_state.isEditable;}],['input_unknown',s=>{s.phone_state.keyboardVisible='false';}],
  ['keyboard_visible',s=>{s.phone_state.keyboardVisible=true;}],['editor_active',s=>{s.phone_state.isEditable=true;}],
  ['dimensions_invalid',s=>{s.device_context.screen_bounds.width=0;}],
  ['tree_invalid',s=>{s.a11y_tree.children.push(null);}],
  ['header_unavailable',s=>{s.a11y_tree.children.shift();}],
  ['header_ambiguous',s=>{s.a11y_tree.children.push(structuredClone(s.a11y_tree.children[0]));}],
  ['header_mismatch',s=>{s.a11y_tree.children[0].text='私人資料';}],
  ['header_clipped',s=>{s.a11y_tree=native('list','',[0,120,1080,2400],s.a11y_tree.children,{isScrollable:true});}],
  ['viewport_unknown',s=>{s.a11y_tree.children.push(native('list','',[0,1000,1150,2000],[outgoing(b,'私人資料',[460,1200,1040,1450])],{isScrollable:true}));}]
 ];
 for(const [reason,mutate] of cases){
  const state=both();
  await check([mutate(state)===null?null:state],'native_screen_before',reason,0,'screen_invalid');
 }
 await check([both(),screen([incoming()],'私人資料')],'native_screen_after','header_mismatch',0,'co_visible_changed');
 await check([screen([incoming()]),null],'native_screen_after','state_missing',1,'original_screen_invalid');
});

test('AC-REPLY-JUMP-001: one scoped reservation hands off before tap; the preview is never the proof',async()=>{
 const {replyScanSpec,verifiedReplyDecisions}=await load();
 for(const allowCapture of [true,false]){
  const {task,outputSchema}=replyScanSpec({...scope,references:[a],allowCapture});
  assert.match(task,/native_quote_ready.*do not tap/i);
  assert.match(task,/service.*tap.*預約識別碼：.*original/i);
  assert.ok(outputSchema.properties.observations.items.properties.anchor.anyOf[1].properties.jumpAction.enum.includes('native_quote_ready'));
 }
 const pending=candidate(a,{originalCreated:false,anchor:{jumpAction:'native_quote_ready',chatAfterJump:'',originalOutgoing:false,originalReferenceLine:''}});
 assert.deepEqual(verifiedReplyDecisions({...scope,references:[a]},{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[pending]}),[]);
});

test('AC-REPLY-JUMP-002: one authenticated tap binds the exact original code before deciding and never guesses a booking',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 const entry={...scope,references:[a],id:a,dispatchLease:b,taskId:'scan-bound'};
 const marker={jumpAction:'native_quote_ready',chatAfterJump:'',originalOutgoing:false,originalReferenceLine:''};
 const label='預約識別碼：',line=label+a,full=line+'\n日期：2026-12-28\n時間：10:00\n項目：合成',short=label+a.slice(0,12)+'…';
 const reply='預約成功',quote=(text=line,wording=reply)=>incoming(a,wording,text);
 const positive={taps:1,reads:2,decision:'success'};
 for(const t of [
  {name:'only identifier in preview',...positive},
  {name:'abbreviated native preview with specific prefix',preview:short,...positive},
  {name:'abbreviated body',preview:line+'\n日期：2026-12…',...positive},
  {name:'full legacy original',preview:msg(a),after:screen([outgoing(a)]),...positive},
  {name:'clipped reference after jump',after:screen([outgoing(a,short+'\n日期：2026-12-28\n時間：10:00')]),taps:1,reads:2},
  {name:'not the jumped code',after:screen([outgoing(b)]),taps:1,reads:2},
  {name:'duplicate reference lines',after:screen([outgoing(a,full+'\n'+line)]),taps:1,reads:2},
  {name:'cancellation',after:screen([outgoing(a,full+'\n-----取消預約-----')]),taps:1,reads:2},
  {name:'wrong room',after:screen([outgoing(a,full)],'別群'),taps:1,reads:2},
  {name:'outgoing not new',before:screen([quote(),outgoing(a,full,[460,180,1040,510])]),reads:1},
  {name:'copied code only',after:screen([outgoing(a,line)]),taps:1,reads:2},
  {name:'incoming copy',after:screen([outgoing(a,full,[70,500,560,1100])]),taps:1,reads:2},
  {name:'partial preview would match adjacent original',preview:short,after:screen([outgoing(a,full),outgoing(b,msg(b),[460,1160,1040,1500])]),taps:1,reads:2},
  {name:'partial preview with wrong visible text',preview:line+'\n日期：2026-03…',taps:1,reads:2},
  {name:'conflicting quote after jump',after:screen([outgoing(a,full,[460,180,1040,510]),quote(line,'無法登記')]),taps:1,reads:2},
  {name:'same original card still visible after jump',after:screen([outgoing(a,full,[460,180,1040,510]),quote()]),...positive},
  {name:'unmarked longer body after jump',preview:full.slice(0,-1),taps:1,reads:2},
  {name:'second code with whitespace',after:screen([outgoing(a,full+'\n 預約識別碼：'+b)]),taps:1,reads:2},
  {name:'other message partly hidden by screen edge',preview:short,after:screen([outgoing(a,full),outgoing(b,msg(b),[460,2100,1040,2500])]),taps:1,reads:2},
  {name:'wrong preview',preview:label+b,reads:1},
  {name:'missing quote reference',preview:'一般對話',reads:1},
  {name:'no code fragment',preview:label+'…',reads:1},
  {name:'ordinary success',before:screen([outgoing(a,reply,[70,500,560,1100])]),reads:1},
  {name:'ambiguous quoted reply',before:screen([quote(),quote()]),reads:1},
  {name:'actual reply differs',before:screen([quote(line,'尚未預約成功')]),reads:1},
  {name:'ambiguous observation',twice:true},
  {name:'multiple scoped references',refs:[a,b]},
  {name:'agent supplies unverified anchor',marker:{...marker,originalReferenceLine:line}},
  {name:'dismissed keyboard not established',before:{...screen([quote()]),phone_state:{packageName:PKG,keyboardVisible:true,isEditable:false}},reads:1},
  {name:'authority lost before tap',reads:1,revokeAt:4},
  {name:'authority lost after tap',reads:1,taps:1,revokeAt:5},
  {name:'authority lost before commit',reads:2,taps:1,revokeAt:6},
  ...['尚未預約成功','收到','可以嗎？','如果有空就幫您安排'].map(wording=>({name:wording,wording,taps:1,reads:2,decision:'unclear'})),
  {name:'declined',wording:'目前客滿',classification:'not_success',taps:1,reads:2,decision:'not_success'}
 ]){
  let reads=0,taps=0,checks=0;const points=[];
  const obs=candidate(a,{replyText:t.wording??reply,originalCreated:false,anchor:t.marker??marker,classification:t.classification??'success'});
  const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>++checks<(t.revokeAt??Infinity),fetchImpl:async(url,opts)=>{
    if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,status:'completed',terminal:true,output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:t.twice?[obs,obs]:[obs]}}});
    if(url.endsWith('/ui-state'))return Response.json(++reads===1?t.before??screen([quote(t.preview,obs.replyText)]):t.after??screen([outgoing(a,full)]));
    if(url.endsWith('/tap')){taps++;points.push(JSON.parse(opts.body));return new Response(null,{status:204});}
    return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
  }});
  const actual=await phone.inspectReplyScan({...entry,references:t.refs??entry.references});
  assert.equal(reads,t.reads??0,t.name);assert.equal(taps,t.taps??0,t.name);
  assert.deepEqual(points,t.taps?[{x:335,y:720}]:[],t.name);
  assert.deepEqual(actual.candidates,t.decision==='success'?[a]:[],t.name);
  assert.equal(actual.nativeReview?.decision,t.decision,t.name);
  if(t.decision)assert.equal(actual.nativeReview.reference,a);
 }
});

test('AC-REPLY-JUMP-003: opening an authorized room never means searching messages for a copied code',async()=>{
 const {replyScanSpec}=await load();
 for(const allowCapture of [true,false])for(const references of [[a],[a,b]]){
  const {task}=replyScanSpec({...scope,references,allowCapture});
  assert.match(task,/never copy, type or paste.*identifier.*message search/i);
  assert.match(task,/never use search results.*jump/i);
  assert.doesNotMatch(task,/targeted native lookup/i);
 }
});

test('AC-REPLY-JUMP-004: a legacy tap rejects conflicting same-booking cards, including shortened references',async()=>{
 const {nativeQuoteTarget,nativeQuoteOriginal}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const text='預約成功',first=incoming(a,text),top=outgoing(a,msg(a),[460,160,1040,500]);
 const target=nativeQuoteTarget(screen([first]),scope.chat,a,text);
 assert.ok(target?.point);
 assert.equal(nativeQuoteOriginal(screen([top,first]),scope.chat,a,target),true);
 assert.equal(nativeQuoteOriginal(screen([top,incoming(b,'無法登記')]),scope.chat,a,target),true);
 const shift=node=>({...node,boundsInScreen:{...node.boundsInScreen,top:node.boundsInScreen.top+500,bottom:node.boundsInScreen.bottom+500},children:node.children.map(shift)});
 for(const preview of [msg(a),'預約識別碼：'+a,'預約識別碼：'+a.slice(0,12)+'…']){
  const conflicting=incoming(a,'無法登記',preview);
  assert.equal(nativeQuoteOriginal(screen([top,conflicting]),scope.chat,a,target),false,'changed reply after tap');
  assert.equal(nativeQuoteTarget(screen([first,shift(conflicting)]),scope.chat,a,text),null,'duplicate before tap');
  assert.equal(nativeQuoteTarget(screen([top,first,shift(conflicting)]),scope.chat,a,text),null,'duplicate in co-visible mode');
 }
});

for(const mode of ['native_quote_ready','native_quote']){
 test('AC-REPLY-JUMP-005: '+mode+' never confirms bare contacts, questions or explicit failures even with a positive model decision',async()=>{
  const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
  const deviceId='10000000-0000-4000-8000-000000000098',entry={...scope,references:[a],id:a,dispatchLease:b,taskId:'scan-bound'};
  const handoff=mode==='native_quote_ready'?{originalCreated:false,anchor:{jumpAction:mode,chatAfterJump:'',originalOutgoing:false,originalReferenceLine:''}}:{};
  const results=[];
  for(const [wording,expected] of [
   ['預約成功了嗎',false],['已登記嗎！',false],['這筆登記失敗',false],['沒有空位',false],['沒有空檔',false],['請問是否已確認',false],
   ['0900000000',false],['https://example.test',false],['。',false],['👍',false],['10:30',false],['收到，0900000000',false],
   ['已經為您保留時段',true],[' 預約成功　',true],['已幫您登記，0900000000',true]
  ]){
   const obs=candidate(a,{...handoff,replyText:wording.trim()});
   let reads=0,taps=0;
   const phone=mobilerunPhone({key:'mock',deviceId,authorizeReplyScan:async()=>true,fetchImpl:async url=>{
    if(url.endsWith('/tasks/scan-bound'))return Response.json({task:{id:'scan-bound',deviceId,status:'completed',terminal:true,output:{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[obs]}}});
    if(url.endsWith('/ui-state'))return Response.json(++reads===1?screen([incoming(a,wording)]):screen([outgoing(a)]));
    if(url.endsWith('/tap')){taps++;return new Response(null,{status:204});}
    return Response.json({id:deviceId,state:'ready',platform:'android',activeTaskId:null});
   }});
   const result=await phone.inspectReplyScan(entry);
   assert.ok(reads<=2&&taps<=1);
   assert.ok(!JSON.stringify(result).includes('0900000000'));
   if(JSON.stringify(result.candidates)!==JSON.stringify(expected?[a]:[])||
     (result.nativeReview?.decision==='success')!==expected||(!expected&&!result.review.includes(a)))results.push(wording);
  }
  assert.deepEqual(results,[]);
 });
}

for(const size of [5,10])test('AC952-QUOTE-01: native interleaved '+size+' originals map in server order without exposing chat data',async()=>{
 const {sources,row,read}=await nativeBatch(size,scope.chat);
 const rows=sources.map((_,i)=>row((i*3+1)%size,i,i%2?'確認預約':'預約成功'));
 const ids=sources.map(s=>s.reference);
 assert.deepEqual(read(rows),ids);
 rows[2].children.shift(); // ordinary affirmative text alone
 const excluded=(2*3+1)%size;
 assert.deepEqual(read(rows),ids.filter((_,i)=>i!==excluded));
 assert.deepEqual(read(rows,[],scope.chat),[]);
 assert.deepEqual(read(rows,sources,'別店'),[]);
});
test('AC952-QUOTE-02: only the dedicated quote and independent exact reply description may agree',async()=>{
 const {row,read,sources,match}=await nativeBatch(2,scope.chat);
 const id=sources[0].reference;
 const direct=row(0);direct.children[0].children=[];direct.children[0].text=sources[0].original;
 assert.deepEqual(read([direct]),[id]);
 for(const mutate of [
  (q,t)=>delete t.contentDescription,
  (q,t)=>t.contentDescription=sources[1].original,
  (q,t)=>t.contentDescription='轉寄 '+sources[0].original,
  q=>q.children[0].text=q.children[0].text.split('\n')[0],
  q=>q.children[0].text+='…',
  q=>q.children[0].text='-----取消預約-----\n'+sources[0].original,
  q=>q.children[0].text=sources[0].original.replace('12:20','12:21'),
  q=>q.children[0].text+='\n預約識別碼：c7b8801d10',
  q=>q.text=sources[1].original,
  q=>q.children.push(structuredClone(q.children[0])),
  q=>q.isVisibleToUser=false,
  q=>q.boundsInScreen.bottom+=30,
  (q,t)=>t.text='預約成功？',
  (q,t)=>t.text='確認預約\u200b',
  (q,t)=>t.packageName='other',
  (q,t,r)=>r.children.push(structuredClone(t)),
  (q,t,r)=>r.children.push(structuredClone(q)),
  (q,t,r)=>r.children.push(native('metadata','轉寄',[20,205,80,230])),
 ]){
  const r=row(0);mutate(...r.children,r);
  assert.deepEqual(read([r]),[],String(mutate));
 }
 const uncertain=screen([row(0)]);uncertain.phone_state.keyboardVisible=true;
 assert.deepEqual(match(uncertain,scope.chat,sources),[]);
 const clipped=native('viewport','',[0,240,1080,2300],[row(0)],{isScrollable:true});
 assert.deepEqual(read([clipped]),[]);
 const own=row(0);
 for(const n of [own,...own.children,own.children[0].children[0]]){
  n.boundsInScreen.left+=390;n.boundsInScreen.right+=390;
 }
 assert.deepEqual(read([own]),[]);
 const foreign=screen([row(0)]);foreign.phone_state.packageName='other';
 assert.deepEqual(match(foreign,scope.chat,sources),[]);
 const other=screen([row(0)]);other.a11y_tree.children.push(structuredClone(other.a11y_tree.children[0]));
 assert.deepEqual(match(other,scope.chat,sources),[]);
 assert.deepEqual(read([row(0)],[{reference:'c7b8801d10',original:sources[0].original}]),[]);
 assert.deepEqual(read([row(0)],[{reference:id,original:sources[0].original.split('\n')[0]}]),[]);
});
test('AC952-QUOTE-03: conflicting or duplicate replies veto only the affected booking, including partial copies',async()=>{
 const {row,read,sources}=await nativeBatch(2,scope.chat);
 const other=sources[1].reference;
 for(const reply of ['確認預約','預約成功','取消','還沒確認']){
  const rows=[row(0),row(1,1),row(0,2,reply)];
  assert.deepEqual(read(rows),[other]);
  rows[2].children[0].isVisibleToUser=false;
  assert.deepEqual(read(rows),[other]);
 }
 const collision={...sources[0],reference:sources[0].reference.replace('1070','1071')};
 assert.deepEqual(read([row(0),row(1,1)],[...sources,collision]),[other]);
 assert.deepEqual(read([row(0),row(1,0)]),[]);
 const cross=row(0);cross.children[1].contentDescription=sources[1].original;
 assert.deepEqual(read([cross,row(1,1)]),[]);
});
