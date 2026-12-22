const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const source = readFileSync(require('node:path').join(__dirname, '../admin/booking-panel-core.js'), 'utf8');
const declaration = source.slice(source.indexOf('  const snapshotModeAllowed'), source.indexOf('  const canConfigureSnapshot'));
const allowed = (features, root) => vm.runInNewContext(declaration + '\nsnapshotModeAllowed();', {
  window: {
    ...(root ? { NativeAdminWorkbench: {} } : {}),
    BusinessWorkspace: { allows: feature => features[feature] === true },
  },
});
test('total-admin booking uses the same snapshot eligibility as ordinary admin', () => {
  for (const feature of ['points', 'events', 'calendar']) {
    const features = { booking: true, [feature]: true };
    assert.equal(allowed(features, false), true, feature);
    assert.equal(allowed(features, true), true, feature);
  }
  assert.equal(allowed({booking: false, events: true}, true), false);
  assert.equal(allowed({booking: true}, true), false);
});
