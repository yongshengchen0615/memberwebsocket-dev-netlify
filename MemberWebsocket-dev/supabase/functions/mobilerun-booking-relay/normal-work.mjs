// #952, isolated composition only. No relay entry point imports this module.
// Inputs are private, normalized server projections, never HTTP or phone data.
// The planner is the normal-cycle module. It cannot supply a missing witness.
import {prepareNormalSubmission,prepareNormalQuote,normalProjection,planNormalWake} from './normal-origin.mjs';

const instant=t=>Number.isSafeInteger(t)&&t>0;
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(s)&&
  s!=='00000000-0000-0000-0000-000000000000';
const scope=['tenantId','destinationId','routeEpoch'];
const agrees=(a,b,keys)=>keys.every(k=>a?.[k]===b?.[k]);
const fields=(source,keys)=>Object.fromEntries(keys.map(k=>[k,source[k]]));
const capabilities=['merchantActive','dedicatedRoute','routeCurrent','contactAllowed','nativeLink',
  'maskedCapture','privateReview','transactionReady','deliveryReady'];
const jobFields=[...scope,'jobId','bookingId','reference','bookingVersion','bookingStatus','cancelled',
  'cancellationPending','confirmed','notice','recipientCurrent','eventKind','status','lastCycle'];
const markerFields=[...scope,'jobId','bookingId','bookingVersion','reference','deviceId','phoneCycle','authorityVersion',
  'authorityExpiresAt','originalValidUntil','submittedAt','originVersion','revision'];

// Preserve every microsecond. Only accept explicit UTC from the claim.
// The protected owner must separately check the actual database timestamps.
function claimVersion(value){
  const m=typeof value==='string'&&/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
  return m?m[1]+'.'+(m[2]??'').padEnd(6,'0')+'Z':null;
}
function covered(s){
  return s.grantCoversCreation===true&&instant(s.jobCreatedAt)&&s.grantFrom<=s.jobCreatedAt&&
    s.jobCreatedAt<=s.submittedAt;
}
const taskFields=[...scope,'jobId','bookingId','bookingVersion','deviceId','taskId',
  'reference','version','submittedAt','jobCreatedAt','leaseId','leaseUntil'];
function taskMatches(s,task,auth){
  // The opaque internal task reference must resolve to the very same
  // provider task and job. Never synthesize it from the response string.
  const verdict=auth.taskMatches(Object.freeze(fields(s,taskFields)),task);
  if(typeof verdict?.then==='function')Promise.resolve(verdict).catch(()=>{});
  return verdict===true;
}

// Only an optional candidate at first record_task. Never submits, rewrites
// a task, re-renders a message or treats a terminal task as a new dispatch.
export function prepareTaskOrigin(receipt,s,auth,at){
  try{
    const {entry,tenantId,deviceId,leaseId,task,body}=receipt;
    if(!covered(s)||!uuid(s.jobId)||s.tenantId!==tenantId||s.deviceId!==deviceId||
      s.leaseId!==leaseId||entry.dispatchLease!==leaseId||entry.id!==s.jobId||
      entry.blocked!==false||entry.allowContact!==true||entry.ordinaryFormat!==true||entry.frontdeskFormat!==true||
      entry.eventKind!=='created'||entry.booking?.eventKind!=='created'||entry.bookingId!==s.bookingId||
      entry.booking.replyReference!==s.reference||claimVersion(entry.bookingVersion)!==s.bookingVersion||
      typeof task!=='string'||!/^[A-Za-z0-9-]{1,100}$/.test(task)||typeof auth?.taskMatches!=='function')return null;
    // Normal-origin must clear its private buffer even if the mapping changes.
    const prepared=prepareNormalSubmission(s,body,{
      sent:(meta,bytes)=>taskMatches(s,task,auth)&&auth.sent(meta,bytes),
      seal:(meta,bytes)=>auth.seal(meta,bytes),valid:(meta,proof)=>auth.valid(meta,proof),
    },at);
    return prepared?taskProposal(prepared,task,fields(s,taskFields),auth):null;
  }catch{return null;}
}
function taskProposal(prepared,task,first,auth){
  let consumed=false;
  function dispose(){consumed=true;prepared.dispose();}
  function take(locked,at){
    if(consumed)return null;
    consumed=true;
    try{
      if(!instant(at)||at>=first.leaseUntil||at<first.submittedAt||!agrees(locked,first,taskFields)||
        !covered(locked)||!taskMatches(locked,task,auth))return null;
      return prepared.take(locked,at);
    }catch{return null;}finally{dispose();}
  }
  return Object.freeze({take,dispose});
}

