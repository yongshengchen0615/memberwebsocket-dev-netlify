# Booking confirmation with disabled benefit modules

- When the scoped business grants deny points, event tickets, and member
  activity together, booking confirmation submits directly with no new benefit
  selection. This also applies to ordinary single and group edit paths. The
  customer still confirms; a grant change never submits the form itself.
- Do not request benefit inventory for eager URL entries, retries, or refreshes
  while all three grants are off. Discard in-flight results on revocation and
  clear disallowed client selections without changing balances or ticket rows.
- If only some grants are off, keep the current eligible offers and existing
  primary-technician, service, amount, party, and tier rules. Old entitlement
  records are not an active feature grant.
- For a stale client, the booking inventory loader returns the existing empty
  list shape without querying benefits. Existing authenticated write and
  settlement checks still reject disabled benefit kinds; normal booking without
  benefits remains allowed. No new database migration or entitlement changes.
- TEST release: verify same-SHA `api` Edge build and both booking assets at
  `/booking/` with marker `skip-disabled-benefits=20261207-1`. Use synthetic
  all-off, partial, and pending-fetch revocation cases; no real booking or LINE.
