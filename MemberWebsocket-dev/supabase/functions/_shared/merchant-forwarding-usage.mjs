// This projection is only for an already verified administrative scope.
// Only a configured production deployment may query the production quota RPC.
import {productionProject} from './production-forwarding.mjs';
const testProject='https://bmwhojszsnxliekkhrka.supabase.co';
const tenantIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validExpiry=value=>value===null||typeof value==='string'&&Number.isFinite(Date.parse(value));
function safeQuota(value){
 if(!value||!Number.isSafeInteger(value.reserved)||value.reserved<0)return null;
 if(value.unlimited===true)return {unlimited:true,available:null,reserved:value.reserved};
 if(value.unlimited===false&&Number.isSafeInteger(value.available)&&value.available>=0)
  return {unlimited:false,available:value.available,reserved:value.reserved};
 return null;
}
export async function readMerchantForwardingUsage({db,verified,tenantId,projectUrl,liveForwarding=false,expiresAt}){
 if(verified!==true||typeof tenantId!=='string'||!tenantIdPattern.test(tenantId))return null;
 // Unconfigured deployments retain the authoritative usage term alone.
 const fallback=validExpiry(expiresAt)?{expiresAt,forwardingQuota:null}:null;
 if(projectUrl!==testProject&&!(projectUrl===productionProject&&liveForwarding===true))return fallback;
 try{
  const result=await db.rpc('platform_mobilerun_merchant_usage',{p_tenant:tenantId});
  if(!result.error&&result.data&&validExpiry(result.data.expiresAt))
   return {expiresAt:result.data.expiresAt,forwardingQuota:safeQuota(result.data.forwardingQuota)};
 }catch{/* An unavailable optional summary does not block the management workspace. */}
 return fallback;
}
