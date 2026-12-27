const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const dir='../supabase/functions/mobilerun-booking-relay/';
const load=()=>import(dir+'normal-work.mjs');
const time=1_800_000_000_000,minute=60000,due=time+120*minute;
const task='synthetic-provider-task';
const version='2026-12-27T08:45:19.000123Z';

async function claimed(){
  const {formatRelayBooking}=await import(dir+'queue.mjs');
  const scope={tenantId:id(),bookingId:id(),jobId:id(),reference:id(),bookingVersion:version};
  const row={...scope,deviceId:id(),destinationId:id(),roomId:id(),routeEpoch:id(),taskId:id(),
    authorityVersion:id(),recipientVersion:id(),settingsVersion:id(),nativeId:id(),senderId:id(),accountId:id(),
    version:id(),mode:'normal',eventKind:'created',bookingStatus:'pending',cancelled:false,cancellationPending:false,
    confirmed:false,notice:'absent',attempt:'none',pendingWake:null,enabled:true,tenantActive:true,
    contactAllowed:true,dedicated:true,sourceCurrent:true,authorityCurrent:true,uniqueReference:true,
    routeCurrent:true,recipientCurrent:true,status:'submitting',firstSubmission:true,leaseId:id(),leaseUntil:time+30000,
    grantFrom:time-5000,jobCreatedAt:time-4000,grantCoversCreation:true,submittedAt:time,
    confirmUntil:due+6*minute,retainUntil:due+7*minute,memberUntil:due+8*minute,
    grantUntil:due+9*minute,sourceUntil:due+10*minute,routeUntil:due+11*minute};
  const booking={reference:'TEST-12345678',eventKind:'created',replyReference:row.reference,bookingDate:'2026-12-30',
    startTime:'08:30',name:'合成測試',phone:'0900000000',partySize:1,
    participants:[{position:1,gender:'female',technicianName:'10',items:[{serviceTitle:'合成項目',quantity:1}]}]};
  const entry={booking,id:row.jobId,bookingId:row.bookingId,bookingVersion:version.replace('Z','+00:00'),
    eventKind:'created',dispatchLease:row.leaseId,destination:'合成櫃檯',reference:booking.reference,
    blocked:false,allowContact:true,ordinaryFormat:true,frontdeskFormat:true};
  const body=formatRelayBooking(booking,entry);
  const receipt={tenantId:row.tenantId,leaseId:row.leaseId,deviceId:row.deviceId,entry,task,body};
  // Only synthetic, synchronous witnesses. The production relay has none.
  const replyId=id(),calls=[];
  let bound;
  const exact=bytes=>new TextDecoder().decode(bytes)===body;
  const auth={
    taskMatches(s,provider){calls.push('task');return provider===task&&s.taskId===row.taskId&&s.jobId===row.jobId;},
    sent(s,bytes){calls.push('sent');return s.nativeId===row.nativeId&&exact(bytes);},
    seal(s,bytes){if(!exact(bytes))return null;bound=JSON.stringify(s);return new Uint8Array(32).fill(55);},
    valid(s,value){calls.push('valid');return bound===JSON.stringify(s)&&value.every(x=>x===55);},
    quoted(s,i,bytes){return i===replyId&&s.nativeId===row.nativeId&&exact(bytes);},
    matches(s,value,bytes){return this.valid(s,value)&&exact(bytes);},
    currentQuote(s,i){return s.nativeId===row.nativeId&&i===replyId;},
  };
  return {receipt,row,auth,replyId,calls};
}

