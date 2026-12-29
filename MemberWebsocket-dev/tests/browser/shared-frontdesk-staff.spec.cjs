const { test, expect } = require('playwright/test');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');

const root = path.resolve(__dirname, '../..');
const project = 'https://fixturetest.supabase.co';
const endpoint = project + '/functions/v1/frontdesk-shared-api';
const config = { supabaseUrl: project, supabaseFunctionUrl: project + '/functions/v1/api', supabasePublishableKey: 'public' };
const liffId = '2010111111-shared-fixture', token = 'synthetic-shared-staff-token';
const bookingA = '10000000-0000-4000-8000-000000000001', bookingB = '10000000-0000-4000-8000-000000000002';
const vacationTech = '10000000-0000-4000-8000-000000000003';
const conflictId = 'custom_10000000-0000-4000-8000-000000000004';
const stores = [
  { business: 'shop-a', name: '甲商家', canConfirm: true, canReject: false, canNotify: true },
  { business: 'shop-b', name: '乙商家', canConfirm: false, canReject: true, canNotify: false },
  { business: 'shop-c', name: '丙商家', canConfirm: false, canReject: false, canNotify: true },
];
const booking = (id, name, overrides = {}) => ({
  id, name, status: 'pending', updatedAt: '2026-12-04T09:00:00+08:00', phone: '0912345678', partySize: 1,
  bookingDate: '2026-12-05', startAt: '2026-12-05T09:00:00+08:00', endAt: '2026-12-05T10:00:00+08:00',
  services: [{ title: '腳底放鬆', quantity: 1 }], ...overrides,
});
let server;
let origin;
test.beforeAll(async () => {
  const assets = {
    '/frontdesk-shared/': ['frontdesk-shared/index.html', 'text/html; charset=utf-8'],
    '/frontdesk-shared/app.js': ['frontdesk-shared/app.js', 'application/javascript'],
    '/frontdesk-browser-idle.js': ['frontdesk-browser-idle.js', 'application/javascript'],
    '/frontdesk-shared/styles.css': ['frontdesk-shared/styles.css', 'text/css'],
    '/frontdesk-edit-form.js':['frontdesk-edit-form.js','application/javascript'],
    '/frontdesk-member-edit-comparison.js':['frontdesk-member-edit-comparison.js','application/javascript'],
    '/frontdesk-edit-form.css':['frontdesk-edit-form.css','text/css'],
    '/booking/contact-phone.js':['booking/contact-phone.js','application/javascript'],
    '/booking/service-type-color.js':['booking/service-type-color.js','application/javascript'],
    '/booking/service-category-picker.js':['booking/service-category-picker.js','application/javascript'],
    '/booking/service-category-picker.css':['booking/service-category-picker.css','text/css'],
    '/booking/required-scroll.js':['booking/required-scroll.js','application/javascript'],'/booking/service-price-sort.js':['booking/service-price-sort.js','application/javascript'],
    '/frontdesk-conflict-cadence.js':['frontdesk-conflict-cadence.js','application/javascript'],
    '/frontdesk-technician-tabs.js':['frontdesk-technician-tabs.js','application/javascript'],
    '/frontdesk-technician-tabs.css':['frontdesk-technician-tabs.css','text/css'],
    '/theme.js': ['theme.js', 'application/javascript'],
    '/theme.css': ['theme.css', 'text/css'],
  };
  server = http.createServer((req,res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/config/config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(config));
      return;
    }
    const asset = assets[url.pathname];
    if (!asset) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': asset[1] });
    res.end(fs.readFileSync(path.join(root,asset[0])));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});
test.afterAll(async () => { if (server) await new Promise(resolve => server.close(resolve)); });

async function setup(page, options = {}) {
  const fixture = {
    requests: [], staff: Object.hasOwn(options,'staff') ? options.staff : { status: 'approved', displayName: '測試人員' },
    stores: structuredClone(stores), bookings: { 'shop-a': [booking(bookingA, '甲客戶')], 'shop-b': [booking(bookingB, '乙客戶')] },
    history: {}, policies: {}, cadences: {}, hold: null, error: null, enabled: true, notificationResults: {}, bookingPages: {},
  };
  await page.setViewportSize({ width: options.width || 390, height: 844 });
  await page.route('https://static.line-scdn.net/**', route => route.fulfill({ body: '' }));
  await page.addInitScript(({ token, inClient }) => {
    let loggedIn = true;
    window.lineCalls = [];
    window.liff = {
      async init(input) { lineCalls.push(['init', input.liffId]); },
      isInClient: () => inClient,
      isLoggedIn: () => loggedIn,
      logout() { loggedIn = false; lineCalls.push(['logout']); },
      login(input) { lineCalls.push(['login', input.redirectUri]); },
      getIDToken() { lineCalls.push(['token']); return token; },
    };
  }, { token, inClient: options.inClient !== false });
  await page.route(endpoint, async route => {
    const headers = {
      'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type,apikey',
      'Access-Control-Allow-Methods': 'POST,OPTIONS',
    };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const input = route.request().postDataJSON();
    fixture.requests.push(input);
    const ok = data => route.fulfill({ status: 200, headers, json: { ok: true, data } });
    const fail = (status, code, message, details) => route.fulfill({ status, headers, json: { ok: false, error: { code, message, details } } });
    if (input.action === 'shared-frontdesk.public') return ok({ enabled: fixture.enabled, liffId, ...(options.idlePolicy?{idlePolicyVersion:options.idlePolicy===2?2:1}:{}) });
    if (input.action === 'shared-frontdesk.idle' && options.idlePolicy) return ok({active:true});
    if (input.idToken !== token) return fail(401, 'AUTH_INVALID', 'LINE 登入失效。');
    if (input.action === 'shared-frontdesk.bootstrap') {
      if (fixture.bootstrapError) {
        const status = fixture.bootstrapError;
        fixture.bootstrapError = null;
        return fail(status, 'FIXTURE_ERROR', status === 403 ? '授權已失效。' : '權限暫時讀取失敗。');
      }
      const state=structuredClone({ staff: fixture.staff, stores: fixture.staff?.status === 'approved' ? fixture.stores : [],...(fixture.technicianWorkspace?{technicianWorkspace:true}:{}),
        ...(fixture.reviewDestination&&input.reviewBusiness==='shop-a'?{pendingRedirectUrl:fixture.reviewDestination}:{}) });
      if(fixture.bootstrapHold){
        const hold=fixture.bootstrapHold;fixture.bootstrapHold=null;
        hold.started.resolve();await hold.released.promise;
      }
      return ok(state);
    }
    if (input.action === 'shared-frontdesk.apply') {
      fixture.staff = { status: 'pending', displayName: '測試人員' };
      return ok(fixture.staff);
    }
    if(options.accessWatch&&input.action==='shared-frontdesk.sync.status'&&input.alertSnapshot?.accessOnly===true)return ok({});
    const store = fixture.stores.find(item => item.business === input.business);
    const verify = input.action === 'shared-frontdesk.notifications.verify';
    if (!store || fixture.staff?.status !== 'approved' || (verify ? !store.canNotify : !store.canConfirm && !store.canReject))
      return fail(403, 'BUSINESS_FORBIDDEN', '此商家沒有操作權限。');
    if (fixture.hold?.action === input.action && fixture.hold.business === input.business) {
      const hold = fixture.hold;
      fixture.hold = null;
      hold.started.resolve();
      await hold.released.promise;
    }
    if (fixture.error?.action === input.action && fixture.error.business === input.business) {
      const error = fixture.error;
      fixture.error = null;
      return fail(error.status, error.code || 'FIXTURE_ERROR', error.message, error.details);
    }
    if (verify) return ok(fixture.notificationResults[input.business] || { verified: true });
    if (input.action==='shared-frontdesk.booking.technicians')return ok(fixture.techRosters?.[input.business]);
    if (input.action==='shared-frontdesk.booking.technician.list')return ok({bookings:(fixture.bookings[input.business]||[]).filter(x=>
      x.status===(input.status==='confirmed'?'confirmed':'pending')&&x.technicianId===input.technicianId&&
      (input.status==='confirmed'||input.status==='pending'||(x.reviewKind||'new')===input.status))});
    if (input.action === 'shared-frontdesk.bookings') {
      const page = fixture.bookingPages[input.business]?.[input.cursor?.id || 'first'];
      return ok({
        bookings: page?.bookings || fixture.bookings[input.business], nextCursor: page?.nextCursor || null,
        rejectionSettings: fixture.policies[input.business] || {},
        conflictCadence: fixture.cadences[input.business] || null,
      });
    }
    if (input.action==='shared-frontdesk.booking.edit.options') return ok(fixture.editOptions);
    if (input.action==='shared-frontdesk.booking.edit.slots') return ok(fixture.editSlots);
    if (input.action==='shared-frontdesk.booking.edit.save') return ok({changed:true});
    if (input.action === 'shared-frontdesk.history')
      return store.canReject ? ok({items: fixture.history[input.business] || []})
        : fail(403, 'SHARED_FRONTDESK_STORE_FORBIDDEN');
    if (!['shared-frontdesk.booking.update','shared-frontdesk.booking.reject-phone'].includes(input.action))
      return fail(400, 'INVALID_ACTION', '不合法操作。');
    if (input.status === 'confirmed' ? !store.canConfirm : !store.canReject)
      return fail(403, 'BUSINESS_FORBIDDEN', '此商家沒有該操作權限。');
    fixture.bookings[input.business] = (fixture.bookings[input.business] || []).filter(row => row.id !== input.bookingId);
    return ok({ bookingId: input.bookingId, status: input.status });
  });
  return fixture;
}

