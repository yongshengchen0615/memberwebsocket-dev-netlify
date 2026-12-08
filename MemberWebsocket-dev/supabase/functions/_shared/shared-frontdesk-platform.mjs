import { PlatformError } from './platform-policy.mjs';
import { frontdeskDatabaseError } from './frontdesk-handler.mjs';

const rootActions = new Set(['get','source.get','source.save','portal.save','store.save','staff.review','grant.save','rejection-policy.save']);
const rootPrefix = 'platform.root.frontdesk-shared.';
const merchantPrefix = 'platform.frontdesk.shared-ops.';
export const sharedFrontdeskRootAction = action => typeof action==='string' && action.startsWith(rootPrefix) && rootActions.has(action.slice(rootPrefix.length));
export const sharedFrontdeskMerchantAction = action => ['get','save','source.get','source.save','source.label.save'].some(suffix=>action===merchantPrefix+suffix);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = () => new PlatformError(400,'PLATFORM_INVALID_INPUT','請檢查共用櫃檯設定欄位。');
const fields = {
  'source.save':['tenantId'],
  'portal.save':['loginChannelId','liffId','enabled'],
  'store.save':['tenantId','enabled','shareStaffRoster','shareRejectionPolicy','allowConfirm','allowReject','allowNotify'],
  'staff.review':['staffId','status','staffVersion'],
  'grant.save':['tenantId','staffId','canReview','canNotify'],
  'rejection-policy.save':['rejectionPolicy'],
};
function sharedError(error) {
  const msg=String(error?.message??'');
  if (msg.includes('MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID'))
    return new PlatformError(400,'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID','請輸入 1 至 60 字的櫃檯商家顯示名稱。');
  if (msg.includes('MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY'))
    return new PlatformError(409,'MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY','來源商家的櫃檯入口或可接收通知的人員尚未就緒。');
  if (msg.includes('MERCHANT_SHARED_FRONTDESK_SELF'))
    return new PlatformError(409,'MERCHANT_SHARED_FRONTDESK_SELF','此商家已被指定為共用來源，不能選用共用通知。');
  if (msg.includes('PLATFORM_ROOT_REQUIRED'))
    return new PlatformError(403,'PLATFORM_ROOT_REQUIRED','只有總管理員可以設定共用櫃檯。');
  if (msg.includes('SHARED_FRONTDESK_STORE_NOT_OPTED_IN'))
    return new PlatformError(409,'SHARED_FRONTDESK_STORE_NOT_OPTED_IN','請先由商家選擇啟用共用櫃檯。');
  if (msg.includes('SHARED_FRONTDESK_STORE_FORBIDDEN') || msg.includes('SHARED_FRONTDESK_STAFF_NOT_APPROVED'))
    return new PlatformError(403,'SHARED_FRONTDESK_FORBIDDEN','商家尚未共用此功能，或櫃檯人員尚未核准。');
  if (msg.includes('SHARED_FRONTDESK_STAFF_NOT_FOUND'))
    return new PlatformError(404,'SHARED_FRONTDESK_STAFF_NOT_FOUND','找不到該筆共用櫃檯申請。');
  if (msg.includes('FRONTDESK_SHARED_OPS_OWNER_REQUIRED'))
    return new PlatformError(403,'FRONTDESK_SHARED_OPS_OWNER_REQUIRED','僅商家擁有者可選擇共用櫃檯。');
  return frontdeskDatabaseError(error);
}
export async function sharedFrontdeskRoot({db,actor,body}) {
  if (!sharedFrontdeskRootAction(body.action) || body.business!==undefined) throw invalid();
  const action=body.action.slice(rootPrefix.length);
  const input={};
  if (action!=='get' && action!=='source.get') {
    if (typeof body.requestId!=='string' || !uuid.test(body.requestId) ||
        !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion<0) throw invalid();
    Object.assign(input,{requestId:body.requestId,expectedVersion:body.expectedVersion});
    if (action==='source.save' && body.tenantId!==null &&
        (typeof body.tenantId!=='string'||!uuid.test(body.tenantId))) throw invalid();
    for (const key of fields[action]) if (Object.hasOwn(body,key)) input[key]=body[key];
  }
  const source=action.startsWith('source.');
  const result=await db.rpc(source?'platform_root_merchant_frontdesk_shared_source':'platform_root_shared_frontdesk',
    {p_actor:actor,p_action:source?action.slice(7):action,p_body:input});
  if (result.error) throw sharedError(result.error);
  return result.data;
}
export async function sharedFrontdeskMerchant({db,actor,issuedAt,tenant,body,allowClosedSource=false}) {
  const closedSource=allowClosedSource===true&&typeof body.action==='string'&&body.action.startsWith(merchantPrefix+'source.');
  if (!sharedFrontdeskMerchantAction(body.action) || !tenant?.id || !tenant.capabilities?.dataPlaneVerified ||
      (!closedSource&&(tenant.features?.booking!==true || tenant.features?.frontdesk!==true)))
    throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開通櫃檯。');
  const action=body.action.slice(merchantPrefix.length);
  const source=action.startsWith('source.');
  const operation=source?action.slice(7):action;
  // Source selection (not the independent operations consent) uses the same
  // atomic DB authorization as merchant frontdesk settings.
  if (!source && actor!==tenant.ownerLineUserId) {
    if (operation==='get') return {canManage:false};
    throw new PlatformError(403,'FRONTDESK_SHARED_OPS_OWNER_REQUIRED','僅商家擁有者可選擇共用櫃檯。');
  }
  const saveLabel=operation==='label.save';
  if(saveLabel&&(!Number.isSafeInteger(body.sourceVersion)||body.sourceVersion<1||body.sourceVersion>2147483647))throw invalid();
  if (operation==='save' && (typeof body.enabled!=='boolean'||
      (source&&body.enabled&&(!Number.isSafeInteger(body.sourceVersion)||body.sourceVersion<1)))) throw invalid();
  const displayName=typeof body.displayName==='string'?body.displayName.trim():'';
  if(source&&(operation==='save'||saveLabel)){
    if(!Number.isSafeInteger(body.displayNameVersion)||body.displayNameVersion<0||body.displayNameVersion>2147483647)throw invalid();
    if((body.enabled||saveLabel)&&(!displayName||Array.from(displayName).length>60||/[\u0000-\u001f\u007f-\u009f]/u.test(displayName)))
      throw new PlatformError(400,'MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID','請輸入 1 至 60 字的櫃檯商家顯示名稱。');
  }
  const result=await db.rpc(source?'platform_merchant_frontdesk_labeled_choice':'platform_shared_frontdesk_merchant_consent',{
    p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action:operation,p_enabled:operation==='save'?body.enabled:null,
    ...(source?{p_source_version:(saveLabel||(operation==='save'&&body.enabled))?body.sourceVersion:null,
      p_display_name:(saveLabel||(operation==='save'&&body.enabled))?displayName:null,
      p_display_name_version:(operation==='save'||saveLabel)?body.displayNameVersion:null}:{}),
  });
  if (result.error) throw sharedError(result.error);
  return {canManage:true,...result.data};
}
