const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { setImmediate: nextTurn } = require('node:timers/promises');
const root = path.join(__dirname, '../..');
const tick = ms => new Promise(resolve => setTimeout(resolve, ms));

function fixture(load, claim = async () => { throw Error('booking must not invoke legacy claim'); }) {
  const dom = new JSDOM(fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8'), { url: 'https://example.test/MemberWebsocket-dev/booking/', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.BookingSystem = { bookingBenefits: load, claimEventTicket: claim };
  w.confirm = () => true;
  w.eval(fs.readFileSync(path.join(root, 'ui-components.js'), 'utf8'));
  w.eval(fs.readFileSync(path.join(root, 'booking/booking-benefits.js'), 'utf8'));
  const el = id => w.document.getElementById(id);
  return { w, el, close: () => w.close(), start: () => w.BookingBenefits.start({}, 'fixture') };
}
const items = [
  { kind: 'points', id: 'reward', selectionId: 'PT-001', selectable: true, title: '集點券', cardId: 'CARD', cardTitle: '集點卡', cardStyleKey: 'lagoon', pointCost: 5, pointBalance: 10, statusLabel: '可使用', conditionLabel: '本卡目前 10 點 · 此票券需 5 點' },
  { kind: 'event', id: 'EVENT', selectionId: 'EC-EVENT', selectable: true, claimRequired: false, title: '<img src=x onerror=alert(1)>', statusLabel: '可使用', conditionLabel: '每日最多使用 2 張 · 服務限制：目前未設定' },
  { kind: 'calendar', id: 'CAL', selectionId: '', selectable: false, title: '會員活動', statusLabel: '活動進行中', conditionLabel: '會員條件：目前會員階級適用 · 活動資訊僅供預約參考' },
];

test('repeated benefit refreshes during the same read do not request a second copy', async () => {
  let release, calls = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const h = fixture(() => { calls++; return pending; });
  try {
    h.start();
    for (let index = 0; index < 20; index++) h.w.BookingBenefits.syncNow(false);
    release({ items });
    await nextTurn();
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 3);
    assert.equal(calls, 1, 'same-context refreshes must share the pending inventory instead of enqueueing another read');
  } finally { h.close(); }
});

test('changing booking context discards the previous pending benefits before rendering the new result', async () => {
  const pending = [], contexts = [];
  const h = fixture((_config, _token, bookingId) => {
    contexts.push(bookingId);
    return new Promise(resolve => pending.push(resolve));
  });
  try {
    h.start();
    h.w.BookingBenefits.setBookingContext('another-booking');
    pending[0]({ items });
    await nextTurn();
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0, 'obsolete booking benefits must never render');
    assert.deepEqual(contexts, ['', 'another-booking']);
    pending[1]({ items: [items[0]] });
    await nextTurn();
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 1);
  } finally { h.close(); }
});

test('feature changes while benefits are pending require one new inventory read', async () => {
  const pending = [];
  const h = fixture(() => new Promise(resolve => pending.push(resolve)));
  try {
    h.start();
    h.w.dispatchEvent(new h.w.CustomEvent('business:features-changed'));
    pending[0]({ items });
    await nextTurn();
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0, 'previous feature generation is obsolete');
    assert.equal(pending.length, 2);
    pending[1]({ items: [] });
    await nextTurn();
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
  } finally { h.close(); }
});

test('booking context changes clear previously rendered reserved offers even if the new read fails', async () => {
  const pending = [];
  const h = fixture(() => new Promise((resolve, reject) => pending.push({ resolve, reject })));
  try {
    h.w.BookingBenefits.setBookingContext('booking-A');
    h.start();
    pending[0].resolve({ items: [{ ...items[1], id: 'reserved-A', selectionId: 'reserved-A', reservedForCurrentBooking: true }] });
    await nextTurn();
    h.el('bookingBenefitsList').querySelector('input').click();
    assert.equal(h.w.BookingBenefits.selectionPayload()[0].id, 'reserved-A');
    let changes = 0;
    h.w.addEventListener('booking:benefits-changed', () => { changes++; });
    h.w.BookingBenefits.setBookingContext('booking-B');
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0, 'the old context inventory must clear immediately');
    assert.equal(h.w.BookingBenefits.selectionPayload().length, 0, 'old context selection must clear immediately');
    assert.equal(changes, 1, 'booking submit controls must observe the cleared selection');
    pending[1].reject(new Error('new context unavailable'));
    await nextTurn();
    assert.equal(h.el('bookingBenefits').dataset.state, 'error');
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0);
    assert.equal(h.w.BookingBenefits.selectionPayload().length, 0);
  } finally { h.close(); }
});

test('the caller can restore the target booking selection after context clearing', async () => {
  let release;
  const h = fixture(() => new Promise(resolve => { release = resolve; }));
  try {
    h.start();
    release({ items });
    await nextTurn();
    h.el('bookingBenefitsList').querySelector('input').click();
    h.w.BookingBenefits.setBookingContext('booking-B');
    h.w.BookingBenefits.setSelection([{ kind: 'event', id: 'restored-B' }]);
    // editBooking restores benefits before renderServices updates this context.
    // The target inventory is still pending, rather than authoritatively empty.
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'service-B', amount: 800 }], 1);
    assert.equal(h.w.BookingBenefits.selectionPayload()[0]?.id, 'restored-B', 'service rendering must preserve restored benefits until the target inventory arrives');
    release({ items: [{ ...items[1], id: 'restored-B', selectionId: 'restored-B', reservedForCurrentBooking: true }] });
    await nextTurn();
    assert.equal(h.w.BookingBenefits.selectionPayload().length, 1);
    assert.equal(h.w.BookingBenefits.selectionPayload()[0].id, 'restored-B');
    assert.equal(h.el('bookingBenefitsList').querySelector('input')?.checked, true);
  } finally { h.close(); }
});

test('a completed empty inventory still removes invalid restored selections', async () => {
  const h = fixture(async () => ({ items: [] }));
  try {
    h.start();
    await nextTurn();
    h.w.BookingBenefits.setSelection([{ kind: 'event', id: 'unavailable' }]);
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'service-B', amount: 800 }], 1);
    assert.equal(h.w.BookingBenefits.selectionPayload().length, 0, 'a completed empty catalog is authoritative');
  } finally { h.close(); }
});

test('a pending target inventory preserves restored selection until its empty response rejects it', async () => {
  let release;
  const h = fixture(() => new Promise(resolve => { release = resolve; }));
  try {
    h.start();
    release({ items });
    await nextTurn();
    h.w.BookingBenefits.setBookingContext('booking-B');
    h.w.BookingBenefits.setSelection([{ kind: 'event', id: 'restored-B' }]);
    h.w.BookingBenefits.setServiceContext([], 1);
    assert.equal(h.w.BookingBenefits.selectionPayload()[0]?.id, 'restored-B');
    release({ items: [] });
    await nextTurn();
    assert.equal(h.w.BookingBenefits.selectionPayload().length, 0, 'the current target response must reconcile missing benefits');
  } finally { h.close(); }
});

