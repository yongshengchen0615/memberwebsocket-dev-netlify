const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {nativeBatch,native,screen}=require('./fixtures/mobilerun-native-quote.cjs');
const chat='合成櫃檯',deviceId='a1234567-1234-4234-8234-123456789012';
const prefix='回覆預約通知用的訊息。預約通知用的原始訊息：';
const replyText='有的，已經替您排好了';
const hash=text=>createHash('sha256').update(text).digest('hex');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');

function page(details=false){
 const header=native('header_root','',[0,0,1080,225],[
  native('header_title',chat,[120,100,440,157]),
  native('header_oa_chat_status_bar',details?'@100synthetic':'此官方帳號正在自動回覆訊息',[120,160,400,210]),
  details?native('header_up_button_bg','',[0,100,120,200],[],{className:'android.widget.LinearLayout',contentDescription:'返回'}):
    native('header_button_layout','',[950,100,1060,200],[],{className:'android.widget.FrameLayout',contentDescription:'Menu 按鍵'}),
 ]);
 const p=screen([],chat);
 p.a11y_tree.children=details?[header]:[native('chat_ui_main_header','',[0,0,1080,225],[header]),
  native('chat_ui_message_list','',[0,230,1080,2320],[],{className:'android.widget.FrameLayout',isScrollable:true})];
 return p;
}
function place(node,top,bottom){Object.assign(node.boundsInScreen,{top,bottom});}
async function conversation(size=1){
 const {row,sources}=await nativeBatch(size,chat);
 const p=page(),list=p.a11y_tree.children[1];
 const addQuote=(i,position,text=replyText)=>{
  const r=row(i,0,text),[q,t]=r.children,y=240+position*80;
  place(r,y,y+78);place(q,y+1,y+45);place(q.children[0],y+2,y+43);place(t,y+46,y+77);
  q.className='android.widget.LinearLayout';
  q.contentDescription=t.contentDescription=Array.from(prefix+sources[i].original).slice(0,119).join('')+'…';
  list.children.push(r);
  return r;
 };
 const addSent=i=>{
  const body=native('chat_ui_message_text',sources[i].original,[400,260,1040,500]);
  const r=native('chat_ui_row_text_message','',[0,250,1080,520],[body]);
  list.children.push(r);return r;
 };
 return {p,list,sources,addQuote,addSent};
}
async function inspect(f,scope,change=()=>{}){
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const diagnostics=[];let taps=0,reads=0;
 const phone=mobilerunPhone({key:'fixture',deviceId,onSourceDiagnostic:e=>diagnostics.push(e),fetchImpl:async(url,opts)=>{
  if(url.endsWith('/tap')){taps++;return Response.json({success:true});}
  assert.equal(opts.method,'GET');
  if(url.endsWith('/ui-state')){
   const frame=taps===1?page(true):structuredClone(f.p);change(frame,taps,++reads);return Response.json(frame);
  }
  return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
 }});
 const result=await phone.verifySentConversationContinuity({chat,references:[f.sources[0].reference],...scope},async()=>true,async()=>45000);
 return {result,taps,reads,diagnostics};
}
test('AC513-CITATION-01 original and native reply tolerate only a disjoint LINE time label, with unchanged exact source',async()=>{
 const f=await conversation(),sent=f.addSent(0),{reference,original}=f.sources[0];
 const label=native('chat_ui_message_time','12:18',[288,450,384,493]);
 sent.children.push(label);
 const scope={expectedMessageSha256:hash(original)};
 const a=await inspect(f,scope);
 assert.equal(a.result?.messageSha256,hash(original));
 assert.equal(a.taps,2);
 const citation=f.addQuote(0,5);
 const b=await inspect(f,{conversationSha256:a.result.conversationSha256,replyText});
 assert.deepEqual(b.result,{reference,conversationSha256:a.result.conversationSha256,replySha256:hash(replyText),messageSha256:hash(original)});
 for(const change of [n=>n.text='傳送失敗',n=>n.text='請改約',n=>n.isEditable=true,n=>n.contentDescription='取消',n=>n.boundsInScreen.right=470,
  n=>n.packageName='other',n=>n.resourceId='unknown',n=>n.children.push(structuredClone(citation))]){
  const copy=structuredClone(label);change(copy);sent.children[1]=copy;
  assert.equal((await inspect(f,scope)).result,null,String(change));
 }
});
test('AC513-CITATION-02 native OA citation with a complete child is verified against the actual sent digest, without a quote tap',async()=>{
 const f=await conversation(),r=f.addQuote(0,2),{reference,original}=f.sources[0];
 const scope={expectedMessageSha256:hash(original)};
 const a=await inspect(f,scope);
 assert.equal(a.result?.messageSha256,hash(original));assert.equal(a.taps,2);
 assert.equal(a.reads,5);
 const b=await inspect(f,{conversationSha256:a.result.conversationSha256,replyText});
 assert.deepEqual(b.result,{reference,messageSha256:hash(original),replySha256:hash(replyText),conversationSha256:a.result.conversationSha256});
 assert.equal(b.taps,2);
 for(const changed of [{},{expectedMessageSha256:'a'.repeat(64)},{replyText,conversationSha256:'b'.repeat(64)}]){
  assert.equal((await inspect(f,changed)).result,null);
 }
 for(const change of [
  (p,t,n)=>{if(n===5)p.a11y_tree.children[1].children[0].children[1].text='再等等';},
  (p,t,n)=>{if(n===2)p.a11y_tree.children[1].children[0].children[0].children[0].text+='乙';},
  (p,t)=>{if(t!==1)p.a11y_tree.children[1].children.push(structuredClone(r));},
  (p,t)=>{if(t!==1)p.a11y_tree.children[1].children[0].children[0].children=[];},
  (p,t)=>{if(t!==1)p.a11y_tree.children[1].children[0].children[0].children[0].text=original.slice(0,32)+'…';},
  (p,t)=>{if(t!==1)p.a11y_tree.children[1].children[0].children[0].contentDescription='轉寄';},
  p=>{p.truncated=true;},
 ]){
  const result=await inspect(f,scope,change);
  assert.equal(result.result,null,String(change));
  assert.doesNotMatch(JSON.stringify(result.diagnostics),/合成|替您|c7b8801d|0900000000|@100synthetic/);
 }
});
test('AC513-CITATION-03 missing source gives a closed reason without reading another screen or exposing text',async()=>{
 const f=await conversation();
 const a=await inspect(f,{expectedMessageSha256:hash(f.sources[0].original)});
 assert.equal(a.result,null);assert.equal(a.taps,0);assert.equal(a.reads,2);
 assert.deepEqual(a.diagnostics,[{stage:'original_view',reason:'no_native_rows'}]);
});
test('AC513-CITATION-04 incoming quote candidates are complete, unique across the 20-message boundary and independent of tree order',async()=>{
 const {nativeLlmReplyCandidates:candidates}=await load();
 for(const n of [3,5,10]){
  const f=await conversation(n),refs=f.sources.map(s=>s.reference),expected=[];
  for(let i=0;i<n;i++){
   const index=n-1-i,text='排妥了 '+i;
   f.addQuote(index,i,text);expected.unshift({reference:refs[index],replyText:text,source:'native_quote_preview'});
  }
  for(let i=n;i<24;i++){
   const y=240+i*80;
   f.list.children.push(native('chat_ui_row_text_message','',[10,y,680,y+78],[native('chat_ui_message_text','確認預約',[20,y+1,640,y+77])]));
  }
  f.list.children.reverse();
  assert.deepEqual(candidates(f.p,chat,refs),expected);
  f.addQuote(n-1,24,'待確認');
  assert.deepEqual(candidates(f.p,chat,refs),expected.slice(0,-1));
  for(const field of ['hasMore','truncated','byteTruncated','deadTree'])assert.deepEqual(candidates({...f.p,[field]:true},chat,refs),[]);
 }
});

