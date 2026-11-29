const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const migration = read('supabase/migrations/20261111122500_event_ticket_friend_transfer.sql');
const api = read('supabase/functions/api/index.ts');
const growth = read('supabase/functions/member-growth-api/index.ts');
const client = read('member-system.js');
const eventApp = read('event/app.js');
const eventPage = read('event/index.html');

test('AC-001: only accepted friendships can receive event tickets', () => {
  assert.match(migration, /f\.status = 'accepted'/);
  assert.match(migration, /EVENT_TICKET_FRIEND_REQUIRED/);
  assert.match(migration, /is_test_account = v_sender\.is_test_account/);
  assert.match(growth, /event: new Set\(\["event\.today-usable","member\.friend\.list"\]\)/);
  assert.match(eventApp, /friend\.status === 'accepted'/);
});

test('AC-002: transfer uses server-verified sender and atomic claimed-ticket ownership update', () => {
  assert.match(api, /action === "user\.event\.ticket\.transfer"/);
  assert.match(api, /p_actor_line_user_id: identity\.lineUserId/);
  assert.match(api, /transfer_event_ticket_to_friend/);
  assert.match(migration, /v_claim\.member_id <> v_sender\.id/);
  assert.match(migration, /for update of e/);
  assert.match(migration, /claim_id = p_claim_id for update/);
  assert.match(migration, /set member_id = v_receiver\.id/);
});

test('AC-003: do not transfer a used, expired, fixed or reserved ticket', () => {
  assert.match(migration, /v_claim\.status <> 'claimed'/);
  assert.match(migration, /v_ticket\.ends_on < v_today/);
  assert.match(migration, /v_ticket\.fixed_ticket_template_id is not null/);
  assert.match(migration, /v_ticket\.ticket_type not in \('coupon', 'lottery'\)/);
  assert.match(migration, /booking_benefit_selections/);
  assert.match(migration, /booking_receipts/);
  assert.match(migration, /EVENT_TICKET_TRANSFER_RESERVED/);
});

test('AC-004: legacy transfer preserves idempotency and single physical-claim ownership', () => {
  assert.match(migration, /unique \(sender_member_id, request_id\)/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /alreadyTransferred/);
  assert.match(migration, /TICKET_TRANSFER_REQUEST_CONFLICT/);
  assert.match(migration, /prevent_event_ticket_reclaim_after_transfer/);
  assert.match(migration, /EVENT_TICKET_RECEIVER_ALREADY_OWNED/);
  assert.match(api, /transferHistoryRes/);
  assert.match(api, /transferredTickets/);
  assert.match(api, /ticketHistory/);
  assert.doesNotMatch(api, /transferredOutEventIds/);
  assert.match(api, /canClaim: false,/);
  assert.match(read("supabase/migrations/20261123120000_event_ticket_automatic_issuance.sql"), /EVENT_TICKET_ISSUANCE_ONLY/);
});


test('AC-REPEAT-001: a historical recipient may receive new physical claims without loosening gift ownership checks', () => {
  const repeat = read('supabase/migrations/20261126093000_repeatable_event_ticket_gifts.sql');
  assert.match(repeat, /drop constraint if exists event_ticket_claims_event_ticket_id_member_id_key/);
  assert.match(repeat, /where t\.claim_id = new\.claim_id/);
  assert.match(repeat, /REPEAT_GIFT_TRANSFER_GUARD_NOT_FOUND_IN_SCHEMA/);
  assert.match(repeat, /event_claims_campaign_member_idx/);
  assert.match(repeat, /business_templates/);
  assert.match(repeat, /on conflict do nothing/);
  assert.doesNotMatch(repeat, /(^|\n)commit;|(^|\n)begin;/m);
  assert.match(api, /claimsByEvent/);
  assert.match(api, /giftFromDisplayName/);
  assert.match(api, /giftTransferredAt/);
  assert.match(api, /sender:members!event_ticket_transfers_sender_member_id_fkey\(display_name\)/);
  assert.match(eventApp, /function offerKey\(offer\)/);
  assert.match(eventApp, /data-ticket-gift-info/);
});

