// Business access and verified LINE token freshness are independent of grants.
export function normalizeExpiry(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)
    || !Number.isFinite(Date.parse(value)) || !Number.isFinite(Date.parse(value.slice(0,10)+'T00:00:00Z'))
    || new Date(value.slice(0,10)+'T00:00:00Z').toISOString().slice(0,10)!==value.slice(0,10))
    throw new TypeError('Invalid expiry');
  return new Date(value).toISOString();
}
export function tenantExpired(tenant, now = Date.now()) {
  if (!tenant?.expires_at) return false;
  const expiry = Date.parse(tenant.expires_at);
  return !Number.isFinite(expiry) || expiry <= now;
}
export function assertTenantIdentity(tenant, identity) {
  const cutoff = Date.parse(tenant?.access_revoked_before || '');
  if (Number.isFinite(cutoff) && (!Number.isFinite(identity?.issuedAtMs) || identity.issuedAtMs <= cutoff))
    throw Object.assign(new Error('使用資格曾被停用，請重新使用 LINE 登入。'), {status:401,code:'TENANT_REAUTH_REQUIRED'});
}

// A missing start preserves the original access of pre-window tenants. Do
// not infer it from created_at in authorization or rely on the browser clock.
export function tenantNotStarted(tenant, now = Date.now()) {
  if (tenant?.starts_at == null) return false;
  const start = Date.parse(tenant.starts_at);
  return !Number.isFinite(start) || !Number.isFinite(now) || start > now;
}
export function assertTenantStarted(tenant, now = Date.now()) {
  if (tenantNotStarted(tenant,now))
    throw Object.assign(Error('此商家尚未到使用開始時間。'),{code:'TENANT_NOT_STARTED',status:403});
}
export function normalizeAccessWindow(body) {
  const expiresAt=normalizeExpiry(body.expiresAt);
  // Previously shipped clients only supplied expiresAt. SQL preserves any
  // already scheduled start under the tenant row lock on these requests.
  if(!Object.hasOwn(body,'startsAt')&&!Object.hasOwn(body,'expiryMode'))return {expiresAt};
  const startsAt=normalizeExpiry(body.startsAt),mode=body.expiryMode;
  if(!startsAt||!['unlimited','term','exact'].includes(mode)||
     (mode==='unlimited')!==(expiresAt===null))throw new TypeError('Invalid mode');
  const start=Date.parse(startsAt),end=Date.parse(expiresAt);
  const last=Date.parse('9999-12-31T23:59:59.999+08:00');
  if(start<Date.parse('2000-01-01T00:00:00+08:00')||start>last||
     (expiresAt!==null&&(!(end>start)||end>last)))throw new TypeError('Invalid window');
  const days=(end-start)/86400000;
  if(mode==='term'&&(!Number.isSafeInteger(days)||days>36500))throw new TypeError('Invalid duration');
  return {startsAt,expiresAt,expiryMode:mode};
}
