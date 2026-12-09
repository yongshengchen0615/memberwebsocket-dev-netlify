// A tier's unset/zero cap inherits the merchant policy. A positive value
// adds a ceiling for that category without granting extra tickets.
function cap(value, fallback) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) return fallback;
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= 50 ? number : fallback;
}

export function effectiveTicketCap(merchantValue, tierValue) {
  const merchant = cap(merchantValue, 1);
  const tier = cap(tierValue, 0);
  return merchant > 0 && tier > 0 ? Math.min(merchant, tier) : merchant || tier;
}

// null represents unlimited. A numeric zero represents an exhausted day.
export function remainingTicketCount(limit, used) {
  return limit > 0 ? Math.max(0, limit - used) : null;
}
