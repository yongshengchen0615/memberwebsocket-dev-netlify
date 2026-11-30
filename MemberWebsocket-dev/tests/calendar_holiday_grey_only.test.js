const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../calendar/app.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '../calendar/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../calendar/index.html'), 'utf8');

function sourceBetween(begin, end) {
  const start = app.indexOf(begin);
  const finish = app.indexOf(end, start + begin.length);
  assert.ok(start >= 0 && finish > start, 'Calendar implementation contract changed: ' + begin);
  return app.slice(start, finish);
}

const visibleItemsSource = sourceBetween('  function visibleCalendarItemsOnDate(items, isoDate) {', '  // Only classify entries');
const calendarDaysSource = sourceBetween('  function calendarDays(range) {', '  function createCalendarItem(item) {');
const detailSource = sourceBetween('  async function openCalendarDateDetails(isoDate, trigger) {', '  function createCalendarDetailGroup(');

function element(tag) {
  const node = {
    tagName: tag.toUpperCase(),
    className: '',
    children: [],
    attributes: {},
    dataset: {},
    append(...children) { this.children.push(...children); },
    setAttribute(name, value) { this.attributes[name] = value; },
    classList: {
      add(name) { node.className += ' ' + name; },
      contains(name) { return node.className.split(/\s+/).includes(name); }
    }
  };
  return node;
}

function calendarFixture(items) {
  const modal = element('div');
  modal.classList.remove = () => { throw Error('Holiday must not open its detail dialog'); };
  const context = {
    state: { items, visibleMonth: new Date('2026-11-01T00:00:00Z'), detailTrigger: null },
    document: { createElement: element },
    els: { calendarDetailModal: modal },
    parseIsoDate: (value) => new Date(value + 'T00:00:00Z'),
    toIsoDate: (date) => date.toISOString().slice(0, 10),
    taipeiToday: () => '2026-11-30',
    calendarDateLabel: (value) => value,
    itemOnDate: (item, date) => item.dates.includes(date),
    createCalendarItem: (item) => ({ itemType: item.itemType, title: item.title })
  };
  vm.createContext(context);
  vm.runInContext(visibleItemsSource + '\n' + calendarDaysSource + '\n' + detailSource, context);
  return {
    days: context.calendarDays({ start: '2026-11-29', end: '2026-12-01' }),
    openDetails: (date) => context.openCalendarDateDetails(date, null)
  };
}

test('AC-001: holiday becomes a non-interactive grey date with its number only', async () => {
  const fixture = calendarFixture([
    { itemType: 'holiday', status: 'active', title: '休假', dates: ['2026-11-30'] }
  ]);
  const day = fixture.days[1];
  assert.equal(day.tagName, 'ARTICLE');
  assert.ok(day.classList.contains('is-holiday'));
  assert.ok(day.classList.contains('today'));
  assert.equal(day.children.length, 1);
  assert.equal(day.children[0].textContent, '30');
  assert.equal(day.dataset.calendarDate, undefined);
  assert.equal(day.attributes['aria-haspopup'], undefined);
  assert.match(day.attributes['aria-label'], /休假日/);
  await fixture.openDetails('2026-11-30');
});

test('AC-002: holiday takes priority over overlapping ticket/activity without exposing their labels', async () => {
  const fixture = calendarFixture([
    { itemType: 'holiday', status: 'active', title: '店休', dates: ['2026-11-30'] },
    { itemType: 'event', title: '會員活動', dates: ['2026-11-30'] },
    { itemType: 'event', title: '可用票卷', dates: ['2026-11-30'] }
  ]);
  assert.equal(fixture.days[1].tagName, 'ARTICLE');
  assert.equal(fixture.days[1].children.length, 1);
});

test('AC-003: normal event dates retain their interactive cards and details entry', () => {
  const fixture = calendarFixture([
    { itemType: 'event', title: '會員活動', dates: ['2026-11-29'] }
  ]);
  const event = fixture.days[0];
  assert.equal(event.tagName, 'BUTTON');
  assert.ok(event.classList.contains('has-entries'));
  assert.ok(!event.classList.contains('is-holiday'));
  assert.equal(event.dataset.calendarDate, '2026-11-29');
  assert.equal(event.children.length, 2);
  assert.equal(event.children[1].title, '會員活動');
  assert.equal(fixture.days[2].tagName, 'ARTICLE');
  assert.ok(!fixture.days[2].classList.contains('is-holiday'));
});

test('AC-004: holiday grey palette overrides outside/today/dark variants and respects disabled text', () => {
  assert.match(css, /#calendarView \.calendar-day\.is-holiday\s*\{\s*background:\s*color-mix\([^;]+\);\s*cursor:\s*default;/);
  assert.match(css, /#calendarView \.calendar-day\.is-holiday \.day-number\s*\{[^}]*color:\s*var\(--theme-disabled-text\);[^}]*background:\s*transparent;/);
  assert.match(css, /#calendarView \.calendar-day\.is-holiday\.today\s*\{[^}]*box-shadow:/);
});

test('AC-005: visible holiday labels are absent and asset URLs are refreshed', () => {
  assert.match(html, /灰色日期不開放活動/);
  assert.match(html, /styles\.css\?[^"]*&holiday-grey=20261130-1/);
  assert.match(html, /app\.js\?[^"]*&holiday-grey=20261130-1/);
  assert.doesNotMatch(html, /票卷、會員活動與休假日，統一查看/);
  assert.doesNotMatch(app, /calendarSummary\.textContent[\s\S]{0,140}個休假日/);
});
