// Optional offline cross-runtime test, run with the locked CPU environment.
// No web server, real API key, database or phone is involved.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
test('AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification',async()=>{
 const {recognitionTransport,evidence}=await import('../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/recognition.mjs');
 const uuid=()=>crypto.randomUUID();
 const base={deviceId:'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',tenantId:uuid(),routeEpoch:uuid(),jobId:uuid(),destinationId:uuid(),
   taskId:uuid(),reference:'abc1234567',replyReference:'abc12345-67fa-4111-8222-012345678901'};
 const origin={...base,accountId:uuid(),nativeId:uuid(),roomId:uuid(),receiptId:uuid()};
 const keyOf=r=>createHash('sha256').update(['normal-line-origin/v1',r.replyReference,
   r.accountId,r.roomId,r.nativeId,r.receiptId].join('\n'),'utf8').digest('hex');
 const ledger={...origin,direction:'outgoing',sentAt:new Date().toISOString(),messageSha256:'a'.repeat(64)};
 const permit={...origin,operationId:uuid(),expiresAt:new Date(Date.now()+17900).toISOString()};
 let tamper=false,taps=0;
 const send=async(url,options)=>{
   const input={body:options.body,proof:options.headers['x-line-proof']};
   if(tamper==='request')input.body+=' ';
   const python=spawnSync(process.env.PYTHON||'python3',['-B','test_processor.py'],{cwd:__dirname,
     input:JSON.stringify({input,ledger,permit}),encoding:'utf8',timeout:15000,maxBuffer:2000000});
   assert.equal(python.status,0,python.stderr);
   const {body,status,headers,taps:count}=JSON.parse(python.stdout);
   taps+=count;
   return new Response(tamper==='response'?body+' ':body,{status,headers});
 };
 const request=recognitionTransport('https://test.invalid/internal/line-reply','fixture-'.repeat(5),send);
 assert.deepEqual(await request('receipt',base,2000),ledger);
 assert.deepEqual(await request('ready',{deviceId:base.deviceId},2500),{deviceId:base.deviceId,available:true});
 permit.expiresAt=new Date(Date.now()+17900).toISOString();
 const claim={...base,operationId:permit.operationId,expiresAt:permit.expiresAt,originKey:keyOf(ledger)};
 const result=await request('observe',claim,16000);
 assert.equal(result?.status,'observed',result?.reason);
 assert(!('originKey' in result));
 const sourceFields=['accountId','roomId','nativeId','receiptId'];
 for(const field of sourceFields)assert.equal(result[field],origin[field]);
 const evidenceResult=await evidence(claim,result,async text=>{assert.equal(text,result.replyText);return {result:'confirmed'};});
 assert.equal(evidenceResult.result,'confirmed');
 assert.equal(evidenceResult.replyReference,base.replyReference);
 assert.equal(evidenceResult.originKey,claim.originKey);
 for(const field of sourceFields)assert.equal(evidenceResult[field],origin[field]);
 assert(!('replyText' in evidenceResult));
 for(const role of ['quote','original']){
   const proof=evidenceResult[role+'Proof'];
   assert.equal(proof.role,role);
   assert.equal(proof.replyReference,base.replyReference);
   assert.equal(proof.replyId,result.replyId);
   assert.equal(proof.operationId,permit.operationId);
 }
 const other='abc12345-67fa-4111-8222-012345678902';
 const {quoteProof,originalProof,quoteImage,originalImage}=result;
 for(const patch of [
   {accountId:uuid()},{roomId:uuid()},{nativeId:uuid()},{receiptId:uuid()},
   {replyReference:other},
   {originalProof:{...originalProof,replyReference:other}},
   {quoteProof:{...quoteProof,role:'original'}},
   {quoteProof:{...quoteProof,frameId:originalProof.frameId}},
   {originalProof:{...originalProof,operationId:uuid()}},
   {originalProof:{...originalProof,replyId:uuid()}},
   {originalProof:null},
   {quoteImage:originalImage,originalImage:quoteImage},
   {quoteImage:originalImage,quoteProof:{...quoteProof,sha256:originalProof.sha256}}
 ]){
   const rejected=await evidence(claim,{...result,...patch});
   assert.equal(rejected.result,'failed');
   assert(sourceFields.every(field=>!(field in rejected)));
   assert(!('quoteImage' in rejected||'originalImage' in rejected||'replyText' in rejected));
 }
 for(tamper of ['request','response'])assert.equal(await request('receipt',base,2000),null);
 tamper=false;
 assert.equal((await request('receipt',{...base,replyReference:other},2000)).status,'blocked');
 permit.expiresAt=new Date(Date.now()+17900).toISOString();
 const wrongOrigin={...claim,expiresAt:permit.expiresAt,originKey:keyOf({...origin,nativeId:uuid()})};
 assert.equal((await request('observe',wrongOrigin,16000)).status,'blocked');
 assert.equal((await request('observe',permit,16000)).status,'blocked');
 assert.equal(taps,1);
});
