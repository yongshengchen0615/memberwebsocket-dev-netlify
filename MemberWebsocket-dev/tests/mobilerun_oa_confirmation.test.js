const {test}=require('node:test');
const assert=require('node:assert/strict');
const {native,screen,nativeBatch}=require('./fixtures/mobilerun-native-quote.cjs');

test('AC-952-OA-WORDS natural completed bookings and only unconditional statements',async()=>{
 const {isOaConfirmation:accept}=await import('../supabase/functions/mobilerun-booking-relay/oa-confirmation.mjs');
 const yes=['確認預約','預約成功','已安排好','已幫您登記','已經為你安排好了喔！','已經確認',
  '時段已確認','您的預約已完成','已替您完成預約','您好，已幫您安排妥當，謝謝！',
  '已為您保留時段','已登記','幫您安排好了','預約已經確認囉','預約確定了','登記完成',
  '好的，已為您確認預約','已幫您登記，請準時到店','已經幫您預約成功囉！🙏'];
 for(const text of yes)assert.equal(accept(text),true,text);
 for(const text of ['OK','收到','沒問題','好','不確定','還要確認','已收到預約','已轉達','會幫您安排',
  '請確認預約','預約識別碼：0123456789','幫我登記','登記','安排好','不行','已安排好嗎',
  '已安排好了？','已安排好\n但時段要改','尚未安排好','未幫您登記','改期','改期已確認',
  '已安排好，改明天','已幫您登記，改期至週五','已登記，但現在不確定','已登記，等候補',
  '只能改到明天','取消預約','取消已確認','預約失敗','已為您取消','有空才會登記','好像已安排好',
  '已幫您登記 16:30','已幫您登記，需換技師','已安排好\u200b','已幫您登記，請先付款',
  '不確定是否已安排好','請問預約成功了嗎？','已安排好\n','確認預約，尚待確認',null,{},'已'.repeat(200)])
  assert.equal(accept(text),false,String(text));
});

test('AC-952-OA-WORDS the same phrase in plain chat is inert, only a stable native reply qualifies',async()=>{
 const {nativeOaPairDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const chat='合成專屬櫃檯';
 const {row,sources:[{reference,original}]}=await nativeBatch(1,chat);
 const page=(text,plain=false)=>{
  const sent=native('chat_ui_row_text_message','',[370,180,1060,390],[
   native('chat_ui_message_text',original,[400,190,1050,370])]);
  const incoming=row(0,2,text);
  if(plain){
   incoming.children.shift();
   delete incoming.children[0].contentDescription;
  }
  return screen([sent,incoming],chat);
 };
 for(const phrase of ['已安排好','已幫您登記']){
  const matches=(a,b)=>nativeOaPairDigests(a,b,chat,[reference]);
  assert.equal((await matches(page(phrase),page(phrase))).length,1);
  assert.deepEqual(await matches(page(phrase,true),page(phrase,true)),[]);
  for(const other of ['預約成功','不確定','需要改期']){
   assert.deepEqual(await matches(page(phrase),page(other)),[]);
   if(other!=='預約成功')assert.deepEqual(await matches(page(other),page(other)),[]);
  }
 }
});
