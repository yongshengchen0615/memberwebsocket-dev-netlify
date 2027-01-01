import { privateChangeStream } from './frontdesk-alert-stream.mjs';
import { verifyPortalIdle } from './portal-idle-session.mjs';
import { PlatformError } from './platform-policy.mjs';
import { verifyTechnicianIdToken } from './platform-auth.mjs';
import { openCredentials } from './platform-crypto.mjs';
import { readRequestBytes } from './request-ingress.mjs';

export const technicianIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lineId = /^U[0-9a-f]{32}$/;
const slug = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const time = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const date = value => {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const parsed = Date.parse(value+'T00:00:00Z');
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0,10) === value;
};
export function technicianSetupInput(raw, requireVersion=false) {
  if (!raw || typeof raw!=='object' || Array.isArray(raw) ||
      Object.keys(raw).some(key=>!['workStartTime','workEndTime','vacationDates','removeVacationDates','expectedVersion'].includes(key))) return null;
  const {workStartTime,workEndTime,vacationDates,removeVacationDates=[],expectedVersion}=raw;
  if (typeof workStartTime!=='string' || !time.test(workStartTime) ||
      typeof workEndTime!=='string' || !time.test(workEndTime) || workStartTime===workEndTime ||
      !Array.isArray(vacationDates) || vacationDates.length>62 || !vacationDates.every(date) ||
      !Array.isArray(removeVacationDates) || vacationDates.length+removeVacationDates.length>62 ||
      !removeVacationDates.every(date) ||
      new Set([...vacationDates,...removeVacationDates]).size!==vacationDates.length+removeVacationDates.length ||
      ((requireVersion||removeVacationDates.length||expectedVersion!==undefined) && (typeof expectedVersion!=='string'|| !/^[a-f0-9]{64}$/.test(expectedVersion)))) return null;
  return {workStartTime,workEndTime,vacationDates:[...vacationDates].sort(),...(removeVacationDates.length?{removeVacationDates:[...removeVacationDates].sort()}:{}),...(expectedVersion?{expectedVersion}:{})};
}
const errors = [
  ['FEATURE_DISABLED',403,'總管理員尚未核准這筆預約所需的功能，請聯絡管理員。'],
  ['TECHNICIAN_BOOKING_NOT_AVAILABLE',404,'找不到可由你處理的預約。'],
  ['BOOKING_CANCELLATION_PENDING',409,'這筆預約正在處理取消，請聯絡管理員。'],
  ['BOOKING_NOT_FINISHED_YET',409,'預約時段尚未結束，無法確認完成。'],
  ['BOOKING_NO_SHOW_TOO_EARLY',409,'超過預約時間與商家設定的寬限時間後，才能標記無故未到。'],
  ['BOOKING_NO_SHOW_NOT_ALLOWED',409,'這筆預約不能標記無故未到，請重新整理。'],
  // Specific roster failures must not be swallowed by the generic suffix.
  ['TECHNICIAN_PAIRING_BOOKING_CONFLICT',409,'這位技師已有未完成的預約，請先處理，再取消分配、移除或更換配對。'],
  ['BOOKING_CONFLICT',409,'預約已更新，請重新開啟預約清單。'],
  ['TECHNICIAN_REAUTH_REQUIRED',401,'技師 LINE 登入已失效，請重新登入。'],
  ['TECHNICIAN_LINK_REQUIRED',403,'管理員尚未分配技師資料。'],
  ['TECHNICIAN_REVIEW_REQUIRED',403,'你的技師申請尚未核准或已停用。'],
  ['TECHNICIAN_OA_REQUIRED',409,'請先加入此商家的技師官方帳號好友，再送出申請。'],
  ['TECHNICIAN_SERVICE_REQUIRED',400,'請至少選擇一項可服務項目。'],
  ['TECHNICIAN_SETUP_REQUIRED',400,'請設定上班時間與休假日，或選擇沒有休假日。'],
  ['INVALID_TECHNICIAN_GENDER',400,'請選擇技師性別。'],
  ['INVALID_TECHNICIAN_SERVICES',400,'可服務項目已變更，請重新選擇。'],
  ['DUPLICATE_TECHNICIAN',409,'技師名稱不可重複。'],
  ['BOOKING_PRIMARY_TECHNICIAN_DISABLED',409,'活動專屬技師不可停用，請先變更活動專屬技師。'],
  ['TECHNICIAN_NOT_LINKED',403,'管理員尚未分配技師資料。'],
  ['TECHNICIAN_APPROVAL_REQUIRED',403,'你的技師申請尚未核准或已停用。'],
  ['TECHNICIAN_AUTH_INVALID',401,'技師登入已失效，請重新登入。'],
  ['TECHNICIAN_OA_STALE',409,'技師官方帳號設定已更新，請重新開啟後申請。'],
  ['TECHNICIAN_ROUTE_STALE',409,'技師 LINE 設定已變更，請重新開啟。'],
  ['TECHNICIAN_SCHEDULE_REQUIRED',409,'請先建立這位技師的工作時間，再儲存預約參數。'],
  ['TECHNICIAN_BOOKING_CONFLICT',409,'這段時間已有預約，請先聯絡管理員處理。'],
  ['TECHNICIAN_LEAVE_WINDOW_CLOSED',409,'目前未開放技師排休。請在管理端設定的開放時段再操作。'],
  ['TECHNICIAN_LEAVE_MONTH_LIMIT',409,'選擇日期超出可排休的月份範圍。'],
  ['TECHNICIAN_SCHEDULE_LEAVE_QUOTA_EXCEEDED',409,'更改上班時間會使已排休日期的排假人數超過上限。請調整上班時間或聯絡管理員。'],
  ['TECHNICIAN_LEAVE_QUOTA_EXCEEDED',409,'排假人數超過。請選擇其他日期。'],
  ['TECHNICIAN_LEAVE_INVALID_POLICY',400,'請確認排休的日期、時段與人數設定。'],
  ['TECHNICIAN_VACATION_OVERLAP',409,'這段休假已與既有休假重疊。'],
  ['TECHNICIAN_VACATION_MANAGED',409,'這筆休假只能由管理端移除，請聯絡管理員。'],
  ['TECHNICIAN_CHANNEL_CONFLICT',409,'此技師 LINE 通道已綁定其他商家。'],
  ['TECHNICIAN_ALREADY_LINKED',409,'這位技師已分配資料，請重新整理。'],
  ['TENANT_NOT_STARTED',403,'此商家尚未到使用開始時間。'],
  ['TECHNICIAN_UNAVAILABLE',403,'此商家的技師入口尚未開放或已停用。'],
  ['TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED',409,'請先到「申請審核」選擇「停用技師入口」，再移除這位技師。'],
  ['TECHNICIAN_MUST_BE_DISABLED',409,'請先停用技師，再從已停用名冊移除。'],
  ['TECHNICIAN_NOT_FOUND',404,'找不到這筆技師資料或無權查看。'],
  ['PLATFORM_IMMUTABLE_IDENTITY',409,'已有技師申請，不能直接更換其 LINE 登入 Channel。'],
  ['PLATFORM_CREDENTIALS_REQUIRED',400,'請先驗證並儲存技師官方帳號通知資料。'],
  ['PLATFORM_CONFLICT',409,'資料已更新，請重新整理後再操作。'],
  ['PLATFORM_INVALID_INPUT',400,'請確認輸入的資料。'],
  ['TENANT_REAUTH_REQUIRED',401,'登入資格曾變更，請重新登入。'],
  ['BUSINESS_FORBIDDEN',403,'你沒有此商家的技師設定或管理權限。'],
  ['MERCHANT_SETTING_FORBIDDEN',403,'你沒有此商家的技師 LINE 設定權限。'],
  ['PLATFORM_',403,'此帳號未取得商家的技師管理權限。'],
];
export const technicianDatabaseError = error => {
  const hit = errors.find(([code])=>String(error?.message??'').includes(code));
  return hit ? new PlatformError(hit[1],hit[0],hit[2]) :
    new PlatformError(503,'TECHNICIAN_DATABASE_UNAVAILABLE','目前無法取得或儲存技師資料，請稍後重試。');
};
export async function technicianRpc(db, name, args) {
  const result = await db.rpc(name,args);
  if (result.error) throw technicianDatabaseError(result.error);
  return result.data;
}

