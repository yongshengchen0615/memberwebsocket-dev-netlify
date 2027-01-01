// Read-only monthly catalogue for the member-tier progress card.
// Never use this result as ticket ownership or redemption authorization.
export const MONTHLY_TIERS = Object.freeze([
  Object.freeze({ key: 'general', label: '銅級會員' }),
  Object.freeze({ key: 'silver', label: '銀級會員' }),
  Object.freeze({ key: 'gold', label: '金級會員' }),
  Object.freeze({ key: 'platinum', label: '白金會員' }),
]);
const VALID_KEYS = new Set(MONTHLY_TIERS.map((tier) => tier.key));
// The exact 10 member-card palettes; style_key is selected per merchant and tier.
export const MEMBERSHIP_CARD_STYLE_KEYS = Object.freeze([
  'forest', 'midnight', 'ocean', 'sunset', 'lavender', 'rose', 'gold', 'platinum', 'mint', 'cherry',
]);
const VALID_CARD_STYLES = new Set(MEMBERSHIP_CARD_STYLE_KEYS);

export function currentTaipeiMonth(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  return `${year}-${month}`;
}

export function monthlyTierBounds(month) {
  if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(String(month))) throw Error('INVALID_MONTH');
  const [year, number] = month.split('-').map(Number);
  return {
    start: `${month}-01`,
    end: new Date(Date.UTC(year, number, 0)).toISOString().slice(0, 10),
  };
}

function overlapsMonth(item, start, end, kind) {
  const from = String(item.starts_on || '');
  // Calendar activities without an end date are single-day events. Tickets
  // without an end date instead retain their open-ended validity.
  const to = String(item.ends_on || (kind === 'activity' ? item.starts_on : '') || '');
  return (!from || from <= end) && (!to || to >= start);
}

function tierKeys(row, allWhenEmpty) {
  const keys = Array.isArray(row.allowed_tier_keys)
    ? row.allowed_tier_keys.map(String).filter((key) => VALID_KEYS.has(key))
    : [];
  if (!keys.length) return allWhenEmpty ? MONTHLY_TIERS.map((tier) => tier.key) : [];
  // Keep parity with tierEligible() (PR #488): higher tiers inherit benefits
  // configured for lower tiers. Apply each offer once even when several
  // allowed minimum tiers are configured.
  const firstEligibleIndex = Math.min(...keys.map((key) => MONTHLY_TIERS.findIndex((tier) => tier.key === key)));
  return MONTHLY_TIERS.slice(firstEligibleIndex).map((tier) => tier.key);
}

function privilegeNumber(value, maximum) {
  const number = Number(value ?? 0);
  return Number.isInteger(number) && number >= 0 && number <= maximum ? number : 0;
}

function isCalendarTicketMirror(row) {
  if (row.source_event_ticket_id) return true;
  try {
    const url = new URL(String(row.link_url || ''), 'https://member-calendar.invalid/');
    // The managed source marker is authoritative even for older mirrors whose
    // URL lost the eventTicketId. Never count ticket calendar copies as activities.
    return url.searchParams.get('source') === 'event-ticket-calendar';
  } catch {
    return false;
  }
}

/**
 * @param {{
 *   month: string,
 *   tickets?: Record<string, unknown>[],
 *   activities?: Record<string, unknown>[],
 *   showTickets?: boolean,
 *   showActivities?: boolean,
 *   showBooking?: boolean,
 *   showPoints?: boolean,
 *   tierSettings?: Record<string, unknown>[]
 * }} options
 */
