const {test}=require('node:test');
const assert=require('node:assert/strict');
const modulePath='../supabase/functions/mobilerun-booking-relay/recognition.mjs';
const uuid=()=>crypto.randomUUID();
const raw={...Object.fromEntries('operationId tenantId destinationId jobId deviceId roomId nativeId receiptId accountId taskId routeEpoch'.split(' ').map(k=>[k,uuid()])),
  replyReference:'abc12345-67'+uuid().slice(11),reference:'abc1234567',expiresAt:'2026-01-01T00:00:14Z'};
const crop={width:120,height:40,rgb:'A'.repeat(19200)};
const original={...crop,height:24,rgb:'B'.repeat(11520)};
const proof=(role,img,replyId)=>({role,operationId:permit.operationId,replyReference:permit.replyReference,replyId,
 frameId:uuid(),sha256:require('node:crypto').createHash('sha256').update(Buffer.from(img.rgb,'base64')).digest('hex')});
const {accountId,roomId,nativeId,receiptId,...permit}=raw;
permit.originKey=require('node:crypto').createHash('sha256').update(
 ['normal-line-origin/v1',raw.replyReference,accountId,roomId,nativeId,receiptId].join('\n')).digest('hex');
const sample={...raw,status:'observed',replyText:'已幫你訂好',replyId:uuid(),firstAt:'2026-01-01T00:00:00Z',
 jumpAt:'2026-01-01T00:00:01Z',secondAt:'2026-01-01T00:00:02Z',quoteImage:crop,originalImage:original};
sample.quoteProof=proof('quote',crop,sample.replyId);
sample.originalProof=proof('original',original,sample.replyId);
test('AC-952-NORMAL independent statement semantics and strict operation binding',async()=>{
 const {evidence}=await import(modulePath);
 for(const replyText of ['已幫你訂好','已經幫您排好時間囉！','這一筆預約已經替您預留好時段','您好，預約已經確認，謝謝您！']){
  const result=await evidence(permit,{...sample,replyText},async()=>({result:'confirmed'}));
  assert.equal(result.result,'confirmed',replyText);
  assert.equal(Object.hasOwn(result,'replyText'),false);
  assert.equal(result.originKey,permit.originKey);
  assert.equal(result.nativeId,nativeId);
 }
 for(const replyText of ['已幫你訂好嗎','尚未預約成功','可以預約','候補已確認','已確認，請改明天','已經取消了','收到','您確定已幫你訂好？','已幫你訂好，如有空','已留好嗎','已安排好\n還在等待']){
  assert.equal((await evidence(permit,{...sample,replyText},async()=>({result:'uncertain'}))).result,'review',replyText);
 }
 assert.equal((await evidence({...permit,originKey:'0'.repeat(64)},sample)).result,'failed');
 assert.equal((await evidence(raw,sample)).result,'failed','a raw receipt cannot be a claim');
 for(const patch of [...Object.keys(raw).filter(k=>k!=='expiresAt').map(k=>({[k]:uuid()})),
  {replyId:raw.nativeId},{status:'blocked'},{firstAt:sample.jumpAt},{secondAt:permit.expiresAt},
  {originalProof:{...sample.originalProof,role:'quote'}},
  {originalProof:{...sample.originalProof,frameId:sample.quoteProof.frameId}},
  {quoteProof:{...sample.quoteProof,operationId:uuid()}},
  {quoteProof:{...sample.quoteProof,replyReference:'abc12345-67'+uuid().slice(11)}},
  {originalImage:crop,originalProof:proof('original',crop,sample.replyId)},
  {originalProof:null},{quoteImage:{...crop,rgb:'C'.repeat(19200)}},
  {originalImage:null},{quoteImage:{...crop,rgb:'invalid'}}]){
  const record=await evidence(permit,{...sample,...patch});
  assert.equal(record.result,'failed');
  assert.equal(Object.hasOwn(record,'quoteImage'),false);
 }
});