test('0/1/N benefit cards render safely in the appointment form and expose only eligible selectors', async () => {
  for (const count of [0, 1, 3]) {
    let calls = 0;
    const h = fixture(async () => { calls++; return { eventTicketMaxPerDay: 2, items: items.slice(0, count) }; });
    try {
      h.start(); await tick(10);
      assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, count);
      assert.equal(h.el('bookingBenefits').dataset.state, count ? 'ready' : 'empty');
      assert.equal(h.el('bookingBenefitsList').getAttribute('aria-busy'), 'false');
      assert.equal(h.el('bookingBenefits').closest('form')?.id, 'bookingForm', 'discounts appear in the normal appointment form');
      assert.equal(h.el('bookingBenefits').closest('[role="dialog"]')?.id, 'appointmentPanel', 'discounts belong in the draft dialog');
      const note = h.el('memberNote');
      assert.ok(h.el('bookingForm').contains(note), 'booking note remains editable before confirmation');
      assert.equal(h.el('bookingConfirmModal').contains(h.el('bookingBenefits')), false, 'discount choices stay outside the read-only review');
      assert.equal(h.el('bookingBenefitsList').querySelector('img'), null);
      const links = h.el('bookingBenefitsList').querySelectorAll('a');
       assert.equal(links.length, 0, 'booking benefit cards must have no detail navigation, including calendar activities');
      if (count === 3) {
        const groupKinds = [...h.el('bookingBenefitsList').querySelectorAll('.booking-benefit-group')]
          .map(group => group.dataset.benefitKind);
        assert.deepEqual(groupKinds, ['calendar', 'points', 'event']);
        assert.equal(
          h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="points"] a'),
          null,
          'point tickets stay actionable in booking without a detail link'
        );
        assert.equal(
          h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="event"] a'),
          null,
          'event tickets stay actionable in booking without a detail link'
        );
        const pointCard = h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="points"] .booking-benefit');
        const eventCard = h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="event"] .booking-benefit');
        assert.equal(pointCard.dataset.cardStyle, 'lagoon', 'point ticket inherits its source point-card visual preset');
        assert.equal(eventCard.hasAttribute('data-card-style'), false, 'event tickets do not receive a point-card visual preset');
        assert.equal(
          h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="calendar"] a'),
          null,
          'independent calendar activities are display-only without a details link'
        );
        assert.doesNotMatch(h.el('bookingBenefitsList').textContent, /活動資訊僅供預約參考/, 'compact activity row must hide verbose rule text');
        assert.equal(pointCard.querySelector('.booking-benefit-meta'), null, 'no redundant ticket metadata');
        assert.equal(pointCard.querySelector('.booking-benefit-name')?.textContent, '集點券');
        assert.equal(h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="calendar"] input[type="checkbox"]'), null);
        const checkboxes = h.el('bookingBenefitsList').querySelectorAll('input[type="checkbox"]');
        assert.equal(checkboxes.length, 2, 'activities are display-only; point and event tickets get checkboxes');
        const pointCheckbox = h.el('bookingBenefitsList').querySelector(
          'input[data-booking-benefit-kind="points"][data-booking-benefit-id="PT-001"]'
        );
        assert.ok(pointCheckbox);
        const eventCheckbox = h.el('bookingBenefitsList').querySelector(
          'input[data-booking-benefit-kind="event"][data-booking-benefit-id="EC-EVENT"]'
        );
        assert.ok(eventCheckbox, 'issued event ticket exposes a use selector');
        assert.equal(eventCheckbox.hasAttribute('data-booking-benefit-claim-required'), false);
        pointCheckbox.click();
        assert.equal(JSON.stringify(h.w.BookingBenefits.selectionPayload()), JSON.stringify([{ kind: 'points', id: 'PT-001' }]));
      }
      assert.equal(calls, 1, 'rendering and selection do not claim/redeem or start extra requests');
    } finally { h.close(); }
  }
});

test('regular booking can select GPS-restricted point and event tickets without accessing geolocation', async () => {
  const restricted = [
    { ...items[0], selectionId: 'PT-GPS', requiresLocation: true, statusLabel: '可預約選用', conditionLabel: '現場單獨使用需 GPS 定位' },
    { ...items[1], id: 'EVENT-GPS', selectionId: 'EC-GPS', requiresLocation: true, conditionLabel: '現場單獨使用需 GPS 定位' },
  ];
  let claimed = 0;
  const h = fixture(
    async () => ({ pointTicketMaxPerRedemption: 2, eventTicketMaxPerDay: 2, items: restricted }),
    async () => { claimed++; return { ticket: { claimId: 'EC-GPS' }, alreadyClaimed: false }; },
  );
  let gpsCalls = 0;
  try {
    Object.defineProperty(h.w.navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: () => { gpsCalls++; throw Error('booking must not ask for GPS'); } },
    });
    const loaded = new Promise(resolve => h.w.addEventListener('booking:benefits-loaded', resolve, { once: true }));
    h.start();
    await loaded;
    await tick(10); // loaded dispatch precedes DOM card reconciliation
    const point = h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="PT-GPS"]');
    const event = h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="EC-GPS"]');
    assert.ok(point && event);
    assert.equal(point.disabled, false);
    assert.equal(event.disabled, false);
    assert.doesNotMatch(h.el('bookingBenefitsList').textContent, /現場單獨使用需 GPS 定位/, 'ticket conditions stay off the compact booking list');
    point.click();
    h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="EC-GPS"]').click();
    await tick(15);
    assert.equal(claimed, 0, 'regular booking never calls an event ticket claim endpoint');
    assert.equal(gpsCalls, 0, 'ordinary booking must not request user location');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [
      { kind: 'points', id: 'PT-GPS' },
      { kind: 'event', id: 'EC-GPS' },
    ]);
    h.w.BookingBenefits.syncNow();
    await tick(15);
    assert.equal(gpsCalls, 0);
  } finally { h.close(); }
});

test('point ticket selection cannot exceed the current balance on the same card', async () => {
  const pointItems = [
    { kind: 'points', id: 'reward-a', selectionId: 'PT-A', selectable: true, title: '票券 A', cardId: 'CARD', cardTitle: '集點卡', pointCost: 6, pointBalance: 10, statusLabel: '可使用', conditionLabel: '本卡目前 10 點 · 此票券需 6 點' },
    { kind: 'points', id: 'reward-b', selectionId: 'PT-B', selectable: true, title: '票券 B', cardId: 'CARD', cardTitle: '集點卡', pointCost: 5, pointBalance: 10, statusLabel: '可使用', conditionLabel: '本卡目前 10 點 · 此票券需 5 點' },
  ];
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 2, items: pointItems }));
  try {
    h.start(); await tick(10);
    const first = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-A"]');
    const second = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-B"]');
    assert.ok(first && second);
    first.click();
    assert.equal(JSON.stringify(h.w.BookingBenefits.selectionPayload()), JSON.stringify([{ kind: 'points', id: 'PT-A' }]));
    const refreshedSecond = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-B"]');
    assert.equal(refreshedSecond, null, 'a ticket that exceeds remaining points is completely hidden');
    assert.ok(h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-A"]'), 'selected ticket stays visible');

    const selectedFirst = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-A"]');
    assert.ok(selectedFirst);
    selectedFirst.click();
    const enabledAgain = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-B"]');
    assert.equal(enabledAgain.disabled, false, 'removing a ticket restores the available point budget');
  } finally { h.close(); }
});

test('slow/error recommendation API leaves booking interactions usable and supports retry', async () => {
  let reject;
  const h = fixture(() => new Promise((_resolve, fail) => { reject = fail; }));
  try {
    let booked = false;
    h.el('submitBookingButton').disabled = false;
    h.el('bookingForm').addEventListener('submit', event => { event.preventDefault(); booked = true; });
    h.start();
    assert.equal(h.el('bookingBenefits').dataset.state, 'loading');
    h.el('submitBookingButton').click();
    assert.equal(booked, true, 'booking proceeds while recommendation request hangs');
    reject(new Error('weak network')); await tick(10);
    assert.equal(h.el('bookingBenefits').dataset.state, 'error');
    assert.match(h.el('bookingBenefitsStatus').textContent, /仍可正常預約/);
    h.w.BookingSystem.bookingBenefits = async () => ({ items: [] });
    h.el('bookingBenefitsRetry').click(); await tick(10);
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
  } finally { h.close(); }
});

test('point realtime sync bypasses debounce and reconciles stale selections', async () => {
  let calls = 0;
  const snapshots = [
    {
      pointTicketMaxPerRedemption: 2,
      items: [
        { kind: 'points', id: 'reward', selectionId: 'PT-001', selectable: true, title: '集點券', cardId: 'CARD', cardTitle: '集點卡', pointCost: 5, pointBalance: 10, statusLabel: '可使用', conditionLabel: '本卡目前 10 點 · 此票券需 5 點' },
      ],
    },
    {
      pointTicketMaxPerRedemption: 2,
      items: [
        { kind: 'points', id: 'reward', selectionId: 'PT-001', selectable: false, title: '集點券', cardId: 'CARD', cardTitle: '集點卡', pointCost: 5, pointBalance: 4, statusLabel: '點數不足', conditionLabel: '本卡目前 4 點 · 此票券需 5 點', disabledReason: '點數不足' },
      ],
    },
  ];
  const h = fixture(async () => snapshots[Math.min(calls++, snapshots.length - 1)]);
  try {
    h.start(); await tick(10);
    const point = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-001"]');
    assert.ok(point);
    point.click();
    assert.equal(JSON.stringify(h.w.BookingBenefits.selectionPayload()), JSON.stringify([{ kind: 'points', id: 'PT-001' }]));

    h.w.BookingBenefits.invalidate();
    assert.equal(calls, 1, 'ordinary invalidation remains debounced');
    h.w.BookingBenefits.syncNow();
    await tick(10);
    assert.equal(calls, 2, 'point realtime sync refetches immediately');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [], 'stale selected ticket is removed when the refreshed balance cannot fund it');
    const refreshed = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-001"]');
    assert.equal(refreshed, null, 'a newly unfunded ticket disappears on realtime refresh');
    assert.doesNotMatch(h.el('bookingBenefitsList').textContent, /點數不足/);
  } finally { h.close(); }
});

