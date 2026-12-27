// Private, in-process handoff only. The trusted capture worker must verify
// provenance and irreversible masking BEFORE transferring ownership of the
// two crops. Never pass a whole screenshot, a client object or HTTP callbacks.
const keys=['tenantId','destinationId','routeEpoch','operationId','deviceId','leaseId','jobId'];
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const nil='00000000-0000-0000-0000-000000000000';
const fields=['operationId','kind','width','height','rgb'];
const typed=Object.getPrototypeOf(Uint8Array.prototype);
const tag=Object.getOwnPropertyDescriptor(typed,Symbol.toStringTag).get;
const backing=Object.getOwnPropertyDescriptor(typed,'buffer').get;
const byteLength=Object.getOwnPropertyDescriptor(ArrayBuffer.prototype,'byteLength').get;

function erase(rgb){
  if(!ArrayBuffer.isView(rgb))return false;
  try{
    Uint8Array.prototype.fill.call(rgb,0);
    return true;
  }catch{return false;} // Detached or invalid view. The other crop must still be cleared.
}

function snapshot(scope){
  const ids=keys.map(k=>scope[k]);
  if(ids.some(id=>typeof id!=='string'||id===nil||!uuid.test(id))||new Set(ids).size!==ids.length)return null;
  const expiresAt=scope.expiresAt;
  if(!Number.isSafeInteger(expiresAt))return null;
  return Object.freeze({...Object.fromEntries(keys.map((k,i)=>[k,ids[i]])),expiresAt});
}

function crop(image,rgb,kind,operationId){
  if(!image||image.kind!==kind||image.operationId!==operationId||
     Reflect.ownKeys(image).some(k=>!fields.includes(k)))return null;
  const {width,height}=image;
  if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0&&n<=2048)||width*height>160000)return null;
  // Intrinsic accessors work across realms. Reject shared, resizable and
  // partial storage: an unrelated area must never travel with a crop.
  if(tag.call(rgb)!=='Uint8Array')return null;
  const buffer=backing.call(rgb),size=width*height*3;
  if(byteLength.call(buffer)!==size||buffer.resizable||rgb.byteLength!==size)return null;
  const copy=new Uint8Array(buffer).slice();
  if(!copy.some(v=>v!==0))return null;
  return Object.freeze({operationId,kind,width,height,rgb:copy});
}

// Takes ownership of both masked inputs, including on failure. The only
// consumer of a successful transfer must clear BOTH private copies.
export function takeMaskedPair(scope,images){
  let accepted=false;
  let left,right,reply,original;
  try{
    const a=images?.reply,b=images?.original;
    left=a?.rgb;
    right=b?.rgb;
    const fixed=snapshot(scope);
    if(!fixed||fixed.expiresAt<=Date.now())return null;
    reply=crop(a,left,'reply',fixed.operationId);
    original=crop(b,right,'original',fixed.operationId);
    if(!reply||!original||backing.call(left)===backing.call(right))return null;
    if(reply.width===original.width&&reply.height===original.height&&
      reply.rgb.every((v,i)=>v===original.rgb[i]))return null;
    if(!erase(left)||!erase(right))return null;
    const owned=Object.freeze({fixed,reply,original});
    accepted=true;
    return owned;
  }catch{return null;}
  finally{
    erase(left);
    erase(right);
    if(!accepted){erase(reply?.rgb);erase(original?.rgb);}
  }
}

// authorize is the existing server-side owner, merchant, route and lease
// check, with a bounded deadline. inspect is synchronous and must not copy,
// transfer, persist or log the bytes. Its view is zeroed as soon as it returns.
// A true result describes a private read only. It never authorizes confirmation.
export async function withPrivatePair(scope,images,authorize,inspect){
  const start=Date.now(),tick=performance.now();
  const owned=takeMaskedPair(scope,images);
  if(!owned)return false;
  const {fixed,reply,original}=owned;
  try{
    if(typeof authorize!=='function'||typeof inspect!=='function')return false;
    const deadline=Math.min(start+30000,fixed.expiresAt);
    const live=()=>Date.now()<deadline&&performance.now()-tick<deadline-start;
    if(!live()||await authorize(fixed)!==true||!live())return false;
    const result=inspect(Object.freeze({reply,original}),fixed);
    const replyCleared=erase(reply.rgb);
    const originalCleared=erase(original.rgb);
    if(result!==undefined&&result!==true){
      // Drain a misconfigured async consumer's rejection without exposing it.
      if(typeof result?.then==='function')Promise.resolve(result).catch(()=>{});
      return false;
    }
    return replyCleared&&originalCleared&&live()&&await authorize(fixed)===true&&live();
  }catch{return false;}
  finally{
    erase(reply.rgb);
    erase(original.rgb);
  }
}