export function buildMonthlyTierOverview({
  month, tickets = [], activities = [], showTickets = true, showActivities = true,
  showBooking = true, showPoints = true, tierSettings = [],
}) {
  const { start, end } = monthlyTierBounds(month);
  const presentations = new Map(
    (Array.isArray(tierSettings) ? tierSettings : [])
      .filter((row) => row && VALID_KEYS.has(String(row.tier_key || '')))
      .map((row) => [String(row.tier_key), row])
  );
  // Activity rewards depend on a completed booking and a calendar event.
  // Point and event tickets may still be redeemed without online booking.
  const showActivityBonus = showBooking && showActivities;
  const tiers = MONTHLY_TIERS.map((tier) => {
    const setting = presentations.get(tier.key);
    const name = String(setting?.tier_label || '').trim().slice(0, 40);
    const style = String(setting?.style_key || '');
    return {
      ...tier,
      label: name || tier.label,
      styleKey: VALID_CARD_STYLES.has(style) ? style : 'forest',
      requiredServiceMinutes: typeof setting?.required_service_minutes === 'number'
        && Number.isSafeInteger(setting.required_service_minutes) && setting.required_service_minutes >= 0
        ? setting.required_service_minutes : null,
      // Presentation is per merchant/tier. Never change booking or reward enforcement.
      privileges: setting?.show_monthly_privileges === false ? null : {
        pointTicketsPerUse: showPoints ? privilegeNumber(setting?.point_tickets_per_use, 50) : 0,
        eventTicketsPerDay: showTickets ? privilegeNumber(setting?.event_tickets_per_day, 50) : 0,
        maxOnlineBookingDays: showBooking ? privilegeNumber(setting?.max_online_booking_days, 365) : 0,
        minOnlineBookingDays: !showBooking || setting?.min_online_booking_days == null ? null : privilegeNumber(setting.min_online_booking_days, 365),
        activityBonusPercent: showActivityBonus ? privilegeNumber(setting?.activity_bonus_percent, 100) : 0,
        friendBookingBonusPercent: showBooking ? privilegeNumber(setting?.friend_booking_bonus_percent, 100) : 0,
        companionBookingBonusPercent: showBooking ? privilegeNumber(setting?.companion_booking_bonus_percent, 100) : 0,
        activityBonusPoints: showActivityBonus && showPoints ? privilegeNumber(setting?.activity_bonus_points, 50) : 0,
      },
      offers: [],
    };
  });
  const byKey = new Map(tiers.map((tier) => [tier.key, tier]));

  function include(row, kind, defaultAll) {
    const title = String(row.title || '').trim().slice(0, 160);
    if (!title || !overlapsMonth(row, start, end, kind)) return;
    const offer = {
      kind,
      title,
      startsOn: String(row.starts_on || ''),
      endsOn: String(row.ends_on || (kind === 'activity' ? row.starts_on : '') || ''),
    };
    for (const key of tierKeys(row, defaultAll)) byKey.get(key).offers.push({ ...offer });
  }

  if (showTickets && Array.isArray(tickets)) {
    for (const row of tickets) {
      if (!row || row.status !== 'active' || row.deleted_at
        || !['coupon', 'lottery'].includes(String(row.ticket_type))
        || row.referral_source_event_ticket_id || row.fixed_ticket_template_id) continue;
      include(row, 'ticket', false);
    }
  }
  if (showActivities && Array.isArray(activities)) {
    for (const row of activities) {
      if (!row || row.item_type !== 'event' || row.status !== 'active'
        || !['', 'all'].includes(String(row.audience_type || ''))
        || isCalendarTicketMirror(row)) continue;
      include(row, 'activity', true);
    }
  }
  for (const tier of tiers) {
    tier.offers.sort((a, b) => a.startsOn.localeCompare(b.startsOn)
      || a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title, 'zh-Hant'));
  }
  return { month, tiers, ...(showBooking ? {} : { bookingEnabled: false }) };
}

/**
 * Read every page of the already-scoped, read-only monthly offer query.
 * Keyset pagination avoids skipping/duplicating entries when rows are
 * changed before the next page. An exact first-page count avoids an extra
 * request for the common small catalogue; a missing count never truncates it.
 * @template {{id: string}} T
 * @param {(cursor: string | null, first: boolean) => Promise<{data: T[] | null, count?: number | null, error?: unknown}>} fetchPage
 * @returns {Promise<T[]>}
 */
export async function collectAllMonthlyRows(fetchPage) {
  const rows = [];
  let cursor = null;
  let expectedCount = null;
  while (true) {
    const first = cursor === null;
    const result = await fetchPage(cursor, first);
    if (result?.error) throw result.error;
    if (!Array.isArray(result?.data)) throw new Error('MONTHLY_CATALOGUE_INVALID_PAGE');
    if (first && Number.isSafeInteger(result.count) && result.count >= 0) expectedCount = result.count;
    if (result.data.length === 0) {
      if (expectedCount !== null && rows.length < expectedCount) throw new Error('MONTHLY_CATALOGUE_INCOMPLETE_PAGE');
      return rows;
    }
    for (const row of result.data) {
      const id = typeof row?.id === 'string' ? row.id : '';
      if (!id || (cursor !== null && id <= cursor)) throw new Error('MONTHLY_CATALOGUE_INVALID_ORDER');
      rows.push(row);
      cursor = id;
    }
    if (expectedCount !== null && rows.length >= expectedCount) return rows;
  }
}
