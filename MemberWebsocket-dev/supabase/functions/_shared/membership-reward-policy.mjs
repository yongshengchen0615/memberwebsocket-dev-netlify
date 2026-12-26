import { validBookingCopyDate } from './admin-booking-day-page.mjs';
import { isExpiredCard, taipeiSettingsDate } from './admin-point-settings.mjs';
import { PlatformError } from './platform-policy.mjs';
import { tenantExpired } from './tenant-access.mjs';

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const positive = value => Number.isSafeInteger(value) && value > 0;
const invalid = () => new PlatformError(400, 'INVALID_MEMBERSHIP_REWARD', '請選擇集點卡點數或固定服務分鐘。');
const forbidden = () => new PlatformError(403, 'BUSINESS_FORBIDDEN', '目前無法設定此商家的會員獎勵。');

function usableCard({ pointCard, tenant, today = taipeiSettingsDate() }, cardId) {
  const row = pointCard?.row;
  return pointCard?.tenantId === tenant.id && row?.card_id === cardId && row.status === 'active' &&
    (row.expiry_mode === 'unlimited' || (row.expiry_mode === 'date' && validBookingCopyDate(today) &&
      validBookingCopyDate(row.expires_on) && !isExpiredCard(row, today)));
}

// Only input is client data. The caller supplies a verified reward-management
// grant and a card read from the target merchant schema, tagged with its tenant.
// Apply this patch to one membership reward setting only. The source names also
// occur on coupons, but this function never edits tickets, events or past grants.
export function membershipRewardUpdate(input, scope) {
  const tenant = scope?.tenant;
  if (typeof tenant?.id !== 'string' || !tenant.id.trim() || scope.authorizedTenantId !== tenant.id ||
      tenant.status !== 'active' || tenantExpired(tenant) || tenant.features?.membership !== true) throw forbidden();
  if (!record(input) || !['membership_join', 'referral'].includes(input.source) ||
      typeof input.enabled !== 'boolean' ||
      Object.keys(input).some(key => !['source', 'enabled', 'points', 'serviceMinutes'].includes(key))) throw invalid();

  const { source, enabled } = input;
  const hasPoints = Object.hasOwn(input, 'points');
  const hasMinutes = Object.hasOwn(input, 'serviceMinutes');
  // Pausing without a replacement keeps even an expired card's previous
  // definition. An enable must submit the award for current validation.
  if (!enabled && !hasPoints && !hasMinutes) return { source, enabled };
  if (hasPoints === hasMinutes) throw invalid();
  if (hasMinutes) {
    if (!positive(input.serviceMinutes)) throw invalid();
    return { source, enabled, reward: { serviceMinutes: input.serviceMinutes } };
  }

  if (tenant.features.points !== true) throw forbidden();
  if (!Array.isArray(input.points) || input.points.length !== 1 || !record(input.points[0])) throw invalid();
  const { cardId, amount } = input.points[0];
  if (Object.keys(input.points[0]).length !== 2 || typeof cardId !== 'string' ||
      !/^[A-Za-z0-9_-]{1,120}$/.test(cardId) || !positive(amount)) throw invalid();
  if (!usableCard(scope, cardId)) {
    throw new PlatformError(409, 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE', '請重新選擇商家目前有效的集點卡。');
  }
  return { source, enabled, reward: { points: [{ cardId, amount }] } };
}

// Only server-owned rows from the locked merchant transition belong here.
// The ledger must claim (tenantId, eventKey) atomically with the grant and
// outbox. A mutable relationship id, request id, reward amount or campaign
// revision cannot distinguish a new pair from a retry or reversed re-add.
const activeMember = row => record(row) && row.status === 'active' && row.membership_status === 'active' &&
  typeof row.is_test_account === 'boolean' && typeof row.id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(row.id);

export function membershipRewardOccurrence(event) {
  if (!record(event)) return null;
  const { tenant, verifiedTenantId, source, member, requester, friendship } = event;
  if (typeof tenant?.id !== 'string' || !tenant.id.trim() || verifiedTenantId !== tenant.id ||
      tenant.status !== 'active' || tenantExpired(tenant) || tenant.features?.membership !== true ||
      !activeMember(member)) return null;
  if (source === 'membership_join') {
    if (event.previouslyActive !== false || ![null, 'pending'].includes(event.previousStatus)) return null;
    return { tenantId:tenant.id, eventKey:'membership_join:' + member.id, recipientId:member.id };
  }
  if (source !== 'referral' || event.previouslyAccepted !== false || event.previousStatus !== 'pending' ||
      !activeMember(requester) || requester.id === member.id || requester.is_test_account !== member.is_test_account ||
      friendship?.status !== 'accepted' || friendship.requested_by !== requester.id) return null;
  const [a, b] = [member.id, requester.id].sort();
  if (friendship.member_a !== a || friendship.member_b !== b) return null;
  return { tenantId:tenant.id, eventKey:'referral:' + a + ':' + b, recipientId:requester.id };
}
