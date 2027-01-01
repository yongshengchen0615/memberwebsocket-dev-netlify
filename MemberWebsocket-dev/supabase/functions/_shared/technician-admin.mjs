import { PlatformError } from './platform-policy.mjs';
import { sealCredentials } from './platform-crypto.mjs';
import { verifyNotificationToken } from './notification-routes.mjs';
import { technicianSetupInput, vacationDateChanges, technicianCredential, technicianCredentialScope, technicianIdPattern, technicianRpc } from './technician-handler.mjs';

const actions = new Map(Object.entries({
  'platform.technician.get':'get',
  'platform.technician.leave-policy.get':'leave-policy.get',
  'platform.technician.leave-policy.save':'leave-policy.save',
  'platform.technician.settings.save':'settings.save',
  'platform.technician.review':'review',
  'platform.technician.roster.create':'roster.create',
  'platform.technician.roster.update':'roster.update',
  'platform.technician.roster.unlink':'roster.unlink',
  'platform.technician.roster.remove':'roster.remove',
  'platform.technician.roster.remove-review':'roster.remove-review',
  'platform.technician.availability.get':'availability.get',
  'platform.technician.availability.parameters.save':'availability.parameters.save',
  'platform.technician.availability.vacation.grant':'availability.vacation.grant',
  'platform.technician.availability.schedule.save':'availability.schedule.save',
  'platform.technician.availability.vacation.add':'availability.vacation.add',
  'platform.technician.availability.vacation.save':'availability.vacation.save',
  'platform.technician.availability.vacation.remove':'availability.vacation.remove',
  'platform.technician.availability.vacation.month-confirm':'availability.vacation.month-confirm',
}));
export const isTechnicianAdminAction = action => actions.has(action);
const channel = /^[0-9]{5,30}$/;
const lineId = /^U[0-9a-f]{32}$/;
const officialId = /^@[a-zA-Z0-9._-]{2,80}$/;
const invalid = message => new PlatformError(400,'PLATFORM_INVALID_INPUT',message);
const id = value => typeof value==='string' && technicianIdPattern.test(value);

