// Internal only. Entries are the server's pre-authorized delivery locators.
// A checkpoint never substitutes for authorization, evidence, or the
// transaction that confirms a booking. No HTTP endpoint or automatic wake.
import {collectNativePair,validCollectionScope} from './native-pair.mjs';

const sameRoom=(a,b)=>['deviceId','tenantId','roomId','chat','routeEpoch','destinationId','authorizationVersion']
  .every(k=>a[k]===b[k]);
const sameBooking=(a,b)=>a.tenantId===b.tenantId&&a.bookingId===b.bookingId;
function coherent(scopes,device){
  return scopes.every((s,i)=>validCollectionScope(s,device.id)&&scopes.slice(0,i).every(p=>{
    if(p.operationId===s.operationId||p.jobId===s.jobId||p.providerTaskId===s.providerTaskId)return false;
    if(sameBooking(s,p))return s.replyReference===p.replyReference&&s.bookingVersion===p.bookingVersion&&p.roomId!==s.roomId;
    // Full references and displayed prefixes share a namespace, including
    // bookings belonging to other tenants. Never deduplicate reply wording.
    return s.replyReference.replaceAll('-','').slice(0,10)!==p.replyReference.replaceAll('-','').slice(0,10);
  }));
}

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
  if(!coherent(scopes,device))return empty;
  const items=scopes.map(()=>({status:'deferred',elapsedMs:0}));
  const progress=services.progress,start=device.now();
  const shared={start,nativeIds:new Set(),frames:new Set(),sources:new Set()};
  let previous=start,nextIndex=0,reason='complete';
  const remaining=()=>{
    const time=device.now();
    if(!Number.isFinite(time)||time<previous||time-start>=120000)return false;
    previous=time;
    return true;
  };
  while(nextIndex<scopes.length){
    if(!remaining()){reason='budget';break;}
    const entry=scopes[nextIndex];
    let lease;
    try{lease=await services.acquireRoom(entry);}
    catch{reason='lease';break;}
    const room=Object.freeze({...entry,leaseId:lease?.leaseId});
    if(!validCollectionScope(room,device.id)){reason='lease';break;}
    try{
      while(nextIndex<scopes.length&&sameRoom(room,scopes[nextIndex])){
        if(!remaining()){reason='budget';break;}
        const since=previous;
        const s=Object.freeze({...scopes[nextIndex],leaseId:room.leaseId});
        // lookup is private. It never exposes image IDs in this response.
        const prior=await progress.lookup(s);
        let status;
        if(prior!==null){
          status=prior?.status==='captured'?'saved':'review';
        }else{
          if(!remaining()){reason='budget';break;}
          let attempted=false,reserved=false;
          const nav={...shared,resume:false,reserve:async()=>{
            if(attempted||!remaining())return false;
            attempted=true;
            reserved=await progress.claim(s)===true;
            return reserved&&remaining();
          }};
          const pair=await collectNativePair(s,services,device,nav);
          if(!attempted){
            if(!nav.resume){reason=remaining()?'authority_or_position':'budget';break;}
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
            const captured=pair.status==='captured'&&pair.operationId===s.operationId&&nav.resume&&remaining();
            status='review';
            try{
              const written=await progress.finish(s,captured?'captured':'review',captured?pair:null);
              if(captured&&written==='captured')status='captured';
            }catch{/* a claimed row is not permission to repeat the operation */}
            if(status==='review')reason=remaining()?'review':'budget';
          }
        }
        const elapsed=device.now()-since;
        items[nextIndex++]={status,elapsedMs:Number.isFinite(elapsed)?Math.max(0,Math.round(elapsed)):0};
        if(reason!=='complete')break;
      }
    }catch{reason='storage';}
    finally{
      try{if(await services.releaseRoom(room)!==true)reason='release';}
      catch{reason='release';}
    }
    if(reason!=='complete')break;
  }
  return {items,nextIndex,reason};
}