test('AC-SHARED-STAFF-001: signup cannot open stores before approval, approved staff chooses only one opted-in store', async ({ page }) => {
  const fixture = await setup(page, { staff: null, width: 320 });
  await page.goto(origin + '/frontdesk-shared/');
  await expect(page.locator('#staffBadge')).toHaveText('待審核');
  expect(fixture.requests).toEqual([
    { action: 'shared-frontdesk.public' }, { action: 'shared-frontdesk.bootstrap', idToken: token },
    { action: 'shared-frontdesk.apply', idToken: token }, { action: 'shared-frontdesk.bootstrap', idToken: token },
  ]);
  expect(await page.evaluate(() => lineCalls)).toEqual([['init', liffId], ['token']]);
  await expect(page.getByRole('combobox', { name: '商家', exact: true })).toBeHidden();
  await expect(page.locator('#bookingPanel')).toBeHidden();
  await page.reload();
  await expect(page.locator('#staffBadge')).toHaveText('待審核');
  expect(fixture.requests.filter(input => input.action==='shared-frontdesk.apply')).toHaveLength(1);
  fixture.staff.status = 'approved';
  await page.getByRole('button', { name: '重新整理權限' }).click();
  await expect(page.locator('#staffBadge')).toHaveText('已核准');
  const picker = page.getByRole('combobox', { name: '商家', exact: true });
  await expect(picker.locator('option')).toHaveText(['請選擇一家商家','甲商家','乙商家','丙商家']);
  expect(fixture.requests.some(input => input.action === 'shared-frontdesk.bookings')).toBe(false);
  await picker.selectOption('shop-c');
  await expect(page.locator('#storePermissions')).toContainText('不開放查看或處理預約');
  await expect(page.locator('#bookingPanel')).toBeHidden();
  expect(fixture.requests.some(input => 'business' in input)).toBe(false);
  await picker.selectOption('shop-a');
  await expect(page.locator('#bookingList')).toContainText('甲客戶');
  await expect(page.getByRole('button', { name: '確認預約', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '拒絕預約', exact: true })).toBeHidden();
  await expect(page.locator('#historyPanel')).toBeHidden();
  expect(fixture.requests.some(input => input.action === 'shared-frontdesk.history')).toBe(false);
  expect(fixture.requests.filter(input => input.action === 'shared-frontdesk.bookings').map(input=>input.business)).toEqual(['shop-a']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
});

test('member edit comparison is scoped to the reviewed shared shop and old records never invent an original', async ({page})=>{
 const fixture=await setup(page,{width:320});
 fixture.bookings['shop-a'][0].memberEditComparison={available:true,
   before:{startAt:'2099-11-20T09:00:00',endAt:'2099-11-20T10:00:00',participants:[{position:1,technician:'06',items:[{title:'原甲服務',quantity:1}]}]},
   after:{startAt:'2099-11-20T10:00:00',endAt:'2099-11-20T11:00:00',participants:[{position:1,technician:'10',items:[{title:'新甲服務',quantity:1}]}]}};
 fixture.bookings['shop-b'][0].memberEditComparison={available:false};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const comparison=page.locator('.member-edit-comparison');
 await expect(comparison.locator('[data-comparison-side=before]')).toContainText('原甲服務');
 await expect(comparison.locator('[data-comparison-side=after]')).toContainText('新甲服務');
 await page.getByRole('combobox',{name:'商家',exact:true}).selectOption('shop-b');
 await expect(comparison).toContainText('未保留原預約資料');
 await expect(comparison.locator('[data-comparison-side]')).toHaveCount(0);
 await expect(page.locator('#bookingList')).not.toContainText('原甲服務');
});
test('AC-SHARED-STAFF-002: merchant switch aborts stale reads and never exposes or queries legacy conflict history', async ({ page }) => {
  const fixture = await setup(page);
  const hold = { action: 'shared-frontdesk.bookings', business: 'shop-a', started: Promise.withResolvers(), released: Promise.withResolvers() };
  fixture.hold = hold;
  fixture.history['shop-b'] = [{ booking: booking(bookingB, '乙歷史客戶'), phoneBooking: booking(bookingA,'電話私人姓名') }];
  await page.goto(origin + '/frontdesk-shared/?business=shop-a');
  try {
    await hold.started.promise;
    const picker = page.getByRole('combobox', { name: '商家', exact: true });
    await picker.selectOption('shop-b');
    await expect(page.locator('#bookingList')).toContainText('乙客戶');
    await expect(page.getByRole('button', { name: '拒絕預約', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '確認預約', exact: true })).toBeHidden();
    await expect(page.getByText('衝突預約處理紀錄', { exact: true })).toHaveCount(0);
    await expect(page.locator('#historyPanel')).toHaveCount(0);
    const initialReads = fixture.requests.filter(x => x.action === 'shared-frontdesk.bookings').length;
    await page.getByRole('button', { name: '更新預約', exact: true }).click();
    await expect.poll(() => fixture.requests.filter(x => x.action === 'shared-frontdesk.bookings').length).toBe(initialReads + 1);
    await expect(page.locator('#bookingList')).toContainText('乙客戶');
    expect(fixture.requests.filter(x => x.action === 'shared-frontdesk.history')).toHaveLength(0);
    await picker.selectOption('shop-c');
    await expect(page.locator('#bookingPanel')).toBeHidden();
    await expect(page.locator('#historyList')).toHaveCount(0);
    await expect(page.locator('#bookingList')).toBeEmpty();
  } finally { hold.released.resolve(); }
  await expect(page.locator('#storePermissions')).toContainText('不開放查看或處理預約');
  await expect(page.locator('#bookingList')).toBeEmpty();
});

test('AC-SHARED-STAFF-003: scoped confirm, uncertain retries retain operation ID, and revoked stores immediately clear', async ({ page }) => {
  const fixture = await setup(page);
  fixture.error = { action:'shared-frontdesk.booking.update', business:'shop-a', status:503, message:'網路中斷' };
  await page.goto(origin + '/frontdesk-shared/?business=shop-a');
  await expect(page.locator('#bookingList')).toContainText('甲客戶');
  await page.getByRole('button', { name:'確認預約', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '確認預約', exact: true });
  await expect(dialog).toContainText('甲商家');
  await dialog.getByRole('button', { name:'送出確認預約' }).click();
  await expect(dialog).toContainText('結果尚未確認');
  await dialog.getByRole('button', { name:'重試相同操作' }).click();
  await expect(page.locator('#bookingStatus')).toContainText('確認預約已完成');
  const writes = fixture.requests.filter(input => input.action === 'shared-frontdesk.booking.update');
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toEqual(expect.objectContaining({
    business: 'shop-a', bookingId: bookingA, status: 'confirmed', expectedUpdatedAt: '2026-12-04T09:00:00+08:00',
  }));
  await page.getByRole('combobox', { name: '商家', exact: true }).selectOption('shop-b');
  await expect(page.locator('#bookingList')).toContainText('乙客戶');
  fixture.stores = fixture.stores.filter(store => store.business !== 'shop-b');
  await page.getByRole('button', { name:'更新預約' }).click();
  await expect(page.locator('#bookingPanel')).toBeHidden();
  await expect(page.locator('#bookingList')).toBeEmpty();
  await expect(page.getByRole('combobox',{name:'商家',exact:true}).locator('option')).toHaveText(['請選擇一家商家','甲商家','丙商家']);
});

test('AC-SHARED-STAFF-004: tenant policy requires real booked vacation technician and the paired overnight conflict payload', async ({ page }) => {
  const fixture = await setup(page);
  fixture.bookings['shop-b'] = [
    booking(bookingB,'乙修改客戶',{
      reviewKind:'modification', startAt:'2026-12-06T00:10:00+08:00', endAt:'2026-12-06T00:50:00+08:00',
      totalDurationMinutes:40, vacationTechnicians:[{id:vacationTech,name:'休假的乙技師'}],
    }),
  ];
  fixture.cadences['shop-b'] = { startStep:10,durationMin:30,durationMax:90,durationStep:2 };
  fixture.policies['shop-b'] = { reasons: [{ id:'technician_leave',label:'不可用的一般預約理由' }],
    modification:{reasons:[
      { id: conflictId, label: '現場衝突及技師休假', enabled:true, hasVacationTechnicians:true, requiresConflictTime:true },
    ]} };
  await page.goto(origin + '/frontdesk-shared/?liff.state=' + encodeURIComponent('/?business=shop-b'));
  await page.getByRole('button',{name:'拒絕修改預約',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'拒絕修改預約'});
  await expect(dialog.getByRole('combobox',{name:'拒絕原因',exact:true}).locator('option')).toHaveText(['目前沒有可用的拒絕原因']);
  await expect(dialog).toContainText('須同時具備確認與拒絕權限');
  await dialog.getByRole('button',{name:'取消'}).click();
  fixture.stores.find(store => store.business === 'shop-b').canConfirm = true;
  await page.getByRole('button',{name:'重新整理權限'}).click();
  await expect(page.getByRole('button',{name:'確認修改預約',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'拒絕修改預約',exact:true}).click();
  await expect(dialog.getByRole('combobox',{name:'拒絕原因',exact:true}).locator('option')).toHaveText(['請選擇拒絕原因','現場衝突及技師休假']);
  await dialog.getByRole('combobox',{name:'拒絕原因',exact:true}).selectOption(conflictId);
  const submit = dialog.getByRole('button',{name:'確認拒絕並登記現場預約'});
  await expect(submit).toBeDisabled();
  await expect(dialog.getByRole('combobox',{name:'衝突預約時間',exact:true}).locator('option')).toHaveText([
    '請選擇開始時間','隔日 00:10','隔日 00:20','隔日 00:30','隔日 00:40','隔日 00:50',
  ]);
  await dialog.getByRole('combobox',{name:'衝突預約時間',exact:true}).selectOption('00:50');
  const duration=dialog.getByRole('combobox',{name:'衝突預約總時長',exact:true});
  await expect(duration.locator('option')).toHaveCount(32);
  await expect(duration.locator('option[value="31"]')).toHaveCount(0);
  await duration.selectOption('32');
  await expect(submit).toBeDisabled();
  await dialog.getByRole('checkbox',{name:'休假的乙技師'}).check();
  await submit.click();
  await expect(page.locator('#bookingStatus')).toContainText('拒絕修改預約已完成');
  expect(fixture.requests.filter(x => x.action === 'shared-frontdesk.history')).toHaveLength(0);
  const request = fixture.requests.find(input => input.action === 'shared-frontdesk.booking.reject-phone');
  expect(request).toEqual({ action: 'shared-frontdesk.booking.reject-phone', idToken:token, business:'shop-b',
    bookingId:bookingB,status:'rejected',expectedUpdatedAt:'2026-12-04T09:00:00+08:00',requestId:expect.any(String),
    rejectionReason:conflictId,vacationTechnicianIds:[vacationTech],phoneRequestId:expect.stringMatching(/^PHONE-[a-f0-9-]{36}$/),
    startTime:'00:50',totalDurationMinutes:32 });
});

test('AC-SHARED-STAFF-005: forged merchant link never fetches queue; stale external login requires a one-use callback', async ({ page }) => {
  const fixture = await setup(page,{inClient:false});
  await page.goto(origin + '/frontdesk-shared/?business=forged-shop');
  await expect.poll(() => page.evaluate(() => lineCalls.map(call => call[0]))).toEqual(['init','logout','login']);
  const callback = await page.evaluate(() => lineCalls.at(-1)[1]);
  expect(fixture.requests).toEqual([{action:'shared-frontdesk.public'}]);
  await page.goto(callback);
  await expect(page.locator('#staffBadge')).toHaveText('已核准');
  await expect(page.locator('#portalStatus')).toContainText('這家商家目前沒有授權');
  await expect(page.locator('#bookingPanel')).toBeHidden();
  await page.goto(callback);
  await expect(page.locator('#portalStatus')).toContainText('無法確認這次 LINE 登入');
  expect(fixture.requests.filter(input => input.action === 'shared-frontdesk.bootstrap')).toHaveLength(1);
  expect(fixture.requests.some(input => 'business' in input)).toBe(false);
});

test('AC-SHARED-STAFF-006: reject-only grant can reject by ordinary reason without touching paired booking', async ({ page }) => {
  const fixture = await setup(page);
  fixture.policies['shop-b'] = { reasons: [
    { id: 'technician_leave', label: '休假，請重新預約', enabled: true },
    { id: conflictId, label: '需要同步確認新預約', enabled: true, requiresConflictTime: true },
  ] };
  await page.goto(origin + '/frontdesk-shared/?business=shop-b');
  await page.getByRole('button', { name: '拒絕預約', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '拒絕預約', exact: true });
  const reasons = dialog.getByRole('combobox', { name: '拒絕原因', exact: true });
  await expect(reasons.locator('option')).toHaveText(['請選擇拒絕原因','休假，請重新預約']);
  await reasons.selectOption('technician_leave');
  await dialog.getByRole('button', { name:'送出拒絕預約' }).click();
  await expect(page.locator('#bookingStatus')).toContainText('拒絕預約已完成');
  const writes = fixture.requests.filter(input => input.action.startsWith('shared-frontdesk.booking.'));
  expect(writes).toHaveLength(1);
  expect(writes[0]).toEqual({
    action:'shared-frontdesk.booking.update', idToken:token, business:'shop-b',
    bookingId:bookingB,status:'rejected',expectedUpdatedAt:'2026-12-04T09:00:00+08:00',
    requestId:expect.any(String),rejectionReason:'technician_leave',
  });
});

test('AC-SHARED-STAFF-007: disabled portal never initializes LIFF or sends a private request', async ({ page }) => {
  const fixture = await setup(page);
  fixture.enabled = false;
  await page.goto(origin + '/frontdesk-shared/?business=shop-a');
  await expect(page.locator('#portalStatus')).toContainText('目前未開放共用櫃檯');
  await expect(page.locator('#bookingPanel')).toBeHidden();
  await expect(page.locator('#staffPanel')).toBeHidden();
  expect(fixture.requests).toEqual([{action:'shared-frontdesk.public'}]);
  expect(await page.evaluate(() => lineCalls)).toEqual([]);
});

test('AC-SHARED-STAFF-008: notify-only can verify that merchant, with a validated OA link but no booking reads', async ({ page }) => {
  const fixture = await setup(page, {width:320});
  fixture.notificationResults['shop-c']={verified:false,oaId:'@shopc',message:'請先加入丙商家的官方帳號。'};
  await page.goto(origin + '/frontdesk-shared/?business=shop-c');
  const verify = page.getByRole('button',{name:'驗證通知',exact:true});
  await expect(verify).toBeVisible();
  await expect(page.locator('#bookingPanel')).toBeHidden();
  const link = page.getByRole('link',{name:'加入商家的 LINE 通知官方帳號'});
  await expect(link).toBeHidden();
  await verify.click();
  await expect(page.locator('#notificationStatus')).toHaveText('請先加入丙商家的官方帳號。');
  await expect(link).toHaveAttribute('href','https://line.me/R/ti/p/%40shopc');
  fixture.notificationResults['shop-c']={verified:true};
  await verify.click();
  await expect(page.locator('#notificationStatus')).toContainText('已驗證 丙商家');
  expect(fixture.requests.filter(input => input.business)).toEqual(Array.from({length:2},() => ({
    action:'shared-frontdesk.notifications.verify',business:'shop-c',idToken:token,
  })));
  await page.getByRole('combobox',{name:'商家',exact:true}).selectOption('shop-b');
  await expect(verify).toBeHidden();
  await expect(page.locator('#notificationStatus')).toBeEmpty();
  await expect(page.locator('#notificationOaLink')).not.toHaveAttribute('href',/./);
  await expect(page.locator('#bookingList')).toContainText('乙客戶');
});

test('AC-SHARED-STAFF-009: switching merchant discards late notification verification and a hostile OA URL', async ({ page }) => {
  const fixture = await setup(page);
  fixture.stores.find(store => store.business==='shop-a').oaId='javascript:alert(1)';
  fixture.notificationResults['shop-c']={verified:true,oaId:'@oldshop'};
  const hold={action:'shared-frontdesk.notifications.verify',business:'shop-c',started:Promise.withResolvers(),
    released:Promise.withResolvers()};
  fixture.hold=hold;
  await page.goto(origin+'/frontdesk-shared/?business=shop-c');
  const verify=page.getByRole('button',{name:'驗證通知',exact:true});
  try {
    await verify.click();
    await hold.started.promise;
    await expect(verify).toBeDisabled();
    await page.getByRole('combobox',{name:'商家',exact:true}).selectOption('shop-a');
    await expect(page.locator('#bookingList')).toContainText('甲客戶');
  } finally {hold.released.resolve();}
  await expect(verify).toBeEnabled();
  await expect(page.locator('#notificationStatus')).toBeEmpty();
  await expect(page.locator('#notificationOaLink')).not.toHaveAttribute('href',/./);
  expect(fixture.requests.filter(input=>input.action==='shared-frontdesk.bookings').map(input=>input.business)).toEqual(['shop-a']);
});

test('AC-SHARED-STAFF-010: pending pages are loaded manually with a tenant-scoped cursor and never mixed', async ({page}) => {
  const fixture=await setup(page);
  const cursor={id:bookingA,startAt:'2026-12-05T09:00:00.123456'};
  fixture.bookingPages['shop-a']={
    first:{bookings:[booking(bookingA,'甲商家第一頁客戶')],nextCursor:cursor},
    [bookingA]:{bookings:[booking(bookingB,'甲商家第二頁客戶')],nextCursor:null},
  };
  await page.goto(origin+'/frontdesk-shared/?business=shop-a');
  const previous=page.getByRole('button',{name:'上一頁',exact:true}), next=page.getByRole('button',{name:'下一頁',exact:true});
  const pageLabel=page.locator('#bookingPageLabel'), list=page.locator('#bookingList');
  const reads=()=>fixture.requests.filter(input=>input.action==='shared-frontdesk.bookings');
  await expect(list).toContainText('甲商家第一頁客戶');
  await expect(pageLabel).toHaveText('第 1 頁');
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  expect(reads()).toEqual([{action:'shared-frontdesk.bookings',business:'shop-a',idToken:token}]);
  await next.click();
  await expect(pageLabel).toHaveText('第 2 頁');
  await expect(list).toContainText('甲商家第二頁客戶');
  await expect(list).not.toContainText('甲商家第一頁客戶');
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();
  expect(reads()[1]).toEqual({action:'shared-frontdesk.bookings',business:'shop-a',idToken:token,cursor});
  await previous.click();
  await expect(list).toContainText('甲商家第一頁客戶');
  expect(reads()[2]).not.toHaveProperty('cursor');
  const hold={action:'shared-frontdesk.bookings',business:'shop-a',started:Promise.withResolvers(),
    released:Promise.withResolvers()};
  fixture.hold=hold;
  try {
    await next.click();
    await hold.started.promise;
    await page.getByRole('combobox',{name:'商家',exact:true}).selectOption('shop-b');
    await expect(list).toContainText('乙客戶');
    await expect(page.locator('#bookingPagination')).toBeHidden();
  } finally {hold.released.resolve();}
  expect(reads().at(-1)).toEqual({action:'shared-frontdesk.bookings',business:'shop-b',idToken:token});
  await expect(list).not.toContainText('甲商家第二頁客戶');
});

test.describe('touch-enabled date widths',()=>{
 test.use({hasTouch:true});
for(const width of [320,390,768]) {
test('date width '+width+' shared editor keeps the original date and sends same-day time, people and new technician to the selected shop',async({page})=>{
 const fixture=await setup(page,{width});
 await page.setViewportSize({width,height:520});
 fixture.bookings['shop-a'][0].participants=[{position:1,technician:'甲技師',services:[{title:'腳底放鬆'}]}];
 fixture.editOptions={bookingId:bookingA,bookingDate:'2026-12-05',startTime:'09:00',
  updatedAt:fixture.bookings['shop-a'][0].updatedAt,maxPartySize:2,
  technicians:[{id:vacationTech,name:'甲技師'}],serviceTypes:['身體','腳底','肩頸'],services:[{id:conflictId,active:true,name:'腳底放鬆',type:'腳底',priceAmount:800},{id:'shoulder',active:true,name:'肩頸',type:'肩頸',priceAmount:450},{id:'body-high',active:true,name:'A 身體',type:'身體',priceAmount:1650},{id:'body-low',active:true,name:'Z 身體',type:'身體',priceAmount:1100}],
  participants:[{position:1,technicianId:null,items:[{serviceId:conflictId,quantity:1}]}]};
 fixture.editSlots={bookingId:bookingA,bookingDate:'2026-12-05',slots:[
  {startTime:'10:00',endTime:'11:00',available:false},{startTime:'14:00',endTime:'15:00',available:true}]};
 page.on('dialog',dialog=>dialog.accept());
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'修改預約'});
 await expect(editor).toContainText('原日期及預約狀態不變');
 await expect(editor.locator('input[type="date"]')).toHaveCount(0);
 const dateLabel=editor.locator('.frontdesk-edit-heading').getByText('2026-12-05 09:00 ～ 10:00',{exact:true});
 await expect(dateLabel).toHaveText('2026-12-05 09:00 ～ 10:00');
 await dateLabel.scrollIntoViewIfNeeded();
 const dateBounds=await dateLabel.boundingBox();
 expect(dateBounds.x).toBeGreaterThanOrEqual(0);
 expect(dateBounds.x+dateBounds.width).toBeLessThanOrEqual(width+.5);
 if(await page.evaluate(()=>navigator.maxTouchPoints>0)) await dateLabel.tap();
 else await dateLabel.click();
 await expect(dateLabel).toHaveText('2026-12-05 09:00 ～ 10:00');
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.slots')).toHaveLength(0);
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.save')).toHaveLength(0);

 const firstCard=editor.locator('[data-edit-person="0"]');
 await expect(firstCard.locator('summary [aria-hidden="true"]')).toHaveText('⌄');
 await expect(firstCard.locator('summary').getByText('第 1 位預約',{exact:true})).toBeVisible();
 await expect(firstCard).toHaveCSS('--participant-rgb','131 113 94');
 await expect(firstCard.getByRole('combobox',{name:'預約人性別',exact:true})).toBeDisabled();
 await expect(firstCard.getByRole('combobox',{name:'預約技師',exact:true})).toBeVisible();
 const firstServices=editor.locator('[data-edit-person="0"]').getByRole('group',{name:'選擇服務項目'});
 const available=firstServices.getByRole('group',{name:'可選項目',exact:true});
 const current=firstServices.getByRole('group',{name:'目前選擇',exact:true});
 await expect(available).toBeVisible();
 await expect(current).toBeVisible();
 await expect(current.getByText('腳底放鬆',{exact:true})).toBeVisible();
 await expect(current.getByRole('button',{name:/移除.*腳底放鬆/})).toBeVisible();
 await expect(available.getByRole('button',{name:/增加.*腳底放鬆/})).toHaveCount(0);
 expect(await available.locator('[data-service-category]').evaluateAll(rows=>rows.map(row=>row.dataset.serviceCategory))).toEqual(['身體','肩頸']);
 expect(await available.locator('[data-service-category="身體"] [data-edit-service]').evaluateAll(rows=>rows.map(row=>row.dataset.editService))).toEqual(['body-low','body-high']);

 await editor.locator('[data-edit-person="0"]').getByRole('combobox',{name:'預約技師',exact:true}).selectOption(vacationTech);
 await editor.getByRole('button',{name:'增加預約人'}).click();
 // Skip an unfinished, collapsed guest by one real wheel gesture.
 await editor.locator('[data-edit-person="1"] > summary').click();
 const cards=editor.locator('[data-edit-person]');
 await expect(cards.nth(1)).toHaveCSS('--participant-rgb','88 116 138');
 await expect(editor.locator('button[data-edit-add-person]')).toBeHidden();
 expect(await cards.nth(1).evaluate(card=>Boolean(card.nextElementSibling?.querySelector('button[data-edit-add-person]')))).toBe(true);
 const body = editor.locator('.frontdesk-edit-fields');
 await body.evaluate(el=>{ el.scrollTop = Math.max(0,el.scrollTop+el.querySelector('[data-edit-person="1"]').getBoundingClientRect().top-el.getBoundingClientRect().top-22); });
 const bounds = await body.boundingBox();
 await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
 await page.mouse.wheel(0,1200);
 const guestCard = editor.locator('[data-edit-person="1"]');
 await expect(guestCard).toHaveAttribute('open','');
 await expect(guestCard.getByRole('combobox',{name:'預約人性別',exact:true})).toBeEnabled();
 await expect(guestCard.getByText('請選擇第 2 位預約人的性別。')).toBeVisible();
 await expect(guestCard.getByRole('group',{name:'預約人性別'})).toHaveClass(/booking-required-field-outline/);
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.slots')).toHaveLength(0);
 const second=editor.getByRole('group',{name:'第 2 位預約'});
 await second.getByRole('combobox',{name:'預約人性別',exact:true}).selectOption('female');
 const serviceArea=guestCard.getByRole('group',{name:'選擇服務項目'});
 const categoryTrigger=serviceArea.locator('.service-category-trigger').filter({hasText:'腳底'});
 await expect(categoryTrigger).toHaveAttribute('aria-expanded','false');
 await categoryTrigger.click();
 await expect(categoryTrigger).toHaveAttribute('aria-expanded','true');
 await expect(serviceArea.getByRole('button',{name:/^(增加|移除) 腳底放鬆$/})).toBeVisible();
 await serviceArea.getByRole('button',{name:/^(增加|移除) 腳底放鬆$/}).click();
 await editor.getByRole('button',{name:'查看可預約時段'}).click();
 await expect(editor.getByRole('button',{name:'10:00 ～ 11:00'})).toHaveCount(0);
 await editor.getByRole('button',{name:'14:00 ～ 15:00'}).click();
 const timeGroup=editor.getByRole('group',{name:'可預約時間',exact:true});
 await expect(timeGroup.getByRole('button',{name:'14:00 ～ 15:00'})).toHaveAttribute('aria-pressed','true');
 await expect(timeGroup).toHaveCSS('display','grid');
 const confirmation=editor.getByRole('group',{name:'確認修改',exact:true});
 await expect(confirmation.getByText('預約日期',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('2026-12-05',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('預約時間',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('14:00 ～ 15:00',{exact:true})).toBeVisible();

 fixture.error={action:'shared-frontdesk.booking.edit.save',business:'shop-a',status:503,message:'結果不明，稍後重試。'};
 await editor.getByRole('button',{name:'儲存修改'}).click();
 await expect(editor.getByRole('button',{name:'重試相同操作'})).toBeEnabled();
 await editor.getByRole('button',{name:'取消'}).click();
 await expect(editor).toBeHidden();
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const restored=editor.getByRole('button',{name:'重試相同操作'});
 await expect(restored).toBeEnabled();
 await expect(editor.getByRole('button',{name:'增加預約人'})).toBeDisabled();
 await restored.click();
 await expect(editor).toBeHidden();
 const writes=fixture.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.save');
 expect(writes).toHaveLength(2);
 expect(writes[1]).toEqual(writes[0]);
 const [sent]=writes;
 expect(sent).toMatchObject({business:'shop-a',bookingId:bookingA,startTime:'14:00',
  participants:[{position:1,technicianId:vacationTech},{position:2,technicianId:null,gender:'female'}]});
 expect(sent.bookingDate).toBeUndefined();
});
}
});

test('merchant and technician tabs scope three reviewed states and preserve unassigned bookings',async({page})=>{
 const f=await setup(page,{width:320});
 f.technicianWorkspace=true;
 f.techRosters={
  'shop-a':{business:'shop-a',storeName:'甲商家',technicians:[{technicianId:vacationTech,name:'10號',newCount:1,sortOrder:9},{technicianId:null,name:'未分配技師／現場安排',newCount:1},{technicianId:'20000000-0000-4000-8000-000000000002',name:'11號',newCount:1,sortOrder:10},{technicianId:'20000000-0000-4000-8000-000000000003',name:'12號',confirmedCount:20,sortOrder:1}]},
  'shop-b':{business:'shop-b',storeName:'乙櫃檯',technicians:[{technicianId:vacationTech,name:'10號',newCount:1,confirmedCount:1,modificationCount:1}]},
 };
 f.bookings['shop-a'][0].technicianId=vacationTech;
 f.bookings['shop-a'].push(booking('10000000-0000-4000-8000-000000000006','甲未指定',{technicianId:null}));
 f.bookings['shop-b'][0].technicianId=vacationTech;
 f.bookings['shop-b'].push(booking('10000000-0000-4000-8000-000000000007','乙已確認',{status:'confirmed',technicianId:vacationTech,
  participants:[{position:1,services:[{title:'腳底'}]}]}));
 f.bookings['shop-b'].push(booking('10000000-0000-4000-8000-000000000008','乙待審改單',{reviewKind:'modification',technicianId:vacationTech}));
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const merchants=page.getByRole('navigation',{name:'依商家查看預約'});
 const nav=page.getByRole('navigation',{name:'依技師查看預約'});
 await expect(merchants.getByRole('button',{name:/甲商家，待確認 2 筆/})).toHaveAttribute('aria-pressed','true');
 await expect(merchants.getByRole('button',{name:/乙櫃檯，待確認 1 筆，已確認 1 筆，待審核修改 1 筆/}).locator('[data-status]')).toHaveCount(3);
 await expect(nav.locator('.technician-tab-title')).toHaveText(['10號','11號','12號','未分配技師／現場安排']);
 const currentTech=nav.getByRole('button',{name:/^10號，待確認 1 筆/});
 await currentTech.focus();
 f.techRosters['shop-a'].technicians.find(x=>x.name==='11號').modificationCount=2;
 await page.locator('#refreshBookings').evaluate(button=>button.click());
 await expect(nav.locator('.technician-tab-title')).toHaveText(['11號','10號','12號','未分配技師／現場安排']);
 await expect(currentTech).toBeFocused();
 await expect(nav.getByRole('button',{name:/^10號，待確認 1 筆/})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByText('甲客戶')).toBeVisible();
 await nav.getByRole('button',{name:/未分配技師／現場安排，待確認 1 筆/}).click();
 await expect(page.getByText('甲未指定')).toBeVisible();
 await expect(page.getByText('甲客戶')).toHaveCount(0);
 await merchants.getByRole('button',{name:/乙櫃檯/}).click();
 await expect(merchants.getByRole('button',{name:/^乙櫃檯，/})).toHaveAttribute('aria-pressed','true');
 await expect(nav.locator('.technician-tab-title')).toHaveText(['10號']);
 await expect(page.getByText('乙客戶')).toBeVisible();
 await expect(page.getByText('甲未指定')).toHaveCount(0);
 const views=page.getByRole('navigation',{name:'預約狀態'});
 await expect(views.getByRole('button',{name:'待確認',exact:true})).toHaveCSS('background-color','rgb(156, 61, 49)');
 await views.getByRole('button',{name:'已確認',exact:true}).click();
 await expect(views.getByRole('button',{name:'已確認',exact:true})).toHaveCSS('background-color','rgb(23, 96, 71)');
 await expect(page.getByText('乙已確認')).toBeVisible();
 await expect(page.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 await expect(page.getByText('乙客戶')).toHaveCount(0);
 await views.getByRole('button',{name:'待審核修改',exact:true}).click();
 await expect(views.getByRole('button',{name:'待審核修改',exact:true})).toHaveCSS('background-color','rgb(243, 204, 102)');
 await expect(page.getByText('乙待審改單')).toBeVisible();
 await expect(page.getByText('乙已確認')).toHaveCount(0);
 expect(f.requests.some(x=>x.business==='shop-c'&&x.action.startsWith('shared-frontdesk.booking.technician'))).toBe(false);
});

test('lost confirmation response does not block editing after the same booking is verified confirmed',async({page})=>{
 const f=await setup(page);
 f.technicianWorkspace=true;
 f.techRosters={
  'shop-a':{business:'shop-a',storeName:'甲商家',technicians:[{technicianId:vacationTech,name:'10號',pendingCount:1},{technicianId:null,name:'未分配技師',pendingCount:0}]},
  'shop-b':{business:'shop-b',storeName:'乙商家',technicians:[]},
 };
 const row=f.bookings['shop-a'][0];
 row.technicianId=vacationTech;
 row.participants=[{position:1,services:[{title:'腳底'}]}];
 f.error={action:'shared-frontdesk.booking.update',business:'shop-a',status:503,message:'網路中斷'};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'確認預約',exact:true}).click();
 const dialog=page.getByRole('dialog',{name:'確認預約',exact:true});
 await dialog.getByRole('button',{name:'送出確認預約'}).click();
 await expect(dialog).toContainText('結果尚未確認');
 await dialog.getByRole('button',{name:'取消',exact:true}).click();

 const nav=page.getByRole('navigation',{name:'依技師查看預約'});
 await nav.getByRole('button',{name:/未分配技師，待確認 0 筆/}).click();
 await expect(page.locator('#bookingStatus')).toContainText('目前沒有');
 await nav.getByRole('button',{name:/^10號，待確認 1 筆/}).click();
 await expect(page.getByRole('button',{name:'重試相同操作'})).toBeVisible();

 row.status='confirmed';
 row.updatedAt='2026-12-04T09:01:00+08:00';
 await page.getByRole('button',{name:'更新預約'}).click();
 await expect(page.locator('#bookingStatus')).toContainText('目前沒有');
 await page.getByRole('navigation',{name:'預約狀態'}).getByRole('button',{name:'已確認'}).click();
 const card=page.locator('[data-booking-id="'+row.id+'"]');
 await expect(card).toContainText('甲客戶');
 await expect(card.getByRole('button',{name:'修改預約',exact:true})).toBeEnabled();
 expect(f.requests.filter(x=>x.action==='shared-frontdesk.booking.update')).toHaveLength(1);
});

test('shared workbench keeps technician tabs and actions accessible with large text at 320px',async({page},info)=>{
 const f=await setup(page,{width:320});
 f.technicianWorkspace=true;
 f.techRosters={
  'shop-a':{business:'shop-a',storeName:'較長名稱的測試商家',technicians:[{technicianId:vacationTech,name:'專業足部保養技師 10 號',pendingCount:108}]},
  'shop-b':{business:'shop-b',storeName:'乙商家',technicians:[]},
 };
 f.bookings['shop-a'][0].technicianId=vacationTech;
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await expect(page.getByText('甲客戶')).toBeVisible();
 await page.evaluate(()=>document.documentElement.style.fontSize='200%');
 const tech=page.getByRole('navigation',{name:'依技師查看預約'}).getByRole('button',{name:/專業足部保養技師/});
 const confirm=page.getByRole('button',{name:'確認預約',exact:true});
 await expect(tech).toBeVisible();
 for(const theme of ['light','dark']){
  await page.evaluate(theme=>window.LumenTheme.set(theme),theme);
  for(const viewport of [{width:320,height:844},{width:360,height:800},{width:768,height:1024},{width:844,height:390}]){
   await page.setViewportSize(viewport);
   await confirm.focus();
   const audit=await confirm.evaluate(b=>{
    const box=b.getBoundingClientRect(),style=getComputedStyle(b);
    const card=b.closest('.booking-card'),bg=getComputedStyle(card).backgroundColor;
    const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);
    const lum=s=>rgb(s).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
    const ratio=(x,y)=>(Math.max(lum(x),lum(y))+.05)/(Math.min(lum(x),lum(y))+.05);
    return {fits:document.documentElement.scrollWidth<=innerWidth+1&&box.left>=0&&box.right<=innerWidth+1&&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1,focus:ratio(style.outlineColor,bg),style:style.outlineStyle};
   });
   expect(audit.fits,theme+' '+viewport.width+' shared confirm').toBe(true);
   expect(audit.style).toBe('solid');expect(audit.focus).toBeGreaterThanOrEqual(3);
   if(viewport.width===320||viewport.width===768) await info.attach(`shared-desk-large-${theme}-${viewport.width}`,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  }
 }
 await page.setViewportSize({width:320,height:844});
 await page.evaluate(()=>document.documentElement.dataset.theme='dark');
 const pending=tech.locator('.technician-tab-pending');
 await expect(pending).toHaveText('108');
 await expect(tech).toHaveAccessibleName(/待確認 108 筆/);
 expect(await pending.evaluate(el=>{
  const style=getComputedStyle(el),bg=style.backgroundColor;
  const badge=el.getBoundingClientRect(),name=el.closest('button').querySelector('.technician-tab-title').getBoundingClientRect();
  const luminance=color=>color.match(/\d+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);
  const [a,b]=[luminance(style.color),luminance(bg)].sort((x,y)=>y-x);
  return style.color==='rgb(255, 255, 255)'&&(a+.05)/(b+.05)>=4.5 && badge.bottom<=name.top+1
    &&el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1;
 })).toBe(true);
 expect(await confirm.evaluate(b=>{
  const box=b.getBoundingClientRect();
  return document.documentElement.scrollWidth<=innerWidth&&box.left>=0&&box.right<=innerWidth+1
   &&b.scrollWidth<=b.clientWidth+1&&b.scrollHeight<=b.clientHeight+1;
 })).toBe(true);
 await confirm.click();
 await expect(page.getByRole('dialog',{name:'確認預約',exact:true})).toBeVisible();
 expect(f.requests.filter(x=>x.action==='shared-frontdesk.booking.update')).toHaveLength(0);
});

test('AC-DESK-SERVICE-002: shared same-type replacement stays on the selected person and stays a draft until saved',async({page})=>{
 const f=await setup(page,{width:390});
 const booking=f.bookings['shop-a'][0], bookingDate=booking.bookingDate||'2027-01-01';
 booking.participants=[{position:1,technician:'技師甲',services:[{title:'腳底按摩',quantity:1}]},
  {position:2,technician:'技師乙',services:[{title:'腳底按摩',quantity:2}]}];
 f.editOptions={bookingId:booking.id,updatedAt:booking.updatedAt,bookingDate,maxPartySize:3,
  technicians:[{id:'tech-a',name:'技師甲'},{id:'tech-b',name:'技師乙'}],
  services:[{id:'service-old',name:'腳底按摩',type:'腳底',active:true},
   {id:'service-next',name:'深層腳底',type:'腳底',active:true}],
  participants:[{position:1,technicianId:'tech-a',items:[{serviceId:'service-old',quantity:1}]},
   {position:2,technicianId:'tech-b',items:[{serviceId:'service-old',quantity:2}]}]};
 f.editSlots={bookingId:booking.id,bookingDate,slots:[{startTime:'10:30',endTime:'11:30',available:true}]};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const edit=page.getByRole('button',{name:'修改預約',exact:true});
 await edit.click();
 const form=page.getByRole('dialog',{name:'修改預約'});
 const first=form.getByRole('group',{name:'第 1 位預約'});
 await form.getByRole('button',{name:'查看可預約時段'}).click();
 await form.getByRole('button',{name:'10:30 ～ 11:30'}).click();
 await first.locator('.service-category-trigger').filter({hasText:'腳底'}).click();
 await first.getByRole('button',{name:/^(增加|移除) 深層腳底$/}).click();
 await expect(first.getByRole('button',{name:/^(增加|移除) 深層腳底$/})).toHaveAttribute('aria-pressed','true');
 await expect(first.getByRole('button',{name:/^(增加|移除) 腳底按摩$/})).toHaveAttribute('aria-pressed','false');
 await expect(form.getByText(/已選擇相同類型|請先移除原項目/)).toHaveCount(0);
 await expect(form.getByRole('button',{name:'儲存修改'})).toBeDisabled();
 const secondCard=form.locator('[data-edit-person="1"]');
 await secondCard.locator('summary').click();
 await expect(secondCard.getByRole('button',{name:/^(增加|移除) 腳底按摩$/})).toHaveAttribute('aria-pressed','true');
 await expect(secondCard.getByText('原預約 2 份')).toBeVisible();
 await form.getByRole('button',{name:'取消',exact:true}).click();
 expect(f.requests.filter(r=>r.action==='shared-frontdesk.booking.edit.save')).toHaveLength(0);
 await edit.click();
 await expect(first.getByRole('button',{name:/^(增加|移除) 腳底按摩$/})).toHaveAttribute('aria-pressed','true');
});

test('AC-DESK-PERSON-003: shared desk can remove the first person, but never the last remaining person',async({page})=>{
 const f=await setup(page,{width:390});
 const first='tech-a',second='tech-b',item='service-old';
 const a=f.bookings['shop-a'][0];
 a.participants=[{position:1,technician:'技師甲',services:[{title:'腳底按摩',quantity:1}]},
  {position:2,technician:'技師乙',services:[{title:'腳底按摩',quantity:2}]}];
 const bookingDate=a.bookingDate||'2027-01-01';
 f.editOptions={bookingId:a.id,updatedAt:a.updatedAt,bookingDate,maxPartySize:3,
  technicians:[{id:first,name:'技師甲'},{id:second,name:'技師乙'}],
  services:[{id:item,name:'腳底按摩',active:true}],
  participants:[{position:1,technicianId:first,items:[{serviceId:item,quantity:1}]},
   {position:2,technicianId:second,items:[{serviceId:item,quantity:2}]}]};
 f.editSlots={bookingId:a.id,bookingDate,slots:[{startTime:'10:30',endTime:'11:30',available:true}]};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const form=page.getByRole('dialog',{name:'修改預約'});
 await form.getByRole('button',{name:'移除第 1 位預約人',exact:true}).click();
 await expect(form.locator('[data-edit-person]')).toHaveCount(1);
 await expect(form.locator('[data-edit-person="0"] summary')).toContainText('技師乙');
 await expect(form.getByRole('button',{name:/移除.*預約人/})).toHaveCount(0);
 await expect(form.getByText('原預約 2 份')).toBeVisible();
 await expect(form.getByRole('group',{name:'選擇服務項目'}).locator('select')).toHaveCount(0);
 await form.getByRole('button',{name:'查看可預約時段'}).click();
 await form.getByRole('button',{name:'10:30 ～ 11:30'}).click();
 page.once('dialog',dialog=>dialog.accept());
 await form.getByRole('button',{name:'儲存修改'}).click();
 await expect(form).toBeHidden();
 const writes=f.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.save');
 expect(writes).toHaveLength(1);
 expect(writes[0]).toMatchObject({business:'shop-a',bookingId:a.id,startTime:'10:30',
  participants:[{position:1,sourcePosition:2,technicianId:second,items:[{serviceId:item,quantity:2}]}]});
 expect(writes[0].bookingDate).toBeUndefined();
});

test('AC-SHARED-RESUME-001: foreground revalidates permissions without discarding a same-scope edit draft',async({page})=>{
 const fixture=await setup(page,{width:320});
 fixture.bookings['shop-a'][0].participants=[{position:1,technician:'甲技師',services:[{title:'腳底放鬆'}]}];
 fixture.editOptions={bookingId:bookingA,bookingDate:'2026-12-05',startTime:'09:00',
  updatedAt:fixture.bookings['shop-a'][0].updatedAt,maxPartySize:2,
  technicians:[{id:vacationTech,name:'甲技師'}],services:[{id:conflictId,active:true,name:'腳底放鬆',type:'腳底'}],
  participants:[{position:1,technicianId:null,items:[{serviceId:conflictId,quantity:1}]}]};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'修改預約'});
 await editor.locator('[data-edit-person="0"]').getByRole('combobox',{name:'預約技師',exact:true}).selectOption(vacationTech);
 const count=action=>fixture.requests.filter(x=>x.action===action).length;
 const initialBoot=count('shared-frontdesk.bootstrap'),initialReads=count('shared-frontdesk.bookings');
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await expect.poll(()=>count('shared-frontdesk.bootstrap')).toBe(initialBoot+1);
 await expect(page.getByRole('button',{name:'重新整理權限'})).toBeEnabled();
 await expect(editor.locator('[data-edit-person="0"]').getByRole('combobox',{name:'預約技師',exact:true})).toHaveValue(vacationTech,{timeout:2500});
 expect(count('shared-frontdesk.bookings')).toBe(initialReads);
 fixture.stores=fixture.stores.filter(x=>x.business!=='shop-a');
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await expect(editor).toBeHidden();
 await expect(page.locator('#bookingList')).not.toContainText('甲客戶');
});

