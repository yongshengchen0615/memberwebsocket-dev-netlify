const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM, VirtualConsole } = require('jsdom');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');

async function fixture(search = '', seeded = true) {
  const dom = new JSDOM(read('booking/index.html'), { url: 'https://example.test/booking/' + search, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  // Pin the fixture's clock to its declared October baseline so these
  // navigation expectations also hold across month/year rollovers.
  const BrowserDate = w.Date;
  const fixedNow = BrowserDate.parse('2026-10-30T12:00:00+08:00');
  w.Date = class extends BrowserDate {
    constructor(...args) { super(...(args.length ? args : [fixedNow])); }
    static now() { return fixedNow; }
  };
  w.matchMedia = () => ({ matches: false });
  w.BookingSystem = { formatDate: value => value };
  w.eval(read('booking/booking-accessible.js'));
  w.eval(read('booking/booking-receipt.js'));
  w.eval(read('booking/calendar-flow.js').replace(/\}\)\(\);\s*$/, 'window.__dateFixture=state;window.__openDayFixture=(date)=>openDayModal(date);})();'));
  if (seeded) {
    // Unit fixture: the member's authorized October and November responses have already arrived.
    w.__dateFixture.confirmedMonths.add('2026-10');
    w.__dateFixture.confirmedMonths.add('2026-11');
  }
  await new Promise(resolve => w.addEventListener('DOMContentLoaded', resolve, { once: true }));
  const emit = (name, detail) => w.dispatchEvent(new w.CustomEvent(name, { detail }));
  emit('booking:settings-updated', { today: '2026-10-30', settings: { minAdvanceDays: 1, maxAdvanceDays: 5 } });
  return { dom, w, emit, el: id => w.document.getElementById(id),
    click: date => {
      const active = w.document.querySelector('[data-date="' + date + '"]');
      assert.ok(active, 'date is available: ' + date);
      active.click();
    },
    // Exercise the authorized notification dialog independently of date-card availability.
    openLinkedDayFixture: date => w.__openDayFixture(date),
  };
}

test('past or advance-blocked dates stay out of availability and deep-link dialogs cannot enable online booking', async () => {
  const f = await fixture();
  try {
    for (const date of ['2026-10-29', '2026-10-30']) {
      f.openLinkedDayFixture(date);
      assert.equal(f.el('bookingDayModal')?.classList.contains('hidden'), false);
      assert.equal(f.el('startDayBookingButton').disabled, true);
      f.el('startDayBookingButton').click();
      assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    }
    f.el('closeBookingDayButton').click();
    assert.equal(f.el('previousMonthButton').hidden,true);
    assert.equal(f.el('calendarGrid').querySelector('[data-date="2026-10-29"]'),null);
    assert.equal(f.el('calendarGrid').querySelector('[data-date="2026-10-30"]'),null);
    assert.equal(f.el('bookingRecordDateDisclosure'), null);
    assert.ok(f.el('bookingAccessibleToggle'), 'the independent snapshot entry remains');
  } finally { f.w.close(); }
});

test('available day opens original form only after start; close returns to the same day records', async () => {
  const f = await fixture();
  try {
    f.click('2026-10-31');
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    assert.equal(f.el('startDayBookingButton')?.disabled, false);
    f.el('startDayBookingButton').click();
    assert.equal(f.el('bookingDate').value, '2026-10-31');
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), false);
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), true);
    f.el('closeAppointmentButton').click();
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), false);
    assert.match(f.el('bookingDayTitle').textContent, /2026-10-31/);
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(f.w.document.activeElement.id, 'closeBookingDayButton');
    f.el('closeBookingDayButton').click();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), true);
    assert.equal(f.w.document.activeElement.dataset.date, '2026-10-31');
  } finally { f.w.close(); }
});

test('telephone booking appears only on dates blocked from online booking within the merchant horizon', async () => {
  const f = await fixture();
  try {
    f.emit('booking:settings-updated', { today: '2026-10-30', settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '06-1234567' } });
    f.openLinkedDayFixture('2026-10-30');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('startDayBookingButton').hidden, true);
    assert.equal(f.el('bookingPhoneFallback').hidden, false);
    assert.equal(f.el('bookingPhoneDial').getAttribute('href'), 'tel:061234567');

    f.el('nextMonthButton').click();
    f.click('2026-11-01');
    assert.equal(f.el('startDayBookingButton').disabled, false);
    assert.equal(f.el('startDayBookingButton').hidden, false);
    assert.equal(f.el('bookingPhoneFallback').hidden, true);
    assert.equal(f.el('bookingPhoneDial').hasAttribute('href'), false);

    f.openLinkedDayFixture('2026-11-04');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('bookingPhoneFallback').hidden, true);
    assert.equal(f.el('bookingPhoneDial').hasAttribute('href'), false);
  } finally { f.w.close(); }
});