test('realtime invalidation drops used tickets, coalesces storms and ignores stale responses', async () => {
  let resolveFirst, calls = 0;
  const h = fixture(() => {
    calls++;
    return calls === 1 ? new Promise(resolve => { resolveFirst = resolve; }) : Promise.resolve({ items: [] });
  });
  try {
    h.start();
    for (let i = 0; i < 20; i++) h.w.BookingBenefits.invalidate();
    resolveFirst({ items }); await tick(10);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0, 'stale inventory must never render');
    await tick(500);
    assert.equal(calls, 2);
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
    h.w.BookingSystem.bookingBenefits = async () => ({ items });
    h.w.BookingBenefits.invalidate(); await tick(500);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 3);
    h.w.BookingSystem.bookingBenefits = async () => ({ items: [] });
    h.w.BookingBenefits.invalidate();
    assert.equal(
      h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length,
      3,
      'current tickets stay visible while a background refresh is pending'
    );
    assert.equal(h.el('bookingBenefitsList').getAttribute('aria-busy'), 'true');
    await tick(500);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0);
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
  } finally { h.close(); }
});


test('service-restricted tickets require a matching booked service and are removed when that service disappears', async () => {
  const restrictedItems = [
    {
      kind: 'points',
      id: 'body-reward',
      selectionId: 'PT-BODY',
      selectable: true,
      title: '身體集點卡優惠券',
      cardId: 'BODY-CARD',
      cardTitle: '身體集點卡',
      pointCost: 5,
      pointBalance: 10,
      requiredServiceIds: ['service-body-60'],
      requiredServiceTitles: ['身體調理 60 分鐘'],
      requiredServiceMatchMode: 'any',
      requiredServiceRequirementLabel: '需預約「身體調理 60 分鐘」項目',
      statusLabel: '可使用',
      conditionLabel: '預約項目限制：需預約「身體調理 60 分鐘」項目 · 本卡可用 10 點 · 此票券需 5 點',
    },
  ];
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 2, items: restrictedItems }));
  try {
    h.start();
    await tick(10);

    let checkbox = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-BODY"]');
    assert.equal(checkbox, null, 'service-ineligible ticket cannot appear or be checked');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);

    h.w.BookingBenefits.setServiceContext(['service-body-60']);
    checkbox = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-BODY"]');
    checkbox.click();
    assert.deepEqual(
      JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),
      [{ kind: 'points', id: 'PT-BODY' }]
    );

    h.w.BookingBenefits.setServiceContext(['service-foot-60']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);
    assert.match(h.el('bookingBenefitsStatus').textContent, /已自動取消那些票券/);
  } finally {
    h.close();
  }
});

test('AC-002: the booking page displays one checkbox for a reward and accepts it on separate bookings', async () => {
  const benefit = id => ({
    kind: 'points', id: 'same-reward', selectionId: id, selectable: true,
    title: '同一獎勵', cardId: 'CARD', cardTitle: '集點卡',
    pointCost: 5, pointBalance: 15, statusLabel: '可使用',
  });
  for (const id of ['PT-001', 'PT-002']) {
    const h = fixture(async () => ({ pointTicketMaxPerRedemption: 0, items: [benefit(id)] }));
    try {
      h.start(); await tick(10);
      assert.equal(h.el('bookingBenefitsList').querySelectorAll('input[data-booking-benefit-kind="points"]').length, 1);
      const input = h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="' + id + '"]');
      assert.equal(input.disabled, false);
      input.click();
      assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),
        [{ kind: 'points', id }]);
    } finally { h.close(); }
  }
});

test('AC-003: fifth booking displays an unfunded reward once and prevents selection', async () => {
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 0, items: [{
    kind: 'points', id: 'same-reward', selectionId: 'PT-001', selectable: false,
    title: '同一獎勵', cardId: 'CARD', cardTitle: '集點卡',
    pointCost: 5, pointBalance: 0, statusLabel: '點數不足',
    disabledReason: '可用點數不足：目前可用 0 點，此票券需要 5 點',
  }] }));
  try {
    h.start(); await tick(10);
    const controls = h.el('bookingBenefitsList').querySelectorAll('input[data-booking-benefit-kind="points"]');
    assert.equal(controls.length, 0, 'insufficient-point ticket must not render');
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
  } finally { h.close(); }
});

test('AC-SERVICE-GROUP-UI-002: compact benefit list honors complete A+B or A+C groups', async () => {
  const groups = [['A', 'B'], ['A', 'C']];
  const point = { ...items[0], requiredServiceIds: [], requiredServiceGroups: groups, requiredServiceMatchMode: 'any' };
  const event = { ...items[1], id: 'EVENT-GROUP', selectionId: 'EC-GROUP', requiredServiceIds: [],
    requiredServiceGroups: groups, requiredServiceMatchMode: 'any' };
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 2, eventTicketMaxPerDay: 2, items: [point, event] }));
  try {
    h.start(); await tick(10);
    const list = h.el('bookingBenefitsList');
    const ids = () => [...list.querySelectorAll('input[type="checkbox"]')].map(input => input.dataset.bookingBenefitId).sort();
    assert.deepEqual(ids(), [], 'no complete group must show zero selectable tickets');
    h.w.BookingBenefits.setServiceContext(['A']); assert.deepEqual(ids(), []);
    h.w.BookingBenefits.setServiceContext(['B','C']); assert.deepEqual(ids(), []);
    h.w.BookingBenefits.setServiceContext(['A','B']);
    assert.deepEqual(ids(), ['EC-GROUP','PT-001']);
    assert.equal(list.querySelectorAll('.booking-benefit-compact').length, 2);
    assert.equal(list.querySelectorAll('.booking-benefit-group-status').length, 0, 'only title and checkbox, not full condition cards');
    list.querySelector('input[data-booking-benefit-id="PT-001"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [{kind:'points',id:'PT-001'}]);
    h.w.BookingBenefits.setServiceContext(['A','C']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [{kind:'points',id:'PT-001'}]);
    h.w.BookingBenefits.setServiceContext(['A']);
    assert.deepEqual(ids(), [], 'service becoming ineligible hides offers');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [], 'invalid selection must be revoked');
  } finally { h.close(); }
});

test('AC-AMOUNT-FILTER: only minimum-amount eligible offers appear as one checkbox each', async () => {
  const offers = [
    {kind:'event',id:'TOTAL',selectionId:'TOTAL-1',selectable:true,title:'整筆滿額券',
      minBookingAmountMode:'total',minBookingAmount:300,minBookingAmountLabel:'總金額滿300'},
    {kind:'event',id:'SELECTED',selectionId:'ITEMS-1',selectable:true,title:'指定項目券',
      minBookingAmountMode:'selected_services',minBookingAmount:500,minBookingServiceIds:['B']},
    {kind:'event',id:'LEGACY',selectionId:'LEGACY-1',selectable:true,title:'不限金額券'},
    {kind:'points',id:'POINT',selectionId:'POINTS-1',selectable:true,title:'集點券',
      cardId:'CARD',pointCost:2,pointBalance:10},
  ];
  const h=fixture(async()=>({items:offers,eventTicketMaxPerDay:0,pointTicketMaxPerRedemption:0}));
  try {
    h.start();await tick(15);
    const list=h.el('bookingBenefitsList');
    const names=()=>[...list.querySelectorAll('.booking-benefit-name')].map(x=>x.textContent).sort();
    assert.deepEqual(names(), ['不限金額券','集點券'].sort());
    h.w.BookingBenefits.setServiceContext([{serviceId:'A',amount:350}]);
    assert.deepEqual(names(), ['不限金額券','整筆滿額券','集點券'].sort());
    h.w.BookingBenefits.setServiceContext([{serviceId:'A',amount:350},{serviceId:'B',amount:490}]);
    assert.ok(!names().includes('指定項目券'), 'combined total cannot satisfy B-only minimum');
    h.w.BookingBenefits.setServiceContext([{serviceId:'A',amount:350},{serviceId:'B',amount:500}]);
    assert.deepEqual(names(), ['不限金額券','指定項目券','整筆滿額券','集點券'].sort());
    for(const card of list.querySelectorAll('.booking-benefit')) {
      assert.equal(card.querySelectorAll('input[type="checkbox"]').length,1);
      assert.equal(card.querySelector('.booking-benefit-amount-condition'),null);
    }
    list.querySelector('input[data-booking-benefit-id="ITEMS-1"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[{kind:'event',id:'ITEMS-1'}]);
    h.w.BookingBenefits.setServiceContext([{serviceId:'A',amount:100}]);
    assert.deepEqual(names(), ['不限金額券','集點券'].sort());
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[]);
  }finally{h.close();}
});

