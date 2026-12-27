const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nativeBatch,native}=require('./fixtures/mobilerun-native-quote.cjs');

// Synthetic parent-child AndroidState only. The observed flat page alone
// supplies neither these parent links nor a receipt for a particular room.
const room='合成櫃檯';
const label='回覆預約通知用的訊息。預約通知用的原始訊息：';
async function batch(size){
 const {sources,row,read}=await nativeBatch(size,room);
 sources.forEach((s,i)=>{s.original=s.original.replace('現場安排',i%2?'合成甲':'甲');});
 function observed(i,position=0,text='確認預約'){
  const r=row(i,position,text),[quote,reply]=r.children;
  quote.className='android.widget.LinearLayout';
  delete quote.text;
  const preview=Array.from(label+sources[i].original).slice(0,119).join('')+'…';
  quote.contentDescription=reply.contentDescription=preview;
  return r;
 }
 return {sources,observed,read};
}

for(const size of [5,10])test('AC952-OA-ROW-01: '+size+' interleaved replies need a complete independently matched child, return only references',async()=>{
 const {sources,observed,read}=await batch(size);
 const rows=sources.map((_,i)=>observed((i*3+1)%size,i,i%2?'預約成功':'確認預約'));
 const ids=sources.map(s=>s.reference);
 for(const r of rows)assert.equal(Array.from(r.children[0].contentDescription).length,120);
 assert.deepEqual(read(rows),ids);
 assert.deepEqual(read(rows),ids);
 assert.deepEqual(read(rows,sources,'同名其他對話'),[]);
 assert.deepEqual(read(rows.flatMap(r=>r.children)),[]);
 const [quote]=rows[0].children;
 // A different final technician is entirely outside the shared preview.
 const original=quote.children[0].text;
 const edited=original.replace('合成甲','合成乙');
 assert.notEqual(edited,original);
 assert.equal((label+edited).slice(0,119),(label+original).slice(0,119));
 quote.children[0].text=edited;
 assert.deepEqual(read(rows),ids.filter((_,i)=>i!==1));
});

test('AC952-OA-ROW-02: reject incomplete, conflicting, hidden, foreign, misplaced and disallowed observations',async()=>{
 const {sources,observed,read}=await batch(2);
 for(const mutate of [
  q=>delete q.contentDescription,
  (q,t)=>delete t.contentDescription,
  (q,t)=>t.contentDescription=q.contentDescription=q.contentDescription.slice(0,-2)+'…',
  (q,t)=>t.contentDescription=q.contentDescription=q.contentDescription.replace('回覆','轉寄'),
  (q,t)=>t.contentDescription=q.contentDescription=q.contentDescription.replace('12:20','12:21'),
  (q,t)=>t.contentDescription=q.contentDescription=q.contentDescription.replace('…','...'),
  (q,t)=>t.contentDescription=sources[0].original,
  q=>q.className='android.widget.TextView',
  q=>q.text=sources[0].original,
  q=>q.children[0].isVisibleToUser=false,
  q=>q.children[0].packageName='other',
  q=>q.children[0].className='android.widget.EditText',
  q=>q.children[0].text=q.children[0].text.slice(0,-1),
  q=>q.children[0].text=sources[1].original,
  q=>q.children[0].text=q.contentDescription,
  q=>q.children[0].text+='…',
  q=>q.children.push({...q.children[0],isVisibleToUser:false}),
  q=>q.children[0].boundsInScreen.left=0,
  (q,t)=>t.className='android.widget.EditText',
  (q,t)=>t.text='確認預約？',
  (q,t)=>t.text='確認預約\u200b',
  (q,t)=>t.text='取消',
  (q,t,r)=>r.children.push(...q.children.splice(0)),
  (q,t,r)=>r.children.push({...t,isVisibleToUser:false}),
  (q,t,r)=>r.children.push(native('metadata','轉寄',[20,205,80,230])),
 ]){
  const r=observed(0);
  mutate(...r.children,r);
  assert.deepEqual(read([r]),[],String(mutate));
 }
 const first=observed(0),second=observed(1,1);
 const conflict=observed(0,2,'取消');
 conflict.isVisibleToUser=false;
 assert.deepEqual(read([first,second,conflict]),[sources[1].reference]);
 const detached={...first.children[0].children[0],isVisibleToUser:false};
 assert.deepEqual(read([first,second,detached]),[sources[1].reference]);
 detached.boundsInScreen={left:5,right:500,top:2500,bottom:2560};
 assert.deepEqual(read([first,second,detached]),[sources[1].reference]);
 assert.deepEqual(read([first,observed(1,0)]),[]);
});

