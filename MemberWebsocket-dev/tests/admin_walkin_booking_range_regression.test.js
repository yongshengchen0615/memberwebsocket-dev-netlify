const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const migrationPath = path.join(root, 'supabase/migrations/20261130130000_admin_walkin_original_date_window.sql');

test('AC-WALKIN-RANGE-001: recorded original-booking walk-in is exempt from a newly shortened online date window', () => {
  assert.ok(fs.existsSync(migrationPath), 'missing migration that protects the paired admin walk-in replacement');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /enforce_booking_advance_window/);
  assert.match(sql, /BOOKING_REJECTED/);
  assert.match(sql, /phoneRequestId/);
  assert.match(sql, /booking_audit_events/);
  assert.match(sql, /original\.booking_date\s*=\s*new\.booking_date/);
  assert.match(sql, /original\.status\s*=\s*'rejected'/);
  assert.match(sql, /original\.rejection_reason\s*=\s*'unrecorded_phone_booking'/);
  assert.match(sql, /original\.rejected_by\s*=\s*a\.actor_line_user_id/);
  assert.match(sql, /original\.rejected_at\s*=\s*a\.created_at/);
});

test('AC-WALKIN-RANGE-002: ordinary phone and member bookings cannot forge the paired-rejection exception', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /new\.member_id\s+is\s+null/i);
  assert.match(sql, /new\.service_id\s*=\s*'00000000-0000-4000-8000-000000000010'::uuid/i);
  assert.match(sql, /new\.contact_source\s*=\s*'custom'/i);
  assert.match(sql, /new\.contact_surname\s*=\s*'現場'/);
  assert.match(sql, /new\.status\s*=\s*'pending'/);
  assert.match(sql, /a\.metadata->>'phoneRequestId'\s*=\s*new\.request_id/);
  assert.doesNotMatch(sql, /session_replication_role|disable trigger|set_config\s*\(/i);
  assert.doesNotMatch(sql, /drop constraint booking_rejection_reason_choice_check/i);
});

test('AC-WALKIN-RANGE-003: old bookings, existing tenant schemas and newly provisioned merchants remain consistent', () => {
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert.match(sql, /public\.platform_admin_reject_walkin/);
  assert.match(sql, /platform_private\.business_templates/);
  assert.match(sql, /runtime_schema|pg_namespace/);
  assert.match(sql, /pg_get_functiondef/);
  assert.match(sql, /ADMIN_WALKIN_WINDOW_CONTRACT_CHANGED/);
  const original = read('supabase/migrations/20261122160000_admin_walkin_conflict_reject.sql');
  assert.match(original, /replacement:=platform_private\.admin_create_duration_booking/);
  assert.match(original, /perform pg_advisory_xact_lock/);
});
