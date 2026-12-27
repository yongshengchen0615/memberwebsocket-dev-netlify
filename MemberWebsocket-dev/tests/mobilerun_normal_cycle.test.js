const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/normal-cycle.mjs');
const now=1_800_000_000_000,minute=60_000;
const identity=()=>({tenantId:id(),destinationId:id(),routeEpoch:id()});
function pending(scope,submittedAt=now-2*minute,expiresAt=now+5*minute){
  const job={...scope,jobId:id(),bookingId:id(),reference:id(),bookingVersion:'2026-12-27T06:00:00.000001Z',
    eventKind:'created',status:'sent',bookingStatus:'pending',cancelled:false,cancellationPending:false,
    confirmed:false,notice:'absent',sourceMatches:true,recipientCurrent:true,originalValidUntil:expiresAt,pendingWake:null,
    lastCycle:null,inFlight:false};
  const {tenantId,destinationId,routeEpoch,jobId,bookingId,reference,bookingVersion}=job;
  job.origin={tenantId,destinationId,routeEpoch,jobId,bookingId,reference,bookingVersion,
    version:id(),kind:'normal',submittedAt,expiresAt};
  return job;
}
function room(deviceId){
  const scope=identity(),revision=id();
  return {...scope,revision,enabled:true,intervalMinutes:60,anchorAt:now-60*minute,
    authority:{...scope,deviceId,revision,version:id(),mode:'normal',expiresAt:now+minute,
      merchantActive:true,dedicatedRoute:true,routeCurrent:true,contactAllowed:true,
      nativeLink:true,maskedCapture:true,privateReview:true,transactionReady:true,deliveryReady:true},
    jobs:[pending(scope)]};
}
function fixture(warm=false){
  const deviceId=id(),r=room(deviceId);
  return {deviceId,leaseId:id(),leaseUntil:now+45000,leaseTenant:r.tenantId,
    device:{state:warm?'ready':'stopped',busy:false},phase:warm?'owned':'off',
    phoneCycle:warm?id():null,managed:warm,queued:0,active:null,head:null,
    replyInFlight:false,stopBlocked:false,complete:true,rooms:[r],currentRoom:null};
}
function here(v,r=v.rooms[0]){
  const {tenantId,destinationId,routeEpoch}=r;
  v.currentRoom={tenantId,destinationId,routeEpoch,phoneCycle:v.phoneCycle,deviceId:v.deviceId,
    verified:true,observedAt:now,authorityVersion:r.authority.version,revision:r.revision,forwardPending:false};
}
function forward(v,r=v.rooms[0],eventKind='created'){
  v.queued=1;v.fifoProtected=false;
  const {tenantId,destinationId,routeEpoch}=r;
  v.head={tenantId,destinationId,routeEpoch,eventKind,jobId:id(),createdAt:now};
  v.stopBlocked=true;
}
const choose=async(v,at=now)=>(await load()).prepareNormalCycle(v,at).decision;

test('AC-952-PLAN-01: exact minute boundary, disabled last shop and no drift or catch-up burst',async()=>{
  const {nextCheckAt}=await load();
  for(const n of [1,30,60,120,1440]){
    const v=fixture(),r=v.rooms[0];
    r.intervalMinutes=n;r.anchorAt=now-n*minute;
    assert.equal(nextCheckAt(r.anchorAt,n),now);
    assert.equal(nextCheckAt(r.anchorAt,n,now+n*minute*3+1),now+4*n*minute);
    assert.equal((await choose(v,now-1)).action,'wait');
    const p=await choose(v);
    assert.equal(p.action,'plan-wake');
    assert.equal(p.dueAt,now);
    assert.equal(p.nextCheckAt,now+n*minute);
    r.enabled=false;
    assert.equal((await choose(v)).action,'wait');
    r.enabled=true;r.anchorAt=now;
    assert.equal((await choose(v)).action,'wait');
  }
  for(const n of [0,-1,NaN,1.1,'30',null,undefined,1441,Infinity])assert.equal(nextCheckAt(now,n),null);
  assert.equal(nextCheckAt(Number.MAX_SAFE_INTEGER,1),null);
});

