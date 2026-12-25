import { PlatformError } from './platform-policy.mjs';
import {checkFrontdeskBrowserIdle} from './frontdesk-browser-idle.mjs';
const invalid=()=>new PlatformError(400,'PORTAL_IDLE_INVALID','無法確認櫃檯登入工作階段。');
export async function routedFrontdeskIdle({rpc,source=null,identity,channel,action,target=null,scope='any',input,legacy,background=false}){
 const base={p_source:source,p_actor:identity.lineUserId,p_channel:channel,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_target_slug:target,p_scope:scope};
 if(input===undefined){
  // A prior cached client is compatible only with an untouched target policy.
  const policy=await rpc('platform_routed_frontdesk_idle',{...base,p_key_hash:null,p_operation:'policy'});
  if(policy?.configured!==false)throw new PlatformError(401,'PORTAL_IDLE_REQUIRED','此商家登入設定已更新，請重新開啟入口。');
  await checkFrontdeskBrowserIdle({rpc,input:legacy,action,identity,channel,bootstrap:action==='bootstrap'});return null;
 }
 if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).length!==2||!(/^[a-f0-9]{64}$/.test(input.key||''))||
  !['begin','check','touch','select'].includes(input.operation)||input.operation==='begin'&&action!=='bootstrap'||
  !background&&['touch','select'].includes(input.operation)&&action!=='idle')throw invalid();
 const operation=background?'check':input.operation;
 const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.key));
 const result=await rpc('platform_routed_frontdesk_idle',{...base,p_key_hash:Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join(''),p_operation:operation});
 if(result?.active!==true)throw new PlatformError(401,result?.revoked?'PORTAL_IDLE_REVOKED':'PORTAL_IDLE_EXPIRED',result?.revoked?'櫃檯資格已變更，請重新開啟入口。':'櫃檯登入工作階段已閒置逾時，請重新開啟入口。');
 if(!Number.isSafeInteger(result.minutes)||result.minutes<1||!Number.isFinite(result.remainingMs)||result.remainingMs<0)throw invalid();
 return {minutes:result.minutes,remainingMs:result.remainingMs};
}