const actions = new Map(Object.entries({
  'technician.public':'public','technician.apply':'apply','technician.bootstrap':'bootstrap','technician.idle':'idle','technician.leave.watch':'leave.watch',
  'technician.booking.list':'booking.list','technician.booking.day':'booking.day','technician.booking.month':'booking.month','technician.booking.preview':'booking.preview',
  'technician.booking.complete':'booking.complete','technician.booking.no_show':'booking.no_show',
  'technician.schedule.save':'schedule.save','technician.vacation.add':'vacation.add',
  'technician.vacation.remove':'vacation.remove','technician.vacation.save':'vacation.save',
}));
export function vacationDateChanges(body) {
  const {addDates,removeDates,expectedVersion}=body;
  if (!Array.isArray(addDates)||!Array.isArray(removeDates)||
    addDates.length+removeDates.length<1||addDates.length+removeDates.length>62||
    typeof expectedVersion!=='string'||!/^[a-f0-9]{64}$/.test(expectedVersion)) return null;
  const all=[...addDates,...removeDates];
  if (!all.every(date)||new Set(all).size!==all.length) return null;
  return {addDates:[...addDates].sort(),removeDates:[...removeDates].sort(),expectedVersion};
}
const invalid = () => new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入有效的上班或休假時間。');
const bookingReadActions = new Set(['bootstrap','idle','leave.watch','booking.list','booking.day','booking.month','booking.preview']);
const bookingVersion = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?(?:Z|[+-][0-9]{2}:[0-9]{2})$/;
const civilCursorDate = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]{1,6})?$/;
const bookingInvalid = () => new PlatformError(400,'PLATFORM_INVALID_INPUT','預約清單或版本不正確，請重新開啟。');
function requestData(action, body) {
  if (action === 'booking.month') {
    if (typeof body.month !== 'string' || !/^[0-9]{4}-(0[1-9]|1[0-2])-01$/.test(body.month) ||
      body.month < '1900-01-01') throw bookingInvalid();
    return {month:body.month};
  }
  if (action === 'booking.day') {
    if (!date(body.date) || body.date < '1900-01-01' || body.date > '9999-12-31') throw bookingInvalid();
    return {date:body.date};
  }
  if (action === 'booking.list') {
    const {status,cursor}=body;
    if (status!=='confirmed' && status!=='cancelled') throw bookingInvalid();
    if (cursor===undefined) return {status};
    if (!cursor || typeof cursor.id!=='string' || !technicianIdPattern.test(cursor.id) ||
      typeof cursor.startAt!=='string' || !civilCursorDate.test(cursor.startAt)) throw bookingInvalid();
    return {status,cursor:{id:cursor.id.toLowerCase(),startAt:cursor.startAt}};
  }
  if (action==='booking.preview' || action==='booking.complete' || action==='booking.no_show') {
    const {bookingId,expectedUpdatedAt}=body;
    if (typeof bookingId!=='string' || !technicianIdPattern.test(bookingId) ||
      typeof expectedUpdatedAt!=='string' || !bookingVersion.test(expectedUpdatedAt) ||
      !Number.isFinite(Date.parse(expectedUpdatedAt))) throw bookingInvalid();
    return {bookingId:bookingId.toLowerCase(),expectedUpdatedAt};
  }
  if (action === 'schedule.save') {
    const {workStartTime,workEndTime}=body;
    if (typeof workStartTime!=='string' || typeof workEndTime!=='string' || !time.test(workStartTime) || !time.test(workEndTime) || workStartTime===workEndTime) throw invalid();
    /** @type {Record<string,string|number>} */
    const settings={workStartTime,workEndTime};
    if (Object.hasOwn(body,'expectedVersion')) {
      if (typeof body.expectedVersion!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedVersion)) throw invalid();
      settings.expectedVersion=body.expectedVersion;
    }
    for (const [key,max] of [['earlyBookingMinutes',180],['bookingBufferMinutes',120],['maxEndOverrunMinutes',180]]) {
      if (!Object.hasOwn(body,key)) continue;
      const minutes=body[key];
      if (!Number.isInteger(minutes)||minutes<0||minutes>max) throw invalid();
      settings[key]=minutes;
    }
    return settings;
  }
  if (action === 'vacation.add') {
    const {startDate,endDate,reason=''}=body;
    if (!date(startDate) || !date(endDate) || startDate>endDate || typeof reason!=='string' || Array.from(reason).length>120) throw invalid();
    return {startDate,endDate,reason:reason.trim()};
  }
  if (action === 'vacation.save') {
    if (Object.hasOwn(body,'addDates') || Object.hasOwn(body,'removeDates')) {
      const edit=vacationDateChanges(body);
      if (!edit) throw invalid();
      if (Object.hasOwn(body,'temporaryEditVersion')) {
        const revision=body.temporaryEditVersion;
        if(!Number.isSafeInteger(revision)||revision<0)throw invalid();
        return {...edit,temporaryEditVersion:revision};
      }
      return edit;
    }
    const {dates}=body;
    if (!Array.isArray(dates) || dates.length<1 || dates.length>62 || !dates.every(date) ||
        new Set(dates).size!==dates.length) throw invalid();
    return {dates:[...dates].sort()};
  }
  if (action === 'vacation.remove') {
    if (typeof body.vacationId!=='string' || !technicianIdPattern.test(body.vacationId)) throw invalid();
    return {vacationId:body.vacationId};
  }
  return {};
}

