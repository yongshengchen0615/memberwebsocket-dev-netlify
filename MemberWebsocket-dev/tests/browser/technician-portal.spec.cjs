const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const merchantConfig = {
  supabaseUrl: 'https://fixturetest.supabase.co',
  supabaseFunctionUrl: 'https://fixturetest.supabase.co/functions/v1/api',
  supabasePublishableKey: 'synthetic-publishable-key',
};
const endpoint = merchantConfig.supabaseUrl + '/functions/v1/tech-portal-api';
const staffToken = 'synthetic-technician-id-token';
const publicData = { business: 'shop-a', name: '測試按摩商家', enabled: true, liffId: '2010888888-fixture', oaId: '@qa-desk' };
const defaultSchedule = { workStartTime: '09:00', workEndTime: '18:00' };
let server;
let origin;

test.beforeAll(async () => {
  const assets = new Map([
    ['/technician/', ['technician/index.html', 'text/html; charset=utf-8']],
    ['/technician/styles.css', ['technician/styles.css', 'text/css']],
    ['/technician/app.js', ['technician/app.js', 'application/javascript']],
    ['/booking-copy-text.js', ['booking-copy-text.js', 'application/javascript']],
    ['/theme.js', ['theme.js', 'application/javascript']],
    ['/theme.css', ['theme.css', 'text/css']],
  ]);
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/config/config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(merchantConfig));
      return;
    }
    const asset = assets.get(pathname);
    if (!asset) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': asset[1] });
    res.end(fs.readFileSync(path.join(root, asset[0])));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
});

async function mockPortal(page, overrides = {}) {
  const options = { inClient: true, loggedIn: true, chatType: 'utou',
    chatPermission: 'granted', chatScope: ['chat_message.write'], ...overrides };
  const fixture = {
    requests: [], application: null, schedule: { ...defaultSchedule }, vacations: [], enabled: true, error: null, copyRouteEnabled:true, copyRouteReads:0,
  };
  await page.setViewportSize({ width: options.width || 390, height: 844 });
  await page.route('https://static.line-scdn.net/**', route => route.fulfill({ body: '' }));
  await page.addInitScript(({ inClient, loggedIn, chatType, chatPermission, chatScope, sendFails, staffToken }) => {
    let signedIn = loggedIn;
    window.lineActions = [];
    window.applicationMessages = [];
    window.liff = {
      async init(input) { lineActions.push(['init', input.liffId]); },
      isInClient: () => inClient,
      isLoggedIn: () => signedIn,
      login({ redirectUri }) { lineActions.push(['login', redirectUri]); },
      logout() { lineActions.push(['logout']); signedIn = false; },
      getIDToken() { lineActions.push(['token']); return staffToken; },
      getContext: () => ({ type: chatType, scope: chatScope }),
      permission: { query: async key => ({ state: key === 'chat_message.write' ? chatPermission : 'denied' }) },
      async sendMessages(messages) {
        applicationMessages.push(messages);
        if (sendFails) throw Error('simulated uncertain LIFF result');
      },
    };
  }, { inClient: options.inClient, loggedIn: options.loggedIn, chatType: options.chatType,
    chatPermission: options.chatPermission, chatScope: options.chatScope, sendFails: options.sendFails, staffToken });
  await page.route(merchantConfig.supabaseUrl+'/functions/v1/frontdesk-api',route=>{
    const payload=route.request().postDataJSON();
    expect(payload).toEqual({action:'frontdesk.public',business:'shop-a',includeCopyRoute:true});
    fixture.copyRouteReads++;
    return route.fulfill({json:{ok:true,data:{business:'shop-a',frontdesk:{
      enabled:true, loginChannelId:'2010791619',liffId:'2010791619-techfixture',
    },appendFrontdeskCopyLink:fixture.copyRouteEnabled,frontdeskCopyRoute:fixture.copyRouteEnabled?'https://liff.line.me/2010791619-techfixture?business=shop-a':''}}});
  });
  await page.route(endpoint, async route => {
    if (route.request().method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers: {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Headers': 'content-type,apikey',
        'Access-Control-Allow-Methods': 'POST',
      } });
    const input = route.request().postDataJSON();
    fixture.requests.push(input);
    const reply = (status, data) => route.fulfill({
      status, headers: { 'Access-Control-Allow-Origin': origin }, json: data,
    });
    const fail = (status, code, message) => reply(status, { ok: false, error: { code, message } });
    if (input.business !== 'shop-a' ||
        route.request().headers().apikey !== merchantConfig.supabasePublishableKey)
      return fail(403, 'WRONG_SCOPE', '測試商家不符。');
    if (input.action === 'technician.public')
      return fixture.enabled
        ? reply(200, { ok: true, data: { ...publicData, oaId: options.oaId ?? publicData.oaId } })
        : fail(403, 'TECHNICIAN_UNAVAILABLE', '此商家尚未開放技師入口。');
    if (input.idToken !== staffToken) return fail(401, 'AUTH_INVALID', 'LINE 登入已失效。');
    if (fixture.error?.action === input.action) {
      const error = fixture.error;
      fixture.error = null;
      return fail(error.status, error.code, error.message);
    }
    const output = () => ({
      application: fixture.application,
      schedule: fixture.application?.linked ? fixture.schedule : null,
      vacations: fixture.application?.linked ? fixture.vacations : [],
      version: 'a'.repeat(64),
      ...(fixture.leaveWatch?{leaveWatch:true}:{}),
      leavePolicy:fixture.leavePolicy ?? {editingOpen:true,enabled:false}
    });
    if (input.action === 'technician.bootstrap') return reply(200, { ok: true, data: output() });
    if (input.action === 'technician.apply' && (!fixture.application || fixture.application.canReapply === true)) {
      fixture.application = { status: 'pending', displayName: '測試技師', linked: false };
      if (fixture.loseApplyResponse) return fail(503, 'TECHNICIAN_UNAVAILABLE', '模擬回應中斷');
      return reply(200, { ok: true, data: { ...output(), applicationSubmitted: fixture.applySubmitted ?? true, applicationPageTitle: Object.hasOwn(options,'applicationPageTitle') ? options.applicationPageTitle : '經絡預約服務站' } });
    }
    if (fixture.application?.status !== 'approved' || fixture.application.linked !== true)
      return fail(403, 'TECHNICIAN_PERMISSION_REQUIRED', '尚未開通技師排班權限。');
    if (input.action === 'technician.booking.month') {
      await fixture.waitForBookingMonth?.(input.month);
      return reply(200,{ok:true,data:{blockedDates:[],fullDates:[],...(fixture.bookingMonths?.[input.month] ?? {month:input.month,dates:[]})}});
    }
    if (input.action === 'technician.booking.day') {
      await fixture.waitForDay?.(input.date);
      return reply(200,{ok:true,data:fixture.bookingDays?.[input.date] ?? {date:input.date,complete:true,bookings:[]}});
    }
    if (input.action === 'technician.booking.list')
      return reply(200,{ok:true,data:{bookings:fixture.bookingRows?.[input.status]??[],nextCursor:null}});
    if (input.action === 'technician.booking.no_show') {
      const row=fixture.bookingRows?.confirmed.find(item=>item.id===input.bookingId&&item.updatedAt===input.expectedUpdatedAt);
      if (!row?.canNoShow) return fail(404,'TECHNICIAN_BOOKING_NOT_AVAILABLE','找不到可由你處理的預約。');
      fixture.bookingRows.confirmed=fixture.bookingRows.confirmed.filter(item=>item.id!==row.id);
      if (fixture.loseNoShow) {
        fixture.bookingDays[fixture.loseNoShow].bookings=[];
        return fail(503,'NETWORK_UNCERTAIN','模擬已寫入但回應遺失');
      }
      return reply(200,{ok:true,data:{bookingId:row.id,noShow:true}});
    }
    if (input.action === 'technician.booking.preview' || input.action === 'technician.booking.complete') {
      const row = fixture.bookingRows?.confirmed.find(row=>row.id===input.bookingId && row.updatedAt===input.expectedUpdatedAt);
      if (!row?.canComplete) return fail(404,'TECHNICIAN_BOOKING_NOT_AVAILABLE','找不到可由你處理的預約。');
      if (input.action === 'technician.booking.preview') {
        return reply(200,{ok:true,data:{bookingId:row.id,people:1,totalAmount:600,pendingBenefits:1,
          items:[{position:1,name:'腳底按摩',minutes:40,quantity:1,price:600}]}});
      }
      fixture.bookingRows.confirmed=fixture.bookingRows.confirmed.filter(item=>item.id!==row.id);
      return reply(200,{ok:true,data:{bookingId:row.id,completed:true}});
    }
    if (input.action === 'technician.schedule.save') {
      fixture.schedule = { ...fixture.schedule, workStartTime: input.workStartTime, workEndTime: input.workEndTime };
      for (const key of ['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes']) {
        if (Object.hasOwn(input,key) && fixture.omittedScheduleField!==key) fixture.schedule[key]=input[key];
      }
    } else if (input.action === 'technician.vacation.save') {
      expect(input.expectedVersion).toBe('a'.repeat(64));
      if(fixture.leavePolicy?.temporaryEditOpen){
        expect(input.temporaryEditVersion).toBe(fixture.leavePolicy.temporaryEditVersion);
        fixture.leavePolicy={...fixture.leavePolicy,temporaryEditOpen:false,temporaryEditVersion:input.temporaryEditVersion+1};
      }else expect(input).not.toHaveProperty('temporaryEditVersion');
      fixture.vacations = fixture.vacations.filter(vacation => !input.removeDates.includes(vacation.startDate));
      fixture.vacations.push(...input.addDates.map((date,index)=>({
        id:'10000000-0000-4000-8000-'+String(index+1).padStart(12,'0'),
        startDate:date,endDate:date
      })));
    } else return fail(400, 'UNEXPECTED_ACTION', '測試路由沒有此操作。');
    return reply(200, { ok: true, data: output() });
  });
  return fixture;
}

