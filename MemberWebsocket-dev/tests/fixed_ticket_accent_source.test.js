const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../admin/index.html'), 'utf8');
const source = fs.readFileSync(path.join(__dirname, '../admin/fixed-ticket-admin.js'), 'utf8');
const api = fs.readFileSync(path.join(__dirname, '../supabase/functions/api/index.ts'), 'utf8');

test('AC-009: fixed and ordinary ticket editors have no colour configuration controls', () => {
  for (const input of ['eventTicketAccentMode', 'eventTicketAccentValue', 'calendarItemAccentMode', 'calendarItemAccentValue']) {
    assert.doesNotMatch(html, new RegExp('id="' + input + '"'));
  }
  assert.match(html, /id="eventTicketAccent" type="hidden"/);
  assert.match(html, /id="calendarItemAccent" type="hidden"/);
  assert.doesNotMatch(html, /自行調整顏色|識別色來源/);
  assert.match(api, /accent:\s*AUTO_ACCENT,\s*allowed_tier_keys:/, 'ordinary ticket writes the automatic marker');
  assert.match(api, /if \(item\.itemType === 'event'\) item\.accent = AUTO_ACCENT;/, 'legacy calendar clients cannot restore custom activity colours');
});

test('AC-010: fixed recurring editor keeps its HEX-only save contract without exposing a picker', () => {
  const start = source.indexOf('  function updateFixedUI() {');
  const end = source.indexOf('\n  function updateFixedNotificationUI()', start);
  assert.ok(start >= 0 && end > start, 'fixed editor function still exists');
  const fragment = source.slice(start, end);
  assert.doesNotMatch(fragment, /eventTicketAccentMode/);
  assert.match(source, /accent:\s*String\(document\.getElementById\('eventTicketAccent'\)\.value/);
  const rows = new Map();
  const get = key => {
    if (!rows.has(key)) rows.set(key, {
      value: '', textContent: '', disabled: false,
      classList: { toggle() {}, add() {}, remove() {} },
    });
    return rows.get(key);
  };
  const document = { getElementById:get, querySelector: get };
  const window = { TicketLocationEditors: { event: { refresh() {} } } };
  const makeUpdate = new Function('document','window','busy','selectedFixedTicketId',
    'updateFixedScheduleUI','updateFixedExpiryUI','updateFixedNotificationUI',
    fragment + '\nreturn updateFixedUI;');
  const update = makeUpdate(document,window,false,'',()=>{},()=>{},()=>{});
  get('eventTicketType').value = 'fixed';
  get('eventTicketAccent').value = '#b8cadc';
  update();
  assert.equal(get('eventTicketAccent').value, '#b8cadc');
  get('eventTicketType').value = 'coupon';
  update();
  assert.equal(get('eventTicketAccent').value, '#b8cadc');
});