test('AC-952-PLAN-02: no trusted source, trial permission, stale authorization or empty queue means no scheduled wake',async()=>{
  const changes=[
    r=>delete r.authority,r=>r.authority.mode='trial',r=>r.authority.expiresAt=now,
    r=>r.jobs=[],r=>r.enabled=1,r=>r.intervalMinutes='60',r=>r.anchorAt=null,
    ...['merchantActive','dedicatedRoute','routeCurrent','contactAllowed','nativeLink','maskedCapture',
      'privateReview','transactionReady','deliveryReady'].map(k=>r=>delete r.authority[k]),
    ...['tenantId','deviceId','destinationId','routeEpoch','revision'].map(k=>r=>r.authority[k]=id()),
  ];
  for(const change of changes){
    for(const warm of [false,true]){
      const v=fixture(warm);if(warm)here(v);
      change(v.rooms[0]);
      assert.equal((await choose(v)).action,warm?'plan-stop':'wait');
    }
  }
  const v=fixture();v.rooms=[];
  assert.equal((await choose(v)).action,'wait');
});

test('AC-952-PLAN-03: only still eligible sent originals, no cancellation, expired binding or existing notice',async()=>{
  for(const [key,value] of Object.entries({
    tenantId:id(),destinationId:id(),routeEpoch:id(),jobId:null,reference:'0123456789',bookingVersion:'',
    eventKind:'cancelled',status:'queued',bookingStatus:'confirmed',cancelled:true,cancellationPending:true,
    confirmed:true,notice:'uncertain',sourceMatches:false,recipientCurrent:false,originalValidUntil:now,
    lastCycle:undefined,inFlight:true,
  })){
    const v=fixture();v.rooms[0].jobs[0][key]=value;
    assert.equal((await choose(v)).action,'wait',key);
  }
  const v=fixture();
  v.rooms[0].jobs[0].notice='sent';
  assert.equal((await choose(v)).action,'wait');
});

test('AC-952-PLAN-04: original new and cancel forwarding and provider reconciliation keep their own lease',async()=>{
  const {nextRelayAction}=await import('../supabase/functions/mobilerun-booking-relay/queue.mjs');
  for(const kind of ['created','cancelled'])for(const warm of [true,false]){
    const v=fixture(warm);
    forward(v,v.rooms[0],kind);
    if(warm)here(v);
    for(const bad of [false,true]){
      if(bad)v.rooms=null;
      const p=await choose(v);
      assert.equal(p.action,'relay');
      assert.equal(p.step,nextRelayAction({...v,ownsDevice:warm}));
      assert.equal(p.leaseId,v.leaseId);
    }
  }
  for(const [active,step] of [[{state:'submitting',expired:true},'review'],[{state:'running',taskId:'a'},'inspect']]){
    const v=fixture(true);v.active=active;here(v);
    assert.equal((await choose(v)).step,step);
  }
});

test('AC-952-PLAN-05: opportunistic current room first without moving its future deadline, once per job per cycle',async()=>{
  const v=fixture(true),r=v.rooms[0];
  r.anchorAt=now-1;
  const other=room(v.deviceId);
  v.rooms.unshift(other);here(v,r);
  const p=await choose(v);
  assert.equal(p.action,'plan-read');
  assert.equal(p.tenantId,r.tenantId);
  assert.equal(p.nextCheckAt,now+60*minute-1);
  assert.equal(p.jobs.length,1);
  r.jobs[0].lastCycle=v.phoneCycle;
  assert.equal((await choose(v)).action,'plan-handoff');
  const late=pending({tenantId:r.tenantId,destinationId:r.destinationId,routeEpoch:r.routeEpoch});
  r.jobs.push(late);
  assert.deepEqual((await choose(v)).jobs.map(j=>j.jobId),[late.jobId]);
  late.lastCycle=v.phoneCycle;
  other.enabled=false;
  assert.equal((await choose(v)).action,'plan-stop');
});

test('AC-952-PLAN-06: no read without fresh room proof, and never preempt protected forwarding',async()=>{
  for(const change of [
    v=>v.currentRoom=null,v=>v.currentRoom.verified=false,v=>v.currentRoom.observedAt-=45000,
    v=>v.currentRoom.observedAt++,v=>v.currentRoom.phoneCycle=id(),v=>v.currentRoom.deviceId=id(),
    v=>v.currentRoom.routeEpoch=id(),v=>v.currentRoom.tenantId=id(),v=>v.currentRoom.destinationId=id(),
  ]){
    const v=fixture(true);here(v);change(v);
    assert.equal((await choose(v)).action,'plan-room');
    forward(v,identity());
    assert.equal((await choose(v)).action,'relay');
  }
  const v=fixture(true);here(v);forward(v,identity());
  assert.equal((await choose(v)).action,'plan-read');
  v.head.createdAt=now-4*minute;
  assert.equal((await choose(v)).action,'relay');
  forward(v,v.rooms[0],'cancelled');
  assert.equal((await choose(v)).action,'relay');
});

