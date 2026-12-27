const {test}=require('node:test');
const assert=require('node:assert/strict');
const {nativeBatch,native,screen}=require('./fixtures/mobilerun-native-quote.cjs');
const room='合成櫃檯';

async function fixture(){
  const {nativePairRegions:regions,nativeQuotedBody,nativeOaJumpTarget,nativeOaJumpDigests}=
    await import('../supabase/functions/mobilerun-booking-relay/native-reply.mjs');
  const {sources,row}=await nativeBatch(2,room);
  const [{reference,original},other]=sources;
  const quote=row(0,2),[parent,reply]=quote.children;
  parent.className='android.widget.LinearLayout';
  parent.contentDescription=reply.contentDescription=
    Array.from('回覆預約通知用的訊息。預約通知用的原始訊息：'+original).slice(0,119).join('')+'…';
  const sent=native('chat_ui_row_text_message','',[380,180,1060,565],[
    native('chat_ui_message_text',original,[400,182,1040,562])]);
  return {regions,reference,original,other,quote,sent,before:screen([quote],room),after:screen([sent],room),
    read:(state,stage)=>regions(state,room,reference,original,stage),
    body:a=>nativeQuotedBody(a,room,reference),
    aim:a=>nativeOaJumpTarget(a,structuredClone(a),room,[reference]),
    jump:(a,b)=>nativeOaJumpDigests(a,structuredClone(a),b,structuredClone(b),room,[reference])};
}

test('AC-952-REGION-01: coordinates come from verified native text leaves and match the normal jump parser',async()=>{
  const {before,after,quote,sent,read,body,aim,jump,reference,original}=await fixture();
  const [parent,reply]=quote.children;
  // Unrelated provider fields must never be passed on to a cropper.
  parent.children[0].boundsInScreen.note=original;
  const saved=structuredClone([before,after]);
  const a=read(before,'reply'),b=read(after,'original');
  assert.equal(body(before),original);
  assert.equal(body(after),null);
  assert.equal(typeof a.frame,'string');
  assert.equal(a.frame,b.frame);
  assert.deepEqual(a,{width:1080,height:2400,frame:a.frame,replyText:reply.text,point:(await aim(before)).point,
    regions:[{left:30,top:618,right:650,bottom:710},reply.boundsInScreen]});
  assert.deepEqual(b,{width:1080,height:2400,frame:a.frame,point:null,regions:[sent.children[0].boundsInScreen]});
  assert.equal((await jump(before,after))[0].reference,reference);
  assert.deepEqual([before,after],saved);
  assert.ok(!JSON.stringify([a,b]).includes('預約識別碼'));
  a.regions[1].bottom=0;
  assert.equal(reply.boundsInScreen.bottom,798);
  after.a11y_tree.children[0].boundsInScreen.left++;
  assert.notEqual(a.frame,read(after,'original').frame);
});

test('AC-952-REGION-02: code alone, partial or different original, duplicate, non-confirmation and wrong stage yield no regions',async()=>{
  const {regions,reference,original,other,read,body,before,after,quote,sent}=await fixture();
  for(const [state,stage] of [[before,'reply'],[after,'original']]){
    assert.equal(regions(state,room,reference,original.replace('12:20','12:30'),stage),null);
    assert.equal(regions(state,room,other.reference,original,stage),null);
    assert.equal(regions(state,room,reference.slice(0,10),original,stage),null);
    assert.equal(regions(state,room,reference,null,stage),null);
    assert.equal(regions(state,'其他櫃檯',reference,original,stage),null);
    assert.equal(read(state,'other'),null);
    assert.equal(read({...state,truncated:true},stage),null);
    assert.equal(read(null,stage),null);
    const duplicate=structuredClone(state);
    duplicate.a11y_tree.children.push(structuredClone(duplicate.a11y_tree.children[1]));
    assert.equal(read(duplicate,stage),null);
  }
  assert.equal(read(before,'original'),null);
  assert.equal(read(after,'reply'),null);
  assert.equal(read(screen([sent,quote],room),'reply'),null);
  assert.deepEqual(read(screen([sent,quote],room),'original'),read(after,'original'));
  for(const change of [
    (q,r)=>q.isClickable=false,
    (q,r)=>q.children[0].text=original.split('\n')[0]+'…',
    (q,r)=>q.children[0].text=original.replace('12:20','12:30'),
    (q,r)=>r.text='尚未確認預約',
    (q,r)=>r.boundsInScreen.top=q.boundsInScreen.bottom-1,
    q=>q.children.push(native('sender','其他文字',[20,620,610,640])),
  ]){
    const a=structuredClone(before);
    change(...a.a11y_tree.children[1].children);
    assert.equal(read(a,'reply'),null);
    assert.equal(body(a),null);
  }
  assert.equal(read(screen([sent,native('overlay','',[650,300,960,400])],room),'original'),null);
});
