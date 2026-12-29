const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'supabase/migrations/20261029194400_admin_phone_overlapping_booking.sql'), 'utf8');
const api = fs.readFileSync(path.join(root, 'supabase/functions/booking-api/index.ts'), 'utf8');
const optionalPhoneSql = fs.readFileSync(path.join(root, 'supabase/migrations/20261109090500_admin_booking_optional_contact_phone.sql'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'admin/booking-panel-core.js'), 'utf8');
const groupSlots = fs.readFileSync(path.join(root, 'supabase/functions/booking-group-slots-api/index.ts'), 'utf8');
const memberUi = fs.readFileSync(path.join(root, 'booking/app.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'admin/booking-panel.css'), 'utf8');

test('AC-001: phone booking is admin-only, validates identity and idempotency', () => {
  assert.match(api, /await authorizeAdmin\(supabase, identity\)/);
  assert.match(api, /action === "admin\.booking\.phone\.create"/);
  assert.match(api, /adminCreatePhoneBooking\(supabase, identity, body\)/);
  assert.match(sql, /from public\.admins[\s\S]*?role\s*=\s*'admin'[\s\S]*?status\s*=\s*'active'/i);
  assert.match(sql, /p_request_id.*PHONE-/s);
  assert.match(sql, /REQUEST_ID_CONFLICT/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /revoke all on function public\.admin_create_phone_booking_request/i);
  assert.match(sql, /grant execute on function public\.admin_create_phone_booking_request[\s\S]*?to service_role/i);
});

test('AC-002: admin phone booking rejects occupied time until cancellation', () => {
  assert.match(sql, /create trigger bookings_phone_no_overlap/i);
  assert.match(sql, /booking_guard_phone_time_conflict/);
  assert.match(sql, /pg_advisory_xact_lock\(hashtextextended\(new.booking_date::text,0\)\)/);
  assert.match(sql, /old_booking.status in \('pending','confirmed'\)/);
  assert.match(sql, /old_booking.start_at < v_end/);
  assert.match(sql, /old_booking.end_at > v_start/);
  assert.match(sql, /PHONE_BOOKING_CONFLICT/);
  assert.match(sql, /BOOKING_SLOT_TAKEN/);
  assert.doesNotMatch(sql, /drop constraint.*bookings_no_active_technician_overlap/i);
  assert.doesNotMatch(sql, /p_allow_overlap|BOOKING_OVERLAP_ACK_REQUIRED/i);
  assert.match(sql, /booking_slot_fits/);
  assert.match(sql, /booking_items/);
  assert.match(sql, /booking_participant_items/);
  assert.match(api, /admin\.booking\.phone\.create/);
  assert.match(api, /請先取消原預約/);
  assert.doesNotMatch(api, /p_allow_overlap|body.allowOverlap/);
  assert.match(ui, /id="bookingAdminPhoneCreateButton"[^>]*>登記預約<\/button>/);
  assert.match(ui, /bookingRequest\('admin\.booking\.phone\.slots'/);
  assert.match(ui, /data-phone-slot-grid/);
  assert.match(ui, /button\.disabled = slot\.available !== true/);
  assert.match(ui, /請先取消原預約/);
  assert.doesNotMatch(ui, /allowOverlap: true|data-phone-overlap/);
});

test('AC-003: non-member phone booking cannot enter member settlement or benefit flows', () => {
  assert.match(sql, /member_id.*null/i);
  assert.match(ui, /isPhoneBooking/);
  assert.match(ui, /booking\.bookingSource === 'phone'/);
  assert.match(api, /bookingSource:.*PHONE-/);
  assert.match(sql, /BOOKING_PHONE_CREATED/);
  assert.match(sql, /platform_private\.business_templates/);
  assert.match(sql, /platform_private\.business_sql/);
});

test('AC-005: phone reservation uses member-equivalent service duration and grey server slots', () => {
  assert.match(api, /async function adminPhoneSlots/);
  assert.match(api, /generateSlots\(supabase/);
  assert.match(api, /storeServiceMinutes = Number\(items\.find/);
  assert.match(api, /unavailableReason: overlap \? "occupied"/);
  assert.match(ui, /data-phone-service-picker/);
  assert.match(ui, /data-phone-selected-list/);
  assert.match(ui, /data-phone-duration/);
  assert.match(ui, /total !== itemMinutes\(\) \+ store/);
  assert.match(ui, /isPhoneBooking\(booking\) \? booking\.totalDurationMinutes/);
  assert.match(ui, /selectedItems\(\)/);
  assert.match(css, /\.booking-phone-slot:disabled/);
});

test('AC-006: member single and group availability include active phone reservations', () => {
  assert.match(api, /\.in\("status", \["pending", "confirmed"\]\)/);
  assert.match(api, /const occupied = \(bookings\.data \|\| \[\]\)/);
  assert.match(memberUi, /if \(slot\.available !== true\) continue/);
  assert.match(groupSlots, /\.like\("request_id", "PHONE-%"\)/);
  assert.match(groupSlots, /const phoneOverlap = phoneOccupied\.some/);
  assert.match(groupSlots, /available: !primaryOverlap && !assignmentOverlap && !phoneOverlap && !technicianAway && !passed/);
});

test('AC-004: browser source stays syntactically valid', () => {
  assert.doesNotThrow(() => execFileSync(process.execPath, ['--check', path.join(root, 'admin/booking-panel-core.js')]));
});

test('AC-007: counter registration does not request or require a customer phone', () => {
  assert.match(ui, /bookingAdminCrudModalTitle\.textContent = '登記預約'/);
  assert.doesNotMatch(ui, /data-phone-number/);
  assert.doesNotMatch(ui, /contactPhone:\s*form\.querySelector/);
  assert.match(ui, /contactSurname: form\.querySelector/);
  assert.match(ui, /contactSalutation: form\.querySelector/);
  assert.match(ui, /bookingRequest\('admin\.booking\.phone\.create'/);
  assert.match(api, /const phone = asText\(body\.contactPhone, 35\)/);
  assert.match(api, /\(phone && !\/\^\\\+\?\[0-9\(\) -\]\{8,25\}\$\/\.test\(phone\)\)/);
  assert.match(api, /p_contact_phone: phone \|\| null/);
  assert.match(optionalPhoneSql, /v_phone text := nullif\(regexp_replace/);
  assert.match(optionalPhoneSql, /v_phone is not null and v_phone !~/);
  assert.match(optionalPhoneSql, /platform_private\.business_templates/);
  assert.match(optionalPhoneSql, /pg_get_functiondef\(v_tenant_signature::regprocedure\)/);
  assert.match(optionalPhoneSql, /execute v_tenant_updated/);
  assert.match(optionalPhoneSql, /TENANT_ADMIN_BOOKING_PHONE_CONTRACT_CHANGED/);
  assert.doesNotMatch(optionalPhoneSql, /execute platform_private\.business_sql\(v_updated, v_schema\)/);
  assert.match(optionalPhoneSql, /ADMIN_BOOKING_PHONE_CONTRACT_CHANGED/);
  assert.doesNotMatch(optionalPhoneSql, /drop column|truncate table|delete from public\.bookings/i);
});

test('AC-ADMIN-REGISTER-004: roster phone actions use scoped write and authoritative booking previews', () => {
  const phoneWrite=api.slice(api.indexOf('async function adminCreatePhoneBooking('),api.indexOf('async function adminBookings('));
  const phoneRead=api.slice(api.indexOf('async function adminPhoneSlots('),api.indexOf('async function audit('));
  assert.match(phoneRead,/bookingSettings\(supabase\)/);
  assert.match(phoneRead,/adminPhoneRosterSlots\(supabase, body, settings\)/);
  assert.match(phoneWrite,/body\.participants !== undefined/);
  assert.match(phoneWrite,/supabase\.rpc\("admin_create_roster_phone_booking"/);
  assert.match(phoneWrite,/p_participants:\s*participants/);
  assert.match(phoneWrite,/supabase\.rpc\("admin_create_phone_booking_request"/);
  assert.doesNotMatch(phoneWrite,/body\.(?:tenantId|technicianHoursEnabled|memberId|sendLine)/);
});

test('AC-ADMIN-REGISTER-004: roster input preserves people without accepting a fake member or implicit onsite selection', async () => {
  const {normalizeAdminPhoneRosterPeople}=await import('../supabase/functions/_shared/admin-phone-roster.mjs');
  const tech='d9ae7432-2029-4fc5-b790-045ebff97613';
  const svc='78b960ed-9719-46cb-a872-fce7048e8700';
  const item={serviceId:svc,quantity:1};
  const first={gender:'male',technicianId:tech,items:[item],durationMinutes:999,memberId:tech};
  const second={gender:'female',technicianId:null,items:[item]};
  const read=(participants,primary=tech,max=2)=>normalizeAdminPhoneRosterPeople(participants,{primary,required:true,max,salutation:'mr'});
  assert.deepEqual(read([first,second]),{participants:[
   {gender:'male',technicianId:tech,items:[item]},second
  ]});
  assert.equal(read([{gender:'male',items:[item]}]).code,'BOOKING_TECHNICIAN_REQUIRED');
  assert.equal(read([{...first,gender:'female'}]).code,'BOOKING_PROFILE_GENDER_MISMATCH');
  assert.equal(read([first,first]).code,'DUPLICATE_PARTICIPANT_TECHNICIAN');
  assert.equal(read([{...first,technicianId:null}]).code,'BOOKING_PRIMARY_TECHNICIAN_REQUIRED');
  assert.equal(read([{...first,items:[item,item]}]).code,'DUPLICATE_BOOKING_SERVICE');
  assert.equal(read([{...first,items:[{...item,quantity:2}]}]).code,'PHONE_BOOKING_SINGLE_SERVICE_QUANTITY');
  assert.equal(read([first,second,second]).code,'INVALID_PARTY_SIZE');
});

test('AC505-074: manual phone quotes select the actual alternate designation without changing member policy', async () => {
  const {normalizeAdminPhoneRosterPeople,adminPhoneRosterSlotPolicy}=await import('../supabase/functions/_shared/admin-phone-roster.mjs');
  const a='00000000-0000-4000-8000-000000000001',b='00000000-0000-4000-8000-000000000002';
  const c='00000000-0000-4000-8000-000000000003',svc='00000000-0000-4000-8000-000000000004';
  const people=[{gender:'male',technicianId:c,items:[{serviceId:svc,quantity:1}]},
    {gender:'female',technicianId:b,items:[{serviceId:svc,quantity:1}]}];
  const parsed=normalizeAdminPhoneRosterPeople(people,{primary:a,primaryIds:[a,b],required:true,max:2,salutation:'mr'});
  assert.deepEqual(parsed,{participants:people});
  const settings={primary_technician_id:a,primary_technician_ids:[a,b],require_primary_technician:true};
  assert.deepEqual(adminPhoneRosterSlotPolicy(settings,parsed.participants),{
    cfg:{...settings,primary_technician_id:b,primary_technician_ids:[b]},primaryId:b,
  });
  assert.deepEqual(settings,{primary_technician_id:a,primary_technician_ids:[a,b],require_primary_technician:true});
  assert.equal(normalizeAdminPhoneRosterPeople([people[0]],{primary:a,primaryIds:[a,b],required:true,max:2,salutation:'mr'}).code,'BOOKING_PRIMARY_TECHNICIAN_REQUIRED');
  assert.equal(normalizeAdminPhoneRosterPeople(people,{primary:a,required:true,max:2,salutation:'mr'}).code,'BOOKING_PRIMARY_TECHNICIAN_REQUIRED');
  const phoneRead=api.slice(api.indexOf('function adminPhoneRosterPeople('),api.indexOf('async function adminPhoneSlots('));
  assert.match(phoneRead,/primaryIds: settings\.primary_technician_ids/);
  assert.match(phoneRead,/const slotPolicy=adminPhoneRosterSlotPolicy\(settings,participants\)/);
  assert.match(phoneRead,/cfg: slotPolicy\.cfg, staffParticipants, activeTechnicians, duration, primaryId: slotPolicy\.primaryId/);
});
