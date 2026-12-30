import { adminMemberBooking, memberBookingProxyActions } from '../_shared/admin-member-booking.mjs';
import groupSlotsApi from '../booking-group-slots-api/index.ts';
import { memberTechnicianIds, memberTechnicianAllowed, memberBookingPrimarySettings } from '../_shared/member-booking-technician-policy.mjs';
import { latestBookingDate as bookingHorizonEnd } from "../_shared/booking-date-horizon.mjs";
import { displayStoreServiceName } from "../_shared/store-service-name.mjs";
import { normalizeBookingReminder, bookingReminderMatches } from "../_shared/booking-reminder-preference.mjs";
import { adminDayBookingCopy, verifiedFrontdeskReplacements } from "../_shared/admin-booking-day-copy.ts";
import { pendingBookingCapError } from "../_shared/member-pending-booking-cap.ts";
import { bookingTechnicianViolation, findCommittedMemberOnsiteWrite, memberOnsiteViolation } from '../_shared/booking-technician-eligibility.mjs';
import { activeMemberBookingQuery } from "../_shared/member-active-bookings.mjs";
import { readActiveBookingHoliday } from "../_shared/booking-holiday.mjs";
import { bookingPriceOptions, withBookingPrices, bookingPriceError } from '../_shared/booking-price-publishing.mjs';
import { businessEnv, businessContext, businessHandler } from '../_shared/business-runtime.ts';
import { scope } from '../_shared/business-scope.ts';
import { PlatformError } from '../_shared/platform-policy.mjs';
import { linkedBooking } from "../_shared/linked-booking.ts";
import { defaultRejectionSettings, normalizeRejectionSettings } from "../_shared/frontdesk-rejection-settings.mjs";
import { directFrontdeskCancellationEnabled } from "../_shared/frontdesk-cancellation-mode.mjs";
import { hasCurrentTermsConsent } from "../_shared/membership-terms.ts";
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract, requireActiveAdminContract } from "../_shared/auth-contract.ts";
import { resolveTestSession, TestModeAuthError } from "../_shared/test-mode-auth.ts";
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';
import { workWindow, slotFitsClosingTime, clockTime, occupiedRange, localRange, slotHasPassed, timeOnBusinessDate, localTimestamp, currentBusinessDate, overlapsWithBookingBuffer, occupiedDatePaddingDays } from "../_shared/booking-hours.ts";

import { normalizeAdminPhoneRosterPeople, adminPhoneRosterSlotPolicy } from "../_shared/admin-phone-roster.mjs";
import { readBookingRosterSlots } from "../_shared/booking-roster-slots.ts";

type Json = Record<string, unknown>;
type Identity = { lineUserId: string; displayName: string };
type ClientType = "member" | "admin";
type RequestedItem = { serviceId: string; quantity: number; service: any };

const MAX_REQUEST_BYTES = 30_000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;
const SLOT_START_INTERVAL_MINUTES = 30;
const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";
const TYPE_PREFIX = "__TYPE__:";
const WRITE_ACTIONS = new Set([
  "user.booking.create",
  "admin.booking.risk.save",
  "admin.booking.risk.revoke",
  "admin.booking.risk.release",
  "user.booking.cancel",
  "user.booking.update",
  "admin.booking.settings.save",
  "admin.booking.service.save",
  "admin.booking.status.update",
  "admin.booking.reject-walkin",
  "admin.booking.reject-vacation",
  "admin.booking.phone.create",
  "admin.booking.proxy.create",
  "admin.booking.notifications.read",
]);

class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function env(name: string): string {
  return (businessEnv(name) || "").trim();
}

function allowedOrigins(): Set<string> {
  return new Set([(env("ALLOWED_ORIGINS") || "https://yongshengchen0615.github.io"), "https://develop--memberwebsocket-dev-netlify.netlify.app"].join(",")
    .split(",").map((value) => value.trim()).filter(Boolean));
}

function corsHeaders(origin: string | null): HeadersInit {
  const resolved = origin && allowedOrigins().has(origin) ? origin : "";
  return {
    "Access-Control-Allow-Origin": resolved,
    "Access-Control-Allow-Headers": "content-type, apikey",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}

function response(origin: string | null, payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" },
  });
}

function errorResponse(origin: string | null, error: unknown): Response {
  const apiError = error instanceof ApiError ? error : mapDatabaseError(error);
  return response(origin, {
    ok: false,
    status: apiError.status,
    error: { code: apiError.code, message: apiError.message, details: apiError.details },
  }, apiError.status);
}

function mapDatabaseError(error: unknown): ApiError {
  const capError = pendingBookingCapError(error);
  if (capError) return new ApiError(409, capError.code, capError.message);
  const priceError = bookingPriceError(error); if (priceError) return new ApiError(priceError.status, priceError.code, priceError.message);
  const raw = error as { message?: string; details?: string; code?: string };
  const message = `${raw?.message || ""} ${raw?.details || ""}`;
  const rules: Array<[string, number, string, string]> = [
    ["BOOKING_RESTRICTED",403,"BOOKING_RESTRICTED","目前暫停線上預約，請重新整理查看到期時間。"],
    // Legacy SQL error also protects administrator revoke/release reason validation.
    ["INVALID_APPEAL_REASON",400,"INVALID_RISK_ACTION_REASON","解除原因請填寫 1–500 字；撤銷備註不得超過 500 字。"],
    ["booking_no_show_policy",400,"INVALID_BOOKING_POLICY","請完整設定計次期間、門檻、限制期限與寬限。"],
    ["INVALID_BOOKING_ID",400,"INVALID_BOOKING_ID","預約識別格式不正確。"],
    ["BOOKING_NO_SHOW_TOO_EARLY",409,"BOOKING_NO_SHOW_TOO_EARLY","超過預約時間與適用寬限後才能標記爽約。"],
    ["BOOKING_NO_SHOW_NOT_ALLOWED",409,"BOOKING_NO_SHOW_NOT_ALLOWED","只有待確認或已確認的一般預約可標記爽約，請重新整理。"],
    ["TECHNICIAN_BOOKING_CONFLICT",409,"BOOKING_TECHNICIAN_UNAVAILABLE","此時段不在技師可服務時間內，請重新選擇。"],
    ["BOOKING_ROSTER_REQUIRED",409,"BOOKING_ROSTER_REQUIRED","預約已改用技師班表，請重新整理再選擇技師。"],
    ["BOOKING_PRIMARY_TECHNICIAN_REQUIRED",409,"BOOKING_PRIMARY_TECHNICIAN_REQUIRED","每筆預約至少要有一位選擇活動專屬技師。"],
    ["BOOKING_TECHNICIAN_REQUIRED",400,"BOOKING_TECHNICIAN_REQUIRED","請選擇技師或現場安排。"],
    ["BOOKING_ROSTER_DISABLED",409,"BOOKING_ROSTER_DISABLED","技師預約規則已更新，請重新開啟登記表單。"],
    ["INVALID_PARTY_SIZE",400,"INVALID_PARTY_SIZE","預約人數超出目前允許範圍。"],
    ["BOOKING_PROFILE_GENDER_MISMATCH",400,"BOOKING_PROFILE_GENDER_MISMATCH","第一位預約人的性別需與客人稱謂一致。"],
    ["BOOKING_ONSITE_UNAVAILABLE",409,"BOOKING_ONSITE_UNAVAILABLE","現場安排條件已變更，請重新整理並選擇可服務的技師。"],
    ["MEMBER_TECHNICIAN_RESTRICTED",409,"MEMBER_TECHNICIAN_RESTRICTED","請選擇商家為你開放的技師。"],
    ["BOOKING_TECHNICIAN_UNAVAILABLE",409,"BOOKING_TECHNICIAN_UNAVAILABLE","此時段不在技師可服務時間內，請重新選擇。"],
    ["BOOKING_NOT_FOUND",404,"BOOKING_NOT_FOUND","找不到這筆預約。"],
    ["BOOKING_UNAVAILABLE",403,"FEATURE_DISABLED","此商家目前未提供預約服務。"],
    ["FRONTDESK_DIRECT_CANCELLATION_DISABLED",409,"CANCELLATION_MODE_CHANGED","商家櫃檯設定已變更，請重新整理後再操作。"],
    ["FRONTDESK_UNAVAILABLE",409,"CANCELLATION_MODE_CHANGED","商家櫃檯設定已變更，請重新整理後再操作。"],
    ["ADMIN_REQUIRED",403,"ADMIN_REQUIRED","目前沒有管理員權限。"],
    ["BUSINESS_FORBIDDEN",403,"BUSINESS_FORBIDDEN","目前沒有此商家的預約審核權限。"],
    ["PHONE_BOOKING_CONFLICT",409,"PHONE_BOOKING_CONFLICT","此時段已有預約，請先取消原預約，或選擇其他時段。"],
    ["ADMIN_WALKIN_NOT_OVERLAPPING",400,"ADMIN_WALKIN_NOT_OVERLAPPING","現場預約開始時間必須位於原預約區間內（含結束時間）。"],
    ["ADMIN_WALKIN_POLICY",400,"ADMIN_WALKIN_POLICY","衝突預約時間或總時長不符合櫃檯設定，請重新整理後再選擇。"],
    ["FRONTDESK_CONFLICT_POLICY",400,"ADMIN_WALKIN_POLICY","衝突預約時間或總時長不符合櫃檯設定，請重新整理後再選擇。"],
    ["ADMIN_WALKIN_REQUEST_CONFLICT",409,"ADMIN_WALKIN_REQUEST_CONFLICT","操作內容已變更，請重新開啟拒絕預約視窗。"],
    ["ADMIN_VACATION_REQUEST_CONFLICT",409,"ADMIN_VACATION_REQUEST_CONFLICT","相同操作編號的休假技師選擇已變更，請重新開啟拒絕視窗。"],
    ["VACATION_TECHNICIANS_REQUIRED",400,"VACATION_TECHNICIANS_REQUIRED","請至少勾選一位休假技師。"],
    ["VACATION_TECHNICIANS_INVALID",409,"VACATION_TECHNICIANS_INVALID","休假技師名單已變更，請重新整理並重新選擇。"],
    ["INVALID_BOOKING_CONTACT",400,"INVALID_BOOKING_CONTACT","客人姓氏為選填，最多 40 字；請選擇稱謂，並確認選填的聯絡電話格式。"],
    ["INVALID_BOOKING_NOTE",400,"INVALID_BOOKING_NOTE","預約說明不得超過 500 字。"],
    ["INVALID_REQUEST_ID",400,"INVALID_REQUEST_ID","操作識別碼不正確，請重新開啟登記預約表單。"],
    ["BOOKING_CONFLICT", 409, "BOOKING_CONFLICT", "預約已被更新，請重新整理後再操作。"],
    ["INVALID_BOOKING_TRANSITION",409,"INVALID_BOOKING_TRANSITION","預約狀態已變更，請重新整理後再操作。"],
    ["MEMBER_BOOKING_EDIT_DISABLED", 409, "MEMBER_BOOKING_EDIT_DISABLED", "商家未開放線上修改預約，請聯絡店家。"],
    ["BOOKING_NOT_EDITABLE", 409, "BOOKING_NOT_EDITABLE", "這筆預約已開始或狀態已變更，無法修改。"],
    ["BOOKING_CANCELLATION_PENDING", 409, "BOOKING_CANCELLATION_PENDING", "這筆預約已有待確認的取消申請，請先完成取消審核後再變更預約。"],
    ["BOOKING_NOT_CANCELLABLE", 409, "BOOKING_NOT_CANCELLABLE", "這筆預約目前無法申請取消。"],
    ["CANCELLATION_NOT_PENDING", 409, "CANCELLATION_NOT_PENDING", "這筆預約目前沒有待確認的取消申請。"],
    ["BOOKING_COMPLETION_REQUIRES_SETTLEMENT", 409, "BOOKING_COMPLETION_CANONICAL_REQUIRED", "完成預約必須使用結算流程。"],
    ["INVALID_BOOKING_BENEFITS", 400, "INVALID_BOOKING_BENEFITS", "選用優惠資料格式不正確。"],
    ["EVENT_TICKET_ALREADY_REGISTERED", 409, "EVENT_TICKET_ALREADY_REGISTERED", "這張活動票券已在一般預約或快照模式登記，不能重複登記。"],
    ["POINT_TICKET_DAILY_LIMIT_REACHED",409,"POINT_TICKET_DAILY_LIMIT_REACHED","當日集點卡票券已達上限，請減少勾選。"],
    ["EVENT_TICKET_DAILY_LIMIT_REACHED",409,"EVENT_TICKET_DAILY_LIMIT_REACHED","這個預約日期的票卷已達每日上限，請減少勾選或改選日期。"],
    ["POINT_TICKET_SELECTION_LIMIT_EXCEEDED",409,"POINT_TICKET_SELECTION_LIMIT_EXCEEDED","已達集點卡每日票券上限，請減少勾選。"],
    ["BOOKING_BENEFIT_NOT_AVAILABLE", 409, "BOOKING_BENEFIT_NOT_AVAILABLE", "其中一項優惠目前已不可使用，請重新整理後再選擇。"],
    ["BOOKING_BENEFIT_LOCATION_REQUIRED", 409, "BOOKING_BENEFIT_LOCATION_REQUIRED", "其中一張票券需要定位核銷，無法綁定至預約自動核銷。"],
    ["BOOKING_REDEEMED_BENEFIT_SERVICE_REQUIRED",409,"BOOKING_REDEEMED_BENEFIT_SERVICE_REQUIRED","已核銷票券所需的服務項目不能移除。"],
    ["BOOKING_BENEFIT_SERVICE_REQUIRED", 409, "BOOKING_BENEFIT_SERVICE_REQUIRED", "所選票券需要預約指定項目，請確認本次預約項目後再試。"],
    ["booking_benefit_selections_one_pending_ticket_idx", 409, "BOOKING_BENEFIT_ALREADY_RESERVED", "其中一張票券已被另一筆預約選用，請重新整理後再選擇。"],
    ["POINT_TICKET_INSUFFICIENT_POINTS", 409, "POINT_TICKET_INSUFFICIENT_POINTS", "集點卡點數不足，請取消部分票券後再預約。"],
    ["BOOKING_HOLIDAY", 409, "BOOKING_HOLIDAY", "這一天為休假日，請選擇其他日期。"],
    ["BOOKING_SLOT_TAKEN", 409, "BOOKING_SLOT_TAKEN", "這段時間剛剛已被其他會員預約，請選擇其他時間。"],
    ["BOOKING_TOO_EARLY", 409, "BOOKING_TOO_EARLY", "尚未符合提前預約天數，請選擇較晚的日期。"],
    ["BOOKING_TOO_FAR", 409, "BOOKING_TOO_FAR", "此日期超過可預約範圍，請選擇較近的日期。"],
    ["BOOKING_TIME_PASSED", 409, "BOOKING_TIME_PASSED", "這個預約時間已經過了，請重新選擇。"],
    ["BOOKING_SERVICE_DISABLED", 409, "BOOKING_SERVICE_DISABLED", "其中一個預約項目目前未開放。"],
    ["BOOKING_ADD_ON_REQUIRES_COMPANION", 400, "BOOKING_ADD_ON_REQUIRES_COMPANION", "加購項目不能單獨預約，請至少再選擇一個一般項目。"],
    ["BOOKING_SERVICE_NOT_FOUND", 404, "BOOKING_SERVICE_NOT_FOUND", "找不到其中一個預約項目。"],
    ["BOOKING_SETTINGS_MISSING", 503, "BOOKING_SETTINGS_MISSING", "預約共用設定尚未完成。"],
    ["BOOKING_SETTINGS_CONFLICT", 409, "CONFLICT", "預約共用設定已被其他操作更新，請重新整理後再試。"],
    ["BOOKING_SERVICE_TYPE_IN_USE", 409, "BOOKING_SERVICE_TYPE_IN_USE", "仍有預約項目使用這個項目類型，請先調整項目後再移除。"],
    ["BOOKING_SERVICE_TYPE_REQUIRED", 400, "BOOKING_SERVICE_TYPE_REQUIRED", "請先在預約共用設定建立並選擇項目類型。"],
    ["BOOKING_SERVICE_TYPE_INVALID", 400, "BOOKING_SERVICE_TYPE_INVALID", "所選項目類型不在預約共用設定中，請重新選擇。"],
    ["INVALID_SERVICE_TYPES", 400, "INVALID_SERVICE_TYPES", "項目類型設定格式不正確。"],
    ["DUPLICATE_SERVICE_TYPE", 400, "DUPLICATE_SERVICE_TYPE", "項目類型不可重複。"],
    ["INVALID_BOOKING_ITEMS", 400, "INVALID_BOOKING_ITEMS", "請至少選擇一個預約項目。"],
    ["INVALID_BOOKING_QUANTITY", 400, "INVALID_BOOKING_QUANTITY", "每個預約項目的數量只能選擇 1 或 2。"],
    ["PHONE_BOOKING_DUPLICATE_SERVICE_TYPE", 400, "PHONE_BOOKING_DUPLICATE_SERVICE_TYPE", "相同類型的服務只能選一項，請先移除原項目。"],
    ["PHONE_BOOKING_SINGLE_SERVICE_QUANTITY", 400, "PHONE_BOOKING_SINGLE_SERVICE_QUANTITY", "登記預約每個項目限選一份。"],
    ["DUPLICATE_BOOKING_SERVICE", 400, "DUPLICATE_BOOKING_SERVICE", "同一個預約項目只能選擇一次，請用數量調整。"],
    ["INVALID_BOOKING_DURATION", 400, "INVALID_BOOKING_DURATION", "預約服務總時間不正確。"],
    ["INVALID_BOOKING_SLOT", 400, "INVALID_BOOKING_SLOT", "這段預約時間超出管理員上班時間。"],
    ["REQUEST_ID_CONFLICT", 409, "REQUEST_ID_CONFLICT", "操作識別碼衝突，請重新操作。"],
    ["INVALID_BOOKING_REMINDER", 400, "INVALID_BOOKING_REMINDER", "請選擇預約前 1–24 小時提醒。"],
    ["REMINDER_TIME_PASSED", 409, "REMINDER_TIME_PASSED", "這個提醒時間已過，請調整提醒時間或關閉提醒。"],
    ["BOOKING_REMINDER_OWNER_MISMATCH", 403, "BOOKING_REMINDER_OWNER_MISMATCH", "無法修改不屬於你的預約。"],
    ["MEMBERSHIP_REQUIRED", 403, "MEMBERSHIP_REQUIRED", "請先加入會員並完成會員資料後再使用預約功能。"],
    ["MEMBER_DISABLED", 403, "MEMBER_DISABLED", "此會員目前已停用，無法預約。"],
    ["MEMBER_NOT_FOUND", 403, "MEMBERSHIP_REQUIRED", "請先加入會員並完成會員資料後再使用預約功能。"],
  ];
  for (const [needle, status, code, userMessage] of rules) {
    if (message.includes(needle)) return new ApiError(status, code, userMessage);
  }
  if (raw?.code === "23P01" || raw?.code === "23505") {
    return new ApiError(409, "BOOKING_SLOT_TAKEN", "這段時間已被預約，請選擇其他時間。");
  }
  return new ApiError(500, "DATABASE_ERROR", "目前無法確認預約操作結果，請先查看紀錄，避免重複操作。");
}

