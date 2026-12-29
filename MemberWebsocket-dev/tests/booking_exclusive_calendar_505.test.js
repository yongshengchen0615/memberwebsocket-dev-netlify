const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');

const source = file => readFileSync(resolve(__dirname, '../admin', file), 'utf8');
const ten = '00000000-0000-4000-a000-000000000010';
const other = '00000000-0000-4000-a000-000000000037';
const leave = (technicianId, displayName, date = '2026-12-05') =>
  ({ technicianId, displayName, startDate: date, endDate: date });
const exclusive = {
  scope: 'activity-exclusive',
  technicianIds: [ten, other],
  technicianLeaves: [leave(other, '37'), leave(ten, '10')],
};
const flush = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
  const app = source('app.js');
  const pending = [];
  const state = { config: { business: 'shop-a' }, idToken: 'first' };
  const panel = { hidden: false, classList: {contains: () => false} };
  const window = {
    BusinessContext: { slug: 'shop-a', generation: 1 },
    BusinessWorkspace: { allowsTechnicianCalendar: () => true, allows: () => true },
    MemberAdminCalendarScopes: { validIsoDate: date => /^2026-12-(0[1-9]|[12]\d|3[01])$/.test(date) },
    MemberAdminBookingTechnicianLeave: { load: input => new Promise(resolve => pending.push({ input, resolve })) },
  };
  let renders = 0;
  const { rows, update } = runInNewContext(
    'let primaryLeaveCalendarRequest = null;\n' +
      app.slice(app.indexOf('  async function handleAdminRealtimeUpdate('), app.indexOf('  function startMemberPresencePolling(')) +
      app.slice(app.indexOf('  function primaryLeaveCalendarRows('), app.indexOf('  function renderBookingOverviewCalendar(')) +
      '\n({rows: primaryLeaveCalendarRows, update: handleAdminRealtimeUpdate})',
    { window, state, document: { getElementById: () => panel },
      isBackgroundE2ERunner: () => false, refreshData: async () => {}, refreshOpenMemberRecords: async () => {}, refreshMemberPresence: async () => {},
      calendarMonthDates: () => ['2026-12-01', '2026-12-31'], renderBookingOverviewCalendar: () => { renders++; rows('2026-12'); } });
  return { window, state, panel, pending, update, rows: (reload = false) => structuredClone(rows('2026-12', reload)), renders: () => renders };
}

test('AC505-CAL-UI-01 booking requests the ordered exclusive scope, never the unrestricted roster', async () => {
  const f = fixture();
  assert.deepEqual(f.rows(), []);
  f.rows(true);
  assert.equal(f.pending.length, 1);
  assert.deepEqual(structuredClone(f.pending[0].input), {
    business: 'shop-a', scope: 'activity-exclusive', startDate: '2026-12-01', endDate: '2026-12-31'
  });
  f.pending[0].resolve(exclusive);
  await flush();
  assert.deepEqual(f.rows().map(row => row.displayName), ['10', '37']);
  assert.equal(f.renders(), 1);
  assert.deepEqual(f.rows(true), []);
  f.pending[1].resolve({scope:'primary', technicianLeaves: [leave('p','舊單人'), leave('p','舊單人','2026-12-07')]});
  await flush();
  assert.equal(f.rows().length, 2);
});

test('AC505-CAL-UI-02 malformed, unrestricted and mixed rosters fail closed before any leave reaches the DOM', async () => {
  for (const response of [
    {technicianLeaves: [leave(ten,'10')]}, { ...exclusive, scope: 'primary' },
    { ...exclusive, technicianIds: undefined }, { ...exclusive, technicianIds: [ten] },
    { ...exclusive, technicianIds: [ten, other, other] }, { ...exclusive, technicianIds: [ten, other, 'invalid'] },
    { ...exclusive, technicianLeaves: [...exclusive.technicianLeaves, leave(ten, '10', '2026-12-32')] },
    { ...exclusive, technicianLeaves: [...exclusive.technicianLeaves, leave(ten, '10', '2026-11-28')] },
    { ...exclusive, technicianLeaves: [...exclusive.technicianLeaves, null] },
    { ...exclusive, business:'shop-b' }, { ...exclusive, technicianLeaves: [{...leave(ten,'10'), reason:'private'}] },
  ]) {
    const f = fixture();
    f.rows();
    f.pending[0].resolve(response);
    await flush();
    assert.deepEqual(f.rows(), []);
  }
});

