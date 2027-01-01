import {
  deliverMembershipReward,
  type MembershipRewardClaim,
  type MembershipRewardProof,
} from "./membership-reward-delivery.ts";
import { tenantExpired, tenantNotStarted } from "./tenant-access.mjs";

const limit = 4;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

type Tenant = MembershipRewardProof["tenant"];
type Outcome = Awaited<ReturnType<typeof deliverMembershipReward>>;
type Result = Record<Outcome | "claimed" | "claimErrors" | "finishErrors", number>;
type Database = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{
    data: unknown;
    error?: { code?: string; status?: number } | null;
    status?: number;
  }>;
};
type Dependencies = {
  context: () => Partial<Tenant> | undefined | null;
  withBusinessModule: <T>(feature: string, run: () => Promise<T>) => Promise<T>;
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
};

function validId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value) && value !== "00000000-0000-0000-0000-000000000000";
}

// Validate the entire claim before resolving credentials. Copy just the
// immutable binding so later jobs cannot change while an earlier one runs.
function batch(data: unknown, tenantId: string): MembershipRewardClaim[] {
  if (!Array.isArray(data) || data.length > limit) throw Error("INVALID_REWARD_BATCH");
  const seen = new Set<string>();
  return Array.from(data, (item) => {
    if (
      item?.tenantId !== tenantId || !validId(item.receipt) || seen.has(item.receipt) ||
      !validId(item.memberId) || typeof item.lineUserId !== "string" ||
      !/^U[0-9a-f]{32}$/.test(item.lineUserId) ||
      typeof item.channelId !== "string" || !/^\d{5,30}$/.test(item.channelId) ||
      !Number.isInteger(item.attempt) || item.attempt < 1 || item.attempt > 3
    ) throw Error("INVALID_REWARD_CLAIM");
    seen.add(item.receipt);
    const { receipt, memberId, lineUserId, channelId, attempt } = item;
    return { tenantId, receipt, memberId, lineUserId, channelId, attempt };
  });
}

// A single private batch. No scheduler, public endpoint, legacy queue, or
// ambient transport. Only acknowledged finishes count as recorded outcomes.
export async function dispatchMembershipRewardNotices(
  db: Database,
  { context, withBusinessModule, fetchImpl, now = Date.now }: Dependencies,
): Promise<Result> {
  const result: Result = {
    claimed: 0,
    sent: 0,
    retry: 0,
    uncertain: 0,
    cancelled: 0,
    failed: 0,
    claimErrors: 0,
    finishErrors: 0,
  };
  if (typeof fetchImpl !== "function" || typeof withBusinessModule !== "function") return result;
  let tenantId: string;
  try {
    const source = context();
    const started = now();
    if (
      !source || !validId(source.id) || source.status !== "active" ||
      source.features?.membership !== true ||
      !Number.isFinite(started) || tenantNotStarted(source, started) || tenantExpired(source, started)
    ) return result;
    tenantId = source.id;
  } catch {
    result.claimErrors++;
    return result;
  }

  // The business runtime supplies p_tenant_id from its own scope. Never
  // forward a tenant selector or an arbitrary object from a claimed job.
  async function rpc(name: string, args: Record<string, unknown>) {
    if (context()?.id !== tenantId) throw Object.assign(Error("REWARD_SCOPE_CHANGED"), { status: 403 });
    const reply = await db.rpc(name, args);
    if (context()?.id !== tenantId) throw Object.assign(Error("REWARD_SCOPE_CHANGED"), { status: 403 });
    const status = reply?.status;
    if (
      reply?.error || (status !== undefined && (!Number.isInteger(status) || status < 200 || status >= 300))
    ) {
      throw Object.assign(Error("REWARD_RPC_FAILED"), {
        status: reply.error?.status ?? reply.status,
        code: reply.error?.code,
      });
    }
    if (reply?.data === undefined) throw Error("REWARD_RPC_INCOMPLETE");
    return reply.data;
  }

  let jobs: MembershipRewardClaim[];
  try {
    jobs = batch(await rpc("platform_claim_membership_reward_notices", { p_limit: limit }), tenantId);
  } catch {
    result.claimErrors++;
    return result;
  }
  result.claimed = jobs.length;
  if (!jobs.length) return result;

  let entered = false;
  async function processBatch(moduleError?: unknown) {
    if (entered) return;
    entered = true;
    for (const job of jobs) {
      const binding = { p_receipt: job.receipt, p_attempt: job.attempt };
      let outcome: Outcome;
      try {
        outcome = await deliverMembershipReward(job, {
          fetchImpl,
          now,
          readCurrent: async () => {
            if (moduleError !== undefined) throw moduleError;
            if (context()?.active_feature !== "membership") return null;
            const data = await rpc("platform_read_membership_reward_notice", binding);
            if (data === null) return null;
            const proof = data as Omit<MembershipRewardProof, "tenant"> & { channelId: string };
            if (
              !proof.member || !proof.job || !proof.grant || typeof proof.channelId !== "string" ||
              typeof proof.leaseUntil !== "string" || typeof proof.retryUntil !== "string"
            ) throw Error("REWARD_PROOF_INCOMPLETE");
            const tenant = context();
            if (
              tenant?.id !== tenantId || tenant.active_feature !== "membership" ||
              proof.channelId !== job.channelId
            ) return null;
            const { member, job: current, grant, leaseUntil, retryUntil } = proof;
            return { tenant: tenant as Tenant, member, job: current, grant, leaseUntil, retryUntil };
          },
        });
      } catch {
        // An unexpected failure must never cause an in-process resend.
        outcome = "uncertain";
      }
      try {
        const recorded = await rpc("platform_finish_membership_reward_notice", {
          ...binding,
          p_result: outcome,
        });
        // Only SQL can decide whether another attempt still fits after the
        // lease wait. A finish must never upgrade a non-accepted push to sent.
        if (recorded === outcome) result[outcome]++;
        else if (outcome === "retry" && recorded === "uncertain") result.uncertain++;
        else result.finishErrors++;
      } catch {
        result.finishErrors++;
      }
    }
  }

  try {
    await withBusinessModule("membership", () => processBatch());
  } catch (error) {
    // Reuse the delivery classifier for a preflight denial or lookup failure,
    // without retrying a callback that had already started.
    if (!entered) await processBatch(error ?? Error("REWARD_SCOPE_UNAVAILABLE"));
  }
  if (!entered) await processBatch(Error("REWARD_SCOPE_UNAVAILABLE"));
  return result;
}
