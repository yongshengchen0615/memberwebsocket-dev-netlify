const TIERS = ['general','silver','gold','platinum'];
const LABELS: Record<string,string> = {general:'銅級會員',silver:'銀級會員',gold:'金級會員',platinum:'白金會員'};
// Visibility is presentation only. Claim/redemption RPCs independently enforce eligibility.
export function tierEligible(keys: unknown, tier: unknown, tierEnabled = true): boolean {
  if (!tierEnabled) return true;
  const current = TIERS.indexOf(String(tier));
  return current >= 0 && Array.isArray(keys)
    && keys.some((key) => { const rank = TIERS.indexOf(String(key)); return rank >= 0 && rank <= current; });
}
export function tierVisibility(keys: unknown, tier: unknown, policy: unknown, tierEnabled = true) {
  if (!tierEnabled) return {visible:true,tierEligible:true,locked:false,requiredTierLabels:[],lockReason:''};
  const allowed = Array.isArray(keys) ? keys.map(String).filter(key=>TIERS.includes(key)) : [];
  const current = TIERS.indexOf(String(tier));
  const eligible = tierEligible(allowed, tier);
  const higher = current>=0 && allowed.some(key=>TIERS.indexOf(key)>current);
  return {visible:eligible || (policy==='higher_preview' && higher),tierEligible:eligible,locked:!eligible,
    requiredTierLabels:allowed.map(key=>LABELS[key]),lockReason:eligible?'':`需符合${allowed.map(key=>LABELS[key]).join('、')||'指定會員階級'}，目前無法領取或使用。`};
}
// Only a published, higher-tier campaign can appear as an unissued preview.
// This is presentation metadata, never an entitlement or physical claim.
export function shouldPreviewUnissuedHigherTierTicket(row: any, memberTier: unknown, today: string, tierEnabled = true): boolean {
  if (!tierEnabled || !row || row.status !== 'active' || row.deleted_at
    || row.referral_source_event_ticket_id || row.fixed_ticket_template_id
    || String(row.event_ticket_id || '').startsWith('FIXED-')) return false;
  if (row.ends_on && String(row.ends_on) < today) return false;
  const visibility = tierVisibility(row.allowed_tier_keys, memberTier, 'higher_preview');
  return visibility.visible && visibility.locked;
}
export async function loadVisibilityPolicy(db: any): Promise<string> {
  const result=await db.from('event_ticket_settings').select('visibility_policy').eq('id',1).maybeSingle();
  if(result.error) throw result.error;
  return result.data?.visibility_policy==='higher_preview'?'higher_preview':'eligible_only';
}
