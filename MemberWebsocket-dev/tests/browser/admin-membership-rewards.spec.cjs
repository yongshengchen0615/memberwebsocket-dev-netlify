const { test, expect } = require('playwright/test');
const { startFixture, fixture, transport } = require('./admin-fixture.cjs');

let host;
const get = 'admin.membership-rewards.get';
const save = 'admin.membership-rewards.save';
const join = 'membership_join';
const referral = 'referral';
const empty = source => ({ source, enabled: false, version: 0 });
const form = (page, source) => page.locator('form[data-reward-source="' + source + '"]');
const control = (box, name) => box.locator('[name="' + name + '"]');
const submit = box => box.locator('button[type="submit"]');
const enabled = box => control(box, 'enabled');
const status = box => box.getByRole('status');
const tab = page => page.locator('#memberRewardsTab');
const scope = (s, overrides = {}) => ({
  features: s.features, business: { slug: 'fixture-merchant', name: '測試商家' },
  operatorCapabilities: s.operatorCapabilities, cards: s.cards, ...overrides,
});
const apply = (p, data) => p.evaluate(value => window.BusinessWorkspace.apply(value), data);
const response = data => ({ json: { ok: true, data } });
const reject = (status, code) => ({ status, json: { ok: false, error: { code, message: 'QA' } } });

