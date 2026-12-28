import { membershipRewardFlexForDelivery } from "./membership-reward-flex.ts";
import { notificationToken } from "./notification-routes.mjs";
import { normalizeExpiry, tenantExpired } from "./tenant-access.mjs";

const pushUrl = "https://api.line.me/v2/bot/message/push";
const timeoutMs = 10_000;
const dispatchMargin = timeoutMs + 2_000;
const retryWindow = 24 * 60 * 60 * 1000;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const nilId = "00000000-0000-0000-0000-000000000000";

export type MembershipRewardClaim = Readonly<{
  tenantId: string;
  memberId: string;
  lineUserId: string;
  channelId: string;
  receipt: string;
  attempt: number;
}>;

type RewardInput = Parameters<typeof membershipRewardFlexForDelivery>[0];
export type MembershipRewardProof = RewardInput & {
  tenant: {
    active_feature: string;
    credentials_configured?: boolean;
    credentials?: { channelAccessToken?: string };
    notificationCredentials?: { member?: string };
    line_config?: { messagingChannelId?: string };
    module_line?: {
      membership?: {
        credentialsConfigured?: boolean;
        line?: { messagingChannelId?: string };
        notifications?: {
          member?: { mode?: string; channelId?: string | null; verifiedAt?: string | null };
        };
      };
    };
  };
  leaseUntil: string;
  retryUntil: string;
};

type Dependencies = {
  // Resolve the membership credentials in a verified tenant context, then
  // reread this live attempt, its original channel and the credited row.
  readCurrent: (claim: MembershipRewardClaim) => Promise<MembershipRewardProof | null>;
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  now: () => number;
};

type Outcome = "sent" | "retry" | "uncertain" | "failed" | "cancelled";

function validId(value: unknown): boolean {
  return typeof value === "string" && value !== nilId && uuid.test(value);
}

function clock(deps: Dependencies): number {
  try {
    const now = deps.now();
    return Number.isFinite(now) ? now : NaN;
  } catch {
    return NaN;
  }
}

function timestamp(value: unknown): number {
  if (typeof value !== "string") return NaN;
  try {
    // PostgreSQL can include six fractional digits. Round down to JS
    // precision rather than extending a lease or retry window.
    const iso = normalizeExpiry(value.replace(/(\.\d{3})\d{1,3}(?=Z|[+-])/, "$1"));
    return iso ? Date.parse(iso) : NaN;
  } catch {
    return NaN;
  }
}

// A null route is no longer authorized. An empty credential can be a
// transient lookup failure, but never permits a switch to another account.
function channelToken(
  tenant: MembershipRewardProof["tenant"],
  channelId: string,
  now: number,
): string | null {
  const module = tenant.module_line?.membership;
  const route = module?.notifications?.member;
  // Only an absent entry inherits. A malformed or explicit null entry must
  // not unlock the merchant-wide credential.
  for (const entry of [module, route]) {
    if (entry !== undefined && (!entry || typeof entry !== "object" || Array.isArray(entry))) return null;
  }
  const hasOverride = Object.hasOwn(tenant.notificationCredentials ?? {}, "member");
  if (route?.mode === "custom") {
    if (route.channelId !== channelId || !(timestamp(route.verifiedAt) <= now)) return null;
    if (!hasOverride) return "";
  } else {
    if ((route?.mode !== undefined && route.mode !== "inherit") || hasOverride) return null;
    const configured = module ? module.credentialsConfigured : tenant.credentials_configured;
    const line = module && Object.hasOwn(module, "line") ? module.line : tenant.line_config;
    if (configured !== true || line?.messagingChannelId !== channelId) return null;
  }
  const token = notificationToken(tenant, "member");
  return typeof token === "string" && /^[!-~]{20,4000}$/.test(token) ? token : "";
}

function result(response: Response): Outcome {
  if (response.redirected || (response.url && response.url !== pushUrl)) return "uncertain";
  if (response.status === 200 || response.status === 409) {
    const header = response.status === 200 ? "x-line-request-id" : "x-line-accepted-request-id";
    return validId(response.headers.get(header)) ? "sent" : "uncertain";
  }
  if (response.status === 429) return "retry";
  if (response.status >= 400 && response.status < 500 && response.status !== 408) return "failed";
  return "uncertain";
}

// One private outbox attempt only. The caller owns the atomic claim and
// attempt-fenced finish. A retry reuses the original receipt, recipient,
// channel and cutoff. "sent" is provider acceptance, not handset delivery.
export async function deliverMembershipReward(
  claim: MembershipRewardClaim,
  deps: Dependencies,
): Promise<Outcome> {
  if (
    !claim || typeof deps?.readCurrent !== "function" || typeof deps.fetchImpl !== "function" ||
    typeof deps.now !== "function"
  ) return "cancelled";
  const { tenantId, receipt, attempt, memberId, lineUserId, channelId } = claim;
  if (
    !validId(tenantId) || !validId(receipt) || !validId(memberId) ||
    typeof lineUserId !== "string" || !/^U[0-9a-f]{32}$/.test(lineUserId) ||
    typeof channelId !== "string" || !/^\d{5,30}$/.test(channelId) ||
    !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3
  ) return "cancelled";

  let current: MembershipRewardProof | null;
  const unavailable = attempt < 3 ? "retry" : "failed";
  try {
    current = await deps.readCurrent(
      Object.freeze({ tenantId, receipt, attempt, memberId, lineUserId, channelId }),
    );
  } catch (error) {
    const failure = error as { status?: number; code?: string } | null;
    if (
      failure?.status === 401 || failure?.status === 403 ||
      ["BUSINESS_FORBIDDEN", "TENANT_EXPIRED", "FEATURE_DISABLED", "PLATFORM_FEATURE_DISABLED"].includes(
        failure?.code || "",
      )
    ) {
      return "cancelled";
    }
    return unavailable;
  }
  if (
    !current || current.tenant?.id !== tenantId || current.tenant.active_feature !== "membership" ||
    current.job?.receipt !== receipt || current.job.attempt_count !== attempt ||
    current.member?.id !== memberId || current.member.line_user_id !== lineUserId
  ) return "cancelled";
  const message = membershipRewardFlexForDelivery(current);
  if (!message) return "cancelled";
  const now = clock(deps);
  if (
    !Number.isFinite(now) || tenantExpired(current.tenant, now) ||
    !(timestamp(current.leaseUntil) > now + dispatchMargin)
  ) return "cancelled";
  const cutoff = timestamp(current.retryUntil);
  if (!(cutoff > now + dispatchMargin && cutoff <= now + retryWindow)) return "uncertain";
  const token = channelToken(current.tenant, channelId, now);
  if (token === null) return "cancelled";
  if (!token) return unavailable;

  let outcome: Outcome;
  try {
    const response = await deps.fetchImpl(pushUrl, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      headers: {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "X-Line-Retry-Key": receipt,
      },
      body: JSON.stringify({ to: lineUserId, messages: [message] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    outcome = result(response);
    await response.body?.cancel().catch(() => {});
  } catch {
    outcome = "uncertain";
  }
  if (outcome === "sent" || outcome === "failed") return outcome;
  if (attempt < 3 && clock(deps) + dispatchMargin < cutoff) return "retry";
  return outcome === "retry" ? "failed" : "uncertain";
}
