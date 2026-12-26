(() => {
  'use strict';
  const fields = new WeakMap();
  // The modal reuses its container. Keep only the original ID during practice,
  // then let mount revalidate it against the next real set of eligible bookings.
  function draft(container) {
    const field = fields.get(container);
    return field?.select?.value ?? field?.resume ?? '';
  }
  function beginPractice(container) {
    if (!container || fields.get(container)?.saved !== undefined) return;
    fields.set(container, { saved: draft(container) });
    container.replaceChildren();
  }
  function endPractice(container, restore) {
    if (!container) return;
    const saved = fields.get(container)?.saved;
    if (restore && saved === undefined) return;
    fields.delete(container);
    container.replaceChildren();
    if (restore && saved) fields.set(container, { resume: saved });
  }
  function common(tickets) {
    if (!tickets.length) return [];
    const lists = tickets.map(ticket => Array.isArray(ticket.eligibleBookings) ? ticket.eligibleBookings : []);
    return lists[0].filter(booking => lists.every(list => list.some(item => item.bookingId === booking.bookingId)));
  }
  // Server-supplied booking options are authoritative for booking eligibility.
  // A ticket without an amount or service rule is redeemed directly; all other
  // event tickets must be linked to an eligible, confirmed booking.
  function eventOptions(ticket = {}, bookings = []) {
    const requiresBooking = String(ticket?.minBookingAmountMode || 'none') !== 'none'
      || Number(ticket?.minBookingAmount || 0) > 0
      || Number(ticket?.minBookingPartySize || 0) > 0
      || Number(ticket?.maxBookingPartySize || 0) > 0
      || Boolean(String(ticket?.minBookingAmountLabel || '').trim())
      || (Array.isArray(ticket?.requiredServiceIds) && ticket.requiredServiceIds.length > 0)
      || (Array.isArray(ticket?.requiredServiceGroups) && ticket.requiredServiceGroups.length > 0)
      || Boolean(String(ticket?.requiredServiceRequirementLabel || '').trim());
    return {
      requiresBooking,
      bookings: (Array.isArray(bookings) ? bookings : []).filter(booking =>
        booking && typeof booking.bookingId === 'string'
        && (requiresBooking ? booking.bookingId !== 'no-booking' : booking.bookingId === 'no-booking')),
    };
  }
  function mount(container, bookings, onChange = () => {}) {
    if (!container) return;
    const previous = draft(container);
    const label = document.createElement('label');
    label.className = 'ticket-booking-choice';
    const title = document.createElement('strong'); title.textContent = '本次使用的預約';
    const select = document.createElement('select');
    select.setAttribute('aria-label', '本次使用的預約');
    const placeholder = document.createElement('option'); placeholder.value = '';
    placeholder.textContent = bookings.length ? '請選擇已確認的預約' : '目前沒有符合條件的已確認預約';
    select.append(placeholder);
    for (const booking of bookings) {
      const option = document.createElement('option'); option.value = booking.bookingId;
      option.textContent = booking.bookingId === 'no-booking' ? booking.title : `${booking.bookingDate} ${booking.startTime} · ${booking.title || '預約服務'}`;
      select.append(option);
    }
    select.value = bookings.some(booking => booking.bookingId === previous) ? previous : bookings.length === 1 ? bookings[0].bookingId : '';
    const hint = document.createElement('small');
    hint.textContent = bookings.some(booking => booking.bookingId === 'no-booking')
      ? '目前允許不綁定預約；效期、點數及定位要求仍會於使用時驗證。'
      : '需為本人、管理員已確認且尚未完成的預約；票券也須符合該筆預約的服務項目。';
    label.append(title, select, hint);
    container.replaceChildren(label);
    fields.set(container, { select, saved: fields.get(container)?.saved });
    select.addEventListener('change', event => {
      if (fields.get(container)?.select === select) onChange.call(select, event);
    });
  }
  function selected(container) { return fields.get(container)?.select?.value || ''; }
  function lock(container, value) { const select = fields.get(container)?.select; if (select) select.disabled = value; }
  window.TicketBookingChoice = Object.freeze({common, eventOptions, mount, selected, lock, beginPractice, endPractice});
})();
