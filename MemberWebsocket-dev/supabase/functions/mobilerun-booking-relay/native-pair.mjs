import {collectionQuote,collectionOriginal,collectionList} from './native-reply.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:+-]{1,160}$/.test(s);
const pending=()=>({status:'pending'});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
export function validCollectionScope(s,deviceId){
  const keyed=s.nativeReplyId!==undefined||s.nativeMessageId!==undefined;
  if(keyed&&(!key(s.nativeReplyId)||!key(s.nativeMessageId)||s.nativeReplyId===s.nativeMessageId))return false;
  return s.deviceId===deviceId && validRelayDestination(s.chat) &&
    [s.operationId,s.leaseId,s.tenantId,s.authorizationVersion,s.routeEpoch,s.destinationId,s.jobId,s.bookingId,s.bookingVersion,s.roomId,s.providerTaskId,s.replyReference,s.messageSha256].every(key) &&
    uuid.test(s.replyReference) && /^[0-9a-f]{64}$/.test(s.messageSha256) &&
    (s.displayCode===s.replyReference||s.displayCode===s.replyReference.replaceAll('-','').slice(0,10)) &&
    typeof s.bookingDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(s.bookingDate) &&
    typeof s.startTime==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s.startTime);
}

// Snapshot comes from a private resolver, never from the caller's HTTP body.
// Include collisions across shops BEFORE filtering by tenant. A task ID, a
// model result and the #895 submitted fingerprint cannot replace the
// independently verified original message receipt. No legacy backfill.
export function currentDelivery(s,snapshot,originalId){
  if(snapshot?.complete!==true||snapshot.authorized!==true||snapshot.status!=='pending'||
    snapshot.cancelled!==false||!Array.isArray(snapshot.matchingJobs)||snapshot.matchingJobs.length!==1)return null;
  if(!['tenantId','roomId','deviceId','leaseId','routeEpoch','destinationId','authorizationVersion',
     'bookingId','bookingVersion'].every(k=>snapshot[k]===s[k]))return null;
  // The original created-event UUID is authoritative. The historical job
  // can outlive a deleted tenant booking. Neither recreates the other.
  const {dispatchEvent:event,currentBooking:booking}=snapshot;
  if(event?.event_kind!=='created'||event.tenant_id!==s.tenantId||event.booking_id!==s.bookingId||
    event.reply_reference!==s.replyReference||booking?.tenantId!==s.tenantId||booking.id!==s.bookingId||
    booking.version!==s.bookingVersion||booking.status!=='pending')return null;
  const job=snapshot.matchingJobs[0],receipt=snapshot.nativeReceipt;
  if(job?.status!=='sent'||job.event_kind!=='created'||job.route_mode!=='dedicated'||job.acceptance_only!==false||
    job.failure_reason!==null||job.pending_room_cancel!==null||job.id!==s.jobId||job.tenant_id!==s.tenantId||
    job.booking_id!==s.bookingId||job.booking_version!==s.bookingVersion||job.route_epoch!==s.routeEpoch||
    job.destination_id!==s.destinationId||job.chat_name!==s.chat||job.provider_task_id!==s.providerTaskId||
    job.submission_reference!==s.replyReference||job.submission_code!==s.displayCode||
    job.submission_date!==s.bookingDate||job.submission_time!==s.startTime||job.submission_sha256!==s.messageSha256)return null;
  if(!key(receipt?.nativeMessageId)||(originalId&&receipt.nativeMessageId!==originalId)||
    !['tenantId','roomId','deviceId','providerTaskId','jobId','messageSha256'].every(k=>receipt[k]===s[k]))return null;
  if(s.nativeReplyId!==undefined&&(
    receipt.nativeReplyId!==s.nativeReplyId||receipt.nativeMessageId!==s.nativeMessageId||
    receipt.nativeQuoteVerified!==true||receipt.withdrawn!==false||receipt.incoming!==true||
    typeof receipt.replyText!=='string'||!receipt.replyText||receipt.replyText.length>300))return null;
  return receipt.nativeMessageId;
}

