// All booking availability views agree that a missing holiday end date means
// a single day. Check the overlap in PostgREST before its response row cap.
export function readActiveBookingHoliday(db, date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new TypeError('Invalid booking calendar date');
  }
  return db.from("calendar_items")
    .select("id")
    .eq("item_type", "holiday")
    .eq("status", "active")
    .lte("starts_on", date)
    .or(`ends_on.gte.${date},and(ends_on.is.null,starts_on.eq.${date})`)
    .limit(1);
}