test('AC-SHARED-RESUME-002: a late foreground snapshot cannot restore a scope denied during an edit',async({page})=>{
 const fixture=await setup(page);
 fixture.bookings['shop-a'][0].participants=[{position:1,technician:'甲技師',services:[{title:'腳底放鬆'}]}];
 fixture.editOptions={bookingId:bookingA,bookingDate:'2026-12-05',startTime:'09:00',
  updatedAt:fixture.bookings['shop-a'][0].updatedAt,maxPartySize:2,
  technicians:[{id:vacationTech,name:'甲技師'}],services:[{id:conflictId,active:true,name:'腳底放鬆'}],
  participants:[{position:1,technicianId:null,items:[{serviceId:conflictId,quantity:1}]}]};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'修改預約'});
 await expect(editor.getByRole('button',{name:'查看可預約時段'})).toBeEnabled();
 const bootCount=()=>fixture.requests.filter(x=>x.action==='shared-frontdesk.bootstrap').length;
 const before=bootCount();
 const hold={started:Promise.withResolvers(),released:Promise.withResolvers()};
 fixture.bootstrapHold=hold;
 try{
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await hold.started.promise;
  fixture.stores=fixture.stores.filter(x=>x.business!=='shop-a');
  await editor.getByRole('button',{name:'查看可預約時段'}).click();
  await expect(editor).toBeHidden();
  await expect(page.locator('#bookingList')).not.toContainText('甲客戶');
 } finally {hold.released.resolve();}
 await expect.poll(bootCount).toBe(before+2);
 await expect(page.getByRole('combobox',{name:'商家',exact:true}).locator('option')).toHaveText(['請選擇一家商家','乙商家','丙商家']);
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.bookings'&&x.business==='shop-a')).toHaveLength(1);
});

