// Synthetic pixels only. No screenshots, real messages or external services.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {crc32,deflateSync}=require('node:zlib');
const {Buffer}=require('node:buffer');
const load=()=>import('../supabase/functions/mobilerun-booking-relay/private-crop.mjs');
const screen={width:7,height:6},box={left:2,top:1,right:6,bottom:5};
const uint=n=>{const out=Buffer.alloc(4);out.writeUInt32BE(n);return out};
const chunk=(type,data=Buffer.alloc(0))=>{
  const bytes=Buffer.concat([Buffer.from(type),data]);
  return Buffer.concat([uint(data.length),bytes,uint(crc32(bytes))]);
};
function png(raw,{width=7,height=6,format=[8,2,0,0,0],before=[],data=[chunk('IDAT',deflateSync(raw))]}={}){
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),
    chunk('IHDR',Buffer.concat([uint(width),uint(height),Buffer.from(format)])),...before,...data,chunk('IEND')]);
}
function filtered(channels,surround){
  const stride=screen.width*channels;
  const raw=Buffer.alloc((stride+1)*screen.height),expected=[];
  let prev=Buffer.alloc(stride);
  for(let y=0;y<screen.height;y++){
    const row=Buffer.alloc(stride),filter=y%5,offset=y*(stride+1);
    raw[offset]=filter;
    for(let x=0;x<screen.width;x++){
      const visible=x>=box.left&&x<box.right&&y>=box.top&&y<box.bottom;
      const pixel=visible?[x*37,y*45,245-y*x]:[surround,11,222];
      if(visible)expected.push(...pixel);
      row.set(pixel,x*channels);
      if(channels===4)row[x*channels+3]=255;
    }
    for(let i=0;i<stride;i++){
      const a=row[i-channels]??0,b=prev[i],c=prev[i-channels]??0;
      const paeth=[a,b,c].sort((u,v)=>Math.abs(a+b-c-u)-Math.abs(a+b-c-v))[0];
      raw[offset+i+1]=row[i]-[0,a,b,Math.floor((a+b)/2),paeth][filter];
    }
    prev=row;
  }
  const compressed=deflateSync(raw);
  const bytes=png(raw,{format:[8,channels===3?2:6,0,0,0],before:[chunk('sRGB',Buffer.from([0]))],
    data:[chunk('IDAT',compressed.subarray(0,1)),chunk('IDAT',compressed.subarray(1))]});
  return {bytes,expected:Buffer.from(expected).toString('base64')};
}

test('AC952-CROP-01 all PNG filters, RGB and opaque RGBA reveal only the authorized rectangle',async()=>{
  const {privateCrop}=await load();
  const {relayEvidenceResponse}=await import('../supabase/functions/_shared/relay-evidence-response.mjs');
  for(const channels of [3,4])for(const outside of [17,198]){
    const {bytes,expected}=filtered(channels,outside);
    const offset=Buffer.concat([Buffer.alloc(32),bytes,Buffer.alloc(10)]).subarray(32,32+bytes.length);
    const image=await privateCrop(offset,screen,box,new AbortController().signal);
    assert.deepEqual(image,{width:4,height:4,rgb:expected});
    assert.deepEqual(offset,bytes,'the caller owns and clears the PNG');
    const reply=relayEvidenceResponse({operationId:'op',roomKey:'room',authorizationVersion:'v',tenantId:'t',
      capturedAt:1,expiresAt:3,missing:null,first:image,second:image},'t','op',2);
    assert.deepEqual(reply.first,image);
  }
});

