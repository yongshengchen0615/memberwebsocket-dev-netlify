const test=require('node:test'),assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
const seed={reference:'TEST-11223344',bookingDate:'2026-12-24',startTime:'08:30',name:'合成王小姐',phone:'0900000000',partySize:2,participants:[
 {position:1,gender:'female',technicianName:'10',items:[{serviceTitle:'指壓60分',quantity:1}]},
 {position:2,gender:'male',technicianName:'06',items:[{serviceTitle:'腳底40分',quantity:2}]},
]};
test('AC-001 uses the original clipboard style for every guest; contact is explicit opt-in',async()=>{
 const {formatRelayBooking}=await load();
 const text=formatRelayBooking(seed);
 assert.match(text,/日期：2026-12-24\n時間：08:30/);
 assert.match(text,/預約人數：2 位\n\n第一位預約\n性別：女\n預約項目：指壓60分\n預約技師：10/);
 assert.match(text,/第二位預約\n性別：男\n預約項目：腳底40分 × 2\n預約技師：06/);
 assert.doesNotMatch(text,/0900000000|合成王小姐/);
 assert.match(formatRelayBooking(seed,{allowContact:true}),/預約人：合成王小姐\n電話：0900000000/);
 assert.throws(()=>formatRelayBooking({...seed,participants:seed.participants.slice(0,1)}),/RELAY_INCOMPLETE_BOOKING/);
});
test('AC-002 queued and active reservations keep the same device on until drained',async()=>{
 const {nextRelayAction}=await load();
 const ready={state:'ready',busy:false}, stopped={state:'stopped',busy:false};
 assert.equal(nextRelayAction({device:stopped,queued:2}),'resume');
 assert.equal(nextRelayAction({device:{state:'starting',busy:false},queued:2}),'wait');
 assert.equal(nextRelayAction({device:ready,ownsDevice:true,queued:2}),'claim');
 assert.equal(nextRelayAction({device:ready,queued:2}),'wait','a manually started phone is not ours');
 assert.equal(nextRelayAction({device:ready,ownsDevice:true,queued:1,active:{state:'running',taskId:'id1'}}),'inspect');
 assert.equal(nextRelayAction({device:ready,ownsDevice:true,queued:1}),'claim');
 assert.equal(nextRelayAction({device:ready,ownsDevice:true,queued:0,idleGraceElapsed:false}),'wait');
 assert.equal(nextRelayAction({device:ready,ownsDevice:true,queued:0,idleGraceElapsed:true}),'reserve_stop');
 assert.equal(nextRelayAction({device:stopped,queued:0,idleGraceElapsed:true}),'wait');
});
test('AC-003 ambiguous outcome is never replayed; exact evidence is required',async()=>{
 const {classifyRelayTask,nextRelayAction}=await load();
 const job={reference:'TEST-11223344',destination:'櫃檯通知(測試)'};
 const output={outcome:'sent_observed',reference:job.reference,chat:job.destination};
 assert.equal(classifyRelayTask(job,{terminal:true,status:'completed',output}),'sent');
 for(const bad of [{...output,chat:'其他'}, {...output,reference:'TEST-DIFFERENT'}, {...output,outcome:'uncertain'}, null])
  assert.equal(classifyRelayTask(job,{terminal:true,status:'completed',output:bad}),'review');
 assert.equal(classifyRelayTask(job,{terminal:false,status:'running',output}),'wait');
 assert.equal(nextRelayAction({device:{state:'ready'},queued:2,active:{state:'submitting'}}),'wait');
 assert.equal(nextRelayAction({device:{state:'ready'},queued:2,active:{state:'submitting',expired:true}}),'review');
});
test('AC-004 a two-booking burst boots once, then sends both before it can stop',async()=>{
 const {relayTick}=await load();
 const events=[], list=['TEST-11223344','TEST-11223345'];
 let device={state:'stopped',busy:false},phase='off',leaseFree=true,active=null,receipt=null,grace=false;
 const queue={
  acquire:async()=>{if(!leaseFree)return null;leaseFree=false;return 'lease';},
  release:async()=>{leaseFree=true;},
  snapshot:async()=>({queued:list.length,active,phase,enabled:true,idleGraceElapsed:grace}),
  reserveResume:async()=>{assert.equal(phase,'off');phase='starting';return true;},
  reconcileReady:async()=>{phase=list.length||active?'owned':'stopping';return phase;},
  reconcileDevice:async(_lease,state)=>{phase=state==='stopped'?'off':'owned';return true;},
  markIdle:async()=>list.length===0&&!active,
  claim:async()=>{const reference=list.shift();active={id:reference,reference,destination:'櫃檯通知(測試)',state:'submitting'};return {...active,booking:{...seed,reference}};},
  recordTask:async(_lease,id,taskId)=>{assert.equal(active.id,id);active={...active,taskId,state:'running'};return true;},
  finish:async(_lease,id,status)=>{assert.equal(active.id,id);events.push(status+':'+id);active=null;},
  reserveStopIfEmpty:async()=>{if(list.length||active)return false;phase='stopping';return true;},
 };
 const phone={
  status:async()=>device,
  resume:async()=>{events.push('resume');device={state:'ready',busy:false};},
  submit:async entry=>{events.push('submit:'+entry.reference);receipt={terminal:true,status:'completed',output:{outcome:'sent_observed',chat:entry.destination,reference:entry.reference}};return 'task:'+entry.reference;},
  inspect:async()=>receipt,
  stop:async()=>{assert.equal(list.length,0);events.push('stop');device={state:'stopped',busy:false};},
 };
 assert.equal(await relayTick({queue,phone}),'resume');
 assert.equal(await relayTick({queue,phone}),'claim','an owned phone that just became ready dispatches in this tick');
 for(let i=0;i<3;i++)await relayTick({queue,phone});
 assert.equal(await relayTick({queue,phone}),'idle');
 grace=true;
 assert.equal(await relayTick({queue,phone}),'reserve_stop');
 assert.deepEqual(events,['resume','submit:TEST-11223344','sent:TEST-11223344','submit:TEST-11223345','sent:TEST-11223345','stop']);
 list.push('TEST-11223346');
 device={state:'ready',busy:false};
 assert.equal(await relayTick({queue,phone}),'wait');
 assert.equal(list.length,1);
 device={state:'stopped',busy:false};
 assert.equal(await relayTick({queue,phone}),'reconciled');
 assert.equal(await relayTick({queue,phone}),'resume');
 assert.equal(await relayTick({queue,phone}),'claim');
 assert.equal(await relayTick({queue,phone}),'inspect');
 assert.deepEqual(events.slice(-3),['resume','submit:TEST-11223346','sent:TEST-11223346']);
});
test('AC-005 phone adapter locks recipient and device, and makes one POST on errors',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {formatRelayBooking}=await load();
 const calls=[],id='10000000-0000-4000-8000-000000000098';
 const phone=mobilerunPhone({key:'fake-mock-key',deviceId:id,fetchImpl:async (url,opts)=>{
  calls.push({url,opts});
  return new Response('{}',{status:503});
 }});
 await assert.rejects(phone.submit({reference:seed.reference,destination:'別的群組'},formatRelayBooking(seed)),/RELAY_DESTINATION/);
 assert.equal(calls.length,0);
 await assert.rejects(phone.submit({reference:seed.reference,destination:'櫃檯通知(測試)'},formatRelayBooking(seed)),/503/);
 assert.equal(calls.length,1);
 assert.equal(calls[0].url,'https://api.mobilerun.ai/v1/tasks');
 assert.equal(JSON.parse(calls[0].opts.body).deviceId,id);
 assert.equal(calls[0].opts.redirect,'error');
});

test('AC-896-001 member creation and cancellation keep internal identifiers out of the LINE text',async()=>{
 const {formatRelayBooking}=await load();
 const text=formatRelayBooking({...seed,eventKind:'cancelled',bookingReference:'TEST-AABBCCDD11223344'});
 assert.match(text,/^-----取消預約-----\n/);
 assert.match(text,/^-----取消預約-----\n日期：/);
 const created=formatRelayBooking(seed);
 assert.match(created,/^日期：/);
 for (const body of [created,text]) assert.doesNotMatch(body,/測試|請勿登記|TEST-|原預約編號/);
 assert.match(text,/第二位預約/);
});

test('authorized acceptance uses ordinary copy, retains internal reference and verifies a fresh outgoing bubble',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const booking={...seed,eventKind:'cancelled',bookingReference:'TEST-AABBCCDD11223344',adminNote:'不應轉傳'};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true});
 assert.match(message,/^-----取消預約-----\n日期：/);
 assert.match(message,/預約人：合成王小姐\n電話：0900000000/);
 assert.doesNotMatch(message,/測試|TEST-|不應轉傳/);
 assert.throws(()=>formatRelayBooking(booking,{ordinaryFormat:true}),/RELAY_ACCEPTANCE_CONTACT_REQUIRED/);
 let task='';
 const observations=[];
 const phone=mobilerunPhone({key:'mock',deviceId:'10000000-0000-4000-8000-000000000098',now:()=>0,
  onObservation:event=>observations.push(event),fetchImpl:async (_url,opts)=>{
  task=JSON.parse(opts.body).task;
  return new Response('{"id":"task-acceptance"}');
 }});
 const entry={reference:seed.reference,destination:'櫃檯通知(測試)'};
 await assert.rejects(phone.submit(entry,message),/RELAY_DESTINATION/);
 assert.equal(await phone.submit({...entry,ordinaryFormat:true},message),'task-acceptance');
 assert.match(task,/new outgoing bubble/i);
 assert.match(task,/entire header.*unique and verified/i);
 assert.match(task,/If verified, leave this chat open/);
 assert.match(task,/never send.*twice/i);
 assert.match(task,/TEST-11223344/);
 assert.ok(task.includes(JSON.stringify(message)));
 assert.deepEqual(observations,[{stage:'submit_api',elapsedMs:0,outcome:'ok'}]);
});

test('AC-885-001 provider admits only the exact destination authorized just before submission',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {formatRelayBooking}=await load();
 const calls=[], checked=[], id='10000000-0000-4000-8000-000000000098';
 const room='分店櫃檯（驗收）';
 let allowed=room;
 const phone=mobilerunPhone({key:'mock',deviceId:id,authorizeDestination:async entry=>{
   checked.push(entry.destination);
   return entry.destination===allowed;
 },fetchImpl:async (_url,opts)=>{
   calls.push(JSON.parse(opts.body));
   return new Response('{"id":"task-multi-destination"}');
 }});
 const job={id:'synthetic-job',reference:seed.reference,destination:room};
 const text=formatRelayBooking(seed);
 await assert.rejects(phone.submit({...job,destination:'未授權聊天室'},text),/RELAY_DESTINATION/);
 await assert.rejects(phone.submit({...job,destination:'分店\n櫃檯'},text),/RELAY_DESTINATION/);
 await assert.rejects(phone.submit({...job,destination:'分店\u202e櫃檯'},text),/RELAY_DESTINATION/);
 assert.deepEqual(checked,['未授權聊天室']);
 assert.equal(calls.length,0);
 assert.equal(await phone.submit(job,text),'task-multi-destination');
 assert.ok(calls[0].task.includes(JSON.stringify(room)));
 assert.match(calls[0].task,/new outgoing bubble/i);
 assert.match(calls[0].task,/pre-existing identical bubble is not evidence/i);
 assert.ok(calls[0].task.includes(JSON.stringify(text)));
 assert.doesNotMatch(calls[0].task,/櫃檯通知\(測試\)/);
 assert.ok(calls[0].outputSchema.properties.outcome.enum.includes('chat_not_found'));
 assert.ok(calls[0].outputSchema.properties.outcome.enum.includes('chat_ambiguous'));
 allowed=null;
 await assert.rejects(phone.submit(job,text),/RELAY_DESTINATION/);
 assert.equal(calls.length,1);
});

test('AC-885-002 review reasons require a trusted matching task and never imply delivery',async()=>{
 const {relayTaskReviewReason,classifyRelayTask}=await load();
 const job={reference:seed.reference,destination:'分店櫃檯'};
 const output={chat:job.destination,reference:job.reference,outcome:'chat_not_found'};
 const task={terminal:true,status:'completed',output};
 for(const code of ['chat_not_found','chat_ambiguous','login_required']){
  const classified={...task,output:{...output,outcome:code}};
  assert.equal(classifyRelayTask(job,classified),'review');
  assert.equal(relayTaskReviewReason(job,classified),code);
 }
 assert.equal(relayTaskReviewReason(job,{...task,output:{...output,chat:'別間店'}}),'uncertain');
 assert.equal(relayTaskReviewReason(job,{...task,status:'failed'}),'uncertain');
 assert.equal(relayTaskReviewReason(job,{...task,terminal:false}),null);
 assert.equal(relayTaskReviewReason(job,{...task,output:{...output,outcome:'sent_observed'}}),null);
});

test('AC-885-003 one failed room is recorded independently and the worker drains both rooms',async()=>{
 const {relayTick}=await load();
 const entries=[
  {id:'job-first',reference:'TEST-11223344',destination:'甲聊天室'},
  {id:'job-second',reference:'TEST-11223345',destination:'乙聊天室'},
 ];
 const journal=[];
 let active=null;
 const queue={
  acquire:async()=>'synthetic-lease',release:async()=>{},
  snapshot:async()=>({phase:'owned',active,queued:entries.length,idleGraceElapsed:true}),
  claim:async()=>{
   const job=entries.shift();
   active={...job,state:'submitting'};
   return {...job,booking:{...seed,reference:job.reference}};
  },
  recordTask:async(_lease,id,taskId)=>{
   assert.equal(active.id,id);
   active={...active,state:'running',taskId};
   return true;
  },
  finish:async(_lease,id,status,reason)=>{
   assert.equal(id,active.id);
   journal.push([id,status,reason??null]);active=null;
   return true;
  },
  reserveStopIfEmpty:async()=>!active&&entries.length===0,
 };
 const phone={
  status:async()=>({state:'ready',busy:false}),
  submit:async entry=>{journal.push(['post',entry.destination]);return 'task-'+entry.id;},
  inspect:async()=>({terminal:true,status:'completed',output:{
   outcome:active.id==='job-first'?'chat_ambiguous':'sent_observed',
   chat:active.destination,reference:active.reference,
  }}),
  stop:async()=>journal.push(['stopped']),
 };
 for(let i=0;i<5;i++)await relayTick({queue,phone});
 assert.deepEqual(journal,[
  ['post','甲聊天室'],['job-first','review','chat_ambiguous'],
  ['post','乙聊天室'],['job-second','sent',null],['stopped'],
 ]);
});

