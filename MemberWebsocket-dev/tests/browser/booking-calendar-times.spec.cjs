const { test, expect } = require('playwright/test');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
let server;
let baseUrl;

test.beforeAll(async () => {
  server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/booking/') {
      const html = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      response.end(html.replace('</body>',
        '<script src="/booking-calendar-fixture.js" defer></script><script src="./calendar-flow.js" defer></script></body>'));
      return;
    }
    if (url.pathname === '/booking-calendar-fixture.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      response.end([
        'window.BookingSystem = { loadConfig: async () => ({}), formatDate: value => value };',
        "window.addEventListener('DOMContentLoaded', () => document.getElementById('bookingView').classList.remove('hidden'));",
      ].join('\n'));
      return;
    }
    if (url.pathname === '/booking/calendar-flow.js') {
      response.writeHead(200, { 'Content-Type': 'application/javascript' });
      response.end(fs.readFileSync(path.join(root,'booking/calendar-flow.js'),'utf8').replace(/\}\)\(\);\s*$/, 'window.__dateFixture=state;window.__openDayFixture=(date)=>openDayModal(date);})();'));
      return;
    }
    const file = path.resolve(root, '.' + url.pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, { 'Content-Type': file.endsWith('.css') ? 'text/css' : 'application/javascript' });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

test.afterAll(async () => new Promise((resolve) => server.close(resolve)));

test.beforeEach(async ({ page }) => {
  await page.route('https://**', (route) => route.abort());
});

for (const width of [320, 390, 1280]) {
  test('calendar displays only pending and confirmed member reservation times at ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(baseUrl + '/booking/');
    const date = await page.evaluate(() => {
      const parts = {};
      new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date()).forEach((item) => {
        if (item.type !== 'literal') parts[item.type] = item.value;
      });
      const date = parts.year + '-' + parts.month + '-' + parts.day;
      window.__dateFixture.confirmedMonths.add(date.slice(0,7));
      const bookings = [
        { bookingDate: date, startTime: '09:00', endTime: '09:50', status: 'pending' },
        { bookingDate: date, startTime: '15:00', endTime: '16:00', status: 'confirmed' },
        { bookingDate: date, startTime: '17:00', endTime: '18:00', status: 'cancel_requested' },
        { bookingDate: date, startTime: '20:00', endTime: '21:00', status: 'cancelled' },
        { bookingDate: date, startTime: '22:00', endTime: '23:00', status: 'completed' },
      ];
      window.dispatchEvent(new CustomEvent('booking:bookings-rendered', { detail: { bookings } }));
      return date;
    });
    const cell = page.locator('[data-date="' + date + '"]');
    await expect(cell).toBeVisible();
    await expect(cell.locator('.calendar-booking-times small')).toHaveCount(2);
    await expect(cell).toContainText('09:00');
    await expect(cell).toContainText('15:00');
    await expect(cell).not.toContainText('17:00');
    await expect(cell).not.toContainText('20:00');
    await expect(cell).not.toContainText('22:00');
    await expect(cell).toHaveAttribute('aria-label', /我的預約時間/);
    for (const time of await cell.locator('.calendar-booking-times small').all()) {
      await expect(time).toBeVisible();
      await expect(time).toHaveAttribute('title', /\d{2}:\d{2}–\d{2}:\d{2}/);
    }
    await expect(cell).toContainText('09:00–09:50');
    await expect(cell.locator('.calendar-booking-times small')).toHaveText(['09:00–09:50 待確認預約','15:00–16:00 確認預約']);
    const palette = await cell.evaluate(el => {
      const rows=[...el.querySelectorAll('.calendar-booking-times small')];
      const token=(name,property='color') => {const n=document.createElement('span');n.style.setProperty(property,'var('+name+')');el.append(n);const c=getComputedStyle(n).getPropertyValue(property);n.remove();return c;};
      return { backgrounds:rows.map(n=>getComputedStyle(n).backgroundColor),
        colors:rows.map(n=>getComputedStyle(n).color),
        expectedBackgrounds:[token('--theme-warning-soft','background-color'),token('--theme-positive-soft','background-color')],
        dateBackground:getComputedStyle(el).backgroundColor,
        expected:[token('--theme-warning-text'),token('--theme-positive-text')],
        fits:el.scrollWidth<=el.clientWidth && rows.every(n=>n.scrollWidth<=n.clientWidth) };
    });
    expect(palette.backgrounds).toEqual(palette.expectedBackgrounds);
    expect(palette.expectedBackgrounds).not.toContain(palette.dateBackground);
    expect(palette.colors).toEqual(palette.expected);
    expect(palette.fits).toBe(true);
    await cell.screenshot({path:test.info().outputPath('date-time-status-light.png')});
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    const dark = await cell.evaluate(el => {
      const styles=[...el.querySelectorAll('.calendar-booking-times small')].map(n=>getComputedStyle(n).backgroundColor);
      const token=name=>{const n=document.createElement('span');n.style.backgroundColor='var('+name+')';el.append(n);const c=getComputedStyle(n).backgroundColor;n.remove();return c;};
      return {styles,expected:[token('--theme-warning-soft'),token('--theme-positive-soft')], date:getComputedStyle(el).backgroundColor};
    });
    expect(dark.styles).toEqual(dark.expected);
    expect(dark.expected).not.toContain(dark.date);
    await cell.screenshot({path:test.info().outputPath('date-time-status-dark.png')});

    // Fresh authenticated-member state must not retain old or cancelled reservations.
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('booking:bookings-rendered', { detail: { bookings: [] } }));
    });
    await expect(cell.locator('.calendar-booking-times')).toHaveCount(0);
  });
}

