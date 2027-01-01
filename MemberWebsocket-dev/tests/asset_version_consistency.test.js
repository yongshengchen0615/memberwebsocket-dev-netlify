const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const responsiveVersion = '20260914-line-form-1';
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), 'utf8');

const entryPages = [
  'index.html',
  'admin/index.html',
  'member/index.html',
  'points/index.html',
  'event/index.html',
  'calendar/index.html',
  'booking/index.html',
  'booking/admin/index.html',
];

test('all application entry pages reference the current shared responsive asset', () => {
  for (const relativePath of entryPages) {
    const html = read(relativePath);
    assert.ok(html.includes('responsive.css?v=' + responsiveVersion), relativePath);
  }
});

test('application entry pages do not render escaped newline text', () => {
  for (const relativePath of entryPages) {
    const html = read(relativePath);
    assert.equal(html.includes('\\n'), false, relativePath);
  }
});

test('AC457: member identity changes and retained phone handling use refreshed scripts', () => {
  const html = read('member/index.html');
  for (const file of ['../member-system.js','../business-context.js','./app.js']) {
    const script = html.split('src="' + file + '?')[1]?.split('"')[0];
    assert.ok(script?.includes('membership-restore=20261230-1'), file);
  }
  assert.match(html, /\.\/app\.js\?[^"]+member-identity=20261230-1/);
  assert.match(html, /\.\/app\.js\?[^"]+terms-regions=20261230-1/);
  assert.match(html, /\.\/profile-unified-edit\.js\?[^"]+member-regions=20261230-4/);
});

test('shared membership assets use one cache version across every client entry', () => {
  const memberSystemPages = ['admin/index.html', 'member/index.html', 'points/index.html', 'event/index.html', 'calendar/index.html'];
  for (const relativePath of memberSystemPages) {
    const html = read(relativePath);
    assert.ok(html.includes('member-system.js?v=layout-stability-20261001-1'), relativePath);
  }
  const userTourPages = ['member/index.html', 'points/index.html', 'event/index.html', 'calendar/index.html', 'booking/index.html'];
  for (const relativePath of userTourPages) {
    const html = read(relativePath);
    assert.match(html,/user-tour\.js[^"]+tier-exit-refresh=20261227-2/,relativePath+' delayed tour exit cache');
    assert.match(html,/monthly-tier-benefits\.js[^"]+tier-exit-refresh=20261227-2/,relativePath+' pending tier render cache');
    assert.match(html,/monthly-tier-benefits\.js[^"]+member-perks-title=20261230-1/,relativePath+' shared benefits heading cache');
    assert.match(html,/user-tour\.js[^"]+tier-disclosure=20261227-1/,relativePath+' nested tier practice cache');
    assert.match(html,/user-tour\.js[^"]+exclusive-practice=20261227-1/,relativePath+' exclusive tour cache');
    assert.match(html,/user-practice\.js[^"]+exclusive-practice=20261227-1/,relativePath+' exclusive practice cache');
    if (relativePath === 'booking/index.html') {
      assert.match(html,/app\.js[^"]+exclusive-practice=20261227-1/);
      assert.match(html,/app\.js[^"]+practice-quota=20261227-1/);
    }
    assert.ok(html.includes('user-tour.js?v=participant-state-isolation-20261004-1'), relativePath);
    assert.ok(html.includes('tier-offers-tour-20261129-1'), relativePath + ': updated tour cache version');
    assert.equal((html.match(/tour-topics=20261224-1/g)||[]).length,2,relativePath+' updated tutorial script and styles');
    assert.equal((html.match(/tour-interactive=20261224-3/g)||[]).length,2,relativePath+' prior tutorial cache lineage');
    assert.equal((html.match(/tour-practice=20261224-2/g)||[]).length,2,relativePath+' practice lifecycle and CSS cache');
    assert.match(html, /user-tour\.js[^"]+tour-lifecycle=20261224-1/, relativePath+' closed-document lifecycle cache');
    assert.match(html,/user-tour\.js[^"]+tour-policy=20261225-1/,relativePath+' policy cache');
    assert.match(html,/user-practice\.js[^"]+policy=20261225-1/,relativePath+' practice policy cache');
    assert.match(html,/user-tour\.js[^"]+tour-p2=20261225-1/,relativePath+' review cache');
    assert.match(html,/user-tour\.js[^"]+tour-points-refresh=20261225-1/,relativePath+' point capability refresh cache');
    assert.match(html,/user-tour\.js[^"]+tour-native-calendar=20261226-1/,relativePath+' native tutorial cache');
    assert.match(html,/user-tour\.js[^"]+native-entry=20261226-3/,relativePath+' actual native tutorial entry cache');
    assert.match(html,/user-tour\.css[^"]+native-steps=20261229-1/,relativePath);
    assert.match(html,/user-tour\.js[^"]+native-steps=20261229-1/,relativePath);
    assert.match(html,/user-tour\.js[^"]+offer-guide=20261230-1/,relativePath);
    for(const asset of ['user-tour.js','user-tour.css',...(['member/index.html','booking/index.html','calendar/index.html'].includes(relativePath)?['./app.js']:[])]){
      const url=html.split(asset+'?')[1]?.split('"')[0];
      assert.ok(url?.includes('practice-spotlight=20261230-1'),relativePath+' '+asset);
    }
    assert.ok(html.indexOf('user-tour.js?')<html.indexOf('member-surface-idle.js?'),relativePath+' active practice capture order');
    if (relativePath==='member/index.html') assert.match(html,/src="\.\/app\.js[^"]+join-error-cleanup=20261229-1/);
    if (relativePath==='member/index.html') assert.match(html,/profile-unified-edit\.js[^"]+native-steps=20261229-1/);
    if (relativePath==='points/index.html') assert.match(html,/point-transfer\.js[^"]+native-steps=20261229-1/);
    if (['calendar/index.html','member/index.html'].includes(relativePath))
      assert.match(html,/src="\.\/app\.js[^"]+native-steps=20261229-1/,relativePath);
    assert.match(html,/user-tour\.css[^"]+native-entry-layout=20261226-1/,relativePath+' native inline notice layout cache');
    assert.match(html,/data-user-tour="[^"]+" data-native-tutorial/,relativePath+' production page cannot use imitation fallback');
    assert.match(html,/user-practice\.js[^"]+p2=20261225-1/,relativePath+' practice review cache');
    assert.ok(html.indexOf('user-practice.js?v=20261224-2')>0 && html.indexOf('user-practice.js?v=20261224-2')<html.indexOf('user-tour.js?v='),relativePath+' practice loaded before lifecycle');
  }
});

test('admin entry references current booking assets', () => {
  const html = read('admin/index.html');
  assert.ok(html.includes('calendar-responsive.css?v=calendar-responsive-20260914-mobile-fit-2'));
  assert.ok(html.includes('calendar-date-fix.css?v=20261220-native-date-width-2'));
  assert.match(html, /\.\.\/member-system\.js\?v=[^"'\\s>]+/);
  assert.ok(html.includes('admin-session.js?v=admin-session-20260919-1'));
  assert.match(html, /\.\/app\.js\?v=[^"'\\s>]+/);
  assert.match(html, /booking-panel\.css\?v=[^"']+/);
  assert.match(html, /booking-panel\.js\?v=[^"']+/);
  assert.equal((html.match(/booking-panel\.js/g) || []).length, 1);
  assert.ok(html.includes('fixed-ticket-admin.js?v=qa-purge-sync-20261005-1'));
  assert.ok(html.includes('pointcard-redemption-limit.js?v=policy-admin-ui-20261014-1'));
  assert.ok(html.includes('../booking-copy-format.js?v=booking-overnight-20260928-1'));
  for (const asset of [
    './booking-panel-responsive.css?v=booking-settings-layout-20260918-1',
    './booking-summary.css?v=booking-theme-tokens-20260924-1',
    './booking-resources.css?v=booking-theme-tokens-20260924-1',
    '../booking-admin-group-details.css?v=booking-theme-tokens-20260924-1',
    './ui-polish.css?v=lumen-design-system-20260924-1',
    './ui-polish-responsive.css?v=ui-refresh-20260924-1',
  ]) {
    assert.ok(html.includes(asset), asset);
  }
});

test('member booking entry loads only the current single render pipeline', () => {
  const html = read('booking/index.html');
  const group = read('booking/group-booking.js');
  const app = read('booking/app.js');
  const loader = read('admin/booking-panel.js');

  assert.match(html, /styles\.css\?v=[^"']+/);
  assert.match(html, /\.\/common\.js\?v=[^"'\\s>]+/);
  assert.ok(html.includes('liff-fresh-login.js?v=member-presence-20260920-1'));
  assert.ok(html.includes('group-booking.css?v=booking-participant-colors-20260918-1-confirm-tickets-20261002-1'));
  assert.ok(html.includes('booking-history.css?v=booking-history-accordion-20260918-1'));
  assert.match(html, /booking-mobile\.css\?v=[^"]+&amp;weekday-header=20261230-1/);
  assert.match(html, /booking-benefits\.css\?v=[^"]+&amp;ticket-hit-area=20261230-1/);
  assert.ok(html.includes('member-booking-format.css?v=booking-service-type-colors-webview-20260918-2'));
  assert.ok(html.includes('service-type-color.js?v=booking-shared-type-color-map-20260918-4'));
  assert.ok(html.includes('group-booking.js?v=async-architecture-20260921-1-ticket-service-requirements-20261002-1'));
  assert.ok(html.includes('member-ui.js?v=test-mode-20260920-1'));
  assert.ok(html.includes('app.js?v=booking-member-chat-20261003-1'));
  assert.ok(html.includes('contact-details.js?v=test-mode-20260920-1'));
  assert.ok(html.includes('calendar-flow.js?v=phone-booking-day-modal-20261107-1'));

  assert.ok(!html.includes('member-booking-format.js'));
  assert.ok(!html.includes('booking-confirm-details.js'));
  assert.ok(!html.includes('booking-notice-dedupe.js'));

  assert.ok(group.includes('window.BookingGroupUI = Object.freeze'));
  assert.ok(app.includes('window.BookingMemberUI?.organizeBookingHistory?.()'));
  assert.ok(!loader.includes('loadStyle('));
  assert.ok(!loader.includes('loadSharedResponsive'));
  assert.ok(!loader.includes('booking-admin-group-details.js'));
});

test('legacy standalone booking admin redirects to the current admin booking workspace', () => {
  const html = read('booking/admin/index.html');
  assert.ok(html.includes('url=../../admin/#booking'));
  assert.ok(html.includes('href="../../admin/#booking"'));
  assert.equal(fs.existsSync(path.join(root, 'booking/admin/app.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'booking/admin/resources.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'booking/admin/subtabs.js')), false);
  assert.equal(fs.existsSync(path.join(root, 'booking-admin-group-details.js')), false);
});

test('admin booking technician settings remount after dynamic panel creation', () => {
  const resources = read('admin/booking-resources.js');
  assert.ok(resources.includes('initialized: false'));
  assert.ok(resources.includes('function startWhenReady()'));
  assert.ok(resources.includes('new MutationObserver'));
  assert.ok(resources.includes("observer.observe(document.documentElement, { childList: true, subtree: true })"));
  assert.ok(resources.includes('if (!mount()) return false'));
});

test('calendar date fix keeps native date inputs shrinkable in LINE WebView', () => {
  const css = read('admin/calendar-date-fix.css');
  assert.ok(css.includes('#calendarEditorModal input[type="date"]'));
  assert.ok(css.includes('min-inline-size: 0 !important'));
  assert.ok(css.includes('::-webkit-calendar-picker-indicator'));
});


test('production pages omit QA controllers and preserve runtime refresh hooks', () => {
  for (const relative of ['member/index.html','points/index.html','event/index.html','calendar/index.html','booking/index.html']) {
    const html = read(relative);
    assert.doesNotMatch(html, /user-test-control\.js|test-mode-client\.js/, relative);
    const fixture = read('tests/fixtures/' + relative.split('/')[0] + '-e2e.html');
    assert.match(fixture, /user-test-control\.js\?v=qa-e2e-\d{8}-\d+/, relative);
  }
  const appVersions = {
    'points/index.html': './app.js?v=point-transfer-realtime-20261001-2',
    'calendar/index.html': './app.js?v=human-e2e-hooks-20260921-1',
    'booking/index.html': './app.js?v=booking-member-chat-20261003-1',
  };
  for (const [relative, asset] of Object.entries(appVersions)) {
    const html = read(relative);
    assert.ok(html.includes(asset), relative);
  }
  assert.match(read('event/index.html'), /\.\/app\.js\?v=[^"<>]+/);
});

test('AC-HEADER-001 five member entry pages render the monthly current-tier heading target with shared cache versions', () => {
  const paths = ['member/index.html','points/index.html','event/index.html','calendar/index.html','booking/index.html'];
  const version = '20261129-current-tier-heading-1';
  for (const file of paths) {
    const html = read(file);
    assert.ok(html.includes('<strong>本月階級優惠</strong><span class="member-monthly-heading-tier" data-member-monthly-current-tier hidden>'), file);
    assert.ok(html.includes('<span class="member-monthly-heading-tier-name"></span>'), file);
    assert.ok(html.includes('monthly-tier-benefits.css?v=' + version), file + ' CSS');
    assert.ok(html.includes('monthly-tier-benefits.js?v=' + version), file + ' JS');
  }
  assert.ok(read('member/monthly-tier-benefits.js').includes('function updateHeadingTier('));
  assert.ok(read('member/monthly-tier-benefits.css').includes('.member-monthly-heading-tier-name'));
});

test('AC505 admin loads the correction preview and the historical points label together', () => {
  const html = read('admin/index.html');
  assert.match(html, /src="\.\/app\.js[^"]+exclusive-records=20261227-1/);
  assert.match(html, /booking-panel\.js[^"]+companion-correction=20261227-1/);
  assert.ok(read('admin/booking-panel.js').includes("searchParams.set('companion-correction', '20261227-1')"));
});