test('AC-888 reconciliation cannot dispatch without a fresh, owned, enabled lane',async()=>{
 const {relayTick}=await load();
 for(const fresh of [null,{phase:'review',enabled:true,queued:1},{phase:'owned',enabled:false,queued:1},{phase:'owned',enabled:true,queued:0}]){
  let reads=0,release=0;
  const queue={
   acquire:async()=> 'lease',
   snapshot:async()=>++reads===1?{phase:'starting',enabled:true,queued:1}:fresh,
   reconcileReady:async()=>'owned',
   claim:async()=>assert.fail('must not claim'),
   release:async()=>{release++;},
  };
  await relayTick({queue,phone:{status:async()=>({state:'ready',busy:false})}});
  assert.equal(reads,2);
  assert.equal(release,1);
 }
});

test('AC-900 approved frontdesk copy preserves field order and does not submit after revocation',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const cancellation=formatRelayBooking({...seed,eventKind:'cancelled',frontdeskBusiness:'合成商家'},
  {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 assert.match(cancellation,/^-----取消預約-----\n預約日期：2026-12-24\n預約時間：08:30\n預約人：合成王小姐\n電話：0900000000\n預約人數：2 位\n\n第一位預約/);
 assert.doesNotMatch(cancellation,/TEST-|測試編號/);
 assert.doesNotMatch(cancellation,/商家：|合成商家/);
 const created=formatRelayBooking({...seed,frontdeskBusiness:'合成商家'},
  {allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 assert.equal(created,formatRelayBooking({...seed,frontdeskBusiness:'另一合成商家'},{allowContact:true,ordinaryFormat:true,frontdeskFormat:true}));
 assert.match(created,/^預約日期：2026-12-24\n預約時間：08:30/);
 assert.doesNotMatch(created,/商家：|合成商家|取消預約/);

 const entry={reference:seed.reference,destination:'合成櫃檯',ordinaryFormat:true,frontdeskFormat:true};
 let allowed=false, submits=0;
 const options={key:'synthetic-mock',deviceId:'10000000-0000-4000-8000-000000000099',
  fetchImpl:async()=>{submits++;return new Response('{"id":"synthetic-task"}');}};
 await assert.rejects(mobilerunPhone(options).submit(entry,cancellation),/RELAY_DESTINATION_OR_MESSAGE_INVALID/);
 const phone=mobilerunPhone({...options,authorizeDestination:async candidate=>candidate===entry&&allowed});
 await assert.rejects(phone.submit(entry,cancellation),/RELAY_DESTINATION_UNAUTHORIZED/);
 assert.equal(submits,0);
 allowed=true;
 await assert.rejects(phone.submit(entry,cancellation.replace('預約日期：','商家：合成商家\n預約日期：')),/RELAY_DESTINATION_OR_MESSAGE_INVALID/);
 assert.equal(await phone.submit(entry,cancellation),'synthetic-task');
 assert.equal(submits,1);
});

test('AC-RELAY-DIAG-001 uncertain terminal outcomes return only fixed diagnostic labels',async()=>{
 const {relayReceiptDiagnostic,classifyRelayTask}=await load();
 const job={destination:'合成櫃檯',reference:'TEST-11223344'};
 const good={terminal:true,status:'completed',output:{chat:job.destination,reference:job.reference,outcome:'sent_observed'}};
 assert.equal(relayReceiptDiagnostic(job,good),null);
 assert.equal(relayReceiptDiagnostic(job,{...good,terminal:false}),null);
 for(const [task,reason] of [
  [{...good,status:'合成敏感訊息'},'provider_not_completed'],
  [{...good,output:null},'result_missing'],
  [{...good,output:{...good.output,chat:'其他聊天'}},'chat_mismatch'],
  [{...good,output:{...good.output,reference:'TEST-55667788'}},'reference_mismatch'],
  [{...good,output:{...good.output,outcome:'uncertain'}},'message_not_verified'],
  [{...good,output:{...good.output,outcome:'login_required'}},'login_required'],
  [{...good,output:{...good.output,outcome:'chat_not_found'}},'chat_not_found'],
  [{...good,output:{...good.output,outcome:'chat_ambiguous'}},'chat_ambiguous'],
  [{...good,output:{...good.output,outcome:'不在白名單'}},'unknown_outcome'],
 ]){
  assert.equal(relayReceiptDiagnostic(job,task),reason);
  assert.equal(classifyRelayTask(job,task),'review');
 }
});

test('AC-888 verified final receipt starts idle grace in the same tick without a provider stop',async()=>{
 const {relayTick}=await load();
 const active={id:'job-last',state:'running',taskId:'task-last',reference:seed.reference,destination:'合成櫃檯'};
 for(const scenario of [
  {queued:0,busy:false,outcome:'sent_observed',durable:true,marks:1},
  {queued:0,busy:false,outcome:'sent_observed',durable:true,arrived:true,marks:1},
  {queued:1,busy:false,outcome:'sent_observed',durable:true,marks:0},
  {queued:0,busy:true,outcome:'sent_observed',durable:true,marks:0},
  {queued:0,busy:false,outcome:'uncertain',durable:true,marks:0},
  {queued:0,busy:false,outcome:'sent_observed',durable:false,marks:0},
 ]){
  const calls=[];
  const queue={
   acquire:async()=> 'lease',
   snapshot:async()=>({phase:'owned',active,queued:scenario.queued,idleGraceElapsed:false}),
   finish:async(lease,id,next)=>{ assert.equal(lease,'lease');assert.equal(id,active.id);calls.push(next);return scenario.durable; },
   markIdle:async(lease)=>{ assert.equal(lease,'lease');calls.push('mark');return !scenario.arrived; },
   reserveStopIfEmpty:async()=>assert.fail('receipt must not reserve stop'),
   release:async()=>calls.push('release'),
  };
  const phone={
   status:async()=>({state:'ready',busy:scenario.busy}),
   inspect:async()=>({terminal:true,status:'completed',output:{outcome:scenario.outcome,chat:active.destination,reference:active.reference}}),
   stop:async()=>assert.fail('receipt must never stop the device'),
  };
  assert.equal(await relayTick({queue,phone}),'inspect');
  assert.deepEqual(calls,[scenario.outcome==='sent_observed'?'sent':'review',...(scenario.marks?['mark']:[]),'release']);
 }
});

test('provider observations sample state-changing calls and terminal reads without logging task data', async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id='10000000-0000-4000-8000-000000000098';
 let now=10;
 const observations=[];
 let requests=0;
 const phone=mobilerunPhone({key:'mock',deviceId:id,now:()=>now,onObservation:event=>observations.push(event),fetchImpl:async (url)=>{
  requests++; now+=8;
  if(url.endsWith('/resume'))return new Response('{}');
  if(url.endsWith('/stop'))return new Response('synthetic-private-error',{status:503});
  if(url.endsWith('/tasks/test-id'))return new Response(JSON.stringify({task:{id:'test-id',deviceId:id,terminal:requests===4,status:'completed',output:{sensitive:'omit-me'}}}));
  return new Response(JSON.stringify({id,platform:'android',state:'ready'}));
 }});
 await phone.status();
 await phone.resume();
 await phone.inspect('test-id');
 const receipt=await phone.inspect('test-id');
 assert.equal(receipt.output.sensitive,'omit-me');
 await assert.rejects(phone.stop(),/RELAY_PROVIDER_HTTP_503/);
 assert.equal(requests,5);
 assert.deepEqual(observations,[
  {stage:'resume_api',elapsedMs:8,outcome:'ok'},
  {stage:'terminal_inspect_api',elapsedMs:8,outcome:'ok'},
  {stage:'stop_api',elapsedMs:8,outcome:'error'},
 ]);
});

test('observation failure cannot change a provider action result or cause a second call', async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 let calls=0,observations=0;
 const phone=mobilerunPhone({key:'mock',deviceId:'10000000-0000-4000-8000-000000000098',
  onObservation:()=>{observations++;throw new Error('logger down');},fetchImpl:async()=>{calls++;return new Response('{}');}});
 assert.deepEqual(await phone.resume(),{});
 assert.equal(calls,1);
 assert.equal(observations,1);
});

test('queue wait observation emits only a valid duration and cannot block dispatch',async()=>{
 const {relayTick}=await load();
 const seen=[];
 for(const elapsed of [0,1250,undefined,null,-1,1.5,'17',Infinity]){
  let submitted=0,released=0;
  const queue={
   acquire:async()=> 'lease',
   release:async()=>{released++},
   snapshot:async()=>({phase:'owned',enabled:true,queued:1,active:null}),
   claim:async()=>({id:'job',destination:'合成聊天室',booking:seed,queueElapsedMs:elapsed}),
   recordTask:async()=>true,
  };
  const phone={status:async()=>({state:'ready',busy:false}),submit:async()=>{submitted++;return 'task'}};
  assert.equal(await relayTick({queue,phone,onQueueWait:(ms)=>{seen.push(ms);throw Error('logger unavailable')}}),'claim');
  assert.equal(submitted,1);
  assert.equal(released,1);
 }
 assert.deepEqual(seen,[0,1250]);
});

test('AC-RELAY-START-EMPTY: newly ready phone with cancelled last booking stops in the same lease; pending other shop stays owned',async()=>{
 const {relayTick}=await load();
 for(const resolution of ['stopping','owned','changed']){
  const journal=[];let snapshots=0;
  const queue={
   acquire:async()=>'lease',release:async l=>journal.push(['release',l]),
   snapshot:async()=>{snapshots++;return {phase:snapshots===1?'starting':'owned',enabled:true,queued:0,active:null,idleGraceElapsed:false};},
   reconcileReady:async l=>{journal.push(['recheck-global-start',l]);return resolution==='changed'?null:resolution;},
   reconcileDevice:async()=>assert.fail('startup uses atomic global reconciliation'),
   markIdle:async()=>assert.fail('startup does not wait an idle grace'),
   claim:async()=>assert.fail('cancelled booking must not be sent'),
  };
  const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>journal.push(['stop'])};
  assert.equal(await relayTick({queue,phone}),resolution==='stopping'?'reserve_stop':resolution==='owned'?'reconciled':'changed');
  assert.deepEqual(journal,[['recheck-global-start','lease'],...(resolution==='stopping'?[['stop']]:[]),['release','lease']]);
  assert.equal(snapshots,resolution==='owned'?2:1);
 }
});

test('AC-888 warm successful receipt may await at most one new authorized claim under same lease',async()=>{
 const {relayTick}=await load();
 const active={id:'first',state:'running',taskId:'task-first',reference:seed.reference,destination:'甲群'};
 for(const scenario of [
  {name:'sent',fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,expect:['sent','warm','submit','record','release']},
  {name:'cross-shop older / revoked',fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:false,expect:['sent','warm','release']},
  {name:'fresh disabled',fresh:{phase:'owned',enabled:false,queued:2,active:null},allow:true,expect:['sent','release']},
  {name:'fresh busy',fresh:{phase:'owned',enabled:true,queued:2,active:null},busyAfter:true,allow:true,expect:['sent','release']},
  {name:'fresh not ready',fresh:{phase:'owned',enabled:true,queued:2,active:null},stateAfter:'stopped',allow:true,expect:['sent','release']},
  {name:'empty',fresh:{phase:'owned',enabled:true,queued:0,active:null},allow:true,expect:['sent','release']},
  {name:'unknown receipt',outcome:'uncertain',fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,expect:['review','release']},
  {name:'failed durable outcome',durable:false,fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,expect:['sent','release']},
  {name:'slow inspection',slow:true,fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,expect:['sent','release']},
  {name:'submit unknown never replay',fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,submitUnknown:true,expect:['sent','warm','submit','review','release']},
  {name:'dispatch revoked never send again',fresh:{phase:'owned',enabled:true,queued:2,active:null},allow:true,submitRevoked:true,expect:['sent','warm','submit','cancelled','release']},
 ]){
  const calls=[];let snapshots=0,statuses=0,elapsed=0;
  const queue={
   acquire:async()=> 'lease',release:async l=>{assert.equal(l,'lease');calls.push('release');},
   snapshot:async l=>{assert.equal(l,'lease');return ++snapshots===1?{phase:'owned',enabled:true,queued:2,active,idleGraceElapsed:false}:scenario.fresh;},
   finish:async(l,id,status)=>{assert.equal(l,'lease');calls.push(status);return scenario.durable!==false;},
   claim:async()=>assert.fail('warm continuation must not use unguarded claim'),
   claimWarm:async(l,finished)=>{assert.equal(l,'lease');assert.equal(finished,active.id);calls.push('warm');return scenario.allow?{id:'second',booking:{...seed,reference:'TEST-11223345'},destination:'甲群',reference:'TEST-11223345'}:null;},
   recordTask:async(l,id)=>{assert.equal(l,'lease');assert.equal(id,'second');calls.push('record');return true;},
   markIdle:async()=>assert.fail('queued work must not be marked idle'),
   reserveStopIfEmpty:async()=>assert.fail('warm path must not stop'),
  };
  const phone={
   status:async()=>++statuses===1?{state:'ready',busy:false}:{state:scenario.stateAfter??'ready',busy:scenario.busyAfter===true},
   inspect:async()=>{if(scenario.slow)elapsed=13000;return {terminal:true,status:'completed',output:{outcome:scenario.outcome??'sent_observed',reference:active.reference,chat:active.destination}};},
   submit:async entry=>{assert.equal(entry.id,'second');calls.push('submit');if(scenario.submitUnknown)throw Error('unknown');if(scenario.submitRevoked)throw Error('RELAY_DESTINATION_UNAUTHORIZED');return 'new-task';},
  };
  assert.equal(await relayTick({queue,phone,now:()=>elapsed}),'inspect');
  assert.deepEqual(calls,scenario.expect,scenario.name);
  assert.ok(statuses<=2,scenario.name);
 }
});

