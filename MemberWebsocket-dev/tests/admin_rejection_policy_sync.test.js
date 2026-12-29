const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const ui = read('admin/booking-panel-core.js');
const editor = read('admin/frontdesk-settings.js');
const api = read('supabase/functions/booking-api/index.ts');
const migration = read('supabase/migrations/20261130123000_admin_rejection_reasons_sync.sql');

test('AC-ARS-001: admin bootstrap gets the authenticated tenant policy, not caller JSON', () => {
  assert.match(api, /businessContext\(\)\?\.module_line\?\.booking\?\.frontdesk\?\.rejectionSettings/);
  assert.match(api, /normalizeRejectionSettings\(configured\)/);
  assert.match(api, /data\.rejectionSettings = adminRejectionSettings\(\)/);
  assert.match(api, /await authorizeAdmin\(supabase, identity\)/);
  assert.doesNotMatch(api, /body\.rejectionSettings/);
});

test('AC-ARS-002: management select uses saved title, sorted labels and escaped markup', () => {
  assert.match(ui, /rejectionSettings: booking\.rejectionSettings \|\| null/);
  assert.match(ui, /const reasonTitle = String\(policy\?\.dropdownTitle/);
  assert.match(ui, /reasonItems\.map\(item => /);
  assert.match(ui, /escapeHtml\(String\(item\.label\)\)/);
  assert.match(ui, /escapeHtml\(reasonTitle\)/);
  assert.match(ui, /if \(!selectedRule\(\)\)/);
  // During an Edge/Netlify rolling deploy old bootstrap mocks still expose
  // the original two actions; authoritative tenant policy always takes priority.
  assert.match(ui, /const legacyReasons = \[/);
  assert.match(ui, /Array\.isArray\(policy\?\.reasons\)/);
  assert.match(ui, /: legacyReasons/);
  assert.doesNotMatch(ui, /<option value="technician_leave">預約中有休假技師<\/option>/);
  assert.match(editor, /member-admin:frontdesk-rejection-settings-updated/);
  assert.match(ui, /member-admin:frontdesk-rejection-settings-updated/);
});

test('AC-ARS-003: merchant flags choose the existing atomic rejection routes', () => {
  assert.match(ui, /selectedRule\(\)\?\.requiresConflictTime === true/);
  assert.match(ui, /selectedRule\(\)\?\.hasVacationTechnicians === true/);
  assert.match(ui, /admin\.booking\.reject-walkin/);
  assert.match(ui, /admin\.booking\.reject-vacation/);
  assert.match(api, /adminRejectionReason\(body\.rejectionReason\)\.requiresConflictTime/);
  assert.match(api, /adminRejectionReason\(body\.rejectionReason\)\.hasVacationTechnicians/);
  assert.match(migration, /frontdesk_booked_vacation_names/);
  assert.match(migration, /frontdesk_vacation_member_description/);
});

test('AC-ARS-004: ordinary custom rejection preserves label and text as booking snapshots', () => {
  assert.match(api, /patch\.rejection_reason_id = rejectionReason/);
  assert.match(api, /patch\.rejection_reason_label = selectedReason!\.label/);
  assert.match(api, /patch\.rejection_member_description = selectedReason!\.memberDescription/);
  assert.match(ui, /booking\.rejectionReasonLabel/);
  assert.match(migration, /rejection_reason_id=\$5,rejection_reason_label=\$6,rejection_member_description=\$7/);
  assert.match(migration, /rejection_reason_label=\$7,rejection_member_description=\$5/);
});

test('AC-ARS-005: SQL resolves tenant policy after replay and keeps existing guards', () => {
  assert.match(migration, /coalesce\(t\.module_line#>'\{booking,frontdesk,rejectionSettings\}'/);
  assert.match(migration, /REJECTION_REASON_DISABLED/);
  assert.match(migration, /REJECTION_ROUTE_MISMATCH/);
  assert.match(migration, /ADMIN_REJECTION_SYNC_CONTRACT_CHANGED/);
  assert.match(migration, /alreadyApplied/);
  assert.doesNotMatch(migration, /grant execute on function .* to (?:anon|authenticated)/i);
  assert.doesNotMatch(api, /rejectionReasonLabel:body/);
});

test('AC-ARS-006: empty and changed reason sets remain consistent across policy buckets', async () => {
  const { defaultRejectionSettings, normalizeRejectionSettings, resolveRejectionReason } =
    await import('../supabase/functions/_shared/frontdesk-rejection-settings.mjs');
  const original = defaultRejectionSettings();
  const custom = {id:'custom_12345678-1234-4123-8123-123456789abc', label:'人力不足',
    memberDescription:'請選擇其他時段。', requiresConflictTime:false,
    hasVacationTechnicians:false, enabled:true};
  const next = normalizeRejectionSettings({
    dropdownTitle:'  請選擇不通過原因  ',
    reasons:[custom, {...original.reasons[0], label:'技師請假'}],
    modification:original.modification
  });
  assert.equal(next.dropdownTitle, '請選擇不通過原因');
  assert.deepEqual(next.reasons.map(reason => reason.label), ['人力不足','技師請假']);
  assert.equal(resolveRejectionReason(next, custom.id, 'booking.update').memberDescription, custom.memberDescription);
  assert.equal(next.modification.dropdownTitle, '請選擇拒絕修改原因');
  assert.equal(normalizeRejectionSettings({...next, reasons:[]}).reasons.length, 0);
  assert.throws(() => resolveRejectionReason(next, 'nonexistent', 'booking.update'), /BOOKING_REJECTION_REASON_REQUIRED/);
});