test('AC-BOOK-ISSUE-002: stale claim-required data cannot expose a booking claim checkbox', async () => {
  let calls=0;
  const h=fixture(async()=>({eventTicketMaxPerDay:2,items:[
    {kind:'event',id:'STALE',selectionId:'',claimRequired:true,selectable:true,title:'舊版未發券',statusLabel:'未發放',conditionLabel:'僅供預覽'}
  ]}),async()=>{calls++;throw Error('must not be called')});
  try{
    h.start();await tick(10);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('input[data-booking-benefit-kind="event"]').length,0);
    assert.doesNotMatch(h.el('bookingBenefitsList').textContent,/勾選並領取|領取中/);
    assert.equal(calls,0);
  }finally{h.close();}
});

test('AC-PARTY-001: participant quantity controls eligibility and revokes obsolete selection', async () => {
  const h=fixture(async()=>({items:[{kind:'event',id:'PARTY',selectionId:'EC-PARTY',selectable:true,
    title:'雙人專屬券',minBookingPartySize:2,maxBookingPartySize:2}]}));
  try {
    h.start();await tick(10);
    const input=()=>h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="EC-PARTY"]');
    assert.equal(input(),null,'one person is not eligible');
    h.w.BookingBenefits.setServiceContext([],2);
    assert.ok(input(),'two people are eligible');
    input().click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[{kind:'event',id:'EC-PARTY'}]);
    h.w.BookingBenefits.setServiceContext([],3);
    assert.equal(input(),null,'three people are not eligible for exactly two');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[]);
  }finally{h.close();}
});

test('AC-TIER-002: a filled points cap never consumes the independent event allowance', async () => {
  const h=fixture(async()=>({eventTicketMaxPerDay:3,eventTicketRemaining:1,pointTicketMaxPerRedemption:1,items:[
    {kind:'points',id:'POINT',selectionId:'PT',selectable:true,title:'集點券',cardId:'CARD',pointCost:3,pointBalance:8},
    {kind:'points',id:'POINT2',selectionId:'PT2',selectable:true,title:'另一張集點券',cardId:'CARD',pointCost:3,pointBalance:8},
    {kind:'event',id:'EVENT',selectionId:'EC',selectable:true,title:'已領票卷'}]}));
  try {
    h.start();await tick(10);
    const ids=()=>[...h.el('bookingBenefitsList').querySelectorAll('input[type="checkbox"]')].map(x=>x.dataset.bookingBenefitId).sort();
    const pick=id=>h.el('bookingBenefitsList').querySelector(`input[data-booking-benefit-id="${id}"]`).click();
    assert.deepEqual(ids(),['EC','PT','PT2']);
    pick('PT');
    assert.deepEqual(ids(),['EC','PT']);
    pick('EC');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[{kind:'points',id:'PT'},{kind:'event',id:'EC'}]);
    pick('PT');
    assert.deepEqual(ids(),['EC','PT','PT2']);
  }finally{h.close();}
});

test('AC-ISSUED-003: legacy unissued and reserved events cannot enter a booking selection', async () => {
  let claims=0;
  const h=fixture(async()=>({eventTicketMaxPerDay:0,items:[
    {kind:'event',id:'STALE',selectionId:'',claimRequired:true,selectable:true,title:'尚未發券'},
    {kind:'event',id:'RESERVED',selectionId:'EC-RESERVED',selectable:true,reservedInSnapshot:true,title:'快照保留券'},
    {kind:'event',id:'OWNED',selectionId:'EC-OWNED',selectable:true,title:'已領活動券'},
  ]}),async()=>{claims++;throw Error('must not be called')});
  try{
    h.start();await tick(10);
    const list=h.el('bookingBenefitsList');
    assert.deepEqual([...list.querySelectorAll('.booking-benefit-name')].map(x=>x.textContent),['已領活動券']);
    assert.equal(list.querySelectorAll('input[type="checkbox"]').length,1);
    list.querySelector('input[data-booking-benefit-id="EC-OWNED"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[{kind:'event',id:'EC-OWNED'}]);
    assert.equal(claims,0,'booking never calls an event claim endpoint');
  }finally{h.close();}
});

test('AC-RESERVATION-004: realtime reservation or tier lock revokes previously selected event', async () => {
  let calls = 0;
  const offer = {kind:'event',id:'EC-EVENT',selectionId:'EC-OWNED',selectable:true,title:'已領活動券'};
  const h=fixture(async()=>({eventTicketMaxPerDay:0,items:[
    calls++ === 0 ? offer : {...offer,reservedInSnapshot:true}
  ]}));
  try{
    h.start();await tick(10);
    const list=h.el('bookingBenefitsList');
    list.querySelector('input[data-booking-benefit-id="EC-OWNED"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[{kind:'event',id:'EC-OWNED'}]);
    h.w.BookingBenefits.syncNow();await tick(10);
    assert.equal(calls,2);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),[],
      'a snapshot reservation removes any previously selected event intent');
    assert.equal(list.querySelector('input[data-booking-benefit-id="EC-OWNED"]'),null);
  }finally{h.close();}
});

test('ordinary booking can defer benefits until an explicit inventory view, without losing refresh afterward', async () => {
  let loads = 0;
  const h = fixture(() => { loads++; return Promise.resolve({items}); });
  try {
    h.w.BookingBenefits.start({}, 'fixture', { defer: true });
    h.w.BookingBenefits.invalidate();
    h.w.BookingBenefits.syncNow(true);
    h.w.BookingBenefits.setBookingContext('fixture-reschedule');
    await nextTurn();
    assert.equal(loads, 0, 'initial page and background signals must not request an unused inventory');
    h.w.BookingBenefits.syncNow(false);
    await nextTurn();
    assert.equal(loads, 1);
    assert.ok(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length);
    h.w.BookingBenefits.syncNow(true);
    await nextTurn();
    assert.equal(loads, 2);
  } finally { h.close(); }
});

test('AC447-002: a second booking sees the remaining point tickets; a competing change removes only excess picks', async()=>{
  let remaining=1;
  const h=fixture(async()=>({eventTicketMaxPerDay:2,eventTicketRemaining:1,
    pointTicketMaxPerRedemption:2,pointTicketRemaining:remaining,items:[
      ...['A','B'].map(id=>({kind:'points',id,selectionId:id,selectable:true,title:id,cardId:'C',pointCost:1,pointBalance:20})),
      {kind:'event',id:'E',selectionId:'E',selectable:true,title:'活動'}]}));
  try {
    const ui=h.w.BookingBenefits;
    const find=id=>h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="'+id+'"]');
    const hint=()=>h.el('bookingBenefitLimits').textContent;
    ui.setBookingDate('2026-12-26');h.start();await nextTurn();
    assert.match(hint(),/集點卡每日最多 2 張，當日還可選 1 張/);
    find('A').click();assert.equal(find('B'),null);find('E').click();
    assert.match(hint(),/集點卡每日最多 2 張，當日還可選 0 張/);
    remaining=0;ui.syncNow();await nextTurn();
    assert.deepEqual(Array.from(ui.selectionPayload(),s=>s.id),['E']);
    assert.equal(find('A'),null);
    assert.match(h.el('bookingBenefitsStatus').textContent,/已取消勾選/);
    remaining=2;ui.setBookingDate('2026-12-27');ui.syncNow();await nextTurn();
    assert.match(hint(),/當日還可選 2 張集點卡券/);
    find('A').click();find('B').click();
    assert.deepEqual(Array.from(ui.selectionPayload(),s=>s.id),['E','A','B']);
  } finally {h.close();}
});