test.beforeAll(async () => { host = await startFixture(); });
test.afterAll(async () => host.close());
async function start(page, info, setup = () => {}) {
  const s = fixture();
  s.features = { membership: true, points: true };
  s.operatorCapabilities = { membershipSettings: { rewards: true }, memberGrantOptions: { points: true, serviceTime: true } };
  s.settings = [empty(join), empty(referral)];
  s.rewards = [];
  s.errors = [];
  setup(s);
  host.sessions.set(info.testId, s);
  page.on('pageerror', error => s.errors.push(error.message));
  await page.route(/https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
  await page.route(host.base + '/functions/v1/api', async route => {
    const { action, ...payload } = route.request().postDataJSON();
    if (s.joinSettings && action.startsWith('admin.member-join-technicians.')) {
      return route.fulfill(await s.joinSettings(action,payload));
    }
    if (action === get || action === save) {
      s.rewards.push({ action, ...payload });
      const override = await s.onRequest?.(action, payload);
      if (override) return route.fulfill(override);
      if (action === save) {
        const index = s.settings.findIndex(row => row.source === payload.setting.source);
        if (s.settings[index].version !== payload.expectedVersion) return route.fulfill(reject(409, 'PLATFORM_CONFLICT'));
        const previous = payload.setting.enabled ? {} : s.settings[index];
        s.settings[index] = { ...previous, ...payload.setting, version: payload.expectedVersion + 1 };
      }
      return route.fulfill(response({ settings: s.settings, alreadyApplied: false }));
    }
    return route.fulfill(response(await transport(s, action, payload, 'api')));
  });
  await page.goto(host.base + '/admin/?directAwardScope=1&run=' + info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  return s;
}
test.afterEach(async ({ page }, info) => {
  const s = host.sessions.get(info.testId);
  expect(s.errors).toEqual([]);
  expect(s.unexpected).toEqual([]);
  host.sessions.delete(info.testId);
});

test('#449 explicit merchant and platform permissions only, no startup query or eager settings load', async ({ page }, info) => {
  const s = await start(page, info, data => { delete data.operatorCapabilities.membershipSettings.rewards; });
  await expect(tab(page)).toBeHidden();
  await apply(page, scope(s, { authorization: 'platform-root' }));
  await expect(tab(page)).toBeHidden();
  s.operatorCapabilities.membershipSettings.rewards = true;
  await apply(page, scope(s, { features: { membership: false, points: true } }));
  await expect(tab(page)).toBeHidden();
  await expect(tab(page)).toBeDisabled();
  await expect(page.locator('#cardsTab')).toHaveAttribute('aria-selected', 'true');
  await apply(page, scope(s, { authorization: 'platform-root' }));
  await page.locator('#membersTab').click();
  await expect(tab(page)).toBeVisible();
  expect(s.rewards).toEqual([]);
  expect(await page.evaluate(() => performance.getEntriesByType('resource').filter(r => r.name.includes('/membership-rewards.js')).length)).toBe(0);
  await page.locator('#memberDirectoryTab').press('End');
  await expect(tab(page)).toBeFocused();
  await expect(enabled(form(page, join))).not.toBeChecked();
  expect(s.rewards).toEqual([{ action: get }]);
  await page.locator('#memberDirectoryTab').click();
  await expect(form(page, join)).toBeHidden();
});

test('#449 two drafts stay independent, bound point and service amounts, save only one card then disable', async ({ page }, info) => {
  const s = await start(page, info, data => {
    data.cards[1].expired = true;
    data.cards.push({ ...data.cards[0], cardId: 'inactive', status: 'draft' });
    data.cards[0].title = '<b>集點</b>';
  });
  await tab(page).click();
  const a = form(page, join), b = form(page, referral);
  await enabled(a).check();
  await a.getByRole('radio', { name: '集點' }).check();
  await expect(control(a, 'cardId').locator('option')).toHaveText(['請選擇集點卡', '<b>集點</b>']);
  await control(a, 'cardId').selectOption('card-1');
  for (const value of ['0', '1.5', '101']) {
    await control(a, 'amount').fill(value);
    await submit(a).click();
    await expect(status(a)).toContainText('100');
  }
  await control(a, 'amount').fill('100');
  await enabled(b).check();
  await b.getByRole('radio', { name: '服務時間' }).check();
  await control(b, 'serviceMinutes').fill('1441');
  await submit(b).click();
  await expect(status(b)).toContainText('1440');
  await control(b, 'serviceMinutes').fill('1440');
  expect(s.rewards).toHaveLength(1);
  await submit(a).click();
  await expect(status(a)).toContainText('已儲存');
  await expect(control(b, 'serviceMinutes')).toHaveValue('1440');
  await submit(b).click();
  await expect(status(b)).toContainText('已儲存');
  await enabled(a).uncheck();
  await submit(a).click();
  await expect(status(a)).toContainText('已儲存');
  await enabled(a).check();
  await expect(control(a, 'amount')).toHaveValue('100');
  await expect(control(a, 'cardId')).toHaveValue('card-1');
  const writes = s.rewards.slice(1);
  expect(writes.map(({ requestId, ...payload }) => payload)).toEqual([
    { action: save, expectedVersion: 0, setting: { source: join, enabled: true, points: [{ cardId: 'card-1', amount: 100 }] } },
    { action: save, expectedVersion: 0, setting: { source: referral, enabled: true, serviceMinutes: 1440 } },
    { action: save, expectedVersion: 1, setting: { source: join, enabled: false } },
  ]);
  for (const request of writes) expect(request.requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  expect(new Set(writes.map(w => w.requestId)).size).toBe(3);
});

test('#449 membership management alone and a withdrawn point card can only pause the affected setting', async ({ page }, info) => {
  const s = await start(page, info, data => {
    data.operatorCapabilities.memberGrantOptions = {};
    data.settings[0] = { source: join, version: 6, enabled: true, serviceMinutes: 15 };
    data.settings[1] = { source: referral, version: 4, enabled: true, points: [{ cardId: 'expired', amount: 2 }] };
  });
  await tab(page).click();
  const a = form(page, join), b = form(page, referral);
  await expect(enabled(a)).toBeChecked();
  await expect(a.locator('[data-current-reward]')).toContainText('服務時間 15 分鐘');
  await expect(b.locator('[data-current-reward]')).toContainText('集點 2 點');
  await expect(submit(a)).toBeDisabled();
  await enabled(a).uncheck();
  await submit(a).click();
  await expect(enabled(a)).toBeDisabled();
  await expect(a.locator('[data-current-reward]')).toContainText('上次設定');
  expect(s.rewards[1]).toMatchObject({ expectedVersion: 6, setting: { source: join, enabled: false } });
  s.operatorCapabilities.memberGrantOptions.points = true;
  await apply(page, scope(s));
  await tab(page).click();
  await expect(status(b)).toContainText('停用');
  await expect(submit(b)).toBeDisabled();
  await enabled(b).uncheck();
  await submit(b).click();
  await expect(status(b)).toContainText('已儲存');
  expect(s.rewards.at(-1)).toMatchObject({ expectedVersion: 4, setting: { source: referral, enabled: false } });
});

test('#449 stale versions retain drafts until explicit reload of that setting only', async ({ page }, info) => {
  const s = await start(page, info);
  await tab(page).click();
  const a = form(page, join), b = form(page, referral);
  for (const box of [a, b]) {
    await enabled(box).check();
    await box.getByRole('radio', { name: '服務時間' }).check();
    await control(box, 'serviceMinutes').fill('30');
  }
  s.settings[0] = { source: join, version: 1, enabled: true, serviceMinutes: 55 };
  await submit(a).click();
  await expect(status(a)).toContainText('已變更');
  await expect(control(a, 'serviceMinutes')).toHaveValue('30');
  await expect(submit(a)).toBeDisabled();
  await a.getByRole('button', { name: '重新載入此項' }).click();
  await expect(control(a, 'serviceMinutes')).toHaveValue('55');
  await expect(control(b, 'serviceMinutes')).toHaveValue('30');
  s.settings[1] = { source: referral, version: 2, enabled: true, serviceMinutes: 60 };
  await control(a, 'serviceMinutes').fill('1');
  await submit(a).click();
  await expect(status(a)).toContainText('已儲存');
  await expect(status(b)).toContainText('已變更');
  await expect(control(b, 'serviceMinutes')).toHaveValue('30');
  await expect(submit(b)).toBeDisabled();
});

test('#449 lost result retries only the exact request and displays latest settings, never the older replay', async ({ page }, info) => {
  const s = await start(page, info);
  await tab(page).click();
  const a = form(page, join);
  await enabled(a).check();
  await a.getByRole('radio', { name: '服務時間' }).check();
  await control(a, 'serviceMinutes').fill('60');
  let count = 0;
  s.onRequest = action => {
    if (action !== save) return;
    if (++count === 1) return reject(503, 'API_RESPONSE_UNCERTAIN');
    if (count === 6) return reject(429, 'RATE_LIMITED');
    if (count === 2) return response({ settings: [], alreadyApplied: false });
    if (count === 3) return response({ settings: [{ ...empty(join), version: 1 }, empty(referral)], alreadyApplied: false });
    if (count === 4) return response({ settings: [{ ...empty(join), version: 1 }, empty(referral)], alreadyApplied: true });
    if (count === 5) return response({ settings: [{ source: join, version: 2, enabled: true, serviceMinutes: 60 }, empty(referral)], alreadyApplied: false });
    return response({ settings: [{ source: join, version: 2, enabled: true, serviceMinutes: 20 }, empty(referral)], alreadyApplied: true });
  };
  await submit(a).click();
  await expect(enabled(a)).toBeDisabled();
  await page.locator('#memberDirectoryTab').click();
  await tab(page).click();
  for (let i = 1; i <= 6; i++) {
    await expect(status(a)).toContainText('無法確認');
    expect(count).toBe(i);
    await a.getByRole('button', { name: '重試原請求' }).click();
  }
  await expect(status(a)).toContainText('最新');
  await expect(control(a, 'serviceMinutes')).toHaveValue('20');
  const writes = s.rewards.filter(call => call.action === save);
  expect(writes).toEqual(Array(7).fill(writes[0]));
});

test('#449 stale responses cannot repopulate another shop or a cleared session', async ({ page }, info) => {
  const s = await start(page, info);
  const a = form(page, join);
  await tab(page).click();
  await enabled(a).check();
  await a.getByRole('radio', { name: '服務時間' }).check();
  await control(a, 'serviceMinutes').fill('15');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  s.onRequest = async action => {
    if (action === save) {
      await gate;
      return response({ settings: [{ source: join, version: 1, enabled: true, serviceMinutes: 15 }, empty(referral)], alreadyApplied: false });
    }
  };
  const finished = page.waitForResponse(r => r.url().endsWith('/functions/v1/api') && r.request().postDataJSON().action === save);
  await submit(a).click();
  await expect.poll(() => s.rewards.length).toBe(2);
  await apply(page, scope(s, { business: { slug: 'fixture-other', name: '另一商家' } }));
  await expect(tab(page)).toBeHidden();
  await expect(a).toHaveCount(0);
  await apply(page, scope(s));
  await tab(page).click();
  await expect(enabled(a)).not.toBeChecked();
  release();
  await (await finished).finished();
  await expect(enabled(a)).not.toBeChecked();
  await page.evaluate(() => window.MemberAdminSession.clear());
  await expect(a).toHaveCount(0);
  await expect(tab(page)).toBeHidden();
  expect(s.rewards.map(r => r.action)).toEqual([get, save, get]);
});

test('#449 updated card list never silently substitutes another card, denial clears both drafts', async ({ page }, info) => {
  const s = await start(page, info);
  const a = form(page, join);
  await tab(page).click();
  await enabled(a).check();
  await a.getByRole('radio', { name: '集點' }).check();
  await control(a, 'cardId').selectOption('card-1');
  await control(a, 'amount').fill('1');
  s.cards.shift();
  await apply(page, scope(s));
  await submit(a).click();
  await expect(status(a)).toContainText('有效的集點卡');
  expect(s.rewards).toEqual([{ action: get }]);
  await control(a, 'cardId').selectOption('card-2');
  s.onRequest = () => reject(403, 'OPERATOR_ACTION_FORBIDDEN');
  await submit(a).click();
  await expect(tab(page)).toBeHidden();
  await expect(page.locator('#memberRewardsPanel form')).toHaveCount(0);
  await expect(page.locator('#memberDirectoryTab')).toHaveAttribute('aria-selected', 'true');
  expect(s.rewards.map(r => r.action)).toEqual([get, save]);
});

test('#449 malformed read stays closed until retry, service-only mobile view fits narrow and dark themes', async ({ page }, info) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const s = await start(page, info, data => {
    data.features.points = false;
    data.onRequest = () => response({ settings: [empty(join), empty(join)] });
  });
  await tab(page).click();
  // Wait for the lazy editor's actual malformed response before removing
  // the override. The form count is also zero while the script is loading.
  await expect(page.locator('#memberRewardsPanel')).toContainText('無法讀取獎勵設定');
  await expect(page.locator('#memberRewardsPanel form')).toHaveCount(0);
  s.onRequest = null;
  await page.getByRole('button', { name: '重新載入', exact: true }).click();
  const a = form(page, join);
  await enabled(a).check();
  await expect(a.getByRole('radio', { name: '集點' })).toHaveCount(0);
  await expect(control(a, 'serviceMinutes')).toBeVisible();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => { document.documentElement.dataset.theme = value; }, theme);
    expect(await page.locator('#memberRewardsPanel').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { fits: el.scrollWidth <= el.clientWidth, onScreen: rect.left >= 0 && rect.right <= innerWidth };
    })).toEqual({ fits: true, onScreen: true });
    await info.attach('rewards-' + theme, { body: await a.screenshot(), contentType: 'image/png' });
  }
  await control(a, 'serviceMinutes').fill('1');
  await submit(a).click();
  await expect(status(a)).toContainText('已儲存');
  expect(s.rewards.at(-1).setting).toEqual({ source: join, enabled: true, serviceMinutes: 1 });
});

