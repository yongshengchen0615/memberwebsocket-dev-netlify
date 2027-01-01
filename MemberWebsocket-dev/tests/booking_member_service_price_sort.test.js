const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(root, 'booking/app.js'), 'utf8');
const groupBooking = fs.readFileSync(path.join(root, 'booking/group-booking.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'booking/index.html'), 'utf8');
const sortScriptPath = path.join(root, 'booking/service-price-sort.js');

function sorter() {
  const context = { window: {} };
  vm.runInNewContext(fs.readFileSync(sortScriptPath, 'utf8'), context);
  return context.window.BookingServicePriceSort;
}

class FakeElement {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.dataset = {};
    this.attributes = {};
    this.classList = { toggle: () => {} };
  }
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...items) { this.children.push(...items); }
  appendChild(item) { this.children.push(item); return item; }
}

function renderGroups(source, services, priceOrder, withSorter = true, configuredTypeOrder = []) {
  const start = source.indexOf('  function appendServiceCategoryGroups(');
  const end = source.indexOf(source === app ? '\n  function addSelection(' : '\n  function createExtraServiceChoiceRow(', start);
  assert.ok(start >= 0 && end > start, 'must load the actual member grouping function');
  const context = {
    document: { createElement: (tag) => new FakeElement(tag) },
    window: {
      BookingServiceTypeColor: { slot: () => 0 },
      BookingServicePriceSort: withSorter ? sorter() : undefined,
    },
    serviceTypeOf: (service) => String(service?.description || '').replace(/^__TYPE__:/, '').trim(),
    serviceTypeKey: (value) => String(value || '').trim().toLowerCase(),
    state: source === app
      ? { data: { settings: { serviceTypes: configuredTypeOrder } } }
      : { serviceTypeOrder: configuredTypeOrder },
  };
  const render = vm.runInNewContext(
    '(() => { ' + source.slice(start, end) + '; return appendServiceCategoryGroups; })()',
    context
  );
  const container = new FakeElement('div');
  render(
    container,
    services,
    (service) => service,
    (service) => ({ serviceId: service.serviceId }),
    'service-picker',
    priceOrder,
  );
  return JSON.parse(JSON.stringify(container.children.map((section) => ({
    title: section.children[0].textContent,
    ids: section.children.find((child) => child.className === 'service-picker').children.map((row) => row.serviceId),
  }))));
}

const service = (serviceId, type, priceAmount, title = serviceId) => ({
  serviceId, title, description: '__TYPE__:' + type, priceAmount,
});

test('AC-001: single booking groups stay in their existing order and each group sorts low to high', () => {
  const entries = [
    service('m-high', '按摩', 900),
    service('b-high', '美容', 800),
    service('m-free', '按摩', 0),
    service('b-low', '美容', '200'),
  ];
  const snapshot = JSON.stringify(entries);
  assert.deepEqual(renderGroups(app, entries, true), [
    { title: '按摩（2）', ids: ['m-free', 'm-high'] },
    { title: '美容（2）', ids: ['b-low', 'b-high'] },
  ]);
  assert.equal(JSON.stringify(entries), snapshot, 'do not mutate the server catalog');
});

test('AC-002: group booking participant choices use the same numeric price ordering', () => {
  const entries = [
    service('a-high', '按摩', 2500),
    service('a-low', '按摩', '100'),
    service('a-mid', '按摩', 600),
  ];
  assert.deepEqual(renderGroups(groupBooking, entries, true), [
    { title: '按摩（3）', ids: ['a-low', 'a-mid', 'a-high'] },
  ]);
});

