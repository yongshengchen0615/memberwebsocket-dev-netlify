import { PlatformError } from './platform-policy.mjs';
import { sealCredentials } from './platform-crypto.mjs';
import { verifyNotificationToken } from './notification-routes.mjs';
import { frontdeskDatabaseError } from './frontdesk-handler.mjs';
import { normalizeRejectionSettings } from './frontdesk-rejection-settings.mjs';
import { normalizePendingRedirectUrl } from './frontdesk-pending-redirect.mjs';
const digest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)))),b=>b.toString(16).padStart(2,'0')).join('');
const staffViewKeys=['allowConfirmedBookings','allowModificationReview','allowBookingEdit'];
function staffViewUpdate(input){
 const fields={};
 for(const key of staffViewKeys){
  if(!Object.hasOwn(input,key))continue;
  if(typeof input[key]!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的預約分頁與修改權限。');
  fields[key]=input[key];
 }
 return fields;
}
export async function frontdeskAdmin({db,body,actor,issuedAt,tenant,encryptionKey,fetchImpl,allowClosedPreferences=false,allowClosedLine=false}){
 const action={'platform.frontdesk.get':'get','platform.frontdesk.notification-source.get':'notification-source.get','platform.frontdesk.notification-share.save':'notification-share.save','platform.frontdesk.history.list':'history.list','platform.frontdesk.settings.save':'settings.save','platform.frontdesk.preferences.save':'preferences.save','platform.frontdesk.rejection-settings.save':'rejection-settings.save','platform.frontdesk.staff.save':'staff.save','platform.frontdesk.staff.batch':'staff.batch','platform.frontdesk.staff.delete':'staff.delete'}[body.action];
 if(!tenant?.id)throw new PlatformError(403,'BUSINESS_FORBIDDEN','請先選擇自己的商家。');
 if((tenant.features?.frontdesk!==true || tenant.features?.booking!==true)&&
    !(allowClosedPreferences===true&&['preferences.save','rejection-settings.save'].includes(action))&&
    !(allowClosedLine===true&&action==='settings.save'))
  throw new PlatformError(403,'FEATURE_DISABLED','此商家尚未開通櫃檯設定或預約功能。');
 if(action==='history.list'){
  if(!['confirmed','rejected'].includes(body.status))
   throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的櫃檯預約紀錄分類。');
  const result=await db.rpc('platform_frontdesk_history',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_status:body.status
  });
  if(result.error)throw frontdeskDatabaseError(result.error);
  return result.data;
 }
 if(action==='notification-source.get'){
  const result=await db.rpc('platform_frontdesk_notification_details',{p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt});
  if(result.error)throw frontdeskDatabaseError(result.error);return result.data;
 }
 if(action==='notification-share.save'){
  const {recipientSlug,active,requestId}=body;
  if(typeof recipientSlug!=='string'||recipientSlug.length>40||!(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).test(recipientSlug)||
    typeof active!=='boolean'||!(/^[0-9a-f-]{36}$/i).test(requestId||''))
   throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入已知的對方商家代碼。');
  const result=await db.rpc('platform_frontdesk_share_save',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_recipient_slug:recipientSlug,
   p_active:active,p_request_id:requestId,p_payload_hash:await digest({recipientSlug,active}),
  });
  if(result.error)throw frontdeskDatabaseError(result.error);
  return result.data;
 }
 if(action==='settings.save'&&['default','borrowed'].includes(body.settings?.notificationSource)){
  const {loginChannelId,liffId,enabled,notificationSource:source,sourceTenantId=null}=body.settings;
  if(!/^[0-9a-f-]{36}$/i.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||
     typeof enabled!=='boolean'||!/^\d{5,30}$/.test(loginChannelId||'')||
     !/^\d{5,30}-[A-Za-z0-9_-]+$/.test(liffId||'')||!liffId.startsWith(loginChannelId+'-')||body.channelAccessToken||(source==='borrowed'&&sourceTenantId!==null&&!/^[0-9a-f-]{36}$/i.test(sourceTenantId)))
   throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認櫃檯自己的 Login Channel / LIFF，共用通知不需輸入 Token。');
  const hash=await digest({source,...(source==='borrowed'?{sourceTenantId}:{}),loginChannelId,liffId,enabled,expectedVersion:body.expectedVersion});
  const result=await db.rpc(source==='borrowed'?'platform_frontdesk_borrowed_opt_in':'platform_frontdesk_default_opt_in',{
   p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_expected_version:body.expectedVersion,
   p_request_id:body.requestId,p_payload_hash:hash,p_login_channel:loginChannelId,p_liff_id:liffId,p_enabled:enabled,
   ...(source==='borrowed'?{p_source_tenant_id:sourceTenantId}:{})
  });
  if(result.error)throw frontdeskDatabaseError(result.error);return result.data;
 }
 let input={};
 if(action!=='get'){
  if(!/^[0-9a-f-]{36}$/i.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','操作識別碼或版本不正確。');
  input={requestId:body.requestId,expectedVersion:body.expectedVersion};
  if(action==='settings.save'){
   const raw=body.settings||{};
   if(raw.sharedNotificationOnly!==undefined && typeof raw.sharedNotificationOnly!=='boolean')
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','共用櫃檯通知設定必須是明確的布林值。');
   const line={loginChannelId:raw.loginChannelId,liffId:raw.liffId,messagingChannelId:raw.messagingChannelId,
    enabled:raw.enabled,sharedNotificationOnly:raw.sharedNotificationOnly===true},token=body.channelAccessToken;
   if(!/^\d{5,30}$/.test(line.loginChannelId||'')||!/^\d{5,30}-[A-Za-z0-9_-]+$/.test(line.liffId||'')||!line.liffId.startsWith(line.loginChannelId+'-')||typeof line.enabled!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請填寫正確的櫃檯 Login Channel 與 LIFF ID。');
   const emptyToken=typeof token==='string'&&token.length===0;
   const disabling=line.enabled===false&&emptyToken;
   // An unchanged, verified notification Channel may reuse its stored encrypted
   // token. The tenant-owned SQL procedure must validate that binding again.
   const reusing=line.enabled===true&&emptyToken;
   if(!/^\d{5,30}$/.test(line.messagingChannelId||'')||(!disabling&&!reusing&&(typeof token!=='string'||token.length<20||token.length>4000||/\s/.test(token))))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請填寫完整的櫃檯 Messaging Channel 與 access token。');
   input.payloadHash=await digest({action,line,token,expectedVersion:body.expectedVersion});
   const replay=await db.rpc('platform_frontdesk_replay',{p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_request_id:body.requestId,p_hash:input.payloadHash,p_action:action});
   if(replay.error)throw frontdeskDatabaseError(replay.error);if(replay.data)return replay.data;
   if(disabling||reusing){
    // SQL rejects missing tokens on first setup, Channel changes or re-enable.
    // Never decrypt or return stored credentials to the browser.
    Object.assign(input,line,{envelope:null});
    const result=await db.rpc('platform_frontdesk_admin',{p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action:action,p_body:input});
    if(result.error)throw frontdeskDatabaseError(result.error);return result.data;
   }
   await verifyNotificationToken(token,line.messagingChannelId,fetchImpl);
   let bot;try{const r=await fetchImpl('https://api.line.me/v2/bot/info',{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)});if(!r.ok)throw Error('bot');bot=await r.json();}catch{throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','無法確認櫃檯官方帳號。');}
   if(!/^@[A-Za-z0-9._-]{3,40}$/.test(bot.basicId||''))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','官方帳號資料不完整。');
   const envelope=await sealCredentials(tenant.id+':booking:notify:frontdesk',{channelAccessToken:token},await encryptionKey());
   Object.assign(input,line,{oaId:bot.basicId,envelope});
  }else if(action==='preferences.save'){
   const p=body.preferences||{};
   const title=p.pageTitle;
   if(typeof title!=='string'||title.length>60||/[\u0000-\u001f\u007f]/.test(title))
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','櫃檯頁面抬頭不正確。');
   input.preferences={pageTitle:title.trim()};
   if(Object.hasOwn(p,'pendingRedirectUrl')){
    const redirect=normalizePendingRedirectUrl(p.pendingRedirectUrl,tenant.frontdesk?.liffId??tenant.moduleLine?.booking?.frontdesk?.liffId);
    if(redirect===null)throw new PlatformError(400,'PLATFORM_INVALID_INPUT','未核准導向網址請填寫有效的 HTTPS 網址，不能指回櫃檯加入入口。');
    input.preferences.pendingRedirectUrl=redirect;
   }
   // Title-only requests remain compatible and never clear a saved cadence.
   if(Object.hasOwn(p,'conflictCadence')){
    const cadence=p.conflictCadence;
    const integerIn=(value,min,max)=>Number.isInteger(value)&&value>=min&&value<=max;
    if(!cadence||typeof cadence!=='object'||Array.isArray(cadence)
      ||!integerIn(cadence.startStep,1,120)||!integerIn(cadence.durationMin,1,1439)
      ||!integerIn(cadence.durationMax,cadence.durationMin,1439)||!integerIn(cadence.durationStep,1,1439))
     throw new PlatformError(400,'PLATFORM_INVALID_INPUT','衝突預約的時間刻度或服務時長設定不正確。');
    const {startStep,durationMin,durationMax,durationStep}=cadence;
    input.preferences.conflictCadence={startStep,durationMin,durationMax,durationStep};
   }
   input.payloadHash=await digest({action,preferences:input.preferences,expectedVersion:input.expectedVersion});
  }else if(action==='rejection-settings.save'){
   try{input.rejectionSettings=normalizeRejectionSettings(body.rejectionSettings);}
   catch{throw new PlatformError(400,'PLATFORM_INVALID_INPUT','拒絕原因設定格式不正確，請檢查名稱、說明及啟用狀態。');}
   // DB must independently validate tenant authorization, retained IDs and
   // optimistic version in one transaction. Never accept a client-supplied old policy.
   input.payloadHash=await digest({action,rejectionSettings:input.rejectionSettings,expectedVersion:input.expectedVersion});
  }else if(action==='staff.batch'){
   const updates=body.updates;
   if(!Array.isArray(updates)||updates.length<1||updates.length>100)
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇 1 至 100 位要更新的人員。');
   const ids=new Set();
   for(const item of updates){
    if(!item||typeof item!=='object'||Array.isArray(item)||
     !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(item.staffId||'')||
     ids.has(item.staffId.toLowerCase())||!Number.isSafeInteger(item.expectedVersion)||item.expectedVersion<0||item.expectedVersion>2147483647||
     !['approved','rejected','suspended'].includes(item.status)||
     !['notify_only','review'].includes(item.permissionMode)||typeof item.allowNotificationToggle!=='boolean')
     throw new PlatformError(400,'PLATFORM_INVALID_INPUT','人員權限資料不正確，請重新確認所有申請。');
    ids.add(item.staffId.toLowerCase());
   }
   input.updates=updates.map(item=>{
    const {staffId,expectedVersion,status,permissionMode,allowNotificationToggle}=item;
    return {staffId:staffId.toLowerCase(),expectedVersion,status,permissionMode,allowNotificationToggle,...staffViewUpdate(item)};
   }).sort((a,b)=>a.staffId.localeCompare(b.staffId));
   input.payloadHash=await digest({action,expectedVersion:input.expectedVersion,updates:input.updates});
  }else if(action==='staff.delete'){
   if(!/^[0-9a-f-]{36}$/i.test(body.staffId||'')||body.status!==undefined||body.permissionMode!==undefined||body.allowNotificationToggle!==undefined||staffViewKeys.some(key=>Object.hasOwn(body,key)))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','移除人員資料不正確。');
   input.staffId=body.staffId;
   input.payloadHash=await digest({action,staffId:input.staffId,expectedVersion:input.expectedVersion});
  }else{
   if(body.allowNotificationToggle!==undefined&&typeof body.allowNotificationToggle!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的櫃檯通知設定權限。');
   Object.assign(input,{staffId:body.staffId,status:body.status,permissionMode:body.permissionMode,...(body.allowNotificationToggle!==undefined?{allowNotificationToggle:body.allowNotificationToggle}:{}),...staffViewUpdate(body)});input.payloadHash=await digest(input);
  }
 }
 const r=await db.rpc('platform_frontdesk_admin',{p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action:action,p_body:input});
 if(r.error)throw frontdeskDatabaseError(r.error);return r.data;
}