test('#449 server-rejected point card blocks an edit, allows only pause and survives access revocation', async ({ page }, info) => {
  const s = await start(page, info, data => {
    data.settings[0] = { source: join, version: 7, enabled: true, points: [{ cardId: 'card-1', amount: 1 }] };
  });
  await tab(page).click();
  const a = form(page, join);
  await control(a, 'amount').fill('5');
  s.onRequest = () => reject(409, 'MEMBERSHIP_REWARD_CARD_UNAVAILABLE');
  await submit(a).click();
  await expect(status(a)).toContainText('已失效');
  await expect(submit(a)).toBeDisabled();
  s.onRequest = null;
  await enabled(a).uncheck();
  await submit(a).click();
  await expect(status(a)).toContainText('已儲存');
  expect(s.rewards.at(-1)).toMatchObject({ expectedVersion: 7, setting: { source: join, enabled: false } });
  const selected = control(a, 'cardId').locator('option[value="card-1"]');
  await apply(page, scope(s));
  await expect(selected).toHaveJSProperty('disabled', true);
  s.cards[0].updatedAt = '2026-10-05T00:00:00.000Z';
  await apply(page, scope(s));
  await expect(selected).toHaveJSProperty('disabled', false);
  s.cards[0].status = 'archived';
  await apply(page, scope(s));
  await expect(selected).toHaveJSProperty('disabled', true);
  s.cards[0].status = 'active';
  await apply(page, scope(s));
  await expect(selected).toHaveJSProperty('disabled', false);
  const b = form(page, referral);
  await enabled(b).check();
  await b.getByRole('radio', { name: '服務時間' }).check();
  await control(b, 'serviceMinutes').fill('99');
  s.operatorCapabilities.membershipSettings.rewards = false;
  await apply(page, scope(s));
  await expect(b).toHaveCount(0);
  await expect(tab(page)).toBeHidden();
  s.operatorCapabilities.membershipSettings.rewards = true;
  await apply(page, scope(s));
  await tab(page).click();
  await expect(enabled(b)).not.toBeChecked();
  await expect(control(b, 'serviceMinutes')).toHaveValue('');
  expect(s.rewards.map(call => call.action)).toEqual([get, save, save, get]);
});