function dbClient(body: Record<string, any> = {}): SupabaseClient {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "服務尚未完成設定，請聯絡管理員。");
  return withBookingPrices(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...bookingPriceOptions(body) }), body);
}

function channelIdFor(clientType: ClientType): string {
  const envName = clientType === "admin" ? "LINE_ADMIN_CHANNEL_ID" : "LINE_MEMBER_CHANNEL_ID";
  const fallback = clientType === "admin" ? "2010791619" : "2010787602";
  const value = env(envName) || fallback;
  if (!/^\d{5,30}$/.test(value)) throw new ApiError(503, "AUTH_CONFIG_MISSING", "LINE 驗證設定尚未完成。");
  return value;
}

async function verifyLineIdToken(idToken: string, clientType: ClientType): Promise<Identity> {
  return await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: channelIdFor(clientType),
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  }) as Identity;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function consumeRateLimit(supabase: SupabaseClient, identity: Identity, action: string): Promise<void> {
  const { data, error } = await supabase.rpc("consume_api_rate_limit", {
    p_principal_hash: await sha256(identity.lineUserId),
    p_is_write: WRITE_ACTIONS.has(action),
    p_cost: 1,
    p_read_limit: READ_LIMIT,
    p_write_limit: WRITE_LIMIT,
  });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。");
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。");
}

async function requireJoinedMember(supabase: SupabaseClient, identity: Identity): Promise<any> {
  const result = await supabase.from("members").select("*").eq("line_user_id", identity.lineUserId).maybeSingle();
  if (result.error) throw mapDatabaseError(result.error);
  const member = result.data;
  if (!member || member.membership_status !== "active") {
    throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先加入會員並完成會員資料後再使用預約功能。");
  }
  if (member.status !== "active") throw new ApiError(403, "MEMBER_DISABLED", "此會員目前已停用，無法預約。");
  if (!(await hasCurrentTermsConsent(supabase, member.id))) throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先至會員卡同意新版條款。");
  return member;
}

async function authorizeAdmin(supabase: SupabaseClient, identity: Identity): Promise<any> {
  return await requireActiveAdminContract({
    supabase,
    identity,
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  });
}

function asText(value: unknown, max = 1000): string {
  return String(value ?? "").trim().slice(0, max);
}

function requireUuid(value: unknown, label: string): string {
  const text = asText(value, 60);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) {
    throw new ApiError(400, "INVALID_INPUT", `${label}格式不正確。`);
  }
  return text;
}

function requireDate(value: unknown): string {
  const text = asText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(Date.parse(`${text}T00:00:00Z`))) {
    throw new ApiError(400, "INVALID_DATE", "請選擇正確的預約日期。");
  }
  return text;
}

function normalizeTime(value: unknown): string {
  const text = asText(value, 8);
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (!match) throw new ApiError(400, "INVALID_TIME", "時間格式不正確。");
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute > 59 || minute % 5 !== 0 || (text.length === 8 && !text.endsWith(":00"))) throw new ApiError(400, "INVALID_TIME", "時間必須以 5 分鐘為起始邊界。");
  return `${match[1]}:${match[2]}`;
}

function timeToMinutes(value: string): number {
  const [hour, minute] = String(value || "").slice(0, 5).split(":").map(Number);
  return hour * 60 + minute;
}

function minutesToTime(value: number): string {
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function taipeiDate(): string {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date()).forEach((part) => { if (part.type !== "literal") parts[part.type] = part.value; });
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function taipeiMinutes(): number {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).forEach((part) => { if (part.type !== "literal") parts[part.type] = part.value; });
  return Number(parts.hour || 0) * 60 + Number(parts.minute || 0);
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function normalizeServiceTypes(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) {
    throw new ApiError(400, "INVALID_SERVICE_TYPES", "項目類型必須是最多 50 筆的清單。");
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const raw of value) {
    const name = String(raw ?? "").trim();
    if (!name || name.length > 80) {
      throw new ApiError(400, "INVALID_SERVICE_TYPES", "每個項目類型必須是 1–80 字。");
    }
    const key = name.toLocaleLowerCase("zh-Hant-TW");
    if (seen.has(key)) throw new ApiError(400, "DUPLICATE_SERVICE_TYPE", `項目類型「${name}」重複。`);
    seen.add(key);
    result.push(name);
  }
  return result;
}

function legacyServiceType(description: unknown): string {
  const text = String(description ?? "").trim();
  return text.startsWith(TYPE_PREFIX) ? text.slice(TYPE_PREFIX.length).trim() : "";
}

function settingsClient(row: any): Json {
  return {
    technicianHoursEnabled: row?.technician_hours_enabled === true,
    workStartTime: String(row?.work_start_time || "09:00:00").slice(0, 5),
    workEndTime: String(row?.work_end_time || "17:00:00").slice(0, 5),
    allowEndOverrun: row?.allow_end_overrun === true,
    maxEndOverrunMinutes: Number(row?.max_end_overrun_minutes ?? 0),
    slotIntervalMinutes: Number(row?.slot_interval_minutes || 30),
    slotBufferMinutes: Number(row?.slot_buffer_minutes ?? 0),
    minAdvanceDays: Number(row?.min_advance_days || 0),
    maxAdvanceDays: Number(row?.max_advance_days || 0),
    maxAdvanceMonths: row?.max_advance_months ?? null,
    latestBookingDate: row ? bookingHorizonEnd(memberBookingToday(row), Number(row.max_advance_days || 0), row.max_advance_months) || null : null,
    phoneBookingNumber: String(row?.phone_booking_number || ""),
    bookingNotice: String(row?.booking_notice ?? ""),
    allowMemberBookingEdit: row?.allow_member_booking_edit !== false,
    bookingReceiptReviewEnabled: row?.booking_receipt_review_enabled !== false,
    onsiteEditMessage: String(row?.onsite_edit_message || "此預約已超過線上可修改時間，請至現場洽詢修改預約。"),
    updatedAt: row?.updated_at || null,
  };
}

