const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nativeBatch,native,screen}=require('./fixtures/mobilerun-native-quote.cjs');
const room='合成櫃檯';
const prefix='回覆預約通知用的訊息。預約通知用的原始訊息：';
const load=()=>import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
async function batch(){
 const {sources,row}=await nativeBatch(3,room);
 const refs=sources.map(s=>s.reference);
 function preview(i,pos,text){
  const r=row(i,pos,text),[q,reply]=r.children;
  q.className='android.widget.LinearLayout';delete q.text;
  q.contentDescription=reply.contentDescription=prefix+sources[i].original.slice(0,70)+'…';
  return r;
 }
 return {refs,preview,row};
}
test('AC513-OBS-01: normal native replies carry text for LLM classification, not a confirmation decision',async()=>{
 const {refs,preview}=await batch();const mod=await load();
 assert.equal(typeof mod.nativeLlmReplyCandidates,'function');
 const result=mod.nativeLlmReplyCandidates(screen([preview(2,0,'幫忙安排妥當囉'),preview(0,1,'這時段要再等一下'),preview(1,2,'已登記預約')],room),room,refs);
 assert.deepEqual(result,[{reference:refs[0],replyText:'這時段要再等一下',source:'native_quote_preview'},{reference:refs[1],replyText:'已登記預約',source:'native_quote_preview'},{reference:refs[2],replyText:'幫忙安排妥當囉',source:'native_quote_preview'}]);
 assert.ok(!JSON.stringify(result).includes('合成會員'));assert.ok(!JSON.stringify(result).includes('0900000000'));assert.ok(!JSON.stringify(result).includes('decision'));
});
test('AC513-OBS-02: description-only native quote is a candidate, not a source receipt; truncated codes are not candidates',async()=>{
 const {refs,preview}=await batch();const {nativeLlmReplyCandidates:read}=await load();
 const r=preview(0,0,'已登記');r.children[0].children=[];
 assert.deepEqual(read(screen([r],room),room,refs),[{reference:refs[0],replyText:'已登記',source:'native_quote_preview'}]);
 const q=r.children[0],reply=r.children[1];q.contentDescription=reply.contentDescription=prefix+'預約識別碼：'+refs[0].replaceAll('-','').slice(0,8)+'…';
 assert.deepEqual(read(screen([r],room),room,refs),[]);
});
test('AC513-OBS-03: wrong room, ordinary message, duplicate/cancelled/contradictory quote or out-of-scope booking reject',async()=>{
 const {refs,preview}=await batch();const {nativeLlmReplyCandidates:read}=await load();
 assert.deepEqual(read(screen([preview(0,0,'成功')],'另一房'),room,refs),[]);
 const plain=preview(0,0,'成功');plain.children.shift();assert.deepEqual(read(screen([plain],room),room,refs),[]);
 assert.deepEqual(read(screen([preview(0,0,'成功'),preview(0,1,'未成功')],room),room,refs),[]);
 const cancelled=preview(0,0,'成功');const [q,t]=cancelled.children;
 q.contentDescription=t.contentDescription=prefix+'-----取消預約-----\n'+q.contentDescription.slice(prefix.length);
 assert.deepEqual(read(screen([cancelled],room),room,refs),[]);
 const mismatch=preview(0,0,'成功');mismatch.children[1].contentDescription=preview(1,0,'成功').children[1].contentDescription;
 assert.deepEqual(read(screen([mismatch],room),room,refs),[]);
 assert.deepEqual(read(screen([preview(0,0,'成功')],room),room,refs.slice(1)),[]);
});
test('AC513-OBS-04: device adapter reads ready, idle, authorized phone without tapping or sending',async()=>{
 const {refs,preview}=await batch();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='a1234567-1234-4234-8234-123456789012',calls=[];
 const fetchImpl=async(url,opts)=>{calls.push([url,opts.method]);return new Response(JSON.stringify(url.endsWith('/ui-state')?screen([preview(0,0,'已確認')],room):{id:deviceId,platform:'android',state:'ready',activeTaskId:null}));};
 const phone=mobilerunPhone({key:'synthetic-test-key',deviceId,fetchImpl});
 const result=await phone.observeLlmReplyCandidates({chat:room,references:refs},async()=>true);
 assert.deepEqual(result,[{reference:refs[0],replyText:'已確認',source:'native_quote_preview'}]);
 assert.deepEqual(calls.map(([url,method])=>[url.endsWith('/ui-state'),method]),[[false,'GET'],[true,'GET'],[false,'GET']]);
 calls.length=0;
 await assert.rejects(phone.observeLlmReplyCandidates({chat:room,references:refs},async()=>false),/REPLY_OBSERVATION_UNAUTHORIZED/);
 assert.equal(calls.length,0);
 let granted=0;
 calls.length=0;
 await assert.rejects(phone.observeLlmReplyCandidates({chat:room,references:refs},async()=>++granted<3),/REPLY_OBSERVATION_UNAUTHORIZED/);
 assert.deepEqual(calls.map(([url,method])=>[url.endsWith('/ui-state'),method]),[[false,'GET'],[true,'GET']]);
});
test('AC513-OBS-05: actual observed replies enter the model only under separate authorization, and remain semantic intent',async()=>{
 const {refs,preview}=await batch();const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const deviceId='a1234567-1234-4234-8234-123456789012';
 const fetchImpl=async(url)=>new Response(JSON.stringify(url.endsWith('/ui-state')?screen([preview(0,0,'確認完成')],room):{id:deviceId,platform:'android',state:'ready',activeTaskId:null}));
 const phone=mobilerunPhone({key:'synthetic-test-key',deviceId,fetchImpl});
 const scope={chat:room,references:refs};let calls=0;
 const model=async request=>{calls++;assert.deepEqual(JSON.parse(request.input),{replies:[{index:0,replyText:'確認完成'}]});return {results:[{index:0,intent:'confirmed'}]};};
 assert.deepEqual(await phone.observeLlmReplyIntents(scope,async()=>true,async()=>false,model),[]);
 assert.equal(calls,0);
 assert.deepEqual(await phone.observeLlmReplyIntents(scope,async()=>true,async()=>true,model),[{reference:refs[0],intent:'confirmed'}]);
 assert.equal(calls,1);
});