test('AC-SHARED-RESUME-003: refreshed permissions follow the selected shop after closing a draft',async({page})=>{
 const fixture=await setup(page);
 fixture.bookings['shop-a'][0].participants=[{position:1,technician:'甲技師',services:[{title:'腳底放鬆'}]}];
 fixture.editOptions={bookingId:bookingA,bookingDate:'2026-12-05',startTime:'09:00',
  updatedAt:fixture.bookings['shop-a'][0].updatedAt,maxPartySize:2,
  technicians:[{id:vacationTech,name:'甲技師'}],services:[{id:conflictId,active:true,name:'腳底放鬆'}],
  participants:[{position:1,technicianId:null,items:[{serviceId:conflictId,quantity:1}]}]};
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const editor=page.getByRole('dialog',{name:'修改預約'});
 const cancel=editor.getByRole('button',{name:'取消',exact:true});
 await expect(cancel).toBeEnabled();
 // The current permission response retains only the other authorized shop.
 fixture.stores=fixture.stores.filter(x=>x.business!=='shop-a');
 const hold={started:Promise.withResolvers(),released:Promise.withResolvers()};
 fixture.bootstrapHold=hold;
 const picker=page.getByRole('combobox',{name:'商家',exact:true});
 try{
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  await hold.started.promise;
  await cancel.click();
  await picker.selectOption('shop-b');
  await expect(page.locator('#bookingList')).toContainText('乙客戶');
 } finally {hold.released.resolve();}
 await expect(picker.locator('option')).toHaveText(['請選擇一家商家','乙商家','丙商家']);
 await expect(picker).toHaveValue('shop-b');
 await expect(page.locator('#bookingList')).toContainText('乙客戶');
});

