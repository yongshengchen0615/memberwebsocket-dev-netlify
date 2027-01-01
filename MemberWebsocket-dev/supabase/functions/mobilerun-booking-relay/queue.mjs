import {relayHeading,relayTextSha256} from './display-reference.mjs';
import '../../../booking-copy-text.js';
import {replyWorkerTick} from './reply.mjs';

export function formatRelayBooking(booking,{allowContact=false,allowNotes=false,ordinaryFormat=false,frontdeskFormat=false}={}) {
  const people=booking?.participants;
  if(!Array.isArray(people)||!Number.isInteger(booking.partySize)||booking.partySize<1||
    people.length!==booking.partySize||people.some((p,i)=>p?.position!==i+1||!p.items?.length)||
    !/^\d{4}-\d{2}-\d{2}$/.test(booking.bookingDate??'')||
    !/^\d{2}:\d{2}$/.test(booking.startTime??'')||!/^TEST-[A-F0-9]{8,16}$/.test(booking.reference??'')) {
    throw Error('RELAY_INCOMPLETE_BOOKING');
  }
  if(ordinaryFormat&&(!allowContact||!booking.name?.trim()||!booking.phone?.trim())) {
    throw Error('RELAY_ACCEPTANCE_CONTACT_REQUIRED');
  }
  const heading=relayHeading(booking);
  if(heading===null)throw Error('RELAY_INCOMPLETE_BOOKING');
  const sanitized={...booking,
    name:allowContact?booking.name:'（姓名未轉傳）',
    phone:allowContact?booking.phone:'',
    adminNote:allowNotes&&!ordinaryFormat?booking.adminNote:'',
    participants:people.map(p=>({...p,memberNote:allowNotes&&!ordinaryFormat?p.memberNote:''})),
  };
  const text=globalThis.BookingCopyText.formatClipboard(sanitized,{includePhone:allowContact});
  const frontdeskText=text.replace(/^日期：([^\n]+)\n時間：/,'預約日期：$1\n預約時間：');
  return heading+(frontdeskFormat?frontdeskText:text);
}

// Freeze the exact #895 input before handing it to the phone. It identifies
// submitted content only, never delivery, the native room or a confirmation.
async function submissionFingerprint(entry,body,queue,lease) {
  const {booking,bookingId,destination,eventKind}=entry;
  if(typeof queue.capturePermit!=='function'||entry.dispatchLease!==lease||!entry.id||
    entry.frontdeskFormat!==true||entry.ordinaryFormat!==true||eventKind!=='created'||
    booking.eventKind!==eventKind||!bookingId||!destination)return null;
  const {replyReference,bookingDate,startTime}=booking;
  const heading=relayHeading(booking);
  const displayCode=heading?.match(/^預約識別碼：([0-9a-f]{10})\n\n$/)?.[1];
  if(!displayCode||!body.startsWith(heading+'預約日期：'+bookingDate+'\n預約時間：'+startTime+'\n'))return null;
  // Resolve authority per claimed job before hashing. Never attach it to the phone entry.
  const capturePermit=await queue.capturePermit(lease,entry.id);
  if(typeof capturePermit!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(capturePermit))return null;
  const messageSha256=await relayTextSha256(body);
  return {bookingId,destination,eventKind,replyReference,displayCode,bookingDate,startTime,messageSha256,capturePermit};
}

export function classifyRelayTask(job,task) {
  if(task?.terminal!==true)return 'wait';
  if(task.receiptEvent!==undefined&&task.receiptEvent!==job.eventKind)return 'review';
  const o=task.output;
  return task.status==='completed'&&task.succeeded!==false&&o?.outcome==='sent_observed'&&
    o.chat===job.destination&&o.reference===job.reference?'sent':'review';
}

export function relayTaskReviewReason(job,task) {
  if(classifyRelayTask(job,task)!=='review')return null;
  const output=task?.output;
  if(task?.status!=='completed'||task.succeeded===false||output?.chat!==job.destination||output?.reference!==job.reference) {
    return 'uncertain';
  }
  return ['chat_not_found','chat_ambiguous','login_required'].includes(output.outcome)?output.outcome:'uncertain';
}