test('AC952-CROP-02 invalid geometry, full frames and cancelled captures do not produce images',async()=>{
  const {privateCrop}=await load();
  const {bytes}=filtered(3,0);
  for(const patch of [{left:-1},{top:-1},{bottom:7},{right:8},{left:2.5},{top:5},{right:2},{bottom:NaN},
      {left:0,top:0,right:7,bottom:6}]){
    assert.equal(await privateCrop(bytes,screen,{...box,...patch},new AbortController().signal),null);
  }
  for(const invalid of [null,{width:8,height:6},{width:7,height:5},{width:'7',height:6}]){
    assert.equal(await privateCrop(bytes,invalid,box,new AbortController().signal),null);
  }
  const controller=new AbortController();
  const pending=privateCrop(bytes,screen,box,controller.signal);
  controller.abort();
  assert.equal(await pending,null);
  assert.equal(await privateCrop(bytes,screen,box,controller.signal),null);
});

test('AC952-CROP-03 corrupt, animated, hidden, truncated and expanded inputs fail closed',async()=>{
  const {privateCrop}=await load();
  const raw=Buffer.alloc(22*6,113);
  for(let i=0;i<raw.length;i+=22)raw[i]=0;
  const valid=png(raw),badCRC=Buffer.from(valid),badFilter=Buffer.from(raw);
  badCRC[badCRC.length-13]^=1;
  badFilter[0]=5;
  const deflated=deflateSync(raw),badAdler=Buffer.from(deflated);
  badAdler[badAdler.length-1]^=1;
  const compressed=data=>png(raw,{data:[chunk('IDAT',data)]});
  const alpha=Buffer.alloc(29*6,255);
  for(let i=0;i<alpha.length;i+=29)alpha[i]=0;
  alpha[29+12]=0;
  for(const bytes of [null,new Uint8Array(0),new Uint8Array(8*1024*1024+1),valid.subarray(0,-1),badCRC,
    png(badFilter),png(raw.subarray(1)),png(Buffer.alloc(raw.length)),png(Buffer.alloc(2_000_000)),
    png(alpha,{format:[8,6,0,0,0]}),png(raw,{data:[]}),png(raw,{before:[chunk('acTL',Buffer.alloc(8))]}),
    png(raw,{before:[chunk('tRNS',Buffer.alloc(6))]}),png(raw,{before:[chunk('tEXt',Buffer.from('hidden'))]}),
    png(raw,{format:[16,2,0,0,0]}),png(raw,{format:[8,2,0,0,1]}),png(raw,{format:[8,3,0,0,0]}),
    compressed(badAdler),compressed(deflated.subarray(0,-1)),compressed(Buffer.concat([deflated,deflated])),
    Buffer.concat([valid,valid])]){
    assert.equal(await privateCrop(bytes,screen,box,new AbortController().signal),null);
  }
});

test('AC952-CROP-04 the 160000-pixel boundary works across many partial scanlines',async()=>{
  const {privateCrop}=await load();
  const size={width:401,height:401},stride=1+size.width*3;
  const raw=Buffer.alloc(stride*size.height,81);
  for(let y=0;y<size.height;y++)raw[y*stride]=0;
  const bytes=png(raw,size),area={left:1,top:1,right:401,bottom:401};
  const image=await privateCrop(bytes,size,area,new AbortController().signal);
  assert.deepEqual(image,{width:400,height:400,rgb:Buffer.alloc(480000,81).toString('base64')});
  assert.equal(await privateCrop(bytes,size,{...area,top:0},new AbortController().signal),null);
});

test('AC952-CROP-05 multi-megabyte RGBA screenshot preserves the lower right pixel across streamed writes',async()=>{
  const {privateCrop}=await load();
  const size={width:720,height:1200},stride=1+size.width*4;
  const raw=Buffer.alloc(stride*size.height,255);
  for(let y=0;y<size.height;y++)raw[y*stride]=0;
  raw.set([10,31,33,255],raw.length-4);
  const data=[chunk('IDAT',deflateSync(raw,{level:0}))];
  const input=png(raw,{...size,format:[8,6,0,0,0],data});
  assert.ok(input.length>3*1024*1024);
  const region={left:719,top:1199,right:720,bottom:1200};
  assert.deepEqual(await privateCrop(input,size,region,new AbortController().signal),
    {width:1,height:1,rgb:Buffer.from([10,31,33]).toString('base64')});
});
