# LINE #513 Direct Backend Confirmation Implementation Plan

> **For agentic workers:** Execute this plan in small independent increments with test-first verification, not by bypassing the original proof/authentication boundaries.

**Goal:** Authenticated backend-owned workflow, without LINE sign-in, that confirms only independently verified booking replies and invokes the normal notification mechanism.

**Architecture:** Existing TEST relay worker/service identity and scoped durable source verification; semantic classifier does not select or authorize writes. Reuse canonical confirmation and the existing outbox and all configured recipient routing.

**Tech Stack:** Supabase Edge JS/TS, PostgreSQL, existing Mobilerun client, existing node and PostgreSQL test lanes.

**Spec:** `docs/superpowers/specs/2026-12-28-line513-direct-backend-design.md`.

## Global Constraints
- Latest TEST baseline 8b8b88c7; no real data mutations before verified new path; no old three; never fake source/actor/session, never re-enable retired worker.
- No LINE OAuth, no public code-only mutation API, no new external key or paid model; default off; no changes to production.
- No test output with personal data or credentials. Real existing notification recipients are selected solely by canonical backend configuration.

## Updated acceptance path (22:39)
- Reuse the merchant's existing authorized configured destination and provider device, without new per-reservation or one-time approval, account-ID enrollment, or LINE login.
- Model output contains only confirmation intent and observed exact reservation code. Backend independently validates the already authorized, current route, original send, authentic reply, unique pending appointment, and canonical notifications. Display title or code alone never authorizes a write. Fail closed when the configured source is ambiguous or not independently trustworthy.
- Keep only the new hourly enable toggle off by default. Warm transfer wakeups may scan and must share the existing device lease. Real TEST starts with one fresh booking after protected release; no prior test orders backfilled.

## Review Focus
- No original binding or unverifiable quote/room → no action (do not backfill or repeat a send).
- Current merchant/route/status/revocation change → no action, not retry.
- Duplicate/unknown provider outcome → reconcile once, no duplicate notifications.
- Eligible technician confirmation under backend actor → real existing route once; no impersonation or unauthorized technician.
- No-work hourly tick or concurrent ordinary transfer → no redundant boot.

## Ordered gates
- [ ] Read exact current source binding lifecycle and allowed native extraction contract; demonstrate independent source fidelity on future controlled TEST, particularly original text and bounded retention. Keep old trial and retired fences intact. Do not introduce a new capability without evidence of independent source and explicit authorized current route.
- [ ] Isolated current-case regression for canonical automated system audit versus existing technician delivery route; prove RED or document existing equivalent behavior. Test normal frontdesk and management confirmations, unauthorized events and disabled routes. Only change validated internal event route if needed; do not impersonate root nor grant permission.
- [ ] Test-first backend-owned scoped work contract: source-bound authorized job, task/device/lease proof, live exact merchant room version and state; reject external actor, arbitrary IDs, expired or unverified proof, cancelled/modified/resolved job. Implement only after verification contract established; no direct public mutation request. Separate inference from business writes.
- [ ] Test-first canonical confirmed/outbox integration for member, technician and configured other event routes, plus duplicates and late reminder. In isolated PG and function tests, simulate authenticated server-owned workflow without touching TEST member rows. Real confirmation uses canonical transaction only after all checks.
- [ ] Test-first hourly setting/warm wake/stop lifecycle, default disabled and no unnecessary boot; authorized provider egress only. Integrate with existing scheduler, normal transfer remains unaffected.
- [ ] Complete development baseline Node, PG17, Chromium, runtime-quality, inventory, review and exact required CI. Protected TEST, check source, actual receipt and per-endpoint outbox evidence; no production release. User verifies actual receipt. Never claim entire card complete until remaining acceptance conditions are proven.

## Independent review follow-up (23:04, exact e4a4c8f)
Local Node 3,156/3,156, SQL 31/31, Chromium 12/12, Deno both Edge checks,
inventory and runtime gates passed. Independent review found three blockers.
Do not deploy or enable recognition before resolving them.

- [ ] Source continuity: the configured recipient grant is existing authorization,
  not a provider-native chat identifier. Capture a trustworthy native conversation
  relationship during the legitimate normal send, verify it independently at
  subsequent observations, and preserve its association with the exact original
  send and current route. Use existing provider capabilities; no extra user
  setting, login, account enrollment, or per-booking approval. A display title,
  matching code, or model assertion alone cannot establish this relationship.
  If unavailable or ambiguous, continue ordinary forwarding and fail closed on
  automatic confirmation. Isolate synthetic supported and unsupported room cases.
- [ ] Navigate only within the already authorized destination on the shared owned
  device, including a booted phone whose current foreground is elsewhere. Verify
  source continuity before any candidate can become eligible. Bound navigation,
  lease lifetime and task concurrency. Avoid reading unrelated chats or sending
  messages. Test foreground mismatch, navigation uncertainty and genuine return
  to verified original; verify normal transfer priority and safe stop.
- [ ] Schedule a bounded, fair sweep of eligible destinations using the existing
  shared device lifecycle and per-destination completion evidence. One older
  unresolved booking or tenant cannot block all later eligible destinations.
  Respect the hourly toggle and avoid redundant boot/stop; no work means no boot.
  Test multiple merchants and rooms, queued cancellation priority, expiry,
  device ownership, and recovery without duplicate confirmations.
- [ ] First controlled TEST acceptance: one newly sent reservation from a
  trustworthy configured source; actual native reply, canonical transaction,
  real member/eligible technician delivery. Only then extend to multiple rooms
  and batches. Keep unsupported sources unconfirmed and report limitations.

## 23:52 implementation follow-up (unreleased)
- Native source receipt requires a scoped independently observed stable conversation
  relationship and exact original. Native reply observation is verified before
  model egress; final authorization requires the same conversation plus actual
  reply/original. Offscreen originals use a single bounded native quote jump
  after model interpretation, never a guess or model-selected coordinate.
- A wrong foreground permits a single recorded, narrowly scoped navigation-only
  provider task. The result is a readiness hint, not booking/recipient authority;
  the original and native relationship still gate confirmation. Unbound/uncertain
  tasks fail closed. Ordinary send/cancel retains priority.
- Managed hourly cycle can hand off an idle, owned device under the current
  global lease to another eligible tenant, with no extra boot. Least-recent visit
  determines next eligible hourly cycle; bounded cycle expiry can defer remaining
  work and must not be reported as a complete sweep.
- Current supported proof is the observed native official-account conversation
  layout. Unsupported rooms and uncertain identity remain ordinary forwarding /
  read-only. Same-title ambiguity, provider task limitations, live native UI,
  cost, and every destination in the bounded cycle must be verified in TEST.
  Do not enable gates or claim full user acceptance before independent review,
  protected release and actual configured TEST booking notification receipt.