test('AC-TECH-UI-001: tenant LIFF entry applies, shows pending and unlocks only after approval plus roster linkage', async ({ page }) => {
  const fixture = await mockPortal(page, { width: 320 });
  const nested = new URLSearchParams({ 'liff.state': '/?business=shop-a' });
  await page.goto(origin + '/technician/?' + nested);
  await expect(page.getByRole('heading', { name: publicData.name })).toBeVisible();
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  expect(await page.evaluate(() => lineActions)).toEqual([['init', publicData.liffId], ['token']]);
  expect(fixture.requests.slice(0, 2)).toEqual([
    { action: 'technician.public', business: 'shop-a' },
    { action: 'technician.bootstrap', business: 'shop-a', idToken: staffToken },
  ]);
  await expect(page.getByRole('link', { name: '開啟商家 LINE 官方帳號' })).toHaveAttribute('href', 'https://line.me/R/ti/p/%40qa-desk');
  await expect(page.getByRole('heading', { name: '工作時間', exact: true })).toBeHidden();
  await page.getByRole('button', { name: '送出技師資格申請' }).click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(page.locator('#technicianName')).toHaveText('測試技師');
  await expect(page.getByRole('button', { name: '送出技師資格申請' })).toBeHidden();
  await expect(page.getByRole('heading', { name: '休假設定' })).toBeHidden();
  const applyRequest = fixture.requests.find(input => input.action === 'technician.apply');
  expect(Object.keys(applyRequest).sort()).toEqual(['action', 'business', 'idToken', 'requestId']);
  expect(applyRequest.requestId).toMatch(/^[a-f0-9-]{36}$/);
  expect(fixture.requests.map(input => input.action)).toEqual(['technician.public','technician.bootstrap','technician.apply']);
  fixture.application = { ...fixture.application, status: 'approved' };
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(page.locator('#applicationBadge')).toHaveText('已核准');
  await expect(page.locator('#applicationDescription')).toContainText('尚未分配技師資料');
  await expect(page.getByRole('heading', { name: '工作時間', exact: true })).toBeHidden();
  fixture.application.linked = true;
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(page.getByRole('heading', { name: '工作時間', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '休假設定' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
});

test('AC-TECH-CHAT-000: forwarded one-to-one entry sends nothing by default, but offers the configured OA draft', async ({ page }) => {
  const fixture = await mockPortal(page);
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.locator('#applicationChatConsent')).toBeVisible();
  await expect(page.locator('#applicationChatConsent')).not.toBeChecked();
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(page.locator('#portalStatus')).toHaveText('已送出資格申請，請等候管理員審核。');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
  const draft = page.getByRole('link', { name: '開啟技師官方帳號的 LINE 訊息草稿（由我送出）' });
  await expect(draft).toBeVisible();
  const url = new URL(await draft.getAttribute('href'));
  expect(url.origin + url.pathname).toBe('https://line.me/R/oaMessage/%40qa-desk/');
  expect(decodeURIComponent(url.search.slice(1))).toBe(`我已送出 經絡預約服務站 技師申請，請等候管理員審核。`);
  expect(fixture.requests.filter(input => input.action === 'technician.apply')).toHaveLength(1);
  await page.reload();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(draft).toBeHidden();
});

test('LINE application draft uses generic copy for no configured site title', async ({ page }) => {
  await mockPortal(page, {applicationPageTitle:null});
  await page.goto(origin + '/technician/?business=shop-a');
  await page.locator('#applyTechnician').click();
  const draft = page.locator('#applicationChatDraft');
  await expect(draft).toBeVisible();
  const url = new URL(await draft.getAttribute('href'));
  expect(decodeURIComponent(url.search.slice(1))).toBe('我已送出技師申請，請等候管理員審核。');
});

test('AC-TECH-CHAT unavailable OA metadata: never invents a draft destination', async ({ page }) => {
  await mockPortal(page, { oaId: 'https://lin.ee/opaque' });
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  await expect(page.locator('#applicationChatConsent')).toBeHidden();
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(page.locator('#portalStatus')).toContainText('請手動開啟原本的技師官方帳號對話');
  await expect(page.locator('#applicationChatDraft')).toBeHidden();
  expect(await page.locator('#applicationChatDraft').getAttribute('href')).toBeNull();
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
});

test('AC-TECH-CHAT-001: a committed new application sends once only after express current OA chat confirmation', async ({ page }) => {
  const fixture = await mockPortal(page);
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
  await page.getByRole('checkbox', { name: /我確認目前的 LINE 對話是這家商家的技師官方帳號/ }).check();
  await page.locator('#applyTechnician').evaluate(button => {
    button.click();
    button.dispatchEvent(new MouseEvent('click', { bubbles: true })); // deliberate repeat while busy
  });
  await expect(page.locator('#portalStatus')).toContainText('已同步到 LINE 對話');
  expect(await page.evaluate(() => applicationMessages)).toEqual([
    [{ type: 'text', text: `我已送出 經絡預約服務站 技師申請，請等候管理員審核。` }],
  ]);
  expect(fixture.requests.filter(input => input.action === 'technician.apply')).toHaveLength(1);
  await page.locator('#refreshPortal').click();
  await expect(page.locator('#portalStatus')).toContainText('已更新');
  expect(await page.evaluate(() => applicationMessages.length)).toBe(1);
  await page.reload();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
});

for (const [scenario, options, expected, attempts] of [
  ['外部瀏覽器沒有對話', { inClient: false, chatType: 'external' }, '已送出資格申請', 0],
  ['群組不是單聊', { chatType: 'group' }, '已送出資格申請', 0],
  ['未授權 LINE scope', { chatScope: [] }, '此入口無法傳送 LINE 對話訊息', 0],
  ['LINE 權限未同意', { chatPermission: 'prompt' }, '此入口無法傳送 LINE 對話訊息', 0],
  ['送達結果不明', { sendFails: true }, '暫時無法確認 LINE 訊息是否送達', 1],
]) test('AC-TECH-CHAT scope/failure: ' + scenario, async ({ page }) => {
  const fixture = await mockPortal(page, options);
  await page.goto(origin + '/technician/?business=shop-a');
  if (options.inClient === false) {
    await expect.poll(() => page.evaluate(() => lineActions.find(item => item[0] === 'login')?.[1])).toBeTruthy();
    await page.goto(await page.evaluate(() => lineActions.find(item => item[0] === 'login')[1]));
  }
  const consent = page.locator('#applicationChatConsent');
  if (options.inClient === false || options.chatType === 'group') await expect(consent).toBeHidden();
  else await consent.check();
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(page.locator('#portalStatus')).toContainText('已送出資格申請');
  await expect(page.locator('#portalStatus')).toContainText(expected);
  if (expected !== '已送出資格申請') await expect(page.locator('#portalStatus')).toContainText('不必重新申請');
  if (options.sendFails) await expect(page.locator('#applicationChatDraft')).toBeHidden();
  else await expect(page.locator('#applicationChatDraft')).toBeVisible();
  await page.locator('#refreshPortal').click();
  await expect(page.locator('#portalStatus')).toContainText('已更新');
  expect(await page.evaluate(() => applicationMessages.length)).toBe(attempts);
  expect(fixture.requests.filter(input => input.action === 'technician.apply')).toHaveLength(1);
});

test('AC-TECH-CHAT replay and lost response: application readback never triggers a chat send', async ({ page }) => {
  const fixture = await mockPortal(page);
  await page.goto(origin + '/technician/?business=shop-a');
  fixture.error = { action: 'technician.apply', status: 409, code: 'TECHNICIAN_OA_REQUIRED', message: '請先加入技師官方帳號好友' };
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#portalStatus')).toHaveText('請先加入技師官方帳號好友');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
  fixture.loseApplyResponse = true;
  await page.locator('#applicationChatConsent').check();
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#portalStatus')).toContainText('不要重複送出');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
  await page.locator('#refreshPortal').click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
  // Another browser that loaded the form before the previous submission can
  // still get HTTP 200/pending without owning the application transition.
  fixture.application = null;
  fixture.loseApplyResponse = false;
  fixture.applySubmitted = false;
  await page.reload();
  await page.locator('#applicationChatConsent').check();
  await page.locator('#applyTechnician').click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(page.locator('#portalStatus')).toHaveText('已送出資格申請，請等候管理員審核。');
  expect(await page.evaluate(() => applicationMessages)).toEqual([]);
});

test('AC-TECH-UI-002: approved own schedule supports overnight, rejects equal times and respects committed/conflict results', async ({ page }) => {
  const fixture = await mockPortal(page);
  fixture.application = { status: 'approved', linked: true, displayName: '測試技師' };
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.getByLabel('開始時間')).toHaveValue('09:00');
  await expect(page.getByLabel('結束時間')).toHaveValue('18:00');
  await expect(page.locator('#workHoursHelp')).toContainText('不會自動取消');
  await page.getByLabel('開始時間').fill('18:00');
  await page.getByRole('button', { name: '儲存工作時間' }).click();
  await expect(page.locator('#portalStatus')).toHaveText('請填寫不同的開始與結束時間。');
  expect(fixture.requests.filter(input => input.action === 'technician.schedule.save')).toHaveLength(0);
  await page.getByLabel('結束時間').fill('02:00');
  await page.getByRole('button', { name: '儲存工作時間' }).click();
  await expect(page.locator('#portalStatus')).toHaveText('工作時間已儲存。');
  expect(fixture.schedule).toEqual({ workStartTime: '18:00', workEndTime: '02:00' });
  const saved = fixture.requests.find(input => input.action === 'technician.schedule.save');
  expect(Object.keys(saved).sort()).toEqual(['action', 'business', 'expectedVersion', 'idToken', 'requestId', 'workEndTime', 'workStartTime']);
  expect(saved.expectedVersion).toBe('a'.repeat(64));
  fixture.error = { action: 'technician.schedule.save', status: 409, code: 'TECHNICIAN_BOOKING_CONFLICT', message: '已有預約與新工時衝突。' };
  await page.getByLabel('開始時間').fill('20:00');
  await page.getByRole('button', { name: '儲存工作時間' }).click();
  await expect(page.locator('#portalStatus')).toHaveText('已有預約與新工時衝突。');
  await expect(page.getByLabel('開始時間')).toHaveValue('20:00');
  expect(fixture.schedule.workStartTime).toBe('18:00');
});

test('independent booking buffer and overtime load, keep their draft through a leave save and reject invalid minutes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T23:00:00+08:00'));
  const fixture = await mockPortal(page);
  fixture.application = { status: 'approved', linked: true, displayName: '測試技師' };
  Object.assign(fixture.schedule,{bookingBufferMinutes:10,maxEndOverrunMinutes:15});
  await page.goto(origin + '/technician/?business=shop-a');
  const buffer=page.getByLabel('預約緩衝時間（分鐘）');
  const overtime=page.getByLabel('最多超過結束工作時間（分鐘）');
  const save=page.getByRole('button',{name:'儲存工作時間'});
  const scheduleCalls=()=>fixture.requests.filter(input=>input.action==='technician.schedule.save');
  await expect(buffer).toHaveValue('10');
  await expect(buffer).toHaveAccessibleName('預約緩衝時間（分鐘）');
  await expect(buffer).toHaveAccessibleDescription(/上一筆 14:00 結束，下一筆最早 14:10 開始/);
  await expect(page.locator('#bookingBufferHelp')).toBeVisible();
  await expect(overtime).toHaveValue('15');
  await buffer.fill('121');
  await save.click();
  expect(scheduleCalls()).toHaveLength(0);
  await buffer.fill('0');
  await overtime.fill('181');
  await save.click();
  expect(scheduleCalls()).toHaveLength(0);
  await overtime.fill('180');
  await page.locator('#vacationEdit').click();
  await page.locator('[data-vacation-date="2026-12-05"]').click();
  await page.getByRole('button',{name:'儲存休假日'}).click();
  await expect(page.locator('#portalStatus')).toContainText('已儲存');
  await expect(buffer).toHaveValue('0');
  await expect(overtime).toHaveValue('180');
  await save.click();
  await expect(page.locator('#portalStatus')).toHaveText('工作時間已儲存。');
  expect(scheduleCalls()).toHaveLength(1);
  expect(scheduleCalls()[0]).toMatchObject({bookingBufferMinutes:0,maxEndOverrunMinutes:180});
  fixture.omittedScheduleField='bookingBufferMinutes';
  await buffer.fill('20');
  await save.click();
  await expect(page.locator('#portalStatus')).toContainText('尚未讀回最新資料');
  await expect(buffer).toHaveValue('20');
  expect(fixture.schedule.bookingBufferMinutes).toBe(0);
});

