const {spotlight}=require('./native-spotlight.cjs');
const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
let server, base;
const fixtureScript = String.raw`
(() => {
  const locked = new URL(location.href).searchParams.has('locked');
  const profile = {
    surname: '林', salutation: 'mr', birthday: '1991-06-15', phone: '+886912345678',
    profileComplete: true, membershipRequired: false, phoneVerificationRequired: true,
    lineUserId:'QA-PROFILE-IDENTITY',memberCode:'QA-PROFILE-CODE',status:'active',
    profileNextEditableAt: locked ? new Date(Date.now() + 5 * 86400000).toISOString()
      : '2025-01-01T00:00:00Z'
  };
  if(new URL(location.href).searchParams.has('regions')) profile.phoneVerificationCountryCodes=['+886','+86','+852','+853','+65','+60'];
  if (new URL(location.href).searchParams.has('withoutMacau')) profile.phoneVerificationCountryCodes=['+886','+86','+852','+65','+60'];
  if (new URL(location.href).searchParams.has('legacy')) {
    profile.phone = new URL(location.href).searchParams.has('otherPrefix') ? '+393331234567' : '+819012345678';
    profile.phoneVerified = true;
    if (new URL(location.href).searchParams.has('blankBirthday')) profile.birthday = '';
    profile.phoneVerificationRequired = !new URL(location.href).searchParams.has('noOtp');
    profile.phoneVerificationCountryCodes = ['+886'];
  }
  if (new URL(location.href).searchParams.has('cachedPhone')) {
    // The pre-457 helper knows +81 but cannot inspect a six-region select.
    const { splitForSelect, ...oldPhone } = window.MemberPhone;
    window.MemberPhone = Object.freeze(oldPhone);
  }
  if (new URL(location.href).searchParams.has('oldShell')) {
    // Cached pre-457 markup had the full region list and no legacy-phone controls.
    document.getElementById('allProfileLegacyContact')?.remove();
    document.getElementById('allProfilePhoneFields')?.removeAttribute('id');
    for (const id of ['phoneEditCountryCode','profileCountryCode']) {
      document.getElementById(id).replaceChildren(...window.MemberPhone.COUNTRY_CODES.map(([code,label]) => new Option(label, code)));
    }
  }
  window.memberQaCalls = [];
  window.MemberSystem = {
    getSession: () => ({ config: {business:'fixture-shop'}, idToken: 'synthetic-browser-only' }),
    request: async (_config, _client, _token, action, payload = {}) => {
      window.memberQaCalls.push({ action, payload });
      if(action==='member.friend.list')return {friends:[{memberCode:'QA-FRIEND',displayName:'正常好友',status:'accepted'}]};
      if (action === 'user.member.bootstrap') return { profile: { ...profile } };
      if (action === 'user.member.phone.send') return { sent: true, retryAfterSeconds: 120 };
      if (action === 'user.member.profile.save') {
        Object.assign(profile, {
          surname: payload.surname, salutation: payload.salutation,
          birthday: payload.birthday, phone: payload.phone,
          profileNextEditableAt: new Date(Date.now() + 14 * 86400000).toISOString()
        });
        return { profile: { ...profile } };
      }
      throw new Error('Unexpected member action: ' + action);
    }
  };
  window.addEventListener('DOMContentLoaded', () => {
    document.getElementById('loadingView')?.classList.add('hidden');
    document.getElementById('memberView')?.classList.remove('hidden');
    window.dispatchEvent(new CustomEvent('member-profile-ready', { detail: { profile: { ...profile } } }));
  });
})();
`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const parsed=new URL(req.url,'http://localhost');const pathname=parsed.pathname;
    if (pathname === '/member/' || pathname === '/member/index.html') {
      let html = fs.readFileSync(path.join(root, 'member/index.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      html = html.replace('</body>',
        '<script src="/member/member-phone.js"></script>' +
        (parsed.searchParams.has('legacy') ? '<script src="/member/profile-extension.js"></script>' : '') +
        '<script src="/member/profile-birthday-edit.js"></script>' +
        '<script src="/member/profile-unified-edit.js"></script>' +
        '<script src="/profile-fixture.js"></script>'+(parsed.searchParams.has('nativeEntry')?'<script src="/member/member-friends.js"></script><script src="/user-practice.js"></script><script src="/user-tour.js"></script>':'')+'</body>');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(html);
      return;
    }
    if (pathname === '/profile-fixture.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript' });
      res.end(fixtureScript);
      return;
    }
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404); res.end(); return;
    }
    res.writeHead(200, { 'Content-Type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/plain' });
    res.end(fs.readFileSync(file));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