function roomEnabled(v,r,at){
  const a=r.authority;
  return r.enabled===true&&r.tenantId===v.leaseTenant&&a?.mode==='normal'&&
    agrees(a,r,[...scope,'revision'])&&a.deviceId===v.deviceId&&instant(a.expiresAt)&&at<a.expiresAt&&
    capabilities.every(k=>a[k]===true);
}
function activeWake(v,r,j){
  const m=j.pendingWake;
  if(m===null)return true;
  return v.phase==='owned'&&uuid(v.phoneCycle)&&m?.phoneCycle===v.phoneCycle&&m.deviceId===v.deviceId&&
    agrees(m,r,[...scope,'revision'])&&agrees(m,j,['jobId','bookingId','bookingVersion','reference','submittedAt'])&&
    m.originVersion===j.version&&m.authorityVersion===r.authority?.version&&
    m.authorityExpiresAt===r.authority?.expiresAt&&m.originalValidUntil===j.binding?.expiresAt;
}
function projectRoom(engine,v,r,auth,at,cold){
  const dueAt=engine.nextCheckAt(r.anchorAt,r.intervalMinutes);
  const usable=roomEnabled(v,r,at)&&['valid','quoted','matches','currentQuote'].every(k=>typeof auth?.[k]==='function')&&
    instant(dueAt)&&r.anchorAt<=at&&
    (!cold||(at>=dueAt&&instant(v.checkBudgetMs)&&v.checkBudgetMs<r.authority.expiresAt-at));
  const jobs=r.jobs.map(j=>{
    let origin=null;
    if(usable&&covered(j)&&agrees(j,r,scope)&&agrees(j,v,['deviceId','leaseId','leaseUntil'])&&
      j.authorityVersion===r.authority.version&&j.settingsVersion===r.revision&&
      (j.lastCycle===null||(uuid(j.lastCycle)&&j.lastCycle!==v.phoneCycle))){
      origin=cold?planNormalWake({...j,dueAt,checkBudgetMs:v.checkBudgetMs},j.binding,auth,at)
        :normalProjection(j,j.binding,auth,at);
    }
    // Keep cancelled/confirmed rows even without valid evidence. The planner
    // needs all siblings to block duplicate decisions across destinations.
    return {...fields(j,jobFields),inFlight:false,pendingWake:j.pendingWake?fields(j.pendingWake,markerFields):null,
      origin,sourceMatches:origin!==null,originalValidUntil:origin?.expiresAt??null};
  });
  const authority=r.authority?fields(r.authority,[...scope,'mode','revision','version','deviceId','expiresAt',...capabilities]):null;
  return {...fields(r,[...scope,'revision','enabled','intervalMinutes','anchorAt']),authority,jobs};
}

export function normalWorkSnapshot(engine,v,auth,at){
  const safe={...fields(v,['leaseId','leaseTenant','leaseUntil','deviceId','phase','phoneCycle','managed',
    'queued','fifoProtected','replyInFlight']),complete:false,stopBlocked:true,rooms:[],
    device:v.device&&fields(v.device,['state','busy']),
    active:v.active&&{...fields(v.active,['state','expired','checkDue']),taskId:Boolean(v.active.taskId)},
    head:v.head&&fields(v.head,[...scope,'jobId','eventKind','createdAt']),
    currentRoom:v.currentRoom&&fields(v.currentRoom,[...scope,'revision','deviceId','phoneCycle','verified',
      'authorityVersion','observedAt','forwardPending'])};
  const cold=v.phase==='off'&&v.device?.state==='stopped'&&v.phoneCycle===null&&v.managed===false;
  const warm=v.phase==='owned'&&v.device?.state==='ready'&&uuid(v.phoneCycle)&&typeof v.managed==='boolean';
  if(v.active!==null||(!cold&&!warm)||v.device.busy!==false||!instant(at)||!instant(v.leaseUntil)||
    v.leaseUntil<=at||v.leaseUntil-at>45000||!uuid(v.leaseId)||!uuid(v.leaseTenant)||!uuid(v.deviceId)||
    v.replyInFlight!==false||v.complete!==true||!Array.isArray(v.rooms)||
    !Number.isSafeInteger(v.queued)||v.queued<0||(cold&&(v.queued||v.stopBlocked!==false)))return safe;
  try{
    // The global dispatcher owns tenant handoff. No proof is opened under a
    // foreign lease, and an incomplete snapshot can never suggest shutdown.
    for(const r of v.rooms){
      if(r.tenantId!==v.leaseTenant||!uuid(r.destinationId)||!uuid(r.routeEpoch)||!Array.isArray(r.jobs))return safe;
      // Validate the entire inventory before opening ANY proof. Nulling
      // one origin would still permit another read, a wake or an idle stop.
      for(const j of r.jobs){
        if(!agrees(j,r,scope)||j.attempt!=='none'||!activeWake(v,r,j))return safe;
      }
    }
    return {...safe,complete:true,stopBlocked:v.stopBlocked!==false,
      rooms:v.rooms.map(r=>projectRoom(engine,v,r,auth,at,cold))};
  }catch{return safe;}
}


