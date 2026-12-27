// Isolated, single-owner lifetime for ONE reserved operation. No singleton,
// route, persistence, booking mutation or dispatch. Never use an Edge global
// to share this between requests. All inputs except the list selection are
// private server values. See docs/mobilerun-952-normal-pair.md.
import {takeMaskedPair} from './private-pair.mjs';
import {relayHeading} from './display-reference.mjs';

const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const identifier=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v);
const time=v=>Number.isSafeInteger(v)&&v>0;
const matches=(value,expected)=>Object.keys(expected).every(k=>Object.hasOwn(value,k)&&value[k]===expected[k]);
// Reject hidden, accessor and extra fields in the private projection.
function exact(value,keys){
  return Reflect.ownKeys(value).length===keys.length&&keys.every(k=>{
    const descriptor=Object.getOwnPropertyDescriptor(value,k);
    return descriptor&&Object.hasOwn(descriptor,'value');
  });
}
function need(valid){if(!valid)throw Error('PRIVATE_PAIR_UNAVAILABLE');}

function frame(value,crop){
  need(exact(value,['stage','firstRead','secondRead','jumpId','cropSha256','cropWidth','cropHeight']));
  const {stage,firstRead,secondRead,jumpId,cropSha256,cropWidth,cropHeight}=value;
  need(stage===crop.kind&&digest(cropSha256)&&cropWidth===crop.width&&cropHeight===crop.height);
  need(stage==='reply'?jumpId===null:identifier(jumpId));
  return {stage,firstRead,secondRead,jumpId,cropSha256,cropWidth,cropHeight};
}

// Bind the live lookup to the same operation, original, two independently
// verified frame records and original administrator. Only retain primitives.
function binding(source,pair){
  const {fixed}=pair;
  need(exact(source,[...Object.keys(fixed),'bookingId','reference','roomId','replyId','originalId','quotedId',
    'messageSha256','capturedAt','roomKey','rootKey','authorizationVersion','retainUntil','reply','original']));
  const {bookingId,reference,roomId,replyId,originalId,quotedId,messageSha256,capturedAt,
    roomKey,rootKey,authorizationVersion,retainUntil}=source;
  need(matches(source,fixed)&&typeof bookingId==='string'&&
    /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(bookingId)&&
    !/^0+$/.test(bookingId.replaceAll('-',''))&&typeof reference==='string'&&
    relayHeading({eventKind:'created',replyReference:reference})&&
    new Set([...Object.values(fixed),bookingId,reference]).size===Object.keys(fixed).length+2);
  need([roomId,replyId,originalId].every(identifier)&&replyId!==originalId&&originalId===quotedId);
  const keys=[roomKey,rootKey,authorizationVersion,messageSha256];
  need(keys.every(digest)&&new Set(keys).size===keys.length);
  need(time(capturedAt)&&capturedAt<=Date.now()&&time(retainUntil));
  const reply=frame(source.reply,pair.reply),original=frame(source.original,pair.original);
  const reads=[reply.firstRead,reply.secondRead,original.firstRead,original.secondRead];
  need(reads.every(identifier)&&new Set(reads).size===4&&reply.cropSha256!==original.cropSha256);
  return {...fixed,bookingId,reference,roomId,replyId,originalId,quotedId,messageSha256,
    capturedAt,roomKey,rootKey,authorizationVersion,retainUntil,reply,original};
}

// The lookup must establish the transaction link. Looking up the latest
// BOOKING_CONFIRMED row for the same booking cannot establish this link.
function auditVersion(value,source){
  const {operationId,tenantId,jobId,bookingId,reference,routeEpoch,capturedAt}=source;
  need(exact(value,['operationId','tenantId','jobId','bookingId','reference','routeEpoch',
    'status','confirmedBy','confirmedAt','updatedAt','audit']));
  const actor='system:line-quoted-reply';
  need(matches(value,{operationId,tenantId,jobId,bookingId,reference,routeEpoch,
    status:'confirmed',confirmedBy:actor}));
  const {audit,confirmedAt,updatedAt}=value;
  need(time(confirmedAt)&&confirmedAt>=capturedAt&&confirmedAt<=Date.now()&&time(updatedAt)&&updatedAt<=Date.now());
  need(exact(audit,['id','actorLineUserId','actorRole','action','targetType','targetId','result','previousStatus','source']));
  need(matches(audit,{actorLineUserId:actor,actorRole:'system',action:'BOOKING_CONFIRMED',
    targetType:'booking',targetId:bookingId,result:'success',previousStatus:'pending',source:'line-quoted-reply'}));
  need(typeof audit.id==='string'&&/^[1-9][0-9]{0,18}$/.test(audit.id)&&BigInt(audit.id)<=9223372036854775807n);
  return {auditId:audit.id,confirmedAt,updatedAt};
}

