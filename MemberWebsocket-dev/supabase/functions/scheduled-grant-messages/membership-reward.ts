import { memberSystemFooter } from "../_shared/business-scope.ts";
import { buildLineFlexNotice, type LineFlexMessage } from "../_shared/line-flex.ts";
import { tenantExpired } from "../_shared/tenant-access.mjs";

type NoticeInput = {
  tenant: {
    id: string; status: string; expires_at?: string | null; site_title?: string; name?: string;
    features?: { membership?: boolean; points?: boolean };
    module_line?: { membership?: { notifications?: { member?: { mode?: string } } } };
  };
  member: {
    id: string; status: string; membership_status: string; is_test_account: boolean; line_user_id: string;
  };
  job: {
    tenant_id: string; receipt: string; attempt_count: number;
    id: string; request_id: string; schedule_id: string; created_by: string; status: string; member_id: string; line_user_id: string;
  };
  grant: {
    tenant_id: string; member_id: string; request_id: string; source: string;
    points: number | null; service_minutes: number | null; card_title: string | null;
  };
};

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const prefix = "MEMBERSHIP-REWARD-";

// All four inputs must come from the verified merchant context and its own
// database. Read the credited entry and its issuance-time card label, never
// the current campaign or a free-text queue payload. This does not send.
export function membershipRewardFlexForDelivery(
  { tenant, member, job, grant }: NoticeInput,
): LineFlexMessage | null {
  if (typeof tenant?.id !== "string" || !tenant.id.trim() || tenant.status !== "active" || tenantExpired(tenant) ||
    tenant.features?.membership !== true ||
    tenant.module_line?.membership?.notifications?.member?.mode === "disabled" ||
    grant?.tenant_id !== tenant.id) return null;
  if (typeof member?.id !== "string" || !uuid.test(member.id) || member.status !== "active" ||
    member.membership_status !== "active" || member.is_test_account !== false ||
    typeof member.line_user_id !== "string" || !/^U[0-9a-f]{32}$/.test(member.line_user_id) ||
    member.id !== grant.member_id) return null;
  // The private outbox keeps one UUID per receipt across attempts.
  if (job?.created_by !== "membership-reward-automation" || job.status !== "sending" ||
    job.tenant_id !== tenant.id || typeof job.receipt !== "string" || !uuid.test(job.receipt) ||
    !Number.isSafeInteger(job.attempt_count) || job.attempt_count < 1 || job.attempt_count > 3 ||
    typeof job.id !== "string" || !uuid.test(job.id) ||
    job.member_id !== member.id || job.line_user_id !== member.line_user_id ||
    job.request_id !== grant.request_id || job.schedule_id !== job.request_id ||
    job.request_id !== prefix + job.receipt) return null;

  const title = grant.source === "membership_join" ? "入會獎勵" : grant.source === "referral" ? "好友邀請獎勵" : null;
  if (!title) return null;
  const { points, service_minutes: minutes, card_title: cardTitle } = grant;
  let detail: string;
  if (points !== null) {
    if (tenant.features.points !== true || !Number.isSafeInteger(points) || points <= 0 ||
      minutes !== null || typeof cardTitle !== "string") return null;
    const label = cardTitle.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim();
    if (!label) return null;
    detail = `獲得點數：${points} 點\n集點卡：${Array.from(label).slice(0, 120).join("")}`;
  } else {
    if (cardTitle !== null || minutes === null || !Number.isSafeInteger(minutes) || minutes <= 0) return null;
    detail = `累積服務時間增加：${minutes} 分鐘`;
  }
  return buildLineFlexNotice(`【${title}】\n${detail}`, {
    title: "獎勵已入帳", eyebrow: "會員活動", footer: memberSystemFooter(tenant),
  });
}