test('the technician can enable a bounded early opening and turn it off without moving their scheduled hours', async ({page}) => {
  const fixture = await mockPortal(page, {width:320});
  fixture.application = {status:'approved', linked:true, displayName:'測試技師'};
  fixture.schedule.earlyBookingMinutes=0;
  await page.goto(origin + '/technician/?business=shop-a');
  const enabled=page.getByRole('checkbox',{name:'允許上班前預約'});
  const minutes=page.getByLabel('可提前的分鐘數');
  const save=page.getByRole('button',{name:'儲存工作時間'});
  const writes=()=>fixture.requests.filter(request=>request.action==='technician.schedule.save');
  await expect(enabled).not.toBeChecked();
  await expect(minutes).toBeHidden();
  await enabled.check();
  await minutes.fill('181');
  await save.click();
  expect(writes()).toHaveLength(0);
  await minutes.fill('30');
  await save.click();
  await expect(page.locator('#portalStatus')).toHaveText('工作時間已儲存。');
  expect(writes()[0]).toMatchObject({earlyBookingMinutes:30,workStartTime:'09:00',workEndTime:'18:00'});
  await expect(minutes).toHaveValue('30');
  await enabled.uncheck();
  await expect(minutes).toBeHidden();
  await save.click();
  await expect.poll(()=>writes().length).toBe(2);
  expect(writes()[1]).toMatchObject({earlyBookingMinutes:0,workStartTime:'09:00',workEndTime:'18:00'});
  await expect(page.locator('#portalStatus')).toHaveText('工作時間已儲存。');
});

test('AC-TECH-UI-003: pick days across months and save once; conflict and uncertain write keep the draft safe', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T23:00:00+08:00'));
  const fixture = await mockPortal(page, { width: 320 });
  fixture.application = { status: 'approved', linked: true, displayName: '測試技師' };
  fixture.vacations = [{id:'existing',startDate:'2026-12-06',endDate:'2026-12-06',reason:'<img src=x onerror=alert(1)>'}];
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.getByRole('heading', { name:'休假設定' })).toBeVisible();
  await page.locator('#vacationEdit').click();
  const day = iso=>page.locator('[data-vacation-date="'+iso+'"]');
  const save = page.getByRole('button',{name:'儲存休假日'});
  const calls = ()=>fixture.requests.filter(input=>input.action==='technician.vacation.save');
  await expect(save).toBeDisabled();
  await expect(day('2026-12-03')).toBeDisabled();
  await expect(day('2026-12-06')).toBeEnabled();
  await expect(day('2026-12-06')).toHaveAttribute('aria-pressed','true');
  const normal=await day('2026-12-05').evaluate(node=>getComputedStyle(node).backgroundColor);
  const red=await day('2026-12-05').evaluate(node=>{
    const probe=document.createElement('span');
    probe.style.backgroundColor='var(--theme-danger-soft)';
    node.parentNode.append(probe);
    const color=getComputedStyle(probe).backgroundColor;
    probe.remove();
    return color;
  });
  expect(red).not.toBe(normal);
  await day('2026-12-05').click();
  await expect(day('2026-12-05')).toHaveCSS('background-color',red);
  await day('2026-12-05').click();
  await expect(day('2026-12-05')).toHaveCSS('background-color',normal);
  await expect(save).toBeDisabled();
  expect(calls()).toHaveLength(0);
  await day('2026-12-05').click();
  await day('2026-12-08').click();
  await page.getByRole('button',{name:'下一個月'}).click();
  await day('2027-01-07').click();
  await expect(page.locator('#vacationSelection')).toContainText('待新增 3 天，待取消 0 天');
  await page.getByRole('button',{name:'上一個月'}).click();
  await expect(day('2026-12-05')).toHaveAttribute('aria-pressed','true');
  await day('2026-12-08').click();
  await expect(page.locator('#vacationForm input[type=text]')).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
  expect(calls()).toHaveLength(0);
  fixture.error = { action:'technician.vacation.save', status:409, code:'TECHNICIAN_BOOKING_CONFLICT', message:'這段時間已有預約' };
  await save.click();
  await expect(page.locator('#portalStatus')).toContainText('已有預約');
  await expect(page.locator('#vacationSelection')).toContainText('待新增 2 天，待取消 0 天');
  expect(fixture.vacations).toHaveLength(1);
  fixture.error = { action:'technician.vacation.save', status:503, code:'UNAVAILABLE', message:'讀取逾時' };
  await save.click();
  await expect(page.locator('#portalStatus')).toContainText('請先重新整理');
  await expect(save).toBeDisabled();
  expect(calls()).toHaveLength(2);
  await page.getByRole('button',{name:'重新整理'}).click();
  await expect(save).toBeEnabled();
  await expect(page.locator('#vacationSelection')).toContainText('待新增 2 天，待取消 0 天');
  await save.click();
  await expect(page.locator('#portalStatus')).toContainText('已儲存 2 天');
  await expect(save).toBeDisabled();
  expect(calls()).toHaveLength(3);
  expect(calls()[2].addDates).toEqual(['2026-12-05','2027-01-07']);
  expect(calls()[2].removeDates).toEqual([]);
  expect(calls()[2]).not.toHaveProperty('reason');
  await expect(day('2026-12-05')).toBeEnabled();
  await expect(day('2026-12-06')).toHaveAttribute('data-saved', 'true');
  await expect(page.locator('#vacationsPanel img')).toHaveCount(0);
  await expect(page.locator('#vacationsPanel')).not.toContainText('<img src=x onerror=alert(1)>');
  await expect(page.getByRole('button',{name:/移除休假/})).toHaveCount(0);
  await day('2026-12-05').click();
  await expect(day('2026-12-05')).toHaveAccessibleName('2026-12-05（待取消休假）');
  await day('2026-12-07').click();
  expect(calls()).toHaveLength(3);
  await save.click();
  await expect(page.locator('#portalStatus')).toContainText('已儲存 2 天休假異動');
  expect(calls()[3]).toMatchObject({addDates:['2026-12-07'],removeDates:['2026-12-05']});
  expect(fixture.vacations.map(v=>v.startDate).sort()).toEqual(['2026-12-06','2026-12-07','2027-01-07']);
});

