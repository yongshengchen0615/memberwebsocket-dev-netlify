import { PlatformError } from './platform-policy.mjs';

// Release only with the first-success ledger and verified notification path.
// Never take the capability, shop or actor from request data.
export const membershipRewardsEnabled = false;
const sources = ['membership_join','referral'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const keysOnly = (obj,fields) => record(obj) && Object.keys(obj).every(key=>fields.includes(key));
const version = n => Number.isSafeInteger(n) && n >= 0 && n <= 2147483647;
const positive = (n,max) => Number.isSafeInteger(n) && n >= 1 && n <= max;
const invalid = () => new PlatformError(400,'INVALID_MEMBERSHIP_REWARD','請確認入會或好友獎勵的版本、集點卡、點數或服務分鐘。');
const disabled = () => new PlatformError(403,'PLATFORM_FEATURE_DISABLED','商家尚未開放此獎勵設定。');

// Preserve the per-source contract from the #449 prototype. Recheck card
// status/expiry inside the same SQL transaction as the write, not in a
// separate Edge read. Pausing need not resubmit an expired card.
function validReward(setting){
  const hasPoints = Object.hasOwn(setting,'points');
  const hasMinutes = Object.hasOwn(setting,'serviceMinutes');
  if(typeof setting.enabled!=='boolean'||!sources.includes(setting.source))return false;
  if(!hasPoints&&!hasMinutes)return !setting.enabled;
  if(hasMinutes)return !hasPoints&&positive(setting.serviceMinutes,1440);
  if(!Array.isArray(setting.points)||setting.points.length!==1)return false;
  const item=setting.points[0];
  return keysOnly(item,['cardId','amount']) && typeof item.cardId==='string' &&
    /^[A-Za-z0-9_-]{1,120}$/.test(item.cardId) && positive(item.amount,100);
}

export function normalizeMembershipReward(body,features){
  if(features?.membership!==true)throw disabled();
  if(body.action==='admin.membership-rewards.get')return {};
  const {setting,expectedVersion,requestId}=body;
  if(body.action!=='admin.membership-rewards.save'||!version(expectedVersion)||expectedVersion===2147483647||
     typeof requestId!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(requestId)||
     !keysOnly(setting,['source','enabled','points','serviceMinutes'])||!validReward(setting))throw invalid();
  if(setting.points&&features.points!==true)throw disabled();
  return {setting,expectedVersion,requestId};
}

export function membershipRewardInput(body,features){
  if(!membershipRewardsEnabled)throw disabled();
  return normalizeMembershipReward(body,features);
}

// A replay refreshes both current rows and can observe a later save. Only
// the exact revision of this request should echo its award and toggle.
function matchesReceipt(data,input){
  if(!input.setting)return !data.alreadyApplied;
  const {setting,expectedVersion}=input;
  const row=data.settings.find(item=>item.source===setting.source);
  if(!row||row.version<=expectedVersion)return false;
  if(row.version>expectedVersion+1)return data.alreadyApplied;
  if(row.enabled!==setting.enabled)return false;
  if(setting.points)return row.points?.[0].cardId===setting.points[0].cardId &&
    row.points[0].amount===setting.points[0].amount;
  return setting.serviceMinutes===undefined || row.serviceMinutes===setting.serviceMinutes;
}

export function membershipRewardResult({data,error},input){
  if(error){
    switch(error.message){
      case 'INVALID_MEMBERSHIP_REWARD': throw invalid();
      case 'PLATFORM_FEATURE_DISABLED': throw disabled();
      case 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE':
        throw new PlatformError(409,error.message,'這張集點卡已停用或到期，請改選有效的集點卡。');
      case 'PLATFORM_REQUEST_CONFLICT':
      case 'PLATFORM_CONFLICT':
        throw new PlatformError(409,error.message,'獎勵設定已變更，請重新讀取後確認。');
      case 'BUSINESS_FORBIDDEN':
      case 'ADMIN_REQUIRED':
      case 'OPERATOR_ACTION_FORBIDDEN':
        throw new PlatformError(403,error.message,'目前沒有權限管理此商家的會員獎勵。');
      default: return null; // Let each endpoint handle existing session errors.
    }
  }
  if(!Array.isArray(data?.settings)||data.settings.length!==2||typeof data.alreadyApplied!=='boolean'||
     !sources.every((source,i)=>{
       const row=data.settings[i];
       return keysOnly(row,['source','enabled','version','serviceMinutes','points'])&&row.source===source&&version(row.version)&&validReward(row)&&
         (row.version!==0||(!row.enabled&&!row.points&&!row.serviceMinutes));
     })||!matchesReceipt(data,input)){
    throw input.setting?new PlatformError(503,'API_RESPONSE_UNCERTAIN','無法確認是否已儲存，請先重新讀取設定。'):
      new PlatformError(503,'PLATFORM_DATABASE_UNAVAILABLE','目前無法讀取會員獎勵設定。');
  }
  return {settings:data.settings,alreadyApplied:data.alreadyApplied};
}