for (const testMode of [false, true]) {
  test('merchant calendar month requests use the booking grant (' + (testMode ? 'test session' : 'LINE') + ')', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-10-30T00:00:00Z'));
    const { pathToFileURL } = require('node:url');
    const { assertBusinessAction } = await import(pathToFileURL(path.join(root, 'supabase/functions/_shared/business-policy.mjs')));
    const requests = [], denied = [];
    const context = { status: 'active', runtime_schema: 'business_' + 'a'.repeat(32), features: { booking: true, calendar: false } };
    await page.route('https://fixture.supabase.co/functions/v1/platform-api',route=>route.fulfill({json:{ok:true,data:{business:'merchant-a',name:'QA',features:context.features,line:{}}}}));
    await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api', async route => {
      const body = route.request().postDataJSON();
      requests.push(body);
      try {
        assertBusinessAction(context, body.action || '', body);
        const date = body.month + (body.month === '2026-10' ? '-30' : '-01');
        await route.fulfill({ json: { ok: true, data: { holidays: [], occupiedDates: [{ date, intervals: [{ startTime: '09:00', endTime: '10:00', ...(body.month==='2026-11' ? {status:'confirmed'} : {}) }] }] } } });
      } catch (error) {
        denied.push(error.code);
        await route.fulfill({ status: error.status, json: { ok: false, error: { code: error.code, message: error.message } } });
      }
    });
    await page.setViewportSize({ width: testMode ? 1280 : 390, height: 900 });
    await page.goto(baseUrl + '/booking/?business=merchant-a');
    await page.addScriptTag({ url: baseUrl + '/business-context.js' });
    await page.evaluate(async testMode => {
      await window.BusinessContext.configure({supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture-key'});
      window.BookingSystem.loadConfig = async () => ({ supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' });
      window.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
      if (testMode) window.TestModeClient = { getSessionToken: () => 'synthetic-session', payload: body => ({ ...body, testSessionToken: 'synthetic-session' }) };
      window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: { today: '2026-10-30', settings: {} } }));
    }, testMode);
    await expect(page.locator('#bookingRecordDateDisclosure')).toHaveCount(0);
    await expect(page.locator('[data-date="2026-10-30"] .calendar-booking-times')).toBeVisible();
    await expect(page.locator('[data-date="2026-10-30"] .calendar-booking-times small')).toHaveText('09:00–10:00');
    await page.locator('#nextMonthButton').click();
    await expect(page.locator('[data-date="2026-11-01"] .calendar-booking-times')).toBeVisible();
    await expect(page.locator('[data-date="2026-11-01"] .calendar-booking-times small')).toHaveText('09:00–10:00 確認預約');
    await page.locator('#previousMonthButton').click();
    await expect(page.locator('[data-date="2026-10-30"] .calendar-booking-times')).toBeVisible();
    expect(denied).toEqual([]);
    expect(requests.map(body => body.month)).toEqual(['2026-10', '2026-11', '2026-10']);
    for (const body of requests) {
      expect(body.action).toBe('user.booking.calendar');
      expect(body.business).toBe('merchant-a');
      expect(body.idToken).toBe(testMode ? '' : 'synthetic-line-token');
      expect(body.testSessionToken).toBe(testMode ? 'synthetic-session' : undefined);
    }
  });
}