test('AC-TECH-UI-011: saved vacation dates appear only on the shared calendar without separate leave requests', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T23:00:00+08:00'));
  const fixture = await mockPortal(page, { width:320 });
  fixture.application = { status:'approved', linked:true, displayName:'測試技師' };
  fixture.vacations = [
    {id:'dec',startDate:'2026-12-06',endDate:'2026-12-06'},
    {id:'span',startDate:'2026-12-31',endDate:'2027-01-02'},
    {id:'jan',startDate:'2027-01-07',endDate:'2027-01-07'},
  ];
  await page.goto(origin + '/technician/?business=shop-a');
  await page.locator('#vacationEdit').click();
  const panel=page.locator('#vacationsPanel');
  const saved=panel.locator('[data-vacation-date][data-saved="true"]');
  const dates=async()=>saved.evaluateAll(items=>items.map(el=>el.dataset.vacationDate));
  const next=page.getByRole('button',{name:'下一個月'});
  const prev=page.getByRole('button',{name:'上一個月'});
  await expect(saved).toHaveCount(2);
  expect(await dates()).toEqual(['2026-12-06','2026-12-31']);
  await expect(panel.locator('#vacationList, #vacationEmpty, #vacationListHeading')).toHaveCount(0);
  await expect(panel.getByRole('heading',{name:'已設定的休假'})).toHaveCount(0);
  const unrelated=()=>fixture.requests.filter(input=>input.action!=='technician.booking.month');
  const initialCalls=unrelated().length;
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  await next.click();
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  await expect(saved).toHaveCount(3);
  expect(await dates()).toEqual(['2027-01-01','2027-01-02','2027-01-07']);
  await expect(page.locator('[data-vacation-date="2027-01-01"]')).toHaveAttribute('data-saved','true');
  await next.click();
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  await expect(saved).toHaveCount(0);
  await expect(panel).not.toContainText('本月沒有已設定的休假');
  await prev.click();
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  await expect(saved).toHaveCount(3);
  await prev.click();
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  await expect(saved).toHaveCount(2);
  expect(await dates()).toEqual(['2026-12-06','2026-12-31']);
  await expect(page.locator('#bookingMonthStatus')).toBeEmpty();
  expect(unrelated()).toHaveLength(initialCalls);
  expect(fixture.requests.filter(input=>input.action==='technician.booking.month').map(input=>input.month))
    .toEqual(['2026-12-01','2027-01-01','2027-02-01','2027-01-01','2026-12-01']);
});

test('AC-TECH-UI-004: revocation clears private content and never falls back to other portal identities', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T23:00:00+08:00'));
  const fixture = await mockPortal(page);
  fixture.application = { status: 'approved', linked: true, displayName: '只限本人姓名' };
  fixture.vacations.push({ id: 'vacation-1', startDate: '2026-12-05', endDate: '2026-12-05', reason: '僅限本人' });
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.getByRole('button', { name: '2026-12-05（已儲存休假）' })).toBeVisible();
  await expect(page.locator('#vacationsPanel')).not.toContainText('僅限本人');
  fixture.error = { action: 'technician.bootstrap', status: 403, code: 'TECHNICIAN_SUSPENDED', message: '目前沒有權限。' };
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(page.locator('#portalStatus')).toHaveText('目前沒有權限。');
  await expect(page.locator('#bookingCalendarDates')).toBeEmpty();
  await expect(page.locator('#vacationsPanel')).toBeHidden();
  await expect(page.locator('#technicianName')).toBeEmpty();
  await expect(page.getByRole('heading', { name: '工作時間', exact: true })).toBeHidden();
  await expect(page.getByLabel('開始時間')).toHaveValue('');
  await expect(page.getByRole('button', { name: '送出技師資格申請' })).toBeHidden();
});

test('AC-TECH-UI-005: external browsers discard cached identity, use one bound callback, and reject merchant mismatch', async ({ page }) => {
  const fixture = await mockPortal(page, { inClient: false });
  await page.goto(origin + '/technician/?business=shop-a');
  await expect.poll(() => page.evaluate(() => lineActions.map(item => item[0]))).toEqual(['init', 'logout', 'login']);
  expect(fixture.requests.map(input => input.action)).toEqual(['technician.public']);
  const callback = await page.evaluate(() => lineActions.at(-1)[1]);
  const parsed = new URL(callback);
  expect(parsed.origin).toBe(origin);
  expect(parsed.searchParams.get('business')).toBe('shop-a');
  expect(parsed.searchParams.get('technician_line_reauth')).toMatch(/^[a-f0-9]{32}$/);
  await page.goto(callback);
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  expect(await page.evaluate(() => lineActions.map(item => item[0]))).toEqual(['init','token']);
  expect(new URL(page.url()).searchParams.has('technician_line_reauth')).toBe(false);
  await page.goto(callback);
  await expect(page.locator('#portalStatus')).toContainText('無法確認這次 LINE 登入');
  expect(fixture.requests.filter(input => input.action === 'technician.bootstrap')).toHaveLength(1);
  await page.goto(origin + '/technician/?business=shop-a&liff.state=' + encodeURIComponent('/?business=other-shop'));
  await expect(page.locator('#portalStatus')).toContainText('找不到有效的商家入口');
  expect(await page.evaluate(() => lineActions)).toEqual([]);
});

test('AC-TECH-UI-006: unconfigured merchant never starts LIFF or displays a work form', async ({ page }) => {
  const fixture = await mockPortal(page);
  fixture.enabled = false;
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.locator('#portalStatus')).toContainText('尚未開放技師入口');
  expect(await page.evaluate(() => lineActions)).toEqual([]);
  expect(fixture.requests).toEqual([{ action: 'technician.public', business: 'shop-a' }]);
  await expect(page.locator('#technicianAccount')).toBeHidden();
});

test('AC-TECH-UI-007: a suspended staff member only sees OA reapplication with explicit server permission', async ({ page }) => {
  const fixture = await mockPortal(page);
  fixture.application = { status: 'suspended', linked: false, displayName: '測試技師', canReapply: false };
  await page.goto(origin + '/technician/?business=shop-a');
  await expect(page.locator('#applicationBadge')).toHaveText('已停用');
  const reapply = page.getByRole('button', { name: '重新驗證官方帳號並申請' });
  await expect(reapply).toBeHidden();
  await expect(page.getByRole('heading', { name: '工作時間', exact: true })).toBeHidden();
  fixture.application.canReapply = 'true';
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(page.locator('#portalStatus')).toContainText('已更新');
  await expect(reapply).toBeHidden();
  fixture.application.canReapply = true;
  await page.getByRole('button', { name: '重新整理' }).click();
  await expect(reapply).toBeVisible();
  await expect(page.getByRole('link', { name: '開啟商家 LINE 官方帳號' })).toBeVisible();
  await reapply.click();
  await expect(page.locator('#applicationBadge')).toHaveText('待審核');
  await expect(reapply).toBeHidden();
  await expect(page.getByRole('heading', { name: '休假設定' })).toBeHidden();
});

test('technician theme toggle works before LINE login and persists both choices', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  const fixture = await mockPortal(page);
  await page.goto(origin + '/technician/');
  const toggle = page.locator('#themeToggleButton');
  const html = page.locator('html');
  const body = page.locator('body');
  await expect(html).toHaveAttribute('data-theme','light');
  const lightBackground = await body.evaluate(el=>getComputedStyle(el).backgroundColor);
  await expect(toggle).toHaveAccessibleName('切換為暗色調');
  await toggle.click();
  await expect(html).toHaveAttribute('data-theme','dark');
  await expect(toggle).toHaveAttribute('aria-pressed','true');
  await expect(toggle).toHaveAccessibleName('切換為亮色調');
  expect(await body.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(lightBackground);
  await page.reload();
  await expect(html).toHaveAttribute('data-theme','dark');
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(html).toHaveAttribute('data-theme','light');
  await expect(toggle).toHaveAttribute('aria-pressed','false');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme','light');
  expect(fixture.requests).toEqual([]);
});

test('admin-managed holidays are labelled, visually distinct and read-only for the technician', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-04T23:00:00+08:00'));
  const fixture = await mockPortal(page, { width: 320 });
  fixture.application = { status: 'approved', linked: true, displayName: '測試技師' };
  fixture.vacations = [
    {id:'mine',startDate:'2026-12-06',endDate:'2026-12-06',source:'technician',canRemove:true},
    {id:'managed',startDate:'2026-12-31',endDate:'2027-01-02',source:'admin',canRemove:false},
    {id:'legacy',startDate:'2027-01-05',endDate:'2027-01-05',source:'legacy',canRemove:false},
  ];
  await page.goto(origin + '/technician/?business=shop-a');
  await page.locator('#vacationEdit').click();
  const managed=page.getByRole('button',{name:'2026-12-31（管理端設定，不可移除）'});
  const mine=page.getByRole('button',{name:'2026-12-06（已儲存休假）'});
  await expect(managed).toBeDisabled();
  await expect(page.getByRole('button',{name:/移除休假/})).toHaveCount(0);
  await expect(mine).toBeEnabled();
  for(const theme of ['light','dark']){
    await page.locator('html').evaluate((el,value)=>{el.dataset.theme=value;},theme);
    const fill=element=>element.evaluate(el=>getComputedStyle(el).backgroundColor);
    expect(await fill(managed)).not.toEqual(await fill(mine));
  }
  await page.getByRole('button',{name:'下一個月'}).click();
  await expect(page.getByRole('button',{name:'2027-01-05（舊休假・請由管理端處理，不可移除）'})).toBeDisabled();
  await expect(page.getByRole('button',{name:/移除休假/})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'2027-01-01（管理端設定，不可移除）'})).toBeDisabled();
  await page.getByRole('button',{name:'上一個月'}).click();
  await mine.click();
  await page.getByRole('button',{name:'儲存休假日'}).click();
  await expect(page.locator('[data-vacation-date="2026-12-06"]')).toHaveAttribute('data-saved','false');
  await expect(managed).toBeDisabled();
  expect(fixture.requests.filter(x=>x.action==='technician.vacation.save')).toEqual([
    expect.objectContaining({addDates:[],removeDates:['2026-12-06']}),
  ]);
});

