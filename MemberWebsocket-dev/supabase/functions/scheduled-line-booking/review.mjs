import {sourceTimes, timestamp, TASK_ID, exactSubmissionBody, relayTaskPrompt, preparedReceipt}
  from '../mobilerun-booking-relay/relay-device.mjs';
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const encode=value=>new TextEncoder().encode(value);
function requireProof(condition){
  if(!condition)throw Error('INCOMPLETE_LINE_PROOF');
}
export async function verifyTicket(ticket,signature,secret){
  if(!secret||!uuid.test(ticket)||!signature||!/^[a-f0-9]{64}$/.test(signature))return false;
  const key=await crypto.subtle.importKey('raw',encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  return crypto.subtle.verify('HMAC',key,Uint8Array.from(signature.match(/../g),v=>parseInt(v,16)),
    encode('scheduled-line-booking:v1:'+ticket));
}
function localMinute(value){
  requireProof(typeof value==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value));
  const instant=timestamp(value+':00+08:00');
  requireProof(Number.isFinite(instant));
  return instant;
}
function completed(task,id,owner,device){
  requireProof(owner&&device&&id&&task?.id===id&&task.deviceId===device&&task.ownerId===owner&&
    task.terminal===true&&task.succeeded===true&&task.status==='completed');
}

export function readEvidence(task,order,owner,device,now){
  completed(task,order.reader,owner,device);
  requireProof(typeof order.instruction==='string'&&order.instruction.length>0&&task.task===order.instruction);
  const [created,finished]=sourceTimes(task,true);
  requireProof(Number.isFinite(created)&&Number.isFinite(finished)&&finished>=created&&finished<=now&&
    created>=now-30*60000&&finished>=now-10*60000&&order.source!==order.reader);
  const result=task.output;
  requireProof(validRelayDestination(order.chat)&&result?.chat===order.chat&&result.unique===true&&
    result.complete===true&&Array.isArray(result.items)&&result.items.length<=5);
  const matches=result.items.filter(row=>row.code===order.code);
  const row=matches[0];
  requireProof(matches.length===1&&row.start===order.start&&row.incoming===true&&row.positive===true&&row.excluded===false);
  requireProof(Number.isSafeInteger(row.originalIndex)&&Number.isSafeInteger(row.replyIndex)&&
    row.originalIndex>0&&row.replyIndex>row.originalIndex);
  requireProof(['確認預約','已登記','預約成功','已幫您預約'].includes(row.phrase));
  requireProof((row.kind==='batch'&&row.target==='')||
    (['quote','specified'].includes(row.kind)&&row.target===order.code));
  const original=localMinute(row.originalAt),reply=localMinute(row.replyAt);
  requireProof(original+60000>Date.parse(order.sentAfter)&&original<=reply&&original<=created&&reply<=finished);
  // Keep closed categories and positions only. No transcript or personal details.
  return {kind:row.kind,phrase:row.phrase,originalAt:row.originalAt,replyAt:row.replyAt,
    originalIndex:row.originalIndex,replyIndex:row.replyIndex};
}

export function checkSource(task,order,owner,device){
  completed(task,order.source,owner,device);
  const reference='TEST-'+order.job.replaceAll('-','').slice(0,16).toUpperCase();
  const receipt=task.output??preparedReceipt(task);
  requireProof(task.source==='api'&&receipt?.outcome==='sent_observed'&&receipt.chat===order.chat&&receipt.reference===reference);
  let body=exactSubmissionBody(task.task,order.chat,reference);
  // The relay also supports a warm continuation with a different header.
  // Reconstruct that exact template here without relaxing the legacy verifier.
  if(body===null){
    const prefix='Verify the chat header and compose this exact message, then send once only: ';
    const line=task.task.split('\n').find(v=>v.startsWith(prefix));
    body=JSON.parse(line.slice(prefix.length));
    requireProof(typeof body==='string'&&body.length<=4200&&
      [false,true].some(prepared=>relayTaskPrompt(order.chat,reference,body,prepared,true)===task.task));
  }
  const [date,time]=order.start.split('T');
  requireProof(body.startsWith('預約識別碼：'+order.code+'\n\n預約日期：'+date+'\n預約時間：'+time+'\n')&&
    !body.includes('-----取消預約-----')&&(body.match(/^預約識別碼[：:]/gm)??[]).length===1);
}

// Provider access is read-only. No device operations, webhook, user-supplied
// host, override of the original task ID or fallback to caller assertions.
export async function review({ticket,rpc,readTask,owner,device,now=Date.now}){
  const order=await rpc('test_line_booking_review',{p_ticket:ticket,p_evidence:null});
  requireProof(order&&TASK_ID.test(order.source)&&uuid.test(order.reader)&&owner&&device);
  let evidence;
  try{
    const reader=await readTask(order.reader);
    evidence=readEvidence(reader,order,owner,device,now());
    checkSource(await readTask(order.source),order,owner,device);
  }catch{
    // Only validation failures BEFORE the commit attempt are known rejections.
    return await rpc('test_line_booking_review',{p_ticket:ticket,p_evidence:{rejected:true}});
  }
  return await rpc('test_line_booking_review',{p_ticket:ticket,p_evidence:evidence});
}