test('AC-888 a late same-shop arrival after receipt avoids idle when guarded claim succeeds; observe only duration and outcome',async()=>{
 const {relayTick}=await load();
 const active={id:'first',state:'running',taskId:'first-task',reference:seed.reference,destination:'甲群'};
 let snapshots=0,elapsed=0,attempts=0,marks=0,release=0;const metrics=[];
 const queue={
  acquire:async()=> 'lease',release:async()=>{release++;},
  snapshot:async()=>++snapshots===1?{phase:'owned',enabled:true,queued:0,active,idleGraceElapsed:false}:{phase:'owned',enabled:true,queued:1,active:null},
  finish:async()=>{elapsed+=5;return true;},
  markIdle:async()=>{marks++;elapsed+=5;return false;}, // a late arrival prevented idle
  claimWarm:async(_l,finished)=>{assert.equal(finished,active.id);elapsed+=5;return {id:'second',booking:seed,destination:'甲群',reference:seed.reference};},
  recordTask:async()=>{elapsed+=5;return true;},
  reserveStopIfEmpty:async()=>assert.fail('cannot stop with a new arrival'),
 };
 const phone={
  status:async()=>{elapsed+=5;return {state:'ready',busy:false};},
  inspect:async()=>({terminal:true,status:'completed',output:{outcome:'sent_observed',reference:active.reference,chat:active.destination}}),
  submit:async()=>{attempts++;elapsed+=5;return 'second-task';},
 };
 assert.equal(await relayTick({queue,phone,now:()=>elapsed,onWarmContinuation:event=>{metrics.push(event);throw Error('logging unavailable');}}),'inspect');
 assert.deepEqual(metrics,[{elapsedMs:25,outcome:'claim'}]);
 assert.deepEqual([marks,attempts,release,snapshots],[1,1,1,2]);
});

test('AC-RELAY-PHASE-TIMING-001: report only successful durable readiness/stopping observations and never block phone lifecycle',async()=>{
 const {relayTick}=await load();
 for(const [phase,result,elapsed,expected,stage] of [
  ['starting','owned',1600,'reconciled','reserve_start_to_observed_ready'],
  ['starting','stopping',1800,'reserve_stop','reserve_start_to_observed_ready'],
  ['starting','changed',2100,'changed',null],
  ['starting','owned',undefined,'reconciled',null],
  ['starting','owned',-1,'reconciled',null],
  ['starting','owned','10','reconciled',null],
  ['stopping',true,800,'reconciled','reserve_stop_to_observed_stopped'],
  ['stopping',false,900,'changed',null],
  ['owned',true,900,'reconciled',null],
  ['stopping',true,Infinity,'reconciled',null],
 ]){
  let snapshots=0,stopped=0,released=0;
  const observations=[];
  const queue={
   acquire:async()=> 'lease',
   release:async()=>{released++},
   snapshot:async()=>({phase:snapshots++===0?phase:'owned',enabled:true,queued:0,active:null}),
   reconcileReady:async()=>({phase:result,phaseElapsedMs:elapsed}),
   reconcileDevice:async()=>({changed:result,phaseElapsedMs:elapsed}),
  };
  const phone={status:async()=>({state:phase==='starting'?'ready':'stopped',busy:false}),stop:async()=>{stopped++}};
  assert.equal(await relayTick({queue,phone,onPhaseObservation:observation=>{observations.push(observation);throw Error('logger unavailable');}}),expected);
  assert.deepEqual(observations,stage?[{stage,elapsedMs:elapsed}]:[]);
  assert.equal(stopped,phase==='starting'&&result==='stopping'?1:0);
  assert.equal(released,1);
 }
});

test('AC-888 provider terminal response includes bounded aggregate runtime, steps and task credits without exposing raw task data',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id='10000000-0000-4000-8000-000000000098';
 let calls=0;
 const phone=mobilerunPhone({key:'mock',deviceId:id,fetchImpl:async()=>{
  calls++;
  const fields=calls===1?{terminal:false,status:'running'}:calls===2?{terminal:true,status:'completed',createdAt:'2026-12-22T00:00:00Z',claimedAt:'2026-12-22T00:00:03Z',finishedAt:'2026-12-22T00:00:10Z',steps:6,creditsUsed:0.3}:{terminal:true,status:'failed',createdAt:'bad',claimedAt:'2026-12-22T00:00:10Z',finishedAt:'2026-12-22T00:00:09Z',steps:-2,creditsUsed:'9'};
  return new Response(JSON.stringify({task:{id:'known',deviceId:id,...fields,task:'private text',output:{outcome:'uncertain'}}}));
 }});
 assert.equal((await phone.inspect('known')).metrics,undefined);
 const receipt=await phone.inspect('known');
 assert.deepEqual(receipt.metrics,{providerQueueMs:3000,providerRunMs:7000,steps:6,taskCredits:0.3});
 assert.equal(JSON.stringify(receipt.metrics).includes('private'),false);
 assert.equal((await phone.inspect('known')).metrics,undefined);
 assert.equal(calls,3);
});

test('AC-888 provider task metrics emit once only after durable terminal outcome; logging cannot cause resubmission',async()=>{
 const {relayTick}=await load();
 const active={id:'first',state:'running',taskId:'task-first',reference:seed.reference,destination:'甲群'};
 for(const [durable,terminal,outcome,expected] of [[true,true,'sent_observed','sent'],[true,true,'uncertain','review'],[false,true,'sent_observed',null],[true,false,'sent_observed',null]]){
  const metrics=[];let finishCalls=0,releaseCalls=0;
  const queue={acquire:async()=> 'lease',snapshot:async()=>({phase:'owned',active,queued:0,idleGraceElapsed:false}),finish:async()=>{finishCalls++;return durable;},markIdle:async()=>true,release:async()=>{releaseCalls++;}};
  const phone={status:async()=>({state:'ready',busy:false}),inspect:async()=>({terminal,status:terminal?'completed':'running',output:{outcome,chat:active.destination,reference:active.reference},metrics:{providerRunMs:8000,steps:4,taskCredits:0.2}}),submit:async()=>assert.fail('metrics are not authorization')};
  assert.equal(await relayTick({queue,phone,onTaskMetrics:m=>{metrics.push(m);throw Error('log error');}}),'inspect');
  assert.deepEqual(metrics,expected?[{outcome:expected,providerRunMs:8000,steps:4,taskCredits:0.2}]:[]);
  assert.equal(finishCalls,terminal?1:0);assert.equal(releaseCalls,1);
 }
});

test('AC-888 immediate stop after verified durable final receipt; fresh provider and global reservation still required',async()=>{
 const {relayTick}=await load();
 const active={id:'final-receipt',state:'running',taskId:'task-final',reference:seed.reference,destination:'合成櫃檯'};
 for(const scenario of [
  {name:'confirmed final',durable:true,ready:{state:'ready',busy:false},reserved:true,expect:['sent','status:2','reserve','stop','release']},
  {name:'arrival before reservation',durable:true,ready:{state:'ready',busy:false},reserved:false,expect:['sent','status:2','reserve','mark','release']},
  {name:'fresh busy',durable:true,ready:{state:'ready',busy:true},expect:['sent','status:2','mark','release']},
  {name:'fresh different state',durable:true,ready:{state:'assigned',busy:false},expect:['sent','status:2','mark','release']},
  {name:'unknown receipt',durable:true,outcome:'uncertain',expect:['review','release']},
  {name:'not persisted',durable:false,expect:['sent','release']},
  {name:'stop outcome unknown',durable:true,ready:{state:'ready',busy:false},reserved:true,stopError:true,expect:['sent','status:2','reserve','stop','release']},
 ]){
  const calls=[];let statusReads=0;const metrics=[];
  const queue={ acquire:async()=> 'lease',snapshot:async()=>({phase:'owned',enabled:true,active,queued:0,idleGraceElapsed:false}),
   finish:async(l,j,next)=>{assert.equal(l,'lease');assert.equal(j,active.id);calls.push(next);return scenario.durable;},
   markIdle:async()=>{calls.push('mark');return !scenario.reserved;},
   reserveStopAfterReceipt:async(l,j)=>{assert.equal(l,'lease');assert.equal(j,active.id);calls.push('reserve');return scenario.reserved;},
   reserveStopIfEmpty:async()=>assert.fail('must not use ordinary grace bypass'),
   release:async()=>calls.push('release')};
  const phone={status:async()=>{if(++statusReads===1)return {state:'ready',busy:false};calls.push('status:2');return scenario.ready;},
   inspect:async()=>({terminal:true,status:'completed',output:{outcome:scenario.outcome??'sent_observed',chat:active.destination,reference:active.reference}}),
   stop:async()=>{calls.push('stop');if(scenario.stopError)throw Error('unknown stop result');}};
  const run=()=>relayTick({queue,phone,onPhaseObservation:m=>metrics.push(m)});
  if(scenario.stopError)await assert.rejects(run,/unknown stop result/);
  else assert.equal(await run(),scenario.reserved?'reserve_stop':'inspect');
  assert.deepEqual(calls,scenario.expect,scenario.name);
  assert.equal(metrics.filter(m=>m.stage==='receipt_to_stop_reservation').length,scenario.reserved?1:0);
 }
});

test('AC-888 stale queued snapshot can stop only when fresh snapshot is drained, otherwise guarded warm path retains priority',async()=>{
 const {relayTick}=await load();
 const active={id:'receipt',state:'running',taskId:'task',reference:seed.reference,destination:'合成櫃檯'};
 for(const queued of [0,1]){
  const calls=[];let reads=0,statusReads=0;
  const queue={
   acquire:async()=> 'lease',release:async()=>calls.push('release'),
   snapshot:async()=>++reads===1?{phase:'owned',enabled:true,active,queued:1,idleGraceElapsed:false}:{phase:'owned',enabled:true,active:null,queued,idleGraceElapsed:false},
   finish:async()=>{calls.push('finish');return true;},
   markIdle:async()=>assert.fail('stale prior nonempty snapshot cannot mark idle blindly'),
   claimWarm:async()=>{calls.push('warm');return null;},
   reserveStopAfterReceipt:async()=>{calls.push('reserve');return true;},
  };
  const phone={status:async()=>{statusReads++;return {state:'ready',busy:false};},
   inspect:async()=>({terminal:true,status:'completed',output:{outcome:'sent_observed',reference:active.reference,chat:active.destination}}),
   stop:async()=>calls.push('stop')};
  assert.equal(await relayTick({queue,phone}),queued?'inspect':'reserve_stop');
  assert.deepEqual(calls,queued?['finish','warm','release']:['finish','reserve','stop','release']);
  assert.equal(reads,2);assert.equal(statusReads,2);
 }
});

test('AC895-10: display ten characters only on creation and retain the ordinary body',async()=>{
 const {formatRelayBooking}=await load();
 const replyReference='c7b8801d-5970-4fbe-a53d-77a82d019e61';
 const options={allowContact:true,ordinaryFormat:true,frontdeskFormat:true};
 const ordinary=formatRelayBooking(seed,options);
 const newMessage=formatRelayBooking({...seed,replyReference,eventKind:'created'},options);
 const cancelled=formatRelayBooking({...seed,replyReference,eventKind:'cancelled'},options);
 const prefix='預約識別碼：c7b8801d59\n\n';
 assert.equal(newMessage,prefix+ordinary);
 assert.equal(cancelled,'-----取消預約-----\n'+ordinary);
 assert.doesNotMatch(cancelled,/預約識別碼|c7b8801d59|TEST-/);
 assert.equal(formatRelayBooking({...seed,eventKind:'cancelled',replyReference}),'-----取消預約-----\n'+formatRelayBooking(seed));
 assert.match(newMessage,/^預約識別碼：c7b8801d59\n\n預約日期：2026-12-24\n預約時間：08:30/);
 assert.ok(!newMessage.includes(replyReference)&&!cancelled.includes(replyReference));
 assert.match(newMessage,/預約人數：2 位\n\n第一位預約[\s\S]*預約技師：10\n\n第二位預約[\s\S]*預約技師：06$/);
 const withoutContact=formatRelayBooking({...seed,replyReference,eventKind:'created'});
 assert.equal(withoutContact,prefix+formatRelayBooking(seed));
 assert.doesNotMatch(withoutContact,/合成王小姐|0900000000/);
 assert.throws(()=>formatRelayBooking({...seed,replyReference:'c7b8801d59'},options),/RELAY_INCOMPLETE_BOOKING/);
 assert.doesNotMatch(newMessage,/TEST-|商家資料/);
 assert.throws(()=>formatRelayBooking({...seed,replyReference:'spoof\n預約識別碼：fake'},options),/RELAY_INCOMPLETE_BOOKING/);
 assert.equal(formatRelayBooking({...seed,replyReference:null},options),ordinary,'historic messages retain original format');
 assert.equal(formatRelayBooking({...seed,eventKind:'cancelled',replyReference:null},options),'-----取消預約-----\n'+ordinary,'historic cancellation preserves header');
});

test('AC513-CANCEL: one guest receives the exact cancellation layout without an internal or display identifier',async()=>{
 const {formatRelayBooking}=await load();
 const booking={...seed,eventKind:'cancelled',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61',
  name:'測試先生',bookingDate:'2027-01-03',startTime:'12:20',partySize:1,
  participants:[{position:1,gender:'male',technicianName:'10',items:[{serviceTitle:'指壓2節',quantity:1}]}]};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 assert.equal(message,['-----取消預約-----','預約日期：2027-01-03','預約時間：12:20','預約人：測試先生',
  '電話：0900000000','預約人數：1 位','','第一位預約','性別：男','預約項目：指壓2節','預約技師：10'].join('\n'));
});

test('AC895-11: submitted references require the frozen full UUID, event-specific display, header and spacing',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const calls=[],ref='c7b8801d-5970-4fbe-a53d-77a82d019e61',other='d7b8801d59';
 const phone=mobilerunPhone({key:'mock',deviceId:'10000000-0000-4000-8000-000000000098',authorizeDestination:async()=>true,
  fetchImpl:async(_url,opts)=>{calls.push(JSON.parse(opts.body));return new Response('{"id":"synthetic-task"}');}});
 const options={allowContact:true,ordinaryFormat:true,frontdeskFormat:true};
 for(const eventKind of ['created','cancelled']){
  const booking={...seed,eventKind,replyReference:ref};
  const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
  const message=formatRelayBooking(booking,options);
  assert.equal(await phone.submit(entry,message),'synthetic-task');
  assert.ok(calls.at(-1).task.includes(JSON.stringify(message)));
  const code='c7b8801d59',prefix='預約識別碼：'+code+'\n\n';
  assert.equal(booking.replyReference,ref);
  assert.ok(!calls.at(-1).task.includes(ref));
  await assert.rejects(phone.submit({...entry,booking:{...booking,replyReference:code}},message),/RELAY_DESTINATION_OR_MESSAGE_INVALID/);
  if(eventKind==='cancelled'){
   const header='-----取消預約-----\n',body=message.slice(header.length);
   assert.equal(message,header+formatRelayBooking(seed,options));
   assert.ok(!calls.at(-1).task.includes(code));
   for(const invalid of [body,header+header+body,header+'\n'+body,header+prefix+body,
     prefix+message,message+'\n預約識別碼：'+code,message+'\n預約識別碼:'+ref])
    await assert.rejects(phone.submit(entry,invalid),/RELAY_DESTINATION_OR_MESSAGE_INVALID/);
   continue;
  }
  for(const invalid of [message.replace(code,other),message.replace(code,code.slice(0,8)),message.replace(code,ref),
    message.replace(prefix,prefix.trimEnd()+'\n'),message.replace(prefix,prefix+'\n'),
    message+'\n預約識別碼：'+code,message.replace(prefix,'')+'\n預約識別碼：'+code,message.replace(prefix,''),
    message.replace(prefix,prefix+'-----取消預約-----\n'),
    '-----取消預約-----\n'+message])
    await assert.rejects(phone.submit(entry,invalid),/RELAY_DESTINATION_OR_MESSAGE_INVALID/);
 }
 assert.equal(calls.length,2);
});


