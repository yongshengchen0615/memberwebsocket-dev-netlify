// Server-only, deliberately not registered on a worker or HTTP route.
// Requires an independent, authenticated source of room, message and jump
// identity. Today's UI text, screenshot service and task IDs cannot supply it.
// No caller-supplied evidence, "verified" flags or public storage are accepted.
import {relayHeading,relayTextSha256} from './display-reference.mjs';
import {nativeQuotedBody,nativePairRegions} from './native-reply.mjs';
import {readEphemeralPng} from './ephemeral-png.mjs';
import {matchLines,patternAnchor} from './pair-lines.mjs';
import {withPrivatePair} from './private-pair.mjs';

const scopeKeys=['tenantId','destinationId','routeEpoch','deviceId','operationId','leaseId','jobId'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v);
const sameScope=(a,b)=>scopeKeys.every(k=>a[k]===b[k])&&a.expiresAt===b.expiresAt;
function need(ok){if(!ok)throw Error('PAIR_UNAVAILABLE');}

// Private attestations use a closed projection. A conflicting device,
// room or operation must never ride along as an ignored extra field.
function exactRecord(value,expected){
  const keys=Object.keys(expected);
  return value!==null&&typeof value==='object'&&Reflect.ownKeys(value).length===keys.length&&
    keys.every(k=>Object.hasOwn(value,k)&&value[k]===expected[k]);
}

export function linesForEvidence(state,source,original,stage,observedNodes){
  const {chat,reference,bookingDate,startTime}=source;
  const heading=relayHeading({eventKind:'created',replyReference:reference});
  need(heading&&/^\d{4}-\d\d-\d\d$/.test(bookingDate)&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(startTime));
  const date='預約日期：'+bookingDate,time='預約時間：'+startTime;
  need(original.startsWith(heading+date+'\n'+time+'\n'));
  const bounds=nativePairRegions(state,chat,reference,original,stage,observedNodes);
  need(bounds);
  const {regions,replyText}=bounds;
  const lines=[{text:heading.slice(0,-2),bounds:regions[0]}];
  if(stage==='reply')lines.push({text:replyText,bounds:regions[1]});
  else lines.push({text:date,bounds:regions[0]},{text:time,bounds:regions[0]});
  return {...bounds,lines};
}

// The row and all relevant leaves must translate as a unit inside the
// same viewport. A disappearing quote, resize or header shift is not motion.
function translated(before,after,dy){
  return before.length===after.length&&before.every((a,i)=>{
    const b=after[i];
    return a.left===b.left&&a.right===b.right&&b.top-a.top===dy&&b.bottom-a.bottom===dy;
  });
}

// Called for BOTH fresh reads around the second capture. Even a real
// displacement never replaces reserveAndJump's independent original identity.
function checkLanding(first,current,read,source,jumpId){
  need(first.frame===current.frame);
  const a=first.navigation,b=current.navigation;
  const proof=read.landing;
  if(proof!=null){
    need(exactRecord(proof,{jumpId,readId:read.readId,replyId:source.replyId,originalId:source.originalId}));
  }
  if(b.geometry.citation)need(b.reply===a.reply&&b.clipped===a.clipped);
  if(!a.geometry.original)return;
  const dy=b.geometry.original[0].top-a.geometry.original[0].top;
  need(translated(a.geometry.original,b.geometry.original,dy));
  if(b.geometry.citation)need(translated(a.geometry.citation,b.geometry.citation,dy));
  // With no scroll a trusted per-read landing event is indispensable.
  need(dy!==0||proof!=null);
}

