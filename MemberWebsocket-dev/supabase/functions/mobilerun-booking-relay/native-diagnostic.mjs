// Shared signed-worker diagnostic orchestration, never an HTTP endpoint.
// Keep only the five whitelisted booleans at each boundary.
const keys=['sameCredentialAccess','scopeOk','rawStructureOk','targetUnique','jumpVerified'];
export const emptyNativeProof=()=>Object.fromEntries(keys.map(key=>[key,false]));
function onlyProof(value){
  if(!value||!keys.every(key=>typeof value[key]==='boolean'))return emptyNativeProof();
  return Object.fromEntries(keys.map(key=>[key,value[key]]));
}
export async function runNativeDiagnostic({permit,claim,authorize,finish,phoneFactory}){
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(permit??''))return emptyNativeProof();
  let scope;
  try{scope=await claim(permit);}catch{return emptyNativeProof();}
  if(!scope?.lease)return emptyNativeProof();
  let proof=emptyNativeProof();
  try{
    const phone=phoneFactory();
    proof=onlyProof(await phone.nativeQuoteDiagnostic({chat:scope.chat,reference:scope.reference},()=>authorize(permit,scope.lease)));
  }catch{/* No error, credentials, device state or content is returned. */}
  // A consumed permit is finalized even on configuration/provider failure.
  // If finalization itself is unavailable, the original bounded lease expires.
  try{return onlyProof(await finish(permit,scope.lease,proof));}catch{return emptyNativeProof();}
}