test('large text fits the technician schedule and an actual schedule control remains usable',async({page},info)=>{
 const fixture=await mockPortal(page,{width:320});
 fixture.application={status:'approved',linked:true,displayName:'大型文字的測試技師名稱'};
 await page.goto(origin+'/technician/?business=shop-a');
 await expect(page.getByLabel('開始時間')).toHaveValue('09:00');
 await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 const save=page.getByRole('button',{name:'儲存工作時間'});
 await expect(save).toBeVisible();
 for(const theme of ['light','dark']){
  await page.evaluate(theme=>window.LumenTheme.set(theme),theme);
  for(const viewport of [{width:320,height:844},{width:360,height:800},{width:768,height:1024},{width:844,height:390}]){
   await page.setViewportSize(viewport);
   await save.focus();
   const audit=await save.evaluate(b=>{
    const box=b.getBoundingClientRect(),style=getComputedStyle(b);
    const bg=getComputedStyle(b.closest('.portal-card')).backgroundColor;
    const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);
    const lum=s=>rgb(s).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
    const ratio=(x,y)=>(Math.max(lum(x),lum(y))+.05)/(Math.min(lum(x),lum(y))+.05);
    return {fits:document.documentElement.scrollWidth<=innerWidth+1&&box.left>=0&&box.right<=innerWidth+1&&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1,focus:ratio(style.outlineColor,bg),style:style.outlineStyle};
   });
   expect(audit.fits,theme+' '+viewport.width+' technician save').toBe(true);
   // Focus ring is adjacent to the containing card, not to the button fill.
   expect(audit.style).toBe('solid');expect(audit.focus).toBeGreaterThanOrEqual(3);
   if(viewport.width===320||viewport.width===768) await info.attach(`technician-large-${theme}-${viewport.width}`,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  }
 }
 await page.setViewportSize({width:320,height:844});
 expect(await save.evaluate(b=>{
  const box=b.getBoundingClientRect();
  return document.documentElement.scrollWidth<=innerWidth&&box.left>=0&&box.right<=innerWidth+1
   &&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1;
 })).toBe(true);
 await page.getByLabel('結束時間').fill('20:00');
 await save.click();
 await expect(page.locator('#portalStatus')).toHaveText('工作時間已儲存。');
 expect(fixture.schedule.workEndTime).toBe('20:00');
});

test('assigned agendas load on demand; only a primary row can preview and explicitly confirm completion',async({page})=>{
  const fixture=await mockPortal(page,{width:320});
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  const id='10000000-0000-4000-8000-000000000010';
  const expectedUpdatedAt='2026-12-01T00:00:00+00:00';
  const row={id,bookingName:'陳先生',updatedAt:expectedUpdatedAt,canComplete:true,
    assignments:[{startAt:'2026-12-01T14:00:00',endAt:'2026-12-01T14:40:00',items:['腳底按摩']}]};
  fixture.bookingRows={confirmed:[row,{...row,id:id.slice(0,-1)+'1',bookingName:'王小姐',canComplete:false}],
    cancelled:[{...row,id:id.slice(0,-1)+'2',bookingName:'林先生',canComplete:false}]};
  await page.goto(origin+'/technician/?business=shop-a');
  const agenda=page.getByRole('region',{name:'我的預約'});
  const bookingCalls=()=>fixture.requests.filter(x=>x.action.startsWith('technician.booking.'));
  await expect(agenda).toBeVisible();
  expect(bookingCalls().filter(x=>x.action!=='technician.booking.month')).toHaveLength(0);
  await agenda.getByRole('button',{name:'已取消預約'}).click();
  await expect(agenda.getByText('林先生')).toBeVisible();
  await expect(agenda.getByRole('button',{name:'確認完成服務',exact:true})).toHaveCount(0);
  await agenda.getByRole('button',{name:'已確認預約'}).click();
  await expect(agenda.getByText('王小姐')).toBeVisible();
  await expect(agenda.getByText('林先生')).toHaveCount(0);
  const open=agenda.getByRole('button',{name:'確認完成服務',exact:true});
  await expect(open).toHaveCount(1);
  await open.click();
  const dialog=page.getByRole('dialog',{name:'確認完成服務'});
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('待核銷優惠：1 筆');
  await expect(dialog).toContainText('腳底按摩');
  await dialog.getByRole('button',{name:'返回'}).click();
  expect(bookingCalls().filter(x=>x.action.endsWith('.complete'))).toHaveLength(0);
  await open.click();
  await dialog.getByRole('button',{name:'確認完成並結算'}).click();
  await expect(dialog).toBeHidden();
  await expect(agenda.getByText('陳先生')).toHaveCount(0);
  await expect(page.locator('#portalStatus')).toHaveText('服務已完成並結算。');
  const writes=bookingCalls().filter(x=>x.action.endsWith('.complete'));
  expect(writes).toEqual([{action:'technician.booking.complete',business:'shop-a',idToken:staffToken,bookingId:id,expectedUpdatedAt}]);
});

test('a settlement feature denial keeps the technician signed in and the booking unchanged',async({page})=>{
  const fixture=await mockPortal(page);
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  fixture.bookingRows={confirmed:[{id:'10000000-0000-4000-8000-000000000009',bookingName:'陳先生',
    updatedAt:'2026-12-01T00:00:00+00:00',canComplete:true,
    assignments:[{startAt:'2026-12-01T14:00:00',endAt:'2026-12-01T14:40:00',items:['腳底按摩']}]}]};
  await page.goto(origin+'/technician/?business=shop-a');
  const agenda=page.getByRole('region',{name:'我的預約'});
  await agenda.getByRole('button',{name:'已確認預約'}).click();
  await agenda.getByRole('button',{name:'確認完成服務',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'確認完成服務'});
  fixture.error={action:'technician.booking.complete',status:403,code:'FEATURE_DISABLED',message:'此預約所需的功能尚未核准。'};
  const confirm=dialog.getByRole('button',{name:'確認完成並結算'});
  await confirm.click();
  await expect(dialog.getByRole('status')).toHaveText('此預約所需的功能尚未核准。');
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button',{name:'返回'}).click();
  await expect(agenda.getByText('陳先生')).toBeVisible();
  await expect(page.locator('#applicationBadge')).toHaveText('已核准');
  expect(fixture.requests.filter(x=>x.action==='technician.booking.complete')).toHaveLength(1);
});