function serviceClient(row: any): Json {
  return {
    serviceId: row.id,
    title: row.title,
    description: row.description || "",
    serviceType: row.service_type || "",
    durationMinutes: Number(row.duration_minutes || 30),
    priceAmount: Number(row.price_amount || 0), priceVersion: row.price_version || null, nextPriceAt: row.next_price_at || null,
    requiresCompanionService: Boolean(row.requires_companion_service),
    ...(typeof row.counts_toward_membership === "boolean" ? {countsTowardMembership:row.counts_toward_membership} : {}),
    ...(typeof row.female_requires_female_technician === "boolean" ? {femaleRequiresFemaleTechnician:row.female_requires_female_technician} : {}),
    isActive: Boolean(row.is_active),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function itemClient(row: any): Json {
  const quantity = Number(row.quantity || 1);
  const unitPriceAmount = Number(row.unit_price_amount || 0);
  return {
    serviceId: row.service_id,
    serviceTitle: row.service_title || "預約項目",
    ...(row.service_id === STORE_SERVICE_ID ? {storeServiceName:displayStoreServiceName(row.service_title)} : {}),
    serviceType: String(row.service_type || ""),
    countsTowardMembership: Boolean(row.counts_toward_membership),
    unitDurationMinutes: Number(row.unit_duration_minutes || 0),
    unitPriceAmount,
    quantity,
    subtotalMinutes: Number(row.unit_duration_minutes || 0) * quantity,
    subtotalAmount: unitPriceAmount * quantity,
  };
}

function benefitClient(row: any): Json {
  return {
    kind: row.benefit_kind,
    id: row.benefit_ref,
    title: row.title_snapshot || "可用權益",
    status: row.status || "pending", cancellationReason: row.result?.cancellationReason || "",
    redeemedAt: row.redeemed_at || null,
  };
}

function normalizeBookingBenefits(value: unknown): Json[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 20) throw new ApiError(400, "INVALID_BOOKING_BENEFITS", "選用優惠資料格式不正確。");
  const seen = new Set<string>();
  return value.map((raw) => {
    const item = raw && typeof raw === "object" ? raw as Json : {};
    const kind = asText(item.kind, 20).toLowerCase();
    const id = asText(item.id, 160);
    const key = `${kind}:${id}`;
    if (!["points","event"].includes(kind) || !id || seen.has(key)) {
      throw new ApiError(400, "INVALID_BOOKING_BENEFITS", "選用優惠資料格式不正確。");
    }
    seen.add(key);
    return { kind, id };
  });
}

async function validateBookingBenefitSelectionLimit(supabase: SupabaseClient, value: unknown): Promise<Json[]> {
  const benefits = normalizeBookingBenefits(value);
  const eventCount = benefits.filter((item) => item.kind === "event").length;
  const pointCount = benefits.filter((item) => item.kind === "points").length;
  if (!eventCount && !pointCount) return benefits;

  const [eventSetting, pointSetting] = await Promise.all([
    eventCount
      ? supabase.from("event_ticket_settings")
          .select("max_tickets_per_day")
          .eq("id", 1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    pointCount
      ? supabase.from("point_card_settings")
          .select("max_tickets_per_redemption")
          .eq("id", 1)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (eventSetting.error) throw mapDatabaseError(eventSetting.error);
  if (pointSetting.error) throw mapDatabaseError(pointSetting.error);

  const rawEventLimit = Number(eventSetting.data?.max_tickets_per_day ?? 1);
  const maxTicketsPerDay = Number.isInteger(rawEventLimit) && rawEventLimit >= 0 && rawEventLimit <= 50 ? rawEventLimit : 1;
  const rawPointLimit = Number(pointSetting.data?.max_tickets_per_redemption ?? 1);
  const maxPointTicketsPerRedemption = Number.isInteger(rawPointLimit) && rawPointLimit >= 0 && rawPointLimit <= 50 ? rawPointLimit : 1;

  // The write transaction also checks the member-specific category caps.
  if (maxTicketsPerDay > 0 && eventCount > maxTicketsPerDay) {
    throw new ApiError(409, "EVENT_TICKET_SELECTION_LIMIT_EXCEEDED", `活動票券每日最多可選 ${maxTicketsPerDay} 張。`);
  }
  if (maxPointTicketsPerRedemption > 0 && pointCount > maxPointTicketsPerRedemption) {
    throw new ApiError(409, "POINT_TICKET_SELECTION_LIMIT_EXCEEDED", `集點卡票券每日最多可選 ${maxPointTicketsPerRedemption} 張。`);
  }
  return benefits;
}

function normalizeMemberReminder(body: Json) {
  const reminder = normalizeBookingReminder(body);
  if (!reminder) throw new ApiError(400, "INVALID_BOOKING_REMINDER", "請選擇預約前 1–24 小時提醒。");
  return reminder;
}

function bookingClient(row: any, items: any[] = [], benefits: any[] = [], frontdeskReplacement = false): Json {
  const member = row.members || row.member || null;
  const mappedItems = items.map(itemClient);
  return {
    bookingId: row.id,
    requestId: row.request_id,
    technicianId: row.technician_id || "",
    serviceId: row.service_id,
    serviceTitle: mappedItems.length ? mappedItems.map((item: any) => item.serviceTitle).join(" + ") : "預約項目",
    items: mappedItems,
    benefits: benefits.map(benefitClient),
    totalDurationMinutes: Number(row.total_duration_minutes || 30),
    totalAmount: mappedItems.reduce((sum, item: any) => sum + Number(item.subtotalAmount || 0), 0),
    memberId: row.member_id,
    bookingSource: !row.member_id && String(row.request_id || "").startsWith("PHONE-") ? "phone" : "member",
    frontdeskReplacement, // Verified from paired frontdesk audit events, not user-controlled notes alone.
    memberDisplayName: frontdeskReplacement ? "櫃檯人員預約" : member?.display_name || "",
    memberCode: frontdeskReplacement ? "" : member?.member_code || "",
    bookingDate: row.booking_date,
    startTime: String(row.start_time || "").slice(0, 5),
    endTime: String(row.end_time || "").slice(0, 5),
    startAt: localTimestamp(row.start_at),
    endAt: localTimestamp(row.end_at),
    status: row.status,
    memberNote: row.member_note || "",
    reminderEnabled: row.reminder_enabled === true,
    reminderLeadHours: row.reminder_lead_hours ?? null,
    reminderTime: String(row.reminder_time || "18:00:00").slice(0, 5),
    adminNote: row.admin_note || "",
    rejectionReason: row.rejection_reason_id || row.rejection_reason || null,
    rejectionReasonLabel: row.rejection_reason_label || null,
    rejectionMemberDescription: row.rejection_member_description || null,
    completedAt: row.completed_at || null,
    receiptSubmissionId:row.receipt_submission_id || null,
    noShowAt:row.no_show_at || null,
    confirmedAt: row.confirmed_at,
    rejectedAt: row.rejected_at,
    cancelledAt: row.cancelled_at,
    cancellationRequestedAt: row.cancellation_requested_at || null,
    cancellationReviewedAt: row.cancellation_reviewed_at || null,
    cancellationDecision: row.cancellation_decision || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Match the same durable audit pair as the desk/technician SQL projections.
// Changing presentation, scheduling fields or notes does not change origin.
async function hydrateBookings(supabase: SupabaseClient, rows: any[]): Promise<Json[]> {
  if (!rows.length) return [];
  const bookingIds = rows.map((row) => row.id);
  const [itemResult, benefitResult, verified] = await Promise.all([
    supabase.from("booking_items")
      .select("booking_id,service_id,service_title,service_type,counts_toward_membership,unit_duration_minutes,unit_price_amount,quantity")
      .in("booking_id", bookingIds)
      .order("created_at", { ascending: true }),
    supabase.from("booking_benefit_selections")
      .select("booking_id,benefit_kind,benefit_ref,title_snapshot,status,redeemed_at,selected_at,result")
      .in("booking_id", bookingIds)
      .order("selected_at", { ascending: true }),
    verifiedFrontdeskReplacements(supabase, rows, mapDatabaseError),
  ]);
  if (itemResult.error) throw mapDatabaseError(itemResult.error);
  if (benefitResult.error) throw mapDatabaseError(benefitResult.error);
  const grouped = new Map<string, any[]>();
  const benefitGrouped = new Map<string, any[]>();
  for (const item of itemResult.data || []) {
    const values = grouped.get(item.booking_id) || [];
    values.push(item);
    grouped.set(item.booking_id, values);
  }
  for (const benefit of benefitResult.data || []) {
    if (!["points","event"].includes(String(benefit.benefit_kind || ""))) continue;
    const values = benefitGrouped.get(benefit.booking_id) || [];
    values.push(benefit);
    benefitGrouped.set(benefit.booking_id, values);
  }
  return rows.map((row) => bookingClient(row, grouped.get(row.id) || [],
    benefitGrouped.get(row.id) || [], verified.has(String(row.id))));
}

async function bookingSettings(supabase: SupabaseClient): Promise<any> {
  const result = await supabase.from("booking_settings").select("*").eq("id", 1).maybeSingle();
  if (result.error) throw mapDatabaseError(result.error);
  if (!result.data) throw new ApiError(503, "BOOKING_SETTINGS_MISSING", "預約共用設定尚未完成。");
  return result.data;
}

async function bookingTierPrivileges(supabase: SupabaseClient, member: any): Promise<any> {
  // Disabled tiers use merchant booking limits, not previously stored per-rank privileges.
  if (businessContext()?.entitlements?.membershipTierEnabled === false || !member?.id) return {};
  const response = await supabase.rpc("member_booking_tier_privileges", { p_member_id: member.id });
  if (response.error) throw mapDatabaseError(response.error);
  return response.data && typeof response.data === "object" ? response.data : {};
}

async function memberBookingSettings(supabase: SupabaseClient, member: any): Promise<{settings:any;privileges:any}> {
  const [settings, privileges] = await Promise.all([bookingSettings(supabase), bookingTierPrivileges(supabase, member)]);
  const tierDays = Number(privileges.maxOnlineBookingDays || 0);
  const effective=typeof member?.booking_require_primary_technician==='boolean'?memberBookingPrimarySettings(settings,member):settings;
  return {settings: {...effective, ...(tierDays > 0 ? {max_advance_days:tierDays} : {}), ...(privileges.minOnlineBookingDays != null ? {min_advance_days:Number(privileges.minOnlineBookingDays)} : {})}, privileges};
}

function memberBookingToday(settings: any): string {
  const civil = taipeiDate();
  return settings?.technician_hours_enabled === true
    ? civil : currentBusinessDate(civil, taipeiMinutes(), settings.work_start_time, settings.work_end_time);
}

function assertBookingDateWindow(date: string, settings: any): void {
  const today = memberBookingToday(settings);
  const earliestBookingDate = addDays(today, Number(settings?.min_advance_days || 0));
  const maxAdvanceDays = Number(settings?.max_advance_days || 0);
  const latestBookingDate = bookingHorizonEnd(today, maxAdvanceDays, settings.max_advance_months);
  if (date < earliestBookingDate) throw new ApiError(409, "BOOKING_TOO_EARLY", "尚未符合提前預約天數，請選擇較晚的日期。");
  if (latestBookingDate && date > latestBookingDate) throw new ApiError(409, "BOOKING_TOO_FAR", "此日期超過可預約範圍，請選擇較近的日期。");
}

function assertOriginalBookingOnlineEditable(original: any, settings: any): void {
  if (settings.allow_member_booking_edit === false) throw new ApiError(409, "MEMBER_BOOKING_EDIT_DISABLED", "商家未開放線上修改預約，請聯絡店家。");
  if (!['pending', 'confirmed'].includes(String(original?.status || ''))
      || (original.cancellation_requested_at && !original.cancellation_reviewed_at)) {
    throw new ApiError(409, "BOOKING_NOT_EDITABLE", "此預約目前無法修改。");
  }
  // An existing legacy reservation retains its original commercial day.
  const today = original.roster_civil_date === true ? taipeiDate()
    : currentBusinessDate(taipeiDate(), taipeiMinutes(), settings.work_start_time, settings.work_end_time);
  const earliest = addDays(today, Number(settings.min_advance_days || 0));
  const startsAt = Date.parse(original.roster_civil_date === true || settings.technician_hours_enabled === true
    ? localTimestamp(original.start_at) : String(original.start_at || ''));
  if (String(original.booking_date || '') < earliest || !Number.isFinite(startsAt) || startsAt <= Date.now()) {
    throw new ApiError(409, "BOOKING_ONSITE_EDIT_REQUIRED",
      String(settings.onsite_edit_message || '此預約已超過線上可修改時間，請至現場洽詢修改預約。'));
  }
}

async function bookingServiceTypes(supabase: SupabaseClient): Promise<string[]> {
  const result = await supabase.from("booking_service_types")
    .select("name")
    .order("sort_order", { ascending: true })
    .order("created_at", { ascending: true });
  if (result.error) throw mapDatabaseError(result.error);
  return (result.data || []).map((row: any) => String(row.name || "").trim()).filter(Boolean);
}

async function activeServices(supabase: SupabaseClient): Promise<any[]> {
  const result = await supabase.from("booking_services").select("*").eq("is_active", true).order("created_at", { ascending: true });
  if (result.error) throw mapDatabaseError(result.error);
  return result.data || [];
}

async function isActiveBookingHoliday(supabase: SupabaseClient, date: string): Promise<boolean> {
  const result = await readActiveBookingHoliday(supabase, date);
  if (result.error) throw mapDatabaseError(result.error);
  return Boolean(result.data?.length);
}

async function bookingServiceTypeRewards(supabase: SupabaseClient): Promise<Json[]> {
  const [rewardResult, typeResult, cardResult] = await Promise.all([
    supabase.from("booking_service_type_rewards").select("service_type_id,point_card_id,minutes_per_point"),
    supabase.from("booking_service_types").select("id,name"),
    supabase.from("point_cards").select("id,title,status,expiry_mode,expires_on"),
  ]);
  if (rewardResult.error) throw mapDatabaseError(rewardResult.error);
  if (typeResult.error) throw mapDatabaseError(typeResult.error);
  if (cardResult.error) throw mapDatabaseError(cardResult.error);

  const typeNames = new Map((typeResult.data || []).map((row: any) => [String(row.id), String(row.name || "").trim()]));
  const cards = new Map((cardResult.data || []).map((row: any) => [String(row.id), row]));
  const today = taipeiDate();
  return (rewardResult.data || []).map((row: any) => {
    const card: any = cards.get(String(row.point_card_id));
    const unlimited = card?.expiry_mode === "unlimited";
    const expiresOn = typeof card?.expires_on === "string" ? card.expires_on : "";
    const rewardAvailable = card?.status === "active" && (unlimited ||
      (card?.expiry_mode === "date" && /^\d{4}-\d{2}-\d{2}$/.test(expiresOn) && expiresOn >= today));
    return {
      serviceType: typeNames.get(String(row.service_type_id)) || "",
      pointCardId: String(row.point_card_id || ""),
      pointCardTitle: String(card?.title || "").trim(),
      minutesPerPoint: Number(row.minutes_per_point || 0),
      rewardAvailable,
      rewardExpiresOn: unlimited ? null : (expiresOn || null),
    };
  }).filter((row: any) => row.serviceType && row.pointCardId && row.pointCardTitle && Number.isInteger(row.minutesPerPoint) && row.minutesPerPoint > 0);
}

async function normalizeRequestedItems(supabase: SupabaseClient, body: Json): Promise<RequestedItem[]> {
  const rawItems = Array.isArray(body.items) && body.items.length
    ? body.items
    : body.serviceId ? [{ serviceId: body.serviceId, quantity: 1 }] : [];
  if (!rawItems.length || rawItems.length > 20) throw new ApiError(400, "INVALID_BOOKING_ITEMS", "請至少選擇一個預約項目。");

  const seen = new Set<string>();
  const requested: Array<{ serviceId: string; quantity: number }> = [];
  for (const raw of rawItems) {
    const item = raw && typeof raw === "object" ? raw as Json : {};
    const serviceId = requireUuid(item.serviceId, "預約項目");
    const quantity = Number(item.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 2) {
      throw new ApiError(400, "INVALID_BOOKING_QUANTITY", "每個預約項目的數量只能選擇 1 或 2。");
    }
    if (seen.has(serviceId)) throw new ApiError(400, "DUPLICATE_BOOKING_SERVICE", "同一個預約項目只能選擇一次，請用數量調整。");
    seen.add(serviceId);
    requested.push({ serviceId, quantity });
  }

  const serviceResult = await supabase.from("booking_services").select("*").in("id", requested.map((item) => item.serviceId));
  if (serviceResult.error) throw mapDatabaseError(serviceResult.error);
  const serviceById = new Map((serviceResult.data || []).map((service: any) => [String(service.id), service]));
  const normalized: RequestedItem[] = requested.map(({ serviceId, quantity }) => {
    const service = serviceById.get(serviceId);
    if (!service) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "找不到其中一個預約項目。");
    if (!service.is_active) throw new ApiError(409, "BOOKING_SERVICE_DISABLED", "其中一個預約項目目前未開放。");
    return { serviceId, quantity, service };
  });
  const visibleItems = normalized.filter((item) => item.serviceId !== STORE_SERVICE_ID);
  if (visibleItems.some((item) => Boolean(item.service.requires_companion_service))
      && !visibleItems.some((item) => !Boolean(item.service.requires_companion_service))) {
    throw new ApiError(400, "BOOKING_ADD_ON_REQUIRES_COMPANION", "加購項目不能單獨預約，請至少再選擇一個一般項目。");
  }
  return normalized;
}

// The old single-person endpoint has no participant-gender field. Keep
// existing verified self-profile clients working, without allowing a
// genderless booking through this alternate write path.
function assertLegacyMemberGender(member:any) {
  if (member && !["mr","ms"].includes(String(member.salutation || "").toLowerCase())) {
    throw new ApiError(400,"BOOKING_PARTICIPANT_GENDER_REQUIRED","請重新開啟預約頁並選擇預約人性別。");
  }
}

function totalDuration(items: RequestedItem[]): number {
  return items.reduce((sum, item) => sum + Number(item.service.duration_minutes || 0) * item.quantity, 0);
}

function totalAmount(items: RequestedItem[]): number {
  return items.reduce((sum, item) => sum + Number(item.service.price_amount || 0) * item.quantity, 0);
}

function legacyRosterParticipant(items: RequestedItem[], settings: any, member: any) {
  const visible = items.filter(item => item.serviceId !== STORE_SERVICE_ID);
  if (!visible.length || items.some(item => item.serviceId === STORE_SERVICE_ID && item.quantity !== 1)) {
    throw new ApiError(400, "INVALID_BOOKING_ITEMS", "請至少選擇一個預約項目；店內服務由系統自動加入。");
  }
  const technicianId = settings.require_primary_technician === false ? null : settings.primary_technician_id;
  if (settings.require_primary_technician !== false && !technicianId) {
    throw new ApiError(409, "BOOKING_PRIMARY_TECHNICIAN_MISSING", "管理端尚未設定活動專屬技師。");
  }
  const salutation = String(member?.salutation || "").toLowerCase();
  const participant={technicianId,gender:salutation==="mr"?"male":salutation==="ms"?"female":"",
    items:visible.map(({serviceId,quantity})=>({serviceId,quantity}))};
  const violation=memberOnsiteViolation(participant,visible.map(item=>item.service),settings.allow_member_onsite_female,settings.allow_member_onsite_general);
  if (violation) throw new ApiError(409,violation.code,violation.message);
  return participant;
}

async function generateSlots(supabase: SupabaseClient, body: Json, member: any, adminPhone = false, knownSettings?: any): Promise<Json> {
  const date = requireDate(body.bookingDate);
  const items = await normalizeRequestedItems(supabase, body);
  if (adminPhone) {
    if (items.some(item => item.serviceId !== STORE_SERVICE_ID && item.quantity !== 1)) {
      throw new ApiError(400, "PHONE_BOOKING_SINGLE_SERVICE_QUANTITY", "登記預約每個項目限選一份。");
    }
  }
  assertLegacyMemberGender(member);
  const settings = knownSettings ?? (await memberBookingSettings(supabase, member)).settings;
  if (member?.booking_allowed_technician_ids != null &&
      !memberTechnicianAllowed(memberTechnicianIds(member), settings.require_primary_technician === false ? null : settings.primary_technician_id)) {
    throw new ApiError(409,"MEMBER_TECHNICIAN_RESTRICTED","請重新開啟預約頁，選擇商家為你開放的技師。");
  }
  const useRoster = Boolean(member && settings.technician_hours_enabled === true);
  if (useRoster && !items.some(item => item.serviceId === STORE_SERVICE_ID)) {
    const store = await supabase.from("booking_services").select("*").eq("id", STORE_SERVICE_ID).maybeSingle();
    if (store.error) throw mapDatabaseError(store.error);
    if (!store.data?.is_active) throw new ApiError(409, "BOOKING_SERVICE_DISABLED", "店內服務目前未開放。");
    items.push({serviceId: STORE_SERVICE_ID, quantity: 1, service: store.data});
  }
  const duration = totalDuration(items);
  const storeServiceMinutes = Number(items.find((item) => item.serviceId === STORE_SERVICE_ID)?.service?.duration_minutes ?? 0);
  if (duration < 1 || duration > 1440) throw new ApiError(400, "INVALID_BOOKING_DURATION", "預約服務總時間不正確。");

  const today = useRoster ? memberBookingToday(settings)
    : currentBusinessDate(taipeiDate(), taipeiMinutes(), settings.work_start_time, settings.work_end_time);
  const earliestBookingDate = addDays(today, Number(settings.min_advance_days || 0));
  const maxAdvanceDays = Number(settings.max_advance_days || 0);
  const latestBookingDate = bookingHorizonEnd(today, maxAdvanceDays, settings.max_advance_months);
  if (date < earliestBookingDate || (latestBookingDate && date > latestBookingDate)) {
    return {
      serverNow: new Date().toISOString(),
      settings: settingsClient(settings),
      totalDurationMinutes: duration,
      storeServiceMinutes,
      totalAmount: totalAmount(items),
      earliestBookingDate,
      latestBookingDate: latestBookingDate || null,
      slots: [],
    };
  }
  if (await isActiveBookingHoliday(supabase, date)) {
    return {
      serverNow: new Date().toISOString(),
      settings: settingsClient(settings),
      totalDurationMinutes: duration,
      storeServiceMinutes,
      totalAmount: totalAmount(items),
      earliestBookingDate,
      latestBookingDate: latestBookingDate || null,
      holidayBlocked: true,
      slots: [],
    };
  }

  let excludedId = "";
  if (body.bookingId) {
    excludedId = requireUuid(body.bookingId, "預約");
    const owned = await supabase.from("bookings").select("id,status").eq("id", excludedId).eq("member_id", member.id).maybeSingle();
    if (owned.error) throw mapDatabaseError(owned.error);
    if (!owned.data || !["pending", "confirmed"].includes(owned.data.status)) throw new ApiError(409, "BOOKING_NOT_EDITABLE", "找不到可修改的預約。");
  }
  const slotBufferMinutes = member ? Number(settings.slot_buffer_minutes ?? 0) : 0; // Admin phone availability stays unchanged.
  if (useRoster) {
    const one = legacyRosterParticipant(items, settings, member);
    const active = member && businessContext()
      ? await supabase.rpc("platform_member_booking_active_technicians")
      : await supabase.from("booking_technicians").select("id,gender,allowed_service_ids").eq("is_active", true);
    if (active.error) throw mapDatabaseError(active.error);
    const slots = await readBookingRosterSlots(supabase, {
      cfg: settings, duration, primaryId: one.technicianId, activeTechnicians: active.data || [],
      staffParticipants: [{...one, durationMinutes: duration - storeServiceMinutes,
        services: items.filter(item => item.serviceId !== STORE_SERVICE_ID).map(item => item.service)}],
    }, date, excludedId, slotBufferMinutes, SLOT_START_INTERVAL_MINUTES, ApiError, mapDatabaseError);
    return { serverNow:new Date().toISOString(), settings:settingsClient(settings), totalDurationMinutes:duration,
      storeServiceMinutes, totalAmount:totalAmount(items), earliestBookingDate, latestBookingDate:latestBookingDate || null, slots };
  }
  const occupiedPaddingDays = occupiedDatePaddingDays(slotBufferMinutes);
  const legacyPrimary = member && businessContext() && settings.require_primary_technician === true
    ? String(settings.primary_technician_id || "") : "";
  const [bookings, roster] = await Promise.all([
    supabase.from("bookings").select("id,start_at,end_at")
      .gte("booking_date", addDays(date, -occupiedPaddingDays)).lte("booking_date", addDays(date, occupiedPaddingDays))
      .in("status", ["pending", "confirmed"]),
    legacyPrimary ? supabase.rpc("platform_member_booking_active_technicians") : null,
  ]);
  if (bookings.error) throw mapDatabaseError(bookings.error);
  if (roster?.error) throw mapDatabaseError(roster.error);
  if (roster && !(roster.data || []).some((row: any) => row.id === legacyPrimary)) {
    return { serverNow:new Date().toISOString(), settings:settingsClient(settings), totalDurationMinutes:duration,
      storeServiceMinutes, totalAmount:totalAmount(items), earliestBookingDate, latestBookingDate:latestBookingDate || null, slots:[] };
  }
  const occupied = (bookings.data || []).filter((row: any) => row.id !== excludedId).map(occupiedRange);
  const workStart = timeToMinutes(settings.work_start_time);
  const workEnd = workWindow(settings.work_start_time, settings.work_end_time).end;
  const interval = Number(settings.slot_interval_minutes || SLOT_START_INTERVAL_MINUTES);
  const slots: Json[] = [];
  for (let cursor = workStart; slotFitsClosingTime(cursor, duration, workEnd, Number(settings.max_end_overrun_minutes ?? 0)); cursor += interval) {
    const candidateEnd = cursor + duration;
    const candidate = localRange(date, cursor, duration);
    const overlap = occupied.some((range: any) => overlapsWithBookingBuffer(candidate, range, slotBufferMinutes));
    const passed = slotHasPassed(date, cursor);
    slots.push({
      startTime: clockTime(cursor),
      endTime: clockTime(candidateEnd),
      startAt: timeOnBusinessDate(date, cursor),
      endAt: timeOnBusinessDate(date, candidateEnd),
      available: !overlap && !passed,
      unavailableReason: overlap ? "occupied" : passed ? "past" : null,
    });
  }

  return {
    serverNow: new Date().toISOString(),
    settings: settingsClient(settings),
    totalDurationMinutes: duration,
      storeServiceMinutes,
    totalAmount: totalAmount(items),
    earliestBookingDate,
    latestBookingDate: latestBookingDate || null,
    slots,
  };
}

// Admin phone reservations use the same service, business-hours, holiday and
// occupied-range algorithm as member reservations. Never accept a member booking
// exclusion ID from the admin: a phone reservation cannot override an existing one.
function adminPhoneRosterPeople(body: Json, settings: any, salutation: string) {
  if (!["mr", "ms"].includes(salutation)) {
    throw new ApiError(400, "INVALID_BOOKING_CONTACT", "請選擇客人稱謂。");
  }
  const parsed = normalizeAdminPhoneRosterPeople(body.participants, {
    primary: settings.primary_technician_id, primaryIds: settings.primary_technician_ids, required: settings.require_primary_technician === true,
    max: settings.max_party_size, salutation,
  });
  if ("code" in parsed) throw new ApiError(400, parsed.code, parsed.message);
  return parsed.participants;
}

async function adminPhoneRosterSlots(supabase: SupabaseClient, body: Json, settings: any): Promise<Json> {
  const date = requireDate(body.bookingDate);
  const participants = adminPhoneRosterPeople(body, settings, asText(body.contactSalutation, 10));
  const serviceIds = [...new Set([STORE_SERVICE_ID, ...participants.flatMap(person => person.items.map(item => item.serviceId))])];
  const [catalog, roster] = await Promise.all([
    supabase.from("booking_services").select("*").is("deleted_at", null).eq("is_active", true).in("id", serviceIds),
    supabase.rpc("platform_member_booking_active_technicians"),
  ]);
  if (catalog.error) throw mapDatabaseError(catalog.error);
  if (roster.error) throw mapDatabaseError(roster.error);
  const entries = new Map<string, any>((catalog.data || []).map((row: any) => [String(row.id), row]));
  if (entries.size !== serviceIds.length) throw new ApiError(409, "BOOKING_SERVICE_DISABLED", "其中一個預約項目目前未開放。");
  const activeTechnicians = Array.isArray(roster.data) ? roster.data : [];
  const technicians = new Map<string, any>(activeTechnicians.map((row: any) => [String(row.id), row]));
  const staffParticipants = participants.map(person => {
    const services = person.items.map(item => entries.get(item.serviceId));
    if (services.every(service => service.requires_companion_service === true)) {
      throw new ApiError(400, "BOOKING_ADD_ON_REQUIRES_COMPANION", "加購項目不能單獨預約，請至少選擇一個一般項目。");
    }
    const violation = bookingTechnicianViolation(person, technicians.get(person.technicianId ?? ""), services)
      || memberOnsiteViolation(person, services, settings.allow_member_onsite_female, settings.allow_member_onsite_general);
    if (violation) throw new ApiError(409, violation.code, violation.message);
    return { ...person, services, durationMinutes: services.reduce((sum, row) => sum + Number(row.duration_minutes), 0) };
  });
  const storeServiceMinutes = Number(entries.get(STORE_SERVICE_ID).duration_minutes);
  const duration = Math.max(...staffParticipants.map(person => person.durationMinutes)) + storeServiceMinutes;
  if (!Number.isInteger(duration) || duration < 1 || duration > 1439) {
    throw new ApiError(400, "INVALID_BOOKING_DURATION", "預約服務總時間不正確。");
  }
  const today = taipeiDate();
  const earliestBookingDate = addDays(today, Number(settings.min_advance_days) || 0);
  const latestBookingDate = bookingHorizonEnd(today, Number(settings.max_advance_days || 0), settings.max_advance_months) || null;
  const quote = { serverNow: new Date().toISOString(), settings: settingsClient(settings), storeServiceMinutes,
    totalDurationMinutes: duration, earliestBookingDate, latestBookingDate, slots: [] as Record<string, unknown>[] };
  if (date < earliestBookingDate || (latestBookingDate && date > latestBookingDate)) return quote;
  if (await isActiveBookingHoliday(supabase, date)) return { ...quote, holidayBlocked: true };
  const slotPolicy=adminPhoneRosterSlotPolicy(settings,participants);
  quote.slots = await readBookingRosterSlots(supabase, {
    cfg: slotPolicy.cfg, staffParticipants, activeTechnicians, duration, primaryId: slotPolicy.primaryId,
  }, date, "", Number(settings.slot_buffer_minutes) || 0, SLOT_START_INTERVAL_MINUTES, ApiError, mapDatabaseError);
  return quote;
}

async function adminPhoneSlots(supabase: SupabaseClient, body: Json): Promise<Json> {
  const settings = await bookingSettings(supabase);
  if (settings.technician_hours_enabled === true) return await adminPhoneRosterSlots(supabase, body, settings);
  if (body.participants !== undefined) throw new ApiError(409, "BOOKING_ROSTER_DISABLED", "技師預約規則已更新，請重新開啟登記表單。");
  const raw = Array.isArray(body.items) ? body.items : [];
  if (!raw.length || raw.some((item: any) => String(item?.serviceId || "") === STORE_SERVICE_ID)) {
    throw new ApiError(400, "INVALID_BOOKING_ITEMS", "請先選擇預約項目，店內服務時間由系統自動加入。");
  }
  const result = await generateSlots(supabase, {
    bookingDate: body.bookingDate,
    items: [...raw, { serviceId: STORE_SERVICE_ID, quantity: 1 }],
  }, null, true, settings);
  // Phone booking SQL caps occupied duration at 1439 minutes.
  if (Number(result.totalDurationMinutes) > 1439) {
    throw new ApiError(400, "INVALID_BOOKING_DURATION", "預約服務總時間過長。");
  }
  return result;
}

async function audit(supabase: SupabaseClient, identity: Identity, role: "member" | "admin", action: string, targetType: string, targetId: string, metadata: Json = {}): Promise<void> {
  const result = await supabase.from("booking_audit_events").insert({
    actor_line_user_id: identity.lineUserId,
    actor_role: role,
    action,
    target_type: targetType,
    target_id: targetId,
    result: "success",
    metadata,
  });
  if (result.error) console.error("booking audit insert failed");
}

// Rejection explanations are public to the member; accompanying staff notes are not.
async function memberBookingRows(supabase: SupabaseClient, rows: any[]): Promise<Json[]> {
  return (await hydrateBookings(supabase, rows))
    .map((entry: any) => (["rejected","no_show"].includes(entry.status) || entry.noShowAt) ? {...entry, adminNote: ""} : entry);
}

function activeHistoryCancellationMode(body:Json): Json {
  return body.activeHistory === true
    ? { cancellationMode: directFrontdeskCancellationEnabled(businessContext()) ? "direct" : "unavailable" }
    : {};
}

// Only a light, authenticated-member projection is loaded at startup. Details
// are fetched by date on demand; no staff notes, identity fields or benefits.
async function userNoShowHistory(supabase:SupabaseClient,member:any,body:Json={}):Promise<Json>{
  const today=taipeiDate();
  const pageSize=50;
  if(body.cursor!=null&&(typeof body.cursor!=="object"||Array.isArray(body.cursor)))
    throw new ApiError(400,"INVALID_DATE","爽約紀錄讀取位置已失效，請重新整理。");
  const cursor=body.cursor as Json | null | undefined;
  const query=()=>supabase.from("bookings")
    .select("id,booking_date,start_time,end_time,start_at,end_at,status")
    .eq("member_id",member.id).eq("status","no_show")
    .or("cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null");
  let past=query().lt("booking_date",today);
  if(cursor!=null){
    const date=requireDate(cursor.date);
    const time=String(cursor.time||"");
    const id=requireUuid(cursor.id,"預約識別");
    if(date>=today || new Date(date+"T00:00:00Z").toISOString().slice(0,10)!==date ||
      !/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time))
      throw new ApiError(400,"INVALID_DATE","爽約紀錄讀取位置已失效，請重新整理。");
    past=past.or(`booking_date.lt.${date},and(booking_date.eq.${date},start_time.lt.${time}),and(booking_date.eq.${date},start_time.eq.${time},id.lt.${id})`);
  }
  const [pastResult,todayResult]=await Promise.all([
    past.order("booking_date",{ascending:false}).order("start_time",{ascending:false}).order("id",{ascending:false}).limit(pageSize+1),
    cursor==null?query().eq("booking_date",today).order("start_time").order("id").limit(101):null
  ]);
  if(pastResult.error)throw mapDatabaseError(pastResult.error);
  if(todayResult?.error)throw mapDatabaseError(todayResult.error);
  if((todayResult?.data||[]).length>100)throw new ApiError(503,"BOOKING_HISTORY_RESULT_LIMIT","當日爽約紀錄過多，請稍後再試。");
  const rows=(pastResult.data||[]).slice(0,pageSize);
  const more=(pastResult.data||[]).length>pageSize;
  const last=rows.at(-1);
  const records=[...rows,...(todayResult?.data||[])].map(row=>({
    bookingDate:row.booking_date,startTime:String(row.start_time||"").slice(0,5),
    endTime:String(row.end_time||"").slice(0,5),startAt:localTimestamp(row.start_at),endAt:localTimestamp(row.end_at),status:"no_show"
  }));
  return {records,more,nextCursor:more&&last?{date:last.booking_date,time:String(last.start_time).slice(0,8),id:last.id}:null};
}

async function userDayHistory(supabase: SupabaseClient, member: any, body: Json): Promise<Json> {
  const date = requireDate(body.bookingDate);
  if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, "INVALID_DATE", "請選擇正確的預約日期。");
  }
  // Keep the day under the existing 100-ID booking contact lookup contract.
  const limit = 100;
  const query = supabase.from("bookings")
    .select("*")
    .eq("member_id", member.id)
    .eq("booking_date", date);
  if(body.noShowHistoryOnly===true&&date>=taipeiDate())
    throw new ApiError(400,"INVALID_DATE","請選擇過往爽約日期。");
  const scoped=body.noShowHistoryOnly===true?activeMemberBookingQuery(query.eq("status","no_show")):
    body.activeHistory===true?activeMemberBookingQuery(query):query;
  const result = await scoped
    .order("start_time", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit + 1);
  if (result.error) throw mapDatabaseError(result.error);
  const rows = result.data || [];
  if (rows.length > limit) throw new ApiError(503, "BOOKING_HISTORY_RESULT_LIMIT", "當日預約紀錄過多，請聯絡店家查詢。");
  return { historyDate: date, ...activeHistoryCancellationMode(body), bookings: await memberBookingRows(supabase, rows) };
}

async function userBootstrap(supabase: SupabaseClient, member: any, body:Json={}): Promise<Json> {
  const bookingId = asText(body.bookingId,60);
  const historyByDate = body.view === "date-first" && !bookingId;
  const activeHistory = body.activeHistory === true;
  const recentQuery = historyByDate ? null : supabase.from("bookings").select("*").eq("member_id", member.id);
  const recentBookings = recentQuery && (activeHistory ? activeMemberBookingQuery(recentQuery) : recentQuery)
    .order("booking_date", { ascending: false }).order("start_time", { ascending: false }).limit(50);
  const [settings, services, serviceTypeRewards, serviceTypes, bookingResult, noShowResult, privileges, target, noShowHistory] = await Promise.all([
    bookingSettings(supabase),
    activeServices(supabase),
    bookingServiceTypeRewards(supabase),
    bookingServiceTypes(supabase),
    recentBookings,
    // Compatibility for legacy callers that explicitly consume all history.
    historyByDate || activeHistory ? null : supabase.from("bookings")
      .select("*")
      .eq("member_id", member.id)
      .eq("status", "no_show")
      .order("booking_date", { ascending: false })
      .order("start_time", { ascending: false })
      .limit(50),
    bookingTierPrivileges(supabase, member),
    linkedBooking(supabase,bookingId,String(member.id),activeHistory),
    activeHistory ? userNoShowHistory(supabase,member).catch(()=>({records:[],more:false,unavailable:true})) : null,
  ]);
  if (bookingResult?.error) throw mapDatabaseError(bookingResult.error);
  if (noShowResult?.error) throw mapDatabaseError(noShowResult.error);
  const bookingRows = new Map<string, any>();
  for (const row of [...(bookingResult?.data || []), ...(noShowResult?.data || [])]) bookingRows.set(row.id, row);
  const tierDays = Number(privileges.maxOnlineBookingDays || 0);
  const memberSettings = {...settings, ...(tierDays > 0 ? {max_advance_days:tierDays} : {}), ...(privileges.minOnlineBookingDays != null ? {min_advance_days:Number(privileges.minOnlineBookingDays)} : {})};
  if(target) bookingRows.set(target.id, target);
  return {
    serverNow: new Date().toISOString(),
    today: settings.technician_hours_enabled === true ? taipeiDate()
      : currentBusinessDate(taipeiDate(), taipeiMinutes(), settings.work_start_time, settings.work_end_time),
    settings: { ...settingsClient(memberSettings), serviceTypeRewards, serviceTypes,
      storeServiceName:displayStoreServiceName(services.find(row=>row.id===STORE_SERVICE_ID)?.title) },
    services: services.map(serviceClient),
    ...activeHistoryCancellationMode(body),
    ...(noShowHistory?{noShowHistory}:{}),
    ...(historyByDate ? { historyMode: "by-date", bookings: [] } : {
      bookings: await memberBookingRows(supabase, [...bookingRows.values()].sort((a, b) => `${b.booking_date} ${b.start_time}`.localeCompare(`${a.booking_date} ${a.start_time}`))),
    }),
  };
}

async function userCreate(supabase: SupabaseClient, identity: Identity, member: any, body: Json): Promise<Json> {
  if (String(body.serviceRecipientMemberCode ?? "").trim()) {
    throw new ApiError(400,"BOOKING_DELEGATION_DISABLED","已停止受理代約，請由受服務人本人預約。");
  }
  const bookingDate = requireDate(body.bookingDate);
  const { settings, privileges } = await memberBookingSettings(supabase, member);
  assertBookingDateWindow(bookingDate, settings);
  const startTime = normalizeTime(body.startTime);
  const requestId = asText(body.requestId, 100);
  if (!/^BOOK-[A-Za-z0-9-]{8,95}$/.test(requestId)) throw new ApiError(400, "INVALID_REQUEST_ID", "操作識別碼格式不正確。");
  const memberNote = asText(body.memberNote, 500);
  const items = await normalizeRequestedItems(supabase, body);
  assertLegacyMemberGender(member);
  const rpcItems = items.map((item) => ({ serviceId: item.serviceId, quantity: item.quantity }));
  const benefits = await validateBookingBenefitSelectionLimit(supabase, body.benefits);
  const reminder = normalizeMemberReminder(body);

  const useRoster = settings.technician_hours_enabled === true;
  if (member?.booking_allowed_technician_ids != null &&
      !memberTechnicianAllowed(memberTechnicianIds(member), settings.require_primary_technician === false ? null : settings.primary_technician_id)) {
    throw new ApiError(409,"MEMBER_TECHNICIAN_RESTRICTED","請重新開啟預約頁，選擇商家為你開放的技師。");
  }
  const created = await supabase.rpc(useRoster ? "create_group_booking_with_benefits_reminder_v2" : "create_booking_bundle_with_benefits_reminder", {
    p_request_id: requestId,
    p_member_id: member.id,
    p_booking_date: bookingDate,
    p_start_time: `${startTime}:00`,
    ...(useRoster ? {p_participants:[legacyRosterParticipant(items, settings, member)], p_contact_source:"member",
      p_contact_surname:null, p_contact_salutation:null, p_contact_phone:null} : {p_items:rpcItems}),
    p_member_note: memberNote,
    p_benefits: benefits,
    ...reminder,
  });
  if (created.error) throw mapDatabaseError(created.error);
  const row = Array.isArray(created.data) ? created.data[0] : created.data;
  if (!row) throw new ApiError(500, "BOOKING_CREATE_FAILED", "預約未完成，請稍後再試。");
  const hydrated = await hydrateBookings(supabase, [row]);
  await audit(supabase, identity, "member", "BOOKING_REQUESTED", "booking", String(row.id), {
    bookingDate,
    startTime,
    totalDurationMinutes: totalDuration(items),
    totalAmount: totalAmount(items),
    items: rpcItems,
  });
  return { booking: hydrated[0] };
}

async function userUpdate(supabase: SupabaseClient, identity: Identity, member: any, body: Json): Promise<Json> {
  if (String(body.serviceRecipientMemberCode ?? "").trim()) {
    throw new ApiError(400,"BOOKING_DELEGATION_DISABLED","已停止受理代約，請由受服務人本人預約。");
  }
  const bookingId = requireUuid(body.bookingId, "預約");
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt))) throw new ApiError(400, "INVALID_INPUT", "缺少預約版本，請重新整理。");
  const requestId = asText(body.requestId, 100);
  if (!/^BOOK-[A-Za-z0-9-]{8,95}$/.test(requestId)) throw new ApiError(400, "INVALID_REQUEST_ID", "操作識別碼格式不正確。");
  const bookingDate = requireDate(body.bookingDate);
  const { settings, privileges } = await memberBookingSettings(supabase, member);
  assertBookingDateWindow(bookingDate, settings);
  // Never authorize modification solely because the newly selected date is valid:
  // the original appointment must still be within its own online edit window.
  const originalQuery = supabase.from("bookings");
  const original = await (settings.technician_hours_enabled === true
    ? originalQuery.select("booking_date,start_at,status,cancellation_requested_at,cancellation_reviewed_at,roster_civil_date,party_size,service_recipient_member_id,contact_source")
    : originalQuery.select("booking_date,start_at,status,cancellation_requested_at,cancellation_reviewed_at,roster_civil_date,service_recipient_member_id"))
    .eq("id", bookingId).eq("member_id", member.id).maybeSingle();
  if (original.error) throw mapDatabaseError(original.error);
  if (!original.data) throw new ApiError(404, "BOOKING_NOT_EDITABLE", "找不到可修改的預約。");
  if (original.data.service_recipient_member_id) throw new ApiError(409,"BOOKING_NOT_EDITABLE","舊有代約只能查閱或取消；如需修改請聯絡店家。");
  assertOriginalBookingOnlineEditable(original.data, settings);
  if (settings.technician_hours_enabled === true && (!("party_size" in original.data) || Number(original.data.party_size) !== 1
      || !("service_recipient_member_id" in original.data) || original.data.service_recipient_member_id
      || !("contact_source" in original.data) || original.data.contact_source !== "member")) {
    throw new ApiError(409, "BOOKING_NOT_EDITABLE", "此預約請從多人／好友預約頁面修改。");
  }
  const items = await normalizeRequestedItems(supabase, body);
  assertLegacyMemberGender(member);
  const benefits = await validateBookingBenefitSelectionLimit(supabase, body.benefits);
  const reminder = normalizeMemberReminder(body);
  const useRoster = settings.technician_hours_enabled === true;
  if (member?.booking_allowed_technician_ids != null &&
      !memberTechnicianAllowed(memberTechnicianIds(member), settings.require_primary_technician === false ? null : settings.primary_technician_id)) {
    throw new ApiError(409,"MEMBER_TECHNICIAN_RESTRICTED","請重新開啟預約頁，選擇商家為你開放的技師。");
  }
  const result = await supabase.rpc(useRoster ? "update_group_booking_with_benefits_reminder_v2" : "update_booking_bundle_with_benefits_reminder", {
    p_booking_id: bookingId, p_member_id: member.id,
    p_expected_updated_at: expectedUpdatedAt, p_request_id: requestId,
    p_booking_date: bookingDate, p_start_time: `${normalizeTime(body.startTime)}:00`,
    ...(useRoster ? {p_participants:[legacyRosterParticipant(items, settings, member)], p_contact_source:"member",
      p_contact_surname:null, p_contact_salutation:null, p_contact_phone:null} :
      {p_items:items.map((item) => ({ serviceId: item.serviceId, quantity: item.quantity }))}),
    p_member_note: asText(body.memberNote, 500), p_actor: identity.lineUserId,
    p_benefits: benefits,
    ...reminder,
  });
  if (result.error) throw mapDatabaseError(result.error);
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!row) throw new ApiError(500, "BOOKING_UPDATE_FAILED", "無法確認修改結果，請更新預約紀錄。");
  return { booking: (await hydrateBookings(supabase, [row]))[0] };
}

