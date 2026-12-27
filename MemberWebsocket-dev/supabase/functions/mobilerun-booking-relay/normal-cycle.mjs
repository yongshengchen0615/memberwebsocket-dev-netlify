// #952: private planning only. Never pass a client request to this module.
// Inputs are a complete, server-owned projection under the existing relay
// lease. There is no such normal source in TEST today. No I/O or activation.
import {nextRelayAction} from './queue.mjs';

const wait=Object.freeze({action:'wait'});
const uncertain=Symbol('inconsistent room projection');
const minute=60_000;
const validTime=t=>Number.isSafeInteger(t)&&t>0;
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)&&
  v!=='00000000-0000-0000-0000-000000000000';
const scoped=r=>r&&uuid(r.tenantId)&&uuid(r.destinationId)&&uuid(r.routeEpoch);
const same=(r,s)=>r.tenantId===s.tenantId&&r.destinationId===s.destinationId&&r.routeEpoch===s.routeEpoch;
const scope=({tenantId,destinationId,routeEpoch})=>({tenantId,destinationId,routeEpoch});

// anchorAt is the server's last activation / interval boundary for this
// settings revision. A warm pass before the deadline must not postpone it.
// Never replay all missed ticks after downtime. Nothing here updates a clock.
export function nextCheckAt(anchorAt,intervalMinutes,after=anchorAt){
  if(!validTime(anchorAt)||!validTime(after)||after<anchorAt||!Number.isInteger(intervalMinutes)||
    intervalMinutes<1||intervalMinutes>1440)return null;
  const period=minute*intervalMinutes;
  const result=anchorAt+(1+Math.floor((after-anchorAt)/period))*period;
  return validTime(result)?result:null;
}

// A verified *current* room may affect ordering, never authorization.
// Preserve the existing 45 s freshness and four-minute FIFO protection.
function current(v,r,now){
  const c=v.currentRoom;
  return c?.verified===true&&c.deviceId===v.deviceId&&c.phoneCycle===v.phoneCycle&&
    c.authorityVersion===r.authority.version&&c.revision===r.revision&&
    same(c,r)&&validTime(c.observedAt)&&c.observedAt<=now&&now-c.observedAt<45000;
}
function mayPrecedeHead(v,room,now){
  const h=v.head;
  return v.fifoProtected===false&&room?.here===true&&v.currentRoom.forwardPending===false&&
    room.tenantId===v.leaseTenant&&
    scoped(h)&&h.destinationId!==room.destinationId&&uuid(h.jobId)&&
    ['created','cancelled'].includes(h.eventKind)&&validTime(h.createdAt)&&
    h.createdAt<=now&&now-h.createdAt<4*minute;
}

function authorized(r,deviceId,now){
  const a=r.authority;
  return r.enabled===true&&uuid(r.revision)&&a?.mode==='normal'&&a.revision===r.revision&&
    a.deviceId===deviceId&&same(a,r)&&uuid(a.version)&&validTime(a.expiresAt)&&a.expiresAt>now&&
    a.merchantActive===true&&a.dedicatedRoute===true&&a.routeCurrent===true&&a.contactAllowed===true&&
    a.nativeLink===true&&a.maskedCapture===true&&a.privateReview===true&&
    a.transactionReady===true&&a.deliveryReady===true;
}

// Only the authoritative global lookup can exclude collisions outside this
// batch. sourceMatches includes that lookup and a full original-send binding.
// A prefix, sent receipt, old trial or the display name is never sufficient.
function validVersion(value){
  // Canonical UTC text, never round the database version to milliseconds.
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(value))return false;
  const ms=value.slice(0,23)+'Z',t=Date.parse(ms);
  return Number.isFinite(t)&&new Date(t).toISOString()===ms;
}
function stillPending(j){
  return j.bookingStatus==='pending'&&validVersion(j.bookingVersion)&&j.cancelled===false&&
    j.cancellationPending===false&&j.confirmed===false&&j.notice==='absent'&&j.recipientCurrent===true;
}

// The protected owner must have verified the binding made at submission.
// A version identifies that immutable receipt, not a new permission. Never
// reconstruct a missing binding from current profile or booking data.
const originFields=['tenantId','destinationId','routeEpoch','jobId','bookingId','reference',
  'bookingVersion','version','kind','submittedAt','expiresAt'];
