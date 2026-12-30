import { routedFrontdeskIdle } from './routed-frontdesk-idle.mjs';
import { verifyPortalIdle } from './portal-idle-session.mjs';
import { checkFrontdeskBrowserIdle, frontdeskIdlePolicyVersion } from './frontdesk-browser-idle.mjs';
import { PlatformError } from './platform-policy.mjs';
import { verifyFrontdeskIdToken } from './platform-auth.mjs';
import { frontdeskRouteCredentials } from './frontdesk-default.mjs';
import { openCredentials } from './platform-crypto.mjs';
import { frontdeskTechnicianActions,frontdeskTechnicianWorkspaceInput } from './frontdesk-technician-workspace-input.mjs';
import { bookingEditInput } from './frontdesk-booking-edit-input.mjs';
import { readRequestBytes } from './request-ingress.mjs';
import { frontdeskAlertInput } from './frontdesk-alert-snapshot.mjs';
import { frontdeskAlertResponse } from './frontdesk-alert-stream.mjs';
import { normalizePendingRedirectUrl } from './frontdesk-pending-redirect.mjs';
const actions=new Map([['frontdesk.public','public'],['frontdesk.idle','idle'],['frontdesk.booking.technicians','booking.technicians'],['frontdesk.booking.technician.list','booking.technician.list'],['frontdesk.source.stores','source.stores'],['frontdesk.apply','apply'],['frontdesk.bootstrap','bootstrap'],['frontdesk.bookings','bookings'],['frontdesk.history','history'],['frontdesk.sync.status','sync.status'],['frontdesk.booking.update','booking.update'],['frontdesk.booking.edit.list','list'],['frontdesk.booking.edit.options','options'],['frontdesk.booking.edit.slots','slots'],['frontdesk.booking.edit.save','save'],['frontdesk.booking.reject-phone','booking.reject_phone'],['frontdesk.phone.catalog','phone.catalog'],['frontdesk.phone.slots','phone.slots'],['frontdesk.phone.create','phone.create'],['frontdesk.notifications.set','notifications.set']]);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const delegatedActions=new Set(['frontdesk.booking.technicians','frontdesk.booking.technician.list','frontdesk.bookings','frontdesk.history','frontdesk.sync.status','frontdesk.booking.update',
 'frontdesk.booking.reject-phone','frontdesk.booking.edit.list','frontdesk.booking.edit.options','frontdesk.booking.edit.slots','frontdesk.booking.edit.save']);
