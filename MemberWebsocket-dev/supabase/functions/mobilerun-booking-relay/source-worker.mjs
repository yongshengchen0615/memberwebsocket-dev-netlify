// Internal aid for the authenticated ordinary relay worker, never a public
// booking endpoint. Database chooses the configured route and reference,
// and independently rechecks the current job, receipt, route and lease.
import {relayHeading} from './display-reference.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';
const validScope=s=>validRelayDestination(s?.chat)&&s?.officialAccountId==null&&
  Boolean(relayHeading({eventKind:'created',replyReference:s?.reference}))&&
  Number.isSafeInteger(s?.remainingMs)&&s.remainingMs>0&&s.remainingMs<=45000;
const validDigest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
export function createLlmSourceCapture({call,phone,recordWitness,onDiagnostic,reader=/** @type {ReturnType<typeof import('./direct-line.mjs').createDirectLineReader>|ReturnType<typeof import('./vision-worker.mjs').createLineVision>|null} */(null)}){
  const observeWitness=reason=>{try{onDiagnostic?.({stage:'terminal_witness',reason});}catch{/* diagnostic delivery cannot change proof */}};
  return {
    async prepareSource(lease,job,reference,digest){
      if(!relayHeading({eventKind:'created',replyReference:reference})||!validDigest(digest))return false;
      return await call('prepare',lease,job,null,reference,digest)===true;
    },
    async sealSource(lease,job,task,terminalSource,snapshot){
      const read=()=>call('scope',lease,job,task,null,null);
      const row=await read();if(!validScope(row))return false;
      const scope=Object.freeze({chat:row.chat,references:Object.freeze([row.reference])});
      const current=async()=>{
        const fresh=await read();
        return validScope(fresh)&&fresh.chat===scope.chat&&
          fresh.reference===scope.references[0]?fresh:null;
      };
      // Capture only fresh, exact terminal evidence from the already authenticated
      // ordinary inspect GET. DB independently checks the same ongoing job and
      // prepared fingerprint. Failure leaves the original native path unchanged.
      let witnessed=null;
      if(typeof recordWitness==='function'){
        if(terminalSource?.chat===scope.chat&&terminalSource.reference==='TEST-'+job.replaceAll('-','').slice(0,16).toUpperCase()&&
          terminalSource.displayCode===scope.references[0].replaceAll('-','').slice(0,10)&&validDigest(terminalSource.messageSha256)){
          try{
            if(await current()){
              const expected=terminalSource.messageSha256;
              if(await recordWitness(lease,job,task,scope.references[0],expected,terminalSource.createdAt,terminalSource.finishedAt)===true)
                witnessed=expected;
              observeWitness(witnessed?'recorded':'rejected');
            }else observeWitness('scope_inactive');
          }
          catch{observeWitness('record_failed');}
        }else{
          const reason=!terminalSource?'proof_missing':terminalSource.chat!==scope.chat?'chat_mismatch':
            terminalSource.reference!=='TEST-'+job.replaceAll('-','').slice(0,16).toUpperCase()?'transport_reference_mismatch':
            terminalSource.displayCode!==scope.references[0].replaceAll('-','').slice(0,10)?'booking_code_mismatch':'digest_invalid';
          try{onDiagnostic?.({stage:'terminal_scope_detail',reason});}catch{/* diagnostic delivery cannot change proof */}
          observeWitness('unavailable');
        }
      }
      const observed=witnessed?Object.freeze({...scope,sourceTaskId:task,expectedMessageSha256:witnessed}):scope;
      if(reader&&(!witnessed||snapshot?.phase!=='owned'||snapshot.externalReadyOwner!==false))return false;
      const authorize=async()=>Boolean(await current()),reserve=async()=>(await current())?.remainingMs??null;
      const evidence=reader?await reader.sent({scope:observed,authorize,reserve,handoff:true}):
        await phone.verifySentConversationContinuity(observed,authorize,reserve);
      if(witnessed&&evidence?.messageSha256!==witnessed)return false;
      if(evidence?.reference!==scope.references[0]||!validDigest(evidence.messageSha256)||!validDigest(evidence.conversationSha256)||!await current())return false;
      return await call('seal',lease,job,task,evidence.reference,evidence.messageSha256,evidence.conversationSha256)===true;
    }
  };
}