test('AC-952-PLAN-07: refuse ambiguous jobs, cross-tenant ten-character collision and duplicate room projections',async()=>{
  for(const mode of ['job','prefix','room','reference','booking']){
    const v=fixture(),a=v.rooms[0],b=room(v.deviceId);
    v.rooms.push(b);
    const left=a.jobs[0],right=b.jobs[0];
    if(mode==='room')v.rooms[1]=structuredClone(a);
    if(mode==='job')right.jobId=left.jobId;
    if(mode==='booking')right.bookingId=left.bookingId;
    if(mode==='reference')right.reference=left.reference;
    if(mode==='prefix')right.reference=left.reference.slice(0,11)+right.reference.slice(11);
    assert.equal((await choose(v)).action,'wait',mode);
  }
});

test('AC-952-PLAN-08: no external shutdown, no boot on unknown or incomplete state, no overlapping read',async()=>{
  for(const change of [
    v=>v.device.busy=true,v=>v.leaseUntil=now,v=>v.leaseId=null,v=>v.complete=false,v=>v.phase='stopping',
    v=>v.replyInFlight=true,v=>v.device.state='unknown',v=>v.device.busy=null,
  ]){
    for(const warm of [true,false]){
      const v=fixture(warm);change(v);
      assert.equal((await choose(v)).action,'wait');
    }
  }
  const v=fixture(true);v.rooms=[];
  v.stopBlocked=true;
  assert.equal((await choose(v)).action,'wait');
  v.stopBlocked=false;v.managed=false;
  assert.equal((await choose(v)).action,'plan-release');
  v.managed=true;
  assert.equal((await choose(v)).action,'plan-stop');
});

test('AC-952-PLAN-09: compare again under the same lease, consume once, do not retry uncertain or changed work',async()=>{
  const {prepareNormalCycle}=await load();
  for(const change of [
    v=>v.rooms[0].enabled=false,v=>v.rooms[0].authority.version=id(),v=>v.leaseId=id(),
    v=>v.phoneCycle=id(),v=>v.rooms[0].jobs[0].cancelled=true,v=>v.rooms[0].jobs[0].bookingVersion='changed',
    v=>v.rooms[0].jobs[0].notice='sending',v=>v.rooms[0].jobs[0].lastCycle=v.phoneCycle,
    v=>v.rooms[0].jobs[0].recipientCurrent=false,v=>v.rooms[0].authority.maskedCapture=false,
    v=>v.replyInFlight=true,v=>forward(v,v.rooms[0],'cancelled'),
  ]){
    const v=fixture(true);here(v);
    const proposed=prepareNormalCycle(v,now);
    assert.equal(proposed.decision.action,'plan-read');
    const fresh=structuredClone(v);change(fresh);
    assert.equal(proposed.take(fresh,now+1),null);
    assert.equal(proposed.take(v,now+2),null);
  }
  const v=fixture(),p=prepareNormalCycle(v,now);
  assert.ok(p.take(structuredClone(v),now+1));
  assert.equal(p.take(v,now+2),null);
  const expired=prepareNormalCycle(v,now);
  assert.equal(expired.take(v,v.leaseUntil),null);
});

test('AC-952-PLAN-10: a new arrival beats a stale shutdown, no new wake on a ready or unknown phone',async()=>{
  const {prepareNormalCycle}=await load();
  for(const kind of ['created','cancelled','reply']){
    const v=fixture(true);v.rooms=[];
    const stop=prepareNormalCycle(v,now);
    assert.equal(stop.decision.action,'plan-stop');
    assert.ok(prepareNormalCycle(v,now).take(structuredClone(v),now+1));
    const fresh=structuredClone(v);
    if(kind==='reply')fresh.rooms.push(room(v.deviceId));else forward(fresh,identity(),kind);
    assert.equal(stop.take(fresh,now+1),null);
  }
  const v=fixture();v.device.state='ready';
  assert.equal((await choose(v)).action,'wait');
});