function findSelected(v,decision,jobId){
  if(decision?.action!=='plan-read'||!uuid(jobId))return null;
  const selected=decision.jobs.find(j=>j.jobId===jobId);
  if(!selected)return null;
  for(const room of v.rooms){
    const j=room.jobs.find(row=>row.jobId===jobId);
    if(j&&selected.originVersion===j.version)return j;
  }
  return null;
}

// The database must supply two independent, locked projections. Never keep
// this object across requests. Expose no executable wake marker before take.
export function prepareSourceCycle(engine,v,auth,at){
  const first=normalWorkSnapshot(engine,v,auth,at);
  const proposal=engine.prepareNormalCycle(first,at);
  const action=proposal.decision.action;
  const lease=fields(v,['leaseId','leaseTenant','leaseUntil','deviceId','phoneCycle','phase']);
  const seen=new WeakSet();
  function reused(view,remember){
    if(!Array.isArray(view.rooms))return true;
    for(const r of view.rooms){
      if(!Array.isArray(r?.jobs))return true;
      for(const j of r.jobs){
        for(const obj of [r,j,j?.binding,j?.binding?.proof?.buffer]){
          if(!obj||typeof obj!=='object')continue;
          if(remember)seen.add(obj);
          else if(seen.has(obj))return true;
        }
      }
    }
    return false;
  }
  if(first.complete)reused(v,true);
  let spent=false;
  function recheck(locked,t){
    if(!locked||locked===v||!instant(t)||t<at||t>=lease.leaseUntil||
      !agrees(lease,locked,Object.keys(lease))||locked.rooms===v.rooms||reused(locked,false))return null;
    const fresh=normalWorkSnapshot(engine,locked,auth,t);
    if(!fresh.complete)return null;
    return proposal.take(fresh,t);
  }
  function take(locked,t,newCycle){
    if(spent||action==='wait'||action==='relay')return null;
    spent=true;
    const result=recheck(locked,t);
    if(!result)return null;
    if(result.action!=='plan-wake')return result;
    if(!uuid(newCycle))return null;
    const markers=engine.bindPlannedWake(result,newCycle);
    return markers?.length===result.jobs.length&&markers.length?Object.freeze({action,markers}):null;
  }
  function quote(input){
    if(spent||action!=='plan-read')return null;
    spent=true;
    const jobId=input?.jobId;
    const row=findSelected(v,proposal.decision,jobId);
    if(!row)return null;
    const q=prepareNormalQuote(row,row.binding,input.replyId,input.body,auth,at);
    if(!q)return null;
    let closed=false;
    function dispose(){closed=true;q.dispose();}
    function match(locked,t){
      if(closed)return null;
      closed=true;
      try{
        const fresh=findSelected(locked,recheck(locked,t),jobId);
        return fresh?q.take(fresh,fresh.binding,t):null;
      }finally{dispose();}
    }
    // Returns an origin projection only. No semantic verdict, booking
    // transition, proof of member delivery or permission to call a device.
    return Object.freeze({take:match,dispose});
  }
  return Object.freeze({action,take,quote});
}
