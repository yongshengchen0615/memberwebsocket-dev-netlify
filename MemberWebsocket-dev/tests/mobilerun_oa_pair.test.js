const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {nativeBatch,native,screen}=require('./fixtures/mobilerun-native-quote.cjs');

const room='合成櫃檯';
const label='回覆預約通知用的訊息。預約通知用的原始訊息：';
async function fixture(size=1){
  const {nativeOaPairDigests:inspect}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {sources,row}=await nativeBatch(size,room);
  const refs=sources.map(s=>s.reference);
  const expected=sources.map(({reference,original})=>({
    reference,messageSha256:createHash('sha256').update(original).digest('hex'),
  }));
  const page=()=>{
    // All outgoing bubbles precede the replies. Deliberately scramble the
    // replies so neither adjacency nor the order in the scope is evidence.
    const originals=sources.map(({original},i)=>{
      const y=180+70*i;
      return native('chat_ui_row_text_message','',[380,y,1060,y+65],[
        native('chat_ui_message_text',original,[400,y+2,1040,y+62])]);
    });
    const replies=sources.map((_,i)=>{
      const n=(i*3+1)%size,y=890+145*i;
      const incoming=row(n,0,i%2?'預約成功':'確認預約');
      const [quote,reply]=incoming.children;
      const position=(node,top,bottom)=>Object.assign(node.boundsInScreen,{top:y+top,bottom:y+bottom});
      position(incoming,0,140);position(quote,2,85);position(quote.children[0],4,75);position(reply,90,134);
      if(i%2===0){
        quote.className='android.widget.LinearLayout';
        quote.contentDescription=reply.contentDescription=Array.from(label+sources[n].original).slice(0,119).join('')+'…';
      }
      return incoming;
    });
    return screen([...originals,...replies],room);
  };
  return {page,refs,expected,read:(a,b,input=refs)=>inspect(a,b,room,input)};
}
for(const count of [5,10])test('AC-952-OA-PAIR-01: '+count+' interleaved co-visible pairs on two reads return only full UUID and exact digest',async()=>{
  const {page,refs,expected,read}=await fixture(count);
  const a=page(),b=page(),before=structuredClone(a);
  assert.deepEqual(await read(a,b),expected);
  assert.deepEqual(a,before);
  assert.deepEqual(b,before);
  assert.deepEqual(await read(a,b,[...refs,refs[0].replace('1070','1071')]),expected.slice(1));
  assert.deepEqual(await read(a,b,refs.map(r=>r.slice(0,10))),[]);
  assert.deepEqual(await read(a,b,Array(21).fill(refs[0])),[]);
  b.a11y_tree.children[count+1].children[1].text='取消';
  assert.deepEqual(await read(a,b),expected.filter((_,i)=>i!==1));
});

test('AC-952-OA-PAIR-02: independent raw native reads agree on original, reply, geometry, room and input state',async()=>{
  const {page,read}=await fixture();
  const a=page();
  assert.deepEqual(await read(a,a),[]);
  assert.deepEqual(await read(a,{...a}),[]);
  assert.deepEqual(await read(a,{nodes:a.a11y_tree.children}),[]);
  assert.deepEqual(await read(null,a),[]);
  for(const change of [
    s=>s.a11y_tree.children[1]=a.a11y_tree.children[1],
    s=>s.phone_state.keyboardVisible=true,
    s=>s.phone_state.isEditable=true,
    s=>s.phone_state.packageName='other',
    s=>s.truncated=true,
    s=>s.a11y_tree.children[0].text='其他櫃檯',
    s=>s.device_context.screen_bounds.height++,
    (s,o,r)=>r.children[1].text='預約成功',
    (s,o,r)=>o.children[0].text=r.children[0].children[0].text=o.children[0].text.slice(0,-1)+'乙',
    (s,o)=>o.boundsInScreen.left++,
    (s,o)=>o.children[0].boundsInScreen.top++,
    (s,o,r)=>r.children[1].boundsInScreen.bottom--,
    (s,o,r)=>r.children[0].children[0].boundsInScreen.left++,
  ]){
    const b=page();
    change(b,...b.a11y_tree.children.slice(1));
    assert.deepEqual(await read(a,b),[],String(change));
  }
});