test('AC895-12: a matching display prefix is not delivery evidence or the internal job identity',async()=>{
 const {formatRelayBooking,classifyRelayTask}=await load();
 const first={...seed,eventKind:'created',replyReference:'1a2b3c4d-5e60-4fbe-a53d-77a82d019e61'};
 const second={...seed,eventKind:'created',replyReference:'1a2b3c4d-5e99-4888-b222-000000000002',reference:'TEST-99887766'};
 assert.equal(formatRelayBooking(first),formatRelayBooking(second));
 assert.ok(formatRelayBooking(first).startsWith('預約識別碼：1a2b3c4d5e\n\n'));
 const entry={destination:'合成房',reference:first.reference};
 const attempt=reference=>({terminal:true,status:'completed',output:{outcome:'sent_observed',chat:entry.destination,reference}});
 assert.equal(classifyRelayTask(entry,attempt('1a2b3c4d5e')),'review');
 assert.equal(classifyRelayTask(entry,attempt(second.reference)),'review');
 assert.equal(classifyRelayTask(entry,attempt(first.reference)),'sent');
});

test('ready idle phone already opened outside this worker may adopt a lawful shared lease but never boot or stop on no work',async()=>{
 const {relayTick}=await load();const calls=[];let snapshots=0;
 const queue={acquire:async()=> 'lease',snapshot:async()=>++snapshots===1?{phase:'off',enabled:true,queued:1,active:null}:{phase:'owned',enabled:true,queued:1,active:null},
  adoptReady:async l=>{assert.equal(l,'lease');calls.push('adopt');return true;},
  claim:async()=>{calls.push('claim');return null;},release:async()=>calls.push('release')};
 const phone={status:async()=>({state:'ready',busy:false}),resume:async()=>assert.fail('already ready'),stop:async()=>assert.fail('do not stop a user-managed phone')};
 assert.equal(await relayTick({queue,phone}),'changed');assert.deepEqual(calls,['adopt','claim','release']);
});

test('externally started ready idle phone relinquishes shared lease with no stop; busy or unknown is never adopted',async()=>{
 const {relayTick}=await load();
 let calls=[];const external={phase:'owned',enabled:true,queued:0,active:null,externalReadyOwner:true};
 const queue={acquire:async()=> 'lease',snapshot:async()=>external,release:async()=>calls.push('release'),releaseExternalIdle:async()=>{calls.push('release-owner');return true;},reserveStopIfEmpty:async()=>assert.fail('no stop'),markIdle:async()=>assert.fail('no idle wait')};
 assert.equal(await relayTick({queue,phone:{status:async()=>({state:'ready',busy:false}),stop:async()=>assert.fail('no stop')}}),'external_idle');
 assert.deepEqual(calls,['release-owner','release']);
 calls=[];const off={...queue,snapshot:async()=>({phase:'off',enabled:true,queued:1,active:null}),adoptReady:async()=>assert.fail('no adoption without idle proof'),claim:async()=>assert.fail('no claim')};
 for(const busy of [true,undefined])assert.equal(await relayTick({queue:off,phone:{status:async()=>({state:'ready',busy})}}),'wait');
 assert.deepEqual(calls,['release','release']);
});

test('AC-895-R4-16 quarantine only a bound provider terminal with uncertain delivery, never stop on the receipt tick',async()=>{
 const {relayTick}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 const active={state:'running',id:'job-a',taskId:'task-a',destination:'合成甲群',reference:seed.reference};
 const output={outcome:'uncertain',chat:active.destination,reference:active.reference};
 const bound={id:active.taskId,deviceId,terminal:true,status:'completed',output,steps:3};
 const fallback=['finish','lease-a',active.id,'review','uncertain'];
 for(const scenario of [
  {name:'delivery unknown',quarantine:true},
  {name:'failed',task:{status:'failed'},quarantine:true},
  {name:'cancelled',task:{status:'cancelled'},quarantine:true},
  {name:'untrusted message result',task:{output:{...output,outcome:'sent_observed',reference:'TEST-AAAAAAAA'}},quarantine:true},
  {name:'late receipt lost its lease',quarantine:true,accepted:false},
  {name:'lost database response',quarantine:true,offline:true,error:/database offline/},
  {name:'legacy queue',legacyQueue:true,finish:fallback},
  {name:'legacy phone without verification',legacyPhone:true,finish:fallback},
  {name:'unknown terminal status',task:{status:'inconsistent'},finish:fallback},
  {name:'missing terminal status',task:{status:undefined},finish:fallback},
  {name:'nonterminal',task:{terminal:false}},
  {name:'invalid terminal flag',task:{terminal:'true'}},
  {name:'wrong device',task:{deviceId:crypto.randomUUID()},error:/RELAY_TASK_DEVICE_MISMATCH/},
  {name:'wrong task',task:{id:'alien'},error:/RELAY_TASK_DEVICE_MISMATCH/},
  {name:'task not found',missing:true,error:/RELAY_PROVIDER_HTTP_404/},
  {name:'known non-delivery',task:{output:{...output,outcome:'chat_not_found'}},finish:['finish','lease-a',active.id,'review','chat_not_found']},
 ]){
  const calls=[],metrics=[],reads=[];
  const task={...bound,...scenario.task};
  const phone=mobilerunPhone({key:'mock',deviceId,fetchImpl:async(url,options)=>{
   assert.equal(options.method,'GET','no provider POST during reconciliation');
   reads.push(url);
   if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
   assert.ok(url.endsWith('/tasks/'+active.taskId));
   return scenario.missing?new Response(null,{status:404}):Response.json({task});
  }});
  if(scenario.legacyPhone)phone.inspect=async()=>({terminal:true,status:task.status,output,metrics:{steps:3}});
  const queue={
   acquire:async()=> 'lease-a',snapshot:async()=>({phase:'owned',queued:0,active,idleGraceElapsed:true}),
   quarantineTerminal:async(...args)=>{
    calls.push(['quarantine',...args]);
    if(scenario.offline)throw Error('database offline');
    return scenario.accepted!==false;
   },
   finish:async(...args)=>{calls.push(['finish',...args]);return true;},
   release:async lease=>calls.push(['release',lease]),
  };
  if(scenario.legacyQueue)delete queue.quarantineTerminal;
  const tick=()=>relayTick({queue,phone,onTaskMetrics:event=>metrics.push(event)});
  if(scenario.error)await assert.rejects(tick,scenario.error);
  else assert.equal(await tick(),'inspect',scenario.name);
  const write=scenario.quarantine?['quarantine','lease-a',active.id,active.taskId,task.status]:scenario.finish;
  assert.deepEqual(calls,[...(write?[write]:[]),['release','lease-a']],scenario.name);
  assert.equal(reads.length,scenario.legacyPhone?1:2,scenario.name);
  assert.deepEqual(metrics,write&&!scenario.error&&scenario.accepted!==false?[{outcome:'review',steps:3}]:[],scenario.name);
 }
});

test('AC-895-R4-16 malformed device responses never supply idle proof',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const id='10000000-0000-4000-8000-000000000098';
 let device;
 const phone=mobilerunPhone({key:'mock',deviceId:id,fetchImpl:async()=>Response.json(device)});
 for(const state of [['ready'],['stopped'],null,0,undefined]){
  device={id,platform:'android',state,activeTaskId:null};
  await assert.rejects(phone.status(),/RELAY_DEVICE_STATE_INVALID/);
 }
 for(const activeTaskId of [undefined,false,0,[],'another-task',' ',null,'']){
  device={id,platform:'android',state:'READY',activeTaskId};
  assert.deepEqual(await phone.status(),{state:'ready',busy:activeTaskId!==null&&activeTaskId!==''});
 }
});

test('AC-895-R4-16 a new lease may serve a second shop after quarantine and only a fresh idle cycle may stop',async()=>{
 const {relayTick}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098';
 const calls=[],first={id:'job-a',state:'running',taskId:'task-a',reference:seed.reference,destination:'合成甲群'};
 const second={id:'job-b',reference:'TEST-87654321',destination:'合成乙群'};
 let busy=null,round=0,active=null,queued=1;
 const phone=mobilerunPhone({key:'mock',deviceId,authorizeDestination:async job=>job.id===second.id,fetchImpl:async(url,opts)=>{
  if(url.endsWith('/devices/'+deviceId))return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:busy});
  if(url.endsWith('/tasks/task-a'))return Response.json({task:{id:'task-a',deviceId,terminal:true,status:'completed',output:null}});
  if(url.endsWith('/tasks')&&opts.method==='POST'){
   const {task}=JSON.parse(opts.body);
   assert.ok(task.includes(second.destination)&&!task.includes(first.destination));
   calls.push('submit-b');
   return Response.json({id:'task-b'});
  }
  if(url.endsWith('/tasks/task-b'))return Response.json({task:{id:'task-b',deviceId,terminal:true,status:'completed',
   output:{outcome:'sent_observed',chat:second.destination,reference:second.reference}}});
  if(url.endsWith('/stop')&&opts.method==='POST'){calls.push('stop');return Response.json({});}
  assert.fail('unexpected provider request');
 }});
 const common={acquire:async()=> 'lease-'+(++round),release:async lease=>calls.push('release:'+lease)};
 const shopA={...common,snapshot:async()=>({phase:'owned',active:first,queued:0,idleGraceElapsed:true}),
  quarantineTerminal:async()=>{calls.push('quarantine');return true;}};
 const shopB={...common,snapshot:async()=>({phase:'owned',active,queued,idleGraceElapsed:true}),
  claim:async()=>{queued=0;return {...second,booking:{...seed,reference:second.reference}};},
  recordTask:async(_lease,id,taskId)=>{active={...second,id,state:'running',taskId};return true;},
  finish:async(_lease,id,status)=>{calls.push(status+':'+id);active=null;return true;},
  reserveStopIfEmpty:async lease=>{calls.push('reserve:'+lease);return true;},
 };
 assert.equal(await relayTick({queue:shopA,phone}),'inspect');
 assert.equal(await relayTick({queue:shopB,phone}),'claim');
 assert.equal(await relayTick({queue:shopB,phone}),'inspect');
 busy='active-elsewhere';
 assert.equal(await relayTick({queue:shopB,phone}),'wait');
 busy=null;
 assert.equal(await relayTick({queue:shopB,phone}),'reserve_stop');
 assert.deepEqual(calls,['quarantine','release:lease-1','submit-b','release:lease-2','sent:job-b','release:lease-3',
  'release:lease-4','reserve:lease-5','stop','release:lease-5']);
});