// Official device PNG endpoint only. Do not accept JSON, inline truncation,
// persistent media or an unbounded body. Full decoding and masking belong
// exclusively to the trusted in-process stage, never to a page or model.
export async function readPng(response,screen,signal){
  const max=8*1024*1024;
  const reader=response?.body?.getReader();
  if(!reader)throw Error('NO_FRAME');
  let buffer=new Uint8Array(0),length=0;
  const cancel=()=>{void reader.cancel().catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    const headers=response.headers;
    if(response.status!==200||headers.get('content-type')?.split(';')[0].toLowerCase()!=='image/png'||
       (headers.has('x-screenshot-saved')&&headers.get('x-screenshot-saved')!=='false')||
       headers.has('x-screenshot-id')||Number(headers.get('content-length'))>max)throw Error('BAD_FRAME');
    for(;;){
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      signal?.throwIfAborted();
      if(done)break;
      if(length+value.length>max)throw Error('FRAME_LIMIT');
      if(length+value.length>buffer.length){
        const next=new Uint8Array(Math.min(max,Math.max(65536,length+value.length,buffer.length*2)));
        next.set(buffer);buffer.fill(0);buffer=next;
      }
      buffer.set(value,length);length+=value.length;
    }
    const view=new DataView(buffer.buffer);
    if(length<45||view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a||
      view.getUint32(8)!==13||view.getUint32(12)!==0x49484452||
      view.getUint32(16)!==screen.width||view.getUint32(20)!==screen.height||
      screen.width*screen.height>16777216||view.getUint32(length-8)!==0x49454e44||
      view.getUint32(length-4)!==0xae426082)throw Error('INVALID_FRAME');
    return buffer.subarray(0,length);
  }catch(error){
    buffer.fill(0);cancel();throw error;
  }finally{signal?.removeEventListener('abort',cancel);reader.releaseLock();}
}

// Internal service capability only. No HTTP handler or recognition switch.
// claim consumes one operation. authorize must recheck the live lease, unique
// delivery, room binding, current authorization and still-pending version.
// stagePrivate must mask, restrict access and expire incomplete groups. Its
// receipt proves only collection, never delivery, consent or confirmation.
export async function collectNativePair(input,services,device,nav=null){
  try{
    const s=Object.freeze({...input});
    if(!validCollectionScope(s,device.id)||!['authorize','claim','stagePrivate'].every(k=>typeof services?.[k]==='function'))return pending();
    const started=nav?.start??device.now();
    let previousTime=started;
    const inBudget=()=>{
      const current=device.now();
      if((nav?.active&&!nav.active())||!Number.isFinite(current)||!Number.isFinite(started)||current<previousTime||current-started>=120000)return false;
      previousTime=current;
      return true;
    };
    const keyed=s.nativeReplyId!==undefined;
    if(keyed&&typeof services.verifyNativeAnchor!=='function')return pending();
    let originalId,verifiedReply=null;
    const allowed=async()=>{
      if(!inBudget()||nav&&await services.authorizeNavigation(s)!==true)return false;
      const snapshot=await services.authorize(s);
      const current=currentDelivery(s,snapshot,originalId);
      if(current&&keyed){
        if(verifiedReply!==null&&verifiedReply!==snapshot.nativeReceipt.replyText)return false;
        verifiedReply=snapshot.nativeReceipt.replyText;
      }
      if(nav&&current&&!originalId){
        const identity=keyed?JSON.stringify([s.roomId,s.nativeReplyId]):current;
        if(nav.nativeIds.has(identity))return false;
        nav.nativeIds.add(identity);
      }
      originalId=current;
      return Boolean(originalId)&&inBudget();
    };
    if(!await allowed()||await services.claim(s)!==true)return pending();
    const idle=async()=>{
      if(!await allowed())return false;
      const row=await device.status();
      return row?.id===s.deviceId&&row.platform==='android'&&row.state==='ready'&&
        (row.activeTaskId===null||row.activeTaskId==='')&&await allowed();
    };
    if(!await idle())return pending();
    let before=await device.read();
    const list=nav&&collectionList(before,s);
    if(nav&&!list)return pending();
    const screen=before.device_context.screen_bounds;
    const sameScreen=state=>{
      if(state?.device_context?.screen_bounds?.width!==screen.width||state.device_context.screen_bounds.height!==screen.height)return false;
      if(!nav)return true;
      const current=collectionList(state,s);
      return current&&['left','right','top','bottom'].every(k=>current.bounds[k]===list.bounds[k]);
    };
    // Re-observe the exact anchor on the same list immediately before a
    // gesture. A 204 does not prove movement. Never use global Back, search,
    // room selection, guessed coordinates or a retry after a failed gesture.
    const scroll=async(reveal,verify)=>{
      if(!await idle())return null;
      const fresh=await device.read();
      if(!sameScreen(fresh)||!verify(fresh)||!await allowed())return null;
      const {left,right,top,bottom}=list.bounds;
      const x=Math.round((left+right)/2),y=Math.round((top+bottom)/2);
      const delta=Math.round((bottom-top)*(reveal ? 0.12 : -0.35));
      await device.swipe({startX:x,endX:x,startY:y,endY:y+delta,duration:350,holdMs:100});
      if(!await idle())return null;
      const next=await device.read();
      return sameScreen(next)&&await allowed()?next:null;
    };
    const anchor=async quote=>!keyed||await services.verifyNativeAnchor(s,{...quote.point})===true&&await allowed();
    let target=collectionQuote(before,s,verifiedReply),reserved=false;
    if(nav&&!target){
      const clipped=list.reveal;
      if(!clipped){nav.resume=!keyed;return pending();}
      if((keyed&&clipped.reply!==verifiedReply)||await hash(new TextEncoder().encode(clipped.body))!==s.messageSha256)return pending();
      if(nav.reserve){
        if(!await allowed()||!await nav.reserve())return pending();
        reserved=true;
      }
      before=await scroll(true,state=>{
        const anchor=collectionList(state,s)?.reveal;
        return anchor?.body===clipped.body&&anchor.reply===clipped.reply&&anchor.top===clipped.top;
      });
      target=before&&collectionQuote(before,s,verifiedReply);
      if(!target||target.quoteText!==clipped.body||target.reply!==clipped.reply)return pending();
    }
    if(!target||await hash(new TextEncoder().encode(target.quoteText))!==s.messageSha256||!await anchor(target))return pending();
    const sameQuote=state=>{
      const next=collectionQuote(state,s,verifiedReply);
      return next&&next.quoteText===target.quoteText&&next.reply===target.reply&&
        next.point.x===target.point.x&&next.point.y===target.point.y&&
        ['left','top','right','bottom'].every(k=>next.prior?.[k]===target.prior?.[k]);
    };
    const capture=async(kind,verify,previous)=>{
      if(!await allowed())return null;
      const png=await readPng(await device.screenshot(),screen,nav?.signal);
      try{
        const digest=await hash(png);
        if(digest===previous||nav?.sources.has(digest)||!await idle())return null;
        const current=await device.read();
        if(!sameScreen(current)||!verify(current)||!await allowed()||
          (kind==='reply'&&!await anchor(target)))return null;
        const receipt=await services.stagePrivate({scope:s,operationId:s.operationId,kind,png});
        if(receipt?.redacted!==true||receipt.private!==true||receipt.sourceSha256!==digest||
          receipt.tenantId!==s.tenantId||receipt.roomId!==s.roomId||receipt.authorizationVersion!==s.authorizationVersion||
          receipt.operationId!==s.operationId||receipt.kind!==kind||!key(receipt.frameId))return null;
        if(nav){
          if(nav.frames.has(receipt.frameId))return null;
          nav.frames.add(receipt.frameId);
          nav.sources.add(digest);
        }
        return {digest,id:receipt.frameId};
      }finally{png.fill(0);}
    };
    if(nav?.reserve&&!reserved&&(!await allowed()||!await nav.reserve()))return pending();
    const reply=await capture('reply',sameQuote);
    if(!reply||!await idle())return pending();
    // Recheck immediately before tapping. Staging can take long enough for
    // the list to move. A stale coordinate must never be used.
    const fresh=await device.read();
    if(!sameScreen(fresh)||!sameQuote(fresh)||!await allowed()||!await anchor(target))return pending();
    await device.tap(target.point);
    if(!await idle())return pending();
    const after=await device.read(),matches=state=>collectionOriginal(state,s,target);
    if(!sameScreen(after)||!matches(after))return pending();
    const original=await capture('original',matches,reply.digest);
    if(!original||original.id===reply.id||!await allowed())return pending();
    if(nav){
      // A small jump can leave the reply visible. Otherwise allow one
      // bounded return from the independently re-read original. Require
      // the original quote and reply again, never only the same header.
      const restored=state=>{
        const current=collectionQuote(state,s,verifiedReply);
        return current?.quoteText===target.quoteText&&current.reply===target.reply;
      };
      if(!await idle())return pending();
      let view=await device.read();
      if(!sameScreen(view)||!matches(view))return pending();
      if(!restored(view))view=await scroll(false,matches);
      if(!view||!restored(view)||!await allowed()||
        !await anchor(collectionQuote(view,s,verifiedReply)))return pending();
      nav.resume=true;
    }
    return {status:'captured',operationId:s.operationId,replyFrameId:reply.id,originalFrameId:original.id};
  }catch{return pending();}
}