// A sent job with a genuine pre-submit receipt can recover a missing native
// seal on a fresh idle lease. The DB chooses the job; the original provider
// task is re-read, never replayed. No booking or notification mutation here.
const recoveryUuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(x);
const validNavigation=id=>typeof id==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(id);
const recoveryScope=s=>recoveryUuid(s?.jobId)&&typeof s.taskId==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(s.taskId)&&
  validRelayDestination(s.chat)&&Boolean(relayHeading({eventKind:'created',replyReference:s.reference}))&&
  s.transportReference==='TEST-'+s.jobId.replaceAll('-','').slice(0,16).toUpperCase()&&
  Number.isSafeInteger(s.remainingMs)&&s.remainingMs>0&&s.remainingMs<=45000&&
  /^\d{4}-\d{2}-\d{2}$/.test(s.bookingDate??'')&&/^\d{2}:\d{2}$/.test(s.startTime??'')&&
  typeof s.jobCreatedAt==='string'&&typeof s.jobSentAt==='string'&&Number.isFinite(Date.parse(s.jobCreatedAt))&&Number.isFinite(Date.parse(s.jobSentAt))&&
  (s.navTaskId==null||validNavigation(s.navTaskId)&&s.navTaskId!==s.taskId&&s.terminalWitness===true&&s.canNavigate===true)&&
  (s.clockRecheck!==true||s.terminalWitness===false&&s.terminalObservedAt===null)&&
  (s.terminalWitness!==true||typeof s.terminalObservedAt==='string'&&Number.isFinite(Date.parse(s.terminalObservedAt)));
