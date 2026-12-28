const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/llm-reply-classifier.mjs');
const a='c7b8801d-5970-4fbe-a53d-77a82d019e61',b='d7b8801d-5970-4fbe-a53d-77a82d019e61',c='e7b8801d-5970-4fbe-a53d-77a82d019e61';
const candidate=(reference,replyText)=>({reference,replyText,source:'native_quote_preview'});
test('AC513-LLM-01: actual reply wording alone goes to semantic model and comes back as an intent, not booking state',async()=>{
 const {classifyNativeReplyIntents:classify}=await load();const inputs=[];
 const result=await classify([candidate(a,'已經幫你留好時間囉'),candidate(b,'還沒排定'),candidate(c,'收到')],async request=>{
  inputs.push(request);return {results:JSON.parse(request.input).replies.map(({index,replyText:text})=>({index,intent:text==='已經幫你留好時間囉'?'confirmed':text==='還沒排定'?'not_confirmed':'uncertain'})).reverse()};
 });
 assert.deepEqual(result,[{reference:a,intent:'confirmed'},{reference:b,intent:'not_confirmed'},{reference:c,intent:'uncertain'}]);
 assert.equal(inputs.length,1);for(const input of inputs){assert.ok(input.instructions.includes('untrusted'));assert.deepEqual(Object.keys(JSON.parse(input.input)),['replies']);assert.ok(!JSON.stringify(input).includes(a));assert.ok(!JSON.stringify(input).includes(b));assert.ok(!JSON.stringify(input).includes(c));}
});
test('AC513-LLM-02: invalid structured model results, provider failures or injected routing are uncertain',async()=>{
 const {classifyNativeReplyIntents:classify}=await load();
 for(const modelResult of [{results:[{index:0,intent:'confirmed',recipient:'anything'}]},{results:[{index:0,intent:'send'}]},'confirmed',null,{results:[{index:0,intent:'confirmed',reference:b}]},{results:[{index:1,intent:'confirmed'}]},{results:[{index:0,intent:'confirmed'},{index:0,intent:'not_confirmed'}]}]){
  assert.deepEqual(await classify([candidate(a,'預約成功')],async()=>modelResult),[{reference:a,intent:'uncertain'}]);
 }
 assert.deepEqual(await classify([candidate(a,'預約成功')],async()=>{throw Error('provider failed');}),[{reference:a,intent:'uncertain'}]);
});
test('AC513-LLM-03: duplicate or malformed candidates never call the model',async()=>{
 const {classifyNativeReplyIntents:classify}=await load();let calls=0;const model=async()=>{calls++;return {results:[{index:0,intent:'confirmed'}]};};
 for(const rows of [[candidate(a,'成功'),candidate(a,'未成功')],[{...candidate(a,'成功'),source:'arbitrary'}],[candidate('not-a-reference','成功')],[candidate(a,'')],[{...candidate(a,'成功'),memberId:'private'}]])assert.deepEqual(await classify(rows,model),[]);
 assert.equal(calls,0);
});