export async function technicianAdmin({db,body,actor,issuedAt,tenant,encryptionKey,fetchImpl,renderTechnicianReviewNotice=null,allowClosedLineSettings=false,allowClosedScheduleSettings=false}) {
  const action=actions.get(body.action);
  const closedLineSettings=allowClosedLineSettings===true&&(action==='settings.save'||(action==='get'&&body.includeReviewServices!==true));
  const closedScheduleSettings=allowClosedScheduleSettings===true&&['availability.get','availability.schedule.save','availability.vacation.save'].includes(action);
  const closedSettings=closedLineSettings||closedScheduleSettings;
  if (!tenant?.id || (!closedSettings&&tenant.features?.booking!==true)) throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家未開通預約與技師功能。');
  if (!closedSettings&&tenant.features.technician===false) throw new PlatformError(403,'FEATURE_DISABLED','總管理員尚未開放此商家的技師功能。');
  const request=(p_action,p_body={},rpc='platform_technician_admin')=>technicianRpc(db,rpc,{
    p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action,p_body,
  });
  if(action==='leave-policy.get')return request('get',{},'platform_admin_technician_leave_policy');
  if(action==='leave-policy.save')return request('save',{version:body.version,policy:body.policy},'platform_admin_technician_leave_policy');
  let input={};
  let rpcName='platform_technician_admin', rpcAction=action;
  if (action==='get' && body.includeReviewServices===true) rpcName='platform_technician_review_provisioning';
  if (action==='settings.save') {
    const raw=body.settings;
    const token=body.channelAccessToken??'';
    if (!raw || typeof raw.enabled!=='boolean' || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion<0 ||
        typeof raw.loginChannelId!=='string' || !channel.test(raw.loginChannelId) ||
        typeof raw.messagingChannelId!=='string' || !channel.test(raw.messagingChannelId) ||
        raw.loginChannelId===raw.messagingChannelId ||
        typeof raw.liffId!=='string' || !/^[0-9]{5,30}-[a-zA-Z0-9_-]{1,80}$/.test(raw.liffId) || !raw.liffId.startsWith(raw.loginChannelId+'-') ||
        typeof token!=='string' || token.length>4000 || /\s/.test(token) || (token && token.length<20))
      throw invalid('請輸入正確的技師 LIFF、Login Channel 與 Messaging API Channel 資料。');
    const current=await request('get');
    if (current?.canEditSettings!==true) throw new PlatformError(403,'MERCHANT_SETTING_FORBIDDEN','你沒有修改技師 LINE 設定的權限。');
    if (current.version!==body.expectedVersion) throw new PlatformError(409,'PLATFORM_CONFLICT','設定已更新，請重新整理。');
    const settings={enabled:raw.enabled,loginChannelId:raw.loginChannelId,messagingChannelId:raw.messagingChannelId,liffId:raw.liffId,
      oaId:typeof raw.oaId==='string'?raw.oaId.trim():''};
    if (settings.oaId && !officialId.test(settings.oaId)) throw invalid('官方帳號 ID 應以 @ 開頭。');
    input={expectedVersion:body.expectedVersion,settings};
    if (token) {
      await verifyNotificationToken(token,settings.messagingChannelId,(url,options)=>fetchImpl(url,{...options,redirect:'error'}));
      let bot;
      try {
        const response=await fetchImpl('https://api.line.me/v2/bot/info',{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(8000)});
        if (!response.ok) throw Error('OA unavailable');
        bot=await response.json();
      } catch { throw new PlatformError(503,'LINE_AUTH_UNAVAILABLE','目前無法確認技師官方帳號。'); }
      const canonical=bot?.premiumId||bot?.basicId;
      if (typeof canonical!=='string' || !officialId.test(canonical) || !lineId.test(bot?.userId||'') ||
          (settings.oaId && ![bot.basicId,bot.premiumId].includes(settings.oaId)))
        throw invalid('官方帳號 ID 與已驗證的 Messaging API Channel 不一致。');
      settings.oaId=canonical;
      input.botUserId=bot.userId;
      input.envelope=await sealCredentials(technicianCredentialScope(tenant.id),{channelAccessToken:token},await encryptionKey());
    } else if (raw.enabled) {
      if (current.technician?.hasChannelAccessToken!==true || current.technician.messagingChannelId!==raw.messagingChannelId ||
          (settings.oaId && settings.oaId!==current.technician.oaId))
        throw invalid('首次啟用或更換通知 Channel 時，請輸入對應的 Channel access token。');
      settings.oaId=current.technician.oaId;
    }
  }
  if (action==='review') {
    const {applicationId,expectedVersion,status}=body;
    if (!id(applicationId) || !Number.isSafeInteger(expectedVersion) || expectedVersion<0 ||
        !['approved','rejected','suspended','archived'].includes(status))
      throw invalid('請選擇要審核的技師申請及審核結果。');
    input={applicationId,expectedVersion,status,...(id(body.requestId)?{requestId:body.requestId}:{})};
    if (body.roster!=null) {
      const {name,gender,sortOrder,allowedServiceIds}=body.roster;
      if (status!=='approved' || !id(body.requestId) || typeof name!=='string' || !name.trim() || name.trim().length>80 ||
          /[\x00-\x1f\x7f]/.test(name) || !['male','female'].includes(gender) ||
          (sortOrder!==undefined && (!Number.isSafeInteger(sortOrder) || sortOrder<0 || sortOrder>9999)) ||
          !Array.isArray(allowedServiceIds) || !allowedServiceIds.length || allowedServiceIds.length>200 ||
          !allowedServiceIds.every(id) || new Set(allowedServiceIds.map(value=>value.toLowerCase())).size!==allowedServiceIds.length)
        throw invalid('請填寫技師名稱、性別並勾選至少一項可服務項目。');
      input.roster={name:name.trim(),gender,...(sortOrder===undefined?{}:{sortOrder}),serviceIds:allowedServiceIds.map(value=>value.toLowerCase()).sort()};
      rpcName='platform_technician_review_provisioning';
      rpcAction='approve';
    }
  }
  if (action==='roster.create' || action==='roster.update') {
    const {applicantId,name,sortOrder,gender,allowedServiceIds,isActive,requestId,technicianId,expectedUpdatedAt}=body;
    if (action==='roster.update' && (!id(technicianId) || !Object.hasOwn(body,'applicantId') ||
        typeof expectedUpdatedAt!=='string' || !Number.isFinite(Date.parse(expectedUpdatedAt))))
      throw invalid('技師資料已變更，請重新整理後再配對。');
    const rosterOnly=body.rosterOnly===true;
    if (Object.hasOwn(body,'rosterOnly') && (!rosterOnly || action!=='roster.update' ||
        ['name','sortOrder','gender','allowedServiceIds','serviceIds','isActive'].some(field=>Object.hasOwn(body,field))))
      throw invalid('班表或 LINE 操作不可同時修改技師基本資料或服務項目。');
    if ((applicantId!=null&&!id(applicantId)) || !id(requestId) || (!rosterOnly && (
        typeof name!=='string' || !name.trim() || name.length>80 ||
        ((action==='roster.update' || sortOrder!==undefined) && (!Number.isSafeInteger(sortOrder) || sortOrder<0 || sortOrder>9999)) ||
        !Array.isArray(allowedServiceIds) || allowedServiceIds.length>200 ||
        !allowedServiceIds.every(id) || new Set(allowedServiceIds).size!==allowedServiceIds.length ||
        !['male','female'].includes(gender) || typeof isActive!=='boolean')))
      throw invalid('請確認技師資料、已核准申請與可服務項目。');
    const availability=body.availability===undefined?undefined:technicianSetupInput(body.availability,action==='roster.update');
    if(availability===null)throw invalid('請檢查上班時間與休假日期。');
    input={applicantId:applicantId||null,requestId,
      ...(rosterOnly?{rosterOnly:true}:{name:name.trim(),...(sortOrder===undefined?{}:{sortOrder}),gender,serviceIds:allowedServiceIds,isActive}),
      ...(action==='roster.update'?{technicianId,expectedUpdatedAt}:{}),
      ...(availability?{availability}:{})};
  }
  if (action?.startsWith('availability.')) {
    const target=action.slice('availability.'.length);
    const {technicianId,expectedVersion,workStartTime,workEndTime,startDate,endDate,vacationId}=body;
    const match=(value,pattern)=>typeof value==='string'&&pattern.test(value);
    if (!id(technicianId) || (target!=='get'&&!match(expectedVersion,/^[a-f0-9]{64}$/)))
      throw invalid('請重新讀取這位技師的排班資料再試。');
    const form=target==='get'?{}:{expectedVersion};
    if(target==='parameters.save'){
      const {bookingBufferMinutes,maxEndOverrunMinutes}=body;
      const setsBuffer=Object.hasOwn(body,'bookingBufferMinutes');
      if ((setsBuffer&&(!Number.isInteger(bookingBufferMinutes)||bookingBufferMinutes<0||bookingBufferMinutes>120))||
          !Number.isInteger(maxEndOverrunMinutes)||maxEndOverrunMinutes<0||maxEndOverrunMinutes>180)
        throw invalid('請確認預約緩衝與可超過下班的分鐘數。');
      if (Object.hasOwn(body,'earlyBookingMinutes')) {
        const minutes=body.earlyBookingMinutes;
        if(!Number.isInteger(minutes)||minutes<0||minutes>180)throw invalid('請確認上班前可預約的分鐘數。');
        Object.assign(form,{earlyBookingMinutes:minutes});
      }
      if(setsBuffer)form.bookingBufferMinutes=bookingBufferMinutes;
      form.maxEndOverrunMinutes=maxEndOverrunMinutes;
    } else if(target==='vacation.grant'){
      const {temporaryEditVersion}=body;
      if(!Number.isSafeInteger(temporaryEditVersion)||temporaryEditVersion<0)throw invalid('請重新載入技師的休假設定。');
      Object.assign(form,{temporaryEditVersion});
    } else if (target==='schedule.save') {
      const clock=/^([01][0-9]|2[0-3]):[0-5][0-9]$/;
      if (!match(workStartTime,clock)||!match(workEndTime,clock)||workStartTime===workEndTime)
        throw invalid('請填寫不同的開始與結束時間。');
      if (['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes'].some(key=>Object.hasOwn(body,key)))
        throw invalid('請從預約參數區分開儲存設定。');
      Object.assign(form,{workStartTime,workEndTime});
    } else if (target==='vacation.add') {
      const day=/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
      if (!match(startDate,day)||!match(endDate,day)||endDate<startDate)
        throw invalid('請輸入正確的休假日期範圍。');
      Object.assign(form,{startDate,endDate});
    } else if (target==='vacation.save' && (Object.hasOwn(body,'addDates') || Object.hasOwn(body,'removeDates'))) {
      const edit=vacationDateChanges(body);
      if (!edit) throw invalid('請在月曆選擇 1 到 62 個新增或移除的休假日。');
      Object.assign(form,edit);
    } else if (target==='vacation.save') {
      const dates=body.dates;
      const day=/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
      if (!Array.isArray(dates)||dates.length<1||dates.length>62||new Set(dates).size!==dates.length||
        !dates.every(value=>match(value,day))) throw invalid('請在月曆選擇 1 到 62 個休假日。');
      form.dates=dates;
    } else if (target==='vacation.month-confirm') {
      if(!match(body.month,/^[0-9]{4}-(0[1-9]|1[0-2])$/)||typeof body.confirmed!=='boolean')
        throw invalid('請指定要確認的月份。');
      Object.assign(form,{month:body.month,confirmed:body.confirmed});
    } else if (target==='vacation.remove') {
      if(!id(vacationId))throw invalid('無法確認要移除的休假。');
      Object.assign(form,{vacationId});
    }
    return technicianRpc(db,'platform_admin_technician_availability',{
      p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_technician_id:technicianId,p_action:target,p_body:form,
    });
  }
  if (action==='roster.unlink' || action==='roster.remove' || action==='roster.remove-review') {
    const {technicianId,expectedUpdatedAt,expectedApplicationId,requestId}=body;
    if (!id(technicianId) || !id(requestId) || typeof expectedUpdatedAt!=='string' ||
        !Number.isFinite(Date.parse(expectedUpdatedAt)) ||
        ((action==='roster.unlink' || action==='roster.remove-review' || expectedApplicationId!=null) && !id(expectedApplicationId)))
      throw invalid('請確認目前的技師及 LINE 分配，重新開啟後再操作。');
    return technicianRpc(db,'platform_technician_roster_lifecycle',{
      p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action:action,
      p_technician_id:technicianId,p_expected_updated_at:expectedUpdatedAt,
      p_expected_application_id:expectedApplicationId??null,p_request_id:requestId,
    });
  }
  const result=await request(rpcAction,input,rpcName);
  if (action!=='review' || !result?.notification) return result;
  // LINE IDs and route revisions are returned to this service role only; the
  // approved transition is committed even if LINE cannot accept an alert.
  const {notification,...projection}=result;
  const {recipientId,status,eventId,messagingChannelId,revision}=notification;
  let notificationStatus='not_sent';
  try {
    const notices={
      approved:{title:'技師申請已核准',accent:'#2F8F61',text:result.createdTechnicianId
        ? '你的技師資格已核准，可從商家的技師入口設定上班時間及休假。'
        : '你的技師資格已核准。請從此商家的技師入口查看審核結果與排班權限。'},
      rejected:{title:'技師申請未通過',accent:'#A85543',text:'你的技師申請未通過。如有疑問，請聯絡此商家。'},
    };
    if (typeof renderTechnicianReviewNotice==='function' && lineId.test(recipientId||'') && id(eventId) && Object.hasOwn(notices,status)) {
      const credentials=await technicianCredential({db,encryptionKey,tenantId:tenant.id,messagingChannelId,revision});
      if (credentials?.channelAccessToken) {
        const {title,accent,text}=notices[status];
        const message=renderTechnicianReviewNotice(text,{title,accent,eyebrow:'TECHNICIAN REVIEW'},tenant);
        const response=await fetchImpl('https://api.line.me/v2/bot/message/push',{
          method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
          headers:{Authorization:'Bearer '+credentials.channelAccessToken,'Content-Type':'application/json','X-Line-Retry-Key':eventId},
          body:JSON.stringify({to:recipientId,messages:[message]}),
        });
        if (response.ok || (response.status===409 && response.headers.get('x-line-accepted-request-id'))) notificationStatus='accepted';
      }
    }
  } catch {
    // An ambiguous provider result must never pretend the review itself failed
    // (or cause an unauthorized follow-up delivery).
    notificationStatus='unconfirmed';
  }
  return {...projection,notificationStatus};
}
