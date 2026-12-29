// Civil calendar date, not elapsed time; callers supply the authorized effective
// member/merchant day limit and the current booking business date.
// null/undefined preserves the historical day-only rule; 0 means this month.
export function latestBookingDate(today, dayLimit, monthLimit) {
  const dayEnd = new Date(today + "T00:00:00Z");
  dayEnd.setUTCDate(dayEnd.getUTCDate() + Math.max(0, dayLimit));
  const dayDate = dayLimit > 0 ? dayEnd.toISOString().slice(0, 10) : "";
  if (monthLimit == null) return dayDate;
  if (!Number.isInteger(monthLimit) || monthLimit < 0 || monthLimit > 12)
    throw new RangeError("INVALID_BOOKING_MONTH_LIMIT");
  const monthEnd = new Date(today + "T00:00:00Z");
  monthEnd.setUTCDate(1);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + monthLimit + 1);
  monthEnd.setUTCDate(0);
  const monthDate = monthEnd.toISOString().slice(0, 10);
  return dayDate && dayDate < monthDate ? dayDate : monthDate;
}
