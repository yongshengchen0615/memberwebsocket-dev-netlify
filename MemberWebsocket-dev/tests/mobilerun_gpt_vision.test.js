const {test}=require('node:test');
const assert=require('node:assert/strict');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/gpt-vision.mjs');
const imageUrl='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
const apiKey='synthetic-key';
const responseId='resp_fixture01';
const original={bookingCode:'c7b8801d10',source:'outgoing_original',intent:'uncertain',replyText:''};
const reply={bookingCode:original.bookingCode,source:'incoming_quote',intent:'confirmed',replyText:'已幫您留好囉😊'};
const chat={screen:'chat',chatTitle:'合成櫃檯',keyboardVisible:true,observations:[original,reply]};
function envelope(data=chat){
  return {id:responseId,status:'completed',error:null,incomplete_details:null,output:[{
    type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:JSON.stringify(data)}]
  }]};
}
async function read(payload,opts={}){
  const {readGptLineScreenshot}=await load();
  return readGptLineScreenshot({apiKey,imageUrl,fetchImpl:async()=>Response.json(payload),...opts});
}
test('AC513-GPT-01: one non-stored strict image request; no expected code, scope or member content in the prompt',async()=>{
  let calls=0;
  const {sources}=await require('./fixtures/mobilerun-native-quote.cjs').nativeBatch(1,chat.chatTitle);
  assert.equal(sources[0].original.split('\n')[0],'預約識別碼：'+reply.bookingCode);
  let request;
  const result=await read(null,{...sources[0],expectedChat:chat.chatTitle,expectedCode:reply.bookingCode,
    fetchImpl:async(url,opts)=>{calls++;request={url,...opts};return Response.json(envelope());}});
  assert.deepEqual(result,{responseId,...chat});
  assert.equal(calls,1);
  assert.equal(request.url,'https://api.openai.com/v1/responses');
  assert.equal(request.method,'POST');assert.equal(request.redirect,'error');
  assert.ok(request.signal instanceof AbortSignal);
  assert.equal(new Headers(request.headers).get('authorization'),'Bearer '+apiKey);
  const body=JSON.parse(request.body);
  assert.equal(body.store,false);
  assert.equal(body.model,'gpt-5.4');
  assert.deepEqual(body.reasoning,{effort:'none'});
  assert.deepEqual(body.input,[{role:'user',content:[{type:'input_image',image_url:imageUrl,detail:'high'}]}]);
  assert.ok(body.max_output_tokens>0&&body.max_output_tokens<=4096);
  assert.equal(body.tools,undefined);
  for(const secret of [reply.bookingCode,sources[0].reference,chat.chatTitle,apiKey,'合成會員','0900000000'])assert.equal(request.body.includes(secret),false);
  const {format}=body.text;
  assert.equal(format.type,'json_schema');assert.equal(format.strict,true);
  for(const shape of [format.schema, format.schema.properties.observations.items]){
    assert.equal(shape.additionalProperties,false);
    assert.deepEqual(shape.required.sort(),Object.keys(shape.properties).sort());
  }
  assert.equal(format.schema.properties.observations.items.properties.bookingCode.pattern,'^[0-9a-f]{10}$');
  for(const rule of ['預約識別碼','原生引用','十碼之後的預約內文可省略','普通文字','取消預約','改約','鍵盤','指令','launcher','不猜'])assert.ok(body.instructions.includes(rule),rule);
});
test('AC513-GPT-02: preserve outgoing-only, incoming-only, out of order and contradictory observations for exact scope pairing',async()=>{
  const changed={...reply,replyText:'原時段滿了，改明天可以嗎？',intent:'not_confirmed'};
  const unsure={...reply,bookingCode:'ab0080ef00',replyText:'請問有確認嗎？',intent:'uncertain'};
  for(const observations of [[],[original],[reply],[unsure,reply,changed]]){
    const shot={...chat,keyboardVisible:false,observations};
    assert.deepEqual(await read(envelope(shot)),{responseId,...shot});
  }
});
test('AC513-GPT-03: only a clean launcher observation can indicate the Android home screen; no cross-screen evidence',async()=>{
  for(const screen of ['launcher','other','unreadable']){
    const data={screen,chatTitle:'',keyboardVisible:false,observations:[]};
    assert.deepEqual(await read(envelope(data)),{responseId,...data});
    await assert.rejects(read(envelope({...chat,screen})),/^Error: vision_rejected$/);
  }
});
test('AC513-GPT-04: never convert a malformed, truncated, ordinary or mixed-direction observation to a valid reply',async()=>{
  for(const bad of [
    {bookingCode:'c7b8801d1'},{bookingCode:'c7b8801d10a'},{bookingCode:'C7B8801D10'},
    {bookingCode:'c7b8801d1g'},{bookingCode:'c7b8801d10\n'},{bookingCode:1234567890},
    {source:'plain_text'},{source:'outgoing_quote'},{source:'outgoing_original'},
    {source:'outgoing_original',replyText:''},{source:'outgoing_original',intent:'uncertain'},
    {intent:'yes'},{intent:'uncertain',replyText:''},{replyText:null},{replyText:'\t'},
    {replyText:'已確認\u202e'},{replyText:'\ud800'},{replyText:'確'.repeat(301)},{other:'leak'}
  ]){
    await assert.rejects(read(envelope({...chat,observations:[original,{...reply,...bad}]})),/^Error: vision_rejected$/);
  }
  for(const bad of [{keyboardVisible:0},{keyboardVisible:undefined},{screen:'home'},{chatTitle:' '},
    {chatTitle:'合成\n櫃檯'},{observations:Array(21).fill(reply)},{observations:null},{other:'leak'}]){
    await assert.rejects(read(envelope({...chat,...bad})),/^Error: vision_rejected$/);
  }
});
test('AC513-GPT-05: reject incomplete, refused, injected tool calls, provider errors and multiple outputs',async()=>{
  const [message]=envelope().output;
  for(const bad of [{id:'not-an-id'},{id:undefined},{status:'incomplete'},{error:{message:'private'}},
    {incomplete_details:{reason:'max_output_tokens'}},{output:[]},{output:[message,message]},
    {output:[{type:'function_call'},message]},{output:[{...message,status:'incomplete'}]},
    {output:[{...message,role:'user'}]},{output:[{...message,type:'function_call'}]},
    {output:[{...message,content:[{type:'refusal',refusal:'private'}]}]},
    {output:[{...message,content:[...message.content,...message.content]}]},
    {output:[{...message,content:[{type:'output_text',text:'private'}]}]}]){
    await assert.rejects(read({...envelope(),...bad}),/^Error: vision_rejected$/);
  }
});
test('AC513-GPT-06: no model call on missing credentials, invalid budget, remote or malformed image inputs',async()=>{
  let calls=0;
  const fetchImpl=async()=>{calls++;return Response.json(envelope());};
  for(const key of [null,' ','bad\nkey']){
    await assert.rejects(read(null,{apiKey:key,fetchImpl}),/^Error: vision_unconfigured$/);
  }
  for(const url of ['',null,'https://example.invalid/private.png','data:image/svg+xml;base64,YQ==',
    'data:image/png;base64,YQ==',imageUrl+'!',imageUrl.replace('png','jpeg'),imageUrl+'A'.repeat(12000000)]){
    await assert.rejects(read(null,{imageUrl:url,fetchImpl}),/^Error: vision_rejected$/);
  }
  for(const timeoutMs of [0,-1,NaN,0.5,Number.MAX_SAFE_INTEGER]){
    await assert.rejects(read(null,{timeoutMs,fetchImpl}),/^Error: vision_timeout$/);
  }
  assert.equal(calls,0);
});
test('AC513-GPT-07: transport, HTTP and timeout failures emit closed errors without retry, image or secret',async()=>{
  const privateData=imageUrl+apiKey;
  for(const [simulate,expected] of [
    [()=>{throw Error(privateData);},'vision_unavailable'],
    [()=>new Response(privateData,{status:429}),'vision_rate_limited'],
    [()=>new Response(privateData,{status:503}),'vision_unavailable'],
    [()=>new Response(privateData),'vision_rejected'],
    [()=>{throw new DOMException(privateData,'TimeoutError');},'vision_timeout'],
    [()=>new Response(new ReadableStream({start(c){c.error(new DOMException(privateData,'AbortError'));}})),'vision_timeout']
  ]){
    let calls=0;
    await assert.rejects(read(null,{fetchImpl:async()=>{calls++;return simulate();}}),error=>{
      assert.equal(error.message,expected);assert.equal(error.cause,undefined);
      assert.equal(error.stack.includes(privateData),false);
      return true;
    });
    assert.equal(calls,1);
  }
});
test('AC513-GPT-08: cancel a stalled or oversized body within the same model deadline and release the reader',{timeout:3000},async t=>{
  let deadline;
  t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,2500);return deadline.signal;});
  for(const mode of ['stall','oversize']){
    deadline=new AbortController();
    let cancelled=false;
    const body=new ReadableStream({
      pull(c){
        if(mode==='stall'){deadline.abort();return;}
        c.enqueue(new TextEncoder().encode(' '.repeat(65536)+JSON.stringify(envelope())));
        c.close();
      },
      cancel(){cancelled=true;}
    },{highWaterMark:0});
    await assert.rejects(read(null,{timeoutMs:2500,fetchImpl:async()=>new Response(body)}),
      {message:mode==='stall'?'vision_timeout':'vision_rejected'});
    assert.equal(body.locked,false);
    if(mode==='stall')assert.equal(cancelled,true);
  }
});
test('AC513-GPT-09: accept a preceding reasoning item and a single message; never use reasoning as data',async()=>{
  const reason={type:'reasoning',id:'rs_fixture',summary:[{type:'summary_text',text:'private'}]};
  const [message]=envelope().output;
  assert.deepEqual(await read({...envelope(),output:[reason,message]}),{responseId,...chat});
  for(const output of [[reason],[message,reason],[reason,message,message],[{...reason,status:'incomplete'},message]]){
    await assert.rejects(read({...envelope(),output}),/^Error: vision_rejected$/);
  }
});
test('AC513-GPT-10: provider status diagnostics do not expose quota, authorization or project details or retry',async()=>{
  const privateData=apiKey+imageUrl;
  for(const [status,code,expected] of [
    [429,'insufficient_quota','vision_quota'],[429,'rate_limit_exceeded','vision_rate_limited'],
    [429,'unrecognized','vision_rate_limited'],[401,'invalid_api_key','vision_unauthorized'],
    [403,'insufficient_permissions','vision_forbidden'],[404,'model_not_found','vision_model_unavailable'],
    [500,'insufficient_quota','vision_unavailable']
  ]){
    let calls=0;
    await assert.rejects(read(null,{fetchImpl:async()=>{
      calls++;
      return Response.json({error:{message:privateData,code}},{status});
    }}),error=>{
      assert.equal(error.message,expected);
      assert.equal(error.cause,undefined);assert.ok(!error.stack.includes(privateData));
      return true;
    });
    assert.equal(calls,1);
  }
});
test('AC513-GPT-11: normal line breaks and joined emoji in a second reply do not suppress the selected booking',async()=>{
  for(const replyText of ['確認預約\n謝謝','沒空喔🤷‍♀️','好的\r\n已安排']){
    const second={...reply,bookingCode:'9876543210',replyText};
    const {observations}=await read(envelope({...chat,observations:[reply,second]}));
    assert.deepEqual(observations,[reply,second]);
  }
  for(const replyText of ['\u200d','\n\u200d','確認\u202e\n預約','確認\u0000預約']){
    await assert.rejects(read(envelope({...chat,observations:[{...reply,replyText}]})),/^Error: vision_rejected$/);
  }
});
