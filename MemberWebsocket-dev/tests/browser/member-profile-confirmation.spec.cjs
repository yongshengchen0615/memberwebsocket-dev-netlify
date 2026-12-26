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
    profileNextEditableAt: locked ? new Date(Date.now() + 5 * 86400000).toISOString()
      : '2025-01-01T00:00:00Z'
  };
  window.memberQaCalls = [];
  window.MemberSystem = {
    getSession: () => ({ config: {}, idToken: 'synthetic-browser-only' }),
    request: async (_config, _client, _token, action, payload = {}) => {
      window.memberQaCalls.push({ action, payload });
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
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/member/' || pathname === '/member/index.html') {
      let html = fs.readFileSync(path.join(root, 'member/index.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      html = html.replace('</body>',
        '<script src="/member/member-phone.js"></script>' +
        '<script src="/member/profile-unified-edit.js"></script>' +
        '<script src="/profile-fixture.js"></script></body>');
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

test('AC-PROFILE-UI-001: one confirmation changes three fields and locks all four', async ({ page }) => {
  await page.route('https://**', route => route.abort());
  await page.goto(base + '/member/');
  const button = page.locator('#editAllProfileButton');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.locator('#allProfileEditModal')).toBeVisible();
  await page.locator('#allProfileSurname').fill('王');
  await page.locator('#allProfileSalutation').selectOption('ms');
  await page.locator('#allProfileBirthday').fill('1992-07-12');
  await page.locator('#allProfileReason').fill('本人資料確認後需要更正');
  await page.locator('#saveAllProfileEditButton').click();
  await expect(page.locator('#allProfileEditModal')).toBeHidden();
  await expect(button).toBeDisabled();
  await expect(page.locator('#profileEditLockStatus')).toContainText('14 天');
  const calls = await page.evaluate(() => window.memberQaCalls);
  const saves = calls.filter(call => call.action === 'user.member.profile.save');
  expect(saves).toHaveLength(1);
  expect(saves[0].payload).toMatchObject({
    surname: '王', salutation: 'ms', birthday: '1992-07-12',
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
