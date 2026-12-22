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
