const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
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

test('0/1/N benefit cards render safely in the post-review dialog and expose only eligible selectors', async () => {
  for (const count of [0, 1, 3]) {
    let calls = 0;
    const h = fixture(async () => { calls++; return { eventTicketMaxPerDay: 2, items: items.slice(0, count) }; });
    try {
      h.start(); await tick(10);
      assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, count);
      assert.equal(h.el('bookingBenefits').dataset.state, count ? 'ready' : 'empty');
      assert.equal(h.el('bookingBenefitsList').getAttribute('aria-busy'), 'false');
      assert.equal(h.el('bookingBenefits').closest('form'), null, 'no discounts are shown inside appointment inputs');
      assert.equal(h.el('bookingBenefits').closest('[role="dialog"]')?.id, 'bookingBenefitModal', 'discounts belong in the final dialog');
      const note = h.el('memberNote');
      assert.ok(h.el('bookingForm').contains(note), 'booking note remains editable before confirmation');
      assert.equal(h.el('bookingForm').contains(h.el('bookingBenefits')), false, 'discount selector stays outside the form');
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
        assert.equal(h.el('bookingBenefitsList').querySelector('.booking-benefit-group[data-benefit-kind="calendar"] .booking-benefit-name').textContent, '會員活動');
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
    assert.doesNotMatch(h.el('bookingBenefitsList').textContent, /GPS 定位/, 'booking selector shows only the names of redeemable tickets');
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
    assert.equal(refreshedSecond, null, 'insufficient remaining point balance hides the second ticket');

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
    assert.equal(refreshed, null, 'stale point ticket disappears when its balance becomes insufficient');
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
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
    assert.equal(checkbox, null, 'a ticket requiring another service must not appear');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);

    h.w.BookingBenefits.setServiceContext(['service-body-60']);
    checkbox = h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-BODY"]');
    assert.ok(checkbox, 'choosing the required service reveals the ticket');
    checkbox.click();
    assert.deepEqual(
      JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())),
      [{ kind: 'points', id: 'PT-BODY' }]
    );

    h.w.BookingBenefits.setServiceContext(['service-foot-60']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);
    assert.equal(h.el('bookingBenefitsList').querySelector('input[data-booking-benefit-id="PT-BODY"]'), null);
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

test('AC-003: unfunded rewards are omitted and cannot be selected', async () => {
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 0, items: [{
    kind: 'points', id: 'same-reward', selectionId: 'PT-001', selectable: false,
    title: '同一獎勵', cardId: 'CARD', cardTitle: '集點卡',
    pointCost: 5, pointBalance: 0, statusLabel: '點數不足',
    disabledReason: '可用點數不足：目前可用 0 點，此票券需要 5 點',
  }] }));
  try {
    h.start(); await tick(10);
    const controls = h.el('bookingBenefitsList').querySelectorAll('input[data-booking-benefit-kind="points"]');
    assert.equal(controls.length, 0);
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);
  } finally { h.close(); }
});

test('AC-SERVICE-GROUP-UI-002: member tickets visibly state A+B or A+C and live service changes update eligibility', async () => {
  const groups = [['A', 'B'], ['A', 'C']];
  const label = 'A 項目＋B 項目 或 A 項目＋C 項目，符合其中一組即可';
  const point = { ...items[0], requiredServiceIds: [], requiredServiceGroups: groups,
    requiredServiceMatchMode: 'any', requiredServiceRequirementLabel: label,
    conditionLabel: '預約項目限制：' + label };
  const event = { ...items[1], id: 'EVENT-GROUP', selectionId: 'EC-GROUP', claimRequired: false,
    requiredServiceIds: [], requiredServiceGroups: groups, requiredServiceMatchMode: 'any',
    requiredServiceRequirementLabel: label, conditionLabel: '預約項目限制：' + label };
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 2, eventTicketMaxPerDay: 2, items: [point, event] }));
  try {
    h.start(); await tick(10);
    const cards = h.el('bookingBenefitsList');
    assert.equal(cards.querySelectorAll('input[type="checkbox"]').length, 0, 'unmet combinations stay hidden');

    h.w.BookingBenefits.setServiceContext(['A']);
    assert.equal(cards.querySelectorAll('input:not(:disabled)').length, 0, 'A alone cannot unlock');
    h.w.BookingBenefits.setServiceContext(['B', 'C']);
    assert.equal(cards.querySelectorAll('input:not(:disabled)').length, 0, 'B+C cannot unlock');

    h.w.BookingBenefits.setServiceContext(['A', 'B']);
    assert.equal(cards.querySelectorAll('input[type="checkbox"]').length, 2);
    for (const checkbox of cards.querySelectorAll('input[type="checkbox"]')) assert.equal(checkbox.disabled, false);
    cards.querySelector('input[data-booking-benefit-id="PT-001"]').click();
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [{ kind: 'points', id: 'PT-001' }]);
    h.w.BookingBenefits.setServiceContext(['A', 'C']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [{ kind: 'points', id: 'PT-001' }],
      'switching to a second complete group retains a legitimately selected ticket');

    h.w.BookingBenefits.setServiceContext(['A']);
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), [],
      'when live booking selection loses a complete group, the ticket must be removed');
    assert.equal(cards.querySelectorAll('input[type="checkbox"]').length, 0, 'removing a required service hides both tickets');
  } finally { h.close(); }
});


