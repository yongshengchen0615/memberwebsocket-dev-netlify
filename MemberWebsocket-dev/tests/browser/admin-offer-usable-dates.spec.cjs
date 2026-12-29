const { test, expect } = require('playwright/test');
const { startFixture, fixture, transport } = require('./admin-fixture.cjs');
const tech = '10000000-0000-4000-8000-000000000010';
const day = n => '2032-02-' + String(n).padStart(2, '0');
const cell = (page, n) => page.locator('[data-offer-date="' + day(n) + '"]');
const toggle = page => page.getByRole('checkbox',{name:'只限指定日期使用'});
let host;
test.beforeAll(async () => { host = await startFixture(); });
test.afterAll(async () => { await host.close(); });

async function openAdmin(page, info, enabled, { authorization, eventTickets = [], calendarItems = [] } = {}) {
  const { offerDateWritesEnabled } = await import('../../supabase/functions/_shared/offer-usable-dates.mjs');
  enabled ??= offerDateWritesEnabled;
  const shop = fixture();
  shop.datesEnabled = enabled;
  shop.eventTickets = eventTickets;
  shop.calendarItems = calendarItems;
  shop.assets = [];
  page.on('request', r => { if (r.url().includes('/offer-usable-dates.')) shop.assets.push(r.url()); });
  shop.features = { membership:true, booking:true, technician:true, events:true, calendar:true };
  shop.daysOff = [3];
  shop.requests = [];
  host.sessions.set(info.testId, shop);
  await page.route(/https?:\/\/(?!127\.0\.0\.1)/, route => route.abort());
  await page.route(host.base + '/functions/v1/*', async route => {
    const { action, operation, ...body } = route.request().postDataJSON();
    const name = action || operation;
    if (name === 'admin.booking.technician-leave.calendar') {
      shop.requests.push(body);
      const data = { scope:'activity-exclusive', technicianIds:[tech], technicianLeaves:shop.daysOff
        .map(day).filter(date => date >= body.startDate && date <= body.endDate)
        .map(date => ({technicianId:tech,displayName:'10',startDate:date,endDate:date})) };
      if (shop.second) {
        const second = '10000000-0000-4000-8000-000000000037';
        data.technicianIds.push(second);
        data.technicianLeaves.push({technicianId:tech,displayName:'10',startDate:day(4),endDate:day(4)},
          {technicianId:second,displayName:'37',startDate:day(4),endDate:day(4)});
      }
      if (shop.none) { data.technicianIds = []; data.technicianLeaves = []; }
      if (shop.hold) await shop.hold;
      if (shop.badScope) data.scope = 'wrong';
      return route.fulfill({json:{ok:true,data}});
    }
    const data = await transport(shop, name, body, new URL(route.request().url()).pathname.split('/').at(-1));
    if (authorization && ['admin.bootstrap','admin.summary'].includes(name)) data.authorization = authorization;
    if (shop.revision && name === 'admin.bootstrap') data.syncRevision = shop.revision;
    if (shop.datesEnabled && ['admin.bootstrap','admin.summary','admin.event-tickets.list','admin.calendar-items.list'].includes(name))
      data.usableDatesEnabled = true;
    if (shop.dropDates && name === 'admin.calendar-items.save') {
      if (shop.saveHold) await shop.saveHold;
      delete data.calendarItem.usableDates;
    }
    return route.fulfill({json:{ok:true,data}});
  });
  await page.goto(host.base + '/admin/?directAwardScope=1&run=' + info.testId);
  await expect(page.locator('#adminView')).toBeVisible();
  return shop;
}

async function edit(page, kind) {
  const ticket = kind === 'eventTicket';
  await page.locator(ticket ? '#eventsTab' : '#calendarTab').click();
  await page.locator(ticket ? '#newEventTicketButton' : '#newCalendarItemButton').click();
  const form = page.locator('#' + kind + 'Form');
  await form.locator('#' + kind + 'Title').fill('測試日期');
  if (ticket) {
    for (const field of ['Description','UsageMethod','UsageInstructions'])
      await form.locator('#eventTicket' + field).fill('活動優惠券');
  }
  await form.locator('#' + kind + 'Status').selectOption('draft');
  await form.locator('#' + kind + 'StartsOn').fill(day(1));
  await form.locator('#' + kind + 'EndsOn').fill(day(29));
}

async function drag(page, from, to, touch) {
  await cell(page, from).scrollIntoViewIfNeeded();
  const coords = async n => {
    const box = await cell(page,n).boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const a = await coords(from), b = await coords(to);
  if (touch) {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart',touchPoints:[a]});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchMove',touchPoints:[b]});
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
    await cdp.detach();
  } else {
    await page.mouse.move(a.x,a.y);
    await page.mouse.down();
    await page.mouse.move(b.x,b.y);
    await page.mouse.up();
  }
}