test('AC467-004: legacy date is unchanged on open, a partial edit is blocked and clearing is explicit', async ({page})=>{
  await page.route('https://**', route=>route.abort());
  await page.goto(base+'/member/');
  const open = page.locator('#editAllProfileButton'), save = page.locator('#saveAllProfileEditButton');
  const month = page.locator('#allProfileBirthdayMonth'), day = page.locator('#allProfileBirthdayDay');
  const writes = () => page.evaluate(()=>window.memberQaCalls.filter(c=>c.action==='user.member.profile.save'));
  await open.click();
  await expect(month).toHaveValue('06');
  await expect(day).toHaveValue('15');
  await page.locator('#allProfileReason').fill('更正原先的生日');
  await save.click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('沒有變更');
  await month.selectOption('01');
  await day.selectOption('31');
  await month.selectOption('02');
  await expect(day).toHaveValue('');
  await expect(page.locator('#allProfileBirthdayMessage')).toContainText('重新選擇');
  await save.click();
  await expect(day).toBeFocused();
  await expect(page.locator('#allProfileEditMessage')).toContainText('清空月份');
  expect(await writes()).toHaveLength(0);
  await day.selectOption('29');
  await expect(page.locator('#allProfileEditMessage')).toBeHidden();
  await page.locator('#cancelAllProfileEditButton').click();
  await open.click();
  await expect(month).toHaveValue('06');
  await expect(day).toHaveValue('15');
  await month.selectOption('');
  await expect(day).toHaveValue('');
  await expect(day).toBeDisabled();
  await page.locator('#allProfileReason').fill('不再填寫我的生日');
  await save.click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  await expect(open).toBeDisabled();
  expect((await writes()).map(w=>w.payload.birthday)).toEqual(['']);
});

test('AC467-005: a failed profile read cannot turn the previous blank draft into a real deletion', async ({page})=>{
  await page.route('https://**', route=>route.abort());
  await page.goto(base+'/member/');
  const open=page.locator('#editAllProfileButton'), save=page.locator('#saveAllProfileEditButton');
  await open.click();
  await page.locator('#allProfileBirthdayMonth').selectOption('');
  await page.locator('#allProfileReason').fill('暫時清空生日草稿');
  await page.locator('#cancelAllProfileEditButton').click();
  await page.evaluate(()=>{
    const original=window.MemberSystem.request;
    window.MemberSystem.request=async (...args)=>{
      if (args[3]==='user.member.bootstrap') {
        window.MemberSystem.request=original;
        throw new Error('無法讀取會員資料');
      }
      return original(...args);
    };
  });
  await open.click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('無法讀取');
  await page.locator('#allProfileEditForm').evaluate(form=>form.requestSubmit());
  expect(await page.evaluate(()=>window.memberQaCalls.some(c=>c.action==='user.member.profile.save'))).toBe(false);
  await expect(save).toBeDisabled();
  await page.locator('#cancelAllProfileEditButton').click();
  await open.click();
  await expect(page.locator('#allProfileBirthdayMonth')).toHaveValue('06');
  await expect(page.locator('#allProfileBirthdayDay')).toHaveValue('15');
  await expect(save).toBeEnabled();
});

test('AC-PROFILE-UI-001: one confirmation changes three fields and locks all four', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/');
  const button = page.locator('#editAllProfileButton');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileSalutation').selectOption('ms');
  await expect(page.locator('#allProfileBirthdayMonth')).toHaveValue('06');
  await expect(page.locator('#allProfileBirthdayDay')).toHaveValue('15');
  await page.locator('#allProfileBirthdayMonth').selectOption('07');
  await page.locator('#allProfileBirthdayDay').selectOption('12');
  await page.locator('#allProfileReason').fill('本人資料確認後需要更正');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  await expect(button).toBeDisabled();
  await expect(page.locator('#profileEditLockStatus')).toContainText('14 天');
  const calls = await page.evaluate(() => window.memberQaCalls);
  const saves = calls.filter(call => call.action === 'user.member.profile.save');
  expect(saves).toHaveLength(1);
  expect(saves[0].payload).toMatchObject({
    surname: '王', salutation: 'ms', birthday: '07-12',
    phone: '+886912345678', reason: '本人資料確認後需要更正'
  });
  expect(saves[0].payload.otpCode).toBeUndefined();
  expect(calls.some(call => call.action === 'user.member.phone.send')).toBe(false);
});

test('AC-PROFILE-UI-002: an already locked profile has no editable entry', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?locked');
  await expect(page.locator('#editAllProfileButton')).toBeDisabled();
  await expect(page.locator('#profileEditLockStatus')).toContainText('14 天');
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
});

