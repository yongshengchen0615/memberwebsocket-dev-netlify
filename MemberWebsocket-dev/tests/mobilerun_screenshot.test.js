const {test}=require('node:test');
const assert=require('node:assert/strict');
const {crc32,deflateSync,inflateSync}=require('node:zlib');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/line-screenshot.mjs');
const deviceId='a1234567-1234-4234-8234-123456789012',key='synthetic-test-key';
const capture=async(fetchImpl,options={})=>(await load()).captureLineScreenshot({deviceId,key,fetchImpl,timeoutMs:2500,...options});
const png=(body,headers={})=>new Response(body,{headers:{'Content-Type':'image/png',...headers}});
const invalid={message:'RELAY_SCREENSHOT_INVALID'};
function chunk(type,data=Buffer.alloc(0)){
  const bytes=Buffer.alloc(12+data.length);
  bytes.writeUInt32BE(data.length);bytes.write(type,4);data.copy(bytes,8);
  bytes.writeUInt32BE(crc32(bytes.subarray(4,-4)),bytes.length-4);
  return bytes;
}
const signature=Buffer.from('89504e470d0a1a0a','hex');
function image({width=3,height=2,color=6,metadata=[],pixels=Buffer.alloc(26),data=deflateSync(pixels)}={}){
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);
  header[8]=8;header[9]=color;
  return Buffer.concat([signature,chunk('IHDR',header),...metadata,
    chunk('IDAT',data.subarray(0,4)),chunk('IDAT',data.subarray(4)),chunk('IEND')]);
}

test('AC513-PNG-01: capture one unsaved device frame and forward only validated inline pixels',async()=>{
  const frame=image({metadata:[chunk('tEXt',Buffer.from('Author\0unrelated private metadata'))]});
  const calls=[];
  const result=await capture(async(url,options)=>{
    calls.push({url,...options});
    return png(new ReadableStream({start(c){c.enqueue(frame.subarray(0,5));c.enqueue(frame.subarray(5));c.close();}}),
      {'Content-Length':String(frame.length),'X-Screenshot-Saved':'false'});
  });
  assert.equal(calls.length,1);
  const [call]=calls;
  assert.equal(call.url,'https://api.mobilerun.ai/v1/devices/'+deviceId+'/screenshots?hideOverlay=true&save=false');
  assert.equal(call.method,'POST');assert.equal(call.body,undefined);assert.equal(call.redirect,'error');
  assert.equal(call.headers.Authorization,'Bearer '+key);assert.equal(call.headers.Accept,'image/png');
  assert.ok(call.signal instanceof AbortSignal);
  assert.deepEqual(result,{width:3,height:2,dataUrl:'data:image/png;base64,'+image().toString('base64')});
});

test('AC513-PNG-02: deny invalid target, key or timeout before contacting any device',async()=>{
  let calls=0;
  for(const options of [{deviceId:'../screenshots'},{deviceId:[deviceId]},{key:''},{key:'a\nb'},{timeoutMs:0},{timeoutMs:NaN},{timeoutMs:15001}]){
    await assert.rejects(capture(async()=>{calls++;},options),invalid);
  }
  assert.equal(calls,0);
});

test('AC513-PNG-03: no URL, stored file, non-PNG, partial or excessive body can leave the adapter',async()=>{
  for(const headers of [{'Content-Type':'application/json'},{'X-Screenshot-Saved':'true'},{'X-Screenshot-Id':'private'},
    {'Content-Length':'8388609'},{'Content-Length':'twenty'},{'Content-Length':'2'}]){
    await assert.rejects(capture(async()=>png(image(),headers)),invalid);
  }
  const corrupted=image();corrupted[30]^=1;
  for(const frame of [null,'https://example.invalid/secret','{"image":"private"}',corrupted,image().subarray(0,-1),
    Buffer.concat([image(),Buffer.from('secret')]),image({width:0}),image({width:0xffffffff}),image({data:Buffer.from('secret')}),
    image({pixels:Buffer.alloc(25)}),image({pixels:Buffer.alloc(27)}),image({pixels:Buffer.alloc(26,5)}),
    image({metadata:[chunk('acTL',Buffer.alloc(8))]})]){
    await assert.rejects(capture(async()=>png(frame)),invalid);
  }
  let cancelled=0;
  const over=new ReadableStream({start(c){c.enqueue(new Uint8Array(8*1024*1024));c.enqueue(Uint8Array.of(0));},cancel(){cancelled++;}});
  await assert.rejects(capture(async()=>png(over)),invalid);
  assert.equal(cancelled,1);assert.equal(over.locked,false);
});