function preparePatterns(worker,view,stage,profile){
  const patterns=new Map();
  for(const {text,bounds} of view.lines){
    const pattern=worker.typeset(stage,text,profile);
    need(pattern?.renderProfileId===profile);
    patternAnchor(pattern,bounds);
    patterns.set(text,pattern);
  }
  return text=>patterns.get(text);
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
    crop=matchLines(frame,layout.lines,typeset);
    frame.rgb.fill(0);
    frame=null;
    // Never compute or hand off a full-screen fingerprint.
    const hash=await crypto.subtle.digest('SHA-256',crop.rgb);
    const digest=Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('');
    need(!signal.aborted);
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
// supplies a fresh native tree under exclusive control. authorizeCapture
// must independently allow the whole transport footprint for this read.
// bindFrame must attest the actual capture, reads and jump independently;
// the masked crop digest alone cannot identify a frame or prove navigation.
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
      ['begin','authorize','authorizeCapture','observe','bindFrame','reserveAndJump','typeset','inspect'].every(k=>typeof worker[k]==='function'));
    const grant=await bounded(signal,worker.begin(scope,signal));
    const fields=[...scopeKeys,'expiresAt','renderProfileId','displayId','roomId','replyId',
      'originalId','quotedId','messageSha256','reference','chat','bookingDate','startTime'];
    const source=Object.freeze(Object.fromEntries(fields.map(k=>[k,grant[k]])));
    need(sameScope(scope,source)&&source.displayId===0&&
      [source.roomId,source.replyId,source.originalId,source.renderProfileId].every(identifier)&&source.replyId!==source.originalId&&
      source.quotedId===source.originalId&&typeof source.messageSha256==='string'&&/^[0-9a-f]{64}$/.test(source.messageSha256)&&
      relayHeading({eventKind:'created',replyReference:source.reference}));
    const authorized=async()=>live()&&await bounded(signal,worker.authorize(scope,source,signal))===true&&live();
    const {chat,reference,messageSha256,renderProfileId}=source;
    const seen=new Set(),observedNodes=new WeakSet();
    let original,first,jumpId=null;
    const observe=async stage=>{
      need(await authorized());
      const read=await bounded(signal,worker.observe(scope,stage,signal));
      need(live()&&read?.deviceId===scope.deviceId&&read.displayId===0&&read.roomId===source.roomId&&
        read.renderProfileId===renderProfileId&&read.operationId===scope.operationId&&
        identifier(read.readId)&&!seen.has(read.readId));
      seen.add(read.readId);
      if(!original){
        original=nativeQuotedBody(read.state,chat,reference,true);
        need(original&&await relayTextSha256(original)===messageSha256);
      }
      // Snapshot only the fields needed for stability, not the whole tree.
      // Every observation must reproduce the very same full original.
      const view=linesForEvidence(read.state,source,original,stage,observedNodes);
      if(stage==='reply')need(read.landing==null);
      else checkLanding(first,view,read,source,jumpId);
      return {id:read.readId,view};
    };
    for(const stage of ['reply','original']){
      const {id:firstRead,view}=await observe(stage);
      const typeset=preparePatterns(worker,view,stage,renderProfileId);
      need(live());
      const permit=await bounded(signal,worker.authorizeCapture(scope,source,firstRead,stage,signal));
      need(exactRecord(permit,{operationId:scope.operationId,stage,readId:firstRead,renderProfileId,
        extent:'entire-frame-in-scope'})&&await authorized());
      const shot=await bounded(signal,capture(worker.sdk,scope,stage,view,typeset,signal));
      images[stage]=shot.image;
      const readAt=performance.now();
      const {id:secondRead,view:reread}=await observe(stage);
      need(JSON.stringify(view)===JSON.stringify(reread));
      const binding=Object.freeze({stage,firstRead,secondRead,jumpId,
        cropWidth:shot.image.width,cropHeight:shot.image.height,cropSha256:shot.digest});
      need(await authorized()&&await bounded(signal,worker.bindFrame(scope,source,binding,signal))===true&&live());
      if(stage==='reply'){
        first=view;
        need(view.point&&await authorized()&&performance.now()-readAt<2000);
        const jump=await bounded(signal,worker.reserveAndJump(scope,source,Object.freeze({...view.point}),binding,signal));
        jumpId=jump?.jumpId;
        need(live()&&identifier(jumpId)&&exactRecord(jump,{jumpId,operationId:scope.operationId,
          roomId:source.roomId,replyId:source.replyId,landedId:source.originalId}));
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