function bound(j,now){
  const o=j.origin;
  return o?.kind==='normal'&&Reflect.ownKeys(o).length===originFields.length&&
    originFields.every(k=>Object.hasOwn(Object.getOwnPropertyDescriptor(o,k)??{},'value'))&&
    uuid(o.version)&&same(o,j)&&o.jobId===j.jobId&&
    o.reference===j.reference&&o.bookingId===j.bookingId&&o.bookingVersion===j.bookingVersion&&
    validTime(o.submittedAt)&&o.submittedAt<=now&&validTime(o.expiresAt)&&
    o.expiresAt===j.originalValidUntil&&o.expiresAt>now;
}

// The real start transaction must attach these markers before the device
// call. An unresolved start is never eligible for another cold start.
export function bindPlannedWake(plan,phoneCycle){
  if(plan?.action!=='plan-wake'||!uuid(phoneCycle))return null;
  return Object.freeze(plan.jobs.map(j=>Object.freeze({
    ...scope(plan),deviceId:plan.deviceId,phoneCycle,revision:plan.revision,
    authorityVersion:plan.authorityVersion,authorityExpiresAt:plan.expiresAt,
    jobId:j.jobId,originVersion:j.originVersion,submittedAt:j.submittedAt,
    originalValidUntil:j.originalValidUntil,reference:j.reference,bookingId:j.bookingId,bookingVersion:j.bookingVersion,
  })));
}

function eligible(j,r,v,now){
  if(!same(j,r)||j.eventKind!=='created'||j.status!=='sent'||j.sourceMatches!==true||
     !bound(j,now)||!(j.lastCycle===null||(uuid(j.lastCycle)&&j.lastCycle!==v.phoneCycle)))return false;
  const w=j.pendingWake;
  return w===null||Boolean(w&&v.phase==='owned'&&w.phoneCycle===v.phoneCycle&&
    w.deviceId===v.deviceId&&same(w,r)&&w.revision===r.revision&&w.authorityVersion===r.authority.version&&
    w.authorityExpiresAt===r.authority.expiresAt&&w.submittedAt===j.origin.submittedAt&&
    w.originalValidUntil===j.originalValidUntil&&w.reference===j.reference&&
    w.bookingId===j.bookingId&&w.bookingVersion===j.bookingVersion&&
    w.jobId===j.jobId&&w.originVersion===j.origin.version);
}

// A created event (tenant, booking, full reference) fans out to a distinct
// immutable job per destination. Every room needs its own original. A
// booking-wide cancellation, claim or notice in ANY room fences them all.
function indexBookings(rooms,head){
  const merchants=new Map(),destinations=new Set(),jobs=new Set(),origins=new Set();
  const events=new Map(),codes=new Map(),blocked=new Set();
  for(const r of rooms){
    if(!scoped(r)||destinations.has(r.destinationId)||!Array.isArray(r.jobs))return null;
    const cfg=merchants.get(r.tenantId);
    if(cfg&&['routeEpoch','revision','enabled','intervalMinutes','anchorAt'].some(k=>cfg[k]!==r[k]))return null;
    merchants.set(r.tenantId,r);
    destinations.add(r.destinationId);
    const inRoom=new Set();
    for(const j of r.jobs){
      if(j.inFlight!==false||j.jobId===head?.jobId||!uuid(j.jobId)||jobs.has(j.jobId)||
        !uuid(j.bookingId)||!uuid(j.reference)||j.reference[14]!=='4'||!/[89ab]/.test(j.reference[19]))return null;
      jobs.add(j.jobId);
      if(j.origin){
        if(j.origin.bookingId!==j.bookingId||origins.has(j.origin.version))return null;
        origins.add(j.origin.version);
      }
      const key=r.tenantId+'/'+j.bookingId,code=j.reference.replaceAll('-','').slice(0,10);
      const prior=events.get(key);
      if(inRoom.has(key)||(codes.has(code)&&codes.get(code)!==key)||
        (prior&&(prior.reference!==j.reference||prior.bookingVersion!==j.bookingVersion)))return null;
      inRoom.add(key);
      events.set(key,j);
      codes.set(code,key);
      if(!stillPending(j))blocked.add(key);
    }
  }
  return blocked;
}