export const technicianCredentialScope = tenantId => tenantId+':booking:notify:technician';
export async function technicianCredential({db,encryptionKey,tenantId,messagingChannelId,revision}) {
  if (!Number.isSafeInteger(revision) || !/^[0-9]{5,30}$/.test(messagingChannelId||'')) return null;
  const stored=await technicianRpc(db,'platform_technician_credentials',{
    p_tenant_id:tenantId,p_messaging_channel_id:messagingChannelId,p_revision:revision,
  });
  return stored?.envelope ? await openCredentials(technicianCredentialScope(tenantId),stored.envelope,await encryptionKey()) : null;
}
const authorizedLeaveReader=data=>data?.application?.status==='approved' && data.application.linked===true &&
  data.schedule!=null && typeof data.schedule==='object';
const leaveRevision=data=>Number.isSafeInteger(data?.leavePolicy?.revision)&&data.leavePolicy.revision>=0;

// The private channel is a wake-up hint. Nothing in the request body or the
// notification can select a store or supply data to the browser.
async function watchLeave({request,headers,listenLeave,idle,expiresAtMs}){
  const unavailable=()=>new PlatformError(503,'TECHNICIAN_LEAVE_UNAVAILABLE','目前無法自動更新排休設定。');
  const requireValidToken=()=>{
    if(!Number.isFinite(expiresAtMs)||Date.now()>=expiresAtMs)
      throw new PlatformError(401,'AUTH_INVALID','技師 LINE 登入已失效。');
  };
  if(typeof listenLeave!=='function'||!technicianIdPattern.test(idle.tenantId))throw unavailable();
  if(idle.input!==undefined&&idle.input?.operation!=='check')
    throw new PlatformError(400,'PORTAL_IDLE_INVALID','無法確認此頁面的登入工作階段。');
  async function snapshot(){
    requireValidToken();
    await verifyPortalIdle({...idle,backgroundOnly:true});
    const data=await idle.rpc('platform_technician_request',{
      p_tenant_id:idle.tenantId,p_actor:idle.identity.lineUserId,p_channel_id:idle.channel,
      p_issued_at:new Date(idle.identity.issuedAtMs).toISOString(),p_action:'bootstrap',p_body:{},
    });
    if(!authorizedLeaveReader(data))throw new PlatformError(403,'TECHNICIAN_REVIEW_REQUIRED','請重新確認技師資格。');
    if(!leaveRevision(data))throw unavailable();
    requireValidToken();
    return {type:'revision',revision:data.leavePolicy.revision};
  }
  // Authorize before opening a private channel, then read again when ready
  // to close the gap for a save committed during subscription.
  await snapshot();
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(idle.tenantId.toLowerCase()));
  const topic='technician-leave:'+Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  requireValidToken();
  const duration=Math.max(1,Math.min(90000,expiresAtMs-Date.now()));
  const signal=AbortSignal.any([request.signal,AbortSignal.timeout(duration)]);
  const stream=privateChangeStream({signal,snapshot,subscribe:callbacks=>listenLeave(topic,callbacks)});
  return new Response(stream,{headers:{...headers,'Content-Type':'application/x-ndjson; charset=utf-8'}});
}

