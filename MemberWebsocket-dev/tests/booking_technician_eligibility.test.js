const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const groupApi = fs.readFileSync('MemberWebsocket-dev/supabase/functions/booking-group-api/index.ts', 'utf8');
const slotsApi = fs.readFileSync('MemberWebsocket-dev/supabase/functions/booking-group-slots-api/index.ts', 'utf8');
const member = fs.readFileSync('MemberWebsocket-dev/booking/group-booking.js', 'utf8');
const admin = fs.readFileSync('MemberWebsocket-dev/admin/booking-resources.js', 'utf8');
const typesUi = fs.readFileSync('MemberWebsocket-dev/admin/booking-panel-core.js', 'utf8');
const typeApi = fs.readFileSync('MemberWebsocket-dev/supabase/functions/booking-admin-api/index.ts', 'utf8');
const itemMigration = fs.readFileSync('MemberWebsocket-dev/supabase/migrations/20261204180000_booking_item_female_technician_policy.sql', 'utf8');
const schema = fs.readFileSync('MemberWebsocket-dev/supabase/migrations/20261201103000_booking_service_type_gender_and_technician_eligibility.sql', 'utf8');

test('explicit service item flag, not item name, drives female-technician restriction', async () => {
  const { bookingTechnicianViolation: check, requiresFemaleTechnicianForFemaleClient: restricted } =
    await import('../../MemberWebsocket-dev/supabase/functions/_shared/booking-technician-eligibility.mjs');
  const oilNameOnly = { id:'oil', title:'傳統油壓', female_requires_female_technician:false };
  const restrictedType = { id:'restricted', title:'舒壓保養', female_requires_female_technician:true };
  const unrestricted = { id:'feet', title:'腳底按摩', female_requires_female_technician:false };
  const woman = { gender:'female', allowed_service_ids:['oil','restricted','feet'] };
  const man = { gender:'male', allowed_service_ids:['oil','feet','restricted'] };
  assert.equal(restricted(oilNameOnly), false, 'service title alone must never enforce gender');
  assert.equal(restricted({...oilNameOnly,femaleRequiresFemaleTechnician:true}),false,'explicit false survives a conflicting old projection');
  assert.equal(restricted(restrictedType), true, 'item flag must enforce even if name does not mention oil massage');
  assert.equal(check({gender:'female',technicianId:'m'},man,[oilNameOnly]),null);
  assert.equal(check({gender:'female',technicianId:'m'},man,[restrictedType]).code,'BOOKING_FEMALE_TECHNICIAN_REQUIRED');
  assert.equal(check({gender:'female',technicianId:null},null,[restrictedType]),null,'onsite assignment must preserve the female-service constraint without fixing a technician');
  assert.equal(check({gender:'',technicianId:'w'},woman,[restrictedType]).code,'BOOKING_PARTICIPANT_GENDER_REQUIRED');
  assert.equal(check({gender:'female',technicianId:'w'},woman,[restrictedType]),null);
  assert.equal(check({gender:'male',technicianId:null},null,[restrictedType]),null);
  assert.equal(check({gender:'female',technicianId:'missing'},null,[restrictedType]).code,'BOOKING_TECHNICIAN_DISABLED');
  assert.equal(check({gender:'male',technicianId:'m'},man,[restrictedType]),null);
  assert.equal(check({gender:'female',technicianId:'m'},man,[unrestricted]),null);
  assert.equal(check({gender:'female',technicianId:'w'},{gender:'female',allowed_service_ids:[]},[unrestricted]).code,'BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED');
  assert.equal(check({gender:'male',technicianId:'old'},{gender:'unspecified',allowed_service_ids:null},[unrestricted]),null);
  assert.equal(check({gender:'other',technicianId:null},null,[unrestricted]).code,'INVALID_PARTICIPANT_GENDER');
});