test('#449 admin revision refreshes clean rows, retains drafts and defers hidden refreshes', async ({ page }, info) => {
  const s = await start(page, info);
  const refresh = () => page.evaluate(() => window.dispatchEvent(new Event('member-admin-data-refreshed')));
  const a = form(page, join), b = form(page, referral);
  await refresh();
  await tab(page).click();
  await enabled(a).check();
  await a.getByRole('radio', { name: '服務時間' }).check();
  await control(a, 'serviceMinutes').fill('45');
  s.settings[1] = { source: referral, version: 1, enabled: true, serviceMinutes: 30 };
  await refresh();
  await expect(control(b, 'serviceMinutes')).toHaveValue('30');
  await expect(control(a, 'serviceMinutes')).toHaveValue('45');
  await expect(submit(a)).toBeEnabled();
  await page.locator('#memberDirectoryTab').click();
  s.settings[0] = { source: join, version: 1, enabled: true, serviceMinutes: 12 };
  await refresh();
  await refresh();
  await tab(page).click();
  await expect(status(a)).toContainText('設定已變更');
  await expect(control(a, 'serviceMinutes')).toHaveValue('45');
  await expect(submit(a)).toBeDisabled();
  expect(s.rewards.map(r => r.action)).toEqual([get, get, get]);
  s.onRequest = () => reject(503, 'PLATFORM_DATABASE_UNAVAILABLE');
  await refresh();
  await expect(status(b)).toContainText('同步失敗');
  await expect(control(b, 'serviceMinutes')).toHaveValue('30');
  await expect(control(a, 'serviceMinutes')).toHaveValue('45');
  await expect(status(a)).toContainText('設定已變更');
});

