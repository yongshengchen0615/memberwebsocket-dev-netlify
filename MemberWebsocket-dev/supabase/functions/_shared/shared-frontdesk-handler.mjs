import { routedFrontdeskIdle } from './routed-frontdesk-idle.mjs';
import { checkFrontdeskBrowserIdle, frontdeskIdlePolicyVersion } from './frontdesk-browser-idle.mjs';
import { PlatformError } from './platform-policy.mjs';
import { verifyFrontdeskIdToken } from './platform-auth.mjs';
import { frontdeskDatabaseError } from './frontdesk-handler.mjs';
import { frontdeskTechnicianActions,frontdeskTechnicianWorkspaceInput } from './frontdesk-technician-workspace-input.mjs';
import { bookingEditInput } from './frontdesk-booking-edit-input.mjs';
import { readRequestBytes } from './request-ingress.mjs';
import { frontdeskAlertInput } from './frontdesk-alert-snapshot.mjs';
import { normalizePendingRedirectUrl } from './frontdesk-pending-redirect.mjs';
import { frontdeskAlertResponse } from './frontdesk-alert-stream.mjs';

const issuer = 'https://access.line.me';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const businessSlug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const date = value => {
  if (typeof value!=='string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const parsed=Date.parse(value+'T00:00:00Z');
  return Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,10)===value;
};
const reason = /^(?:[a-z][a-z0-9_-]{0,90})$/;
const invalid = () => new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的商家、預約與操作。');
const actionMap = new Map(Object.entries({
  'shared-frontdesk.public':'public','shared-frontdesk.idle':'idle','shared-frontdesk.bootstrap':'bootstrap','shared-frontdesk.apply':'apply',
  'shared-frontdesk.notifications.verify':'notifications.verify','shared-frontdesk.bookings':'bookings','shared-frontdesk.history':'history','shared-frontdesk.sync.status':'sync.status',
  'shared-frontdesk.booking.edit.list':'booking.edit.list','shared-frontdesk.booking.edit.options':'booking.edit.options',
  'shared-frontdesk.booking.edit.slots':'booking.edit.slots','shared-frontdesk.booking.edit.save':'booking.edit.save',
  'shared-frontdesk.booking.technicians':'booking.technicians','shared-frontdesk.booking.technician.list':'booking.technician.list',
  'shared-frontdesk.booking.update':'booking.update','shared-frontdesk.booking.reject-phone':'booking.reject_phone',
}));
const sharedErrors = new Map([
  ['SHARED_FRONTDESK_STORE_FORBIDDEN',[403,'這個商家沒有授權你執行此操作。']],
  ['SHARED_FRONTDESK_STAFF_NOT_APPROVED',[403,'共用櫃檯人員身分尚未核准或已停用。']],
  ['SHARED_FRONTDESK_AUTH_INVALID',[401,'共用櫃檯登入已失效，請重新登入。']],
  ['SHARED_FRONTDESK_UNAVAILABLE',[403,'共用櫃檯入口目前未開放。']],
  ['SHARED_FRONTDESK_WRITE_FORBIDDEN',[403,'這個商家沒有授權你執行此預約操作。']],
  ['SHARED_FRONTDESK_CONFLICT_PERMISSION',[403,'同時具備確認與拒絕權限的人員，才能登記衝突預約。']],
]);
function dbError(error) {
  for (const [code,[status,message]] of sharedErrors)
    if (String(error?.message??'').includes(code)) return new PlatformError(status,code,message);
  return frontdeskDatabaseError(error);
}
function fieldsFor(action,body) {
  if(frontdeskTechnicianActions.has(action))return frontdeskTechnicianWorkspaceInput(action,body);
  if (action.startsWith('booking.edit.')) return bookingEditInput(body,action.slice('booking.edit.'.length));
  if (['bookings','history'].includes(action)) {
    if (body.bookingId!==undefined && (typeof body.bookingId!=='string'||!uuid.test(body.bookingId))) throw invalid();
    if (body.date!==undefined && !date(body.date)) throw invalid();
    const page=body.cursor;
    if (page!==undefined && (action!=='bookings'||body.bookingId!==undefined||!page||
        typeof page.id!=='string'||!uuid.test(page.id)||typeof page.startAt!=='string'||
        !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T(?:[01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](?:\.[0-9]{1,6})?$/.test(page.startAt)||
        !date(page.startAt.slice(0,10)))) throw invalid();
    return {...(body.bookingId?{bookingId:body.bookingId}:{}),...(body.date?{date:body.date}:{}),
      ...(page?{cursor:{id:page.id,startAt:page.startAt}}:{})};
  }
  if (!['booking.update','booking.reject_phone'].includes(action)) return {};
  const {bookingId,requestId,expectedUpdatedAt,status,note,rejectionReason,vacationTechnicianIds}=body;
  if (typeof bookingId!=='string' || !uuid.test(bookingId) ||
      typeof requestId!=='string' || !uuid.test(requestId) ||
      typeof expectedUpdatedAt!=='string' || !Number.isFinite(Date.parse(expectedUpdatedAt)) ||
      !['confirmed','rejected'].includes(status) ||
      (note!==undefined&&(typeof note!=='string'||note.length>500)) ||
      (status==='rejected'?(typeof rejectionReason!=='string'||!reason.test(rejectionReason)):rejectionReason!==undefined))
    throw invalid();
  if (vacationTechnicianIds!==undefined && (status!=='rejected'||!Array.isArray(vacationTechnicianIds)||
      vacationTechnicianIds.length>10||!vacationTechnicianIds.every(id=>typeof id==='string'&&uuid.test(id))||
      new Set(vacationTechnicianIds).size!==vacationTechnicianIds.length)) throw invalid();
  const input={bookingId,requestId,expectedUpdatedAt,status,
    ...(note===undefined?{}:{note}),...(status==='rejected'?{rejectionReason}:{}),
    ...(vacationTechnicianIds===undefined?{}:{vacationTechnicianIds})};
  if (action==='booking.reject_phone') {
    const {phoneRequestId,startTime,totalDurationMinutes}=body;
    if (status!=='rejected' || typeof phoneRequestId!=='string' || !phoneRequestId.startsWith('PHONE-') || !uuid.test(phoneRequestId.slice(6)) ||
        typeof startTime!=='string' || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(startTime) ||
        !Number.isSafeInteger(totalDurationMinutes) || totalDurationMinutes<1 || totalDurationMinutes>1439) throw invalid();
    Object.assign(input,{phoneRequestId,startTime,totalDurationMinutes});
  }
  return input;
}
export function createSharedFrontdeskHandler({db,allowedOrigins,trackBackground,openNotificationCredentials,listenAlert,fetchImpl=fetch,
  verifyIdentity=(idToken,channel)=>verifyFrontdeskIdToken({idToken,fetchImpl},channel)}) {
  const rpc=async(name,args={})=>{
    const result=await db.rpc(name,args);
    if(result.error)throw dbError(result.error);
    return result.data;
  };
  const rate=async(subject,isWrite)=>{
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(subject))),n=>n.toString(16).padStart(2,'0')).join('');
    if(!await rpc('consume_api_rate_limit',{p_principal_hash:hash,p_is_write:isWrite,p_cost:1,p_read_limit:90,p_write_limit:15}))
      throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
  };
  return async request=>{
    const origin=request.headers.get('Origin');
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin',
      'Access-Control-Allow-Origin':allowedOrigins.has(origin)?origin:'',
      'Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS'};
    const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
    try {
      if (origin && !allowedOrigins.has(origin)) throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
      if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
      if (request.method!=='POST') throw new PlatformError(405,'METHOD_NOT_ALLOWED','不支援此請求方式。');
      let body;
      try {body=JSON.parse(new TextDecoder().decode(await readRequestBytes(request,18000)));}
      catch (error) {throw new PlatformError(error?.status||400,'INVALID_JSON','請求格式不正確。');}
      const action=actionMap.get(body?.action);
      if (!action) throw invalid();
      const needsStore=!['public','bootstrap','apply','idle'].includes(action);
      const idleStore=action==='idle'&&body.portalIdle!==undefined&&body.business!==undefined;
      if (needsStore||idleStore?(typeof body.business!=='string'||body.business.length<3||body.business.length>40||!businessSlug.test(body.business))
        :body.business!==undefined) throw invalid();
      const reviewBusiness=body.reviewBusiness;
      if(reviewBusiness!==undefined&&(action!=='bootstrap'||typeof reviewBusiness!=='string'||
        reviewBusiness.length<3||reviewBusiness.length>40||!businessSlug.test(reviewBusiness))) throw invalid();
      const alertInput=frontdeskAlertInput(action,body);
      const input=fieldsFor(action,body);
      await rate('shared-frontdesk:ingress:'+(request.headers.get('x-forwarded-for')||'none').slice(0,220),false);
      const portal=await rpc('platform_shared_frontdesk_public');
      if (action==='public') return json({ok:true,data:{enabled:portal?.enabled===true,
        ...(portal?.enabled===true&&typeof portal.liffId==='string'?{liffId:portal.liffId,idlePolicyVersion:portal.portalIdleRouting===true?2:frontdeskIdlePolicyVersion}:{})}});
      if (portal?.enabled!==true || typeof portal.loginChannelId!=='string')
        throw new PlatformError(403,'SHARED_FRONTDESK_UNAVAILABLE','共用櫃檯入口目前未開放。');
      const identity=await verifyIdentity(body.idToken,portal.loginChannelId);
      if(!/^U[0-9a-f]{32}$/.test(identity?.lineUserId||'')||!Number.isFinite(identity.issuedAtMs))
        throw new PlatformError(401,'SHARED_FRONTDESK_AUTH_INVALID','共用櫃檯登入已失效，請重新登入。');
      await rate('shared-frontdesk:actor:'+identity.lineUserId,action==='apply'||action==='notifications.verify'||['booking.update','booking.reject_phone','booking.edit.save'].includes(action));
      if(action==='idle'&&body.frontdeskIdle===undefined&&body.portalIdle===undefined)throw invalid();
      const recheckIdle=()=>portal.portalIdleRouting===true?routedFrontdeskIdle({rpc,identity,channel:portal.loginChannelId,action,target:body.business??null,scope:action==='notifications.verify'?'notify':action==='idle'||alertInput?.accessOnly?'any':body.business?'read':'any',input:body.portalIdle,legacy:body.frontdeskIdle,background:action==='sync.status'}):checkFrontdeskBrowserIdle({rpc,input:body.frontdeskIdle,action,identity,channel:portal.loginChannelId,bootstrap:action==='bootstrap'});
      const idleState=await recheckIdle();
      if (action==='idle') return json({ok:true,data:{active:true,...(idleState?{portalIdleState:idleState}:{})}});
      const identityArgs={p_actor:identity.lineUserId,p_channel_id:portal.loginChannelId,
        p_issued_at:new Date(identity.issuedAtMs).toISOString()};
      if (alertInput) {
        const scope={...identityArgs,p_surface:'shared',p_source:null,p_slug:body.business};
        const read=()=>alertInput.accessOnly?rpc('platform_frontdesk_access_snapshot',scope):
          rpc('platform_frontdesk_alert_snapshot',{...scope,p_booking_id:alertInput.bookingId});
        return await frontdeskAlertResponse({request,headers,json,mode:alertInput,listenAlert,read,recheckIdle,expiresAtMs:identity.expiresAtMs});
      }
      if (action==='bootstrap') {
        const args={...identityArgs,p_issuer:issuer};
        const raw=reviewBusiness===undefined?await rpc('platform_shared_frontdesk_bootstrap',args):
          await rpc('platform_shared_frontdesk_review_entry',{...args,p_slug:reviewBusiness});
        const {pendingRedirectUrl,...result}=raw??{};
        const redirect=reviewBusiness===undefined?null:normalizePendingRedirectUrl(pendingRedirectUrl,portal.liffId);
        return json({ok:true,data:{...result,...(redirect?{pendingRedirectUrl:redirect}:{}),
          ...(result.staff?.status==='approved'?{technicianWorkspace:true}:{}),...(idleState?{portalIdleState:idleState}:{})}});
      }
      if (action==='apply') {
        const name=Array.from(String(identity.displayName||'LINE 使用者').replace(/[\u0000-\u001f\u007f-\u009f]/g,'').trim()).slice(0,120).join('');
        const result=await rpc('platform_shared_frontdesk_apply',{...identityArgs,p_issuer:issuer,p_display_name:name||'LINE 使用者'});
        return json({ok:true,data:result});
      }
      if (action==='notifications.verify') {
        const args={...identityArgs,p_slug:body.business,p_issuer:issuer};
        const route=await rpc('platform_shared_frontdesk_notification_route',args);
        if (route?.enabled!==true || !route.envelope || !uuid.test(route.tenantId||'') ||
            route.recipientId!==identity.lineUserId || typeof route.key!=='string' ||
            typeof openNotificationCredentials!=='function')
          throw new PlatformError(409,'SHARED_FRONTDESK_NOTIFICATION_UNAVAILABLE','這個商家尚無可驗證的櫃檯通知官方帳號。');
        const sealed=await openNotificationCredentials(route.tenantId,route);
        if (typeof sealed?.channelAccessToken!=='string'||!sealed.channelAccessToken)
          throw new PlatformError(503,'SHARED_FRONTDESK_NOTIFICATION_UNAVAILABLE','目前無法確認櫃檯官方帳號。');
        let profile;
        try {
          const response=await fetchImpl('https://api.line.me/v2/bot/profile/'+route.recipientId,{
            headers:{Authorization:'Bearer '+sealed.channelAccessToken},redirect:'error',signal:AbortSignal.timeout(8000),
          });
          if (response.status===429 || response.status>=500) throw Error('LINE unavailable');
          if (response.ok) profile=await response.json();
        } catch {throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','LINE 暫時無法確認通知好友狀態。');}
        if (profile?.userId!==route.recipientId) {
          const oaId=/^@[A-Za-z0-9._-]{3,40}$/.test(route.oaId||'')?route.oaId:null;
          return json({ok:true,data:{verified:false,oaId,message:'請先加入此商家的通知官方帳號，並確認它與共用登入位於同一 LINE Provider。'}});
        }
        const proof=await rpc('platform_shared_frontdesk_notification_verify',{
          ...args,p_source_key:route.key,p_profile_user_id:profile.userId,
        });
        if(proof?.verified!==true&&proof?.notificationVerified!==true)
          throw new PlatformError(409,'SHARED_FRONTDESK_NOTIFICATION_UNAVAILABLE','通知設定已變更，請重新驗證。');
        return json({ok:true,data:{verified:true}});
      }
      // All reads and writes resolve the explicit store and enforce the live
      // SQL grant in the same transaction. A stale bootstrap cannot grant access.
      const result=await rpc('platform_shared_frontdesk_request',{...identityArgs,p_slug:body.business,p_action:action,p_body:input});
      const {dispatchTenantId,...projection}=result||{};
      if (action.startsWith('booking.')&&typeof dispatchTenantId==='string'&&uuid.test(dispatchTenantId)) {
        const task=Promise.resolve().then(()=>db.rpc('platform_dispatch_booking',{p_tenant_id:dispatchTenantId})).catch(()=>null);
        const register=typeof trackBackground==='function' ? trackBackground
          : typeof globalThis.EdgeRuntime?.waitUntil==='function' ? pending=>globalThis.EdgeRuntime.waitUntil(pending) : null;
        if(register){try{register(task);}catch{await task;}}
        else await task;
      }
      return json({ok:true,data:projection});
    } catch (error) {
      const safe=error instanceof PlatformError?error:new PlatformError(503,'SHARED_FRONTDESK_UNAVAILABLE','目前無法使用共用櫃檯，請稍後再試。');
      return json({ok:false,error:{code:safe.code,message:safe.message}},safe.status);
    }
  };
}