test('AC-952-PLAN-11: contradictory queue, duplicate projection or unresolved in-flight state cannot imply empty',async()=>{
  for(const warm of [true,false])for(const change of [
    v=>v.rooms[0].jobs[0].inFlight=true,
    v=>v.rooms.push(structuredClone(v.rooms[0])),
    v=>v.head={...identity(),jobId:id(),eventKind:'created',createdAt:now},
    v=>v.replyInFlight=null,
  ]){
    const v=fixture(warm);change(v);
    assert.equal((await choose(v)).action,'wait');
  }
  const v=fixture();
  v.stopBlocked=true;
  assert.equal((await choose(v)).action,'wait');
  v.stopBlocked=false;v.rooms[0].jobs[0].bookingVersion=' ';
  assert.equal((await choose(v)).action,'wait');
});

test('AC-952-PLAN-12: a global FIFO block, inconsistent head or absent fairness check cannot delay forwarding',async()=>{
  for(const change of [
    v=>v.fifoProtected=true,v=>delete v.fifoProtected,v=>v.head.jobId=v.rooms[0].jobs[0].jobId,
    v=>v.head=null,v=>v.head.createdAt++,v=>v.head.eventKind='unknown',
    v=>v.rooms[0].jobs[0].inFlight=true,
  ]){
    const v=fixture(true);here(v);forward(v,identity());change(v);
    assert.equal((await choose(v)).action,'relay');
  }
});

test('AC-952-PLAN-13: ownership and authority rotation invalidate a proposal including a handoff',async()=>{
  const {prepareNormalCycle}=await load();
  for(const handoff of [false,true]){
    for(const change of [v=>v.managed=false,v=>v.rooms[0].authority.version=id(),
      v=>v.rooms[0].jobs[0].jobId=id(),v=>v.rooms[0].jobs[0].reference=id()]){
      const v=fixture(true);here(v);
      if(handoff)v.leaseTenant=id();
      const p=prepareNormalCycle(v,now);
      assert.equal(p.decision.action,handoff?'plan-handoff':'plan-read');
      if(handoff)assert.equal(Object.hasOwn(p.decision,'jobs'),false);
      const fresh=structuredClone(v);change(fresh);
      assert.equal(p.take(fresh,now+1),null);
    }
  }
});

test('AC-952-PLAN-14: one tenant disabled cannot wake or suppress another, including revocation of the last one',async()=>{
  const {prepareNormalCycle}=await load();
  const v=fixture(),other=room(v.deviceId);
  v.rooms.unshift(other);other.enabled=false;
  const p=prepareNormalCycle(v,now);
  assert.equal(p.decision.tenantId,v.leaseTenant);
  const fresh=structuredClone(v);fresh.rooms[1].enabled=false;
  assert.equal(p.take(fresh,now+1),null);
  assert.equal((await choose(fresh)).action,'wait');
  forward(fresh,other,'cancelled');
  assert.equal((await choose(fresh)).step,'resume');
});

test('AC-952-PLAN-15: recheck cannot repeat, revive an expired original or expose unprojected private fields',async()=>{
  const {prepareNormalCycle}=await load();
  const v=fixture(true);here(v);
  const j=v.rooms[0].jobs[0];
  j.privateNote='synthetic-private';
  j.origin.expiresAt=j.originalValidUntil=now+5;
  const p=prepareNormalCycle(v,now);
  assert.ok(Object.isFrozen(p.decision)&&Object.isFrozen(p.decision.jobs)&&Object.isFrozen(p.decision.jobs[0]));
  assert.doesNotMatch(JSON.stringify(p.decision),/synthetic-private/);
  assert.equal(p.take(structuredClone(v),now+5),null);
  const ok=prepareNormalCycle(v,now),fresh=structuredClone(v);
  assert.ok(ok.take(fresh,now+1));
  assert.equal(ok.take(structuredClone(v),now+2),null);
  assert.equal(prepareNormalCycle(v,now).take(v,now+1),null);
  assert.equal(prepareNormalCycle(v,now).take(fresh,now-1),null);
});