for (const width of [390, 1280]) {
  test('phone booking is an exclusive fallback inside the merchant date window at ' + width + 'px', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-07T03:00:00Z'));
    await page.setViewportSize({ width, height: 900 });
    await page.goto(baseUrl + '/booking/');
    const dates = await page.evaluate(() => {
      const today = '2026-11-07';
      window.__dateFixture.confirmedMonths.add(today.slice(0,7));
      const offset = (days) => {
        const date = new Date(today + 'T00:00:00Z');
        date.setUTCDate(date.getUTCDate() + days);
        return date.toISOString().slice(0, 10);
      };
      window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: {
        today, settings: { minAdvanceDays: 2, maxAdvanceDays: 5, phoneBookingNumber: '06-1234567' }
      } }));
      return {
        past: offset(-1), today, beforeMinimum: offset(1),
        minimum: offset(2), middle: offset(3), maximum: offset(5), beyondMaximum: offset(6)
      };
    });

    await expect(page.locator('#startDayBookingButton')).toHaveText('線上預約');
    await expect(page.locator('#bookingPhoneFallback h3, #bookingPhoneFallback p, #bookingPhoneFallback strong')).toHaveCount(0);

    const visit = async (date) => {
      for (let i = 0; i < 4; i++) {
        const label = await page.locator('#calendarMonthLabel').textContent();
        const match = /([0-9]{4}) 年 ([0-9]{1,2}) 月/.exec(label || '');
        const current = match ? match[1] + '-' + match[2].padStart(2, '0') : '';
        const target = date.slice(0, 7);
        if (current === target) return page.locator('[data-date="' + date + '"]');
        await page.locator(current < target ? '#nextMonthButton' : '#previousMonthButton').click();
      }
      throw new Error('Cannot navigate to month ' + date);
    };

    await expect(page.locator('#bookingRecordDateDisclosure')).toHaveCount(0);
    for (const date of [dates.past, dates.beyondMaximum]) {
      await expect(await visit(date)).toHaveCount(0);
      await page.evaluate(date => window.__openDayFixture(date), date);
      await expect(page.locator('#bookingDayModal')).toBeVisible();
      await expect(page.locator('#startDayBookingButton')).toBeDisabled();
      await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
      await expect(page.locator('#bookingPhoneDial')).not.toHaveAttribute('href', /tel:/);
      await page.locator('#closeBookingDayButton').click();
    }

    // The lead-time window blocks online self-service, but remains inside the merchant's phone window.
    await expect(page.locator('#bookingDateListPhone')).toHaveAttribute('href','tel:061234567');
    for (const date of [dates.today, dates.beforeMinimum]) {
      await expect(await visit(date)).toHaveCount(0);
      await page.evaluate(date => window.__openDayFixture(date), date);
      await expect(page.locator('#bookingDayModal')).toBeVisible();
      await expect(page.locator('#bookingDayTitle')).toContainText(new RegExp(`${date}(?:｜|$)|${Number(date.slice(0, 4))}/${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}(?:｜|$)`));
      await expect(page.locator('#bookingDayHint')).toContainText('請致電店家洽詢');
      await expect(page.locator('#startDayBookingButton')).toBeHidden();
      await expect(page.locator('#bookingPhoneFallback')).toBeVisible();
      await expect(page.locator('.booking-day-footer > #startDayBookingButton + #bookingPhoneFallback > #bookingPhoneDial')).toHaveText('撥打店家電話：06-1234567');
      await expect(page.locator('#bookingPhoneDial')).toHaveAttribute('href', 'tel:061234567');
      const phoneLayout = await page.evaluate(() => {
        const fallback = document.getElementById('bookingPhoneFallback').getBoundingClientRect();
        const phone = document.getElementById('bookingPhoneDial').getBoundingClientRect();
        return { leftDelta: Math.abs(phone.left - fallback.left), widthDelta: Math.abs(phone.width - fallback.width), height: phone.height };
      });
      expect(phoneLayout.leftDelta).toBeLessThan(2);
      expect(phoneLayout.widthDelta).toBeLessThan(2);
      expect(phoneLayout.height).toBeGreaterThanOrEqual(48);
      await page.locator('#closeBookingDayButton').click();
    }

    // Online-eligible dates show the online action only, including both inclusive boundaries.
    for (const date of [dates.minimum, dates.middle, dates.maximum]) {
      const cell = await visit(date);
      await expect(cell).toBeVisible();
      await expect(cell.locator('.calendar-phone-badge')).toHaveCount(0);
      await expect(cell).not.toHaveAttribute('aria-label', /電話預約/);
      await cell.click();
      await expect(page.locator('#bookingDayModal')).toBeVisible();
      await expect(page.locator('#startDayBookingButton')).toBeVisible();
      await expect(page.locator('#startDayBookingButton')).toBeEnabled();
      await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
      await expect(page.locator('#bookingPhoneDial')).not.toHaveAttribute('href', /tel:/);
      await page.locator('#closeBookingDayButton').click();
    }

    // Settings changes must revoke or restore dialing immediately, including an open modal.
    await (await visit(dates.middle)).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { settings: { minAdvanceDays: 4, maxAdvanceDays: 5, phoneBookingNumber: '06-1234567' } }
    })));
    await expect(page.locator('#startDayBookingButton')).toBeHidden();
    await expect(page.locator('#bookingPhoneFallback')).toBeVisible();
    await expect(page.locator('#bookingPhoneDial')).toHaveAttribute('href', 'tel:061234567');

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { settings: { minAdvanceDays: 2, maxAdvanceDays: 5, phoneBookingNumber: '06-1234567' } }
    })));
    await expect(page.locator('#startDayBookingButton')).toBeVisible();
    await expect(page.locator('#startDayBookingButton')).toBeEnabled();
    await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
    await expect(page.locator('#bookingPhoneDial')).not.toHaveAttribute('href', /tel:/);

    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { settings: { minAdvanceDays: 2, maxAdvanceDays: 5, phoneBookingNumber: '' } }
    })));
    await expect(page.locator('#startDayBookingButton')).toBeEnabled();
    await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
    await expect(page.locator('#bookingPhoneDial')).not.toHaveAttribute('href', /tel:/);
    await page.locator('#closeBookingDayButton').click();
    await expect((await visit(dates.minimum)).locator('.calendar-phone-badge')).toHaveCount(0);

    // A zero maximum means no upper date limit, not an invalid date range.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { settings: { minAdvanceDays: 2, maxAdvanceDays: 0, phoneBookingNumber: '06-1234567' } }
    })));
    const later = await visit(dates.beyondMaximum);
    await expect(later.locator('.calendar-phone-badge')).toHaveCount(0);
    await later.click();
    await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
    await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  });
}

