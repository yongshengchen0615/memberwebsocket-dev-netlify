const fs = require('node:fs');
const assert = require('node:assert/strict');

const core = fs.readFileSync('MemberWebsocket-dev/admin/booking-panel-core.js', 'utf8');
const resources = fs.readFileSync('MemberWebsocket-dev/admin/booking-resources.js', 'utf8');
const css = fs.readFileSync('MemberWebsocket-dev/admin/booking-panel.css', 'utf8');
const loader = fs.readFileSync('MemberWebsocket-dev/admin/booking-panel.js', 'utf8');

for (const label of ['技師設定', '預約項目', '預約共用設定', '訊息設定', '爽約與預約限制', '用戶預約']) {
  assert.ok(core.includes('>' + label), 'missing booking subtab: ' + label);
}
assert.ok(!core.includes('>預約確認<'), 'legacy 預約確認 title should be removed');
assert.match(core, /bookingAdminTechniciansSubtab/);
assert.match(core, /bookingAdminSettingsSubtab/);
assert.match(core, /bookingAdminTechniciansPanel/);
assert.match(core, /getElementById\('technicianRosterRoot'\)[\s\S]+id=\"bookingAdminTechniciansPanel\"[\s\S]+id=\"bookingAdminServicesPanel\"/);
assert.match(css, /\.booking-admin-technician-subtabs\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
assert.match(core, /bookingAdminSettingsPanel/);
assert.ok(core.indexOf('項目類型') < core.indexOf('bookingAdminTypeList'));
assert.ok(core.indexOf('bookingAdminTypeList') < core.indexOf('bookingAdminServiceList'));
assert.match(core, /const allowed = \['settings', 'messages', 'risk', 'queue'\]/);
assert.match(resources, /getElementById\('bookingAdminTechnicianMount'\)/);
assert.doesNotMatch(resources, /booking-admin-hours-card/);
assert.match(css, /booking admin five-tab layout 20261023/);
assert.match(css, /\.booking-admin-subtabs\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/);
assert.match(core, /booking-admin-settings-layout/);
assert.match(core, /booking-admin-settings-hours/);
assert.match(core, /booking-admin-settings-rule/);
assert.match(core, /booking-admin-settings-notice/);
assert.doesNotMatch(core, /label style="grid-column:1\/-1"/);
assert.match(css, /booking shared settings layout 20260918/);
assert.match(css, /booking-admin-settings-actions/);
assert.match(core, /function actionButton\(label, className, handler\)/);
assert.match(core, /function appendNote\(card, text, admin\)/);
assert.match(core, /const PRIMARY_TAB_IDS = \['membersTab', 'cardsTab', 'eventsTab', 'calendarTab', 'clientPageTitleTab', 'technicianTab', 'lineSettingsTab', 'testModeTab'\]/);
assert.match(core, /const PRIMARY_PANEL_IDS = \['membersPanel', 'cardsPanel', 'eventsPanel', 'calendarPanel', 'clientPageTitleShortcut', 'technicianPanel', 'lineSettingsPanel', 'testModePanel'\]/);
assert.match(core, /const anchor = \[technicianTab, lineSettingsTab, testModeTab\]/);
assert.match(core, /nav\.insertBefore\(tab, anchor\)/);
assert.doesNotMatch(core, /#booking/);
assert.match(loader, /MemberAdminInitialPanel = 'booking'/);
assert.doesNotMatch(loader, /restoreBookingHashAndOpen|setInterval\(/);

console.log('booking admin nested technician workspace layout OK');