export function createLlmPreparedRecovery({call,phone,ownerId,onDiagnostic,reader=/** @type {ReturnType<typeof import('./direct-line.mjs').createDirectLineReader>|ReturnType<typeof import('./vision-worker.mjs').createLineVision>|null} */(null)}){
  const note=reason=>{try{onDiagnostic?.({stage:'prepared_recovery',reason});}catch{/* diagnostic delivery cannot change proof */}return null;};
  const configured=typeof ownerId==='string'&&Boolean(ownerId.trim())&&ownerId.length<=200;
  return {
    async pending(lease){try{return configured&&await call('pending',lease)===true;}catch{return false;}},
    async tick({lease,snapshot,device}){
      if(!configured||snapshot?.phase!=='owned'||snapshot.enabled!==true||snapshot.queued!==0||snapshot.active||device?.state!=='ready'||device.busy!==false)return null;
      if(reader&&snapshot.externalReadyOwner!==false)return null;
      let submittingNavigation=false;
      try{
        const row=await call('claim',lease);if(row==null)return null;if(!recoveryScope(row))return note('claim_invalid');
        const fixed=Object.freeze({...row});
        const current=async()=>{
          const s=await call('scope',lease,fixed.jobId);
          return recoveryScope(s)&&['jobId','taskId','chat','reference','transportReference','bookingDate','startTime','jobCreatedAt','jobSentAt','clockRecheck','terminalWitness','terminalObservedAt','navTaskId','canNavigate'].every(k=>s[k]===fixed[k])?s:null;
        };
        const authorize=async()=>Boolean(await current());
        if(!await authorize())return note('scope_inactive');
        const original=await phone.readProviderSubmissionCorroboration({taskId:fixed.taskId,ownerId,destination:fixed.chat,
          reference:fixed.transportReference,replyReference:fixed.reference,bookingDate:fixed.bookingDate,startTime:fixed.startTime,
          jobCreatedAt:fixed.jobCreatedAt,jobSentAt:fixed.jobSentAt,clockRecheck:fixed.clockRecheck===true,terminalWitness:fixed.terminalWitness===true,terminalObservedAt:fixed.terminalObservedAt},authorize);
        if(original?.reference!==fixed.reference||!validDigest(original.messageSha256))return note('provider_rejected');
        if(!await authorize())return note('scope_inactive');
        const canNavigate=fixed.canNavigate===true&&fixed.terminalWitness===true&&snapshot.externalReadyOwner!==true;
        const reserve=async()=>(await current())?.remainingMs??null;
        const navScope={chat:fixed.chat,ownerId,taskId:fixed.navTaskId,recoverOriginal:true};
        if(fixed.navTaskId!=null){
          if(!canNavigate)return note('navigation_inactive');
          const status=await phone.inspectConfiguredNavigation(navScope,authorize);
          if(status?.state==='running')return 'llm_recovery_navigation_wait';
          if(status?.state!=='ready'){
            await call('discard_navigation',lease,fixed.jobId,fixed.navTaskId);
            return note('navigation_rejected');
          }
          if(!await authorize()||await call('complete_navigation',lease,fixed.jobId,fixed.navTaskId)!==true)
            return note('navigation_inactive');
        }
        // Never reuse the pre-navigation view, the provider's navigation
        // result or a prior lease as original evidence. Every tick checks
        // the witnessed delivery and the current authorized assignment.
        const allowConfiguredNavigation=canNavigate&&fixed.navTaskId==null;
        const scope=Object.freeze({chat:fixed.chat,references:Object.freeze([fixed.reference]),
          sourceTaskId:fixed.taskId,expectedMessageSha256:original.messageSha256,allowConfiguredNavigation});
        if(reader&&fixed.terminalWitness!==true)return note('provider_rejected');
        const evidence=reader?await reader.sent({scope,authorize,reserve,handoff:fixed.navTaskId!=null}):
          await phone.verifySentConversationContinuity(scope,authorize,reserve);
        if(evidence==='configured_navigation_required'&&allowConfiguredNavigation){
          // Persist intent before the only POST. A lost task id must never
          // make another lease send the same navigation again.
          if(!await authorize()||await call('reserve_navigation',lease,fixed.jobId)!==true)
            return note('navigation_inactive');
          submittingNavigation=true;
          const id=await phone.submitConfiguredNavigation(navScope,authorize,reserve);
          if(!validNavigation(id)||id===fixed.taskId||await call('bind_navigation',lease,fixed.jobId,id)!==true){
            note('navigation_unbound');return 'llm_recovery_navigation_uncertain';
          }
          note('navigation_bound');return 'llm_recovery_navigation_submitted';
        }
        if(evidence?.reference!==fixed.reference||evidence.messageSha256!==original.messageSha256||!validDigest(evidence.conversationSha256))return note(reader?'reader_rejected':'native_rejected');
        if(!await authorize())return note('scope_inactive');
        if(await call('seal',lease,fixed.jobId,fixed.taskId,fixed.reference,evidence.messageSha256,evidence.conversationSha256)!==true)return note('seal_rejected');
        note('sealed');return 'llm_source_recovered';
      }catch{
        if(submittingNavigation){note('navigation_uncertain');return 'llm_recovery_navigation_uncertain';}
        return note('worker_failed');
      }
    }
  };
}


// No recovery, UI, or booking action: the idle signed worker may inspect
// one server-selected already-completed task solely for closed diagnostics.
const diagnosticFields=['jobId','claimId','taskId','jobCreatedAt','jobSentAt'];
const diagnosticScope=x=>recoveryUuid(x?.jobId)&&recoveryUuid(x?.claimId)&&
  typeof x.taskId==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(x.taskId)&&
  typeof x.jobCreatedAt==='string'&&typeof x.jobSentAt==='string'&&
  Number.isFinite(Date.parse(x.jobCreatedAt))&&Number.isFinite(Date.parse(x.jobSentAt));
export function createLlmExhaustedDiagnostic({call,phone,ownerId}){
  return async()=>{
    if(typeof ownerId!=='string'||!ownerId.trim()||ownerId.length>200)return false;
    try{
      const row=await call('claim');if(!diagnosticScope(row))return false;
      const fixed=Object.freeze(Object.fromEntries(diagnosticFields.map(key=>[key,row[key]])));
      const authorize=async()=>{
        const fresh=await call('scope',fixed.jobId,fixed.claimId);
        return diagnosticScope(fresh)&&diagnosticFields.every(key=>fresh[key]===fixed[key]);
      };
      return await phone.diagnoseCompletedTaskTime(fixed,ownerId,authorize)===true;
    }catch{return false;}
  };
}
