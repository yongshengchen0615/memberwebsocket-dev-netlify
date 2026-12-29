const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const core = fs.readFileSync(path.join(root, 'admin/booking-panel-core.js'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'supabase/migrations/20261014083341_allow_confirmed_booking_no_show.sql'), 'utf8');

test('pending and confirmed regular bookings share the no-show button and retain distinct follow-up actions', () => {
  assert.match(core, /if \(booking\.status === 'pending' \|\| booking\.status === 'confirmed'\) \{\s*const reason = noShowUnavailableReason\(booking, state\.booking\.noShowRisk\?\.policy\)/);
  assert.match(core, /if \(booking\.status === 'pending'\) \{[\s\S]*?actionButton\('不通過', 'button button-outline', \(\) => openRejectionModal\(booking, textarea\.value\)\)/);
  // Reject remains distinct from confirm/no-show, but the user must now
  // explicitly choose a reason inside a focused modal, never an inline field.
  assert.match(core, /function openRejectionModal\(booking, adminNote\)/);
  assert.match(core, /showMessage\(feedback,'請先選擇拒絕原因。'/);
  assert.match(core, /if \(isPhone && !overlapping\(\)\)/);
  assert.match(core, /actionButton\('確認服務完成', 'button button-dark'/);
  assert.match(core, /if \(!\['pending', 'confirmed'\]\.includes\(booking\.status\)\)/);
  assert.match(core, /booking\.receiptSubmissionId \|\| String\(booking\.requestId/);
  assert.match(core, /booking\.cancellationRequestedAt && !booking\.cancellationReviewedAt/);
  assert.match(core, /超過預約時間後才能標記爽約/);
  assert.doesNotMatch(core, /我已人工核對，確認這筆仍待確認的預約爽約/);
});

test('enabled risk policy uses booking start plus grace, not service duration; disabled policy permits only after start',()=>{
 const start=core.indexOf('  function noShowUnavailableReason('),end=core.indexOf('  function openNoShow(',start);
 const now=Date.parse('2026-10-25T10:15:00+08:00');
 const context={Date:class extends Date{static now(){return now;}},NO_SHOW_EARLY_REASON:'超過預約時間後才能標記爽約。'};
 vm.createContext(context);vm.runInContext(core.slice(start,end),context);
 const booking={status:'confirmed',startAt:'2026-10-25T10:00:00',endAt:'2026-10-25T11:00:00'};
 assert.match(context.noShowUnavailableReason(booking,{enabled:true,grace_minutes:15}),/15 分鐘寬限/);
 assert.equal(context.noShowUnavailableReason({...booking,startAt:'2026-10-25T09:59:59.999+08:00'},{enabled:true,grace_minutes:15}),'');
 assert.equal(context.noShowUnavailableReason(booking,{enabled:false,grace_minutes:60}),'');
 assert.match(context.noShowUnavailableReason({...booking,startAt:''},{enabled:true,grace_minutes:15}),/缺少有效預約開始時間/);
 assert.match(context.noShowUnavailableReason({...booking,startAt:'2026-10-25T10:15:01+08:00'},{enabled:false,grace_minutes:0}),/超過預約時間/);
});

test('server-side no-show transition remains privileged, time-gated and audited', () => {
  assert.match(migration, /if b\.status not in \('pending','confirmed'\) then raise exception 'BOOKING_NO_SHOW_NOT_ALLOWED'/);
  assert.match(migration, /role='admin' and status='active'/);
  assert.match(migration, /b\.receipt_submission_id is not null/);
  assert.match(migration, /b\.cancellation_requested_at is not null and b\.cancellation_reviewed_at is null/);
  assert.match(migration, /b\.updated_at<>p_expected_updated_at/);
  assert.match(migration, /b\.end_at>=\(clock_timestamp\(\) at time zone 'Asia\/Taipei'\)/);
  assert.match(migration, /insert into public\.booking_audit_events/);
  assert.match(migration, /revoke all on function public\.admin_mark_booking_no_show/);
  assert.match(migration, /grant execute on function public\.admin_mark_booking_no_show\(text,uuid,timestamptz,text\) to service_role/);
});

test('before-start no-show remains disabled without rendering its time warning', () => {
  const marker = '超過預約時間後才能標記爽約。';
  const helperStart = core.indexOf('  function noShowDisplayReason(reason) {');
  const helperEnd = core.indexOf('  function openNoShow(', helperStart);
  assert.ok(helperStart > 0 && helperEnd > helperStart);
  const context = vm.createContext({ Date });
  vm.runInContext(
    `const NO_SHOW_EARLY_REASON = ${JSON.stringify(marker)};\n` + core.slice(helperStart, helperEnd),
    context,
  );
  assert.equal(context.noShowDisplayReason(marker), '');
  assert.equal(context.noShowDisplayReason('請先處理取消申請。'), '請先處理取消申請。');
  assert.equal(context.noShowDisplayReason(''), '');
  assert.equal(context.noShowUnavailableReason({ status: 'confirmed', startAt: '2099-01-01T10:00:00', endAt: '2099-01-01T11:00:00' }), marker);
  assert.equal(context.noShowUnavailableReason({ status: 'pending', startAt: '2000-01-01T10:00:00', endAt: '2000-01-01T11:00:00' }), '');

  assert.match(core, /noShow\.disabled = Boolean\(reason\); noShow\.title = visibleReason/);
  assert.match(core, /noShow\.setAttribute\('aria-label', visibleReason \?/);
  assert.doesNotMatch(core, /const reviewHint = visibleReason \|\| noShowReviewHint/);
  assert.match(core, /button\.disabled=Boolean\(reason\)\|\|state\.busy;button\.title=visibleReason/);
  assert.doesNotMatch(core, /hint\.textContent=reviewHint; hint\.hidden=!reviewHint/);

  const loader = fs.readFileSync(path.join(root, 'admin/booking-panel.js'), 'utf8');
  const html = fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8');
  assert.match(loader, /no-show-history-20261014-1-hide-early-hint-20261015-1/);
  assert.match(html, /no-show-history-20261014-1-hide-early-hint-20261015-1/);
});

test('restored overdue booking may be marked again; no inline text beside the action',()=>{
 const start=core.indexOf('  function noShowUnavailableReason('),end=core.indexOf('  function nativeBookingBenefitsRights(',start);
 const now=Date.parse('2026-10-25T10:16:00+08:00');
 const ctx=vm.createContext({Date:class extends Date{static now(){return now;}},NO_SHOW_EARLY_REASON:'超過預約時間後才能標記爽約。'});
 vm.runInContext(core.slice(start,end),ctx);
 const booking={status:'confirmed',startAt:'2026-10-25T10:00:00',noShowAt:'2026-10-25T10:15:01+08:00'};
 assert.equal(ctx.noShowUnavailableReason(booking,{enabled:true,grace_minutes:15}),'');
 assert.match(ctx.noShowUnavailableReason({...booking,startAt:'2026-10-25T10:10:00'},{enabled:true,grace_minutes:15}),/15 分鐘寬限/);
 assert.match(ctx.noShowUnavailableReason({...booking,status:'no_show'},{enabled:true,grace_minutes:15}),/待確認或已確認/);
 assert.doesNotMatch(core,/noShowReviewHint\(/);
});