test('Escape and mobile backdrop return to selected day without closing the day history', async () => {
  const f = await fixture();
  try {
    for (const mode of ['Escape', 'backdrop']) {
      f.click('2026-10-31');
      f.el('startDayBookingButton').click();
      if (mode === 'Escape') {
        f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      } else {
        f.w.matchMedia = () => ({ matches: true });
        f.el('appointmentPanel').dispatchEvent(new f.w.MouseEvent('click', { bubbles: true }));
      }
      assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true, mode);
      assert.equal(f.el('bookingDayModal').classList.contains('hidden'), false, mode);
      assert.match(f.el('bookingDayTitle').textContent, /2026-10-31/, mode);
      f.el('closeBookingDayButton').click();
      assert.equal(f.el('bookingDayModal').classList.contains('hidden'), true, mode);
    }
  } finally { f.w.close(); }
});

test('booking creation returns from the appointment flow to updated day records', async () => {
  const f = await fixture();
  try {
    f.click('2026-10-31');
    f.el('startDayBookingButton').click();
    f.emit('booking:created', { booking: { bookingDate: '2026-10-31' } });
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), false);
    assert.match(f.el('bookingDayTitle').textContent, /2026-10-31/);
  } finally { f.w.close(); }
});

test('snapshot date uses Taipei midnight and refresh stays scoped; identity change clears history', async () => {
  const f = await fixture();
  try {
    f.emit('booking:member-loaded', { profile: { lineUserId: 'a' } });
    f.w.__dateFixture.confirmedMonths.add('2026-10');
    const rows = [
      { receiptId: 'before-midnight', createdAt: '2026-10-29T15:59:00Z', status: 'awaiting_review' },
      { receiptId: 'after-midnight', createdAt: '2026-10-29T16:00:00Z', status: 'bound' },
    ];
    f.emit('booking:receipts-updated', { submissions: rows });
    f.emit('booking:settings-updated', { settings: { minAdvanceDays: 0 } });
    f.click('2026-10-30');
    const records = () => [...f.el('bookingSnapshotHistory').querySelectorAll('[data-receipt-id]')].map(n => n.dataset.receiptId);
    assert.deepEqual(records(), ['after-midnight']);
    f.emit('booking:receipts-updated', { submissions: rows });
    assert.deepEqual(records(), ['after-midnight']);
    f.click('2026-10-31');
    assert.deepEqual(records(), []);
    assert.equal(f.el('bookingSnapshotDayEmpty'), null);
    f.emit('booking:member-loaded', { profile: { lineUserId: 'b' } });
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), true);
    assert.deepEqual(records(), []);
  } finally { f.w.close(); }
});

test('receipt deep link opens its Taipei date inside calendar dialog', async () => {
  const f = await fixture('?receiptId=target');
  try {
    f.emit('booking:receipts-updated', { submissions: [{ receiptId: 'target', createdAt: '2026-09-01T16:00:00Z', status: 'bound' }] });
    assert.equal(f.el('bookingDayModal')?.classList.contains('hidden'), false);
    assert.match(f.el('bookingDayTitle').textContent, /2026-09-02/);
    assert.equal(f.el('bookingSnapshotHistory').querySelector('[data-receipt-id="target"]').open, true);
  } finally { f.w.close(); }
});

