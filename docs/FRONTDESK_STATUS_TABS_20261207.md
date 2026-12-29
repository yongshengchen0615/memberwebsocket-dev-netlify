# Front desk merchant and technician work queues

- Merchant and technician displays use red for new pending, green for upcoming
  confirmed, and yellow for pending member modifications. Counts use the same
  semantics as the lists. Merchant totals add the displayed real technicians'
  counts; the unassigned tab has separate counts.
- A member modification can return the same booking row to pending. Its latest
  successful member edit and review audit determine the queue; it is not also
  represented as a separate confirmed booking. The filtered list is computed
  before pagination. Legacy pending requests keep both pending kinds.
- Per-technician counts deduplicate each booking regardless of service items
  and participants. Group bookings can count once under each assigned
  technician. A temporary reservation does not count as an assignment.
- Technicians sort by new plus modified pending, then management sort sequence
  and stable ID. The unassigned entry stays at the end. The existing selection
  and keyed button focus stay in place on a roster refresh.
- The existing independently authorized local, adopted-source, and platform
  shared workspace RPCs call the same implementation. The changes do not
  touch booking transactions, tenant authorizations, notifications, or
  historical rows. Merchant labels keep the existing owner/source behavior.
- In a TEST release verify the migration and related Edge bundles are active
  before finalizing; use a same-SHA native branch deployment, compare both
  entry HTML/app/shared JS/CSS, then verify branch smoke and seeded three-color
  queues in both entries. Do not send real LINE or alter live bookings.
