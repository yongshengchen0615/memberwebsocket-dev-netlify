import {isOaConfirmation} from './oa-confirmation.mjs';

// This is an outgoing adapter only. The protected host receives a derived
// purpose-specific key, never a worker bearer, service key, callback or URL.
const utf8=new TextEncoder();
const keyOf=raw=>crypto.subtle.importKey('raw',raw,{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
const sign=(key,text)=>crypto.subtle.sign('HMAC',key,utf8.encode(text));
const hex=raw=>Array.from(new Uint8Array(raw),n=>n.toString(16).padStart(2,'0')).join('');
async function limited(response){
  const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
  let bytes=0,content='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)return content+decoder.decode();
      if((bytes+=value.byteLength)>1284096)throw Error('RECOGNITION_SIZE');
      content+=decoder.decode(value,{stream:true});
    }
  }finally{await reader.cancel();}
}

export function recognitionTransport(endpoint,secret,send=fetch){
  if(typeof endpoint!=='string'||!/^https:\/\/[a-z0-9.-]+\.([a-z]{2,})\/internal\/line-reply$/u.test(endpoint)
    ||typeof secret!=='string'||secret.length<32)return null;
  return async (action,scope,timeout)=>{
    const key=await keyOf(await sign(await keyOf(utf8.encode(secret)),'bmwhojszsnxliekkhrka/952/v1'));
    const id=crypto.randomUUID(),body=JSON.stringify({id,issued:Date.now(),action,scope});
    const response=await send(endpoint,{method:'POST',redirect:'error',cache:'no-store',credentials:'omit',
      headers:{'content-type':'application/json','x-line-proof':hex(await sign(key,'request\n'+body))},
      body,signal:AbortSignal.timeout(timeout)});
    const proof=response.headers.get('x-line-proof');
    if(response.status!==200||!proof||!/^[a-f0-9]{64}$/u.test(proof))return null;
    const data=await limited(response);
    if(!await crypto.subtle.verify('HMAC',key,Uint8Array.from(proof.match(/../g),v=>parseInt(v,16)),
      utf8.encode('response\n'+id+'\n'+data)))return null;
    return JSON.parse(data);
  };
}

const bound=(scope,result)=>result&&Object.entries(scope).every(([k,v])=>result[k]===v);
const opaque=id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/u.test(id);
function crop(image){
  const {width:w,height:h,rgb}=image??{};
  return Number.isInteger(w)&&Number.isInteger(h)&&w>=100&&w<=1280&&h>=24&&h<=256&&w*h<=160000
    &&typeof rgb==='string'&&rgb.length===4*w*h&&/^[a-zA-Z0-9+/]+$/u.test(rgb);
}

// Only bound observations can enter semantic classification. Do not forward
// arbitrary result keys, reply text, OCR input or unpaired images to Postgres.
async function frameProof(ids,replyId,role,proof,image){
  if(!opaque(proof?.frameId)||Object.keys(proof).length!==6||proof.operationId!==ids.operationId||
    proof.replyReference!==ids.replyReference||proof.replyId!==replyId||proof.role!==role)return false;
  const bytes=Uint8Array.from(atob(image.rgb),ch=>ch.charCodeAt(0));
  try{return proof.sha256===hex(await crypto.subtle.digest('SHA-256',bytes));}
  finally{bytes.fill(0);}
}

