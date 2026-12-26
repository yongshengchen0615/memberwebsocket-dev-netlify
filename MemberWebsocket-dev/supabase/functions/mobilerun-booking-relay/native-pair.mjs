import {collectionQuote,collectionOriginal} from './native-reply.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const key=s=>typeof s==='string'&&/^[a-zA-Z0-9_.:+-]{1,160}$/.test(s);
const pending=()=>({status:'pending'});
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
function valid(s,deviceId){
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
function currentDelivery(s,snapshot,originalId){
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
  if(job?.status!=='sent'||job.event_kind!=='created'||job.id!==s.jobId||job.tenant_id!==s.tenantId||
    job.booking_id!==s.bookingId||job.booking_version!==s.bookingVersion||job.route_epoch!==s.routeEpoch||
    job.destination_id!==s.destinationId||job.chat_name!==s.chat||job.provider_task_id!==s.providerTaskId||
    job.submission_reference!==s.replyReference||job.submission_code!==s.displayCode||
    job.submission_date!==s.bookingDate||job.submission_time!==s.startTime||job.submission_sha256!==s.messageSha256)return null;
  if(!key(receipt?.nativeMessageId)||(originalId&&receipt.nativeMessageId!==originalId)||
    !['tenantId','roomId','deviceId','providerTaskId','jobId','messageSha256'].every(k=>receipt[k]===s[k]))return null;
  return receipt.nativeMessageId;
}

// Official device PNG endpoint only. Do not accept JSON, inline truncation,
// persistent media or an unbounded body. Full decoding and masking belong
// exclusively to the trusted in-process stage, never to a page or model.
async function readPng(response,screen){
  const max=8*1024*1024;
  const reader=response?.body?.getReader();
  if(!reader)throw Error('NO_FRAME');
  let buffer=new Uint8Array(0),length=0;
  try{
    const headers=response.headers;
    if(response.status!==200||headers.get('content-type')?.split(';')[0].toLowerCase()!=='image/png'||
       (headers.has('x-screenshot-saved')&&headers.get('x-screenshot-saved')!=='false')||
       headers.has('x-screenshot-id')||Number(headers.get('content-length'))>max)throw Error('BAD_FRAME');
    for(;;){
      const {done,value}=await reader.read();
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
    buffer.fill(0);await reader.cancel().catch(()=>{});throw error;
  }finally{reader.releaseLock();}
}

// Internal service capability only. No HTTP handler or recognition switch.
// claim consumes one operation. authorize must recheck the live lease, unique
// delivery, room binding, current authorization and still-pending version.
// stagePrivate must mask, restrict access and expire incomplete groups. Its
// receipt proves only collection, never delivery, consent or confirmation.
export async function collectNativePair(input,services,device){
  try{
    const s=Object.freeze({...input});
    if(!valid(s,device.id)||!['authorize','claim','stagePrivate'].every(k=>typeof services?.[k]==='function'))return pending();
    const started=device.now();
    let previousTime=started;
    const inBudget=()=>{
      const current=device.now();
      if(!Number.isFinite(current)||!Number.isFinite(started)||current<previousTime||current-started>120000)return false;
      previousTime=current;
      return true;
    };
    let originalId;
    const allowed=async()=>{
      if(!inBudget())return false;
      originalId=currentDelivery(s,await services.authorize(s),originalId);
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
    const before=await device.read();
    const target=collectionQuote(before,s);
    if(!target||await hash(new TextEncoder().encode(target.quoteText))!==s.messageSha256)return pending();
    const screen=before.device_context.screen_bounds;
    const sameScreen=state=>state?.device_context?.screen_bounds?.width===screen.width&&state.device_context.screen_bounds.height===screen.height;
    const sameQuote=state=>{
      const next=collectionQuote(state,s);
      return next&&next.quoteText===target.quoteText&&next.reply===target.reply&&
        next.point.x===target.point.x&&next.point.y===target.point.y&&
        ['left','top','right','bottom'].every(k=>next.prior?.[k]===target.prior?.[k]);
    };
    const capture=async(kind,verify,previous)=>{
      if(!await allowed())return null;
      const png=await readPng(await device.screenshot(),screen);
      try{
        const digest=await hash(png);
        if(digest===previous||!await idle())return null;
        const current=await device.read();
        if(!sameScreen(current)||!verify(current)||!await allowed())return null;
        const receipt=await services.stagePrivate({scope:s,operationId:s.operationId,kind,png});
        if(receipt?.redacted!==true||receipt.private!==true||receipt.sourceSha256!==digest||
          receipt.tenantId!==s.tenantId||receipt.roomId!==s.roomId||receipt.authorizationVersion!==s.authorizationVersion||
          receipt.operationId!==s.operationId||receipt.kind!==kind||!key(receipt.frameId))return null;
        return {digest,id:receipt.frameId};
      }finally{png.fill(0);}
    };
    const reply=await capture('reply',sameQuote);
    if(!reply||!await idle())return pending();
    // Recheck immediately before tapping. Staging can take long enough for
    // the list to move. A stale coordinate must never be used.
    const fresh=await device.read();
    if(!sameScreen(fresh)||!sameQuote(fresh)||!await allowed())return pending();
    await device.tap(target.point);
    if(!await idle())return pending();
    const after=await device.read(),matches=state=>collectionOriginal(state,s,target);
    if(!sameScreen(after)||!matches(after))return pending();
    const original=await capture('original',matches,reply.digest);
    if(!original||original.id===reply.id||!await allowed())return pending();
    return {status:'captured',operationId:s.operationId,replyFrameId:reply.id,originalFrameId:original.id};
  }catch{return pending();}
}
