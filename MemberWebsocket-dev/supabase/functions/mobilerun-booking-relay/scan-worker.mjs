// Two-phase future-only semantic scan, isolated from ordinary sends. The
// database chooses the exact sealed source under the shared live lease.
// The direct provider read is bound before waiting for its callback.
// A verified decision is bound and finished under the resumed lease.
import {readRoom} from './room-scan.mjs';
import {relayHeading,relayTextSha256} from './display-reference.mjs';
import {nativeSemanticModelTask} from './llm-reply-classifier.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const taskId=/^[A-Za-z0-9-]{1,100}$/;
const digest=/^[a-f0-9]{64}$/;
const valid=s=>uuid.test(s?.scanId??'')&&validRelayDestination(s?.chat)&&Boolean(relayHeading({eventKind:'created',replyReference:s?.reference}))&&
 s?.officialAccountId==null&&digest.test(s?.conversationSha256??'')&&
 (s.status==='claimed'&&s.taskId===null&&(s.navTaskId==null||taskId.test(s.navTaskId))||
 s.status==='navigating'&&s.taskId===null&&taskId.test(s.navTaskId??'')||
 s.status==='running'&&taskId.test(s.taskId??'')&&(s.navTaskId==null||taskId.test(s.navTaskId)))&&
 typeof s.expiresAt==='string'&&Number.isFinite(Date.parse(s.expiresAt))&&
 Number.isSafeInteger(s.remainingMs)&&s.remainingMs>0&&s.remainingMs<=45000;
