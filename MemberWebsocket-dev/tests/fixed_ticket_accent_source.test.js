const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../admin/fixed-ticket-admin.js'), 'utf8');
const start = source.indexOf('  function updateFixedUI() {');
const end = source.indexOf('\n  function updateFixedNotificationUI()', start);
assert.ok(start >= 0 && end > start, 'fixed ticket editor mode update function exists');

function makeElement() {
  const classes = new Set();
  return {
    value: '', checked: false, disabled: false, textContent: '',
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); },
    },
  };
}

test('AC-009: fixed tickets do not offer an inherited colour mode that their API cannot save', () => {
  const controls = new Map();
  const get = (key) => {
    if (!controls.has(key)) controls.set(key, makeElement());
    return controls.get(key);
  };
  const mode = get('eventTicketAccentMode');
  const color = get('eventTicketAccent');
  const wrapper = makeElement();
  let updateEvents = 0;
  mode.closest = () => wrapper;
  mode.dispatchEvent = (event) => {
    assert.equal(event.type, 'change');
    updateEvents++;
    color.disabled = mode.value === 'lowest_tier';
  };
  const document = {
    getElementById: get,
    querySelector: (selector) => get(selector),
  };
  const window = { TicketLocationEditors: { event: { refresh() {} } } };
  const makeUpdate = new Function(
    'document', 'window', 'busy', 'selectedFixedTicketId', 'Event',
    'updateFixedScheduleUI', 'updateFixedExpiryUI', 'updateFixedNotificationUI',
    source.slice(start, end) + '\nreturn updateFixedUI;'
  );
  const update = makeUpdate(document, window, false, '', Event, () => {}, () => {}, () => {});
  get('eventTicketType').value = 'fixed';
  mode.value = 'lowest_tier';
  color.value = '#b8cadc';
  color.disabled = true;
  update();
  assert.equal(mode.value, 'custom', 'fixed ticket mode is explicitly reset to custom');
  assert.equal(mode.disabled, true, 'fixed-ticket mode selector is not usable');
  assert.equal(wrapper.classList.contains('hidden'), true, 'unsupported selector is hidden');
  assert.equal(color.disabled, false, 'fixed ticket HEX picker remains enabled');
  assert.equal(color.value, '#b8cadc', 'selected HEX is not unexpectedly replaced');
  assert.equal(updateEvents, 1, 'normal admin editor preview is synchronized');

  get('eventTicketType').value = 'coupon';
  update();
  assert.equal(mode.disabled, false, 'normal ticket editor can select inherited mode');
  assert.equal(wrapper.classList.contains('hidden'), false, 'normal ticket mode selector is visible');
  assert.equal(updateEvents, 1, 'leaving fixed ticket should not force a colour change');
});
