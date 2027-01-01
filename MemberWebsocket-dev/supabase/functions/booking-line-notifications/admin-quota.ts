import { businessFetch as fetch } from '../_shared/business-scope.ts';
import type { Delivery } from './delivery.ts';

const hour = 3600000;
const lifetime = 12 * hour;
type Quota = { state: 'unknown' | 'unlimited' } |
  { state: 'available' | 'exhausted'; limit: number; used: number };
type AdminClaim = {
  id: string; attempt_count: number; first_attempt_at: string; last_error?: string | null;
};

// A delay longer than the existing claim lifetime cannot be retried safely.
export function retryDelay(value: string | null, now = Date.now()): number | undefined {
  if (!value) return;
  if (/^\d+$/.test(value)) return Math.min(lifetime, Number(value) * 1000);
  if (!/^[A-Za-z]{3}, \d\d [A-Za-z]{3} \d{4} \d\d:\d\d:\d\d GMT$/.test(value)) return;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.min(lifetime, Math.max(0, date - now));
}

// LINE uses 429 for both throttling and a monthly limit. Never infer a
// monthly limit just from a status, message, or a failed diagnostic GET.
async function readQuota(token: string, send: typeof fetch): Promise<Quota> {
  if (!token) return { state: 'unknown' };
  const options: RequestInit = {
    method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(3500),
  };
  const get = async (path: string) => {
    const res = await send('https://api.line.me/v2/bot/message/quota' + path, options);
    if (!res.ok) { await res.body?.cancel(); return null; }
    return res.json();
  };
  try {
    const cap = await get('');
    if (cap?.type === 'none') return { state: 'unlimited' };
    if (cap?.type !== 'limited' || !Number.isSafeInteger(cap.value) || cap.value < 0) return { state: 'unknown' };
    const used = (await get('/consumption'))?.totalUsage;
    if (!Number.isSafeInteger(used) || used < 0) return { state: 'unknown' };
    return { state: used >= cap.value ? 'exhausted' : 'available', limit: cap.value, used };
  } catch {
    return { state: 'unknown' };
  }
}

// Called only after the dispatch credential check. No global fanout, channel
// selection, customer data, claims or pushes on a quota-only request.
export function adminQuotaDiagnostic(body: Record<string, unknown>, slug: string | undefined,
  config: { ADMIN_NOTIFICATIONS_DISABLED?: boolean; LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN?: string },
  send: typeof fetch = fetch) {
  const token = config.LINE_BOOKING_ADMIN_CHANNEL_ACCESS_TOKEN;
  if (!slug || body.business !== slug || body.action !== 'admin-line-quota' ||
      Object.keys(body).length !== 2 || config.ADMIN_NOTIFICATIONS_DISABLED || !token) return null;
  return readQuota(token, send);
}

// One scope per tenant and claim batch. A healthy first delivery costs no
// extra requests. A later claim rechecks the current channel before retrying.
export function adminRateLimit(token: string, send: typeof fetch = fetch, now = Date.now) {
  let check: Promise<Quota> | undefined;
  let waitUntil = 0;
  const quota = () => check ??= readQuota(token, send);

  async function delay(job: AdminClaim, result?: Delivery) {
    if (result) {
      if (result.accepted || result.status !== 429) return null;
      waitUntil = Math.max(waitUntil, now() + (result.retryAfterMs ?? 0));
    } else if (!check && !job.last_error?.startsWith('LINE HTTP 429')) return null;
    const exhausted = (await quota()).state === 'exhausted';
    const time = now();
    if (!result && !exhausted && waitUntil <= time) return null;
    // Preserve the five-claim / 12-hour budget and the same outbox UUID.
    // Space quota checks across the recovery window instead of repeatedly
    // pushing against a known monthly limit. Never hold a worker asleep.
    const backoff = exhausted ? [1, 2, 3, 5, 5][job.attempt_count - 1] * hour
      : Math.min(1800, 60 * 2 ** job.attempt_count) * 1000;
    const next = Math.max(waitUntil, time + backoff);
    const retry = job.attempt_count < 5 && next < Date.parse(job.first_attempt_at) + lifetime;
    return {
      status: retry ? 'pending' : 'failed', accepted_at: null,
      last_error: exhausted ? 'LINE HTTP 429 MONTHLY_QUOTA_EXHAUSTED' : 'LINE HTTP 429',
      ...(result ? { line_request_id: result.lineRequestId.slice(0, 200) } : {}),
      next_attempt_at: new Date(next).toISOString(),
    };
  }
  return delay;
}