test('AC-FD-IDLE-SHARED-UI: preserves verification across scoped stores and removes protected detail after inactivity',async({page})=>{
 await page.clock.install({time:new Date('2026-12-08T05:00:00Z')});
 const f=await setup(page,{idlePolicy:true});
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await expect(page.locator('#bookingList')).toContainText('甲客戶');
 const started=f.requests.find(r=>r.action==='shared-frontdesk.bootstrap')?.frontdeskIdle;
 expect(started?.operation).toBe('begin');
 await page.goto(origin+'/frontdesk-shared/?business=shop-b');
 await expect(page.locator('#bookingList')).toContainText('乙客戶');
 await expect(page.locator('#bookingList')).not.toContainText('甲客戶');
 const last=f.requests.filter(r=>r.action==='shared-frontdesk.bootstrap').at(-1);
 expect(last.frontdeskIdle).toEqual({key:started.key,operation:'check'});
 await page.clock.fastForward(30*60*1000+1);
 await expect(page.locator('#bookingList')).toBeEmpty();
 await expect(page.locator('#portalStatus')).toContainText('請重新登入');
});

test('SHARED_FRONTDESK_ACCOUNT_COLLAPSE — keep identity while shop controls remain available',async({page})=>{
 const fixture=await setup(page,{width:320});
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const summary=page.locator('#staffPanel details > summary');
 await expect(summary).toContainText('共用櫃檯資格');
 await expect(summary).toContainText('測試人員');
 await expect(summary).toContainText('已核准');
 await expect(page.locator('#staffHelp')).toBeVisible();
 const operations=fixture.requests.filter(x=>x.action==='shared-frontdesk.notifications.verify').length;
 await summary.press('Enter');
 await expect(page.locator('#staffHelp')).toBeHidden();
 await expect(page.locator('#staffName')).toBeVisible();
 await expect(page.locator('#staffBadge')).toBeVisible();
 await expect(page.locator('#verifyNotification')).toBeVisible();
 await expect(page.locator('#storePicker')).toBeVisible();
 await summary.press('Space');
 await expect(page.locator('#staffHelp')).toBeVisible();
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.notifications.verify')).toHaveLength(operations);
});