test('AC-952-NORMAL missing deployment, invalid receipt, untrusted result and lost read never confirm',async()=>{
 const {recognitionTransport,recognitionWorker}=await import(modulePath);
 for(const url of [null,'https://host.invalid','http://host.invalid/internal/line-reply',
  'https://u@host.invalid/internal/line-reply','https://host.invalid/internal/line-reply?other']){
  assert.equal(recognitionTransport(url,'x'.repeat(36)),null);
 }
 const calls=[],lease=uuid();
 const worker=async(l,action)=>{assert.equal(lease,l);calls.push(action);return {...permit,expiresAt:new Date(Date.now()+9000).toISOString()};};
 const recognition=recognitionWorker({worker,request:async()=>{throw Error('lost')},deviceHint:true});
 await recognition.receipt(lease,permit.jobId,permit.taskId);
 assert.deepEqual(calls,['origin','unbound']);
 assert.equal(await recognition.idle(lease,'off',{}),null);
 assert.equal(await recognition.idle(lease,'owned',{}),'recognition_unresolved');
 assert.deepEqual(calls,['origin','unbound','claim']);
});

test('AC-952-LLM-01 only the structured model decision determines new semantic confirmation after pair verification',async()=>{
 const {evidence}=await import(modulePath);
 const seen=[];
 const classifier=async (text)=>{seen.push(text);return {result:'confirmed'};};
 const colloquial='那個時段都敲定了，等您來';
 const result=await evidence(permit,{...sample,replyText:colloquial},classifier);
 assert.equal(result.result,'confirmed');
 assert.deepEqual(seen,[colloquial]);
 assert.equal(Object.hasOwn(result,'replyText'),false);
 assert.equal((await evidence(permit,sample)).result,'review','no configured model must not fall back to old words');
 assert.equal((await evidence(permit,sample,async()=>({result:'waiting'}))).result,'review');
 for(const output of [null,'confirmed',{result:'confirmed',bookingId:'unexpected'},{result:'uncertain'},{result:'not_confirmed'}]){
  assert.equal((await evidence(permit,sample,async()=>output)).result,'review');
 }
 assert.equal((await evidence(permit,sample,async()=>{throw Error('provider unavailable');})).result,'review');
 assert.equal((await evidence(permit,{...sample,replyText:'',originalProof:null},classifier)).result,'failed');
 assert.deepEqual(seen,[colloquial],'invalid proof must never call model');
});

test('AC-952-LLM-02 explicit model-enabled adapter sends only one bounded text payload and parses structured response',async()=>{
 const {openaiReplyClassifier}=await import(modulePath);
 const requests=[];
 const fake=async(url,opts)=>{requests.push({url,opts});return Response.json({status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"result":"confirmed"}'}]}]});};
 assert.equal(openaiReplyClassifier({enabled:false,model:'test-model',key:'synthetic',send:fake}),null);
 assert.equal(openaiReplyClassifier({enabled:true,model:'',key:'synthetic',send:fake}),null);
 const model=openaiReplyClassifier({enabled:true,model:'test-model',key:'synthetic',send:fake});
 assert.deepEqual(await model('都幫您安排妥當了',{expiresAt:new Date(Date.now()+7000).toISOString()}),{result:'confirmed'});
 assert.equal(requests.length,1);
 const {url,opts}=requests[0];
 assert.equal(url,'https://api.openai.com/v1/responses');
 assert.equal(opts.redirect,'error');
 const body=JSON.parse(opts.body);
 assert.equal(body.store,false);
 assert.equal(body.input,'都幫您安排妥當了');
 assert.equal(body.text.format.strict,true);
 assert.deepEqual(body.text.format.schema.properties.result.enum,['confirmed','not_confirmed','waiting','uncertain']);
 assert.equal(body.text.format.schema.additionalProperties,false);
 assert(!('tools' in body));
 assert.doesNotMatch(opts.body,/tenantId|replyReference|quoteImage|operationId|memberId/);
 assert.deepEqual(await model('已完成',{expiresAt:'2000-01-01T00:00:00Z'}),{result:'uncertain'});
 assert.equal(requests.length,1,'expired operation must not call provider');
 for(const response of [{status:'incomplete',output:[]},{status:'completed',output:[{type:'message',content:[{type:'refusal',refusal:'no'}]}]},{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:'{"result":"confirmed","extra":true}'}]}]}]){
  const failing=openaiReplyClassifier({enabled:true,model:'test-model',key:'synthetic',send:async()=>Response.json(response)});
  assert.deepEqual(await failing('已完成',{expiresAt:new Date(Date.now()+7000).toISOString()}),{result:'uncertain'});
 }
});