for (const width of [320,1280]) test('AC-D449-1 / 2 activity and ticket keep separate selectable dates ' + width, async ({page},info) => {
  await page.setViewportSize({width,height:800});
  const shop = await openAdmin(page, info);
  if (width === 320) await page.emulateMedia({colorScheme:'dark'});
  await edit(page,'calendarItem');
  await expect(toggle(page)).toBeVisible();
  expect(shop.requests).toHaveLength(0);
  await toggle(page).check();
  await expect(cell(page,1)).toBeEnabled();
  await expect(cell(page,3)).toBeDisabled();
  expect(shop.requests).toHaveLength(1);
  expect(shop.requests[0]).toMatchObject({scope:'activity-exclusive',startDate:day(1),endDate:day(29)});
  await drag(page,1,5,width === 320);
  for (const n of [1,2,4,5]) await expect(cell(page,n)).toHaveAttribute('aria-pressed','true');
  await expect(cell(page,3)).toHaveAttribute('aria-pressed','false');
  await drag(page,5,2,width === 320);
  for (const n of [2,3,4,5]) await expect(cell(page,n)).toHaveAttribute('aria-pressed','false');
  await cell(page,29).click();
  await cell(page,29).press('Space');
  await expect(cell(page,29)).toHaveAttribute('aria-pressed','false');
  await cell(page,5).click();
  expect(await page.locator('[data-offer-grid]').evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.locator('#saveCalendarItemButton').click();
  await expect(page.locator('#calendarItemId')).not.toHaveValue('');
  expect(shop.calendarItems[0].usableDates).toEqual([day(1),day(5)]);
  shop.daysOff = [1,3];
  await page.reload();
  await page.locator('#calendarTab').click();
  await page.locator('#calendarPanel [data-calendar-month-picker]').fill('2032-02');
  await page.locator('#adminCalendarGrid [data-admin-calendar-item-id]').first().click();
  await expect(cell(page,1)).toBeDisabled();
  await expect(cell(page,1)).toHaveAttribute('aria-pressed','true');
  await expect(cell(page,5)).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-count]')).toContainText('1 天已排休');
});

for (const width of [320,1280]) test('AC-D449-2 ticket reload leaves activity unchanged ' + width, async ({page},info) => {
  await page.setViewportSize({width,height:800});
  const shop = await openAdmin(page, info);
  shop.calendarItems.push({calendarItemId:'qa-event', title:'不同日期', itemType:'event', status:'draft',
    startsOn:day(1),endsOn:day(29),usableDates:[day(1),day(5)]});
  await edit(page,'eventTicket');
  await toggle(page).check();
  await expect(cell(page,1)).toHaveAttribute('aria-pressed','false');
  await cell(page,29).click();
  await page.locator('#saveEventTicketButton').click();
  await expect(page.locator('#eventTicketId')).not.toHaveValue('');
  expect(shop.eventTickets[0].usableDates).toEqual([day(29)]);
  expect(shop.calendarItems[0].usableDates).toEqual([day(1),day(5)]);
  await page.reload();
  await page.locator('#eventsTab').click();
  await page.locator('#eventTicketListItems [data-event-ticket-id]').first().click();
  await expect(toggle(page)).toBeChecked();
  await expect(cell(page,29)).toHaveAttribute('aria-pressed','true');
  await expect(cell(page,1)).toHaveAttribute('aria-pressed','false');
});

test('AC-D449-3 inactive service keeps legacy dates and performs no extra reads', async ({page},info) => {
  const shop = await openAdmin(page, info, false);
  await edit(page,'calendarItem');
  await expect(toggle(page)).toHaveCount(0);
  await page.locator('#saveCalendarItemButton').click();
  await expect(page.locator('#calendarItemId')).not.toHaveValue('');
  expect(Object.hasOwn(shop.calendarItems[0],'usableDates')).toBe(false);
  expect(shop.requests).toHaveLength(0);
  expect(shop.assets).toHaveLength(0);
});