test('AC-003: zero, numeric strings, ties, missing and invalid prices sort deterministically', () => {
  const entries = [
    service('bad', '保養', 'not-a-number'),
    service('tie-z', '保養', 200, '同名'),
    service('high', '保養', '900'),
    service('missing', '保養', null),
    service('free', '保養', 0),
    service('tie-a', '保養', '200', '同名'),
    service('blank', '保養', ''),
  ];
  const ids = sorter().sortEntriesByPrice(entries, (entry) => entry).map((entry) => entry.serviceId);
  assert.deepEqual(Array.from(ids), ['free', 'tie-a', 'tie-z', 'high', 'bad', 'blank', 'missing']);
  assert.deepEqual(entries.map((entry) => entry.serviceId), [
    'bad', 'tie-z', 'high', 'missing', 'free', 'tie-a', 'blank',
  ]);
});

test('AC-004: selected items keep their selection order, independent of available-item sorting', () => {
  const entries = [service('expensive', '按摩', 700), service('cheap', '按摩', 100)];
  for (const source of [app, groupBooking]) {
    assert.deepEqual(renderGroups(source, entries, false), [
      { title: '按摩（2）', ids: ['expensive', 'cheap'] },
    ]);
  }
  const primaryPicker = app.slice(app.indexOf('  function renderServices()'), app.indexOf('  function createServiceChoiceRow('));
  const primarySelected = app.slice(app.indexOf('  function renderSelectedServices()'), app.indexOf('  function createSelectedServiceRow('));
  const extraPicker = groupBooking.slice(groupBooking.indexOf('  function createExtraServicePicker('), groupBooking.indexOf('  function appendServiceCategoryGroups('));
  assert.match(primaryPicker, /'service-picker',\s*true,\s*\)/, 'primary available services enable ascending price');
  assert.match(extraPicker, /'service-picker',\s*true,\s*\)/, 'extra participant services enable ascending price');
  assert.match(primarySelected, /'selected-service-list',\s*\)/, 'primary selected list does not reorder');
  assert.match(extraPicker, /'selected-service-list',\s*\)/, 'extra selected list does not reorder');
  assert.match(app, /addButton\.addEventListener\('click', \(event\) => addSelection\(service,\s*event\.detail === 0 && document\.activeElement === addButton\)\)/);
  assert.match(groupBooking, /if \(!confirmExtraServiceSelection\(service, selections\)\) return;/);
});