test('AC-LEAVE-POLICY-002: closed leave window retains calendar viewing and rejects out-of-window edits',async({page})=>{
 const f=await mockPortal(page,{width:320});
 f.application={displayName:'測試技師',status:'approved',linked:true};
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 const day=n=>new Date(Date.parse(today+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
 f.vacations=[{id:'existing-outside',startDate:day(5),endDate:day(5),source:'technician',canRemove:true}];
 f.leavePolicy={editingOpen:false,nextOpening:day(1)+'T09:00',latestDate:day(2)};
 await page.goto(origin+'/technician/?business=shop-a');
 await expect(page.locator('#vacationPolicyStatus')).toContainText('目前未開放排休');
 await expect(page.locator('#vacationPolicyStatus')).toContainText('09:00（台灣時間）');
  await page.locator('#vacationEdit').click();
 await expect(page.locator('#bookingCalendarNext')).toBeEnabled();
 await expect(page.locator('#saveVacation')).toBeDisabled();
 await page.locator('#bookingCalendarNext').click();
 await expect(page.locator('#bookingCalendarPrevious')).toBeEnabled();
 await page.locator('#bookingCalendarPrevious').click();
 expect(f.requests.filter(x=>x.action==='technician.vacation.save')).toHaveLength(0);
 f.leavePolicy={editingOpen:true,latestDate:day(2)};
 await page.reload();
 await expect(page.locator('#vacationPolicyStatus')).toContainText('可新增休假至 '+day(2));
  await page.locator('#vacationEdit').click();
 await expect(page.locator('[data-vacation-date="'+day(0)+'"]')).toBeEnabled();
 const distant=page.locator('[data-vacation-date="'+day(5)+'"]');
 if(await distant.count()===0)await page.locator('#bookingCalendarNext').click();
 await expect(distant).toBeEnabled(); // An already saved day beyond the new horizon can be released.
 const newDay=page.locator('[data-vacation-date="'+day(6)+'"]');
 if(await newDay.count()===0)await page.locator('#bookingCalendarNext').click();
 await expect(newDay).toBeDisabled();
});

test('technician no-show needs explicit confirmation and never appears for desk-created bookings',async({page})=>{
  const fixture=await mockPortal(page,{width:320});
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  const id='10000000-0000-4000-8000-000000000010';
  const expectedUpdatedAt='2026-12-01T00:00:00+00:00';
  const row={id,bookingName:'陳先生',updatedAt:expectedUpdatedAt,canComplete:true,canNoShow:true,
    startAt:'2026-12-01T14:00:00',endAt:'2026-12-01T14:40:00',assignments:[]};
  fixture.bookingRows={confirmed:[row,{...row,id:id.slice(0,-1)+'1',bookingName:'櫃檯人員預約',canComplete:false,canNoShow:false}],cancelled:[]};
  await page.goto(origin+'/technician/?business=shop-a');
  const agenda=page.getByRole('region',{name:'我的預約'});
  expect(await agenda.evaluate(node=>node.parentElement.lastElementChild===node)).toBe(true);
  const writes=()=>fixture.requests.filter(x=>x.action==='technician.booking.no_show');
  await agenda.getByRole('button',{name:'已確認預約'}).click();
  await expect(agenda.getByText('櫃檯人員預約')).toBeVisible();
  const opener=agenda.getByRole('button',{name:'無故未到',exact:true});
  await expect(opener).toHaveCount(1);
  await opener.click();
  const dialog=agenda.getByRole('dialog',{name:'確認標記無故未到'});
  const checkbox=dialog.getByRole('checkbox');
  const confirm=dialog.getByRole('button',{name:'確認標記無故未到'});
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('button',{name:'返回'}).click();
  expect(writes()).toHaveLength(0);
  await opener.click();
  await checkbox.check();
  await confirm.click();
  await expect(dialog).toBeHidden();
  await expect(agenda.getByText('陳先生')).toHaveCount(0);
  await expect(page.locator('#portalStatus')).toHaveText('已標記無故未到。');
  expect(writes()).toEqual([{action:'technician.booking.no_show',business:'shop-a',idToken:staffToken,bookingId:id,expectedUpdatedAt}]);
  expect(fixture.requests.filter(x=>x.action==='technician.booking.complete')).toHaveLength(0);
});

test('daily calendar reads all results once and copies only the projected visible fields',async({page})=>{
  const fixture=await mockPortal(page,{width:320});
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  await page.addInitScript(()=>{
    window.written=[];
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(value){window.written.push(value);}}});
  });
  await page.goto(origin+'/technician/?business=shop-a');
  const days=page.locator('#bookingCalendarDates button');
  await expect(days.first()).toBeVisible();
  const date=await days.first().getAttribute('data-booking-date');
  const nextDate=await days.nth(1).getAttribute('data-booking-date');
  const bookings=Array.from({length:32},(_,i)=>({
    status:i===31?'cancelled':'confirmed',bookingName:'測試預約 '+(i+1),phone:'0912345678',partySize:2,
    assignments:[{startAt:date+'T10:00:00',endAt:date+'T10:30:00',items:['腳底按摩'],position:2,gender:'female',technicianName:'06'}],
  }));
  fixture.bookingDays={[date]:{date,complete:true,bookings}};
  expect(fixture.requests.filter(x=>['technician.booking.day','technician.booking.list'].includes(x.action))).toHaveLength(0);
  await days.first().click();
  await expect(page.locator('#bookingDayList li')).toHaveCount(32);
  const calls=fixture.requests.filter(x=>x.action==='technician.booking.day');
  expect(calls).toEqual([{date,action:'technician.booking.day',business:'shop-a',idToken:staffToken}]);
  const firstReads=fixture.copyRouteReads;
  await page.getByRole('button',{name:'複製當日預約',exact:true}).click();
  await expect(page.locator('#bookingDayStatus')).toHaveText('請再按一次複製');
  expect(fixture.copyRouteReads).toBe(firstReads+1);
  expect(await page.evaluate(()=>window.written)).toEqual([]);
  await page.getByRole('button',{name:'複製當日預約',exact:true}).click();
  await expect(page.locator('#bookingDayStatus')).toContainText('已複製');
  const [text]=await page.evaluate(()=>window.written);
  expect(text.split(/\n\n(?=日期：)/)[0]).toBe([
    '日期：'+date,'時間：10:00','預約人：測試預約 1','預約人數：2 位','','第二位預約','性別：女','預約項目：腳底按摩','預約技師：06',
  ].join('\n'));
  expect(text).toContain('預約人：測試預約 32\n預約人數：2 位');
  expect(text).not.toContain('第一位預約');
  await expect(page.locator('#bookingDayList li').last()).toContainText('已取消');
  expect(text).not.toContain('電話：');
  expect(text).not.toContain('0912345678');
  expect(text).toContain('\n\nhttps://liff.line.me/2010791619-techfixture?business=shop-a');
  fixture.copyRouteEnabled=false;
  await page.locator('#bookingDayCopy').click();
  await expect(page.locator('#bookingDayStatus')).toHaveText('請再按一次複製');
  expect((await page.evaluate(()=>window.written)).length).toBe(1);
  await page.locator('#bookingDayCopy').click();
  await expect(page.locator('#bookingDayStatus')).toContainText('已複製');
  const copies=await page.evaluate(()=>window.written);
  expect(copies).toHaveLength(2);
  expect(copies[1]).toBe(text.replace('\n\nhttps://liff.line.me/2010791619-techfixture?business=shop-a',''));

  await days.nth(1).click();
  await expect(page.locator('#bookingDayStatus')).toHaveText(nextDate+'｜沒有預約。');
  await expect(page.locator('#bookingDayCopy')).toBeHidden();
});

test('daily calendar clears stale snapshots, handles partial data and offers manual copy',async({page})=>{
  const fixture=await mockPortal(page);
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{async writeText(){throw Error('blocked');}}}));
  await page.goto(origin+'/technician/?business=shop-a');
  const days=page.locator('#bookingCalendarDates button');
  await expect(days.first()).toBeVisible();
  const date=await days.first().getAttribute('data-booking-date');
  const nextDate=await days.nth(1).getAttribute('data-booking-date');
  const row={status:'confirmed',bookingName:'甲先生',partySize:1,
    assignments:[{startAt:date+'T23:45:00',endAt:nextDate+'T00:15:00',position:1,gender:'male',technicianName:'06',items:['服務']}]};
  fixture.bookingDays={[date]:{date,complete:true,bookings:[row]},
    [nextDate]:{date:nextDate,complete:false,bookings:[row]}};
  await days.first().click();
  await page.locator('#bookingDayCopy').click();
  await expect(page.locator('#bookingDayStatus')).toHaveText('請再按一次複製');
  await page.locator('#bookingDayCopy').click();
  await expect(page.locator('#bookingDayList li')).toContainText(date+' 23:45 至 '+nextDate+' 00:15');
  await expect(page.locator('#bookingDayManualText')).toHaveValue([
    '日期：'+date,'時間：23:45','預約人：甲先生','預約人數：1 位','',
    '第一位預約','性別：男','預約項目：服務','預約技師：06',
    '', 'https://liff.line.me/2010791619-techfixture?business=shop-a',
  ].join('\n'));
  await days.nth(1).click();
  await expect(page.locator('#bookingDayStatus')).toContainText('資料不完整');
  await expect(page.locator('#bookingDayCopy')).toBeHidden();
  await expect(page.locator('#bookingDayManualText')).toHaveValue('');
  await expect(page.locator('#bookingDayList li')).toHaveCount(0);
  let finishOld;
  fixture.waitForDay=day=>day===date?new Promise(resolve=>{finishOld=resolve;}):null;
  await days.first().click();
  await expect.poll(()=>typeof finishOld).toBe('function');
  fixture.bookingDays[nextDate]={date:nextDate,complete:true,bookings:[]};
  await days.nth(1).click();
  await expect(page.locator('#bookingDayStatus')).toHaveText(nextDate+'｜沒有預約。');
  finishOld();
  fixture.waitForDay=null;
  fixture.error={action:'technician.booking.day',status:403,code:'TECHNICIAN_LINK_REQUIRED',message:'已取消配對'};
  await days.first().click();
  await expect(page.locator('#portalStatus')).toHaveText('已取消配對');
  await expect(page.locator('#bookingWorkspace')).toBeHidden();
  await expect(page.locator('#bookingDayList li')).toHaveCount(0);
});


test('uncertain outcome clears the copied day and calendar markers until a fresh authorized read reconciles it',async({page})=>{
  const fixture=await mockPortal(page);
  fixture.application={status:'approved',linked:true,displayName:'測試技師'};
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const month=today.slice(0,7)+'-01';
  const otherDate=month.slice(0,8)+'02';
  fixture.bookingMonths={[month]:{month,dates:[month,otherDate]}};
  await page.goto(origin+'/technician/?business=shop-a');
  const day=page.locator('#bookingCalendarDates button').first();
  await expect(day).toHaveAccessibleName(month+'，有預約');
  const marked=page.locator('#bookingCalendarDates [data-booked]');
  await expect(marked).toHaveCount(2);
  const date=await day.getAttribute('data-booking-date');
  const assignments=[{startAt:date+'T10:00:00',endAt:date+'T10:30:00',items:['服務']}];
  fixture.bookingDays={[date]:{date,complete:true,bookings:[{bookingName:'甲先生',status:'confirmed',assignments}]}};
  fixture.bookingRows={confirmed:[{id:'10000000-0000-4000-8000-000000000010',bookingName:'甲先生',
    startAt:date+'T10:00:00',endAt:date+'T10:30:00',updatedAt:'2026-12-01T00:00:00+00:00',canNoShow:true,assignments}]};
  fixture.loseNoShow=date;
  await day.click();
  await expect(page.locator('#bookingDayCopy')).toBeVisible();
  await page.getByRole('button',{name:'已確認預約',exact:true}).click();
  await page.getByRole('button',{name:'無故未到',exact:true}).click();
  await page.locator('#bookingNoShowChecked').check();
  await page.locator('#bookingCompletionSave').click();
  await expect(page.locator('#bookingCompletionError')).toContainText('暫時無法確認結果');
  await page.locator('#bookingCompletionCancel').click();
  await expect(page.locator('#bookingDayCopy')).toBeHidden();
  await expect(marked).toHaveCount(0);
  await expect(page.locator('#bookingDayList li')).toHaveCount(0);
  await expect(page.locator('#bookingDayStatus')).toContainText('重新整理');
  await day.click();
  expect(fixture.requests.filter(x=>x.action==='technician.booking.day')).toHaveLength(1);
  fixture.bookingMonths[month].dates=[otherDate];
  await page.locator('#refreshPortal').click();
  await expect(page.locator('#bookingDayStatus')).toHaveText(date+'｜沒有預約。');
  expect(fixture.requests.filter(x=>x.action==='technician.booking.day')).toHaveLength(2);
  await expect(marked).toHaveAccessibleName(otherDate+'，有預約');
  await expect(day).toHaveAccessibleName(date);
  expect(fixture.requests.filter(x=>x.action==='technician.booking.month')).toHaveLength(2);
});