async function userCancel(supabase: SupabaseClient, identity: Identity, member: any, body: Json): Promise<Json> {
  const bookingId = requireUuid(body.bookingId, "預約");
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!directFrontdeskCancellationEnabled(businessContext())) {
    throw new ApiError(403, "FEATURE_DISABLED", "此商家尚未開通預約功能。");
  }
  const result = await supabase.rpc("platform_member_direct_cancel_booking", {
    p_booking_id: bookingId,
    p_member_id: member.id,
    p_actor: identity.lineUserId,
    p_expected_updated_at: expectedUpdatedAt || null,
  });
  if (result.error) throw mapDatabaseError(result.error);

  const current = await supabase.from("bookings").select("*").eq("id", bookingId).eq("member_id", member.id).maybeSingle();
  if (current.error) throw mapDatabaseError(current.error);
  if (!current.data) throw new ApiError(404, "BOOKING_NOT_FOUND", "找不到這筆預約。");

  // The direct transaction owns the audit and outbox. Do not report
  // success based on the command response alone or replay ambiguous writes.
  if (current.data.status !== "cancelled") {
    throw new ApiError(503, "API_RESPONSE_UNCERTAIN", "無法確認取消結果，請先更新預約紀錄。");
  }
  const rpcResult = result.data && typeof result.data === "object" ? result.data as Json : {};
  const hydrated = (await hydrateBookings(supabase, [current.data]))[0];
  return { booking: hydrated, directCancelled: true, alreadyCancelled: rpcResult.alreadyCancelled === true };
}