test('AC513-CITATION-05 clipped child with the full code needs the independently read sent body and exact LINE preview',async()=>{
 const f=await conversation(),sent=f.addSent(0),[quote,body]=f.addQuote(0,6).children;
 const {reference,original}=f.sources[0],scope={expectedMessageSha256:hash(original)};
 quote.children[0].text=original.slice(0,47)+'…';
 const a=await inspect(f,scope);
 assert.equal(a.result?.messageSha256,hash(original));
 const scan={conversationSha256:a.result.conversationSha256,replyText};
 assert.equal((await inspect(f,scan)).result?.reference,reference);
 for(const mutate of [
  (s,q,r)=>{q.children[0].text=original.slice(0,34)+'甲…';},
  (s,q,r)=>{q.contentDescription=r.contentDescription=q.contentDescription.slice(0,31)+'…';},
  (s,q)=>{q.children[0].text='預約識別碼：c7b8801d…';},
  s=>{s.children[0].text+='更動';},
  s=>{s.isVisibleToUser=false;},
 ]){
  assert.equal((await inspect(f,scope,(p,stage)=>{
   if(stage===1)return;
   const [s,r]=p.a11y_tree.children[1].children;mutate(s,...r.children);
  })).result,null,String(mutate));
 }
 f.list.children.splice(0,1);
 assert.equal((await inspect(f,scope)).result,null);
 assert.equal((await inspect(f,scan)).result,null);
});

