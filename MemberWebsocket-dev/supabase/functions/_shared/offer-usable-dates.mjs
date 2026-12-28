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