test('AC447: daily caps remain visible while only confirmed remaining counts are shown for each category', async () => {
  let counts = { eventTicketRemaining: 1 };
  const h = fixture(async () => ({ items, pointTicketMaxPerRedemption: 3, eventTicketMaxPerDay: 2, ...counts }));
  try {
    const ui = h.w.BookingBenefits;
    const hint = () => h.el('bookingBenefitLimits').textContent;
    h.start();
    await nextTurn();
    assert.equal(hint(), '集點卡每日最多 3 張；活動票卷每日最多 2 張，當日還可選 1 張活動票卷');
    counts = { pointTicketRemaining: 0, eventTicketRemaining: null };
    ui.syncNow();
    await nextTurn();
    assert.equal(hint(), '集點卡每日最多 3 張，當日還可選 0 張集點卡券；活動票卷每日最多 2 張');
    counts = { pointTicketRemaining: null, eventTicketRemaining: null };
    ui.syncNow();
    await nextTurn();
    assert.equal(hint(), '集點卡每日最多 3 張；活動票卷每日最多 2 張');
  } finally { h.close(); }
});

const guestServiceId = '20000000-0000-4000-8000-000000000002';
for (const { name, primaryTechnicianIds, requirement, retireGuestService, optional } of [
  {name:'AC505-046: changing between designations preserves a checked ticket for exactly two participants', primaryTechnicianIds:['A','B'],
    requirement:{minBookingPartySize:2, maxBookingPartySize:2}},
  {name:'AC505-046: changing between designations preserves a checked ticket for the owner amount', primaryTechnicianIds:['A','B'],
    requirement:{minBookingAmountMode:'total', minBookingAmount:800, minBookingPartySize:2}},
  // AC448-012 supersedes the AC505-046 combined-price entitlement without a designation.
  {name:'AC448-012: a qualifying combined amount without a designation permits booking only', primaryTechnicianIds:[],
    requirement:{minBookingAmountMode:'total', minBookingAmount:1600}},
  {name:'AC448-012: switching away from a designation clears even unrestricted offers with the first designation on a guest',
    primaryTechnicianIds:['A','B'], requirement:{}, optional:true},
  {name:'AC505-047: retiring a guest service removes its checked ticket after a realtime catalog refresh',
    primaryTechnicianIds:['A','B'], requirement:{requiredServiceIds:[guestServiceId]}, retireGuestService:true},
]) {
  test(name, async () => {
    const read = file => fs.readFileSync(path.join(root, file), 'utf8');
    const { window:w } = new JSDOM(read('booking/index.html'), {
      url:'https://example.test/booking/', runScripts:'outside-only', pretendToBeVisual:true,
    });
    const date = '2099-01-15';
    const ids = ['A','B','C'];
    const serviceId = '20000000-0000-4000-8000-000000000001';
    const slots = [];
    const writes = [];
    let refreshCatalog;
    let guestAvailable = retireGuestService;
    let reads = 0;
    w.matchMedia = () => ({matches:false});
    w.BookingSystem = {
      loadConfig:async () => ({}), signIn:async () => 'fixture', memberProfile:async () => ({}),
      subscribeRealtime:(_config, refresh) => { refreshCatalog = refresh; return () => {}; }, formatDate:d => d, addDays:(d,n) =>
        new Date(Date.parse(d+'T00:00:00Z')+n*86400000).toISOString().slice(0,10),
      request:async (_config, _type, _token, action, payload) => {
        if (action === 'user.booking.bootstrap') return {
          today:'2099-01-10', settings:{maxAdvanceDays:14}, bookings:[],
          services:[{serviceId, title:'一般服務', durationMinutes:40, priceAmount:800, isActive:true},
            ...(guestAvailable ? [{serviceId:guestServiceId, title:'同行項目', durationMinutes:10, priceAmount:0, isActive:true}] : [])],
        };
        if (action === 'user.booking.group.bootstrap') return {
          settings:{maxPartySize:2, primaryTechnicianIds, requirePrimaryTechnician:!!primaryTechnicianIds.length && !optional,
            memberPrimaryOptional:!!optional},
          technicians:ids.map(technicianId => ({technicianId, name:technicianId, isActive:true})),
        };
        if (action === 'user.booking.group.slots') {
          slots.push(Array.from(payload.participants, p => p.technicianId));
          return {slots:[{startTime:'10:00', endTime:'10:50', startAt:date+'T10:00:00+08:00', available:true}]};
        }
        if (action === 'user.booking.group.create') {
          writes.push(payload);
          return {booking:{bookingId:'fixture', bookingDate:date, participants:payload.participants}};
        }
        throw Error(action);
      },
      bookingBenefits:async () => {
        reads++;
        return {eventTicketRemaining:1, items:[
          {kind:'event', id:'ticket', selectionId:'EC-1', selectable:true, title:'活動券', ...requirement},
          ...(optional ? [items[0]] : []),
        ]};
      },
    };
    const el = id => w.document.getElementById(id);
    const card = i => w.document.querySelector('.participant-card[data-participant-index="'+i+'"]');
    const field = (i, key, value) => {
      const select = card(i).querySelector('.participant-'+key+'-field select');
      assert.ok(!select.disabled && [...select.options].some(o => o.value === value && !o.disabled), key+' '+value);
      select.value = value;
      select.dispatchEvent(new w.Event('change', {bubbles:true}));
    };
    const confirm = () => {
      el('slotGrid').querySelector('button').click();
      el('submitBookingButton').click();
      assert.match(el('bookingConfirmSummary').textContent, /本次預約 2 位/);
    };
    const review = async () => {
      el('slotGrid').querySelector('button').click();
      await nextTurn();
      assert.equal(el('bookingBenefits').hidden, false);
      assert.equal(el('bookingConfirmModal').classList.contains('hidden'), true);
    };
    const goBack = () => {
      el('submitBookingButton').click();
      assert.match(el('bookingConfirmSummary').textContent, /本次預約 2 位/);
      assert.equal(el('confirmBookingButton').disabled, false);
      assert.equal(el('bookingConfirmModal').classList.contains('hidden'), false);
      el('cancelBookingConfirmButton').click();
    };
    const ticket = () => el('bookingBenefitsList').querySelector('[data-booking-benefit-id="EC-1"]');
    const chosen = () => Array.from(w.BookingBenefits.selectionPayload(), item => item.id);
    try {
      for (const file of ['ui-components.js','booking/contact-phone.js','booking/service-type-color.js','booking/group-booking.js','booking/booking-benefits.js','booking/app.js'])
        w.eval(read(file));
      await nextTurn();
      assert.equal(reads, 0, 'initial inventory read is deferred');
      // Calendar publishes its selected date and roster before opening the booking form.
      el('bookingDate').disabled = false;
      el('bookingDate').value = date;
      w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated', {
        detail:{date, technicianIds:ids, selectedTechnicianIds:ids},
      }));
      el('bookingDate').dispatchEvent(new w.Event('change', {bubbles:true}));
      el('appointmentPanel').classList.remove('hidden');
      w.dispatchEvent(new w.CustomEvent('booking:date-selected'));
      for (const i of [0, 1]) {
        if (i) w.document.querySelector('.participant-add-button').click();
        field(i, 'gender', 'female');
        field(i, 'technician', (optional ? ['B','A'] : ['A','C'])[i]);
        if (retireGuestService) {
          const add = title => [...card(i).querySelectorAll('.service-add-button')]
            .find(button => button.getAttribute('aria-label').includes(title)).click();
          add('一般服務');
          add('同行項目'); // The owner must also have the required item under AC448-012.
        } else card(i).querySelector('.service-add-button').click();
      }
      await nextTurn();
      assert.deepEqual(slots.at(-1), optional ? ['B','A'] : ['A','C']);
      if (!primaryTechnicianIds.length) {
        confirm();
        assert.equal(el('confirmBookingButton').textContent, '確認預約送出');
        el('confirmBookingButton').click();
        await nextTurn();
        assert.equal(reads, 0);
        assert.equal(writes.length, 1);
        assert.equal(el('bookingConfirmModal').classList.contains('hidden'), true);
        assert.deepEqual(Array.from(writes[0].benefits), []);
        assert.deepEqual(Array.from(writes[0].participants, p => p.technicianId), ['A','C']);
        return;
      }
      await review();
      ticket().click();
      assert.deepEqual(chosen(), ['EC-1']);
      if (optional) {
        const points = () => el('bookingBenefitsList').querySelector('[data-booking-benefit-id="PT-001"]');
        points().click();
        assert.deepEqual(chosen(), ['EC-1','PT-001']);
        goBack();
        const roster = technicianIds => w.dispatchEvent(new w.CustomEvent('booking:date-technicians-updated', {
          detail:{date, technicianIds, selectedTechnicianIds:ids},
        }));
        roster(null);
        assert.deepEqual(chosen(), [], 'a pending roster cannot authorize an offer');
        roster(ids);
        await nextTurn();
        assert.deepEqual(chosen(), ['EC-1','PT-001'], 'reconfirming the same roster preserves valid choices');
        const stale = ticket();
        card(0).querySelector('summary').click();
        field(0, 'technician', 'C');
        await nextTurn();
        assert.deepEqual(slots.at(-1), ['C','A']);
        assert.equal(w.BookingGroupUI.skipsBenefitReview(), true);
        assert.deepEqual(chosen(), []);
        assert.equal(w.BookingBenefits.selectionSummary().length, 0);
        assert.equal(ticket(), null);
        assert.equal(points(), null);
        assert.equal(w.BookingBenefits.getItems().length, 2, 'standalone inventory is unchanged');
        stale.checked = true;
        stale.dispatchEvent(new w.Event('change', {bubbles:true}));
        confirm();
        assert.equal(el('confirmBookingButton').textContent, '確認預約送出');
        el('cancelBookingConfirmButton').click();
        field(0, 'technician', 'B');
        await nextTurn();
        assert.equal(ticket().checked, false);
        assert.equal(points().checked, false);
        assert.deepEqual(chosen(), []);
        assert.equal(reads, 1, 'a draft-only switch does not fetch the inventory again');
        // editBooking restores reservations before the target inventory arrives.
        w.BookingBenefits.setBookingContext('reschedule');
        w.BookingBenefits.setSelection([{kind:'event',id:'EC-1'}]);
        assert.deepEqual(chosen(), ['EC-1']);
        field(0, 'technician', 'C');
        field(0, 'technician', 'B');
        await nextTurn();
        assert.deepEqual(chosen(), [], 'a pending read cannot restore a ticket cleared by an explicit change');
        assert.equal(ticket().checked, false);
        return;
      }
      goBack();
      if (retireGuestService) {
        const guestItems = () => card(1).querySelector('.selected-service-list').textContent;
        assert.match(guestItems(), /同行項目/);
        guestAvailable = false;
        await refreshCatalog();
        await nextTurn();
        assert.match(guestItems(), /一般服務/);
        assert.doesNotMatch(guestItems(), /同行項目/);
        assert.deepEqual(chosen(), [], 'an absent service cannot satisfy the guest ticket requirement');
        assert.equal(ticket(), null);
        await w.BookingBenefits.syncNow();
        await nextTurn();
        assert.deepEqual(chosen(), []);
        assert.equal(ticket(), null, 'refreshing inventory cannot reinstate the retired service');
        return;
      }
      card(0).querySelector('summary').click();
      field(0, 'technician', 'B');
      await nextTurn();
      assert.deepEqual(slots.at(-1), ['B','C']);
      assert.equal(reads, 1, 'switching technicians needs no new inventory');
      assert.ok(ticket(), 'the new technician still qualifies before any inventory refresh');
      assert.deepEqual(chosen(), ['EC-1'], 'the local rerender must preserve the checked ticket');
      await review();
      assert.ok(ticket(), 'the same ticket is still eligible under the new technician');
      assert.deepEqual(chosen(), ['EC-1'], 'the original selection must survive returning to review');
      assert.equal(ticket().checked, true);
      assert.equal(el('clearBookingBenefitsButton').hidden, false);
      goBack();
      w.document.querySelector('.participant-remove-button').click();
      assert.equal(ticket(), null, 'one participant no longer qualifies');
      assert.deepEqual(chosen(), []);
    } finally { w.close(); }
  });
}

