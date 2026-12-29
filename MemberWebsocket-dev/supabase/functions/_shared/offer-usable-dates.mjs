import { validBookingCopyDate } from './admin-booking-day-page.mjs';

// Enable only together with the database guard and every booking/redemption path.
// Never derive this capability from a request field or an admin's role.
export const usableDatesEnabled = false;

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