test('AC-AMOUNT-DISPLAY: amount-restricted tickets appear only after matching the booking amount', async () => {
  const tickets = [
    { kind: 'event', id: 'total', selectionId: 'TOTAL-1', selectable: true, title: '整筆滿額券', statusLabel: '可使用',
      minBookingAmountMode: 'total', minBookingAmount: 300, minBookingAmountLabel: '一般預約總金額滿 NT$300',
      conditionLabel: '每日使用張數不限 · 預約項目限制：不限 · 一般預約總金額滿 NT$300' },
    { kind: 'event', id: 'items', selectionId: 'ITEMS-1', selectable: true, title: '指定項目券', statusLabel: '可使用',
      minBookingAmountMode: 'selected_services', minBookingAmount: 500, minBookingServiceIds: ['B'],
      minBookingAmountLabel: '一般預約指定項目「美髮」合計滿 NT$500',
      conditionLabel: '預約項目限制：不限 · 一般預約指定項目「美髮」合計滿 NT$500' },
    { kind: 'event', id: 'legacy', selectionId: 'LEGACY-1', selectable: true, title: '舊票券', statusLabel: '可使用',
      minBookingAmountMode: 'none', minBookingAmountLabel: '不限金額', conditionLabel: '預約項目限制：不限 · 不限金額' },
    { kind: 'points', id: 'points', selectionId: 'POINTS-1', selectable: true, title: '集點券', cardId: 'CARD', pointCost: 5, pointBalance: 10, conditionLabel: '本卡可用 10 點' },
  ];
  const h = fixture(async () => ({ items: tickets, eventTicketMaxPerDay: 0 }));
  try {
    h.start(); await tick(15);
    const list = h.el('bookingBenefitsList');
    const card = (id) => list.querySelector(`input[data-booking-benefit-id="${id}"]`)?.closest('.booking-benefit');
    assert.equal(list.querySelectorAll('.booking-benefit').length, 2);
    assert.ok(!card('TOTAL-1') && !card('ITEMS-1') && card('LEGACY-1') && card('POINTS-1'),
      'insufficient booking amounts hide both configured coupons');
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'B', amount: 500 }]);
    assert.equal(list.querySelectorAll('.booking-benefit').length, 4, 'satisfying the amount condition reveals both coupons');
    assert.ok(card('TOTAL-1') && card('ITEMS-1'));
    assert.equal(card('TOTAL-1').textContent, '整筆滿額券');
    assert.equal(card('ITEMS-1').textContent, '指定項目券');
    assert.equal(card('TOTAL-1').querySelector('.booking-benefit-amount-condition'), null, 'no long description inside compact selector');
  } finally { h.close(); }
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


test('AC-001: compact booking benefits omit unavailable offers and locked activities, preserving selectors', async () => {
  const unavailable = [
    { ...items[0], selectionId: 'NO-POINTS', pointBalance: 4, selectable: false, title: '點數不足票券' },
    { ...items[1], selectionId: 'NO-ISSUE', selectable: false, title: '不可使用票卷' },
    { ...items[1], selectionId: '', selectable: false, title: '未發放票卷' },
    { ...items[2], id: 'LOCKED', statusLabel: '需升級', locked: true, title: '未解鎖活動' },
    { ...items[2], id: 'ACTIVE', title: '適用活動' },
    items[0],
    items[1],
  ];
  const h = fixture(async () => ({ pointTicketMaxPerRedemption: 2, eventTicketMaxPerDay: 2, items: unavailable }));
  try {
    h.start(); await tick(15);
    const list = h.el('bookingBenefitsList');
    assert.equal(list.querySelectorAll('.booking-benefit').length, 3);
    assert.deepEqual([...list.querySelectorAll('.booking-benefit-name')].map(n => n.textContent),
      ['適用活動', '集點券', '<img src=x onerror=alert(1)>']);
    assert.equal(list.querySelectorAll('input[type="checkbox"]').length, 2);
    assert.equal(list.querySelectorAll('img, a, .booking-benefit-condition, .booking-benefit-meta, .booking-benefit-disabled-reason').length, 0);
    assert.doesNotMatch(list.textContent, /點數不足票券|不可使用票卷|未發放票卷|未解鎖活動/);
    assert.equal(h.el('bookingBenefits').dataset.state, 'ready');
    assert.deepEqual(JSON.parse(JSON.stringify(h.w.BookingBenefits.selectionPayload())), []);
  } finally { h.close(); }
});

test('AC-004: event ticket and calendar activity eligibility responds to amount and participant count', async () => {
  const constrained = [
    { ...items[1], selectionId: 'EVENT-MIN', minBookingAmountMode: 'total', minBookingAmount: 500, minBookingPartySize: 2 },
    { ...items[2], id: 'CAL-MIN', minBookingAmountMode: 'total', minBookingAmount: 500, minBookingPartySize: 2 },
  ];
  const h = fixture(async () => ({ items: constrained }));
  try {
    h.start(); await tick(10);
    assert.equal(h.el('bookingBenefits').dataset.state, 'empty');
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'BODY', amount: 600 }], 1);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0);
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'BODY', amount: 600 }], 2);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 2);
    h.w.BookingBenefits.setServiceContext([{ serviceId: 'BODY', amount: 400 }], 2);
    assert.equal(h.el('bookingBenefitsList').querySelectorAll('.booking-benefit').length, 0);
  } finally { h.close(); }
});