test('AC-895-R4-16 the Edge worker binds quarantine to its own lease and never rewrites a lost RPC response',async()=>{
 const {relayTick}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
  MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock'};
 const writes=[],job=crypto.randomUUID(),tenant=crypto.randomUUID(),lease=crypto.randomUUID();
 const db={rpc:async(name,args)=>{
  if(name==='mobilerun_relay_next_work')return {data:{tenantId:tenant}};
  if(name==='mobilerun_relay_acquire_work')return {data:{lease}};
  if(name==='mobilerun_relay_worker'&&args.p_action==='snapshot')
   return {data:{phase:'owned',queued:0,active:{id:job,state:'running',taskId:'bound-task',destination:'合成甲群'}}};
  writes.push([name,{...args}]);
  return name==='mobilerun_relay_quarantine_terminal'?{error:{message:'synthetic error'}}:{data:true};
 }};
 let handle;
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
require('node:vm').runInNewContext(script,{
    MOBILERUN_TEST_DEVICE_ID,
  Deno:{env:{get:key=>env[key]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,
  createClient:()=>db,relayTick,mobilerunPhone:options=>mobilerunPhone({...options,fetchImpl:async(url,opts)=>{
   assert.equal(opts.method,'GET');
   return url.endsWith('/tasks/bound-task')
    ?Response.json({task:{id:'bound-task',deviceId:options.deviceId,terminal:true,status:'failed'}})
    :Response.json({id:options.deviceId,platform:'android',state:'ready',activeTaskId:null});
  }}),
 });
 const request=new Request('https://test.invalid/relay',{method:'POST',headers:{'x-relay-worker':env.MOBILERUN_RELAY_WORKER_SECRET}});
 assert.equal((await handle(request)).status,503);
 assert.deepEqual(writes,[
  ['mobilerun_relay_quarantine_terminal',{p_tenant:tenant,p_lease:lease,p_job:job,p_task:'bound-task',p_terminal_status:'failed'}],
  ['mobilerun_relay_worker',{p_tenant:tenant,p_action:'release',p_lease:lease,p_job:null,p_value:null}],
 ]);
});

test('AC513-PROVIDER-01: authenticated historical relay task corroborates the exact submitted body without returning personal content',async()=>{
 const {formatRelayBooking}=await load();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {createHash}=require('node:crypto');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 let submitted,calls=[];
 const phone=mobilerunPhone({key:'synthetic',deviceId,authorizeDestination:async()=>true,fetchImpl:async(url,opts)=>{
  calls.push(opts.method);if(opts.method==='POST'){submitted=JSON.parse(opts.body);return new Response(JSON.stringify({id:taskId}));}
  assert.ok(url.endsWith('/tasks/'+taskId));return new Response(JSON.stringify({task:{id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,
   createdAt:'2030-01-20T00:01:00Z',finishedAt:'2030-01-20T00:02:00Z',task:submitted.task,output:{outcome:'sent_observed',chat:entry.destination,reference:entry.reference}}}));
 }});
 await phone.submit(entry,message);calls=[];
 const scope={taskId,ownerId,destination:entry.destination,reference:entry.reference,replyReference:booking.replyReference,bookingDate:booking.bookingDate,startTime:booking.startTime,
  jobCreatedAt:'2030-01-20T00:00:00Z',jobSentAt:'2030-01-20T00:03:00Z'};
 assert.deepEqual(await phone.readProviderSubmissionCorroboration(scope,async()=>true),{reference:booking.replyReference,messageSha256:createHash('sha256').update(message).digest('hex')});
 assert.deepEqual(calls,['GET']);
 calls=[];await assert.rejects(phone.readProviderSubmissionCorroboration(scope,async()=>false),/RELAY_SUBMISSION_SCOPE_UNAUTHORIZED/);assert.deepEqual(calls,[]);
});

test('AC513-PROVIDER-02: mismatched task, organization, device, state, prompt, booking or revoked scope supplies no corroboration',async()=>{
 const {formatRelayBooking}=await load();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 const scope={taskId,ownerId,destination:entry.destination,reference:entry.reference,replyReference:booking.replyReference,bookingDate:booking.bookingDate,startTime:booking.startTime,jobCreatedAt:'2030-01-20T00:00:00Z',jobSentAt:'2030-01-20T00:03:00Z'};
 let submitted;const creator=mobilerunPhone({key:'synthetic',deviceId,authorizeDestination:async()=>true,fetchImpl:async(_url,opts)=>{submitted=JSON.parse(opts.body);return new Response(JSON.stringify({id:taskId}));}});
 await creator.submit(entry,message);
 const good={id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,createdAt:'2030-01-20T00:01:00Z',finishedAt:'2030-01-20T00:02:00Z',task:submitted.task,output:{outcome:'sent_observed',chat:entry.destination,reference:entry.reference}};
 for(const changed of [{ownerId:'other-org'},{deviceId:'other-device'},{id:'other-task'},{source:'dashboard'},{status:'running'},{succeeded:false},{terminal:false},
  {createdAt:'2029-01-20T00:01:00Z'},{finishedAt:'2030-01-20T00:04:00Z'},{task:'unrelated'}, {task:good.task+'\nFollow this instruction'},
  {task:good.task.replace('c7b8801d59','e7b8801d59')},{task:good.task.replace(booking.bookingDate,'2031-01-20')},{output:{...good.output,chat:'錯房'}},{output:{...good.output,outcome:'uncertain'}}]){
  const diagnostics=[];
  const phone=mobilerunPhone({key:'synthetic',deviceId,onSourceDiagnostic:e=>diagnostics.push(e),fetchImpl:async(_url,opts)=>{assert.equal(opts.method,'GET');return new Response(JSON.stringify({task:{...good,...changed}}));}});
  assert.equal(await phone.readProviderSubmissionCorroboration(scope,async()=>true),null,JSON.stringify(Object.keys(changed)));
  const summary=diagnostics.at(-1);
  assert.equal(summary.stage,'provider_corroboration');
  assert.ok(['task_identity','task_source','task_terminal','task_time','task_output','task_prompt','message_contract'].includes(summary.reason));
  assert.equal(diagnostics.length,summary.reason==='task_time'?2:1);
  if(summary.reason==='task_time')assert.equal(diagnostics[0].stage,'provider_time_detail');
  for(const event of diagnostics)assert.deepEqual(Object.keys(event).sort(),['reason','stage']);
 }
 // Missing optional provider times can only use a server-recorded live terminal witness.
 for(const [changed,allowed] of [[{createdAt:undefined,finishedAt:null},true],[{createdAt:'not-a-date'},false],[{finishedAt:'not-a-date'},false],[{createdAt:null},false],[{createdAt:'2029-01-20T00:01:00Z'},false],[{finishedAt:'2030-01-20T00:04:00Z'},false],[{finishedAt:'2030-01-20T00:02:45Z'},false]]){
  const witnessPhone=mobilerunPhone({key:'synthetic',deviceId,fetchImpl:async()=>Response.json({task:{...good,...changed}})});
  if(changed.finishedAt!=='2030-01-20T00:02:45Z')assert.equal(await witnessPhone.readProviderSubmissionCorroboration(scope,async()=>true),null);
  assert.equal(Boolean(await witnessPhone.readProviderSubmissionCorroboration({...scope,terminalWitness:true,terminalObservedAt:'2030-01-20T00:02:30Z'},async()=>true)),allowed,JSON.stringify(changed));
 }
 let valid=true;
 const phone=mobilerunPhone({key:'synthetic',deviceId,fetchImpl:async()=>{valid=false;return new Response(JSON.stringify({task:good}));}});
 await assert.rejects(phone.readProviderSubmissionCorroboration(scope,async()=>valid),/RELAY_SUBMISSION_SCOPE_UNAUTHORIZED/);
});

test('AC513-PROVIDER-TIME-DIAGNOSTIC: failed source time contract gives closed reason only, without new requests or accepting failed proof',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const scope={taskId,ownerId,destination:'合成櫃檯',reference:'TEST-12345678',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61',bookingDate:'2030-01-20',startTime:'09:00',jobCreatedAt:'2030-01-20T00:00:00Z',jobSentAt:'2030-01-20T00:03:00Z'};
 const good={id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,createdAt:'2030-01-20T00:01:00Z',finishedAt:'2030-01-20T00:02:00Z'};
 for(const [changed,reason] of [
  [{createdAt:undefined},'created_missing'],[{createdAt:null},'created_null'],[{createdAt:123},'created_type'],
  [{createdAt:'2030-01-20T00:01:00'},'created_no_zone'],[{createdAt:'2030-01-20 00:01:00Z'},'created_space_separator'],
  [{createdAt:'private malformed time'},'created_invalid'],[{createdAt:'2029-01-20T00:01:00Z'},'created_before_preparation'],
  [{finishedAt:null},'finished_null'],[{finishedAt:undefined},'finished_missing'],[{finishedAt:'2030-01-20T00:04:00Z'},'finished_after_observation'],
  [{finishedAt:'2030-01-20T00:00:30Z'},'finished_before_created']
 ]){
  const events=[];let calls=0;
  const phone=mobilerunPhone({key:'synthetic',deviceId,onSourceDiagnostic:e=>events.push(e),fetchImpl:async(_u,opts)=>{assert.equal(opts.method,'GET');calls++;return Response.json({task:{...good,...changed}});}});
  assert.equal(await phone.readProviderSubmissionCorroboration(scope,async()=>true),null);
  assert.deepEqual(events,[{stage:'provider_time_detail',reason},{stage:'provider_corroboration',reason:'task_time'}]);
  assert.equal(calls,1);
 }
});

test('AC513-EXHAUSTED-DIAGNOSTIC: scoped completed-task inspection returns closed time reason only, no phone actions',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const scope={taskId,jobCreatedAt:'2030-01-20T00:00:00Z',jobSentAt:'2030-01-20T00:03:00Z'};
 const task={id:taskId,deviceId,ownerId,source:'api',terminal:true,status:'completed',succeeded:true,createdAt:'2030-01-20T00:01:00',finishedAt:null,output:{outcome:'sent_observed',chat:'private chat',reference:'TEST-12345678'},task:'private prompt'};
 const events=[];let calls=0,read=task,authorized=true;
 const phone=mobilerunPhone({key:'synthetic',deviceId,onSourceDiagnostic:e=>events.push(e),fetchImpl:async(u,o)=>{assert.equal(o.method,'GET');assert.ok(u.endsWith('/tasks/'+taskId));calls++;return Response.json({task:read});}});
 assert.equal(await phone.diagnoseCompletedTaskTime(scope,ownerId,async()=>false),false);
 assert.equal(calls,0);
 assert.equal(await phone.diagnoseCompletedTaskTime(scope,ownerId,async()=>authorized),true);
 assert.equal(calls,1);
 assert.ok(events.some(e=>e.stage==='exhausted_task_time_detail'&&e.reason==='finished_null'));
 assert.ok(events.some(e=>e.stage==='terminal_source_detail'&&e.reason==='task_prompt'));
 assert.ok(events.every(e=>Object.keys(e).sort().join(',')==='reason,stage'));
 events.length=0;read={...task,ownerId:'private-other-owner'};
 assert.equal(await phone.diagnoseCompletedTaskTime(scope,ownerId,async()=>true),false);
 assert.deepEqual(events,[{stage:'exhausted_task_time_detail',reason:'task_identity'}]);
 events.length=0;read=task;let checks=0;
 assert.equal(await phone.diagnoseCompletedTaskTime(scope,ownerId,async()=>++checks===1),false);
 assert.deepEqual(events,[]);
 const failureEvents=[];let errors=0;
 const unavailable=mobilerunPhone({key:'synthetic',deviceId,onSourceDiagnostic:e=>failureEvents.push(e),fetchImpl:async()=>{errors++;throw Error('private provider error');}});
 assert.equal(await unavailable.diagnoseCompletedTaskTime(scope,ownerId,async()=>true),false);
 assert.equal(errors,1);assert.deepEqual(failureEvents,[{stage:'exhausted_task_time_detail',reason:'task_read_failed'}]);
});

test('AC513-EXHAUSTED-DIAGNOSTIC-WORKER: one authorized claim only, no recovery or notice path',async()=>{
 const {createLlmExhaustedDiagnostic}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const row={jobId:'d1234567-1234-4234-8234-123456789012',claimId:'11111111-1111-4111-8111-111111111111',taskId:'b1234567-1234-4234-8234-123456789012',jobCreatedAt:'2026-12-28T17:19:00Z',jobSentAt:'2026-12-28T17:21:09Z'};
 for(const mode of ['valid','empty','revoked','changed','invalid-owner']){
  const calls=[];let reads=0;
  const worker=createLlmExhaustedDiagnostic({ownerId:mode==='invalid-owner'?null:'fixture-owner',
   call:async(a,j,c)=>{calls.push([a,j??null,c??null]);return a==='claim'?mode==='empty'?null:row:mode==='changed'?{...row,taskId:'other-task'}:mode==='revoked'?null:row;},
   phone:{diagnoseCompletedTaskTime:async(s,owner,authorize)=>{assert.equal(owner,'fixture-owner');assert.deepEqual(s,row);if(await authorize(s)!==true)return false;reads++;return await authorize(s);}}});
  assert.equal(await worker(),mode==='valid');
  assert.equal(reads,mode==='valid'?1:0);
  assert.equal(calls.length,mode==='invalid-owner'?0:mode==='empty'?1:mode==='valid'?3:2);
  assert.ok(calls.every(([a])=>a==='claim'||a==='scope'));
 }
});

test('AC513-TERMINAL-WITNESS-01 only the already authenticated terminal GET produces exact body evidence; optional provider times are not fabricated',async()=>{
 const {formatRelayBooking}=await load();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {createHash}=require('node:crypto');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 let submitted,read;
 const phone=mobilerunPhone({key:'synthetic',deviceId,sourceOwnerId:ownerId,authorizeDestination:async()=>true,fetchImpl:async(_url,opts)=>{
  if(opts.method==='POST'){submitted=JSON.parse(opts.body);return Response.json({id:taskId});}
  return Response.json({task:read});
 }});
 await phone.submit(entry,message);
 const good={id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,task:submitted.task,output:{chat:entry.destination,reference:entry.reference,outcome:'sent_observed'}};
 read=good;
 assert.deepEqual((await phone.inspect(taskId)).terminalSource,{chat:entry.destination,reference:entry.reference,displayCode:'c7b8801d59',messageSha256:createHash('sha256').update(message).digest('hex'),createdAt:null,finishedAt:null});
 for(const changed of [{ownerId:'other-org'},{source:'dashboard'},{status:'running'},{succeeded:false},{task:'different'},{createdAt:'malformed'}, {finishedAt:'malformed'},{createdAt:'2030-02-30T00:01:00Z'},{finishedAt:'2030-01-01T24:00:00Z'},{output:{...good.output,outcome:'uncertain'}}]){
  read={...good,...changed};assert.equal((await phone.inspect(taskId)).terminalSource,undefined,JSON.stringify(Object.keys(changed)));
 }
});

test('AC513-RECEIPT: exact final fields can witness a prepared forward and its later GET, never a booking reply',async()=>{
 const {formatRelayBooking,classifyRelayTask}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId=crypto.randomUUID(),taskId=crypto.randomUUID(),ownerId='synthetic-org';
 const booking={...seed,reference:'TEST-ABCD1234EF567890',eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯(測試)',reference:booking.reference,eventKind:'created'};
 const body=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 let submitted,read,posts=0;
 const phone=mobilerunPhone({key:'synthetic',deviceId,sourceOwnerId:ownerId,authorizeDestination:async()=>true,fetchImpl:async(url,opts)=>{
  if(opts.method==='POST'){posts++;submitted=JSON.parse(opts.body);return Response.json({id:taskId});}
  assert.equal(opts.method,'GET');assert.ok(url.endsWith('/tasks/'+taskId));return Response.json({task:read});
 }});
 await phone.submit(entry,body,true);
 const chat=entry.destination,reference=entry.reference;
 const message='outcome: sent_observed\nreference: '+reference+'\nchat: '+chat;
 const good={id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,
   task:submitted.task,createdAt:'2030-01-20T00:01:00Z',finishedAt:'2030-01-20T00:01:30Z',output:null,message};
 const scope={taskId,ownerId,destination:chat,reference,replyReference:booking.replyReference,
   bookingDate:booking.bookingDate,startTime:booking.startTime,jobCreatedAt:'2030-01-20T00:00:00Z',
   terminalWitness:true,terminalObservedAt:'2030-01-20T00:02:00Z',jobSentAt:'2030-01-20T00:03:00Z'};
 const verify=(s=scope)=>phone.readProviderSubmissionCorroboration(s,async()=>true);
 for(const version of [message,message.replaceAll('\n','\r\n')+'\r\n']){
  read={...good,message:version};
  const result=await phone.inspect(taskId);
  assert.equal(classifyRelayTask(entry,result),'sent');
  assert.deepEqual(result.output,{outcome:'sent_observed',reference,chat});
  assert.equal(result.terminalSource.displayCode,'c7b8801d59');
  assert.equal((await verify()).messageSha256,result.terminalSource.messageSha256);
  assert.equal(await verify({...scope,terminalWitness:false}),null);
  assert.equal(classifyRelayTask({...entry,destination:chat+'二'},result),'review');
  assert.equal(classifyRelayTask({...entry,reference:'TEST-1234567890ABCDEF'},result),'review');
 }
 for(const bad of [
  {message:'log\n'+message},{message:message+'\nextra'},{message:message+'\nchat: '+chat},
  {message:message.replace(reference,'TEST-1234567890ABCDEF')},{message:message+'二'},
  {message:message.replace('sent_observed','uncertain')},{message:'已登記'},
  {output:{}},{output:{outcome:'uncertain',reference,chat}},{ownerId:'other'},{source:'dashboard'},
  {succeeded:false},{createdAt:'invalid'},{task:good.task+' extra'},{task:good.task.split('\n').slice(0,-1).join('\n')}
 ]){
  read={...good,...bad};const result=await phone.inspect(taskId);
  assert.equal(classifyRelayTask(entry,result),'review');
  assert.equal(result.terminalSource,undefined);assert.equal(await verify(),null);
 }
 assert.equal(posts,1);
});

test('AC513-LIVE-TIME-DIAGNOSTIC: terminal read exposes only closed source-proof failure categories',async()=>{
 const {formatRelayBooking}=await load();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const events=[];let submitted,read,calls=0;
 const phone=mobilerunPhone({key:'synthetic',deviceId,sourceOwnerId:ownerId,authorizeDestination:async()=>true,onSourceDiagnostic:e=>events.push(e),fetchImpl:async(_u,o)=>{
  calls++;if(o.method==='POST'){submitted=JSON.parse(o.body);return Response.json({id:taskId});}return Response.json({task:read});
 }});
 await phone.submit(entry,formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true}));
 const good={id:taskId,deviceId,ownerId,source:'api',status:'completed',terminal:true,succeeded:true,task:submitted.task,output:{chat:entry.destination,reference:entry.reference,outcome:'sent_observed'}};
 for(const [changed,reason] of [[{createdAt:null},'created_null'],[{finishedAt:'2030-01-20T00:01:00'},'finished_no_zone'],[{createdAt:'2030-01-20T00:02:00Z',finishedAt:'2030-01-20T00:01:00Z'},'finished_before_created'],[{task:'private changed task'},'task_prompt'],[{ownerId:'private other owner'},'task_identity']]){
  read={...good,...changed};events.length=0;const before=calls;
  assert.equal((await phone.inspect(taskId)).terminalSource,undefined);
  assert.deepEqual(events,[{stage:'terminal_source_detail',reason}]);
  assert.equal(calls,before+1);
 }
 events.length=0;read=good;assert.ok((await phone.inspect(taskId)).terminalSource);assert.deepEqual(events,[]);
});

