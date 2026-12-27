// Server-only, deliberately not registered on a worker or HTTP route.
// Requires an independent, authenticated source of room, message and jump
// identity. Today's UI text, screenshot service and task IDs cannot supply it.
// No caller-supplied evidence, "verified" flags or public storage are accepted.
import {relayHeading,relayTextSha256} from './display-reference.mjs';
import {nativeQuotedBody,nativePairRegions,nativeOaJumpTarget,nativeOaJumpDigests} from './native-reply.mjs';
import {readEphemeralPng} from './ephemeral-png.mjs';
import {matchLines} from './pair-lines.mjs';
import {withPrivatePair} from './private-pair.mjs';

const scopeKeys=['tenantId','destinationId','routeEpoch','deviceId','operationId','leaseId','jobId'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v);
const sameScope=(a,b)=>scopeKeys.every(k=>a[k]===b[k])&&a.expiresAt===b.expiresAt;
function need(ok){if(!ok)throw Error('PAIR_UNAVAILABLE');}

export function linesForEvidence(state,source,original,stage){
  const {chat,reference,bookingDate,startTime}=source;
  const heading=relayHeading({eventKind:'created',replyReference:reference});
  need(heading&&/^\d{4}-\d\d-\d\d$/.test(bookingDate)&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime));
  const date='預約日期：'+bookingDate,time='預約時間：'+startTime;
  need(original.startsWith(heading+date+'\n'+time+'\n'));
  const bounds=nativePairRegions(state,chat,reference,original,stage);
  need(bounds);
  const {regions,replyText}=bounds;
  const lines=[{text:heading.slice(0,-2),bounds:regions[0]}];
  if(stage==='reply')lines.push({text:replyText,bounds:regions[1]});
  else lines.push({text:date,bounds:regions[0]},{text:time,bounds:regions[0]});
  return {...bounds,lines};
}

// Only the app's pinned, non-recording SDK transport is suitable here.
// A saved screenshot ID is a file identifier and cannot identify a quote.
async function capture(sdk,scope,stage,layout,typeset,signal){
  const response=await sdk.devices.screenshots.capture(scope.deviceId,
    {save:false,hideOverlay:true,'X-Device-Display-ID':0},
    {maxRetries:0,fetchOptions:{redirect:'error'},signal}).asResponse();
  let frame,crop;
  try{
    need(!signal.aborted);
    const url=new URL(response.url);
    need(url.origin==='https://api.mobilerun.ai'&&url.pathname==='/v1/devices/'+scope.deviceId+'/screenshots'&&
      url.searchParams.get('save')==='false'&&url.searchParams.get('hideOverlay')==='true');
    frame=await readEphemeralPng(response,layout);
    need(!signal.aborted);
    const hash=await crypto.subtle.digest('SHA-256',frame.rgb);
    const digest=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    need(!signal.aborted);
    crop=matchLines(frame,layout.lines,text=>typeset(stage,text));
    return {digest,image:{...crop,kind:stage,operationId:scope.operationId}};
  }catch{
    crop?.rgb.fill(0);
    if(!response.bodyUsed)response.body?.cancel().catch(()=>{});
    throw Error('PAIR_FRAME_UNAVAILABLE');
  }finally{frame?.rgb.fill(0);}
}

// Bound each asynchronous authority read even if its adapter ignores abort.
// The action adapter must itself enforce the same lease before a tap.
async function bounded(signal,pending){
  let stop;
  const timeout=new Promise((_,reject)=>{
    stop=()=>reject(Error('PAIR_EXPIRED'));
    signal.addEventListener('abort',stop,{once:true});
    if(signal.aborted)stop();
  });
  try{return await Promise.race([pending,timeout]);}
  finally{signal.removeEventListener('abort',stop);}
}