async function adminSettingsSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const current = await bookingSettings(supabase);
  const usesRoster = current.technician_hours_enabled === true;
  const workStartTime = usesRoster ? String(current.work_start_time).slice(0,5) : normalizeTime(body.workStartTime);
  const workEndTime = usesRoster ? String(current.work_end_time).slice(0,5) : normalizeTime(body.workEndTime);
  const minAdvanceDays = Number(body.minAdvanceDays);
  const maxAdvanceDays = Number(body.maxAdvanceDays);
  if (!usesRoster && timeToMinutes(workEndTime) - timeToMinutes(workStartTime) < SLOT_START_INTERVAL_MINUTES) {
    throw new ApiError(400, "INVALID_WORK_HOURS", "結束工作時間必須晚於開始工作時間至少 30 分鐘。");
  }
  if (!Number.isInteger(minAdvanceDays) || minAdvanceDays < 0 || minAdvanceDays > 365) {
    throw new ApiError(400, "INVALID_ADVANCE_DAYS", "提前預約天數必須介於 0–365 天。");
  }
  if (!Number.isInteger(maxAdvanceDays) || maxAdvanceDays < 0 || maxAdvanceDays > 365) {
    throw new ApiError(400, "INVALID_MAX_ADVANCE_DAYS", "最遠可預約天數必須介於 0–365 天；0 代表不限制。");
  }
  if (maxAdvanceDays > 0 && maxAdvanceDays < minAdvanceDays) {
    throw new ApiError(400, "INVALID_ADVANCE_WINDOW", "最遠可預約天數不可小於需要提前的天數。");
  }

  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (expectedUpdatedAt && current.updated_at !== expectedUpdatedAt) {
    throw new ApiError(409, "CONFLICT", "預約共用設定已被其他操作更新，請重新整理後再試。");
  }

  const hasServiceTypes = Object.prototype.hasOwnProperty.call(body, "serviceTypes");
  const serviceTypes = hasServiceTypes ? normalizeServiceTypes(body.serviceTypes) : await bookingServiceTypes(supabase);
  const saved = await supabase.rpc("save_booking_settings_with_service_types", {
    p_work_start_time: `${workStartTime}:00`,
    p_work_end_time: `${workEndTime}:00`,
    p_min_advance_days: minAdvanceDays,
    p_max_advance_days: maxAdvanceDays,
    p_service_types: serviceTypes,
    p_expected_updated_at: expectedUpdatedAt || null,
    p_actor: identity.lineUserId,
  });
  if (saved.error) throw mapDatabaseError(saved.error);

  const [updated, persistedServiceTypes] = await Promise.all([
    bookingSettings(supabase),
    bookingServiceTypes(supabase),
  ]);
  await audit(supabase, identity, "admin", "BOOKING_SETTINGS_UPDATED", "booking_settings", "1", {
    workStartTime,
    workEndTime,
    minAdvanceDays,
    maxAdvanceDays,
    serviceTypes: persistedServiceTypes,
  });
  return { settings: { ...settingsClient(updated), serviceTypes: persistedServiceTypes } };
}

