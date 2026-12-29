import { PlatformError } from './platform-policy.mjs';
import { PORTAL_IDLE_ROLES, resolvePortalIdleMinutes } from './portal-idle-policy.mjs';
const keyPattern=/^[a-f0-9]{64}$/;
const invalid=()=>new PlatformError(400,'PORTAL_IDLE_INVALID','無法確認此頁面的登入工作階段。');

// Never infer role or tenant from a body field. The caller is a gateway which
// has already verified the LINE identity, selected merchant and route role.
// Missing markers remain compatible only with an untouched legacy policy.
export async function verifyPortalIdle({rpc,tenantId,role,identity,channel,configuredMinutes=null,input,bootstrap=false,activityEndpoint=false,backgroundOnly=false}){
 if(!PORTAL_IDLE_ROLES.includes(role)||!tenantId||!identity?.lineUserId||!channel)throw invalid();
 resolvePortalIdleMinutes({[role]:configuredMinutes},role);
 if(input===undefined){
  if(configuredMinutes!==null)throw new PlatformError(401,'PORTAL_IDLE_REQUIRED','此商家登入設定已更新，請重新開啟入口。');
  return;
 }
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||
   typeof input.key!=='string'||!keyPattern.test(input.key)||!['begin','check','touch','end'].includes(input.operation)||
   (input.operation==='begin'&&!bootstrap)||
   (!backgroundOnly&&['touch','end'].includes(input.operation)&&!activityEndpoint))throw invalid();
 const operation=backgroundOnly?'check':input.operation;
 const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.key));
 const keyHash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
 const scope={p_tenant_id:tenantId,p_role:role,p_actor:identity.lineUserId,p_channel:channel,p_key_hash:keyHash};
 const ok=await rpc('platform_portal_idle_session',{...scope,p_operation:operation});
 if(ok!==true){
   // Only an already provider/role-verified ordinary fresh-login request can
   // learn that its live marker belongs to a different actor. No old identity
   // is returned; normal checks, touches, and expired markers never qualify.
   if(operation==='begin'&&bootstrap&&['member','admin','technician'].includes(role)&&await rpc('platform_portal_idle_identity_changed',scope)===true)
     throw new PlatformError(409,'IDLE_IDENTITY_CHANGED','請以已驗證的新帳號建立登入工作階段。');
   throw new PlatformError(401,'PORTAL_IDLE_EXPIRED','登入工作階段已閒置逾時，請重新開啟入口。');
 }
}