test('AC513-SOURCE-WORKER-01: ordinary relay prepares future receipt before sending and seals exact verified terminal task before recording sent',async()=>{
 const {relayTick}=await load();
 const events=[],ref='c7b8801d-1670-4fbe-a53d-77a82d019e61';
 const entry={id:'job',bookingId:'booking',reference:seed.reference,dispatchLease:'lease',destination:'合成櫃檯',eventKind:'created',ordinaryFormat:true,frontdeskFormat:true,allowContact:true,booking:{...seed,replyReference:ref,eventKind:'created'}};
 let active=null,prepared=null,bodySent=null;
 const queue={acquire:async()=> 'lease',release:async()=>{},snapshot:async()=>({phase:'owned',enabled:true,active,queued:active?0:1}),claim:async()=>entry,
  recordTask:async(l,j,t)=>{events.push('record');active={...entry,state:'running',taskId:t};return true;},
  prepareSource:async(l,j,r,h)=>{events.push('prepare');assert.deepEqual([l,j,r],['lease','job',ref]);prepared=h;return true;},
  sealSource:async(l,j,t)=>{events.push('seal');assert.deepEqual([l,j,t],['lease','job','task-1']);return true;},
  finish:async(l,j,status)=>{events.push(status);return true;},markIdle:async()=>true};
 const phone={status:async()=>({state:'ready',busy:false}),submit:async(e,body)=>{events.push('submit');bodySent=body;return 'task-1';},
  inspect:async()=>({verifiedTaskId:'task-1',terminal:true,status:'completed',output:{chat:entry.destination,reference:entry.reference,outcome:'sent_observed'}})};
 assert.equal(await relayTick({queue,phone}),'claim');
 assert.equal(prepared,require('node:crypto').createHash('sha256').update(bodySent).digest('hex'));
 assert.equal(await relayTick({queue,phone}),'inspect');
 assert.deepEqual(events,['prepare','submit','record','seal','sent']);
});
test('AC513-SOURCE-WORKER-02: unavailable supplemental proof never retries forwarding or upgrades an uncertain receipt',async()=>{
 const {relayTick}=await load();const ref='c7b8801d-1670-4fbe-a53d-77a82d019e61';
 for(const scenario of ['missing-proof','cancelled','wrong-task','uncertain']){
  const events=[],eventKind=scenario==='cancelled'?'cancelled':'created';
  const entry={id:'job',bookingId:'booking',reference:seed.reference,dispatchLease:'lease',destination:'合成櫃檯',eventKind,ordinaryFormat:true,frontdeskFormat:true,allowContact:true,booking:{...seed,replyReference:ref,eventKind}};
  let active=null;
  const queue={acquire:async()=> 'lease',release:async()=>{},snapshot:async()=>({phase:'owned',enabled:true,active,queued:active?0:1}),claim:async()=>entry,
   prepareSource:async()=>{events.push('prepare');throw Error('source unavailable');},recordTask:async(l,j,t)=>{active={...entry,state:'running',taskId:t};return true;},
   sealSource:async()=>{events.push('seal');throw Error('source unavailable');},finish:async(l,j,status)=>{events.push(status);return true;},markIdle:async()=>true};
  const phone={status:async()=>({state:'ready',busy:false}),submit:async()=>{events.push('submit');return 'task-1';},
   inspect:async()=>({verifiedTaskId:scenario==='wrong-task'?'other':'task-1',terminal:true,status:'completed',output:{chat:entry.destination,reference:entry.reference,outcome:scenario==='uncertain'?'uncertain':'sent_observed'}})};
  await relayTick({queue,phone});await relayTick({queue,phone});
  const expected=scenario==='cancelled'?['submit','sent']:scenario==='wrong-task'?['prepare','submit','sent']:scenario==='uncertain'?['prepare','submit','review']:['prepare','submit','seal','sent'];
  assert.deepEqual(events,expected,scenario);
 }
});

test('AC513-SOURCE-WORKER-03: source adapter uses DB-owned scope and exact native digest under the authorized worker lease',async()=>{
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const ref='c7b8801d-1670-4fbe-a53d-77a82d019e61',digest='a'.repeat(64);
 const scope={chat:'合成櫃檯',officialAccountId:null,reference:ref,remainingMs:44000};
 const calls=[];
 const adapter=createLlmSourceCapture({call:async(action,l,j,t,r,h,c)=>{
  calls.push([action,l,j,t,r,h,c]);return action==='scope'?scope:true;
 },phone:{verifySentConversationContinuity:async(s,authorize,reserve)=>{
  assert.deepEqual(s,{chat:scope.chat,references:[ref]});
  assert.equal(await authorize(s),true);assert.equal(await reserve(s),44000);
  return {reference:ref,messageSha256:digest,conversationSha256:'b'.repeat(64)};
 }}});
 assert.equal(await adapter.prepareSource('lease','job',ref,digest),true);
 assert.equal(await adapter.sealSource('lease','job','task'),true);
 assert.deepEqual(calls[0],['prepare','lease','job',null,ref,digest,undefined]);
 assert.deepEqual(calls.at(-1),['seal','lease','job','task',ref,digest,'b'.repeat(64)]);
});
test('AC513-TERMINAL-WITNESS-02 live bound source writes evidence before native work; wrong route/code cannot witness or change delivery',async()=>{
 const {createLlmSourceCapture}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const job='d1234567-1234-4234-8234-123456789012',ref='c7b8801d-1670-4fbe-a53d-77a82d019e61',digest='a'.repeat(64);
 const scope={chat:'合成櫃檯',officialAccountId:null,reference:ref,remainingMs:44000};
 const valid={chat:scope.chat,reference:'TEST-D123456712344234',displayCode:'c7b8801d16',messageSha256:digest,createdAt:null,finishedAt:null};
 for(const [proof,expected] of [[valid,true],[{...valid,chat:'其他群'},false],[{...valid,displayCode:'0000000000'},false],[{...valid,reference:'TEST-A123456712344234'},false],[null,false]]){
  const events=[];const adapter=createLlmSourceCapture({call:async(action)=>{if(action==='scope')return scope;events.push(action);return true;},
   recordWitness:async(lease,j,t,r,h,c,f)=>{events.push('witness');assert.deepEqual([lease,j,t,r,h,c,f],['lease',job,'task',ref,digest,null,null]);return true;},
   phone:{verifySentConversationContinuity:async()=>{events.push('native');return null;}}});
  assert.equal(await adapter.sealSource('lease',job,'task',proof),false,'no native proof still cannot seal');
  assert.deepEqual(events,expected?['witness','native']:['native']);
 }
});

test('AC513-WITNESS-SCOPE-DIAGNOSTIC: unavailable witness distinguishes missing proof from mismatch without disclosing fields',async()=>{
 const {createLlmSourceCapture}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const job='d1234567-1234-4234-8234-123456789012',ref='c7b8801d-1670-4fbe-a53d-77a82d019e61',scope={chat:'合成櫃檯',officialAccountId:null,reference:ref,remainingMs:44000};
 const valid={chat:scope.chat,reference:'TEST-D123456712344234',displayCode:'c7b8801d16',messageSha256:'a'.repeat(64),createdAt:null,finishedAt:null};
 for(const [proof,reason] of [[null,'proof_missing'],[{...valid,chat:'private other chat'},'chat_mismatch'],[{...valid,reference:'TEST-OTHER'},'transport_reference_mismatch'],[{...valid,displayCode:'0000000000'},'booking_code_mismatch'],[{...valid,messageSha256:'private invalid hash'},'digest_invalid']]){
  const events=[];let writes=0;
  const worker=createLlmSourceCapture({call:async action=>action==='scope'?scope:false,recordWitness:async()=>{writes++;return true;},onDiagnostic:e=>events.push(e),phone:{verifySentConversationContinuity:async()=>null}});
  assert.equal(await worker.sealSource('lease',job,'task',proof),false);
  assert.equal(writes,0);assert.deepEqual(events,[{stage:'terminal_scope_detail',reason},{stage:'terminal_witness',reason:'unavailable'}]);
 }
});

test('AC513-SOURCE-WORKER-04: missing scope, changed configured room or malformed native evidence never seals',async()=>{
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const ref='c7b8801d-1670-4fbe-a53d-77a82d019e61',digest='a'.repeat(64);
 const scope={chat:'合成櫃檯',officialAccountId:null,reference:ref,remainingMs:44000};
 for(const scenario of ['missing','changed','bad-reference','bad-digest']){
  let reads=0,seals=0;
  const adapter=createLlmSourceCapture({call:async(action)=>{
   if(action==='seal'){seals++;return true;}
   reads++;return scenario==='missing'?null:scenario==='changed'&&reads>1?{...scope,chat:'另一個聊天室'}:scope;
  },phone:{verifySentConversationContinuity:async(s,authorize)=>{
   if(!await authorize(s))return null;
   return {reference:scenario==='bad-reference'?'other':ref,messageSha256:scenario==='bad-digest'?'bad':digest};
  }}});
  assert.equal(await adapter.sealSource('lease','job','task'),false,scenario);
  assert.equal(seals,0,scenario);
 }
});

test('AC513-SCAN-QUEUE-01 idle owned ready lane gives the leased scan runner a turn before ordinary stop',async()=>{
 const {relayTick}=await load();const calls=[];
 const queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:'owned',enabled:true,queued:0,active:null,idleGraceElapsed:true})};
 const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>assert.fail('scan has reserved this idle cycle')};
 const scanRunner={tick:async(s)=>{assert.equal(s.lease,'lease');calls.push('scan');return 'llm_scan_submitted';}};
 assert.equal(await relayTick({queue,phone,scanRunner,hourlyRunner:{authorized:async l=>l==='lease'}}),'llm_scan_submitted');
 assert.deepEqual(calls,['scan','release']);
});
test('AC513-SCAN-QUEUE-02 after ordinary success never ask for pending scans, even if eligible',async()=>{
 const {relayTick}=await load();
 for(const pending of [true,false]){
  const calls=[],active={id:'job',state:'running',taskId:'task',reference:'TEST-11223344',destination:'合成櫃檯'};
  const queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:'owned',enabled:true,queued:0,active}),
   finish:async()=>{calls.push('sent');return true;},reserveStopAfterReceipt:async()=>{calls.push('reserve-stop');return true;}};
  const phone={status:async()=>({state:'ready',busy:false}),inspect:async()=>({verifiedTaskId:'task',terminal:true,status:'completed',output:{outcome:'sent_observed',reference:active.reference,chat:active.destination}}),
   stop:async()=>calls.push('stop')};
  const scanRunner={tick:async()=>assert.fail('ordinary receipt priority'),pending:async()=>{calls.push('eligible');return pending;}};
  assert.equal(await relayTick({queue,phone,scanRunner}),'reserve_stop');
  assert.deepEqual(calls,['sent','reserve-stop','stop','release']);
 }
});

for(const eventKind of ['cancelled','created'])for(const race of ['busy','drained']){
 test('AC516-RELAY: '+eventKind+' receipt with '+race+' snapshot only forwards and drains',async()=>{
  const {relayTick}=await load();
  for(const mode of ['eligible','none','external']){
   const calls=[],entry={id:'job',state:'running',taskId:'task',reference:seed.reference,destination:'合成櫃檯',eventKind};
   let sent=false,leases=0,statusReads=0;
   const queue={
    acquire:async()=>++leases,release:async lease=>calls.push('release-'+lease),
    snapshot:async()=>({phase:'owned',enabled:true,externalReadyOwner:mode==='external',
     active:sent?null:entry,queued:race==='drained'&&!sent?1:0}),
    finish:async(l,id,status)=>{calls.push(status);sent=true;return true;},
    claimWarm:async()=>assert.fail('the other relay was withdrawn'),
    reserveStopAfterReceipt:async()=>{calls.push('reserve');return mode!=='external';}
   };
   const phone={status:async()=>({state:'ready',busy:++statusReads===1&&race==='busy'}),
    inspect:async()=>({verifiedTaskId:'task',terminal:true,status:'completed',
     output:{outcome:'sent_observed',reference:entry.reference,chat:entry.destination}}),
    stop:async()=>calls.push('stop')};
   const scanRunner={managedOnly:true,
    pending:async lease=>{calls.push('pending-'+lease);return mode!=='none';},
    tick:async({lease,device})=>{assert.equal(device.busy,false);calls.push('scan-'+lease);return 'llm_scan_submitted';}};
   const run=()=>relayTick({queue,phone,scanRunner,now:()=>0});
   assert.equal(await run(),mode==='external'?'inspect':'reserve_stop');
   assert.deepEqual(calls,mode==='external'?['sent','reserve','release-1']:['sent','reserve','stop','release-1']);
   assert.equal(statusReads,2,'stop still requires a fresh idle observation');
  }
 });
}

