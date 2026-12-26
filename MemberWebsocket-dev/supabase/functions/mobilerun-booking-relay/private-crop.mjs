// Internal only. The authorized collector owns and clears the original PNG.
// The rectangle is selected by the server from independently verified UI bounds,
// never by a browser, chat participant, model, or metadata embedded in the PNG.
const crcTable=Uint32Array.from({length:256},(_,value)=>{
  for(let bit=0;bit<8;bit++)value=(value>>>1)^((value&1)?0xedb88320:0);
  return value;
});
function crc32(bytes,start,end){
  let crc=0xffffffff;
  for(let i=start;i<end;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}

// Accept only the non-interlaced Android screenshot subset. Validate the
// complete container before inflating. IDAT views share the caller's buffer.
function parsePng(png,width,height){
  if(!(png instanceof Uint8Array)||!(png.buffer instanceof ArrayBuffer)||
      png.length<57||png.length>8*1024*1024)return null;
  const view=new DataView(png.buffer,png.byteOffset,png.byteLength);
  if(view.getUint32(0)!==0x89504e47||view.getUint32(4)!==0x0d0a1a0a)return null;
  const parts=[];
  let channels=0,srgb=false;
  for(let start=8;start+12<=png.length;){
    const size=view.getUint32(start),offset=start+8,end=offset+size;
    if(end+4>png.length||crc32(png,start+4,end)!==view.getUint32(end))return null;
    const type=String.fromCharCode(...png.subarray(start+4,offset));
    if(start===8){
      if(type!=='IHDR'||size!==13||view.getUint32(offset)!==width||view.getUint32(offset+4)!==height||
         png[offset+8]!==8||![2,6].includes(png[offset+9])||
         png[offset+10]||png[offset+11]||png[offset+12])return null;
      channels=png[offset+9]===2?3:4;
    }else if(type==='sRGB'){
      if(srgb||parts.length||size!==1||png[offset]>3)return null;
      srgb=true;
    }else if(type==='IDAT'){
      if(!size||parts.length>=4096)return null;
      parts.push(png.subarray(offset,end));
    }else if(type==='IEND'){
      return size===0&&parts.length&&end+4===png.length?{channels,parts}:null;
    }else return null;
    start=end+4;
  }
  return null;
}

// Cap each compressed write as well as the total decoded scanline count.
// DecompressionStream validates the zlib wrapper and Adler-32 on completion.
function inflate(parts,signal){
  let index=0,offset=0;
  return new ReadableStream({
    pull(controller){
      if(index===parts.length)return controller.close();
      const part=parts[index];
      const slice=part.subarray(offset,offset+2048);
      controller.enqueue(slice);
      offset+=slice.length;
      if(offset===part.length){index++;offset=0;}
    }
  }).pipeThrough(new DecompressionStream('deflate'),{signal}).getReader();
}

function restore(row,previous,channels){
  const filter=row[0];
  if(filter>4)return false;
  if(filter!==0)for(let i=1;i<row.length;i++){
    const left=i>channels?row[i-channels]:0,up=previous[i];
    if(filter===1)row[i]+=left;
    else if(filter===2)row[i]+=up;
    else if(filter===3)row[i]+=(left+up)>>>1;
    else {
      // Paeth predicts the closest of left, above, and upper left in that order.
      const corner=i>channels?previous[i-channels]:0;
      const p=left+up-corner,a=Math.abs(p-left),b=Math.abs(p-up),c=Math.abs(p-corner);
      row[i]+=a<=b&&a<=c?left:b<=c?up:corner;
    }
  }
  // Dropping non-opaque alpha would disclose invisible RGB values.
  if(channels===4)for(let i=4;i<row.length;i+=4)if(row[i]!==255)return false;
  return true;
}

function base64(rgb){
  let result='';
  // Each slice has a whole number of pixels, so no intermediate padding.
  for(let i=0;i<rgb.length;i+=12288)result+=btoa(String.fromCharCode(...rgb.subarray(i,i+12288)));
  return result;
}

export async function privateCrop(png,screen,bounds,signal){
  let reader,row,previous,rgb;
  try{
    const {width,height}=screen,{left,top,right,bottom}=bounds;
    if(signal?.aborted||![width,height,left,top,right,bottom].every(Number.isSafeInteger)||
       width>8192||height>8192||width*height>16_777_216||
       left<0||top<0||right>width||bottom>height||right<=left||bottom<=top)return null;
    const w=right-left,h=bottom-top;
    if(w*h>160_000||(w===width&&h===height))return null;
    const parsed=parsePng(png,width,height);
    if(!parsed)return null;
    const {channels,parts}=parsed;
    row=new Uint8Array(1+channels*width);
    previous=new Uint8Array(row.length);
    rgb=new Uint8Array(w*h*3);
    reader=inflate(parts,signal);
    let y=0,filled=0,out=0;
    for(;;){
      const {done,value}=await reader.read();
      if(done)break;
      try{
        if(signal?.aborted||value.length>(height-y)*row.length-filled)return null;
        for(let i=0;i<value.length;){
          const count=Math.min(row.length-filled,value.length-i);
          row.set(value.subarray(i,i+count),filled);
          filled+=count;i+=count;
          if(filled!==row.length)continue;
          if(!restore(row,previous,channels))return null;
          if(y>=top&&y<bottom){
            for(let x=1+left*channels;x<1+right*channels;x+=channels){
              rgb[out++]=row[x];rgb[out++]=row[x+1];rgb[out++]=row[x+2];
            }
          }
          const swap=previous;previous=row;row=swap;
          y++;filled=0;
        }
      }finally{value.fill(0);}
    }
    if(signal?.aborted||y!==height||filled||out!==rgb.length||!rgb.some(Boolean))return null;
    return {width:w,height:h,rgb:base64(rgb)};
  }catch{return null;}
  finally{
    row?.fill(0);previous?.fill(0);rgb?.fill(0);
    if(reader){
      await reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
  }
}