function withJoinSettings(s) {
  s.features.booking=true;
  s.operatorCapabilities.membershipSettings={joinTechnicians:true};
  s.joinCalls=[];
  const data={enabled:false,version:0,alreadyApplied:false,technicians:['10 號','37 號','50 號'].map((name,index)=>({
    name,technicianId:'10000000-0000-4000-8000-00000000000'+index,exclusive:index===0,visible:false,
  }))};
  s.joinSettings=async(action,payload)=>{
    s.joinCalls.push({action,...payload});
    if(action.endsWith('.save')){
      if(data.version!==payload.expectedVersion)return reject(409,'PLATFORM_CONFLICT');
      data.enabled=payload.setting.enabled;
      if(data.enabled)for(const row of data.technicians)row.visible=payload.setting.visibleTechnicianIds.includes(row.technicianId);
      data.version++;
    }
    return response(data);
  };
}
for(const [width,mode,native] of [[320,'dark',false],[1280,'light',true],[320,'light',true],[1280,'dark',false]]) {
  test('AC518 merchant opt-in and pause retain visible staff '+width+' '+mode, async({page},info)=>{
    await page.setViewportSize({width,height:800});
    const s=await start(page,info,withJoinSettings);
    if(native)await apply(page,scope(s,{authorization:'platform-root'}));
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,mode);
    await page.locator('#membersTab').click();
    const tab=page.getByRole('tab',{name:/入會設定/}),panel=page.locator('#memberJoinSettingsPanel');
    expect(s.joinCalls).toEqual([]);
    await tab.click();
    const master=panel.getByLabel('加入會員時，讓會員選擇常預約技師');
    const rows=panel.locator('[data-join-technicians] label');
    await expect(master).not.toBeChecked();
    await expect(rows.first()).toBeHidden();
    await master.check();
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText('10 號');
    await expect(rows.first()).toContainText('會員專屬技師');
    await expect(rows.last()).not.toContainText('會員專屬技師');
    await expect(rows.last()).toContainText('顯示於入會名單');
    expect(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
    await rows.nth(0).locator('input').check();
    await rows.nth(1).locator('input').check();
    const submit=panel.getByRole('button',{name:'儲存入會設定'});
    await submit.click();
    await expect(panel.getByRole('status')).toContainText('已儲存');
    expect(s.joinCalls.at(-1).setting.visibleTechnicianIds).toHaveLength(2);
    await master.uncheck();
    await submit.click();
    await expect(panel.getByRole('status')).toContainText('已儲存');
    expect(s.joinCalls.at(-1).setting).toEqual({enabled:false});
    await page.locator('#memberDirectoryTab').click();
    await tab.click();
    await expect.poll(()=>s.joinCalls.at(-1).action).toBe('admin.member-join-technicians.get');
    await master.check();
    await expect(rows.nth(0).locator('input')).toBeChecked();
    await expect(rows.nth(1).locator('input')).toBeChecked();
    await expect(rows.nth(2).locator('input')).not.toBeChecked();
    await rows.nth(0).locator('input').uncheck();
    await rows.nth(1).locator('input').uncheck();
    await submit.click();
    await expect(panel.getByRole('status')).toContainText('已儲存');
    expect(s.joinCalls.at(-1).setting).toEqual({enabled:true,visibleTechnicianIds:[]});
  });
}

