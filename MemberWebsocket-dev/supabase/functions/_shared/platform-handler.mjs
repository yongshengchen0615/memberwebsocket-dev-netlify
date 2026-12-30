import { membershipRewardsEnabled, membershipRewardInput, membershipRewardResult } from './membership-reward-settings.mjs';
import { readMerchantForwardingUsage } from './merchant-forwarding-usage.mjs';
import { directFrontdeskCancellationEnabled } from './frontdesk-cancellation-mode.mjs';
import { validRelayDestination } from './mobilerun-route-input.mjs';
import { recognitionSettings, recognitionWindows } from './mobilerun-hourly-policy.mjs';
import { validBookingCopyDate } from "./admin-booking-day-page.mjs";
import { businessResponse } from './business-policy.mjs';
import { validScopedLeaveCalendar } from './technician-leave-calendar.mjs';
import { nativeBookingReads, nativeBookingWrites, nativeBookingInput, validDesignationList, nativeCatalogReads, nativeCatalogWrites, nativeCatalogInput } from './native-booking-settings.mjs';
import { nativeOfferInput, nativeOfferOutput, nativeOfferReads, nativeOfferWrites, nativeFixedInput, nativeFixedOutput, nativeFixedReads, nativeFixedWrites } from './native-offer-settings.mjs';
import { adminPointSettingsClient } from './admin-point-settings.mjs';
import { bookingPriceOptions, pricePublishTime } from './booking-price-publishing.mjs';
import { normalizeAdminPhoneRosterPeople } from './admin-phone-roster.mjs';
import { validOperatorActionGrants } from './merchant-operator-policy.mjs';
import { featureLineReady } from './merchant-onboarding.mjs';
import { lineTokenAudienceHint, verifyMerchantAdminIdToken, canonicalMerchantAdminEndpoint } from './platform-auth.mjs';
import { CLIENT_VERSION_SURFACES, FEATURES, PlatformError, publicTenant, validateTenant } from './platform-policy.mjs';
import { normalizeEntitlements } from './platform-entitlements.mjs';
import { normalizePortalIdlePolicy } from './portal-idle-policy.mjs';
import { verifyPortalIdle } from './portal-idle-session.mjs';
import { payloadHash, sealCredentials, openCredentials } from './platform-crypto.mjs';
import { assertTenantIdentity, normalizeExpiry } from './tenant-access.mjs';
import { validateNotificationRoute, verifyNotificationToken } from './notification-routes.mjs';
import { isTechnicianAdminAction, technicianAdmin } from './technician-admin.mjs';
import { technicianDatabaseError, technicianSetupInput } from './technician-handler.mjs';
import { rootFrontdeskDefault } from './frontdesk-default.mjs';
import { sharedFrontdeskRootAction, sharedFrontdeskMerchantAction, sharedFrontdeskRoot, sharedFrontdeskMerchant } from './shared-frontdesk-platform.mjs';
import { frontdeskAdmin } from './frontdesk-admin.mjs';
import { normalizeRejectionSettings } from './frontdesk-rejection-settings.mjs';
import { checkLineWebhook, lineWebhookEndpoint } from './line-webhook-diagnostics.mjs';
import { memberOaGuidance } from './member-oa-registration-gate.mjs';
import { inspectMemberOaOwnership } from './member-oa-ownership.mjs';
import { readRequestBytes, RequestIngressError } from './request-ingress.mjs';
const merchantGrantFeatures=new Set(['membership','points','events','calendar','booking','frontdesk','integrations','testing','usage']);
const workbenchTokenPattern=/^[a-f0-9]{64}$/;
const issueWorkbenchToken=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),v=>v.toString(16).padStart(2,'0')).join('');
const validWorkbenchTarget=body=>typeof body.business==='string'&&body.business.length>=3&&body.business.length<=40
  &&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business)&&['admin','frontdesk'].includes(body.surface);
const nativePointsWrites=new Set(['admin.pointcards.save','admin.pointcards.archive','admin.pointcards.reorder',
  'admin.pointcards.delete','admin.tickets.save','admin.tickets.delete']);
