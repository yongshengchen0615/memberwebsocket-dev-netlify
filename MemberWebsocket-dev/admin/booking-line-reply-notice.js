(() => {
  'use strict';
  const labels={pending:'待送出',sending:'待確認送出結果',accepted:'已送出',failed:'通知失敗',skipped:'未發送'};
  const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  function append(container,booking){
    for(const child of Array.from(container.children))if(child.classList.contains('booking-line-reply-member-notice'))child.remove();
    const entries=Array.isArray(booking?.lineReplyMemberNotices)?booking.lineReplyMemberNotices:[];
    const box=document.createElement('section');
    box.className='booking-line-reply-member-notice booking-group-admin-details';
    box.setAttribute('aria-label','LINE 回覆確認通知紀錄');
    for(const entry of entries){
      if(!Object.hasOwn(labels,entry?.status)||typeof entry.time!=='string'||!Number.isFinite(Date.parse(entry.time)))continue;
      const parts=Object.fromEntries(formatter.formatToParts(new Date(entry.time)).map(part=>[part.type,part.value]));
      const p=document.createElement('p');
      p.textContent=parts.year+'/'+parts.month+'/'+parts.day+' '+parts.hour+':'+parts.minute+'｜'+labels[entry.status];
      box.append(p);
    }
    if(!box.children.length)return false;
    const title=document.createElement('strong');
    title.textContent='LINE 回覆確認通知';
    box.prepend(title);
    container.append(box);
    return true;
  }
  window.BookingLineReplyNotice=Object.freeze({append});
})();