test('AC-PROFILE-UI-003: changed telephone needs OTP but can join other field edits', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/');
  await page.locator('#editAllProfileButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await page.locator('#allProfilePhone').fill('0923456789');
  await expect(page.locator('#allProfileVerification')).toBeVisible();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileReason').fill('換手機號碼並更正姓名');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('簡訊已發送');
  await page.locator('#allProfileOtpCode').fill('123456');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  const send = calls.findIndex(c => c.action === 'user.member.phone.send');
  const save = calls.findIndex(c => c.action === 'user.member.profile.save');
  expect(send).toBeGreaterThanOrEqual(0);
  expect(save).toBeGreaterThan(send);
  expect(calls[save].payload).toMatchObject({
    surname: '王', phone: '+886923456789', otpCode: '123456',
    reason: '換手機號碼並更正姓名'
  });
});

test('R3 origin profile tutorial validates native fields, simulates OTP and save, restores then normal save works', async ({page})=>{
  await page.route('https://**',route=>route.abort());
  await page.addInitScript(()=>{window.MemberNativeProfileTutorialEnabled=true; window.__practiceUpdates=0; window.addEventListener('member-profile-updated',()=>window.__practiceUpdates++);});
  await page.goto(base+'/member/');
  const button=page.locator('#editAllProfileButton');await expect(button).toBeEnabled();
  expect(await page.evaluate(()=>window.MemberNativeProfilePractice.start(()=>true))).toBe(true);
  await button.click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await expect(page.locator('#allProfileEditMessage')).toContainText('教學');
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfilePhone').fill('0923456789');
  await page.locator('#allProfileReason').fill('練習修改會員資料');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('簡訊驗證');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('123456');
  await page.locator('#allProfileOtpCode').fill('111111');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('練習驗證碼');
  await page.locator('#allProfileOtpCode').fill('123456');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('模擬修改完成');
  await page.evaluate(()=>document.getElementById('allProfileEditForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
  expect(await page.evaluate(()=>window.memberQaCalls)).toEqual([]);
  expect(await page.evaluate(()=>window.__practiceUpdates)).toBe(0);
  await page.locator('#cancelAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();await expect(button).toBeEnabled();
  await button.click();await expect(page.locator('#allProfileSurname')).toHaveValue('林');
  await page.locator('#allProfileSurname').fill('陳');
  await page.locator('#allProfileReason').fill('測試正常修改會員資料');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();await expect(button).toBeDisabled();
  expect((await page.evaluate(()=>window.memberQaCalls)).map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.profile.save']);
});

test('R3 origin profile tutorial cannot arm a locked profile',async({page})=>{
  await page.route('https://**',route=>route.abort());
  await page.addInitScript(()=>{window.MemberNativeProfileTutorialEnabled=true;});
  await page.goto(base+'/member/?locked');
  await expect(page.locator('#editAllProfileButton')).toBeDisabled();
  expect(await page.evaluate(()=>window.MemberNativeProfilePractice.start(()=>true))).toBe(false);
  expect(await page.evaluate(()=>window.memberQaCalls)).toEqual([]);
});


test('R3 native profile practice exits on current-scope expiry; direct hidden submit and send cannot mutate',async({page})=>{
  await page.route('https://**',route=>route.abort());await page.addInitScript(()=>{window.MemberNativeProfileTutorialEnabled=true;});
  await page.goto(base+'/member/');await expect(page.locator('#editAllProfileButton')).toBeEnabled();
  await page.evaluate(()=>{window.__profileScope=true;window.MemberNativeProfilePractice.start(()=>window.__profileScope);});
  await page.locator('#editAllProfileButton').click();await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await page.locator('#allProfilePhone').fill('0923456789');await page.locator('#allProfileReason').fill('練習修改會員資料');
  await page.evaluate(()=>{window.__profileScope=false;document.getElementById('allProfileSendCodeButton').click();document.getElementById('allProfileEditForm').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));});
  await expect(page.locator('#allProfileEditModal')).toBeHidden();expect(await page.evaluate(()=>window.memberQaCalls)).toEqual([]);
  await page.locator('#editAllProfileButton').click();await expect(page.locator('#allProfileSurname')).toHaveValue('林');
});

test('AC898-007: unified edit distinguishes supported and unsupported SMS region without altering existing data',async({page})=>{
  await page.route('https://**',route=>route.abort());
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/member/?regions&withoutMacau');
  await page.locator('#editAllProfileButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await expect(page.locator('#allProfileCountryCode')).toHaveValue('+886');
  await expect(page.locator('#allProfileCountryCode option[value="+853"]')).toContainText('未開放簡訊');
  await expect(page.locator('#allProfileCountryCode option[value="+81"]')).toHaveCount(0);
  for(const [code,number] of [['+853','61234567'],['+886','+819012345678']]){
    await page.locator('#allProfileCountryCode').selectOption(code);
    await page.locator('#allProfilePhone').fill(number);
    await page.locator('#allProfileSendCodeButton').click();
    await expect(page.locator('#allProfileEditMessage')).toContainText('尚未開放');
  }
  expect(await page.evaluate(()=>memberQaCalls.filter(x=>x.action==='user.member.phone.send'))).toHaveLength(0);
  await page.locator('#allProfileCountryCode').selectOption('+852');
  await page.locator('#allProfilePhone').fill('61234567');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('簡訊已發送');
  await page.locator('#allProfileOtpCode').fill('123456');
  await page.locator('#allProfileReason').fill('本人更換國際手機號碼');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  expect(await page.evaluate(()=>memberQaCalls.filter(x=>x.action==='user.member.phone.send').map(x=>x.payload.phone))).toEqual(['+85261234567']);
  expect(await page.evaluate(()=>memberQaCalls.filter(x=>x.action==='user.member.profile.save').map(x=>x.payload.phone))).toEqual(['+85261234567']);
});

test('R3-REGION-004: native profile practice labels and validates enabled regions, clears the old OTP and restores normal editing', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.addInitScript(() => { window.MemberNativeProfileTutorialEnabled = true; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(base + '/member/?regions&withoutMacau');
  const edit = page.locator('#editAllProfileButton');
  await expect(edit).toBeEnabled();
  expect(await page.evaluate(() => window.MemberNativeProfilePractice.start(() => true))).toBe(true);
  await edit.click();
  const country = page.locator('#allProfileCountryCode'), phone = page.locator('#allProfilePhone');
  const send = page.locator('#allProfileSendCodeButton'), otp = page.locator('#allProfileOtpCode');
  const message = page.locator('#allProfileEditMessage'), hint = page.locator('#allProfileOtpMessage');
  await expect(country.locator('option[value="+853"]')).toContainText('未開放簡訊');
  await page.locator('#allProfileReason').fill('練習更換聯絡電話');
  for (const [code, number, error] of [['+853', '61234567', '尚未開放'], ['+886', '+819012345678', '尚未開放'], ['+852', '21234567', '手機號碼']]) {
    await country.selectOption(code);
    await phone.fill(number);
    await send.click();
    await expect(message).toContainText(error);
    await expect(hint).not.toContainText('123456');
    await page.locator('#saveAllProfileEditButton').click();
    await expect(message).toContainText(error);
  }
  await country.selectOption('+60');
  await phone.fill('01112345678');
  await send.click();
  await expect(hint).toContainText('123456');
  await otp.fill('123456');
  await country.selectOption('+852');
  await phone.fill('61234567');
  await expect(otp).toHaveValue('');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(message).toContainText('簡訊驗證');
  await send.click();
  await otp.fill('123456');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(message).toContainText('模擬修改完成');
  await page.locator('#cancelAllProfileEditButton').click();
  expect(await page.evaluate(() => window.memberQaCalls)).toEqual([]);
  expect(await page.evaluate(() => window.MemberPhone.smsCooldownRemaining())).toBe(0);
  await edit.click();
  await expect(phone).toHaveValue('0912345678');
  await expect(country).toHaveValue('+886');
  await expect(country.locator('option[value="+853"]')).toContainText('未開放簡訊');
  await expect(otp).toHaveValue('');
  expect(await page.evaluate(() => window.memberQaCalls.map(c => c.action))).toEqual(['user.member.bootstrap']);
});

test('R3-REGION-006: editing other practice fields keeps an unchanged contact valid when its region is closed', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.addInitScript(() => { window.MemberNativeProfileTutorialEnabled = true; });
  await page.goto(base + '/member/?regions');
  const edit = page.locator('#editAllProfileButton');
  await expect(edit).toBeEnabled();
  await page.evaluate(() => {
    const profile = { profileComplete: true, phoneVerificationRequired: true, phoneVerificationCountryCodes: ['+852'] };
    window.dispatchEvent(new CustomEvent('member-profile-ready', { detail: { profile } }));
  });
  expect(await page.evaluate(() => window.MemberNativeProfilePractice.start(() => true))).toBe(true);
  await edit.click();
  await expect(page.locator('#allProfileCountryCode option[value="+886"]')).toContainText('未開放簡訊');
  await page.locator('#allProfileSurname').fill('練習');
  await page.locator('#allProfileReason').fill('只要修改稱謂資料');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('模擬修改完成');
  expect(await page.evaluate(() => window.memberQaCalls)).toEqual([]);
});

for (const [id, change] of [['007', 'enable'], ['008', 'disable'], ['009', 'regions']]) {
  test(`R3-REGION-${id}: same-member SMS policy refresh in native profile practice (${change})`, async ({ page }) => {
    await page.route('https://**', route => route.abort());
    await page.addInitScript(() => { window.MemberNativeProfileTutorialEnabled = true; });
    await page.goto(base + '/member/?regions');
    const edit = page.locator('#editAllProfileButton'), save = page.locator('#saveAllProfileEditButton');
    const country = page.locator('#allProfileCountryCode'), phone = page.locator('#allProfilePhone');
    const send = page.locator('#allProfileSendCodeButton'), otp = page.locator('#allProfileOtpCode');
    const message = page.locator('#allProfileEditMessage'), hint = page.locator('#allProfileOtpMessage');
    const reason = page.locator('#allProfileReason');
    const refresh = (required, codes, type = 'member-profile-ready') => page.evaluate(({ required, codes, type }) => {
      const profile = { lineUserId: 'QA-PROFILE-IDENTITY', profileComplete: true,
        phoneVerificationRequired: required, phoneVerificationCountryCodes: codes };
      window.dispatchEvent(new CustomEvent(type, { detail: { profile } }));
    }, { required, codes, type });
    await expect(edit).toBeEnabled();
    await edit.click();
    await expect(page.locator('#allProfileSurname')).toHaveValue('林');
    await reason.fill('原本的修改草稿');
    await page.locator('#cancelAllProfileEditButton').click();
    await refresh(change !== 'enable', ['+886', '+852']);
    expect(await page.evaluate(() => {
      window.practiceCompletions = 0;
      return window.MemberNativeProfilePractice.start(() => true, () => window.practiceCompletions++);
    })).toBe(true);
    await edit.click();
    await country.selectOption('+852');
    await phone.fill('61234567');
    await reason.fill('練習更換聯絡電話');
    if (change === 'enable') {
      await expect(send).toBeHidden();
      await refresh(true, ['+886', '+852']);
      await save.click();
      expect(await message.textContent()).toContain('簡訊驗證');
      await expect(country.locator('option[value="+853"]')).toContainText('未開放簡訊');
    } else {
      await send.click();
      await otp.fill('123456');
      await refresh(true, ['+852', '+886']);
      await expect(otp).toHaveValue('123456');
      if (change === 'disable') {
        await otp.fill('111111');
        await refresh(false, ['+886', '+852']);
        await save.click();
        expect(await message.textContent()).toContain('模擬修改完成');
        await expect(send).toBeHidden();
        await expect(country.locator('option[value="+853"]')).not.toContainText('未開放簡訊');
      } else {
        await refresh(true, ['+886'], 'member-profile-updated');
        expect(await otp.inputValue()).toBe('');
        await expect(country.locator('option[value="+852"]')).toContainText('未開放簡訊');
        await send.click();
        await expect(message).toContainText('尚未開放');
        await save.click();
        await expect(message).toContainText('尚未開放');
        await refresh(true, ['+886', '+852']);
        await expect(country.locator('option[value="+852"]')).not.toContainText('未開放簡訊');
        await otp.fill('123456');
        await save.click();
        await expect(message).toContainText('簡訊驗證');
        await otp.clear();
      }
      await expect(otp).toHaveValue('');
      await expect(hint).toHaveText('');
    }
    await expect(phone).toHaveValue('61234567');
    await expect(reason).toHaveValue('練習更換聯絡電話');
    if (change !== 'disable') {
      expect(await page.evaluate(() => window.practiceCompletions)).toBe(0);
      await send.click();
      await otp.fill('123456');
      await save.click();
      await expect(message).toContainText('模擬修改完成');
    }
    expect(await page.evaluate(() => window.practiceCompletions)).toBe(1);
    await page.locator('#cancelAllProfileEditButton').click();
    await expect(reason).toHaveValue('原本的修改草稿');
    await expect(country).toHaveValue('+886');
    await expect(phone).toHaveValue('0912345678');
    expect(await page.evaluate(() => window.MemberPhone.smsCooldownRemaining())).toBe(0);
    expect(await page.evaluate(() => window.memberQaCalls.map(c => c.action))).toEqual(['user.member.bootstrap']);
  });
}

test('R3 genuine member 使用教學 entry practices profile OTP then friends without waking real operations',async({page})=>{
 const current=page.locator('[data-native-practice-target]');
 const step=page.locator('#nativePracticeStep');
 const check=async selector=>{
  await expect(current).toHaveCount(1);
  await expect(page.locator(selector)).toHaveAttribute('data-native-practice-target','true');
  await expect(current).toHaveAttribute('aria-describedby',/nativePracticeStep/);
  await expect(step).toBeVisible();
 };
 await page.route('https://**',route=>route.abort());await page.goto(base+'/member/?regions&nativeEntry');
 await expect(page.locator('#editAllProfileButton')).toBeEnabled();
 await expect(page.locator('#openMemberFriends')).toBeVisible();
 const launch=page.locator('#openMemberTour');
 await launch.click();
 await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await check('#editAllProfileButton');
 await page.locator('#editAllProfileButton').click();
 await expect(page.locator('#allProfileEditModal')).toBeVisible();
 await check('#allProfileSurname');
 // An optional birthday can be cleared. A partially filled date still needs a day.
 const birthdayMonth=page.locator('#allProfileBirthdayMonth');
 await birthdayMonth.selectOption('');
 await check('#allProfileReason');
 await birthdayMonth.selectOption('02');
 await check('#allProfileBirthdayDay');
 await page.locator('#allProfileBirthdayDay').selectOption('29');
 await check('#allProfileReason');
 await page.locator('#allProfileSurname').fill('教學');
 await page.locator('#allProfilePhone').fill('0923456789');
 await check('#allProfileSendCodeButton');
 await page.locator('#allProfileSendCodeButton').click();
 await expect(page.locator('#allProfileOtpMessage')).toContainText('123456');
 await check('#allProfileOtpCode');
 await page.locator('#allProfileOtpCode').fill('123455');
 await check('#allProfileOtpCode');
 await page.locator('#allProfileOtpCode').fill('123456');
 await check('#allProfileReason');
 await page.locator('#allProfileReason').fill('教學練習是否安全');
 await check('#saveAllProfileEditButton');
 await page.locator('#saveAllProfileEditButton').click();
 await expect(page.locator('#allProfileEditMessage')).toContainText('模擬修改完成');
 await check('#closeAllProfileEditButton');
 await page.locator('#closeAllProfileEditButton').click();
 await expect(page.locator('#nativePagePracticeNotice')).toBeVisible();
 await check('#openMemberFriends');
 await page.locator('#openMemberFriends').click();
 const friends=page.locator('#memberFriendsModal');
 await expect(friends).toBeVisible();
 await check('#friendLookupCode');
 await expect(friends.locator('[data-practice-spotlight]')).toHaveCount(1);
 await spotlight(page,friends.locator('#friendLookupCode'),friends.locator('#friendLookupSubmit'));
 await expect(friends.locator('#memberFriendListStatus')).toContainText('教學');
 await friends.locator('#friendLookupCode').fill('PRACTICE-NEW');
 await friends.locator('#friendLookupCode').press('Enter');
 await check('#confirmFriendRequest');
 await friends.locator('#confirmFriendRequest').click();
 await expect(friends.locator('#friendStatus')).toContainText('邀請已送出');
 await friends.getByRole('button',{name:'關閉好友中心'}).click();
 await expect(friends).toBeHidden();
 await page.locator('#openMemberFriends').click();
 await expect(friends.locator('#memberFriendListStatus')).toContainText('教學');
 expect(await page.evaluate(()=>memberQaCalls)).toEqual([]);
 await page.keyboard.press('Escape');
 await expect(page.locator('#nativePagePracticeNotice')).toHaveCount(0);
 await expect(current).toHaveCount(0);
 await expect(step).toHaveCount(0);
 await expect(friends).toBeHidden();
 await expect(launch).toBeFocused();
 await page.locator('#editAllProfileButton').click();
 await expect(page.locator('#allProfileSurname')).toHaveValue('林');
 expect(await page.evaluate(()=>memberQaCalls.map(x=>x.action))).toEqual(['user.member.bootstrap']);
});

const retainedPhoneCases = [
  { width: 320 }, { width: 1280 },
  { width: 390, blankBirthday: true },
  { width: 375, cachedPhone: true },
  { width: 360, cachedPhone: true, otherPrefix: true, noOtp: true },
  { width: 412, cachedPhone: true, otherPrefix: true },
];
for (const { width, blankBirthday, cachedPhone, otherPrefix, noOtp } of retainedPhoneCases) test(
  'AC457-001: only six dialing options and unchanged verified legacy phone at ' + width +
  (cachedPhone ? ' with cached phone helper' : blankBirthday ? ' with blank birthday' : ''), async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.setViewportSize({ width, height: 844 });
  const original = otherPrefix ? '+393331234567' : '+819012345678';
  await page.goto(base + '/member/?legacy' + (cachedPhone ? '&cachedPhone' : '') +
    (blankBirthday ? '&blankBirthday' : '') + (otherPrefix ? '&otherPrefix' : '') + (noOtp ? '&noOtp' : ''));
  await page.locator('#editAllProfileButton').click();
  const country = page.locator('#allProfileCountryCode');
  const expected = ['+886', '+86', '+852', '+853', '+65', '+60'];
  for (const id of ['profileCountryCode', 'phoneEditCountryCode', 'allProfileCountryCode']) {
    expect(await page.locator('#'+id+' option').evaluateAll(options => options.map(x => x.value))).toEqual(expected);
  }
  await expect(country).toBeHidden();
  await expect(country).toHaveValue('');
  await expect(page.locator('#allProfileStoredPhone')).toBeVisible();
  await expect(page.locator('#allProfileStoredPhone')).toHaveText(original);
  for (const id of ['profilePhone', 'phoneEditInput']) await expect(page.locator('#'+id)).toHaveValue(original);
  for (const id of ['profileCountryCode', 'phoneEditCountryCode']) await expect(page.locator('#'+id)).toHaveValue('');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.evaluate(() => window.addEventListener('member-profile-updated', event => {
    window.updatedMemberPhone = [event.detail.profile.phone, event.detail.profile.phoneVerified];
  }, { once: true }));
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileReason').fill('只需要更正姓氏');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  expect(await page.evaluate(() => window.updatedMemberPhone)).toEqual([original, true]);
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c => c.action)).toEqual(['user.member.bootstrap','user.member.profile.save']);
  expect(calls[1].payload.phone).toBe(original);
  expect(calls[1].payload.birthday).toBe(blankBirthday ? '' : '06-15');
  expect(calls[1].payload.otpCode).toBeUndefined();
});