const same=(a,b)=>valid(b)&&['scanId','chat','reference','status','taskId','navTaskId','expiresAt','conversationSha256'].every(key=>a[key]===b[key]);
export function createLlmScanRunner({call,warmDesk=/** @type {((lease:string)=>Promise<void>)|null} */(null),roomCall=/** @type {Function|null} */(null),phone,ownerId,dispatchNotice,reader=/** @type {ReturnType<typeof import('./direct-line.mjs').createDirectLineReader>|ReturnType<typeof import('./vision-worker.mjs').createLineVision>|null} */(null)}){
  const configured=typeof ownerId==='string'&&Boolean(ownerId.trim())&&ownerId.length<=200;
  const rpc=(action,lease,scan=null,task=null,intent=null,rh=null,mh=null,ch=null)=>call(action,lease,scan,task,intent,rh,mh,ch);
  return {
    async pending(lease){return configured&&await rpc('pending',lease)===true;},
    async tick({lease,snapshot,device}){
      if(!configured||snapshot?.phase!=='owned'||snapshot.enabled!==true||snapshot.queued!==0||snapshot.active||
        device?.state!=='ready'||device.busy!==false)return null;
      let row=null,claimed=false,submissionAttempted=false;
      try{
        if(roomCall&&reader?.kind==='mobilerun'){
          if(snapshot.externalReadyOwner!==false)return null;
          const batch=await roomCall('take',lease,null,null,null);
          if(batch?.legacy!==true)return await readRoom({row:batch,call:roomCall,lease,reader,ownerId,phone,dispatchNotice,warmDesk});
        }
        row=await rpc('scope',lease);
        // A rolling upgrade may resume an existing single task only.
        if(roomCall&&row===null)return null;
        if(row!==null&&!valid(row))return null;
        if(reader&&snapshot.externalReadyOwner!==false&&row?.status!=='running')return null;
        if(row===null){row=await rpc('claim',lease);claimed=true;if(!valid(row)||row.status!=='claimed')return null;}
        else if(!['running','navigating'].includes(row.status))return null;
        let fixed=Object.freeze({...row});
        const scope=Object.freeze({chat:fixed.chat,references:Object.freeze([fixed.reference]),conversationSha256:fixed.conversationSha256});
        const current=async()=>{
          const fresh=await rpc('scope',lease,fixed.scanId);
          return same(fixed,fresh)?fresh:null;
        };
        const authorize=async()=>Boolean(await current());
        const reserve=async()=>(await current())?.remainingMs??null;
        const discard=()=>rpc('discard',lease,fixed.scanId,fixed.status==='navigating'?fixed.navTaskId:fixed.taskId);
        async function confirm(task,hash,proof){
          const accepted=await rpc('finish',lease,fixed.scanId,task,'confirmed',hash,proof.messageSha256,proof.conversationSha256);
          // A definite rejection must not keep the device re-reading and
          // tapping this same quote. An uncertain transport still reconciles.
          if(accepted===false)await discard();
          if(accepted!==true)return null;
          // Dispatch only after the canonical transaction commits. Failure of
          // this hint leaves the existing durable notification outbox intact.
          try{await dispatchNotice?.();}catch{/* durable scheduler recovers */}
          return 'llm_scan_confirmed';
        }
        // Decision digests are not pollable provider task IDs. Never
        // recreate a result if the earlier finish was interrupted.
        if(fixed.status==='running'&&/^(?:vision|direct)-/.test(fixed.taskId)){await discard();return null;}
        const useReader=reader&&fixed.status!=='running';
        const direct=useReader&&reader.kind==='mobilerun';
        const navScope=()=>({chat:fixed.chat,ownerId,taskId:fixed.navTaskId,...(useReader?{recoverOriginal:true}:{})});
        if(fixed.status==='navigating'&&!direct){
          const result=await phone.inspectConfiguredNavigation(navScope(),authorize);
          if(result?.state==='running')return 'llm_navigation_wait';
          if(result?.state!=='ready'){await discard();return null;}
        }
        const decision=useReader?await reader.reply({fixed,ownerId,lease,authorize,reserve}):null;
        if(decision==='direct_wait')return 'llm_navigation_wait';
        const rows=useReader?null:await phone.observeConfiguredReplyCandidates(scope,authorize);
        if((decision==='configured_navigation_required'||rows===false)&&claimed&&fixed.navTaskId==null&&snapshot.externalReadyOwner!==true){
          submissionAttempted=true;
          const task=direct
            ?await phone.submitDirectRead({chat:fixed.chat,scanId:fixed.scanId,ownerId,reference:fixed.reference},authorize,reserve)
            :await phone.submitConfiguredNavigation(navScope(),authorize,reserve);
          if(!taskId.test(task??'')||await rpc('bind_navigation',lease,fixed.scanId,task)!==true)return 'llm_navigation_uncertain';
          return 'llm_navigation_submitted';
        }
        if(useReader?decision?.reference!==fixed.reference:!Array.isArray(rows)){await discard();return null;}
        if(fixed.status==='navigating'){
          // Only a recorded terminal task can resume the local claim. The
          // next steps still require evidence for the exact original.
          const resumed=await rpc('complete_navigation',lease,fixed.scanId,fixed.navTaskId);
          if(!valid(resumed)||resumed.status!=='claimed'||resumed.navTaskId!==fixed.navTaskId||
            ['scanId','chat','reference','expiresAt','conversationSha256'].some(k=>resumed[k]!==fixed[k]))return null;
          fixed=Object.freeze({...resumed});claimed=true;
        }
        if(useReader){
          const {task,intent,replySha256,messageSha256,conversationSha256}=decision;
          if(!claimed||!['confirmed','not_confirmed','uncertain'].includes(intent)||!(direct?/^direct-[0-9a-f]{64}$/:/^vision-[0-9a-f]{64}$/).test(task)||
             !digest.test(replySha256)||!digest.test(messageSha256)||conversationSha256!==fixed.conversationSha256||
             !await authorize()){await discard();return null;}
          submissionAttempted=true;
          if(await rpc('bind',lease,fixed.scanId,task,null,replySha256)!==true)return 'llm_scan_uncertain';
          fixed=Object.freeze({...fixed,status:'running',taskId:task});
          if(!await authorize())return null;
          if(intent!=='confirmed'){
            await rpc('finish',lease,fixed.scanId,task,intent,replySha256);
            return null;
          }
          return await confirm(task,replySha256,decision);
        }
        if(rows.length!==1||rows[0]?.reference!==fixed.reference||
          rows[0].source!=='native_quote_preview'||!nativeSemanticModelTask(fixed.reference,rows[0].replyText)){
          await discard();return null;
        }
        const replyText=rows[0].replyText,replySha256=await relayTextSha256(replyText);
        const modelScope={reference:fixed.reference,replyText,ownerId,taskId:fixed.taskId};
        const verifyEvidence=async()=>{
          const evidence=await phone.verifyReplyConversationContinuity({...scope,replyText},authorize,reserve);
          return evidence?.reference===fixed.reference&&evidence.replySha256===replySha256&&
            evidence.conversationSha256===fixed.conversationSha256&&digest.test(evidence.messageSha256??'')&&await authorize()
            ?evidence:null;
        };
        if(claimed){
          // Only the exact reply from the same independently verified native
          // conversation may enter the model. Do not jump away from an
          // offscreen quote until after the model task is interpreted; the
          // original is still mandatory for the later canonical write.
          const observed=await phone.verifyReplyObservationContinuity({...scope,replyText},authorize,reserve);
          if(observed?.reference!==fixed.reference||observed.replySha256!==replySha256||
            observed.conversationSha256!==fixed.conversationSha256||!await authorize()){
            await discard();return null;
          }
          submissionAttempted=true;
          const task=await phone.submitSemanticModel(modelScope,authorize,reserve);
          if(!taskId.test(task??'')||await rpc('bind',lease,fixed.scanId,task,null,replySha256)!==true)
            return 'llm_scan_uncertain';
          return 'llm_scan_submitted';
        }
        const result=await phone.inspectSemanticModel(modelScope,authorize);
        if(!result||result.state==='running')return 'llm_scan_wait';
        if(result.state!=='completed'||result.bookingCode!==fixed.reference.replaceAll('-','').slice(0,10)||result.replySha256!==replySha256){await discard();return null;}
        if(result.intent!=='confirmed'){
          if(['not_confirmed','uncertain'].includes(result.intent))
            await rpc('finish',lease,fixed.scanId,fixed.taskId,result.intent,replySha256);
          else await discard();
          return null;
        }
        const evidence=await verifyEvidence();
        if(!evidence){
          await discard();return null;
        }
        return await confirm(fixed.taskId,replySha256,evidence);
      }catch{
        // An ambiguous POST/record or finalization is never replayed from
        // this lease. A bound task may be reconciled next tick; unbound
        // claims expire and cooldown prevents another submission.
        return submissionAttempted?'llm_scan_uncertain':row?.status==='running'?'llm_scan_wait':null;
      }
    }
  };
}