test('holiday inside booking range disables online and phone booking', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-07T03:00:00Z'));
  await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api', (route) => route.fulfill({
    json: { ok: true, data: {
      today: '2026-11-07',
      settings: { minAdvanceDays: 2, maxAdvanceDays: 5, phoneBookingNumber: '06-1234567' },
      recordDates:['2026-11-10'],
      holidays: [{ startsOn: '2026-11-10', endsOn: '2026-11-10', title: '公休日' }],
      occupiedDates: []
    } }
  }));
  await page.goto(baseUrl + '/booking/');
  await page.evaluate(() => {
    window.BookingSystem.loadConfig = async () => ({
      supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key'
    });
    window.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
    window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: {
      today: '2026-11-07',
      settings: { minAdvanceDays: 2, maxAdvanceDays: 5, phoneBookingNumber: '06-1234567' }
    } }));
    window.dispatchEvent(new CustomEvent('booking:view-shown'));
  });
  await expect(page.locator('[data-date="2026-11-09"]')).toBeVisible();
  await expect(page.locator('[data-date="2026-11-10"]')).toHaveCount(0);
  await page.evaluate(() => window.__openDayFixture('2026-11-10'));
  await expect(page.locator('#startDayBookingButton')).toBeDisabled();
  await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
  await expect(page.locator('#bookingPhoneDial')).not.toHaveAttribute('href', /tel:/);
  await expect(page.locator('#bookingDayHolidayDetails')).toContainText('公休日');
});


