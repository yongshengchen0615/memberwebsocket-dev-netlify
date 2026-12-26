const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('./helpers/edge-test-fs.cjs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('member join and edit phone fields share country-code E.164 composition', () => {
  const html = read('member/index.html');
  const app = read('member/app.js');
  const profile = read('member/profile-extension.js');
  const helper = read('member/member-phone.js');

  assert.match(html, /id="profileCountryCode"/);
  assert.match(html, /id="phoneEditCountryCode"/);
  assert.match(html, /value="\+886">台灣 \+886/);
  assert.match(app, /MemberPhone\?\.compose\(els\.profileCountryCode\.value, els\.profilePhone\.value\)/);
  assert.match(profile, /MemberPhone\?\.compose\(valueOf\('phoneEditCountryCode'\), valueOf\('phoneEditInput'\)\)/);

  const sandbox = { window: {} };
  vm.runInNewContext(helper, sandbox);
  const phone = sandbox.window.MemberPhone;
  assert.equal(phone.compose('+886', '0912-345-678'), '+886912345678');
  assert.equal(phone.compose('+81', '090-1234-5678'), '+819012345678');
  assert.equal(phone.compose('+1', '415-555-2671'), '+14155552671');
  assert.equal(phone.compose('+886', '09AB-345'), '');
  assert.equal(phone.compose('+886', '111111111'), '');
  assert.equal(phone.compose('+886', '011111111'), '');
  assert.equal(phone.isValidPhone('+886912345678'), true);
  assert.equal(phone.isValidPhone('+886111111111'), false);
  assert.deepEqual(
    JSON.parse(JSON.stringify(phone.split('+886912345678'))),
    { countryCode: '+886', localNumber: '0912345678' },
  );
});

test('server rejects implausible phones and booking creation never sends client-originated LINE chat', () => {
  const api = read('supabase/functions/member-profile-api/index.ts');
  const bookingCommon = read('booking/common.js');
  const bookingApp = read('booking/app.js');

  assert.match(api, /function isValidPhone/);
  assert.match(api, /value\.startsWith\("\+886"\)/);
  assert.match(api, /if \(hasPhone && !isValidPhone\(phone\)\)/);
  assert.match(bookingCommon, /async function sendMemberChatMessage\(message\)/);
  assert.doesNotMatch(bookingApp, /sendBookingMemberChatMessage|bookingMemberChatText/);
  assert.match(bookingApp, /預約已送出，整段服務時間已保留，等待管理端確認。/);
});

test('snapshot receipt retains the shared LINE sender without re-enabling member booking self-send', async () => {
  const common = read('booking/common.js');
  const receipt = read('booking/booking-receipt.js');
  const sent = [];
  const sandbox = { window: {
    liff: { isInClient: () => true, sendMessages: async (messages) => { sent.push(messages); } },
  }, document: {}, console };
  vm.runInNewContext(common, sandbox, { filename: 'booking/common.js' });
  assert.equal(typeof sandbox.window.BookingSystem.sendMemberChatMessage, 'function');
  const result = await sandbox.window.BookingSystem.sendMemberChatMessage('快照已送出');
  assert.equal(result.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0].text, '快照已送出');
  assert.match(receipt, /const sender = window\.BookingSystem\?\.sendMemberChatMessage/);
  assert.doesNotMatch(read('booking/app.js'), /sendBookingMemberChatMessage|bookingMemberChatText/);

  sandbox.window.liff.isInClient = () => false;
  const browserResult = await sandbox.window.BookingSystem.sendMemberChatMessage('快照已送出');
  assert.equal(browserResult.sent, false);
  assert.equal(browserResult.reason, 'not_in_line_chat');
  assert.equal(sent.length, 1);
});

test('AC898-004: region indicator and validation reflect server policy without altering an old stored phone', () => {
  const sandbox = {window:{}};
  vm.runInNewContext(read('member/member-phone.js'), sandbox);
  const phone = sandbox.window.MemberPhone;
  const options=phone.COUNTRY_CODES.map(([value,textContent])=>({value,textContent}));
  const select={value:'+81',options};
  const allowed=['+886','+86','+852','+853','+65','+60'];
  phone.markSmsRegions(select,true,allowed);
  assert.equal(select.value,'+81','existing selection cannot be silently replaced');
  assert.match(options.find(o=>o.value==='+81').textContent,/未開放簡訊/);
  assert.equal(options.find(o=>o.value==='+60').textContent,'馬來西亞 +60');
  phone.markSmsRegions(select,true,['+886']);
  assert.match(options.find(o=>o.value==='+60').textContent,/未開放簡訊/);
  phone.markSmsRegions(select,false,[]);
  assert.equal(options.find(o=>o.value==='+81').textContent,'日本 +81');
  const examples=[['+886','0912-345-678','+886912345678'],['+86','13812345678','+8613812345678'],
    ['+852','6123 4567','+85261234567'],['+853','6123 4567','+85361234567'],
    ['+65','8123 4567','+6581234567'],['+60','012-3456789','+60123456789'],['+60','011-12345678','+601112345678'],['+60','0159-1234567','+601591234567']];
  for(const [code,local,canonical] of examples){
    assert.equal(phone.compose(code,local),canonical);
    assert.equal(phone.smsValidationMessage(canonical,allowed),'');
    const roundtrip=phone.split(canonical);
    assert.equal(phone.compose(roundtrip.countryCode,roundtrip.localNumber),canonical);
  }
  for(const invalid of ['+886223456789','+861012345678','+85221234567','+85328123456','+6561234567','+60312345678','+60111234567','+60159123456','+601546012345'])
    assert.match(phone.smsValidationMessage(invalid,allowed),/手機號碼/);
  assert.match(phone.smsValidationMessage('+819012345678',allowed),/尚未開放/);
  assert.equal(phone.smsValidationMessage('+819012345678',undefined),'','older response stays server-validated');
  assert.equal(phone.normalizeStored('+819012345678'),'+819012345678','existing stored contact does not get rewritten');
});
