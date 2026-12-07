import { PlatformError } from './platform-policy.mjs';
import { isVerifiedLineIdClaim } from './line-id-claims.mjs';

// Legacy/local verifier defaults. Hosted entrypoints resolve their deployment
// channels from a server-pinned config URL, never from request bodies or Origin.
export const PLATFORM_CHANNEL_ID = '2012065297';

export const MERCHANT_ADMIN_CHANNEL_ID = '2010791619';
export const verifyPlatformIdToken = options => verifyChannelToken(options, PLATFORM_CHANNEL_ID, '總管理員');
// channelId is resolved from the trusted business record by the handler.
export const verifyMerchantAdminIdToken = (options, channelId = MERCHANT_ADMIN_CHANNEL_ID) => verifyChannelToken(options, channelId, '一般管理員');
// This unverified JWT claim is a routing hint only. Its value may select
// one of the SERVER-approved audiences; verifyChannelToken still verifies
// token signature, expiry, issuer, audience and subject with LINE.
export function lineTokenAudienceHint(idToken) {
  if (typeof idToken !== 'string' || idToken.length > 10_000) return null;
  try {
    const segment = idToken.split('.')[1];
    if (!segment || segment.length > 8_000) return null;
    const claims = JSON.parse(atob(segment.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof claims?.aud === 'string' && /^\d{5,30}$/.test(claims.aud) ? claims.aud : null;
  } catch { return null; }
}
export const verifyFrontdeskIdToken = (options, channelId) => {
  if (!/^\d{5,30}$/.test(channelId || '')) throw new PlatformError(403,'FRONTDESK_UNAVAILABLE','櫃檯登入入口尚未設定。');
  return verifyChannelToken(options, channelId, '櫃檯');
};

export const verifyTechnicianIdToken = (options, channelId) => {
  if (!/^\d{5,30}$/.test(channelId || '')) throw new PlatformError(403,'TECHNICIAN_UNAVAILABLE','技師 LINE 入口尚未設定。');
  return verifyChannelToken(options, channelId, '技師');
};

function requireIdToken(idToken) {
  if (typeof idToken !== 'string' || !idToken || idToken.length > 10_000) {
    throw new PlatformError(401, 'AUTH_REQUIRED', '請使用總管理員 LINE 帳號登入。');
  }
}

// Only these operator-controlled deployment origins may configure account LINE
// audiences. Tenant audiences still come from the handler's trusted DB record.
const deploymentOrigins = Object.freeze({
  'https://dbuquirnaskrwcamdxki.supabase.co': 'https://memberwebsocket-dev-netlify.netlify.app',
  'https://bmwhojszsnxliekkhrka.supabase.co': 'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app',
});
// Only a deployment-pinned project URL can issue the merchant's LIFF Endpoint.
// Never derive this URL from Host, Origin, request.body or an editable tenant field.
export function canonicalMerchantAdminEndpoint(projectUrl,slug){
  const origin=Object.hasOwn(deploymentOrigins,projectUrl)?deploymentOrigins[projectUrl]:null;
  if(!origin || typeof slug!=='string' || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug))
    throw new PlatformError(503,'CANONICAL_ENDPOINT_UNAVAILABLE','無法確認商家專屬 LINE Endpoint 的部署網域。');
  const endpoint=new URL('/admin/',origin);
  endpoint.searchParams.set('business',slug);
  return endpoint.toString();
}
export function createDeploymentLineVerifiers({ projectUrl, fetchImpl = globalThis.fetch, now = Date.now, resolveAdminLiffId = /** @type {null | (() => Promise<string>)} */ (null) }) {
  let cached = null, loadedAt = 0, pending = null;
  // Share only overlapping provider checks in this deployment verifier. Never
  // retain a settled identity or share authorization decisions between requests.
  const pendingVerifications = new Map();
  const unavailable = () => new PlatformError(503, 'LINE_CONFIG_UNAVAILABLE', '無法確認本環境 LINE 設定，請稍後重新登入。');
  async function channels() {
    const age = now() - loadedAt;
    if (cached && age >= 0 && age < 60_000) return cached;
    if (pending) return pending;
    pending = (async () => {
      const origin = Object.hasOwn(deploymentOrigins, projectUrl) ? deploymentOrigins[projectUrl] : null;
      if (!origin) throw unavailable();
      try {
        const response = await fetchImpl(origin + '/config/config.json', {
          cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5_000),
        });
        if (!response.ok) throw unavailable();
        const config = await response.json();
        if (!config || Array.isArray(config) || config.supabaseUrl !== projectUrl
          || config.supabaseFunctionUrl !== projectUrl + '/functions/v1/api'
          || !/^\d{10}-[A-Za-z0-9]+$/.test(config.platformLiffId || '')
          || !/^\d{10}-[A-Za-z0-9]+$/.test(config.adminLiffId || '')
          || config.platformLiffId === config.adminLiffId) throw unavailable();
        cached = Object.freeze({ platform: config.platformLiffId.split('-')[0], admin: config.adminLiffId.split('-')[0] });
        loadedAt = now();
        return cached;
      } catch { throw unavailable(); }
    })();
    try { return await pending; }
    finally { pending = null; }
  }
  // The DB-backed global LIFF is read on each verification: unlike the
  // static Platform channel it must not be cached after an administrator switch.
  async function adminChannelId(){
    const pinned=await channels();
    if(!resolveAdminLiffId)return pinned.admin;
    try{
      const liff=await resolveAdminLiffId();
      if(typeof liff!=='string'||!/^\d{10}-[A-Za-z0-9_-]+$/.test(liff)
        ||liff.split('-')[0]===pinned.platform)throw unavailable();
      return liff.split('-')[0];
    }catch{throw unavailable();}
  }
  return Object.freeze({
    adminChannelId,
    async platformChannelId() { return (await channels()).platform; },
    async verifyIdentity(idToken) {
      requireIdToken(idToken);
      return verifyChannelToken({ idToken, fetchImpl, now, pendingVerifications }, (await channels()).platform, '總管理員');
    },
    async verifyApplicantIdentity(idToken, trustedChannel) {
      requireIdToken(idToken);
      return verifyChannelToken({ idToken, fetchImpl, now, pendingVerifications }, trustedChannel ?? (await adminChannelId()), '一般管理員');
    },
  });
}