test('holiday and maximum-range dates show records without enabling start, including fresh policy changes', async () => {
  const f = await fixture();
  try {
    f.w.BookingSystem.loadConfig = async () => ({ supabaseUrl: 'https://fixture.supabase.co' });
    f.w.liff = { isLoggedIn: () => true, getIDToken: () => 'fixture' };
    f.w.fetch = async () => new Response(JSON.stringify({ ok: true, data: { settings: { maxAdvanceDays: 1 }, holidays: [{ startsOn: '2026-10-31', endsOn: '2026-10-31', title: '店休', description: '當日不營業' }] } }));
    f.emit('booking:view-shown');
    await new Promise(resolve => setTimeout(resolve, 20));
    f.openLinkedDayFixture('2026-10-31');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('startDayBookingButton').hidden, true);
    assert.equal(f.el('bookingPhoneFallback').hidden, true);
    assert.equal(f.el('bookingDayHolidayNotice').hidden, false);
    assert.match(f.el('bookingDayHolidayNotice').textContent, /休假提醒.*當日無法預約/);
    assert.match(f.el('bookingDayHint').textContent, /休假/);
    assert.match(f.el('bookingDayHolidayDetails').textContent, /當日不營業/);
    f.el('nextMonthButton').click();
    f.openLinkedDayFixture('2026-11-02');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.match(f.el('bookingDayHint').textContent, /超過可預約範圍/);
  } finally { f.w.close(); }
});

