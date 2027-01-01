// The existing SQL DATE, triggers and EXTRACT(month) readers stay intact.
// 0004 is a leap year outside the allowed legacy range. It is a storage
// marker only, never an accepted birth year or a client-facing value.
export function memberBirthdayValue(stored: unknown): string {
  if (typeof stored !== "string") return "";
  return /^0004-\d{2}-\d{2}$/.test(stored) ? stored.slice(5) : stored;
}

export function isMemberBirthdayInput(value: unknown): value is string {
  if (value === "") return true;
  if (typeof value !== "string") return false;
  const monthDay = /^\d{2}-\d{2}$/.test(value);
  if (!monthDay && (!/^\d{4}-\d{2}-\d{2}$/.test(value)
    || value < "1900-01-01" || value > new Date().toISOString().slice(0, 10))) return false;
  // ISO parsing can roll 04-31 forward to May. Require an exact round trip.
  const iso = monthDay ? "0004-" + value : value;
  const date = new Date(iso + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso;
}

export function birthdayMonth(stored: unknown): number {
  const value = memberBirthdayValue(stored);
  return value && isMemberBirthdayInput(value) ? Number(value.slice(-5, -3)) : 0;
}
