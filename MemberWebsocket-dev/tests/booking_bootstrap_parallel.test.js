const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { stripTypeScriptTypes } = require('node:module');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '../supabase/functions/booking-api/index.ts'), 'utf8');
function readFunction(name, next) {
  return source.slice(source.indexOf('async function ' + name + '('), source.indexOf(next));
}

test('authenticated booking bootstrap overlaps its independent reads while preserving the full response', async () => {
  const {displayStoreServiceName}=await import('../supabase/functions/_shared/store-service-name.mjs');
  const STORE_SERVICE_ID='00000000-0000-4000-8000-000000000010';
  let releaseSettings, releaseRestriction;
  const settings = new Promise(resolve => { releaseSettings = resolve; });
  const restriction = new Promise(resolve => { releaseRestriction = resolve; });
  const calls = [];
  const db = { from(table) {
    assert.equal(table, 'bookings');
    const query = { select: () => query, eq: () => query, order: () => query, limit: () => query,
      then(resolve, reject) { return Promise.resolve({ data: [] }).then(resolve, reject); } };
    return query;
  } };
  const ctx = {
    db, STORE_SERVICE_ID, displayStoreServiceName, bookingSettings: () => (calls.push('settings'), settings),
    activeServices: async () => [{ id: 'service' },{id:STORE_SERVICE_ID,title:'到店暖身'}], bookingServiceTypeRewards: async () => [],
    bookingServiceTypes: async () => [], bookingTierPrivileges: async (_db, member) => {
      assert.equal(member.id, 'member-1');
      calls.push('tier');
      return { maxOnlineBookingDays: 7, usableTicketsPerBooking: 2 };
    },
    linkedBooking: async (_db, id, memberId) => {
      assert.equal(id, 'linked'); assert.equal(memberId, 'member-1');
      calls.push('linked');
      return { id, booking_date: '2026-12-03', start_time: '12:00', status: 'rejected', adminNote: 'private' };
    },
    requireJoinedMember: async () => ({ id: 'member-1', display_name: '會員' }),
    businessContext: () => ({}), bookingRisk: () => (calls.push('restriction'), restriction),
    asText: String, currentBusinessDate: () => '2026-12-03', taipeiDate: () => '2026-12-04', taipeiMinutes: () => 0,
    settingsClient: row => ({ maxAdvanceDays: row.max_advance_days }),
    serviceClient: row => row, hydrateBookings: async (_db, rows) => rows,
  };
  const ts = readFunction('memberBookingRows', 'async function userCreate(') + readFunction('route', "async function handleRequest(");
  runInNewContext(stripTypeScriptTypes(ts) + '\nresult = route(db, { displayName: "會員" }, "member", "user.booking.bootstrap", { bookingId: "linked" });', ctx);
  try {
    await new Promise(setImmediate);
    assert.deepEqual(calls, ['settings', 'tier', 'linked', 'restriction']);
    releaseSettings({ max_advance_days: 14 });
    releaseRestriction({ restricted: true });
    const result = await ctx.result;
    assert.equal(result.today, '2026-12-03');
    assert.equal(result.settings.maxAdvanceDays, 7);
    assert.equal(result.settings.storeServiceName,'到店暖身');
    assert.equal(Object.hasOwn(result.settings,'usableTicketsPerBooking'),false);
    assert.equal(result.bookingRestriction.restricted, true);
    assert.equal(result.bookings[0].adminNote, '');
    assert.equal(result.services[0].id, 'service');
    ctx.bookingSettings=async()=>({technician_hours_enabled:true,work_start_time:'18:00',work_end_time:'02:00'});
    const rosterResult=await runInNewContext('result = route(db, { displayName: "會員" }, "member", "user.booking.bootstrap", { bookingId: "linked" });', ctx);
    assert.equal(rosterResult.today, '2026-12-04');
  } finally {
    releaseSettings({ max_advance_days: 14 });
    releaseRestriction({ restricted: true });
    await ctx.result;
  }
});
