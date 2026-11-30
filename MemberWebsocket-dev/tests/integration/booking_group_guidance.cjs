const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const root = path.join(__dirname, '../..');
const source = fs.readFileSync(path.join(root, 'booking/group-booking.js'), 'utf8');

async function setup(initialPartySize = 2, maxPartySize = 3) {
  const dom = new JSDOM(`<!doctype html><html><body>
    <div id="appointmentPanel"><div class="booking-selection-modal-body">
      <fieldset class="service-picker-fieldset"><legend>可選預約項目</legend><div id="servicePicker"></div></fieldset>
      <fieldset class="selected-service-fieldset"><legend>目前選擇</legend><div id="selectedServiceList"></div></fieldset>
      <div id="selectionSummary" class="hidden"></div>
      <div id="formMessage" class="hidden"></div>
      <input id="bookingDate" value="">
    </div></div>
  </body></html>`, {
    url: 'https://booking.example.test/', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  const w = dom.window;
  const scrolls = [];
  w.HTMLElement.prototype.scrollIntoView = function (options) {
    scrolls.push({ element: this, options });
  };
  w.matchMedia = () => ({ matches: false });
  w.BookingServiceTypeColor = { slot: () => 0 };
  w.crypto.randomUUID = () => '50000000-0000-4000-8000-000000000001';
  w.BookingSystem = {
    request: async (_config, _type, _token, action) => action === 'user.booking.group.bootstrap'
      ? {
          settings: { maxPartySize, primaryTechnicianId: 'tech-1' },
          technicians: [{ technicianId: 'tech-1', name: '主要技師', isActive: true }],
          bookingGroups: {},
        }
      : {
          settings: {}, bookings: [],
          services: [{
            serviceId: '20000000-0000-4000-8000-000000000001',
            title: '測試服務', durationMinutes: 40, priceAmount: 800, isActive: true,
          }],
        },
    clientError: (code, message) => Object.assign(new Error(message), { code }),
  };
  w.fetch = async () => new Response(JSON.stringify({
    ok: true,
    data: {
      settings: { maxPartySize, primaryTechnicianId: 'tech-1' },
      technicians: [{ technicianId: 'tech-1', name: '主要技師', isActive: true }],
      bookingGroups: {},
    },
  }), { status: 200 });

  w.eval(source);
  w.document.dispatchEvent(new w.Event('DOMContentLoaded', { bubbles: true }));
  await w.BookingSystem.request(
    { supabaseUrl: 'https://fixture.supabase.co', supabasePublishableKey: 'fixture-key' },
    'member', 'fixture-token', 'user.booking.bootstrap',
  );
  assert.equal(w.document.getElementById('bookingPartySize'), null, 'The dropdown must not return');
  for (let index = 1; index < initialPartySize; index += 1) {
    const add = w.document.querySelector('.participant-add-button');
    assert.ok(add, `Add button available before participant ${index + 1}`);
    add.click();
  }
  if (initialPartySize !== 1) {
    // Restore the fixture's original starting accordion state after inline additions.
    w.document.querySelector('.participant-card[data-participant-index="0"] summary')?.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    scrolls.length = 0;
  }
  return {
    dom, w, scrolls,
    card: (index) => w.document.querySelector(`.participant-card[data-participant-index="${index}"]`),
    warning: (index) => w.document.querySelector(`.participant-card[data-participant-index="${index}"] .participant-item-warning`),
  };
}

test('AC-001: other participants with no selected services show a small warning in their heading', async () => {
  const f = await setup();
  try {
    assert.equal(f.warning(0)?.hidden, true, 'No warning before any service is chosen');
    assert.equal(f.warning(1)?.hidden, true);
    f.w.dispatchEvent(new f.w.CustomEvent('booking:selection-changed', {
      detail: { items: [{ serviceId: '20000000-0000-4000-8000-000000000001', quantity: 1 }] },
    }));
    assert.equal(f.warning(0)?.hidden, true, 'Selected participant must not show warning');
    assert.equal(f.warning(1)?.hidden, false, 'Unselected second participant needs a warning');
    assert.equal(f.warning(1)?.textContent, '還未選擇預約項目');
    assert.ok(f.warning(1)?.closest('summary strong'), 'Warning must be beside the participant title');

    f.card(1).querySelector('.service-add-button').click();
    assert.equal(f.warning(1)?.hidden, true, 'Warning clears as soon as services are selected');
    f.card(1).querySelector('.selected-service-remove').click();
    assert.equal(f.warning(1)?.hidden, false, 'Warning returns when the last service is removed');

    f.w.dispatchEvent(new f.w.CustomEvent('booking:selection-changed', { detail: { items: [] } }));
    assert.equal(f.warning(0)?.hidden, true);
    assert.equal(f.warning(1)?.hidden, true, 'No warnings when no participant has started selecting');
  } finally {
    f.dom.window.close();
  }
});

test('AC-002: expanding another participant moves the beginning of its technician selection into view', async () => {
  const f = await setup();
  try {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(f.scrolls.length, 0, 'Render itself does not scroll unless user selects another participant');
    const card = f.card(1);
    assert.equal(card.open, false);
    const summary = card.querySelector('summary');
    summary.click();
    assert.equal(card.open, true);
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(f.scrolls.length > 0, 'Expanding a participant must scroll to that participant');
    const last = f.scrolls.at(-1);
    assert.equal(last.element, summary, 'Keep the participant heading visible immediately above technician selection');
    assert.equal(last.options.block, 'start');
    assert.equal(f.card(0).open, false, 'The old participant collapses in single-open accordion');
    const beforeClose = f.scrolls.length;
    summary.click();
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.equal(f.scrolls.length, beforeClose, 'Clicking the already open participant must not scroll');
  } finally {
    f.dom.window.close();
  }
});

test('AC-003: a replaced participant card must not cause delayed scrolling', async () => {
  const f = await setup();
  try {
    const staleCard = f.card(1);
    staleCard.querySelector('summary').click();
    f.w.document.querySelector('.participant-add-button').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(staleCard.isConnected, false);
    assert.equal(f.scrolls.length, 1, 'Only the newly added participant may scroll');
    assert.equal(f.scrolls[0].element, f.card(2).querySelector('summary'), 'A replaced card cannot scroll');
  } finally {
    f.dom.window.close();
  }
});

test('AC-004: adding a person opens the new card and scrolls to its technician selector', async () => {
  const f = await setup(1);
  try {
    assert.equal(f.scrolls.length, 0, 'One-person bootstrap must not scroll');
    f.w.document.querySelector('.participant-add-button').click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.card(1).open, true);
    assert.equal(f.card(0).open, false);
    assert.equal(f.scrolls.at(-1)?.element, f.card(1).querySelector('summary'));
    assert.equal(f.scrolls.at(-1)?.options?.block, 'start');
    assert.ok(f.card(1).querySelector('.participant-technician-field'));
  } finally {
    f.dom.window.close();
  }
});

test('AC-005: rapid accordion switching only scrolls the currently active participant', async () => {
  const f = await setup();
  try {
    const firstSummary = f.card(0).querySelector('summary');
    const secondSummary = f.card(1).querySelector('summary');
    secondSummary.click();
    firstSummary.click();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(f.card(0).open, true);
    assert.equal(f.card(1).open, false);
    assert.equal(f.scrolls.length, 1, 'Only the final active card may scroll');
    assert.equal(f.scrolls[0].element, firstSummary);
    assert.equal(f.scrolls[0].options.block, 'start');
  } finally {
    f.dom.window.close();
  }
});

test('AC-006: actions move beneath the last participant and respect the admin maximum', async () => {
  const f = await setup(1, 3);
  try {
    const root = f.w.document.getElementById('participantCardList');
    const actions = () => root.querySelector('.participant-count-actions');
    assert.equal(root.querySelectorAll('.participant-card').length, 1);
    assert.equal(root.querySelectorAll('.participant-add-button').length, 1);
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 0);
    assert.equal(actions().previousElementSibling, f.card(0));
    root.querySelector('.participant-add-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 2);
    assert.equal(actions().previousElementSibling, f.card(1));
    assert.equal(root.querySelectorAll('.participant-add-button').length, 1);
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 1);
    root.querySelector('.participant-add-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 3);
    assert.equal(actions().previousElementSibling, f.card(2));
    assert.equal(root.querySelector('.participant-add-button'), null, 'Never exceed configured maximum');
    assert.equal(root.querySelectorAll('.participant-remove-button').length, 1);
    root.querySelector('.participant-remove-button').click();
    assert.equal(root.querySelectorAll('.participant-card').length, 2);
    assert.ok(root.querySelector('.participant-add-button'), 'Add returns below the new final card');
  } finally {
    f.dom.window.close();
  }
});

test('AC-007: max one person shows no add/remove controls', async () => {
  const f = await setup(1, 1);
  try {
    assert.equal(f.w.document.querySelectorAll('.participant-card').length, 1);
    assert.equal(f.w.document.querySelector('.participant-add-button'), null);
    assert.equal(f.w.document.querySelector('.participant-remove-button'), null);
  } finally {
    f.dom.window.close();
  }
});