test('AC513-PNG-04: provider failures are closed errors with no body, credentials or retry',async()=>{
  const sensitive='https://example.invalid/private/'+key;
  for(const fail of [()=>Response.redirect(sensitive),()=>new Response(sensitive,{status:429}),
    ()=>{throw Error(sensitive);},()=>png(new ReadableStream({start(c){c.error(Error(sensitive));}}))]){
    let calls=0;
    await assert.rejects(capture(async()=>{calls++;return fail();}),error=>{
      assert.equal(error.message,'RELAY_SCREENSHOT_UNAVAILABLE');
      assert.equal(error.cause,undefined);assert.equal(error.stack.includes(key),false);return true;
    });
    assert.equal(calls,1);
  }
});

test('AC513-PNG-05: deadline also cancels a stalled body and releases its reader',async t=>{
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',ms=>{assert.equal(ms,2500);return controller.signal;});
  let cancelled=0;
  const stalled=new ReadableStream({
    pull(){controller.abort();},cancel(){cancelled++;}
  },{highWaterMark:0});
  await assert.rejects(capture(async()=>png(stalled)),{message:'RELAY_SCREENSHOT_TIMEOUT'});
  assert.equal(cancelled,1);assert.equal(stalled.locked,false);
});

test('AC513-PNG-06: late response headers cannot leave an aborted stream unowned',async t=>{
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>controller.signal);
  let cancelled=0;
  const stream=new ReadableStream({cancel(){cancelled++;}});
  await assert.rejects(capture(async()=>{controller.abort();return png(stream);}),{message:'RELAY_SCREENSHOT_TIMEOUT'});
  assert.equal(cancelled,1);assert.equal(stream.locked,false);
});

test('AC513-PNG-07: larger frames survive split base64 conversion without pixel data changes',async()=>{
  const width=300,height=200,stride=width*4+1,pixels=Buffer.alloc(stride*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)pixels.writeUInt32LE(y*width+x,y*stride+1+x*4);
  const frame=image({width,height,pixels});
  assert.ok(frame.length>49152);
  const result=await capture(async()=>png(frame,{'Content-Length':String(frame.length)}));
  assert.deepEqual(result,{width,height,dataUrl:'data:image/png;base64,'+frame.toString('base64')});
});

