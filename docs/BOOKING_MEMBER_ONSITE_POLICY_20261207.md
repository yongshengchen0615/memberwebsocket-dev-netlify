# Member onsite female technician policy

- The merchant's existing booking resource settings can allow or disallow the
  special member option. The setting defaults to allowed for qualifying
  appointments. A participant must be female, have a selected service
  explicitly requiring a female technician for a female guest, and explicitly
  select the onsite option. No general onsite choice is offered to members.
- With onsite off, eligible participants choose a named female technician.
  The catalog still checks service eligibility, and the day/slot search applies
  the existing schedule, vacation, buffer, and occupancy rules for named staff.
  If none qualifies, no new member booking or edit is submitted.
- The member group quote, create, and update, including the separate read Edge
  and compatibility single route, use trusted tenant settings and catalog flags.
  The member transaction enforces the same rule after locking settings and
  service rows, before creating or changing any reservation. Already committed
  replay and ownership checks still run before the new transaction guard.
- Onsite does not assign or hold a roster technician. This migration does not
  update existing bookings or change receptionist/phone booking operations.
- TEST only: verify migration 20261205164532 and the active booking-api,
  booking-group-api, booking-group-slots-api bundles, paired to the admin loader
  and both booking scripts. Secure the migration before enabling the frontend
  that relies on the new setting. Use synthetic tenant fixtures only.

- The native total-admin workbench shares the setting without expanding tenant or write permissions. Apply the separate 20261205164533 migration after the roster member rule. Shop-clock legacy ordinary reservations keep their pre-existing capacity path; the explicit onsite option and roster writes use the new policy.

- **AC-ONSITE-RETRY:** If a group create or group edit already committed but
  its response was lost, closing the onsite option cannot turn the exact
  retry into a definitive failure. If the new policy rejects the request,
  the Edge route checks the verified member's committed request in the
  current merchant schema (and the original booking ID for an edit), and
  returns the existing booking without repeating side effects. No match
  preserves the policy rejection; an unavailable reconciliation remains
  uncertain. Ordinary successful writes add no extra database query.
  The compatibility single-booking route uses the same committed-request
  lookup with its additional single-party and member-contact restrictions.