export async function evidence(scope,result){
  const {expiresAt,...ids}=scope;
  const {originKey,...required}=ids;
  const fail={...ids,result:'failed'};
  if(typeof ids.replyReference!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(ids.replyReference)
    ||ids.reference!==ids.replyReference.replaceAll('-','').slice(0,10)
    ||result?.status!=='observed'||!bound(required,result)||!opaque(result.replyId)
    ||!crop(result.quoteImage)||!crop(result.originalImage))return fail;
  const {firstAt,jumpAt,secondAt,replyId,quoteImage,originalImage,quoteProof,originalProof,
    accountId,roomId,nativeId,receiptId}=result;
  if(![accountId,roomId,nativeId,receiptId].every(opaque)||nativeId===receiptId||result.replyId===nativeId)return fail;
  // These four identifiers come from a fresh independent receipt lookup.
  // The SQL claim carries only a comparator, never stored raw provider IDs.
  const raw=utf8.encode(['normal-line-origin/v1',ids.replyReference,accountId,roomId,nativeId,receiptId].join('\n'));
  try{if(hex(await crypto.subtle.digest('SHA-256',raw))!==originKey)return fail;}
  finally{raw.fill(0);}
  if(quoteProof?.frameId===originalProof?.frameId||quoteProof?.sha256===originalProof?.sha256
    ||!await frameProof(ids,replyId,'quote',quoteProof,quoteImage)
    ||!await frameProof(ids,replyId,'original',originalProof,originalImage))return fail;
  const [a,b,c]=[firstAt,jumpAt,secondAt].map(Date.parse);
  if(!(a<b&&b<c&&c-a<=15000&&c<Date.parse(expiresAt)))return fail;
  return {...ids,accountId,roomId,nativeId,receiptId,replyId,firstAt,jumpAt,secondAt,quoteImage,originalImage,quoteProof,originalProof,
    result:isOaConfirmation(result.replyText)?'confirmed':'review'};
}

export function recognitionWorker({request,worker,deviceId,deviceHint=false}){
  if(typeof request!=='function')return null;
  return {
    record:(lease,jobId,taskId,replyReference,messageSha256)=>
      worker(lease,'record',jobId,{taskId,replyReference,messageSha256}),
    async receipt(lease,jobId,taskId){
      const scope=await worker(lease,'origin',jobId);
      if(!scope||scope.taskId!==taskId||scope.jobId!==jobId)return;
      const receipt=await request('receipt',scope,2500).catch(()=>null);
      if(!bound(scope,receipt)||receipt.direction!=='outgoing'
        ||![receipt.accountId,receipt.roomId,receipt.nativeId,receipt.receiptId].every(opaque)
        ||receipt.nativeId===receipt.receiptId||!Number.isFinite(Date.parse(receipt.sentAt))
        ||!/^[0-9a-f]{64}$/u.test(receipt.messageSha256))return worker(lease,'unbound',jobId);
      const {accountId,roomId,nativeId,receiptId,sentAt,messageSha256}=receipt;
      const sealed=await worker(lease,'seal',jobId,{...scope,accountId,roomId,nativeId,receiptId,sentAt,messageSha256,direction:'outgoing'});
      if(sealed===false)await worker(lease,'unbound',jobId);
    },
    async idle(lease,phase,phone){
      if(phase==='off'){
        if(deviceHint)return null;
        // Preflight uses no screen or member data. Even a previously sealed
        // origin is insufficient to boot after loss of reader capability.
        const ready=await request('ready',{deviceId},2500).catch(()=>null);
        if(!deviceId||ready?.deviceId!==deviceId||ready?.available!==true){
          await worker(lease,'suspend');
          return null;
        }
        if(await worker(lease,'start')!==true)return null;
        await phone.resume();
        return 'resume';
      }
      // One operation per lease. The existing dispatcher selects the next
      // eligible tenant. A timeout never repeats a tap or starts a second one.
      const scope=await worker(lease,'claim');
      if(!scope){
        // Reconcile a completed cycle on the first safe tick after an
        // uncertain read. SQL still excludes any in-flight operation.
        if(await worker(lease,'stop')!==true)return null;
        await phone.stop();
        return 'reserve_stop';
      }
      const remaining=Math.min(16500,Date.parse(scope.expiresAt)-Date.now()-1000);
      let response=null;
      if(remaining>0){
        try{response=await request('observe',scope,remaining);}catch{/* fail closed */}
      }
      // If the response was lost the remote device may still be in use.
      // SQL fences the entire device until this operation's short deadline.
      if(!['observed','blocked'].includes(response?.status))return 'recognition_unresolved';
      try{await worker(lease,'finish',scope.jobId,await evidence(scope,response));}catch{/* no retry */}
      const device=await phone.status();
      if(device?.state==='ready'&&device.busy===false&&
        await worker(lease,'stop',scope.jobId,{operationId:scope.operationId})===true){
        await phone.stop();
        return 'reserve_stop';
      }
      return 'recognition';
    },
  };
}