// Encode synthetic scanlines against the original row above. The first retained
// row is initially dependent on the status bar in filters 2, 3 and 4.
function filtered(width,height,channels,filter){
  const stride=1+width*channels,rows=Buffer.alloc(stride*height);
  const pixel=(x,y)=>x<0||y<0?0:(13*x+113*y+x*y)%256;
  for(let y=0;y<height;y++){
    rows[y*stride]=filter;
    for(let x=0;x<stride-1;x++){
      const a=pixel(x-channels,y),b=pixel(x,y-1),c=pixel(x-channels,y-1);
      const p=a+b-c,dist=[a,b,c].map(v=>Math.abs(p-v));
      const paeth=[a,b,c][dist.indexOf(Math.min(...dist))];
      rows[y*stride+1+x]=pixel(x,y)-[0,a,b,(a+b)>>1,paeth][filter];
    }
  }
  return {stride,rows,pixel};
}
test('AC513-PNG-08: portrait privacy crop omits status/navigation and optional keyboard, keeping the LINE title pixel-perfect',async()=>{
  const height=200,width=13,top=6;
  for(const [filter,channels,color,ratio] of [[0,1,0,undefined],[1,3,2,1],[2,2,4,0.62],[3,4,6,0.81],[4,4,6,undefined]]){
    const {stride,rows,pixel}=filtered(width,height,channels,filter);
    const frame=image({width,height,color,pixels:rows,metadata:[chunk('tEXt',Buffer.from('do not forward'))]});
    const result=await capture(async()=>png(frame),{privacyCrop:true,keyboardTopRatio:ratio});
    const bottom=ratio&&ratio<1?Math.floor(height*ratio):191;
    assert.equal(result.width,width);
    assert.equal(result.height,bottom-top);
    const encoded=Buffer.from(result.dataUrl.split(',')[1],'base64');
    assert.deepEqual(await capture(async()=>png(encoded)),result); // validates CRC, dimensions, metadata and all scanlines
    const actual=inflateSync(encoded.subarray(41,41+encoded.readUInt32BE(33)));
    const expected=Buffer.from(rows.subarray(top*stride,bottom*stride));
    expected[0]=0;
    for(let x=0;x<stride-1;x++)expected[x+1]=pixel(x,top);
    assert.deepEqual(actual,expected);
  }
});
test('AC513-PNG-09: privacy crop never falls back to uncropped or unverified pixels',async()=>{
  let calls=0;
  for(const options of [{privacyCrop:'true'},...[NaN,-0.1,1.1,'0.68'].map(keyboardTopRatio=>({privacyCrop:true,keyboardTopRatio}))]){
    await assert.rejects(capture(async()=>{calls++;return png(image());},options),invalid);
  }
  assert.equal(calls,0);
  await assert.rejects(capture(async()=>png(image()),{privacyCrop:true}),invalid);
  const pixels=Buffer.alloc(100*13);
  await assert.rejects(capture(async()=>png(image({height:100,pixels})),{privacyCrop:true,keyboardTopRatio:0}),invalid);
  pixels[99*13]=5; // even the hidden navigation pixels must pass validation
  await assert.rejects(capture(async()=>png(image({height:100,pixels})),{privacyCrop:true,keyboardTopRatio:0.66}),invalid);
});
test('AC513-PNG-10: retain exact pixels when the first visible filter row spans multiple decompression chunks',async()=>{
  const width=640,height=720,stride=1+4*width;
  const pixels=Buffer.alloc(stride*height),top=Math.ceil(height*.028),bottom=height-Math.ceil(height*.045);
  for(let y=0;y<height;y++){
    pixels[y*stride]=2; // Up: every pixel byte adds 1 to its predecessor above
    pixels.fill(1,y*stride+1,(y+1)*stride);
  }
  const data=image({width,height,pixels});
  const result=await capture(async()=>png(data),{privacyCrop:true});
  const encoded=Buffer.from(result.dataUrl.split(',')[1],'base64');
  const actual=inflateSync(encoded.subarray(41,41+encoded.readUInt32BE(33)));
  assert.equal(actual.length,(bottom-top)*stride);
  assert.equal(actual[0],0);
  assert.deepEqual(actual.subarray(1,stride),Buffer.alloc(stride-1,top+1));
  assert.deepEqual(actual.subarray(stride),pixels.subarray((top+1)*stride,bottom*stride));
});
test('AC513-PNG-11: cancellation during re-encoding returns no original or partial data',async t=>{
  const controller=new AbortController();
  t.mock.method(AbortSignal,'timeout',()=>controller.signal);
  const pipe=ReadableStream.prototype.pipeThrough;
  t.mock.method(ReadableStream.prototype,'pipeThrough',function(stream,options){
    if(stream instanceof CompressionStream)controller.abort();
    return pipe.call(this,stream,options);
  });
  const data=png(image({height:100,pixels:Buffer.alloc(1300)}));
  await assert.rejects(capture(async()=>data,{privacyCrop:true}),{message:'RELAY_SCREENSHOT_TIMEOUT'});
  assert.equal(data.body.locked,false);
});