test('AC505-CAL-UI-03 changing store, generation, session, visibility or technician entitlement invalidates late replies', async () => {
  for (const invalidate of [
    f => { f.window.BusinessContext.slug = 'shop-b'; },
    f => { f.window.BusinessContext.generation += 2; },
    f => { f.state.idToken = 'second'; },
    f => { f.panel.hidden = true; },
    f => { f.window.BusinessWorkspace.allowsTechnicianCalendar = () => false; },
  ]) {
    const f = fixture();
    f.rows();
    invalidate(f);
    f.pending[0].resolve(exclusive);
    await flush();
    assert.equal(f.renders(), 0);
    assert.deepEqual(f.rows(), []);
  }
  const f = fixture();
  f.rows();
  f.state.config.business = f.window.BusinessContext.slug = 'shop-b';
  f.window.BusinessContext.generation++;
  f.rows();
  f.pending[1].resolve({...exclusive, technicianIds:[other], technicianLeaves:[leave(other,'B')]});
  f.pending[0].resolve(exclusive);
  await flush();
  assert.deepEqual(f.rows().map(row => row.displayName), ['B']);
});

test('AC505-CAL-UI-05 same-store roster changes supersede an in-flight calendar, unrelated booking writes do not', async () => {
  for (const event of [null, 'booking.technician.availability.changed', 'booking.db.booking_settings.update', 'booking.db.booking_technicians.update']) {
    const f = fixture();
    f.rows();
    await f.update({ reasons: ['realtime'], eventTypes: ['booking.db.bookings.insert'] });
    assert.equal(f.pending.length, 1);
    await f.update(event ? { reasons: ['realtime'], eventTypes: [event, event] }
      : {clientType:'admin', reasons:['revision-changed'], eventTypes:[]});
    assert.equal(f.pending.length, 2);
    f.pending[1].resolve({...exclusive, technicianIds:[other], technicianLeaves:[leave(other,'37')]});
    await flush();
    f.pending[0].resolve(exclusive);
    await flush();
    assert.deepEqual(f.rows().map(row => row.displayName), ['37']);
  }
});

test('AC505-CAL-UI-04 the admin bridge pins the session and never silently broadens a named scope', async () => {
  const core = source('booking-panel-core.js');
  const session = { config: {business:'shop-a'}, idToken:'token-a' };
  const calls = [];
  const window = {
    BusinessContext: {slug:'shop-a', generation:1},
    MemberAdminSession: {get: () => session, wait: async () => session},
    BusinessWorkspace: {allows: () => true, allowsTechnicianCalendar: () => true},
    NativeAdminWorkbench: { request: async (_, body) => calls.push(body) },
  };
  runInNewContext(core.slice(core.indexOf('  async function requestFunction('),core.indexOf('  function isBackgroundE2ERunner(')),
    {window, context: () => window.MemberAdminSession.wait(), parkedBooking: () => false});
  const load = scope => window.MemberAdminBookingTechnicianLeave.load({
    scope, business: 'shop-a', startDate: '2026-12-01', endDate: '2026-12-31'
  });
  await load('activity-exclusive');
  await load('primary');
  await load();
  assert.deepEqual(calls.map(body => body.scope), ['activity-exclusive', 'primary', undefined]);
  await assert.rejects(load('invalid'), {code:'INVALID_TECHNICIAN_LEAVE_SCOPE'});
  const late = load('activity-exclusive');
  window.BusinessContext.generation += 2;
  await assert.rejects(late, {code: 'BUSINESS_FORBIDDEN'});
  const revoked = load('activity-exclusive');
  window.BusinessWorkspace.allowsTechnicianCalendar = () => false;
  await assert.rejects(revoked, {code: 'BUSINESS_FORBIDDEN'});
  assert.equal(calls.length, 3);
});
