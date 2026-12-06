// Server-trusted merchant entitlement contract. Limits apply to merchant
// definitions, never to a member's historical grants or redemptions.
import { PlatformError } from './platform-policy.mjs';
export const TIER_KEYS = Object.freeze(['general','silver','gold','platinum']);
// Fixed tickets use the schedule type, independent of the regular coupon kind.
export const OPTIONAL_EVENT_TICKET_TYPES=Object.freeze(['lottery','referral','membership_join','fixed','birthday']);
export const LIMIT_FIELDS = Object.freeze(['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit']);
export const DEFAULT_ENTITLEMENTS = Object.freeze({
  membershipTiers:Object.freeze([...TIER_KEYS]),
  membershipTierEnabled:true,
  pointCardLimit:null,
  pointLotteryEnabled:true,
  eventTicketLimit:null,
  monthlyActivityLimit:null,
  technicianLimit:null,
});
export function normalizeEntitlements(value) {
  if(!value || typeof value!=='object' || Array.isArray(value))
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','請提供完整的功能額度設定。');
  const expected=Object.keys(DEFAULT_ENTITLEMENTS);
  if(expected.some(key=>!Object.hasOwn(value,key)) ||
    Object.keys(value).some(key=>!expected.includes(key) && key!=='disabledEventTicketTypes'))
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','功能額度欄位不完整或包含不允許的設定。');
  const hasTicketTypes=Object.hasOwn(value,'disabledEventTicketTypes');
  const disabled=value.disabledEventTicketTypes;
  if(hasTicketTypes && (!Array.isArray(disabled) || new Set(disabled).size!==disabled.length ||
     disabled.some(type=>!OPTIONAL_EVENT_TICKET_TYPES.includes(type))))
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','活動票券類型設定不正確。');
  const tiers=value.membershipTiers;
  if(!Array.isArray(tiers) || tiers.length!==TIER_KEYS.length ||
    TIER_KEYS.some(key=>!tiers.includes(key)) || new Set(tiers).size!==TIER_KEYS.length)
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','會員階級不再逐級授權，必須保留全部階級並使用功能開關。');
  if(typeof value.membershipTierEnabled!=='boolean')
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','會員階級功能開關格式不正確。');
  if(typeof value.pointLotteryEnabled!=='boolean')
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','抽獎券開關格式不正確。');
  for(const key of LIMIT_FIELDS) {
    const limit=value[key];
    if(limit!==null && (!Number.isSafeInteger(limit)||limit<0||limit>99999))
      throw new PlatformError(400,'INVALID_ENTITLEMENTS','張數與人數須為 0 至 99999 的整數，留空代表不限額。');
  }
  return {
    membershipTiers:TIER_KEYS.filter(tier=>tiers.includes(tier)),
    membershipTierEnabled:value.membershipTierEnabled,
    pointCardLimit:value.pointCardLimit,
    pointLotteryEnabled:value.pointLotteryEnabled,
    eventTicketLimit:value.eventTicketLimit,
    monthlyActivityLimit:value.monthlyActivityLimit,
    technicianLimit:value.technicianLimit,
    ...(hasTicketTypes?{disabledEventTicketTypes:OPTIONAL_EVENT_TICKET_TYPES.filter(type=>disabled.includes(type))}:{}),
  };
}
export function tenantEntitlements(row) {
  // A pre-migration tenant has no entitlement field and retains legacy usage.
  // An explicitly malformed record never silently grants unlimited access.
  return normalizeEntitlements(row?.entitlements===undefined ? DEFAULT_ENTITLEMENTS : row.entitlements);
}
