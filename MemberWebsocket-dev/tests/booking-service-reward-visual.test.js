const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', 'booking', name), 'utf8');

function setup(enabled = true) {
  const document = { createElement(tagName) {
    return { tagName, children: [], textContent: '', append(...children) { this.children.push(...children); } };
  }};
  const window = { BusinessContext: { allows: name => name === 'points' && enabled } };
  vm.runInNewContext(read('common.js'), { window, document, location: { href: 'https://example.test/booking/' } });
  return window.BookingSystem;
}
const reward = (pointCardTitle, minutesPerPoint) => ({ pointCardTitle, minutesPerPoint });

test('集點規則清楚區分卡名、兌換比例與適用條件', () => {
  const system = setup();
  const first = system.createServiceTypeReward(reward(' 腳底集點卡 ', '60'));
  assert.equal(first.className, 'service-type-reward');
  const [primary, details] = first.children;
  assert.equal(primary.className, 'service-reward-primary');
  assert.deepEqual(primary.children.map(el => el.textContent), ['集點方式', '60 分鐘 → 1 點']);
  assert.equal(details.className, 'service-reward-details');
  assert.deepEqual(details.children.map(el => el.textContent), ['腳底集點卡', '只計本人完成的活動專屬技師服務']);
  const second = system.createServiceTypeReward(reward('修腳卡', 35));
  assert.equal(second.children[1].children[0].textContent, '修腳卡');
  assert.equal(second.children[0].children[1].textContent, '35 分鐘 → 1 點');
  assert.equal(system.createServiceTypeReward(reward('<img src=x>', 30)).children[1].children[0].textContent, '<img src=x>');
});

test('無資格或無有效規則時不建立卡片', () => {
  const system = setup();
  for (const value of [null, reward('腳底', 0), reward('腳底', 2.5), reward('', 60)]) {
    assert.equal(system.createServiceTypeReward(value), null);
  }
  assert.equal(setup(false).createServiceTypeReward(reward('腳底', 60)), null);
});

test('單人與多人預約共用顯示元件', () => {
  for (const name of ['app.js', 'group-booking.js']) {
    assert.match(read(name), /createServiceTypeReward\?\.\(serviceTypeRewardOf\(group\.label\)\)/);
    assert.doesNotMatch(read(name), /僅主要技師項目計算：每/);
  }
});
