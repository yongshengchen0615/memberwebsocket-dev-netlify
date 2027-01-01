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

function fields(value,names){
  return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===names.length&&
    names.every(name=>Object.hasOwn(value,name));
}
function distinctSubset(list,codes){
  return Array.isArray(list)&&list.length<=codes.length&&new Set(list).size===list.length&&
    list.every(value=>codes.includes(value));
}
// A booking is counted by code, not by its number of replies. Reconstruct
// positions from the two ordered lists, validating the entire room first.
function resolveReply(result,code){
  const {codes,replies,excluded,historyStart}=result;
  requireProof(Array.isArray(codes)&&codes.length>0&&codes.length<=5&&new Set(codes).size===codes.length&&
    codes.every(value=>typeof value==='string'&&/^[0-9a-f]{10}$/.test(value))&&
    typeof historyStart==='boolean'&&(codes.length===5||historyStart)&&
    distinctSubset(excluded,codes)&&Array.isArray(replies));
  const index=codes.indexOf(code);
  requireProof(index>=0&&!excluded.includes(code));
  const covered=new Set();
  let originalIndex=index+1,last=0,matched,boundary=false;
  for(const [i,reply] of replies.entries()){
    requireProof(fields(reply,['position','incoming','positive','kind','targets','phrase']));
    const {position,kind,targets,phrase}=reply;
    // Remove all previous replies from the 1-based position to count
    // originals strictly before it. Equal-minute bubbles remain distinct.
    const before=position-i-1;
    requireProof(Number.isSafeInteger(position)&&position>last&&before>0&&before<=codes.length&&
      reply.incoming===true&&reply.positive===true&&
      ['確認預約','已登記','預約成功','已幫您預約'].includes(phrase));
    const preceding=codes.slice(0,before);
    requireProof(distinctSubset(targets,preceding)&&(
      (kind==='batch'&&targets.length===0)||(kind==='quote'&&targets.length===1)||
      (kind==='specified'&&targets.length>0)));
    if(kind==='batch')boundary=true;
    const scope=kind==='batch'?preceding:targets;
    for(const target of scope)covered.add(target);
    if(scope.includes(code))matched={kind,phrase,replyIndex:position};
    if(before<=index)originalIndex++;
    last=position;
  }
  // A newer, uncovered booking cannot consume a slot in a general batch.
  requireProof(matched&&(!boundary||covered.size===codes.length));
  return {...matched,originalIndex};
}

export function readEvidence(task,order,owner,device,now){
  completed(task,order.reader,owner,device);
  requireProof(typeof order.instruction==='string'&&order.instruction.length>0&&task.task===order.instruction);
  const [created,finished]=sourceTimes(task,true);
  requireProof(Number.isFinite(created)&&Number.isFinite(finished)&&finished>=created&&finished<=now&&
    created>=now-30*60000&&finished>=now-10*60000&&order.source!==order.reader&&
    timestamp(order.sentAfter)<=created);
  const result=task.output;
  requireProof(fields(result,['chat','unique','complete','historyStart','codes','replies','excluded'])&&
    validRelayDestination(order.chat)&&result.chat===order.chat&&result.unique===true&&result.complete===true);
  return {...resolveReply(result,order.code),
    readerStartedAt:new Date(created).toISOString(),readerFinishedAt:new Date(finished).toISOString()};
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
