import { PlatformError } from './platform-policy.mjs';

// Null preserves the pre-existing behavior. Root is deliberately not a
// configurable role; only server-verified root authority may use that exemption.
export const PORTAL_IDLE_DEFAULTS=Object.freeze({member:15,technician:null,admin:null,frontdesk:30,sharedFrontdesk:30});
export const PORTAL_IDLE_ROLES=Object.freeze(Object.keys(PORTAL_IDLE_DEFAULTS));
export const EMPTY_PORTAL_IDLE_POLICY=Object.freeze(Object.fromEntries(PORTAL_IDLE_ROLES.map(role=>[role,null])));
const validMinutes=value=>value===null||(Number.isSafeInteger(value)&&value>0&&value<=2147483647);

export function normalizePortalIdlePolicy(input){
 if(!input||typeof input!=='object'||Array.isArray(input)||
    Object.keys(input).length!==PORTAL_IDLE_ROLES.length||
    PORTAL_IDLE_ROLES.some(role=>!Object.hasOwn(input,role)))
  throw new PlatformError(400,'INVALID_PORTAL_IDLE_POLICY','請提供五個端口的閒置設定；總管理員不設限。');
 const result={};
 for(const role of PORTAL_IDLE_ROLES){
  if(!validMinutes(input[role]))throw new PlatformError(400,'INVALID_PORTAL_IDLE_POLICY','閒置分鐘須為正整數，留空保留原有行為。');
  result[role]=input[role];
 }
 return result;
}
export function resolvePortalIdleMinutes(policy,role){
 if(role==='root')return null;
 if(!Object.hasOwn(PORTAL_IDLE_DEFAULTS,role))throw new PlatformError(400,'INVALID_PORTAL_IDLE_ROLE','無法確認登入角色。');
 const value=policy?.[role]??null;
 if(!validMinutes(value))throw new PlatformError(500,'INVALID_PORTAL_IDLE_POLICY','閒置分鐘設定不正確。');
 return value??PORTAL_IDLE_DEFAULTS[role];
}
