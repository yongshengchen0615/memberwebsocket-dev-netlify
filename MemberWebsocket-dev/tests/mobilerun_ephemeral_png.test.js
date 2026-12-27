const {test}=require('node:test');
const assert=require('node:assert/strict');
const {crc32,deflateSync}=require('node:zlib');
const decoder=()=>import('../supabase/functions/mobilerun-booking-relay/ephemeral-png.mjs');

const size={width:2,height:1};
const bytes=[1,2,3,250,251,252];
const header=Buffer.from([137,80,78,71,13,10,26,10]);
function u32(n){const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;}
function chunk(name,data=Buffer.alloc(0)){
  const body=Buffer.concat([Buffer.from(name),data]);
  return Buffer.concat([u32(data.length),body,u32(crc32(body))]);
}
function image({width=2,height=1,color=2,depth=8,interlace=0,raw=[0,...bytes],
                extra=[],payload=deflateSync(Buffer.from(raw))}={}){
  const info=Buffer.concat([u32(width),u32(height),Buffer.from([depth,color,0,0,interlace])]);
  return Buffer.concat([header,chunk('IHDR',info),...extra,chunk('IDAT',payload.subarray(0,3)),
    chunk('IDAT',payload.subarray(3)),chunk('IEND')]);
}
const response=(body,headers={})=>new Response(body,{headers:{'Content-Type':'image/png',...headers}});
const rejected=promise=>assert.rejects(promise,{message:'RELAY_EPHEMERAL_PNG_REJECTED'});

test('AC-952-PNG-01: independent PNG bytes yield just RGB and expected dimensions',async()=>{
  const {readEphemeralPng:read}=await decoder();
  const rgb={...size,rgb:Uint8Array.from(bytes)};
  const data=image({extra:[chunk('sRGB',Buffer.of(0))]});
  assert.deepEqual(await read(response(data,{'content-length':String(data.length)}),size),rgb);
  const rgba=image({color:6,raw:[0,1,2,3,255,250,251,252,255]});
  assert.deepEqual(await read(response(rgba),size),rgb);
  // None, Sub, Up, Average and Paeth all reconstruct the same row.
  const raw=[0,...bytes,1,1,2,3,249,249,249,2,0,0,0,0,0,0,
    3,1,1,2,125,125,125,4,0,0,0,0,0,0];
  const filtered=await read(response(image({height:5,raw})),{width:2,height:5});
  assert.deepEqual(filtered.rgb,Uint8Array.from(Array(5).fill(bytes).flat()));
});

test('AC-952-PNG-02: reject persistence, redirects, wrong transport, reused or unbounded bodies',async()=>{
  const {readEphemeralPng:read}=await decoder();
  const data=image();
  for(const headers of [{'x-screenshot-id':'private'},{'x-screenshot-saved':'true'},{'x-screenshot-saved':'false'},
    {'content-length':'256001'},{'content-length':'10'},{'content-type':'text/plain'},
    {'content-encoding':'gzip'}])await rejected(read(response(data,headers),size));
  for(const [field,value] of [['redirected',true],['url','https://local.invalid/screenshots?save=true']]){
    const res=response(data);
    Object.defineProperty(res,field,{value});
    await rejected(read(res,size));
  }
  const res=response(data);
  await res.text();
  await rejected(read(res,size));
  await rejected(read(new Response(data,{status:206,headers:{'Content-Type':'image/png'}}),size));
  let cancelled=false;
  const tooLarge=new ReadableStream({
    pull(controller){controller.enqueue(new Uint8Array(128001));},
    cancel(){cancelled=true;},
  });
  await rejected(read(response(tooLarge),size));
  assert.equal(cancelled,true);
  const failed=new ReadableStream({start(c){c.error(new Error('private'));}});
  await rejected(read(response(failed),size));
});

test('AC-952-PNG-03: require complete unambiguous opaque frames within wire and raster budgets',async()=>{
  const {readEphemeralPng:read}=await decoder();
  const data=image(),corrupt=Buffer.from(data);corrupt[31]^=1;
  const zlib=deflateSync(Buffer.from([0,...bytes]));
  for(const bad of [null,{},size.width,{width:3,height:1},{width:4097,height:1},
    {width:2001,height:2000},{width:2.1,height:1}])await rejected(read(response(data),bad));
  for(const bad of [corrupt,Buffer.alloc(60),data.subarray(0,-1),Buffer.concat([data,data]),
    image({color:3}),image({depth:16}),image({interlace:1}),
    image({raw:[5,...bytes]}),image({raw:[0,1]}),image({raw:Buffer.alloc(65536)}),
    image({color:6,raw:[0,1,2,3,0,250,251,252,255]}),
    image({extra:[chunk('acTL',Buffer.alloc(8))]}),image({extra:[chunk('tRNS',Buffer.alloc(6))]}),
    image({extra:[chunk('IDAT'),chunk('sRGB',Buffer.of(0))]}),
    image({payload:zlib.subarray(0,-1)}),image({payload:Buffer.concat([zlib,zlib])}),
    image({payload:Buffer.from('invalid')})])await rejected(read(response(bad),size));
});

test('AC-952-PNG-04: transport and deflate boundaries are independent of scanlines',async()=>{
  const {readEphemeralPng:read}=await decoder();
  const width=127,height=9;
  const row=Buffer.from(Array.from({length:width*3},(_,i)=>i%256));
  const rows=Array(height).fill(row);
  const raw=Buffer.concat(rows.flatMap(line=>[Buffer.of(0),line]));
  const file=image({width,height,payload:deflateSync(raw,{level:0})});
  const stream=new ReadableStream({start(c){
    for(let i=0;i<file.length;i+=73)c.enqueue(file.subarray(i,i+73));
    c.close();
  }});
  const decoded=await read(response(stream),{width,height});
  assert.deepEqual(decoded.rgb,Uint8Array.from(Buffer.concat(rows)));
});