async function verify(crop,expected){
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',crop.rgb));
  try{need(Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('')===expected.cropSha256);}
  finally{bytes.fill(0);}
}

function display({width,height,rgb}){
  let result='';
  // Whole pixels per chunk, so no internal base64 padding.
  for(let i=0;i<rgb.length;i+=12288)result+=btoa(String.fromCharCode(...rgb.subarray(i,i+12288)));
  return {width,height,rgb:result};
}

function wipe(pair){
  let clean=true;
  for(const crop of [pair?.reply,pair?.original]){
    if(!crop)continue;
    try{
      crop.rgb.fill(0);
      if(crop.rgb.length!==crop.width*crop.height*3||crop.rgb.some(v=>v!==0))clean=false;
    }catch{clean=false;}
  }
  return clean;
}

// current must synchronously recheck a live, locked server view for each
// phase. No client-supplied assertions, cached login result or trial grant.
// The signal invalidates the entire reservation even without another read.
export function createPrivateReview(current,signal){
  let state='empty',listed=false,pair,source,audit,timer,end,deadline,clean=true;
  function clear(){
    if(state==='closed')return clean;
    state='closed';
    if(timer!==undefined)clearTimeout(timer);
    if(signal instanceof AbortSignal)signal.removeEventListener('abort',clear);
    clean=wipe(pair);
    pair=source=audit=current=signal=timer=deadline=end=undefined;
    listed=false;
    return clean;
  }
  function alive(){
    need(state!=='closed'&&!signal.aborted&&Date.now()>=source.capturedAt&&
      Date.now()<deadline&&performance.now()<end);
  }
  function check(phase,context){
    const grant=current(phase,context);
    if(typeof grant?.then==='function'){
      Promise.resolve(grant).catch(()=>{});
      throw Error('ASYNC_AUTHORITY');
    }
    need(state!=='closed'&&exact(grant,['live','exclusive','authorizedRetention','framesVerified',
      'pendingLease','confirmation','viewerKey','source']));
    need(grant.live===true&&grant.exclusive===true&&grant.authorizedRetention===true&&grant.framesVerified===true);
    const next=binding(grant.source,pair);
    need(state!=='closed');
    if(!source){
      source=next;
      deadline=Math.min(source.expiresAt,source.retainUntil,source.capturedAt+30000);
      end=performance.now()+(deadline-Date.now());
    }else{
      const {reply,original,...rest}=source;
      need(matches(next,rest)&&matches(next.reply,reply)&&matches(next.original,original));
    }
    if(phase==='stage'){
      need(grant.pendingLease===true&&grant.confirmation===null&&grant.viewerKey===null);
    }else{
      need(grant.pendingLease===false);
      const record=auditVersion(grant.confirmation,source);
      need(state!=='closed');
      if(phase==='publish'){
        need(grant.viewerKey===null);
        audit=record;
      }else need(context&&matches(record,audit)&&grant.viewerKey===source.rootKey);
    }
    alive();
  }
  async function stage(scope,images){
    const incoming=takeMaskedPair(scope,images);
    if(state!=='empty'){wipe(incoming);return false;}
    state='checking';
    pair=incoming;
    try{
      need(pair&&signal instanceof AbortSignal&&!signal.aborted);
      signal.addEventListener('abort',clear,{once:true});
      check('stage');
      // timer-policy: deadline; reason=erase both retained masked crops even without another reader; cleanup=clear; test=mobilerun_private_review.test.js
      timer=setTimeout(clear,deadline-Date.now());
      await Promise.all([verify(pair.reply,source.reply),verify(pair.original,source.original)]);
      alive();
      check('stage');
      state='sealed';
      return true;
    }catch{clear();return false;}
  }
  function publish(){
    if(state!=='sealed')return false;
    state='publishing';
    try{
      alive();
      check('publish');
      state='ready';
      return true;
    }catch{clear();return false;}
  }
  function read(phase,context,chosen){
    if(state!=='ready')return null;
    state='reading';
    try{
      alive();
      check(phase,context);
      const {tenantId,roomKey,authorizationVersion,operationId,capturedAt}=source;
      const common={tenantId,roomKey,authorizationVersion};
      const entry={operationId,capturedAt,expiresAt:deadline,roomNumber:1,missing:null};
      let data;
      if(phase==='list')data={...common,items:[entry]};
      else{
        const expected={...common,...entry};
        need(listed&&exact(chosen,Object.keys(expected))&&matches(chosen,expected));
        data={...expected,first:display(pair.reply),second:display(pair.original)};
      }
      const response=Response.json(data,{headers:{'Cache-Control':'no-store'}});
      alive();
      listed=true;
      state='ready';
      return response;
    }catch{clear();return null;}
  }
  return Object.freeze({stage,publish,clear,list:ctx=>read('list',ctx),detail:(ctx,chosen)=>read('detail',ctx,chosen)});
}
