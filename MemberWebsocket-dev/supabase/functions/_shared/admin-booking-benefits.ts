import type { SupabaseClient } from './business-runtime.ts';
import { loadBookingBenefits } from './booking-benefits.ts';

type Json = Record<string, unknown>;
type MakeError = (status: number, code: string, message: string) => Error;
type MapError = (error: unknown) => Error;
const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";

function selectionLimit(value: unknown): number {
  const parsed = Number(value ?? 0);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 50 ? parsed : 1;
}
function taipeiDateText(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
}
function itemClient(row: any): Json {
  const quantity = Number(row.quantity || 1);
  const unitDurationMinutes = Number(row.unit_duration_minutes || 0);
  const unitPriceAmount = Number(row.unit_price_amount || 0);
  return {
    serviceId: row.service_id,
    serviceTitle: row.service_title || "服務項目",
    serviceType: row.service_type || "",
    countsTowardMembership: Boolean(row.counts_toward_membership),
    unitDurationMinutes,
    unitPriceAmount,
    quantity,
    subtotalMinutes: unitDurationMinutes * quantity,
    subtotalAmount: unitPriceAmount * quantity,
  };
}
export async function hydrateAdminBooking(supabase: SupabaseClient, bookingId: string, makeError: MakeError, mapDatabaseError: MapError): Promise<Json> {
  const bookingResult = await supabase.from("bookings").select("*, members!bookings_member_id_fkey(display_name, member_code)").eq("id", bookingId).maybeSingle();
  if (bookingResult.error) throw mapDatabaseError(bookingResult.error);
  if (!bookingResult.data) throw makeError(404, "BOOKING_NOT_FOUND", "找不到這筆預約。");
  const [itemResult, benefitResult] = await Promise.all([
    supabase.from("booking_items")
      .select("booking_id,service_id,service_title,service_type,counts_toward_membership,unit_duration_minutes,unit_price_amount,quantity,created_at")
      .eq("booking_id", bookingId).order("created_at", { ascending: true }),
    supabase.from("booking_benefit_selections")
      .select("benefit_kind,benefit_ref,title_snapshot,status,redeemed_at,selected_at,result")
      .eq("booking_id", bookingId).order("selected_at", { ascending: true }),
  ]);
  if (itemResult.error) throw mapDatabaseError(itemResult.error);
  if (benefitResult.error) throw mapDatabaseError(benefitResult.error);
  const items = (itemResult.data || []).map(itemClient);
  const benefits = (benefitResult.data || [])
    .filter((row: any) => ["points","event"].includes(String(row.benefit_kind || "")))
    .map((row: any) => ({
    kind: row.benefit_kind,
    id: row.benefit_ref,
    title: row.title_snapshot || "可用權益",
    status: row.status || "pending", cancellationReason: row.result?.cancellationReason || "",
    redeemedAt: row.redeemed_at || null,
  }));
  const member = bookingResult.data.members || null;
  return {
    bookingId: bookingResult.data.id,
    requestId: bookingResult.data.request_id,
    serviceId: bookingResult.data.service_id,
    serviceTitle: items.filter((item: any) => item.serviceId !== STORE_SERVICE_ID).map((item: any) => item.serviceTitle).join(" + ") || "服務項目",
    items,
    benefits,
    totalDurationMinutes: Number(bookingResult.data.total_duration_minutes || 0),
    actualServiceMinutes: items.filter((item: any) => item.countsTowardMembership).reduce((sum: number, item: any) => sum + Number(item.subtotalMinutes || 0), 0),
    totalAmount: items.reduce((sum: number, item: any) => sum + Number(item.subtotalAmount || 0), 0),
    memberId: bookingResult.data.member_id,
    memberDisplayName: member?.display_name || "",
    memberCode: member?.member_code || "",
    bookingDate: bookingResult.data.booking_date,
    startTime: String(bookingResult.data.start_time || "").slice(0, 5),
    endTime: String(bookingResult.data.end_time || "").slice(0, 5),
    status: bookingResult.data.status,
    memberNote: bookingResult.data.member_note || "",
    adminNote: bookingResult.data.admin_note || "",
    completedAt: bookingResult.data.completed_at || null,
    confirmedAt: bookingResult.data.confirmed_at || null,
    rejectedAt: bookingResult.data.rejected_at || null,
    cancelledAt: bookingResult.data.cancelled_at || null,
    cancellationRequestedAt: bookingResult.data.cancellation_requested_at || null,
    cancellationReviewedAt: bookingResult.data.cancellation_reviewed_at || null,
    cancellationDecision: bookingResult.data.cancellation_decision || null,
    createdAt: bookingResult.data.created_at,
    updatedAt: bookingResult.data.updated_at,
  };
}
export async function editableBenefitContext(supabase: SupabaseClient, bookingId: string, makeError: MakeError, mapDatabaseError: MapError, expected: string | null = null) {
  const fields = "id,member_id,status,booking_date,cancellation_requested_at,cancellation_reviewed_at";
  const guard = expected
    ? await supabase.from("bookings")
      .select("id,member_id,status,booking_date,cancellation_requested_at,cancellation_reviewed_at,receipt_submission_id,request_id")
      .eq("id", bookingId).eq("updated_at", expected).maybeSingle()
    : await supabase.from("bookings").select(fields).eq("id", bookingId).maybeSingle();
  if (guard.error) throw mapDatabaseError(guard.error);
  if (!guard.data) {
    if (expected) throw makeError(409,"BOOKING_CONFLICT","預約已更新，請重新載入後再修改。");
    throw makeError(404, "BOOKING_NOT_FOUND", "找不到這筆預約。");
  }
  if (expected && (!guard.data.member_id ||
    ("receipt_submission_id" in guard.data && guard.data.receipt_submission_id) ||
    /^(?:PHONE-|receipt-register:)/.test(String("request_id" in guard.data ? guard.data.request_id || "" : "")))) {
    throw makeError(409,"BOOKING_NOT_EDITABLE","這筆預約目前無法修改預約票券。");
  }
  if (!["pending","confirmed"].includes(String(guard.data.status || ""))) {
    throw makeError(409, "BOOKING_NOT_EDITABLE", "這筆預約目前無法修改預約票券。");
  }
  if (guard.data.cancellation_requested_at && !guard.data.cancellation_reviewed_at) {
    throw makeError(409, "BOOKING_CANCELLATION_PENDING", "這筆預約已有待確認的取消申請，請先完成取消審核。");
  }

  const memberResult = await supabase.from("members")
    .select("id,birthday")
    .eq("id", guard.data.member_id).maybeSingle();
  if (memberResult.error) throw mapDatabaseError(memberResult.error);
  if (!memberResult.data) throw makeError(404, "MEMBER_NOT_FOUND", "找不到這筆預約的會員資料。");

  const tierResult = await supabase.rpc("current_tier_key", { p_member_id: memberResult.data.id });
  if (tierResult.error) throw mapDatabaseError(tierResult.error);
  const catalog = await loadBookingBenefits(
    supabase,
    memberResult.data,
    String(tierResult.data || "general"),
    taipeiDateText(),
    bookingId,
    String(guard.data.booking_date || ''),
  );
  const items = (Array.isArray(catalog?.items) ? catalog.items : [])
    .filter((item: any) => ["points","event"].includes(String(item?.kind || "")))
    .map((item: any) => item?.kind === "event" && item?.claimRequired === true
      ? {
          ...item,
          selectable: false,
          disabledReason: "會員尚未領取此活動票券；管理端不可代替會員領取，請由會員先完成領取。",
        }
      : item);

  const booking = await hydrateAdminBooking(supabase, bookingId, makeError, mapDatabaseError);
  if (expected) {
    // Let the database compare full precision rather than comparing JS dates.
    const after = await supabase.from("bookings").select("id").eq("id", bookingId)
      .eq("updated_at", expected).maybeSingle();
    if (after.error) throw mapDatabaseError(after.error);
    if (!after.data) throw makeError(409,"BOOKING_CONFLICT","預約已更新，請重新載入後再修改。");
  }
  return {
    booking,
    member: memberResult.data,
    catalog: {
      asOf: catalog?.asOf || new Date().toISOString(),
      eventTicketMaxPerDay: selectionLimit(catalog?.eventTicketMaxPerDay),
      eventTicketRemaining: catalog?.eventTicketRemaining ?? null,
      pointTicketRemaining: catalog?.pointTicketRemaining ?? null,
      pointTicketMaxPerRedemption: selectionLimit(catalog?.pointTicketMaxPerRedemption),
      items,
    },
  };
}

