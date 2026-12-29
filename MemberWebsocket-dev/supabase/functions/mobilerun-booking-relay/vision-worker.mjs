// TEST screenshot lane. Only the already authenticated sender or a live scan
// may request pixels. Images and model text stay local to this one invocation.
import {captureLineScreenshot} from './line-screenshot.mjs';
import {readGptLineScreenshot} from './gpt-vision.mjs';
import {relayTextSha256} from './display-reference.mjs';

const diagnostics=new Set(['vision_quota','vision_rate_limited','vision_timeout','vision_rejected','vision_unauthorized',
  'vision_forbidden','vision_unconfigured','vision_unavailable','vision_model_unavailable',
  'RELAY_SCREENSHOT_TIMEOUT','RELAY_SCREENSHOT_INVALID','RELAY_SCREENSHOT_UNAVAILABLE']);
const codeOf=reference=>reference.replaceAll('-','').slice(0,10);
const digest=value=>typeof value==='string'&&/^[0-9a-f]{64}$/.test(value);

export function createLineVision({phone,key,deviceId,apiKey,origin,onDiagnostic,capture=captureLineScreenshot,read=readGptLineScreenshot}){
  const note=reason=>{try{onDiagnostic?.({stage:'screenshot',reason});}catch{/* no effect on acceptance */}return null;};
  // Separate domain from any legacy accessibility-based room proof. The
  // message digest comes from the authenticated task, never OCR or the model.
  const identity=(title,reference,code,message)=>relayTextSha256(JSON.stringify([
    'line-screenshot-v1',deviceId,title,reference,code,message
  ]));
  async function observe({chat,authorize,reserve,handoff,canNavigate}){
    const begin=performance.now(),initial=await reserve();
    if(!Number.isSafeInteger(initial)||initial<12000||initial>45000)return note('budget_low');
    // Reserve time for the final device check and the durable database transition.
    const budget=cap=>Math.min(cap,Math.floor(begin+initial-performance.now()-6000));
    const idle=()=>phone.verifyVisionIdle(authorize,budget(2000));
    if(!await idle())return note('device_unavailable');
    let blocked='foreground_unknown';
    const hint=await phone.visionForeground(authorize,budget(2000),chat,reason=>{blocked=reason;},handoff);
    const missing=hint===null||hint?.state==='unknown_room';
    // Never send another tenant's chat to the model. A filtered read can
    // omit the header. Only an authenticated, just-completed handoff can
    // stand in for that missing hint. The image must still match below.
    if(canNavigate&&(hint?.state==='launcher'||hint?.state==='different_room'||
       missing&&!handoff)){
      if(!await idle())return note('device_unavailable');
      const ms=await reserve();
      // The one-shot navigation reservation precedes a 15s POST plus 5s
      // for binding. Do not consume it on an already short lease.
      if(!Number.isSafeInteger(ms)||ms<22000||budget(45000)<16000)return note('budget_low');
      return 'configured_navigation_required';
    }
    if(hint?.state!=='line'&&!(missing&&handoff))return note(blocked);
    if(!await authorize()||budget(6000)<1000)return note('scope_inactive');
    const keyboardTopRatio=hint?.keyboardTopRatio??(hint?.keyboardVisible?0.55:undefined);
    const image=await capture({key,deviceId,timeoutMs:budget(6000),privacyCrop:true,keyboardTopRatio});
    if(!await idle())return note('device_unavailable');
    const remaining=await reserve();
    if(!Number.isSafeInteger(remaining)||remaining>45000)return note('scope_inactive');
    const timeoutMs=Math.min(remaining-6000,budget(15000));
    if(timeoutMs<2000)return note('budget_low');
    const result=await read({apiKey,imageUrl:image.dataUrl,timeoutMs});
    if(!await idle())return note('device_unavailable');
    if(result.screen!=='chat'||result.chatTitle!==chat)return note('room_unverified');
    note(result.keyboardVisible?'read_with_keyboard':'read');
    return result;
  }
  const failed=e=>note(diagnostics.has(e?.message)?e.message:'read_failed');
  return {
    async sent({scope,authorize,reserve,handoff=false}){
      try{
        const {chat,references:[reference],expectedMessageSha256:messageSha256}=scope;
        if(!digest(messageSha256))return note('receipt_missing');
        const page=await observe({chat,authorize,reserve,handoff,canNavigate:scope.allowConfiguredNavigation===true});
        if(!page||page==='configured_navigation_required')return page;
        const visible=page.observations.filter(o=>o.bookingCode===codeOf(reference));
        const sent=visible.filter(o=>o.source==='outgoing_original');
        // LINE can push the long original offscreen when a new reply arrives.
        // A unique native citation can locate the already witnessed original.
        const [anchor]=sent.length?sent:visible.filter(o=>o.source==='incoming_quote');
        if(sent.length>1||!anchor||(!sent.length&&visible.length!==1))return note('original_unverified');
        return {reference,messageSha256,conversationSha256:await identity(page.chatTitle,reference,anchor.bookingCode,messageSha256)};
      }catch(e){return failed(e);}
    },
    async reply({fixed,ownerId,lease,authorize,reserve}){
      try{
        const {reference,chat,scanId,conversationSha256}=fixed;
        if(!await authorize())return note('scope_inactive');
        const s=await origin(lease,scanId);
        if(!s||s.reference!==reference||s.chat!==chat||s.terminalWitness!==true||
          s.transportReference!=='TEST-'+s.jobId.replaceAll('-','').slice(0,16).toUpperCase())return note('receipt_missing');
        if((await reserve()??0)<16000)return note('budget_low');
        const receipt=await phone.readProviderSubmissionCorroboration({taskId:s.taskId,ownerId,destination:chat,
          reference:s.transportReference,replyReference:reference,bookingDate:s.bookingDate,startTime:s.startTime,
          jobCreatedAt:s.jobCreatedAt,jobSentAt:s.jobSentAt,terminalWitness:true,terminalObservedAt:s.terminalObservedAt},authorize);
        if(receipt?.reference!==reference||!digest(receipt.messageSha256)||
           await identity(chat,reference,codeOf(reference),receipt.messageSha256)!==conversationSha256)return note('receipt_mismatch');
        const page=await observe({chat,authorize,reserve,handoff:fixed.status==='navigating',canNavigate:fixed.navTaskId==null});
        if(!page||page==='configured_navigation_required')return page;
        const replies=page.observations.filter(o=>o.source==='incoming_quote'&&o.bookingCode===codeOf(reference));
        if(replies.length!==1||page.observations.filter(o=>o.source==='outgoing_original'&&o.bookingCode===codeOf(reference)).length>1)
          return note('quote_not_unique');
        const [reply]=replies;
        const room=await identity(page.chatTitle,reference,reply.bookingCode,receipt.messageSha256);
        if(room!==conversationSha256||!await authorize())return note('scope_inactive');
        return {reference,intent:reply.intent,replySha256:await relayTextSha256(reply.replyText),
          task:'vision-'+await relayTextSha256(page.responseId),messageSha256:receipt.messageSha256,conversationSha256:room};
      }catch(e){return failed(e);}
    }
  };
}