async function adminServiceSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const serviceId = asText(body.serviceId, 60);
  if (serviceId) requireUuid(serviceId, "預約項目");
  if (serviceId === STORE_SERVICE_ID) {
    throw new ApiError(409, "BOOKING_SYSTEM_SERVICE_IMMUTABLE", "店內固定服務不可從一般預約項目編輯。" );
  }

  const title = asText(body.title, 100);
  if (!title) throw new ApiError(400, "INVALID_INPUT", "預約項目名稱不可空白。");
  const requestedServiceType = asText(body.serviceType, 80) || legacyServiceType(body.description);
  if (!requestedServiceType) {
    throw new ApiError(400, "BOOKING_SERVICE_TYPE_REQUIRED", "請從預約共用設定選擇項目類型。" );
  }
  const allowedServiceTypes = await bookingServiceTypes(supabase);
  const serviceType = allowedServiceTypes.find((name) => name.toLocaleLowerCase("zh-Hant-TW") === requestedServiceType.toLocaleLowerCase("zh-Hant-TW"));
  if (!serviceType) {
    throw new ApiError(400, "BOOKING_SERVICE_TYPE_INVALID", "所選項目類型不在預約共用設定中，請重新選擇。" );
  }
  const description = `${TYPE_PREFIX}${serviceType}`;
  const isActive = body.isActive !== false;

  let current: any = null;
  if (serviceId) {
    const currentResult = await supabase.from("booking_services").select("*").eq("id", serviceId).maybeSingle();
    if (currentResult.error) throw mapDatabaseError(currentResult.error);
    current = currentResult.data;
    if (!current) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "找不到這個預約項目。");
    const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
    if (expectedUpdatedAt && current.updated_at !== expectedUpdatedAt) {
      throw new ApiError(409, "CONFLICT", "此預約項目已被其他操作更新，請重新整理後再試。");
    }
  }

  const durationMinutes = body.durationMinutes === undefined || body.durationMinutes === null || body.durationMinutes === ""
    ? Number(current?.duration_minutes || 30)
    : Number(body.durationMinutes);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 720) {
    throw new ApiError(400, "INVALID_SERVICE_DURATION", "項目服務時間必須介於 1–720 分鐘。");
  }

  const priceAmount = body.priceAmount === undefined || body.priceAmount === null || body.priceAmount === ""
    ? Number(current?.price_amount || 0)
    : Number(body.priceAmount);
  if (!Number.isSafeInteger(priceAmount) || priceAmount < 0 || priceAmount > 10_000_000) {
    throw new ApiError(400, "INVALID_SERVICE_PRICE", "項目價格必須是 0–10,000,000 元的整數。");
  }

  const femaleRule = body.femaleRequiresFemaleTechnician;
  if (femaleRule !== undefined && typeof femaleRule !== "boolean") throw new ApiError(400,"INVALID_SERVICE_GENDER_RULE","請確認預約項目的性別限制。");
  const patch = {
    title,
    description,
    service_type: serviceType,
    duration_minutes: durationMinutes,
    price_amount: priceAmount,
    is_active: isActive,
    ...(femaleRule === undefined ? {} : {female_requires_female_technician:femaleRule}),
  };

  let savedService: any;
  if (serviceId) {
    const updated = await supabase.from("booking_services").update(patch).eq("id", serviceId).select("*").single();
    if (updated.error) throw mapDatabaseError(updated.error);
    savedService = updated.data;
    await audit(supabase, identity, "admin", "BOOKING_SERVICE_UPDATED", "booking_service", serviceId, { durationMinutes, priceAmount, serviceType });
  } else {
    const inserted = await supabase.from("booking_services").insert({ ...patch, created_by: identity.lineUserId }).select("*").single();
    if (inserted.error) throw mapDatabaseError(inserted.error);
    savedService = inserted.data;
    await audit(supabase, identity, "admin", "BOOKING_SERVICE_CREATED", "booking_service", String(savedService.id), { durationMinutes, priceAmount, serviceType });
  }
  return { service: serviceClient(savedService) };
}


async function adminCreatePhoneBooking(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  // Authorization occurs in route() before any admin operation. The SQL RPC
  // independently rechecks active administrator status within the tenant.
  const requestId = asText(body.requestId, 100);
  if (!/^PHONE-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
    throw new ApiError(400, "INVALID_REQUEST_ID", "操作識別碼不正確，請重新開啟登記預約表單。");
  }
  const surname = asText(body.contactSurname, 41);
  const salutation = asText(body.contactSalutation, 10);
  const phone = asText(body.contactPhone, 35);
  if (surname.length > 40 || !["mr", "ms"].includes(salutation) ||
      (phone && !/^\+?[0-9() -]{8,25}$/.test(phone))) {
    throw new ApiError(400, "INVALID_BOOKING_CONTACT", "客人姓氏為選填，最多 40 字；請選擇稱謂，並確認選填的聯絡電話格式。");
  }
  const adminNote = asText(body.adminNote, 501);
  if (adminNote.length > 500) throw new ApiError(400, "INVALID_BOOKING_NOTE", "預約說明不得超過 500 字。");
  const bookingDate = requireDate(body.bookingDate);
  const startTime = normalizeTime(body.startTime);
  const scope = { p_request_id: requestId, p_actor: identity.lineUserId, p_booking_date: bookingDate,
    p_start_time: `${startTime}:00`, p_contact_surname: surname, p_contact_salutation: salutation,
    p_contact_phone: phone || null, p_admin_note: adminNote };
  // The payload chooses its contract, never its permissions. The matching
  // transaction checks current roster mode under a lock for new writes,
  // but preserves an identical retry even after the shop changes settings.
  if (body.participants !== undefined) {
    const participants = adminPhoneRosterPeople(body, { max_party_size: 10 }, salutation);
    const result = await supabase.rpc("admin_create_roster_phone_booking", { ...scope, p_participants: participants });
    if (result.error) throw mapDatabaseError(result.error);
    if (!result.data?.id) throw new ApiError(500, "BOOKING_CREATE_FAILED", "登記預約尚未完成，請重新整理確認。");
    return { bookingId: result.data.id, bookingSource: "phone", status: result.data.status };
  }
  if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 20) {
    throw new ApiError(400, "INVALID_BOOKING_ITEMS", "請至少選擇一個預約項目。");
  }
  const items = body.items.map((raw: any) => ({
    serviceId: requireUuid(raw?.serviceId, "服務項目"),
    quantity: Number(raw?.quantity ?? 1),
  }));
  if (items.some((item) => item.serviceId === STORE_SERVICE_ID || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 2) ||
      new Set(items.map((item) => item.serviceId)).size !== items.length) {
    throw new ApiError(400, "INVALID_BOOKING_ITEMS", "服務項目不得重複，每項數量限 1 或 2。");
  }
  const result = await supabase.rpc("admin_create_phone_booking_request", { ...scope, p_items: items });
  if (result.error) throw mapDatabaseError(result.error);
  const row = Array.isArray(result.data) ? result.data[0] : result.data;
  if (!row?.id) throw new ApiError(500, "BOOKING_CREATE_FAILED", "登記預約尚未完成，請重新整理確認。");
  return { bookingId: row.id, bookingSource: "phone", status: row.status };
}

type AdminBookingRecordView = "confirmed" | "completed" | "no_show" | "all";
async function adminCancelledBookings(supabase: SupabaseClient): Promise<Json[]> {
  const result = await supabase.from("bookings")
    .select("*, members!bookings_member_id_fkey(display_name, member_code)")
    .eq("status", "cancelled")
    .gte("booking_date", addDays(taipeiDate(), -7))
    .order("cancelled_at", { ascending: false, nullsFirst: false })
    .order("booking_date", { ascending: false })
    .order("id", { ascending: false })
    .limit(400);
  if (result.error) throw mapDatabaseError(result.error);
  return await hydrateBookings(supabase, result.data || []);
}

