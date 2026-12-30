const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('AC467-006: birthday parser distinguishes omitted dates, recurring leap days and valid legacy dates', () => {
  const window = { addEventListener() {} };
  require('node:vm').runInNewContext(read('member/profile-birthday-edit.js'), {window});
  const {normalize, format} = window.MemberBirthday;
  for (const empty of [null, undefined, '']) assert.equal(normalize(empty), '');
  for (const input of ['02-29', '2000-02-29']) {
    assert.equal(normalize(input), '02-29');
    assert.equal(format(input), '2月29日');
  }
  for (const invalid of ['2-29', '02-', '-29', '00-20', '13-05', '04-31', '02-30', '12-00',
    '0004-02-29', '1899-02-28', '1900-02-29', '9999-01-01']) assert.equal(normalize(invalid), null, invalid);
});

test('member profile editors use the shared session broker instead of delayed polling', () => {
  const system = read('member-system.js');
  const profile = read('member/profile-extension.js');
  const birthday = read('member/profile-birthday-edit.js');

  assert.match(system, /const sessions = new Map\(\)/);
  assert.match(system, /sessions\.set\(surface/);
  assert.match(system, /function getSession\(surface\)/);
  assert.match(profile, /getSession\('member'\)/);
  assert.match(profile, /system\.request\(config, 'member', idToken, action, payload\)/);
  assert.match(birthday, /system\.getSession\('member'\)/);
  assert.match(birthday, /system\.request\(session\.config, 'member', session\.idToken, action, payload\)/);
  assert.doesNotMatch(profile, /scheduleProfileSync|fetchCurrentProfile\(16\)|wait\(350\)/);
  assert.doesNotMatch(profile, /fetch\(/);
  assert.doesNotMatch(birthday, /fetch\(/);
});

test('member card renders honorific from the primary profile source', () => {
  const app = read('member/app.js');
  const profile = read('member/profile-extension.js');
  assert.match(app, /memberHonorificName/);
  assert.match(app, /salutation === 'mr' \? '先生' : salutation === 'ms' \? '小姐'/);
  assert.match(app, /member-profile-ready/);
  assert.match(profile, /window\.addEventListener\('member-profile-ready'/);
});


test('member bootstrap and profile save use the dedicated profile API', () => {
  const system = read('member-system.js');
  const html = read('member/index.html');

  assert.match(system, /clientType === 'member' && \(action === 'user\.member\.bootstrap' \|\| action === 'user\.member\.monthly-tier-benefits' \|\| action === 'user\.member\.profile\.save' \|\| action === 'user\.member\.phone\.send' \|\| action === 'user\.member\.terms\.accept' \|\| action === 'user\.member\.card\.open' \|\| action === 'user\.member\.invitation\.claim' \|\| action === 'user\.member\.oa\.check'\)/);
  assert.match(system, /\/functions\/v1\/member-profile-api/);
  assert.match(html, /member-system\.js\?v=[^"'\\s>]+/);
});

test('profile edit actions use independent partial updates through the shared transport', () => {
  const profile = read('member/profile-extension.js');
  const birthday = read('member/profile-birthday-edit.js');
  const api = read('supabase/functions/member-profile-api/index.ts');

  assert.match(profile, /saveProfilePayload\(\{ surname, salutation \}\)/);
  assert.match(profile, /MemberPhone\?\.compose\(valueOf\('phoneEditCountryCode'\), valueOf\('phoneEditInput'\)\)/);
  assert.match(profile, /saveProfilePayload\(\{ phone, \.\.\.\(required \? \{ otpCode \} : \{\}\) \}\)/);
  assert.match(profile, /phoneOtpSentTo !== phone/);
  assert.match(api, /await verifyPhoneOtp\(phone, asText\(body\.otpCode, 20\)\)/);
  assert.match(birthday, /requestProfile\('user\.member\.profile\.save', \{ birthday \}\)/);
  assert.match(profile, /member-profile-updated/);
  assert.match(birthday, /member-profile-updated/);
  assert.match(api, /const hasBirthday = Object\.prototype\.hasOwnProperty\.call\(body, "birthday"\)/);
  assert.match(api, /const hasPhone = Object\.prototype\.hasOwnProperty\.call\(body, "phone"\)/);
  assert.match(api, /const hasSurname = Object\.prototype\.hasOwnProperty\.call\(body, "surname"\)/);
  assert.match(api, /const hasSalutation = Object\.prototype\.hasOwnProperty\.call\(body, "salutation"\)/);
});

test('profile editors do not inspect LIFF credentials directly', () => {
  const profile = read('member/profile-extension.js');
  const birthday = read('member/profile-birthday-edit.js');

  for (const source of [profile, birthday]) {
    assert.doesNotMatch(source, /getIDToken|window\.liff|liff\.getIDToken/);
    assert.match(source, /MemberSystem/);
  }
});

test('member modal automation waits for real UI transitions and keeps safe diagnostics visible', () => {
  const qa = read('user-test-control.js');
  const birthday = read('member/profile-birthday-edit.js');

  assert.match(qa, /async function waitForModalState\(modal, shouldBeOpen, timeoutMs\)/);
  assert.match(qa, /const opened = await waitForModalState\(modal, true, 1500\)/);
  assert.doesNotMatch(qa, /open\.click\(\);\s*await wait\(60\)/);
  assert.match(qa, /const sensitiveScalar = blocked\.test\(key\)/);

  const openFunction = birthday.slice(
    birthday.indexOf('async function openBirthdayModal'),
    birthday.indexOf('function closeBirthdayModal')
  );
  assert.ok(openFunction.indexOf("modal.classList.remove('hidden')") < openFunction.indexOf('const profile = await ensureCurrentProfile()'));
  assert.match(openFunction, /if \(!modal\.classList\.contains\('hidden'\)\) document\.getElementById\('birthdayEditMonth'\)\?\.focus\(\)/);
});


test('AC-PROFILE-001 through 006: one shared edit, explanation, deadline and atomic guarded API', () => {
  const html = read('member/index.html');
  const frontend = read('member/profile-unified-edit.js');
  const api = read('supabase/functions/member-profile-api/index.ts');
  const legacy = read('supabase/functions/api/index.ts');
  const sql = read('supabase/migrations/20261201180500_member_profile_14_day_confirmation.sql');

  for (const id of ['editAllProfileButton','allProfileSurname','allProfileSalutation','allProfileBirthday',
    'allProfileCountryCode','allProfilePhone','allProfileReason','allProfileVerification','saveAllProfileEditButton']) {
    assert.match(html, new RegExp('id="' + id + '"'));
  }
  assert.match(html, /profile-unified-edit\.js\?v=/);
  assert.match(frontend, /user\.member\.profile\.save/);
  assert.match(frontend, /surname, salutation, birthday, phone, reason/);
  assert.match(frontend, /phoneChanged && profile\.phoneVerificationRequired === true/);
  assert.match(frontend, /member-profile-updated/);
  assert.match(frontend, /profileNextEditableAt/);
  assert.match(api, /profileLastConfirmedAt: profileLastConfirmedAt\(member\)/);
  assert.match(api, /profileNextEditableAt: profileNextEditableAt\(member\)/);
  assert.match(api, /supabase\.rpc\("member_save_confirmed_profile"/);
  assert.match(api, /if \(changed\) ensureProfileEditable\(member\)/);
  assert.doesNotMatch(api, /PHONE_CHANGE_SEPARATE/);
  assert.match(legacy, /MEMBER_PROFILE_CONFIRMATION_REQUIRED/);
  assert.match(sql, /INTERVAL '14 days'/);
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /PROFILE_REASON_REQUIRED/);
  assert.match(sql, /profile_confirmed_at = v_now/);
  assert.match(sql, /platform_private\.business_sql/);
  assert.match(sql, /confirmationCooldownDays/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.member_save_confirmed_profile/);
});

test('R3 native profile adapter sits before real profile sends and saves',()=>{
  const source=read('member/profile-unified-edit.js');
  assert.match(source,/window\.MemberNativeProfilePractice\s*=/);
  const send=source.slice(source.indexOf('async function sendCode()'),source.indexOf('async function save(event)'));
  const save=source.slice(source.indexOf('async function save(event)'),source.indexOf("window.addEventListener('DOMContentLoaded'"));
  assert.ok(send.indexOf('practice.otpSentTo')>=0&&send.indexOf('practice.otpSentTo')<send.indexOf("request('user.member.phone.send'"));
  assert.ok(save.indexOf('practice.completed')>=0&&save.indexOf('practice.completed')<save.indexOf("request('user.member.profile.save'"));
});
