// Internal only. Entries are the server's pre-authorized delivery locators.
// A checkpoint never substitutes for authorization, evidence, or the
// transaction that confirms a booking. No HTTP endpoint or automatic wake.
import {collectNativePair,currentDelivery,validCollectionScope} from './native-pair.mjs';

const sameRoom=(a,b)=>['deviceId','tenantId','roomId','chat','routeEpoch','destinationId','authorizationVersion']
  .every(k=>a[k]===b[k]);
const sameBooking=(a,b)=>a.tenantId===b.tenantId&&a.bookingId===b.bookingId;
function coherent(scopes,device){
  return scopes.every((s,i)=>validCollectionScope(s,device.id)&&scopes.slice(0,i).every(p=>{
    if(p.operationId===s.operationId)return false;
    if(p.roomId===s.roomId&&s.nativeReplyId&&p.nativeReplyId===s.nativeReplyId)return false;
    if(sameBooking(s,p)&&s.roomId===p.roomId){
      return !!s.nativeReplyId&&!!p.nativeReplyId&&sameRoom(s,p)&&
        ['nativeMessageId','jobId','providerTaskId','replyReference','displayCode','messageSha256',
          'bookingVersion','bookingDate','startTime'].every(k=>s[k]===p[k]);
    }
    if(p.jobId===s.jobId||p.providerTaskId===s.providerTaskId)return false;
    if(sameBooking(s,p))return s.replyReference===p.replyReference&&s.bookingVersion===p.bookingVersion;
    // Full references and displayed prefixes share a namespace, including
    // bookings belonging to other tenants. Never deduplicate reply wording.
    return s.replyReference.replaceAll('-','').slice(0,10)!==p.replyReference.replaceAll('-','').slice(0,10);
  }));
}

// The existing tenant worker acquires a 45-second lease. Register ownership
// immediately, independently of the later room/snapshot checks. The queue's
// release compares the exact tenant/lease; this path never stops a device.
export function roomLeaseServices(tenantId,queue){
  return {
    async acquireRoom(s,{owned,signal}){
      if(s.tenantId!==tenantId||signal.aborted)return null;
      const id=await queue.acquire();
      if(typeof id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))return null;
      if(!owned(id)||signal.aborted)return null;
      const snapshot=await queue.snapshot(id);
      if(signal.aborted||snapshot?.enabled!==true||snapshot.phase!=='owned'||snapshot.active||snapshot.queued!==0)return null;
      return {leaseId:id,tenantId};
    },
    releaseRoom:s=>s.tenantId===tenantId?queue.release(s.leaseId):false,
  };
}

// Bound every service call, including those whose transport does not consume
// AbortSignal. Late completions cannot advance a cursor or trigger a second
// action. Unknown acquisitions expire under the existing DB lease policy.
function bounded(signal,fn){
  if(signal.aborted)return Promise.reject(signal.reason);
  return new Promise((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    const remove=()=>signal.removeEventListener('abort',abort);
    try{
      Promise.resolve(fn()).then(value=>{remove();resolve(value)},error=>{remove();reject(error)});
    }catch(error){remove();reject(error);}
  });
}
const timed=(owner,keys,signal)=>Object.fromEntries(keys.map(k=>[k,(...args)=>
  bounded(signal,()=>owner[k](...args,{signal}))]));
const matchesLease=(entry,lease)=>['tenantId','roomId','routeEpoch','deviceId','authorizationVersion','destinationId','chat']
  .every(field=>!Object.hasOwn(lease,field)||entry[field]===lease[field]);