test('AC457-002: replacing a legacy phone requires an enabled region and a fresh code', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.setViewportSize({ width:390, height:844 });
  await page.goto(base + '/member/?legacy');
  await page.locator('#editAllProfileButton').click();
  const country = page.locator('#allProfileCountryCode'), phone = page.locator('#allProfilePhone');
  await expect(country).toBeHidden();
  await page.getByRole('button', {name:'更換電話', exact:true}).click();
  await expect(country).toBeVisible();
  await expect(phone).toHaveValue('');
  await expect(country.locator('option')).toHaveCount(6);
  await expect(country.locator('option[value="+852"]')).toContainText('未開放簡訊');
  await country.selectOption('+852');
  await phone.fill('61234567');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('尚未開放');
  await country.selectOption('+886');
  await phone.fill('0912234567');
  await page.locator('#allProfileReason').fill('本人更換手機號碼');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('簡訊驗證');
  expect(await page.evaluate(() => window.memberQaCalls.map(c=>c.action))).toEqual(['user.member.bootstrap']);
  await page.getByRole('button',{name:'保留原電話', exact:true}).click();
  await expect(country).toBeHidden();
  await expect(phone).toHaveValue('');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.getByRole('button',{name:'更換電話',exact:true}).click();
  await country.selectOption('+886');
  await phone.fill('0912234567');
  await page.locator('#allProfileSendCodeButton').click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('簡訊已發送');
  await page.locator('#allProfileOtpCode').fill('123456');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.phone.send','user.member.profile.save']);
  expect(calls[1].payload.phone).toBe('+886912234567');
  expect(calls[2].payload).toMatchObject({phone:'+886912234567',otpCode:'123456'});
});

