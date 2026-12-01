const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const sharedPath = 'MemberWebsocket-dev/supabase/functions/_shared/booking-technician-eligibility.mjs';
const groupApi = fs.readFileSync('MemberWebsocket-dev/supabase/functions/booking-group-api/index.ts', 'utf8');
const slotsApi = fs.readFileSync('MemberWebsocket-dev/supabase/functions/booking-group-slots-api/index.ts', 'utf8');
const member = fs.readFileSync('MemberWebsocket-dev/booking/group-booking.js', 'utf8');
const admin = fs.readFileSync('MemberWebsocket-dev/admin/booking-resources.js', 'utf8');

test('female oil massage and per-technician service eligibility', async () => {
  const { bookingTechnicianViolation: check, isOilMassageService } = await import('../../MemberWebsocket-dev/supabase/functions/_shared/booking-technician-eligibility.mjs');
  const oil = { id: 'oil', title: '芳香油壓 90 分' };
  const oilType = { id: 'oil-type', title: '全身舒壓', service_type: '油壓' };
  const feet = { id: 'feet', title: '腳底按摩' };
  const woman = { gender: 'female', allowed_service_ids: ['oil', 'oil-type', 'feet'] };
  const man = { gender: 'male', allowed_service_ids: ['oil', 'feet'] };
  assert.equal(isOilMassageService(oil), true);
  assert.equal(isOilMassageService(oilType), true);
  assert.equal(isOilMassageService(feet), false);
  assert.equal(check({gender:'female',technicianId:'m'}, man, [oil]).code, 'BOOKING_FEMALE_OIL_TECHNICIAN_REQUIRED');
  assert.equal(check({gender:'female',technicianId:null}, null, [oil]).code, 'BOOKING_FEMALE_OIL_TECHNICIAN_REQUIRED');
  assert.equal(check({gender:'',technicianId:'f'}, woman, [oil]).code, 'BOOKING_PARTICIPANT_GENDER_REQUIRED');
  assert.equal(check({gender:'female',technicianId:'f'}, woman, [oil]), null);
  assert.equal(check({gender:'male',technicianId:'m'}, man, [oil]), null);
  assert.equal(check({gender:'female',technicianId:'m'}, man, [feet]), null);
  assert.equal(check({gender:'male',technicianId:'m'}, man, [oilType]).code, 'BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED');
  assert.equal(check({gender:'female',technicianId:'f'}, {gender:'female',allowed_service_ids:[]}, [feet]).code, 'BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED');
  assert.equal(check({gender:'male',technicianId:'old'}, {gender:'unspecified',allowed_service_ids:null}, [feet]), null);
  assert.equal(check({gender:'unknown',technicianId:null}, null, [feet]).code, 'INVALID_PARTICIPANT_GENDER');
});
test('slot and create endpoints share eligibility rules, both surfaces render gender and capabilities', () => {
  for (const source of [groupApi, slotsApi]) {
    assert.match(source, /bookingTechnicianViolation/);
    assert.match(source, /BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED|violation\.code/);
  }
  assert.match(groupApi, /gender:p\.gender/);
  assert.match(groupApi, /gender:p\.gender/);
  assert.match(groupApi, /allowedServiceIds/);
  assert.match(member, /participantGenders/);
  assert.match(member, /function createParticipantGenderField/);
  assert.match(admin, /technicianGender/);
  assert.match(admin, /allowedServiceIds/);
});