test('AC-005: shared sorter loads before both booking renderers with cache-busted URLs', () => {
  const sorterIndex = html.indexOf('service-price-sort.js?v=member-service-price-asc-20261125-1');
  const groupIndex = html.indexOf('group-booking.js?v=');
  const appIndex = html.indexOf('app.js?v=');
  assert.ok(sorterIndex >= 0 && sorterIndex < groupIndex && sorterIndex < appIndex);
  const requiredScrollIndex = html.indexOf('required-scroll.js?v=20261223-2');
  assert.match(html,/group-booking\.css\?v=[^"]+&amp;collapsed-required=20261209-1&amp;required-order=20261210-1&amp;companion-booking=20261224-1"/);
  assert.ok(requiredScrollIndex > sorterIndex && requiredScrollIndex < groupIndex);
  assert.match(html,/group-booking\.js\?v=[^"]+&required-scroll=20261209-1&/);
  assert.match(html, /group-booking\.js\?v=[^"]+&service-price-order=20261125-1&participant-controls=20261130-1&gender-eligibility=20261201-1&participant-gender-required=20261205-1&type-order=20261201-1&profile-salutation=20261201-1&onsite-female=20261201-1&progressive-booking=20261204-1&service-heading-scroll=20261204-1&item-gender=20261204-1&day-envelope=20261205-2&onsite-female-policy=20261207-1&amp;onsite-dual=20261209-1&amp;dated-staff=20261209-1&amp;onsite-guest-guidance=20261209-1&amp;primary-selector=20261209-1&amp;collapsed-required=20261209-1&amp;required-order=20261210-1&amp;technician-placeholder=20261210-1&amp;onsite-auto-switch=20261210-1&amp;store-service-name=20261211-1&amp;points-rules=20261216-1&amp;first-primary=20261217-2&amp;solo-primary=20261217-1&amp;onsite-before-service=20261220-1&amp;party-gender-gate=20261223-1&amp;member-technician-policy=20261223-1&amp;technician-filter-ui=20261223-2&amp;primary-onsite-guests=20261224-1&amp;member-primary-preference=20261224-1&amp;companion-booking=20261224-1&amp;primary-round6=20261226-1&amp;activity-exclusive-date=20261226-1&amp;activity-exclusive-party=20261226-4&amp;exclusive-hints=20261226-1&amp;item-rewards=20261226-1&amp;friend-preview=20261226-1&amp;activity-preview=20261226-1&amp;companion-preview=20261226-1&amp;native-booking-practice=20261226-4&amp;guided-native-practice=20261229-3&amp;companion-picker=20261229-2&amp;inline-offers=20261230-1"/);
  assert.match(html, /app\.js\?v=[^"]+&service-price-order=20261125-1&onsite-edit-cutoff=20261125-1&slot-review-refresh=20261128-2&slot-buffer=20261130-1&type-order=20261201-1&progressive-booking=20261204-1&service-heading-scroll=20261204-1&delegated-booking-disabled=20261205-1&day-envelope=20261205-2&skip-disabled-benefits=20261207-1&pending-limit-ui=20261207-3&onsite-female-policy=20261207-1&amp;required-order=20261210-1&tier-ticket-categories=20261210-1&amp;reminder-lead-hours=20261210-1&reminder-select=20261210-2&amp;store-service-name=20261211-1&amp;points-rules=20261216-1&amp;solo-primary=20261217-1&amp;direct-cancellation=20261222-1&amp;pending-record-cards=20261223-1&amp;calendar-month-limit=20261223-1&amp;no-show-start-policy=20261223-1&amp;no-show-copy=20261223-1&amp;reminder-valid-options=20261224-3&amp;history-quick-actions=20261224-1&amp;companion-booking=20261224-1&amp;no-show-round3=20261224-3&amp;tour-capability=20261224-1&amp;tour-policy=20261225-1&amp;group-benefits=20261226-1&amp;item-rewards=20261226-1&amp;native-booking-practice=20261226-5&amp;guided-native-practice=20261229-6&amp;native-entry=20261226-2&amp;oa-preparation=20261227-1&amp;booking-tone=20261227-1&amp;member-edit=20270101-1&amp;inline-offers=20261230-1&amp;member-options=20261230-1&amp;practice-spotlight=20261230-1"/);
});

test('booking review and inventory both carry the feature-gate cache marker', () => {
  for (const asset of ['app.js', 'booking-benefits.js']) {
    const src = html.match(new RegExp('src="\\./' + asset.replace('.', '\\.') + '\\?([^"]+)"'))?.[1];
    assert.equal(new URLSearchParams(src).get('skip-disabled-benefits'), '20261207-1', asset);
  }
});

test('AC-006: unavailable optional sorter must not break primary/group booking rendering', () => {
  const entries = [service('expensive', '按摩', 700), service('cheap', '按摩', 100)];
  for (const source of [app, groupBooking]) {
    assert.deepEqual(renderGroups(source, entries, true, false), [
      { title: '按摩（2）', ids: ['expensive', 'cheap'] },
    ], 'missing enhancement script preserves functional booking choices');
  }
});

test('AC-007: admin-configured type order renders consistently for single and group booking, preserving price order', () => {
  const entries = [
    service('massage-high', '按摩', 1000),
    service('beauty-high', '美容', 800),
    service('massage-low', '按摩', 200),
    service('beauty-low', '美容', 100),
    service('legacy', '未設定類型', 50),
  ];
  const original = JSON.stringify(entries);
  const expected = [
    { title: '美容（2）', ids: ['beauty-low', 'beauty-high'] },
    { title: '按摩（2）', ids: ['massage-low', 'massage-high'] },
    { title: '未設定類型（1）', ids: ['legacy'] },
  ];
  for (const source of [app, groupBooking]) {
    assert.deepEqual(renderGroups(source, entries, true, true, ['美容', '按摩']), expected);
  }
  assert.equal(JSON.stringify(entries), original, 'category order does not mutate shared services');
});
