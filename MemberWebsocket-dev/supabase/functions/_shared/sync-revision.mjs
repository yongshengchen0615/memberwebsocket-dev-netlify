// Called only after the normal provider/session/rate-limit checks. The business
// adapter selects the private schema; callers cannot select a schema or owner.
export async function syncRevision(db, surface, actor, createError) {
  const admin = surface === 'admin';
  const access = await db.from(admin ? 'admins' : 'members')
    .select(admin ? 'role,status' : 'status').eq('line_user_id', actor).maybeSingle();
  if (access.error) throw createError(503, 'SYNC_UNAVAILABLE', '目前無法確認同步權限。');
  if (access.data?.status !== 'active' || (admin && access.data.role !== 'admin'))
    throw createError(403, admin ? 'ADMIN_REQUIRED' : 'MEMBER_DISABLED', '目前沒有同步資料的權限。');
  return readScopedSyncRevision(db, surface, createError);
}

// Only for handlers that already verified the session and resolved the tenant.
export async function readScopedSyncRevision(db, surface, createError) {
  const admin = surface === 'admin';
  const grants = db.businessFeatures;
  const scopes = surface === 'booking' ? ['booking','member','points','event','calendar','all'] : [surface,'all'];
  // Only merchants with both grants can show calendar activities in the event tab.
  if (surface === 'event' && grants?.events === true && grants.calendar === true) scopes.push('calendar');
  let latestQuery = db.from('realtime_events').select('id,created_at').in('scope', scopes);
  // Admin presence is reconciled independently; presence-only events must not
  // trigger expensive full-panel refreshes during the 3-second revision poll.
  if (admin) latestQuery = latestQuery.not('event_type', 'like', '%.presence.%');
  const latest = await latestQuery.order('id', {ascending:false}).limit(1).maybeSingle();
  if (latest.error) throw createError(503, 'SYNC_UNAVAILABLE', '同步服務暫時無法使用。');
  const revision = latest.data ? String(latest.data.id) + ':' + String(latest.data.created_at) : '0';
  // Grants live in the control plane and need not write a private business event.
  // This trusted request context is refreshed by the tenant resolver; no extra
  // query, user-supplied flags, or shared event subscription is needed here.
  const signature = grants ? ':g' + ['membership','points','events','calendar','integrations','booking','testing','usage']
    .map(feature => grants[feature] === true ? '1' : '0').join('') : '';
  const entitlements = db.businessEntitlements;
  const tierKeys = ['general','silver','gold','platinum'];
  const quotas = ['pointCardLimit','eventTicketLimit','monthlyActivityLimit','technicianLimit'];
  const quotaRevision = entitlements && typeof entitlements==='object'
    ? ':q' + tierKeys.map(tier=>entitlements.membershipTiers?.includes(tier)?'1':'0').join('')
      + (entitlements.pointLotteryEnabled===true?'1':'0')
      + ':' + quotas.map(key=>entitlements[key]===null?'-':Number(entitlements[key]).toString(36)).join('.')
    : '';
  const disabledTypes = Array.isArray(entitlements?.disabledEventTicketTypes) ? entitlements.disabledEventTicketTypes : [];
  const ticketTypes = ['lottery','referral','membership_join','fixed','birthday']
    .map(kind=>disabledTypes.includes(kind)?'1':'0').join('');
  return {revision:revision + signature + quotaRevision + (ticketTypes==='00000'?'':':e'+ticketTypes)};
}