// Only fixed labels leave this function. The provider result can contain booking data.
export function relayReceiptDiagnostic(job,task) {
  if(classifyRelayTask(job,task)!=='review')return null;
  if(task.status!=='completed'||task.succeeded===false)return 'provider_not_completed';
  const output=task.output;
  if(!output||typeof output!=='object'||Array.isArray(output))return 'result_missing';
  if(output.chat!==job.destination)return 'chat_mismatch';
  if(output.reference!==job.reference)return 'reference_mismatch';
  switch(output.outcome){
    case 'uncertain': return 'message_not_verified';
    case 'chat_not_found': return 'chat_not_found';
    case 'chat_ambiguous': return 'chat_ambiguous';
    case 'login_required': return 'login_required';
    default: return 'unknown_outcome';
  }
}

export function nextRelayAction({device,queued,active,idleGraceElapsed=false,ownsDevice=false}) {
  if(active?.state==='submitting')return active.expired?'review':'wait';
  if(active?.state==='running')return active.taskId?(active.checkDue===false?'wait':'inspect'):'review';
  if(active||!Number.isInteger(queued)||queued<0||!device)return 'wait';
  if(device.busy!==false)return 'wait';
  if(queued>0){
    if(device.state==='stopped')return 'resume';
    return device.state==='ready'&&ownsDevice?'claim':'wait';
  }
  return idleGraceElapsed&&ownsDevice&&device.state==='ready'?'reserve_stop':'wait';
}