test('AC-952-PLAN-16: distinct server views serialize across a reservation and shut down after the single pass',async()=>{
  const {prepareNormalCycle}=await load();
  const v=fixture(true);here(v);
  const a=prepareNormalCycle(v,now),b=prepareNormalCycle(structuredClone(v),now);
  const locked=structuredClone(v);
  const winner=a.take(locked,now+1);
  assert.equal(winner.action,'plan-read');
  // Only the real reservation transaction can do this in the product.
  locked.replyInFlight=true;
  assert.equal(b.take(structuredClone(locked),now+2),null);
  assert.equal((await choose(locked,now+2)).action,'wait');
  locked.replyInFlight=false;
  locked.rooms[0].jobs[0].lastCycle=locked.phoneCycle;
  assert.equal((await choose(locked,now+3)).action,'plan-stop');
  const after=structuredClone(locked);
  after.rooms[0].jobs[0].notice='unknown';
  after.phoneCycle=id();here(after);
  assert.equal((await choose(after,now+4)).action,'plan-stop');
});

test('AC-952-PLAN-17: verify fresh room against the live authority and prefer any in-room transfer before a reply',async()=>{
  for(const change of [
    v=>v.currentRoom.authorityVersion=id(),v=>v.currentRoom.revision=id(),
    v=>v.currentRoom.forwardPending=true,v=>delete v.currentRoom.forwardPending,
  ]){
    const v=fixture(true);here(v);forward(v,identity());
    change(v);
    assert.equal((await choose(v)).action,'relay');
  }
});

test('AC-952-PLAN-18: disabled recognition has no veto over normal queue, even without a recognition projection',async()=>{
  for(const warm of [true,false]){
    const v=fixture(warm);forward(v);
    for(const k of ['rooms','replyInFlight','complete','currentRoom'])delete v[k];
    assert.equal((await choose(v)).action,'relay');
    v.replyInFlight=true;
    assert.equal((await choose(v)).action,'wait');
  }
  const {prepareNormalCycle}=await load();
  for(const bad of [null,undefined,false,{},[]])assert.equal(prepareNormalCycle(bad,now).decision.action,'wait');
});

test('AC-952-PLAN-19: reject unbounded or already expired lease and stale version input',async()=>{
  for(const change of [
    v=>v.leaseUntil=now+45001,v=>v.rooms[0].jobs[0].bookingVersion='invalid',
    v=>v.rooms[0].jobs[0].bookingVersion='2026-10-18T06:00:00',
  ]){
    const v=fixture();change(v);
    assert.equal((await choose(v)).action,'wait');
  }
});

test('AC-952-PLAN-20: no schedule for empty room, bounded batch with original order and next due time unchanged on warm read',async()=>{
  const v=fixture(true),r=v.rooms[0];here(v);
  const {tenantId,destinationId,routeEpoch}=r;
  r.jobs=Array.from({length:23},()=>pending({tenantId,destinationId,routeEpoch}));
  const p=await choose(v);
  assert.deepEqual(p.jobs.map(x=>x.jobId),r.jobs.slice(0,20).map(x=>x.jobId));
  r.jobs.slice(0,20).forEach(j=>j.lastCycle=v.phoneCycle);
  const q=await choose(v);
  assert.deepEqual(q.jobs.map(x=>x.jobId),r.jobs.slice(20).map(x=>x.jobId));
  r.jobs.forEach(j=>j.lastCycle=v.phoneCycle);
  assert.equal((await choose(v)).action,'plan-stop');
});

function anotherRoom(r){
  const b=structuredClone(r);
  b.authority.destinationId=b.destinationId=id();
  b.authority.version=id();
  for(const j of b.jobs){
    j.destinationId=j.origin.destinationId=b.destinationId;
    j.jobId=j.origin.jobId=id();
    j.origin.version=id();
  }
  return b;
}

test('AC-952-ORIGIN-01: same created event in two authorized rooms, no reply in one does not consume the other',async()=>{
  const v=fixture(true),a=v.rooms[0],b=anotherRoom(a);
  v.rooms.push(b);here(v,b);
  const first=await choose(v);
  assert.equal(first.action,'plan-read');
  assert.equal(first.destinationId,b.destinationId);
  assert.equal(first.jobs[0].jobId,b.jobs[0].jobId);
  b.jobs[0].lastCycle=v.phoneCycle;
  assert.equal((await choose(v)).action,'plan-room');
  here(v,a);
  const second=await choose(v);
  assert.equal(second.action,'plan-read');
  assert.equal(second.jobs[0].reference,first.jobs[0].reference);
  assert.notEqual(second.jobs[0].jobId,first.jobs[0].jobId);
  assert.notEqual(second.jobs[0].originVersion,first.jobs[0].originVersion);
  a.jobs[0].lastCycle=v.phoneCycle;
  assert.equal((await choose(v)).action,'plan-stop');
});

