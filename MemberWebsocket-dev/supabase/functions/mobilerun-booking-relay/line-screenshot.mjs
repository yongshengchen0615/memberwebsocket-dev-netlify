// Unsaved display-0 capture only. This module never accepts a URL, follows a
// stored file link, logs the response, or decides whether a chat is trusted.
const maxBytes=8*1024*1024;
const devicePattern=/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
class InvalidFrame extends Error {}

async function readBody(response,signal){
  const {body,headers}=response;
  if(!body)throw new InvalidFrame();
  const reader=body.getReader();
  const cancel=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  let done=false;
  try{
    const length=headers.get('content-length');
    if(headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='image/png'||
        headers.has('x-screenshot-id')||!['false',null].includes(headers.get('x-screenshot-saved'))||
        length!==null&&(!/^\d+$/.test(length)||Number(length)>maxBytes))throw new InvalidFrame();
    // Also cap decoded/chunked bodies while reading, before allocating base64.
    const expected=headers.has('content-encoding')||length===null?null:Number(length);
    const bytes=new Uint8Array(expected??maxBytes);
    let size=0;
    while(!done){
      signal.throwIfAborted();
      const part=await reader.read();
      done=part.done;
      if(done)break;
      if(!(part.value instanceof Uint8Array)||size+part.value.length>bytes.length)throw new InvalidFrame();
      bytes.set(part.value,size);
      size+=part.value.length;
    }
    signal.throwIfAborted();
    if(expected!==null&&size!==expected)throw new InvalidFrame();
    return bytes.subarray(0,size);
  }finally{
    signal.removeEventListener('abort',cancel);
    // The deadline can fire before a late response registers its listener.
    if(!done)cancel();
    reader.releaseLock();
  }
}

const crcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let bit=0;bit<8;bit++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n;
});
function crc32(bytes){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);
  return (~crc)>>>0;
}

// PNG filters can reference the previous row. Reconstruct only the short
// prefix through the first retained row, then encode that row with filter 0.
// Every later scanline keeps its original predecessor and needs no decoding.
function firstVisibleRow(prefix,stride,channels){
  for(let row=0;row<prefix.length;row+=stride){
    const filter=prefix[row];
    if(!filter)continue;
    for(let i=row+1;i<row+stride;i++){
      const left=i-row>channels?prefix[i-channels]:0,above=row?prefix[i-stride]:0;
      if(filter===4){
        const corner=row&&i-row>channels?prefix[i-stride-channels]:0;
        const a=Math.abs(above-corner),b=Math.abs(left-corner),c=Math.abs(left+above-2*corner);
        prefix[i]+=a<=b&&a<=c?left:b<=c?above:corner;
      }else prefix[i]+=filter===1?left:filter===2?above:(left+above)>>1;
    }
  }
  const first=prefix.subarray(-stride);
  first[0]=0;
  return first;
}

// Reuse the validated format and end marker. The stream is bounded even
// when recompression produces a larger IDAT than the original screenshot.
async function cropPng(bytes,rows,height,signal){
  const parts=[];
  let end=41;
  for await(const part of rows.pipeThrough(new CompressionStream('deflate'),{signal})){
    if(end+part.length+16>maxBytes)throw new InvalidFrame();
    parts.push(part);
    end+=part.length;
  }
  const output=new Uint8Array(end+16),view=new DataView(output.buffer);
  output.set(bytes.subarray(0,33));
  view.setUint32(20,height);
  view.setUint32(29,crc32(output.subarray(12,29)));
  output.set([73,68,65,84],37); // IDAT
  let start=41;
  for(const part of parts){output.set(part,start);start+=part.length;}
  view.setUint32(33,end-41);
  view.setUint32(end,crc32(output.subarray(37,end)));
  output.set(bytes.subarray(-12),end+4);
  return output;
}

