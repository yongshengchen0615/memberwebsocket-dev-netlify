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
  snapshot:async()=>({queued:list.length,active,phase,idleGraceElapsed:grace}),
  reserveResume:async()=>{assert.equal(phase,'off');phase='starting';return true;},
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
 for(let i=0;i<6;i++)await relayTick({queue,phone});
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
 assert.equal(await relayTick({queue,phone}),'reconciled');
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

test('completed cancellation format starts with the required banner and shares the booking reference',async()=>{
 const {formatRelayBooking}=await load();
 const text=formatRelayBooking({...seed,eventKind:'cancelled',bookingReference:'TEST-AABBCCDD11223344'});
 assert.match(text,/^------取消預約-----\n/);
 assert.match(text,/原預約編號：TEST-AABBCCDD11223344/);
 assert.match(text,/第二位預約/);
});

test('authorized acceptance uses ordinary copy, retains internal reference and verifies a fresh outgoing bubble',async()=>{
 const {formatRelayBooking}=await load();
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const booking={...seed,eventKind:'cancelled',bookingReference:'TEST-AABBCCDD11223344',adminNote:'不應轉傳'};
 const message=formatRelayBooking(booking,{allowContact:true,ordinaryFormat:true});
 assert.match(message,/^------取消預約-----\n日期：/);
 assert.match(message,/預約人：合成王小姐\n電話：0900000000/);
 assert.doesNotMatch(message,/測試|TEST-|不應轉傳/);
 assert.throws(()=>formatRelayBooking(booking,{ordinaryFormat:true}),/RELAY_ACCEPTANCE_CONTACT_REQUIRED/);
 let task='';
 const phone=mobilerunPhone({key:'mock',deviceId:'10000000-0000-4000-8000-000000000098',fetchImpl:async (_url,opts)=>{
  task=JSON.parse(opts.body).task;
  return new Response('{"id":"task-acceptance"}');
 }});
 const entry={reference:seed.reference,destination:'櫃檯通知(測試)'};
 await assert.rejects(phone.submit(entry,message),/RELAY_DESTINATION/);
 assert.equal(await phone.submit({...entry,ordinaryFormat:true},message),'task-acceptance');
 assert.match(task,/new outgoing bubble/i);
 assert.match(task,/never send.*twice/i);
 assert.match(task,/TEST-11223344/);
 assert.ok(task.includes(JSON.stringify(message)));
});