test('AC-GIFT-HISTORY: transferred claims are read from sender-only ledger and never returned as active offers', () => {
  assert.match(api, /sender_member_id",member\.id\)\.order\("created_at"/);
  assert.match(api, /receiver:members!event_ticket_transfers_receiver_member_id_fkey\(display_name\)/);
  assert.match(api, /claim: \{ claimId:String\(row\.claim_id\),eventTicketId:String\(row\.event_ticket_id\),status:"transferred" \}/);
  assert.match(api, /transferredOut:true/);
  const policy = read('supabase/functions/_shared/tier-visibility.ts');
  assert.match(policy, /row\.referral_source_event_ticket_id/);
  assert.match(api, /history:true/);
  assert.match(api, /if \(!claimRow && !shouldPreviewUnissuedHigherTierTicket\(row,profile\.tierKey,today\)\) return \[\];/);
  assert.match(api, /usedTickets:ticketHistory/);
  assert.match(eventApp, /\.filter\(\(offer\) => !offer\.transferredOut\)/);
  assert.match(eventApp, /offer\.transferredOut \? '已轉贈 · 點擊查看紀錄'/);
  assert.match(eventPage, /id="usedTicketHistoryTitle">票券紀錄/);
});

test('AC-005: UI exposes friend-only selection and does not retry transfer as read', async () => {
  for (const id of ['ticketTransferPanel','ticketTransferFriendSelect','ticketTransferButton']) {
    assert.match(eventPage, new RegExp('id="' + id + '"'));
    assert.ok(eventApp.includes(id));
  }
  assert.match(eventApp, /loadTransferFriends/);
  assert.match(eventApp, /transferTicketToFriend/);
  assert.match(eventApp, /window\.confirm/);
  let calls = 0;
  const window = { setTimeout, clearTimeout };
  vm.runInNewContext(client, { window, document: {}, URL, AbortController,
    fetch: async () => { calls++; throw new TypeError('connection lost'); } });
  const config = { supabaseUrl: 'https://fixture.supabase.co', supabaseFunctionUrl: 'https://fixture.supabase.co/functions/v1/api',
    supabasePublishableKey: 'public-fixture', eventLiffId: 'event' };
  await assert.rejects(window.MemberSystem.request(config, 'event', 'identity-A', 'user.event.ticket.transfer', { claimId: 'CLAIM', requestId: 'same-transfer' }), { code: 'API_RESPONSE_UNCERTAIN' });
  assert.equal(calls, 1, 'a transfer with an uncertain result is never automatically replayed');
  assert.match(api, /"user\.event\.ticket\.transfer"/);
});

test('AC-006: restrict direct database invocation and protect gift ledger rows', () => {
  assert.match(migration, /alter table public\.event_ticket_transfers enable row level security/);
  assert.match(migration, /revoke all on public\.event_ticket_transfers from public, anon, authenticated/);
  assert.match(migration, /revoke all on function public\.transfer_event_ticket_to_friend\(text,text,text,text\)/);
  assert.match(migration, /grant execute on function public\.transfer_event_ticket_to_friend\(text,text,text,text\)\s+to service_role/);
});

test('AC-GIFT-POLICY: claim tier remains, gifts are one-time and all use paths grant recipient-only tier exemption', () => {
  const policy=read('supabase/migrations/20261111134000_event_ticket_one_time_gift_tier_exemption.sql');
  assert.match(policy,/create unique index if not exists event_ticket_transfers_claim_once_idx/);
  assert.match(policy,/EVENT_TICKET_ALREADY_TRANSFERRED/);
  assert.match(policy,/receiver_member_id = v_member.id/);
  assert.match(policy,/receiver_member_id = p_member_id/);
  assert.match(policy,/receiver_member_id = p_member/);
  assert.match(policy,/count_today_usable_event_tickets/);
  assert.match(policy,/validate_snapshot_ticket_selection/);
  assert.match(policy,/replace_booking_benefit_selections_request/);
  assert.match(policy,/redeem_event_tickets_for_booking_request/);
  assert.match(policy,/redeem_event_tickets_with_location/);
  assert.match(policy,/business_templates/);
  assert.match(api,/receivedAsGift/);
  assert.match(eventApp,/每張票券限轉贈一次/);
});