// Accept a single non-interlaced 8-bit PNG. Verify chunk framing and CRC,
// discard metadata and bound decompression by the actual scanline geometry.
async function parseFrame(bytes,signal,privacyCrop,keyboardTopRatio){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(bytes.length<45||view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a)throw new InvalidFrame();
  const width=view.getUint32(16),height=view.getUint32(20);
  const channels=[1,0,3,0,2,0,4][bytes[25]];
  if(!width||!height||width>4096||height>4096||width*height>9000000||
      bytes[24]!==8||!channels||bytes[26]||bytes[27]||bytes[28])throw new InvalidFrame();
  const data=[];
  let kept=8,ended=false,afterData=false,count=0;
  for(let start=8;start<bytes.length;){
    if(start+12>bytes.length||++count>4096)throw new InvalidFrame();
    const length=view.getUint32(start),end=start+length+12;
    const type=String.fromCharCode(...bytes.subarray(start+4,start+8));
    if(end>bytes.length||crc32(bytes.subarray(start+4,end-4))!==view.getUint32(end-4)||
        (start===8)!==(type==='IHDR')||type==='IHDR'&&length!==13)throw new InvalidFrame();
    if(type==='IDAT'&&afterData)throw new InvalidFrame();
    if(type==='IEND'){
      if(!data.length||length!==0||end!==bytes.length)throw new InvalidFrame();
      ended=true;
    }
    if(type==='IHDR'||type==='IDAT'||type==='IEND'){
      bytes.copyWithin(kept,start,end);
      if(type==='IDAT')data.push(bytes.subarray(kept+8,kept+8+length));
      kept+=end-start;
    }else{
      if(!/^[a-z][a-zA-Z][A-Z][a-zA-Z]$/.test(type)||['acTL','fcTL','fdAT','tRNS'].includes(type))throw new InvalidFrame();
      afterData=data.length>0;
    }
    start=end;
  }
  if(!ended)throw new InvalidFrame();
  const stride=1+width*channels;
  const top=privacyCrop?Math.ceil(height*28/1000):0;
  const bottom=privacyCrop?Math.min(height-Math.ceil(height*45/1000),Math.floor(height*keyboardTopRatio)):height;
  if(privacyCrop&&(width>=height||bottom<=top))throw new InvalidFrame();
  const prefix=privacyCrop?new Uint8Array((top+1)*stride):null;
  let seen=0;
  const rows=new Blob(data).stream().pipeThrough(new DecompressionStream('deflate'),{signal});
  function validate(part,controller){
    if(seen+part.length>height*stride)throw new InvalidFrame();
    for(let i=(stride-seen%stride)%stride;i<part.length;i+=stride)if(part[i]>4)throw new InvalidFrame();
    if(prefix){
      const start=Math.max(0,prefix.length-seen),end=Math.min(part.length,bottom*stride-seen);
      if(start>0){
        prefix.set(part.subarray(0,start),seen);
        if(start<=part.length)controller.enqueue(firstVisibleRow(prefix,stride,channels));
      }
      if(end>start)controller.enqueue(part.subarray(start,end));
    }
    seen+=part.length;
  }
  let inline=bytes.subarray(0,kept);
  if(privacyCrop){
    const cropped=rows.pipeThrough(new TransformStream({transform:validate}),{signal});
    inline=await cropPng(inline,cropped,bottom-top,signal);
  }else for await(const part of rows)validate(part);
  if(seen!==height*stride)throw new InvalidFrame();
  let encoded='';
  if(typeof inline.toBase64==='function')encoded=inline.toBase64();
  else for(let i=0;i<inline.length;i+=24576)encoded+=btoa(String.fromCharCode(...inline.subarray(i,i+24576)));
  return {width,height:bottom-top,dataUrl:'data:image/png;base64,'+encoded};
}

/** @param {{key:string|undefined,deviceId:string,fetchImpl?:typeof fetch,timeoutMs:number,privacyCrop?:boolean,keyboardTopRatio?:number}} options */
export async function captureLineScreenshot({key,deviceId,fetchImpl=fetch,timeoutMs,privacyCrop=false,keyboardTopRatio=1}){
  if(typeof deviceId!=='string'||!devicePattern.test(deviceId)||typeof key!=='string'||!key||/\s/.test(key)||
      typeof privacyCrop!=='boolean'||!Number.isFinite(keyboardTopRatio)||keyboardTopRatio<0||keyboardTopRatio>1||
      !Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>15000)throw Error('RELAY_SCREENSHOT_INVALID');
  const deadline=performance.now()+timeoutMs,signal=AbortSignal.timeout(timeoutMs);
  let validating=false;
  try{
    const response=await fetchImpl('https://api.mobilerun.ai/v1/devices/'+deviceId+'/screenshots?hideOverlay=true&save=false',{
      method:'POST',redirect:'error',signal,headers:{Authorization:'Bearer '+key,Accept:'image/png'},
    });
    if(response.status!==200||response.redirected){
      response.body?.cancel().catch(()=>{});
      throw Error();
    }
    const bytes=await readBody(response,signal);
    validating=true;
    const frame=await parseFrame(bytes,signal,privacyCrop,keyboardTopRatio);
    if(signal.aborted||performance.now()>=deadline)throw Error();
    return frame;
  }catch(error){
    if(signal.aborted||performance.now()>=deadline||error instanceof DOMException&&['AbortError','TimeoutError'].includes(error.name))
      throw Error('RELAY_SCREENSHOT_TIMEOUT');
    throw Error(validating||error instanceof InvalidFrame?'RELAY_SCREENSHOT_INVALID':'RELAY_SCREENSHOT_UNAVAILABLE');
  }
}
