const test=require('node:test'),assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/reply.mjs');
const a='c7b8801d-5970-4fbe-a53d-77a82d019e61',b='d7b8801d-5970-4fbe-a53d-77a82d019e61',c='e7b8801d-5970-4fbe-a53d-77a82d019e61';
const candidate=(ref=a,over={})=>({reference:ref,quoteObserved:true,inbound:true,originalCreated:true,classification:'success',replyText:'幫您安排好了',...over});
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
 for(const replyText of ['收到','OK','尚未預約成功','已登記嗎？','如果有空就幫你登記','幫您詢問','取消預約','客滿','改成10:30','尚未完成登記','晚點通知您']){
  assert.deepEqual(verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(a,{replyText})]}),[{reference:a,decision:'review'}],replyText);
 }
 assert.deepEqual(verifiedReplyDecisions(scope,{outcome:'observed',chat:scope.chat,chatUnique:true,observations:[candidate(),candidate(a,{replyText:'沒有位子',classification:'not_success'})]}),[{reference:a,decision:'review'}]);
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
 const phone=mobilerunPhone({key:'mock',deviceId:id,fetchImpl,authorizeReplyScan:async x=>x.id===a&&x.dispatchLease===b});
 await assert.rejects(phone.submitReplyScan({...entry,dispatchLease:c}),/REPLY_SCAN_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 assert.equal(await phone.submitReplyScan(entry),'synthetic-task');
 assert.equal(calls.length,1);
 const body=JSON.parse(calls[0].opts.body);
 assert.equal(body.deviceId,id);assert.equal(body.recordingEnabled,false);
 assert.match(body.task,/Never send/);assert.ok(body.outputSchema.properties.observations);
});

test('root reply settings API uses verified actor, refuses production and malformed values',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const calls=[],actor='U'+'1'.repeat(32);
 const run=async(root,input={},url='https://bmwhojszsnxliekkhrka.supabase.co')=>{
  const handler=createPlatformHandler({publicSupabaseUrl:url,allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:actor,issuedAtMs:Date.now()-1000}),
   db:{rpc:async(name,args)=>{calls.push({name,args});if(name==='consume_api_rate_limit')return {data:true};if(name==='platform_is_super_admin')return {data:root};
    if(name==='platform_mobilerun_reply_settings')return {data:{enabled:args.p_enabled,intervalMinutes:args.p_interval}};
    return {error:{message:'unexpected rpc'}};}}});
  return handler(new Request('https://fixture.test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'platform.root.mobilerun.reply.save',idToken:'synthetic',tenantId:a,enabled:true,intervalMinutes:30,destinations:[b],revision:null,...input})}));
 };
 assert.equal((await run(false)).status,403);
 assert.equal((await run(true,{},'https://production.fixture.test')).status,404);
 assert.equal((await run(true,{intervalMinutes:0})).status,400);
 assert.equal((await run(true,{intervalMinutes:1.5})).status,400);
 assert.equal((await run(true,{destinations:[b,b]})).status,400);
 assert.equal((await run(true,{actor:'forged'})).status,400);
 assert.ok(calls.every(x=>x.name!=='platform_mobilerun_reply_settings'));
 assert.equal((await run(true)).status,200);
 const last=calls.at(-1);
 assert.equal(last.name,'platform_mobilerun_reply_settings');
 assert.equal(last.args.p_actor,actor);assert.equal(last.args.p_tenant,a);assert.equal(last.args.p_root,true);
 assert.equal(last.args.p_interval,30);assert.deepEqual(last.args.p_destinations,[b]);
});

test('ordinary settings route derives tenant from the verified selected store and never accepts an actor or store-ID override',async()=>{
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
 assert.equal((await run(true,{tenantId:c})).status,400);
 assert.equal((await run(false)).status,403);
 assert.equal((await run(true)).status,200);
 const last=calls.at(-1);assert.equal(last.args.p_root,false);assert.equal(last.args.p_actor,actor);assert.equal(last.args.p_tenant,a);
});

test('reply inspection verifies current scan scope and provider task before returning minimal candidate references',async()=>{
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
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:[a],review:[b]});
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.mobilerun.ai/v1/tasks/scan-bound');
 assert.equal(calls[0].method,'GET');
 const complete=provider;
 provider={...complete,creditsUsed:2.5,steps:4,createdAt:'2026-12-23T01:00:00Z',claimedAt:'2026-12-23T01:00:02Z',finishedAt:'2026-12-23T01:00:05Z'};
 assert.deepEqual(await phone.inspectReplyScan(entry),{terminal:true,outcome:'observed',candidates:[a],review:[b],metrics:{providerQueueMs:2000,providerRunMs:3000,steps:4,taskCredits:2.5}});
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
