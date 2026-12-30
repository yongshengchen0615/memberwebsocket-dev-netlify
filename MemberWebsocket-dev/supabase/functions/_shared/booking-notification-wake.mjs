const endpoints=new Set(['booking-api','booking-group-api','booking-admin-operations','booking-cancellation-api']);
function eligible({name,context,body,response}) {
  if(!context || !response.ok) return false;
  const action=String(body?.action||'');
  if(name==='tech-portal-api') return action==='technician.booking.complete';
  if(!endpoints.has(name)) return false;
  return action==='admin.booking.reject-walkin'
    || action==='user.booking.cancel'
    || action==='admin.booking.completed.correct'
    || /(?:create|update|complete|request|approve|reject)$/.test(action);
}
async function committed(response) {
  const payload=await response.clone().json().catch(()=>null);
  return payload?.ok===true;
}
async function dispatchTrusted(context,dispatch) {
  // The durable outbox is authoritative; a failed wake must never turn a
  // committed booking into a failed API operation. The tenant scheduler retries.
  try {const result=await dispatch(context.id);return !result?.error && result?.data===true;}
  catch {return false;}
}
export async function wakeBookingNotifications(input) {
  if(!eligible(input) || !await committed(input.response)) return false;
  return dispatchTrusted(input.context,input.dispatch);
}
export async function scheduleBookingNotificationWake(input,waitUntil) {
  if(!eligible(input) || !await committed(input.response)) return false;
  const task=dispatchTrusted(input.context,input.dispatch);
  // Supabase EdgeRuntime tracks this task after the HTTP response. No
  // untracked fire-and-forget, and local runtimes retain the awaited fallback.
  if(typeof waitUntil==='function') {
    try {waitUntil(task);return true;}catch {return task;}
  }
  return task;
}

// Internal worker-only adapter. Call after an authenticated confirmation
// transaction returns its durable outbox receipt, never with model output or
// caller JSON. The existing dispatcher resolves recipients from the outbox.
export async function wakeCommittedReplyConfirmation({context,receipt,dispatch}) {
  const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if(!context?.id || !receipt || typeof receipt!=='object' || Array.isArray(receipt)
    || Object.keys(receipt).length!==5 || receipt.tenantId!==context.id
    || receipt.status!=='confirmed' || receipt.newlyCommitted!==true
    || typeof receipt.bookingId!=='string' || !uuid.test(receipt.bookingId)
    || typeof receipt.noticeId!=='string' || !uuid.test(receipt.noticeId)) return false;
  return dispatchTrusted(context,dispatch);
}
