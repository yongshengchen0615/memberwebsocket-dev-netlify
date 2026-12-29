const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bookingDirectory = path.resolve(__dirname, '../booking');
const source = fs.readFileSync(path.join(bookingDirectory, 'group-booking.js'), 'utf8');
const app = fs.readFileSync(path.join(bookingDirectory, 'app.js'), 'utf8');
const PRIMARY = 'primary-1';
const OTHER = 'technician-2';
const SERVICE = 'service-1';

function groupHintFixture() {
  const window = {
    BookingSystem: { request: async () => ({}) },
    addEventListener() {},
  };
  // Capture the production closure's state without replacing the logic under test.
  const instrumented = source.replace('const state = {', 'const state = window.__groupTestState = {');
  assert.notEqual(instrumented, source, 'booking group state fixture hook must be present');
  vm.runInNewContext(instrumented, { window }, { filename: 'booking/group-booking.js' });
  assert.equal(typeof window.BookingGroupUI?.missingItemsHint, 'function');

  const state = window.__groupTestState;
  Object.assign(state, {
    partySize: 1,
    primaryTechnicianId: PRIMARY,
    requirePrimaryTechnician: true,
    participantTechnicians: [''],
    participantGenders: ['male'],
    technicians: [
      { technicianId: PRIMARY, name: '主要技師', isActive: true },
      { technicianId: OTHER, name: '其他技師', isActive: true },
    ],
    primaryItems: [{ serviceId: SERVICE, quantity: 1 }],
    extras: [],
  });
  return { state, hint: () => window.BookingGroupUI.missingItemsHint() };
}

test('AC-001: required primary technician missing shows an actionable hint, not unavailable slots', () => {
  const { state, hint } = groupHintFixture();
  assert.equal(hint(), '請先選擇活動專屬技師，再查看可預約時間。');
  state.participantTechnicians = [OTHER];
  assert.equal(hint(), '請先選擇活動專屬技師，再查看可預約時間。');
});

test('AC-002: choosing the primary technician clears the missing-selection hint', () => {
  const { state, hint } = groupHintFixture();
  state.participantTechnicians = [PRIMARY];
  assert.equal(hint(), '');
  state.partySize = 2;
  state.extras = [[{ serviceId: SERVICE, selectionId: 'extra' }]];
  state.participantTechnicians = [OTHER, PRIMARY];
  state.participantGenders = ['male','female'];
  assert.equal(hint(), '請先選擇活動專屬技師，再查看可預約時間。', 'a companion alone does not satisfy the required member assignment');
  state.participantTechnicians = [PRIMARY, OTHER];
  assert.equal(hint(), '', 'the first participant satisfies the requirement');
});

test('AC-003: optional primary technician keeps onsite/other technician bookings available', () => {
  const { state, hint } = groupHintFixture();
  state.requirePrimaryTechnician = false;
  assert.equal(hint(), '');
  state.participantTechnicians = [OTHER];
  assert.equal(hint(), '');
  state.primaryTechnicianId = '';
  state.technicians = [];
  assert.equal(hint(), '');
});

test('AC-004: missing service items take priority over technician selection', () => {
  const { state, hint } = groupHintFixture();
  state.primaryItems = [];
  assert.equal(hint(), '請先選擇至少一個預約項目。');
  state.primaryItems = [{ serviceId: SERVICE, quantity: 1 }];
  state.partySize = 2;
  state.extras = [[]];
  assert.equal(hint(), '請先為所有預約者選擇預約項目，再查看可預約時間。');
});

test('AC-005: required primary technician unavailable in settings does not ask for an impossible selection', () => {
  const { state, hint } = groupHintFixture();
  state.primaryTechnicianId = '';
  assert.match(hint(), /管理端.*活動專屬技師/);
  state.primaryTechnicianId = PRIMARY;
  state.technicians = [];
  assert.match(hint(), /活動專屬技師.*聯繫店家/);
});

test('AC-006: existing slot loader short-circuits missing hints before API and keeps real empty-slot message', () => {
  assert.match(app, /const missingItemsHint = window\.BookingGroupUI\?\.missingItemsHint\?\.\(\) \|\| '';[\s\S]*?if \(missingItemsHint \|\| !items\.length\)/);
  assert.match(app, /els\.slotHint\.textContent = missingItemsHint \|\| '請先選擇至少一個預約項目。'/);
  assert.match(app, /: '這一天沒有可預約時段。'/);
});

test('AC-007: even without a gender-restricted service, every participant has to select gender before loading slots', () => {
  const { state, hint } = groupHintFixture();
  state.requirePrimaryTechnician = false;
  state.partySize = 2;
  state.extras = [[{ serviceId: SERVICE, selectionId: 'extra' }]];
  assert.equal(hint(), '第二位預約尚未選擇性別。');
  state.participantGenders[1] = 'female';
  assert.equal(hint(), '');
});