test('AC448-OFFER-CONDITIONS native disclosure reuses actual eligible offer descriptions and remaining count without changing compact choice cards',async()=>{
 const full={...items[1],id:'full',selectionId:'full-claim',title:'全類型優惠',conditionLabel:'每日最多使用 2 張 · 預約項目限制：需預約「腳底」項目類型',requiredServiceIds:['foot40','foot60'],requiredServiceMatchMode:'any'};
 const partial={...items[0],id:'partial',selectionId:'partial-claim',title:'指定項目優惠',conditionLabel:'預約項目限制：需預約「腳底40」項目 · 本卡可用 10 點 · 此票券需 5 點',requiredServiceIds:['foot40'],requiredServiceMatchMode:'any'};
 const unavailable={...items[0],id:'locked',selectionId:'locked-claim',title:'不合格券',conditionLabel:'不應顯示',requiredServiceIds:['body60']};
 let reads=0,remaining=1;
 const h=fixture(()=>{reads++;return Promise.resolve({items:[full,partial,unavailable],eventTicketMaxPerDay:2,eventTicketRemaining:remaining,pointTicketMaxPerRedemption:2});});
 try{
  h.w.BookingBenefits.setServiceContext(['foot40']);
  h.start();await nextTurn();
  const details=h.el('bookingBenefitConditions'),list=h.el('bookingBenefitConditionsList'),choice=h.el('bookingBenefitsList');
  assert.equal(details.hidden,false);assert.equal(details.open,false);
  details.querySelector('summary').click();assert.equal(details.open,true);
  assert.match(list.textContent,/腳底」項目類型/);
  assert.match(list.textContent,/腳底40」項目/);
  assert.doesNotMatch(list.textContent,/不合格券|不應顯示/);
  assert.doesNotMatch(choice.textContent,/預約項目限制/);
  assert.equal(choice.querySelectorAll('input').length,2);
  assert.match(h.el('bookingBenefitLimits').textContent,/當日還可選 1 張/);
  assert.equal(reads,1,'opening existing data does not fetch again');
  h.w.BookingBenefits.setServiceContext(['foot60']);
  assert.doesNotMatch(list.textContent,/指定項目優惠|腳底40/);
  assert.match(list.textContent,/全類型優惠/);
  remaining=null;h.w.BookingBenefits.syncNow();await nextTurn();
  assert.doesNotMatch(h.el('bookingBenefitLimits').textContent,/當日還可選/,'unknown remaining is not a fabricated count');
  assert.match(h.el('bookingBenefitLimits').textContent,/每日最多 2 張/);
  h.w.BookingBenefits.setServiceContext(['other']);
  assert.equal(details.hidden,true);assert.equal(list.childElementCount,0);
 }finally{h.close();}
});

test('AC448-COUNT-01: count distinct available choices separately from daily allowance and read-only activities',async()=>{
 const offer={...items[1],title:'限定活動券'};
 const extra={...offer,selectionId:'EC-2'};
 const reserved={...offer,selectionId:'EC-3',reservedInSnapshot:true};
 const locked={...offer,selectionId:'EC-4',locked:true};
 const unavailable={...offer,selectionId:'EC-5',requiredServiceGroups:[['missing']]};
 const activity={...items[2],locked:false,requiredServiceRequirementLabel:'需預約「指壓」項目類型',conditionLabel:'活動資訊僅供預約參考 · 需預約「指壓」項目類型'};
 const higher={...items[2],id:'gold',locked:true,conditionLabel:'未允許的內容'};
 const h=fixture(async()=>({items:[offer,extra,locked,reserved,unavailable,activity,higher,items[0]],eventTicketMaxPerDay:5,eventTicketRemaining:4,pointTicketMaxPerRedemption:3,pointTicketRemaining:3}));
 try {
  h.start();await nextTurn();
  const list=h.el('bookingBenefitConditionsList'),choices=h.el('bookingBenefitsList');
  assert.match(list.textContent,/限定活動券.*本次可選 2 張/);
  assert.match(list.textContent,/集點券.*本次可選 1 張/);
  assert.match(h.el('bookingBenefitLimits').textContent,/當日還可選 4 張/);
  assert.match(list.textContent,/需預約「指壓」項目類型/);
  assert.doesNotMatch(list.textContent,/未允許的內容/);
  assert.equal(choices.querySelectorAll('input').length,3);
  choices.querySelector('[data-booking-benefit-id="EC-2"]').click();
  assert.match(list.textContent,/限定活動券.*已選 1 張，還可選 1 張/);
  assert.match(h.el('bookingBenefitLimits').textContent,/當日還可選 3 張/);
  assert.equal(h.w.BookingBenefits.selectionPayload()[0].id,'EC-2');
 } finally {h.close();}
});