test('AC-D449-4 excludes referral, membership join and fixed tickets; double coverage and no designations stay open', async ({page},info) => {
  const shop = await openAdmin(page, info);
  await edit(page,'eventTicket');
  for (const type of ['referral','membership_join','fixed']) {
    await page.locator('#eventTicketType').selectOption(type);
    await expect(toggle(page)).toBeHidden();
  }
  expect(shop.requests).toHaveLength(0);
  await page.locator('#eventTicketType').selectOption('lottery');
  await page.locator('#eventTicketStartsOn').fill(day(1));
  shop.second = true;
  await toggle(page).check();
  await expect(cell(page,4)).toBeDisabled();
  await expect(cell(page,3)).toBeEnabled();
  await cell(page,3).click();
  await expect(cell(page,3)).toHaveAttribute('aria-pressed','true');
  shop.none = true;
  await toggle(page).uncheck();
  await toggle(page).check();
  await expect(cell(page,3)).toBeEnabled();
  await expect(cell(page,3)).toHaveAttribute('aria-pressed','true');
});

test('AC-D449-5 no silent date loss on leave read failure, obsolete response or stale save acknowledgement', async ({page},info) => {
  const shop = await openAdmin(page, info);
  await edit(page,'calendarItem');
  shop.badScope = true;
  await toggle(page).check();
  const retry = page.getByRole('button',{name:'重新讀取排休'});
  await expect(retry).toBeVisible();
  await page.locator('#saveCalendarItemButton').click();
  await expect(page.locator('#calendarItemFormMessage')).toContainText('排休');
  expect(shop.calendarItems).toHaveLength(0);
  shop.badScope = false;
  let resume;
  shop.hold = new Promise(resolve => { resume = resolve; });
  await retry.click();
  await expect.poll(() => shop.requests.length).toBe(2);
  shop.hold = null;
  shop.daysOff = [2];
  await toggle(page).uncheck();
  await toggle(page).check();
  await expect(cell(page,2)).toBeDisabled();
  const late = page.waitForResponse(r => r.url().endsWith('/booking-admin-api') &&
    r.request().postDataJSON()?.action === 'admin.booking.technician-leave.calendar');
  resume();
  await late;
  await expect(cell(page,3)).toBeEnabled();
  await cell(page,3).click();
  shop.dropDates = true;
  let acknowledge;
  shop.saveHold = new Promise(resolve => { acknowledge = resolve; });
  await page.locator('#saveCalendarItemButton').click();
  try {
    await expect.poll(() => shop.calendarItems.length).toBe(1);
    await page.locator('#calendarItemEndsOn').dispatchEvent('change');
    await expect(cell(page,3)).toHaveAttribute('aria-pressed','true');
  } finally { acknowledge(); }
  await expect(toggle(page)).toBeEnabled();
  await expect(page.locator('#calendarItemFormMessage')).toContainText('未能確認指定日期');
  await expect(cell(page,3)).toHaveAttribute('aria-pressed','true');
});

test('AC-D449-6 rejects empty or out-of-range selections and never edits a ticket mirror', async ({page},info) => {
  const shop = await openAdmin(page, info);
  await edit(page,'calendarItem');
  await toggle(page).check();
  await expect(cell(page,1)).toBeEnabled();
  const save = page.locator('#saveCalendarItemButton'), message = page.locator('#calendarItemFormMessage');
  await save.click();
  await expect(message).toContainText('至少一天');
  await cell(page,5).click();
  await page.locator('#calendarItemEndsOn').fill(day(4));
  await expect(cell(page,5)).toBeDisabled();
  await save.click();
  await expect(message).toContainText('超出活動期間');
  await page.locator('#calendarItemEndsOn').fill(day(5));
  await expect(cell(page,5)).toHaveAttribute('aria-pressed','true');
  await page.locator('#calendarItemLinkLabel').fill('同步活動');
  await page.locator('#calendarItemLinkUrl').fill('https://example.test/?source=event-ticket-calendar');
  await save.click();
  await expect(message).toContainText('同步項目');
  expect(shop.calendarItems).toHaveLength(0);
});