test('Escape closes only the receipt over date records, leaving the selected day open', async () => {
  const f = await fixture();
  try {
    f.click('2026-10-31');
    f.w.BookingReceipts.openBooking('booking', 'version', false, { skipCamera: true });
    f.w.document.dispatchEvent(new f.w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal(f.el('bookingReceiptModal').classList.contains('hidden'), true);
    assert.equal(f.el('bookingDayModal').classList.contains('hidden'), false);
  } finally { f.w.close(); }
});

test('date dialog hidden empty and holiday elements do not override the native hidden state', async () => {
  const f = await fixture();
  try {
    for (const link of f.w.document.querySelectorAll('link[rel="stylesheet"]')) {
      const href = link.getAttribute('href').split('?')[0];
      if (!href.startsWith('.')) continue;
      const style = f.w.document.createElement('style');
      style.textContent = fs.readFileSync(path.resolve(root, 'booking', href), 'utf8');
      f.w.document.head.append(style);
    }
    f.emit('booking:receipts-updated', { submissions: [{ receiptId: 'one', createdAt: '2026-10-30T00:00:00Z', status: 'bound' }] });
    f.emit('booking:settings-updated', { settings: { minAdvanceDays: 0 } });
    f.click('2026-10-30');
    assert.equal(f.el('bookingSnapshotDayEmpty'), null);
    assert.equal(f.el('bookingDayHolidayDetails').hidden, true);
    assert.equal(f.w.getComputedStyle(f.el('bookingDayHolidayDetails')).display, 'none');
  } finally { f.w.close(); }
});

for (const testMode of [false, true]) {
  test(`merchant calendar request passes the real booking action policy on entry and month changes (${testMode ? 'test session' : 'LINE'})`, async () => {
    const { assertBusinessAction } = await import(pathToFileURL(path.join(root, 'supabase/functions/_shared/business-policy.mjs')));
    const context = { status: 'active', runtime_schema: 'business_' + 'a'.repeat(32), features: { booking: true, calendar: false } };
    const errors = [], observers = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => errors.push(error.message));
    const dom = new JSDOM(read('booking/index.html'), { url: 'https://example.test/booking/?business=merchant-a', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
    const w = dom.window, requests = [], denied = [];
    const NativeObserver = w.MutationObserver;
    w.MutationObserver = class extends NativeObserver {
      constructor(callback) { super(callback); observers.push(this); }
    };
    let resolveRequest;
    const nextRequest = () => new Promise(resolve => { resolveRequest = resolve; });
    w.matchMedia = () => ({ matches: false });
    w.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
    if (testMode) w.TestModeClient = { getSessionToken: () => 'synthetic-session', payload: body => ({ ...body, testSessionToken: 'synthetic-session' }) };
    w.BookingSystem = { loadConfig: async () => ({ supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' }), formatDate: date => date };
    w.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      requests.push({ url, body });
      let response;
      try {
        assertBusinessAction(context, body.action || '', body);
        // The first month may not begin on an available date.
        const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
        const date = today.startsWith(body.month + '-') ? today : body.month + '-01';
        response = new Response(JSON.stringify({ ok: true, data: { holidays: [], occupiedDates: [{ date, intervals: [{ startTime: '09:00', endTime: '10:00' }] }] } }));
      } catch (error) {
        denied.push(error.code);
        response = new Response(JSON.stringify({ ok: false, error: { code: error.code, message: error.message } }), { status: error.status });
      }
      resolveRequest?.();
      return response;
    };
    w.eval(read('business-context.js'));
    w.eval(read('booking/calendar-flow.js'));
    try {
      await new Promise(resolve => w.addEventListener('DOMContentLoaded', resolve, { once: true }));
      for (const trigger of [() => w.dispatchEvent(new w.CustomEvent('booking:view-shown')), () => w.document.getElementById('nextMonthButton').click(), () => w.document.getElementById('previousMonthButton').click()]) {
        const requestDone = nextRequest();
        trigger();
        await requestDone;
        await new Promise(resolve => setTimeout(resolve, 0));
        const { body } = requests.at(-1);
        assert.deepEqual(denied, [], 'Authorized booking-only tenant must not hit FEATURE_ACTION_UNMAPPED');
        assert.equal(body.action, 'user.booking.calendar');
        assert.equal(body.business, 'merchant-a');
        assert.equal(body.idToken, testMode ? '' : 'synthetic-line-token');
        assert.equal(body.testSessionToken, testMode ? 'synthetic-session' : undefined);
        assert.ok(w.document.querySelector(`[data-date^="${body.month}-"] .calendar-booking-times`));
        assert.throws(() => assertBusinessAction({ ...context, features: { booking: false, calendar: true } }, body.action, body), error => error.code === 'FEATURE_DISABLED');
        assert.throws(() => assertBusinessAction({ ...context, status: 'suspended' }, body.action, body), error => error.code === 'TENANT_SUSPENDED');
      }
      assert.notEqual(requests[0].body.month, requests[1].body.month);
      assert.equal(requests[0].body.month, requests[2].body.month);
    } finally {
      observers.forEach(observer => observer.disconnect());
      w.close();
      await new Promise(resolve => setTimeout(resolve, 0));
      assert.deepEqual(errors, [], 'Merchant fixture must have no uncaught browser errors');
    }
  });
}

test('phone-only dates expose a read-only catalog and revoke it on date or identity changes', async () => {
  const f = await fixture();
  try {
    f.emit('booking:settings-updated', { today: '2026-10-30', settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '06-1234567' } });
    f.emit('booking:services-updated', { services: [
      { serviceId: 'a', title: '深層保養', durationMinutes: 60, priceAmount: 900, description: '__TYPE__:保養' },
      { serviceId: 'b', title: '基礎保養', durationMinutes: 30, priceAmount: 400, description: '__TYPE__:保養' },
      { serviceId: 'c', title: '<img src=x onerror=alert(1)>', durationMinutes: 15, priceAmount: 200, description: '__TYPE__:加購', requiresCompanionService: true },
    ] });
    f.openLinkedDayFixture('2026-10-30');
    assert.equal(f.el('bookingPhoneServiceReference').hidden, false);
    assert.match(f.el('bookingPhoneServiceReference').textContent, /電話預約項目參考/);
    const items = [...f.el('bookingPhoneServiceList').querySelectorAll('.booking-phone-service-item')];
    assert.deepEqual(items.map(item => item.querySelector('span').textContent), ['基礎保養', '深層保養', '<img src=x onerror=alert(1)>']);
    assert.match(items[0].textContent, /30 分鐘.*NT\$400/);
    assert.match(items[2].textContent, /加購／需搭配一般項目/);
    assert.equal(f.el('bookingPhoneServiceList').querySelectorAll('button,input,img').length, 0);
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    f.el('nextMonthButton').click();
    f.click('2026-11-01');
    assert.equal(f.el('bookingPhoneServiceReference').hidden, true);
    assert.equal(f.el('bookingPhoneServiceList').children.length, 0);
    f.openLinkedDayFixture('2026-11-04');
    assert.equal(f.el('bookingPhoneServiceReference').hidden, true);
    f.emit('member:access-ended');
    assert.equal(f.el('bookingPhoneServiceReference').hidden, true);
    assert.equal(f.el('bookingPhoneServiceList').children.length, 0);
  } finally { f.w.close(); }
});

test('phone-only item reference handles empty catalogs and revoked telephone settings', async () => {
  const f = await fixture();
  try {
    f.emit('booking:settings-updated', { today: '2026-10-30', settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '06-1234567' } });
    f.openLinkedDayFixture('2026-10-30');
    assert.match(f.el('bookingPhoneServiceList').textContent, /沒有開放的預約項目/);
    f.emit('booking:services-updated', { services: [{ serviceId: 'a', title: '參考服務', durationMinutes: 45, priceAmount: 600 }] });
    assert.match(f.el('bookingPhoneServiceList').textContent, /參考服務/);
    f.emit('booking:settings-updated', { today: '2026-10-30', settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '' } });
    assert.equal(f.el('bookingPhoneServiceReference').hidden, true);
    assert.equal(f.el('bookingPhoneServiceList').children.length, 0);
  } finally { f.w.close(); }
});

test('technician leave dates replace every booking action with a technician leave reminder', async () => {
  const f = await fixture();
  try {
    f.w.BookingSystem.loadConfig = async () => ({ supabaseUrl: 'https://fixture.supabase.co' });
    f.w.liff = { isLoggedIn: () => true, getIDToken: () => 'fixture' };
    f.w.fetch = async () => new Response(JSON.stringify({ ok: true, data: {
      settings: { minAdvanceDays: 2, maxAdvanceDays: 4, phoneBookingNumber: '06-1234567' },
      holidays: [{ startsOn: '2026-10-31', endsOn: '2026-10-31', title: '技師休假', description: '技師休息一天' }]
    } }));
    f.emit('booking:view-shown');
    await new Promise(resolve => setTimeout(resolve, 20));
    f.openLinkedDayFixture('2026-10-31');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('startDayBookingButton').hidden, true);
    assert.equal(f.el('bookingPhoneFallback').hidden, true);
    assert.equal(f.el('bookingPhoneDial').hasAttribute('href'), false);
    assert.equal(f.el('bookingPhoneServiceReference').hidden, true);
    assert.equal(f.el('bookingDayHolidayNotice').hidden, false);
    assert.match(f.el('bookingDayHolidayNotice').textContent, /技師休假提醒.*當日無法預約/);
    assert.match(f.el('bookingDayHolidayDetails').textContent, /技師休息一天/);
    assert.equal(f.el('appointmentPanel').classList.contains('hidden'), true);
    f.el('nextMonthButton').click();
    f.click('2026-11-01');
    assert.equal(f.el('bookingDayHolidayNotice').hidden, true);
    assert.equal(f.el('bookingDayHolidayNotice').textContent, '');
  } finally { f.w.close(); }
});

