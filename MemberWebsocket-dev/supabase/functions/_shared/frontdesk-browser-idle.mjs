import { PlatformError } from './platform-policy.mjs';

const policyVersion = 1;
const keyPattern = /^[a-f0-9]{64}$/;

export { policyVersion as frontdeskIdlePolicyVersion };

// A browser key tracks inactivity only. Both callers first verify their LINE
// credential for the selected route; all existing per-merchant RPCs still run.
export async function checkFrontdeskBrowserIdle({ rpc, input, action, identity, channel, bootstrap }) {
  // Compatibility for a tab still on the previous bundle during release.
  if (input === undefined) return;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.keys(input).some(k => k !== 'key' && k !== 'operation') ||
      typeof input.key !== 'string' || !keyPattern.test(input.key) ||
      !['begin','check','touch'].includes(input.operation) ||
      (input.operation === 'begin' && !bootstrap)) {
    throw new PlatformError(400,'FRONTDESK_IDLE_INVALID','櫃檯登入狀態無法確認，請重新開啟入口。');
  }
  const isBackgroundOnly = action === 'sync.status';
  const hash = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(input.key));
  const ok = await rpc('platform_frontdesk_browser_idle_session',{
    p_key_hash:Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join(''),
    p_actor:identity.lineUserId,p_channel:channel,p_operation:isBackgroundOnly?'check':input.operation,
  });
  if (ok !== true) throw new PlatformError(401,'FRONTDESK_IDLE_EXPIRED','櫃檯閒置已滿 30 分鐘或登入已失效，請重新登入。');
}