const editActions=new Set(['frontdesk.booking.edit.list','frontdesk.booking.edit.options','frontdesk.booking.edit.slots','frontdesk.booking.edit.save']);
const rejectionId=/^(?:technician_leave|unrecorded_phone_booking|custom_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/;
export function frontdeskDatabaseError(error){
 const text=String(error?.message||'');
 const editErrors={
  FRONTDESK_CODE_LIMIT:[400,'超過商家每次可確認的筆數，請減少識別碼後重新搜尋。'],
  SHARED_FRONTDESK_STORE_FORBIDDEN:[403,'此商家未開放給目前的共用櫃檯。'],
  FRONTDESK_EDIT_UNAVAILABLE:[409,'這筆預約目前無法在櫃檯修改，請交由管理端處理。'],
  FRONTDESK_COMPANION_OWNER_REQUIRED:[409,'這是好友同行預約，第一位為預約會員本人，不可移除。若本人無法到場，請取消原預約，由同行者自行預約。'],
  FRONTDESK_EDIT_PARTY_LIMIT:[409,'預約人數超過此商家的每筆上限。請重新開啟修改畫面並減少預約人數。'],
  FRONTDESK_EDIT_DUPLICATE_SERVICE_TYPE:[400,'同一位預約人每種服務類型只能選一項，請移除重複類型的項目。'],
  FRONTDESK_EDIT_ADDON_REQUIRES_SERVICE:[400,'加購項目不能單獨預約，請同時選一項一般服務。'],
  FRONTDESK_EDIT_BENEFIT:[409,'這筆預約已使用優惠，服務項目請由管理員核對後調整。'],
  INVALID_BOOKING_PARTICIPANTS:[400,'請確認每位預約人都已選擇有效的服務項目。'],
  BOOKING_TECHNICIAN_UNAVAILABLE:[409,'技師的服務資格、上班時段或預約已變更，請重新選擇。'],
  INVALID_BOOKING_DURATION:[409,'修改後的時長不符合可安排的營業時段。'],
 };
 for(const [code,[status,message]]of Object.entries(editErrors))if(text.includes(code))return new PlatformError(status,code,message);
 if(text.includes('MERCHANT_SHARED_FRONTDESK_SELF'))return new PlatformError(409,'MERCHANT_SHARED_FRONTDESK_SELF','此商家已被指定為共用來源，不能選用共用通知。');
 const messages={BUSINESS_FORBIDDEN:[403,'此帳號未取得此商家的櫃檯設定權限。'],PLATFORM_QUALIFICATION_REQUIRED:[403,'此帳號的管理員資格尚未核准。'],PLATFORM_QUALIFICATION_SUSPENDED:[403,'此帳號的管理員資格已停用。'],PLATFORM_APPLICATION_NOT_APPROVED:[403,'此商家的管理資格尚未核准。'],TENANT_REAUTH_REQUIRED:[401,'使用資格曾被停用，請重新使用 LINE 登入。'],TENANT_EXPIRED:[403,'此商家的使用期限已到。'],PLATFORM_TENANT_NOT_FOUND:[403,'此帳號未取得此商家的櫃檯設定權限。'],BOOKING_TOO_FAR:[409,'此日期超過會員線上可預約範圍；如屬現場登記仍失敗，請聯繫管理員。'],BOOKING_TOO_EARLY:[409,'此日期早於允許的預約範圍。'],BOOKING_TIME_PASSED:[409,'預約開始時間已過，請由管理端核對後處理。'],FRONTDESK_NOT_OVERLAPPING:[409,'現場預約開始時間必須位於原預約區間內（含結束時間）。'],FRONTDESK_CONFLICT_POLICY:[400,'衝突預約時間或總時長不符合櫃檯設定，請重新整理後再選擇。'],FRONTDESK_OA_STALE:[409,'櫃檯官方帳號設定已變更，請重新整理後再次申請。'],FRONTDESK_UNAVAILABLE:[403,'此商家的櫃檯服務尚未開放或已停用。'],FRONTDESK_AUTH_INVALID:[401,'櫃檯登入已失效，請重新登入。'],FRONTDESK_REVIEW_REQUIRED:[403,'你目前沒有確認或拒絕預約的權限。'],FRONTDESK_BOOKING_VIEW_FORBIDDEN:[403,'管理員已關閉這項預約操作權限。'],FRONTDESK_OA_STALE:[409,'櫃檯官方帳號設定已變更，請重新申請。'],FRONTDESK_SHARE_UNAVAILABLE:[409,'無法選用此商家的共用通知，請確認來源仍開放且已授權。'],FRONTDESK_DEFAULT_NOT_CONFIGURED:[409,'總管理員尚未開啟預設櫃檯通知。'],FRONTDESK_OA_REQUIRED:[409,'請先加入此商家的櫃檯官方帳號好友。'],FRONTDESK_NOT_FOUND:[404,'找不到此商家的資料。'],FRONTDESK_REQUEST_CONFLICT:[409,'此操作識別碼已用於不同內容。'],FRONTDESK_CHANNEL_CONFLICT:[409,'此 LINE 通道已屬於其他商家。'],BOOKING_CONFLICT:[409,'預約已變更，請重新整理後確認。'],BOOKING_REJECTION_REASON_REQUIRED:[400,'請先選擇拒絕預約原因。'],REJECTION_ROUTE_MISMATCH:[400,'此拒絕原因需要使用正確的衝突時間流程。'],REJECTION_REASON_DISABLED:[409,'拒絕原因設定已更新，請重新整理後再試。'],VACATION_TECHNICIANS_REQUIRED:[400,'請至少選擇一位休假技師。'],VACATION_TECHNICIANS_INVALID:[400,'休假技師名單已變更，請重新整理並重新選擇。'],VACATION_TECHNICIANS_NOT_ENABLED:[409,'此拒絕原因尚未開啟休假技師設定。'],PHONE_BOOKING_CONFLICT:[409,'這段時間已被其他客人預約，請重新選擇。'],BOOKING_SLOT_TAKEN:[409,'這段時間已被其他客人預約，請重新選擇。'],INVALID_BOOKING_SLOT:[400,'電話預約時間不正確或不符合營業時段。'],INVALID_BOOKING_ITEMS:[400,'請選擇有效的預約項目。'],INVALID_BOOKING_CONTACT:[400,'請輸入正確的客人聯絡資料。'],REQUEST_ID_CONFLICT:[409,'本次操作的資料已變更，請重新開始登記。'],FRONTDESK_PHONE_REVIEW_REQUIRED:[403,'未取得電話預約登記權限。'],FRONTDESK_NOTIFICATION_CONTROL_DENIED:[403,'管理員尚未授權你自行管理 LINE 預約通知。'],BOOKING_CANCELLATION_PENDING:[409,'此預約有待審核的取消申請，請交由商家管理員處理。'],PLATFORM_CONFLICT:[409,'資料已變更，請重新整理。'],PLATFORM_INVALID_INPUT:[400,'資料格式不正確。'],PLATFORM_IMMUTABLE_IDENTITY:[409,'已有櫃檯身分的登入入口不可任意更換。']};
 for(const [code,[status,message]]of Object.entries(messages))if(text.includes(code))return new PlatformError(status,code,message);
 return new PlatformError(503,'FRONTDESK_DATABASE_UNAVAILABLE','目前無法確認櫃檯服務，請稍後重試。');
}
// The ID token authenticates the user, but its name is a snapshot from
// issuance. For existing staff only accept a current, same-subject OA profile.
function lineDisplayName(value){
 if(typeof value!=='string')return '';
 const name=value.trim();
 return name&&!['LINE 使用者','LINE 管理員'].includes(name)&&!/[\u0000-\u001f\u007f-\u009f]/.test(name)
  ?Array.from(name).slice(0,120).join(''):'';
}
export function createFrontdeskHandler({db,allowedOrigins,deskEnabled=false,verifyIdentity=(idToken,channel)=>verifyFrontdeskIdToken({idToken},channel),encryptionKey,fetchImpl=fetch,trackBackground=undefined,listenAlert}){
 return async request=>{
  const origin=request.headers.get('Origin'),headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin','Access-Control-Allow-Origin':allowedOrigins.has(origin)?origin:'','Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS'};
  const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers});
  const rpc=async(name,args)=>{const r=await db.rpc(name,args);if(r.error)throw frontdeskDatabaseError(r.error);return r.data;};
  try{
   if(origin&&!allowedOrigins.has(origin))throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
   if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
   if(request.method!=='POST')throw new PlatformError(405,'METHOD_NOT_ALLOWED','不支援此請求方式。');
   let body;try{body=JSON.parse(new TextDecoder().decode(await readRequestBytes(request,16000)));}catch(error){throw new PlatformError(error.status||400,'INVALID_JSON','請求格式不正確。');}
   if(!body||Array.isArray(body)||!actions.has(body.action)||typeof body.business!=='string'||! /^[a-z][a-z0-9-]{2,39}$/.test(body.business))throw new PlatformError(400,'INVALID_ACTION','櫃檯入口或操作不正確。');
   if(['frontdesk.bookings','frontdesk.history'].includes(body.action)&&body.bookingId!==undefined&&!uuid.test(body.bookingId))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預約識別碼不正確。');
   const codeRequest=body.bookingCodes!==undefined||body.deskScan!==undefined;
   if(codeRequest){
    const codes=body.bookingCodes,read=body.action==='frontdesk.bookings';
    if(!deskEnabled||!Array.isArray(codes)||!codes.length||codes.some(c=>typeof c!=='string'||!/^[a-f0-9]{10}$/.test(c))||
      new Set(codes).size!==codes.length||
      (read?(body.cursor!==undefined||body.bookingId!==undefined||body.deskScan!==undefined):
       (body.action!=='frontdesk.booking.update'||codes.length!==1||body.status!=='confirmed'||body.note!==undefined||
        (body.deskScan!==undefined&&(typeof body.deskScan!=='string'||!uuid.test(body.deskScan))))))
     throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入不重複的完整十碼預約識別碼。');
   }
   const targetBusiness=body.targetBusiness;
   if(targetBusiness!==undefined&&((!delegatedActions.has(body.action)&&!(body.action==='frontdesk.idle'&&body.portalIdle!==undefined))||typeof targetBusiness!=='string'||
       targetBusiness.length<3||targetBusiness.length>40||targetBusiness===body.business||
       !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(targetBusiness)))
    throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇已採用共用櫃檯的商家。');
   const alertInput=frontdeskAlertInput(actions.get(body.action),body);
   if(alertInput?.accessOnly&&targetBusiness!==undefined)throw new PlatformError(400,'PLATFORM_INVALID_INPUT','無法確認櫃檯身分範圍。');
   const workspaceInput=frontdeskTechnicianActions.has(actions.get(body.action))?frontdeskTechnicianWorkspaceInput(actions.get(body.action),body):null;
   const editInput=editActions.has(body.action)?bookingEditInput(body,actions.get(body.action)):null;
   const cursor=editInput||workspaceInput?undefined:body.cursor;
   if(cursor!==undefined&&(body.action!=='frontdesk.bookings'||body.bookingId!==undefined||
      !cursor||Array.isArray(cursor)||typeof cursor!=='object'||typeof cursor.id!=='string'||!uuid.test(cursor.id)||
      typeof cursor.startAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(cursor.startAt)||
      !Number.isFinite(Date.parse(cursor.startAt+'Z'))))
     throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預約分頁資料不正確。');
   if(body.action==='frontdesk.booking.update'&&(!uuid.test(body.bookingId||'')||!uuid.test(body.requestId||'')||!['confirmed','rejected'].includes(body.status)||typeof body.expectedUpdatedAt!=='string'||!Number.isFinite(Date.parse(body.expectedUpdatedAt))||(body.note!==undefined&&typeof body.note!=='string')))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預約操作資料不正確。');
   if(body.action==='frontdesk.booking.update'&&(body.status==='rejected'?!rejectionId.test(body.rejectionReason||''):body.rejectionReason!==undefined))throw new PlatformError(400,'BOOKING_REJECTION_REASON_REQUIRED','請先選擇有效的拒絕預約原因。');
   // The tenant-specific reason policy is verified at the SQL transaction boundary.
   // A legacy reason may have its conflict flag changed, so static route checks
   // here would incorrectly reject a valid configuration.
   if(['frontdesk.phone.slots','frontdesk.phone.create'].includes(body.action)){
    const items=body.items;
    if(!Array.isArray(items)||items.length<1||items.length>20||
       items.some(item=>!item||!uuid.test(item.serviceId||'')||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>2)||
       new Set(items.map(item=>item.serviceId)).size!==items.length||
       typeof body.bookingDate!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(body.bookingDate)||!Number.isFinite(Date.parse(body.bookingDate+'T00:00:00Z')))
      throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入有效的預約日期與項目。');
   }
   if(body.action==='frontdesk.phone.create'&&(
       typeof body.requestId!=='string'||!/^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.requestId)||
       typeof body.startTime!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.startTime)||
       typeof body.contactSurname!=='string'||!body.contactSurname.trim()||body.contactSurname.length>40||
       !['mr','ms'].includes(body.contactSalutation)||
       (body.contactPhone!==undefined&&(typeof body.contactPhone!=='string'||body.contactPhone.length>35))||
       (body.adminNote!==undefined&&(typeof body.adminNote!=='string'||body.adminNote.length>500))))
      throw new PlatformError(400,'PLATFORM_INVALID_INPUT','電話預約資料格式不正確。');
   if(body.action==='frontdesk.booking.reject-phone'){
    if(!uuid.test(body.bookingId||'')||!uuid.test(body.requestId||'')||
       typeof body.expectedUpdatedAt!=='string'||!Number.isFinite(Date.parse(body.expectedUpdatedAt))||
       body.status!=='rejected'||!rejectionId.test(body.rejectionReason||'')||
       typeof body.phoneRequestId!=='string'||!/^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.phoneRequestId)||
       typeof body.startTime!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(body.startTime)||
       !Number.isInteger(body.totalDurationMinutes)||body.totalDurationMinutes<1||body.totalDurationMinutes>1439||
       body.items!==undefined||body.bookingDate!==undefined||body.contactSurname!==undefined||body.contactPhone!==undefined)
      throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請設定有效的總服務時長與預約時間，日期由原預約帶入。');
   }
   if(body.vacationTechnicianIds!==undefined){
    if(!['frontdesk.booking.update','frontdesk.booking.reject-phone'].includes(body.action)||
       body.status!=='rejected'||!Array.isArray(body.vacationTechnicianIds)||
       body.vacationTechnicianIds.length>10||
       body.vacationTechnicianIds.some(id=>typeof id!=='string'||!uuid.test(id))||
       new Set(body.vacationTechnicianIds).size!==body.vacationTechnicianIds.length)
      throw new PlatformError(400,'VACATION_TECHNICIANS_INVALID','請選擇有效且不重複的休假技師。');
   }
   if(body.action==='frontdesk.notifications.set'&&typeof body.enabled!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的預約通知狀態。');
   const publicAction=body.action==='frontdesk.public';
   // Before any tenant lookup or provider call, bound anonymous ingress too.
   const principal=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('frontdesk:'+body.business+':'+(request.headers.get('x-forwarded-for')||'')));
   const hash=Array.from(new Uint8Array(principal),b=>b.toString(16).padStart(2,'0')).join('');
   if(!await rpc('consume_api_rate_limit',{p_principal_hash:hash,p_is_write:false,p_cost:1,p_read_limit:120,p_write_limit:15}))throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
   const context=await rpc('platform_frontdesk_context',{p_slug:body.business});
   if(publicAction){
    const {pendingRedirectUrl:_,...publicFrontdesk}=context.frontdesk??{};
    // This adjunct never changes frontdesk login readiness. A failed/missing
    // projection omits the URL, even if an older standalone configuration exists.
    let copy={appendFrontdeskCopyLink:false,frontdeskCopyRoute:''};
    if(body.includeCopyRoute===true)try{
     const data=await rpc('platform_booking_copy_frontdesk',{p_tenant_id:context.id});
     if(data?.business===context.slug&&data.appendFrontdeskCopyLink===true&&typeof data.frontdeskCopyRoute==='string')
      copy={appendFrontdeskCopyLink:true,frontdeskCopyRoute:data.frontdeskCopyRoute};
    }catch{}
    return json({ok:true,data:{business:context.slug,name:context.name,frontdesk:{...publicFrontdesk,...(deskEnabled?{codeSearch:true}:{}),idlePolicyVersion:context.portalIdleRouting===true?3:Object.hasOwn(context,'portalIdleMinutes')?2:frontdeskIdlePolicyVersion,...(Object.hasOwn(context,'portalIdleMinutes')?{portalIdleMinutes:context.portalIdleMinutes}:{})},...copy}});
   }
   const identity=await verifyIdentity(body.idToken,context.frontdesk?.loginChannelId);
   const identityHash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('frontdesk:'+context.id+':'+identity.lineUserId));
   if(!await rpc('consume_api_rate_limit',{p_principal_hash:Array.from(new Uint8Array(identityHash),b=>b.toString(16).padStart(2,'0')).join(''),p_is_write:['frontdesk.apply','frontdesk.booking.update','frontdesk.booking.reject-phone','frontdesk.phone.create','frontdesk.notifications.set','frontdesk.booking.edit.save'].includes(body.action),p_cost:1,p_read_limit:90,p_write_limit:15}))throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
   const configured=context.portalIdleMinutes??null;
   const modernIdle=body.portalIdle!==undefined||configured!==null;
   if(body.action==='frontdesk.idle'&&body.frontdeskIdle===undefined&&body.portalIdle===undefined)throw new PlatformError(400,'FRONTDESK_IDLE_INVALID','無法確認櫃檯登入狀態。');
   const modern={rpc,tenantId:context.id,role:'frontdesk',identity,channel:context.frontdesk.loginChannelId,configuredMinutes:configured,input:body.portalIdle,
    bootstrap:body.action==='frontdesk.bootstrap',activityEndpoint:body.action==='frontdesk.idle',backgroundOnly:body.action==='frontdesk.sync.status'};
   const routed=context.portalIdleRouting===true;
   if(body.action==='frontdesk.idle'&&targetBusiness!==undefined&&!routed)throw new PlatformError(400,'PORTAL_IDLE_INVALID','無法確認櫃檯商家。');
   const recheckIdle=()=>routed?routedFrontdeskIdle({rpc,source:context.id,identity,channel:context.frontdesk.loginChannelId,action:actions.get(body.action),target:targetBusiness??null,scope:'any',input:body.portalIdle,legacy:body.frontdeskIdle,background:body.action==='frontdesk.sync.status'}):modernIdle?verifyPortalIdle(modern):checkFrontdeskBrowserIdle({rpc,input:body.frontdeskIdle,action:actions.get(body.action),identity,channel:context.frontdesk.loginChannelId,bootstrap:body.action==='frontdesk.bootstrap'});
   if(!routed&&modernIdle&&body.action==='frontdesk.idle'&&body.portalIdle?.operation==='touch'){
    const access=await rpc('platform_frontdesk_request',{p_tenant_id:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_action:'bootstrap',p_body:{}});
    if(['suspended','rejected'].includes(access?.staff?.status))throw new PlatformError(403,'FRONTDESK_UNAVAILABLE','櫃檯資格已停用。');
   }
   const idleState=await recheckIdle();
   if(body.action==='frontdesk.idle')return json({ok:true,data:{active:true,...(idleState?{portalIdleState:idleState}:{})}});
   const input=body.action==='frontdesk.booking.reject-phone'?{bookingId:body.bookingId,status:'rejected',expectedUpdatedAt:body.expectedUpdatedAt,requestId:body.requestId,rejectionReason:body.rejectionReason,...(body.vacationTechnicianIds!==undefined?{vacationTechnicianIds:body.vacationTechnicianIds}:{}),phoneRequestId:body.phoneRequestId,startTime:body.startTime,totalDurationMinutes:body.totalDurationMinutes}:body.action==='frontdesk.booking.update'?{bookingId:body.bookingId,status:body.status,expectedUpdatedAt:body.expectedUpdatedAt,requestId:body.requestId,note:body.note,rejectionReason:body.rejectionReason,...(body.vacationTechnicianIds!==undefined?{vacationTechnicianIds:body.vacationTechnicianIds}:{})}:['frontdesk.bookings','frontdesk.history'].includes(body.action)?{bookingId:body.bookingId,...(cursor?{cursor:{id:cursor.id,startAt:cursor.startAt}}:{})}:body.action==='frontdesk.phone.slots'?{bookingDate:body.bookingDate,items:body.items}:body.action==='frontdesk.phone.create'?{requestId:body.requestId,bookingDate:body.bookingDate,startTime:body.startTime,items:body.items,contactSurname:body.contactSurname,contactSalutation:body.contactSalutation,contactPhone:body.contactPhone,adminNote:body.adminNote}:{};
   const enqueueDispatch=async tenantId=>{
   // The frontdesk request RPC has already committed its durable outbox.
    // Track the wake after returning the booking result; no untracked async
    // work. Local runtimes retain the awaited fallback for reliability.
    const task=Promise.resolve().then(()=>db.rpc('platform_dispatch_booking',{p_tenant_id:tenantId})).catch(()=>null);
    const register=typeof trackBackground==='function' ? trackBackground
     : typeof globalThis.EdgeRuntime?.waitUntil==='function'
       ? pending=>globalThis.EdgeRuntime.waitUntil(pending) : null;
    if(register){try{register(task);}catch{await task;}}
    else await task;
   };
   const staffIdentity={p_source:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,
    p_issued_at:new Date(identity.issuedAtMs).toISOString()};
   if(alertInput){
    const read=()=>alertInput.accessOnly
     ?rpc('platform_frontdesk_access_snapshot',{...staffIdentity,p_surface:'local',p_slug:null})
     :rpc('platform_frontdesk_alert_snapshot',{...staffIdentity,
      p_surface:targetBusiness===undefined?'local':'source',p_slug:targetBusiness??null,p_booking_id:alertInput.bookingId});
    return await frontdeskAlertResponse({request,headers,json,mode:alertInput,listenAlert,read,recheckIdle,expiresAtMs:identity.expiresAtMs});
   }
   if(body.action==='frontdesk.source.stores'){
    const data=await rpc('platform_merchant_source_frontdesk_stores',staffIdentity);
    return json({ok:true,data});
   }
   if(codeRequest){
    const data=await rpc('platform_frontdesk_code_request',{...staffIdentity,p_slug:targetBusiness??null,
     p_action:actions.get(body.action),p_codes:body.bookingCodes,p_scan:body.deskScan??null,
     p_body:body.action==='frontdesk.bookings'?null:input});
    const {dispatchTenantId,...projection}=data||{};
    if(body.action==='frontdesk.booking.update'&&typeof dispatchTenantId==='string'&&uuid.test(dispatchTenantId))
     await enqueueDispatch(dispatchTenantId);
    return json({ok:true,data:projection});
   }
   if(targetBusiness!==undefined){
    const data=await rpc('platform_merchant_source_frontdesk_request',{...staffIdentity,p_slug:targetBusiness,
     p_action:editInput?'booking.edit.'+actions.get(body.action):actions.get(body.action),p_body:workspaceInput??editInput??input});
    const {dispatchTenantId,...projection}=data||{};
    if(typeof dispatchTenantId==='string'&&uuid.test(dispatchTenantId))
     await enqueueDispatch(dispatchTenantId);
    return json({ok:true,data:projection});
   }
   if(workspaceInput){
    const data=await rpc('platform_frontdesk_technician_workspace',{p_tenant_id:context.id,p_actor:staffIdentity.p_actor,
      p_channel_id:staffIdentity.p_channel_id,p_issued_at:staffIdentity.p_issued_at,p_action:actions.get(body.action),p_body:workspaceInput});
    return json({ok:true,data});
   }
   const trackedRoute=context.frontdesk.notificationSource!==undefined;
   let route;
   const fetchStaffProfile=async timeout=>{
    if(trackedRoute){
     route=await rpc('platform_frontdesk_notification_route',{p_tenant_id:context.id});
     if(!route?.enabled||!route.envelope)return undefined;
    }
    const routes=trackedRoute?null:await rpc('platform_notification_credentials',{p_tenant_id:context.id,p_feature:'booking'});
    if(!trackedRoute)route=routes?.frontdesk;
    if(!route?.envelope||(!trackedRoute&&route.mode!=='custom'))return undefined;
    const credentials=trackedRoute
     ?await frontdeskRouteCredentials(context.id,route,await encryptionKey())
     :await openCredentials(context.id+':booking:notify:frontdesk',route.envelope,await encryptionKey());
    // Never send an unverified/client-supplied subject or reuse another merchant's token.
    let profile;
    try{
     const response=await fetchImpl('https://api.line.me/v2/bot/profile/'+identity.lineUserId,{
      headers:{Authorization:'Bearer '+credentials.channelAccessToken},
      redirect:'error',signal:AbortSignal.timeout(timeout)
     });
     if(response.ok)profile=await response.json();
     else if(response.status>=500||response.status===429)throw Error('provider');
    }catch{throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','LINE 暫時無法驗證官方帳號好友，請稍後重試。');}
    return profile?.userId===identity.lineUserId?profile:null;
   };
   if(body.action==='frontdesk.apply'){
    const profile=await fetchStaffProfile(8000);
    if(profile===undefined)throw new PlatformError(409,'FRONTDESK_OA_REQUIRED','請先請管理員啟用櫃檯官方帳號。');
    if(!profile)throw new PlatformError(409,'FRONTDESK_OA_REQUIRED',trackedRoute
     ?'請先加入目前的櫃檯通知官方帳號，並確認本商家的 LINE Login 與通知官方帳號同屬一個 Provider。'
     :'請先加入本商家的櫃檯官方帳號好友，再送出申請。');
    if(trackedRoute){
     const data=await rpc('platform_frontdesk_notification_proof',{p_tenant_id:context.id,p_actor:identity.lineUserId,
      p_channel_id:context.frontdesk.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
      p_source_key:route.key,p_display_name:lineDisplayName(profile.displayName)||lineDisplayName(identity.displayName)});
     return json({ok:true,data});
    }
    Object.assign(input,{
     displayName:lineDisplayName(profile.displayName)||lineDisplayName(identity.displayName),
     oaVerified:true,verifiedMessagingChannelId:context.frontdesk.messagingChannelId,
     verifiedConfigRevision:context.frontdesk.revision
    });
   }
   // Rejections use the tenant-authoritative wrapper, preserving the existing
   // atomic paired-booking transaction and validating the configured reason.
   const rejectionAction=body.action==='frontdesk.booking.reject-phone'||(body.action==='frontdesk.booking.update'&&body.status==='rejected');
   const data=editInput?await rpc('platform_frontdesk_booking_edit',{p_tenant_id:context.id,p_actor:identity.lineUserId,
      p_channel_id:context.frontdesk.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
      p_action:actions.get(body.action),p_body:editInput}):body.action==='frontdesk.notifications.set'
    ?await rpc('platform_frontdesk_notification_preference',{p_tenant_id:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_enabled:body.enabled})
    :await rpc(rejectionAction?'platform_frontdesk_rejection_request':'platform_frontdesk_request',{p_tenant_id:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_action:actions.get(body.action),p_body:input});
   // Opening a rich menu for an automated visit cannot enroll a new
   // staff member. Keep ordinary manual registration outside that visit.
   if(deskEnabled&&body.action==='frontdesk.bootstrap'&&data&&!data.staff){
    try{data.deskVisit=await rpc('platform_frontdesk_visit_pending',{p_source:context.id})!==false;}
    catch{data.deskVisit=true;}
   }
   // A booking-only refresh opts out; entering or explicitly refreshing
   // the staff page checks only this authorized, existing staff member.
   if(body.action==='frontdesk.bootstrap'&&body.includeSharedStores===true&&
      data?.staff?.status==='approved'&&data.staff.permissionMode==='review'){
    data.technicianWorkspace=true;
    try{data.sharedStores=(await rpc('platform_merchant_source_frontdesk_stores',staffIdentity))?.stores??[];}
    catch{data.sharedStores=[];}
   }
   if(trackedRoute&&body.action==='frontdesk.bootstrap'&&data?.staff&&['pending','approved'].includes(data.staff.status)){
    data.notificationRoute={notificationSource:context.frontdesk.notificationSource,
     notificationReady:context.frontdesk.notificationReady,oaId:context.frontdesk.oaId};
    // A notification proof read must not gate existing booking permissions.
    try{data.staff.notificationVerified=await rpc('platform_frontdesk_notification_binding',{
     p_tenant_id:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,
     p_issued_at:new Date(identity.issuedAtMs).toISOString()});}
    catch{data.staff.notificationVerified=false;}
   }
   if(!trackedRoute&&body.action==='frontdesk.bootstrap'&&body.syncLineName!==false&&
      ['pending','approved'].includes(data?.staff?.status)&&
      context.frontdesk.messagingChannelId&&Number.isInteger(context.frontdesk.revision)){
    try{
     const name=lineDisplayName((await fetchStaffProfile(2500))?.displayName);
     if(name&&name!==data.staff.displayName){
      const changed=await rpc('platform_sync_current_frontdesk_name',{
       p_tenant_id:context.id,p_actor:identity.lineUserId,p_channel_id:context.frontdesk.loginChannelId,
       p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_display_name:name,
       p_expected_name:data.staff.displayName,p_messaging_channel_id:context.frontdesk.messagingChannelId,
       p_revision:context.frontdesk.revision
      });
      if(changed===true)data.staff.displayName=name;
     }
    }catch{console.warn('FRONTDESK_LINE_NAME_SYNC_UNAVAILABLE');}
   }
   // This is an authenticated status handoff, not a grant or OA proof.
   // Public configuration and approved staff never receive the destination.
   if(body.action==='frontdesk.bootstrap'&&data&&(!data.staff||
      ['pending','rejected','suspended'].includes(data.staff.status))){
    const redirect=normalizePendingRedirectUrl(context.frontdesk.pendingRedirectUrl,context.frontdesk.liffId);
    if(redirect)data.pendingRedirectUrl=redirect;
   }
   if(['frontdesk.booking.update','frontdesk.booking.reject-phone','frontdesk.phone.create'].includes(body.action)||
     (body.action==='frontdesk.booking.edit.save'&&data?.changed===true)){
     await enqueueDispatch(context.id);
   }
   if(body.action==='frontdesk.bootstrap'&&idleState)data.portalIdleState=idleState;
   return json({ok:true,data});
  }catch(error){const status=error.status||503;return json({ok:false,error:{code:error.code||'FRONTDESK_UNAVAILABLE',message:error.status?error.message:'櫃檯服務暫時無法使用。'}},status);}
 };
}