test('AC-RANGE-004: holiday styling separates booking window, history access and holiday identity', async () => {
  const f = await fixture();
  try {
    f.w.BookingSystem.loadConfig = async () => ({ supabaseUrl: 'https://fixture.supabase.co' });
    f.w.liff = { isLoggedIn: () => true, getIDToken: () => 'fixture' };
    const holidays = [
      { startsOn: '2026-10-29', endsOn: '2026-10-29', title: '過去休假' },
      { startsOn: '2026-10-31', endsOn: '2026-10-31', title: '提前限制休假' },
      { startsOn: '2026-11-01', endsOn: '2026-11-01', title: '範圍內休假' },
      { startsOn: '2026-11-04', endsOn: '2026-11-04', title: '超過最遠休假' },
    ];
    f.w.fetch = async () => new Response(JSON.stringify({
      ok: true, data: { settings: { minAdvanceDays: 2, maxAdvanceDays: 4 }, holidays },
    }));
    f.emit('booking:view-shown');
    await new Promise(resolve => setTimeout(resolve, 20));

    const day = date => f.w.document.querySelector('#calendarGrid [data-date="' + date + '"]');
    assert.equal(day('2026-10-29'),null);
    assert.equal(day('2026-10-31'),null);
    f.openLinkedDayFixture('2026-10-31');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('bookingDayHolidayNotice').hidden, false);

    if (!f.el('nextMonthButton').hidden) f.el('nextMonthButton').click();
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(day('2026-11-01'),null);
    assert.equal(day('2026-11-04'),null);
    assert.equal(day('2026-11-05'),null);
    assert.ok(day('2026-11-02'));
    f.openLinkedDayFixture('2026-11-04');
    assert.equal(f.el('startDayBookingButton').disabled, true);
    assert.equal(f.el('bookingDayHolidayNotice').hidden, false);
    assert.equal(f.el('bookingRecordDateDisclosure'), null);
  } finally { f.w.close(); }
});

