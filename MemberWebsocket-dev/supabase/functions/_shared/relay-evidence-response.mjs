// Return only the display contract. Never forward the collector journal,
// unredacted originals, signed URLs or provider/session identifiers.
const opaque=value=>typeof value==='string'&&/^[a-zA-Z0-9_-]{1,100}$/.test(value);
const info=(item,now)=>{
  if(!opaque(item?.operationId)||!Number.isSafeInteger(item.capturedAt)||item.capturedAt<0||
    item.capturedAt>now||!Number.isSafeInteger(item.expiresAt)||item.expiresAt<=now||
    ![null,'first','second'].includes(item.missing))return null;
  const {operationId,capturedAt,expiresAt,missing}=item;
  if(item.roomNumber===undefined)return {operationId,capturedAt,expiresAt,missing};
  if(!Number.isInteger(item.roomNumber)||item.roomNumber<1||item.roomNumber>20)return null;
  return {operationId,capturedAt,expiresAt,missing,roomNumber:item.roomNumber};
};
const crop=image=>{
  if(!image||![image.width,image.height].every(n=>Number.isInteger(n)&&n>0&&n<=8192)||
    typeof image.rgb!=='string'||image.rgb.length>2_000_000||
    image.rgb.length!==image.width*image.height*4||!/^[A-Za-z0-9+/]+$/.test(image.rgb))return null;
  return {width:image.width,height:image.height,rgb:image.rgb};
};

export function relayEvidenceResponse(data,tenantId,operationId,now=Date.now()){
  if(!data||data.tenantId!==tenantId||!opaque(data.roomKey)||!opaque(data.authorizationVersion))return null;
  const scope={tenantId,roomKey:data.roomKey,authorizationVersion:data.authorizationVersion};
  if(operationId===null){
    if(!Array.isArray(data.items)||data.items.length>20)return null;
    const items=data.items.map(item=>info(item,now));
    if(items.includes(null)||new Set(items.map(item=>item.operationId)).size!==items.length)return null;
    return {...scope,items};
  }
  const header=info(data,now);
  if(!header||operationId!==header.operationId)return null;
  if(header.missing)return {...scope,...header,first:null,second:null};
  const first=crop(data.first),second=crop(data.second);
  return first&&second?{...scope,...header,first,second}:null;
}