test('AC448-COUNT-02: same titles stay separate, duplicates are not counted twice, and unknown or exhausted limits do not promise stock',async()=>{
  const ticket={...items[1],title:'同名優惠',conditionLabel:'預約使用'};
  const another={...ticket,id:'OTHER',selectionId:'EC-OTHER'};
  const copies=[ticket,{...ticket,selectionId:'EC-2'},ticket,another];
  let max=3,remaining=1;
  const h=fixture(async()=>({items:copies,eventTicketMaxPerDay:max,eventTicketRemaining:remaining}));
  try {
    h.start();await nextTurn();
    const list=h.el('bookingBenefitConditionsList'), rows=()=>[...list.querySelectorAll('p')].map(p=>p.textContent);
    assert.deepEqual(rows(),['本次可選 1 張 · 預約使用','本次可選 1 張 · 預約使用']);
    remaining=null;
    h.w.BookingBenefits.syncNow();await nextTurn();
    assert.deepEqual(rows(),['預約使用','預約使用']);
    max=0;
    h.w.BookingBenefits.syncNow();await nextTurn();
    assert.deepEqual(rows(),['本次可選 2 張 · 預約使用','本次可選 1 張 · 預約使用']);
    remaining=1;
    h.w.BookingBenefits.syncNow();await nextTurn();
    assert.deepEqual(rows(),['本次可選 1 張 · 預約使用','本次可選 1 張 · 預約使用']);
    max=1;remaining=3;
    h.w.BookingBenefits.syncNow();await nextTurn();
    assert.deepEqual(rows(),['本次可選 1 張 · 預約使用','本次可選 1 張 · 預約使用']);
    remaining=0;
    h.w.BookingBenefits.syncNow();await nextTurn();
    assert.deepEqual(rows(),[]);
    assert.equal(h.el('bookingBenefitConditions').hidden,true);
  } finally {h.close();}
});

test('AC448-COUNT-03: unlimited daily quota still respects the combined booking limit and preserves the snapshot catalogue', async () => {
  const { database, member, today } = require('../helpers/booking-benefits-db.cjs');
  const { loadBookingBenefits } = await import('../../supabase/functions/_shared/booking-benefits.ts');
  const db = database({
    event_ticket_settings: [{ id: 1, max_tickets_per_day: 0 }],
    event_tickets: [{ id:'event', event_ticket_id:'EVENT', title:'活動券', status:'active', allowed_tier_keys:['silver'], quota:0 }],
    event_ticket_claims: Array.from({length:21}, (_, i) => ({
      claim_id:'E'+i, member_id:member.id, event_ticket_id:'event', status:'claimed', administrator_issued:true,
    })),
  });
  const catalog = await loadBookingBenefits(db, member, 'silver', today, '', today);
  let reads = 0, shared;
  const h = fixture(async () => { reads++; return catalog; });
  try {
    const ui = h.w.BookingBenefits;
    const conditions = () => h.el('bookingBenefitConditionsList').textContent;
    const find = id => h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="'+id+'"]');
    h.w.addEventListener('booking:benefits-loaded', event => { shared = event.detail.items; });
    ui.setBookingDate(today);
    h.start(); await nextTurn();
    assert.equal(catalog.eventTicketMaxPerDay, 0);
    assert.match(conditions(), /活動券本次可選 20 張/);
    find('PT-001').click();
    assert.match(conditions(), /活動券本次可選 19 張/);
    const last = find('E20');
    for (let i = 0; i < 19; i++) find('E'+i).click();
    assert.match(conditions(), /活動券已選 19 張，還可選 0 張/);
    assert.equal(find('E20'), null);
    assert.match(h.el('bookingBenefitsStatus').textContent, /20 張/);
    last.click(); // A late change from a control detached during the previous render.
    assert.equal(ui.selectionPayload().length, 20);
    assert.equal(shared.filter(o => o.kind === 'event' && o.selectable).length, 21);
    assert.equal(ui.getItems().filter(o => o.kind === 'event' && o.selectable).length, 21);
    find('PT-001').click();
    assert.match(conditions(), /活動券已選 19 張，還可選 1 張/);
    find('E20').click();
    assert.equal(find('PT-001'), null);
    assert.equal(ui.selectionPayload().length, 20);
    assert.equal(reads, 1);
  } finally { h.close(); }
});

test('AC448-COUNT-04: editing a full booking keeps all current choices removable and the daily hint independent', async () => {
  const events = Array.from({length:21}, (_, i) => ({
    ...items[1], selectionId:'E'+i, title:'同活動', conditionLabel:'每日最多使用 30 張',
    reservedForBooking:i<20, reservedForCurrentBooking:i<20,
  }));
  const h = fixture(async () => ({
    items:[...events,items[0]], eventTicketMaxPerDay:30, eventTicketRemaining:30,
    pointTicketMaxPerRedemption:3, pointTicketRemaining:3,
  }));
  try {
    const ui = h.w.BookingBenefits;
    const find = id => h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="'+id+'"]');
    ui.setBookingContext('edit');
    ui.setSelection(events.slice(0,20).map(item => ({kind:'event',id:item.selectionId})));
    h.start(); await nextTurn();
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('input:checked').length, 20);
    assert.match(h.el('bookingBenefitLimits').textContent, /當日還可選 10 張活動票卷/);
    assert.match(h.el('bookingBenefitConditionsList').textContent, /同活動已選 20 張，還可選 0 張/);
    assert.equal(find('PT-001'), null);
    find('E0').click();
    find('PT-001').click();
    ui.syncNow(); await nextTurn();
    assert.equal(ui.selectionPayload().length, 20);
    assert.equal(find('PT-001').checked, true);
    assert.equal(find('E0'), null);
    find('E1').click();
    assert.match(h.el('bookingBenefitConditionsList').textContent, /同活動已選 18 張，還可選 1 張/);
    assert.equal(find('E0').checked, false);
  } finally { h.close(); }
});

test('AC448-COUNT-07: a failed refresh keeps the service condition but cannot authorize another ticket or a stale submission', async () => {
  const { database, member, today } = require('../helpers/booking-benefits-db.cjs');
  const { loadBookingBenefits } = await import('../../supabase/functions/_shared/booking-benefits.ts');
  let usage=0, fail=false, reads=0;
  const h=fixture(async (_config,_token,bookingId,date)=>{
    reads++;
    const db=database({
      point_tickets:[], calendar_items:[], eventDailyUsage:usage,
      event_ticket_claims:['A','B'].map(claim_id=>({claim_id,member_id:member.id,event_ticket_id:'event',status:'claimed',administrator_issued:true})),
      event_tickets:[{id:'event',event_ticket_id:'EV',title:'雙券',status:'active',allowed_tier_keys:['silver'],required_service_ids:['s1']}],
      booking_services:[{id:'s1',title:'指壓 60 分',service_type:'指壓'},{id:'s2',title:'指壓 90 分',service_type:'指壓'}],
    },fail?'booking_event_ticket_daily_usage':'');
    // Match the generic database error code exposed by functions/api.
    try { return await loadBookingBenefits(db,member,'silver',today,bookingId,date); }
    catch(error) { throw Object.assign(error,{code:'DATABASE_ERROR'}); }
  });
  try {
    const ui=h.w.BookingBenefits, details=h.el('bookingBenefitConditions');
    const ticket=id=>h.el('bookingBenefitsList').querySelector('[data-booking-benefit-id="'+id+'"]');
    const retry=h.el('bookingBenefitsRetry'),status=h.el('bookingBenefitsStatus');
    const selected=()=>Array.from(ui.selectionPayload(),s=>s.id);
    ui.setBookingDate(today);ui.setServiceContext(['s1']);h.start();await nextTurn();
    ticket('A').click();details.querySelector('summary').click();
    assert.match(details.textContent,/已選 1 張，還可選 1 張.*指壓 60 分/);
    const previous=ticket('B');
    fail=true;usage=1;ui.syncNow();await nextTurn();
    assert.match(details.textContent,/指壓 60 分/);
    assert.equal(details.hidden,false);assert.equal(details.open,true);
    assert.doesNotMatch(details.textContent,/本次可選|還可選/);
    assert.equal(h.el('bookingBenefitLimits').hidden,true);
    assert.match(status.textContent,/重新載入/);
    assert.equal(retry.classList.contains('hidden'),false);
    assert.equal(ui.isBookingDateReady(),false);
    assert.equal(ticket('A').checked,true);
    assert.equal(ticket('B').disabled,true);
    previous.checked=true;previous.dispatchEvent(new h.w.Event('change',{bubbles:true}));
    assert.deepEqual(selected(),['A']);
    ticket('A').click();
    assert.deepEqual(selected(),[]);
    assert.equal(ticket('A').disabled,true);
    assert.match(status.textContent,/重新載入/);
    retry.click();retry.click();await nextTurn();
    assert.equal(reads,3);assert.equal(ui.isBookingDateReady(),false);
    fail=false;retry.click();await nextTurn();
    assert.equal(reads,4);assert.equal(ui.isBookingDateReady(),true);
    assert.equal(retry.classList.contains('hidden'),true);
    assert.match(details.textContent,/本次可選 1 張/);
    ticket('B').click();assert.deepEqual(selected(),['B']);
    assert.equal(ticket('A'),null);
  }finally{h.close();}
});

