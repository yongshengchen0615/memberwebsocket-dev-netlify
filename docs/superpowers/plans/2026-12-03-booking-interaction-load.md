# Booking interaction load implementation plan

> Execute natively in this session, following the existing repository test and release gates.

**Goal:** Shorten member booking waits by overlapping independent slot reads and coalescing redundant benefit-modal refreshes while retaining real data invalidation.

**Architecture:** Retain the existing booking transport, tenant/session guards and server validation. Change only dependency ordering and benefit request lifecycle; do not cache availability or add dependencies or schema changes.

**Tech stack:** Browser JavaScript, Supabase Edge TypeScript, Node behavioral tests, JSDOM, Chromium and existing GitHub Actions.

**Baseline:** `dd143d8bb62c79d13592b9dfe541b54c665c5449`, target `Integrated-Marketing-Platform`, Supabase `bmwhojszsnxliekkhrka`.

## Constraints and evidence

- Existing regression baseline: 2,427 passed, zero failures/skips.
- Latest 24-hour server observations: booking-api 609 POSTs, p95 2,489 ms; booking-group-slots-api 59 POSTs, p95 2,848 ms. These observations are diagnostic, not a before/after benchmark.
- Same member/merchant/booking context must never reuse another context's benefits.
- Availability, eligibility, ownership, date limits, holidays, primary technicians and gender rules retain server authority.
- Existing request deadlines, rate limits, authorization, transactions and notification recipients remain unchanged.

## Acceptance and test mapping

| AC | Given / When / Then | Evidence |
|---|---|---|
| AC-001 | Given settings and technician queries, when normalization begins, then both start before either response; tier lookup overlaps normalization. | New `booking_slot_read_parallel.test.js`, deterministic provider gates. |
| AC-002 | Given a pending benefit read, when the same context reopens the benefit modal repeatedly, then one result renders without an unnecessary trailing read. | Existing `integration/booking_benefits.cjs`, new deferred-provider case. |
| AC-003 | Given a pending benefit read, when booking context or feature permissions change, then obsolete results cannot render and one fresh read follows. | Booking benefit context/feature race cases plus existing invalidation storm case. |
| AC-004 | Given success, failure and boundary inputs, when the candidate runs, then existing booking, transport, phone occupancy, tier, gender and authorization contracts remain intact. | Complete established CI and related local tests. |

## Review focus

- Invalid settings/disabled technician must retain error responses.
- Tier lookup failure must fail closed; parallel promise rejection must be observed.
- Context changes during in-flight benefits must discard obsolete data.
- A real invalidation must still trigger a trailing read after coalescing.
- Page exit must suppress pending render and follow-up requests.

## Task 1: Shorten slot database dependency chain

Files: `supabase/functions/booking-group-slots-api/index.ts` and `tests/booking_slot_read_parallel.test.js` under `MemberWebsocket-dev/`.

- [x] Add behavior tests that hold settings/normalization responses and assert other independent reads have started; run and record expected failures.
- [x] Overlap settings with active technician reads using Promise.all. Overlap group normalization with tier lookup. Keep downstream validation and occupancy calculation intact.
- [x] Run targeted tests and compare baseline/candidate database rounds with the same deterministic provider: 20+20 samples, 9 reads unchanged, 6 dependent rounds reduced to 4.

## Task 2: Coalesce benefit refreshes and reject obsolete contexts

Files: `MemberWebsocket-dev/booking/booking-benefits.js`, `MemberWebsocket-dev/booking/app.js`, `MemberWebsocket-dev/tests/integration/booking_benefits.cjs`, `MemberWebsocket-dev/tests/integration/booking_startup.cjs`.

- [x] Add deferred-provider cases for duplicate same-context modal refresh, context transition and permission change; record expected failures.
- [x] Coalesce modal refreshes while pending; retain the existing default syncNow invalidation for points changes, reconnection and manual refresh. Context changes clear the prior inventory/selection before loading a replacement; callers can restore the target booking's selection afterward.
- [x] Verify successful display, provider failure, selection reconciliation, invalidate storms and context transitions with the existing integration suite. Two independent review findings were reproduced and corrected by tests, including the actual Realtime callback and warm-inventory failure path.
- [x] Distinguish a target inventory that has not loaded from a successful empty inventory. Preserve editBooking's restored selection through renderServices/setServiceContext until the target response arrives; still reconcile absent benefits after a successful empty response. The online review finding was reproduced by two failing cases before this correction.

## Task 3: Verify and release testing version

- [ ] Run runtime quality, regression, relevant integration, browser and build checks; record actual exits and counts.
- [ ] Commit to the isolated work branch and create a PR targeting Integrated-Marketing-Platform with AC, benchmark and review evidence. GitHub push was rejected by automatic approval review pending explicit user authorization to publish code; do not bypass through another tool.
- [ ] Require complete same-SHA established CI before merging. Use existing test release workflow and confirm exact SHA, Edge and Netlify assets.
- [ ] Any unavailable check remains blocked; do not bypass checks or modify production.

Recovery: revert the change commit through a new PR to Integrated-Marketing-Platform and let the existing verified release workflow publish the forward correction. No data migration is needed.
