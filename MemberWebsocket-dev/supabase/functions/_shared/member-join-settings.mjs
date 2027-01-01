import { PlatformError } from './platform-policy.mjs';

const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const version = n => Number.isInteger(n) && n >= 0 && n <= 2147483647;
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const invalid = () => new PlatformError(400, 'INVALID_JOIN_TECHNICIANS', '請確認入會設定與最新技師名單。');

// The workbench and the ordinary admin both submit just the versioned setting.
// A disabled setting never carries a list: the stored opt-ins must survive.
export function memberJoinSettingsInput(body, features) {
  if (features?.membership !== true || features?.booking !== true) {
    throw new PlatformError(403, 'PLATFORM_FEATURE_DISABLED', '商家尚未開放會員與預約功能。');
  }
  if (body.action === 'admin.member-join-technicians.get') return {};
  const { requestId, expectedVersion, setting } = body;
  if (body.action !== 'admin.member-join-technicians.save' || !uuid(requestId) || !version(expectedVersion)
      || expectedVersion === 2147483647 || !object(setting) || typeof setting.enabled !== 'boolean'
      || Object.keys(setting).length !== (setting.enabled ? 2 : 1)) throw invalid();
  if (setting.enabled) {
    const ids = setting.visibleTechnicianIds;
    if (!Array.isArray(ids) || ids.length > 500 || !ids.every(uuid) ||
        new Set(ids.map(id => id.toLowerCase())).size !== ids.length) throw invalid();
  }
  return { requestId, expectedVersion, setting };
}

export function memberJoinSettingsResult({data, error}, input) {
  if (error) {
    switch (error.message) {
      case 'INVALID_JOIN_TECHNICIANS': throw invalid();
      case 'PLATFORM_CONFLICT':
      case 'PLATFORM_REQUEST_CONFLICT':
        throw new PlatformError(409, error.message, '入會設定已更新，請重新載入後確認。');
      case 'BUSINESS_FORBIDDEN':
      case 'PLATFORM_FEATURE_DISABLED':
      case 'ADMIN_REQUIRED':
      case 'OPERATOR_ACTION_FORBIDDEN':
        throw new PlatformError(403, error.message, '目前沒有權限管理此商家的入會設定。');
      default: return null;
    }
  }
  const unavailable = () => input.setting
    ? new PlatformError(503, 'API_RESPONSE_UNCERTAIN', '無法確認儲存結果，請重新載入設定。')
    : new PlatformError(503, 'PLATFORM_DATABASE_UNAVAILABLE', '目前無法讀取入會設定。');
  if (!version(data?.version) || typeof data.enabled !== 'boolean' || typeof data.alreadyApplied !== 'boolean'
      || !Array.isArray(data.technicians)) throw unavailable();
  const seen = new Set();
  const technicians = data.technicians.map(row => {
    if (!uuid(row?.technicianId) || seen.has(row.technicianId) || typeof row.name !== 'string' || !row.name.trim()
        || typeof row.visible !== 'boolean' || typeof row.exclusive !== 'boolean') throw unavailable();
    seen.add(row.technicianId);
    const {technicianId, name, visible, exclusive} = row;
    return {technicianId, name, visible, exclusive};
  });
  const {version: revision, enabled, alreadyApplied} = data;
  if (input.setting) {
    if (revision <= input.expectedVersion || (revision > input.expectedVersion + 1 && !alreadyApplied)) throw unavailable();
    if (revision === input.expectedVersion + 1 && !alreadyApplied) {
      const visible = new Set(technicians.filter(row => row.visible).map(row => row.technicianId));
      const requested = input.setting.visibleTechnicianIds;
      if (enabled !== input.setting.enabled || (enabled &&
          (visible.size !== requested.length || !requested.every(id => visible.has(id.toLowerCase()))))) throw unavailable();
    }
  } else if (alreadyApplied) throw unavailable();
  return {enabled, version:revision, alreadyApplied, technicians};
}
