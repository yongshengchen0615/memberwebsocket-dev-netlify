export function isMemberBookingEditEvent(key, bookingId) {
  const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):modified:[0-9]{1,18}$/.exec(String(key || ''));
  return Boolean(match && (bookingId == null || match[1] === bookingId));
}

export function hasMemberBookingEditSections(message) {
  return /^【修改預約】$/m.test(message || '') &&
    /^【原預約】$/m.test(message || '') && /^【修改後預約】$/m.test(message || '');
}

const proxyCreated=(job,entry)=>Boolean(job.booking_id)&&job.event_key===job.booking_id+':created'&&
  (job.channel==='shared_frontdesk'?entry?.proxyBookingCreated===true:
    String(job.message_text||'').startsWith('【登記預約申請】\n'));

// The OA's administrators can see outbound activity. A shared OA is a signal
// only, not a second place to disclose customer or booking data.
export function sharedFrontdeskDeliveryJob(job, entry) {
  const liff = String(entry?.liffId || '');
  const business = String(entry?.business || '');
  return {
    id: job.id, recipient: job.recipient, channel: 'frontdesk', attempt_count: job.attempt_count,
    message_text: proxyCreated(job)
      ? '【登記預約申請】\n請開啟你所屬商家的櫃檯頁面查看。'
      : /^frontdesk-edit:[0-9]{1,18}$/.test(job.event_key||'')
      ? '【櫃檯修改預約】\n請開啟你所屬商家的櫃檯頁面查看。'
      : '【櫃檯預約通知】\n請開啟你所屬商家的櫃檯頁面查看。',
    frontdeskCanReview: entry?.permissionMode === 'review',
    frontdeskUri: /^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$/.test(liff) &&
      /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business) && business.length<=40
      ? 'https://liff.line.me/' + liff + '?' + new URLSearchParams({business}) : undefined,
  };
}


// Only the database's reviewed route can supply full card text and a target.
// The LIFF independently rechecks any requested store when opened.
export function sharedFrontdeskOperationsNotice(job, entry) {
  const liff = String(entry?.liffId || '');
  const business = String(entry?.business || '');
  const recipient = String(entry?.recipientId || '');
  if (!/^U[0-9a-f]{32}$/.test(recipient) ||
      !/^[0-9]{5,30}-[A-Za-z0-9_-]{1,80}$/.test(liff) ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business) || business.length > 40) return null;
  const bookingBusiness = typeof entry.bookingBusinessName === 'string'
    ? Array.from(entry.bookingBusinessName.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 100).join('')
    : '';
  const target = typeof entry.reviewTargetBusiness === 'string' &&
    /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(entry.reviewTargetBusiness) && entry.reviewTargetBusiness.length<=40
    ? entry.reviewTargetBusiness : '';
  const isReviewer = typeof entry.reviewMessage === 'string' && entry.reviewMessage.length>0;
  const proxy = proxyCreated(job,entry);
  // A reviewer may receive the existing admin snapshot when there is no
  // local desk row. Only its creation title differs from the proxy card.
  const reviewMessage = isReviewer && proxy
    ? entry.reviewMessage.replace(/^【預約(?:申請)?】(?=\n|$)/,'【登記預約申請】')
    : entry.reviewMessage;
  const labelLine=bookingBusiness?'商家：'+bookingBusiness:'';
  const withLabel=(message)=>{
    if(!labelLine)return message;
    const firstBreak=message.indexOf('\n');
    return firstBreak<0?message+'\n'+labelLine:message.slice(0,firstBreak)+'\n'+labelLine+message.slice(firstBreak);
  };
  return {
    id: job.id, recipient, channel: 'frontdesk', attempt_count: job.attempt_count,
    ...(isReviewer && /^frontdesk-edit:[0-9]{1,18}$/.test(job.event_key || '') ? { event_key: job.event_key } : {}),
    ...(isReviewer && isMemberBookingEditEvent(job.event_key,job.booking_id) && hasMemberBookingEditSections(entry.reviewMessage)
      ? { event_key:job.event_key, memberBookingEditComparison:true } : {}),
    message_text: isReviewer ? withLabel(reviewMessage)
      : proxy ? withLabel('【登記預約申請】\n請開啟所屬商家的櫃檯查看。')
      : /^frontdesk-edit:[0-9]{1,18}$/.test(job.event_key||'')
      ? withLabel('【櫃檯修改預約】\n請開啟所屬商家的櫃檯查看。')
      : bookingBusiness
      ? '【共用櫃檯預約通知】\n'+bookingBusiness+' 有待處理的預約。請依該商家的櫃檯處理流程確認。'
      : '【櫃檯預約通知】\n有待處理的預約，請開啟所屬商家的共用櫃檯。',
    sharedFrontdeskPortal: true,
    ...(target ? {frontdeskTargetBusiness:target} : {}),
    frontdeskUri: 'https://liff.line.me/' + liff + '?' + new URLSearchParams({business}),
  };
}