test.describe('touch-enabled date widths',()=>{
 test.use({hasTouch:true});
for(const width of [320,390,768]) {
test('date width technician '+width+': date tap and keyboard month switching', async ({page})=>{
  const fixture=await mockPortal(page,{width});
  fixture.application={displayName:'測試技師',status:'approved',linked:true};
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const month=today.slice(0,7)+'-01';
  const empty=month===today ? month.slice(0,8)+'02' : month;
  fixture.bookingMonths={[month]:{month,dates:[today]}};
  await page.goto(origin+'/technician/?business=shop-a');
  const calendar=page.locator('#bookingCalendarDates');
  const marked=calendar.locator('[data-booking-date="'+today+'"]');
  await expect(marked).toHaveAccessibleName(today+'，有預約');
  await expect(marked).toHaveAttribute('aria-current','date');
  await expect(marked).toHaveCSS('background-color','rgb(254, 243, 199)');
  await expect(calendar.locator('[data-booking-date="'+empty+'"]')).toHaveAccessibleName(empty);
  await expect(page.locator('#vacationCalendar')).toHaveCount(0);
  await expect(page.locator('.vacation-calendar')).toHaveCount(1);
  await expect(marked).toHaveAttribute('data-vacation-date',today);
  await marked.scrollIntoViewIfNeeded();
  const box=await marked.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x+box.width).toBeLessThanOrEqual(width+.5);
  await marked.tap();
  await expect(marked).toHaveAttribute('aria-pressed','true');
  await expect(marked).toHaveCSS('background-color','rgb(254, 243, 199)');
  expect(fixture.requests.filter(x=>x.action==='technician.booking.month').map(x=>[x.business,x.month])).toEqual([['shop-a',month]]);
  await page.locator('#bookingCalendarNext').press('Enter');
  await expect(calendar.locator('[aria-label$="有預約"]')).toHaveCount(0);
  await expect.poll(()=>fixture.requests.filter(x=>x.action==='technician.booking.month').length).toBe(2);
});
}
});

test('a superseded month response cannot mark another month or steal focus',async({page})=>{
  const fixture=await mockPortal(page);
  fixture.application={displayName:'測試技師',status:'approved',linked:true};
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const month=today.slice(0,7)+'-01';
  const following=new Date(month+'T00:00:00Z');
  following.setUTCMonth(following.getUTCMonth()+1);
  const nextMonth=following.toISOString().slice(0,10);
  let release;
  const delayed=new Promise(resolve=>{release=resolve;});
  fixture.waitForBookingMonth=value=>value===month ? delayed : undefined;
  fixture.bookingMonths={[month]:{month,dates:[today]},[nextMonth]:{month:nextMonth,dates:[nextMonth]}};
  await page.goto(origin+'/technician/?business=shop-a');
  try {
    await expect(page.locator('#bookingMonthStatus')).toContainText('正在載入');
    const next=page.getByRole('button',{name:'預約日曆後一月'});
    await next.click();
    const grid=page.locator('#bookingCalendarDates');
    await expect(grid.locator('[data-booked]')).toHaveAccessibleName(nextMonth+'，有預約');
    await expect(next).toBeFocused();
    release();
    await expect(grid.locator('[data-booked]')).toHaveCount(1);
    await expect(grid.locator('[data-booked]')).toHaveAttribute('data-booking-date',nextMonth);
    await expect(next).toBeFocused();
  } finally { release(); }
});

test('technician LIFF accepts the same merchant repeated by the endpoint and invite redirect', async ({ page }) => {
  const fixture = await mockPortal(page);
  const nested = encodeURIComponent('?business=shop-a');
  // LINE may retain the endpoint query and append the identical invite query.
  await page.goto(origin + '/technician/?business=shop-a&liff.state=' + nested);
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  await page.goto(origin + '/technician/?business=shop-a&business=shop-a');
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請', { timeout: 2500 });
  await page.goto(origin + '/technician/?liff.state=' + encodeURIComponent('/?business=shop-a&business=shop-a'));
  await expect(page.locator('#applicationBadge')).toHaveText('尚未申請');
  expect(fixture.requests.filter(input => input.action === 'technician.public')).toEqual([
    {action:'technician.public',business:'shop-a'},
    {action:'technician.public',business:'shop-a'},
    {action:'technician.public',business:'shop-a'},
  ]);
});

test('AC-456-DESK technician no-show option does not recolor a confirmed booking',async({page})=>{
 const checkRecord=require('./validation/456-desk.cjs');
 await page.route('https://**',r=>r.abort());
 const fixture=await mockPortal(page,{width:320});
 fixture.application={status:'approved',linked:true,displayName:'合成技師'};
 fixture.bookingRows={confirmed:[{id:'10000000-0000-4000-8000-000000000010',bookingName:'合成甲',canComplete:true,canNoShow:true,
  updatedAt:'2026-12-01T00:00:00+00:00',assignments:[{items:['測試服務'],startAt:'2026-12-01T14:00:00',endAt:'2026-12-01T14:40:00'}]}],cancelled:[]};
 await page.goto(origin+'/technician/?business=shop-a');
 const agenda=page.getByRole('region',{name:'我的預約'});
 await agenda.getByRole('button',{name:'已確認預約'}).click();
 const row=agenda.locator('.own-bookings li').filter({hasText:'合成甲'});
 await expect(row.getByRole('button',{name:'無故未到'})).toBeVisible();
 await checkRecord(row);
 await expect(agenda.locator('[data-booking-tone]')).toHaveCount(0);
 expect(fixture.requests.some(x=>x.action==='technician.booking.no_show')).toBe(false);
});

test('AC429-TECH — paired technician sees the pending application in the read-only day calendar',async({page})=>{
  const fixture=await mockPortal(page,{width:320});
  fixture.application={status:'approved',linked:true,displayName:'技師10'};
  await page.addInitScript(()=>{
    window.written=[];
    Object.defineProperty(navigator,'clipboard',{value:{async writeText(value){window.written.push(value);}}});
  });
  await page.goto(origin+'/technician/?business=shop-a');
  const first=page.locator('#bookingCalendarDates button').first();
  await expect(first).toBeVisible();
  const date=await first.getAttribute('data-booking-date');
  fixture.bookingDays={[date]:{date,complete:true,bookings:[{status:'pending',bookingName:'會員代約',partySize:1,
    assignments:[{startAt:date+'T10:00:00',endAt:date+'T10:30:00',items:['服務 1'],position:1,gender:'female',technicianName:'10'}]}]}};
  await first.click();
  const card=page.locator('#bookingDayList li');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('【待確認】會員代約');
  await expect(card).toContainText('服務 1');
  await expect(card.getByRole('button')).toHaveCount(0);
  await page.getByRole('button',{name:'複製當日預約',exact:true}).click();
  await expect(page.locator('#bookingDayStatus')).toHaveText('請再按一次複製');
  await page.getByRole('button',{name:'複製當日預約',exact:true}).click();
  await expect.poll(()=>page.evaluate(()=>window.written[0])).toContain('【登記預約申請・待確認】');
  expect(fixture.requests.filter(x=>x.action==='technician.booking.day')).toHaveLength(1);
});