// Batch order and authorization come only from the server. Never infer a
// merchant, job or room from UI text. Every job uses its own one-time claim.
export async function collectNativeBatch(inputs,services,device){
  if(!Array.isArray(inputs)||!inputs.length||inputs.length>10)return [];
  const scopes=Array.from(inputs,value=>Object.freeze({...value}));
  const results=scopes.map(pending),first=scopes[0];
  const shared=['tenantId','leaseId','roomId','chat','routeEpoch','authorizationVersion','destinationId'];
  const unique=['operationId','jobId','providerTaskId','bookingId','replyReference','displayCode','messageSha256'];
  if(typeof services?.authorizeNavigation!=='function'||
     scopes.some(s=>!validCollectionScope(s,device.id)||shared.some(k=>s[k]!==first[k]))||
     unique.some(k=>new Set(scopes.map(s=>s[k])).size!==scopes.length))return results;
  const start=device.now(),nativeIds=new Set(),frames=new Set(),sources=new Set();
  for(const [index,scope] of scopes.entries()){
    const elapsed=device.now()-start;
    if(!Number.isFinite(elapsed)||elapsed<0||elapsed>=120000)break;
    const nav={resume:false,start,nativeIds,frames,sources};
    results[index]=await collectNativePair(scope,services,device,nav);
    if(!nav.resume)break;
  }
  return results;
}
