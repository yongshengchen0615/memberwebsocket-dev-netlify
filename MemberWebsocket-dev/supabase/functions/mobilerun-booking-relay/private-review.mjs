import {relayTextSha256} from './display-reference.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';
import {manualQuoteChoices,manualOriginalBand} from './native-reply.mjs';
import {readPng} from './native-pair.mjs';
import {privateCrop} from './private-crop.mjs';

const uuid=value=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const sameBox=(a,b)=>a&&b&&['left','right','top','bottom'].every(k=>a[k]===b[k]);

function validScope(s,permit){
  return s?.tenantId===permit.tenantId&&s.jobId===permit.jobId&&
    [s.replyReference,s.bookingId,s.routeEpoch,s.destinationId].every(uuid)&&validRelayDestination(s.chat)&&
    [s.providerTaskId,s.bookingVersion,s.bookingDate,s.startTime].every(x=>typeof x==='string'&&x.length>0&&x.length<=200)&&
    /^[a-f0-9]{64}$/.test(s.messageSha256)&&
    (s.displayCode===s.replyReference||s.displayCode===s.replyReference.replaceAll('-','').slice(0,10));
}

// Reject textured backgrounds, blank frames, and text touching the vertical
// limits. Only one foreground band on a plain background is admissible.
// This is a crop safeguard, not OCR and never evidence of delivery.
function isolatedBand(image){
  if(!image)return false;
  const pixels=atob(image.rgb),stride=image.width*3;
  let first=-1,last=-1;
  for(let y=0;y<image.height;y++){
    let ink=0;
    for(let i=y*stride;i<(y+1)*stride;i++){
      if(Math.abs(pixels.charCodeAt(i)-pixels.charCodeAt(i%3))>12)ink++;
    }
    if(ink>0){
      if(y<2||y>=image.height-2||last>=0&&y-last>3)return false;
      if(first<0)first=y;
      last=y;
    }
  }
  return first>=2&&last-first>=6;
}

// A new, explicit TEST permit authorizes at most one bounded observation
// from an already owned idle device. It is not a scan, receipt or event ID.
// The closed result tells the private caller only whether a pair was saved.
export async function collectPrivateReview({permitText,operationId,execute,release},device){
  let permit,lease;
  try{
    if(!uuid(operationId)||typeof permitText!=='string'||permitText.length>512)return false;
    permit=JSON.parse(permitText);
    const {tenantId,jobId,expiresAt}=permit;
    const left=expiresAt-Date.now();
    if(!uuid(tenantId)||!uuid(jobId)||permit.operationId!==operationId||
       !Number.isSafeInteger(expiresAt)||left<=0||left>120000)return false;
    const signal=AbortSignal.timeout(Math.min(left,32000));
    const check=()=>{signal.throwIfAborted();if(Date.now()>=expiresAt)throw Error('EXPIRED');};
    const call=async(action,pair)=>{
      check();
      const args={p_action:action,p_tenant:tenantId,p_job:jobId};
      if(action!=='inspect')args.p_operation=operationId;
      if(action!=='begin')args.p_lease=lease;
      if(pair)args.p_pair=pair;
      return await execute(args,signal);
    };
    lease=await call('begin');
    if(!uuid(lease))return false;
    const scope=await call('inspect');
    if(!validScope(scope,permit))return false;
    const authorize=async()=>{
      const live=await call('inspect');
      check();
      if(!live||!Object.keys(scope).every(k=>live[k]===scope[k]))throw Error('STALE');
    };
    const read=async()=>{
      await authorize();
      const row=await device.status({signal});
      if(row?.id!==device.id||row.platform!=='android'||row.state!=='ready'||
        (row.activeTaskId!==null&&row.activeTaskId!==''))throw Error('NOT_IDLE');
      await authorize();
      return await device.read({signal});
    };
    const before=await read();
    const screen=before?.device_context?.screen_bounds;
    let target,pair;
    for(const choice of manualQuoteChoices(before,scope)){
      if(await relayTextSha256(choice.quoteText)!==scope.messageSha256)return false;
      // An exact re-read is indistinguishable from a second identical reply.
      // Never add coordinates, a clock, a guessed native ID or a frame hash.
      const observationSha256=await relayTextSha256(JSON.stringify(['manual-v1',tenantId,jobId,scope.destinationId,
        scope.routeEpoch,scope.bookingVersion,scope.messageSha256,choice.reply]));
      const claim=await call('claim',{scope,observationSha256});
      if(claim==='duplicate')continue;
      if(claim!==true)return false;
      target=choice;pair={scope,observationSha256};break;
    }
    if(!target)return false;
    const sameScreen=state=>state?.device_context?.screen_bounds?.width===screen.width&&
      state.device_context.screen_bounds.height===screen.height;
    const sameTarget=state=>sameScreen(state)&&manualQuoteChoices(state,scope).some(c=>
      c.reply===target.reply&&c.quoteText===target.quoteText&&sameBox(c.box,target.box)&&sameBox(c.quoteBox,target.quoteBox)&&
      c.point.x===target.point.x&&c.point.y===target.point.y&&
      (c.prior||target.prior?sameBox(c.prior,target.prior):true));
    let source;
    const capture=async(box,verify)=>{
      await authorize();
      const bytes=await readPng(await device.screenshot({signal}),screen,signal);
      try{
        const current=await hash(bytes);
        if(current===source||!await verify(await read()))return null;
        source=current;
        const image=await privateCrop(bytes,screen,box,signal);
        return isolatedBand(image)?image:null;
      }finally{bytes.fill(0);}
    };
    if(!sameTarget(await read()))return false;
    const first=await capture(target.box,sameTarget);
    if(!first||!sameTarget(await read()))return false;
    await authorize();
    await device.tap(target.point,{signal});
    const after=await read();
    const band=sameScreen(after)&&await manualOriginalBand(after,scope,target);
    if(!band)return false;
    const second=await capture(band,async state=>sameScreen(state)&&
      sameBox(await manualOriginalBand(state,scope,target),band));
    if(!second||first.rgb===second.rgb)return false;
    await authorize();
    return await call('store',{...pair,first,second})===true;
  }catch{return false;}
  finally{
    if(uuid(lease)){
      try{await release(permit.tenantId,lease);}catch{/* bounded database lease expires */}
    }
  }
}
