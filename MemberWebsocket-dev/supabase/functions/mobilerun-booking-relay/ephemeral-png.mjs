// Binary response only. No device access or storage. A valid PNG cannot establish
// provenance, authorization, the quoted message or safe disclosure boundaries.
// The caller owns the returned unredacted RGB and must clear it after processing.
const MAX_BYTES=256000;
const signature=Uint8Array.of(137,80,78,71,13,10,26,10);
const metadataSizes=new Map([['sRGB',1],['gAMA',4],['cHRM',32],['pHYs',9]]);

function requireFrame(ok){
  if(!ok)throw Error('RELAY_EPHEMERAL_PNG_REJECTED');
}

// Limit both the HTTP body without Content-Length and the inflated scanlines.
// Never accumulate an unbounded response via arrayBuffer() or text().
async function readInto(stream,buffer){
  const reader=stream.getReader();
  let used=0;
  try{
    for(;;){
      const {done,value}=await reader.read();
      if(done)return used;
      requireFrame(value instanceof Uint8Array&&value.length>0&&value.length<=buffer.length-used);
      buffer.set(value,used);
      used+=value.length;
    }
  }catch(error){
    reader.cancel().catch(()=>{});
    throw error;
  }finally{
    reader.releaseLock();
  }
}

function crc32(bytes){
  let crc=0xffffffff;
  for(const byte of bytes){
    crc^=byte;
    for(let i=0;i<8;i++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}

// Closed PNG subset: one 8-bit RGB(A) raster, no animation, palettes,
// transparency keys, embedded documents or interlacing. Validate before inflate.
function parse(bytes,width,height){
  requireFrame(signature.every((byte,i)=>bytes[i]===byte));
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  const seen=new Set();
  let channels=0,compressedSize=0,started=false;
  for(let i=8;i+12<=bytes.length;){
    const size=view.getUint32(i),start=i+8,end=start+size;
    requireFrame(end+4<=bytes.length);
    requireFrame(crc32(bytes.subarray(i+4,end))===view.getUint32(end));
    const kind=String.fromCharCode(...bytes.subarray(i+4,start));
    if(i===8){
      requireFrame(kind==='IHDR'&&size===13&&view.getUint32(start)===width&&
        view.getUint32(start+4)===height&&bytes[start+8]===8&&
        bytes[start+10]===0&&bytes[start+11]===0&&bytes[start+12]===0);
      const color=bytes[start+9];
      requireFrame(color===2||color===6);
      channels=color===2?3:4;
    }else if(kind==='IDAT'){
      started=true;
      // Compact validated chunks in place. The destination is entirely
      // before the next header; the wire buffer is wiped in the caller.
      bytes.copyWithin(compressedSize,start,end);
      compressedSize+=size;
    }else if(kind==='IEND'){
      requireFrame(size===0&&end+4===bytes.length&&compressedSize>0);
      return {channels,compressed:bytes.subarray(0,compressedSize)};
    }else{
      requireFrame(!started&&metadataSizes.get(kind)===size&&!seen.has(kind));
      seen.add(kind);
    }
    i=end+4;
  }
  throw Error('RELAY_EPHEMERAL_PNG_REJECTED');
}

function paeth(left,above,corner){
  const p=left+above-corner;
  const a=Math.abs(p-left),b=Math.abs(p-above),c=Math.abs(p-corner);
  return a<=b&&a<=c?left:b<=c?above:corner;
}

function unfilter(rows,stride,channels,rgb){
  let dest=0;
  for(let base=0;base<rows.length;base+=stride){
    const filter=rows[base];
    requireFrame(filter<=4);
    for(let x=0;x<stride-1;x++){
      const offset=base+1+x;
      const left=x>=channels?rows[offset-channels]:0;
      const above=base>0?rows[offset-stride]:0;
      const corner=base>0&&x>=channels?rows[offset-stride-channels]:0;
      // Uint8Array addition wraps modulo 256 as required for PNG filters.
      if(filter===1)rows[offset]+=left;
      else if(filter===2)rows[offset]+=above;
      else if(filter===3)rows[offset]+=(left+above)>>>1;
      else if(filter===4)rows[offset]+=paeth(left,above,corner);
      if(x%channels===3)requireFrame(rows[offset]===255);
      else rgb[dest++]=rows[offset];
    }
  }
}

export async function readEphemeralPng(response,dimensions){
  let wire,rows,rgb;
  try{
    const {width,height}=dimensions;
    requireFrame([width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=4096)&&width*height<=4000000);
    requireFrame(response instanceof Response&&response.status===200&&!response.redirected&&
      !response.bodyUsed&&response.body&&!response.body.locked);
    const h=response.headers;
    requireFrame(h.get('content-type')?.toLowerCase()==='image/png'&&
      (!h.has('content-encoding')||h.get('content-encoding')==='identity')&&
      !h.has('x-screenshot-id')&&!h.has('x-screenshot-saved'));
    if(response.url){
      const save=new URL(response.url).searchParams.getAll('save');
      requireFrame(save.length===0||(save.length===1&&save[0]==='false'));
    }
    const length=h.get('content-length');
    requireFrame(length===null||(/^[1-9][0-9]{0,5}$/.test(length)&&Number(length)<=MAX_BYTES));
    wire=new Uint8Array(length===null?MAX_BYTES:Number(length));
    const count=await readInto(response.body,wire);
    requireFrame(length===null||count===wire.length);
    const {channels,compressed}=parse(wire.subarray(0,count),width,height);
    const stride=1+width*channels;
    rows=new Uint8Array(stride*height);
    // Bound the amount of compressed input the inflater receives in one pull.
    let offset=0;
    const source=new ReadableStream({
      pull(controller){
        if(offset>=compressed.length)return controller.close();
        controller.enqueue(compressed.subarray(offset,offset+1024));
        offset+=1024;
      },
    });
    const plain=source.pipeThrough(new DecompressionStream('deflate'));
    requireFrame(await readInto(plain,rows)===rows.length);
    rgb=new Uint8Array(width*height*3);
    unfilter(rows,stride,channels,rgb);
    return {width,height,rgb};
  }catch{
    rgb?.fill(0);
    try{
      if(response instanceof Response&&!response.bodyUsed&&!response.body?.locked)response.body?.cancel().catch(()=>{});
    }catch{/* Keep transport details out of even the cancellation error. */}
    throw Error('RELAY_EPHEMERAL_PNG_REJECTED');
  }finally{
    wire?.fill(0);
    rows?.fill(0);
  }
}