// Each adapter write must use the lease and compare expected state on the server.
// Only an atomic claim may move a queued entry to submitting; a lost provider
// response leaves the entry reviewable, never put back automatically.
export async function relayTick({queue,phone,scanRunner=/** @type {{managedOnly?:boolean,tick:(scope:any)=>Promise<string|null>,pending?:(lease:string)=>Promise<boolean>}|null} */(null),hourlyRunner=/** @type {{requested:boolean,scheduled:boolean,authorized:(lease:string)=>Promise<boolean>,reserve:(lease:string)=>Promise<boolean>,ready:(lease:string)=>Promise<boolean>,adopt:(lease:string)=>Promise<boolean>,handoff?:(lease:string)=>Promise<boolean>}|null} */(null),onReceiptDiagnostic,onQueueWait,onWarmContinuation,onPhaseObservation,onTaskMetrics,now=()=>performance.now()}) {
  const started=now();
  const observePhase=(stage,elapsedMs)=>{
    if(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0){
      try{onPhaseObservation?.({stage,elapsedMs});}catch{}
    }
  };
  const lease=await queue.acquire();
  if(!lease)return 'lease_busy';
  // Measure from before acquisition. A true grant can arrive after the
  // original 45-second SQL lease has elapsed, including during warm claims.
  const leaseRemainingMs=()=>{
    const elapsed=now()-started;
    return elapsed>=0?45000-elapsed:0;
  };
  // Both normal and warm claims go through the exact same payload validation,
  // destination authorization and ambiguous-submit handling. Never replay.
  async function dispatchClaimed(entry,continueCurrentRoom=false) {
    if(!entry)return 'changed';
    if(Number.isSafeInteger(entry.queueElapsedMs)&&entry.queueElapsedMs>=0){
      // A logging failure must not prevent sending or releasing the lease.
      try{onQueueWait?.(entry.queueElapsedMs);}catch{}
    }
    if(!entry.booking){
      if(entry.blocked===true){
        await queue.finish(lease,entry.id,'cancelled','route_revoked');
        return 'cancelled';
      }
      await queue.finish(lease,entry.id,'review');
      return 'review';
    }
    let body;
    try{body=formatRelayBooking(entry.booking,{allowContact:entry.allowContact===true,allowNotes:entry.allowNotes===true,ordinaryFormat:entry.ordinaryFormat===true,frontdeskFormat:entry.frontdeskFormat===true});}
    catch{await queue.finish(lease,entry.id,'review');return 'review';}
    let taskId,cutoff=false;
    const submission=await submissionFingerprint(entry,body,queue,lease).catch(()=>null);
    try{
      // Future-only source capture is separate from delivery. Record the
      // exact outgoing digest before submit; a missing approved identity or
      // evidence storage failure cannot replay or block ordinary forwarding.
      let prepared=false;
      if(typeof queue.prepareSource==='function'&&entry.dispatchLease===lease&&
        entry.eventKind==='created'&&entry.booking.eventKind==='created'&&
        entry.frontdeskFormat===true&&entry.ordinaryFormat===true&&entry.booking.replyReference){
        try{prepared=await queue.prepareSource(lease,entry.id,entry.booking.replyReference,await relayTextSha256(body))===true;}
        catch{/* not eligible for automated confirmation */}
      }
      taskId=await phone.submit(entry,body,prepared,{continueCurrentRoom,leaseRemainingMs,onCutoff:()=>{cutoff=true;}});
      if(!taskId)throw Error('RELAY_UNKNOWN_SUBMISSION');
    }catch(error){
      // A provider error (even with the same text) cannot attest a cutoff.
      // The SQL action checks the original lease, job and one-deferral limit.
      if(cutoff&&!submission&&entry.dispatchLease===lease&&leaseRemainingMs()>0&&
        await queue.deferUnposted?.(lease,entry.id,entry.destination)===true)return 'deferred';
      // Let the next lease reconcile expiry. A late grant is not revocation.
      if(error?.message==='RELAY_DISPATCH_WINDOW_CLOSED')throw error;
      if(error?.message==='RELAY_DESTINATION_UNAUTHORIZED'){
        await queue.finish(lease,entry.id,'cancelled','route_revoked');
        return 'cancelled';
      }
      await queue.finish(lease,entry.id,'review');
      return 'review';
    }

    // The provider has accepted exactly one task. A missing database ACK
    // must never turn a committed running row into review or repeat a POST.
    const bind=()=>submission?queue.recordTask(lease,entry.id,taskId,submission)
      :queue.recordTask(lease,entry.id,taskId);
    try{if(await bind()===true)return 'claim';}
    catch{/* Reconcile the same task under the same lease below. */}
    if(entry.dispatchLease!==lease)return 'changed';
    const current=await queue.snapshot(lease);
    const active=current?.active;
    if(!active||active.id!==entry.id||active.destination!==entry.destination)return 'changed';
    if(active.state==='running')return active.taskId===taskId?'claim':'changed';
    // A single second CAS is safe only for an unbound live ordinary claim.
    // If it also fails, the next worker observes running or reviews expiry.
    if(submission||current.phase!=='owned'||current.enabled!==true||
      active.state!=='submitting'||active.taskId!=null||active.expired!==false)return 'changed';
    return await bind()===true?'claim':'changed';
  }
  try{
    const [device,initial]=await Promise.all([phone.status(),queue.snapshot(lease)]);
    let snapshot=initial;
    if(snapshot.phase==='off'&&device.busy===false){
      if(device.state==='ready'){
        const ordinaryAdopt=typeof queue.adoptReady==='function'&&await queue.adoptReady(lease)===true;
        let externalAdopt=false;
        if(!ordinaryAdopt&&hourlyRunner?.requested===true){
          try{externalAdopt=await hourlyRunner.adopt(lease)===true;}catch{/* no unsafe adoption */}
        }
        if(ordinaryAdopt||externalAdopt)snapshot=await queue.snapshot(lease);
      }else if(device.state==='stopped'&&typeof queue.observeExternalStop==='function'){
        await queue.observeExternalStop(lease);
      }
    }
    const replyResult=await replyWorkerTick({queue,phone,lease,snapshot,device,onTaskMetrics});
    if(replyResult!==null)return replyResult;
    // A ready device or a callback is not a scan grant. Check the
    // server-bound cycle again on every lease, including after a restart.
    async function scanReady(current){
      if(!scanRunner||current?.phase!=='owned'||current.enabled!==true||current.queued!==0||
        current.active||device.state!=='ready'||device.busy!==false)return null;
      if(current.externalReadyOwner===true||!hourlyRunner?.authorized)return null;
      try{if(await hourlyRunner.authorized(lease)!==true)return null;}
      catch{return null;} // ordinary idle/stop guards still apply
      const scanned=await scanRunner.tick({lease,snapshot:current,device});
      if(scanned!==null)return scanned;
      // A previous scan may have discarded one unanswered booking while
      // another sealed candidate remains. Continue in a fresh lease.
      if((!scanRunner.managedOnly||current.externalReadyOwner===false)&&typeof scanRunner.pending==='function'){
        try{
          if(await scanRunner.pending(lease)===true)return 'llm_scan_ready';
          // A scheduled shared cycle can give the ready device to another
          // eligible tenant only through the atomic, current-lease handoff.
          // Never boot or stop a second device here.
          if(typeof hourlyRunner?.handoff==='function'&&await hourlyRunner.handoff(lease)===true)return 'llm_scan_handoff';
        }catch{/* ordinary idle proceeds */}
      }
      return null;
    }
    const readyResult=await scanReady(snapshot);
    if(readyResult!==null)return readyResult;
    if(snapshot.externalReadyOwner===true&&snapshot.phase==='owned'&&snapshot.queued===0&&!snapshot.active&&device.state==='ready'&&device.busy===false&&typeof queue.releaseExternalIdle==='function'){
      if(await queue.releaseExternalIdle(lease)===true)return 'external_idle';
    }
    if(device.busy===false&&device.state==='ready'&&snapshot.phase==='starting'){
      // At startup, reconcile readiness and reserve a stop in one atomic
      // global queue check. A cancellation during boot can leave no work.
      let hourlyReady=false;
      if(hourlyRunner){try{hourlyReady=await hourlyRunner.ready(lease)===true;}catch{/* preserve normal reconciliation */}}
      const observed=hourlyReady?'owned':await queue.reconcileReady(lease);
      const resolution=typeof observed==='string'?observed:observed?.phase;
      if(resolution==='owned'||resolution==='stopping')
        observePhase('reserve_start_to_observed_ready',observed?.phaseElapsedMs);
      if(resolution==='stopping'){
        await phone.stop();
        return 'reserve_stop';
      }
      if(resolution!=='owned')return 'changed';
      // Re-read under this lease; never claim using the pre-transition queue state.
      // This removes a scheduler interval when this worker sees our phone become ready.
      snapshot=await queue.snapshot(lease);
      if(hourlyReady&&snapshot?.externalReadyOwner===false&&snapshot.queued===0)
        return (await scanReady(snapshot))??'reconciled';
      if(snapshot?.phase!=='owned'||snapshot.enabled!==true||snapshot.active||snapshot.queued<=0)return 'reconciled';
    }
    const phase=snapshot.phase;
    if(device.busy===false&&device.state==='stopped'&&
      (phase==='stopping'||phase==='owned')&&!snapshot.active){
      const observed=await queue.reconcileDevice(lease,device.state);
      const changed=observed===true||observed?.changed===true;
      if(changed&&phase==='stopping')observePhase('reserve_stop_to_observed_stopped',observed?.phaseElapsedMs);
      return changed?'reconciled':'changed';
    }
    if(phase==='starting'||phase==='stopping'||phase==='review')return 'wait';
    if(phase!=='off'&&phase!=='owned')return 'wait';
    // Cold hourly boots are a distinct leased reservation, never a
    // synthesized booking or a provider callback assertion.
    if(hourlyRunner?.scheduled===true&&phase==='off'&&snapshot.enabled===true&&snapshot.queued===0&&
      !snapshot.active&&device.state==='stopped'&&device.busy===false){
      if(await hourlyRunner.reserve(lease)!==true)return 'changed';
      // Discovery, never a clock slot, now authorizes a desk start.
      await phone.resume();
      return 'resume';
    }
    const action=nextRelayAction({...snapshot,ownsDevice:phase==='owned',device});
    if(action==='wait'&&phase==='owned'&&device.state==='ready'&&device.busy===false&&
      snapshot.queued===0&&!snapshot.active){
      return await queue.markIdle(lease)?'idle':'changed';
    }
    if(action==='resume'){
      if(phase!=='off')return 'wait';
      if(!await queue.reserveResume(lease))return 'changed';
      // Do not repeat on network ambiguity; future ticks reconcile device state.
      await phone.resume();
    }else if(action==='claim'){
      return await dispatchClaimed(await queue.claim(lease));
    }else if(action==='inspect'){
      const task=await phone.inspect(snapshot.active.taskId);
      const next=classifyRelayTask(snapshot.active,task);
      if(next!=='wait'){
        const diagnostic=relayReceiptDiagnostic(snapshot.active,task);
        const reason=relayTaskReviewReason(snapshot.active,task);
        // Only a task GET verified against the configured device can separate
        // provider completion from delivery. Never retry a stale or lost write.
        const quarantine=next==='review'&&reason==='uncertain'&&task.terminal===true&&
          task.verifiedTaskId===snapshot.active.taskId&&['completed','failed','cancelled'].includes(task.status)&&
          typeof queue.quarantineTerminal==='function';
        // Seal only after an exact authenticated terminal task GET, while
        // the original job is still running under this same live lease.
        // The private source adapter will independently check a prepared
        // receipt, original body and approved native account or decline.
        if(next==='sent'&&snapshot.active.eventKind!=='cancelled'&&
          task.verifiedTaskId===snapshot.active.taskId&&typeof queue.sealSource==='function'){
          try{await queue.sealSource(lease,snapshot.active.id,task.verifiedTaskId,task.terminalSource,snapshot);}
          catch{/* delivery can succeed without automated confirmation eligibility */}
        }
        const finished=quarantine
          ? await queue.quarantineTerminal(lease,snapshot.active.id,snapshot.active.taskId,task.status)
          : await queue.finish(lease,snapshot.active.id,next,reason);
        if(diagnostic)onReceiptDiagnostic?.(diagnostic);
        if(finished===true&&task.metrics){
          try{onTaskMetrics?.({outcome:next,...task.metrics});}catch{}
        }
        if(finished===true&&next==='sent'&&phase==='owned'&&device.state==='ready'){
          const finishedAt=now();
          // A delivery receipt can continue forwarding or release the
          // device. It must never start a reader or wake the desk.
          async function settleReceipt(){
            if(typeof queue.reserveStopAfterReceipt!=='function'||now()-started>12000)return null;
            const verified=await phone.status();
            if(verified.state!=='ready'||verified.busy!==false||now()-started>12000)return null;
            if(await queue.reserveStopAfterReceipt(lease,snapshot.active.id)!==true)return null;
            observePhase('receipt_to_stop_reservation',Math.round(now()-finishedAt));
            await phone.stop();
            return 'reserve_stop';
          }
          if(snapshot.queued===0){
            const result=await settleReceipt();
            if(result)return result;
          }
          let mayContinue=snapshot.queued>0;
          if(snapshot.queued===0&&device.busy===false&&snapshot.idleGraceElapsed===false){
            // Atomic same-tenant idle check detects any fresh arrival. It
            // cannot reserve a stop; the later global guard still does that.
            mayContinue=await queue.markIdle(lease)===false;
          }
          // Same lease, at most ONE more claim. Keep enough of the existing
          // 45-second lease for the provider POST; never add a polling loop.
          // This replaces the next scheduler's GET, not additional polling.
          if(mayContinue&&typeof queue.claimWarm==='function'&&now()-started<=12000){
            const fresh=await queue.snapshot(lease);
            if(snapshot.queued>0&&fresh?.phase==='owned'&&!fresh.active&&fresh.queued===0){
              const result=await settleReceipt();
              if(result)return result;
            }
            if(fresh?.phase==='owned'&&fresh.enabled===true&&!fresh.active&&fresh.queued>0&&now()-started<=12000){
              const confirmed=await phone.status();
              if(confirmed.state==='ready'&&confirmed.busy===false&&now()-started<=12000){
                const entry=await queue.claimWarm(lease,snapshot.active.id);
                if(entry){
                  const sameRoom=entry.continueCurrentRoom===true&&entry.dispatchLease===lease&&
                    entry.ordinaryFormat===true&&entry.frontdeskFormat===true&&snapshot.active.expired===false&&
                    entry.id!==snapshot.active.id&&entry.destination===snapshot.active.destination&&
                    task.verifiedTaskId===snapshot.active.taskId&&device.busy===false&&
                    snapshot.externalReadyOwner===false&&fresh.externalReadyOwner===false;
                  const result=await dispatchClaimed(entry,sameRoom);
                  try{
                    const elapsedMs=Math.round(now()-finishedAt);
                    if(Number.isSafeInteger(elapsedMs)&&elapsedMs>=0)
                      onWarmContinuation?.({elapsedMs,outcome:result,...(sameRoom&&result==='claim'?{verifyCurrentRoom:true}:{})});
                  }catch{/* Observations cannot affect delivery. */}
                }
              }
            }
          }
        }
      }
    }else if(action==='review'){
      await queue.finish(lease,snapshot.active.id,'review');
    }else if(action==='reserve_stop'){
      // Recheck atomically: an enqueue after a stop reservation remains queued
      // and will trigger a new resume after this stop completes.
      if(!await queue.reserveStopIfEmpty(lease))return 'changed';
      await phone.stop();
    }
    return action;
  }finally{await queue.release(lease);}
}
