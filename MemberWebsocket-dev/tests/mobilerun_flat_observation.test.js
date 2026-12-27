const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nativeBatch}=require('./fixtures/mobilerun-native-quote.cjs');
const label='回覆預約通知用的訊息。預約通知用的原始訊息：';
async function batch(n){
 const {sources}=await nativeBatch(n,'合成櫃檯');
 const {countFlatQuoteText}=await import('./helpers/mobilerun-flat-observation.mjs');
 // Match the two observed lengths without using live identifiers or content.
 const cards=sources.map(({original},i)=>{
  const t=original.replace('現場安排',i%2?'合成甲':'甲');
  assert.equal(t.length,i%2?108:106);
  const d=(label+t).slice(0,119)+'…';
  return [
   {resourceId:'chat_ui_replied_original',className:'LinearLayout',d},
   {resourceId:'chat_ui_message_text',className:'TextView',d,t:i%3===2?'預約成功':'確認預約'},
   {resourceId:'chat_ui_content_text',className:'TextView',t},
  ];
 });
 const ids=sources.map(s=>s.reference);
 // Flat UI has no original-message, sender or room binding. Reorder the
 // nodes to prove that the aggregate does not use adjacency or geometry.
 const report=(rows=cards,scope=ids,extra={})=>{
  const nodes=rows.flat().reverse();
  return countFlatQuoteText({nodes,nodeCount:nodes.length,total:nodes.length,offset:0,truncated:false,hasMore:false,...extra},scope);
 };
 return {cards,report,ids};
}
for(const n of [3,5,10])test('AC952-FLAT-01: '+n+' interleaved descriptions are text evidence only',async()=>{
 const {cards,report}=await batch(n);
 const ordinary={resourceId:'chat_ui_message_text',className:'TextView',t:cards[0][2].t};
 const shuffled=[...cards.map(c=>c[1]),ordinary,...cards.map(c=>c[2]).reverse(),...cards.map(c=>c[0])];
 assert.deepEqual(report(shuffled),{textMatches:n,literalReplies:n});
 // Exact copied UI is indistinguishable. No ID, position, payload or
 // result consumable as a receipt is returned even for a perfect copy.
 assert.deepEqual(report(structuredClone(cards)),{textMatches:n,literalReplies:n});
 assert.deepEqual(report([ordinary]),{textMatches:0,literalReplies:0});
});
test('AC952-FLAT-02: loss or alteration of one of the three independent fields, duplicates and collisions',async()=>{
 const {cards,report,ids}=await batch(3);
 for(const mutate of [
  a=>a[0].d=a[0].d.slice(0,-1),
  a=>a[0].t='額外正文',
  a=>a[1].d=cards[1][0].d,
  a=>a[1].d=a[0].d=a[0].d.replace('原始訊息','轉寄'),
  a=>a[2].t=a[2].t.replace('12:20','12:21'),
  a=>a[2].t=a[2].t.split('預約技師')[0],
  a=>a[2].d=a[0].d,
  a=>a[2].t+='…',
  a=>a[2].t+='\n預約識別碼：c7b8801d10',
  a=>a[1].className='LinearLayout',
  a=>a.splice(0,1), a=>a.splice(1,1), a=>a.splice(2,1),
  a=>a.push({...a[1],t:'取消'}),
  a=>a.push({...a[0]}), a=>a.push({...a[2]}),
 ]){
  const copy=structuredClone(cards[0]);mutate(copy);
  assert.deepEqual(report([copy]),{textMatches:0,literalReplies:0},String(mutate));
 }
 const collision=ids[0].replace('1070','1071');
 assert.deepEqual(report(cards,[...ids,collision]),{textMatches:2,literalReplies:2});
 assert.deepEqual(report(cards,[ids[0].slice(0,10)]),{textMatches:0,literalReplies:0});
 cards[0][1].t='確認預約？';cards[1][1].t='取消';
 assert.deepEqual(report(),{textMatches:3,literalReplies:1});
});
test('AC952-FLAT-03: incomplete pages and inconsistent counters cannot establish uniqueness',async()=>{
 const {cards,report,ids}=await batch(3);
 for(const extra of [{total:10},{nodeCount:8},{offset:1},{truncated:true},{hasMore:true},{hasMore:undefined}]){
  assert.deepEqual(report(cards,ids,extra),{textMatches:0,literalReplies:0});
 }
});
test('AC952-FLAT-04: real-world wording and exact copied text cannot supply missing native provenance',async()=>{
 const {cards,report,ids}=await batch(10);
 const {nativeQuoteSourceHints}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const examples=['已經為您安排好了','預約成功','確認預約','沒有空位','改成明天','請問預約成功了嗎？','這次預約已保留','好的','尚未確認','稍等一下'];
 cards.forEach((card,i)=>card[1].t=examples[i]);
 assert.deepEqual(report(),{textMatches:10,literalReplies:2});
 const nodes=cards.flat();
 const page={nodes,total:nodes.length,nodeCount:nodes.length,hasMore:false,offset:0,truncated:false};
 // Even a perfect textual copy cannot substitute for a trusted source.
 const sources=ids.map((reference,i)=>({reference,original:cards[i][2].t}));
 assert.deepEqual(nativeQuoteSourceHints(page,'合成櫃檯',sources),[]);
 assert.deepEqual(nativeQuoteSourceHints(page,'合成櫃檯',[]),[]);
});
