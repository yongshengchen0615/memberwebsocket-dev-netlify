// Server-trusted merchant entitlement contract. Limits apply to merchant
// definitions, never to a member's historical grants or redemptions.
import { PlatformError } from './platform-policy.mjs';
export const TIER_KEYS = Object.freeze(['general','silver','gold','platinum']);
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
  if(Object.keys(value).length!==expected.length || Object.keys(value).some(key=>!expected.includes(key)))
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','功能額度欄位不完整或包含不允許的設定。');
  const tiers=value.membershipTiers;
  if(!Array.isArray(tiers) || !tiers.length || !tiers.includes('general') ||
    tiers.some(key=>typeof key!=='string'||!TIER_KEYS.includes(key)) || new Set(tiers).size!==tiers.length)
    throw new PlatformError(400,'INVALID_ENTITLEMENTS','會員階級設定必須包含銅級，且不得重複。');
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
  };
}
export function tenantEntitlements(row) {
  // A pre-migration tenant has no entitlement field and retains legacy usage.
  // An explicitly malformed record never silently grants unlimited access.
  return normalizeEntitlements(row?.entitlements===undefined ? DEFAULT_ENTITLEMENTS : row.entitlements);
}