for (const variant of [
  { width: 390, theme: 'light' },
  { width: 1280, theme: 'dark' },
]) {
  test('retired custom merchant holiday warning is ignored and booking stays closed in ' + variant.theme + ' at ' + variant.width + 'px', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-27T04:00:00Z'));
    await page.setViewportSize({ width: variant.width, height: 900 });
    await page.route('https://fixture.supabase.co/functions/v1/platform-api', route =>
      route.fulfill({ json: { ok: true, data: { business: 'merchant-a', name: 'QA', features: { booking: true }, line: {} } } }));
    await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api', route =>
      route.fulfill({ json: { ok: true, data: {
        today: '2026-11-27',
        settings: { minAdvanceDays: 0, maxAdvanceDays: 30, holidayNotice: '技師休假提醒：請另選日期。' },
        recordDates:['2026-11-29'],
        holidays: [{ startsOn: '2026-11-29', endsOn: '2026-11-29', title: '技師休假', description: '全天暫停預約' }],
        occupiedDates: [],
      } } }));
    await page.goto(baseUrl + '/booking/?business=merchant-a');
    await page.addScriptTag({ url: baseUrl + '/business-context.js' });
    await page.evaluate(async ({ theme }) => {
      document.documentElement.dataset.theme = theme;
      await window.BusinessContext.configure({ supabaseFunctionUrl: 'https://fixture.supabase.co/functions/v1/api', supabasePublishableKey: 'fixture-key' });
      window.BookingSystem.loadConfig = async () => ({ supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' });
      window.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
      window.dispatchEvent(new CustomEvent('booking:settings-updated', { detail: {
        today: '2026-11-27', settings: { minAdvanceDays: 0, maxAdvanceDays: 30 }
      } }));
      window.dispatchEvent(new Event('booking:view-shown'));
    }, { theme: variant.theme });
    await expect(page.locator('[data-date="2026-11-27"]')).toBeVisible();
    await expect(page.locator('[data-date="2026-11-29"]')).toHaveCount(0);
    await expect(page.locator('#bookingRecordDateDisclosure')).toHaveCount(0);
    await page.evaluate(() => window.__openDayFixture('2026-11-29'));
    const warning = page.locator('#bookingDayHolidayNotice');
    await expect(warning).toBeVisible();
    await expect(warning).toHaveText('技師休假提醒：當日無法預約，請改選其他日期。');
    await expect(page.locator('#startDayBookingButton')).toBeHidden();
    await expect(page.locator('#bookingPhoneFallback')).toBeHidden();
    const styles = await warning.evaluate(el => ({
      background: getComputedStyle(el).backgroundColor,
      borderLeftWidth: getComputedStyle(el).borderLeftWidth,
      whiteSpace: getComputedStyle(el).whiteSpace,
    }));
    expect(styles.background).toBe(variant.theme === 'dark' ? 'rgb(73, 37, 30)' : 'rgb(255, 224, 203)');
    expect(parseInt(styles.borderLeftWidth, 10)).toBeGreaterThanOrEqual(6);
    expect(styles.whiteSpace).toBe('pre-wrap');
  });
}

test.describe('non-Taiwan device timezone',()=>{
 test.use({timezoneId:'America/Los_Angeles'});
 test('booking date list matches the example and retries without showing unverified dates',async({page},info)=>{
  await page.clock.setFixedTime(new Date('2026-12-01T03:00:00Z'));
  await page.setViewportSize({width:390,height:844});
  let fail=true;
  await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api',route=>{
    if(route.request().method()==='OPTIONS') return route.fulfill({status:204});
    if(fail) return route.fulfill({status:503,json:{ok:false,error:{code:'UNAVAILABLE'}}});
    return route.fulfill({json:{ok:true,data:{today:'2026-12-01',settings:{minAdvanceDays:0,maxAdvanceDays:5},holidays:[{startsOn:'2026-12-04',endsOn:'2026-12-04',title:'店休'}]}}});
  });
  await page.goto(baseUrl+'/booking/');
  await page.evaluate(()=>{
    window.BookingSystem.loadConfig=async()=>({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
    window.liff={isLoggedIn:()=>true,getIDToken:()=>'synthetic'};
    window.dispatchEvent(new Event('booking:view-shown'));
  });
  const list=page.locator('#bookingDateList');
  await expect(list.locator('[data-date]')).toHaveCount(0);
  await expect(list.getByRole('button',{name:'重新載入日期'})).toBeVisible();
  fail=false;
  await list.getByRole('button',{name:'重新載入日期'}).click();
  const labels=list.locator('.booking-date-label');
  await expect(labels).toHaveText(['12/1(二)','12/2(三)','12/3(四)','12/5(六)','12/6(日)']);
  await expect(list.locator('[data-date="2026-12-01"]')).toHaveAccessibleName(/2026-12-01，星期二/);
  await expect(list.locator('#bookingDateCount')).toHaveText('5');
  await expect(list.locator('#nextMonthButton')).toBeHidden();
  await expect(page.locator('.calendar-weekdays,[role=grid]')).toHaveCount(0);
  const bounds=await list.locator('[data-date]').evaluateAll(nodes=>nodes.map(node=>{
    const {x,y,width,height}=node.getBoundingClientRect();
    return {x,y,width,height};
  }));
  expect(bounds.every((item,index)=>item.x===bounds[0].x&&item.width===bounds[0].width&&item.height>=44&&(!index||item.y>bounds[index-1].y))).toBe(true);
  await page.mouse.move(0,0);
  await list.screenshot({path:info.outputPath('date-cards.png')});
  await list.locator('[data-date="2026-12-05"]').click();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
 });
});