async function ready(warm=false){
  const {prepareTaskOrigin}=await load(),f=await claimed();
  const {row,receipt,auth,calls}=f;
  const binding=prepareTaskOrigin(receipt,row,auth,time).take({...row},time+1);
  const {tenantId,deviceId,destinationId,routeEpoch,authorityVersion,settingsVersion:revision}=row;
  const leaseId=id(),leaseUntil=due+30000;
  const job={...row,status:'sent',firstSubmission:false,leaseId,leaseUntil,binding,lastCycle:null};
  const keys={tenantId,destinationId,routeEpoch};
  const authority={...keys,deviceId,revision,version:authorityVersion,expiresAt:due+9*minute,
    mode:'normal',merchantActive:true,dedicatedRoute:true,routeCurrent:true,contactAllowed:true,nativeLink:true,
    maskedCapture:true,privateReview:true,transactionReady:true,deliveryReady:true};
  const room={...keys,authority,revision,enabled:true,intervalMinutes:120,anchorAt:time,jobs:[job]};
  const phoneCycle=warm?id():null;
  const view={deviceId,leaseId,leaseTenant:tenantId,leaseUntil,phase:warm?'owned':'off',phoneCycle,managed:warm,
    active:null,head:null,queued:0,device:{state:warm?'ready':'stopped',busy:false},complete:true,
    replyInFlight:false,stopBlocked:false,checkBudgetMs:3*minute,rooms:[room],
    currentRoom:warm?{...keys,deviceId,revision,phoneCycle,authorityVersion,verified:true,forwardPending:false,observedAt:due-10}:null};
  calls.length=0;
  return {...f,view,room,job};
}
test('AC-952-WIRE-01 real relay claim and ordinary submit return a task, never a native witness',async()=>{
  const {relayTick}=await import(dir+'queue.mjs');
  const {mobilerunPhone}=await import(dir+'phone.mjs');
  const {receipt,row}=await claimed();
  const {entry,body}=receipt;
  const writes=[],posts=[];
  const real=mobilerunPhone({key:'synthetic',deviceId:row.deviceId,authorizeDestination:async e=>e===entry,
    fetchImpl:async (_url,options)=>{posts.push(JSON.parse(options.body));return Response.json({id:task});}});
  const phone={status:async()=>({state:'ready',busy:false}),submit:real.submit};
  const queue={acquire:async()=>row.leaseId,release:async()=>true,
    snapshot:async()=>({phase:'owned',active:null,queued:1}),claim:async()=>entry,
    recordTask:async(...args)=>{writes.push(args);return true;}};
  assert.equal(await relayTick({queue,phone}),'claim');
  assert.equal(posts.length,1);
  assert.ok(posts[0].task.includes(JSON.stringify(body)));
  assert.deepEqual(posts[0].outputSchema.required,['outcome','reference','chat']);
  assert.deepEqual(writes,[[row.leaseId,row.jobId,task]]);
  const {prepareTaskOrigin}=await load();
  assert.equal(prepareTaskOrigin(receipt,row,undefined,time),null);
  assert.equal(prepareTaskOrigin(receipt,{...row,nativeId:undefined},{taskMatches:()=>true},time),null);
});
test('AC-952-WIRE-02 authority must cover job creation and match the exact claim, task and full reference',async()=>{
  const {prepareTaskOrigin}=await load(),{receipt,row,auth}=await claimed();
  const {entry}=receipt;
  const prepare=(r=receipt,s=row,a=auth)=>prepareTaskOrigin(r,s,a,time);
  for(const patch of [{tenantId:id()},{deviceId:id()},{leaseId:id()},{task:'other-task'},{task:''},
    {task:row.taskId},{body:receipt.body+' '}]){
    assert.equal(prepare({...receipt,...patch}),null);
  }
  for(const patch of [{eventKind:'cancelled'},{dispatchLease:id()},{id:id()},{bookingId:id()},
    {bookingVersion:'2026-12-27T08:45:19.000124+00:00'},{bookingVersion:'2026-12-27T08:45:19.000Z'},
    {booking:{...entry.booking,replyReference:id()}},{allowContact:false},{ordinaryFormat:false},
    {frontdeskFormat:false},{blocked:true}]){
    assert.equal(prepare({...receipt,entry:{...entry,...patch}}),null);
  }
  for(const patch of [{grantFrom:time-3000},{grantCoversCreation:false},{jobCreatedAt:time+1},{jobCreatedAt:undefined}]){
    assert.equal(prepare(receipt,{...row,...patch}),null);
  }
  assert.equal(prepare(receipt,row,{...auth,taskMatches:undefined}),null);
  assert.equal(prepare(receipt,row,{...auth,taskMatches:async()=>true}),null);
  const p=prepare();
  assert.equal(p.take({...row,grantCoversCreation:false},time+1),null);
  assert.equal(p.take({...row},time+2),null);
  const valid=prepare();
  auth.taskMatches=()=>false;
  assert.equal(valid.take({...row},time+1),null);
});
test('AC-952-WIRE-03 exact mutable task reference cannot be confused with the full server event',async()=>{
  const {prepareTaskOrigin}=await load(),{receipt,row,auth}=await claimed();
  const r={...receipt,entry:{...receipt.entry,bookingVersion:'2026-12-27T08:45:19.01+00:00'}};
  const s={...row,bookingVersion:'2026-12-27T08:45:19.010000Z'};
  const p=prepareTaskOrigin(r,s,auth,time);
  assert.ok(p.take({...s},time+1));
  assert.equal(prepareTaskOrigin({...r,entry:{...r.entry,bookingVersion:'2026-12-27T08:45:19.01'}},s,auth,time),null);
});
// Observe only the sanitized adapter input. The full two-candidate check
// separately imports the actual normal-cycle planner from its isolated tree.
const clock={nextCheckAt:(anchor,minutes)=>anchor+minutes*minute};
const project=async(view,auth,at=due)=>(await load()).normalWorkSnapshot(clock,view,auth,at);
const firstJob=projection=>projection.rooms[0].jobs[0];
test('AC-952-WIRE-04 private source fields stay out of the work plan, trust flags cannot be supplied',async()=>{
  const {view,job,auth}=await ready();
  const valid=await project(view,auth);
  assert.equal(firstJob(valid).sourceMatches,true);
  assert.equal(firstJob(valid).origin.version,job.version);
  const json=JSON.stringify(valid);
  for(const v of [job.nativeId,job.roomId,job.recipientVersion,job.taskId,job.accountId,job.senderId,'proof','binding']){
    assert.ok(!json.includes(v));
  }
  job.sourceMatches=true;
  job.origin=firstJob(valid).origin;
  job.originalValidUntil=job.origin.expiresAt;
  job.binding.proof.fill(1);
  assert.equal(firstJob(await project(view,auth)).sourceMatches,false);
  assert.equal(firstJob(await project(view,null)).origin,null);
});
test('AC-952-WIRE-05 cold checks use the room schedule, approved budget and earliest authority deadline',async()=>{
  const {view,job,room,auth,calls}=await ready();
  job.dueAt=time;job.checkBudgetMs=1;
  assert.equal(firstJob(await project(view,auth,due-1)).origin,null);
  assert.equal(calls.length,0);
  assert.ok(firstJob(await project(view,auth)).origin);
  for(const checkBudgetMs of [0,undefined,6*minute,NaN]){
    assert.equal(firstJob(await project({...view,checkBudgetMs},auth)).origin,null);
  }
  room.authority.expiresAt=due+view.checkBudgetMs;
  assert.equal(firstJob(await project(view,auth)).origin,null);
  room.authority.expiresAt++;
  assert.ok(firstJob(await project(view,auth)).origin);
});
test('AC-952-WIRE-06 warm pass does not consume the deadline, and revoked capability is not queried',async()=>{
  const {view,room,auth,calls}=await ready(true);
  view.checkBudgetMs=null;
  assert.ok(firstJob(await project(view,auth,due-1)).origin);
  assert.equal(room.anchorAt,time);
  calls.length=0;
  for(const k of ['maskedCapture','merchantActive','dedicatedRoute','routeCurrent','contactAllowed',
    'nativeLink','privateReview','transactionReady','deliveryReady']){
    room.authority[k]=false;
    assert.equal(firstJob(await project(view,auth,due-1)).origin,null);
    room.authority[k]=true;
  }
  assert.deepEqual(calls,[]);
});