// begin claims a unique operation for an eligible sent job. authorize must
// re-read its live lease, role, pending booking, route and recipient. observe
// supplies a fresh native tree under exclusive control. bindFrame must verify
// an independent association with the actual pixels, not echo the inputs.
// reserveAndJump consumes the one allowed native action atomically. No retry.
// None of those private dependencies is synthesized from display data here.
export async function collectNativePair(input,worker){
  const images={};
  try{
    const ids=scopeKeys.map(k=>input[k]);
    need(ids.every(v=>typeof v==='string'&&uuid.test(v)&&!/^0+$/.test(v.replaceAll('-','')))&&
      new Set(ids).size===ids.length);
    const scope=Object.freeze({...Object.fromEntries(scopeKeys.map((k,i)=>[k,ids[i]])),expiresAt:input.expiresAt});
    const duration=Math.min(30000,scope.expiresAt-Date.now());
    need(Number.isSafeInteger(scope.expiresAt)&&duration>0);
    const signal=AbortSignal.timeout(duration),end=performance.now()+duration;
    const live=()=>!signal.aborted&&performance.now()<end&&Date.now()<scope.expiresAt;
    need(worker.sdk?.baseURL==='https://api.mobilerun.ai/v1'&&worker.sdk.logLevel==='off'&&
      typeof worker.sdk.devices?.screenshots?.capture==='function'&&
      ['begin','authorize','observe','bindFrame','reserveAndJump','typeset','inspect'].every(k=>typeof worker[k]==='function'));
    const source=Object.freeze({...await bounded(signal,worker.begin(scope,signal))});
    need(sameScope(scope,source)&&source.displayId===0&&
      [source.roomId,source.replyId,source.originalId].every(identifier)&&source.replyId!==source.originalId&&
      source.quotedId===source.originalId&&typeof source.messageSha256==='string'&&/^[0-9a-f]{64}$/.test(source.messageSha256)&&
      relayHeading({eventKind:'created',replyReference:source.reference}));
    const authorized=async()=>live()&&await bounded(signal,worker.authorize(scope,source,signal))===true&&live();
    const {chat,reference,messageSha256}=source;
    const seen=new Set();
    const observe=async stage=>{
      need(await authorized());
      const read=await bounded(signal,worker.observe(scope,stage,signal));
      need(live()&&read?.deviceId===scope.deviceId&&read.displayId===0&&read.roomId===source.roomId&&
        read.operationId===scope.operationId&&identifier(read.readId)&&!seen.has(read.readId));
      seen.add(read.readId);
      return read;
    };
    const sameProof=p=>p?.reference===reference&&p.messageSha256===messageSha256;
    let original,first,second,frameKey,jumpId=null;
    for(const stage of ['reply','original']){
      const before=await observe(stage);
      if(stage==='reply'){
        original=nativeQuotedBody(before.state,chat,reference);
        need(original&&await relayTextSha256(original)===messageSha256);
      }
      const view=linesForEvidence(before.state,source,original,stage);
      if(stage==='reply')frameKey=view.frame;
      need(view.frame===frameKey&&await authorized());
      const shot=await bounded(signal,capture(worker.sdk,scope,stage,view,(kind,text)=>worker.typeset(kind,text),signal));
      images[stage]=shot.image;
      const readAt=performance.now();
      const after=await observe(stage);
      const reread=linesForEvidence(after.state,source,original,stage);
      need(JSON.stringify(view)===JSON.stringify(reread));
      const binding=Object.freeze({stage,firstRead:before.readId,secondRead:after.readId,
        width:view.width,height:view.height,rgbSha256:shot.digest,jumpId});
      need(await authorized()&&await bounded(signal,worker.bindFrame(scope,source,binding,signal))===true&&live());
      if(stage==='reply'){
        first=before.state;second=after.state;
        const target=await nativeOaJumpTarget(first,second,chat,[reference]);
        need(sameProof(target)&&target.point.x===view.point.x&&target.point.y===view.point.y);
        need(await authorized()&&performance.now()-readAt<2000);
        const jump=await bounded(signal,worker.reserveAndJump(scope,source,Object.freeze({...target.point}),binding,signal));
        need(live()&&jump?.operationId===scope.operationId&&jump.roomId===source.roomId&&
          jump.replyId===source.replyId&&jump.landedId===source.originalId&&identifier(jump.jumpId));
        jumpId=jump.jumpId;
      }else{
        const proofs=await nativeOaJumpDigests(first,second,before.state,after.state,chat,[reference]);
        need(proofs.length===1&&sameProof(proofs[0]));
      }
    }
    need(jumpId&&await authorized());
    // A successful private read is NOT authority to dispatch or change a booking.
    return await withPrivatePair(scope,images,authorized,(pair,owner)=>worker.inspect(pair,owner));
  }catch{return false;}
  finally{
    images.reply?.rgb.fill(0);
    images.original?.rgb.fill(0);
  }
}