test('mobile date cards remain usable before technician badges arrive, and retain focus and overnight member times without displaying leave names', async ({ page }) => {
  const endpoint = 'https://fixture.supabase.co/functions/v1/booking-calendar-api';
  const leave = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const requests = [];
  const datedTech='10000000-0000-4000-8000-000000000001';
  await page.addInitScript(()=>window.addEventListener('booking:date-technicians-updated',e=>{window.datedRoster=e.detail;}));
  await page.setViewportSize({ width: 320, height: 820 });
  await page.clock.setFixedTime(new Date('2026-10-30T00:00:00Z'));
  await page.route(endpoint, async route => {
    const input = route.request().postDataJSON();
    requests.push(input);
    if (input.view === 'technician-leave') {
      requested.resolve();
      await leave.promise;
      await route.fulfill({ json: { ok: true, data: { month: '2026-10', bookableTechniciansByDate: {
        '2026-10-30': ['林技師', '陳技師'], '2026-10-31': [],
      }, selectableTechnicianIdsByDate:{'2026-10-30':[datedTech]}, technicianLeave: [
        { displayName: '王技師', startDate: '2026-10-30', endDate: '2026-11-01', reason: '私人原因不顯示' },
        { displayName: '王技師', startDate: '2026-10-31', endDate: '2026-10-31' },
        { displayName: '<img src=x>名字很長也能在小螢幕顯示的值', startDate: '2026-10-31', endDate: '2026-10-31' },
      ] } } });
      return;
    }
    await route.fulfill({ json: { ok: true, data: {
      month: input.month, today: '2026-10-30', technicianLeaveSupported: true,
      settings: { minAdvanceDays: 0, maxAdvanceDays: 30 }, holidays: [],
      occupiedDates: [{ date: '2026-10-31', intervals: [{
        startTime: '00:20', endTime: '01:00', startAt: '2026-11-01', endAt: '2026-11-01',
      }] }],
    } } });
  });
  await page.goto(baseUrl + '/booking/');
  await page.evaluate(() => {
    window.BookingSystem.loadConfig = async () => ({
      supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key',
    });
    window.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
    window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { today: '2026-10-30', settings: { minAdvanceDays: 0, maxAdvanceDays: 30 } },
    }));
  });
  const card = page.locator('[data-date="2026-10-31"]');
  try {
    await requested.promise;
    await expect(card).toBeVisible();
    await expect(card).toBeEnabled();
    await expect(card.locator('.booking-date-technician-leave')).toHaveCount(0);
    await card.click();
    await expect(page.locator('#startDayBookingButton')).toBeEnabled();
    await page.locator('#closeBookingDayButton').click();
    await expect(card).toBeFocused();
    await card.evaluate(node => { window.focusedDateCard = node; });
  } finally {
    leave.resolve();
  }
  const otherCard = page.locator('[data-date="2026-10-30"]');
  await expect(otherCard.locator('.booking-date-technician-available')).toHaveText('林技師、陳技師');
  await expect(otherCard).toHaveAttribute('aria-label', /可預約技師：林技師、陳技師/);
  await expect(card.locator('.booking-date-technician-available')).toHaveCount(0);
  await expect(card.locator('.booking-date-technician-leave')).toHaveCount(0);
  await expect(card).not.toContainText('王技師');
  await expect(card).toBeFocused();
  expect(await card.evaluate(node => node === window.focusedDateCard)).toBe(true);
  await expect(card).toHaveAttribute('aria-label', /我的預約時間.*可開啟預約/);
  await expect(card).not.toHaveAttribute('aria-label', /休假技師|王技師/);
  await expect(card).toContainText('隔日 00:20–01:00（隔日結束）');
  await expect(card).not.toContainText('私人原因');
  await expect(card.locator('img')).toHaveCount(0);
  await expect(otherCard).not.toContainText('王技師');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(321);
  expect(requests.map(input => [input.month, input.view])).toEqual([['2026-10', undefined], ['2026-10', 'technician-leave']]);
  await otherCard.click();
  await page.locator('#startDayBookingButton').click();
  await expect.poll(()=>page.evaluate(()=>window.datedRoster)).toEqual({date:'2026-10-30',technicianIds:[datedTech]});
});

