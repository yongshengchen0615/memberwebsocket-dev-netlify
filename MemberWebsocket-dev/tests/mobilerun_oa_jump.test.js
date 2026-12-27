const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {nativeBatch,native,screen}=require('./fixtures/mobilerun-native-quote.cjs');

const room='合成櫃檯';
const prefix='回覆預約通知用的訊息。預約通知用的原始訊息：';
async function fixture(){
  const {nativeOaJumpTarget:target,nativeOaJumpDigests:digests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {sources,row}=await nativeBatch(2,room);
  const [{reference,original}]=sources;
  const refs=[reference],proof={reference,messageSha256:createHash('sha256').update(original).digest('hex')};
  function before({clipped=true,wording='確認預約',text=original}={}){
    const incoming=row(0,2,wording);
    const [quote,reply]=incoming.children;
    quote.children[0].text=text;
    if(clipped){
      quote.className='android.widget.LinearLayout';
      quote.contentDescription=reply.contentDescription=Array.from(prefix+text).slice(0,119).join('')+'…';
    }else reply.contentDescription=text;
    return screen([incoming],room);
  }
  function after(text=original){
    return screen([native('chat_ui_row_text_message','',[380,180,1060,565],[
      native('chat_ui_message_text',text,[400,182,1040,562])],{contentDescription:text})],room);
  }
  return {before,after,original,proof,other:sources[1],
    aim:(a,b,input=refs)=>target(a,b,room,input),
    read:(a,b,c,d,input=refs)=>digests(a,b,c,d,room,input)};
}

test('AC-952-OA-JUMP-01: two exact native quote readings select one point, two new outgoing readings bind the full source',async()=>{
  const {before,after,proof,aim,read}=await fixture();
  for(const clipped of [true,false]){
    const a=before({clipped}),b=before({clipped}),c=after(),d=after();
    const saved=structuredClone([a,b,c,d]);
    assert.deepEqual(await aim(a,b),{point:{x:340,y:667},...proof});
    assert.deepEqual(await read(a,b,c,d),[proof]);
    assert.deepEqual([a,b,c,d],saved);
    // A still-visible quote must agree with the original reply in both reads.
    c.a11y_tree.children.push(before({clipped}).a11y_tree.children[1]);
    assert.deepEqual(await read(a,b,c,d),[]);
    assert.deepEqual(await read(a,b,c,structuredClone(c)),[proof]);
    c.a11y_tree.children[2].children[1].text='預約成功';
    assert.deepEqual(await read(a,b,c,structuredClone(c)),[]);
  }
});

test('AC-952-OA-JUMP-02: one full UUID and a unique stable, clickable, unoccluded ten-character quote are mandatory',async()=>{
  const {before,after,aim,read,proof,other,original}=await fixture();
  const code=proof.reference.replaceAll('-','').slice(0,10);
  for(const input of [null,[],[code],[proof.reference,other.reference],[proof.reference,proof.reference]]){
    assert.equal(await aim(before(),before(),input),null);
    assert.deepEqual(await read(before(),before(),after(),after(),input),[]);
  }
  for(const id of [code.slice(0,8),code.slice(0,9)+'…',code+'0',proof.reference,other.reference.replaceAll('-','').slice(0,10)]){
    const a=before({text:original.replace(code,id)});
    assert.equal(await aim(a,structuredClone(a)),null);
  }
  for(const mutate of [
    (root,q)=>q.isClickable=false,
    (root,q)=>delete q.isClickable,
    (root,q)=>q.children=[],
    (root,q)=>q.isVisibleToUser=false,
    (root,q)=>q.packageName='other',
    (root,q)=>q.contentDescription+='…',
    (root,q)=>q.children[0].boundsInScreen.right=310,
    (root,q,r)=>r.text='尚未確認預約',
    root=>root.children.push(after().a11y_tree.children[1]),
    root=>root.children.push(before().a11y_tree.children[1]),
    root=>root.children.push(native('overlay','',[310,640,390,700])),
    root=>root.children.push(native('overlay','',[310,85,390,100])),
    root=>root.children.push(native('chat_ui_message_text',original,[350,2500,1050,2800],[],{isVisibleToUser:false})),
    root=>root.children.push(native('chat_ui_message_list','',[0,620,1080,2300],root.children.splice(1),{isScrollable:true})),
  ]){
    const a=before(),root=a.a11y_tree;
    mutate(root,...root.children[1].children);
    assert.equal(await aim(a,structuredClone(a)),null,String(mutate));
    assert.deepEqual(await read(a,structuredClone(a),after(),after()),[],String(mutate));
  }
});

test('AC-952-OA-JUMP-03: reread disagreement, reused nodes, flat data, wrong room or window never count as a jump',async()=>{
  const {before,after,aim,read,original}=await fixture();
  const a=before(),b=before(),c=after();
  assert.equal(await aim(a,a),null);
  assert.equal(await aim(a,before({wording:'預約成功'})),null);
  assert.equal(await aim(a,before({text:original.slice(0,-1)+'乙'})),null);
  b.a11y_tree.children[1].children[0].boundsInScreen.left++;
  assert.equal(await aim(a,b),null);
  assert.deepEqual(await read(a,before(),c,c),[]);
  assert.deepEqual(await read(a,before(),before(),before()),[]);
  assert.deepEqual(await read(a,before(),c,{nodes:c.a11y_tree.children}),[]);
  const reused=after();
  reused.a11y_tree.children[0]=a.a11y_tree.children[0];
  assert.deepEqual(await read(a,before(),reused,after()),[]);
  for(const change of [
    s=>s.a11y_tree.children[0].text='其他櫃檯',
    s=>s.a11y_tree.children[0].boundsInScreen.left++,
    s=>s.device_context.screen_bounds.height++,
    s=>s.phone_state.keyboardVisible=true,
    s=>s.truncated=true,
    s=>s.a11y_tree.children.push(native('chat_ui_message_list','',[0,175,1080,2300],s.a11y_tree.children.splice(1),{isScrollable:true})),
  ]){
    const d=after();
    change(d);
    assert.deepEqual(await read(a,before(),d,structuredClone(d)),[],String(change));
  }
});

test('AC-952-OA-JUMP-04: wrong, clipped, overlaid, hidden, duplicated, failed or inbound landing messages are rejected',async()=>{
  const {before,after,read,original,other}=await fixture();
  for(const text of [other.original,original.slice(0,-1)+'乙',original+' ',original.slice(0,-1)+'…']){
    assert.deepEqual(await read(before(),before(),after(text),after(text)),[]);
  }
  for(const mutate of [
    (root,r)=>r.contentDescription='轉寄 '+original,
    (root,r)=>r.contentDescription=original.slice(0,-1),
    (root,r)=>r.packageName='other',
    (root,r)=>r.children[0].isVisibleToUser=false,
    (root,r)=>r.children[0].boundsInScreen.left=370,
    (root,r)=>{for(const n of [r,...r.children]){n.boundsInScreen.left-=350;n.boundsInScreen.right-=350;}},
    root=>root.children.push(native('overlay','',[420,220,490,265])),
    root=>root.children.push(native('chat_ui_sending','',[300,280,315,305])),
    root=>root.children.push(after().a11y_tree.children[1]),
    root=>root.children.push(native('chat_ui_content_text',original,[100,2500,960,2600],[],{isVisibleToUser:false})),
    root=>root.children.push(before({wording:'取消'}).a11y_tree.children[1]),
  ]){
    const a=after(),root=a.a11y_tree;
    mutate(root,root.children[1]);
    assert.deepEqual(await read(before(),before(),a,structuredClone(a)),[],String(mutate));
  }
  const moved=after();
  moved.a11y_tree.children[1].boundsInScreen.right--;
  assert.deepEqual(await read(before(),before(),after(),moved),[]);
});

test('AC-952-OA-JUMP-05: pair and jump require the same completed wording on the actual native reply',async()=>{
  const {nativeOaPairDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {before,after,aim,read,proof}=await fixture();
  for(const [wording,valid] of [['已經為您安排好了',true],['預約已確認',true],['收到',false],
    ['稍後再確認',false],['已確認嗎？',false],['已預約成功，但須改時間',false]]){
    const a=before({wording}),b=before({wording}),c=after();
    c.a11y_tree.children.push(before({wording}).a11y_tree.children[1]);
    assert.equal(Boolean(await aim(a,b)),valid,wording);
    assert.deepEqual(await read(a,b,after(),after()),valid?[proof]:[],wording);
    assert.deepEqual(await nativeOaPairDigests(c,structuredClone(c),room,[proof.reference]),valid?[proof]:[],wording);
  }
});

// A crowded conversation is still a single-job operation. All bookings have
// identical details and share the first nine digits of their display code.
for(const size of [5,10])test('AC-952-OA-JUMP-06: one scoped quote among '+size+' shuffled replies and originals',async()=>{
  const {nativeOaJumpTarget:aim,nativeOaJumpDigests:read}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {sources,row}=await nativeBatch(size,room);
  const order=sources.map((_,position)=>(3*position+1)%size);
  const before=()=>screen(order.map((index,position)=>{
    const incoming=row(index,position,position%2?'預約已確認':'已經為您安排好了');
    if(position%2===0){
      const [quote,reply]=incoming.children;
      quote.className='android.widget.LinearLayout';
      quote.contentDescription=reply.contentDescription=Array.from(prefix+sources[index].original).slice(0,119).join('')+'…';
    }
    return incoming;
  }),room);
  const after=(skip=-1)=>screen(sources.map(({original},index)=>{
    const top=200+205*index;
    return native('chat_ui_row_text_message','',[380,top,1060,top+190],[
      native('chat_ui_message_text',original,[400,top+2,1040,top+188])],{contentDescription:original});
  }).filter((_,index)=>index!==skip),room);
  const refs=sources.map(s=>s.reference);
  assert.equal(await aim(before(),before(),room,refs),null);
  assert.deepEqual(await read(before(),before(),after(),after(),room,refs),[]);
  for(const [position,index] of order.entries()){
    const {reference,original}=sources[index],scope=[reference];
    const proof={reference,messageSha256:createHash('sha256').update(original).digest('hex')};
    const a=before(),b=before();
    assert.deepEqual(await aim(a,b,room,scope),{point:{x:340,y:257+205*position},...proof});
    assert.deepEqual(await read(a,b,after(),after(),room,scope),[proof]);
    // Even if every other original is present, none can replace this one.
    assert.deepEqual(await read(a,b,after(index),after(index),room,scope),[]);
  }

  const question=before(),position=2;
  const scoped=[refs[order[position]]],neighbor=[refs[order[position+1]]];
  question.a11y_tree.children[position+1].children[1].text='已經為您安排好了嗎？';
  const reread=structuredClone(question);
  assert.equal(await aim(question,reread,room,scoped),null);
  assert.deepEqual(await read(question,reread,after(),after(),room,scoped),[]);
  // The adjacent confirmed quote retains its own independent eligibility.
  assert.equal((await aim(question,reread,room,neighbor))?.reference,neighbor[0]);
  assert.deepEqual((await read(question,reread,after(),after(),room,neighbor)).map(r=>r.reference),neighbor);

  // A native row containing the other quote's description cannot join the
  // question and the adjacent answer just because both nodes are visible.
  const [asked,answered]=question.a11y_tree.children.slice(position+1,position+3).map(r=>r.children[1]);
  [asked.contentDescription,answered.contentDescription]=[answered.contentDescription,asked.contentDescription];
  for(const scope of [scoped,neighbor]){
    assert.equal(await aim(question,structuredClone(question),room,scope),null);
    assert.deepEqual(await read(question,structuredClone(question),after(),after(),room,scope),[]);
  }
});

test('AC-952-OA-JUMP-07: a changed room on any read or a noncanonical ten-character header never proves a jump',async()=>{
  const {before,after,aim,read,proof,original}=await fixture();
  for(const index of [0,1,2,3]){
    const pages=[before(),before(),after(),after()];
    pages[index].a11y_tree.children[0].text='合成櫃檯乙';
    if(index<2)assert.equal(await aim(pages[0],pages[1]),null);
    assert.deepEqual(await read(...pages),[]);
  }
  const code=proof.reference.replaceAll('-','').slice(0,10);
  for(const altered of [code.toUpperCase(),code.slice(0,9),code.slice(0,9)+'f',code+' ',proof.reference.replaceAll('-','')]){
    // Even when both pages agree byte-for-byte, the original job controls
    // the expected ten-character header. Never truncate a legacy header.
    const text=original.replace(code,altered);
    const a=before({text}),b=before({text});
    assert.equal(await aim(a,b),null,altered);
    assert.deepEqual(await read(a,b,after(text),after(text)),[],altered);
  }
});