test('AC-952-OA-PAIR-03: both readings need the exact outgoing original above a complete incoming quote',async()=>{
  const {page,read,refs}=await fixture();
  const code=refs[0].replaceAll('-','').slice(0,10);
  for(const change of [
    root=>root.children.splice(1,1),
    (root,o,r)=>root.children.splice(1,2,...o.children,...r.children),
    (root,o)=>o.children[0].text+='乙',
    (root,o)=>o.children[0].className='android.widget.EditText',
    (root,o)=>o.children[0].packageName='other',
    (root,o)=>o.children[0].isVisibleToUser=false,
    (root,o)=>o.children[0].boundsInScreen.right=1070,
    (root,o)=>o.children[0].boundsInScreen.left=12,
    (root,o)=>o.children=[native('wrap','',[380,180,1060,245],o.children,{packageName:'other'})],
    (root,o)=>o.children=[native('wrap','',[380,180,1060,245],o.children,{isEnabled:false})],
    (root,o)=>o.children=[native('wrap','',[380,190,1060,245],o.children)],
    (root,o)=>o.children.push(native('forward_label','轉寄',[390,183,430,205])),
    (root,o)=>{for(const n of [o,...o.children]){n.boundsInScreen.top+=1000;n.boundsInScreen.bottom+=1000;}},
    (root,o)=>{for(const n of [o,...o.children]){n.boundsInScreen.left-=350;n.boundsInScreen.right-=350;}},
    (root,o,r)=>r.children[0].children[0].text+='乙',
    (root,o,r)=>r.children[0].children=[],
    (root,o,r)=>r.children[1].text='確認預約？',
    (root,o,r)=>delete r.children[1].contentDescription,
    (root,o,r)=>r.children[0].contentDescription+='…',
    (root,o,r)=>r.children[0].children[0].isVisibleToUser=false,
    (root,o,r)=>r.children[0].children[0].className='android.widget.EditText',
    root=>root.children.push(native('overlay','',[500,210,700,240])),
    root=>root.children.push(native('overlay','',[20,901,100,941])),
    root=>root.children.push(native('chat_ui_message_list','',[0,190,1080,2300],root.children.splice(1),{isScrollable:true})),
    root=>root.children.push(native('foreign','',[0,175,1080,2300],root.children.splice(1),{packageName:'other'})),
    ...[code.slice(0,8),code.slice(0,9),code+'0',refs[0]].map(legacy=>(root,o,r)=>{
      const text=o.children[0].text.replace(code,legacy);
      o.children[0].text=r.children[0].children[0].text=text;
      r.children[0].contentDescription=r.children[1].contentDescription=Array.from(label+text).slice(0,119).join('')+'…';
    }),
  ]){
    const a=page(),root=a.a11y_tree;
    change(root,...root.children.slice(1));
    assert.deepEqual(await read(a,structuredClone(a)),[],String(change));
  }
});

test('AC-952-OA-PAIR-04: hidden reposts, overlapping rows, conflicting quotes and send failures disqualify evidence',async()=>{
  const {page,read}=await fixture();
  for(const insert of [
    (o,r)=>o,(o,r)=>r,(o,r)=>o.children[0],(o,r)=>r.children[1],(o,r)=>r.children[0].children[0],
  ]){
    const b=page(),copy=structuredClone(insert(...b.a11y_tree.children.slice(1)));
    copy.isVisibleToUser=false;
    copy.boundsInScreen={left:0,top:2500,right:500,bottom:2550};
    b.a11y_tree.children.push(copy);
    assert.deepEqual(await read(page(),b),[],String(insert));
  }
  for(const [name,text] of [['chat_ui_message_send_error',''],['chat_ui_sending',''],['chat_ui_resend',''],
    ['status','傳送中'],['status','傳送失敗'],['status','無法送出'],['status','Sending…']]){
    const a=page(),status=native(name,'',[390,181,450,240],[],{contentDescription:text});
    a.a11y_tree.children[1].children.push(status);
    assert.deepEqual(await read(a,structuredClone(a)),[],name+text);
  }
});

test('AC-952-OA-PAIR-05: native parents fully contain both paths in the same message list',async()=>{
  const {page,expected,read}=await fixture();
  const list=children=>native('chat_ui_message_list','',[0,175,1080,2300],children,{isScrollable:true});
  const state=page();
  const root=state.a11y_tree;
  const [original,reply]=root.children.splice(1);
  root.children.push(list([original,reply]));
  assert.deepEqual(await read(state,structuredClone(state)),expected);
  root.children.splice(1,1,list([original]),list([reply]));
  assert.deepEqual(await read(state,structuredClone(state)),[]);
  root.children.splice(1,2,list([original,reply]));
  original.children=[native('wrapper','',[370,178,1060,245],original.children)];
  assert.deepEqual(await read(state,structuredClone(state)),[]);
  original.children=original.children[0].children;
  original.children.push(native('forward_label','轉寄',[250,2500,350,2550]));
  assert.deepEqual(await read(state,structuredClone(state)),[]);
});

