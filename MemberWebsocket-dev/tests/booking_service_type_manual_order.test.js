const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const source = (p) => fs.readFileSync(path.join(root, p), 'utf8');

function loadSorter() {
  const context = { window: {} };
  vm.runInNewContext(source('booking/service-price-sort.js'), context);
  return context.window.BookingServicePriceSort;
}

test('AC-001: canonical type order is applied without mutating catalog or prices', () => {
  const sorter = loadSorter();
  const groups = [
    { label: '按摩', entries: [{ priceAmount: 800 }, { priceAmount: 200 }] },
    { label: '保養', entries: [{ priceAmount: 300 }] },
    { label: '其他', entries: [{ priceAmount: 10 }] },
  ];
  const ordered = sorter.sortGroupsByType(groups, ['保養', '按摩']);
  assert.deepEqual(Array.from(ordered, (x) => x.label), ['保養', '按摩', '其他']);
  assert.deepEqual(Array.from(groups, (x) => x.label), ['按摩', '保養', '其他']);
  assert.equal(ordered[1].entries[0].priceAmount, 800);
});

test('AC-002: type matching is case-insensitive, unknown categories are stable', () => {
  const sorter = loadSorter();
  const groups = [{ label: '未知' }, { label: '  油壓  ' }, { label: '按摩' }, { label: '其他' }];
  assert.deepEqual(Array.from(sorter.sortGroupsByType(groups, ['按摩', '油壓']), x => x.label),
    ['按摩', '  油壓  ', '未知', '其他']);
  assert.deepEqual(Array.from(sorter.sortGroupsByType(groups, []), x => x.label),
    groups.map(x => x.label));
});

test('AC-003: member single and group booking consume persisted order with safe fallback', () => {
  const app = source('booking/app.js');
  const group = source('booking/group-booking.js');
  const api = source('supabase/functions/booking-api/index.ts');
  assert.match(api, /serviceTypes,\s*bookingResult,\s*noShowResult/);
  assert.match(api, /serviceTypeRewards,\s*serviceTypes,\s*usableTicketsPerBooking/);
  assert.match(app, /state\.data\?\.settings\?\.serviceTypes/);
  assert.match(group, /state\.serviceTypeOrder\s*=\s*Array\.isArray\(base\.settings\?\.serviceTypes\)/);
  for (const s of [app, group]) {
    assert.match(s, /sortTypes\(Array\.from\(groups\.values\(\)\), configuredTypeOrder\)/);
    assert.match(s, /sortEntriesByPrice/);
    assert.match(s, /typeof sortTypes === 'function'/);
  }
});

test('AC-004: admin arrows send complete versioned permutation to authorized API', () => {
  const core = source('admin/booking-panel-core.js');
  const api = source('supabase/functions/booking-admin-api/index.ts');
  assert.match(core, /moveUp\.disabled = index === 0/);
  assert.match(core, /moveDown\.disabled = index === rows\.length - 1/);
  assert.match(core, /typeOrders = ordered\.map/);
  assert.match(core, /expectedUpdatedAt: type\.updatedAt/);
  assert.match(core, /admin\.booking\.type\.reorder/);
  assert.match(core, /groupServicesByTypeAndPrice\(rows, state\.catalog\.serviceTypes/);
  assert.match(api, /async function typeReorder/);
  assert.match(api, /reorder_booking_service_types/);
  assert.match(api, /requireActiveAdminContract/);
  assert.match(api, /BOOKING_SERVICE_TYPES_REORDERED/);
});

test('AC-005: atomic SQL validates full order, versions, and service_role-only execution', () => {
  const sql = source('supabase/migrations/20261201130000_booking_service_type_reorder.sql');
  assert.match(sql, /lock table public\.booking_service_types in share row exclusive mode/);
  assert.match(sql, /count\(distinct id\)/);
  assert.match(sql, /updated_at is distinct from requested\.version/);
  assert.match(sql, /update public\.booking_service_types/);
  assert.match(sql, /grant execute on function public\.reorder_booking_service_types\(uuid\[\], timestamptz\[\]\)\s+to service_role/);
  assert.doesNotMatch(sql, /grant execute[\s\S]*?to authenticated/);
  assert.doesNotMatch(sql, /delete from public\.booking_service_types/i);
});

test('AC-006: admin and member assets carry updated cache keys', () => {
  const memberHtml = source('booking/index.html');
  const adminHtml = source('admin/index.html');
  const loader = source('admin/booking-panel.js');
  assert.match(memberHtml, /service-price-sort\.js\?v=[^"]+type-order=20261201-1/);
  assert.ok(memberHtml.indexOf('service-price-sort.js') < memberHtml.indexOf('group-booking.js'));
  assert.ok(memberHtml.indexOf('service-price-sort.js') < memberHtml.indexOf('./app.js?v='));
  assert.match(memberHtml, /group-booking\.js\?v=async-architecture[^"']+type-order=20261201-1/);
  assert.match(memberHtml, /\.\/app\.js\?v=booking-member-chat[^"']+type-order=20261201-1/);
  assert.match(adminHtml, /booking-panel\.js\?v=[^"]+type-order-20261201-1/);
  assert.match(adminHtml, /booking-panel\.css\?v=[^"]+type-order-20261201-1/);
  assert.match(loader, /booking-panel-core\.js'?, '.*type-order-20261201-1/);
});