test('month navigation fences delayed leaves and a badge read failure cannot block the new date', async ({ page }) => {
  const endpoint = 'https://fixture.supabase.co/functions/v1/booking-calendar-api';
  const oldMonth = Promise.withResolvers();
  const requested = Promise.withResolvers();
  const responded = Promise.withResolvers();
  const requests = [];
  await page.clock.setFixedTime(new Date('2026-10-30T00:00:00Z'));
  await page.route(endpoint, async route => {
    const input = route.request().postDataJSON();
    requests.push(input);
    if (input.view === 'technician-leave') {
      if (input.month === '2026-10') {
        requested.resolve();
        await oldMonth.promise;
        await route.fulfill({ json: { ok: true, data: { month: '2026-10', technicianLeave: [
          { displayName: '舊月技師', startDate: '2026-10-31', endDate: '2026-11-01' },
        ] } } });
        responded.resolve();
      } else await route.fulfill({ status: 503, json: { ok: false, error: { code: 'TECHNICIAN_LEAVE_UNAVAILABLE' } } });
      return;
    }
    await route.fulfill({ json: { ok: true, data: {
      month: input.month, today: '2026-10-30', technicianLeaveSupported: true,
      settings: { minAdvanceDays: 0, maxAdvanceDays: 30 }, holidays: [],
    } } });
  });
  await page.goto(baseUrl + '/booking/');
  await page.evaluate(() => {
    window.BookingSystem.loadConfig = async () => ({
      supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key',
    });
    window.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
    window.dispatchEvent(new CustomEvent('booking:settings-updated', {
      detail: { today: '2026-10-30', settings: { minAdvanceDays: 0, maxAdvanceDays: 30 } },
    }));
  });
  try {
    await requested.promise;
    await page.locator('#nextMonthButton').click();
    await expect(page.locator('#bookingTechnicianLeaveStatus')).toBeVisible();
    await expect(page.locator('#retryBookingDateListButton')).toBeHidden();
  } finally {
    oldMonth.resolve();
  }
  await responded.promise;
  const card = page.locator('[data-date="2026-11-01"]');
  await expect(card).not.toContainText('舊月技師');
  await card.click();
  await expect(page.locator('#startDayBookingButton')).toBeEnabled();
  expect(requests.filter(input => input.view === 'technician-leave').map(input => input.month)).toEqual(['2026-10', '2026-11']);
});

test('primary technician leave removes the card without removing a day with another technician on leave',async({page})=>{
 const date='2026-10-28';
 await page.setViewportSize({width:320,height:820});
 await page.clock.setFixedTime(new Date(date+'T00:00:00Z'));
 await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api',async route=>{
  const {month,view}=route.request().postDataJSON();
  const data=view==='technician-leave'?{month,technicianLeave:[
    {displayName:'其他技師',startDate:'2026-10-30',endDate:'2026-10-30'}
  ]}:{
   month,today:date,settings:{minAdvanceDays:0,maxAdvanceDays:3},holidays:[],occupiedDates:[],
   technicianLeaveSupported:true,primaryTechnicianLeaveDates:['2026-10-29'],
  };
  await route.fulfill({json:{ok:true,data}});
 });
 await page.goto(baseUrl+'/booking/');
 await page.evaluate(()=>{
  window.BookingSystem.loadConfig=async()=>({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
  window.liff={isLoggedIn:()=>true,getIDToken:()=> 'synthetic-line-token'};
  window.dispatchEvent(new CustomEvent('booking:settings-updated',{
   detail:{today:'2026-10-28',settings:{minAdvanceDays:0,maxAdvanceDays:3}},
  }));
 });
 await expect(page.locator('#calendarGrid [data-date="2026-10-28"]')).toBeVisible();
 await expect(page.locator('#calendarGrid [data-date="2026-10-29"]')).toHaveCount(0);
 const other=page.locator('#calendarGrid [data-date="2026-10-30"]');
 await expect(other).toBeVisible();
 await expect(other).not.toContainText('休假技師');
 await other.click();
 await expect(page.locator('#startDayBookingButton')).toBeEnabled();
});