test('AC-952-WIRE-07 cross-store, stale lease and mismatched route never reach the proof reader',async()=>{
  const {view,room,job,auth,calls}=await ready(true);
  for(const patch of [{tenantId:id()},{leaseId:id()},{leaseUntil:view.leaseUntil+1},{authorityVersion:id()},
    {deviceId:id()},{settingsVersion:id()},{routeEpoch:id()},{destinationId:id()},{grantCoversCreation:false}]){
    const changed={...view,rooms:[{...room,jobs:[{...job,...patch}]}]};
    const projected=await project(changed,auth);
    if('tenantId' in patch||'destinationId' in patch||'routeEpoch' in patch){
      assert.equal(projected.complete,false);
      assert.equal(projected.stopBlocked,true);
      assert.deepEqual(projected.rooms,[]);
    }else assert.equal(firstJob(projected).origin,null);
  }
  const other=await project({...view,leaseTenant:id()},auth);
  assert.equal(other.stopBlocked,true);
  assert.deepEqual(other.rooms,[]);
  assert.deepEqual(calls,[]);
});
test('AC-952-WIRE-08 failed proof never hides a sibling booking fence',async()=>{
  const {view,room,job,auth}=await ready();
  const destinationId=id();
  view.rooms.push({...room,destinationId,authority:{...room.authority,destinationId},
    jobs:[{...job,destinationId,jobId:id(),binding:null,cancelled:true}]});
  const v=await project(view,auth);
  assert.equal(v.rooms.length,2);
  assert.equal(v.rooms[1].jobs[0].cancelled,true);
  assert.equal(v.rooms[1].jobs[0].origin,null);
  assert.equal(v.rooms[1].jobs[0].bookingId,job.bookingId);
});
test('AC-952-WIRE-09 pending wake and unknown work cannot cause duplicate startup or premature stop',async()=>{
  for(const warm of [true,false]){
    for(const patch of [{attempt:'in_flight'},{attempt:'unknown'},{attempt:undefined},
      {pendingWake:{phoneCycle:id()}},{pendingWake:undefined}]){
      const {view,job,auth,calls}=await ready(warm);
      Object.assign(job,patch);
      const projection=await project(view,auth);
      assert.equal(projection.stopBlocked,true);
      assert.equal(projection.complete,false);
      assert.deepEqual(calls,[]);
    }
  }
});
test('AC-952-WIRE-10 normal dispatch and active receipt bypass the binding service',async()=>{
  const {view,auth,calls}=await ready();
  for(const patch of [{active:{state:'running',taskId:task}},{queued:1,head:{eventKind:'cancelled'}},
    {replyInFlight:true},{complete:false},{device:{state:'stopped',busy:true}}]){
    const output=await project({...view,...patch},auth);
    assert.equal(output.queued,patch.queued??0);
    assert.deepEqual(output.rooms,[]);
  }
  assert.deepEqual(calls,[]);
});
test('AC-952-WIRE-11 consume a cold proposal once and only after a distinct source read',async()=>{
  const {prepareSourceCycle}=await load();
  const {view,job,auth}=await ready();
  const engine=planner();
  const fresh=()=>structuredClone(view);
  const start=()=>prepareSourceCycle(engine,view,auth,due);
  const proposed=start();
  assert.equal(proposed.action,'plan-wake');
  assert.equal(proposed.take(view,due+1,id()),null);
  assert.equal(proposed.take(fresh(),due+2,id()),null);
  assert.equal(start().take({...view},due+1,id()),null);
  assert.equal(start().take(fresh(),due+1,null),null);
  const changed=fresh();
  changed.rooms[0].jobs[0].binding.proof.fill(9);
  assert.equal(start().take(changed,due+1,id()),null);
  const valid=start(),cycle=id(),out=valid.take(fresh(),due+1,cycle);
  assert.equal(out.markers[0].phoneCycle,cycle);
  assert.equal(out.markers[0].jobId,job.jobId);
  assert.equal(valid.take(fresh(),due+2,id()),null);
});
test('AC-952-WIRE-12 a native read remains tied to the exact eligible room and rechecked claim',async()=>{
  const {prepareSourceCycle}=await load();
  const {view,job,receipt,replyId,auth}=await ready(true);
  const read=()=>prepareSourceCycle(planner(),view,auth,due);
  const quote={jobId:job.jobId,replyId,body:receipt.body};
  assert.equal(read().action,'plan-read');
  for(const bad of [{jobId:id()},{body:receipt.body+' '},{replyId:id()}]){
    assert.equal(read().quote({...quote,...bad}),null);
  }
  const valid=read().quote(quote);
  assert.equal(valid.take(structuredClone(view),due+1).jobId,job.jobId);
  assert.equal(valid.take(structuredClone(view),due+2),null);
  const stale=read().quote(quote),locked=structuredClone(view);
  locked.rooms[0].jobs[0].recipientVersion=id();
  assert.equal(stale.take(locked,due+1),null);
  const discard=read().quote(quote);
  discard.dispose();
  assert.equal(discard.take(structuredClone(view),due+1),null);
});
test('AC-952-WIRE-13 a source read cannot ignore changed room, lost lease or crossing the budget',async()=>{
  const {prepareSourceCycle}=await load();
  const {view,auth}=await ready(true);
  const read=()=>prepareSourceCycle(planner(),view,auth,due);
  for(const patch of [{leaseId:id()},{phoneCycle:id()},{leaseUntil:due},{complete:false},{replyInFlight:true}]){
    assert.equal(read().take({...structuredClone(view),...patch},due+1),null);
  }
  const f=await ready(),cold=prepareSourceCycle(planner(),f.view,f.auth,due);
  assert.equal(cold.take({...structuredClone(f.view),checkBudgetMs:6*minute},due+1,id()),null);
});