test('AC457-003: cached pre-457 HTML with current scripts retains a Japanese number when editing surname', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?legacy&oldShell');
  expect(errors).toEqual([]);
  await expect(page.locator('#allProfileChangePhone')).toHaveCount(0);
  await expect(page.locator('#editAllProfileButton')).toBeEnabled();
  await page.locator('#editAllProfileButton').click();
  await expect(page.locator('#allProfileCountryCode')).toHaveValue('+81');
  await expect(page.locator('#allProfilePhone')).toHaveValue('09012345678');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileReason').fill('只需要更正姓氏');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.profile.save']);
  expect(calls[1].payload.phone).toBe('+819012345678');
  expect(calls[1].payload.otpCode).toBeUndefined();
  expect(errors).toEqual([]);
});

test('AC457-004: a refreshed contact is visible and kept on save after cancelling a replacement', async ({page}) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?legacy');
  await page.locator('#editAllProfileButton').click();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileReason').fill('只需要更正姓氏');
  await page.locator('#allProfileChangePhone').click();
  await page.locator('#allProfileCountryCode').selectOption('+852');
  await page.locator('#allProfilePhone').fill('61234567');
  await page.locator('#allProfileChangePhone').click();
  await expect(page.locator('#allProfileStoredPhone')).toHaveText('+819012345678');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('member-profile-ready', {
    detail:{profile:{profileComplete:true, lineUserId:'QA-PROFILE-IDENTITY', surname:'林',salutation:'mr',
      birthday:'1991-06-15', phone:'+447700900123', phoneVerified:true, phoneVerificationRequired:true,
      phoneVerificationCountryCodes:['+886']}}
  })));
  await expect(page.locator('#allProfileStoredPhone')).toHaveText('+447700900123');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await expect(page.locator('#allProfileSurname')).toHaveValue('王');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.profile.save']);
  expect(calls[1].payload.phone).toBe('+447700900123');
  expect(calls[1].payload.otpCode).toBeUndefined();
});