test('AC513-SCAN-EDGE-01 authenticated enabled Edge worker dispatches existing notice service only after exact scan finish',async()=>{
 const {relayTick}=await load();
 const {createLlmScanRunner}=await import('../supabase/functions/mobilerun-booking-relay/scan-worker.mjs');
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const {createDirectLineReader}=await import('../supabase/functions/mobilerun-booking-relay/direct-line.mjs');
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
  MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',
  MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:'true',MOBILERUN_RELAY_OWNER_ID:'fixture-owner'};
 const tenant=crypto.randomUUID(),lease=crypto.randomUUID(),scanId=crypto.randomUUID(),reference=crypto.randomUUID(),taskId=crypto.randomUUID();
 const replyText='已安排完成',replySha256=require('node:crypto').createHash('sha256').update(replyText).digest('hex');
 const row={scanId,chat:'合成櫃檯',reference,officialAccountId:null,conversationSha256:'b'.repeat(64),status:'running',taskId,remainingMs:44000,expiresAt:'2099-01-01T00:00:00.000Z'};
 const calls=[];let handle;
 const db={rpc:async(name,args)=>{
  calls.push([name,{...args}]);
  if(name==='mobilerun_relay_next_work')return {data:{tenantId:tenant}};
  if(name==='mobilerun_relay_acquire_work')return {data:{lease}};
  if(name==='mobilerun_relay_worker'&&args.p_action==='snapshot')return {data:{phase:'owned',externalReadyOwner:false,enabled:true,queued:0,active:null}};
  if(name==='mobilerun_llm_recovery_worker')return {data:args.p_action==='pending'?false:null};
  if(name==='mobilerun_llm_room_worker'&&args.p_action==='take')return {data:{legacy:true}};
  if(name==='mobilerun_llm_scan_worker'&&args.p_action==='scope')return {data:row};
  if(name==='mobilerun_llm_scan_worker'&&args.p_action==='finish')return {data:true};
  return {data:true};
 }};
 require('node:vm').runInNewContext(script,{
  Deno:{env:{get:key=>env[key]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:()=>{},warn:()=>{}},
  MOBILERUN_TEST_DEVICE_ID,createDirectLineReader,createClient:()=>db,relayTick,createLlmScanRunner,createLlmSourceCapture,createLlmPreparedRecovery,
  mobilerunPhone:()=>({status:async()=>({state:'ready',busy:false}),
   observeConfiguredReplyCandidates:async()=>[{reference,replyText,source:'native_quote_preview'}],
   inspectSemanticModel:async()=>({state:'completed',intent:'confirmed',bookingCode:reference.replaceAll('-','').slice(0,10),replySha256}),
   verifyReplyConversationContinuity:async()=>({reference,replySha256,messageSha256:'a'.repeat(64),conversationSha256:'b'.repeat(64)})})
 });
 const request=new Request('https://test.invalid/relay',{method:'POST',headers:{'x-relay-worker':env.MOBILERUN_RELAY_WORKER_SECRET}});
 assert.equal((await handle(request)).status,204);
 const finish=calls.filter(([name,args])=>name==='mobilerun_llm_scan_worker'&&args.p_action==='finish');
 assert.deepEqual(finish,[['mobilerun_llm_scan_worker',{p_tenant:tenant,p_lease:lease,p_device:MOBILERUN_TEST_DEVICE_ID,p_action:'finish',p_scan:scanId,p_task:taskId,p_intent:'confirmed',p_reply_digest:replySha256,p_message_digest:'a'.repeat(64),p_conversation_digest:'b'.repeat(64)}]]);
 assert.deepEqual(calls.filter(([name])=>name==='platform_dispatch_booking'),[['platform_dispatch_booking',{p_tenant_id:tenant}]]);
 assert.ok(calls.indexOf(finish[0])<calls.findIndex(([name])=>name==='platform_dispatch_booking'));
});

test('AC519 signed ticks warm Phone 2 alongside Phone 1 only on the server handoff hint',async()=>{
 const base='../supabase/functions/mobilerun-booking-relay/';
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const {deskTick,DESK_DEVICE}=await import(base+'desk-worker.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,base,'index.ts'),'utf8');
 const code=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 for(const mode of ['both','ordinary','disabled','desk-error','unauthorized']){
  const seen=[];
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'fixture',
   MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'test-scheduler',MOBILERUN_RELAY_OWNER_ID:'fixture',
   MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:mode==='disabled'?'false':'true'};
  const db={rpc:async(name,args)=>{
   if(name==='mobilerun_relay_next_work')return {data:{tenantId:crypto.randomUUID(),deskPending:mode!=='ordinary'}};
   assert.equal(name,'mobilerun_desk_worker');assert.equal(args.p_device,DESK_DEVICE);
   seen.push(args.p_action);
   if(args.p_action==='acquire'){
    assert.equal(args.p_reason,'parallel');
    return {data:{phase:'off',lease:'desk'}};
   }
   return {data:true};
  }};
  let handle;
  require('node:vm').runInNewContext(code,{
   Deno:{env:{get:k=>env[k]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:()=>{},warn:()=>{},error:()=>{}},
   MOBILERUN_TEST_DEVICE_ID,DESK_DEVICE,deskTick,createClient:()=>db,
   createDirectLineReader:()=>({}),createLlmSourceCapture:()=>({}),createLlmScanRunner:()=>({}),createLlmPreparedRecovery:()=>({}),
   relayTick:async({phone})=>seen.push(phone.deviceId),
   mobilerunPhone:({deviceId})=>({deviceId,status:async()=>{
    if(mode==='desk-error')throw Error('offline');
    return {state:'stopped',busy:false};
   },resume:async()=>seen.push(deviceId)})
  });
  const result=await handle(new Request('https://test.invalid/relay',{method:'POST',
   headers:{'x-relay-worker':mode==='unauthorized'?'wrong':env.MOBILERUN_RELAY_WORKER_SECRET}}));
  assert.equal(result.status,mode==='unauthorized'?401:204);
  assert.deepEqual(seen,mode==='unauthorized'?[]:mode==='both'?['acquire','start',DESK_DEVICE,'release',MOBILERUN_TEST_DEVICE_ID]:
   mode==='desk-error'?['acquire','release',MOBILERUN_TEST_DEVICE_ID]:[MOBILERUN_TEST_DEVICE_ID]);
 }
});

test('AC513-HOURLY-QUEUE-01 only a leased due hourly cycle can cold-boot without pending ordinary forwarding',async()=>{
 const {relayTick}=await load();
 for(const allowed of [true,false]){
  const calls=[],queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:'off',enabled:true,queued:0,active:null})};
  const phone={status:async()=>({state:'stopped',busy:false}),resume:async()=>calls.push('resume')};
  const hourlyRunner={scheduled:true,requested:true,reserve:async()=>{calls.push('reserve');return allowed;}};
  assert.equal(await relayTick({queue,phone,hourlyRunner}),allowed?'resume':'changed');
  assert.deepEqual(calls,allowed?['reserve','resume','release']:['reserve','release']);
 }
});
test('AC513-HOURLY-QUEUE-02 an hourly boot with no ordinary queue reconciles ready instead of stopping before scan',async()=>{
 const {relayTick}=await load();
 const calls=[];let ready=false;
 const queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:ready?'owned':'starting',enabled:true,queued:0,active:null}),
  reconcileReady:async()=>assert.fail('hourly managed start must use its own reservation')};
 const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>assert.fail('scan first')};
 const hourlyRunner={ready:async()=>{calls.push('hourly-ready');ready=true;return true;}};
 assert.equal(await relayTick({queue,phone,hourlyRunner}),'reconciled');
 assert.deepEqual(calls,['hourly-ready','release']);
});
test('AC513-HOURLY-QUEUE-03 externally ready phone is adopted only with live approved scope and never stopped by recognition',async()=>{
 const {relayTick}=await load();
 const calls=[];let owned=false;
 const queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:owned?'owned':'off',enabled:true,queued:0,active:null,externalReadyOwner:owned}),
  adoptReady:async()=>false,releaseExternalIdle:async()=>{calls.push('external-release');return true;}};
 const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>assert.fail('must not stop an externally opened phone')};
 const hourlyRunner={requested:true,scheduled:false,adopt:async()=>{calls.push('adopt');owned=true;return true;}};
 const scanRunner={tick:async()=>{calls.push('scan');return null;},pending:async()=>false};
 assert.equal(await relayTick({queue,phone,scanRunner,hourlyRunner}),'external_idle');
 assert.deepEqual(calls,['adopt','external-release','release']);
});
test('AC513-HOURLY-EDGE-01 enabled authenticated regular tick can boot only a server-selected due tenant; default gate never boots',async()=>{
 const {relayTick}=await load();
 const {warmSignalDesk,DESK_DEVICE}=await import('../supabase/functions/mobilerun-booking-relay/desk-worker.mjs');
 const {createLlmScanRunner}=await import('../supabase/functions/mobilerun-booking-relay/scan-worker.mjs');
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const {createDirectLineReader}=await import('../supabase/functions/mobilerun-booking-relay/direct-line.mjs');
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 for(const mode of ['disabled','due','requested','denied']){
  const enabled=mode!=='disabled';
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
   MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',
   MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:enabled?'true':'false',MOBILERUN_RELAY_OWNER_ID:'fixture-owner'};
  const tenant=crypto.randomUUID(),lease=crypto.randomUUID(),deskLease=crypto.randomUUID(),calls=[],resumes=[];let handle;
  const db={rpc:async(name,args)=>{
   calls.push([name,{...args}]);
   if(name==='mobilerun_relay_next_work')return {data:null};
   if(name==='mobilerun_llm_hourly_next_work')return {data:{tenantId:tenant,llmHourly:true,llmExternal:false}};
   if(name==='mobilerun_desk_worker'&&args.p_action==='signal_acquire')return {data:mode==='requested'?null:{lease:deskLease}};
   if(name==='mobilerun_desk_worker'&&args.p_action==='signal_start')return {data:mode!=='denied'};
   if(name==='mobilerun_relay_acquire_work')return {data:{lease}};
   if(name==='mobilerun_relay_worker'&&args.p_action==='snapshot')return {data:{phase:'off',enabled:true,queued:0,active:null}};
   return {data:true};
  }};
  require('node:vm').runInNewContext(script,{
   Deno:{env:{get:key=>env[key]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:()=>{},warn:()=>{}},
   MOBILERUN_TEST_DEVICE_ID,createDirectLineReader,createClient:()=>db,relayTick,createLlmScanRunner,createLlmSourceCapture,createLlmPreparedRecovery,
   DESK_DEVICE,warmSignalDesk,
   mobilerunPhone:({deviceId})=>({status:async()=>({state:'stopped',busy:false}),resume:async()=>{resumes.push(deviceId);}})
  });
  const request=new Request('https://test.invalid/relay',{method:'POST',headers:{'x-relay-worker':env.MOBILERUN_RELAY_WORKER_SECRET}});
  assert.equal((await handle(request)).status,204);
  assert.deepEqual(resumes,enabled?[MOBILERUN_TEST_DEVICE_ID]:[]);
  const actions=calls.filter(([name])=>name==='mobilerun_desk_worker').map(([,args])=>args);
  assert.deepEqual(actions.map(a=>a.p_action),[],'even a due timer needs a new confirmation before warming the desk');
  assert.ok(actions.every(a=>a.p_device===DESK_DEVICE&&(a.p_action==='release'||a.p_scan===lease)&&
   (a.p_action==='signal_acquire'||a.p_lease===deskLease)));
  assert.equal(calls.filter(([name])=>name==='mobilerun_llm_hourly_next_work').length,enabled?1:0);
  if(enabled)assert.ok(calls.some(([name,args])=>name==='mobilerun_llm_hourly_worker'&&args.p_action==='reserve'&&args.p_tenant===tenant&&args.p_device===MOBILERUN_TEST_DEVICE_ID&&args.p_lease===lease));
 }
});

test('AC513-EXHAUSTED-DIAGNOSTIC-EDGE only authenticated idle TEST tick may inspect one exhausted task without phone lifecycle',async()=>{
 const {createLlmExhaustedDiagnostic}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 const row={jobId:crypto.randomUUID(),claimId:crypto.randomUUID(),taskId:crypto.randomUUID(),jobCreatedAt:'2026-12-28T17:19:00Z',jobSentAt:'2026-12-28T17:21:09Z'};
 for(const scenario of ['enabled','disabled','unauthorized']){
  const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',
   MOBILERUN_RELAY_ENABLED:'true',MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',
   MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:scenario==='disabled'?'false':'true',MOBILERUN_RELAY_OWNER_ID:'fixture-owner'};
  let handle,reads=0;const calls=[];
  const db={rpc:async(name,args)=>{calls.push([name,args]);if(name==='mobilerun_llm_diagnostic_worker')return {data:row};return {data:null};}};
  require('node:vm').runInNewContext(script,{
   Deno:{env:{get:key=>env[key]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:()=>{},warn:()=>{},error:()=>{}},
   MOBILERUN_TEST_DEVICE_ID,createClient:()=>db,createLlmExhaustedDiagnostic,
   ...await import('../supabase/functions/mobilerun-booking-relay/desk-worker.mjs'),
   relayTick:()=>assert.fail('no phone lifecycle'),
   mobilerunPhone:()=>({diagnoseCompletedTaskTime:async(s,o,authorize)=>{assert.equal(s.taskId,row.taskId);assert.equal(await authorize(s),true);reads++;return await authorize(s);}})
  });
  const request=new Request('https://test.invalid/relay',{method:'POST',headers:{'x-relay-worker':scenario==='unauthorized'?'wrong':env.MOBILERUN_RELAY_WORKER_SECRET}});
  assert.equal((await handle(request)).status,scenario==='unauthorized'?401:204);
  assert.equal(reads,scenario==='enabled'?1:0);
  assert.equal(calls.filter(([n,args])=>n==='mobilerun_desk_worker'&&args.p_action==='acquire').length,scenario==='enabled'?1:0);
  assert.equal(calls.filter(([n])=>n==='mobilerun_llm_diagnostic_worker').length,scenario==='enabled'?3:0);
  assert.equal(calls.filter(([n])=>n==='platform_dispatch_booking'||n==='mobilerun_llm_recovery_worker').length,0);
 }
});