// Minimal consumer for isolated boundary tests. It deliberately performs no
// authorization. The adapter must preserve the full normal-cycle contract.
function planner(){
  return {...clock,prepareNormalCycle(v){
    const decision=input=>{
      const j=input.rooms[0]?.jobs[0];
      if(!input.complete||!j?.sourceMatches)return {action:'wait'};
      return {action:input.phase==='off'?'plan-wake':'plan-read',jobs:[{jobId:j.jobId,originVersion:j.origin.version}],
        phoneCycle:input.phoneCycle,leaseId:input.leaseId};
    };
    const initial=decision(v);
    return {decision:initial,take:locked=>JSON.stringify(initial)===JSON.stringify(decision(locked))?initial:null};
  },bindPlannedWake:(d,phoneCycle)=>phoneCycle?d.jobs.map(j=>({...j,phoneCycle})):null};
}

test('AC-952-WIRE-14 a status verifier without a native quote or content check cannot cause cold startup',async()=>{
  const {view,auth,calls}=await ready();
  for(const k of ['valid','quoted','matches','currentQuote']){
    assert.equal(firstJob(await project(view,{...auth,[k]:null})).origin,null);
  }
  assert.equal(calls.length,0);
});
test('AC-952-WIRE-15 copying the top level of the inventory cannot substitute for a locked job read',async()=>{
  const {prepareSourceCycle}=await load(),{view,room,job,auth}=await ready();
  const cold=()=>prepareSourceCycle(planner(),view,auth,due);
  for(const replacement of [room,{...room,jobs:[job]},{...room,jobs:[{...job}]},
    {...room,jobs:[{...job,binding:{...job.binding}}]}]){
    assert.equal(cold().take({...view,rooms:[replacement]},due+1,id()),null);
  }
});
test('AC-952-WIRE-16 a rotated lease, task or merchant is rejected before resolving the foreign mapping',async()=>{
  const {prepareTaskOrigin}=await load();
  for(const patch of [{tenantId:id()},{taskId:id()},{jobId:id()},{leaseId:id()},{leaseUntil:time+1}]){
    const {row,auth,receipt,calls}=await claimed();
    const prepared=prepareTaskOrigin(receipt,row,auth,time);
    calls.length=0;
    assert.equal(prepared.take({...row,...patch},time+1),null);
    assert.deepEqual(calls,[]);
  }
});