test('AC457-005: reverting a replacement clears the sent OTP and requires a new send for the same number', async ({page}) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?legacy');
  await page.locator('#editAllProfileButton').click();
  const toggle = page.locator('#allProfileChangePhone'), phone = page.locator('#allProfilePhone');
  const otp = page.locator('#allProfileOtpCode'), send = page.locator('#allProfileSendCodeButton');
  await toggle.click();
  await phone.fill('0912234567');
  await send.click();
  await expect(page.locator('#allProfileOtpMessage')).toContainText('簡訊已發送');
  await otp.fill('123456');
  await toggle.click();
  await expect(otp).toHaveValue('');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await toggle.click();
  await phone.fill('0912234567');
  await expect(otp).toHaveValue('');
  await expect(send).toBeDisabled();
  await otp.fill('123456');
  await page.locator('#allProfileReason').fill('本人更換手機號碼');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditMessage')).toContainText('簡訊驗證');
  expect(await page.evaluate(() => window.memberQaCalls.map(c=>c.action))).toEqual(['user.member.bootstrap','user.member.phone.send']);
  await toggle.click();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.phone.send','user.member.profile.save']);
  expect(calls[2].payload.phone).toBe('+819012345678');
  expect(calls[2].payload.otpCode).toBeUndefined();
});

