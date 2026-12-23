// An outstanding cancellation changes the member-facing state even if the
// stored booking status is still pending or confirmed.
export function activeMemberBookingQuery(query) {
  return query.in('status', ['pending', 'confirmed', 'no_show'])
    .or('cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null');
}