async function verifyChannelToken({ idToken, fetchImpl = globalThis.fetch, now = Date.now, pendingVerifications }, channelId, label) {
  requireIdToken(idToken);
  const unavailable = () => new PlatformError(503, 'LINE_AUTH_UNAVAILABLE', 'LINE 身分驗證服務暫時無法使用。');
  const key = JSON.stringify([channelId, idToken]);
  let verification = pendingVerifications?.get(key);
  if (!verification) {
    verification = (async () => {
      try {
        const response = await fetchImpl('https://api.line.me/oauth2/v2.1/verify', {
          method: 'POST', redirect: 'error',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ id_token: idToken, client_id: channelId }),
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status === 429 || response.status >= 500) throw unavailable();
        return { ok: response.ok, payload: await response.json() };
      } catch { throw unavailable(); }
    })();
    // Unique-token bursts must not grow the sharing registry without a bound.
    // Beyond the bound, verification still runs with the same provider checks.
    if (pendingVerifications && pendingVerifications.size < 128) {
      verification = verification.finally(() => {
        if (pendingVerifications.get(key) === verification) pendingVerifications.delete(key);
      });
      pendingVerifications.set(key, verification);
    }
  }
  const { ok, payload } = await verification;
  // Validate claims and expiry independently for every waiter after the provider
  // has completed; callers also receive separate identity objects.
  if (!ok || !isVerifiedLineIdClaim(payload, channelId, now())) {
    throw new PlatformError(401, 'AUTH_INVALID', `${label} LINE 登入已失效，請重新登入。`);
  }
  // Authorization is checked separately against the singleton platform owner on
  // every request. Merchant maintenance and member session grants do not apply.
  return { lineUserId: payload.sub, displayName: String(payload.name || 'LINE 使用者').slice(0, 120), issuedAtMs: payload.iat * 1000, expiresAtMs: payload.exp * 1000 };
}

