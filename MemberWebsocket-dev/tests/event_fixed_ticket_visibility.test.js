const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

test('fixed server-issued tickets require a claim; only higher-tier public campaigns may be previewed', () => {
  const api = read('supabase/functions/api/index.ts');
  const event = read('event/app.js');
  const html = read('event/index.html');

  assert.match(api, /if \(!claimRow && !shouldPreviewUnissuedHigherTierTicket\(row,profile\.tierKey,today\)\) return \[\];/);
  assert.match(api, /const offers = \(eventRows \|\| \[\]\)\.flatMap/);
  assert.match(event, /return offers\.filter\(\(offer\) => !isFixedOffer\(offer\) \|\| Boolean\(offer\?\.claim\)\);/);
  assert.doesNotMatch(event, /isBirthdayFixedOffer|birthdayMonth\(profile\)/);
  assert.match(html, /<script src="\.\/app\.js\?v=[^"<>]+" defer><\/script>/);
  assert.match(api, /if \(claimRow && String\(claimRow\.status \|\| ""\) === "used"\) return \[\];/);
  const policy = read('supabase/functions/_shared/tier-visibility.ts');
  assert.match(policy, /row\.fixed_ticket_template_id/);
  assert.match(policy, /startsWith\('FIXED-'\)/);
  assert.match(api, /canClaim: false,/);
});