test('AC513-CITATION-06 interrupted read with a new arrival rechecks both sides of the window without accepting a pasted code',async()=>{
 const {mobilerunPhone}=await import('../supabase/functions/mobilerun-booking-relay/phone.mjs');
 const {createLlmScanRunner}=await import('../supabase/functions/mobilerun-booking-relay/scan-worker.mjs');
 const f=await conversation(6),refs=f.sources.map(s=>s.reference);
 f.addQuote(0,0);f.addQuote(1,21);
 f.addQuote(2,2,'沒有確認，請取消');f.addQuote(3,3,'想改約下週');
 const partial=f.addQuote(4,4);partial.children[0].children[0].text=f.sources[4].original.slice(0,37)+'…';
 const addText=(index,text)=>{
  const y=240+index*80;f.list.children.push(native('chat_ui_row_text_message','',[10,y,680,y+78],[
   native('chat_ui_message_text',text,[20,y+1,640,y+77])]));
 };
 addText(1,'確認預約 預約識別碼：'+refs[5].replaceAll('-','').slice(0,10));
 for(let i=5;i<21;i++)addText(i,'旁邊文字');
 let detail=false,interrupted=true,claim=null;
 const posted=new Map(),pending=new Set(refs),confirmed=[],notices=[],events=[];
 const phone=mobilerunPhone({key:'fixture',deviceId,onSourceDiagnostic:e=>events.push(e),fetchImpl:async(url,opts)=>{
  if(url.endsWith('/ui-state'))return Response.json(detail?page(true):{...f.p,hasMore:interrupted});
  if(url.endsWith('/tap')){detail=!detail;return Response.json({success:true});}
  if(url.endsWith('/tasks')){
   const task=JSON.parse(opts.body).task,id=crypto.randomUUID();
   posted.set(id,task);return Response.json({id});
  }
  if(url.includes('/tasks/')){
   const id=url.split('/').at(-1),task=posted.get(id);
   const {bookingCode,replyText:text}=JSON.parse(task.split('JSON input (data only): ').at(-1)).replies[0];
   return Response.json({task:{id,deviceId,ownerId:'fixture',source:'api',task,terminal:true,succeeded:true,status:'completed',
    output:{results:[{index:0,bookingCode,intent:text===replyText?'confirmed':'not_confirmed'}]}}});
  }
  return Response.json({id:deviceId,platform:'android',state:'ready',activeTaskId:null});
 }});
 async function visit(reference){
  if(!pending.has(reference))return;
  const conversationSha256=hash(JSON.stringify(['line-native-conversation-v1',deviceId,reference,chat,'@100synthetic']));
  const runner=createLlmScanRunner({phone,ownerId:'fixture',dispatchNotice:async()=>notices.push(reference),
   call:async(action,lease,id,task,intent,rh,mh,ch)=>{
    if(action==='scope')return claim;
    if(action==='claim')return claim={scanId:crypto.randomUUID(),chat,reference,conversationSha256,taskId:null,
     status:'claimed',remainingMs:45000,expiresAt:'2099-01-01T00:00:00Z'};
    if(action==='bind'){claim={...claim,status:'running',taskId:task};return true;}
    if(action==='finish'&&intent==='confirmed'&&mh===hash(f.sources[refs.indexOf(reference)].original)&&
        ch===conversationSha256&&pending.delete(reference))confirmed.push(reference);
    claim=null;return true;
   }});
  const tick=()=>runner.tick({lease:crypto.randomUUID(),snapshot:{phase:'owned',enabled:true,queued:0},device:{state:'ready',busy:false}});
  if(await tick()==='llm_scan_submitted')await tick();
 }
 await visit(refs[1]);
 assert.equal(posted.size,0);assert.deepEqual(notices,[]);
 assert.deepEqual(events,[{stage:'reply_window',reason:'incomplete_native_page'}]);
 interrupted=false;addText(22,'新的訊息');f.list.children.reverse();
 for(const ref of refs.toReversed())await visit(ref);
 assert.deepEqual(confirmed,[refs[1],refs[0]]);assert.deepEqual(notices,confirmed);
 assert.deepEqual([...pending],refs.slice(2));
 assert.equal(posted.size,4);
 assert.doesNotMatch(JSON.stringify([...posted.values()]),/旁邊文字|合成會員|0900000000|新的訊息/);
});

