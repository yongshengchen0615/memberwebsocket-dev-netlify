import { PlatformError } from './platform-policy.mjs';
import { openCredentials, payloadHash, sealCredentials } from './platform-crypto.mjs';
import { verifyNotificationToken } from './notification-routes.mjs';

export const FRONTDESK_DEFAULT_SCOPE='platform:booking:notify:frontdesk:default';
const channel=/^[0-9]{5,30}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function rootFrontdeskDefault({body,actor,db,encryptionKey,fetchImpl,databaseError}){
 const get=await db.rpc('platform_root_default_frontdesk_get',{p_actor:actor});
 if(get.error)throw databaseError(get.error); // Never call provider before verified root.
 if(body.action==='platform.root.default-frontdesk.get')return get.data;
 const {requestId,expectedVersion,enabled,messagingChannelId}=body;
 const token=body.channelAccessToken??'';
 if(typeof enabled!=='boolean'||!uuid.test(requestId||'')||!Number.isSafeInteger(expectedVersion)||expectedVersion<1
    ||(enabled&&!channel.test(messagingChannelId||''))||typeof token!=='string'||token.length>4000||/\s/.test(token)
    ||(token&&(token.length<20||!enabled)))
  throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入正確的櫃檯通知 Channel 與 Token。');
 const hash=await payloadHash({enabled,expectedVersion,messagingChannelId:enabled?messagingChannelId:null,token});
 const args={p_actor:actor,p_expected_version:expectedVersion,p_request_id:requestId,p_payload_hash:hash,
    p_enabled:enabled,p_channel_id:enabled?messagingChannelId:null,p_oa_id:null,p_bot_user_id:null,p_envelope:null};
 // A replay from an uncertain connection needs no second LINE validation.
 if(get.data?.version!==expectedVersion){
  const replay=await db.rpc('platform_root_default_frontdesk_save',args);
  if(replay.error)throw databaseError(replay.error);
  return replay.data;
 }
 if(enabled&&token){
  await verifyNotificationToken(token,messagingChannelId,(url,init)=>fetchImpl(url,{...init,redirect:'error'}));
  let bot;
  try{
   const r=await fetchImpl('https://api.line.me/v2/bot/info',{headers:{Authorization:'Bearer '+token},
    redirect:'error',signal:AbortSignal.timeout(8000)});
   if(!r.ok)throw Error('provider');bot=await r.json();
  }catch{throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','目前無法確認預設櫃檯官方帳號。');}
  if(!/^@[A-Za-z0-9._-]{3,40}$/.test(bot?.basicId||'')||!/^U[0-9a-f]{32}$/.test(bot?.userId||''))
   throw new PlatformError(400,'PLATFORM_INVALID_INPUT','官方帳號資料不完整。');
  Object.assign(args,{p_oa_id:bot.basicId,p_bot_user_id:bot.userId,
   p_envelope:await sealCredentials(FRONTDESK_DEFAULT_SCOPE,{channelAccessToken:token},await encryptionKey())});
 }
 const result=await db.rpc('platform_root_default_frontdesk_save',args);
 if(result.error)throw databaseError(result.error);
 return result.data;
}

export function frontdeskRouteCredentials(tenantId,route,key){
 if(route.mode==='borrowed'&&!uuid.test(route.credentialTenantId||''))
  throw new PlatformError(503,'FRONTDESK_SHARE_UNAVAILABLE','目前無法確認共用來源。');
 const credentialTenant=route.mode==='borrowed'?route.credentialTenantId:tenantId;
 return openCredentials(route.mode==='default'?FRONTDESK_DEFAULT_SCOPE:credentialTenant+':booking:notify:frontdesk',route.envelope,key);
}