async function adminBookings(supabase: SupabaseClient, view?: AdminBookingRecordView): Promise<Json[]> {
  const today = taipeiDate();
  const pending = !view || view === "all" ? await supabase.from("bookings")
    .select("*, members!bookings_member_id_fkey(display_name, member_code)")
    .eq("status", "pending")
    .order("booking_date", { ascending: true })
    .order("start_time", { ascending: true })
    .limit(250) : {data: [], error: null};
  if (pending.error) throw mapDatabaseError(pending.error);

  const recent = await supabase.from("bookings")
    .select("*, members!bookings_member_id_fkey(display_name, member_code)")
    .gte("booking_date", addDays(today, -7))
    .order("booking_date", { ascending: true })
    .order("start_time", { ascending: true })
    .order("id", { ascending: true })
    .limit(400);
  if (recent.error) throw mapDatabaseError(recent.error);

  // Include historical no-shows beyond the rolling seven-day operations view.
  const noShows = !view || view === "all" || view === "no_show" ? await supabase.from("bookings")
    .select("*, members!bookings_member_id_fkey(display_name, member_code)")
    .eq("status", "no_show")
    .order("booking_date", { ascending: false })
    .order("start_time", { ascending: false })
    .limit(100) : {data: [], error: null};
  if (noShows.error) throw mapDatabaseError(noShows.error);

  const rows = new Map<string, any>();
  for (const row of [...(pending.data || []), ...(recent.data || []), ...(noShows.data || [])]) rows.set(row.id, row);
  const sorted = [...rows.values()].sort((a, b) => `${a.booking_date} ${a.start_time}`.localeCompare(`${b.booking_date} ${b.start_time}`));
  if (!view) return await hydrateBookings(supabase, sorted);

  // Preserve the ordinary 400-row recent window before filtering. Moving the
  // filter before LIMIT could include rows not shown in the ordinary console.
  const matching = view === "all" ? sorted : sorted.filter(row => row.status === view);
  const bookings: Json[] = [];
  for (let start = 0; start < matching.length; start += 40) {
    for (const item of await hydrateBookings(supabase, matching.slice(start, start + 40))) {
      // The status screen does not need stored client request identifiers.
      const { requestId: _requestId, ...booking } = item;
      bookings.push(booking);
    }
  }
  return bookings;
}

async function adminBookingSummary(supabase: SupabaseClient, identity: Identity): Promise<Json> {
  const [pendingResult, cancellationResult, accessibleReceiptResult, notificationResult] = await Promise.all([
    supabase.from("bookings")
      .select("id", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase.from("bookings")
      .select("id", { count: "exact", head: true })
      .in("status", ["pending", "confirmed"])
      .not("cancellation_requested_at", "is", null)
      .is("cancellation_reviewed_at", null),
    supabase.from("booking_receipts")
      .select("id", { count: "exact", head: true })
      .eq("submission_mode", "accessible")
      .eq("status", "awaiting_review")
      .is("booking_id", null),
    supabase.rpc("admin_booking_notification_summary", {
      p_admin_line_user_id: identity.lineUserId,
    }),
  ]);
  if (pendingResult.error) throw mapDatabaseError(pendingResult.error);
  if (cancellationResult.error) throw mapDatabaseError(cancellationResult.error);
  if (accessibleReceiptResult.error) throw mapDatabaseError(accessibleReceiptResult.error);
  if (notificationResult.error) throw mapDatabaseError(notificationResult.error);
  const notifications = notificationResult.data && typeof notificationResult.data === "object"
    ? notificationResult.data as Json
    : {};
  return {
    pendingCount: Math.max(0, Number(pendingResult.count || 0)),
    cancellationRequestCount: Math.max(0, Number(cancellationResult.count || 0)),
    accessibleReceiptPendingCount: Math.max(0, Number(accessibleReceiptResult.count || 0)),
    unreadCount: Math.max(0, Number(notifications.unreadCount || 0)),
    unreadBookingCount: Math.max(0, Number(notifications.unreadBookingCount || 0)),
    unreadCancellationCount: Math.max(0, Number(notifications.unreadCancellationCount || 0)),
    latestNotificationId: Math.max(0, Number(notifications.latestNotificationId || 0)),
    lastReadNotificationId: Math.max(0, Number(notifications.lastReadNotificationId || 0)),
    generatedAt: new Date().toISOString(),
  };
}

async function adminMarkBookingNotificationsRead(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const raw = body.throughNotificationId;
  const parsed = raw === undefined || raw === null || raw === "" ? null : Number(raw);
  if (parsed !== null && (!Number.isSafeInteger(parsed) || parsed < 0)) {
    throw new ApiError(400, "INVALID_NOTIFICATION_CURSOR", "通知讀取位置不正確。");
  }
  const result = await supabase.rpc("mark_admin_booking_notifications_read", {
    p_admin_line_user_id: identity.lineUserId,
    p_through_notification_id: parsed,
  });
  if (result.error) throw mapDatabaseError(result.error);
  return result.data && typeof result.data === "object" ? result.data as Json : {};
}

async function adminBootstrap(supabase: SupabaseClient, body:Json={}): Promise<Json> {
  const [settings, servicesResult, bookings, serviceTypes] = await Promise.all([
    bookingSettings(supabase),
    supabase.from("booking_services").select("*").order("created_at", { ascending: true }),
    adminBookings(supabase),
    bookingServiceTypes(supabase),
  ]);
  if ((servicesResult as any).error) throw mapDatabaseError((servicesResult as any).error);
  const target=await linkedBooking(supabase,asText(body.bookingId,60),null);
  if(target && !bookings.some((b:any)=>b.bookingId===target.id)) bookings.unshift(...await hydrateBookings(supabase,[target]));
  return {
    today: taipeiDate(),
    settings: { ...settingsClient(settings), serviceTypes },
    services: ((servicesResult as any).data || []).map(serviceClient),
    bookings,
  };
}

// Trusted, tenant-owned policy. Never accept reason metadata from browser JSON.
function adminRejectionSettings() {
  const configured = businessContext()?.module_line?.booking?.frontdesk?.rejectionSettings;
  return configured ? normalizeRejectionSettings(configured) : defaultRejectionSettings();
}
function adminRejectionReason(value: unknown) {
  const id = String(value ?? "");
  const item = adminRejectionSettings().reasons.find((reason: { id: string; enabled?: boolean }) => reason.id === id && reason.enabled !== false);
  if (!item) throw new ApiError(400, "BOOKING_REJECTION_REASON_REQUIRED", "請選擇目前可用的拒絕預約原因，並重新整理設定。");
  return item;
}

async function adminRejectWalkin(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const bookingId = requireUuid(body.bookingId,"預約");
  const requestId = requireUuid(body.requestId,"操作");
  const expectedUpdatedAt = asText(body.expectedUpdatedAt,80);
  const startTime = String(body.startTime ?? "").trim();
  const duration = Number(body.totalDurationMinutes);
  const note = asText(body.adminNote,500);
  if (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
    throw new ApiError(400,"INVALID_BOOKING_VERSION","預約版本不正確，請重新整理。");
  }
  if (body.status !== "rejected" || !adminRejectionReason(body.rejectionReason).requiresConflictTime) {
    throw new ApiError(400,"BOOKING_REJECTION_REASON_REQUIRED","請選擇有效的拒絕預約原因。");
  }
  if (!/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(startTime)
    || !Number.isInteger(duration) || duration<1 || duration>1439) {
    throw new ApiError(400,"ADMIN_WALKIN_POLICY","請選擇有效的衝突預約時間與服務總時長。");
  }
  const result = await supabase.rpc("platform_admin_reject_walkin",{
    p_actor:identity.lineUserId,
    p_body:{bookingId,expectedUpdatedAt,startTime,totalDurationMinutes:duration,
      adminNote:note,status:"rejected",rejectionReason:String(body.rejectionReason),
      ...(adminRejectionReason(body.rejectionReason).hasVacationTechnicians
        ? {vacationTechnicianIds:body.vacationTechnicianIds} : {}),
      requestId,phoneRequestId:"PHONE-"+requestId},
  });
  if (result.error) throw mapDatabaseError(result.error);
  return result.data && typeof result.data==="object" ? result.data as Json : {};
}

async function adminRejectVacation(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const bookingId=requireUuid(body.bookingId,"預約");
  const requestId=requireUuid(body.requestId,"操作");
  const expectedUpdatedAt=asText(body.expectedUpdatedAt,80);
  const adminNote=asText(body.adminNote,500);
  if (body.status!=="rejected" || !adminRejectionReason(body.rejectionReason).hasVacationTechnicians || adminRejectionReason(body.rejectionReason).requiresConflictTime) {
    throw new ApiError(400,"BOOKING_REJECTION_REASON_REQUIRED","請選擇技師休假拒絕原因。");
  }
  if (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
    throw new ApiError(400,"INVALID_BOOKING_VERSION","預約版本不正確，請重新整理。");
  }
  const rawIds=body.vacationTechnicianIds;
  if (!Array.isArray(rawIds) || rawIds.length<1 || rawIds.length>10) {
    throw new ApiError(400,"VACATION_TECHNICIANS_REQUIRED","請選擇 1–10 位休假技師。");
  }
  const vacationTechnicianIds=rawIds.map(id=>requireUuid(id,"休假技師"));
  if (new Set(vacationTechnicianIds.map(id=>id.toLowerCase())).size!==vacationTechnicianIds.length) {
    throw new ApiError(400,"VACATION_TECHNICIANS_INVALID","不可重複選擇休假技師。");
  }
  // The trusted SQL wrapper rechecks the booking's current assigned (non-primary)
  // technician IDs under the booking row lock. No client-supplied names or dates.
  const result=await supabase.rpc("platform_admin_reject_vacation",{
    p_actor:identity.lineUserId,
    p_body:{bookingId,requestId,expectedUpdatedAt,status:"rejected",
      rejectionReason:String(body.rejectionReason),adminNote,vacationTechnicianIds},
  });
  if(result.error)throw mapDatabaseError(result.error);
  return result.data&&typeof result.data==="object"?result.data as Json:{};
}

async function adminStatusUpdate(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const bookingId = requireUuid(body.bookingId, "預約");
  const nextStatus = asText(body.status, 20);
  if (nextStatus === "completed") {
    throw new ApiError(409, "BOOKING_COMPLETION_CANONICAL_REQUIRED", "完成預約必須使用結算流程，請重新整理後再試。");
  }
  if (nextStatus === "no_show") {
    const result = await supabase.rpc("admin_mark_booking_no_show", {
      p_actor:identity.lineUserId,p_booking_id:bookingId,
      p_expected_updated_at:asText(body.expectedUpdatedAt,80) || null,p_note:asText(body.adminNote,500),
    });
    if (result.error) throw mapDatabaseError(result.error);
    const row = await supabase.from("bookings").select("*, members!bookings_member_id_fkey(display_name, member_code)").eq("id",bookingId).single();
    if (row.error) throw mapDatabaseError(row.error);
    return { booking:(await hydrateBookings(supabase,[row.data]))[0],alreadyApplied:result.data?.alreadyApplied === true };
  }
  if (!["confirmed", "rejected", "cancelled"].includes(nextStatus)) {
    throw new ApiError(400, "INVALID_BOOKING_STATUS", "不支援的預約狀態。");
  }
  const adminNote = asText(body.adminNote, 500);
  const rejectionReason = String(body.rejectionReason || "");
  const selectedReason = nextStatus === "rejected" ? adminRejectionReason(rejectionReason) : null;
  if (selectedReason?.hasVacationTechnicians) {
    throw new ApiError(400, "VACATION_TECHNICIANS_REQUIRED", "請於拒絕預約視窗勾選休假技師。");
  }
  if (selectedReason?.requiresConflictTime) {
    throw new ApiError(400, "ADMIN_WALKIN_DETAILS_REQUIRED", "請在拒絕視窗設定衝突預約時間與服務總時長。");
  }
  if (nextStatus !== "rejected" && rejectionReason) {
    throw new ApiError(400, "INVALID_BOOKING_REJECTION_REASON", "只有拒絕預約才能指定拒絕原因。");
  }
  if (["confirmed","cancelled"].includes(nextStatus) && businessContext()) {
    const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
    if (!expectedUpdatedAt || !Number.isFinite(Date.parse(expectedUpdatedAt))) {
      throw new ApiError(409, "BOOKING_CONFLICT", nextStatus==="cancelled"?"預約已更新，請重新整理後再取消。":"預約已更新，請重新整理後再確認。");
    }
    const command=nextStatus==="cancelled"?"platform_admin_cancel_booking":"platform_admin_confirm_booking";
    const result = await supabase.rpc(command, {
      p_actor: identity.lineUserId, p_booking: bookingId, p_expected: expectedUpdatedAt, p_note: adminNote,
    });
    if (result.error) throw mapDatabaseError(result.error);
    const stored = await supabase.from("bookings").select("*, members!bookings_member_id_fkey(display_name, member_code)").eq("id", bookingId).single();
    if (stored.error) throw mapDatabaseError(stored.error);
    return { booking: (await hydrateBookings(supabase, [stored.data]))[0] };
  }

  const existing = await supabase.from("bookings").select("*").eq("id", bookingId).maybeSingle();
  if (existing.error) throw mapDatabaseError(existing.error);
  const booking = existing.data;
  if (!booking) throw new ApiError(404, "BOOKING_NOT_FOUND", "找不到這筆預約。");

  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!expectedUpdatedAt || expectedUpdatedAt !== booking.updated_at) throw new ApiError(409, "BOOKING_CONFLICT", "預約已更新，請重新整理後再確認。");
  if (booking.cancellation_requested_at && !booking.cancellation_reviewed_at) {
    throw new ApiError(409, "BOOKING_CANCELLATION_PENDING", "這筆預約已有待確認的取消申請，請至「取消申請」完成審核。");
  }
  const allowed = booking.status === "pending"
    ? ["confirmed", "rejected", "cancelled"]
    : booking.status === "confirmed" ? ["cancelled"] : [];
  if (!allowed.includes(nextStatus)) {
    throw new ApiError(409, "INVALID_BOOKING_TRANSITION", `目前狀態 ${booking.status} 無法變更為 ${nextStatus}。`);
  }

  const now = new Date().toISOString();
  const patch: Json = { status: nextStatus, admin_note: adminNote };
  if (nextStatus === "confirmed") {
    patch.confirmed_by = identity.lineUserId;
    patch.confirmed_at = now;
  } else if (nextStatus === "rejected") {
    patch.rejected_by = identity.lineUserId;
    patch.rejected_at = now;
    // Legacy internal routing code stays stable; immutable custom metadata is
    // saved in the same conditional UPDATE for LINE and historical views.
    patch.rejection_reason = "technician_leave";
    patch.rejection_reason_id = rejectionReason;
    patch.rejection_reason_label = selectedReason!.label;
    patch.rejection_member_description = selectedReason!.memberDescription;
  } else {
    patch.cancelled_by = identity.lineUserId;
    patch.cancelled_at = now;
  }

  const updated = await supabase.from("bookings").update(patch).eq("id", bookingId).eq("status", booking.status).eq("updated_at", booking.updated_at)
    .select("*, members!bookings_member_id_fkey(display_name, member_code)").single();
  if (updated.error) throw mapDatabaseError(updated.error);
  const hydrated = await hydrateBookings(supabase, [updated.data]);
  await audit(supabase, identity, "admin", `BOOKING_${nextStatus.toUpperCase()}`, "booking", bookingId, { previousStatus: booking.status, ...(nextStatus === "rejected" ? { rejectionReason } : {}) });
  return { booking: hydrated[0] };
}

