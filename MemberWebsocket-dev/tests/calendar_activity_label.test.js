const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const renamedSurfaces = [
  'member/app.js', 'calendar/index.html', 'business-context.js',
  'admin/workspace.html', 'admin/business-line-settings.js',
  'admin/e2e-flow-visualizer.js', 'platform/index.html', 'platform/app.js',
  'supabase/functions/_shared/platform-policy.mjs'
];

test('AC-001: member calendar entry, heading, accessibility and browser title say 活動日曆', () => {
  const calendar = read('calendar/index.html');
  assert.match(read('index.html'), /<strong>活動日曆<\/strong>/);
  assert.match(read('member/app.js'), /'calendar','calendar','活動日曆'/);
  assert.match(calendar, /<title>會員系統｜活動日曆<\/title>/);
  assert.match(calendar, /<h1>活動日曆<\/h1>/);
  assert.match(calendar, /id="calendarGrid"[^>]*aria-label="活動日曆"/);
  assert.match(calendar, /活動日曆僅顯示管理端開放查看的票卷、會員活動及休假日/);
  assert.match(read('business-context.js'), /calendar:'活動日曆'/);
});

test('AC-002: admin/platform LIFF settings and merchant feature labels say 活動日曆', () => {
  const admin = read('admin/workspace.html');
  const platform = read('platform/index.html');
  const settings = read('admin/business-line-settings.js');
  assert.match(admin, /活動日曆 — LINE 設定/);
  assert.match(admin, /活動日曆 LIFF ID<input name="calendarLiffId"/);
  assert.match(platform, /活動日曆 — LINE 設定/);
  assert.match(platform, /活動日曆 LIFF ID<input name="calendarLiffId"/);
  assert.match(settings, /calendar: \['calendar', '活動日曆', 'calendar', 'calendarLiffId'\]/);
  assert.match(read('platform/app.js'), /calendarLiffId:'活動日曆 LIFF ID'/);
  assert.match(read('admin/e2e-flow-visualizer.js'), /calendar: '活動日曆'/);
  assert.match(read('supabase/functions/_shared/platform-policy.mjs'), /calendar: '活動日曆'/);
});

test('AC-003: obsolete name is absent from active member, admin and platform calendar labels', () => {
  for (const file of renamedSurfaces) assert.doesNotMatch(read(file), /營運日曆/, file);
});

test('AC-004: feature identifiers, member activity workspace and ticket names are preserved', () => {
  assert.match(read('member/app.js'), /'calendar','calendar','活動日曆'/);
  assert.match(read('business-context.js'), /calendar:'calendar'/);
  assert.match(read('supabase/functions/_shared/platform-policy.mjs'), /calendar: '活動日曆'/);
  assert.match(read('admin/index.html'), /aria-controls="calendarPanel">會員活動<\/button>/);
  assert.match(read('calendar/index.html'), /票卷、會員活動與休假日，統一查看/);
  assert.match(read('calendar/app.js'), /活動日曆暫時無法載入/);
});