test('AC-TW-PHONE-004: shared desk shows 09, keeps the dial target and does not change other number formats', async ({page})=>{
  const f=await setup(page);
  f.bookings['shop-a']=[
    booking(bookingA,'台灣手機',{phone:'+886912345678'}),
    booking(bookingB,'原格式市話',{phone:'02-12345678'}),
    booking('10000000-0000-4000-8000-000000000005','遮罩電話',{phone:'0912-***-678'}),
  ];
  await page.goto(origin+'/frontdesk-shared/?business=shop-a');
  await expect(page.locator('a[href="tel:+886912345678"]')).toHaveText('0912345678');
  await expect(page.locator('a[href="tel:0212345678"]')).toHaveText('02-12345678');
  const masked=page.getByText('0912-***-678',{exact:true});
  await expect(masked).toBeVisible();
  await expect(masked.locator('xpath=ancestor-or-self::a')).toHaveCount(0);
});

test('AC-SHARED-REVIEW-REDIRECT — open shared workspace clears immediately before a verified shop redirect',async({page})=>{
 const fixture=await setup(page,{idlePolicy:true});
 const target='https://waiting.example.test/review';
 await page.route('**/frontdesk/tab-alert-connection.js?*',route=>route.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(key){window.denyShared=()=>options.onDenied(key,403);},clear(){}};}};'}));
 await page.route(target,route=>{
  expect(route.request().headers().referer).toBeUndefined();
  return route.fulfill({contentType:'text/html',body:'<h1>等待審核</h1>'});
 });
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await expect(page.locator('#bookingList')).toContainText('甲客戶');
 await page.waitForFunction(()=>typeof window.denyShared==='function');
 fixture.staff.status='suspended';
 fixture.reviewDestination=target;
 const hold={started:Promise.withResolvers(),released:Promise.withResolvers()};
 fixture.bootstrapHold=hold;
 await page.evaluate(()=>window.denyShared());
 try{
  await expect(page.locator('#bookingList')).not.toContainText('甲客戶');
  await expect.poll(()=>fixture.requests.at(-1)?.reviewBusiness,{timeout:1800}).toBe('shop-a');
 }finally{hold.released.resolve();}
 await expect(page).toHaveURL(target);
 expect(fixture.requests.filter(r=>r.action==='shared-frontdesk.apply')).toHaveLength(0);
});