export function createTechnicianHandler({db,allowedOrigins,encryptionKey,fetchImpl=fetch,listenLeave=null,
  wakeCompletion=async (_tenantId,_response)=>{},
  verifyIdentity=(idToken,channel)=>verifyTechnicianIdToken({idToken,fetchImpl},channel)}) {
  const rate = async (bucket,write,limit) => {
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(bucket))),value=>value.toString(16).padStart(2,'0')).join('');
    if (!await technicianRpc(db,'consume_api_rate_limit',{p_principal_hash:hash,p_is_write:write,p_cost:1,p_read_limit:limit,p_write_limit:12}))
      throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
  };
  return async request => {
    const origin=request.headers.get('Origin');
    const headers={'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin',
      'Access-Control-Allow-Origin':allowedOrigins.has(origin)?origin:'',
      'Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS'};
    const json=(data,status)=>new Response(JSON.stringify(data),{status,headers});
    try {
      if (origin && !allowedOrigins.has(origin)) throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
      if (request.method==='OPTIONS') return new Response(null,{status:204,headers});
      if (request.method!=='POST') throw new PlatformError(405,'METHOD_NOT_ALLOWED','不支援此請求方式。');
      let body;
      try { body=JSON.parse(new TextDecoder().decode(await readRequestBytes(request,16000))); }
      catch (error) { throw new PlatformError(error?.status||400,'INVALID_JSON','請求格式不正確。'); }
      if (!body || !actions.has(body.action) || typeof body.business!=='string' || body.business.length>40 || !slug.test(body.business))
        throw new PlatformError(400,'INVALID_ACTION','技師入口或操作不正確。');
      const action=actions.get(body.action);
      const input=requestData(action,body);
      if (typeof body.requestId==='string' && technicianIdPattern.test(body.requestId) && !action.startsWith('booking.')) input.requestId=body.requestId;
      await rate('technician:ingress:'+body.business+':'+(request.headers.get('x-forwarded-for')||'none').slice(0,220),false,120);
      const context=await technicianRpc(db,'platform_technician_public',{p_slug:body.business});
      if (!context?.enabled) throw new PlatformError(403,'TECHNICIAN_UNAVAILABLE','此商家的技師入口尚未開放或已停用。');
      if (action==='public') return json({ok:true,data:{business:body.business,name:context.name,enabled:true,liffId:context.liffId,oaId:context.oaId,...(Object.hasOwn(context,'portalIdleMinutes')?{portalIdleMinutes:context.portalIdleMinutes}:{})}},200);
      const identity=await verifyIdentity(body.idToken,context.loginChannelId);
      if (!lineId.test(identity?.lineUserId||'') || !Number.isFinite(identity.issuedAtMs))
        throw new PlatformError(401,'AUTH_INVALID','技師 LINE 登入已失效。');
      await rate('technician:actor:'+context.tenantId+':'+identity.lineUserId,!bookingReadActions.has(action),60);
      const idle={rpc:(name,args)=>technicianRpc(db,name,args),tenantId:context.tenantId,role:'technician',identity,channel:context.loginChannelId,
        configuredMinutes:context.portalIdleMinutes??null,input:body.portalIdle,bootstrap:action==='bootstrap',activityEndpoint:action==='idle'};
      if(action==='leave.watch')
        return await watchLeave({request,headers,listenLeave,idle,expiresAtMs:identity.expiresAtMs});
      if(action==='idle'){
        if(!body.portalIdle)throw new PlatformError(400,'PORTAL_IDLE_INVALID','無法確認此頁面的登入工作階段。');
        // A touch cannot renew a revoked technician's session. Use existing
        // scoped qualification read before touching; no new business mutation.
        if(body.portalIdle.operation==='touch'){
          const access=await technicianRpc(db,'platform_technician_request',{p_tenant_id:context.tenantId,p_actor:identity.lineUserId,p_channel_id:context.loginChannelId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_action:'bootstrap',p_body:{}});
          if(['suspended','rejected'].includes(access?.application?.status))throw new PlatformError(403,'TECHNICIAN_REVIEW_REQUIRED','目前無法使用技師工作台。');
        }
        await verifyPortalIdle(idle);return json({ok:true,data:{active:true}},200);
      }
      await verifyPortalIdle(idle);
      if (action==='apply') {
        const credentials=await technicianCredential({db,encryptionKey,tenantId:context.tenantId,messagingChannelId:context.messagingChannelId,revision:context.revision});
        let profile;
        if (credentials?.channelAccessToken) {
          try {
            const response=await fetchImpl('https://api.line.me/v2/bot/profile/'+identity.lineUserId,{
              headers:{Authorization:'Bearer '+credentials.channelAccessToken},redirect:'error',signal:AbortSignal.timeout(8000),
            });
            if (response.status===429 || response.status>=500) throw Error('LINE unavailable');
            if (response.ok) profile=await response.json();
          } catch { throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','LINE 暫時無法確認官方帳號好友狀態，請稍後重試。'); }
        }
        if (profile?.userId!==identity.lineUserId)
          throw new PlatformError(409,'TECHNICIAN_OA_REQUIRED','請先加入此商家的技師官方帳號好友，再送出申請。');
        const displayName=String(profile.displayName||identity.displayName||'LINE 使用者').replace(/[\u0000-\u001f\u007f-\u009f]/g,'').trim();
        Object.assign(input,{oaVerified:true,verifiedMessagingChannelId:context.messagingChannelId,
          verifiedConfigRevision:context.revision,displayName:Array.from(displayName||'LINE 使用者').slice(0,120).join('')});
      }
      const args={
        p_tenant_id:context.tenantId,p_actor:identity.lineUserId,p_channel_id:context.loginChannelId,
        p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_body:input,
      };
      const data=action.startsWith('booking.')
        ? await technicianRpc(db,'platform_technician_booking_workspace',{...args,p_action:action})
        : action==='vacation.save'&&!Object.hasOwn(input,'addDates')
        ? await technicianRpc(db,'platform_technician_vacations_add_batch',args)
        : await technicianRpc(db,'platform_technician_request',{...args,p_action:action==='vacation.save'?'vacation.edit':action});
      const output=action==='apply' && data?.applicationSubmitted===true
        ? {...data,applicationPageTitle:typeof context.applicationPageTitle==='string' ? context.applicationPageTitle : null}
        : data;
      const canWatch=typeof listenLeave==='function'&&authorizedLeaveReader(output)&&leaveRevision(output);
      const response=json({ok:true,data:canWatch?{...output,leaveWatch:true}:output},200);
      if (action==='booking.complete' && data?.completed===true && data.bookingId===input.bookingId) {
        try { await wakeCompletion(context.tenantId,response); } catch { /* Existing outbox retries independently. */ }
      }
      return response;
    } catch(error) {
      const known=error instanceof PlatformError?error:new PlatformError(503,'TECHNICIAN_UNAVAILABLE','目前無法讀取技師入口。');
      return json({ok:false,error:{code:known.code,message:known.message}},known.status);
    }
  };
}
