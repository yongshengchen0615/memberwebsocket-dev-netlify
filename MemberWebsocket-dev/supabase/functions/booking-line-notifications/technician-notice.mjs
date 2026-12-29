import { buildBookingFlexMessage } from './delivery.ts';

const lineId=/^U[0-9a-f]{32}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const time=/^[0-9]{4}-[0-9]{2}-[0-9]{2} (?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const noticeKinds = new Map([['confirmed','櫃檯確認預約'],['admin-confirmed','管理端確認預約'],['cancelled','用戶已取消預約'],['admin-cancelled','管理端取消預約'],['frontdesk-edited','櫃檯修改預約'],['admin-edited','管理端修改預約']]);

// Phone fields never leave the database projection. Also redact common phone
// numbers volunteered in display text; do not erase dates or normal durations.
function safeLine(value,limit) {
  if (typeof value !== 'string') return '';
  const normalized=value.normalize('NFKC').replaceAll('\u0000','').replace(
    /(?:^|[\r\n])\s*(?:手機|電話|聯絡電話|聯絡手機|tel|phone)\s*[:：][^\r\n]*/gi, '\n',
  ).replace(/\b\d{4}[-/.]\d{2}[-/.]\d{2}\b|\+?(?:\d[ \t().\-–—]*){7,14}\d/g, token=>
    /^\d{4}[-/.]\d{2}[-/.]\d{2}$/.test(token) ? token : '（電話已隱藏）')
    .replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').replace(/\s+/g,' ').trim();
  return Array.from(normalized).slice(0,limit).join('');
}
function assignedItems(items) {
  return Array.isArray(items)?items.slice(0,18).map(item=>safeLine(item,100)).filter(Boolean):[];
}
function schedule(startAt,endAt) {
  if (!time.test(startAt||'') || !time.test(endAt||'') || startAt>=endAt) return null;
  const [startDate,startTime]=startAt.split(' ');
  const [endDate,endTime]=endAt.split(' ');
  const overnight=startDate!==endDate;
  return {date:overnight?startDate+' ～ '+endDate:startDate,
    slot:startTime+'–'+(overnight?'隔日 ':'')+endTime+'（台北時間）'};
}
export async function deliverTechnicianBookingNotice(jobId, current, send=fetch) {
  const invalid={accepted:false,retryable:false,status:null,lineRequestId:''};
  const card=current?.card;
  const title=noticeKinds.get(card?.kind);
  const assigned=schedule(card?.startAt,card?.endAt);
  if (!uuid.test(jobId||'') || !lineId.test(current?.recipientId||'') ||
      typeof current?.token!=='string' || !current.token || !title || !assigned) return invalid;
  try {
    // An administrator cancellation only needs to identify this assignment.
    const adminCancelled=card.kind==='admin-cancelled';
    const note=adminCancelled?'':safeLine(card.note,480);
    const people=(!adminCancelled&&Array.isArray(card.coworkers)?card.coworkers:[]).slice(0,9).map(person=>{
      const name=safeLine(person?.name,60);
      const times=schedule(person?.startAt,person?.endAt);
      if (!name||!times) return '';
      return '共同技師：'+[name,times.date+' '+times.slot,assignedItems(person?.items).join('、')].filter(Boolean).join('｜');
    }).filter(Boolean);
    const items=assignedItems(card.items);
    const lines=['【'+title+'】','日期：'+assigned.date,'時段：'+assigned.slot];
    const name=safeLine(card.bookingName,70);
    if (name) lines.push('預約人：'+name);
    if (note) lines.push('備註：'+note);
    lines.push(...people);
    if(card.kind==='frontdesk-edited'||card.kind==='admin-edited'){
      const labels=new Map([['removed','已取消你的分配'],['assigned','新分配給你'],['changed','服務項目已更新']]);
      const hasComparison=Array.isArray(card.before)&&Array.isArray(card.after);
      for(const change of (Array.isArray(card.changes)?card.changes:[]).slice(0,10)){
        const label=labels.get(change?.change);
        if(!label||!Number.isInteger(change.position)||change.position<1||change.position>10)continue;
        lines.push('第 '+change.position+' 位：'+label);
        const services=assignedItems(change.items);
        if(!hasComparison&&services.length)lines.push('預約項目：',...services);
      }
      if(hasComparison){
        for(const [label,rows] of [['原預約',card.before],['修改後預約',card.after]]){
          const scoped=rows.slice(0,10).flatMap(row=>{
            if(!Number.isInteger(row?.position)||row.position<1||row.position>10||!time.test(row.startAt||''))return [];
            const compact=Array.from(assignedItems(row.items).join('、')).slice(0,100).join('');
            return [`第 ${row.position} 位 ${row.startAt}${compact?'｜'+compact:''}`];
          });
          lines.push(label+'：'+(scoped.length?scoped.join('；'):'未分配給你'));
        }
      }
    }
    if (items.length) lines.push('預約項目：',...items);
    const message=buildBookingFlexMessage({
      id:jobId,recipient:current.recipientId,channel:'technician',attempt_count:0,
      message_text:lines.join('\n'),
    });
    const response=await send('https://api.line.me/v2/bot/message/push',{
      method:'POST',redirect:'error',
      headers:{Authorization:'Bearer '+current.token,'Content-Type':'application/json','X-Line-Retry-Key':jobId},
      signal:AbortSignal.timeout(6000),
      body:JSON.stringify({to:current.recipientId,messages:[message]}),
    });
    const acceptedId=response.headers.get('x-line-accepted-request-id')||'';
    return {accepted:response.ok||(response.status===409&&!!acceptedId),
      retryable:response.status>=500||response.status===429,status:response.status,
      lineRequestId:acceptedId||response.headers.get('x-line-request-id')||''};
  } catch {
    return {accepted:false,retryable:true,status:null,lineRequestId:''};
  }
}