test('initial calendar reuses the authenticated config and skips the already scheduled duplicate read', async () => {
  const f = await fixture();
  const { w, emit } = f;
  const config = { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' };
  const requests = [];
  const timers = new Map();
  const nativeSet = w.setTimeout.bind(w), nativeClear = w.clearTimeout.bind(w);
  let timerId = 100000, configReads = 0;
  w.setTimeout = (callback, delay, ...args) => {
    if (delay !== 350) return nativeSet(callback, delay, ...args);
    timers.set(++timerId, callback);
    return timerId;
  };
  w.clearTimeout = id => timers.delete(id) || nativeClear(id);
  const flushCalendarReloads = async () => {
    const scheduled = [...timers.values()];
    timers.clear();
    for (const callback of scheduled) callback();
    await new Promise(setImmediate);
  };
  w.liff = { isLoggedIn: () => true, getIDToken: () => 'synthetic-line-token' };
  w.BookingSystem.getSession = () => ({ config, idToken: 'synthetic-line-token' });
  w.BookingSystem.request = async () => ({ submissions: [] });
  w.BookingSystem.loadConfig = async () => { configReads++; return config; };
  w.fetch = async (_url, init) => {
    requests.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ ok: true, data: {} }));
  };
  try {
    emit('booking:bookings-rendered', { bookings: [] });
    emit('booking:settings-updated', { today: '2026-10-30' });
    emit('booking:view-shown');
    await flushCalendarReloads();
    assert.equal(requests.length, 1, 'showing the page should consume its queued initial reload');
    assert.equal(configReads, 0, 'calendar should not reload config after booking login');
    assert.equal(requests[0].month, '2026-10');

    emit('booking:created');
    await flushCalendarReloads();
    assert.equal(requests.length, 2, 'creation must still refresh availability');
    f.el('nextMonthButton').click();
    await new Promise(setImmediate);
    assert.equal(requests.at(-1).month, '2026-11');

    emit('booking:created');
    emit('member:access-ended');
    await flushCalendarReloads();
    assert.equal(requests.length, 3, 'ending access must cancel a queued reload');
  } finally { w.close(); }
});

test('scope loss or member changes clear linked notification details and do not reopen stale cards', async () => {
  const f = await fixture();
  try {
    f.emit('booking:member-loaded', { profile: { lineUserId: 'member-a' } });
    const content = f.el('bookingList');
    for (const changeScope of [
      () => f.emit('booking:member-loaded', { profile: { lineUserId: 'member-b' } }),
      () => f.emit('member:access-ended'),
    ]) {
      content.innerHTML = '<article class="booking-detail-target" data-booking-date="2026-10-31">前一位的通知紀錄</article>';
      changeScope();
      assert.equal(content.childElementCount, 0);
      f.emit('booking:bookings-rendered', { bookings: [] });
      assert.equal(f.el('bookingDayModal').classList.contains('hidden'), true);
    }
  } finally { f.w.close(); }
});