test('AC518 disabled grants, shop changes and revoked authority discard drafts and late replies',async({page},info)=>{
  const s=await start(page,info,data=>{withJoinSettings(data);delete data.operatorCapabilities.membershipSettings.joinTechnicians;});
  const tab=page.locator('#memberJoinSettingsTab'),panel=page.locator('#memberJoinSettingsPanel');
  await expect(tab).toBeHidden();
  await page.locator('#membersTab').click();
  s.operatorCapabilities.membershipSettings.joinTechnicians=true;
  await apply(page,scope(s,{features:{membership:true,booking:false}}));
  await expect(tab).toBeHidden();
  await apply(page,scope(s));
  await tab.click();
  await panel.getByLabel('加入會員時，讓會員選擇常預約技師').check();
  await apply(page,scope(s,{business:{slug:'other-merchant',name:'乙店'}}));
  await expect(tab).toBeHidden();
  await expect(panel.locator('input')).toHaveCount(0);
  let resume;
  s.joinSettings=()=>new Promise(resolve=>{resume=resolve;});
  await apply(page,scope(s));
  await tab.click();
  await expect.poll(()=>Boolean(resume)).toBe(true);
  s.operatorCapabilities.membershipSettings.joinTechnicians=false;
  await apply(page,scope(s));
  resume(response({enabled:true,version:1,alreadyApplied:false,technicians:[]}));
  await expect(tab).toBeHidden();
  await expect(panel.locator('input')).toHaveCount(0);
  s.operatorCapabilities.membershipSettings.joinTechnicians=true;
  s.joinSettings=async()=>reject(403,'OPERATOR_ACTION_FORBIDDEN');
  await apply(page,scope(s));
  await tab.click();
  await expect(tab).toBeHidden();
  await expect(panel.locator('input')).toHaveCount(0);
});


test('AC518 failed or stale settings require an explicit re-read before saving again',async({page},info)=>{
  const s=await start(page,info,withJoinSettings);
  const panel=page.locator('#memberJoinSettingsPanel');
  const unchanged=s.joinSettings;
  s.joinSettings=async()=>reject(503,'PLATFORM_DATABASE_UNAVAILABLE');
  await page.locator('#membersTab').click();
  await page.locator('#memberJoinSettingsTab').click();
  await expect(status(panel)).toContainText('無法讀取入會設定');
  await expect(enabled(panel)).toBeDisabled();
  await expect(submit(panel)).toBeDisabled();
  s.joinSettings=async(...args)=>{
    const data=await unchanged(...args);
    const rows=data.json.data.technicians;
    rows[1].name=rows[2].name='阿明';
    return data;
  };
  const reload=panel.getByRole('button',{name:'重新載入'});
  await reload.click();
  await enabled(panel).check();
  const rows=panel.locator('[data-join-technicians] label');
  await expect(rows.nth(1)).toContainText('阿明 · 000001');
  await expect(rows.nth(2)).toContainText('阿明 · 000002');
  await expect(panel).not.toContainText('10000000-0000-4000');
  await rows.nth(1).locator('input').check();
  let writes=0;
  s.joinSettings=async()=>{writes++;return reject(409,'PLATFORM_CONFLICT');};
  await submit(panel).click();
  await expect(status(panel)).toContainText('請重新載入');
  await expect(submit(panel)).toBeDisabled();
  expect(writes).toBe(1);
  s.joinSettings=unchanged;
  await reload.click();
  await expect(enabled(panel)).toBeEnabled();
  await expect(enabled(panel)).not.toBeChecked();
  await expect(submit(panel)).toBeDisabled();
});
