import { validBookingCopyDate } from './admin-booking-day-page.mjs';

// The persisted restriction belongs to the offer. Pausing only the editors
// must never widen previously saved activity or redemption dates.
export const usableDatesEnabled = true;
export const offerDateWritesEnabled = usableDatesEnabled;

const mirrored = link => /[?&]source=event-ticket-calendar(?:&|$)/.test(link || '');

export function validOfferDates(input, ticket) {
  if (ticket ? !['coupon','lottery'].includes(input.ticketType) || input.fixedTicketTemplateId || input.referralSourceEventTicketId
    : input.itemType !== 'event' || input.sourceEventTicketId || mirrored(input.linkUrl)) return false;
  const dates = input.usableDates;
  if (dates === null) return true; // Explicitly return to the existing range.
  if (!Array.isArray(dates) || !dates.length) return false;
  const start = input.startsOn;
  const end = ticket ? (input.validityMode === 'relative' ? '' : input.endsOn) : input.endsOn || start;
  if ((!ticket || start) && !validBookingCopyDate(start)) return false;
  if ((end && !validBookingCopyDate(end)) || (ticket && input.validityMode === 'both' && !end)) return false;
  return dates.every((date,i) => validBookingCopyDate(date) && (!i || dates[i-1] < date)
    && (!start || start <= date) && (!end || date <= end));
}

export function adminOfferDates(row, ticket) {
  if (ticket ? !['coupon','lottery'].includes(row.ticket_type) || row.fixed_ticket_template_id || row.referral_source_event_ticket_id
    : row.item_type !== 'event' || row.source_event_ticket_id || mirrored(row.link_url)) return {};
  return {usableDates:row.usable_dates ?? null};
}

// Older opt-ins only carry a link. An ordinary activity URL is not a ticket.
export function calendarTicketCode(link) {
  if (!link) return '';
  try {
    const params = new URL(link, 'https://calendar.invalid/').searchParams;
    return params.get('source') === 'event-ticket-calendar' ? params.get('eventTicketId') || '' : '';
  } catch { return ''; }
}

// Preserve the existing serialized row, including tier and booking rules.
// Intersect a ticket's current dates with its explicitly published window.
// Group only adjacent ISO days, without walking across unselected years.
export function calendarOfferPeriods(item, dates) {
  if (dates == null || item.itemType !== 'event') return [item];
  const first = item.startsOn, last = item.endsOn || first;
  if (!Array.isArray(dates) || !validBookingCopyDate(first) || !validBookingCopyDate(last)) return [];
  const periods = [];
  let previous;
  for (const day of dates) {
    if (!validBookingCopyDate(day) || (previous && day <= previous)) return [];
    if (first <= day && day <= last) {
      if (periods.length && Date.parse(day) - Date.parse(previous) === 86400000) {
        periods[periods.length - 1].endsOn = day;
      } else {
        periods.push({...item,startsOn:day,endsOn:''});
      }
    }
    previous = day;
  }
  return periods;
}

// Use the same live source check in both calendar readers. Fixed issues also
// have a UUID on their published calendar row, including birthday audiences.
export function calendarOfferTickets(db) {
  return db.from("event_tickets")
    .select("id,event_ticket_id,allowed_tier_keys,visibility_policy,usable_dates,fixed_ticket_template_id",{count:"exact"})
    .eq("status","active").is("deleted_at",null).is("referral_source_event_ticket_id",null);
}

// A UUID binds the published row to one ticket. A legacy link is only
// authoritative when that UUID is absent. Never use stale mirror settings
// after a ticket is withdrawn or an unrelated ticket reuses its code.
export function calendarOfferSource(row, byId, byCode) {
  if (row.item_type !== 'event') return row;
  const code = calendarTicketCode(row.link_url);
  if (!row.source_event_ticket_id && !code) return row;
  const ticket = row.source_event_ticket_id ? byId.get(row.source_event_ticket_id) : byCode.get(code);
  if (!ticket) return null;
  // Fixed tickets keep their published window and audience. A hand-written
  // link must never promote a private allocation to a calendar entry.
  if (ticket.fixed_ticket_template_id) return row.source_event_ticket_id ? row : null;
  return {...row, usable_dates:ticket.usable_dates, allowed_tier_keys:ticket.allowed_tier_keys,
    visibility_policy:ticket.visibility_policy || 'eligible_only'};
}

const DAY = 86400000;
function dateRange(item) {
  const first = item.startsOn, last = item.endsOn || first;
  if (!validBookingCopyDate(first) || !validBookingCopyDate(last) || last < first) return null;
  return [Date.parse(first), Date.parse(last)];
}

// Work with inclusive UTC ranges. Never walk every day of a multi-year
// closure, or truncate an otherwise valid event at a fixed number of days.
export function holidayRanges(items) {
  const ranges = [];
  for (const item of items) {
    if (item.itemType !== 'holiday' || (item.status && item.status !== 'active')) continue;
    const range = dateRange(item);
    if (range) ranges.push(range);
  }
  const merged = [];
  for (const range of ranges.sort((a,b) => a[0] - b[0])) {
    const prev = merged[merged.length - 1];
    if (prev && range[0] <= prev[1] + DAY) prev[1] = Math.max(prev[1], range[1]);
    else merged.push(range);
  }
  return merged;
}

export function splitManagedEventAroundHolidays(item, holidays) {
  if (item.itemType !== 'event') return [item];
  const bounds = dateRange(item);
  if (!bounds) return [item];
  const [first, last] = bounds;
  const managed = calendarTicketCode(item.linkUrl);
  const iso = day => new Date(day).toISOString().slice(0,10);
  const segments = [];
  let start = first;
  const pushSegment = end => segments.push({...item, startsOn:iso(start),
    endsOn:end === start ? '' : iso(end),
    ...(managed ? {calendarDisplaySourceId:String(item.calendarItemId || '')} : {})});
  for (const [from, through] of holidays) {
    if (through < start) continue;
    if (from > last) break;
    if (from > start) pushSegment(from - DAY);
    start = through + DAY;
    if (start > last) return segments;
  }
  if (start <= last) pushSegment(last);
  return segments;
}

export function applyCalendarDisplayRules(items) {
  const holidays = holidayRanges(items);
  if (!holidays.length) return items;
  return items.flatMap(item => splitManagedEventAroundHolidays(item, holidays));
}
