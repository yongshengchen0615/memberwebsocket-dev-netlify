const lineId=/^U[0-9a-f]{32}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const time=/^[0-9]{4}-[0-9]{2}-[0-9]{2} (?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
export async function deliverTechnicianBookingNotice(jobId, current, send=fetch) {
  const invalid={accepted:false,retryable:false,status:null,lineRequestId:''};
  if (!uuid.test(jobId||'') || !lineId.test(current?.recipientId||'') ||
      typeof current?.token!=='string' || !current.token ||
      !time.test(current?.startAt||'') || !time.test(current?.endAt||'') || current.startAt>=current.endAt) return invalid;
  try {
    // Construct a fixed, minimal message; never forward stored booking text.
    const text='【技師預約已確認】\n預約時段：'+current.startAt+' ～ '+current.endAt;
    const response=await send('https://api.line.me/v2/bot/message/push',{
      method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+current.token,'Content-Type':'application/json','X-Line-Retry-Key':jobId},
      signal:AbortSignal.timeout(6000),
      body:JSON.stringify({to:current.recipientId,messages:[{type:'text',text}]}),
    });
    const acceptedId=response.headers.get('x-line-accepted-request-id')||'';
    return {accepted:response.ok||(response.status===409&&!!acceptedId),
      retryable:response.status>=500||response.status===429,status:response.status,
      lineRequestId:acceptedId||response.headers.get('x-line-request-id')||''};
  } catch {
    return {accepted:false,retryable:true,status:null,lineRequestId:''};
  }
}