test('AC-SHARED-ACCESS-WATCH — notify-only shop authenticates a revocation watch without reading bookings',async({page})=>{
 const fixture=await setup(page,{idlePolicy:true,accessWatch:true});
 fixture.technicianWorkspace=true;
 const target='https://waiting.example.test/review';
 fixture.stores=[{business:'shop-a',name:'甲商家',canNotify:true,canConfirm:false,canReject:false}];
 await page.route('**/frontdesk/tab-alert-connection.js?*',route=>route.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(key){window.watchCount=(window.watchCount||0)+1;window.denyShared=async()=>{await options.open(key,new AbortController().signal);options.onDenied(key,403);};},clear(){delete window.denyShared;}};}};'}));
 await page.route(target,route=>route.fulfill({contentType:'text/html',body:'<h1>等待審核</h1>'}));
 await page.goto(origin+'/frontdesk-shared/');
 await page.locator('#storePicker').selectOption('shop-a');
 await expect(page.locator('#bookingPanel')).toBeHidden();
 await expect.poll(()=>page.evaluate(()=>typeof window.denyShared),{timeout:1800}).toBe('function');
 await page.getByRole('button',{name:'重新整理權限'}).click();
 await expect.poll(()=>page.evaluate(()=>window.watchCount),{timeout:1800}).toBe(2);
 await expect(page.locator('#storePicker')).toHaveValue('shop-a');
 fixture.stores=[];fixture.reviewDestination=target;
 await page.evaluate(()=>window.denyShared());
 await expect(page).toHaveURL(target);
 const actions=fixture.requests.filter(r=>r.action==='shared-frontdesk.sync.status');
 expect(actions).toHaveLength(1);
 expect(actions[0].business).toBe('shop-a');
 expect(actions[0].alertSnapshot).toEqual({listen:true,accessOnly:true});
 expect(fixture.requests.some(r=>r.action==='shared-frontdesk.bookings')).toBe(false);
});