test('AC-952-OA-READ: only complete native quote bodies are hashed for the independent server check',async()=>{
 const {nativeSubmissionDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {screen}=require('./fixtures/mobilerun-native-quote.cjs');
 const {sources,observed}=await batch(5);
 const refs=sources.map(s=>s.reference);
 const digest=body=>require('node:crypto').createHash('sha256').update(body).digest('hex');
 const rows=[1,4,0,2,3].map((n,i)=>observed(n,i));
 const inspect=(input=refs)=>nativeSubmissionDigests(screen(rows,room),room,input);
 const expected=sources.map(({reference,original})=>({reference,messageSha256:digest(original)}));
 assert.deepEqual(await inspect(),expected);
 assert.deepEqual(await inspect([...refs,refs[0]]),expected.slice(1));
 assert.deepEqual(await inspect(refs.map(r=>r.slice(0,10))),[]);
 assert.deepEqual(await nativeSubmissionDigests({nodes:rows},room,refs),[]);
 rows[0].children[1].text='好';
 assert.deepEqual(await inspect(),expected.filter((_,i)=>i!==1));
 // The last character isn't shown in the short description. A changed
 // full child must yield a different value that cannot match the sent one.
 const child=rows[1].children[0].children[0];
 child.text=child.text.slice(0,-1)+'乙';
 const changed=await inspect();
 assert.equal(changed.at(-1).messageSha256,digest(child.text));
 assert.notEqual(changed.at(-1).messageSha256,expected[4].messageSha256);
 assert.doesNotMatch(JSON.stringify(changed),/合成|預約|項目|技師/);
});

test('AC-952-OA-TEN-01: exactly ten characters in the original first line, never a shortened legacy ID',async()=>{
 const {nativeSubmissionDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {screen}=require('./fixtures/mobilerun-native-quote.cjs');
 const {sources,observed}=await batch(1);
 const {reference,original}=sources[0];
 const code=reference.replaceAll('-','').slice(0,10);
 assert.match(code,/^[0-9a-f]{10}$/);
 const inspect=text=>{
  const r=observed(0);
  const [quote,reply]=r.children;
  quote.children[0].text=text;
  // Recompute the descriptions for each invalid original. A stale preview
  // must not be the reason that an incorrect first line is rejected.
  const description=Array.from(label+text);
  assert.ok(description.length>120);
  quote.contentDescription=reply.contentDescription=description.slice(0,119).join('')+'…';
  return nativeSubmissionDigests(screen([r],room),room,[reference]);
 };
 assert.equal((await inspect(original)).length,1);
 for(const value of [code.slice(0,8),code.slice(0,9),code+'0',reference,reference.replaceAll('-',''),
  code.slice(0,9)+'…',code+'…',code+' ',code.toUpperCase(),code.slice(0,9)+'g',' '+code]){
  assert.deepEqual(await inspect(original.replace(code,value)),[],value);
 }
 for(const text of ['轉寄\n'+original,'-----取消預約-----\n'+original,original.replace('：',':'),
  original+'\n預約識別碼：'+code,original.replace('預約識別碼：'+code+'\n\n','')+'\n預約識別碼：'+code])
  assert.deepEqual(await inspect(text),[]);
});

test('AC-952-OA-TEN-02: mixed old and new native quotes, wrong room, ordinary post, collision and reread',async()=>{
 const {nativeSubmissionDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {screen}=require('./fixtures/mobilerun-native-quote.cjs');
 const {sources,observed}=await batch(10);
 const refs=sources.map(s=>s.reference);
 const order=[8,4,7,3,0,6,1,9,5,2];
 const rows=order.map((i,pos)=>{
  const r=observed(i,pos,i%2?'確認預約':'預約成功');
  if(i%2===0)return r;
  const [q,reply]=r.children;
  const code=refs[i].replaceAll('-','').slice(0,10);
  const legacy=[code.slice(0,8),refs[i],code.slice(0,9),code+'b',code.slice(0,9)+'…'][(i-1)/2];
  const t=sources[i].original.replace(code,legacy);
  q.children[0].text=t;
  q.contentDescription=reply.contentDescription=Array.from(label+t).slice(0,119).join('')+'…';
  return r;
 });
 const inspect=async (list,expected,provided=refs)=>(await nativeSubmissionDigests(screen(list,room),expected,provided)).map(r=>r.reference);
 const valid=refs.filter((_,i)=>i%2===0);
 const saved=structuredClone(rows);
 assert.deepEqual(await inspect(rows,room),valid);
 assert.deepEqual(await inspect(rows,'另一櫃檯'),[]);
 assert.deepEqual(await inspect(rows,room),valid);
 assert.deepEqual(rows,saved);
 const twin=refs[0].slice(0,-1)+'2';
 assert.notEqual(twin,refs[0]);
 assert.deepEqual(await inspect(rows,room,[...refs,twin]),valid.slice(1));
 const post=observed(0);
 post.children=[native('chat_ui_message_text',sources[0].original,[20,210,660,380])];
 assert.deepEqual(await inspect([post],room),[]);
 assert.deepEqual(await inspect([observed(0),observed(0,1)],room),[]);
});