async function bookingRisk(supabase: SupabaseClient, identity: Identity, action: string, body: Json): Promise<Json> {
  if (!businessContext()) throw new ApiError(403,"FEATURE_DISABLED","此功能僅供已開通商家使用。");
  const member = action.startsWith("user.");
  const result = member
    ? await supabase.rpc("booking_no_show_status", {p_actor:identity.lineUserId})
    : await supabase.rpc("admin_booking_no_show", {p_actor:identity.lineUserId,p_action:action.split(".").pop(),p_body:body.policy || body});
  if (result.error) throw mapDatabaseError(result.error);
  return result.data || {restricted:false};
}

async function recoverLegacyMemberOnsiteWrite(s: SupabaseClient, member: any, body: Json, updating: boolean) {
  const requestId=asText(body.requestId,100);
  if (!/^BOOK-[A-Za-z0-9-]{8,95}$/.test(requestId)) return null;
  const bookingId=updating ? requireUuid(body.bookingId,"預約") : "";
  let booking: Json;
  try {
    const committed=await findCommittedMemberOnsiteWrite(s,member.id,requestId,bookingId,true);
    if (!committed) return null;
    [booking]=await hydrateBookings(s,[committed]);
  } catch {
    throw new ApiError(503,"API_RESPONSE_UNCERTAIN","目前無法確認預約送出結果，請稍後以相同內容確認。");
  }
  const reminder=normalizeMemberReminder(body);
  if (booking.bookingDate!==requireDate(body.bookingDate) || booking.startTime!==normalizeTime(body.startTime)
      || !bookingReminderMatches(booking,reminder)) {
    throw new ApiError(409,"REQUEST_ID_CONFLICT","操作識別碼已用於其他內容，請重新整理。");
  }
  return {booking};
}

async function route(supabase: SupabaseClient, identity: Identity, clientType: ClientType, action: string, body: Json): Promise<Json> {
  if (clientType === "member") {
    const member = await requireJoinedMember(supabase, identity);
    if (action === "user.booking.risk.status") return await bookingRisk(supabase, identity, action, body);
    if (action === "user.booking.bootstrap") {
      if (body.view === "day-history") return await userDayHistory(supabase, member, body);
      // Booking can be the member's first entry after changing their LINE name.
      // Only a LINE-verified name can update the cosmetic member label.
      const latestName = String(identity.displayName || "").trim();
      if (latestName && latestName !== "LINE 使用者"
        && latestName !== member.display_name) {
        try {
          const synced = await supabase.from("members")
            .update({ display_name: latestName }).eq("id", member.id)
            .select("*").single();
          if (!synced.error && synced.data) Object.assign(member, synced.data);
        } catch { /* Profile sync is optional; never break a valid booking login. */ }
      }
      // All reads still use the confirmed member/merchant; none depends on
      // another read's result. Do not issue a separate chained round trip.
      const [data, restriction] = await Promise.all([
        userBootstrap(supabase,member,body),
        businessContext() ? bookingRisk(supabase,identity,"user.booking.risk.status",{}) : null,
      ]);
      if (restriction !== null) data.bookingRestriction = restriction;
      return data;
    }
    if (action === "user.booking.no-show-history") return {noShowHistory:await userNoShowHistory(supabase,member,body)};
    if (action === "user.booking.slots") return await generateSlots(supabase, body, member);
    if (action === "user.booking.create" || action === "user.booking.update") {
      const updating=action === "user.booking.update";
      try {
        return await (updating ? userUpdate(supabase,identity,member,body) : userCreate(supabase,identity,member,body));
      } catch (error) {
        if (!(error instanceof ApiError) || error.code!=="BOOKING_ONSITE_UNAVAILABLE") throw error;
        const committed=await recoverLegacyMemberOnsiteWrite(supabase,member,body,updating);
        if (committed) return committed;
        throw error;
      }
    }
    if (action === "user.booking.cancel") return await userCancel(supabase, identity, member, body);
    throw new ApiError(404, "ACTION_NOT_FOUND", "不支援的會員預約操作。");
  }

  await authorizeAdmin(supabase, identity);
  if (action === "admin.booking.calendar.day-copy") return await adminDayBookingCopy(supabase, body.date, mapDatabaseError, (status, code, message) => new ApiError(status, code, message));
  if (action === "admin.booking.summary") return await adminBookingSummary(supabase, identity);
  if (action === "admin.booking.notifications.read") return await adminMarkBookingNotificationsRead(supabase, identity, body);
  if (["admin.booking.risk.get","admin.booking.risk.save","admin.booking.risk.revoke","admin.booking.risk.release"].includes(action)) return await bookingRisk(supabase,identity,action,body);
  if (action === "admin.booking.bootstrap") {
    if (body.historyView === "cancelled") return { bookings: await adminCancelledBookings(supabase) };
    const data=await adminBootstrap(supabase,body);
    if(businessContext()) data.noShowRisk=await bookingRisk(supabase,identity,"admin.booking.risk.get",{});
    data.rejectionSettings = adminRejectionSettings();
    data.frontdeskConflictPolicy = {
      conflictCadence: businessContext()?.module_line?.booking?.frontdesk?.conflictCadence ?? null,
    };
    return data;
  }
  if (memberBookingProxyActions.has(action)) {
    if (!businessContext()?.verifiedAdmin) throw new ApiError(403,"BUSINESS_FORBIDDEN","請先選擇已授權商家。");
    return await memberProxy(supabase,body,{p_actor:identity.lineUserId});
  }
  if (action === "admin.booking.phone.slots") return await adminPhoneSlots(supabase, body);
  if (action === "admin.booking.phone.create") return await adminCreatePhoneBooking(supabase, identity, body);
  if (action === "admin.booking.settings.save") return await adminSettingsSave(supabase, identity, body);
  if (action === "admin.booking.service.save") return await adminServiceSave(supabase, identity, body);
  if (action === "admin.booking.status.update") return await adminStatusUpdate(supabase, identity, body);
  if (action === "admin.booking.reject-walkin") return await adminRejectWalkin(supabase, identity, body);
  if (action === "admin.booking.reject-vacation") return await adminRejectVacation(supabase, identity, body);
  throw new ApiError(404, "ACTION_NOT_FOUND", "不支援的管理端預約操作。");
}

async function handleRequest(request: Request) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return response(origin, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只支援 POST。" } }, 405);
  if (origin && !allowedOrigins().has(origin)) return response(origin, { ok: false, error: { code: "ORIGIN_DENIED", message: "不允許的來源。" } }, 403);

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (contentLength > MAX_REQUEST_BYTES) throw new ApiError(413, "REQUEST_TOO_LARGE", "請求內容過大。");
    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);

    const action = asText(body.action, 80);
    const clientType = asText(body.clientType, 20) as ClientType;
    if (!action) throw new ApiError(400, "ACTION_REQUIRED", "缺少操作名稱。");
    if (!["member", "admin"].includes(clientType)) throw new ApiError(400, "INVALID_CLIENT_TYPE", "不支援的操作端。");
    const expectedPrefix = clientType === "admin" ? "admin.booking." : "user.booking.";
    if (!action.startsWith(expectedPrefix)) throw new ApiError(403, "CLIENT_ACTION_MISMATCH", "操作端與功能不相符。");

    const idToken = asText(body.idToken, 5000);
    const testSessionToken = asText(body.testSessionToken, 200);
    if (!idToken && !(clientType === "member" && testSessionToken)) {
      throw new ApiError(401, "AUTH_REQUIRED", "請先使用 LINE 登入。");
    }

    const supabase = dbClient(body);
    if (clientType === "member") {
      const mode = await supabase.from("test_mode_settings")
        .select("maintenance_enabled,maintenance_message")
        .eq("id", true)
        .maybeSingle();
      if (mode.error) throw new ApiError(503, "TEST_MODE_CHECK_FAILED", "目前無法確認系統維護狀態。");
      if (mode.data?.maintenance_enabled && !testSessionToken) {
        throw new ApiError(503, "SYSTEM_MAINTENANCE", asText(mode.data.maintenance_message, 500) || "系統維護中，請稍後再試。");
      }
    }

    let identity: Identity;
    if (clientType === "member" && testSessionToken) {
      try {
        const testIdentity = await resolveTestSession(supabase, testSessionToken);
        identity = { lineUserId: testIdentity.lineUserId, displayName: testIdentity.displayName };
      } catch (error) {
        if (error instanceof TestModeAuthError) throw new ApiError(error.status, error.code, error.message);
        throw error;
      }
    } else {
      identity = await verifyLineIdToken(idToken, clientType);
    }

    await consumeRateLimit(supabase, identity, action);
    const data = await route(supabase, identity, clientType, action, body);
    return response(origin, { ok: true, status: 200, data });
  } catch (error) {
    return errorResponse(origin, error);
  }
}

async function memberProxy(supabase: SupabaseClient, body: Json,
  authority: {p_actor:string} | {p_slug:string,p_session_hash:string}, tenant?: {tenantId:string,features:Record<string,boolean>}) {
  const native = "p_session_hash" in authority;
  try {
    return await adminMemberBooking({
      body, native, ErrorType:ApiError,
      rpc:async (input: Json) => {
        const name = native ? "platform_root_native_member_booking" : "platform_admin_member_booking";
        const result = await supabase.rpc(name,{...authority,p_input:input});
        if (result.error) {
          const reason = String(result.error.message || "");
          if (reason === "WORKBENCH_SESSION_INVALID") throw new ApiError(401,reason,"工作台登入已失效，請重新開啟。");
          if (["BUSINESS_FORBIDDEN","PLATFORM_ADMIN_REQUIRED","OPERATOR_ACTION_FORBIDDEN"].includes(reason))
            throw new ApiError(403,reason,"商家或人員權限已更新，請重新登入。");
          if (reason === "PROXY_MEMBER_UNAVAILABLE") throw new ApiError(409,reason,"請重新搜尋符合預約資格的會員。");
          if (reason === "MEMBER_TECHNICIAN_RESTRICTED") throw new ApiError(409,reason,"請重新選擇會員可預約的技師。");
          throw mapDatabaseError(result.error);
        }
        return result.data;
      },
      readSlots: (member: Json,input: Json) => {
        if (!tenant) return groupSlotsApi.readAdminMemberSlots(supabase,member,input);
        const {tenantId,features} = tenant;
        return scope.run({id:tenantId,features,runtime_schema:"business_"+tenantId.replaceAll("-","").toLowerCase()},
          () => groupSlotsApi.readAdminMemberSlots(dbClient(body),member,input));
      }
    });
  } catch(error) {
    if (error instanceof groupSlotsApi.ApiError) throw new ApiError(error.status,error.code,error.message);
    throw error;
  }
}

async function nativeMemberProxy(tenant:{tenantId:string,features:Record<string,boolean>,business:string},body:Json,digest:string) {
  try {
    // The public RPC independently locks and resolves the session. Only the
    // roster read uses the tenant schema checked by the platform handler.
    return await memberProxy(dbClient(body),body,{p_slug:tenant.business,p_session_hash:digest},tenant);
  } catch(error) {
    if (error instanceof ApiError) throw new PlatformError(error.status,error.code,error.message);
    if (error instanceof Error && error.message==="INVALID_BOOKING_PRICE_QUOTE")
      throw new PlatformError(400,error.message,"請重新確認服務價格。");
    throw error;
  }
}

// The platform handler checks the root workbench around this read; the
// existing booking runtime binds tables and roster RPCs to that same tenant.
async function readNativePhoneSlots(tenant: {tenantId: string}, body: Json): Promise<Json> {
  const tenantId = tenant.tenantId;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tenantId)) {
    throw new PlatformError(503, "PLATFORM_DATABASE_UNAVAILABLE", "目前無法取得可預約時段。");
  }
  try {
    return await scope.run({id: tenantId, runtime_schema: "business_" + tenantId.replaceAll("-", "").toLowerCase()},
      () => adminPhoneSlots(dbClient({...body,action:"admin.booking.phone.slots"}), body));
  } catch (error) {
    if (error instanceof ApiError) throw new PlatformError(error.status, error.code, error.message);
    throw error;
  }
}

async function registerNativePhoneBooking(args: Json, quote: Json): Promise<Json> {
  const result = await dbClient({...quote, action:"admin.booking.phone.create"})
    .rpc("platform_root_native_phone_booking_create", args);
  if (result.error) {
    // The native transaction additionally verifies current workbench authority.
    // Match its exact codes first: PLATFORM_ADMIN_REQUIRED contains the legacy code.
    const reason = String(result.error.message || "");
    const native: Record<string, [number, string]> = {
      WORKBENCH_SESSION_INVALID:[401,"工作台登入已失效，請從總管理端重新開啟。"],
      BUSINESS_FORBIDDEN:[403,"商家權限已更新，請重新開啟。"],
      PLATFORM_ADMIN_REQUIRED:[403,"總管理員權限已更新。"],
      PLATFORM_FEATURE_DISABLED:[403,"此商家尚未開通預約功能。"],
    };
    if (Object.hasOwn(native, reason)) throw new PlatformError(native[reason][0], reason, native[reason][1]);
    const error = mapDatabaseError(result.error);
    throw new PlatformError(error.status,error.code,error.message);
  }
  if (!result.data?.bookingId || typeof result.data.status !== "string")
    throw new PlatformError(503,"API_RESPONSE_UNCERTAIN","無法確認登記結果，請先查預約列表。");
  return result.data;
}

async function readNativeBookingStatusRecords(
  supabase: SupabaseClient, view: AdminBookingRecordView,
): Promise<Json[]> {
  try {
    return await adminBookings(supabase, view);
  } catch (error) {
    if (error instanceof ApiError) throw new PlatformError(error.status,error.code,error.message);
    throw error;
  }
}

export default { fetch: businessHandler('booking-api', handleRequest), nativeMemberProxy, readNativePhoneSlots, registerNativePhoneBooking, readNativeBookingStatusRecords };