test('AC457-006: a merchant with SMS disabled allows a replacement without sending or attaching an OTP', async ({page}) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?legacy&noOtp');
  await page.locator('#editAllProfileButton').click();
  await page.locator('#allProfileChangePhone').click();
  await page.locator('#allProfileCountryCode').selectOption('+852');
  await page.locator('#allProfilePhone').fill('61234567');
  await expect(page.locator('#allProfileVerification')).toBeHidden();
  await page.locator('#allProfileReason').fill('本人更換手機號碼');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c=>c.action)).toEqual(['user.member.bootstrap','user.member.profile.save']);
  expect(calls[1].payload.phone).toBe('+85261234567');
  expect(calls[1].payload.otpCode).toBeUndefined();
});

test('AC457-008: cached markup without retention controls preserves an unlisted number only when unchanged', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/?legacy&oldShell&otherPrefix&cachedPhone');
  await page.locator('#editAllProfileButton').click();
  const phone = page.locator('#allProfilePhone');
  await expect(page.locator('#allProfileCountryCode')).toHaveValue('');
  await expect(phone).toHaveValue('+393331234567');
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileReason').fill('只需要更正姓氏');
  await phone.fill('+393331234568');
  await page.locator('#saveAllProfileEditButton').click();
  expect(await page.evaluate(() => window.memberQaCalls.map(c => c.action))).toEqual(['user.member.bootstrap']);
  await phone.fill('+393331234567');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  const calls = await page.evaluate(() => window.memberQaCalls);
  expect(calls.map(c => c.action)).toEqual(['user.member.bootstrap', 'user.member.profile.save']);
  expect(calls[1].payload.phone).toBe('+393331234567');
  expect(calls[1].payload.otpCode).toBeUndefined();
});

