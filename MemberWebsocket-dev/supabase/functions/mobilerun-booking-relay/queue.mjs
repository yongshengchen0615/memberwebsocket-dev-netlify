import '../../../booking-copy-text.js';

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
  const sanitized={...booking,
    name:allowContact?booking.name:'（姓名未轉傳）',
    phone:allowContact?booking.phone:'',
    adminNote:allowNotes&&!ordinaryFormat?booking.adminNote:'',
    participants:people.map(p=>({...p,memberNote:allowNotes&&!ordinaryFormat?p.memberNote:''})),
  };
  const header=booking.eventKind==='cancelled'?'-----取消預約-----\n':'';
  const text=globalThis.BookingCopyText.formatClipboard(sanitized,{includePhone:allowContact});
  const frontdeskText=text.replace(/^日期：([^\n]+)\n時間：/,'預約日期：$1\n預約時間：');
  return header+(frontdeskFormat?frontdeskText:text);
}

export function classifyRelayTask(job,task) {
  if(task?.terminal!==true)return 'wait';
  const o=task.output;
  return task.status==='completed'&&o?.outcome==='sent_observed'&&
    o.chat===job.destination&&o.reference===job.reference?'sent':'review';
}

export function relayTaskReviewReason(job,task) {
  if(classifyRelayTask(job,task)!=='review')return null;
  const output=task?.output;
  if(task?.status!=='completed'||output?.chat!==job.destination||output?.reference!==job.reference) {
    return 'uncertain';
  }
  return ['chat_not_found','chat_ambiguous','login_required'].includes(output.outcome)?output.outcome:'uncertain';
}

// Only fixed labels leave this function. The provider result can contain booking data.
export function relayReceiptDiagnostic(job,task) {
  if(classifyRelayTask(job,task)!=='review')return null;
  if(task.status!=='completed')return 'provider_not_completed';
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
  if(device.busy===true)return 'wait';
  if(queued>0){
    if(device.state==='stopped')return 'resume';
    return device.state==='ready'&&ownsDevice?'claim':'wait';
  }
  return idleGraceElapsed&&ownsDevice&&device.state==='ready'?'reserve_stop':'wait';
}

// Each adapter write must use the lease and compare expected state on the server.
// Only an atomic claim may move a queued entry to submitting; a lost provider
// response leaves the entry reviewable, never put back automatically.
export async function relayTick({queue,phone,onReceiptDiagnostic,onQueueWait}) {
  const lease=await queue.acquire();
  if(!lease)return 'lease_busy';
  try{
    const [device,initial]=await Promise.all([phone.status(),queue.snapshot(lease)]);
    let snapshot=initial;
    if(device.busy===false&&device.state==='ready'&&snapshot.phase==='starting'){
      // At startup, reconcile readiness and reserve a stop in one atomic
      // global queue check. A cancellation during boot can leave no work.
      const resolution=await queue.reconcileReady(lease);
      if(resolution==='stopping'){
        await phone.stop();
        return 'reserve_stop';
      }
      if(resolution!=='owned')return 'changed';
      // Re-read under this lease; never claim using the pre-transition queue state.
      // This removes a scheduler interval when this worker sees our phone become ready.
      snapshot=await queue.snapshot(lease);
      if(snapshot?.phase!=='owned'||snapshot.enabled!==true||snapshot.active||snapshot.queued<=0)return 'reconciled';
    }
    const phase=snapshot.phase;
    if(device.busy===false&&device.state==='stopped'&&
      (phase==='stopping'||phase==='owned')&&!snapshot.active){
      return await queue.reconcileDevice(lease,device.state)?'reconciled':'changed';
    }
    if(phase==='starting'||phase==='stopping'||phase==='review')return 'wait';
    if(phase!=='off'&&phase!=='owned')return 'wait';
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
      const entry=await queue.claim(lease);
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
      try{
        const taskId=await phone.submit(entry,body);
        if(!taskId)throw Error('RELAY_UNKNOWN_SUBMISSION');
        if(!await queue.recordTask(lease,entry.id,taskId))throw Error('RELAY_TASK_NOT_RECORDED');
      }catch(error){
        if(error?.message==='RELAY_DESTINATION_UNAUTHORIZED'){
          await queue.finish(lease,entry.id,'cancelled','route_revoked');
          return 'cancelled';
        }
        await queue.finish(lease,entry.id,'review');
        return 'review';
      }
    }else if(action==='inspect'){
      const task=await phone.inspect(snapshot.active.taskId);
      const next=classifyRelayTask(snapshot.active,task);
      if(next!=='wait'){
        const diagnostic=relayReceiptDiagnostic(snapshot.active,task);
        const finished=await queue.finish(lease,snapshot.active.id,next,relayTaskReviewReason(snapshot.active,task));
        if(diagnostic)onReceiptDiagnostic?.(diagnostic);
        if(finished===true&&next==='sent'&&phase==='owned'&&device.state==='ready'&&device.busy===false&&
          snapshot.queued===0&&snapshot.idleGraceElapsed===false){
          // This RPC rechecks the live lane for new work. Stop is still a separate
          // delayed reservation with the cross-shop queue check.
          await queue.markIdle(lease);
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
