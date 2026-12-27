// Optional offline cross-runtime test, run with the locked CPU environment.
// No web server, real API key, database or phone is involved.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
test('AC-952-BRIDGE protected adapter, SDK boundary, inference and Edge classification',async()=>{
 const {recognitionTransport,evidence}=await import('../../MemberWebsocket-dev/supabase/functions/mobilerun-booking-relay/recognition.mjs');
 const uuid=()=>crypto.randomUUID();
 const base={deviceId:'aa76b478-5d29-4ef0-81da-f5a2ec2f5dc2',tenantId:uuid(),routeEpoch:uuid(),jobId:uuid(),destinationId:uuid(),
   taskId:uuid(),reference:'abc1234567'};
 const origin={...base,accountId:uuid(),nativeId:uuid(),roomId:uuid(),receiptId:uuid()};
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
 const result=await request('observe',permit,16000);
 assert.equal(result?.status,'observed',result?.reason);
 assert.equal(evidence(permit,result).result,'confirmed');
 for(tamper of ['request','response'])assert.equal(await request('receipt',base,2000),null);
 tamper=false;
 assert.equal((await request('observe',{...permit,nativeId:uuid()},16000)).status,'blocked');
 assert.equal(taps,1);
});