function selectRoom(v,warm,now){
  const blocked=indexBookings(v.rooms,v.head);
  if(!blocked)return uncertain;
  const candidates=[];
  for(const r of v.rooms){
    const dueAt=nextCheckAt(r.anchorAt,r.intervalMinutes);
    const next=nextCheckAt(r.anchorAt,r.intervalMinutes,now);
    if(!dueAt||!next||(!warm&&dueAt>now)||!authorized(r,v.deviceId,now))continue;
    candidates.push({room:r,dueAt,nextCheckAt:next,here:warm&&current(v,r,now)});
  }
  // Check ambiguity and booking-wide fences for the WHOLE snapshot first.
  // In priority order, materialize only the first eligible room's batch.
  candidates.sort((a,b)=>Number(b.here)-Number(a.here)||a.dueAt-b.dueAt||
    (a.room.tenantId===b.room.tenantId?0:a.room.tenantId<b.room.tenantId?-1:1));
  for(const {room:r,dueAt,nextCheckAt,here} of candidates){
    const batch=[];
    for(const j of r.jobs){
      if(blocked.has(r.tenantId+'/'+j.bookingId)||!eligible(j,r,v,now))continue;
      const {jobId,bookingId,reference,bookingVersion,originalValidUntil}=j;
      batch.push(Object.freeze({jobId,bookingId,reference,bookingVersion,originalValidUntil,
        originVersion:j.origin.version,submittedAt:j.origin.submittedAt,wakeCycle:j.pendingWake?.phoneCycle??null}));
      if(batch.length===20)break;
    }
    if(batch.length)return {...scope(r),revision:r.revision,authorityVersion:r.authority.version,
      expiresAt:r.authority.expiresAt,dueAt,nextCheckAt,here,jobs:Object.freeze(batch)};
  }
  return null;
}

function decide(v,now){
  if(!v||!validTime(now)||!uuid(v.deviceId)||!uuid(v.leaseTenant)||!uuid(v.leaseId)||
    !validTime(v.leaseUntil)||v.leaseUntil<=now)return wait;
  const {deviceId,leaseTenant,leaseId,leaseUntil,phoneCycle,device,phase,queued,active}=v;
  const lease={deviceId,leaseTenant,leaseId,leaseUntil,phoneCycle,managed:v.managed};
  const relay=()=>Object.freeze({action:'relay',leaseId,
    step:nextRelayAction({device,active,queued,ownsDevice:phase==='owned'})});
  // Forwarding remains under the existing arbiter. Even if reply evidence
  // is missing or malformed, never replace an active send or its receipt.
  if(active)return relay();
  if(active!==null||!Number.isSafeInteger(queued)||queued<0||device?.busy!==false)return wait;
  if(v.replyInFlight!==false)return queued&&v.replyInFlight===undefined?relay():wait;
  const warm=phase==='owned'&&device.state==='ready'&&uuid(phoneCycle)&&typeof v.managed==='boolean';
  const cold=phase==='off'&&device.state==='stopped'&&phoneCycle===null&&v.managed===false;
  if(!warm&&!cold)return wait;
  if(queued&&cold)return relay();
  if((queued===0&&v.head!==null)||(cold&&v.stopBlocked!==false))return wait;
  if(leaseUntil-now>45000)return queued?relay():wait;
  if(v.complete!==true||!Array.isArray(v.rooms))return queued?relay():wait;
  let target;
  try{target=selectRoom(v,warm,now);}catch{return queued?relay():wait;}
  if(target===uncertain)return queued?relay():wait;
  if(queued&&!mayPrecedeHead(v,target,now))return relay();
  if(target){
    // No cross-tenant use of the current lease. A handoff must go back
    // through the shared owner and repeat selection under the next lease.
    if(target.tenantId!==leaseTenant)return Object.freeze({action:'plan-handoff',...lease,...target});
    const action=cold?'plan-wake':target.here?'plan-read':'plan-room';
    return Object.freeze({action,...lease,...target});
  }
  if(!warm||v.stopBlocked!==false||v.head!==null)return wait;
  return Object.freeze({action:v.managed?'plan-stop':'plan-release',...lease});
}

// A proposal is disposable. take() is for a *second* read inside the same
// reservation transaction. Only the database may serialize competing workers,
// record the claim and authorize any physical effect. No implicit retries.
export function prepareNormalCycle(snapshot,now=Date.now()){
  const original=decide(snapshot,now);
  const decision=original.action==='plan-handoff'
    ?Object.freeze({action:'plan-handoff',leaseId:original.leaseId,...scope(original)})
    :original;
  let spent=false;
  function take(locked,at=Date.now()){
    if(spent||decision.action==='wait'||decision.action==='relay')return null;
    spent=true;
    if(!validTime(at)||at<now||locked===snapshot)return null;
    try{
      const fresh=decide(locked,at);
      return JSON.stringify(fresh)===JSON.stringify(original)?decision:null;
    }catch{return null;}
  }
  return Object.freeze({decision,take});
}