// One clock, one physical device, at most one authorized room lease at a time.
// Every result is indexed to the caller's array. Replaying an entire page is
// safe even if a worker dies before returning its cursor. An unacknowledged
// claim is deliberately left for review. No retry or automatic confirmation.
export async function runReplyWork(inputs,services,device){
  const empty={items:[],nextIndex:0,reason:'invalid'};
  if(!Array.isArray(inputs)||!inputs.length||inputs.length>10||
    !['acquireRoom','releaseRoom','authorizeNavigation','authorize','claim','stagePrivate'].every(k=>typeof services?.[k]==='function')||
    !['lookup','claim','finish'].every(k=>typeof services.progress?.[k]==='function'))return empty;
  const scopes=Array.from(inputs,s=>Object.freeze({...s,leaseId:'unbound'}));
  if(!coherent(scopes,device)||scopes.some(s=>s.nativeReplyId)&&typeof services.verifyNativeAnchor!=='function')return empty;
  const items=scopes.map(()=>({status:'deferred',elapsedMs:0}));
  const start=device.now();
  const limit=services.budgetMs??120000;
  if(!Number.isSafeInteger(limit)||limit<10||limit>120000||!Number.isFinite(start))return empty;
  const workLimit=limit-Math.min(1000,Math.floor(limit/10));
  const deadline=AbortSignal.timeout(workLimit),cleanup=AbortSignal.timeout(limit);
  const shared={start,nativeIds:new Set(),frames:new Set(),sources:new Set()};
  let previous=start,nextIndex=0,reason='complete';
  const remaining=()=>{
    const time=device.now();
    if(deadline.aborted||!Number.isFinite(time)||time<previous||time-start>=workLimit)return false;
    previous=time;
    return true;
  };
  while(nextIndex<scopes.length){
    if(!remaining()){reason='budget';break;}
    const entry=scopes[nextIndex];
    const signal=AbortSignal.any([deadline,AbortSignal.timeout(44000)]);
    const active=()=>!signal.aborted&&remaining();
    const progress=timed(services.progress,['lookup','claim','finish'],signal);
    const scopedServices=timed(services,['authorizeNavigation','authorize','claim','stagePrivate','verifyNativeAnchor'],signal);
    const scopedDevice={id:device.id,now:()=>device.now(),...timed(device,['read','status','swipe','tap','screenshot'],signal)};
    let ownedRoom=null,entered=false,closed=false;
    const owned=id=>{
      if(closed||ownedRoom||signal.aborted)return false;
      const acquired=Object.freeze({...entry,leaseId:id});
      if(!validCollectionScope(acquired,device.id))return false;
      ownedRoom=acquired;
      return true;
    };
    try{
      const lease=await bounded(signal,()=>services.acquireRoom(entry,{signal,owned}));
      if(!lease||!matchesLease(entry,lease)||(ownedRoom?ownedRoom.leaseId!==lease.leaseId:!owned(lease.leaseId))){
        reason='lease';break;
      }
      const room=ownedRoom;
      entered=true;
      while(nextIndex<scopes.length&&sameRoom(room,scopes[nextIndex])){
        if(!active()){reason='budget';break;}
        const since=previous;
        const s=Object.freeze({...scopes[nextIndex],leaseId:room.leaseId});
        // Even a replay of a private event needs a fresh, still-valid
        // receipt. A checkpoint cannot authorize a withdrawn quote.
        if(s.nativeReplyId&&(await scopedServices.authorizeNavigation(s)!==true||
            !active()||!currentDelivery(s,await scopedServices.authorize(s))||!active())){
          reason=active()?'authority_or_position':'budget';break;
        }
        // lookup is private. It never exposes image IDs in this response.
        const prior=await progress.lookup(s);
        let status;
        if(prior!==null){
          status=prior?.status==='captured'?'saved':'review';
        }else{
          if(!active()){reason='budget';break;}
          let attempted=false,reserved=false;
          const nav={...shared,active,signal,resume:false,reserve:async()=>{
            if(attempted||!active())return false;
            attempted=true;
            reserved=await progress.claim(s)===true;
            return reserved&&active();
          }};
          const pair=await collectNativePair(s,scopedServices,scopedDevice,nav);
          if(!attempted){
            if(!nav.resume){reason=active()?'authority_or_position':'budget';break;}
            status='unmatched';
          }else if(!reserved){
            // A NOWAIT conflict can leave no durable record at all. Never
            // advance past it. A new lease needs a fresh server operation
            // permit, even when no gesture or image request was issued.
            const observed=await progress.lookup(s);
            if(!observed){reason='retry_scope';break;}
            status=observed.status==='captured'?'saved':'review';
            if(status==='review')reason='review';
          }else{
            const captured=pair.status==='captured'&&pair.operationId===s.operationId&&nav.resume&&active();
            status='review';
            try{
              const written=await progress.finish(s,captured?'captured':'review',captured?pair:null);
              if(captured&&written==='captured')status='captured';
            }catch{/* a claimed row is not permission to repeat the operation */}
            if(status==='review')reason=active()?'review':'budget';
          }
        }
        const elapsed=device.now()-since;
        items[nextIndex++]={status,elapsedMs:Number.isFinite(elapsed)?Math.max(0,Math.round(elapsed)):0};
        if(reason!=='complete')break;
      }
    }catch{reason=!active()?'budget':entered?'storage':'lease';}
    finally{
      closed=true;
      if(ownedRoom){
        try{
          if(await bounded(cleanup,()=>services.releaseRoom(ownedRoom,{signal:cleanup}))!==true)reason='release';
        }catch{reason='release';}
      }
    }
    if(reason!=='complete')break;
  }
  return {items,nextIndex,reason};
}