test('AC448-COUNT-07: old conditions do not survive changed services, dates, revoked features or an empty recovery', async () => {
  const item={...items[1],title:'單項券',requiredServiceIds:['s1'],conditionLabel:'限定指壓'};
  let result={items:[item],eventTicketMaxPerDay:2,eventTicketRemaining:2}, fail=false;
  const h=fixture(async()=>{if(fail)throw Object.assign(Error('offline'),{code:'NETWORK_ERROR'});return result;});
  try{
    const ui=h.w.BookingBenefits,details=h.el('bookingBenefitConditions'),retry=h.el('bookingBenefitsRetry');
    const sync=async()=>{ui.syncNow();await nextTurn();};
    ui.setBookingDate('2026-12-30');ui.setServiceContext(['s1']);h.start();await nextTurn();
    h.el('bookingBenefitsList').querySelector('input').click();
    fail=true;await sync();
    ui.setServiceContext(['s2']);
    assert.equal(details.hidden,true);assert.equal(ui.selectionPayload().length,0);
    assert.equal(ui.isBookingDateReady(),false);
    assert.equal(retry.classList.contains('hidden'),false);
    ui.setServiceContext(['s1']);ui.setBookingDate('2026-12-31');await sync();
    assert.doesNotMatch(details.textContent,/限定指壓/);
    assert.equal(h.el('bookingBenefitsList').querySelector('input'),null);
    fail=false;await sync();assert.match(details.textContent,/限定指壓/);
    fail=true;await sync();
    h.w.BusinessContext={allowsBenefit:kind=>kind!=='event'};
    h.w.dispatchEvent(new h.w.Event('business:features-changed'));await nextTurn();
    assert.doesNotMatch(details.textContent,/限定指壓/);
    h.w.BusinessContext=undefined;fail=false;await sync();
    assert.match(details.textContent,/限定指壓/);
    fail=true;await sync();fail=false;result={items:[]};retry.click();await nextTurn();
    assert.equal(details.hidden,true);assert.doesNotMatch(details.textContent,/限定指壓/);
    assert.equal(h.el('bookingBenefits').dataset.state,'empty');
  }finally{h.close();}
});

test('AC448-COUNT-07: access loss or a changed request scope cannot recover the previous person’s offers', async () => {
  for(const revoked of [true,false]){
    let fail=false, current=true;
    const h=fixture(async()=>{if(fail)throw Object.assign(Error('offline'),{code:'NETWORK_ERROR'});return {items:[items[0]]};});
    try{
      h.w.BookingSystem.requestGuard=()=>()=>{if(!current)throw Object.assign(Error('scope'),{code:'REQUEST_SCOPE_CHANGED'});};
      const ui=h.w.BookingBenefits;
      ui.setBookingDate('2026-12-30');h.start();await nextTurn();
      h.el('bookingBenefitsList').querySelector('input').click();
      fail=true;ui.syncNow();
      if(revoked)h.w.dispatchEvent(new h.w.Event('member:access-ended'));
      else current=false;
      await nextTurn();
      assert.equal(h.el('bookingBenefitConditions').hidden,true);
      assert.equal(h.el('bookingBenefitsList').childElementCount,0);
      assert.equal(ui.selectionPayload().length,0);
      assert.equal(ui.getItems().length,0);
    }finally{h.close();}
  }
});

test('AC448-COUNT-07: a partial profile does not impersonate a member switch and an explicit denial clears the old data', async () => {
  for (const switchMember of [true,false]) {
    let code='';
    const h=fixture(async()=>{
      if (code) throw Object.assign(Error('read failed'),{code});
      return {items:[items[0]],pointTicketMaxPerRedemption:1,pointTicketRemaining:1};
    });
    try {
      const ui=h.w.BookingBenefits;
      const profile=lineUserId=>h.w.dispatchEvent(new h.w.CustomEvent('booking:member-loaded',{detail:{profile:{lineUserId}}}));
      profile('first');ui.setBookingDate('2026-12-30');h.start();await nextTurn();
      h.el('bookingBenefitsList').querySelector('input').click();
      code='NETWORK_ERROR';ui.syncNow();await nextTurn();
      profile();profile('first');
      assert.equal(ui.selectionPayload().length,1);
      assert.equal(ui.isBookingDateReady(),false);
      code='';h.el('bookingBenefitsRetry').click();await nextTurn();
      assert.equal(ui.isBookingDateReady(),true);
      assert.equal(ui.selectionPayload().length,1);
      code=switchMember?'NETWORK_ERROR':'BUSINESS_FORBIDDEN';
      ui.syncNow();
      if(switchMember)profile('second');
      await nextTurn();
      assert.equal(ui.getItems().length,0);
      assert.equal(ui.selectionPayload().length,0);
      assert.equal(h.el('bookingBenefitConditions').hidden,true);
    } finally {h.close();}
  }
});

test('AC448-COUNT-07: malformed and unclassified failures cannot retain private conditions', async () => {
  for (const code of ['API_INVALID_RESPONSE',undefined]) {
    let failed=false;
    const h=fixture(async()=>{
      if(failed)throw Object.assign(Error('unknown'),{code});
      return {items:[items[0]],pointTicketMaxPerRedemption:1,pointTicketRemaining:1};
    });
    try {
      const ui=h.w.BookingBenefits;
      ui.setBookingDate('2026-12-30');h.start();await nextTurn();
      h.el('bookingBenefitsList').querySelector('input').click();
      failed=true;ui.syncNow();await nextTurn();
      assert.equal(ui.getItems().length,0);
      assert.equal(ui.selectionPayload().length,0);
      assert.equal(h.el('bookingBenefitConditions').hidden,true);
      assert.equal(ui.isBookingDateReady(),false);
    }finally{h.close();}
  }
});

test('AC448-COUNT-07: a redraw during an outstanding read does not advertise a confirmed balance',async()=>{
  let finish;
  const batch={items:[items[1]],eventTicketMaxPerDay:2,eventTicketRemaining:2};
  const h=fixture(async()=>batch);
  try{
    const ui=h.w.BookingBenefits, details=h.el('bookingBenefitConditions');
    ui.setBookingDate('2026-12-30');h.start();await nextTurn();
    h.el('bookingBenefitsList').querySelector('input').click();
    h.w.BookingSystem.bookingBenefits=()=>new Promise(resolve=>{finish=resolve;});
    ui.syncNow();
    h.el('bookingBenefitsList').querySelector('input').click();
    assert.equal(ui.selectionPayload().length,0);
    assert.match(h.el('bookingBenefitsStatus').textContent,/正在/);
    assert.equal(h.el('bookingBenefitsList').getAttribute('aria-busy'),'true');
    assert.equal(ui.isBookingDateReady(),false);
    assert.equal(h.el('bookingBenefitLimits').hidden,true);
    assert.ok(details.hidden||!details.textContent.includes('可選'));
    finish(batch);await nextTurn();
    assert.equal(ui.isBookingDateReady(),true);
    assert.equal(h.el('bookingBenefitLimits').hidden,false);
    assert.match(details.textContent,/可選 1 張/);
    assert.equal(h.el('bookingBenefitsList').getAttribute('aria-busy'),'false');
  }finally{h.close();}
});