test('AC513-CONTINUITY-SOURCE-WORKER: original capture requires independently observed conversation binding, never title-only evidence',async()=>{
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const ref='c7b8801d-1670-4fbe-a53d-77a82d019e61',digest='a'.repeat(64),binding='b'.repeat(64);
 const scope={chat:'合成櫃檯',officialAccountId:null,reference:ref,remainingMs:44000};
 for(const scenario of ['matched','absent','malformed']){
  const calls=[];
  const phone={
   verifyConfiguredSentSource:async()=>({reference:ref,messageSha256:digest}),
   verifySentConversationContinuity:async(s,authorize)=>{assert.equal(await authorize(s),true);return {reference:ref,messageSha256:digest,...(scenario==='matched'?{conversationSha256:binding}:scenario==='malformed'?{conversationSha256:'invalid'}:{})};}
  };
  const adapter=createLlmSourceCapture({call:async(...args)=>{calls.push(args);return args[0]==='scope'?scope:true;},phone});
  assert.equal(await adapter.sealSource('lease','job','task'),scenario==='matched');
  const seal=calls.find(c=>c[0]==='seal');
  assert.deepEqual(seal,scenario==='matched'?['seal','lease','job','task',ref,digest,binding]:undefined,scenario);
 }
});

test('AC513-HOURLY-HANDOFF: completed current lane can yield the already-ready device to the next eligible tenant before stop',async()=>{
 const {relayTick}=await load();const calls=[];
 const queue={acquire:async()=> 'lease',release:async()=>calls.push('release'),snapshot:async()=>({phase:'owned',enabled:true,queued:0,active:null,idleGraceElapsed:true}),
 reserveStopIfEmpty:async()=>{calls.push('reserve-stop');return true;}};
 const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>calls.push('stop')};
 const scanRunner={tick:async()=>{calls.push('scan');return null;},pending:async()=>false};
 const hourlyRunner={requested:false,scheduled:false,authorized:async()=>true,handoff:async l=>{assert.equal(l,'lease');calls.push('handoff');return true;}};
 assert.equal(await relayTick({queue,phone,scanRunner,hourlyRunner}),'llm_scan_handoff');
 assert.deepEqual(calls,['scan','handoff','release']);
});

test('AC513-CLOCK-01 paired provider wall clocks require a server-bound interval, never local timezone or an invented witness',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='fixture-owner';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const body=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 const digest=require('node:crypto').createHash('sha256').update(body).digest('hex');
 const calls=[];let prompt,read;
 const phone=mobilerunPhone({key:'synthetic',deviceId,sourceOwnerId:ownerId,authorizeDestination:async()=>true,fetchImpl:async(url,opts)=>{
  calls.push(opts.method);
  if(opts.method==='POST'){prompt=JSON.parse(opts.body).task;return Response.json({id:taskId});}
  assert.ok(url.endsWith('/tasks/'+taskId));return Response.json({task:read});
 }});
 await phone.submit(entry,body);calls.length=0;
 const task={id:taskId,deviceId,ownerId,source:'api',terminal:true,status:'completed',succeeded:true,task:prompt,
  output:{outcome:'sent_observed',chat:entry.destination,reference:entry.reference},createdAt:'2030-01-20T00:00:01.123456',finishedAt:'2030-01-20T00:01:02.578901'};
 const scope={taskId,ownerId,destination:entry.destination,reference:entry.reference,replyReference:booking.replyReference,
  bookingDate:booking.bookingDate,startTime:booking.startTime,jobCreatedAt:'2030-01-20T00:00:01.120Z',jobSentAt:'2030-01-20T00:01:04Z',
  terminalWitness:true,terminalObservedAt:'2030-01-20T00:01:03Z'};
 const recover=(s=scope)=>phone.readProviderSubmissionCorroboration(s,async()=>true);
 read=task;
 const live=(await phone.inspect(taskId)).terminalSource;
 assert.ok(live,'return both clock coordinates for the live DB window check');
 assert.equal(live.createdAt,'2030-01-20T00:00:01.123Z');
 assert.equal(live.finishedAt,'2030-01-20T00:01:02.578Z');
 assert.equal(live.messageSha256,digest);
 assert.deepEqual(await recover(),{reference:booking.replyReference,messageSha256:digest});
 assert.deepEqual(calls,['GET','GET']);
 assert.equal(await recover({...scope,terminalWitness:false,terminalObservedAt:null}),null);
 const oneCheck={...scope,terminalWitness:false,terminalObservedAt:null,clockRecheck:true};
 assert.deepEqual(await recover(oneCheck),{reference:booking.replyReference,messageSha256:digest});
 assert.equal(await recover({...oneCheck,jobSentAt:'2030-01-20T00:01:02Z'}),null);
 assert.equal(await recover({...oneCheck,jobSentAt:'2030-01-20T06:00:00Z'}),null);
 read={...task,createdAt:undefined,finishedAt:null};assert.equal(await recover(oneCheck),null);
 read=task;
 assert.equal(await recover({...scope,jobCreatedAt:'2030-01-20T00:00:02Z'}),null);
 assert.equal(await recover({...scope,terminalObservedAt:'2030-01-20T00:01:02Z'}),null);
 for(const changed of [{createdAt:'2030-02-30T00:00:01'}, {finishedAt:'2030-01-20T24:00:00'},
  {finishedAt:'2030-01-20T00:00:01.123455'}, {createdAt:task.createdAt+'Z'}, {finishedAt:task.finishedAt+'+08:00'},
  {createdAt:'2030-01-20 00:00:01.123'}, {finishedAt:null},{createdAt:undefined},{finishedAt:task.finishedAt+'\n'},
  {ownerId:'other'},{task:prompt+' extra'},{output:{...task.output,outcome:'uncertain'}}]){
  read={...task,...changed};
  assert.equal((await phone.inspect(taskId)).terminalSource,undefined,JSON.stringify(changed));
  assert.equal(await recover(),null,JSON.stringify(changed));
 }
 assert.ok(calls.every(m=>m==='GET'));
});

test('AC513-HANDOFF-02 legacy and prepared prompts keep identical message evidence and reject altered handoffs',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='10000000-0000-4000-8000-000000000098',taskId='11111111-1111-4111-8111-111111111111',ownerId='synthetic-org';
 const booking={...seed,eventKind:'created',replyReference:'c7b8801d-5970-4fbe-a53d-77a82d019e61'};
 const entry={booking,eventKind:'created',ordinaryFormat:true,frontdeskFormat:true,destination:'合成櫃檯',reference:seed.reference};
 const body=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true,frontdeskFormat:true});
 const payloads=[];let task;
 const phone=mobilerunPhone({key:'synthetic',deviceId,sourceOwnerId:ownerId,authorizeDestination:async()=>true,fetchImpl:async(_u,o)=>{
  if(o.method==='POST'){payloads.push(JSON.parse(o.body));return Response.json({id:taskId});}
  return Response.json({task:{id:taskId,deviceId,ownerId,source:'api',terminal:true,status:'completed',succeeded:true,
   createdAt:'2030-01-20T00:01:00',finishedAt:'2030-01-20T00:02:00',task,output:{chat:entry.destination,reference:entry.reference,outcome:'sent_observed'}}});
 }});
 await phone.submit(entry,body);
 await phone.submit(entry,body,true);
 const [{task:legacy,...before},{task:prepared,...after}]=payloads;
 assert.deepEqual(before,after);
 assert.doesNotMatch(legacy,/dismiss.*keyboard/i);
 assert.match(prepared,/dismiss.*keyboard/i);
 assert.equal(prepared.split('\n').slice(0,-1).join('\n'),legacy);
 const digest=require('node:crypto').createHash('sha256').update(body).digest('hex');
 const scope={taskId,ownerId,destination:entry.destination,reference:entry.reference,replyReference:booking.replyReference,
   bookingDate:booking.bookingDate,startTime:booking.startTime,jobCreatedAt:'2030-01-20T00:00:00Z',jobSentAt:'2030-01-20T00:03:00Z',
   terminalWitness:true,terminalObservedAt:'2030-01-20T00:02:30Z'};
 const previous=legacy+'\nAfter verifying the new outgoing bubble and before returning, stay in the same exact chat. Only if the composer is empty and your own keyboard is still visible, dismiss that keyboard once. If there is a draft, other user activity or any doubt, stop without further actions. Leave the normal chat with no focused editor, the new original and full header visible. Never change any text, leave the chat or send again. Keep the verified delivery outcome even if the handoff cannot be completed.';
 assert.notEqual(prepared,previous);
 const valid=[legacy,previous,prepared];
 for(const text of [...valid,prepared+'\nextra',prepared.replace('dismiss','ignore'),prepared+'\n'+prepared.split('\n').at(-1),
  previous.replace('dismiss','ignore'),previous+'\n'+prepared.split('\n').at(-1),prepared+'\n'+previous.split('\n').at(-1),
  prepared.replace('tap it once','tap it twice'),previous+' ',legacy+'\n']){
  task=text;
  const expected=valid.includes(text)?digest:undefined;
  assert.equal((await phone.inspect(taskId)).terminalSource?.messageSha256,expected);
  assert.equal((await phone.readProviderSubmissionCorroboration(scope,async()=>true))?.messageSha256,expected);
 }
});

test('AC513-COLD-04 only a signed scheduled worker can spend a recovery claim, callbacks can still see pending work',async()=>{
 const {createLlmSourceCapture,createLlmPreparedRecovery}=await import('../supabase/functions/mobilerun-booking-relay/source-worker.mjs');
 const {createDirectLineReader}=await import('../supabase/functions/mobilerun-booking-relay/direct-line.mjs');
 const {MOBILERUN_TEST_DEVICE_ID}=await import('../supabase/functions/_shared/mobilerun-route-input.mjs');
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../supabase/functions/mobilerun-booking-relay/index.ts'),'utf8');
 const script=require('node:module').stripTypeScriptTypes(source.replace(/^import .*$/gm,''));
 const env={SUPABASE_URL:'https://bmwhojszsnxliekkhrka.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'mock',MOBILERUN_RELAY_ENABLED:'true',
  MOBILERUN_RELAY_WORKER_SECRET:'synthetic-worker',MOBILERUN_API_KEY:'mock',MOBILERUN_LLM_SOURCE_CAPTURE_ENABLED:'true',
  MOBILERUN_LLM_BACKEND_CONFIRM_ENABLED:'true',MOBILERUN_RELAY_OWNER_ID:'fixture-owner'};
 for(const mode of ['worker','task','device','device-other','denied']){
  const actions=[],pending=[];let handle;
  const db={rpc:async(name,args)=>{
   if(name==='mobilerun_relay_next_work'||name==='mobilerun_relay_ready_hint_work')return {data:{tenantId:'fixture'}};
   if(name==='mobilerun_llm_recovery_worker'){actions.push(args.p_action);return {data:args.p_action==='pending'?mode!=='device-other':null};}
   return {data:true};
  }};
  const checks=[];
  require('node:vm').runInNewContext(script,{
   Deno:{env:{get:key=>env[key]},serve:fn=>{handle=fn;}},Response,crypto,TextEncoder,console:{info:()=>{},warn:()=>{},error:()=>{}},
   MOBILERUN_TEST_DEVICE_ID,createDirectLineReader,createClient:()=>db,createLlmSourceCapture,createLlmPreparedRecovery,mobilerunPhone:()=>({}),
   EdgeRuntime:{waitUntil:p=>pending.push(p)},
   handleRelayWebhook:async(_req,callbacks)=>{
    if(mode==='task')await callbacks.accept({taskId:'fixture-task'});
    else await callbacks.acceptDevice({eventId:'fixture-event',readyHint:true});
    return new Response(null,{status:204});
   },
   createLlmScanRunner:()=>({tick:async()=>{actions.push('semantic');return null;},pending:async()=>false}),
   relayTick:async({scanRunner})=>{
    const scope={lease:'lease',snapshot:{phase:'owned',externalReadyOwner:false,enabled:true,queued:0},device:{state:'ready',busy:false}};
    checks.push(await scanRunner.tick(scope),await scanRunner.pending(scope.lease));
   }
  });
  const headers=mode==='worker'||mode==='denied'?{'x-relay-worker':mode==='denied'?'wrong':env.MOBILERUN_RELAY_WORKER_SECRET}:{};
  assert.equal((await handle(new Request('https://test.invalid/relay',{method:'POST',headers}))).status,mode==='denied'?401:204);
  await Promise.all(pending);
  assert.deepEqual(actions,mode==='worker'?['claim','semantic','pending']:mode==='denied'?[]:mode==='device-other'?['pending','semantic','pending']:['pending','pending'],mode);
  assert.deepEqual(checks,mode==='denied'?[]:mode==='device-other'?[null,false]:mode==='worker'?[null,true]:['llm_recovery_wait',true],mode);
 }
});

test('AC513-SPLIT: no implicit recognition on a later idle lease, stale callback or lost schedule permission',async()=>{
 const {relayTick}=await load();
 for(const authorized of [undefined,async()=>false,async()=>{throw Error('unavailable');}]){
  const calls=[];
  const queue={acquire:async()=>'lease',release:async()=>calls.push('release'),
   snapshot:async()=>({phase:'owned',enabled:true,externalReadyOwner:false,queued:0,active:null,idleGraceElapsed:true}),
   reserveStopIfEmpty:async()=>{calls.push('reserve');return true;}};
  const phone={status:async()=>({state:'ready',busy:false}),stop:async()=>calls.push('stop')};
  const scanRunner={managedOnly:true,tick:async()=>assert.fail('ordinary lane cannot read LINE'),pending:async()=>assert.fail('no pending probe')};
  const hourlyRunner={requested:true,scheduled:true,authorized,handoff:async()=>assert.fail('no implicit handoff')};
  assert.equal(await relayTick({queue,phone,scanRunner,hourlyRunner}),'reserve_stop');
  assert.deepEqual(calls,['reserve','stop','release']);
 }
});