test.describe('touch-enabled date widths',()=>{
 test.use({hasTouch:true});
for(const width of [320,390,768]) {
test('date width member '+width+': roster-only date fits and opens its own detail',async({page})=>{
 const endpoint='https://fixture.supabase.co/functions/v1/booking-calendar-api';
 await page.setViewportSize({width,height:820});
 await page.clock.setFixedTime(new Date('2026-10-30T00:00:00Z'));
 const requests=[];
 const long='長名稱測試技師'.repeat(10);
 await page.route(endpoint,async route=>{
  if(route.request().method()==='OPTIONS')return route.fulfill({status:204});
  const body=route.request().postDataJSON();
  requests.push(body.view||'dates');
  return route.fulfill({json:{ok:true,data:body.view==='technician-leave'
   ?{month:'2026-10',workingTechniciansByDate:{'2026-10-30':['未綁測試技師',long]},
     technicianLeave:[],bookableTechniciansByDate:{},selectableTechnicianIdsByDate:{}}
   :{month:'2026-10',today:'2026-10-30',settings:{minAdvanceDays:0,maxAdvanceDays:1},technicianLeaveSupported:true,
     holidays:[],allTechnicianLeaveDates:['2026-10-30','2026-10-31']}}});
 });
 await page.goto(baseUrl+'/booking/');
 await page.evaluate(()=>{
  window.BookingSystem.loadConfig=async()=>({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
  window.liff={isLoggedIn:()=>true,getIDToken:()=>'synthetic'};
  window.dispatchEvent(new CustomEvent('booking:settings-updated',{detail:{today:'2026-10-30',settings:{minAdvanceDays:0,maxAdvanceDays:1}}}));
 });
 const day=page.locator('.booking-date-item[data-date="2026-10-30"]');
 await expect(day.locator('.booking-date-technician-available')).toHaveText('未綁測試技師、'+long);
 await expect(day).toHaveAccessibleName(new RegExp('當天上班技師：未綁測試技師、'+long+'.*查看日期'));
 await expect(day.locator('.booking-date-roster-only')).toHaveText('無可線上預約時段');
 await expect(page.locator('#bookingDateCount')).toHaveText('0');
 await expect(page.locator('.booking-date-item[data-date="2026-10-31"]')).toHaveCount(0);
 await expect(day.locator('.booking-date-technician-available')).toBeVisible();
 expect(await day.locator('.booking-date-technician-available').evaluate(el=>{const r=el.getBoundingClientRect();const card=el.closest('.booking-date-item').getBoundingClientRect();return r.left>=card.left && r.right<=card.right+.5 && card.right<=innerWidth+.5 && el.scrollWidth<=el.clientWidth+1;})).toBe(true);
 await day.tap();
 await expect(page.locator('#startDayBookingButton')).toBeDisabled();
 await expect(page.locator('#appointmentPanel')).toBeHidden();
 await expect(page.locator('#bookingDayModal')).toContainText('當天有技師上班，但沒有可線上預約的時段');
 expect(requests.filter(x=>x==='technician-leave')).toHaveLength(1);
});
}
});

test('AC-BOOK-MONTH-LEAVE-001: future date cards wait for confirmed monthly technician leave', async ({page}) => {
  await page.clock.setFixedTime(new Date('2026-12-26T04:00:00Z'));
  const upcoming = '2027-01';
  let nextMonthConfirmed = false;
  await page.route('https://fixture.supabase.co/functions/v1/booking-calendar-api', route => {
    const {month} = route.request().postDataJSON();
    return route.fulfill({json:{ok:true,data:{
      month,today:'2026-12-26',earliestBookingDate:'2026-12-26',latestBookingDate:'2027-01-06',
      technicianLeaveMonthReady:month !== upcoming || nextMonthConfirmed,
      settings:{minAdvanceDays:0,maxAdvanceDays:11},holidays:[],occupiedDates:[],
    }}});
  });
  await page.goto(baseUrl+'/booking/');
  await page.evaluate(() => {
    window.BookingSystem.loadConfig = async () => ({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
    window.liff = {isLoggedIn:()=>true,getIDToken:()=> 'synthetic-line-token'};
    window.dispatchEvent(new CustomEvent('booking:settings-updated',{detail:{today:'2026-12-26',settings:{minAdvanceDays:0,maxAdvanceDays:11}}}));
  });
  await expect(page.locator('[data-date="2026-12-26"]')).toBeVisible();
  await page.locator('#nextMonthButton').click();
  await expect(page.locator('#bookingDateListStatus')).toHaveText('本月技師休假尚未確認，暫未開放線上預約。');
  await expect(page.locator('#calendarGrid .booking-date-item')).toHaveCount(0);
  await expect(page.locator('#bookingDateCount')).toHaveText('0');
  await page.locator('#previousMonthButton').click();
  await expect(page.locator('[data-date="2026-12-26"]')).toBeVisible();
  nextMonthConfirmed = true;
  await page.locator('#nextMonthButton').click();
  await expect(page.locator('[data-date="2027-01-01"]')).toBeVisible();
  await expect(page.locator('[data-date="2027-01-06"]')).toBeVisible();
  await expect(page.locator('[data-date="2027-01-07"]')).toHaveCount(0);
});
