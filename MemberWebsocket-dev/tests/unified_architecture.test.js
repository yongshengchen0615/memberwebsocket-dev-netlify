const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('member surfaces use one browser core without runtime monkey patches', () => {
  for (const entry of ['admin/index.html', 'member/index.html', 'points/index.html', 'event/index.html', 'calendar/index.html']) {
    const html = read(entry);
    assert.match(html, /\.\.\/member-system\.js\?v=[^"'\\s>]+/);
    assert.equal((html.match(/member-system\.js/g) || []).length, 1, entry);
    assert.doesNotMatch(html, /\.\/common\.js/);
    assert.doesNotMatch(html, /realtime-resync\.js/);
    assert.doesNotMatch(html, /tier-sync\.js/);
  }

  for (const legacy of [
    'admin/common.js',
    'member/common.js',
    'points/common.js',
    'event/common.js',
    'calendar/common.js',
    'realtime-resync.js',
    'calendar/tier-sync.js',
  ]) {
    assert.equal(fs.existsSync(path.join(root, legacy)), false, legacy);
  }
});

test('shared browser core owns API routing and realtime lifecycle', () => {
  const source = read('member-system.js');
  assert.match(source, /function requestEndpoint\(/);
  assert.match(source, /clientType === 'calendar'/);
  assert.match(source, /\/functions\/v1\/member-calendar-api/);
  assert.doesNotMatch(source, /memberCalendarFunctionUrl/);
  assert.match(source, /table: 'realtime_events'/);
  assert.match(source, /addEventListener\('visibilitychange'/);
  assert.match(source, /addEventListener\('online'/);
  assert.doesNotMatch(source, /loadBookingAdminPanelExtension/);
  assert.doesNotMatch(source, /booking-workbench/);
});

test('calendar backend returns final display contract', () => {
  assert.equal(fs.existsSync(path.join(root, 'config.json')), false,
    'unused outer config.json must remain deleted');
  const productionConfig = JSON.parse(read('config/production/config.json'));
  const testingConfig = JSON.parse(read('config/testing/config.json'));
  assert.notEqual(productionConfig.supabaseUrl, testingConfig.supabaseUrl);
  for (const config of [productionConfig, testingConfig]) {
    assert.match(config.supabaseUrl, /^https:\/\/[a-z0-9-]+\.supabase\.co$/i);
    assert.equal(config.memberCalendarFunctionUrl, undefined);
  }
  const config = productionConfig;
  assert.match(config.supabaseUrl, /^https:\/\/[a-z0-9-]+\.supabase\.co$/i);
  assert.equal(config.memberCalendarFunctionUrl, undefined);
  assert.match(read('member-system.js'), /\/functions\/v1\/member-calendar-api/);

  const source = read('supabase/functions/member-calendar-api/index.ts');
  assert.match(source, /verifyWithCoreApi/);
  assert.match(source, /decorateTierEligibility/);
  assert.match(source, /allowedTierLabels/);
  assert.match(source, /tierEligible/);
  assert.match(source, /applyCalendarDisplayRules/);
  assert.match(source, /import .*applyCalendarDisplayRules.*offer-usable-dates\.mjs/);
  assert.match(read('supabase/functions/_shared/offer-usable-dates.mjs'), /calendarDisplaySourceId/);
});


test('admin authentication has one LIFF owner and one shared session broker', () => {
  const adminDir = path.join(root, 'admin');
  const adminJsFiles = fs.readdirSync(adminDir).filter((name) => name.endsWith('.js'));
  const html = read('admin/index.html');
  const app = read('admin/app.js');
  const session = read('admin/admin-session.js');

  assert.match(html, /admin-session\.js\?v=admin-session-20260919-1/);
  assert.ok(html.indexOf('admin-session.js') < html.indexOf('pointcard-redemption-limit.js'));
  assert.ok(html.indexOf('admin-session.js') < html.indexOf('app.js'));
  assert.match(app, /MemberSystem\.signIn\(state\.config, 'admin'\)/);
  assert.match(app, /MemberAdminSession\.establish/);
  assert.match(session, /function wait\(/);
  assert.match(session, /function establish\(/);
  assert.doesNotMatch(session, /liff\.init|getIDToken|window\.liff/);

  // Two restricted, separate-origin-audience LINE verification entrypoints
  // intentionally own their own LIFF session. They MUST NOT appear in the
  // normal admin application or use the main MemberSystem.signIn authority.
  const limitedEntrypoints = ['merchant-admin-request.js','notification-recipient-link.js','merchant-notification-self.js'];
  for (const name of limitedEntrypoints) {
    assert.equal(html.includes('src="./'+name),false,
      name+' cannot inject a second LIFF owner into the privileged admin hub');
    const source=read('admin/'+name);
    assert.match(source,/liff\.init\(\{liffId\}\)/,name);
    assert.match(source,/getIDToken\(\)/,name);
    assert.match(source,/\/platform-api/,name);
    assert.match(source,/\/config\.json/,name+' must read public build config, not a private path');
    assert.doesNotMatch(source,/\/config\/config\.json/,name);
    assert.doesNotMatch(source,/MemberSystem\.signIn|MemberAdminSession\.establish|service_role/i,name);
  }
  for (const name of adminJsFiles) {
    const source = read(`admin/${name}`);
    if (!limitedEntrypoints.includes(name))
      assert.doesNotMatch(source, /window\.liff|getIDToken|liff\.init/, name);
    if (name !== 'app.js') assert.doesNotMatch(source, /MemberSystem\.signIn/, name);
  }
});
