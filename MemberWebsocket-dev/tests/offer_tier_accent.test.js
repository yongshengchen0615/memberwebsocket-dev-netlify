import test from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_ACCENT, offerAccentMode, offerTierStyleKey, resolveOfferAccent, STYLE_ACCENTS } from '../supabase/functions/_shared/offer-accent.mjs';

const configured = [
  { tier_key:'general', style_key:'forest' },
  { tier_key:'silver', style_key:'ocean' },
  { tier_key:'gold', style_key:'gold' },
  { tier_key:'platinum', style_key:'platinum' },
];
test('AC-001: custom HEX stays unchanged', () => {
  assert.equal(offerAccentMode('#e3e3e3'), 'custom');
  assert.equal(resolveOfferAccent('#E3E3E3', ['silver', 'gold'], configured), '#e3e3e3');
});
test('AC-002: auto accent uses the lowest permitted tier', () => {
  assert.equal(offerAccentMode(AUTO_ACCENT), 'lowest_tier');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['platinum','silver','gold'], configured), '#3dc4c5');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['gold','platinum'], configured), '#e6b84f');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['platinum'], configured), '#b8cadc');
});
test('AC-003: changing card style changes the inherited colour', () => {
  const revised = configured.map((row) => row.tier_key === 'silver' ? {...row, style_key:'rose'} : row);
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['silver','gold'], revised), '#e891ab');
});
test('AC-004: missing/invalid settings produce safe HEX', () => {
  assert.equal(resolveOfferAccent(AUTO_ACCENT, [], []), '#df6b4d');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['silver'], []), '#3dc4c5');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['silver'], [{tier_key:'silver',style_key:'unknown'}]), '#3dc4c5');
  assert.equal(resolveOfferAccent('javascript:alert(1)', [], []), '#df6b4d');
});
test('AC-005: all configured preset accent colors are valid', () => {
  assert.equal(Object.keys(STYLE_ACCENTS).length, 10);
  for (const color of Object.values(STYLE_ACCENTS)) assert.match(color, /^#[a-f0-9]{6}$/);
});

test('AC-011: all existing custom-colour tickets derive a live tier style regardless of stored HEX', () => {
  assert.equal(offerTierStyleKey(['gold', 'silver'], configured), 'ocean');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['silver', 'gold'], configured), '#3dc4c5');
  assert.equal(offerTierStyleKey(['platinum'], configured), 'platinum');
  const changed = configured.map(row => row.tier_key === 'silver' ? {...row,style_key:'cherry'} : row);
  assert.equal(offerTierStyleKey(['gold', 'silver'], changed), 'cherry');
  assert.equal(resolveOfferAccent(AUTO_ACCENT, ['gold', 'silver'], changed), '#ec6973');
  assert.equal(offerTierStyleKey(['gold'], [{tier_key:'gold',style_key:'unsupported'}]), 'gold');
});
