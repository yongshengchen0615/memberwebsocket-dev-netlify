# Member Friend Referral Rewards Implementation Plan

> **For agentic workers:** Execute task by task with superpowers:executing-plans and test-driven-development. Keep one TEST release; preserve unrelated entry points.

**Goal:** Restore consensual member friendships, auto-evaluate existing invitation coupon benefits on acceptance, show where those coupons came from, and credit A's own tier-based bonus for services B books for themself.
**Architecture:** Reuse the existing tenant-local friendship state machine and invitation coupon issuer; add a separately named friend booking percentage and an idempotent service-time ledger event at eligible settlement. Keep booking UI and proxy RPC routes unchanged.
**Tech Stack:** static member/admin/event JavaScript, scoped Supabase Edge functions, PostgreSQL.
**Spec:** Confirmed messages 12/8 12:02 and 12:04 Taipei. Approved testing target only, baseline a63b4a26d55adeb6b449fc07439870480ef096b7.
 
## Global Constraints
- No proxy booking, no new points reward, no existing bonus rate substitution or historic backfill, no true LINE sends or production writes.
- Member identity, active status, same merchant and test/live parity at every mutation. Keep masked friend names, no phone or booking detail disclosures. Gift lookup stays read-only on event and points routes.
- Existing coupon campaign, entitlement, caps, eligibility and one referral per invitee stay valid. Friendship acceptance is not contingent on coupon availability. Preview, completed TEST verification and real LINE acceptance remain separate.

## Review Focus
- AC-001: Member can find a matching member code, send once, accept only an incoming request, and manage friendships under existing consent; wrong tenant, inactive, self, block and stale session refused; list opens on demand.
- AC-002: First valid acceptance automatically attempts the existing issuer for the requesting member. Existing coupon campaign can say not eligible or unavailable without preventing friendship. Replays, removal/re-adding and old generic invitation links cannot double-award.
- AC-003: A member sees the masked triggering friend on the coupon they earned, including history if still owned; transferred recipient is not exposed to another customer's identity. Existing coupon usage/redeem, sharing and transfer unchanged.
- AC-004: B's booked service is successfully completed before posting bonus minutes. Use base eligible settlement minutes, A's configured rate at settlement, whole minutes rounded down, skip disabled members/merchant feature, no canceled, declined, uncompleted or proxy transactions. A bonus is separate from B's own ordinary accrual and does not grant points.
- AC-005: Concurrent retries/increments, merchant isolation, opt-outs, and existing corrections/rollback must not inflate the bonus. No bonus for friendship accepted only after the booking was created; preserve earlier acceptance on legitimate retries. Confirm final attribution/adjustment design against actual operations contracts prior to implementation.

---

### Task 1: Member friendship controls and API
- [ ] Add negative and positive tests in `MemberWebsocket-dev/tests/integration/friends_ui.cjs`. Keep `tests/booking_manage_friends_modal.test.js` negative assertions intact.
- [ ] Add member-only UI under `member/`, restore existing lookup/request/accept/remove/block edge actions for member using tenant-local `member_friend_action`. Keep ownership from server, existing read-only gift routes and compact mobile dialog. Explicit loading/error/focus/realtime lifecycle, no new polling.
- [ ] Browser test for request/accept/removal, pending, disabled membership and switching merchants while waiting.

### Task 2: Coupon acceptance, source and risk controls
- [ ] Identify exact canonical ticket member payload and invite-code/dedup/entitlement data paths through `member-growth-api`, `api`, and `event/app.js`, and latest schema installer. Pin SQL/authorization/red tests before changing them.
- [ ] Attach acceptance to the established tenant-local issuer; preserve expected ineligibility as a recoverable no-coupon result. Never catch a broad unexpected data error to silently claim success. Show only owner-visible masked provenance through stable issuer record, not public ticket campaign description.
- [ ] Test valid/exhausted/inactive campaign, existing coupon, retry, conflicting historical attribution and transfer privacy.

### Task 3: Service-hour setting, completion and correction
- [ ] Trace current `save_membership_tier_privileges`, member/Admin/total-admin settings projection, settlement and correction paths (including disabled-member and calendar bonuses) from exact TEST functions via metadata-only SQL.
- [ ] Pin SQL tests for A→B only; A vs B differing rate; no canceled/unpaid/not-eligible history; same and other merchants; original member points preserved; retries/revert/corrections. No traffic to LINE or deployed write API.
- [ ] Add dedicated tier setting, default 0, no change to existing activity bonus. Implement atomic ledger attribution only for eligible settled bookings with source identity and stored rate; design adjustment semantics before release so replays cannot double credit or leave incorrect hours.
- [ ] Run PGlite and physical PG17 CI, all Node, browser and compatibility matrix, runtime timer gate and exact protected release.