for (const authorization of ['merchant','platform-root']) test('AC-D449-7 existing ticket eligibility follows the admin response ' + authorization, async ({page},info) => {
  const { adminOfferDates } = await import('../../supabase/functions/_shared/offer-usable-dates.mjs');
  // Both appear as coupons in the editor. The API omits the internal template ID.
  const coupon = { ticketType:'coupon', status:'draft', startsOn:day(1), endsOn:day(29), validityMode:'fixed' };
  const eventTickets = [
    { ...coupon, eventTicketId:'qa-ordinary', title:'一般票券', ...adminOfferDates({ticket_type:'coupon'},true) },
    { ...coupon, eventTicketId:'qa-fixed', title:'固定票券', ...adminOfferDates({ticket_type:'coupon',fixed_ticket_template_id:'template'},true) },
  ];
  expect(eventTickets[0].usableDates).toBeNull();
  expect(eventTickets[1]).not.toHaveProperty('usableDates');
  const shop = await openAdmin(page, info, true, {authorization,eventTickets});
  await page.locator('#eventsTab').click();
  const close = page.locator('#eventTicketEditorModal .editor-modal-close');
  await page.locator('#eventTicketListItems [data-event-ticket-id="qa-ordinary"]').click();
  await expect(toggle(page)).toBeVisible();
  await expect(toggle(page)).not.toBeChecked();
  await close.click();
  await page.locator('#eventTicketListItems [data-event-ticket-id="qa-fixed"]').click();
  await expect(page.locator('#eventTicketId')).toHaveValue('qa-fixed');
  await expect(page.locator('#eventTicketForm .offer-days')).toHaveCount(0);
  expect(shop.requests).toHaveLength(0);
  await close.click();
  await page.locator('#newEventTicketButton').click();
  await expect(toggle(page)).toBeVisible();
});

test('AC-D449-8 a UUID-only ticket mirror never gets an independent activity date editor',async({page},info)=>{
  const {nativeOfferOutput}=await import('../../supabase/functions/_shared/native-offer-settings.mjs');
  const original={calendar_item_id:'manual',title:'獨立活動',item_type:'event',status:'draft',starts_on:day(6),ends_on:day(7)};
  const mirror={...original,calendar_item_id:'linked',title:'活動票券同步',source_event_ticket_id:'ticket-uuid',
    starts_on:day(10),ends_on:day(11)};
  const result=nativeOfferOutput('admin.calendar-items.list',{offers:[original,mirror],bookingServices:[]});
  expect(result.usableDatesEnabled).toBe(true);
  expect(result.calendarItems[0].usableDates).toBeNull();
  expect(result.calendarItems[1]).not.toHaveProperty('usableDates');
  const shop=await openAdmin(page,info,result.usableDatesEnabled,{authorization:'platform-root',calendarItems:result.calendarItems});
  await page.locator('#calendarTab').click();
  await page.locator('#calendarPanel [data-calendar-month-picker]').fill('2032-02');
  const edit=id=>page.locator('#adminCalendarGrid [data-admin-calendar-item-id="'+id+'"]').first().click();
  await edit('manual');
  await expect(toggle(page)).toBeVisible();
  await page.locator('#calendarEditorModal .editor-modal-close').click();
  await edit('linked');
  await expect(page.locator('#calendarItemId')).toHaveValue('linked');
  await expect(page.locator('#calendarItemForm .offer-days')).toHaveCount(0);
  expect(shop.requests).toHaveLength(0);
});

async function syncAdmin(page) {
  // Observe the actual refresh without keeping an evaluated promise alive
  // across bootstrap, which also replaces parts of the admin workspace.
  const button = page.locator('#refreshButton');
  await expect(button).toBeEnabled();
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === host.base + '/functions/v1/api' &&
      r.request().postDataJSON()?.action === 'admin.bootstrap'),
    button.evaluate(element => {
      delete element.dataset.qaRefreshed;
      window.addEventListener('member-admin-data-refreshed', () => {
        element.dataset.qaRefreshed = 'true';
      }, {once:true});
      element.click();
    }),
  ]);
  expect(response.ok()).toBe(true);
  await expect(button).toHaveAttribute('data-qa-refreshed','true');
  await expect(button).toBeEnabled();
  await expect(page.locator('#syncStatus')).toContainText('已完整同步');
}

for (const [kind,feature] of [['calendarItem','booking'],['eventTicket','technician']]) {
  test('AC-D449-9 restore open date draft and recheck leave only on access transitions ' + kind, async ({page},info) => {
    const shop = await openAdmin(page, info);
    await edit(page,kind);
    const ticket = kind === 'eventTicket';
    const save = page.locator(ticket ? '#saveEventTicketButton' : '#saveCalendarItemButton');
    const message = page.locator('#' + kind + 'FormMessage');
    const rows = ticket ? shop.eventTickets : shop.calendarItems;
    await toggle(page).check();
    await cell(page,1).click();
    await cell(page,2).click();
    shop.features.points = true;
    await syncAdmin(page);
    expect(shop.requests).toHaveLength(1);
    shop.features[feature] = false;
    await syncAdmin(page);
    await expect(toggle(page)).toBeHidden();
    await save.click();
    await expect(message).toContainText('權限');
    expect(rows).toHaveLength(0);
    shop.daysOff = [2];
    shop.features[feature] = true;
    await syncAdmin(page);
    await expect(toggle(page)).toBeVisible({timeout:1500});
    await expect(toggle(page)).toBeChecked();
    await expect(cell(page,1)).toHaveAttribute('aria-pressed','true');
    await expect(cell(page,2)).toBeDisabled();
    await expect(cell(page,3)).toBeEnabled();
    await save.click();
    await expect(message).toContainText('已有排休');
    expect(rows).toHaveLength(0);
    shop.datesEnabled = false;
    await syncAdmin(page);
    await expect(toggle(page)).toBeHidden();
    shop.datesEnabled = true;
    shop.daysOff = [3];
    await syncAdmin(page);
    await expect(cell(page,2)).toBeEnabled();
    await expect(cell(page,2)).toHaveAttribute('aria-pressed','true');
    await syncAdmin(page);
    expect(shop.requests).toHaveLength(3);
    await save.click();
    await expect(page.locator('#' + kind + 'Id')).not.toHaveValue('');
    expect(rows[0].usableDates).toEqual([day(1),day(2)]);
  });
}