test('date list only renders confirmed open dates, without a separate record navigator', async () => {
  const f = await fixture('',false);
  try {
    const {w,el,emit} = f;
    let resolveMonth;
    w.liff = {isLoggedIn:()=>true,getIDToken:()=> 'fixture-token'};
    w.BookingSystem.loadConfig = async () => ({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
    w.fetch = () => new Promise(resolve => {resolveMonth=resolve;});
    emit('booking:member-loaded', {profile:{lineUserId:'fixture'}});
    emit('booking:settings-updated', {today:'2026-10-26',settings:{minAdvanceDays:2,maxAdvanceDays:4}});
    emit('booking:view-shown');
    await new Promise(setImmediate);
    assert.equal(el('calendarGrid').querySelectorAll('[data-date]').length,0,'not a booking choice until holidays are authenticated');
    resolveMonth({ok:true,json:async()=>({ok:true,data:{today:'2026-10-26',settings:{minAdvanceDays:2,maxAdvanceDays:4},earliestBookingDate:'2026-10-28',latestBookingDate:'2026-10-30',holidays:[{calendarItemId:'off',startsOn:'2026-10-29',endsOn:'2026-10-29',title:'店休'}],recordDates:['2026-10-29']}})});
    await new Promise(setImmediate);
    assert.deepEqual([...el('calendarGrid').querySelectorAll('[data-date]')].map(n=>n.dataset.date),['2026-10-28','2026-10-30']);
    assert.equal(el('bookingDateCount').textContent,'2');
    assert.equal(w.document.querySelector('.calendar-weekdays'),null);
    assert.equal(el('nextMonthButton').hidden,true);
    assert.equal(el('bookingRecordDateDisclosure'), null);
    assert.equal(w.document.querySelector('[data-record-date]'), null);
    f.openLinkedDayFixture('2026-10-29');
    assert.equal(el('startDayBookingButton').disabled,true);
    assert.match(el('bookingDayHolidayNotice').textContent,/休假/);
    emit('member:access-ended');
    assert.equal(el('calendarGrid').querySelectorAll('[data-date]').length,0);
  } finally { f.w.close(); }
});

test('normal booking and snapshot events do not read an additional history month', async () => {
  const f=await fixture('',false);
  try {
    const {w,el,emit}=f;
    const requests=[];
    w.liff={isLoggedIn:()=>true,getIDToken:()=> 'fixture-token'};
    w.BookingSystem.loadConfig=async()=>({supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'});
    w.fetch=async (_url,init)=>{
      const month=JSON.parse(init.body).month; requests.push(month);
      return {ok:true,json:async()=>({ok:true,data:{month,today:'2026-10-30',settings:{minAdvanceDays:1,maxAdvanceDays:5},holidays:[],recordDates:['2026-10-31']}})};
    };
    emit('booking:view-shown');
    await new Promise(setImmediate);
    assert.deepEqual(requests,['2026-10']);
    assert.equal(el('bookingRecordDateDisclosure'),null);
    assert.equal(el('previousBookingRecordMonth'),null);
    assert.ok(w.document.querySelector('[data-date="2026-10-31"]'));
    assert.equal(w.document.querySelector('[data-date="2026-10-31"] .calendar-record-label'),null);
    emit('booking:receipts-updated',{submissions:[{receiptId:'old',createdAt:'2026-09-01T16:00:00Z',status:'bound'}]});
    f.click('2026-10-31');
    await new Promise(setImmediate);
    assert.deepEqual(requests,['2026-10'],'opening an available day or receiving snapshots never reads a history month');
    assert.equal(w.document.querySelector('[data-record-date]'),null);
    assert.ok(el('bookingAccessibleToggle'));
  } finally {f.w.close();}
});

test('visible month refresh rejects older availability reads and coalesces booking changes', async () => {
  const f=await fixture('',false);
  try {
    const {w,el,emit}=f;
    const config={supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'fixture-key'};
    w.liff={isLoggedIn:()=>true,getIDToken:()=> 'fixture-token'};
    w.BookingSystem.getSession=()=>({config});
    const timers=new Map();
    const nativeSet=w.setTimeout.bind(w),nativeClear=w.clearTimeout.bind(w);
    let timerId=100000;
    w.setTimeout=(callback,delay,...args)=>{
      if(delay!==350)return nativeSet(callback,delay,...args);
      timers.set(++timerId,callback);
      return timerId;
    };
    w.clearTimeout=id=>{if(!timers.delete(id)) nativeClear(id);};
    const response=(month,recordDates=[])=>({ok:true,json:async()=>({ok:true,data:{
      month,today:'2026-10-30',settings:{minAdvanceDays:1,maxAdvanceDays:5},holidays:[],recordDates,
      occupiedDates:recordDates.map(date=>({date,intervals:[{startTime:'10:00',endTime:'11:00',startAt:date,endAt:date}]})),
    }})});
    const pending=[];
    w.fetch=async (_url,init)=>{
      const month=JSON.parse(init.body).month;
      if(month==='2026-10')return response(month);
      return new Promise(resolve=>pending.push(rows=>resolve(response(month,rows))));
    };
    emit('booking:view-shown');
    await new Promise(setImmediate);
    el('nextMonthButton').click();
    await new Promise(setImmediate);
    assert.equal(pending.length,1);
    emit('booking:record-data-changed');
    emit('booking:record-data-changed');
    assert.equal(timers.size,1,'multiple signals schedule one visible-month refresh');
    [...timers.values()][0]();
    await new Promise(setImmediate);
    assert.equal(pending.length,2,'a post-update request must not join the pre-update read');
    pending.pop()(['2026-11-03']);
    await new Promise(setImmediate);
    pending.shift()(['2026-11-02']);
    await new Promise(setImmediate);
    assert.equal(w.document.querySelector('[data-date="2026-11-03"] .calendar-booking-times').textContent,'10:00–11:00');
    assert.equal(w.document.querySelector('[data-date="2026-11-02"] .calendar-booking-times'),null);
    assert.equal(w.document.querySelector('.calendar-record-label'),null);
  } finally {f.w.close();}
});

// Same CI lane: individual primary preference and date-filter interaction regressions.
{
const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.resolve(__dirname,'../../booking/calendar-flow.js'),'utf8');
function optionalPrimaryFixture(){
 const dom=new JSDOM('<section id="filter"><div id="choices"></div><p id="limit"></p><button id="clear"></button></section>',{runScripts:'outside-only'});const w=dom.window;
 const start=source.indexOf('  function updateDateFilterRoster('),end=source.indexOf('  function renderCalendar()',start);
 assert.ok(start>=0&&end>start);
 const h=w.eval(`(()=>{const state={dateFilterRoster:[],dateFilterPrimaryId:'',dateFilterRosterKnown:false,dateFilterSelected:new Set(),dateFilterLimit:2,dateFilterAvailable:false,bookableTechniciansByDate:new Map(),month:'2026-12',technicianLeaveMonth:''};
 const els={bookingDateTechnicianFilter:document.getElementById('filter'),bookingDateTechnicianChoices:document.getElementById('choices'),bookingDateTechnicianLimit:document.getElementById('limit'),bookingDateTechnicianClear:document.getElementById('clear')};
 const bookingBlockReason=()=>false,isRosterOnlyDate=()=>false;function renderCalendar(){renderDateFilter();}
 ${source.slice(start,end)}
 return {state,update:detail=>{updateDateFilterRoster(detail);renderDateFilter()},selectedFilterIds,dateMatchesTechnicians};})()`);
 return {...h,w,close:()=>w.close(),input:id=>w.document.querySelector('input[value="'+id+'"]')};
}
const primary={technicianId:'a',name:'10',isActive:true},other={technicianId:'b',name:'37',isActive:true};
const settings={primaryTechnicianId:'a',primaryTechnicianName:'10',maxPartySize:2};
test('optional designated primary does not filter or lock other authorized working technicians',()=>{
 const f=optionalPrimaryFixture();try{
  f.update({settings:{...settings,requirePrimaryTechnician:false},technicians:[primary,other]});
  assert.ok(f.input('a')&&!f.input('a').checked&&!f.input('a').disabled);
  assert.match(f.input('a').closest('label').textContent,/活動專屬技師/);
  assert.ok(f.input('b')&&!f.input('b').disabled);
  f.state.technicianLeaveMonth='2026-12';f.state.workingTechnicianIdsByDate={'2026-12-24':['b'],'2026-12-25':['a','b']};
  f.input('b').click();assert.deepEqual(Array.from(f.selectedFilterIds()),['b']);assert.equal(f.dateMatchesTechnicians('2026-12-24'),true);
  f.input('a').click();assert.deepEqual(new Set(f.selectedFilterIds()),new Set(['a','b']));assert.equal(f.dateMatchesTechnicians('2026-12-24'),false);
  f.input('a').click();assert.equal(f.dateMatchesTechnicians('2026-12-24'),true);
  f.update({settings:{...settings,requirePrimaryTechnician:true},technicians:[primary,other]});
  assert.ok(f.input('a').checked&&f.input('a').disabled);assert.equal(f.state.technicianLeaveMonth,'');
 }finally{f.close()}
});
test('unassigned optional designation is marked but never selectable or included in filters',()=>{
 const f=optionalPrimaryFixture();try{
  f.update({settings:{...settings,requirePrimaryTechnician:false},technicians:[other]});
  assert.ok(f.input('a')&&f.input('a').disabled&&!f.input('a').checked);
  assert.match(f.input('a').closest('label').textContent,/10（活動專屬技師）/);
  assert.ok(f.input('b')&&!f.input('b').disabled);
  assert.equal(f.selectedFilterIds().length,0);
  f.input('a').click();assert.equal(f.selectedFilterIds().length,0);
  f.input('b').click();assert.deepEqual(Array.from(f.selectedFilterIds()),['b']);
 }finally{f.close()}
});
}