const nativeId=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(x);
const nativeDate=x=>typeof x==='string'&&x.length<=40&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(x)&&Number.isFinite(Date.parse(x));
const nativeFields=(value,names)=>Object.fromEntries(names.map(key=>[key,value[key]]));
const record=x=>x&&typeof x==='object'&&!Array.isArray(x);
function nativePointsDto(data) {
  if (!['cardRows','rewardRows','templateRows','bookingServices'].every(key=>Array.isArray(data?.[key])))
    throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法確認集點卡設定資料。');
  const projected=adminPointSettingsClient(data);
  return {...projected,bookingServices:data.bookingServices,
    bookingServiceTypes:[...new Set(data.bookingServices.map(row=>row.serviceType).filter(Boolean))],
    stats:{activeCardCount:projected.cards.filter(row=>row.status==='active'&&!row.expired).length}};
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const correctionVersion=x=>nativeDate(x)&&validBookingCopyDate(x.slice(0,10))&&
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(x);
const correctionSubMillis=value=>(/\.(\d{1,6})/.exec(value)?.[1]||'').padEnd(6,'0').slice(3);
const sameCorrectionVersion=(left,right)=>Date.parse(left)===Date.parse(right)&&
  correctionSubMillis(left)===correctionSubMillis(right);
// Compare against the bounded, database-generated quote; JSON object ordering
// can change in transport, but item ordering remains part of the quote.
const matchesCorrectionQuote=(server,client)=>{
  if(server===client)return true;
  if(Array.isArray(server))return Array.isArray(client)&&server.length===client.length&&
    server.every((item,index)=>matchesCorrectionQuote(item,client[index]));
  if(!record(server)||!record(client))return false;
  const keys=Object.keys(server);
  return keys.length===Object.keys(client).length&&
    keys.every(key=>Object.hasOwn(client,key)&&matchesCorrectionQuote(server[key],client[key]));
};
const correctionQuoteKeys=new Set(['before','after','serviceMinutesDelta','pointDeltas','friendBookingBonusMinutesDelta','companionBookingBonusMinutesDelta','alreadyApplied']);
const validCorrectionQuote=value=>record(value)&&Object.keys(value).every(key=>correctionQuoteKeys.has(key))&&
  [value.before,value.after].every(row=>record(row)&&Number.isSafeInteger(row.serviceMinutes)&&
    row.serviceMinutes>=0&&Array.isArray(row.rewards)&&Array.isArray(row.friendRewards)&&Number.isSafeInteger(row.friendRewardMinutes))&&
  value.serviceMinutesDelta===value.after.serviceMinutes-value.before.serviceMinutes&&
  Array.isArray(value.pointDeltas)&&value.pointDeltas.every(row=>record(row)&&typeof row.memberId==='string'&&uuid.test(row.memberId)&&
    typeof row.pointCardId==='string'&&uuid.test(row.pointCardId)&&typeof row.cardTitle==='string'&&Number.isSafeInteger(row.delta))&&
  (value.friendBookingBonusMinutesDelta===undefined||Number.isSafeInteger(value.friendBookingBonusMinutesDelta))&&
  (value.companionBookingBonusMinutesDelta===undefined||Number.isSafeInteger(value.companionBookingBonusMinutesDelta))&&
  (value.alreadyApplied===undefined||value.alreadyApplied===true);
const SQL_ERRORS = {
  MESSAGE_PRESET_NOT_AVAILABLE:[400,'選擇的預設訊息目前無法使用。'],
  CORRECTION_CONTEXT_REQUIRED:[409,'原訂單的獎勵技師紀錄無法唯一確認，不能安全補正，請先核對歷史資料。'],
  CORRECTION_REASON_REQUIRED:[400,'請填寫更正原因。'],
  CORRECTION_PREVIEW_STALE:[409,'補正差額已變更，請重新預覽後確認。'],
  BOOKING_COMPLETION_REQUIRES_SETTLEMENT:[409,'找不到原始結算，無法補正。'],
  INVALID_REQUEST_ID:[400,'操作編號不正確，請重新開啟訂單。'],
  REQUEST_ID_CONFLICT:[409,'這個操作編號已用於其他更正，請重新載入。'],
  INVALID_SERVICE_TIME_BALANCE:[409,'更正後的服務時數不足，無法扣回。'],

  INVALID_BOOKING_BENEFITS:[400,'預約票券資料格式不正確。'],
  BOOKING_BENEFIT_NOT_AVAILABLE:[409,'其中一項預約優惠目前已不可使用，請更新預約後再試。'],
  BOOKING_BENEFIT_LOCATION_REQUIRED:[409,'其中一張票券需要定位核銷，無法綁定至預約。'],
  BOOKING_BENEFIT_ALREADY_RESERVED:[409,'其中一張票券已被另一筆預約選用。'],
  POINT_TICKET_INSUFFICIENT_POINTS:[409,'會員目前可用點數不足，請減少選用票券。'],
  INSUFFICIENT_POINTS:[409,'會員目前的可用點數不足，無法扣回。'],
  POINT_TICKET_DAILY_LIMIT_REACHED:[409,'此日集點卡票券張數已達上限。'],
  EVENT_TICKET_DAILY_LIMIT_REACHED:[409,'此日活動票券張數已達上限。'],
  TICKET_BATCH_LIMIT_EXCEEDED:[409,'選用的集點卡票券超過每日上限。'],
  BOOKING_SERVICE_CONFLICT:[409,'這個預約項目已變更，請重新載入。'],
  BOOKING_SERVICE_PRICE_DRAFT_IN_USE:[409,'請先撤回這個預約項目的預存調價，再移除項目。'],
  FRONTDESK_SHARE_UNAVAILABLE:[409,'無法選用此商家的共用通知，請確認來源仍開放且已授權。'],
  FRONTDESK_DEFAULT_NOT_CONFIGURED:[409,'總管理員尚未開啟預設櫃檯通知。'],
  FRONTDESK_SHARED_SOURCE_REQUIRES_CUSTOM:[409,'共用櫃檯的來源商家必須使用自己的櫃檯通知。'],
  FRONTDESK_LINE_DRAFT_CONFLICT:[409,'櫃檯原 LINE 設定已變更，請重新確認預存內容後再開通。'],
  FRONTDESK_PREFERENCE_DRAFT_CONFLICT:[409,'櫃檯原設定已變更，請重新確認預存內容後再開通。'],
  TECHNICIAN_VACATION_DRAFT_CONFLICT:[409,'有預存休假日期已過期或正式休假已變更，請先撤回預存休假設定再開通。'],
  TECHNICIAN_SCHEDULE_DRAFT_CONFLICT:[409,'預存班表的原設定已變更，請確認班表後再開通。'],
  TECHNICIAN_LEAVE_DRAFT_CONFLICT:[409,'預存排休設定的原版本已變更，請重新確認並儲存後再開通。'],
  BOOKING_PRICE_DRAFT_INVALID_TIME:[409,'有預存調價的生效時間已過或超出商家有效期限，請先改期或撤回。'],
  BOOKING_SERVICE_IN_USE:[409,'票券、集點卡或會員活動仍使用這個預約項目，不能移除。'],
  BOOKING_SERVICE_TYPE_IN_USE:[409,'仍有預約項目使用此類型，不能移除。'],
  DUPLICATE_SERVICE_TYPE:[409,'已有相同名稱的項目類型。'],
  BOOKING_REWARD_POINT_CARD_UNAVAILABLE:[409,'此集點卡未啟用或已過期。'],
  BOOKING_SERVICE_TYPE_INVALID:[400,'找不到指定的項目類型。'],
  BOOKING_SERVICE_NOT_FOUND:[404,'找不到指定的預約項目。'],
  INVALID_BOOKING_SLOT:[400,'調整後的結束時間超出可用時段。'],
  INVALID_BOOKING_DURATION:[400,'調整後的服務時間不正確。'],
  BOOKING_ADD_ON_REQUIRES_COMPANION:[400,'加購項目不能單獨使用，請至少選擇一個一般項目。'],
  BOOKING_SYSTEM_SERVICE_IMMUTABLE:[409,'店內固定服務不可手動修改。'],
  INVALID_BOOKING_ITEMS:[400,'請確認服務項目。'],
  INVALID_BOOKING_QUANTITY:[400,'每個服務項目的數量只能是 1 或 2。'],
  DUPLICATE_BOOKING_SERVICE:[400,'同一個服務項目只能選擇一次。'],
  BOOKING_REDEEMED_BENEFIT_SERVICE_REQUIRED:[409,'調整後的服務不符合這筆預約已使用的優惠。'],
  BOOKING_BENEFIT_SERVICE_REQUIRED:[409,'調整後的服務不符合這筆預約已選用的優惠。'],
  BOOKING_NOT_EDITABLE:[409,'目前狀態無法改派技師。'],
  BOOKING_SLOT_TAKEN:[409,'所選技師在這個時段已有預約。'],
  BOOKING_PRIMARY_TECHNICIAN_REQUIRED:[409,'至少一位預約人必須指定活動專屬技師。'],
  BOOKING_ACTIVITY_EXCLUSIVE_INVALID:[400,'活動專屬技師必須是此商家已啟用的技師。'],
  INVALID_BOOKING_PARTICIPANTS:[400,'請重新確認每位預約人的技師。'],
  INVALID_BOOKING_TECHNICIAN:[400,'所選技師目前不適用。'],
  BOOKING_TECHNICIAN_NOT_FOUND:[404,'找不到指定技師，請重新選擇。'],
  BOOKING_TECHNICIAN_DISABLED:[409,'指定技師已停用，請重新選擇。'],
  BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED:[409,'指定技師無法提供這筆預約的服務。'],
  BOOKING_FEMALE_TECHNICIAN_REQUIRED:[409,'這個服務需指定女技師。'],
  BOOKING_PARTICIPANT_GENDER_REQUIRED:[409,'此服務需要有預約人的性別資料。'],
  RECEIPT_NOT_FOUND:[404,'找不到這筆收據。'],
  RECEIPT_NOT_PENDING:[409,'這筆快照已處理或不在待審狀態。'],
  INVALID_BOOKING_TRANSITION:[409,'目前預約狀態不能取消，請重新載入。'],
  BOOKING_NO_SHOW_TOO_EARLY:[409,'超過預約時間與適用寬限時間後才能標記爽約。'],
  BOOKING_NO_SHOW_NOT_ALLOWED:[409,'只有未進入快照審核的待確認或已確認預約可標記。'],
  BOOKING_NOT_FOUND:[404,'找不到這筆預約。'],
  CANCELLATION_NOT_PENDING:[409,'這筆預約目前沒有待確認的取消申請。'],
  INVALID_CANCELLATION_DECISION:[400,'請確認要取消或保留原預約。'],
  BOOKING_CONFLICT:[409,'預約已更新，請重新載入後再確認。'],
  BOOKING_MODIFICATION_REVIEW_REQUIRED:[409,'這筆是修改預約申請，不能使用一般預約的拒絕流程。'],
  BOOKING_REJECTION_REASON_REQUIRED:[400,'請重新選擇此商家目前可用的拒絕原因。'],
  BOOKING_CANCELLATION_PENDING:[409,'這筆預約已有待確認的取消申請，請先完成取消審核。'],
  BOOKING_SETTINGS_CONFLICT:[409,'預約設定已由其他管理員變更，請重新載入。'],
  BOOKING_SETTINGS_MISSING:[503,'此商家的預約設定尚未完成。'],
  INVALID_WORK_HOURS:[400,'請確認工作開始及結束時間。'],
  WORKBENCH_POINT_CARD_HISTORY:[409,'這張集點卡已有會員使用紀錄，請改用封存以保留紀錄。'],
  WORKBENCH_POINT_CARD_IN_USE:[409,'請先移除預約項目的集點設定，或改用封存。'],
  POINT_CARD_NOT_FOUND:[404,'找不到指定集點卡。'],
  TICKET_TEMPLATE_DELETE_NOT_FOUND:[404,'找不到指定票券模板。'],
  TICKET_TEMPLATE_IN_USE:[409,'這張票券仍在集點卡的兌換節點中使用。'],
  WORKBENCH_SESSION_INVALID:[401,'工作台登入已失效，請從總管理端重新開啟。'],
  EVENT_TICKET_TYPE_DISABLED:[403,'此商家未開放這個活動票券類型。'],
  event_tickets_one_active_referral_idx:[409,'請先封存目前啟用的邀請優惠券。'],
  event_tickets_one_active_membership_join_idx:[409,'請先封存目前啟用的加入會員券。'],
  PLATFORM_LOTTERY_DISABLED:[403,'此商家未啟用集點卡抽獎券。'],
  PLATFORM_QUOTA_EXCEEDED:[409,'已達此商家可啟用的數量上限。'],
  LINE_CHANNEL_IN_USE:[409,'此 Messaging API Channel 已綁定其他商家。'],
  LINE_DESTINATION_IN_USE:[409,'此官方帳號已綁定其他 Messaging API Channel，請確認 Channel 設定。'],
  LINE_WEBHOOK_STALE:[409,'LINE 設定已變更，請重新載入並檢查連線。'],
  MERCHANT_SETTING_FORBIDDEN:[403,'此帳號尚未取得此商家的設定權限。'],
  BUSINESS_FORBIDDEN:[403,'此 LINE 帳號沒有此商家的授權，或授權已停用。'],
  MERCHANT_SHARED_FRONTDESK_SOURCE_NOT_READY:[409,'來源商家的櫃檯入口或通知人員尚未就緒。'],
  MERCHANT_SHARED_FRONTDESK_SELF:[409,'共用來源商家不能選用自己。'],
  MERCHANT_SHARED_FRONTDESK_DISPLAY_NAME_INVALID:[400,'請填寫 1 至 60 字的櫃檯顯示名稱。'],
  MEMBERSHIP_TIER_DISABLED:[403,'此商家未啟用會員階級。'],
  INVALID_TIER_SETTINGS:[400,'請確認四種會員階級的門檻與卡面樣式。'],
  INVALID_TIER_PRIVILEGES:[400,'請確認會員階級特權的有效範圍。'],
  TERMS_IMMUTABLE:[409,'只可以修改尚未啟用的條款草稿。'],
  TERMS_NOT_EFFECTIVE:[409,'只可啟用必讀且已到生效時間的條款。'],
  FRONTDESK_TOKEN_REQUIRED:[400,'請提供有效的櫃檯官方帳號 Token。'],
  FRONTDESK_UNAVAILABLE:[403,'此商家的櫃檯設定尚未開放或已停用。'],
  PLATFORM_ADMIN_REQUIRED:[403,'僅總管理員可管理商家。'], PLATFORM_ROOT_LINE_MANAGED:[403,'管理端登入與通知由總管理員管理。'], PLATFORM_CONFLICT:[409,'資料已更新，請重新載入後再試。'],
  PLATFORM_QUALIFICATION_SUSPENDED:[403,'管理員資格已停權，請聯絡總管理員。'],
  PLATFORM_QUALIFICATION_REQUIRED:[403,'請先取得一般管理員資格。'],
  PLATFORM_BUSINESS_SELECTION_REQUIRED:[409,'請先選擇要管理的商家。'],
  PLATFORM_MERCHANT_API_REQUIRED:[409,'請使用新版商家申請流程。'],
  TENANT_REAUTH_REQUIRED:[401,'使用資格曾被停用，請重新使用 LINE 登入。'],
  PLATFORM_QUALIFICATION_NOT_FOUND:[404,'找不到管理員資格申請。'],
  PLATFORM_QUALIFICATION_TRANSITION:[409,'目前資格狀態不允許此操作，請重新載入。'],
  PLATFORM_QUALIFICATION_PROTECTED:[403,'不能移除自己的資格或最高管理員資格。'],
  PLATFORM_QUALIFICATION_MERCHANT_LINKED:[409,'此管理員仍有名下商家或待審商家申請。請先處理商家管理權或申請，再移除資格。'],
  POINT_CARD_NOT_AVAILABLE:[409,'這張集點卡目前無法使用。'],
  PLATFORM_CALENDAR_GRANT_REQUIRED:[403,'這次發放包含活動加碼，此商家尚未開通會員活動。'],
  PLATFORM_MEMBER_GRANT_INACTIVE:[409,'這位會員目前已停用，無法發放。'],
  PLATFORM_MEMBER_NOT_FOUND:[404,'找不到指定會員。'],
  PLATFORM_DIRECT_EVENT_TICKET_NOT_FOUND:[404,'找不到這間商家的活動票券。'],
  PLATFORM_DIRECT_EVENT_TICKET_CLOSED:[409,'這張活動票券目前未開放發放。'],
  CONFIRMATION_MISMATCH:[400,'會員編號不符，尚未開始移除。'],
  REMOVAL_STORAGE_PENDING:[503,'會員已停用，私人檔案尚未清除，請重試移除。'],
  PLATFORM_MEMBER_REMOVAL_IN_PROGRESS:[409,'此會員資料正在移除，無法重新啟用。'],
  PLATFORM_FEATURE_DISABLED:[403,'此功能尚未核准。'], PLATFORM_RESUME_NOT_READY:[409,'商家尚未完成開通，無法復權。'], TENANT_EXPIRED:[403,'使用期限已到，請聯絡總管理員。'],
  FEATURE_DISABLED:[403,'這次結算所需的會員或票券功能尚未開通。'],
  PLATFORM_DUPLICATE_SLUG:[409,'商家代碼已被使用。'], PLATFORM_REQUEST_CONFLICT:[409,'這個操作識別碼已用於其他內容。'],
  RELAY_CONFIG_CONFLICT:[409,'聊天室或轉傳額度已有變動，請重新載入再儲存。'],
  RELAY_QUOTA_INVALID:[400,'請輸入有效的轉傳點數。'],
  RELAY_QUOTA_BELOW_RESERVED:[409,'設定點數不可少於正在保留或送出中的點數。'],
  RELAY_QUOTA_RESERVATION_MISSING:[409,'轉傳點數保留狀態不明，請重新讀取。'],
  RELAY_ROUTE_CHANGED:[409,'聊天室名單已有變動，請重新讀取設定。'],
  RELAY_CONTACT_GRANTS_REQUIRED:[409,'請先確認每個聊天室有有效的收件授權。'],
  RELAY_UNSUPPORTED_SHOP:[409,'此商家目前無法切換轉傳。'],
  RELAY_BOOKING_SCHEMA_NOT_READY:[409,'商家預約資料尚未準備好，無法開通轉傳。'],
  RELAY_REPLY_INVALID:[400,'請確認聊天室與檢查分鐘數。'],
  RELAY_ROUTE_INVALID:[400,'請確認轉傳模式與查詢條件。'],
  RELAY_DESTINATIONS_INVALID:[400,'請輸入不重複且不超過 120 個字的聊天室名稱。'],
  PLATFORM_TENANT_NOT_FOUND:[404,'找不到商家。'], PLATFORM_PROVISIONING_REQUIRED:[409,'商家尚未完成獨立資料環境驗證。'],
  PLATFORM_SUPABASE_ONLY_APPROVAL:[403,'此權限只能由負責系統維護的授權管理者調整，無法在此頁操作。'],
  PLATFORM_ROOT_REQUIRED:[403,'只有最高管理員可以核准或撤銷 Platform 管理權。'],
  PLATFORM_SELF_OR_ROOT_REVIEW_FORBIDDEN:[403,'不可核准自己或變更最高管理員權限。'],
  PLATFORM_ACCESS_REQUEST_NOT_FOUND:[404,'找不到待審核的 Platform 管理員登入紀錄。'],
  PLATFORM_INVALID_ACCESS_REVIEW:[400,'權限核准資料不正確。'],
  PLATFORM_INVALID_ACCESS_IDENTITY:[400,'LINE 身分資料格式不正確。'],
  PLATFORM_INVALID_ENTITLEMENTS:[400,'功能配額設定不完整或格式不正確。'],
  PLATFORM_SHARED_LOGIN_PINNED_CHANNEL:[409,'無法確認商家登入設定，請重新整理後再試。'],
  PLATFORM_SHARED_LOGIN_INVALID_CHANNEL:[400,'商家管理端 Login Channel 或 LIFF ID 格式不正確。'],
  NOTIFICATION_BINDING_EXPIRED:[410,'通知收件者驗證已過期，請重新開始。'],
  NOTIFICATION_BINDING_CONFLICT:[409,'此驗證已經由另一個 LINE 身分使用。'],
  NOTIFICATION_BINDING_NOT_VERIFIED:[409,'通知 LINE 身分尚未驗證，或驗證已過期。'],
  NOTIFICATION_BINDING_STALE:[409,'通知 Channel 已變更，請重新綁定。'],
  NOTIFICATION_NOT_CONFIGURED:[409,'請先儲存通知 Channel 及收件者驗證入口。'],
  PLATFORM_REMOVAL_CONFIRMATION:[400,'輸入的商家代碼不符，未執行移除。'],
  PLATFORM_REMOVAL_IN_PROGRESS:[409,'此商家正在移除，請完成移除，不可復權。'],
  EMPTY_GRANT:[400,'所選項目不會發放點數或服務時間。'],
  INVALID_POINT_AMOUNT:[400,'每張集點卡的點數不得超過 100 點。'],
  SERVICE_COMPANION_REQUIRED:[400,'此加購項目需搭配主服務。'],
  INVALID_SERVICE_MINUTES:[400,'總服務時間須介於 1–1440 分鐘。'],
  SERVICE_NOT_AVAILABLE:[409,'服務項目已變更，請重新選擇。'],
  BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED:[409,'會員已停用，請先確認是否不發放會員獎勵。'],
  BOOKING_DISABLED_MEMBER_STATE_CHANGED:[409,'會員狀態已變更，請重新檢視預約。'],
  RECEIPT_AWAITING_REVIEW_REQUIRED:[409,'收據狀態已變更，請重新載入。'],
  MEMBERSHIP_REQUIRED:[409,'會員目前無法結算，請核對會員狀態。'],
  INVALID_SERVICE_ITEMS:[400,'請確認服務項目與數量。'],
  SERVICE_GRANT_PREVIEW_STALE:[409,'服務項目或集點規則已變更，請重新預覽。'],
  PLATFORM_APPLICATION_NOT_REJECTED:[409,'只能移除未通過的商家申請。'],
  PLATFORM_REMOVAL_SCOPE_INVALID:[409,'資料歸屬無法安全確認，已停止移除。'],
  PLATFORM_INVALID_INPUT:[400,'商家資料格式不正確。'], PLATFORM_APPLICATION_NOT_FOUND:[404,'找不到管理員申請。'], PLATFORM_APPLICATION_REVIEWED:[409,'申請已完成審核。'], PLATFORM_APPLICATION_NOT_APPROVED:[403,'申請尚未通過審核。'], PLATFORM_CREDENTIALS_REQUIRED:[400,'請完整設定 LINE 通知憑證。'], PLATFORM_IMMUTABLE_IDENTITY:[409,'已建立商家的代碼與管理員身分不可直接更換。'],
};
export function databaseError(error) {
  for (const [code,[status,message]] of Object.entries(SQL_ERRORS)) if (String(error?.message || '').includes(code)) return new PlatformError(status,code,message);
  return new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法儲存或讀取商家設定。');
}
// Compatible with legacy eight-feature clients; a missing new grant is always denied.
const coreFeatures = Object.keys(FEATURES).filter(key => !['frontdesk','technician'].includes(key));
const normalizeGrantInput = value => {
  if(!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).some(key=>!Object.hasOwn(FEATURES,key) || typeof value[key] !== 'boolean')
    || coreFeatures.some(key=>typeof value[key] !== 'boolean'))return null;
  const grants=Object.fromEntries(coreFeatures.map(key=>[key,value[key]]));
  // Old eight-grant database versions stay compatible until the new migration;
  // omitting the ninth grant is still an explicit server-side deny.
  if(value.frontdesk===true)grants.frontdesk=true;
  if(Object.hasOwn(value,'technician'))grants.technician=value.technician;
  return grants;
};
export function createPlatformHandler({ db, verifyIdentity, verifyApplicantIdentity = verifyIdentity, trustedAdminChannelId = async () => null, trustedPlatformChannelId = async () => null, encryptionKey, allowedOrigins, fetchImpl = fetch, publicSupabaseUrl, verifiedMemberOaBindingsJson = '', allowedActions = /** @type {ReadonlySet<string> | null} */ (null), registerNativeSnapshot = /** @type {((tenant: {tenantId:string, features:Record<string,boolean>, entitlements:Record<string,unknown>}, args:Record<string,unknown>, review:Record<string,unknown>)=>Promise<Record<string,unknown>>) | null} */ (null), readNativeReceiptOptions = /** @type {((tenant: {tenantId:string, features:Record<string,boolean>, entitlements:Record<string,unknown>}, receiptId:string)=>Promise<Record<string,unknown>>) | null} */ (null), readNativeReceiptUrl = /** @type {((tenant: {tenantId:string}, input:Record<string,string>)=>Promise<Record<string,unknown>>) | null} */ (null), readNativeReceiptList = /** @type {((tenant: {tenantId:string})=>Promise<Record<string,unknown>>) | null} */ (null), readNativeBookingBenefitCatalog = /** @type {((tenant:{tenantId:string,features:Record<string,boolean>,entitlements:Record<string,unknown>},input:{bookingId:string,expectedUpdatedAt:string,benefits?:Array<{kind:'points'|'event',id:string}>})=>Promise<{booking:Record<string,unknown>,catalog:Record<string,unknown>}>) | null} */ (null), readNativeBookingRecordDetail = /** @type {((tenant:{tenantId:string},input:{bookingId:string,expectedUpdatedAt:string})=>Promise<Record<string,unknown>>) | null} */ (null), readNativeBookingStatusRecords = /** @type {((tenant:{tenantId:string},view:'confirmed'|'completed'|'no_show'|'all')=>Promise<unknown[]>) | null} */ (null), readNativeCancellationRecords = /** @type {((tenant:{tenantId:string},view:'requests'|'history')=>Promise<unknown[]>) | null} */ (null), readNativeBookingDay = /** @type {((tenant: {tenantId:string}, date: string)=>Promise<Record<string,unknown>>) | null} */ (null), nativeMemberProxy = /** @type {typeof import("../booking-api/index.ts").default.nativeMemberProxy | null} */ (null), readNativePhoneSlots = /** @type {((tenant: {tenantId:string}, input: Record<string,unknown>)=>Promise<Record<string,unknown>>) | null} */ (null), registerNativePhoneBooking = /** @type {((args:Record<string,unknown>, quote:Record<string,unknown>)=>Promise<Record<string,unknown>>) | null} */ (null), readNativeGrantNoticePresets = /** @type {((tenant:{tenantId:string})=>Promise<Record<string,unknown>>) | null} */ (null), sendNativeGrantNotice = /** @type {typeof import('../api/index.ts').default.sendNativeGrantNotice | null} */ (null), readNativeMemberWorkspace = /** @type {((tenant: {tenantId:string, features:Record<string,boolean>},action: string, input: Record<string,unknown>)=>Promise<any>) | null} */ (null), readNativeBookingSummary = /** @type {((tenant:{tenantId:string}, includeSnapshots:boolean)=>Promise<{pendingCount:number,accessibleReceiptPendingCount:number,confirmedCount:number}>) | null} */ (null), readNativeSyncRevision = /** @type {((tenant:{tenantId:string, features:Record<string,boolean>, entitlements?:Record<string,unknown>, settingsOnly?:boolean})=>Promise<string>) | null} */ (null), readNativeTodayPoints = /** @type {((tenant:{tenantId:string})=>Promise<number>) | null} */ (null), renderTechnicianReviewNotice = /** @type {typeof import("./technician-review-notice.ts").renderTechnicianReviewNotice | null} */ (null) }) {
  const moduleCredentials = async (current, feature) => {
    const stored=await db.rpc('platform_module_credentials',{p_tenant_id:current.id,p_feature:feature});
    if(stored.error)throw databaseError(stored.error);
    if(stored.data?.envelope || current.moduleLine?.[feature] || !current.credentialsConfigured)return stored;
    // A legacy tenant envelope can be inherited only before this module owns a
    // configuration. Its AES associated data remains the tenant identifier.
    const legacy=await db.rpc('platform_business_credentials',{p_tenant_id:current.id});
    if(legacy.error)throw databaseError(legacy.error);
    return {data:legacy.data?{envelope:legacy.data,scope:'tenant'}:null,error:null};
  };
  return async request => {
    const origin = request.headers.get('Origin');
    const headers = { 'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Vary':'Origin',
      'Access-Control-Allow-Origin':origin && allowedOrigins.has(origin) ? origin : '',
      'Access-Control-Allow-Headers':'content-type, apikey','Access-Control-Allow-Methods':'POST,OPTIONS', 'Access-Control-Max-Age':'86400' };
    const json = (payload,status = 200) => new Response(JSON.stringify(payload),{status,headers});
    let webhookActor;
    try {
      if (origin && !allowedOrigins.has(origin)) throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
      if (request.method === 'OPTIONS') return new Response(null,{status:204,headers});
      if (request.method !== 'POST') throw new PlatformError(405,'METHOD_NOT_ALLOWED','不支援的請求方式。');
      const data = await readRequestBytes(request,32_000);
      let body;
      try { body = JSON.parse(new TextDecoder().decode(data)); }
      catch { throw new PlatformError(400,'INVALID_JSON','請求格式不正確。'); }
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PlatformError(400,'INVALID_JSON','請求格式不正確。');
      if (allowedActions && !allowedActions.has(body.action)) throw new PlatformError(404,'ACTION_NOT_FOUND','預覽端點不支援此操作。');
      if(body.action==='platform.admin-login.public'){
        // Anonymous read exposes only a public LIFF ID, not permissions.
        const limited=await db.rpc('consume_api_rate_limit',{
          p_principal_hash:await payloadHash('global-admin-login:'+String(request.headers.get('x-forwarded-for')||'')),
          p_is_write:false,p_cost:1,p_read_limit:300,p_write_limit:15});
        if(limited.error||!limited.data)throw new PlatformError(429,'RATE_LIMITED','登入設定讀取過於頻繁。');
        const result=await db.rpc('platform_default_admin_login_get');
        if(result.error)throw databaseError(result.error);
        if(!/^\d{10}-[A-Za-z0-9_-]+$/.test(result.data?.adminLiffId||'')
          ||!Number.isSafeInteger(result.data.version)||result.data.version<1)
          throw new PlatformError(503,'LINE_CONFIG_UNAVAILABLE','目前無法確認共用管理端 LIFF。');
        return json({ok:true,data:{adminLiffId:result.data.adminLiffId,version:result.data.version}});
      }
      if(body.action==='platform.business.public'){
        if(typeof body.business!=='string'||!/^[-a-z0-9]{3,40}$/.test(body.business))throw new PlatformError(400,'INVALID_BUSINESS','商家入口格式不正確。');
        const limited=await db.rpc('consume_api_rate_limit',{p_principal_hash:await payloadHash('business-public:'+body.business+':'+(request.headers.get('x-forwarded-for')||'')),p_is_write:false,p_cost:1,p_read_limit:90,p_write_limit:15});
        if(limited.error||!limited.data)throw new PlatformError(429,'RATE_LIMITED','請稍後再試。');
        const result=await db.rpc('platform_business_context',{p_actor:null,p_slug:body.business});
        if(result.error)throw databaseError(result.error);
        if(!result.data)throw new PlatformError(404,'BUSINESS_NOT_FOUND','找不到商家入口。');
        const tenant=publicTenant(result.data);
        if(tenant.expired)throw new PlatformError(403,'TENANT_EXPIRED','使用期限已到，請聯絡總管理員。');
        if(!tenant.capabilities.dataPlaneVerified)throw new PlatformError(403,'TENANT_SUSPENDED','此商家尚未開放或已停用。');
        const module=body.feature && tenant.features[body.feature]===true?tenant.moduleLine?.[body.feature]:null;
        if(body.feature!==undefined && (!Object.hasOwn(FEATURES,body.feature)||tenant.features[body.feature]!==true))throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未開放。');
        return json({ok:true,data:{business:tenant.slug,name:tenant.name,siteTitle:tenant.siteTitle,...(result.data.portal_idle_policy?{portalIdlePolicy:{member:result.data.portal_idle_policy.member??null,admin:result.data.portal_idle_policy.admin??null}}:{}),clientVersionVisibility:tenant.clientVersionVisibility,features:tenant.features,entitlements:tenant.entitlements,
          line:body.feature && featureLineReady(body.feature,{...tenant.line,...module?.line})?{...tenant.line,...module?.line}:tenant.onboarding.configurationComplete?tenant.line:{adminChannelId:tenant.line?.adminChannelId||'',adminLiffId:tenant.line?.adminLiffId||''}}});
      }
      // Anonymous recipient proof carries a five-minute, server-hashed
      // challenge created by an authenticated merchant admin. It can ONLY
      // mark a candidate; the original admin must confirm to activate it.
      if(body.action==='platform.notification-recipient.prove'){
        if(!uuid.test(body.challenge||'')||typeof body.recipientIdToken!=='string'
          || body.recipientIdToken.length<30||body.recipientIdToken.length>10_000)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','通知驗證資料格式不正確。');
        const hash=await payloadHash(body.challenge);
        const limit=await db.rpc('consume_api_rate_limit',{
          p_principal_hash:await payloadHash('recipient-proof:'+hash),
          p_is_write:true,p_cost:1,p_read_limit:5,p_write_limit:10});
        if(limit.error||!limit.data)throw new PlatformError(429,'RATE_LIMITED','通知驗證操作過於頻繁。');
        const challenge=await db.rpc('platform_notification_recipient_proof_read',{p_code_hash:hash});
        if(challenge.error)throw databaseError(challenge.error);
        if(!challenge.data)throw new PlatformError(410,'NOTIFICATION_BINDING_EXPIRED','通知綁定已過期，請重新開始。');
        const recipient=await verifyMerchantAdminIdToken({idToken:body.recipientIdToken,fetchImpl},
          challenge.data.loginChannelId);
        const secret=await db.rpc('platform_notification_credentials',{
          p_tenant_id:challenge.data.tenantId,p_feature:'booking'});
        if(secret.error)throw databaseError(secret.error);
        const envelope=secret.data?.admin?.envelope;
        if(!envelope)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','找不到通知官方帳號的授權憑證。');
        const creds=await openCredentials(
          challenge.data.tenantId+':booking:notify:admin',envelope,await encryptionKey());
        await verifyNotificationToken(creds.channelAccessToken,challenge.data.messagingChannelId,fetchImpl);
        let profile;
        try{
          profile=await fetchImpl('https://api.line.me/v2/bot/profile/'+recipient.lineUserId,{
            headers:{Authorization:'Bearer '+creds.channelAccessToken},signal:AbortSignal.timeout(8000)});
        }catch{throw new PlatformError(503,'LINE_NOTIFICATION_UNAVAILABLE','目前無法驗證通知官方帳號好友狀態。');}
        if(!profile.ok)throw new PlatformError(403,'NOTIFICATION_RECIPIENT_UNREACHABLE',
          '請先加入此商家的通知官方帳號好友，並確認未封鎖。');
        const profileData=await profile.json().catch(()=>null);
        if(profileData?.userId!==recipient.lineUserId)
          throw new PlatformError(403,'NOTIFICATION_RECIPIENT_UNREACHABLE','通知收件人身分驗證不一致。');
        const result=await db.rpc('platform_notification_recipient_proof_store',{
          p_code_hash:hash,p_recipient_id:recipient.lineUserId,
          p_messaging_channel_id:challenge.data.messagingChannelId,
          p_login_channel_id:challenge.data.loginChannelId});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{proved:true,message:'通知帳號已驗證，請回管理端完成確認。'}});
      }
      if(body.action==='platform.root.merchant-workbench.exchange'){
        if(!validWorkbenchTarget(body)||(typeof body.handoff!=='string'||!workbenchTokenPattern.test(body.handoff)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新選擇商家與頁面。');
        if(!origin||!allowedOrigins.has(origin))throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
        const limit=await db.rpc('consume_api_rate_limit',{
          p_principal_hash:await payloadHash(['workbench-exchange',origin,request.headers.get('x-forwarded-for')||'']),
          p_is_write:true,p_cost:1,p_read_limit:60,p_write_limit:15,
        });
        if(limit.error)throw databaseError(limit.error);
        if(!limit.data)throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
        const session=issueWorkbenchToken();
        const exchanged=await db.rpc('platform_root_merchant_workbench_exchange',{
          p_slug:body.business,p_surface:body.surface,p_handoff_hash:await payloadHash(['workbench-handoff',origin,body.handoff]),
          p_session_hash:await payloadHash(['workbench-session',origin,session]),
        });
        if(exchanged.error)throw databaseError(exchanged.error);
        return json({ok:true,data:{...exchanged.data,session}});
      }
      if(Object.hasOwn(body,'workbenchSession')){
        // Native root sessions are not LINE tokens or tenant admin grants.
        // No unregistered route may fall through to a different login mode.
        const readDesk=['platform.frontdesk.access','platform.frontdesk.get','platform.frontdesk.notification-source.get','platform.frontdesk.history.list',
          'platform.frontdesk.shared-ops.source.get','platform.frontdesk.shared-ops.get'].includes(body.action);
        const writeDesk=['platform.frontdesk.settings.save','platform.frontdesk.settings.discard','platform.frontdesk.preferences.save','platform.frontdesk.rejection-settings.save',
          'platform.frontdesk.staff.save','platform.frontdesk.staff.batch','platform.frontdesk.staff.delete',
          'platform.frontdesk.notification-share.save','platform.frontdesk.shared-ops.source.save','platform.frontdesk.shared-ops.source.label.save',
          'platform.frontdesk.shared-ops.save'].includes(body.action);
        const pointsRoute=body.action==='admin.pointcards.list'||nativePointsWrites.has(body.action)||
          (body.action==='admin.settings.copy'&&['card','ticket'].includes(body.kind));
        const offerCopy=body.action==='admin.settings.copy'&&['event','fixed'].includes(body.kind);
        const readTechnicianReview=body.action==='platform.technician.get'&&body.includeReviewServices===true;
        const readTechnicianLine=body.action==='platform.technician.get'&&!readTechnicianReview;
        const writeTechnicianLine=body.action==='platform.technician.settings.save';
        const writeRosterProfile=body.action==='admin.booking.resources.technician.save';
        const discardRosterProfile=body.action==='admin.booking.resources.technician.discard-draft';
        const writeTechnicianLifecycle=['platform.technician.roster.unlink','platform.technician.roster.remove','platform.technician.roster.remove-review'].includes(body.action);
        const writeTechnicianReview=['platform.technician.review','platform.technician.roster.create','platform.technician.roster.update'].includes(body.action);
        const readTechnician=readTechnicianLine||['platform.technician.leave-policy.get','platform.technician.availability.get'].includes(body.action);
        const discardTechnicianVacation=body.action==='platform.technician.availability.vacation.discard-draft';
        const writeTechnician=discardTechnicianVacation||writeTechnicianLine||writeTechnicianLifecycle||writeTechnicianReview||['platform.technician.leave-policy.save','platform.technician.availability.schedule.save',
          'platform.technician.availability.vacation.add','platform.technician.availability.vacation.save',
          'platform.technician.availability.vacation.remove','platform.technician.availability.vacation.month-confirm'].includes(body.action);
        const ticketRules=new Map([
          ['admin.pointcard.settings.get',['pointcard-limit','maxTicketsPerRedemption',false]],
          ['admin.pointcard.settings.save',['pointcard-limit','maxTicketsPerRedemption',true]],
          ['admin.event-ticket.settings.get',['event-ticket-limit','maxTicketsPerDay',false]],
          ['admin.event-ticket.settings.save',['event-ticket-limit','maxTicketsPerDay',true]],
          ['admin.ticket-visibility.get',['visibility','visibilityPolicy',false]],
          ['admin.ticket-visibility.save',['visibility','visibilityPolicy',true]],
        ]);
        const ticketRule=ticketRules.get(body.action);
        const readMembership=['admin.members.list','admin.members.presence.list','admin.member-records.list'].includes(body.action);
        const writeMemberStatus=body.action==='admin.member.update';
        const readCancellationQueue=body.action==='admin.booking.cancellation.queue';
        const readRecordDetail=body.action==='admin.booking.record.detail';
        const readCompletedCorrection=body.action==='admin.booking.completed.preview';
        const writeCompletedCorrection=body.action==='admin.booking.completed.correct';
        const readBookingBenefits=body.action==='admin.booking.benefits.list';
        const writeBookingBenefits=body.action==='admin.booking.benefits.update';
        const readStatusRecords=body.action==='admin.booking.status.records';
        const readSentRooms=body.action==='admin.booking.relay.sent-rooms';
        const readCancellationRecords=body.action==='admin.booking.cancellation.records';
        const writeCancellationDecision=body.action==='admin.booking.cancellation.review';
        const bookingEditList=body.action==='admin.booking.participants.edit-list';
        const bookingServiceEdit=body.action==='admin.booking.participants.items.update';
        const bookingServiceRead=body.action==='admin.booking.participants.items.list';
        const bookingTechnicianEdit=body.action==='admin.booking.participants.technicians.update';
        const bookingTechnicianRead=body.action==='admin.booking.participants.technicians.list';
        const readProxy=body.action==='admin.booking.proxy.members'||body.action==='admin.booking.proxy.slots';
        const writeProxy=body.action==='admin.booking.proxy.create';
        const readPhoneSlots=body.action==='admin.booking.phone.slots';
        const writePhoneRegistration=body.action==='admin.booking.phone.create';
        const readBookingDay=body.action==='admin.booking.calendar.day-copy';
        const readPendingBookingConfirmations=body.action==='admin.booking.pending-confirmations';
        const writeBookingReceiptRegister=body.action==='admin.booking.receipt.register';
        const writeBookingReceiptDismiss=body.action==='admin.booking.receipt.dismiss';
        const readBookingReceiptList=body.action==='admin.booking.receipt.list';
        const readBookingReceiptUrl=body.action==='admin.booking.receipt.url';
        const readBookingReceiptOptions=body.action==='admin.booking.receipt.options';
        const readBookingCompletionPreview=body.action==='admin.booking.status.complete.preview';
        const writeBookingCancel=body.action==='admin.booking.status.cancel';
        const writeBookingNoShow=body.action==='admin.booking.status.no-show';
        const writeBookingNoShowRestore=body.action==='admin.booking.status.no-show-restore';
        const writeBookingComplete=body.action==='admin.booking.status.complete';
        const writeBookingConfirm=body.action==='admin.booking.status.update'&&body.status==='confirmed';
        const writeBookingReject=body.action==='admin.booking.status.update'&&body.status==='rejected';
        const readMemberDirectEventTicket=body.action==='admin.member-event-tickets.catalog';
        const writeMemberDirectEventTicket=body.action==='admin.member-event-tickets.issue';
        const writeMemberRemoval=body.action==='admin.member.remove';
        const writeMemberLogout=body.action==='admin.member.force-logout';
        const writeMemberGrant=body.action==='admin.member-grants.add';
        const readServiceGrantCatalog=body.action==='admin.service-grants.catalog';
        const readServiceGrantPreview=body.action==='admin.service-grants.preview';
        const writeServiceGrant=body.action==='admin.service-grants.add';
        const readNoticePresets=body.action==='admin.member-grants.notice-presets';
        const readMembershipRewards=body.action==='admin.membership-rewards.get';
        const writeMembershipRewards=body.action==='admin.membership-rewards.save';
        const readGrantPresets=body.action==='admin.grant-message-presets.list';
        const writeGrantPreset=body.action==='admin.grant-message-presets.save';
        const readModuleLine=body.action==='platform.native-line.get';
        const writeModuleLine=['platform.line.save','platform.notifications.save'].includes(body.action);
        const readClientDisplay=body.action==='platform.client-display.get';
        const writeClientDisplay=body.action==='platform.title.save';
        const readAdmin=body.surface==='admin'&&(readBookingReceiptList||readBookingReceiptUrl||readBookingReceiptOptions||readBookingCompletionPreview||readPhoneSlots||readProxy||bookingEditList||bookingServiceRead||bookingTechnicianRead||readRecordDetail||readCompletedCorrection||readBookingBenefits||readStatusRecords||readSentRooms||readCancellationRecords||readCancellationQueue||readBookingDay||readPendingBookingConfirmations||readMembership||readMemberDirectEventTicket||readNoticePresets||readMembershipRewards||readGrantPresets||readServiceGrantCatalog||readServiceGrantPreview||(ticketRule&&ticketRule[2]===false)||readModuleLine||readClientDisplay||['admin.bootstrap','admin.sync.status','admin.terms.list','admin.pointcards.list'].includes(body.action)||nativeOfferReads.has(body.action)||nativeFixedReads.has(body.action)||nativeBookingReads.has(body.action)||nativeCatalogReads.has(body.action)||readTechnician||readTechnicianReview);
        const writeAdmin=body.surface==='admin'&&(writeBookingReceiptRegister||writeBookingReceiptDismiss||writePhoneRegistration||writeProxy||bookingServiceEdit||bookingTechnicianEdit||writeCancellationDecision||writeCompletedCorrection||writeBookingBenefits||writeBookingCancel||writeBookingNoShow||writeBookingNoShowRestore||writeBookingComplete||writeBookingConfirm||writeBookingReject||writeMemberStatus||writeMemberDirectEventTicket||writeMemberRemoval||writeMemberLogout||writeMemberGrant||writeServiceGrant||writeMembershipRewards||writeGrantPreset||writeRosterProfile||discardRosterProfile||(ticketRule&&ticketRule[2]===true)||writeModuleLine||writeClientDisplay||['admin.member-tiers.save','admin.terms.draft.save','admin.terms.activate'].includes(body.action)
          ||(pointsRoute&&body.action!=='admin.pointcards.list')||nativeOfferWrites.has(body.action)||nativeFixedWrites.has(body.action)||nativeBookingWrites.has(body.action)||nativeCatalogWrites.has(body.action)||offerCopy||writeTechnician);
        const isDesk=body.surface==='frontdesk'&&(readDesk||writeDesk);
        if(!isDesk&&!readAdmin&&!writeAdmin)
          throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
        if(!validWorkbenchTarget(body)||typeof body.workbenchSession!=='string'||
          !workbenchTokenPattern.test(body.workbenchSession))
          throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請從總管理端重新開啟。');
        if(!origin||!allowedOrigins.has(origin))throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
        const digest=await payloadHash(['workbench-session',origin,body.workbenchSession]);
        const result=await db.rpc('platform_root_merchant_workbench_session',{
          p_slug:body.business,p_surface:body.surface,p_session_hash:digest,
        });
        if(result.error)throw databaseError(result.error);
        const tenant=result.data;
        if(tenant?.business!==body.business||!tenant.tenantId||
          (isDesk&&tenant.settingsOnly!==true&&(tenant.features?.booking!==true||tenant.features?.frontdesk!==true)))
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開放櫃檯設定或已停用。');
        const limit=await db.rpc('consume_api_rate_limit',{
          p_principal_hash:await payloadHash(['workbench',tenant.actor,tenant.tenantId]),
          p_is_write:writeDesk||writeAdmin,p_cost:1,p_read_limit:60,p_write_limit:15,
        });
        if(limit.error)throw databaseError(limit.error);
        if(!limit.data)throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
        // A TEST-only root session, not an ordinary admin DTO. The RPC also
        // revalidates the selected merchant workbench before reading room names.
        const rootSentRooms=async(ids=[])=>{
          if(publicSupabaseUrl!=='https://bmwhojszsnxliekkhrka.supabase.co'||tenant.settingsOnly===true||tenant.features?.booking!==true)
            return {revision:null,rooms:{}};
          const result=await db.rpc('platform_root_mobilerun_sent_rooms',{
            p_slug:tenant.business,p_session_hash:digest,p_bookings:ids,
          });
          if(result.error)throw databaseError(result.error);
          if(!result.data||!(result.data.revision===null||typeof result.data.revision==='string')||
            !result.data.rooms||typeof result.data.rooms!=='object'||Array.isArray(result.data.rooms))
            throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取轉傳紀錄。');
          return result.data;
        };
        const rootRelayMarker=()=>rootSentRooms().then(data=>data.revision).catch(()=>null);
        if(readSentRooms){
          const fields=new Set(['action','business','surface','workbenchSession','bookingIds']);
          if(Object.keys(body).some(key=>!fields.has(key))||!Array.isArray(body.bookingIds)||
            body.bookingIds.length<1||body.bookingIds.length>200||body.bookingIds.some(id=>typeof id!=='string'||!uuid.test(id)))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預約轉傳紀錄查詢條件不正確。');
          return json({ok:true,data:await rootSentRooms([...new Set(body.bookingIds)])});
        }
        if(body.action==='admin.sync.status'){
          if(!readNativeSyncRevision||!uuid.test(tenant.tenantId))
            throw new PlatformError(503,'SYNC_UNAVAILABLE','同步服務暫時無法使用。');
          const [revision,relayDeliveryRevision,merchantUsage]=await Promise.all([
            readNativeSyncRevision(tenant),
            rootRelayMarker(),
            readMerchantForwardingUsage({db,verified:true,tenantId:tenant.tenantId,projectUrl:publicSupabaseUrl,expiresAt:tenant.expiresAt}),
          ]);
          return json({ok:true,data:{revision,...(relayDeliveryRevision?{relayDeliveryRevision}:{}),...(merchantUsage===null?{}:{merchantUsage})}});
        }
        if(readAdmin||writeAdmin){
          const snapshotFeatureEnabled=features=>features?.booking===true&&
            ['points','events','calendar'].some(feature=>features[feature]===true);
          const snapshotConfig=async()=>{
            const res=await db.rpc('platform_business_context_v2',{p_actor:null,p_slug:tenant.business});
            if(res.error)throw databaseError(res.error);
            const row=res.data;
            if(!row||row.id!==tenant.tenantId||row.slug!==tenant.business||
              row.runtime_schema!=='business_'+tenant.tenantId.replaceAll('-',''))
              throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家資料範圍已變更。');
            const config=publicTenant(row);
            if(!config.capabilities.dataPlaneVerified||!snapshotFeatureEnabled(config.features))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通快照審核。');
            return {version:config.version,features:config.features,entitlements:config.entitlements};
          };
          if(readCompletedCorrection||writeCompletedCorrection){
            const apply=writeCompletedCorrection;
            const fields=new Set(['action','business','surface','workbenchSession','bookingId','expectedUpdatedAt',
              'requestId','reason','participants',...(apply?['expectedPreview']:[])]);
            if(Object.keys(body).some(key=>!fields.has(key))||typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              !correctionVersion(body.expectedUpdatedAt)||typeof body.requestId!=='string'||!/^[A-Za-z0-9_-]{8,120}$/.test(body.requestId)||
              typeof body.reason!=='string'||!body.reason.trim()||[...body.reason.trim()].length>500||body.reason.includes('\u0000')||
              (apply&&(!validCorrectionQuote(body.expectedPreview)||Object.hasOwn(body.expectedPreview,'alreadyApplied'))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認訂單版本、更正原因和補正預覽。');
            const positions=new Set();
            if(!Array.isArray(body.participants)||body.participants.length<1||body.participants.length>10||
              body.participants.some(person=>{
                if(!record(person)||Object.keys(person).some(key=>key!=='position'&&key!=='items')||
                  !Number.isInteger(person.position)||person.position<1||person.position>10||positions.has(person.position)||
                  !Array.isArray(person.items)||person.items.length>20)return true;
                positions.add(person.position);
                const services=new Set();
                return person.items.some(item=>{
                  if(!record(item)||Object.keys(item).some(key=>!['serviceId','quantity','minutes'].includes(key))||
                    typeof item.serviceId!=='string'||!uuid.test(item.serviceId)||
                    !Number.isInteger(item.quantity)||item.quantity<1||item.quantity>2||
                    !Number.isInteger(item.minutes)||item.minutes<1||item.minutes>720)return true;
                  const key=item.serviceId.toLowerCase();
                  if(services.has(key))return true;
                  services.add(key);return false;
                });
              }))throw new PlatformError(400,'INVALID_BOOKING_ITEMS','請確認實際服務項目、分鐘與數量。');
            if(tenant.settingsOnly===true||tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const config=await db.rpc('platform_business_context_v2',{p_actor:null,p_slug:tenant.business});
            if(config.error)throw databaseError(config.error);
            const row=config.data;
            if(!uuid.test(tenant.tenantId)||row?.id!==tenant.tenantId||row.slug!==tenant.business||
              row.runtime_schema!=='business_'+tenant.tenantId.replaceAll('-',''))
              throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家資料範圍已變更。');
            const cfg=publicTenant(row);
            if(!cfg.capabilities.dataPlaneVerified||cfg.features.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(!Number.isSafeInteger(cfg.version))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認商家設定版本。');
            const bookingId=body.bookingId.toLowerCase(),expectedUpdatedAt=body.expectedUpdatedAt;
            const participants=body.participants.map(person=>({position:person.position,
              items:person.items.map(item=>({serviceId:item.serviceId.toLowerCase(),quantity:item.quantity,minutes:item.minutes}))}));
            // The service-only transaction repeats session/config authorization and
            // keeps calculation, locking, old ledger effects and the quote comparison together.
            const result=await db.rpc('platform_root_native_completed_booking_correct',{
              p_slug:tenant.business,p_session_hash:digest,p_booking:bookingId,p_expected:expectedUpdatedAt,
              p_request_id:body.requestId,p_reason:body.reason.trim(),p_participants:participants,p_apply:apply,
              p_expected_preview:apply?body.expectedPreview:null,p_expected_config_version:cfg.version,
            });
            if(result.error)throw databaseError(result.error);
            const adjustment=result.data?.adjustment,booking=result.data?.booking;
            const {alreadyApplied,...quoted}=record(adjustment)?adjustment:{};
            if(!validCorrectionQuote(adjustment)||booking?.bookingId!==bookingId||booking.status!=='completed'||
              typeof booking.memberId!=='string'||!uuid.test(booking.memberId)||!correctionVersion(booking.updatedAt)||
              (!apply&&!sameCorrectionVersion(expectedUpdatedAt,booking.updatedAt))||
              (apply&&!matchesCorrectionQuote(quoted,body.expectedPreview)))
              throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認補正結果，請先更新預約清單。');
            return json({ok:true,data:{adjustment,booking:{bookingId,memberId:booking.memberId,
              updatedAt:apply?booking.updatedAt:expectedUpdatedAt,status:booking.status}}});
          }
          if(readBookingBenefits||writeBookingBenefits){
            const fields=new Set(['action','business','surface','workbenchSession','bookingId','expectedUpdatedAt',
              ...(writeBookingBenefits?['benefits']:[])]);
            const exactVersion=value=>nativeDate(value)&&validBookingCopyDate(value.slice(0,10))&&
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
            const microsBelowMillisecond=value=>(/\.(\d{1,6})/.exec(value)?.[1]||'').padEnd(6,'0').slice(3);
            const sameVersion=(left,right)=>Date.parse(left)===Date.parse(right)&&
              microsBelowMillisecond(left)===microsBelowMillisecond(right);
            if(Object.keys(body).some(key=>!fields.has(key))||typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              !exactVersion(body.expectedUpdatedAt))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新確認預約版本。');
            const bookingId=body.bookingId.toLowerCase(),expectedUpdatedAt=body.expectedUpdatedAt;
            const seen=new Set();
            const benefits=writeBookingBenefits?body.benefits:undefined;
            if(writeBookingBenefits&&(!Array.isArray(benefits)||benefits.length>20||benefits.some(item=>{
              if(!record(item)||Object.keys(item).some(key=>key!=='kind'&&key!=='id')||!['points','event'].includes(item.kind)||
                typeof item.id!=='string'||!item.id||item.id.length>160||item.id!==item.id.trim()||/[\x00-\x1f\x7f]/.test(item.id))return true;
              const key=item.kind+':'+item.id;
              if(seen.has(key))return true;
              seen.add(key);return false;
            })))throw new PlatformError(400,'INVALID_BOOKING_BENEFITS','請確認預約票券資料。');
            const permits=scope=>scope?.settingsOnly!==true&&scope?.features?.booking===true&&
              (scope.features.points===true||scope.features.events===true);
            const getConfig=async()=>{
              const result=await db.rpc('platform_business_context_v2',{p_actor:null,p_slug:tenant.business});
              if(result.error)throw databaseError(result.error);
              const row=result.data;
              if(!uuid.test(tenant.tenantId)||row?.id!==tenant.tenantId||row.slug!==tenant.business||
                row.runtime_schema!=='business_'+tenant.tenantId.replaceAll('-',''))
                throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家資料範圍已變更。');
              const cfg=publicTenant(row);
              if(!cfg.capabilities.dataPlaneVerified||!permits(cfg))
                throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約票券。');
              if(!Number.isSafeInteger(cfg.version))throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法確認商家設定版本。');
              return cfg;
            };
            if(!permits(tenant))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約票券。');
            if(!readNativeBookingBenefitCatalog)throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法取得預約票券。');
            const cfg=await getConfig();
            // Intersection explicitly avoids revealing a kind if either current
            // proof source denies it. Calendar reserved benefits are not editable.
            const features={booking:true,calendar:false,points:tenant.features.points===true&&cfg.features.points===true,
              events:tenant.features.events===true&&cfg.features.events===true};
            if(!permits({features})||(benefits||[]).some(item=>features[item.kind==='points'?'points':'events']!==true))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家未開通所選票券類型。');
            const loaded=await readNativeBookingBenefitCatalog({tenantId:tenant.tenantId,features,entitlements:cfg.entitlements},
              {bookingId,expectedUpdatedAt,...(writeBookingBenefits?{benefits}:{})});
            const current=await getConfig();
            const verified=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(verified.error)throw databaseError(verified.error);
            const live=verified.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(!permits(live))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約票券。');
            if(current.version!==cfg.version||['points','events'].some(key=>
              current.features[key]!==cfg.features[key]||live.features[key]!==tenant.features[key]))
              throw new PlatformError(409,'BOOKING_CONFLICT','票券設定已變更，請更新預約清單。');
            if(loaded?.booking?.bookingId!==bookingId||!exactVersion(loaded.booking.updatedAt)||
              !Array.isArray(loaded.booking.benefits)||!Array.isArray(loaded.catalog?.items))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認預約票券。');
            if(!sameVersion(expectedUpdatedAt,loaded.booking.updatedAt))
              throw new PlatformError(409,'BOOKING_CONFLICT','預約已更新，請重新載入後再修改。');
            if(!writeBookingBenefits)return json({ok:true,data:businessResponse({
              ...loaded,booking:{...loaded.booking,updatedAt:expectedUpdatedAt},
            },{features},body.action)});
            const result=await db.rpc('platform_root_native_booking_benefits_update',{
              p_slug:tenant.business,p_session_hash:digest,p_booking:bookingId,p_expected:expectedUpdatedAt,
              p_selections:benefits,p_expected_config_version:cfg.version,
            });
            if(result.error){
              if(result.error.message==='PLATFORM_CONFLICT')
                throw new PlatformError(409,'BOOKING_CONFLICT','票券設定已變更，請更新預約清單。');
              if(String(result.error.message||'').includes('booking_benefit_selections_one_pending_ticket_idx'))
                throw new PlatformError(409,'BOOKING_BENEFIT_ALREADY_RESERVED','其中一張票券已被另一筆預約選用。');
              throw databaseError(result.error);
            }
            const data=result.data;
            if(data?.bookingId!==bookingId||!exactVersion(data.updatedAt)||sameVersion(data.updatedAt,expectedUpdatedAt))
              throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否已儲存，請先更新預約清單。');
            return json({ok:true,data:{booking:{bookingId,updatedAt:data.updatedAt}}});
          }
          if(readRecordDetail||readStatusRecords||readCancellationRecords){
            const fields=new Set(['action','business','surface','workbenchSession',
              ...(readRecordDetail?['bookingId','expectedUpdatedAt']:['view'])]);
            const validDetail=()=>typeof body.bookingId==='string'&&uuid.test(body.bookingId)&&
              typeof body.expectedUpdatedAt==='string'&&
              /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(body.expectedUpdatedAt)&&
              Number.isFinite(Date.parse(body.expectedUpdatedAt));
            if(Object.keys(body).some(key=>!fields.has(key))||
              !(readRecordDetail?validDetail():readStatusRecords?['confirmed','completed','no_show','all'].includes(body.view):['requests','history'].includes(body.view)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約與版本或選擇要查看的預約紀錄篩選。');
            const permits=scope=>scope?.settingsOnly!==true&&scope?.features?.booking===true;
            if(!permits(tenant))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const readRecords=readStatusRecords?readNativeBookingStatusRecords:readNativeCancellationRecords;
            if((readRecordDetail?!readNativeBookingRecordDetail:!readRecords)||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取預約紀錄。');
            const readConfig=async()=>{
              const result=await db.rpc('platform_business_context_v2',{p_actor:null,p_slug:tenant.business});
              if(result.error)throw databaseError(result.error);
              const row=result.data;
              if(row?.id!==tenant.tenantId||row?.slug!==tenant.business||
                row.runtime_schema!=='business_'+tenant.tenantId.replaceAll('-',''))
                throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家資料範圍已變更。');
              const config=publicTenant(row);
              if(!config.capabilities.dataPlaneVerified||!permits(config))
                throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
              return {version:config.version,cancellationMode:directFrontdeskCancellationEnabled(row)?'direct':'unavailable'};
            };
            const before=await readConfig();
            const target={tenantId:tenant.tenantId};
            const detail=readRecordDetail&&readNativeBookingRecordDetail
              ? await readNativeBookingRecordDetail(target,{bookingId:body.bookingId,expectedUpdatedAt:body.expectedUpdatedAt}) : null;
            const records=!readRecordDetail&&readRecords ? await readRecords(target,body.view) : null;
            const after=await readConfig();
            const session=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(session.error)throw databaseError(session.error);
            const live=session.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(!permits(live))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(before.version!==after.version||before.cancellationMode!==after.cancellationMode)
              throw new PlatformError(409,'BOOKING_CONFLICT','預約設定已更新，請重新讀取。');
            if(readRecordDetail) return json({ok:true,data:detail});
            if(readStatusRecords) return json({ok:true,data:businessResponse({bookings:records},live,body.action)});
            return json({ok:true,data:{records,cancellationMode:after.cancellationMode}});
          }
          if(readCancellationQueue||writeCancellationDecision){
            const fields=['action','business','surface','workbenchSession',
              ...(writeCancellationDecision?['bookingId','expectedUpdatedAt','decision']:[])];
            if(Object.keys(body).some(key=>!fields.includes(key))||
              (writeCancellationDecision&&(typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              !['approved','rejected'].includes(body.decision))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認取消申請與處理方式。');
            if(writeCancellationDecision&&(typeof body.expectedUpdatedAt!=='string'||
              body.expectedUpdatedAt.length>80||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              throw new PlatformError(409,'BOOKING_CONFLICT','預約已更新，請重新載入後再確認。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(writeCancellationDecision)
              throw new PlatformError(410,'CANCELLATION_APPROVAL_RETIRED','預約取消申請功能已停止，請重新讀取預約紀錄。');
            const cancellation=await db.rpc('platform_root_native_cancellation_queue',{
              p_slug:tenant.business,p_session_hash:digest,
            });
            if(cancellation.error)throw databaseError(cancellation.error);
            return json({ok:true,data:cancellation.data});
          }
          if(bookingEditList){
            const fields=new Set(['action','business','surface','workbenchSession','date']);
            if(typeof body.date!=='string'||!validBookingCopyDate(body.date)||Object.keys(body).some(key=>!fields.has(key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約日期。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const result=await db.rpc('platform_root_native_booking_edit_list',{
              p_slug:tenant.business,p_session_hash:digest,p_date:body.date,
            });
            if(result.error)throw databaseError(result.error);
            const data=result.data;
            return json({ok:true,data});
          }
          if(bookingServiceRead||bookingServiceEdit){
            const args={p_slug:tenant.business,p_session_hash:digest};
            const fields=new Set(['action','business','surface','workbenchSession',
              ...(bookingServiceRead?['date']:['bookingId','expectedUpdatedAt','participants'])]);
            if(Object.keys(body).some(key=>!fields.has(key))||
              (bookingServiceRead?!validBookingCopyDate(body.date):typeof body.bookingId!=='string'||!uuid.test(body.bookingId)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約和日期。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(!bookingServiceRead){
              if(typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>80||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))
                throw new PlatformError(409,'BOOKING_CONFLICT','預約已更新，請重新載入後再修改。');
              const [person]=Array.isArray(body.participants)?body.participants:[];
              if(body.participants?.length!==1||!person||typeof person!=='object'||person.position!==1||
                Object.keys(person).some(key=>key!=='position'&&key!=='items')||
                !Array.isArray(person.items)||person.items.length<1||person.items.length>20)
                throw new PlatformError(400,'INVALID_BOOKING_PARTICIPANTS','請完整提供單人預約的服務資料。');
              const seen=new Set();
              for(const item of person.items){
                if(!item||typeof item!=='object'||Object.keys(item).some(key=>key!=='serviceId'&&key!=='quantity')||
                  typeof item.serviceId!=='string'||!uuid.test(item.serviceId)||
                  !Number.isInteger(item.quantity)||item.quantity<1||item.quantity>2||seen.has(item.serviceId.toLowerCase()))
                  throw new PlatformError(400,'INVALID_BOOKING_ITEMS','請確認服務項目與數量。');
                seen.add(item.serviceId.toLowerCase());
              }
            }
            const result=await db.rpc(bookingServiceRead?'platform_root_native_booking_service_items_list':'platform_root_native_booking_service_items_update',{
              ...args,...(bookingServiceRead?{p_date:body.date}:{p_booking:body.bookingId,p_expected:body.expectedUpdatedAt,p_participants:body.participants}),
            });
            if(result.error){
              const error=databaseError(result.error);
              if(error.code==='BOOKING_NOT_EDITABLE')
                throw new PlatformError(409,error.code,'這筆預約目前無法修改服務項目。');
              if(error.code==='INVALID_BOOKING_PARTICIPANTS')
                throw new PlatformError(400,error.code,'請完整提供單人預約的服務資料。');
              throw error;
            }
            return json({ok:true,data:result.data});
          }
          if(bookingTechnicianRead||bookingTechnicianEdit){
            const fields=new Set(['action','business','surface','workbenchSession',...(bookingTechnicianRead?['date']:['bookingId','expectedUpdatedAt','participants'])]);
            if(Object.keys(body).some(key=>!fields.has(key))||
              (bookingTechnicianRead?(typeof body.date!=='string'||!validBookingCopyDate(body.date)):(typeof body.bookingId!=='string'||!uuid.test(body.bookingId))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約和日期。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const args={p_slug:tenant.business,p_session_hash:digest};
            if(bookingTechnicianRead){
              const result=await db.rpc('platform_root_native_booking_technicians_list',{...args,p_date:body.date});
              if(result.error)throw databaseError(result.error);
              return json({ok:true,data:result.data});
            }
            if(typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>80||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))
              throw new PlatformError(409,'BOOKING_CONFLICT','預約已更新，請重新載入後再修改。');
            const positions=new Set();
            if(!Array.isArray(body.participants)||body.participants.length<1||body.participants.length>10||
              body.participants.some(person=>{
                if(!person||typeof person!=='object'||Object.keys(person).some(key=>key!=='position'&&key!=='technicianId')||
                  !Number.isInteger(person.position)||person.position<1||person.position>10||positions.has(person.position)||
                  typeof person.technicianId!=='string'||(person.technicianId!==''&&!uuid.test(person.technicianId)))return true;
                positions.add(person.position);
                return false;
              }))throw new PlatformError(400,'INVALID_BOOKING_PARTICIPANTS','請完整提供各預約人的技師資料。');
            const updated=await db.rpc('platform_root_native_booking_technicians_update',{
              ...args,p_booking:body.bookingId,p_expected:body.expectedUpdatedAt,p_participants:body.participants,
            });
            if(updated.error)throw databaseError(updated.error);
            return json({ok:true,data:updated.data});
          }
          if(readProxy||writeProxy){
            const allowed=t=>t?.settingsOnly!==true&&t?.features?.booking===true&&t.features.membership===true;
            if(!allowed(tenant))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員與預約功能。');
            if(!nativeMemberProxy||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','暫時無法登記會員預約。');
            const data=await nativeMemberProxy(tenant,body,digest);
            if(readProxy){
              const current=await db.rpc('platform_root_merchant_workbench_session',{
                p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
              });
              if(current.error)throw databaseError(current.error);
              const live=current.data;
              if(!allowed(live)||live.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
                throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            }
            return json({ok:true,data});
          }
          if(readPhoneSlots||writePhoneRegistration){
            const fields=new Set(['action','business','surface','workbenchSession','bookingDate','expectedPrices',
              'items','participants','contactSalutation',
              ...(writePhoneRegistration?['requestId','startTime','contactSurname','contactPhone','adminNote']:[])]);
            const plain=(value,keys)=>value&&typeof value==='object'&&!Array.isArray(value)&&
              Object.keys(value).every(key=>keys.includes(key));
            const itemFields=['serviceId','quantity'];
            const validItems=items=>Array.isArray(items)&&items.length>=1&&items.length<=20&&
              items.every(item=>plain(item,itemFields)&&typeof item.serviceId==='string'&&uuid.test(item.serviceId)&&
                item.serviceId.toLowerCase()!=='00000000-0000-4000-8000-000000000010'&&item.quantity===1)&&
              new Set(items.map(item=>item.serviceId.toLowerCase())).size===items.length;
            if(!validBookingCopyDate(body.bookingDate)||Object.keys(body).some(key=>!fields.has(key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認登記預約的日期及項目。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const input={bookingDate:body.bookingDate};
            if(body.participants!==undefined){
              if(body.items!==undefined||!['mr','ms'].includes(body.contactSalutation)||
                !Array.isArray(body.participants)||body.participants.length<1||body.participants.length>10||
                !body.participants.every(person=>plain(person,['gender','technicianId','items'])&&validItems(person.items)))
                throw new PlatformError(400,'INVALID_BOOKING_PARTICIPANTS','請完整選擇每位預約人的性別、技師和項目。');
              const selection=normalizeAdminPhoneRosterPeople(body.participants,{max:10,salutation:body.contactSalutation});
              if('code' in selection)throw new PlatformError(400,selection.code,selection.message);
              Object.assign(input,{contactSalutation:body.contactSalutation,participants:selection.participants});
            }else{
              if((readPhoneSlots&&body.contactSalutation!==undefined)||!validItems(body.items))
                throw new PlatformError(400,'INVALID_BOOKING_ITEMS','請確認服務項目與數量。');
              Object.assign(input,{items:body.items});
            }
            if(body.expectedPrices!==undefined){
              try{bookingPriceOptions({expectedPrices:body.expectedPrices});}
              catch{throw new PlatformError(400,'INVALID_BOOKING_PRICE_QUOTE','服務價格資料不正確，請重新整理。');}
              Object.assign(input,{expectedPrices:body.expectedPrices});
            }
            if(writePhoneRegistration){
              const request=/^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
              if(typeof body.requestId!=='string'||!request.test(body.requestId))
                throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼不正確，請重新開啟登記表單。');
              if(typeof body.startTime!=='string'||!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.startTime))
                throw new PlatformError(400,'INVALID_BOOKING_SLOT','請選擇正確的預約時間。');
              const surname=body.contactSurname??'', phone=body.contactPhone??'', note=body.adminNote??'';
              if(typeof surname!=='string'||surname.length>40||!['mr','ms'].includes(body.contactSalutation)||
                typeof phone!=='string'||(phone!==''&&!/^\+?[0-9() -]{8,25}$/.test(phone)))
                throw new PlatformError(400,'INVALID_BOOKING_CONTACT','請確認客人稱謂及選填的聯絡資料。');
              if(typeof note!=='string'||note.length>500)
                throw new PlatformError(400,'INVALID_BOOKING_NOTE','預約說明不得超過 500 字。');
              if(!registerNativePhoneBooking||!uuid.test(tenant.tenantId))
                throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法登記預約。');
              const data=await registerNativePhoneBooking({p_slug:tenant.business,p_session_hash:digest,p_request_id:body.requestId,
                p_booking_date:body.bookingDate,p_start_time:body.startTime+':00',p_contact_surname:surname,
                p_contact_salutation:body.contactSalutation,p_contact_phone:phone||null,p_items:input.items??null,
                p_participants:input.participants??null,p_admin_note:note},
                input.expectedPrices===undefined?{}:{expectedPrices:input.expectedPrices});
              return json({ok:true,data});
            }
            if(!readNativePhoneSlots||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法取得可預約時段。');
            const data=await readNativePhoneSlots(tenant,input);
            const confirmation=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(confirmation.error)throw databaseError(confirmation.error);
            const live=confirmation.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(live.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            return json({ok:true,data});
          }
          if(readBookingDay){
            const fields=['action','business','surface','workbenchSession','date'];
            const date=body.date;
            if(typeof date!=='string'||!validBookingCopyDate(date)||Object.keys(body).some(key=>!fields.includes(key)))
              throw new PlatformError(400,'INVALID_DATE','請選擇正確的預約日期。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(!readNativeBookingDay||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取當日預約。');
            const data=await readNativeBookingDay(tenant,date);
            const confirmation=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(confirmation.error)throw databaseError(confirmation.error);
            const live=confirmation.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(live.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            return json({ok:true,data});
          }
          if(readPendingBookingConfirmations){
            const fields=['action','business','surface','workbenchSession'];
            if(Object.keys(body).some(key=>!fields.includes(key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','待確認預約查詢條件不正確。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const pending=await db.rpc('platform_root_native_booking_review_queue',{
              p_slug:tenant.business,p_session_hash:digest,
            });
            if(pending.error)throw databaseError(pending.error);
            return json({ok:true,data:pending.data});
          }
          if(readBookingReceiptList||readBookingReceiptUrl||readBookingReceiptOptions){
            const fields=new Set(['action','business','surface','workbenchSession',
              ...(readBookingReceiptUrl?['receiptId','bookingId']:readBookingReceiptOptions?['receiptId']:[])]);
            const selectedIds=['receiptId','bookingId'].filter(key=>Object.hasOwn(body,key));
            const idKey=selectedIds[0];
            // Receipt public IDs are BR-... text, unlike booking UUIDs.
            const idFormat=idKey==='receiptId'?/^BR-[a-f0-9]{32}$/i:uuid;
            if(Object.keys(body).some(key=>!fields.has(key))||
              ((readBookingReceiptUrl||readBookingReceiptOptions)&&(selectedIds.length!==1||
                typeof body[idKey]!=='string'||!idFormat.test(body[idKey]))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','收據查詢條件不正確。');
            const permitsSnapshot=scope=>scope?.settingsOnly!==true&&snapshotFeatureEnabled(scope?.features);
            if(!permitsSnapshot(tenant))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通快照審核。');
            const readReceipt=readBookingReceiptUrl?readNativeReceiptUrl:
              readBookingReceiptOptions?readNativeReceiptOptions:readNativeReceiptList;
            if(!readReceipt||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取收據快照。');
            const config=readBookingReceiptOptions?await snapshotConfig():null;
            const data=readBookingReceiptUrl&&readNativeReceiptUrl
              ? await readNativeReceiptUrl(tenant,{[idKey]:body[idKey]})
              : config&&readNativeReceiptOptions
                ? await readNativeReceiptOptions({tenantId:tenant.tenantId,...config},body.receiptId)
                : await readNativeReceiptList?.(tenant);
            if(config&&await payloadHash(config)!==await payloadHash(await snapshotConfig()))
              throw new PlatformError(409,'BOOKING_CONFLICT','商家設定已更新，請重新開啟快照審核。');
            const confirmation=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(confirmation.error)throw databaseError(confirmation.error);
            const live=confirmation.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(!permitsSnapshot(live))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通快照審核。');
            return json({ok:true,data});
          }
          if(writeBookingReceiptDismiss||writeBookingReceiptRegister){
            const fields=new Set(['action','business','surface','workbenchSession','receiptId','expectedUpdatedAt',
              ...(writeBookingReceiptRegister?['bookingDate','startTime','participants','benefits','adminNote','expectedPrices','pricePublishing']:[])]);
            const expected=body.expectedUpdatedAt;
            if(Object.keys(body).some(key=>!fields.has(key))||
              typeof body.receiptId!=='string'||!/^BR-[a-f0-9]{32}$/i.test(body.receiptId)||
              !nativeDate(expected)||!validBookingCopyDate(expected.slice(0,10))||
              !/T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$/.test(expected))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新確認快照版本。');
            if(tenant.settingsOnly===true||!snapshotFeatureEnabled(tenant.features))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通快照審核。');
            if(writeBookingReceiptRegister){
              if(!validBookingCopyDate(body.bookingDate)||typeof body.startTime!=='string'||
                !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(body.startTime)||
                !Array.isArray(body.participants)||body.participants.length<1||body.participants.length>10||
                (body.benefits!==undefined&&(!Array.isArray(body.benefits)||body.benefits.length>20))||
                (body.adminNote!==undefined&&(typeof body.adminNote!=='string'||body.adminNote.length>500))||
                (body.pricePublishing!==undefined&&body.pricePublishing!==true))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新確認服務日期、時間與預約人。');
              try{bookingPriceOptions({expectedPrices:body.expectedPrices});}
              catch{throw new PlatformError(400,'INVALID_BOOKING_PRICE_QUOTE','價格確認資料不完整，請重新載入。');}
              if(!registerNativeSnapshot||!uuid.test(tenant.tenantId))
                throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法登記快照。');
              const config=await snapshotConfig();
              const result=await registerNativeSnapshot({tenantId:tenant.tenantId,...config},{
                p_slug:tenant.business,p_session_hash:digest,p_receipt_id:body.receiptId,p_expected:expected,
                p_date:body.bookingDate,p_time:body.startTime,p_note:(body.adminNote??'').trim(),
              },{participants:body.participants,benefits:body.benefits??[],expectedPrices:body.expectedPrices??[]});
              if(result?.receiptId!==body.receiptId||typeof result.bookingId!=='string'||!uuid.test(result.bookingId))
                throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否已登記，請先查看快照審核清單。');
              return json({ok:true,data:result});
            }
            const result=await db.rpc('platform_root_native_receipt_dismiss',{
              p_slug:tenant.business,p_session_hash:digest,p_receipt_id:body.receiptId,p_expected:expected,
            });
            if(result.error)throw databaseError(result.error);
            if(result.data!==true)
              throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否駁回，請先查看快照審核清單。');
            return json({ok:true,data:{dismissed:true}});
          }
          if(writeBookingNoShow||writeBookingCancel||writeBookingNoShowRestore){
            const fields=new Set(['action','business','surface','workbenchSession','bookingId','expectedUpdatedAt','adminNote']);
            const expected=body.expectedUpdatedAt;
            if(Object.keys(body).some(key=>!fields.has(key))||typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              !nativeDate(expected)||!validBookingCopyDate(expected.slice(0,10))||
              !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(expected)||
              (body.adminNote!==undefined&&(typeof body.adminNote!=='string'||body.adminNote.length>500)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新確認預約版本與備註。');
            const permits=scope=>scope?.settingsOnly!==true&&scope?.features?.booking===true;
            if(!permits(tenant))throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const context=await db.rpc('platform_business_context_v2',{p_actor:null,p_slug:tenant.business});
            if(context.error)throw databaseError(context.error);
            const row=context.data;
            if(!uuid.test(tenant.tenantId)||row?.id!==tenant.tenantId||row.slug!==tenant.business||
               row.runtime_schema!=='business_'+tenant.tenantId.replaceAll('-',''))
              throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家資料範圍已變更。');
            const cfg=publicTenant(row);
            if(!cfg.capabilities.dataPlaneVerified||!permits(cfg))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const bookingId=writeBookingCancel?body.bookingId.toLowerCase():body.bookingId;
            const result=await db.rpc(writeBookingCancel?'platform_root_native_booking_cancel':writeBookingNoShowRestore?'platform_root_native_booking_no_show_restore':'platform_root_native_booking_no_show',{
              p_slug:tenant.business,p_session_hash:digest,p_booking:bookingId,p_expected:expected,p_note:(body.adminNote??'').trim(),
            });
            if(result.error)throw databaseError(result.error);
            const status=writeBookingCancel?'cancelled':writeBookingNoShowRestore?'confirmed':'no_show';
            if(result.data?.booking?.bookingId!==bookingId||result.data.booking.status!==status||
               (!writeBookingCancel&&typeof result.data.alreadyApplied!=='boolean'))
              throw new PlatformError(503,'API_RESPONSE_UNCERTAIN',writeBookingCancel
                ?'無法確認是否已取消，請先更新預約清單。':'無法確認是否已標記，請先更新預約清單。');
            return json({ok:true,data:writeBookingCancel?{booking:{bookingId,status}}:result.data});
          }
          if(readBookingCompletionPreview||writeBookingComplete){
            const fields=new Set(['action','business','surface','workbenchSession','bookingId',
              'expectedUpdatedAt',...(writeBookingComplete?['adminNote','confirmDisabledMember']:[])]);
            const expected=body.expectedUpdatedAt;
            if(Object.keys(body).some(key=>!fields.has(key))||
              typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              !nativeDate(expected)||!validBookingCopyDate(expected.slice(0,10))||
              !/T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,6})?(Z|[+-][0-9]{2}:[0-9]{2})$/.test(expected)||
              (body.adminNote!==undefined&&(typeof body.adminNote!=='string'||body.adminNote.length>500))||
              (body.confirmDisabledMember!==undefined&&typeof body.confirmDisabledMember!=='boolean'))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新確認預約版本與結算資料。');
            if(tenant.settingsOnly===true||tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            const result=await db.rpc(readBookingCompletionPreview?
              'platform_root_native_booking_completion_preview':'platform_root_native_booking_complete',{
                p_slug:tenant.business,p_session_hash:digest,p_booking:body.bookingId,p_expected:expected,
                ...(writeBookingComplete?{p_note:(body.adminNote??'').trim(),
                  p_confirm_disabled:body.confirmDisabledMember===true}:{}),
              });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(writeBookingConfirm||writeBookingReject){
            const fields=new Set(['action','business','surface','workbenchSession','bookingId','status','expectedUpdatedAt','adminNote']);
            if(writeBookingReject)fields.add('rejectionReason');
            if(Object.keys(body).some(key=>!fields.has(key))||typeof body.bookingId!=='string'||!uuid.test(body.bookingId)||
              (body.adminNote!==undefined&&(typeof body.adminNote!=='string'||body.adminNote.length>500)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約與備註。');
            if(typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>80||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))
              throw new PlatformError(409,'BOOKING_CONFLICT','預約已更新，請重新載入後再確認。');
            if(tenant.features?.booking!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通預約功能。');
            if(writeBookingReject&&(typeof body.rejectionReason!=='string'||body.rejectionReason.length>64||
               !/^(technician_leave|custom_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/.test(body.rejectionReason)))
              throw new PlatformError(400,'BOOKING_REJECTION_REASON_REQUIRED','請選擇此商家目前可用的拒絕原因。');
            const result=await db.rpc(writeBookingReject?'platform_root_native_booking_reject':'platform_root_native_booking_confirm',{
              p_slug:tenant.business,p_session_hash:digest,p_booking:body.bookingId,
              p_expected:body.expectedUpdatedAt,p_note:(body.adminNote??'').trim(),
              ...(writeBookingReject?{p_reason_id:body.rejectionReason}:{}),
            });
            if(result.error)throw databaseError(result.error);
            if(writeBookingConfirm){
              // The existing authenticated transaction has committed and
              // enqueued its normal member notice. Wake only that tenant's
              // dispatcher; never select a recipient or send directly here.
              const committed=result.data?.booking;
              if(typeof committed?.bookingId!=='string'||committed.bookingId.toLowerCase()!==body.bookingId.toLowerCase()||committed.status!=='confirmed')
                throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認預約更新結果，請重新載入。');
              try{await db.rpc('platform_dispatch_booking',{p_tenant_id:tenant.tenantId});}
              catch{/* Durable outbox and existing scheduler recover; do not replay confirmation. */}
            }
            return json({ok:true,data:result.data});
          }
          if(readMembership){
            if(tenant.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            if(!readNativeMemberWorkspace||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法確認會員工作台資料。');
            const directory=body.action==='admin.members.list';
            const presence=body.action==='admin.members.presence.list';
            const fields=directory?['memberPage','memberPageSize','memberQuery','memberKind']:presence?['lineUserIds']:['lineUserId'];
            const allowed=new Set(['action','business','surface','workbenchSession',...fields]);
            if(Object.keys(body).some(key=>!allowed.has(key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','會員查詢條件不正確。');
            const input=nativeFields(body,fields);
            if(directory){
              if(![input.memberPage??1,input.memberPageSize??100].every(n=>Number.isSafeInteger(n)&&n>0)||
                (input.memberPage??1)>100000||(input.memberPageSize??100)>100||
                (input.memberQuery!==undefined&&(typeof input.memberQuery!=='string'||input.memberQuery.length>100))||
                (input.memberKind!==undefined&&input.memberKind!=='real'))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','會員名冊分頁或條件不正確。');
            }else if(presence){
              if(!Array.isArray(input.lineUserIds)||input.lineUserIds.length>100||
                input.lineUserIds.some(id=>typeof id!=='string'||!/^U[0-9a-f]{32}$/.test(id)))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','一次最多查詢 100 位會員上線狀態。');
            }else if(typeof input.lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(input.lineUserId)){
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','會員識別不正確。');
            }
            const data=await readNativeMemberWorkspace(tenant,body.action,input);
            // Before releasing private records, ensure a concurrent stop,
            // revocation, or feature change has not invalidated this read.
            const confirmation=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:body.business,p_surface:'admin',p_session_hash:digest,
            });
            if(confirmation.error)throw databaseError(confirmation.error);
            const live=confirmation.data;
            if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==body.business)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
            if(live.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            return json({ok:true,data:businessResponse(data,live,body.action)});
          }
          const verifyMemberGrantNotice=async(required)=>{
            const live=await db.rpc('platform_root_merchant_workbench_session',{
              p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
            });
            if(live.error)throw databaseError(live.error);
            if(live.data?.tenantId!==tenant.tenantId||live.data.business!==tenant.business||live.data.actor!==tenant.actor)
              throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效。');
            if(live.data.settingsOnly===true||required.some(feature=>live.data.features?.[feature]!==true))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通所需功能。');
          };
          const grantNotice=async(data,byService)=>{
            if(data?.alreadyApplied===true||data?.applied===false)
              return {status:'skipped',message:'此操作已處理，不重複發送 LINE 通知。'};
            const proof=data?.notificationProof;
            const unknown=()=>({status:'unknown',message:'發放已完成，無法確認 LINE 通知；請勿重新發放。'});
            if(!sendNativeGrantNotice||data?.applied!==true||!record(proof)||proof.lineUserId!==body.lineUserId||
              proof.requestId!==body.requestId.toLowerCase()||typeof proof.memberId!=='string'||!uuid.test(proof.memberId)||
              typeof proof.presetMessage!=='string'||proof.presetMessage.length>4000||!Number.isSafeInteger(proof.serviceMinutes)||
              proof.serviceMinutes<0||proof.serviceMinutes>1440||!Array.isArray(proof.points)||proof.points.length>20||
              proof.points.some(item=>!record(item)||!nativeId(item.cardId)||!Number.isSafeInteger(item.amount)||item.amount<1||item.amount>100)||
              (!proof.points.length&&!proof.serviceMinutes))return unknown();
            const required=byService?['membership','points','booking']:proof.points.length?['membership','points']:['membership'];
            const authorize=()=>verifyMemberGrantNotice(required);
            try{
              await authorize();
              const result=await sendNativeGrantNotice({tenantId:tenant.tenantId,business:tenant.business},
                {memberId:proof.memberId,lineUserId:proof.lineUserId,requestId:proof.requestId,
                  points:proof.points.map(item=>({cardId:item.cardId,amount:item.amount})),
                  serviceMinutes:proof.serviceMinutes,presetMessage:proof.presetMessage},byService,authorize);
              return ['sent','failed','skipped','unknown'].includes(result?.status)&&typeof result.message==='string'
                ? {status:result.status,message:result.message} : unknown();
            }catch{return unknown();}
          };
          if(readNoticePresets){
            if(Object.keys(body).some(key=>!['action','business','surface','workbenchSession'].includes(key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預設訊息查詢條件不正確。');
            if(tenant.settingsOnly===true||tenant.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            if(!readNativeGrantNoticePresets||!uuid.test(tenant.tenantId))
              throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法讀取預設訊息。');
            const result=await readNativeGrantNoticePresets({tenantId:tenant.tenantId});
            await verifyMemberGrantNotice(['membership']);
            if(!Array.isArray(result?.presets))throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','無法讀取預設訊息。');
            return json({ok:true,data:{presets:result.presets.filter(row=>row?.status==='active'&&nativeId(row.presetId)&&
              typeof row.title==='string'&&typeof row.message==='string').map(({presetId,title,message,status})=>({presetId,title,message,status}))}});
          }
          if(readServiceGrantCatalog||readServiceGrantPreview||writeServiceGrant){
            const allowed=['action','business','surface','workbenchSession',...(readServiceGrantCatalog?[]:['lineUserId','items']),
              ...(writeServiceGrant?['requestId','expectedPreview','messagePresetId']:[])];
            if(Object.keys(body).some(key=>!allowed.includes(key))||
               (writeServiceGrant&&(!uuid.test(body.requestId||'')||!record(body.expectedPreview)||
                 (body.messagePresetId!==undefined&&!nativeId(body.messagePresetId))))||
               (!readServiceGrantCatalog&&(typeof body.lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(body.lineUserId)||
                 !Array.isArray(body.items)||body.items.length<1||body.items.length>30||
                 body.items.some(item=>!record(item)||Object.keys(item).length!==2||
                   typeof item.serviceId!=='string'||!uuid.test(item.serviceId)||![1,2].includes(item.quantity)))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認服務項目與數量。');
            if(!['membership','points','booking'].every(feature=>tenant.features?.[feature]===true))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員、集點或預約功能。');
            const result=writeServiceGrant
              ?await db.rpc('platform_root_native_service_grant_add',{
                p_slug:tenant.business,p_session_hash:digest,p_member:body.lineUserId,p_items:body.items,
                p_request_id:body.requestId,p_expected_preview:body.expectedPreview,p_message_preset_id:body.messagePresetId??null,
              })
              :readServiceGrantCatalog
              ?await db.rpc('platform_root_native_service_grant_catalog',{p_slug:tenant.business,p_session_hash:digest})
              :await db.rpc('platform_root_native_service_grant_preview',{
                p_slug:tenant.business,p_session_hash:digest,p_member:body.lineUserId,p_items:body.items,
              });
            if(result.error)throw databaseError(result.error);
            if(writeServiceGrant){
              if(!record(result.data)||typeof result.data.applied!=='boolean')
                throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否已發放，請先確認會員紀錄。');
              const {notificationProof,...grant}=result.data;
              return json({ok:true,data:{grant,notification:await grantNotice(result.data,true)}});
            }
            return json({ok:true,data:readServiceGrantCatalog?result.data:{preview:result.data}});
          }
          if(writeMemberGrant){
            const fields=new Set(['action','business','surface','workbenchSession','lineUserId','requestId','points','serviceTime','messagePresetId']);
            const {lineUserId,requestId,points,serviceTime}=body;
            const minutes=serviceTime?.minutes;
            if(Object.keys(body).some(key=>!fields.has(key))||typeof lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(lineUserId)||
               !uuid.test(requestId||'')||(points===undefined&&serviceTime===undefined)||
               (body.messagePresetId!==undefined&&!nativeId(body.messagePresetId))||
               (serviceTime!==undefined&&(!record(serviceTime)||Object.keys(serviceTime).length!==1||
                 !Number.isSafeInteger(minutes)||minutes<1||minutes>1440))||
               (points!==undefined&&(!Array.isArray(points)||points.length<1||points.length>20||
                 points.some(item=>!record(item)||Object.keys(item).length!==2||!nativeId(item.cardId)||
                   !Number.isSafeInteger(item.amount)||item.amount<1||item.amount>100)||
                 new Set(points.map(item=>item.cardId)).size!==points.length)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認集點卡、點數或服務時間。');
            if(tenant.features?.membership!==true||(points!==undefined&&tenant.features?.points!==true))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通所需的會員或集點功能。');
            const result=await db.rpc('platform_root_native_member_manual_grant',{
              p_slug:tenant.business,p_session_hash:digest,p_line_user_id:lineUserId,
              p_request_id:requestId,p_points:points??null,p_minutes:minutes??null,p_message_preset_id:body.messagePresetId??null,
            });
            if(result.error)throw databaseError(result.error);
            if(!record(result.data)||typeof result.data.applied!=='boolean')
              throw new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否已發放，請先確認會員紀錄。');
            return json({ok:true,data:{applied:result.data.applied,alreadyApplied:result.data.alreadyApplied===true,
              notification:await grantNotice(result.data,false)}});
          }
          if(readMemberDirectEventTicket||writeMemberDirectEventTicket){
            const fields=new Set(['action','business','surface','workbenchSession',...(writeMemberDirectEventTicket?['lineUserId','eventId','requestId','notifyLine']:[])]);
            const {lineUserId,eventId,requestId,notifyLine}=body;
            if(Object.keys(body).some(key=>!fields.has(key))||(writeMemberDirectEventTicket&&(typeof lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(lineUserId)||
               typeof eventId!=='string'||!uuid.test(eventId)||typeof requestId!=='string'||!uuid.test(requestId)||
               (notifyLine!==undefined&&typeof notifyLine!=='boolean'))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員與欲發放的活動票券。');
            if(!['membership','events'].every(feature=>tenant.features?.[feature]===true))
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡或活動票券。');
            const result=await db.rpc(writeMemberDirectEventTicket?'platform_root_native_member_direct_event_ticket':'platform_root_native_member_event_ticket_catalog',{
              p_slug:tenant.business,p_session_hash:digest,...(writeMemberDirectEventTicket?{p_line_user_id:lineUserId,p_event_id:eventId,p_request_id:requestId,...(notifyLine===true?{p_notify_line:true}:{})}:{}),
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(writeMemberRemoval){
            const fields=new Set(['action','business','surface','workbenchSession','lineUserId','confirmMemberCode','requestId']);
            const {lineUserId,confirmMemberCode,requestId}=body;
            if(Object.keys(body).some(key=>!fields.has(key))||typeof lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(lineUserId)||
               !uuid.test(requestId||'')||typeof confirmMemberCode!=='string'||!confirmMemberCode.trim()||confirmMemberCode.length>40)
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入欲移除會員的完整會員編號。');
            if(tenant.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            const step=async phase=>{
              const result=await db.rpc('platform_root_native_member_removal',{
                p_slug:tenant.business,p_session_hash:digest,p_line_user_id:lineUserId,
                p_confirm_code:confirmMemberCode.trim(),p_request_id:requestId,p_phase:phase,
              });
              if(result.error)throw databaseError(result.error);
              return result.data;
            };
            const pending=()=>new PlatformError(503,'MEMBER_REMOVAL_PENDING','會員已停用，部分資料尚未清除，請重試移除。');
            const respond=data=>json({ok:true,data:{state:'complete',alreadyApplied:data.alreadyApplied===true}});
            const started=await step('start');
            if(started?.state==='complete')return respond(started);
            if(started?.state!=='deleting'||!uuid.test(started.memberId||'')||!uuid.test(tenant.tenantId))throw pending();
            for(let round=0;round<100;round++){
              // Reauthorize each batch in SQL. Only server-selected relative
              // paths under this tenant and the pending member may be removed.
              const batch=await step('paths');
              if(batch?.state==='complete')return respond(batch);
              if(batch?.state!=='deleting'||batch.memberId!==started.memberId||
                 !Array.isArray(batch.paths)||batch.paths.length>100)throw pending();
              if(!batch.paths.length){
                const finished=await step('finish');
                if(finished?.state!=='complete')throw pending();
                return respond(finished);
              }
              const groups=new Map();
              for(const entry of batch.paths){
                const {bucket,path}=entry??{};
                if(typeof path!=='string'||path.length>1024||/[\\%\x00-\x1f\x7f]/.test(path)||
                   path.split('/').some(part=>part===''||part==='.'||part==='..')||
                   !((bucket==='booking-receipts'&&path.startsWith(started.memberId+'/'))||
                     (bucket==='e2e-failure-artifacts'&&path.startsWith('runs/'))))
                  throw pending();
                if(!groups.has(bucket))groups.set(bucket,new Set());
                groups.get(bucket).add(tenant.tenantId+'/'+path);
              }
              // Re-read under authorization before another Storage request,
              // including when the first response took a while to return.
              const [bucket,paths]=groups.entries().next().value;
              if(!db.storage)throw pending();
              let deleted;
              try{deleted=await db.storage.from(bucket).remove([...paths]);}
              catch{throw pending();}
              if(!deleted||deleted.error)throw pending();
            }
            throw pending();
          }
          if(writeMemberLogout){
            if(tenant.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            const fields=new Set(['action','business','surface','workbenchSession','lineUserId','requestId']);
            const {lineUserId,requestId}=body;
            if(Object.keys(body).some(key=>!fields.has(key))||typeof lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(lineUserId)||!uuid.test(requestId||''))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新讀取會員資料後再試。');
            const result=await db.rpc('platform_root_native_member_force_logout',{
              p_slug:tenant.business,p_session_hash:digest,p_line_user_id:lineUserId,p_request_id:requestId,
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:{lineUserId,revokedAt:result.data.revokedAt}});
          }
          if(writeMemberStatus){
            if(tenant.features?.membership!==true)
              throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','此商家尚未開通會員卡。');
            const fields=new Set(['action','business','surface','workbenchSession','lineUserId','status','expectedUpdatedAt','requestId']);
            const {lineUserId,status,expectedUpdatedAt,requestId}=body;
            if(Object.keys(body).some(key=>!fields.has(key))||typeof lineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(lineUserId)||
              !['active','disabled'].includes(status)||!nativeDate(expectedUpdatedAt)||!uuid.test(requestId||''))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新讀取會員狀態後再試。');
            const saved=await db.rpc('platform_root_native_member_status',{
              p_slug:tenant.business,p_session_hash:digest,p_line_user_id:lineUserId,p_status:status,
              p_expected_updated_at:expectedUpdatedAt,p_request_id:requestId,
            });
            if(saved.error)throw databaseError(saved.error);
            return json({ok:true,data:{member:{lineUserId,status:saved.data.status,updatedAt:saved.data.updatedAt}}});
          }
          if(readMembershipRewards||writeMembershipRewards){
            if(tenant.settingsOnly===true)throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','開通會員功能後才可管理獎勵。');
            const fields=['action','business','surface','workbenchSession',...(writeMembershipRewards?['requestId','expectedVersion','setting']:[])];
            if(Object.keys(body).some(key=>!fields.includes(key)))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員獎勵設定。');
            const p_input=membershipRewardInput(body,tenant.features);
            const result=await db.rpc('platform_root_native_membership_reward_settings',{p_slug:tenant.business,p_session_hash:digest,p_input});
            const data=membershipRewardResult(result,p_input);
            if(!data)throw databaseError(result.error);
            return json({ok:true,data});
          }
          if(readGrantPresets||writeGrantPreset){
            let input={};
            if(writeGrantPreset){
              const {messagePreset:m,requestId}=body;
              const id=m?.presetId||null,expectedUpdatedAt=body.expectedUpdatedAt||null;
              if(!record(m)||!uuid.test(requestId||'')||(id===null)!==(expectedUpdatedAt===null)||
                 (id!==null&&(!nativeId(id)||!nativeDate(expectedUpdatedAt)))||
                 typeof m.title!=='string'||typeof m.message!=='string'||!['active','archived'].includes(m.status)||
                 !Number.isSafeInteger(m.sortOrder))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預設訊息及設定版本。');
              const preset=nativeFields(m,['title','message','status','sortOrder']);
              input={id,expectedUpdatedAt,requestId,preset,hash:await payloadHash({id,expectedUpdatedAt,preset})};
            }
            const result=await db.rpc('platform_root_native_grant_presets',{p_slug:tenant.business,p_session_hash:digest,p_input:input});
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(discardRosterProfile){
            const {technicianId,expectedUpdatedAt,requestId}=body;
            if(!uuid.test(technicianId||'')||!nativeDate(expectedUpdatedAt)||!uuid.test(requestId||''))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新讀取技師設定後再試。');
            const result=await db.rpc('platform_root_discard_technician_profile',{
              p_slug:tenant.business,p_session_hash:digest,p_technician_id:technicianId,
              p_expected_updated_at:expectedUpdatedAt,p_request_id:requestId,
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(writeRosterProfile){
            const {technicianId,expectedUpdatedAt,isActive,name,sortOrder,gender,allowedServiceIds,requestId}=body;
            const lifecycleOnly=body.lifecycleOnly===true;
            if(typeof isActive!=='boolean'||(technicianId!=null&&(!uuid.test(technicianId)||!nativeDate(expectedUpdatedAt)))||
              (technicianId==null&&expectedUpdatedAt!=null)||
              (lifecycleOnly&&(!technicianId||['name','sortOrder','gender','allowedServiceIds'].some(key=>Object.hasOwn(body,key)))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新讀取技師設定後再試。');
            const input={technicianId:technicianId??null,expectedUpdatedAt:expectedUpdatedAt??null,isActive,lifecycleOnly};
            if(!lifecycleOnly){
              if(typeof name!=='string'||!name.trim()||name.trim().length>80||/[\u0000-\u001f\u007f]/.test(name)||
                 !['male','female'].includes(gender)||!Number.isSafeInteger(sortOrder)||sortOrder<0||sortOrder>9999||
                 !Array.isArray(allowedServiceIds)||allowedServiceIds.length>200||allowedServiceIds.some(id=>!uuid.test(id||''))||
                 !uuid.test(requestId||''))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認技師名稱、性別、排序或服務項目。');
              const operating=tenant.features?.booking===true&&tenant.features?.technician!==false;
              const availability=operating&&body.availability!==undefined?technicianSetupInput(body.availability,Boolean(technicianId)):undefined;
              if (availability===null) throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請檢查上班時間與休假日期。');
              Object.assign(input,{requestId,profile:{name:name.trim(),gender,sortOrder,active:isActive,serviceIds:allowedServiceIds,
                ...(availability?{availability}:{})}});
              input.hash=await payloadHash(input);
            }
            const saved=await db.rpc('platform_root_native_roster_profile',{p_slug:tenant.business,p_session_hash:digest,p_input:input});
            if(saved.error){
              if(['WORKBENCH_SESSION_INVALID','PLATFORM_ADMIN_REQUIRED','BUSINESS_FORBIDDEN','TENANT_REAUTH_REQUIRED'].includes(saved.error.message))
                throw databaseError(saved.error);
              if(saved.error.message==='PLATFORM_CONFLICT')throw new PlatformError(409,'CONFLICT','技師資料已被其他操作更新，請重新整理。');
              throw technicianDatabaseError(saved.error);
            }
            return json({ok:true,data:saved.data});
          }
          if(ticketRule){
            const [rule,key,save]=ticketRule;
            const value=save?body[key]:null;
            if(save&&(!nativeDate(body.expectedUpdatedAt)||(rule==='visibility'?
              !['eligible_only','higher_preview'].includes(value):!Number.isSafeInteger(value)||value<0||value>50)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認票券使用設定或重新載入。');
            const response=await db.rpc('platform_root_native_ticket_rules',{
              p_slug:tenant.business,p_session_hash:digest,p_rule:rule,
              p_expected_updated_at:save?body.expectedUpdatedAt:null,p_input:save?{value}:null,
            });
            if(response.error)throw databaseError(response.error);
            return json({ok:true,data:{[key]:response.data.value,updatedAt:response.data.updatedAt,
              ...(response.data.pendingActivation===true?{pendingActivation:true,draftConflict:response.data.draftConflict===true}:{}),
              ...(response.data.draftConflict===true?{draftConflict:true}:{})}});
          }
          if(readModuleLine||writeModuleLine){
            const callLine=async(action,feature=null,input={})=>{
              const response=await db.rpc('platform_root_native_module_line',{
                p_slug:tenant.business,p_session_hash:digest,p_action:action,p_feature:feature,p_input:input,
              });
              if(response.error)throw databaseError(response.error);
              if(response.data?.authorization!=='platform-root'||response.data.tenant?.slug!==tenant.business)
                throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認此商家的 LINE 設定。');
              return {...response.data,tenant:{...response.data.tenant,
                configurableLineFeatures:CLIENT_VERSION_SURFACES.filter(key=>record(response.data.tenant.moduleLine?.[key])),
              }};
            };
            if(readModuleLine)return json({ok:true,data:await callLine('get')});
            const {feature,purpose,mode,expectedVersion,requestId}=body;
            if(!CLIENT_VERSION_SURFACES.includes(feature)||!uuid.test(requestId||'')||
              !Number.isSafeInteger(expectedVersion)||expectedVersion<1)
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入這個入口的 LINE 設定。');
            const current=(await callLine('get')).tenant;
            const selected=current.moduleLine?.[feature];
            if(!record(selected))throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未開放設定。');
            if(body.action==='platform.line.save'){
              const key={membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'}[feature];
              const ownerLine=body.line;
              const login=typeof ownerLine?.memberChannelId==='string'?ownerLine.memberChannelId.trim():'';
              const liff=typeof ownerLine?.[key]==='string'?ownerLine[key].trim():'';
              if(!/^\d{5,30}$/.test(login)||!/^\d{5,30}-[A-Za-z0-9_-]{1,75}$/.test(liff)||!liff.startsWith(login+'-'))
                throw new PlatformError(400,'INVALID_TENANT','請確認 LIFF 與此功能的 Login Channel 一致。');
              const line={adminChannelId:current.line?.adminChannelId||'',adminLiffId:current.line?.adminLiffId||'',
                memberChannelId:login,[key]:liff,messagingChannelId:selected?.line?.messagingChannelId||''};
              const hash=await payloadHash({feature,expectedVersion,line});
              return json({ok:true,data:await callLine('line.save',feature,{line,hash,requestId,expectedVersion})});
            }
            if(purpose!=='member'||!['disabled','custom'].includes(mode))
              throw new PlatformError(400,'INVALID_NOTIFICATION_ROUTE','請使用對應的會員通知設定入口。');
            validateNotificationRoute(body);
            const channel=mode==='custom'?body.messagingChannelId:null;
            let envelope=null;
            if(mode==='custom'){
              const key=tenant.tenantId+':'+feature+':notify:member';
              if(body.channelAccessToken){
                await verifyNotificationToken(body.channelAccessToken,channel,fetchImpl);
                envelope=await sealCredentials(key,{channelAccessToken:body.channelAccessToken},await encryptionKey());
              }else{
                if(selected?.notifications?.member?.mode!=='custom'||selected.notifications.member.channelId!==channel)
                  throw new PlatformError(400,'INVALID_NOTIFICATION_CREDENTIALS','新增通道、換通道或重新啟用時須輸入 Token。');
                const stored=await db.rpc('platform_root_native_module_line_envelope',{
                  p_slug:tenant.business,p_session_hash:digest,p_feature:feature,p_channel:channel,
                });
                if(stored.error)throw databaseError(stored.error);
                envelope=stored.data;
                if(!envelope)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','找不到可沿用的通知憑證。');
                const credential=await openCredentials(key,envelope,await encryptionKey());
                await verifyNotificationToken(credential.channelAccessToken,channel,fetchImpl);
              }
            }
            const hash=await payloadHash({feature,expectedVersion,mode,channel,token:mode==='custom'?body.channelAccessToken:null});
            return json({ok:true,data:await callLine('notification.save',feature,{mode,channel,envelope,expectedVersion,requestId,hash})});
          }
          if(readClientDisplay||writeClientDisplay){
            let input={};
            if(writeClientDisplay){
              const visibility=body.versionVisibility;
              if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1||
                typeof body.title!=='string'||Array.from(body.title.trim()).length>60||/[\u0000-\u001f\u007f]/.test(body.title)||
                (visibility!==undefined&&(!record(visibility)||!Object.keys(visibility).length||
                 Object.entries(visibility).some(([key,value])=>!CLIENT_VERSION_SURFACES.includes(key)||typeof value!=='boolean'))))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認抬頭、版本號與用戶端設定。');
              const title=body.title.trim()||null;
              const hash=await payloadHash({expectedVersion:body.expectedVersion,title,...(visibility?{visibility}:{})});
              input={requestId:body.requestId,expectedVersion:body.expectedVersion,title,hash,...(visibility?{versionVisibility:visibility}:{})};
            }
            const display=await db.rpc('platform_root_native_client_display',{
              p_slug:tenant.business,p_session_hash:digest,p_action:writeClientDisplay?'save':'get',p_input:input,
            });
            if(display.error)throw databaseError(display.error);
            return json({ok:true,data:{...display.data,tenant:{
              ...display.data.tenant,clientVersionFeatures:CLIENT_VERSION_SURFACES,
            }}});
          }
          if(readTechnicianReview){
            const reviewed=await db.rpc('platform_root_native_technician_review_read',{
              p_slug:tenant.business,p_session_hash:digest,
            });
            if(reviewed.error)throw reviewed.error.message==='TECHNICIAN_UNAVAILABLE'?
              technicianDatabaseError(reviewed.error):databaseError(reviewed.error);
            return json({ok:true,data:reviewed.data});
          }
          const nativeLeaveRead=body.action==='platform.technician.leave-policy.get';
          const nativeLeaveSave=body.action==='platform.technician.leave-policy.save';
          if(nativeLeaveRead||nativeLeaveSave){
            const response=await db.rpc('platform_root_native_technician_availability',{
              p_slug:tenant.business,p_session_hash:digest,p_action:nativeLeaveSave?'policy.save':'policy.get',p_technician:null,
              p_input:nativeLeaveSave?{version:body.version,policy:body.policy}:{},
            });
            if(response.error)throw ['TECHNICIAN_LEAVE_INVALID_POLICY','TECHNICIAN_UNAVAILABLE'].includes(response.error.message)?
              technicianDatabaseError(response.error):databaseError(response.error);
            return json({ok:true,data:response.data});
          }
          if(discardTechnicianVacation){
            if(!uuid.test(body.technicianId||'')||!(/^[a-f0-9]{64}$/).test(body.expectedVersion||''))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新讀取這位技師的排班資料再試。');
            const response=await db.rpc('platform_root_native_technician_availability',{
              p_slug:tenant.business,p_session_hash:digest,p_action:'vacation.discard-draft',p_technician:body.technicianId,
              p_input:{expectedVersion:body.expectedVersion},
            });
            if(response.error)throw databaseError(response.error);
            return json({ok:true,data:response.data});
          }
          if(readTechnician||writeTechnician){
            const technicianOps={
              'platform_admin_technician_availability':['get','schedule.save','vacation.add','vacation.save','vacation.remove','vacation.month-confirm'],
            };
            let reviewNotice;
            const bridge={rpc:async(name,args)=>{
              // Only the successful, scoped review transaction may request
              // its own route credentials from the existing dispatch helper.
              if(name==='platform_technician_credentials'&&reviewNotice&&args.p_tenant_id===tenant.tenantId&&
                args.p_messaging_channel_id===reviewNotice.messagingChannelId&&args.p_revision===reviewNotice.revision){
                reviewNotice=null;
                return db.rpc(name,args);
              }
              if(args.p_actor!==tenant.actor||args.p_tenant_id!==tenant.tenantId||args.p_issued_at!==tenant.issuedAt)
                throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
              const line=name==='platform_technician_admin'&&
                ((args.p_action==='get'&&(readTechnicianLine||writeTechnicianLine))||
                 (args.p_action==='settings.save'&&writeTechnicianLine));
              const lifecycle=writeTechnicianLifecycle&&name==='platform_technician_roster_lifecycle'&&
                body.action==='platform.technician.'+args.p_action;
              const reviewed=writeTechnicianReview&&(
                (name==='platform_technician_admin'&&body.action==='platform.technician.'+args.p_action)||
                (name==='platform_technician_review_provisioning'&&body.action==='platform.technician.review'&&args.p_action==='approve'));
              if(!line&&!lifecycle&&!reviewed&&(!Object.hasOwn(technicianOps,name)||!technicianOps[name].includes(args.p_action)))
                throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
              const response=line?await db.rpc('platform_root_native_technician_line',{
                p_slug:tenant.business,p_session_hash:digest,p_action:args.p_action,p_input:args.p_body,
              }):lifecycle?await db.rpc('platform_root_native_technician_roster_lifecycle',{
                p_slug:tenant.business,p_session_hash:digest,p_action:args.p_action,p_technician_id:args.p_technician_id,
                p_expected_updated_at:args.p_expected_updated_at,p_expected_application_id:args.p_expected_application_id,
                p_request_id:args.p_request_id,
              }):reviewed?await db.rpc('platform_root_native_technician_review_write',{
                p_slug:tenant.business,p_session_hash:digest,p_action:args.p_action,p_input:args.p_body,
              }):await db.rpc('platform_root_native_technician_availability',{
                p_slug:tenant.business,p_session_hash:digest,p_action:args.p_action,
                p_technician:args.p_technician_id,p_input:args.p_body,
              });
              if(['WORKBENCH_SESSION_INVALID','PLATFORM_ADMIN_REQUIRED','BUSINESS_FORBIDDEN','TENANT_REAUTH_REQUIRED','TECHNICIAN_VACATION_DRAFT_CONFLICT']
                .includes(response.error?.message))throw databaseError(response.error);
              if(reviewed&&!response.error&&body.action==='platform.technician.review')reviewNotice=response.data?.notification;
              return response;
            }};
            const data=await technicianAdmin({db:bridge,actor:tenant.actor,issuedAt:tenant.issuedAt,
              tenant:{id:tenant.tenantId,name:tenant.name,features:tenant.features},body,encryptionKey,fetchImpl,renderTechnicianReviewNotice,
              allowClosedLineSettings:readTechnicianLine||writeTechnicianLine,
              allowClosedScheduleSettings:['platform.technician.availability.get','platform.technician.availability.schedule.save','platform.technician.availability.vacation.save'].includes(body.action)});
            return json({ok:true,data});
          }

          const validDate=nativeDate;
          const input={};
          const points=async(action,args)=>{
            const result=await db.rpc('platform_root_native_admin_points',{
              p_slug:tenant.business,p_session_hash:digest,p_action:action,p_input:args,
            });
            if(result.error)throw databaseError(result.error);
            return result.data;
          };
          const offers=async(action,args={})=>{
            const result=await db.rpc('platform_root_native_admin_offers',{
              p_slug:tenant.business,p_session_hash:digest,p_action:action,p_input:args,
            });
            if(result.error)throw databaseError(result.error);
            return nativeOfferOutput(action,result.data);
          };
          if(nativeOfferReads.has(body.action)||nativeOfferWrites.has(body.action)){
            const action=body.action;
            const args=nativeOfferInput(body,{record,nativeId,nativeDate,uuid});
            if(action==='admin.event-tickets.save'&&Object.hasOwn(body,'calendarDraftOnly')){
              if(body.calendarDraftOnly!==true||!Object.hasOwn(body,'calendarEnabled'))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入日曆開通狀態。');
              args.calendarDraftOnly=true;
            }
            if(action==='admin.event-tickets.save'&&Object.hasOwn(body,'calendarEnabled')){
              if(typeof body.calendarEnabled!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認加入日曆設定。');
              Object.assign(args,{calendarEnabled:body.calendarEnabled,origin});
            }
            if(args.requestId)args.payloadHash=await payloadHash(args);
            return json({ok:true,data:await offers(action,args)});
          }
          if(nativeBookingReads.has(body.action)||nativeBookingWrites.has(body.action)){
            const args=nativeBookingInput(body,{record,nativeDate,uuid});
            const leaveCalendar=body.action==='admin.booking.technician-leave.calendar';
            if(leaveCalendar&&(tenant.settingsOnly===true||tenant.features?.booking!==true||tenant.features?.technician===false))
              throw new PlatformError(403,'BUSINESS_FORBIDDEN','目前沒有此商家的技師休假日曆權限。');
            if(body.action==='admin.booking.manage.bootstrap')
              args.scheduledPrices=publicSupabaseUrl==='https://bmwhojszsnxliekkhrka.supabase.co';
            if(args.requestId)args.payloadHash=await payloadHash(args);
            const result=await db.rpc('platform_root_native_booking_settings',{
              p_slug:tenant.business,p_session_hash:digest,p_action:body.action,p_input:args,
            });
            if(result.error){
              if(body.action==='admin.booking.risk.save'&&result.error.message==='PLATFORM_CONFLICT')
                throw new PlatformError(409,'BOOKING_CONFLICT','爽約政策版本已更新，請重新載入。');
              throw databaseError(result.error);
            }
            if(leaveCalendar&&body.scope!==undefined&&!validScopedLeaveCalendar(result.data,body.scope,args.startDate,args.endDate))
              throw new PlatformError(503,'TECHNICIAN_LEAVE_CALENDAR_UNAVAILABLE','暫時無法載入技師休假標記。');
            return json({ok:true,data:result.data});
          }
          if(nativeCatalogReads.has(body.action)||nativeCatalogWrites.has(body.action)){
            const args=nativeCatalogInput(body,{record,nativeDate,uuid,pricePublishTime,
              scheduledPrices:publicSupabaseUrl==='https://bmwhojszsnxliekkhrka.supabase.co'});
            if(args.requestId)args.payloadHash=await payloadHash([body.action,args]);
            const result=await db.rpc('platform_root_native_booking_catalog',{
              p_slug:tenant.business,p_session_hash:digest,p_action:body.action,p_input:args,
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(nativeFixedReads.has(body.action)||nativeFixedWrites.has(body.action)){
            const args=nativeFixedInput(body,{record,nativeId,nativeDate,uuid});
            if(args.requestId)args.payloadHash=await payloadHash(args);
            const result=await db.rpc('platform_root_native_fixed_offer_settings',{
              p_slug:tenant.business,p_session_hash:digest,p_action:body.action,p_input:args,
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:nativeFixedOutput(result.data)});
          }
          if(offerCopy){
            const requestId=typeof body.requestId==='string'&&body.requestId.startsWith('COPY-')?body.requestId.slice(5):'';
            if(!uuid.test(requestId)||!nativeId(body.sourceId)||typeof body.title!=='string'||body.title.trim().length<1||body.title.length>100)
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認要複製的票券與名稱。');
            if(body.draftOnly!==undefined&&typeof body.draftOnly!=='boolean')
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新開啟票券設定。');
            const title=body.title.trim();
            const identity=[body.kind,body.sourceId,title];
            const preconfigure=body.draftOnly===true;
            if(preconfigure&&!nativeDate(body.expectedUpdatedAt))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','來源票券版本有誤，請重新載入。');
            const result=await db.rpc(preconfigure?'platform_root_native_offer_draft_copy':'platform_root_native_offer_copy',{
              p_slug:tenant.business,p_session_hash:digest,p_kind:body.kind,p_id:body.sourceId,
              p_title:title,p_request_id:requestId,
              ...(preconfigure?{p_source_version:body.expectedUpdatedAt}:{}),
              p_payload_hash:await payloadHash(preconfigure?[...identity,body.expectedUpdatedAt,'draft']:identity),
            });
            if(result.error)throw databaseError(result.error);
            return json({ok:true,data:result.data});
          }
          if(pointsRoute){
            const action=body.action;
            const invalid=()=>new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認集點卡或票券設定與版本。');
            if(action==='admin.pointcards.save'||action==='admin.tickets.save'){
              const isCard=action==='admin.pointcards.save', value=isCard?body.card:body.ticket;
              if(!record(value)||!uuid.test(body.requestId||''))throw invalid();
              input.id=(isCard?value.cardId:value.ticketTemplateId)||null;
              input.expectedUpdatedAt=body.expectedUpdatedAt||null;
              if((input.id!==null&&(!nativeId(input.id)||!nativeDate(input.expectedUpdatedAt)))
                ||(input.id===null&&input.expectedUpdatedAt!==null))throw invalid();
              input.requestId=body.requestId;
              input.definition=nativeFields(value,isCard
                ? ['title','status','accent','styleKey','expiryMode','expiresOn','usageMethod','usageInstructions','benefitDescription','rewards']
                : ['title','ticketType','description','usageMethod','usageInstructions','status','requiresLocation','redemptionLocations','prizes']);
              if(isCard){
                if(!Array.isArray(value.rewards)||value.rewards.length<1||value.rewards.length>30||value.rewards.some(row=>!record(row)))
                  throw invalid();
                input.definition.rewards=value.rewards.map(row=>({
                  ...nativeFields(row,['thresholdStamps','ticketTemplateId']),
                  requiredServiceMatchMode:row.requiredServiceMatchMode==='all'?'all':'any',
                  requiredServiceIds:row.requiredServiceMatchMode==='groups'?[]:row.requiredServiceIds,
                  requiredServiceGroups:row.requiredServiceMatchMode==='groups'?row.requiredServiceGroups:[],
                }));
              }
              input.payloadHash=await payloadHash(input);
            }else if(['admin.pointcards.archive','admin.pointcards.delete','admin.tickets.delete'].includes(action)){
              input.id=action==='admin.tickets.delete'?body.ticketTemplateId:body.cardId;
              if(!nativeId(input.id)||!nativeDate(body.expectedUpdatedAt))throw invalid();
              input.expectedUpdatedAt=body.expectedUpdatedAt;
            }else if(action==='admin.pointcards.reorder'){
              if(!Array.isArray(body.cardOrders)||body.cardOrders.length<1||body.cardOrders.length>200||
                body.cardOrders.some(o=>!record(o)||!nativeId(o.cardId)||!nativeDate(o.expectedUpdatedAt)
                  ||!Number.isInteger(o.sortOrder)||o.sortOrder<0||o.sortOrder>199))
                throw invalid();
              input.cardOrders=body.cardOrders.map(row=>nativeFields(row,['cardId','expectedUpdatedAt','sortOrder']));
            }else if(action==='admin.settings.copy'){
              const requestId=typeof body.requestId==='string'&&body.requestId.startsWith('COPY-')?body.requestId.slice(5):'';
              if(!uuid.test(requestId)||!nativeId(body.sourceId)||typeof body.title!=='string'||body.title.trim().length<1||body.title.length>100)throw invalid();
              Object.assign(input,{requestId,id:body.sourceId,title:body.title.trim(),kind:body.kind});
              input.payloadHash=await payloadHash(input);
            }
            const output=await points(action,input);
            if(['admin.pointcards.delete','admin.tickets.delete','admin.settings.copy'].includes(action))return json({ok:true,data:output});
            const data=nativePointsDto(output);
            if(output.cardId)return json({ok:true,data:{card:data.cards.find(row=>row.cardId===output.cardId)||null}});
            if(output.ticketTemplateId)return json({ok:true,data:{ticket:data.tickets.find(row=>row.ticketTemplateId===output.ticketTemplateId)||null}});
            return json({ok:true,data});
          }
          if(body.action==='admin.member-tiers.save'){
            if(!Array.isArray(body.tierSettings)||body.tierSettings.length!==4)
              throw new PlatformError(400,'INVALID_TIER_SETTINGS','請確認會員階級設定。');
            if(body.draftOnly!==undefined&&typeof body.draftOnly!=='boolean')
              throw new PlatformError(400,'INVALID_TIER_SETTINGS','請重新開啟會員等級設定。');
            input.tierSettings=body.tierSettings;
            if(body.draftOnly!==undefined)input.draftOnly=body.draftOnly;
          }
          if(['admin.terms.draft.save','admin.terms.activate'].includes(body.action)){
            if(!uuid.test(body.requestId||'')||(body.id!=null&&(!uuid.test(body.id)||!validDate(body.expectedUpdatedAt)))
              ||(body.action==='admin.terms.activate'&&!body.id))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入會員條款與版本。');
            Object.assign(input,{requestId:body.requestId,id:body.id??null,expectedUpdatedAt:body.expectedUpdatedAt??null});
            if(body.action==='admin.terms.draft.save'){
              const {version,title,summary,body:termsBody,required,effectiveAt,reconsentExisting}=body;
              if(typeof version!=='string'||typeof title!=='string'||typeof summary!=='string'||typeof termsBody!=='string'
                ||version.length>40||title.length>120||summary.length>500||termsBody.length>20000
                ||typeof required!=='boolean'||typeof reconsentExisting!=='boolean'||!validDate(effectiveAt))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員條款的文字、生效時間與是否必讀。');
              input.terms={version,title,summary,body:termsBody,required,effectiveAt,reconsentExisting};
            }
            input.payloadHash=await payloadHash(input);
          }
          // Capture the invalidation marker before reading the dashboard, so
          // writes racing the reads remain visible at the next reconciliation.
          const [syncRevision,relayDeliveryRevision]=body.action==='admin.bootstrap'?await Promise.all([
            readNativeSyncRevision&&uuid.test(tenant.tenantId)?readNativeSyncRevision(tenant).catch(()=>undefined):undefined,
            rootRelayMarker(),
          ]):[];
          const native=await db.rpc('platform_root_native_admin_settings',{
            p_slug:tenant.business,p_session_hash:digest,p_action:body.action,p_input:input,
          });
          if(native.error)throw databaseError(native.error);
          if(body.action==='admin.bootstrap'){
            const f=native.data?.features;
            const mayReadPoints=readNativeTodayPoints&&tenant.settingsOnly!==true&&
              tenant.features?.points===true&&f?.points===true&&uuid.test(tenant.tenantId);
            const mayReadBooking=readNativeBookingSummary&&tenant.settingsOnly!==true&&
              tenant.features?.booking===true&&f?.booking===true&&uuid.test(tenant.tenantId);
            const includeSnapshots=mayReadBooking&&snapshotFeatureEnabled(tenant.features)&&snapshotFeatureEnabled(f);
            const panels=await Promise.all([
              mayReadBooking?readNativeBookingSummary(tenant,Boolean(includeSnapshots)).then(bookingSummary=>({bookingSummary})):{},
              mayReadPoints?readNativeTodayPoints(tenant).then(todayEntryCount=>({stats:{todayEntryCount}})):{},
              f?.points===true?points('admin.pointcards.list',{}).then(nativePointsDto):{},
              f?.events===true?offers('admin.event-tickets.list'):{},
              f?.calendar===true?offers('admin.calendar-items.list'):{},
              readMerchantForwardingUsage({db,verified:true,tenantId:tenant.tenantId,projectUrl:publicSupabaseUrl,expiresAt:tenant.expiresAt}).then(merchantUsage=>({merchantUsage})),
            ]);
            if(mayReadPoints||mayReadBooking){
              const confirmed=await db.rpc('platform_root_merchant_workbench_session',{
                p_slug:tenant.business,p_surface:'admin',p_session_hash:digest,
              });
              if(confirmed.error)throw databaseError(confirmed.error);
              const live=confirmed.data;
              if(live?.tenantId!==tenant.tenantId||live.actor!==tenant.actor||live.business!==tenant.business)
                throw new PlatformError(401,'WORKBENCH_SESSION_INVALID','工作台登入已失效，請重新開啟。');
              if(live.settingsOnly===true||(mayReadPoints&&live.features?.points!==true)||
                (mayReadBooking&&live.features?.booking!==true)||(includeSnapshots&&!snapshotFeatureEnabled(live.features)))
                throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','商家功能設定已更新，請重新開啟。');
            }
            const data=panels.reduce((prev,panel)=>({...prev,...panel,stats:{...prev.stats,...panel.stats}}),native.data);
            if(membershipRewardsEnabled&&tenant.settingsOnly!==true&&tenant.features?.membership===true&&f?.membership===true){
              data.operatorCapabilities={...data.operatorCapabilities,
                membershipSettings:{...data.operatorCapabilities?.membershipSettings,rewards:true},
                memberGrantOptions:{...data.operatorCapabilities?.memberGrantOptions,
                  points:tenant.features.points===true&&f.points===true,serviceTime:true}};
            }
            return json({ok:true,data:{...data,syncRevision,...(relayDeliveryRevision?{relayDeliveryRevision}:{}),configurableFeatures:{...data.configurableFeatures,membership:data.tierSettingsPending===true,booking:true,events:true,eventDefinitions:true,activityDefinitions:true}}});
          }
          return json({ok:true,data:native.data});
        }
        const deskSettingsOnly=tenant.settingsOnly===true;
        if(body.action==='platform.frontdesk.access')
          return json({ok:true,data:{authorization:'platform-root',...(deskSettingsOnly?{settingsOnly:true}:{}),tenant:{
            name:tenant.name,slug:tenant.business,status:'active',expired:false,onboarding:{adminReady:true},
            features:{booking:tenant.features?.booking===true,frontdesk:tenant.features?.frontdesk===true},
          }}});
        if(body.action==='platform.frontdesk.history.list'){
          if(deskSettingsOnly)
            throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','櫃檯功能開通後才可查看預約紀錄。');
          if(!['confirmed','rejected'].includes(body.status))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇有效的櫃檯預約紀錄分類。');
          const history=await db.rpc('platform_root_native_frontdesk_history',{
            p_slug:tenant.business,p_session_hash:digest,p_status:body.status,
          });
          if(history.error)throw databaseError(history.error);
          return json({ok:true,data:history.data});
        }
        if(body.action==='platform.frontdesk.settings.discard'){
          if(!deskSettingsOnly)throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','只有尚未套用的櫃檯設定可撤回。');
          if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1)
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','操作識別碼或版本不正確。');
          const input={requestId:body.requestId,expectedVersion:body.expectedVersion};
          const discarded=await db.rpc('platform_root_closed_frontdesk_line',{
            p_slug:tenant.business,p_session_hash:digest,p_action:'line.discard',
            p_input:{...input,payloadHash:await payloadHash(['line.discard',input])},
          });
          if(discarded.error)throw databaseError(discarded.error);
          return json({ok:true,data:discarded.data});
        }
        if(deskSettingsOnly&&['platform.frontdesk.shared-ops.source.get','platform.frontdesk.shared-ops.source.save',
          'platform.frontdesk.shared-ops.source.label.save'].includes(body.action)){
          const bridge={rpc:(name,args)=>{
            if(name!=='platform_merchant_frontdesk_labeled_choice'||args.p_actor!==tenant.actor
              ||args.p_tenant_id!==tenant.tenantId||args.p_issued_at!==tenant.issuedAt)
              throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
            return db.rpc('platform_root_closed_assigned_frontdesk',{p_slug:tenant.business,p_session_hash:digest,
              p_action:args.p_action,p_enabled:args.p_enabled,p_source_version:args.p_source_version??body.sourceVersion??null,
              p_display_name:args.p_display_name,p_version:args.p_display_name_version});
          }};
          const settings=await sharedFrontdeskMerchant({db:bridge,body,actor:tenant.actor,issuedAt:tenant.issuedAt,allowClosedSource:true,
            tenant:{id:tenant.tenantId,features:tenant.features,capabilities:{dataPlaneVerified:true}}});
          return json({ok:true,data:settings});
        }
        if(deskSettingsOnly){
          const lineSettings=body.action==='platform.frontdesk.settings.save';
          if(!lineSettings&&!['platform.frontdesk.get','platform.frontdesk.preferences.save','platform.frontdesk.rejection-settings.save'].includes(body.action))
            throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','櫃檯功能開通後才可執行此操作。');
          const draft=(action,input={})=>db.rpc('platform_root_closed_frontdesk_preferences',{
            p_slug:tenant.business,p_session_hash:digest,p_action:action,p_input:input,
          });
          if(body.action==='platform.frontdesk.get'){
            const settings=await draft('get');
            if(settings.error)throw databaseError(settings.error);
            return json({ok:true,data:settings.data});
          }
          const bridge={rpc:async(name,args)=>{
            if(args.p_actor!==tenant.actor||args.p_tenant_id!==tenant.tenantId||args.p_issued_at!==tenant.issuedAt)
              throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
            let saved;
            if(lineSettings&&args.p_action==='settings.save'&&['platform_frontdesk_replay','platform_frontdesk_admin'].includes(name)){
              const replay=name==='platform_frontdesk_replay';
              saved=await db.rpc('platform_root_closed_frontdesk_line',{p_slug:tenant.business,p_session_hash:digest,
                p_action:replay?'line.replay':'line.save',p_input:replay?{requestId:args.p_request_id,payloadHash:args.p_hash}:args.p_body});
            }else if(lineSettings&&['platform_frontdesk_default_opt_in','platform_frontdesk_borrowed_opt_in'].includes(name)){
              const borrowed=name==='platform_frontdesk_borrowed_opt_in';
              saved=await db.rpc('platform_root_closed_frontdesk_line',{p_slug:tenant.business,p_session_hash:digest,
                p_action:borrowed?'line.borrowed.save':'line.default.save',p_input:{requestId:args.p_request_id,payloadHash:args.p_payload_hash,
                  expectedVersion:args.p_expected_version,loginChannelId:args.p_login_channel,liffId:args.p_liff_id,enabled:args.p_enabled,
                  ...(borrowed?{sourceTenantId:args.p_source_tenant_id}:{})}});
            }else if(name==='platform_frontdesk_admin'&&['preferences.save','rejection-settings.save'].includes(args.p_action)){
              saved=await draft(args.p_action,args.p_body);
            }else throw new PlatformError(403,'WORKBENCH_ACTION_UNAVAILABLE','工作台未開放此操作。');
            if(saved.error)throw databaseError(saved.error);
            return saved;
          }};
          const data=await frontdeskAdmin({db:bridge,body,actor:tenant.actor,issuedAt:tenant.issuedAt,
            tenant:{id:tenant.tenantId,features:tenant.features},encryptionKey,fetchImpl,allowClosedPreferences:true,allowClosedLine:lineSettings});
          return json({ok:true,data});
        }
        const call=async(action,input={})=>{
          const response=await db.rpc('platform_root_native_frontdesk_settings',{
            p_slug:tenant.business,p_session_hash:digest,p_action:action,p_input:input,
          });
          // A revocation or expiry after the read-time preflight remains an
          // authorization failure, even when discovered inside a native write.
          if(response.error&&['WORKBENCH_SESSION_INVALID','PLATFORM_ADMIN_REQUIRED'].includes(response.error.message))
            throw databaseError(response.error);
          return response;
        };
        if(['platform.frontdesk.shared-ops.get','platform.frontdesk.shared-ops.save'].includes(body.action)){
          if(writeDesk&&typeof body.enabled!=='boolean')throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇櫃檯作業模式。');
          const consent=await call(writeDesk?'consent.save':'consent.get',writeDesk?{enabled:body.enabled}:{});
          if(consent.error)throw databaseError(consent.error);
          return json({ok:true,data:consent.data});
        }
        if(body.action.startsWith('platform.frontdesk.shared-ops.source.')){
          const bridge={rpc:(name,args)=>{
            if(name!=='platform_merchant_frontdesk_labeled_choice'||args.p_actor!==tenant.actor
              ||args.p_tenant_id!==tenant.tenantId||args.p_issued_at!==tenant.issuedAt
              ||!['get','save','label.save'].includes(args.p_action))
              throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法確認此商家的共用櫃檯權限。');
            return call('source.'+args.p_action,{enabled:args.p_enabled,sourceVersion:args.p_source_version,
              displayName:args.p_display_name,displayNameVersion:args.p_display_name_version});
          }};
          const source=await sharedFrontdeskMerchant({db:bridge,actor:tenant.actor,issuedAt:tenant.issuedAt,
            tenant:{id:tenant.tenantId,features:tenant.features,capabilities:{dataPlaneVerified:true}},body});
          return json({ok:true,data:source});
        }
        if(readDesk){
          const settings=await call('get');
          if(settings.error)throw databaseError(settings.error);
          return json({ok:true,data:body.action==='platform.frontdesk.get'?settings.data:settings.data?.notificationSource});
        }
        const bridge={rpc:(name,args)=>{
          if(args.p_actor!==tenant.actor||args.p_tenant_id!==tenant.tenantId||args.p_issued_at!==tenant.issuedAt)
            throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法確認此商家的櫃檯權限。');
          if(name==='platform_frontdesk_admin'&&['staff.save','staff.batch','staff.delete','preferences.save','rejection-settings.save','settings.save'].includes(args.p_action))
            return call(args.p_action==='settings.save'?'line.save':args.p_action,args.p_body);
          if(name==='platform_frontdesk_share_save')
            return call('notification-share.save',{recipientSlug:args.p_recipient_slug,active:args.p_active,
              requestId:args.p_request_id,payloadHash:args.p_payload_hash});
          if(name==='platform_frontdesk_replay'&&args.p_action==='settings.save')
            return call('line.replay',{requestId:args.p_request_id,payloadHash:args.p_hash});
          if(name==='platform_frontdesk_default_opt_in'||name==='platform_frontdesk_borrowed_opt_in')
            return call(name==='platform_frontdesk_default_opt_in'?'line.default.save':'line.borrowed.save',{
              requestId:args.p_request_id,payloadHash:args.p_payload_hash,expectedVersion:args.p_expected_version,
              loginChannelId:args.p_login_channel,liffId:args.p_liff_id,enabled:args.p_enabled,
              sourceTenantId:args.p_source_tenant_id??null});
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','工作台未開放此操作。');
        }};
        const settings=await frontdeskAdmin({db:bridge,body,actor:tenant.actor,issuedAt:tenant.issuedAt,
          tenant:{id:tenant.tenantId,features:tenant.features},encryptionKey,fetchImpl});
        return json({ok:true,data:settings});
      }
      if (typeof body.idToken !== 'string' || !body.idToken || body.idToken.length > 10_000) throw new PlatformError(401,'AUTH_REQUIRED','請使用 LINE 帳號登入。');
      // Cached admin pages may still send this action. Retire it before any
      // tenant lookup, provider request, or notification claim.
      if(body.action==='platform.notifications.test' && body.purpose==='member')
        throw new PlatformError(410,'MEMBER_NOTIFICATION_TEST_RETIRED','會員通知不再提供試發，請以會員身分使用實際功能驗證通知。');
      const qualificationAction = ['platform.qualification.bootstrap','platform.qualification.submit','platform.qualification.list','platform.qualification.review','platform.qualification.remove'].includes(body.action);
      const merchantAction = ['platform.merchant.list','platform.merchant.get','platform.merchant.submit','platform.merchant.review',
        'platform.merchant-application.remove','platform.root.merchant-application.remove'].includes(body.action);
      if ((qualificationAction || merchantAction) && body.business !== undefined)
        throw new PlatformError(400,'PLATFORM_INVALID_INPUT','資格與商家申請不接受商家入口。');
      const frontdeskActions = ['platform.frontdesk.access','platform.frontdesk.get','platform.frontdesk.notification-source.get','platform.frontdesk.history.list','platform.frontdesk.settings.save','platform.frontdesk.notification-share.save','platform.frontdesk.preferences.save','platform.frontdesk.rejection-settings.save','platform.frontdesk.staff.save','platform.frontdesk.staff.batch','platform.frontdesk.staff.delete'];
      const frontdeskAction = frontdeskActions.includes(body.action);
      const technicianAction = isTechnicianAdminAction(body.action);
      const merchantSharedFrontdeskAction = sharedFrontdeskMerchantAction(body.action);
      const applicantAction = frontdeskAction || technicianAction || merchantSharedFrontdeskAction || ['platform.member-oa.inspect','platform.member-oa.readiness','platform.webhook.status','platform.webhook.check','platform.settings.access','platform.admin.idle','platform.application.bootstrap','platform.application.ensure','platform.application.submit','platform.shared-login.save','platform.shared-login-notification.save','platform.assigned-liff.confirm','platform.assigned-liff.get','platform.line.save','platform.notifications.save','platform.notifications.test','platform.notification-recipient.status','platform.notification-recipient.config.save',
        'platform.mobilerun.reply.read','platform.mobilerun.reply.save','platform.notification-recipient.begin','platform.notification-recipient.progress','platform.notification-recipient.finish','platform.notification-recipient.revoke','platform.notification-recipient.test',
        'platform.merchant-admin.request','platform.merchant-admin.list','platform.merchant-admin.review',
        'platform.qualification.bootstrap','platform.qualification.submit','platform.merchant.list','platform.merchant.get','platform.merchant.submit','platform.merchant-application.remove','platform.title.save','platform.merchant-name.get','platform.merchant-name.save'].includes(body.action);
      let merchantAdminChannel=null, scopedMerchantId=null, scopedBusiness=null, scopedIdlePolicy=null;
      if (applicantAction && body.business !== undefined) {
        if (typeof body.business !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business) || body.business.length > 40)
          throw new PlatformError(400,'INVALID_BUSINESS','商家入口格式不正確。');
        const context = await db.rpc('platform_business_context',{p_actor:null,p_slug:body.business});
        if (context.error) throw databaseError(context.error);
        if (!context.data) throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法存取此商家設定。');
        const business = publicTenant(context.data);
        scopedMerchantId=business.id;scopedBusiness=business;scopedIdlePolicy=context.data.portal_idle_policy??null;
        if (!business.capabilities.dataPlaneVerified) throw new PlatformError(403,'TENANT_SUSPENDED','此商家尚未開放或已停用。');
        // Trusted tenant record chooses the merchant Login audience.
        // A forged request body cannot select a Channel or grant an owner ID.
        const candidate=business.line?.adminChannelId;
        if (/^\d{5,30}$/.test(candidate||'')
          && business.line?.adminLiffId?.startsWith(candidate+'-'))
          merchantAdminChannel=candidate;
      }
      // JWT aud is untrusted routing data, only selecting an already approved
      // tenant Channel. The LINE verification endpoint authorizes identity.
      // The original deployment Channel remains usable for recovery.
      const hinted=lineTokenAudienceHint(body.idToken);
      const channel=merchantAdminChannel && hinted===merchantAdminChannel
        ? merchantAdminChannel : undefined;
      const identity=applicantAction
        ? await verifyApplicantIdentity(body.idToken,channel)
        : await verifyIdentity(body.idToken);
      const actor = identity.lineUserId;
      const renameMerchant = async (root, targetId) => {
        // Only accept the selected target, the display name and request metadata.
        // Never route tenant identity or credentials from a patch object.
        const allowed = new Set(['action','idToken','expectedVersion','requestId','name',root?'tenantId':'business']);
        const name = typeof body.name === 'string' ? body.name.trim() : '';
        if (Object.keys(body).some(key=>!allowed.has(key)) || !validId(body.requestId)
          || !validVersion(body.expectedVersion) || !name || Array.from(name).length>100
          || /[\u0000-\u001f\u007f-\u009f]/.test(body.name) || (root && !validId(targetId)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','商家名稱必填，最多 100 字，不可包含控制字元；請確認選擇的商家與版本。');
        if (!targetId) throw new PlatformError(403,'BUSINESS_FORBIDDEN','請先選擇已授權的商家。');
        const result=await db.rpc('platform_rename_merchant',{
          p_actor:actor,p_tenant_id:targetId,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_name:name,p_root:root,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:result.data}});
      };

      if(['platform.webhook.status','platform.webhook.check'].includes(body.action))webhookActor=actor;
      const readOnly = ['platform.root.portal-idle.get','platform.mobilerun.reply.read','platform.root.mobilerun.reply.read','platform.root.merchant-workbench.access','platform.root.merchant-entry.grant-message-presets.get','platform.root.merchant-entry.booking-prices.list','platform.root.merchant-entry.booking-prices.get','platform.root.merchant-entry.fixed-tickets.get','platform.root.merchant-entry.member-activities.get','platform.root.merchant-entry.event-tickets.get','platform.root.merchant-entry.booking-no-show.get','platform.root.merchant-entry.point-ticket-templates.get','platform.root.merchant-entry.booking-resources.get','platform.root.merchant-entry.point-cards.get','platform.root.merchant-entry.technician-roster.get','platform.root.merchant-entry.technician-schedule.list','platform.root.merchant-entry.technician-schedule.get','platform.root.merchant-entry.booking-receipt-policy.get','platform.root.merchant-entry.booking-catalog.get','platform.root.merchant-entry.ticket-rules.get','platform.root.merchant-entry.membership-tiers.get','platform.root.merchant-entry.membership-terms.list','platform.root.merchant-entry.technician-line.get','platform.root.merchant-entry.frontdesk-line.get','platform.root.merchant-entry.module-line.get','platform.root.merchant-entry.frontdesk-share.get','platform.root.merchant-entry.booking-common.get','platform.root.merchant-entry.booking-messages.get','platform.root.merchant-entry.settings.get','platform.root.merchant-entry.get','platform.root.frontdesk-shared.source.get','platform.frontdesk.shared-ops.source.get','platform.root.frontdesk-shared.get','platform.frontdesk.shared-ops.get','platform.root.default-frontdesk.get','platform.technician.get','platform.technician.leave-policy.get','platform.settings.access','platform.admin.idle','platform.merchant-name.get','platform.root.merchant-settings.list','platform.root.merchant-owner-permissions.get','platform.member-oa.inspect','platform.member-oa.readiness','platform.webhook.status','platform.bootstrap','platform.application.bootstrap','platform.qualification.bootstrap','platform.qualification.list','platform.merchant.list','platform.merchant.get','platform.frontdesk.access','platform.frontdesk.get','platform.frontdesk.notification-source.get','platform.frontdesk.history.list','platform.notification-recipient.status','platform.notification-recipient.progress',
        'platform.merchant-admin.list','platform.root.merchant-operator.list','platform.root.admin-line.assignments','platform.assigned-liff.get'].includes(body.action);
      const rate = await db.rpc('consume_api_rate_limit',{p_principal_hash:await payloadHash(`platform:${actor}`),
        p_is_write:!readOnly,p_cost:1,p_read_limit:60,p_write_limit:15});
      if (rate.error) throw new PlatformError(503,'RATE_LIMIT_UNAVAILABLE','目前無法確認請求頻率。');
      if (!rate.data) throw new PlatformError(429,'RATE_LIMITED','操作過於頻繁，請稍後再試。');
      // Administrative idle is additional to existing tenant access, never a
      // permission grant. Root workbench routes were handled separately above.
      // Qualification and recipient-proof routes have their own identity scope.
      const scopedIdleMarker=body.portalIdle;
      if(scopedMerchantId)delete body.portalIdle;
      const checkAdminIdle=async(tenantId,policy,marker,activity=false)=>{
        if(!policy||(!activity&&marker===undefined&&policy.admin==null))return;
        const audience=channel||await trustedAdminChannelId();
        await verifyPortalIdle({rpc:async(name,args)=>{const result=await db.rpc(name,args);if(result.error)throw databaseError(result.error);return result.data;},tenantId,role:'admin',identity,channel:audience,configuredMinutes:policy.admin??null,input:marker,bootstrap:activity,activityEndpoint:activity});
      };
      if(scopedMerchantId&&scopedIdlePolicy&&body.action!=='platform.merchant-admin.request'&&!body.action.startsWith('platform.notification-recipient.')){
        const marker=scopedIdleMarker;
        const activity=body.action==='platform.admin.idle';
        if(activity){
          const issuedAt=new Date(identity.issuedAtMs).toISOString();
          // A new/renewed browser marker requires current approved owner or
          // explicit operator authority, not just a valid LINE token.
          const auth=actor===scopedBusiness.ownerLineUserId
            ?await db.rpc('platform_merchant_setting_context',{p_actor:actor,p_tenant_id:scopedMerchantId,p_issued_at:issuedAt})
            :await db.rpc('platform_operator_authorization',{p_actor:actor,p_tenant_id:scopedMerchantId,p_issued_at:issuedAt});
          if(auth.error)throw databaseError(auth.error);
          if(!auth.data||(actor===scopedBusiness.ownerLineUserId&&!auth.data.tenant))throw new PlatformError(403,'BUSINESS_FORBIDDEN','尚未取得此商家的管理權限。');
        }
        await checkAdminIdle(scopedMerchantId,scopedIdlePolicy,marker,activity);
        if(activity)return json({ok:true,data:{active:true}});
      }

      // Cosmetic LINE profile sync uses only LINE-verified identity. Never let
      // a database/profile outage lock an otherwise valid admin out.
      if (['platform.qualification.bootstrap','platform.application.bootstrap',
           'platform.application.ensure','platform.bootstrap'].includes(body.action)) {
        const verifiedLineName = String(identity.displayName || '').trim();
        if (verifiedLineName && !['LINE 使用者','LINE 管理員'].includes(verifiedLineName)) {
          try {
            const sync = await db.rpc('platform_sync_verified_admin_name',{
              p_actor:actor,p_display_name:verifiedLineName,
            });
            if (sync.error) console.warn('PLATFORM_LINE_NAME_SYNC_UNAVAILABLE');
          } catch { console.warn('PLATFORM_LINE_NAME_SYNC_UNAVAILABLE'); }
        }
      }
      if (body.action === 'platform.qualification.bootstrap') {
        const result = await db.rpc('platform_my_admin_qualification',{p_actor:actor});
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{qualification:result.data ?? null}});
      }
      if (body.action === 'platform.qualification.submit') {
        if (typeof body.requestId !== 'string' || !uuid.test(body.requestId))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','操作識別碼格式不正確。');
        const name = Array.from(String(identity.displayName || 'LINE 管理員').trim() || 'LINE 管理員').slice(0,100).join('');
        const result = await db.rpc('platform_submit_admin_qualification',{
          p_actor:actor,p_name:name,p_request_id:body.requestId,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{qualification:result.data}});
      }
      // Account-level merchant applications use the fixed applicant Channel.
      // SQL checks the verified actor's current qualification and row ownership.
      const merchantResponse = application => application && {
        id:application.id,qualificationId:application.qualificationId,
        businessName:application.businessName,slug:application.slug,status:application.status,version:application.version,
        requestedAt:application.requestedAt,updatedAt:application.updatedAt,
        reviewedAt:application.reviewedAt,reviewReason:application.reviewReason,
        tenant:application.tenant ? publicTenant(application.tenant) : null,
      };
      const validId = value => typeof value === 'string' && uuid.test(value);
      const validVersion = value => Number.isSafeInteger(value) && value >= 1 && value <= 2147483647;
      // No tenant deletion or qualification mutation. Choose the scope only
      // after the corresponding deployment-pinned LINE verifier has succeeded.
      const removeRejectedApplication = async asReviewer => {
        const fields = ['action','idToken','applicationId','slug','expectedVersion','requestId'];
        if (Object.keys(body).some(key => !fields.includes(key)) || !validId(body.requestId)
            || !validId(body.applicationId) || !validVersion(body.expectedVersion)
            || typeof body.slug !== 'string' || body.slug.length < 3 || body.slug.length > 40
            || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.slug))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家申請、商家代碼與資料版本。');
        const result = await db.rpc('platform_remove_merchant_application',{
          p_actor:actor,p_application_id:body.applicationId,p_slug:body.slug,p_expected_version:body.expectedVersion,
          p_request_id:body.requestId,p_as_reviewer:asReviewer,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
        });
        if (result.error) throw databaseError(result.error);
        const {id,version,removed} = result.data;
        return json({ok:true,data:{id,version,removed}});
      };
      if (body.action === 'platform.merchant-application.remove') return await removeRejectedApplication(false);
      if (body.action === 'platform.merchant.list') {
        const result = await db.rpc('platform_my_merchant_applications',{p_actor:actor});
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{applications:(result.data || []).map(merchantResponse)}});
      }
      if (body.action === 'platform.merchant.get') {
        if (!validId(body.applicationId)) throw new PlatformError(400,'PLATFORM_INVALID_INPUT','商家申請識別碼格式不正確。');
        const result = await db.rpc('platform_get_merchant_application',{p_actor:actor,p_application_id:body.applicationId});
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{application:merchantResponse(result.data)}});
      }
      if (body.action === 'platform.merchant.submit') {
        if (!validId(body.requestId) || typeof body.businessName !== 'string'
          || !body.businessName.trim() || Array.from(body.businessName.trim()).length > 100
          || body.slug !== undefined
          || (body.applicationId === undefined ? body.expectedVersion !== undefined
            : !validId(body.applicationId) || !validVersion(body.expectedVersion)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家名稱、申請版本與操作識別碼；商家代碼由系統分配，舊頁面請重新整理。');
        // Stable across an uncertain retry; the SQL transaction still enforces
        // request ownership, payload consistency and globally unique codes.
        let slug = 'm-' + body.requestId.toLowerCase().replaceAll('-','');
        if (body.applicationId !== undefined) {
          const current = await db.rpc('platform_get_merchant_application',{p_actor:actor,p_application_id:body.applicationId});
          if (current.error) throw databaseError(current.error);
          if (!current.data) throw new PlatformError(404,'PLATFORM_APPLICATION_NOT_FOUND','找不到商家申請。');
          slug = current.data.slug;
        }
        const result = await db.rpc('platform_submit_merchant_application',{
          p_actor:actor,p_name:body.businessName.trim(),p_slug:slug,p_request_id:body.requestId,
          p_application_id:body.applicationId ?? null,p_expected_version:body.expectedVersion ?? null,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{application:merchantResponse(result.data)}});
      }
      const mine = async () => {
        const context = slug => db.rpc('platform_my_merchant_context',{
          p_actor:actor,p_slug:slug,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
        });
        let result = body.business !== undefined ? await context(body.business)
          : await db.rpc('platform_my_application',{p_actor:actor});
        // Before the coordinated schema upgrade, a legacy singleton has no
        // qualificationId. Once migrated, even an old singleton client must use
        // the current qualification/fresh-token gate; ambiguous owners fail in SQL.
        if (!result.error && body.business === undefined && result.data?.qualificationId)
          result = await context(result.data.slug);
        if (result.error) throw databaseError(result.error);
        const application = result.data || null;
        if (body.business !== undefined && application?.tenant?.slug !== body.business)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法存取其他商家的設定。');
        try { assertTenantIdentity(application?.tenant,identity); }
        catch(error) { throw new PlatformError(error.status,error.code,error.message); }
        // The original singleton fallback can resolve an approved tenant even
        // without a business field. Enforce the very same gate before returning
        // its data or using that tenant in a write; never infer it from input.
        if(body.business===undefined&&application?.tenant){
          await checkAdminIdle(application.tenant.id,application.tenant.portal_idle_policy,scopedIdleMarker);
          delete body.portalIdle;
        }
        return {application:application && {...application,tenant:undefined},
          tenant:application?.tenant ? publicTenant(application.tenant) : null};
      };
      const scopedSettings = async (tenantId = scopedMerchantId) => {
        if(!tenantId)throw new PlatformError(403,'BUSINESS_FORBIDDEN','請先選擇已授權的商家。');
        const result=await db.rpc('platform_merchant_setting_context',{
          p_actor:actor,p_tenant_id:tenantId,p_issued_at:new Date(identity.issuedAtMs).toISOString()
        });
        if(result.error)throw databaseError(result.error);
        if(!result.data?.tenant || (body.business!==undefined && result.data.tenant.slug!==body.business))
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','沒有此商家的設定權限。');
        return result.data;
      };
      // The setting role is separate from operational feature grants. Never
      // return root Login details, admin routes or any credential to operators.
      const scopedSettingsView=(row,settings)=>{
        const tenant=publicTenant(row);
        if(settings.owner&&settings.permissions.memberLineSettings===true)return tenant;
        const limited={id:tenant.id,name:tenant.name,slug:tenant.slug,status:tenant.status,expired:tenant.expired,
          version:tenant.version,...(settings.permissions.clientPageTitle===true?{
            siteTitle:tenant.siteTitle,clientVersionVisibility:tenant.clientVersionVisibility,
            ...(tenant.clientVersionVisibility?{clientVersionFeatures:CLIENT_VERSION_SURFACES.filter(feature=>tenant.features?.[feature]===true)}:{}),
          }:{})};
        if(settings.permissions.memberLineSettings!==true)return limited;
        const memberLine=line=>{
          const {adminChannelId,adminLiffId,...member}=line||{};
          return member;
        };
        return {...limited,features:tenant.features,line:memberLine(tenant.line),credentialsConfigured:tenant.credentialsConfigured,
          moduleLine:Object.fromEntries(Object.entries(tenant.moduleLine||{}).map(([key,value])=>[key,{...value,
            line:memberLine(value.line),notifications:value.notifications?.member?{member:value.notifications.member}:{}
          }]))};
      };
      const settingWorkspace=async (permission) => {
        const settings=await scopedSettings();
        if(settings.permissions?.[permission]!==true)
          throw new PlatformError(403,'MERCHANT_SETTING_FORBIDDEN',permission==='clientPageTitle'
            ?'此帳號尚未取得網頁抬頭權限。':'此帳號尚未取得會員端 LINE 設定權限。');
        return {application:{status:'approved',qualificationId:true},tenant:publicTenant(settings.tenant),settings};
      };
      const workspaceResult=(row,workspace)=>workspace.settings?scopedSettingsView(row,workspace.settings):publicTenant(row);
      const enforceOwnerSetting=async (workspace,permission) => {
        if(workspace.tenant && workspace.application?.qualificationId){
          const settings=await scopedSettings(workspace.tenant.id);
          if(settings.permissions?.[permission]!==true)
            throw new PlatformError(403,'MERCHANT_SETTING_FORBIDDEN','此帳號尚未取得此商家的設定權限。');
        }
        return workspace;
      };
      const merchantWrite = (name,params,workspace) => db.rpc(
        workspace.application?.qualificationId ? name+'_for_merchant' : name,
        {...params,...(workspace.application?.qualificationId ? {
          p_tenant_id:workspace.tenant.id,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
        } : {})});
      const configurationReplay = async (workspace,feature,operation,hash) => {
        const result=await db.rpc('platform_configuration_replay',{
          p_actor:actor,p_tenant_id:workspace.tenant.id,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_feature:feature,p_operation:operation,p_request_id:body.requestId,p_payload_hash:hash,
          p_scoped:Boolean(workspace.application?.qualificationId),
        });
        if(result.error)throw databaseError(result.error);
        return result.data;
      };
      // Merchant-specific administrator roles and notification identities.
      // The sole owner may configure the OA provider; invited admins can
      // request notification permission, then bind only their own recipient.
      if(body.action==='platform.merchant-admin.request'
        || body.action==='platform.merchant-admin.list'
        || body.action==='platform.merchant-admin.review'
        || (typeof body.action==='string' && body.action.startsWith('platform.notification-recipient.'))){
        if(typeof body.business!=='string'||!/^[-a-z0-9]{3,40}$/.test(body.business))
          throw new PlatformError(400,'INVALID_BUSINESS','請先選擇要管理的商家。');
        const scoped=await db.rpc('platform_business_context',{p_actor:null,p_slug:body.business});
        if(scoped.error)throw databaseError(scoped.error);
        if(!scoped.data)throw new PlatformError(404,'BUSINESS_NOT_FOUND','商家不存在。');
        const selected=publicTenant(scoped.data);
        if(selected.status!=='active'||selected.expired)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','商家已停用或使用期限已到。');
        const issuedAt=new Date(identity.issuedAtMs).toISOString();
        const tenantId=selected.id;
        if(body.action==='platform.merchant-admin.request'){
          const output=await db.rpc('platform_merchant_admin_access_request',{
            p_actor:actor,p_tenant_id:tenantId,p_name:identity.displayName||'LINE 使用者'});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        if(body.action==='platform.notification-recipient.config.save')
          throw new PlatformError(403,'PLATFORM_ROOT_LINE_MANAGED','通知驗證入口由總管理員設定；管理員僅能綁定本人並測試通知。');
        if(body.action==='platform.merchant-admin.list'||body.action==='platform.merchant-admin.review'){
          const workspace=await mine();
          if(workspace.tenant?.id!==tenantId||workspace.application?.status!=='approved')
            throw new PlatformError(403,'BUSINESS_FORBIDDEN','僅商家擁有者可以管理授權與通道設定。');
          if(body.action==='platform.merchant-admin.list'){
            const output=await db.rpc('platform_merchant_admin_grants_list',{
              p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt});
            if(output.error)throw databaseError(output.error);
            return json({ok:true,data:{admins:output.data}});
          }
          if(body.action==='platform.merchant-admin.review'){
            if(!/^U[0-9a-f]{32}$/.test(body.targetLineUserId||'')
              ||!['active','suspended'].includes(body.decision))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','管理員或授權狀態格式錯誤。');
            const output=await db.rpc('platform_merchant_admin_grants_review',{
              p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
              p_target:body.targetLineUserId,p_decision:body.decision});
            if(output.error)throw databaseError(output.error);
            return json({ok:true,data:output.data});
          }
          if(!Number.isSafeInteger(body.expectedVersion)
            ||!/^\d{5,30}$/.test(body.messagingChannelId||'')
            ||!/^\d{5,30}$/.test(body.loginChannelId||'')
            ||!/^\d{5,30}-[A-Za-z0-9_-]+$/.test(body.loginLiffId||'')
            ||!body.loginLiffId.startsWith(body.loginChannelId+'-'))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請填寫相符的通知驗證 Login Channel 與 LIFF ID。');
          const output=await db.rpc('platform_notification_recipient_config_save',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
            p_expected_version:body.expectedVersion,p_messaging_channel_id:body.messagingChannelId,
            p_login_channel_id:body.loginChannelId,p_login_liff_id:body.loginLiffId});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        if(body.action==='platform.notification-recipient.status'){
          const output=await db.rpc('platform_notification_recipient_status',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        if(body.action==='platform.notification-recipient.test'){
          if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)
            ||body.expectedVersion<1)
            throw new PlatformError(400,'INVALID_REQUEST_ID','請提供有效測試識別碼與商家設定版本。');
          if(!selected.capabilities.dataPlaneVerified||selected.features?.booking!==true)
            throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開放管理員預約通知。');
          const route=selected.moduleLine?.booking?.notifications?.admin;
          if(route?.mode!=='custom'||!/^[0-9]{5,30}$/.test(route.channelId||''))
            throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','總管理員尚未完成管理員通知通道設定。');
          const receiver=await db.rpc('platform_notification_recipient_for_push',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
            p_messaging_channel_id:route.channelId
          });
          if(receiver.error)throw databaseError(receiver.error);
          if(!receiver.data?.recipientId)
            throw new PlatformError(409,'ADMIN_RECIPIENT_NOT_BOUND',
              '此管理員尚未完成自己的通知收件者綁定。');
          const hash=await payloadHash({tenantId,expectedVersion:body.expectedVersion,
            feature:'booking',purpose:'admin',recipientMode:'self'});
          const args={p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
            p_expected_version:body.expectedVersion,p_request_id:body.requestId,
            p_payload_hash:hash};
          const claim=await db.rpc('platform_notification_recipient_test',{...args,p_result:null});
          if(claim.error)throw databaseError(claim.error);
          if(claim.data?.state==='accepted')return json({ok:true,data:claim.data});
          const stored=await db.rpc('platform_notification_credentials',{p_tenant_id:tenantId,p_feature:'booking'});
          if(stored.error)throw databaseError(stored.error);
          if(!stored.data?.admin?.envelope)
            throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','此商家尚未完成管理員通知憑證設定。');
          const credential=await openCredentials(tenantId+':booking:notify:admin',
            stored.data.admin.envelope,await encryptionKey());
          await verifyNotificationToken(credential.channelAccessToken,route.channelId,fetchImpl);
          let remote;
          try{
            remote=await fetchImpl('https://api.line.me/v2/bot/message/push',{
              method:'POST',signal:AbortSignal.timeout(8000),
              headers:{'Content-Type':'application/json',
                Authorization:'Bearer '+credential.channelAccessToken,'X-Line-Retry-Key':body.requestId},
              body:JSON.stringify({to:receiver.data.recipientId,
                messages:[{type:'text',text:'【管理員通知測試】此訊息僅傳給目前登入並完成 LINE 收件者驗證的管理員。'}]})
            });
          }catch{
            throw new PlatformError(503,'LINE_NOTIFICATION_UNCERTAIN',
              'LINE 送測結果不確定，請使用相同操作識別碼重試。');
          }
          const accepted=remote.ok||
            (remote.status===409&&Boolean(remote.headers.get('x-line-accepted-request-id')));
          const result={state:accepted?'accepted':'failed',status:remote.status,
            requestId:remote.headers.get('x-line-request-id')||''};
          const finish=await db.rpc('platform_notification_recipient_test',{...args,p_result:result});
          if(finish.error)throw databaseError(finish.error);
          if(!accepted)
            throw new PlatformError(remote.status>=500||remote.status===429?503:400,
              'LINE_NOTIFICATION_FAILED',
              'LINE 未接收測試訊息。請確認已加入商家通知官方帳號且未封鎖，或重新完成個人收件者綁定。');
          return json({ok:true,data:finish.data});
        }
        if(body.action==='platform.notification-recipient.begin'){
          const challenge=crypto.randomUUID();
          const codeHash=await payloadHash(challenge);
          const output=await db.rpc('platform_notification_recipient_begin',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,p_code_hash:codeHash});
          if(output.error)throw databaseError(output.error);
          const url=new URL('https://liff.line.me/'+output.data.loginLiffId+'/');
          url.searchParams.set('business',body.business);
          url.searchParams.set('challenge',challenge);
          url.searchParams.set('liffId',output.data.loginLiffId);
          return json({ok:true,data:{challenge,loginUrl:url.href,expiresInSeconds:output.data.expiresInSeconds}});
        }
        if(body.action==='platform.notification-recipient.progress'){
          if(!uuid.test(body.challenge||''))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請提供本次綁定驗證碼。');
          const output=await db.rpc('platform_notification_recipient_progress',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
            p_code_hash:await payloadHash(body.challenge)});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        if(body.action==='platform.notification-recipient.finish'){
          if(!uuid.test(body.challenge||''))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請提供本次綁定驗證碼。');
          const output=await db.rpc('platform_notification_recipient_finish',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt,
            p_code_hash:await payloadHash(body.challenge)});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        if(body.action==='platform.notification-recipient.revoke'){
          const output=await db.rpc('platform_notification_recipient_revoke',{
            p_actor:actor,p_tenant_id:tenantId,p_issued_at:issuedAt});
          if(output.error)throw databaseError(output.error);
          return json({ok:true,data:output.data});
        }
        throw new PlatformError(404,'ACTION_NOT_FOUND','不支援的通知管理操作。');
      }
      if (body.action === 'platform.application.ensure') {
        // Identity and initial name come only from LINE verification. The SQL
        // actor lock and unique constraint make simultaneous first visits safe.
        let workspace = await mine();
        if (!workspace.application) {
          const name = Array.from(String(identity.displayName || 'LINE 管理員').trim() || 'LINE 管理員').slice(0,100).join('');
          const result = await db.rpc('platform_submit_application',{
            p_actor:actor,p_name:name,p_slug:'admin-'+crypto.randomUUID().replaceAll('-',''),
          });
          if (result.error) throw databaseError(result.error);
          workspace = await mine();
        }
        return json({ok:true,data:{profile:{displayName:identity.displayName},features:FEATURES,...workspace}});
      }
      // A cached client must not reactivate or read a withdrawn feature.
      if(['platform.mobilerun.reply.read','platform.mobilerun.reply.save','platform.root.mobilerun.reply.read',
          'platform.root.mobilerun.reply.save','platform.root.mobilerun.reply.label'].includes(body.action)){
        throw new PlatformError(410,'RELAY_REPLY_RETIRED','此功能目前暫不開放。');
      }
      if (body.action === 'platform.settings.access') {
        const settings=await scopedSettings();
        let personalBookingNotice;
        // Collaborators may bind their own notification identity independently of the
        // member LINE configuration grant. The existing recipient status RPC checks
        // the selected tenant, current booking grant and actor before returning anything.
        if(!settings.owner && settings.tenant.features?.booking===true){
          const recipient=await db.rpc('platform_notification_recipient_status',{
            p_actor:actor,p_tenant_id:settings.tenant.id,p_issued_at:new Date(identity.issuedAtMs).toISOString()
          });
          if(!recipient.error && recipient.data){
            const route=publicTenant(settings.tenant).moduleLine?.booking?.notifications?.admin;
            // Return only the already-authorized channel identifier needed by the
            // shared binding UI. Never return login credentials or other recipients.
            personalBookingNotice=route?.mode==='custom'&&/^\d{5,30}$/.test(route.channelId||'')
              ? {mode:'custom',channelId:route.channelId}
              : {mode:route?.mode==='disabled'?'disabled':'unconfigured'};
          }
        }
        return json({ok:true,data:{tenant:scopedSettingsView(settings.tenant,settings),permissions:settings.permissions,owner:settings.owner,
          ...(personalBookingNotice?{personalBookingNotice}:{})}});
      }
      if (body.action === 'platform.application.bootstrap') {
        const workspace=await mine();
        if(workspace.tenant && workspace.application?.qualificationId && body.business!==undefined){
          const settings=await scopedSettings(workspace.tenant.id);
          workspace.tenant.settingsPermissions=settings.permissions;
        }
        return json({ok:true,data:{profile:{displayName:identity.displayName},features:FEATURES,...workspace}});
      }
      if(body.action==='platform.assigned-liff.get'){
        const workspace=await mine();
        if(workspace.application?.status!=='approved'||!workspace.tenant)
          throw new PlatformError(403,'PLATFORM_APPLICATION_NOT_APPROVED','商家尚未核准。');
        const assigned=await db.rpc('platform_my_admin_line_assignment',{
          p_actor:actor,p_tenant_id:workspace.tenant.id,p_issued_at:new Date(identity.issuedAtMs).toISOString()
        });
        if(assigned.error)throw databaseError(assigned.error);
        return json({ok:true,data:{assignment:assigned.data
          ? {...assigned.data,endpointUrl:canonicalMerchantAdminEndpoint(publicSupabaseUrl,workspace.tenant.slug)}
          : null}});
      }
      if(body.action==='platform.assigned-liff.confirm'){
        throw new PlatformError(403,'PLATFORM_ROOT_LINE_MANAGED','管理端 LIFF ID 由總管理員設定。');
        if(!uuid.test(body.requestId||'') || !Number.isSafeInteger(body.expectedVersion)
          || body.expectedVersion<1 || typeof body.adminLiffId!=='string'
          || !/^\d{5,30}-[A-Za-z0-9_-]+$/.test(body.adminLiffId))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請輸入有效管理端 LIFF ID。');
        const workspace=await mine();
        if(workspace.application?.status!=='approved'||!workspace.tenant||!workspace.application.qualificationId)
          throw new PlatformError(403,'PLATFORM_APPLICATION_NOT_APPROVED','商家尚未核准。');
        const hash=await payloadHash({expectedVersion:body.expectedVersion,adminLiffId:body.adminLiffId});
        const result=await db.rpc('platform_confirm_assigned_admin_liff',{
          p_actor:actor,p_tenant_id:workspace.tenant.id,
          p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_payload_hash:hash,
          p_liff_id:body.adminLiffId});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      if(['platform.root.merchant-entry.ticket-rules.get','platform.root.merchant-entry.ticket-rules.save'].includes(body.action)){
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business)
          ||!['pointcard-limit','event-ticket-limit','visibility'].includes(body.rule))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇可設定的票券規則與商家。');
        const params={p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_rule:body.rule};
        if(body.action.endsWith('.save')){
          if(typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
           ||!Number.isFinite(Date.parse(body.expectedUpdatedAt))
           ||(body.rule==='visibility'?!['eligible_only','higher_preview'].includes(body.value):
             (!Number.isInteger(body.value)||body.value<0||body.value>50)))
           throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認規則數值與目前版本。');
          Object.assign(params,{p_expected_updated_at:body.expectedUpdatedAt,p_value:body.value});
        }
        const result=await db.rpc('platform_root_merchant_ticket_rules',params);
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if(['platform.root.merchant-entry.membership-tiers.get','platform.root.merchant-entry.membership-tiers.save'].includes(body.action)){
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇要設定的商家。');
        const params={p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString()};
        if(body.action.endsWith('.save')){
          const tiers=body.tiers;
          if(!Array.isArray(tiers)||tiers.length!==4||tiers.some(t=>!t||typeof t!=='object'||Array.isArray(t)
            ||typeof t.expectedUpdatedAt!=='string'||t.expectedUpdatedAt.length>40
            ||!Number.isFinite(Date.parse(t.expectedUpdatedAt))))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請先載入會員階級並保留各階級版本。');
          params.p_settings=tiers;
        }
        const result=await db.rpc('platform_root_merchant_membership_tiers',params);
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if(['platform.root.merchant-entry.membership-terms.list','platform.root.merchant-entry.membership-terms.draft.save',
          'platform.root.merchant-entry.membership-terms.activate'].includes(body.action)){
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇要設定的商家。');
        const command=body.action.slice('platform.root.merchant-entry.membership-terms.'.length),input={};
        const validDate=x=>typeof x==='string'&&x.length<=40&&/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(x)&&Number.isFinite(Date.parse(x));
        if(command!=='list'){
          if(!uuid.test(body.requestId||'')||(body.id!=null&&(!uuid.test(body.id)||!validDate(body.expectedUpdatedAt)))
            ||(command==='activate'&&!body.id))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入會員條款與版本。');
          Object.assign(input,{requestId:body.requestId,id:body.id??null,expectedUpdatedAt:body.expectedUpdatedAt??null});
          if(command==='draft.save'){
            const t=body.terms;
            if(!t||typeof t!=='object'||Array.isArray(t)||typeof t.version!=='string'||typeof t.title!=='string'
              ||typeof t.summary!=='string'||typeof t.body!=='string'||t.version.length>40||t.title.length>120
              ||t.summary.length>500||t.body.length>20000||typeof t.required!=='boolean'
              ||typeof t.reconsentExisting!=='boolean'||!validDate(t.effectiveAt))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員條款的文字、生效時間與是否必讀。');
            input.terms={version:t.version,title:t.title,summary:t.summary,body:t.body,required:t.required,
              effectiveAt:t.effectiveAt,reconsentExisting:t.reconsentExisting};
          }
          input.payloadHash=await payloadHash(input);
        }
        const result=await db.rpc('platform_root_merchant_membership_terms',{
          p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_command:command,p_input:input,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if(['platform.root.merchant-entry.technician-line.get','platform.root.merchant-entry.technician-line.save'].includes(body.action)){
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇要設定的商家。');
        const issuedAt=new Date(identity.issuedAtMs).toISOString();
        const call=(command,input={})=>db.rpc('platform_root_merchant_technician_line',{
          p_actor:actor,p_slug:body.business,p_issued_at:issuedAt,p_command:command,p_input:input,
        });
        const read=await call('get');
        if(read.error)throw databaseError(read.error);
        const current=read.data;
        if(current?.business!==body.business||!current.tenantId)
          throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認技師 LINE 設定。');
        const output=({business,version,technician})=>({business,version,technician});
        if(body.action.endsWith('.get'))return json({ok:true,data:output(current)});
        const bridge={rpc:(name,args)=>{
          if(name!=='platform_technician_admin'||args.p_actor!==actor||args.p_tenant_id!==current.tenantId
            ||args.p_issued_at!==issuedAt||!['get','settings.save'].includes(args.p_action))
            throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法確認此商家的技師 LINE 設定權限。');
          if(args.p_action==='get')return Promise.resolve({data:current,error:null});
          return call('settings.save',args.p_body);
        }};
        const result=await technicianAdmin({db:bridge,actor,issuedAt,tenant:{id:current.tenantId,features:{booking:true,technician:true}},
          body:{action:'platform.technician.settings.save',settings:body.settings,expectedVersion:body.expectedVersion,
            channelAccessToken:body.channelAccessToken},encryptionKey,fetchImpl});
        return json({ok:true,data:output(result)});
      }
      if(['platform.root.merchant-entry.frontdesk-line.get','platform.root.merchant-entry.frontdesk-line.save'].includes(body.action)){
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇要設定的商家。');
        const issuedAt=new Date(identity.issuedAtMs).toISOString();
        const base={p_actor:actor,p_slug:body.business,p_issued_at:issuedAt};
        const rootCall=(command,input={})=>db.rpc('platform_root_merchant_frontdesk_line',{...base,p_command:command,p_input:input});
        const access=await rootCall('get');
        if(access.error)throw databaseError(access.error);
        const current=access.data;
        if(current?.business!==body.business||!current.tenantId)
          throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認此商家的櫃檯設定。');
        const output=({business,version,frontdesk,notificationSource})=>({business,version,frontdesk,notificationSource});
        if(body.action.endsWith('.get'))return json({ok:true,data:output(current)});
        if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入資料後儲存櫃檯 LINE 設定。');
        const p=body.settings;
        if(!p||typeof p!=='object'||Array.isArray(p)||!['custom','default','borrowed'].includes(p.notificationSource))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認櫃檯通知來源。');
        const bridge={rpc:(name,params)=>{
          if(params.p_actor!==actor||params.p_tenant_id!==current.tenantId||params.p_issued_at!==issuedAt)
            throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法確認此商家的櫃檯權限。');
          if(name==='platform_frontdesk_replay'&&params.p_action==='settings.save')
            return rootCall('replay',{requestId:params.p_request_id,payloadHash:params.p_hash});
          if(name==='platform_frontdesk_admin'&&params.p_action==='settings.save')
            return rootCall('settings.save',params.p_body);
          if(name==='platform_frontdesk_default_opt_in'||name==='platform_frontdesk_borrowed_opt_in')
            return rootCall(name==='platform_frontdesk_default_opt_in'?'default.save':'borrowed.save',{
              requestId:params.p_request_id,payloadHash:params.p_payload_hash,expectedVersion:params.p_expected_version,
              loginChannelId:params.p_login_channel,liffId:params.p_liff_id,enabled:params.p_enabled,
              sourceTenantId:params.p_source_tenant_id??null});
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','不支援此櫃檯設定操作。');
        }};
        const result=await frontdeskAdmin({db:bridge,actor,issuedAt,tenant:{id:current.tenantId,features:{booking:true,frontdesk:true}},
          body:{action:'platform.frontdesk.settings.save',requestId:body.requestId,expectedVersion:body.expectedVersion,
            settings:p,channelAccessToken:body.channelAccessToken??''},encryptionKey,fetchImpl});
        return json({ok:true,data:output(result)});
      }
      if(['platform.root.merchant-entry.module-line.get','platform.root.merchant-entry.module-line.save',
          'platform.root.merchant-entry.module-notification.save'].includes(body.action)){
        // No merchant audience or raw tenant id is accepted by these routes.
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40
          ||!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business)
          ||!CLIENT_VERSION_SURFACES.includes(body.feature))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇商家及要設定的 LINE 入口。');
        const base={p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_feature:body.feature};
        const callModule=async data=>{
          const result=await db.rpc('platform_root_merchant_module_line',{...base,...data});
          if(result.error)throw databaseError(result.error);
          if(!result.data?.tenantId||result.data.business!==body.business||result.data.feature!==body.feature)
            throw new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法確認此商家的 LINE 設定。');
          return result.data;
        };
        const output=({business,feature,version,allowMemberNotification,memberChannelId,memberLiffId,messagingChannelId,credentialsConfigured,notification})=>
          ({business,feature,version,allowMemberNotification,memberChannelId,memberLiffId,messagingChannelId,credentialsConfigured,notification});
        const current=await callModule({p_command:'get'});
        if(body.action.endsWith('.get'))return json({ok:true,data:output(current)});
        if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入商家設定後再儲存。');
        const common={p_request_id:body.requestId,p_expected_version:body.expectedVersion};
        const short=text=>typeof text==='string'?text.trim():'';
        if(body.action==='platform.root.merchant-entry.module-line.save'){
          const memberChannelId=short(body.memberChannelId),memberLiffId=short(body.memberLiffId),messagingChannelId=short(body.messagingChannelId);
          const token=short(body.channelAccessToken),secret=short(body.channelSecret);
          if(!/^\d{5,30}$/.test(memberChannelId)||!/^\d{5,30}-[A-Za-z0-9_-]{1,75}$/.test(memberLiffId)
            ||!memberLiffId.startsWith(memberChannelId+'-')||(messagingChannelId&&!/^\d{5,30}$/.test(messagingChannelId))
            ||(token&&(!messagingChannelId||token.length<20||token.length>4000||/\s/.test(token)))
            ||(secret&&!/^[0-9a-fA-F]{32}$/.test(secret))||Boolean(token)!==Boolean(secret))
            throw new PlatformError(400,'INVALID_TENANT','請確認 LIFF 與 Login Channel 一致；更換憑證需同時提供 token 與 secret。');
          const key={membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'}[body.feature];
          const line={adminChannelId:current.adminChannelId||'',adminLiffId:current.adminLiffId||'',
            memberChannelId,[key]:memberLiffId,messagingChannelId};
          const p_payload_hash=await payloadHash({feature:body.feature,expectedVersion:body.expectedVersion,line,token,secret});
          let envelope=null;
          if(token){
            await verifyNotificationToken(token,messagingChannelId,fetchImpl);
            envelope=await sealCredentials(current.tenantId+':'+body.feature,{channelAccessToken:token,channelSecret:secret},await encryptionKey());
          }
          const result=await callModule({...common,p_command:'line.save',p_payload_hash,p_line:line,p_envelope:envelope});
          return json({ok:true,data:output(result)});
        }
        if(!current.allowMemberNotification||body.purpose!==undefined&&body.purpose!=='member')
          throw new PlatformError(400,'INVALID_NOTIFICATION_ROUTE','請使用對應的通知設定入口。');
        validateNotificationRoute({...body,purpose:'member'});
        const scope=current.tenantId+':'+body.feature+':notify:member';
        let channel=null,envelope=null;
        if(body.mode==='inherit'){
          channel=current.messagingChannelId;
          const stored=await moduleCredentials({id:current.tenantId,credentialsConfigured:current.credentialsConfigured,
            moduleLine:current.moduleConfigured?{[body.feature]:true}:{}},body.feature);
          if(stored.error)throw databaseError(stored.error);
          if(!/^\d{5,30}$/.test(channel||'')||!stored.data?.envelope)
            throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','請先儲存此入口的完整 Messaging API 憑證。');
          const existing=await openCredentials(stored.data.scope==='module'?current.tenantId+':'+body.feature:current.tenantId,stored.data.envelope,await encryptionKey());
          await verifyNotificationToken(existing.channelAccessToken,channel,fetchImpl);
        }else if(body.mode==='custom'){
          channel=body.messagingChannelId;
          if(body.channelAccessToken){
            await verifyNotificationToken(body.channelAccessToken,channel,fetchImpl);
            envelope=await sealCredentials(scope,{channelAccessToken:body.channelAccessToken},await encryptionKey());
          }else{
            if(current.notification?.mode!=='custom'||current.notification.channelId!==channel)
              throw new PlatformError(400,'INVALID_NOTIFICATION_CREDENTIALS','新增通道、換通道或重新啟用時須輸入 Token。');
            const existing=await db.rpc('platform_notification_credentials',{p_tenant_id:current.tenantId,p_feature:body.feature});
            if(existing.error)throw databaseError(existing.error);
            envelope=existing.data?.member?.envelope;
            if(!envelope)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','找不到可沿用的通知憑證。');
            const decrypted=await openCredentials(scope,envelope,await encryptionKey());
            await verifyNotificationToken(decrypted.channelAccessToken,channel,fetchImpl);
          }
        }
        const p_payload_hash=await payloadHash({feature:body.feature,expectedVersion:body.expectedVersion,mode:body.mode,channel,
          token:body.mode==='custom'?body.channelAccessToken:null});
        const result=await callModule({...common,p_command:'notification.save',p_payload_hash,p_mode:body.mode,p_channel_id:channel,p_envelope:envelope});
        return json({ok:true,data:output(result)});
      }
      if (['platform.root.merchant-entry.settings.get','platform.root.merchant-entry.title.save',
           'platform.root.merchant-entry.frontdesk-preferences.save','platform.root.merchant-entry.technician-leave.save',
           'platform.root.merchant-entry.booking-messages.get','platform.root.merchant-entry.booking-messages.save',
           'platform.root.merchant-entry.booking-common.get','platform.root.merchant-entry.booking-common.save',
           'platform.root.merchant-entry.booking-catalog.get','platform.root.merchant-entry.booking-catalog.save',
           'platform.root.merchant-entry.booking-type.save',
           'platform.root.merchant-entry.booking-receipt-policy.get','platform.root.merchant-entry.booking-receipt-policy.save',
           'platform.root.merchant-entry.booking-prices.list','platform.root.merchant-entry.booking-prices.get',
           'platform.root.merchant-entry.booking-prices.publish','platform.root.merchant-entry.booking-prices.reschedule','platform.root.merchant-entry.booking-prices.cancel',
           'platform.root.merchant-entry.grant-message-presets.get','platform.root.merchant-entry.grant-message-presets.save',
           'platform.root.merchant-entry.catalog-order.save',
           'platform.root.merchant-entry.fixed-tickets.get','platform.root.merchant-entry.fixed-tickets.save',
           'platform.root.merchant-entry.member-activities.get','platform.root.merchant-entry.member-activities.save',
           'platform.root.merchant-entry.event-tickets.get','platform.root.merchant-entry.event-tickets.save',
           'platform.root.merchant-entry.booking-no-show.get','platform.root.merchant-entry.booking-no-show.save',
           'platform.root.merchant-entry.point-ticket-templates.get','platform.root.merchant-entry.point-ticket-templates.save',
           'platform.root.merchant-entry.booking-resources.get','platform.root.merchant-entry.booking-resources.save',
           'platform.root.merchant-entry.point-cards.get','platform.root.merchant-entry.point-cards.save',
           'platform.root.merchant-entry.technician-roster.get','platform.root.merchant-entry.technician-roster.save',
           'platform.root.merchant-entry.technician-schedule.list','platform.root.merchant-entry.technician-schedule.get',
           'platform.root.merchant-entry.technician-schedule.schedule.save','platform.root.merchant-entry.technician-schedule.vacation.save',
           'platform.root.merchant-entry.frontdesk-share.get','platform.root.merchant-entry.frontdesk-share.save'].includes(body.action)) {
        // Root settings use only platform-verified LINE. Do not add these
        // to applicantAction or accept actor/tenant IDs from the caller.
        if (typeof body.business !== 'string' || body.business.length < 3 || body.business.length > 40
          || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認要設定的商家。');
        const base={p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString()};
        if(body.action==='platform.root.merchant-entry.settings.get'){
          if(!['admin','frontdesk'].includes(body.surface))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家設定頁。');
          const result=await db.rpc('platform_root_merchant_settings_get',{...base,p_surface:body.surface});
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.frontdesk-share.get','platform.root.merchant-entry.frontdesk-share.save'].includes(body.action)){
          const params={...base,p_action:'get'};
          if(body.action.endsWith('.save')){
            const mode=body.kind,nextName=typeof body.displayName==='string'?body.displayName.trim():'';
            const version=v=>Number.isSafeInteger(v)&&v>=0&&v<=2147483647;
            if(!['label','choice'].includes(mode)||!version(body.sourceVersion)||!version(body.displayNameVersion)
              ||(mode==='choice'&&typeof body.enabled!=='boolean')
              ||((mode==='label'||body.enabled===true)&&(!nextName||Array.from(nextName).length>60||/[\u0000-\u001f\u007f-\u009f]/.test(nextName))))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認共用櫃檯來源與顯示名稱。');
            Object.assign(params,{p_action:mode==='label'?'label.save':'save',p_enabled:mode==='choice'?body.enabled:null,
              p_source_version:body.sourceVersion,p_label_version:body.displayNameVersion,p_display_name:nextName||null});
          }
          const result=await db.rpc('platform_root_merchant_settings_frontdesk_share',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.grant-message-presets.get','platform.root.merchant-entry.grant-message-presets.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const preset=body.preset,editing=body.presetId!=null;
            if(!uuid.test(body.requestId||'')||!preset||typeof preset!=='object'||Array.isArray(preset)
              ||(editing&&(typeof body.presetId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(body.presetId)
                ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
                ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認發放預設訊息。');
            const change={p_id:editing?body.presetId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_preset:preset};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_grant_messages',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(body.action==='platform.root.merchant-entry.catalog-order.save'){
          const order=body.order;
          if(!['booking-types','point-cards'].includes(body.catalog)||!Array.isArray(order)||order.length<1||order.length>1001
            ||order.some(item=>!item||typeof item!=='object'||typeof item.id!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(item.id)
               ||typeof item.updatedAt!=='string'||item.updatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(item.updatedAt)
               ||!Number.isFinite(Date.parse(item.updatedAt))))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','排序資料已變更，請重新載入。');
          const result=await db.rpc('platform_root_merchant_catalog_order',{...base,p_catalog:body.catalog,p_order:order});
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        const pricePrefix='platform.root.merchant-entry.booking-prices.';
        if(body.action.startsWith(pricePrefix)){
          // This deployment enables published prices only on the TEST booking
          // clients. A request flag or Origin cannot enable them elsewhere.
          if(publicSupabaseUrl!=='https://bmwhojszsnxliekkhrka.supabase.co')
            throw new PlatformError(403,'PLATFORM_FEATURE_DISABLED','目前環境尚未啟用定時價格。');
          const command=body.action.slice(pricePrefix.length), params={...base,p_command:command};
          if(command!=='list'){
            if(!uuid.test(body.serviceId||''))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇需要調整價格的服務。');
            params.p_service=body.serviceId;
          }
          if(command!=='list'&&command!=='get'){
            const invalid=()=>new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入價格，並確認價格與生效時間。');
            if(!uuid.test(body.requestId||''))throw invalid();
            if(command!=='publish'){
              if(!uuid.test(body.publicationId||'')||typeof body.expectedUpdatedAt!=='string'
                 ||body.expectedUpdatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)
                 ||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))throw invalid();
              Object.assign(params,{p_publication:body.publicationId,p_expected_updated_at:body.expectedUpdatedAt});
            }
            if(command!=='cancel'){
              if(!uuid.test(body.expectedPriceVersion||'')||!Number.isInteger(body.priceAmount)||body.priceAmount<0||body.priceAmount>10000000
                ||!['immediate','scheduled'].includes(body.mode)||(command==='reschedule'&&body.mode!=='scheduled'))throw invalid();
              let time;
              try{time=pricePublishTime(body.mode,body.publishAt);}catch{throw invalid();}
              Object.assign(params,{p_expected_revision:body.expectedPriceVersion,p_price:body.priceAmount,p_publish_at:time});
            }
            const {p_actor:_actor,p_issued_at:_issued,p_slug:_slug,...target}=params;
            params.p_payload_hash=await payloadHash(target);params.p_request_id=body.requestId;
          }
          const result=await db.rpc('platform_root_merchant_booking_prices',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.fixed-tickets.get','platform.root.merchant-entry.fixed-tickets.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const settings=body.settings,editing=body.templateId!=null,definition=settings?.definition;
            if(!uuid.test(body.requestId||'')||!settings||typeof settings!=='object'||Array.isArray(settings)
              ||!definition||!Array.isArray(definition.redemptionLocations)||definition.redemptionLocations.length>20
              ||(editing&&(typeof body.templateId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(body.templateId)
                ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
                ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認固定票券與發放週期設定。');
            const change={p_id:editing?body.templateId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_settings:settings};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_fixed_ticket_settings',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.member-activities.get','platform.root.merchant-entry.member-activities.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const activity=body.activity,editing=body.activityId!=null;
            if(!uuid.test(body.requestId||'')||!activity||typeof activity!=='object'||Array.isArray(activity)
              ||(editing&&(typeof body.activityId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(body.activityId)
                ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
                ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認會員活動與適用條件。');
            const change={p_activity_id:editing?body.activityId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_activity:activity};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_member_activities',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.event-tickets.get','platform.root.merchant-entry.event-tickets.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const event=body.event,editing=body.ticketId!=null,ticket=event?.definition;
            if((ticket?.allowTransfer!==undefined&&typeof ticket.allowTransfer!=='boolean')||!uuid.test(body.requestId||'')||!event||typeof event!=='object'||Array.isArray(event)
              ||!ticket||!Array.isArray(ticket.prizes)||ticket.prizes.length>100
              ||!Array.isArray(ticket.redemptionLocations)||ticket.redemptionLocations.length>20
              ||(editing&&(typeof body.ticketId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(body.ticketId)
                ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
                ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認活動票券與適用條件。');
            if(Object.hasOwn(event,'link')){
              const link=event.link;
              if(!link||Array.isArray(link)||typeof link!=='object'||typeof link.url!=='string'||link.url.length>2048
                ||typeof link.label!=='string'||link.label.length>120||/[\u0000-\u001f\u007f]/.test(link.label)
                ||typeof link.expectedUrl!=='string'||typeof link.expectedLabel!=='string')
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認活動票券連結。');
              if(link.url){
                let parsed;
                try{parsed=new URL(link.url);}catch{}
                if(!parsed||parsed.protocol!=='https:'||!parsed.hostname||parsed.username||parsed.password||/\s/.test(link.url))
                  throw new PlatformError(400,'PLATFORM_INVALID_INPUT','活動票券連結只能使用 HTTPS 網址。');
                link.url=parsed.toString();
              }
            }
            const change={p_ticket_id:editing?body.ticketId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_event:event};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_event_tickets',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.booking-no-show.get','platform.root.merchant-entry.booking-no-show.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const keys=['enabled','thresholdCount','lookbackDays','durationCount','durationUnit','graceMinutes'],p=body.policy;
            if(!Number.isInteger(body.version)||body.version<1||body.version>2147483647||!p||Array.isArray(p)||typeof p!=='object'
              ||Object.keys(p).some(k=>!keys.includes(k)&&k!=='contactText')||!keys.every(k=>Object.hasOwn(p,k)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入爽約與線上限制設定。');
            Object.assign(params,{p_version:body.version,p_policy:p});
          }
          const result=await db.rpc('platform_root_merchant_booking_no_show_policy',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.point-ticket-templates.get','platform.root.merchant-entry.point-ticket-templates.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const ticket=body.ticket,editing=body.ticketId!=null;
            if(!uuid.test(body.requestId||'')||!ticket||typeof ticket!=='object'||Array.isArray(ticket)
              ||!Array.isArray(ticket.prizes)||ticket.prizes.length>100||!Array.isArray(ticket.redemptionLocations)||ticket.redemptionLocations.length>20
              ||(editing&&(typeof body.ticketId!=='string'||!/^[A-Za-z0-9_-]{1,120}$/.test(body.ticketId)
                ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
                ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認集點卡票券、獎項與核銷定位。');
            const change={p_ticket_id:editing?body.ticketId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_ticket:ticket};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_point_ticket_templates',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.booking-resources.get','platform.root.merchant-entry.booking-resources.save'].includes(body.action)){
          const params={...base};
          let modernWrite=false;
          if(body.action.endsWith('.save')){
            const max=body.maxPartySize,primary=body.primaryTechnicianId;
            const modern=Object.hasOwn(body,'primaryTechnicianIds'),ids=body.primaryTechnicianIds;
            const validList=!modern||(validDesignationList(ids,uuid)&&
              (!Object.hasOwn(body,'primaryTechnicianId')||(primary??null)===(ids[0]??null)));
            if(!Number.isInteger(max)||max<1||max>10||(!modern&&!Object.hasOwn(body,'primaryTechnicianId'))||!validList
              ||(body.requirePrimaryTechnician!==undefined&&typeof body.requirePrimaryTechnician!=='boolean')
              ||(primary!=null&&(typeof primary!=='string'||!uuid.test(primary)))
              ||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
              ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認每筆預約的人數上限及活動專屬技師。');
            Object.assign(params,{p_expected_updated_at:body.expectedUpdatedAt,p_max_party:max});
            if(modern){
              modernWrite=true;
              Object.assign(params,{p_input:{primaryTechnicianIds:ids}});
            }else{
              Object.assign(params,{p_primary:primary??null,p_require_primary:Boolean(primary)});
            }
          }
          const result=modernWrite ? await db.rpc('platform_root_merchant_booking_activity_exclusive_resources',params)
            : await db.rpc('platform_root_merchant_booking_resources',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.point-cards.get','platform.root.merchant-entry.point-cards.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const card=body.card,editing=body.cardId!=null;
            if(!uuid.test(body.requestId||'')||!card||typeof card!=='object'||Array.isArray(card)
              ||!Array.isArray(card.rewards)||card.rewards.length>100
              ||(editing&&(!/^[A-Za-z0-9_-]{1,120}$/.test(body.cardId)||typeof body.expectedUpdatedAt!=='string'
                ||body.expectedUpdatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)
                ||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認集點卡與兌換節點資料。');
            const change={p_card_id:editing?body.cardId:null,p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_card:card};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_point_cards',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.technician-roster.get','platform.root.merchant-entry.technician-roster.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const profile=body.profile, editing=body.technicianId!=null;
            const keys=['name','gender','sortOrder','active','serviceIds'];
            if(!uuid.test(body.requestId||'')||!profile||typeof profile!=='object'||Array.isArray(profile)
              ||Object.keys(profile).length!==keys.length||!keys.every(k=>Object.hasOwn(profile,k))
              ||(editing&&(!uuid.test(body.technicianId)||typeof body.expectedUpdatedAt!=='string'
                ||body.expectedUpdatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)
                ||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入技師資料後再儲存。');
            const change={p_technician:editing?body.technicianId:null,
              p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_profile:profile};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_technician_roster',params);
          if(result.error){
            for(const [code,status,message] of [
              ['TECHNICIAN_SERVICE_REQUIRED',400,'啟用技師前請選擇至少一個服務項目。'],
              ['INVALID_TECHNICIAN_SERVICES',409,'有服務項目已停用或不存在，請重新載入。'],
              ['BOOKING_PRIMARY_TECHNICIAN_DISABLED',409,'請先將這位技師解除活動專屬技師，再停用。'],
              ['DUPLICATE_TECHNICIAN',409,'已經有同名技師。'],
            ])if(result.error.message?.includes(code))throw new PlatformError(status,code,message);
            throw databaseError(result.error);
          }
          return json({ok:true,data:result.data});
        }
        const schedulePrefix='platform.root.merchant-entry.technician-schedule.';
        if(body.action.startsWith(schedulePrefix)){
          const command=body.action.slice(schedulePrefix.length);
          const read=command==='list'||command==='get';
          const params={...base,p_command:command};
          if(command!=='list'){
            if(!uuid.test(body.technicianId||''))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇技師。');
            params.p_technician=body.technicianId;
          }
          if(!read){
            if(typeof body.expectedVersion!=='string'||!/^[a-f0-9]{64}$/.test(body.expectedVersion))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入技師的班表或休假。');
            params.p_version=body.expectedVersion;
            params.p_body=command==='schedule.save'
              ? {workStartTime:body.workStartTime,workEndTime:body.workEndTime}
              : {addDates:body.addDates,removeDates:body.removeDates};
          }
          const r=await db.rpc('platform_root_merchant_technician_schedule',params);
          if(r.error){
            for(const [code,status,message] of [
              ['TECHNICIAN_BOOKING_CONFLICT',409,'班表或休假與已存在的預約衝突。'],
              ['TECHNICIAN_VACATION_OVERLAP',409,'此休假與已設定的休假重疊。'],
              ['TECHNICIAN_NOT_FOUND',404,'找不到這位技師。'],
            ])if(r.error.message?.includes(code))throw new PlatformError(status,code,message);
            throw databaseError(r.error);
          }
          return json({ok:true,data:r.data});
        }
        if(['platform.root.merchant-entry.booking-receipt-policy.get','platform.root.merchant-entry.booking-receipt-policy.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const settings=body.settings;
            if(!uuid.test(body.requestId||'')||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
               ||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))
               ||!settings||typeof settings!=='object'||Array.isArray(settings)
               ||Object.keys(settings).some(k=>!['storeMinutes','snapshotRequired','locations'].includes(k))
               ||!Number.isInteger(settings.storeMinutes)||settings.storeMinutes<1||settings.storeMinutes>720
               ||(Object.hasOwn(settings,'locations')&&(!Array.isArray(settings.locations)||settings.locations.length>20)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認店內服務時長與快照定位設定。');
            Object.assign(params,{p_request_id:body.requestId,p_expected_updated_at:body.expectedUpdatedAt,
              p_payload_hash:await payloadHash({expectedUpdatedAt:body.expectedUpdatedAt,settings}),p_settings:settings});
          }
          const result=await db.rpc('platform_root_merchant_booking_receipt_policy',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(body.action==='platform.root.merchant-entry.booking-type.save'){
          const editing=body.typeId!=null,minutes=body.minutesPerPoint??null,pointCard=body.pointCardId??null;
          const name=typeof body.name==='string'?body.name.trim():'';
          if(!uuid.test(body.requestId||'')||!name||Array.from(name).length>80
            ||(editing&&(!uuid.test(body.typeId)||typeof body.expectedUpdatedAt!=='string'
              ||body.expectedUpdatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)
              ||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
            ||(!editing&&body.expectedUpdatedAt!=null)
            ||(minutes===null)!==(pointCard===null)
            ||(minutes!==null&&(!Number.isInteger(minutes)||minutes<1||minutes>10080||!uuid.test(pointCard))))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認預約項目類型及集點規則。');
          const fields={p_type_id:body.typeId??null,p_expected_updated_at:body.expectedUpdatedAt??null,
            p_name:name,p_reward_minutes:minutes,p_reward_card:pointCard};
          const result=await db.rpc('platform_root_merchant_booking_type',{...base,...fields,
            p_request_id:body.requestId,p_payload_hash:await payloadHash(fields)});
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.booking-catalog.get','platform.root.merchant-entry.booking-catalog.save'].includes(body.action)){
          const params={...base,p_command:'get'};
          if(body.action.endsWith('.save')){
            const item=body.item,editing=body.serviceId!=null;
            const keys=['title','typeId','durationMinutes','active','requiresCompanionService','femaleRequiresFemaleTechnician',...(editing?[]:['initialPrice'])];
            if(!uuid.test(body.requestId||'')||!item||typeof item!=='object'||Array.isArray(item)
              ||Object.keys(item).length!==keys.length||!keys.every(k=>Object.hasOwn(item,k))
              ||(editing&&(!uuid.test(body.serviceId)||typeof body.expectedUpdatedAt!=='string'
                 ||body.expectedUpdatedAt.length>40||!/^\d{4}-\d{2}-\d{2}T/.test(body.expectedUpdatedAt)
                 ||!Number.isFinite(Date.parse(body.expectedUpdatedAt))))
              ||(!editing&&body.expectedUpdatedAt!=null))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入預約項目後再儲存。');
            const change={p_command:editing?'update':'create',p_service_id:editing?body.serviceId:null,
              p_expected_updated_at:editing?body.expectedUpdatedAt:null,p_item:item};
            Object.assign(params,change,{p_request_id:body.requestId,p_payload_hash:await payloadHash(change)});
          }
          const result=await db.rpc('platform_root_merchant_booking_catalog',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.booking-common.get','platform.root.merchant-entry.booking-common.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const p=body.settings,keys=['pendingBookingLimit','slotIntervalMinutes','minAdvanceDays','maxAdvanceDays','phoneBookingNumber','ticketBookingRequired'];
            if(!uuid.test(body.requestId||'')||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
              ||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))
              ||!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==keys.length||!keys.every(k=>Object.hasOwn(p,k)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入後完整填寫共用預約設定。');
            Object.assign(params,{p_request_id:body.requestId,p_expected_updated_at:body.expectedUpdatedAt,
              p_payload_hash:await payloadHash({expectedUpdatedAt:body.expectedUpdatedAt,settings:p}),p_settings:p});
          }
          const result=await db.rpc('platform_root_merchant_settings_booking_common',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        if(['platform.root.merchant-entry.booking-messages.get','platform.root.merchant-entry.booking-messages.save'].includes(body.action)){
          const params={...base};
          if(body.action.endsWith('.save')){
            const fields=['bookingNotice','pendingMessage','reminderMessage','onsiteEditMessage'];
            const allowed=[...fields,'holidayNotice','outOfRangeNotice'];
            const supplied=body.messages;
            if(!uuid.test(body.requestId||'')||typeof body.expectedUpdatedAt!=='string'||body.expectedUpdatedAt.length>40
              ||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(body.expectedUpdatedAt)||!Number.isFinite(Date.parse(body.expectedUpdatedAt))
              ||!supplied||typeof supplied!=='object'||Array.isArray(supplied)||Object.keys(supplied).some(key=>!allowed.includes(key)||typeof supplied[key]!=='string')
              ||!fields.every(key=>Object.hasOwn(supplied,key)))
              throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入後完整填寫預約訊息。');
            const messages=Object.fromEntries(allowed.filter(key=>Object.hasOwn(supplied,key)).map(key=>[key,supplied[key].replace(/\r\n?/g,'\n')]));
            for(const [key,value] of Object.entries(messages)){
              if(Array.from(value).length>(key==='bookingNotice'?2000:400))
                throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預約說明限 2,000 字，其他訊息限 400 字。');
            }
            Object.assign(params,{p_request_id:body.requestId,p_expected_updated_at:body.expectedUpdatedAt,
              p_payload_hash:await payloadHash({expectedUpdatedAt:body.expectedUpdatedAt,messages}),p_messages:messages});
          }
          const result=await db.rpc('platform_root_merchant_settings_booking_messages',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        const isLeave=body.action==='platform.root.merchant-entry.technician-leave.save';
        if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<(isLeave?0:1))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請重新載入商家設定後再儲存。');
        const common={...base,p_expected_version:body.expectedVersion,p_request_id:body.requestId};
        if(isLeave){
          const p=body.policy;
          if(!p||typeof p!=='object'||Array.isArray(p)||!Array.isArray(p.windows)||p.windows.length>32
            ||!Array.isArray(p.quotas)||p.quotas.length>32)
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認排休設定格式。');
          const result=await db.rpc('platform_root_merchant_settings_leave_save',{
            ...common,p_payload_hash:await payloadHash({expectedVersion:body.expectedVersion,policy:p}),p_policy:p,
          });
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        const validTitle=title=>typeof title==='string'&&Array.from(title.trim()).length<=60&&!/[\u0000-\u001f\u007f]/.test(title);
        if(body.action==='platform.root.merchant-entry.title.save'){
          if(!validTitle(body.title))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','網頁抬頭限 60 字，且不可包含控制字元。');
          const visibility=body.versionVisibility;
          if(visibility!==undefined&&(!visibility||typeof visibility!=='object'||Array.isArray(visibility)
            ||!Object.keys(visibility).length||Object.entries(visibility).some(([key,value])=>
              !CLIENT_VERSION_SURFACES.includes(key)||typeof value!=='boolean')))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請為已開放的用戶端選擇是否顯示版本號。');
          const title=body.title.trim()||null;
          const hash=await payloadHash({expectedVersion:body.expectedVersion,title,...(visibility?{visibility}:{})});
          const result=await db.rpc('platform_root_merchant_settings_title',{
            ...common,p_payload_hash:hash,p_title:title,p_visibility:visibility??null,
          });
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:result.data});
        }
        const p=body.preferences;
        if(!p||typeof p!=='object'||Array.isArray(p)||!Object.keys(p).length
          ||(Object.hasOwn(p,'pageTitle')&&!validTitle(p.pageTitle))
          ||Object.keys(p).some(key=>!['pageTitle','conflictCadence','rejectionSettings'].includes(key)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認櫃檯設定欄位。');
        const preferences={};
        if(Object.hasOwn(p,'pageTitle'))preferences.pageTitle=p.pageTitle.trim();
        if(Object.hasOwn(p,'rejectionSettings')){
          try{preferences.rejectionSettings=normalizeRejectionSettings(p.rejectionSettings);}
          catch{throw new PlatformError(400,'PLATFORM_INVALID_INPUT','拒絕原因設定格式不正確。');}
        }
        if(Object.hasOwn(p,'conflictCadence')){
          const c=p.conflictCadence,integerIn=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
          if(!c||typeof c!=='object'||Array.isArray(c)||!integerIn(c.startStep,1,120)
            ||!integerIn(c.durationMin,1,1439)||!integerIn(c.durationMax,c.durationMin,1439)
            ||!integerIn(c.durationStep,1,1439))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','衝突預約刻度或服務時長不正確。');
          const {startStep,durationMin,durationMax,durationStep}=c;
          preferences.conflictCadence={startStep,durationMin,durationMax,durationStep};
        }
        const result=await db.rpc('platform_root_merchant_settings_frontdesk_preferences',{
          ...common,p_payload_hash:await payloadHash({expectedVersion:body.expectedVersion,preferences}),p_preferences:preferences,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if (body.action==='platform.merchant-name.get') {
        if(!scopedMerchantId)throw new PlatformError(403,'BUSINESS_FORBIDDEN','請先選擇已授權的商家。');
        const result=await db.rpc('platform_merchant_name_access',{p_actor:actor,p_tenant_id:scopedMerchantId,
          p_issued_at:new Date(identity.issuedAtMs).toISOString()});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if (body.action === 'platform.merchant-name.save') return await renameMerchant(false,scopedMerchantId);
      if (body.action === 'platform.title.save') {
        if (!uuid.test(body.requestId || '') || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1
          || typeof body.title !== 'string' || Array.from(body.title.trim()).length > 60
          || /[\u0000-\u001f\u007f]/.test(body.title))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','網頁抬頭限 60 字，且不可包含控制字元。');
        const visibility=body.versionVisibility;
        if (visibility!==undefined && (!visibility || typeof visibility!=='object' || Array.isArray(visibility) ||
          Object.keys(visibility).length<1 || Object.keys(visibility).length>CLIENT_VERSION_SURFACES.length ||
          Object.entries(visibility).some(([key,value])=>!CLIENT_VERSION_SURFACES.includes(key)||typeof value!=='boolean')))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請為已開放的用戶端選擇是否顯示版本號。');
        const workspace=await settingWorkspace('clientPageTitle'),current=workspace.tenant;
        if (!current || workspace.application?.status !== 'approved' || current.status !== 'active' || current.expired)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','目前無法修改此商家的網頁抬頭。');
        const title=body.title.trim() || null;
        const hash=await payloadHash({expectedVersion:body.expectedVersion,title,...(visibility?{visibility}:{})});
        if (!workspace.application?.qualificationId)
          throw new PlatformError(403,'PLATFORM_QUALIFICATION_REQUIRED','請使用已核准的商家管理員入口。');
        const result=await db.rpc(visibility?'platform_save_client_display_for_merchant':'platform_save_title_for_merchant',{
          p_actor:actor,p_tenant_id:current.id,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_payload_hash:hash,p_title:title,
          ...(visibility?{p_visibility:visibility}:{}),
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:workspaceResult(result.data,workspace)}});
      }
      // This is an authenticated, per-business preflight; it exposes no secrets,
      // friend state or OA identity, and uses the same trusted binding resolver as activation.
      if (body.action === 'platform.member-oa.inspect') {
        if (typeof body.business !== 'string') throw new PlatformError(400,'INVALID_BUSINESS','請先選擇商家。');
        const workspace=await mine(),current=workspace.tenant;
        if (!current || workspace.application?.status!=='approved' || !current.capabilities.dataPlaneVerified)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法存取此商家設定。');
        if (current.features?.membership!==true)
          throw new PlatformError(403,'FEATURE_DISABLED','此商家尚未開放會員卡。');
        const stored=await moduleCredentials(current,'membership');
        if(stored.error)throw databaseError(stored.error);
        if(!stored.data?.envelope)
          throw new PlatformError(409,'MEMBER_OA_TOKEN_REQUIRED','請先儲存本店會員官方帳號的 Messaging API 憑證。');
        const credentials=await openCredentials(stored.data.scope==='module'
          ?current.id+':membership':current.id,stored.data.envelope,await encryptionKey());
        const line={...current.line,...current.moduleLine?.membership?.line};
        const inspected=await inspectMemberOaOwnership({line,credentials,fetchImpl});
        return json({ok:true,data:inspected});
      }
      if (body.action === 'platform.member-oa.readiness') {
        if (typeof body.business !== 'string') throw new PlatformError(400,'INVALID_BUSINESS','請先選擇商家。');
        const workspace = await mine(), current = workspace.tenant;
        if (!current || workspace.application?.status !== 'approved' || !current.capabilities.dataPlaneVerified)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','無法存取此商家設定。');
        if (current.features?.membership !== true)
          throw new PlatformError(403,'FEATURE_DISABLED','此商家尚未開放會員卡。');
        const memberLine = {...current.line,...current.moduleLine?.membership?.line};
        const guidance = memberOaGuidance({
          tenant:{id:current.id,features:current.features,line_config:current.line||{},module_line:current.moduleLine||{}},
          expectedChannelId:memberLine.memberChannelId,member:null,verifiedBindingsJson:verifiedMemberOaBindingsJson,
        });
        return json({ok:true,data:{configured:guidance.configured,tenantVersion:current.version}});
      }
      if (body.action === 'platform.application.submit') {
        if (typeof body.businessName !== 'string' || body.businessName.length > 100 || !body.businessName.trim()
          || typeof body.slug !== 'string' || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.slug)
          || body.slug.length < 3 || body.slug.length > 40)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請填寫正確的商家名稱與代碼。');
        const result = await db.rpc('platform_submit_application',{p_actor:actor,p_name:body.businessName.trim(),p_slug:body.slug});
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{...await mine()}});
      }
      if (['platform.webhook.status','platform.webhook.check'].includes(body.action)) {
        if(typeof body.business!=='string')throw new PlatformError(400,'INVALID_BUSINESS','請先選擇要檢查的商家。');
        const workspace=await mine(),current=workspace.tenant;
        if(!current || workspace.application?.status!=='approved' || !current.capabilities.dataPlaneVerified)
          throw new PlatformError(403,'TENANT_SUSPENDED','此商家尚未開放或已停用。');
        if(!['membership','points','events','calendar','booking'].includes(body.feature) || current.features?.[body.feature]!==true)
          throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准。');
        const endpoint=lineWebhookEndpoint(publicSupabaseUrl);
        const args={p_actor:actor,p_tenant_id:current.id,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_feature:body.feature};
        const read=await db.rpc(body.action==='platform.webhook.check'?'platform_line_webhook_prepare':'platform_line_webhook_status',args);
        if(read.error)throw databaseError(read.error);
        let summary=read.data;
        if(body.action==='platform.webhook.check'){
          const destination=await checkLineWebhook({candidate:read.data,encryptionKey,fetchImpl});
          const bound=await db.rpc('platform_line_webhook_bind',{...args,p_channel_id:read.data.channelId,p_destination:destination,p_revision:read.data.revision});
          if(bound.error)throw databaseError(bound.error);summary=bound.data;
        }
        return json({ok:true,data:{...summary,endpoint}});
      }
      if (merchantSharedFrontdeskAction) {
        if(!scopedBusiness)throw new PlatformError(403,'BUSINESS_FORBIDDEN','請從欲設定的商家管理端開啟。');
        try { assertTenantIdentity({access_revoked_before:scopedBusiness.accessRevokedBefore},identity); }
        catch(error) { throw new PlatformError(error.status,error.code,error.message); }
        return json({ok:true,data:await sharedFrontdeskMerchant({db,actor,issuedAt:new Date(identity.issuedAtMs).toISOString(),
          tenant:scopedBusiness,body})});
      }
      if (technicianAction) {
        if (!scopedBusiness?.id || scopedBusiness.status!=='active' || scopedBusiness.expired ||
            scopedBusiness.onboarding?.adminReady!==true)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','請從已開通商家的管理端操作技師功能。');
        try { assertTenantIdentity({access_revoked_before:scopedBusiness.accessRevokedBefore},identity); }
        catch(error) { throw new PlatformError(error.status,error.code,error.message); }
        const data=await technicianAdmin({db,body,actor,issuedAt:new Date(identity.issuedAtMs).toISOString(),
          tenant:scopedBusiness,encryptionKey,fetchImpl,renderTechnicianReviewNotice});
        return json({ok:true,data});
      }
      if (frontdeskAction) {
        const tenant=scopedBusiness || (body.action!=='platform.frontdesk.access' && body.business===undefined ? (await mine()).tenant : null);
        if(!tenant?.id || tenant.status!=='active' || tenant.expired || tenant.onboarding?.adminReady!==true)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開放櫃檯設定或已停用。');
        if(tenant.features?.booking!==true || tenant.features?.frontdesk!==true)
          throw new PlatformError(403,'FEATURE_DISABLED','此商家尚未開通櫃檯設定或預約功能。');
        const issuedAt=new Date(identity.issuedAtMs).toISOString();
        if(scopedBusiness){
          try { assertTenantIdentity({access_revoked_before:tenant.accessRevokedBefore},identity); }
          catch(error) { throw new PlatformError(error.status,error.code,error.message); }
        }
        if(body.action==='platform.frontdesk.access'){
          const access=await db.rpc('platform_frontdesk_settings_access',{p_actor:actor,p_tenant_id:tenant.id,p_issued_at:issuedAt});
          if(access.error)throw databaseError(access.error);
          if(access.data!==true)throw new PlatformError(403,'BUSINESS_FORBIDDEN','此帳號未取得此商家的櫃檯設定權限。');
          const {name,slug,status,expired}=tenant;
          return json({ok:true,data:{application:{status:'approved'},tenant:{name,slug,status,expired,onboarding:{adminReady:true},features:{booking:true,frontdesk:true}}}});
        }
        const data=await frontdeskAdmin({db,body,actor,issuedAt,tenant,encryptionKey,fetchImpl});
        return json({ok:true,data});
      }
      if (body.action === 'platform.notifications.test') {
        validateNotificationRoute({...body,mode:'inherit'});
        if (!uuid.test(body.requestId || '') || !Number.isSafeInteger(body.expectedVersion)) throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼或資料版本不正確。');
        const workspace=await mine();
        const current=workspace.tenant;
        if (workspace.application?.status!=='approved'||!current?.capabilities.dataPlaneVerified) throw new PlatformError(403,'TENANT_SUSPENDED','此商家尚未開放或已停用。');
        if (current.features?.[body.feature]!==true) throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准。');
        const route=current.moduleLine?.[body.feature]?.notifications?.[body.purpose];
        if(route?.mode==='disabled')throw new PlatformError(409,'NOTIFICATION_DISABLED','請先啟用此用途通知。');
        if(route?.mode!=='custom' && !(current.moduleLine?.[body.feature] ? current.moduleLine[body.feature].credentialsConfigured : current.credentialsConfigured))
          throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','請先儲存本模組 Messaging API Channel 與完整憑證，並驗證通知通道。');
        let recipientId=actor;
        if(body.purpose==='admin'){
          if(route?.mode!=='custom')throw new PlatformError(409,'ADMIN_RECIPIENT_NOT_BOUND',
            '請先設定此商家的管理員通知官方帳號，並完成每位管理員的收件者綁定。');
          const receiver=await db.rpc('platform_notification_recipient_for_push',{
            p_actor:actor,p_tenant_id:current.id,
            p_issued_at:new Date(identity.issuedAtMs).toISOString(),
            p_messaging_channel_id:route.channelId});
          if(receiver.error)throw databaseError(receiver.error);
          if(!receiver.data?.recipientId)throw new PlatformError(409,'ADMIN_RECIPIENT_NOT_BOUND',
            '此管理員尚未完成通知收件者身分綁定；請先驗證通知官方帳號，再傳送測試。');
          recipientId=receiver.data.recipientId;
        }
        const hash=await payloadHash({feature:body.feature,purpose:body.purpose,expectedVersion:body.expectedVersion});
        const args={p_actor:actor,p_feature:body.feature,p_purpose:body.purpose,p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_payload_hash:hash};
        const claim=await merchantWrite('platform_notification_test',args,workspace);if(claim.error)throw databaseError(claim.error);
        if(claim.data?.state==='accepted')return json({ok:true,data:claim.data});
        const custom=route?.mode==='custom';
        const stored=custom?await db.rpc('platform_notification_credentials',{p_tenant_id:current.id,p_feature:body.feature}):await moduleCredentials(current,body.feature);
        if(stored.error)throw databaseError(stored.error);
        const secret=custom?stored.data?.[body.purpose]:stored.data;
        if(!secret?.envelope)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','請先儲存本模組或獨立通知憑證。');
        const credentials=await openCredentials(custom?current.id+':'+body.feature+':notify:'+body.purpose:secret.scope==='module'?current.id+':'+body.feature:current.id,secret.envelope,await encryptionKey());
        const channel=custom?route.channelId:(current.moduleLine?.[body.feature]?.line||current.line)?.messagingChannelId;
        await verifyNotificationToken(credentials.channelAccessToken,channel,fetchImpl);
        let remote;
        try { remote=await fetchImpl('https://api.line.me/v2/bot/message/push',{method:'POST',signal:AbortSignal.timeout(8000),
          headers:{'Content-Type':'application/json',Authorization:'Bearer '+credentials.channelAccessToken,'X-Line-Retry-Key':body.requestId},
          body:JSON.stringify({to:recipientId,messages:[{type:'text',text:'【通知通道測試】'+FEATURES[body.feature]+'｜'+(body.purpose==='admin'?'管理員':'會員')+'通知連線測試。此訊息僅傳給操作中的管理員。'}]})}); }
        catch {throw new PlatformError(503,'LINE_NOTIFICATION_UNCERTAIN','無法確認 LINE 是否已接收，請重試相同測試操作。');}
        const accepted=remote.ok||(remote.status===409&&Boolean(remote.headers.get('x-line-accepted-request-id')));
        const result={state:accepted?'accepted':'failed',status:remote.status,requestId:remote.headers.get('x-line-request-id')||''};
        const finish=await merchantWrite('platform_notification_test',{...args,p_result:result},workspace);if(finish.error)throw databaseError(finish.error);
        if(!accepted){
          const unreachable=remote.status===400||remote.status===403;
          // LINE Login user IDs are scoped to their Provider. A different OA
          // Provider needs an independently verified recipient binding; never
          // guess or rewrite the user ID, and never leak LINE response secrets.
          const explanation=unreachable
            ? 'LINE 未接收測試通知（HTTP '+remote.status+'）。請確認目前 LINE 帳號已加入該官方帳號、沒有封鎖，並確認登入與通知官方帳號屬於同一 LINE Provider。'
            : 'LINE 未接收測試通知。請檢查官方帳號訊息額度、權杖有效性與 LINE 服務狀態。';
          throw new PlatformError(remote.status>=500||remote.status===429?503:400,'LINE_NOTIFICATION_FAILED',explanation);
        }
        return json({ok:true,data:result});
      }
      if (body.action === 'platform.notifications.save') {
        if(body.feature==='booking'&&body.purpose==='admin')
          throw new PlatformError(403,'PLATFORM_ROOT_LINE_MANAGED','管理員通知通道由總管理員設定。');
        validateNotificationRoute(body);
        if (!uuid.test(body.requestId || '') || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
          throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼或資料版本不正確。');
        const workspace=body.business===undefined?await enforceOwnerSetting(await mine(),'memberLineSettings'):await settingWorkspace('memberLineSettings');
        const current=workspace.tenant;
        if (workspace.application?.status !== 'approved' || !current) throw new PlatformError(403,'PLATFORM_APPLICATION_NOT_APPROVED','請先等待總管理員核准。');
        if (!current.capabilities.dataPlaneVerified) throw new PlatformError(403,'TENANT_SUSPENDED','此商家已停用或使用期限已到。');
        if (current.features?.[body.feature] !== true) throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准。');
        const hash = await payloadHash({feature:body.feature,purpose:body.purpose,mode:body.mode,expectedVersion:body.expectedVersion,
          channel:body.mode==='custom'?body.messagingChannelId:null,token:body.mode==='custom'?body.channelAccessToken:null});
        if(body.mode!=='disabled'){
          const replay=await configurationReplay(workspace,body.feature,'notification:'+body.feature+':'+body.purpose,hash);
          if(replay)return json({ok:true,data:{tenant:workspaceResult(replay,workspace)}});
        }
        let encrypted = null, inheritedChannel = null;
        if (body.mode === 'inherit') {
          const stored=await moduleCredentials(current,body.feature);
          if(stored.error)throw databaseError(stored.error);
          inheritedChannel=(current.moduleLine?.[body.feature]?.line || current.line)?.messagingChannelId;
          if(!stored.data?.envelope || !/^\d{5,30}$/.test(inheritedChannel || ''))
            throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','請先儲存本模組 Messaging API Channel 與完整憑證，並驗證通知通道。');
          const credentials=await openCredentials(stored.data.scope==='module'?current.id+':'+body.feature:current.id,stored.data.envelope,await encryptionKey());
          await verifyNotificationToken(credentials.channelAccessToken,inheritedChannel,fetchImpl);
        }
        if (body.mode === 'custom') {
          const scope=current.id+':'+body.feature+':notify:'+body.purpose;
          if (body.channelAccessToken) {
            await verifyNotificationToken(body.channelAccessToken,body.messagingChannelId,fetchImpl);
            encrypted = await sealCredentials(scope,{channelAccessToken:body.channelAccessToken},await encryptionKey());
          } else {
            // Reusing a secret is permitted only for an already-enabled
            // *identical* notification Channel. Never accept a blank Token
            // for first-time configuration, re-enabling or Channel changes.
            const configured=current.moduleLine?.[body.feature]?.notifications?.[body.purpose];
            if (configured?.mode!=='custom' || configured.channelId!==body.messagingChannelId)
              throw new PlatformError(400,'INVALID_NOTIFICATION_CREDENTIALS','新增、重新啟用或更換通知 Channel 時，必須輸入完整 Token。');
            const stored=await db.rpc('platform_notification_credentials',{p_tenant_id:current.id,p_feature:body.feature});
            if(stored.error)throw databaseError(stored.error);
            encrypted=stored.data?.[body.purpose]?.envelope;
            if(!encrypted)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','此用途沒有可沿用的通知憑證，請重新輸入完整 Token。');
            const existing=await openCredentials(scope,encrypted,await encryptionKey());
            await verifyNotificationToken(existing.channelAccessToken,body.messagingChannelId,fetchImpl);
          }
        }
        const result = await merchantWrite('platform_save_notification_route',{p_actor:actor,p_feature:body.feature,p_purpose:body.purpose,p_mode:body.mode,
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_payload_hash:hash,
          p_channel_id:body.mode==='custom'?body.messagingChannelId:inheritedChannel,p_envelope:encrypted},workspace);
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{tenant:workspaceResult(result.data,workspace)}});
      }
      if (body.action === 'platform.shared-login.save' || body.action === 'platform.shared-login-notification.save') {
        throw new PlatformError(403,'PLATFORM_ROOT_LINE_MANAGED','管理端登入及通知由總管理員設定。');
        if (!uuid.test(body.requestId || '') || !Number.isSafeInteger(body.expectedVersion)
          || body.expectedVersion < 1 || !body.line || typeof body.line !== 'object'
          || Array.isArray(body.line)
          || Object.keys(body.line).sort().join(',') !== 'adminChannelId,adminLiffId'
          || !/^\d{5,30}$/.test(body.line.adminChannelId || '')
          || !/^\d{5,30}-[A-Za-z0-9_-]+$/.test(body.line.adminLiffId || '')
          || !body.line.adminLiffId.startsWith(body.line.adminChannelId + '-'))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','共用登入 Channel 與 LIFF ID 必須相互對應。');
        // The deployment audience remains available for account login and
        // recovery; it no longer restricts the merchant's stored Login Channel.
        const pinned=typeof trustedAdminChannelId==='function'
          ? await trustedAdminChannelId() : null;
        if (!/^\d{5,30}$/.test(pinned || ''))
          throw new PlatformError(503,'LINE_CONFIG_UNAVAILABLE',
            '無法確認登入環境，請稍後再試。');
        const workspace=await mine(),current=workspace.tenant;
        if (!current || workspace.application?.status!=='approved'
          || current.status!=='active' || current.expired
          || !workspace.application?.qualificationId)
          throw new PlatformError(403,'BUSINESS_FORBIDDEN','此商家尚未開放共用登入設定。');
        const combined=body.action==='platform.shared-login-notification.save';
        let mode=null, channelId=null, envelope=null;
        if(combined){
          if(current.features?.booking!==true)throw new PlatformError(403,'FEATURE_DISABLED','此商家尚未核准預約通知功能。');
          const notice=body.notification;
          if(!notice || typeof notice!=='object' || Array.isArray(notice)
            || Object.keys(notice).some(key=>!['mode','messagingChannelId','channelAccessToken'].includes(key))
            || !['custom','disabled'].includes(notice.mode))
            throw new PlatformError(400,'INVALID_NOTIFICATION_ROUTE','管理員通知設定不正確。');
          validateNotificationRoute({feature:'booking',purpose:'admin',...notice});
          mode=notice.mode;
          if(mode==='custom'){
            channelId=notice.messagingChannelId;
            const scope=current.id+':booking:notify:admin';
            if(notice.channelAccessToken){
              await verifyNotificationToken(notice.channelAccessToken,channelId,fetchImpl);
              envelope=await sealCredentials(scope,{channelAccessToken:notice.channelAccessToken},await encryptionKey());
            }else{
              const previous=current.moduleLine?.booking?.notifications?.admin;
              if(previous?.mode!=='custom' || previous.channelId!==channelId)
                throw new PlatformError(400,'INVALID_NOTIFICATION_CREDENTIALS','新增、重新啟用或更換管理員通知 Channel 時，必須輸入完整 Token。');
              const stored=await db.rpc('platform_notification_credentials',{p_tenant_id:current.id,p_feature:'booking'});
              if(stored.error)throw databaseError(stored.error);
              envelope=stored.data?.admin?.envelope;
              if(!envelope)throw new PlatformError(409,'NOTIFICATION_NOT_CONFIGURED','管理員通知憑證不存在，請重新輸入 Token。');
              const existing=await openCredentials(scope,envelope,await encryptionKey());
              await verifyNotificationToken(existing.channelAccessToken,channelId,fetchImpl);
            }
          }
        }
        const hash=await payloadHash({action:body.action,expectedVersion:body.expectedVersion,
          line:body.line,...(combined?{notification:body.notification}:{})});
        const result=await db.rpc(combined?'platform_save_shared_login_with_admin_notice':'platform_save_shared_login_for_merchant',{
          p_actor:actor,p_tenant_id:current.id,
          p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,
          p_payload_hash:hash,p_admin_channel_id:body.line.adminChannelId,
          p_admin_liff_id:body.line.adminLiffId,p_trusted_channel_id:pinned,
          ...(combined?{p_mode:mode,p_channel_id:channelId,p_envelope:envelope}:{})
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      if (body.action === 'platform.line.save') {
        if (!uuid.test(body.requestId || '') || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
          throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼或資料版本不正確。');
        const workspace=body.business!==undefined&&body.feature!==undefined?await settingWorkspace('memberLineSettings')
          :await enforceOwnerSetting(await mine(),'memberLineSettings');
        if (workspace.application?.status !== 'approved' || !workspace.tenant)
          throw new PlatformError(403,'PLATFORM_APPLICATION_NOT_APPROVED','請先等待總管理員核准。');
        if (workspace.tenant.status === 'suspended')
          throw new PlatformError(403,'TENANT_SUSPENDED','此商家已被停用。');
        if (workspace.tenant.expired)
          throw new PlatformError(403,'TENANT_EXPIRED','使用期限已到，請聯絡總管理員。');
        const current = workspace.tenant;
        // Module-scoped requests may carry stale admin login fields from
        // legacy clients. Always discard these fields in favour of the
        // authoritative root-managed tenant values: feature configuration can
        // never create, clear or rotate the management login.
        if(body.feature===undefined){
          for(const key of ['adminChannelId','adminLiffId'])
            if(String(body.line?.[key]??'')!==String(current.line?.[key]??''))
              throw new PlatformError(403,'PLATFORM_ROOT_LINE_MANAGED','管理端登入由總管理員設定。');
        }
        if (body.feature !== undefined && current.moduleLine !== undefined) {
          const key={membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'}[body.feature];
          if(!key || current.features[body.feature]!==true)throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准。');
          for(const other of ['memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId'])if(other!==key && Object.hasOwn(body.line||{},other) && String(body.line[other]??'')!==String(current.line?.[other]??''))throw new PlatformError(400,'LINE_FEATURE_SCOPE','請只修改本功能的 LIFF 設定。');
          for(const name of ['adminChannelId','adminLiffId'])if(Object.hasOwn(body.line||{},name) && String(body.line[name]??'')!==String(current.line?.[name]??''))
            throw new PlatformError(400,'LINE_ADMIN_IDENTITY_IMMUTABLE','管理員登入由商家共用；功能頁只能修改該功能的用戶入口與通知設定。');
          const line=Object.fromEntries(['adminChannelId','memberChannelId','messagingChannelId','adminLiffId',key].map(k=>[
            k,['adminChannelId','adminLiffId'].includes(k)
              ?(current.line?.[k]||''):(body.line?.[k]||'')]));
          const validated=validateTenant({name:current.name,slug:current.slug,ownerLineUserId:current.ownerLineUserId,
            features:current.features,line,credentials:body.credentials},false,
            {allowIncompleteFeatureLiffs:true,allowIncompleteAdminLogin:true,liffFeature:body.feature});
          const scopedLine=Object.fromEntries(Object.keys(line).map(k=>[k,validated.line[k]]));
          const hash=await payloadHash({feature:body.feature,expectedVersion:body.expectedVersion,line:scopedLine,credentials:validated.credentials});
          if(validated.credentials.channelAccessToken){
            const replay=await configurationReplay(workspace,body.feature,'module_line:'+body.feature,hash);
            if(replay)return json({ok:true,data:{tenant:workspaceResult(replay,workspace)}});
            await verifyNotificationToken(validated.credentials.channelAccessToken,scopedLine.messagingChannelId,fetchImpl);
          }
          const encrypted=validated.credentials.channelAccessToken?await sealCredentials(current.id+':'+body.feature,validated.credentials,await encryptionKey()):null;
          const result=await merchantWrite('platform_save_module_line',{p_actor:actor,p_feature:body.feature,p_expected_version:body.expectedVersion,
            p_request_id:body.requestId,p_payload_hash:hash,p_line:scopedLine,p_secrets:encrypted},workspace);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:{tenant:workspaceResult(result.data,workspace)}});
        }
        if (body.feature !== undefined) {
          const key = {membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'}[body.feature];
          if (!key || current.features[body.feature] !== true)
            throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准，無法修改 LINE 設定。');
          for (const other of ['memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId'])
            if (other !== key && String(body.line?.[other] ?? '') !== String(current.line?.[other] ?? ''))
              throw new PlatformError(400,'LINE_FEATURE_SCOPE','請只修改本功能的 LIFF 設定。');
        }
        // Disabled feature LIFF IDs are immutable to the merchant, even via a forged request.
        // Existing legacy values may be preserved but not altered without root approval.
        const featureLiffs = {membership:'memberLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId',booking:'bookingLiffId'};
        for (const [feature,key] of Object.entries(featureLiffs)) {
          if (current.features[feature] !== true
            && String(body.line?.[key] ?? '') !== String(current.line?.[key] ?? ''))
            throw new PlatformError(403,'FEATURE_DISABLED','此功能尚未核准，無法修改 LINE 設定。');
        }
        const validated = validateTenant({
          name:current.name,slug:current.slug,ownerLineUserId:current.ownerLineUserId,
          features:current.features,line:body.line,credentials:body.credentials,
        },!current.credentialsConfigured,{allowIncompleteFeatureLiffs:true});
        const hash = await payloadHash({expectedVersion:body.expectedVersion,line:validated.line,credentials:validated.credentials});
        const encrypted = validated.credentials.channelAccessToken
          ? await sealCredentials(current.id,validated.credentials,await encryptionKey()) : null;
        const result = await merchantWrite('platform_save_my_line',{
          p_actor:actor,p_expected_version:body.expectedVersion,p_request_id:body.requestId,
          p_payload_hash:hash,p_line:validated.line,p_secrets:encrypted,
        },workspace);
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{tenant:workspaceResult(result.data,workspace)}});
      }
      if(body.action==='platform.root.merchant-workbench.open'){
        if(!validWorkbenchTarget(body))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇商家及管理入口。');
        if(!origin||!allowedOrigins.has(origin))throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
        if(!Number.isFinite(identity.expiresAtMs)||identity.expiresAtMs<=Date.now())
          throw new PlatformError(401,'AUTH_INVALID','LINE 登入已失效，請重新登入。');
        const handoff=issueWorkbenchToken();
        const result=await db.rpc('platform_root_merchant_workbench_handoff',{
          p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_token_expires_at:new Date(identity.expiresAtMs).toISOString(),p_surface:body.surface,
          p_handoff_hash:await payloadHash(['workbench-handoff',origin,handoff]),
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{...result.data,handoff}});
      }
      if(body.action==='platform.root.merchant-workbench.access'){
        // Dedicated platform LINE verification has already run above.
        // An explicit tenant selection only identifies the requested target;
        // the database independently checks current root authority.
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40||
           !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business)||!['admin','frontdesk'].includes(body.surface))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇商家及管理入口。');
        const result=await db.rpc('platform_root_merchant_workbench_access',{
          p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_surface:body.surface,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if(body.action==='platform.root.merchant-entry.get'){
        // This action is not in applicantAction: its LINE audience stays pinned
        // to the platform. SQL applies the narrower root owner check per read.
        if(typeof body.business!=='string'||body.business.length<3||body.business.length>40||
           !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(body.business)||!['admin','frontdesk'].includes(body.surface))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請選擇商家及檢視入口。');
        const result=await db.rpc('platform_root_merchant_entry',{
          p_actor:actor,p_slug:body.business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),p_surface:body.surface,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      // Platform-only LINE verification succeeded. Persist a pending identity
      // independently of authorization; repeated visits never grant rights.
      if (body.action === 'platform.bootstrap') {
        const registration = await db.rpc('platform_record_access_request',{
          p_actor:actor,p_display_name:identity.displayName || 'LINE 使用者',
        });
        if (registration.error) throw databaseError(registration.error);
      }
      // All control-plane operations require the current super-admin database record.
      const auth = await db.rpc('platform_is_super_admin',{p_actor:actor});
      if (auth.error) throw databaseError(auth.error);
      if (auth.data !== true) throw new PlatformError(403,'PLATFORM_ADMIN_REQUIRED','僅總管理員可管理商家。');
      // One-time supervised TEST authorization. The verified root chooses
      // exact already-sent references; no model output or recipient grants
      // authority. Subsequent execution uses the existing backend outbox.
      if(['platform.root.mobilerun.llm-supervised.authorize',
        'platform.root.mobilerun.llm-supervised.execute'].includes(body.action)){
        const executeApprovedBatch=body.action==='platform.root.mobilerun.llm-supervised.execute';
        if(publicSupabaseUrl!=='https://bmwhojszsnxliekkhrka.supabase.co')
          throw new PlatformError(404,'ACTION_NOT_FOUND','此測試僅在 TEST 開放。');
        const fields=new Set(['action','idToken','tenantId','business','room','codes']);
        const {tenantId,business,room,codes}=body;
        if(Object.keys(body).some(key=>!fields.has(key))||!validId(tenantId)||
          typeof business!=='string'||business.length<3||business.length>40||!(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/).test(business)||!validRelayDestination(room)||
          !Array.isArray(codes)||codes.length<1||codes.length>10||new Set(codes).size!==codes.length||
          codes.some(code=>typeof code!=='string'||!(/^[0-9a-f]{10}$/).test(code)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請核對商家、聊天室及完整預約識別碼。');
        if(!Number.isFinite(identity.issuedAtMs)||!Number.isFinite(identity.expiresAtMs)||identity.expiresAtMs<=Date.now())
          throw new PlatformError(401,'AUTH_INVALID','LINE 登入已失效，請重新登入。');
        if(!origin||!allowedOrigins.has(origin))throw new PlatformError(403,'ORIGIN_NOT_ALLOWED','此網站來源未被允許。');
        // Reuse the real root workbench authentication exchange without
        // navigating to a management page or exposing a session token.
        const handoff=issueWorkbenchToken(),session=issueWorkbenchToken();
        const handoffHash=await payloadHash(['workbench-handoff',origin,handoff]);
        const sessionHash=await payloadHash(['workbench-session',origin,session]);
        const prepared=await db.rpc('platform_root_merchant_workbench_handoff',{
          p_actor:actor,p_slug:business,p_issued_at:new Date(identity.issuedAtMs).toISOString(),
          p_token_expires_at:new Date(identity.expiresAtMs).toISOString(),p_surface:'admin',p_handoff_hash:handoffHash
        });
        if(prepared.error)throw databaseError(prepared.error);
        const exchanged=await db.rpc('platform_root_merchant_workbench_exchange',{
          p_slug:business,p_surface:'admin',p_handoff_hash:handoffHash,p_session_hash:sessionHash
        });
        if(exchanged.error)throw databaseError(exchanged.error);
        const result=await db.rpc('platform_mobilerun_llm_supervised_authorize',{
          p_business:business,p_session_hash:sessionHash,p_tenant:tenantId,p_room:room,p_codes:codes,
        });
        if(result.error)throw databaseError(result.error);
        const data=result.data;
        if(!validId(data?.grantId)||data.count!==codes.length||typeof data.expiresAt!=='string'||
          !Number.isFinite(Date.parse(data.expiresAt))||Date.parse(data.expiresAt)<=Date.now()||
          Date.parse(data.expiresAt)>identity.expiresAtMs)
          throw new PlatformError(409,'BOOKING_CONFLICT','無法核定本次預約確認授權。');
        if(!executeApprovedBatch)
          return json({ok:true,data:{grantId:data.grantId,expiresAt:data.expiresAt,count:data.count}});
        // Explicit root-approved batch, never a permission supplied by the
        // model or a client-chosen recipient. The existing server client
        // runs the short-lived scoped transaction; every code is attempted
        // at most once. Stop after any uncertain/unsuccessful outcome.
        const results=[];
        let stopped=false;
        for(const code of codes){
          if(stopped){results.push({code,status:'not_attempted'});continue;}
          if(Date.parse(data.expiresAt)<=Date.now()){
            results.push({code,status:'not_attempted'});stopped=true;continue;
          }
          try{
            const receipt=await db.rpc('platform_mobilerun_llm_supervised_confirm',{
              p_grant:data.grantId,p_code:code,
            });
            if(!receipt.error&&receipt.data?.status==='confirmed'&&receipt.data.noticeQueued===true){
              results.push({code,status:'confirmed',noticeQueued:true});continue;
            }
            results.push({code,status:!receipt.error&&receipt.data===null?'not_confirmed':'unknown'});
          }catch{
            results.push({code,status:'unknown'});
          }
          stopped=true;
        }
        return json({ok:true,data:{results}});
      }
      if (['platform.root.mobilerun.settings.read','platform.root.mobilerun.settings.save',
        'platform.root.mobilerun.reports','platform.root.mobilerun.settings.activation',
        'platform.root.mobilerun.settings.saveEnabled','platform.root.mobilerun.settings.forceAllRooms',
        'platform.root.mobilerun.settings.hourly','platform.root.mobilerun.settings.desk',
        'platform.root.mobilerun.quota'].includes(body.action)) {
        if(publicSupabaseUrl!=='https://bmwhojszsnxliekkhrka.supabase.co')
          throw new PlatformError(404,'ACTION_NOT_FOUND','LINE 轉傳設定僅在測試環境開放。');
        const invalid=()=>new PlatformError(400,'RELAY_ROUTE_INVALID','請確認商家、聊天室及轉傳設定。');
        const tenantId=body.tenantId??null;
        if(tenantId!==null&&!validId(tenantId))throw invalid();
        if(body.includeQuota!==undefined&&typeof body.includeQuota!=='boolean')throw invalid();
        const forceView=value=>{
          if(typeof value?.enabled!=='boolean'||!Number.isInteger(value.eligibleRooms)||value.eligibleRooms<0||value.eligibleRooms>20||
            !(validId(value.revision)||(value.revision===null&&!value.enabled)))return null;
          return {enabled:value.enabled,revision:value.revision,eligibleRooms:value.eligibleRooms};
        };
        if(body.action==='platform.root.mobilerun.settings.desk'){
          const {chat,menu,revision,limit}=body;
          const label=value=>validRelayDestination(value)&&!value.includes('://');
          if(!tenantId||!Number.isInteger(limit)||limit<1||limit>2147483647||
             !(chat===null&&menu===null||label(chat)&&label(menu))||(revision!==null&&!validId(revision)))throw invalid();
          const saved=await db.rpc('platform_mobilerun_desk_settings',{
            p_actor:actor,p_tenant:tenantId,p_chat:chat,p_menu:menu,p_revision:revision,p_limit:limit
          });
          if(saved.error?.message?.includes('RELAY_SETTINGS_CONFLICT'))
            throw new PlatformError(409,'RELAY_SETTINGS_CONFLICT','櫃檯設定已變更，請重新讀取。');
          if(saved.error)throw databaseError(saved.error);
          return json({ok:true,data:saved.data});
        }
        if(body.action==='platform.root.mobilerun.settings.hourly'){
          const {enabled,revision}=body;
          if(!tenantId||typeof enabled!=='boolean'||!validId(revision))throw invalid();
          const hasWindows=Object.hasOwn(body,'windows');
          const windows=hasWindows?recognitionWindows(body.windows):undefined;
          if(hasWindows&&windows===undefined)
            throw new PlatformError(400,'RELAY_WINDOWS_INVALID','請檢查時段是否重疊、起訖時間與每段間隔。');
          const args={p_actor:actor,p_enabled:enabled,p_revision:revision};
          const result=hasWindows
            ?await db.rpc('platform_mobilerun_llm_window_settings',{...args,p_windows:windows})
            :await db.rpc('platform_mobilerun_llm_hourly_settings',{...args,p_action:'save'});
          if(result.error)throw databaseError(result.error);
          const saved=recognitionSettings(result.data,validId);
          if(!saved||saved.enabled!==enabled||(hasWindows&&JSON.stringify(saved.windows)!==JSON.stringify(windows)))
            throw new PlatformError(409,'RELAY_ROUTE_CHANGED','無法確認定時辨識設定，請重新讀取。');
          return json({ok:true,data:saved});
        }
        if(body.action==='platform.root.mobilerun.settings.forceAllRooms'){
          const {enabled,revision}=body;
          if(!tenantId||typeof enabled!=='boolean'||(revision!==null&&!validId(revision)))throw invalid();
          const result=await db.rpc('platform_mobilerun_force_all_rooms',{
            p_actor:actor,p_tenant:tenantId,p_enabled:enabled,p_expected_revision:revision
          });
          if(result.error)throw databaseError(result.error);
          const saved=forceView(result.data);
          if(!saved||saved.enabled!==enabled||!saved.revision||saved.revision===revision)
            throw new PlatformError(409,'RELAY_ROUTE_CHANGED','無法確認強制傳送設定，請重新讀取。');
          return json({ok:true,data:saved});
        }
        if(body.action==='platform.root.mobilerun.quota'){
          const {operation,value,revision=null}=body;
          if(!tenantId||!['increase','decrease','unlimited-on','unlimited-off'].includes(operation)||!Number.isInteger(value)||value<0||value>2147483647
            ||(['increase','decrease'].includes(operation)?value===0:value!==0)||(revision!==null&&!validId(revision)))throw invalid();
          const quota=await db.rpc('platform_mobilerun_quota_settings',{
            p_actor:actor,p_tenant:tenantId,p_action:operation,p_value:value,p_expected_revision:revision
          });
          if(quota.error)throw databaseError(quota.error);
          return json({ok:true,data:quota.data});
        }
        const withQuota=async(data)=>{
          if(body.includeQuota!==true||!tenantId)return data;
          const controls=await db.rpc('platform_mobilerun_delivery_controls',{p_actor:actor,p_tenant:tenantId});
          // While a previous DB version is served, keep its quota readable.
          // Never retry a failed write or interpret an unknown preference as off.
          if(controls.error?.code==='PGRST202'){
            const quota=await db.rpc('platform_mobilerun_quota_settings',{
              p_actor:actor,p_tenant:tenantId,p_action:'read',p_value:null,p_expected_revision:null
            });
            return {...data,quota:quota.error?null:quota.data,forceAllRooms:null};
          }
          if(controls.error)throw databaseError(controls.error);
          const llmHourly=recognitionSettings(controls.data?.llmHourly,validId);
          return {...data,quota:controls.data?.quota??null,forceAllRooms:forceView(controls.data?.forceAllRooms),
            ...(controls.data?.desk?{desk:controls.data.desk}:{}),...(llmHourly?{llmHourly}:{})};
        };
        if(body.action==='platform.root.mobilerun.reports'){
          const chat=body.chat??null,before=body.before??null,beforeId=body.beforeId??null;
          if(!tenantId||(chat!==null&&!validRelayDestination(chat))||(before===null)!==(beforeId===null)
            ||(before!==null&&(!nativeDate(before)||!validId(beforeId))))throw invalid();
          const r=await db.rpc('platform_mobilerun_route_reports',{
            p_actor:actor,p_tenant:tenantId,p_chat:chat,p_before:before,p_before_id:beforeId
          });
          if(r.error)throw databaseError(r.error);
          return json({ok:true,data:r.data});
        }
        if(body.action==='platform.root.mobilerun.settings.saveEnabled'){
          const {names,epoch=null,revision=null}=body;
          const explicitSwitch=Object.hasOwn(body,'enabled');
          if(!tenantId||(epoch!==null&&!validId(epoch))||(revision!==null&&!validId(revision))
            ||!Array.isArray(names)||names.length>20||names.some(name=>!validRelayDestination(name))
            ||new Set(names).size!==names.length
            ||(explicitSwitch&&(typeof body.enabled!=='boolean'||(body.enabled&&names.length===0))))throw invalid();
          const args={p_actor:actor,p_tenant:tenantId,p_epoch:epoch,p_revision:revision,p_names:names};
          const r=explicitSwitch
            ?await db.rpc('platform_mobilerun_save_route_switch',{...args,p_enabled:body.enabled})
            :await db.rpc('platform_mobilerun_save_enabled_route',args);
          if(r.error)throw databaseError(r.error);
          return json({ok:true,data:await withQuota(r.data)});
        }
        if(body.action==='platform.root.mobilerun.settings.activation'){
          const confirmed=body.confirmRecipients===true;
          if(!tenantId||typeof body.enabled!=='boolean'||(body.enabled&&(!validId(body.epoch)||!validId(body.revision)))
            ||(body.confirmRecipients!==undefined&&typeof body.confirmRecipients!=='boolean')
            ||(confirmed&&!body.enabled))throw invalid();
          const changed=confirmed
            ?await db.rpc('platform_mobilerun_activate_confirmed_shop',{
              p_actor:actor,p_tenant:tenantId,p_expected_epoch:body.epoch,p_expected_revision:body.revision,
              p_confirm_recipients:true
            })
            :await db.rpc('platform_mobilerun_activate_shop',{
              p_actor:actor,p_tenant:tenantId,p_enabled:body.enabled,
              p_expected_epoch:body.enabled?body.epoch:null,p_expected_revision:body.enabled?body.revision:null
            });
          if(changed.error)throw databaseError(changed.error);
          if(changed.data!==body.enabled)throw new PlatformError(409,'RELAY_ROUTE_CHANGED','無法確認轉傳狀態，請重新讀取設定。');
        }
        const save=body.action==='platform.root.mobilerun.settings.save';
        const mode=save?(body.mode??null):null;
        const epoch=save?body.epoch:null;
        const revision=save?body.revision:null;
        const names=save?body.names:null;
        if(save&&((tenantId===null?mode!==null:!['off','dedicated','shared'].includes(mode))
          ||(epoch!==null&&!validId(epoch))||(revision!==null&&!validId(revision))
          ||!Array.isArray(names)||names.length>20||names.some(name=>!validRelayDestination(name))
          ||new Set(names).size!==names.length
          ||((mode==='shared'||(mode!=='off'&&names.length>0))&&body.confirmRecipients!==true)))throw invalid();
        const r=await db.rpc('platform_mobilerun_route_settings',{
          p_actor:actor,p_tenant:tenantId,p_action:save?'save':'read',p_mode:mode,p_epoch:epoch,p_revision:revision,p_names:names
        });
        if(r.error)throw databaseError(r.error);
        return json({ok:true,data:await withQuota(r.data)});
      }
      if (body.action === 'platform.root.merchant-name.save') return await renameMerchant(true,body.tenantId);
      if (sharedFrontdeskRootAction(body.action))
        return json({ok:true,data:await sharedFrontdeskRoot({db,actor,body})});
      // Root-reviewed merchant operators are independent from notification-only
      // bindings. Every decision is performed transactionally in PostgreSQL.
      if(body.action==='platform.root.merchant.remove'){
        if(!validId(body.tenantId)||!validId(body.requestId)||!validVersion(body.expectedVersion)
          ||typeof body.confirmationSlug!=='string'||body.confirmationSlug.length<3||body.confirmationSlug.length>40
          ||!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(body.confirmationSlug))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請依畫面輸入完整商家代碼，確認永久移除。');
        const job={p_actor:actor,p_tenant_id:body.tenantId,p_request_id:body.requestId};
        const started=await db.rpc('platform_root_merchant_removal_start',{
          ...job,p_expected_version:body.expectedVersion,p_confirmation_slug:body.confirmationSlug,
        });
        if(started.error)throw databaseError(started.error);
        const status=started.data?.status,files=started.data?.files;
        if(status==='removed')return json({ok:true,data:{status}});
        const prefix=body.tenantId.toLowerCase()+'/';
        const allowedBuckets=new Set(['booking-receipts','e2e-failure-artifacts']);
        const incomplete=()=>new PlatformError(503,'PLATFORM_MERCHANT_REMOVAL_INCOMPLETE','商家尚未完全移除，請重試同一個操作。');
        if(status!=='removing'||!Array.isArray(files)||files.length>100
          ||files.some(file=>!allowedBuckets.has(file?.bucket)||typeof file.path!=='string'
            ||!file.path.startsWith(prefix)||file.path.includes(String.fromCharCode(92))
            ||file.path.split('/').some(part=>!part||part==='.'||part==='..')))throw incomplete();
        const grouped=new Map();
        for(const {bucket,path} of files){
          if(!grouped.has(bucket))grouped.set(bucket,new Set());
          grouped.get(bucket).add(path);
        }
        for(const [bucket,paths] of grouped){
          const removed=await db.storage.from(bucket).remove([...paths]);
          if(removed.error)throw incomplete();
        }
        if(started.data.requestId!==undefined&&!validId(started.data.requestId))throw incomplete();
        const finished=await db.rpc('platform_root_merchant_removal_finish',{
          ...job,p_request_id:started.data.requestId??job.p_request_id,
        });
        if(finished.error)throw databaseError(finished.error);
        if(!['removed','removing'].includes(finished.data?.status))throw incomplete();
        return json({ok:true,data:{status:finished.data.status}});
      }
      if(body.action==='platform.root.merchant-operator.purge'){
        if(!validId(body.tenantId)||!validId(body.requestId)||!validVersion(body.expectedVersion)
          ||typeof body.targetLineUserId!=='string'||!/^U[0-9a-f]{32}$/.test(body.targetLineUserId))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家、管理員及名單版本。');
        const result=await db.rpc('platform_root_purge_merchant_operator',{
          p_actor:actor,p_tenant_id:body.tenantId,p_target:body.targetLineUserId,
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{status:result.data?.status}});
      }
      if(body.action==='platform.root.merchant-settings.list'||body.action==='platform.root.merchant-settings.save'){
        if(!validId(body.tenantId))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家。');
        const params={p_actor:actor,p_tenant_id:body.tenantId};
        if(body.action==='platform.root.merchant-settings.list'){
          if((body.live!==undefined&&typeof body.live!=='boolean')
            ||(body.includeOwner!==undefined&&(body.live!==true||typeof body.includeOwner!=='boolean')))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家權限同步範圍。');
          if(body.live===true){
            const snapshot=await db.rpc('platform_root_merchant_operator_live_snapshot',{
              ...params,p_include_owner:body.includeOwner===true,
            });
            if(snapshot.error)throw databaseError(snapshot.error);
            return json({ok:true,data:snapshot.data});
          }
          const result=await db.rpc('platform_root_merchant_settings_with_name',params);
          if(result.error)throw databaseError(result.error);
          return json({ok:true,data:{administrators:result.data||[]}});
        }
        if(!/^U[0-9a-f]{32}$/.test(body.targetLineUserId||'')
          ||![body.expectedVersion,body.accessVersion].every(value=>Number.isSafeInteger(value)&&value>=0&&value<=2147483647)
          ||typeof body.memberLineSettings!=='boolean'||typeof body.clientPageTitle!=='boolean'
          ||(body.merchantName!==undefined&&typeof body.merchantName!=='boolean'))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認管理員、設定權限及版本。');
        const editableName=body.merchantName!==undefined;
        const result=await db.rpc(editableName?'platform_root_set_merchant_settings_with_name':'platform_root_set_merchant_settings',{...params,p_target:body.targetLineUserId,
          p_expected_version:body.expectedVersion,p_access_version:body.accessVersion,p_member_line:body.memberLineSettings,
          p_client_title:body.clientPageTitle,...(editableName?{p_merchant_name:body.merchantName}:{})});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{grants:result.data}});
      }
      if(body.action==='platform.root.merchant-owner-permissions.get'||body.action==='platform.root.merchant-owner-permissions.save'){
        if(!validId(body.tenantId))throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家。');
        const params={p_actor:actor,p_tenant_id:body.tenantId};
        const read=body.action.endsWith('.get');
        if(!read){
          const {featureGrants,actionGrants,targetLineUserId,expectedVersion}=body;
          const validFeatures=featureGrants===null||(record(featureGrants)&&Object.keys(featureGrants).length>0
            &&Object.entries(featureGrants).every(([key,value])=>merchantGrantFeatures.has(key)&&value===true));
          if(!/^U[0-9a-f]{32}$/.test(targetLineUserId||'')||!Number.isSafeInteger(expectedVersion)
            ||expectedVersion<0||expectedVersion>=2147483647||!validFeatures
            ||(featureGrants===null?actionGrants!==null:!validOperatorActionGrants(actionGrants,featureGrants)))
            throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認原申請管理員、個人功能、操作細項與版本。');
          Object.assign(params,{p_target:targetLineUserId,p_expected_version:expectedVersion,
            p_features:featureGrants,p_actions:actionGrants});
        }
        const result=await db.rpc(read?'platform_root_merchant_owner_permissions':'platform_root_save_merchant_owner_permissions',params);
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{grants:result.data}});
      }
      if(body.action==='platform.root.merchant-operator.list'){
        const result=await db.rpc('platform_root_merchant_operators',{p_actor:actor});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{operators:result.data||[]}});
      }
      if(body.action==='platform.root.merchant-operator.review'){
        const features=body.features;
        const validFeatures=features&&typeof features==='object'&&!Array.isArray(features)
          &&Object.keys(features).length>0
          &&Object.entries(features).every(([name,value])=>merchantGrantFeatures.has(name)&&value===true);
        if(!uuid.test(body.tenantId||'')||!/^U[0-9a-f]{32}$/.test(body.targetLineUserId||'')
          ||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1
          ||!['active','suspended','removed'].includes(body.decision)
          ||(body.decision==='active'&&(!validFeatures||(body.actionGrants!==undefined&&!validOperatorActionGrants(body.actionGrants,features))))
          ||(body.decision!=='active'&&(body.features!==undefined||body.actionGrants!==undefined)))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認管理員、授權版本及核准功能。');
        const result=await db.rpc('platform_root_review_merchant_operator',{
          p_actor:actor,p_tenant_id:body.tenantId,p_target:body.targetLineUserId,
          p_expected_version:body.expectedVersion,p_decision:body.decision,
          p_features:body.decision==='active'
            ? {...features,...(body.actionGrants===undefined?{}:{_actionGrants:body.actionGrants})}
            : {},
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{review:result.data}});
      }
      if (body.action === 'platform.root.merchant-application.remove') return await removeRejectedApplication(true);
      if (body.action === 'platform.merchant.review') {
        const reason = body.reason === undefined ? '' : body.reason;
        const grants = body.decision === 'approved' ? normalizeGrantInput(body.features) : null;
        const validGrants = grants !== null;
        if (!validId(body.requestId) || !validId(body.applicationId) || !validVersion(body.expectedVersion)
          || !['approved','rejected'].includes(body.decision)
          || typeof reason !== 'string' || Array.from(reason.trim()).length > 500
          || (body.decision === 'approved' ? !validGrants : !reason.trim() || body.features != null))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認商家申請、資料版本、審核理由與功能開通狀態。');
        const result = await db.rpc('platform_review_merchant_application',{
          p_actor:actor,p_application_id:body.applicationId,p_expected_version:body.expectedVersion,
          p_decision:body.decision,p_reason:reason.trim(),p_features:grants ?? null,p_request_id:body.requestId,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{application:merchantResponse(result.data)}});
      }
      if (body.action === 'platform.qualification.list') {
        const result = await db.rpc('platform_list_admin_qualifications',{p_actor:actor});
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{qualifications:result.data || []}});
      }
      if (body.action === 'platform.qualification.remove') {
        const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
        if (!validId(body.requestId) || !validId(body.qualificationId) || !validVersion(body.expectedVersion)
          || !reason || Array.from(reason).length>500)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認管理員資格、資料版本與移除理由。');
        const result = await db.rpc('platform_remove_admin_qualification',{
          p_actor:actor,p_qualification_id:body.qualificationId,p_expected_version:body.expectedVersion,
          p_reason:reason,p_request_id:body.requestId,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{qualification:result.data}});
      }
      if (body.action === 'platform.qualification.review') {
        const reason = body.reason === undefined ? '' : body.reason;
        if (typeof body.requestId !== 'string' || !uuid.test(body.requestId)
          || typeof body.qualificationId !== 'string' || !uuid.test(body.qualificationId)
          || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1 || body.expectedVersion > 2147483647
          || !['approved','rejected','suspended'].includes(body.decision)
          || typeof reason !== 'string' || Array.from(reason.trim()).length > 500
          || (['rejected','suspended'].includes(body.decision) && !reason.trim()))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請確認申請、資料版本、審核結果與理由。');
        const result = await db.rpc('platform_review_admin_qualification',{
          p_actor:actor,p_qualification_id:body.qualificationId,p_expected_version:body.expectedVersion,
          p_decision:body.decision,p_reason:reason.trim(),p_request_id:body.requestId,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{qualification:result.data}});
      }
      if (body.action === 'platform.bootstrap') {
        const [tenants,applications,sharedFrontdeskAccess] = await Promise.all([
          db.rpc('platform_list_tenants',{p_actor:actor}),
          db.rpc('platform_list_applications',{p_actor:actor}),
          // Match the strict predicate used by both shared-frontdesk SQL RPCs.
          // The broader platform approval check above does not grant this tool.
          Promise.resolve(db.rpc('platform_is_root_super_admin',{p_actor:actor})).catch(() => null),
        ]);
        if (tenants.error) throw databaseError(tenants.error);
        if (applications.error) throw databaseError(applications.error);
        return json({ok:true,data:{profile:{displayName:identity.displayName},
          canManageSharedFrontdesk:!sharedFrontdeskAccess?.error && typeof sharedFrontdeskAccess?.data==='boolean'
            ? sharedFrontdeskAccess.data : null,
          canManageMobilerunRelay:publicSupabaseUrl==='https://bmwhojszsnxliekkhrka.supabase.co' &&
            !sharedFrontdeskAccess?.error && sharedFrontdeskAccess?.data===true,
          features:FEATURES,tenants:(tenants.data || []).map(publicTenant),
          applications:(applications.data || []).map(application => ({...merchantResponse(application),
            applicantLineUserId:application.applicantLineUserId,tenantId:application.tenantId}))}});
      }
      if(body.action==='platform.root.admin-login.save'){
        if(!uuid.test(body.requestId||'')||!Number.isSafeInteger(body.expectedVersion)
          ||body.expectedVersion<1||body.expectedVersion>2147483647
          ||typeof body.adminLiffId!=='string'
          ||!/^\d{10}-[A-Za-z0-9_-]+$/.test(body.adminLiffId))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','共用管理端 LIFF 或版本不正確。');
        const platformChannel=await trustedPlatformChannelId();
        if(platformChannel&&body.adminLiffId.startsWith(platformChannel+'-'))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','共用管理端不可使用總管理端 Login Channel。');
        const hash=await payloadHash({expectedVersion:body.expectedVersion,adminLiffId:body.adminLiffId});
        const result=await db.rpc('platform_root_default_admin_login_save',{
          p_actor:actor,p_expected_version:body.expectedVersion,p_request_id:body.requestId,
          p_payload_hash:hash,p_admin_liff_id:body.adminLiffId});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if(['platform.root.default-frontdesk.get','platform.root.default-frontdesk.save'].includes(body.action)){
        if(body.business!==undefined)throw new PlatformError(400,'PLATFORM_INVALID_INPUT','預設櫃檯通知為總管理端設定。');
        const data=await rootFrontdeskDefault({body,actor,db,encryptionKey,fetchImpl,databaseError});
        return json({ok:true,data});
      }
      if(body.action==='platform.root.admin-line.assignments'){
        const [result,tenants,recipientLogins]=await Promise.all([
          db.rpc('platform_root_admin_line_assignments',{p_actor:actor}),
          db.rpc('platform_list_tenants',{p_actor:actor}),
          db.rpc('platform_root_notification_recipient_logins',{p_actor:actor})
        ]);
        if(result.error)throw databaseError(result.error);
        if(tenants.error)throw databaseError(tenants.error);
        if(recipientLogins.error)throw databaseError(recipientLogins.error);
        const endpoints=(tenants.data||[]).map(tenant=>({
          tenantId:tenant.id,url:canonicalMerchantAdminEndpoint(publicSupabaseUrl,tenant.slug)
        }));
        return json({ok:true,data:{assignments:result.data||[],endpoints,recipientLogins:recipientLogins.data||[]}});
      }
      if(body.action==='platform.root.admin-line.confirm'){
        if(!uuid.test(body.tenantId||'')||!uuid.test(body.requestId||'')
          ||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1
          ||!/^[0-9]{5,30}-[A-Za-z0-9_-]+$/.test(body.adminLiffId||''))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','管理端 LIFF ID 或操作版本不正確。');
        const hash=await payloadHash({expectedVersion:body.expectedVersion,adminLiffId:body.adminLiffId});
        const result=await db.rpc('platform_root_confirm_admin_liff',{
          p_actor:actor,p_tenant_id:body.tenantId,p_expected_version:body.expectedVersion,
          p_request_id:body.requestId,p_payload_hash:hash,p_liff_id:body.adminLiffId});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      if(body.action==='platform.root.notification-recipient.save'){
        if(!uuid.test(body.tenantId||'')||!uuid.test(body.requestId||'')
          ||!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<1
          ||!/^[0-9]{5,30}$/.test(body.loginChannelId||'')
          ||!/^[0-9]{5,30}-[A-Za-z0-9_-]+$/.test(body.loginLiffId||'')
          ||!body.loginLiffId.startsWith(body.loginChannelId+'-'))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','通知收件者驗證 Login Channel 與 LIFF 不相符。');
        const hash=await payloadHash({expectedVersion:body.expectedVersion,
          loginChannelId:body.loginChannelId,loginLiffId:body.loginLiffId});
        const result=await db.rpc('platform_root_notification_recipient_login_save',{
          p_actor:actor,p_tenant_id:body.tenantId,p_expected_version:body.expectedVersion,
          p_request_id:body.requestId,p_payload_hash:hash,
          p_login_channel_id:body.loginChannelId,p_login_liff_id:body.loginLiffId});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if (body.action === 'platform.root.admin-line.save') {
        if(!uuid.test(body.tenantId||'') || !uuid.test(body.requestId||'')
          || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion<1
          || !/^\d{5,30}$/.test(body.adminChannelId||'')
          || !['custom','disabled'].includes(body.notificationMode)
          || (body.notificationMode==='custom'&&!/^\d{5,30}$/.test(body.notificationChannelId||''))
          || (body.notificationMode==='disabled'&&Boolean(body.notificationChannelId))
          || (body.channelAccessToken!==undefined &&
            (typeof body.channelAccessToken!=='string' ||
             (body.channelAccessToken!=='' && (body.channelAccessToken.length<20||body.channelAccessToken.length>4000||/\s/.test(body.channelAccessToken))))))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','管理端 LINE 與通知資料格式不正確。');
        const currentResult=await db.rpc('platform_list_tenants',{p_actor:actor});
        if(currentResult.error)throw databaseError(currentResult.error);
        const current=(currentResult.data||[]).find(t=>t.id===body.tenantId);
        if(!current)throw new PlatformError(404,'PLATFORM_TENANT_NOT_FOUND','找不到商家。');
        let envelope=null;
        if(body.notificationMode==='custom'&&body.channelAccessToken){
          await verifyNotificationToken(body.channelAccessToken,body.notificationChannelId,fetchImpl);
          envelope=await sealCredentials(current.id+':booking:notify:admin',
            {channelAccessToken:body.channelAccessToken},await encryptionKey());
        }else if(body.notificationMode==='custom'){
          const stored=await db.rpc('platform_notification_credentials',{p_tenant_id:current.id,p_feature:'booking'});
          if(stored.error)throw databaseError(stored.error);
          const prev=current.module_line?.booking?.notifications?.admin;
          if(prev?.mode!=='custom'||prev?.channelId!==body.notificationChannelId||!stored.data?.admin?.envelope)
            throw new PlatformError(400,'INVALID_NOTIFICATION_CREDENTIALS','更換通知 Channel 時，必須輸入完整 Token。');
          const verified=await openCredentials(current.id+':booking:notify:admin',stored.data.admin.envelope,await encryptionKey());
          await verifyNotificationToken(verified.channelAccessToken,body.notificationChannelId,fetchImpl);
        }
        const hash=await payloadHash({expectedVersion:body.expectedVersion,
          adminChannelId:body.adminChannelId,notificationMode:body.notificationMode,
          notificationChannelId:body.notificationMode==='custom'?body.notificationChannelId:null,
          channelAccessToken:body.channelAccessToken||''});
        const result=await db.rpc('platform_root_configure_admin_line',{
          p_actor:actor,p_tenant_id:body.tenantId,p_expected_version:body.expectedVersion,
          p_request_id:body.requestId,p_payload_hash:hash,p_login_channel_id:body.adminChannelId,
          p_notification_mode:body.notificationMode,
          p_notification_channel_id:body.notificationMode==='custom'?body.notificationChannelId:null,
          p_envelope:envelope});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      // This API never approves Platform operators: the Supabase owner edits
      // platform_private.super_admins.enabled in the Table Editor.
      if (body.action === 'platform.operator.review') {
        throw new PlatformError(403,'PLATFORM_SUPABASE_ONLY_APPROVAL',
          '此權限只能由負責系統維護的授權管理者調整，無法在此頁操作。');
      }
      if (body.action === 'platform.application.approve') {
        if (!uuid.test(body.requestId || '') || !uuid.test(body.applicationId || ''))
          throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼格式不正確。');
        const features=normalizeGrantInput(body.features);
        if (!features) throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請勾選此管理員可使用的功能。');
        const result = await db.rpc('platform_approve_application',{
          p_actor:actor,p_application_id:body.applicationId,p_features:features,p_request_id:body.requestId,
        });
        if (result.error) throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      if (['platform.root.portal-idle.get','platform.root.portal-idle.save'].includes(body.action)) {
        const save=body.action==='platform.root.portal-idle.save';
        if(!uuid.test(body.tenantId||'')||(save&&(!Number.isSafeInteger(body.expectedVersion)||body.expectedVersion<0||body.expectedVersion>2147483646||!uuid.test(body.requestId||''))))
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','商家、設定版本或操作識別碼不正確。');
        const policy=save?normalizePortalIdlePolicy(body.policy):null;
        const result=await db.rpc('platform_root_portal_idle_policy',{p_actor:actor,p_tenant_id:body.tenantId,
          p_expected_version:save?body.expectedVersion:null,p_policy:policy,p_request_id:save?body.requestId:null});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:result.data});
      }
      if (body.action === 'platform.tenant.features.save') {
        if (!uuid.test(body.requestId || '') || !uuid.test(body.tenantId || '')
          || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','商家 ID、版本或操作識別碼不正確。');
        const features=normalizeGrantInput(body.features);
        if (!features) throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請逐項勾選有效功能。');
        const hasLimits=body.entitlements!==undefined;
        const entitlements=hasLimits?normalizeEntitlements(body.entitlements):null;
        const hash=await payloadHash({tenantId:body.tenantId,expectedVersion:body.expectedVersion,features,...(hasLimits?{entitlements}:{})});
        const result=await db.rpc(hasLimits?'platform_update_tenant_feature_entitlements':'platform_update_tenant_features',{
          p_actor:actor,p_tenant_id:body.tenantId,p_expected_version:body.expectedVersion,
          p_features:features,...(hasLimits?{p_entitlements:entitlements}:{}),
          p_request_id:body.requestId,p_payload_hash:hash,
        });
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      // Deprecated root writes cannot bypass the applicant/approval workflow.
      if (body.action === 'platform.tenant.save')
        throw new PlatformError(410,'PLATFORM_LEGACY_WRITE_DISABLED','請由一般管理員申請；總管理員只能核准與勾選功能。');
      if (['platform.tenant.resume','platform.tenant.expiry.save'].includes(body.action)) {
        if (!uuid.test(body.requestId || '') || !uuid.test(body.tenantId || '')
          || !Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 1)
          throw new PlatformError(400,'PLATFORM_INVALID_INPUT','商家 ID、版本或操作識別碼不正確。');
        let change={status:'active'};
        if(body.action==='platform.tenant.expiry.save') {
          try { change={expiresAt:normalizeExpiry(body.expiresAt)}; }
          catch { throw new PlatformError(400,'PLATFORM_INVALID_INPUT','請提供有效期限（含時區），或選擇無到期日。'); }
        }
        const result=await db.rpc('platform_update_tenant_access',{p_actor:actor,p_tenant_id:body.tenantId,
          p_expected_version:body.expectedVersion,p_request_id:body.requestId,p_change:change});
        if(result.error)throw databaseError(result.error);
        return json({ok:true,data:{tenant:publicTenant(result.data)}});
      }
      if (body.action !== 'platform.tenant.suspend')
        throw new PlatformError(404,'ACTION_NOT_FOUND','不支援的總管理員操作。');
      if (!uuid.test(body.requestId || '') || !uuid.test(body.tenantId || ''))
        throw new PlatformError(400,'INVALID_REQUEST_ID','操作識別碼格式不正確。');
      if (!Number.isSafeInteger(body.expectedVersion) || body.expectedVersion < 0)
        throw new PlatformError(400,'INVALID_VERSION','資料版本格式不正確。');
      const rpc = await db.rpc('platform_suspend_tenant',{p_actor:actor,p_tenant_id:body.tenantId,
        p_expected_version:body.expectedVersion,p_request_id:body.requestId});
      if (rpc.error) throw databaseError(rpc.error);
      return json({ok:true,data:{tenant:publicTenant(rpc.data)}});
    } catch (error) {
      let safe = error instanceof PlatformError || error instanceof RequestIngressError ? error : new PlatformError(503,'PLATFORM_UNAVAILABLE','總管理員服務暫時無法使用。');
      if(webhookActor && safe.status===404)safe=new PlatformError(403,'BUSINESS_FORBIDDEN','無法存取此商家的連線診斷。');
      if(webhookActor && [401,403].includes(safe.status)){
        const audit=await db.rpc('platform_line_webhook_denied',{p_actor:webhookActor});
        if(audit.error)return json({ok:false,error:{code:'PLATFORM_DATABASE_UNAVAILABLE',message:'目前無法記錄存取檢查，請稍後再試。'}},503);
      }
      // Never return raw database, LINE provider or encryption errors.
      return json({ok:false,error:{code:safe.code,message:safe.message}},safe.status);
    }
  };
}