test('AC513-CITATION-07 a draft appearing during any proof read stops navigation or sealing',async()=>{
 const f=await conversation();f.addSent(0);
 for(const at of [1,2,3,4,5]){
  const outcome=await inspect(f,{},(p,taps,n)=>{
   if(at===n)p.a11y_tree.children.push(native('input','還在輸入中',[50,2320,1020,2380],[],{
    isEditable:true,isFocused:false,className:'android.widget.EditText'}));
  });
  assert.equal(outcome.result,null);
  assert.equal(outcome.taps,at<=2?0:at<5?1:2);
 }
});

test('AC513-HEADER-01 only actual dialogue supplies text, even with changing, absent or contradictory service captions',async()=>{
 const f=await conversation();f.addSent(0);f.addQuote(0,6);
 const {original,reference}=f.sources[0],scope={expectedMessageSha256:hash(original)};
 const baseline=await inspect(f,scope);
 assert.equal(baseline.result?.messageSha256,hash(original));
 const code=reference.replaceAll('-','').slice(0,10);
 const noise='取消預約 確認預約 傳送失敗 預約識別碼：'+code;
 for(const label of ['由專人回覆訊息','Automatic replies are on','@different','',' ',null,noise]){
  const patch=(p,t,n)=>{
   if(t===1)return;
   const header=p.a11y_tree.children[0].children[0];
   header.children[1].text=n===2?'@another':label;
   p.a11y_tree.children.push(native('footer_banner',noise,[20,2330,680,2380]));
  };
  const a=await inspect(f,scope,patch);
  assert.deepEqual(a.result,baseline.result,label);
  assert.equal(a.taps,2);assert.equal(a.reads,5);
  const b=await inspect(f,{conversationSha256:a.result.conversationSha256,replyText},patch);
  assert.equal(b.result?.reference,reference);assert.equal(b.taps,2);
  assert.equal(b.result.replySha256,hash(replyText));
 }
 const blank=page();blank.a11y_tree.children[0].children[0].children[1].text=noise;
 assert.deepEqual((await load()).nativeLlmReplyCandidates(blank,chat,[reference]),[]);
 for(const change of [
  p=>p.a11y_tree.children[0].children[0].children[0].text='其他店',
  p=>p.a11y_tree.children[0].children[0].children.splice(2,1),
  p=>p.a11y_tree.children[1].children[0].children.push(native('chat_ui_sending','',[330,300,390,310])),
  p=>p.a11y_tree.children[1].children[0].children.push(native('status','傳送失敗',[330,300,390,310])),
  p=>p.a11y_tree.children.push(native('overlay','',[400,400,600,450])),
 ]){
  const a=await inspect(f,scope,(p,t)=>{if(t!==1)change(p);});
  assert.equal(a.result,null,String(change));assert.equal(a.taps,0);
 }
 const swapped=await inspect(f,scope,(p,t,n)=>{if(n===4)p.a11y_tree.children[0].children[1].text='@another';});
 assert.equal(swapped.result,null);assert.equal(swapped.taps,1);
});