for (const width of [320,768,1280]) test('AC452-01/02/04/06/07: one protected shift calendar at '+width,async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-29T11:00:00+08:00'));
  const f=await mockPortal(page,{width});
  f.application={status:'approved',linked:true,displayName:'技師一'};
  f.schedule={workStartTime:'19:00',workEndTime:'03:00'};
  f.leavePolicy={enabled:true,editingOpen:true,restrictWindows:true,temporaryEditOpen:true,temporaryEditVersion:9,
    shift:{startTime:'19:00',endTime:'03:00'},
    windows:[{opensAt:'2026-12-29T09:00',closesAt:'2026-12-29T12:00'}],maxMonths:1,latestDate:'2027-01-31',
    shiftQuotas:[{startTime:'19:00',endTime:'03:00',maxPeople:2},{startTime:'09:00',endTime:'19:00',maxPeople:7}]};
  f.bookingMonths={'2026-12-01':{month:'2026-12-01',dates:['2026-12-29'],blockedDates:['2026-12-29','2026-12-30']},
    '2027-01-01':{month:'2027-01-01',dates:[],blockedDates:['2027-01-01'],fullDates:['2027-01-02']}};
  f.vacations=[{id:'existing',startDate:'2026-12-31',endDate:'2026-12-31',source:'admin',canRemove:false}];
  f.bookingDays={'2026-12-29':{date:'2026-12-29',complete:true,bookings:[
    {status:'confirmed',bookingName:'會員姓名'.repeat(12),assignments:[{startAt:'2026-12-29T23:30:00',endAt:'2026-12-30T01:00:00',items:['足部保養']}]}
  ]}};
  await page.goto(origin+'/technician/?business=shop-a');
  const calendar=page.locator('#bookingCalendarDates'),slot=date=>calendar.locator('[data-booking-date="'+date+'"]');
  const rules=page.locator('#vacationRules'),grant=page.locator('#vacationGrant');
  const writes=()=>f.requests.filter(input=>input.action==='technician.vacation.save');
  await expect(page.locator('.vacation-calendar')).toHaveCount(1);
  await expect(page.locator('#shiftHours')).toContainText('19:00–隔日 03:00');
  await expect(rules).toContainText('2026-12-29 09:00 至 2026-12-29 12:00');
  await expect(rules).toContainText('每日最多 2 人');
  await expect(rules).not.toContainText('7 人');
  await expect(grant).toContainText('已開放一次');
  await slot('2026-12-29').click();
  const card=page.locator('#bookingDayList .booking-assignment');
  await expect(card.locator('dt')).toHaveText(['時間','項目']);
  await expect(card.locator('dd')).toHaveText(['2026-12-29 23:30 至 2026-12-30 01:00','足部保養']);
  await expect(page.locator('#vacationSelection')).toHaveText('尚未選擇日期');
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},theme);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    expect(await calendar.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await expect(slot('2026-12-29')).toHaveCSS('background-color',theme==='dark'?'rgb(250, 204, 21)':'rgb(254, 243, 199)');
    await expect(slot('2026-12-29')).toHaveCSS('text-decoration-line','none');
    await expect(slot('2026-12-31')).toHaveCSS('text-decoration-line','underline');
  }
  await page.locator('#vacationEdit').press('Enter');
  await expect(slot('2026-12-29')).toBeDisabled();
  await expect(slot('2026-12-29')).toHaveAccessibleName(/有預約，不可排休/);
  // Overnight service also occupies the next date, without disclosing an unlisted appointment.
  await expect(slot('2026-12-30')).toHaveAccessibleName('2026-12-30（不可排休）');
  await expect(slot('2026-12-30')).toBeDisabled();
  await expect(slot('2026-12-31')).toBeEnabled();
  await slot('2026-12-31').click();
  const next=page.locator('#bookingCalendarNext'),previous=page.locator('#bookingCalendarPrevious');
  await next.click();
  await expect(slot('2027-01-01')).toBeDisabled();
  await expect(slot('2027-01-01')).toHaveAccessibleName('2027-01-01（不可排休）');
  await expect(slot('2027-01-02')).toBeDisabled();
  await expect(slot('2027-01-02')).toHaveAccessibleName(/額滿/);
  await slot('2027-01-31').click();
  await next.click();
  await expect(slot('2027-02-01')).toHaveAccessibleName(/超出可排休日期/);
  await expect(slot('2027-02-01')).toBeDisabled();
  await previous.click();
  await expect(page.locator('#vacationSelection')).toContainText('待新增 1 天，待取消 1 天');
  expect(writes()).toHaveLength(0);
  f.error={action:'technician.vacation.save',status:409,code:'TECHNICIAN_BOOKING_CONFLICT',message:'已有預約'};
  await page.locator('#saveVacation').click();
  await expect(page.locator('#portalStatus')).toHaveText('已有預約');
  await expect(grant).toBeVisible();
  await page.locator('#saveVacation').click();
  await expect(grant).toBeHidden();
  await expect(page.locator('#saveVacation')).toBeDisabled();
  expect(writes()).toHaveLength(2);
  for(const write of writes())expect(write).toMatchObject({addDates:['2027-01-31'],removeDates:['2026-12-31'],temporaryEditVersion:9});
  f.leavePolicy={...f.leavePolicy,shift:null};
  await page.locator('#refreshPortal').click();
  await expect(page.locator('#shiftHours')).toHaveText('尚未設定上班時段');
  await expect(page.locator('#workStartTime')).toHaveValue('19:00');
  await expect(rules).toContainText('2026-12-29 09:00');
  await expect(rules).not.toContainText('每日最多');
  f.leavePolicy={enabled:false,editingOpen:true,temporaryEditOpen:false};
  await page.locator('#refreshPortal').click();
  await expect(rules).toBeHidden();
  await expect(rules).toBeEmpty();
  await expect(page.locator('#vacationPolicyStatus')).toContainText('未啟用');
  await expect(page.locator('#shiftHours')).toContainText('19:00–隔日 03:00');
});

test('AC452-02: a missing month read blocks editing but permits viewing and retry',async({page})=>{
  await page.clock.setFixedTime(new Date('2026-12-30T11:00:00+08:00'));
  const f=await mockPortal(page);
  f.application={status:'approved',linked:true,displayName:'技師一'};
  f.error={action:'technician.booking.month',status:503,code:'UNAVAILABLE',message:'暫時無法載入'};
  await page.goto(origin+'/technician/?business=shop-a');
  const date=page.locator('[data-booking-date="2026-12-31"]');
  await expect(page.locator('#bookingMonthRetry')).toBeVisible();
  await date.click();
  await expect(page.locator('#bookingDayStatus')).toContainText('沒有預約');
  await page.locator('#vacationEdit').click();
  await expect(date).toBeDisabled();
  await page.locator('#bookingMonthRetry').click();
  await expect(date).toBeEnabled();
  await date.click();
  await expect(date).toHaveAttribute('data-change','add');
  f.bookingMonths={'2026-12-01':{month:'2026-12-01',dates:['2026-12-31']}};
  page.once('dialog',dialog=>dialog.accept());
  await page.locator('#refreshPortal').click();
  await expect(date).toHaveAccessibleName(/有預約，不可排休/);
  await expect(date).toBeDisabled();
  await expect(page.locator('#saveVacation')).toBeDisabled();
  expect(f.requests.filter(x=>x.action==='technician.vacation.save')).toEqual([]);
});

test('AC452-02: shortening or disabling month 24 preserves only the existing leave removal',async({page})=>{
  await page.clock.setFixedTime(new Date('2027-01-01T11:00:00+08:00'));
  const f=await mockPortal(page,{width:320});
  f.application={status:'approved',linked:true,displayName:'技師一'};
  f.leavePolicy={editingOpen:true,enabled:true,latestDate:'2029-01-31'};
  f.vacations=[{id:'old-shift',startDate:'2029-01-31',endDate:'2029-01-31',canRemove:true,source:'technician'}];
  await page.goto(origin+'/technician/?business=shop-a');
  await page.locator('#vacationEdit').click();
  await page.locator('#bookingCalendarNext').evaluate(next=>{for(let i=0;i<24;i++)next.click();});
  const fresh=page.locator('[data-vacation-date="2029-01-30"]');
  const old=page.locator('[data-vacation-date="2029-01-31"]');
  await expect(fresh).toBeEnabled();
  for(const policy of [{enabled:true,latestDate:'2027-02-28'},{enabled:false}]){
    f.leavePolicy={editingOpen:true,...policy};
    await page.locator('#refreshPortal').click();
    await expect(page.locator('#vacationPolicyStatus')).toContainText(policy.enabled?'2027-02-28':'未啟用');
    await expect(old).toBeEnabled();
    await expect(fresh).toBeDisabled();
  }
  await old.click();
  await expect(old).toHaveAttribute('data-change','remove');
  await page.locator('#saveVacation').click();
  await expect(old).toHaveAttribute('data-saved','false');
  await expect(old).toBeDisabled();
  expect(f.requests.filter(input=>input.action==='technician.vacation.save')).toEqual([
    expect.objectContaining({addDates:[],removeDates:['2029-01-31']}),
  ]);
});

test('AC452-04: live policy changes and clearing re-read the server without losing the active calendar',async({page})=>{
  await page.clock.setFixedTime(new Date('2027-01-04T10:00:00+08:00'));
  const f=await mockPortal(page,{width:320});
  f.application={status:'approved',linked:true,displayName:'技師一'};
  f.leaveWatch=true;
  f.leavePolicy={revision:0,enabled:false,editingOpen:true};
  f.bookingMonths={'2027-01-01':{month:'2027-01-01',dates:['2027-01-05'],blockedDates:['2027-01-05']}};
  await page.addInitScript(url=>{
    const transport=window.fetch.bind(window);
    window.leaveStreams=[];
    window.fetch=(path,init)=>{
      if(path!==url||!init?.body||JSON.parse(init.body).action!=='technician.leave.watch')return transport(path,init);
      const channel={body:JSON.parse(init.body),signal:init.signal};window.leaveStreams.push(channel);
      return Promise.resolve(new Response(new ReadableStream({
        start(c){
          channel.send=frame=>c.enqueue(new TextEncoder().encode(JSON.stringify(frame)+'\n'));
          channel.send({type:'revision',revision:0});
        },
      }),{headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}}));
    };
  },endpoint);
  await page.goto(origin+'/technician/?business=shop-a');
  const emit=value=>page.evaluate(frame=>window.leaveStreams[0].send(frame),value);
  const readCount=()=>f.requests.filter(x=>x.action==='technician.bootstrap').length;
  const rules=page.locator('#vacationRules');
  const jan5=page.locator('[data-booking-date="2027-01-05"]'),jan6=page.locator('[data-booking-date="2027-01-06"]');
  await page.locator('#vacationEdit').click();
  await expect(jan5).toBeDisabled();
  await jan6.click();
  expect(await page.evaluate(()=>window.leaveStreams.map(s=>s.body))).toEqual([
    {business:'shop-a',action:'technician.leave.watch',idToken:staffToken},
  ]);
  expect(readCount()).toBe(1);
  f.leavePolicy={revision:1,enabled:true,editingOpen:true,restrictWindows:true,
    windows:[{opensAt:'2027-01-04T08:00',closesAt:'2027-01-04T12:30'}]};
  await emit({type:'revision',revision:1});
  await expect(rules).toContainText('2027-01-04 08:00 至 2027-01-04 12:30');
  await expect(jan6).toHaveAttribute('aria-pressed','true');
  await expect(jan5).toBeDisabled();
  await page.locator('#saveVacation').click();
  await expect(page.locator('#portalStatus')).toContainText('已儲存 1 天');
  await expect(jan6).toHaveAttribute('data-saved','true');
  expect(await page.evaluate(()=>window.leaveStreams.length)).toBe(1);
  f.leavePolicy={revision:2,enabled:true,editingOpen:false,restrictWindows:true,windows:[]};
  await emit({type:'revision',revision:2});
  await expect(rules).toBeHidden();
  await expect(page.locator('#vacationPolicyStatus')).toContainText('目前未開放排休');
  await expect(jan6).toHaveAttribute('data-saved','true');
  await expect(jan6).toBeDisabled();
  expect(readCount()).toBe(3);
  await emit({type:'revoked',status:403});
  await expect(page.locator('#vacationsPanel')).toBeHidden();
  expect(await page.evaluate(()=>window.leaveStreams[0].signal.aborted)).toBe(true);
});
