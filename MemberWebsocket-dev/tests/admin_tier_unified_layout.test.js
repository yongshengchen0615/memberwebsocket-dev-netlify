const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'admin/index.html'), 'utf8');
const css = fs.readFileSync(path.join(root, 'admin/styles.css'), 'utf8');

const tiers = [
  ['general', 'General', '銅級會員'],
  ['silver', 'Silver', '銀級會員'],
  ['gold', 'Gold', '金級會員'],
  ['platinum', 'Platinum', '白金會員'],
];
const perks = ['pointTicketsPerUse', 'eventTicketsPerDay', 'maxOnlineBookingDays', 'minOnlineBookingDays', 'activityBonusPercent', 'activityBonusPoints', 'friendBookingBonusPercent', 'companionBookingBonusPercent', 'showMonthlyPrivileges'];

test('AC-001: each membership level contains its threshold, card style, and nine privilege controls in ONE card', () => {
  const cards = [...html.matchAll(/<fieldset class="tier-combined-card" data-tier-group="([^"]+)"[^>]*>([\s\S]*?)<\/fieldset>/g)];
  assert.equal(cards.length, 4, 'expected one complete settings card per tier');
  assert.deepEqual(cards.map(match => match[1]), tiers.map(tier => tier[0]));

  for (let i = 0; i < tiers.length; i += 1) {
    const [key, suffix, name] = tiers[i];
    const markup = cards[i][2];
    assert.match(markup, new RegExp('<legend>' + name + '</legend>'));
    assert.match(markup, new RegExp('id="tier' + suffix + 'Minutes"'));
    assert.match(markup, new RegExp('id="tier' + suffix + 'Style"'));
    assert.match(markup, /class="tier-combined-basics"/);
    assert.match(markup, /class="tier-combined-perks"/);
    assert.match(markup, /每日最多使用集點卡票券數/);
    assert.match(markup, /每日最多使用活動票券數/);
    assert.doesNotMatch(markup, /每筆預約可用票券張數|usableTicketsPerBooking|集點卡單次|pointTicketsPerDay/);
    for (const perk of perks) {
      assert.match(markup, new RegExp('data-tier-key="' + key + '" data-tier-perk="' + perk + '"'));
    }
    assert.equal((markup.match(/data-tier-perk=/g) || []).length, perks.length, 'no cross-tier privilege fields');
  }
});

test('AC-002: integrated tier editor still uses one submit form without duplicating controls', () => {
  assert.equal((html.match(/id="tierSettingsForm"/g) || []).length, 1);
  assert.equal((html.match(/id="saveTierSettingsButton"/g) || []).length, 1);
  for (const [, suffix] of tiers) {
    assert.equal((html.match(new RegExp('id="tier' + suffix + 'Minutes"', 'g')) || []).length, 1);
    assert.equal((html.match(new RegExp('id="tier' + suffix + 'Style"', 'g')) || []).length, 1);
  }
  assert.doesNotMatch(html, /class="tier-privileges-grid"/);
});

test('AC-003: layout adapts to narrow devices and remains readable in themed admin UI', () => {
  assert.match(css, /\.tier-settings-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.member-workspace-panel\s*>\s*\.tier-settings\s+\.tier-settings-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /@media\s*\(max-width:\s*1100px\)[\s\S]*?\.member-workspace-panel\s*>\s*\.tier-settings\s+\.tier-settings-grid\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /html\[data-theme\]\s+\.tier-combined-card/);
});