test('shared desk shows clearly why a started booking cannot be edited without hiding future edit or review',async({page})=>{
 const fixture=await setup(page,{width:320});
 const participants=[{position:1,technician:'甲技師',services:[{title:'腳底放鬆'}]}];
 fixture.bookings['shop-a']=[
  booking(bookingA,'已逾時預約',{participants,editUnavailableReason:'started'}),
  booking(bookingB,'未開始預約',{participants,editUnavailableReason:null})
 ];
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const expired=page.locator('[data-booking-id="'+bookingA+'"]');
 const future=page.locator('[data-booking-id="'+bookingB+'"]');
 await expect(expired).toContainText('已超過預約時間，請由管理端處理修改。');
 await expect(expired.getByRole('button',{name:'修改預約',exact:true})).toHaveCount(0);
 await expect(expired.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
 await expect(future.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 expect(fixture.requests.filter(x=>x.action==='shared-frontdesk.booking.edit.options')).toHaveLength(0);
});

test('AC-456-DESK shared staff booking tone stays inside each eligible record',async({page})=>{
 const checkRecord=require('./validation/456-desk.cjs');
 await page.route('https://**',r=>r.abort());
 const fixture=await setup(page,{width:320});
 fixture.technicianWorkspace=true;
 fixture.techRosters={'shop-a':{business:'shop-a',storeName:'甲商家',technicians:[
  {technicianId:vacationTech,name:'10號',newCount:1,confirmedCount:1,modificationCount:1}]}};
 fixture.stores=[{...stores[0],canReject:true}];
 fixture.bookings['shop-a']=[
  booking(bookingA,'甲新約',{technicianId:vacationTech,note:'未確認爽約',participants:[{position:1,services:[{title:'合成項目'}]}]}),
  booking(bookingB,'甲改約',{technicianId:vacationTech,reviewKind:'modification'}),
  booking('10000000-0000-4000-8000-000000000005','甲已確認',{technicianId:vacationTech,status:'confirmed',note:'無法取消'}),
 ];
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 const card=page.locator('#bookingList .booking-card');
 await expect(card.locator('.shared-badge')).toHaveText('待確認');
 await checkRecord(card,'pending',{workload:true});
 await page.locator('.frontdesk-status-tabs [data-view="modification"]').click();
 await expect(card.locator('.shared-badge')).toHaveText('修改待確認');
 await checkRecord(card);
 await page.locator('.frontdesk-status-tabs [data-view="confirmed"]').click();
 await expect(card.locator('.shared-badge')).toHaveText('已確認');
 await checkRecord(card);
});

for(const trigger of ['foreground','refresh','slow-bootstrap','slow-roster','changed-grants','queue-retry'])test('AC510-SHARED '+trigger+' restores only a freshly authorized technician and status',async({page})=>{
 const f=await setup(page,{width:trigger==='foreground'?320:768});
 const tech='20000000-0000-4000-8000-000000000002';
 const view=trigger==='foreground'?'confirmed':'modification';
 f.technicianWorkspace=true;
 f.stores=[{...stores[0],canReject:true}];
 const roster=[{technicianId:vacationTech,name:'10號',newCount:2,sortOrder:1},
  {technicianId:tech,name:'11號',newCount:1,confirmedCount:1,modificationCount:1,sortOrder:2}];
 f.techRosters={'shop-a':{business:'shop-a',storeName:'甲商家',technicians:roster}};
 f.bookings['shop-a']=[booking(bookingA,'首位預約',{technicianId:vacationTech}),
  booking(bookingB,'第二位預約',{technicianId:tech,...(view==='confirmed'?{status:'confirmed'}:{reviewKind:'modification'})})];
 const reload=async()=>{
  if(trigger==='refresh')await page.getByRole('button',{name:'重新整理權限'}).click();
  else await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 };
 const list=page.locator('#bookingList'),heading=page.locator('#bookingHeading');
 const requests=()=>f.requests.filter(x=>x.action==='shared-frontdesk.booking.technician.list');
 await page.goto(origin+'/frontdesk-shared/?business=shop-a');
 await expect(list).toContainText('首位預約');
 await page.locator('[data-technician-key="shop-a:'+tech+'"]').click();
 const tab=page.locator('#sharedStatusTabs [data-view="'+view+'"]');
 await tab.click();
 await expect(list).toContainText('第二位預約');
 if(trigger==='queue-retry'){
  const previous=requests().length;
  f.error={action:'shared-frontdesk.booking.technicians',status:503,business:'shop-a',message:'無法取得技師'};
  await page.getByRole('button',{name:'更新預約',exact:true}).click();
  await expect(page.locator('#portalStatus')).toContainText('重新整理權限');
  await expect(list).toBeEmpty();
  expect(requests()).toHaveLength(previous+1);
  expect(requests().at(-1)).toMatchObject({business:'shop-a',technicianId:tech,status:view});
 }
 const before=requests().length;
 if(trigger.startsWith('slow-')){
  const hold={action:'shared-frontdesk.booking.technicians',business:'shop-a',
   started:Promise.withResolvers(),released:Promise.withResolvers()};
  if(trigger==='slow-bootstrap')f.bootstrapHold=hold;
  else f.hold=hold;
  try{
   await reload();
   await hold.started.promise;
   await page.evaluate(()=>{
    window.dispatchEvent(new Event('offline'));
    window.dispatchEvent(new Event('online'));
   });
  }finally{hold.released.resolve();}
 }else await reload();
 await expect.poll(()=>requests().length).toBe(before+1);
 expect(requests().at(-1)).toMatchObject({business:'shop-a',technicianId:tech,status:view});
 await expect(tab).toHaveAttribute('aria-pressed','true');
 await expect(heading).toContainText('11號');
 await expect(list).toContainText('第二位預約');
 // A new grant set or missing technician invalidates both parts of the selection.
 if(trigger==='changed-grants')f.stores[0].canReject=false;
 else roster.pop();
 await reload();
 await expect(list).toContainText('首位預約');
 expect(requests()).toHaveLength(before+2);
 expect(requests().at(-1)).toMatchObject({business:'shop-a',technicianId:vacationTech,status:'new'});
 await expect(heading).toContainText('10號');
 await expect(list).not.toContainText('第二位預約');
 f.stores=[];
 await reload();
 await expect(heading).toBeHidden();
 await expect(list).toBeEmpty();
 expect(requests()).toHaveLength(before+2);
 expect(f.requests.some(x=>/\.(update|save|apply)$/.test(x.action))).toBe(false);
});

for(const action of ['access','queue','grant-change','entry','expired-selected','expired-other'])test('AC510-SHARED '+action+' a roster outage cannot switch a returning reviewer to another store',async({page})=>{
 const expired=action.startsWith('expired-');
 const f=await setup(page,{idlePolicy:expired?2:false});
 f.technicianWorkspace=true;
 f.techRosters=Object.fromEntries(stores.slice(0,2).map(store=>[store.business,
  {business:store.business,storeName:store.name,technicians:[{technicianId:vacationTech,name:'10號',newCount:1}]}]));
 f.bookings['shop-a'][0].technicianId=vacationTech;
 f.bookings['shop-b'][0].technicianId=vacationTech;
 const list=page.locator('#bookingList'),refresh=page.getByRole('button',{name:'重新整理權限'});
 const requests=()=>f.requests.filter(x=>x.action==='shared-frontdesk.booking.technician.list');
 if(action!=='entry'){
  await page.goto(origin+'/frontdesk-shared/?business=shop-b');
  await expect(list).toContainText('乙客戶');
 }
 const before=requests().length;
 f.error=expired?{action:'shared-frontdesk.booking.technicians',status:401,code:'PORTAL_IDLE_EXPIRED',
  business:action==='expired-selected'?'shop-b':'shop-a',message:'櫃檯已閒置下線'}:
  {action:'shared-frontdesk.booking.technicians',status:503,business:'shop-b',message:'無法取得技師'};
 if(action==='grant-change')f.stores[1].canConfirm=true;
 if(action==='queue')await page.getByRole('button',{name:'更新預約',exact:true}).click();
 else if(action==='entry')await page.goto(origin+'/frontdesk-shared/?business=shop-b');
 else await refresh.click();
 if(expired){
  await expect(page.locator('#portalStatus')).toContainText('櫃檯已閒置下線');
  await expect(page.locator('#staffPanel')).toBeHidden();
  await expect(page.locator('#sharedMerchantTabs')).toBeEmpty();
  await expect(list).toBeEmpty();
  expect(requests()).toHaveLength(before);
  return;
 }
 await expect(page.locator('#portalStatus')).toContainText('重新整理權限');
 await expect(list).toBeEmpty();
 const expected=before+Number(action==='queue');
 expect(requests()).toHaveLength(expected);
 expect(requests().every(read=>read.business==='shop-b')).toBe(true);
 await refresh.click();
 await expect(list).toContainText('乙客戶');
 expect(requests()).toHaveLength(expected+1);
 expect(requests().at(-1).business).toBe('shop-b');
});

for(const action of ['entry','refresh','foreground','staff-change','denied'])test('AC510-BOOT '+action+' rechecks the selected store before reading its queue after an access failure',async({page})=>{
 const f=await setup(page,{idlePolicy:action==='refresh'?false:2});
 f.staff.id='staff-1';
 f.technicianWorkspace=true;
 const tech='20000000-0000-4000-8000-000000000002';
 f.techRosters=Object.fromEntries(stores.slice(0,2).map(store=>[store.business,
  {business:store.business,storeName:store.name,technicians:[
   {technicianId:vacationTech,name:'10號',newCount:1,sortOrder:1},
   {technicianId:tech,name:'11號',confirmedCount:1,newCount:1,sortOrder:2}]}]));
 f.bookings['shop-a'][0].technicianId=vacationTech;
 f.bookings['shop-b'][0].technicianId=vacationTech;
 f.bookings['shop-b'].push(booking(bookingA,'乙店已確認',{technicianId:tech,status:'confirmed'}));
 const list=page.locator('#bookingList'),refresh=page.getByRole('button',{name:'重新整理權限'});
 const requests=()=>f.requests.filter(x=>x.action==='shared-frontdesk.booking.technician.list');
 if(action==='entry')f.bootstrapError=503;
 await page.goto(origin+'/frontdesk-shared/?business=shop-b');
 if(action!=='entry'){
  await expect(list).toContainText('乙客戶');
  await page.locator('[data-technician-key="shop-b:'+tech+'"]').click();
  await page.locator('#sharedStatusTabs [data-view="confirmed"]').click();
  await expect(list).toContainText('乙店已確認');
  f.bootstrapError=action==='denied'?403:503;
  if(action==='foreground')await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
  else await refresh.click();
 }
 const denied=action==='denied',restore=['refresh','foreground'].includes(action);
 await expect(page.locator('#portalStatus')).toContainText(denied?'授權已失效':'權限暫時讀取失敗');
 if(!denied)await expect(page.locator('#portalStatus')).toContainText('重新整理權限');
 await expect(list).toBeEmpty();
 await expect(page.locator('#staffName')).toBeEmpty();
 const before=requests().length;
 if(action==='staff-change')f.staff.id='staff-2';
 await refresh.click();
 await expect.poll(()=>requests().length).toBe(before+1);
 expect(requests().at(-1)).toMatchObject({business:'shop-b',technicianId:restore?tech:vacationTech,status:restore?'confirmed':'new'});
 await expect(list).toContainText(restore?'乙店已確認':'乙客戶');
 expect(requests().every(read=>read.business==='shop-b')).toBe(true);
 expect(f.requests.some(x=>/\.(update|save|apply)$/.test(x.action))).toBe(false);
});