test('AC-952-ORIGIN-02: terminal or uncertain status in either room fences the booking, not other bookings',async()=>{
  const {prepareNormalCycle}=await load();
  for(const change of [j=>j.confirmed=true,j=>j.cancelled=true,j=>j.cancellationPending=true,
    j=>j.notice='sent',j=>j.notice='sending',j=>j.notice='unknown',j=>j.recipientCurrent=false]){
    const v=fixture(true),a=v.rooms[0],b=anotherRoom(a);
    v.rooms.push(b);here(v,a);
    const p=prepareNormalCycle(v,now);
    assert.equal(p.decision.action,'plan-read');
    change(b.jobs[0]);
    assert.equal(p.take(structuredClone(v),now+1),null);
    assert.equal((await choose(v)).action,'plan-stop');
    const c=pending({tenantId:a.tenantId,destinationId:a.destinationId,routeEpoch:a.routeEpoch});
    a.jobs.push(c);
    assert.deepEqual((await choose(v)).jobs.map(j=>j.jobId),[c.jobId]);
  }
});

test('AC-952-ORIGIN-03: reject contradictory duplicate or cross-room binding, never infer a unique original from a prefix',async()=>{
  for(const change of [
    (a,b)=>b.jobs[0].reference=id(),(a,b)=>b.jobs[0].bookingVersion='2026-12-27T06:00:00.000002Z',
    (a,b)=>b.jobs[0].jobId=a.jobs[0].jobId,(a,b)=>b.jobs[0].origin.version=a.jobs[0].origin.version,
    (a,b)=>b.revision=b.authority.revision=id(),(a,b)=>b.intervalMinutes++,
    (a,b)=>b.routeEpoch=b.authority.routeEpoch=id(),
  ]){
    const v=fixture(),a=v.rooms[0],b=anotherRoom(a);
    v.rooms.push(b);change(a,b);
    assert.equal((await choose(v)).action,'wait');
  }
  const v=fixture(true),a=v.rooms[0],b=anotherRoom(a);
  v.rooms.push(b);here(v,b);
  b.jobs[0].origin=structuredClone(a.jobs[0].origin);
  assert.notEqual((await choose(v)).action,'plan-read');
});

test('AC-952-ORIGIN-04: missing, borrowed, future, stale, trial or mismatched binding cannot wake',async()=>{
  for(const change of [
    j=>delete j.origin,j=>j.origin.kind='trial',j=>j.origin.submittedAt=now+1,j=>j.origin.expiresAt=now,
    j=>j.origin.bookingVersion='changed',j=>delete j.pendingWake,
    ...['tenantId','jobId','destinationId','routeEpoch','reference','bookingId'].map(k=>j=>j.origin[k]=id()),
  ]){
    const v=fixture();change(v.rooms[0].jobs[0]);
    assert.equal((await choose(v)).action,'wait');
  }
});