export function validateAdminBenefitChoices(requested: Array<{kind:"points"|"event"; id:string}>,
  context: Awaited<ReturnType<typeof editableBenefitContext>>, makeError: MakeError) {
  const options = Array.isArray(context.catalog?.items) ? context.catalog.items : [];
  const optionByKey = new Map<string, any>();
  for (const option of options) {
    const kind = String(option?.kind || "");
    const selectionId = String(option?.selectionId || "");
    if ((kind === "points" || kind === "event") && selectionId) {
      optionByKey.set(`${kind}:${selectionId}`, option);
    }
  }

  const selectedOptions = requested.map((selection) => {
    const option = optionByKey.get(`${selection.kind}:${selection.id}`);
    if (!option || option.selectable !== true) {
      throw makeError(
        409,
        "BOOKING_BENEFIT_NOT_AVAILABLE",
        selection.kind === "event"
          ? "其中一張活動票券尚未領取或目前不可使用，請重新整理後再選擇。"
          : "其中一張集點卡票券目前不可使用，請重新整理後再選擇。",
      );
    }
    return option;
  });

  const eventCount = requested.filter((item) => item.kind === "event").length;
  const pointCount = requested.filter((item) => item.kind === "points").length;
  const eventLimit = selectionLimit(context.catalog?.eventTicketMaxPerDay);
  const pointLimit = selectionLimit(context.catalog?.pointTicketMaxPerRedemption);
  const pointRemaining = context.catalog?.pointTicketRemaining;
  if (typeof pointRemaining === "number" && Number.isInteger(pointRemaining) && pointCount > pointRemaining) {
    throw makeError(409,"POINT_TICKET_DAILY_LIMIT_REACHED","此預約日期的集點卡票券張數已達上限，請減少勾選。");
  }
  const dayRemaining = context.catalog?.eventTicketRemaining;
  if (typeof dayRemaining === "number" && Number.isInteger(dayRemaining) && eventCount > dayRemaining) {
    throw makeError(409,"EVENT_TICKET_DAILY_LIMIT_REACHED","此預約日期的活動票券張數已達上限，請減少勾選。");
  }
  if (eventLimit > 0 && eventCount > eventLimit) {
    throw makeError(409, "EVENT_TICKET_SELECTION_LIMIT_EXCEEDED", `活動票券每日最多可選 ${eventLimit} 張。`);
  }
  if (pointLimit > 0 && pointCount > pointLimit) {
    throw makeError(409, "POINT_TICKET_SELECTION_LIMIT_EXCEEDED", `集點卡票券每日最多可選 ${pointLimit} 張。`);
  }

  const serviceTypes = new Set(
    (Array.isArray((context.booking as any)?.items) ? (context.booking as any).items : [])
      .map((item: any) => String(item?.serviceType || "").trim().toLocaleLowerCase("zh-Hant-TW"))
      .filter(Boolean),
  );
  for (const option of selectedOptions) {
    const required = (Array.isArray(option?.requiredServiceTypes) ? option.requiredServiceTypes : [])
      .map((value: unknown) => String(value || "").trim())
      .filter(Boolean);
    if (required.length && !required.some((value: string) => serviceTypes.has(value.toLocaleLowerCase("zh-Hant-TW")))) {
      throw makeError(
        409,
        "BOOKING_BENEFIT_SERVICE_REQUIRED",
        `票券「${String(option?.title || "預約票券")}」需預約「${required.join("、")}」相關服務才能使用。`,
      );
    }
  }

  const pointBudgetByCard = new Map<string, { required: number; available: number }>();
  for (const option of selectedOptions.filter((item: any) => item?.kind === "points")) {
    const cardKey = String(option?.cardId || option?.cardTitle || "");
    const current = pointBudgetByCard.get(cardKey) || {
      required: 0,
      available: Math.max(0, Number(option?.pointBalance || 0)),
    };
    current.required += Math.max(0, Number(option?.pointCost || 0));
    current.available = Math.min(current.available, Math.max(0, Number(option?.pointBalance || 0)));
    pointBudgetByCard.set(cardKey, current);
  }
  for (const budget of pointBudgetByCard.values()) {
    if (budget.required > budget.available) {
      throw makeError(409, "POINT_TICKET_INSUFFICIENT_POINTS", "會員目前可用點數不足，請取消部分集點卡票券後再儲存。");
    }
  }

}
