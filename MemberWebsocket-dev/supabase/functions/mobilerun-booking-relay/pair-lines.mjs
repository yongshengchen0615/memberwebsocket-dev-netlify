// In-memory comparison, not OCR. The trusted, version-specific typesetter
// receives only the allowed label, never a frame or a proposed source crop.
// Unknown typography or a single non-matching pixel means no evidence.
function reject(){throw Error('PAIR_LINE_UNVERIFIED');}
function valid(image,limit){
  return image && [image.width,image.height].every(n=>Number.isInteger(n)&&n>0&&n<=4096)
    && image.width*image.height<=limit && image.rgb instanceof Uint8Array
    && image.rgb.buffer instanceof ArrayBuffer && image.rgb.length===image.width*image.height*3;
}

// Reject unusable glyphs before requesting a frame, and recheck at use.
export function patternAnchor(pattern,bounds){
  if(!valid(pattern,160000)||pattern.rgb.buffer.resizable||
     pattern.rgb.buffer.byteLength!==pattern.rgb.byteLength||
     pattern.width<2||pattern.height<2||pattern.width>bounds.right-bounds.left||
     pattern.height>bounds.bottom-bounds.top)reject();
  const {rgb}=pattern;
  for(let i=3;i<rgb.length;i+=3){
    if(rgb[i]!==rgb[0]||rgb[i+1]!==rgb[1]||rgb[i+2]!==rgb[2])return i;
  }
  reject();
}

function locate(frame,bounds,pattern,budget){
  const {left,top,right,bottom}=bounds??{};
  if(![left,top,right,bottom].every(Number.isInteger)||left<0||top<0||
     right>frame.width||bottom>frame.height)reject();
  const anchor=patternAnchor(pattern,bounds);
  const {width,height,rgb}=pattern;
  if(rgb.buffer===frame.rgb.buffer)reject();
  const offset=(Math.floor(anchor/(width*3))*frame.width*3)+anchor%(width*3);
  let found=null;
  const pixels=frame.rgb;
  for(let y=top;y<=bottom-height;y++){
    candidate:for(let x=left;x<=right-width;x++){
      const pos=(y*frame.width+x)*3;
      if(--budget.n<0)reject();
      if(pixels[pos+offset]!==rgb[anchor]||pixels[pos+offset+1]!==rgb[anchor+1]||
         pixels[pos+offset+2]!==rgb[anchor+2])continue;
      for(let row=0;row<height;row++){
        const start=pos+row*frame.width*3;
        for(let i=0;i<width*3;i++){
          if(--budget.n<0)reject();
          if(pixels[start+i]!==rgb[row*width*3+i])continue candidate;
        }
      }
      if(found)reject();
      found={x,y,width,height};
    }
  }
  if(!found)reject();
  return found;
}

export function matchLines(frame,lines,typeset){
  if(!valid(frame,4000000)||!Array.isArray(lines)||![2,3].includes(lines.length))reject();
  const budget={n:16000000};
  const spans=[];
  for(const {bounds,text} of lines){
    if(typeof text!=='string'||!text||text.length>120||/[\r\n]/u.test(text))reject();
    const rect=locate(frame,bounds,typeset(text),budget);
    const prev=spans.at(-1);
    if(prev&&rect.y<prev.y+prev.height)reject();
    spans.push(rect);
  }
  const left=Math.min(...spans.map(r=>r.x)),top=spans[0].y;
  const width=Math.max(...spans.map(r=>r.x+r.width))-left;
  const height=spans.at(-1).y+spans.at(-1).height-top;
  if(width>2048||height>2048||width*height>160000||
     (width===frame.width&&height===frame.height))reject();
  // Start black. Only the individually verified lines retain source pixels.
  const rgb=new Uint8Array(width*height*3);
  for(const r of spans){
    for(let y=0;y<r.height;y++){
      const start=((y+r.y)*frame.width+r.x)*3;
      rgb.set(frame.rgb.subarray(start,start+r.width*3),((y+r.y-top)*width+r.x-left)*3);
    }
  }
  return {width,height,rgb};
}
