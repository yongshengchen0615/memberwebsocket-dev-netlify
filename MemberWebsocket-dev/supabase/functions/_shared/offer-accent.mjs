// Identity-colour mode shared by event tickets and member calendar.
// The marker is persisted in the existing accent column; public DTOs always
// resolve it to a valid HEX colour before reaching a UI.
export const AUTO_ACCENT = 'tier:lowest';
export const TIER_ORDER = Object.freeze(['general', 'silver', 'gold', 'platinum']);
export const STYLE_ACCENTS = Object.freeze({
  forest: '#df6b4d', midnight: '#78a8f7', ocean: '#3dc4c5',
  sunset: '#ee896d', lavender: '#b999e8', rose: '#e891ab',
  gold: '#e6b84f', platinum: '#b8cadc', mint: '#6bd0a0',
  cherry: '#ec6973',
});
const DEFAULT_STYLES = Object.freeze({
  general: 'forest', silver: 'ocean', gold: 'gold', platinum: 'platinum',
});
export function offerAccentMode(accent) {
  return accent === AUTO_ACCENT ? 'lowest_tier' : 'custom';
}
export function offerTierStyleKey(allowedTierKeys = [], settings = []) {
  const allowed = Array.isArray(allowedTierKeys) ? allowedTierKeys : [];
  const tierKey = TIER_ORDER.find((tier) => allowed.includes(tier)) || 'general';
  const rows = Array.isArray(settings) ? settings : [];
  const configured = rows.find((row) => String(row?.tier_key ?? row?.tierKey ?? '') === tierKey);
  const style = String(configured?.style_key ?? configured?.styleKey ?? DEFAULT_STYLES[tierKey]);
  return Object.prototype.hasOwnProperty.call(STYLE_ACCENTS, style) ? style : DEFAULT_STYLES[tierKey];
}
export function resolveOfferAccent(accent, allowedTierKeys = [], settings = []) {
  const value = String(accent || '').trim().toLowerCase();
  if (value !== AUTO_ACCENT) return /^#[0-9a-f]{6}$/.test(value) ? value : '#df6b4d';
  return STYLE_ACCENTS[offerTierStyleKey(allowedTierKeys, settings)];
}
