// Signature contract: https://docs.mobilerun.ai/webhooks
const encoder=new TextEncoder();
const eventIdPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const taskIdPattern=/^[A-Za-z0-9-]{1,100}$/;
const terminalTypes=new Set(['task.run.completed','task.run.failed','task.run.cancelled']);
const bodyLimit=65536;
const empty=status=>new Response(null,{status});
export async function handleRelayWebhook(request,{secret,ownerId,accept,now=Date.now()}){
 if(!secret||!ownerId)return empty(503);
 if(request.method!=='POST')return empty(405);
 const header=request.headers.get('X-Mobilerun-Timestamp')??'';
 const signature=/^sha256=([a-f\d]{64})$/i.exec(request.headers.get('X-Mobilerun-Signature')??'');
 if(!signature||!/^\d{13}$/.test(header)||Math.abs(now-Number(header))>300000)return empty(400);
 if(Number(request.headers.get('content-length'))>bodyLimit)return empty(413);
 const reader=request.body?.getReader();
 if(!reader)return empty(400);
 const prefix=encoder.encode(header+'.');
 const bytes=new Uint8Array(prefix.length+bodyLimit);
 bytes.set(prefix);
 let end=prefix.length;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   if(end+value.length>bytes.length){await reader.cancel();return empty(413);}
   bytes.set(value,end);end+=value.length;
  }
 }catch{return empty(400);}
 finally{reader.releaseLock();}
 const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
 const digest=Uint8Array.from(signature[1].match(/../g),b=>Number.parseInt(b,16));
 if(!await crypto.subtle.verify('HMAC',key,digest,bytes.subarray(0,end)))return empty(400);
 let event;
 try{event=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(prefix.length,end)));}catch{return empty(400);}
 if(!event||event.schemaVersion!==1)return empty(400);
 // Dashboard diagnostics use a separate ID namespace. A valid probe must not wake any job.
 if(event.type==='webhook.test'&&/^test_[a-f0-9]{16}$/.test(event.id??'')){
   return empty(event.ownerId===ownerId?204:403);
 }
 if(!eventIdPattern.test(event.id??''))return empty(400);
 if(event.ownerId!==ownerId||!terminalTypes.has(event.type))return empty(204);
 const taskId=event.data?.taskId??event.data?.task?.id??event.data?.id;
 if(!taskIdPattern.test(taskId??''))return empty(204);
 // Persist only these identifiers. Success must be checked with the status API by the worker.
 try{await accept({eventId:event.id,taskId});}catch{return empty(503);}
 return empty(202);
}
