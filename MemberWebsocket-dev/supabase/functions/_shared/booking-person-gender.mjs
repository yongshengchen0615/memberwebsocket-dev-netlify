// Only verified joins belonging to this booking may supply a missing gender.
// A friend booking must never borrow the booker's profile or contact snapshot.
function salutation(value) {
  const normalized = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return normalized === 'mr' || normalized === 'ms' ? normalized : '';
}

export function adminBookingPersonGender(row) {
  const recipient = Boolean(row?.service_recipient_member_id);
  const source = String(row?.contact_source || 'member').trim().toLowerCase();
  const recorded = salutation(row?.contact_salutation);
  const bookingPersonSalutation = recipient
    ? salutation(row?.recipient?.salutation)
    : recorded || (source === 'member' ? salutation(row?.members?.salutation) : '');
  return {
    bookingPersonSalutation,
    firstParticipantGender: recipient || source === 'member'
      ? bookingPersonSalutation === 'mr' ? 'male' : bookingPersonSalutation === 'ms' ? 'female' : ''
      : '',
  };
}