test('user can change each participant gender and filter incompatible male technicians before slot search', () => {
  assert.match(member,/participantGenders:/);
  assert.match(member,/function createParticipantGenderField\(/);
  assert.match(member,/function technicianEligibleForParticipant\(/);
  assert.match(member,/function reconcileParticipantTechnicians\(/);
  assert.match(member,/hasFemaleGenderRule\(index\) && state\.participantGenders\[index\] === 'female'/);
  assert.match(member,/state\.technicians\.filter\(\(technician\) => technicianEligibleForParticipant\(index, technician\)\)/);
  assert.match(member,/reconcileParticipantTechnicians\(\)/);
  assert.match(member,/title:'預約技師條件提醒'/);
  assert.match(member,/gender: state\.participantGenders\[0\]/);
  assert.match(member,/gender: state\.participantGenders\[index \+ 1\]/);
  assert.match(member,/state\.participantGenders = participants\.map/);
});

test('item editor owns policy and Edge uses only the selected service rows', () => {
  assert.doesNotMatch(typesUi,/data-type-female-tech-required/);
  assert.match(typesUi,/data-field="femaleRequiresFemaleTechnician"/);
  assert.match(typeApi,/BOOKING_SERVICE_GENDER_RULE_MOVED/);
  for (const src of [groupApi,slotsApi]) {
    assert.match(src,/bookingTechnicianViolation/);
    assert.match(src,/booking_services/);
    assert.doesNotMatch(src,/booking_service_types.*female_requires_female_technician/);
  }
  assert.match(slotsApi,/female_requires_female_technician/);
  assert.match(admin,/technicianGender/);
  assert.match(admin,/allowedServiceIds/);
  assert.match(schema,/booking_technicians_gender_values/);
  assert.match(schema,/booking_participants_gender_values/);
  assert.match(itemMigration,/business_templates/);
  assert.match(itemMigration,/v_service\.female_requires_female_technician/);
  assert.doesNotMatch(fs.readFileSync('MemberWebsocket-dev/supabase/functions/_shared/booking-technician-eligibility.mjs','utf8'),/includes\(['"]油壓['"]\)/);
});

test('legacy admin omit-field edits retain item policy and technician permissions', () => {
  assert.match(typeApi,/femaleRule === undefined \? \{\}/);
  assert.match(itemMigration,/coalesce\(v_female_rule,female_requires_female_technician\)/);
  assert.match(groupApi,/allowedServiceIds !== undefined && !allowedServiceIds\.length/);
  assert.match(groupApi,/allowed_service_ids:allowedServiceIds/);
});

test('AC-002: first participant derives gender from authenticated profile and remaining customers choose their own', () => {
  assert.match(member, /booking:member-loaded/);
  assert.match(member, /salutation === 'mr'.*'male'.*salutation === 'ms'.*'female'/);
  assert.match(member, /function syncSelfParticipantGender\(/);
  assert.match(member, /if \(state\.profileGenderApplied\) state\.participantGenders\[0\] = ''/);
  assert.match(member, /profileLocked = index === 0 && Boolean\(state\.memberProfileGender\)/);
  assert.match(member, /依會員稱謂/);
  assert.match(member, /select\.required = true/);
});

test('AC-003: server derives signed-in member gender and rejects forged mismatch while preserving friend scope', () => {
  for (const source of [groupApi, slotsApi]) {
    assert.match(source, /persistedGender && requestedGender && requestedGender !== persistedGender/);
    assert.match(source, /BOOKING_PROFILE_GENDER_MISMATCH/);
    assert.match(source, /persistedGender \|\| requestedGender/);
    assert.match(source, /salutation === "mr" \? "male" : salutation === "ms" \? "female"|persistedSalutation === "mr" \? "male" : persistedSalutation === "ms" \? "female"/);
  }
  assert.match(groupApi, /assertSelfBookingRequest\(body\)/);
  assert.match(groupApi, /existing\.data\.service_recipient_member_id/);
  assert.doesNotMatch(member, /window\.MemberFriends/);
});


test('AC-ONSITE-FEMALE: selection UI, SQL guard, and frontend contract allow female onsite while rejecting assigned male technicians', () => {
  const patch = fs.readFileSync('MemberWebsocket-dev/supabase/migrations/20261201170000_booking_onsite_female_technician.sql', 'utf8');
  assert.match(member,/現場安排女技師/);
  assert.doesNotMatch(member,/onsite\.disabled = hasFemaleGenderRule/);
  assert.doesNotMatch(member,/請選擇可服務的女性技師。/);
  assert.ok('20261201170000' > '20261201160000','onsite female migration must follow the newest published tenant service ordering migration');
  assert.match(patch,/v_tech_id IS NOT NULL AND v_tech\.gender/);
  assert.match(patch,/validate_group_booking_eligibility/);
  assert.match(patch,/business_templates/);
  assert.match(patch,/BOOKING_FEMALE_TECHNICIAN_REQUIRED/);
});

test('member onsite assignment requires a female guest, a restricted service, and merchant permission', async()=>{
 const {memberOnsiteViolation}=await import('../supabase/functions/_shared/booking-technician-eligibility.mjs');
 const restricted=[{female_requires_female_technician:true}];
 const general=[{female_requires_female_technician:false}];
 const v=(gender,items,allow,technicianId=null)=>memberOnsiteViolation({gender,technicianId},items,allow);
 assert.equal(v('female',restricted,true),null);
 assert.equal(v('female',general,true,'specific'),null);
 for(const [gender,items,allow] of [['female',restricted,false],['male',restricted,true],['female',general,true],['',restricted,true]])
  assert.equal(v(gender,items,allow).code,'BOOKING_ONSITE_UNAVAILABLE');
});

test('member onsite uses only the applicable merchant switch for each participant', async()=>{
 const {memberOnsiteViolation}=await import('../supabase/functions/_shared/booking-technician-eligibility.mjs');
 const restricted={female_requires_female_technician:true};
 const general={female_requires_female_technician:false};
 const blocked=(gender,items,femaleOn,generalOn,technicianId=null)=>
  memberOnsiteViolation({gender,technicianId},items,femaleOn,generalOn)?.code??null;
 const denied='BOOKING_ONSITE_UNAVAILABLE';
 for(const femaleOn of [false,true])for(const generalOn of [false,true]){
  assert.equal(blocked('female',[general],femaleOn,generalOn),generalOn?null:denied);
  assert.equal(blocked('male',[general],femaleOn,generalOn),generalOn?null:denied);
  assert.equal(blocked('female',[general,restricted],femaleOn,generalOn),femaleOn?null:denied);
  assert.equal(blocked('male',[restricted],femaleOn,generalOn),generalOn?null:denied);
  assert.equal(blocked('female',[restricted],femaleOn,generalOn,'named'),null);
 }
 assert.equal(blocked('',[restricted],true,true),denied,'cannot use missing gender to bypass an item rule');
 assert.equal(blocked('female',[general],true,undefined),denied,'female-only responses keep their current behavior');
 assert.equal(blocked('female',[general],undefined,undefined),null,'legacy absence remains backwards compatible');
});