test('AC-D449-10 a date editor that finished loading without access can resume in the same open form', async ({page},info) => {
  const shop = await openAdmin(page, info);
  await expect(page.locator('html')).toHaveAttribute('data-member-admin-ready','true');
  const navigations = [];
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations.push(frame.url()); });
  let capture;
  const pendingScript = new Promise(resolve => { capture = resolve; });
  await page.route('**/offer-usable-dates.js?*', route => capture(route), {times:1});
  await edit(page,'calendarItem');
  const script = await pendingScript;
  await page.waitForFunction(() => Boolean(document.querySelector('link[href*="offer-usable-dates.css"]')?.sheet));
  expect(shop.assets).toHaveLength(2);
  expect(await page.evaluate(() => Boolean(window.MemberAdminOfferDates))).toBe(false);
  shop.features.technician = false;
  await syncAdmin(page);
  const hasAccess = () => page.evaluate(() => window.BusinessWorkspace.allowsTechnicianCalendar('fixture-merchant'));
  expect(await hasAccess()).toBe(false);
  await script.continue();
  await page.waitForFunction(() => Boolean(window.MemberAdminOfferDates));
  await expect(toggle(page)).toBeHidden();
  expect(shop.requests).toHaveLength(0);
  shop.features.technician = true;
  await syncAdmin(page);
  expect(await hasAccess()).toBe(true);
  await expect(page.locator('#calendarItemTitle')).toHaveValue('測試日期');
  await expect(toggle(page)).toBeVisible({timeout:1500});
  await toggle(page).check();
  await expect(cell(page,1)).toBeEnabled();
  expect(shop.requests).toHaveLength(1);
  expect(shop.assets).toHaveLength(2);
  expect(navigations).toHaveLength(0);
});

test('AC-D449-11 restored root dates reject late leave results and do not follow a store change', async ({page},info) => {
  const shop = await openAdmin(page, info, true, {authorization:'platform-root'});
  await edit(page,'eventTicket');
  let release;
  shop.hold = new Promise(resolve => { release = resolve; });
  await toggle(page).check();
  await expect.poll(() => shop.requests.length).toBe(1);
  shop.hold = null;
  shop.features.technician = false;
  await syncAdmin(page);
  await expect(toggle(page)).toBeHidden();
  shop.daysOff = [1];
  shop.features.technician = true;
  shop.revision = 'restored';
  await syncAdmin(page);
  await expect(cell(page,1)).toBeDisabled();
  await expect(cell(page,3)).toBeEnabled();
  const late = page.waitForResponse(r => r.url().endsWith('/booking-admin-api') &&
    r.request().postDataJSON()?.action === 'admin.booking.technician-leave.calendar');
  release();
  await late;
  await cell(page,3).click();
  await expect(cell(page,3)).toHaveAttribute('aria-pressed','true');
  await expect(cell(page,1)).toBeDisabled();
  expect(shop.requests).toHaveLength(2);
  await page.evaluate(features => {
    window.BusinessContext = {slug:'other-merchant',generation:2};
    window.BusinessWorkspace.apply({features,authorization:'platform-root',business:{slug:'other-merchant'}});
  }, shop.features);
  await expect(toggle(page)).toBeHidden();
  await page.evaluate(() => { window.BusinessContext = {slug:'fixture-merchant',generation:3}; });
  await syncAdmin(page);
  await expect(toggle(page)).toBeHidden();
  await page.locator('#saveEventTicketButton').click();
  await expect(page.locator('#eventTicketFormMessage')).toContainText('權限');
  expect(shop.eventTickets).toHaveLength(0);
  expect(shop.requests).toHaveLength(2);
});