test('AC-952-WIRE-17 mixed tenant, destination or route invalidates the whole inventory before opening a valid sibling',async()=>{
  for(const warm of [false,true]){
    const {view,room,job,auth,calls}=await ready(warm);
    for(const key of ['tenantId','destinationId','routeEpoch']){
      const foreign={...job,jobId:id(),bookingId:id(),reference:id(),[key]:id(),binding:null};
      const mixed={...view,rooms:[{...room,jobs:[job,foreign]}]};
      const snapshot=await project(mixed,auth);
      assert.equal(snapshot.complete,false,key);
      assert.equal(snapshot.stopBlocked,true);
      assert.deepEqual(snapshot.rooms,[]);
      assert.deepEqual(calls,[]);
      const {prepareSourceCycle}=await load();
      assert.equal(prepareSourceCycle(planner(),mixed,auth,due).action,'wait');
    }
  }
});
test('AC-952-WIRE-18 a misplaced row with no readable work is never permission to stop',async()=>{
  const {view,room,job,auth,calls}=await ready(true);
  for(const key of ['tenantId','destinationId','routeEpoch']){
    for(const value of [id(),undefined]){
      const foreign={...job,[key]:value,cancelled:true,binding:null};
      const mixed={...view,rooms:[{...room,jobs:[foreign]}]};
      const snapshot=await project(mixed,auth);
      assert.equal(snapshot.stopBlocked,true,key);
      assert.equal(snapshot.complete,false);
      assert.deepEqual(snapshot.rooms,[]);
      assert.deepEqual(calls,[]);
    }
  }
});
test('AC-952-WIRE-19 reject a scope change on the second locked read without losing valid multi-room work',async()=>{
  const {prepareSourceCycle}=await load();
  for(const warm of [false,true]){
    const {view,room,job,auth}=await ready(warm);
    const destinationId=id();
    const sibling={...job,jobId:id(),bookingId:id(),reference:id(),destinationId,binding:null,cancelled:true};
    view.rooms.push({...room,destinationId,authority:{...room.authority,destinationId},jobs:[sibling]});
    assert.equal((await project(view,auth)).complete,true);
    for(const key of ['tenantId','destinationId','routeEpoch']){
      const proposal=prepareSourceCycle(planner(),view,auth,due);
      assert.equal(proposal.action,warm?'plan-read':'plan-wake');
      const changed=structuredClone(view);
      changed.rooms[1].jobs[0][key]=id();
      assert.equal(proposal.take(changed,due+1,id()),null,key);
    }
  }
});
