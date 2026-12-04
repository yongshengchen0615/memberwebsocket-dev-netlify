import { PlatformError } from './platform-policy.mjs';
import { frontdeskDatabaseError } from './frontdesk-handler.mjs';

const rootActions = new Set(['get','portal.save','store.save','staff.review','grant.save','rejection-policy.save']);
const rootPrefix = 'platform.root.frontdesk-shared.';
const merchantPrefix = 'platform.frontdesk.shared-ops.';
export const sharedFrontdeskRootAction = action => typeof action==='string' && action.startsWith(rootPrefix) && rootActions.has(action.slice(rootPrefix.length));
export const sharedFrontdeskMerchantAction = action => action===merchantPrefix+'get'||action===merchantPrefix+'save';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const invalid = () => new PlatformError(400,'PLATFORM_INVALID_INPUT','請檢查共用櫃檯設定欄位。');
const fields = {
  'portal.save':['loginChannelId','liffId','enabled'],
  'store.save':['tenantId','enabled','shareStaffRoster','shareRejectionPolicy','allowConfirm','allowReject','allowNotify'],
  'staff.review':['staffId','status','staffVersion'],
  'grant.save':['tenantId','staffId','canReview','canNotify'],
  'rejection-policy.save':['rejectionPolicy'],
};
function sharedError(error) {
  const msg=String(error?.message??'');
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
  if (action!=='get') {
    if (typeof body.requestId!=='string' || !uuid.test(body.requestId) ||
        !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion<0) throw invalid();
    Object.assign(input,{requestId:body.requestId,expectedVersion:body.expectedVersion});
    for (const key of fields[action]) if (Object.hasOwn(body,key)) input[key]=body[key];
  }
  const result=await db.rpc('platform_root_shared_frontdesk',{p_actor:actor,p_action:action,p_body:input});
  if (result.error) throw sharedError(result.error);
  return result.data;
}
export async function sharedFrontdeskMerchant({db,actor,issuedAt,tenant,body}) {
  if (!sharedFrontdeskMerchantAction(body.action) || !tenant?.id ||
      !tenant.capabilities?.dataPlaneVerified || tenant.features?.booking!==true || tenant.features?.frontdesk!==true)
    throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開通櫃檯。');
  const action=body.action.slice(merchantPrefix.length);
  if (actor!==tenant.ownerLineUserId) {
    if (action==='get') return {canManage:false};
    throw new PlatformError(403,'FRONTDESK_SHARED_OPS_OWNER_REQUIRED','僅商家擁有者可選擇共用櫃檯。');
  }
  if (action==='save' && typeof body.enabled!=='boolean') throw invalid();
  const result=await db.rpc('platform_shared_frontdesk_merchant_consent',{
    p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt,p_action:action,p_enabled:action==='save'?body.enabled:null,
  });
  if (result.error) throw sharedError(result.error);
  return {canManage:true,...result.data};
}