test('AC-952-ORIGIN-05: normal send, first shutdown, full 60/120 minutes, one cold start and fresh room proof',async()=>{
  const {prepareNormalCycle,bindPlannedWake}=await load();
  for(const n of [60,120])for(const outcome of ['ok','expired','revoke','cancel','rotation','notice','lost','changed-cycle']){
    const v=fixture(true),r=v.rooms[0],duration=n*minute,submitted=now-duration+1000;
    r.intervalMinutes=n;r.anchorAt=now-duration;
    const j=pending({tenantId:r.tenantId,destinationId:r.destinationId,routeEpoch:r.routeEpoch},
      submitted,submitted+duration+4000);
    r.jobs=[j];j.lastCycle=v.phoneCycle;
    v.leaseUntil=submitted+45000;
    assert.equal((await choose(v,submitted+1)).action,'plan-stop');
    v.phase='off';v.managed=false;v.phoneCycle=null;v.device.state='stopped';v.leaseUntil=now+40000;
    assert.equal((await choose(v,now-1)).action,'wait');
    const start=prepareNormalCycle(v,now),accepted=start.take(structuredClone(v),now+1);
    assert.equal(accepted.action,'plan-wake');
    const cycle=id();
    [j.pendingWake]=bindPlannedWake(accepted,cycle);
    assert.equal((await choose(v,now+2)).action,'wait');
    v.phase='owned';v.managed=true;v.phoneCycle=cycle;v.device.state='ready';
    if(outcome==='revoke')r.authority.contactAllowed=false;
    if(outcome==='cancel')j.cancelled=true;
    if(outcome==='rotation')r.authority.version=id();
    if(outcome==='notice')j.notice='sent';
    if(outcome==='lost')j.origin=null;
    if(outcome==='changed-cycle')v.phoneCycle=id();
    here(v);
    const readyAt=now+(outcome==='expired'?5000:4000);
    const result=await choose(v,readyAt);
    assert.equal(result.action,outcome==='ok'?'plan-read':'plan-stop',outcome);
    if(outcome==='ok'){
      const inRoom=prepareNormalCycle(v,readyAt);
      assert.equal(inRoom.take(structuredClone(v),now+5000),null,'expires before read');
    }
    // An unresolved wake cannot cause another boot, even if the old snapshot
    // becomes superficially eligible again or the next interval is reached.
    v.phase='off';v.managed=false;v.phoneCycle=null;v.device.state='stopped';
    assert.equal((await choose(v,readyAt+1)).action,'wait');
    assert.equal(j.notice,outcome==='notice'?'sent':'absent');
    assert.equal(j.confirmed,false);
  }
});

test('AC-952-ORIGIN-06: never extend a spent start by changing its original or authority lifetime',async()=>{
  const {prepareNormalCycle,bindPlannedWake}=await load();
  for(const field of ['original','authority','submittedAt','originVersion','deviceId','reference']){
    const v=fixture(),r=v.rooms[0],j=r.jobs[0];
    const p=prepareNormalCycle(v,now).take(structuredClone(v),now+1);
    v.phoneCycle=id();v.phase='owned';v.managed=true;v.device.state='ready';
    [j.pendingWake]=bindPlannedWake(p,v.phoneCycle);
    if(field==='authority')r.authority.expiresAt+=minute;
    if(field==='original')j.origin.expiresAt=j.originalValidUntil+=minute;
    if(field==='submittedAt')j.origin.submittedAt++;
    if(field==='originVersion')j.origin.version=id();
    if(field==='deviceId')v.deviceId=r.authority.deviceId=id();
    if(field==='reference')j.origin.reference=j.reference=id();
    here(v);
    assert.equal((await choose(v,now+2)).action,'plan-stop',field);
  }
});

test('AC-952-ORIGIN-07: blocked cold attempt never restarts next interval while another legitimate arrival proceeds',async()=>{
  const {prepareNormalCycle,bindPlannedWake}=await load();
  const v=fixture(),r=v.rooms[0],j=r.jobs[0];
  r.authority.expiresAt=j.originalValidUntil=j.origin.expiresAt=now+150*minute;
  const decision=prepareNormalCycle(v,now).take(structuredClone(v),now+1);
  [j.pendingWake]=bindPlannedWake(decision,id());
  r.anchorAt=now;v.leaseId=id();v.leaseUntil=now+60*minute+45000;
  assert.equal((await choose(v,now+60*minute)).action,'wait');
  forward(v,r,'cancelled');
  assert.equal((await choose(v,now+60*minute)).step,'resume');
});

test('AC-952-ORIGIN-08: local booking UUID alone cannot join independent merchants or leak between their jobs',async()=>{
  const v=fixture(true),a=v.rooms[0],b=room(v.deviceId);
  b.jobs[0].origin.bookingId=b.jobs[0].bookingId=a.jobs[0].bookingId;
  b.jobs[0].confirmed=true;
  v.rooms.push(b);here(v,a);
  const p=await choose(v);
  assert.equal(p.action,'plan-read');
  assert.equal(p.tenantId,a.tenantId);
  assert.equal(p.jobs[0].reference,a.jobs[0].reference);
});

test('AC-952-ORIGIN-09: no message text, weak fallback or raw chat data accepted in the normal binding',async()=>{
  for(const key of ['body','message','chat','userId','image','url','displayCode','trialPermit']){
    const v=fixture();
    v.rooms[0].jobs[0].origin[key]='synthetic';
    assert.equal((await choose(v)).action,'wait');
  }
});