test('R4 spotlight locks unrelated controls on the original member page and in the profile dialog',async({page})=>{
 await page.route('https://**',route=>route.abort());
 await page.goto(base+'/member/?regions&nativeEntry');
 const launch=page.locator('#openMemberTour'),edit=page.locator('#editAllProfileButton');
 const shade=page.locator('[data-practice-spotlight]');
 await expect(edit).toBeEnabled();await launch.click();
 await expect(edit).toHaveAttribute('data-native-practice-target','true');
 const friends=page.locator('#openMemberFriends');
 await friends.scrollIntoViewIfNeeded();
 await friends.focus();
 expect(await friends.evaluate(button=>button===document.activeElement),'covered control must reject keyboard focus').toBe(false);
 await friends.click();
 await expect(page.locator('#memberFriendsModal')).not.toBeVisible();
 await spotlight(page,edit,friends);
 await edit.click();
 const later=page.locator('#allProfileReason');
 await expect(page.locator('#allProfileSurname')).toHaveAttribute('data-native-practice-target','true');
 await spotlight(page,page.locator('#allProfileSurname'),later);
 await later.focus();
 expect(await later.evaluate(n=>n===document.activeElement)).toBe(false);
 await page.keyboard.press('Tab');
 expect(await page.evaluate(()=>['allProfileSurname','allProfileSalutation','allProfileBirthdayMonth','allProfileBirthdayDay','allProfilePhone','allProfileCountryCode','closeAllProfileEditButton','cancelAllProfileEditButton'].includes(document.activeElement.id))).toBe(true);
 await page.locator('#allProfileSurname').fill('練習修改');
 await expect(later).toHaveAttribute('data-native-practice-target','true');
 await later.pressSequentially('示範填寫原因');
 await expect(later).toHaveValue('示範填寫原因');
 await expect(page.locator('#saveAllProfileEditButton')).toHaveAttribute('data-native-practice-target','true');
 await page.keyboard.press('Escape');await expect(shade).toHaveCount(0);
 await expect(launch).toBeFocused();expect(await page.evaluate(()=>memberQaCalls)).toEqual([]);
});
