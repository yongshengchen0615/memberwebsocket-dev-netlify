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
function completed(task,id,owner,device){
  requireProof(owner&&device&&id&&task?.id===id&&task.deviceId===device&&task.ownerId===owner&&
    task.terminal===true&&task.succeeded===true&&task.status==='completed');
}

export function readEvidence(task,order,owner,device,now){
  completed(task,order.reader,owner,device);
  requireProof(typeof order.instruction==='string'&&order.instruction.length>0&&task.task===order.instruction);
  const [created,finished]=sourceTimes(task,true);
  requireProof(Number.isFinite(created)&&Number.isFinite(finished)&&finished>=created&&finished<=now&&
    created>=now-30*60000&&finished>=now-10*60000&&order.source!==order.reader&&
    timestamp(order.sentAfter)<=created);
  const result=task.output;
  requireProof(validRelayDestination(order.chat)&&result?.chat===order.chat&&result.unique===true&&
    result.complete===true&&Array.isArray(result.items)&&result.items.length<=5&&
    (result.items.length===5||result.historyStart===true));
  // Only the code is extracted from an original. Its time slot is verified
  // against the actual outgoing task in checkSource, never supplied by OCR.
  const codes=new Set();
  let last=0;
  for(const item of result.items){
    requireProof(typeof item?.code==='string'&&/^[0-9a-f]{10}$/.test(item.code)&&!codes.has(item.code)&&
      Number.isSafeInteger(item.originalIndex)&&item.originalIndex>last);
    codes.add(item.code);
    last=item.originalIndex;
  }
  const row=result.items.find(item=>item.code===order.code);
  requireProof(row&&row.incoming===true&&row.positive===true&&row.excluded===false);
  requireProof(!('start' in row||'originalAt' in row||'replyAt' in row));
  requireProof(Number.isSafeInteger(row.replyIndex)&&row.replyIndex>row.originalIndex&&
    !result.items.some(item=>item.originalIndex===row.replyIndex));
  requireProof(['確認預約','已登記','預約成功','已幫您預約'].includes(row.phrase));
  requireProof((row.kind==='batch'&&row.target==='')||
    (['quote','specified'].includes(row.kind)&&row.target===order.code));
  // A single reply cannot be both a general boundary and a quoted reply.
  for(const other of result.items){
    if(other===row||other.replyIndex!==row.replyIndex)continue;
    requireProof(row.kind!=='quote'&&other.kind===row.kind&&other.phrase===row.phrase&&
      other.incoming===true&&other.originalIndex<row.replyIndex&&
      other.target===(row.kind==='batch'?'':other.code));
  }
  // Observation window from the verified task, not claimed chat timestamps.
  return {kind:row.kind,phrase:row.phrase,
    readerStartedAt:new Date(created).toISOString(),readerFinishedAt:new Date(finished).toISOString(),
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
