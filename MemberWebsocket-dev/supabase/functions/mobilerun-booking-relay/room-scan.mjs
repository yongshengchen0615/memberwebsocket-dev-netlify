// New claims cap the room at three witnessed deliveries. Accept up to ten
// to finish pre-upgrade tasks with their original server-bound membership.
import {validRelayDestination} from '../_shared/mobilerun-route-input.mjs';
import {relayHeading} from './display-reference.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const validTask=t=>typeof t==='string'&&/^[A-Za-z0-9-]{1,100}$/.test(t);
const code=r=>r.replaceAll('-','').slice(0,10);
const valid=row=>uuid.test(row?.batchId??'')&&validRelayDestination(row.chat)&&
 (row.navTaskId===null||validTask(row.navTaskId))&&
 Number.isSafeInteger(row.remainingMs)&&row.remainingMs>0&&row.remainingMs<=45000&&
 Array.isArray(row.items)&&row.items.length>=1&&row.items.length<=10&&
 row.items.every(s=>uuid.test(s?.scanId??'')&&relayHeading({eventKind:'created',replyReference:s.reference})&&
   /^[0-9a-f]{64}$/.test(s.conversationSha256??''))&&
 row.items.some(s=>s.scanId===row.batchId)&&
 new Set(row.items.map(s=>s.scanId)).size===row.items.length&&
 new Set(row.items.map(s=>code(s.reference))).size===row.items.length;

export async function readRoom({row,call,lease,reader,ownerId,phone,dispatchNotice}){
 if(!valid(row))return null;
 const {batchId,chat,navTaskId,items}=row;
 const scope={chat,scanId:batchId,taskId:navTaskId,ownerId,references:items.map(s=>s.reference)};
 const rpc=(action,task=navTaskId,results=null)=>call(action,lease,batchId,task,results);
 // Share only concurrent lease checks. Never cache approval across a GET,
 // a navigation or a lease change. A cancelled item loses its own proof.
 let inFlight=null;
 async function current(){
  if(!inFlight)inFlight=rpc('scope',null).finally(()=>{inFlight=null;});
  const fresh=await inFlight;
  if(!valid(fresh)||fresh.batchId!==batchId||fresh.chat!==chat||fresh.navTaskId!==navTaskId||
     fresh.items.length!==items.length||!fresh.items.every((s,i)=>s.scanId===items[i].scanId&&
       s.reference===items[i].reference&&s.conversationSha256===items[i].conversationSha256))return null;
  return fresh;
 }
 const live=(s,i)=>s.source&&items[i].source&&s.source.jobId===items[i].source.jobId&&
  s.source.taskId===items[i].source.taskId&&s.source.chat===chat&&s.source.reference===s.reference;
 const active=async()=>Boolean((await current())?.items.some(live));
 const reserve=async()=>(await current())?.remainingMs??null;
 const discard=async reason=>{
  reader.diagnostic(reason);
  await rpc('discard');
  return null;
 };
 const skip=async(deferred=[])=>{
  if(await active()){
   await rpc('finish',navTaskId,deferred);
   reader.diagnostic('room_no_match');
  }
  return null;
 };
 let submitted=false;
 try{
  if(!items.some(live))return await discard('room_inactive');
  let replies=null;
  if(navTaskId){
   const result=await phone.inspectDirectRead(scope,active);
   if(result?.state==='running')return 'llm_navigation_wait';
   if(result?.state==='timeout'&&items.length>1){
    const split=await rpc('timeout');
    reader.diagnostic(split===true?'room_timeout_closed':'room_timeout_stale');
    return null;
   }
   if(result?.state==='unmatched')return await skip();
   if(result?.state!=='observed'||!Array.isArray(result.replies))return await discard('room_unverified');
   replies=result.replies;
   if(!replies.length&&result.coverage==='no_native_quote')return await discard('room_no_native_quote');
   if(!replies.length&&result.coverage==='unable_to_open')return await discard('room_unable_to_open');
  }
  // Verify the outgoing task before asking for a read. At completion only
  // matching codes need another corroboration. Bound concurrent GETs and
  // wait for the whole group before releasing the shared phone lease.
  const proofs=[];
  for(let base=0;base<items.length;base+=5){
   const group=await Promise.all(items.slice(base,base+5).map(async(item,offset)=>{
    const i=base+offset;
    if(!live(item,i)||replies&&!replies.some(r=>r.bookingCode===code(item.reference)))return null;
    const fixed={...item,chat,navTaskId};
    const authorize=async()=>{
     const fresh=await current();
     return Boolean(fresh&&live(fresh.items[i],i));
    };
    try{
     const receipt=await reader.verifyOriginal({fixed,ownerId,authorize,reserve,source:item.source});
     if(!receipt||!replies)return receipt;
     const decision=await reader.decide(fixed,receipt,replies);
     if(!decision)return null;
     const {task,intent,replySha256,messageSha256,conversationSha256}=decision;
     return {scanId:item.scanId,task,intent,replySha256,messageSha256,conversationSha256};
    }catch{return null;}
   }));
   proofs.push(...group.filter(Boolean));
  }
  // Coverage counts unique quotes corroborated against live originals,
  // including negative or uncertain replies. Only finish counts bookings.
  if(replies)reader.diagnostic(proofs.length===items.length?'room_all_verified':'room_partial');
  // A receipt GET can fail for just one of the quotes. Keep that item
  // retryable even in a mixed batch. A scan id alone can never pass the
  // server's proof checks. Absent or conflicting codes are final skips.
  const deferred=replies?items.filter(item=>
   !proofs.some(p=>p.scanId===item.scanId)&&
   replies.filter(r=>r.bookingCode===code(item.reference)).length===1
  ).map(({scanId})=>({scanId,deferred:true})):[];
  if(replies&&!proofs.length&&deferred.length<items.length)return await skip(deferred);
  if(!proofs.length)return await discard(replies?'room_no_match':'room_source_missing');
  if(!navTaskId){
   if(await phone.foregroundDirectRoom(scope,active,reserve)!==true)return await discard('room_launch_unverified');
   submitted=true;
   const task=await phone.submitDirectRead(scope,active,reserve);
   if(!validTask(task)||await rpc('bind',task)!==true)return 'llm_navigation_uncertain';
   reader.diagnostic('room_submitted');
   return 'llm_navigation_submitted';
  }
  if(!await active())return null;
  const count=await rpc('finish',navTaskId,[...proofs,...deferred]);
  if(Number.isSafeInteger(count?.queued)&&count.queued>0&&count.queued<=proofs.length){
   reader.diagnostic('room_handoff');
   return 'desk_queued';
  }
  if(!Number.isSafeInteger(count)||count<=0||count>proofs.length)return null;
  // The transaction already enqueued each recipient. Wake the tenant's
  // durable dispatcher once, even if multiple originals were confirmed.
  try{await dispatchNotice?.();}catch{/* outbox scheduler recovers */}
  reader.diagnostic('room_committed');
  return 'llm_scan_confirmed';
 }catch{
  // Never retry an ambiguous POST. A bound task can still be inspected
  // under the next live lease; an unbound claim expires on its own.
  reader.diagnostic(submitted?'room_submission_uncertain':'room_read_interrupted');
  return submitted?'llm_navigation_uncertain':navTaskId?'llm_navigation_wait':null;
 }
}