test('AC-952-OA-PAIR-06: the sent row may repeat its plain body verbatim, never a forwarded or partial label',async()=>{
  const {page,expected,read}=await fixture();
  const state=page(),sent=state.a11y_tree.children[1];
  const text=sent.children[0].text;
  sent.contentDescription=text;
  assert.deepEqual(await read(state,structuredClone(state)),expected);
  assert.deepEqual(await read(state,page()),[]);
  for(const label of ['轉寄 '+text,text+' ',text.slice(0,119)+'…','回覆預約通知用的訊息。'+text]){
    sent.contentDescription=label;
    assert.deepEqual(await read(state,structuredClone(state)),[]);
  }
});

test('AC-513-SOURCE-01: authorized semantic decisions bind exact native reply and independent full original in each merchant room',async()=>{
  const {nativeLlmPairDigests}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {page,refs,expected}=await fixture(5);
  const a=page(),b=page();
  const accepted='這筆已經登記在當日時段，歡迎準時前來';
  const pending='先幫您詢問看看';
  // The fixture orders replies differently from the original sends.
  const decisions=refs.map((reference,i)=>({reference,intent:i===3?'uncertain':'confirmed',replyText:i===3?pending:accepted}));
  for(const state of [a,b]){
    for(let i=0;i<5;i++){
      const n=(i*3+1)%5;
      state.a11y_tree.children[6+i].children[1].text=n===3?pending:accepted;
    }
  }
  assert.deepEqual(await nativeLlmPairDigests(a,b,room,decisions),expected.filter((_,i)=>i!==3));
  assert.deepEqual(await nativeLlmPairDigests(a,b,'另一商家櫃檯',decisions),[]);
  const other=structuredClone(b);
  other.a11y_tree.children[6].children[1].text='改天再幫您安排';
  assert.deepEqual(await nativeLlmPairDigests(a,other,room,decisions),expected.filter((_,i)=>i!==3&&i!==1));
  const missing=structuredClone(b);missing.a11y_tree.children.splice(1,1);
  assert.deepEqual(await nativeLlmPairDigests(a,missing,room,decisions),expected.filter((_,i)=>i!==3&&i!==0));
  assert.deepEqual(await nativeLlmPairDigests(a,b,room,[...decisions,decisions[0]]),[]);
  assert.deepEqual(await nativeLlmPairDigests(a,b,room,decisions.map(x=>({...x,recipient:'forged'}))),[]);
  assert.deepEqual(await nativeLlmPairDigests(a,a,room,decisions),[]);
});

test('AC513-OUTBOUND-01: future original sender capture only recognizes two independent complete native outgoing rows',async()=>{
 const {nativeSentOriginalDigest}=await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
 const {sources}=await nativeBatch(1,room);const [{reference,original}]=sources;
 const page=()=>screen([native('chat_ui_row_text_message','',[380,180,1060,245],[native('chat_ui_message_text',original,[400,182,1040,242])])],room);
 const a=page(),b=page();
 assert.deepEqual(await nativeSentOriginalDigest(a,b,room,reference),{reference,messageSha256:createHash('sha256').update(original).digest('hex')});
 assert.equal(await nativeSentOriginalDigest(a,a,room,reference),null);
 assert.equal(await nativeSentOriginalDigest(a,{...a},room,reference),null);
 for(const change of [
  s=>s.a11y_tree.children[1].children[0].text+='乙',
  s=>s.a11y_tree.children[1].children[0].text=original.slice(0,70)+'…',
  s=>s.a11y_tree.children[1].children[0].isVisibleToUser=false,
  s=>s.a11y_tree.children[1].children.push(native('forwarded','轉寄',[400,182,450,205])),
  s=>s.a11y_tree.children.push(structuredClone(s.a11y_tree.children[1])),
  s=>s.a11y_tree.children[1].children.push(native('chat_ui_sending','', [400,182,450,205])),
  s=>s.a11y_tree.children[0].text='假房間',
 ]){const p=page();change(p);assert.equal(await nativeSentOriginalDigest(a,p,room,reference),null,String(change));}
});
