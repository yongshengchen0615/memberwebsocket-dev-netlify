import { validScopedLeaveCalendar } from '../_shared/technician-leave-calendar.mjs';
import { memberTechnicianPolicyInput } from '../_shared/member-booking-technician-policy.mjs';
import { bookingPriceOptions, withBookingPrices, bookingPriceError, pricePublishTime } from '../_shared/booking-price-publishing.mjs';
import { businessContext, businessEnv, serveBusiness } from '../_shared/business-runtime.ts';
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract, requireActiveAdminContract } from "../_shared/auth-contract.ts";
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';
import { workWindow, timeOnBusinessDate, clockTime } from "../_shared/booking-hours.ts";
import { displayStoreServiceName, normalizeStoreServiceName } from "../_shared/store-service-name.mjs";

type Json = Record<string, unknown>;
type Identity = { lineUserId: string; displayName: string; issuedAtMs: number };

const MAX_REQUEST_BYTES = 80_000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;
const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";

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

function env(name: string): string { return (businessEnv(name) || "").trim(); }
function allowedOrigins(): Set<string> {
  return new Set([(env("ALLOWED_ORIGINS") || "https://yongshengchen0615.github.io"), "https://develop--memberwebsocket-dev-netlify.netlify.app"].join(",").split(",").map((v) => v.trim()).filter(Boolean));
}
function corsHeaders(origin: string | null): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins().has(origin) ? origin : "",
    "Access-Control-Allow-Headers": "content-type, apikey",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}
function response(origin: string | null, payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" } });
}
function errorResponse(origin: string | null, error: unknown): Response {
  const apiError = error instanceof ApiError ? error : mapDatabaseError(error);
  return response(origin, { ok: false, status: apiError.status, error: { code: apiError.code, message: apiError.message, details: apiError.details } }, apiError.status);
}
function mapDatabaseError(error: unknown): ApiError {
  const priceError = bookingPriceError(error); if (priceError) return new ApiError(priceError.status, priceError.code, priceError.message);
  const raw = error as { message?: string; details?: string; code?: string };
  const message = `${raw?.message || ""} ${raw?.details || ""}`;
  const rules: Array<[string, number, string, string]> = [
    ["BOOKING_TECHNICIAN_UNAVAILABLE",409,"BOOKING_TECHNICIAN_UNAVAILABLE","此時段不在技師可服務時間內，請重新選擇。"],
    ["FRONTDESK_UNAVAILABLE",403,"FRONTDESK_UNAVAILABLE","櫃檯功能尚未開啟。"],
    ["BOOKING_SETTINGS_CONFLICT", 409, "BOOKING_SETTINGS_CONFLICT", "預約共用設定已被其他操作更新，請重新整理後再試。"],
    ["BOOKING_SETTINGS_MISSING", 503, "BOOKING_SETTINGS_MISSING", "預約共用設定尚未完成。"],
    ["INVALID_WORK_HOURS", 400, "INVALID_WORK_HOURS", "工作時段至少 5 分鐘，且不可為零長度。"],
    ["INVALID_SLOT_INTERVAL", 400, "INVALID_SLOT_INTERVAL", "切分間隔須為 5–120 分鐘的 5 分鐘倍數。"],
    ["INVALID_ADVANCE_DAYS", 400, "INVALID_ADVANCE_DAYS", "提前預約天數必須介於 0–365 天。"],
    ["INVALID_MAX_ADVANCE_DAYS", 400, "INVALID_MAX_ADVANCE_DAYS", "最遠可預約天數必須介於 0–365 天；0 代表不限制。"],
    ["INVALID_ADVANCE_WINDOW", 400, "INVALID_ADVANCE_WINDOW", "最遠可預約天數不可小於需要提前的天數。"],
    ["INVALID_BOOKING_NOTICE", 400, "INVALID_BOOKING_NOTICE", "預約說明不可超過 2,000 字。"],
    ["INVALID_STORE_SERVICE_MINUTES", 400, "INVALID_STORE_SERVICE_MINUTES", "店內服務分鐘必須介於 1–720 分鐘。"],
    ["INVALID_STORE_SERVICE_NAME", 400, "INVALID_STORE_SERVICE_NAME", "店內服務名稱須為不超過 60 字的單行文字。"],
    ["BOOKING_STORE_SERVICE_MISSING", 503, "BOOKING_STORE_SERVICE_MISSING", "店內服務系統設定不存在，請聯絡管理員。"],
    ["BOOKING_SERVICE_TYPE_ORDER_CONFLICT", 409, "BOOKING_SERVICE_TYPE_ORDER_CONFLICT", "項目類型排序已被其他操作變更，已重新載入最新資料，請再操作一次。"],
    ["INVALID_SERVICE_TYPE_ORDER", 400, "INVALID_SERVICE_TYPE_ORDER", "排序內容不完整或格式不正確，請重新整理。"],
    ["BOOKING_SERVICE_TYPE_IN_USE", 409, "BOOKING_SERVICE_TYPE_IN_USE", "此項目類型仍有預約項目使用，請先修改或刪除相關預約項目。"],
    ["BOOKING_SERVICE_TYPE_NOT_FOUND", 404, "BOOKING_SERVICE_TYPE_NOT_FOUND", "找不到這個項目類型。"],
    ["DUPLICATE_SERVICE_TYPE", 409, "DUPLICATE_SERVICE_TYPE", "已有相同名稱的項目類型。"],
    ["INVALID_SERVICE_TYPE_NAME", 400, "INVALID_SERVICE_TYPE_NAME", "項目類型名稱必須是 1–80 字。"],
    ["INVALID_BOOKING_REWARD_RULE", 400, "INVALID_BOOKING_REWARD_RULE", "自動集點必須同時設定服務分鐘與集點卡。"],
    ["INVALID_BOOKING_REWARD_MINUTES", 400, "INVALID_BOOKING_REWARD_MINUTES", "自動集點分鐘必須介於 1–10,080 分鐘。"],
    ["BOOKING_REWARD_POINT_CARD_UNAVAILABLE", 409, "BOOKING_REWARD_POINT_CARD_UNAVAILABLE", "所選集點卡目前不可發點，請選擇啟用且未過期的集點卡。"],
    ["BOOKING_SERVICE_TYPE_INVALID", 400, "BOOKING_SERVICE_TYPE_INVALID", "所選項目類型不存在，請重新選擇。"],
    ["BOOKING_SERVICE_NOT_FOUND", 404, "BOOKING_SERVICE_NOT_FOUND", "找不到這個預約項目。"],
    ["BOOKING_SERVICE_CONFLICT", 409, "BOOKING_SERVICE_CONFLICT", "預約項目已被其他操作更新，請重新整理後再試。"],
    ["BOOKING_SYSTEM_SERVICE_IMMUTABLE", 409, "BOOKING_SYSTEM_SERVICE_IMMUTABLE", "店內固定服務不可修改或刪除。"],
    ["INVALID_SERVICE_TITLE", 400, "INVALID_SERVICE_TITLE", "預約項目名稱必須是 1–100 字。"],
    ["INVALID_SERVICE_DURATION", 400, "INVALID_SERVICE_DURATION", "服務時間必須介於 1–720 分鐘。"],
    ["INVALID_SERVICE_PRICE", 400, "INVALID_SERVICE_PRICE", "價格必須是 0–10,000,000 元的整數。"],
    ["INVALID_BATCH_OPERATIONS", 400, "INVALID_BATCH_OPERATIONS", "批次操作必須包含 1–100 筆資料。"],
    ["INVALID_BATCH_OPERATION", 400, "INVALID_BATCH_OPERATION", "批次操作格式不正確。"],
    ["INVALID_SERVICE_ID", 400, "INVALID_SERVICE_ID", "預約項目識別碼格式不正確。"],
  ];
  for (const [needle, status, code, userMessage] of rules) if (message.includes(needle)) return new ApiError(status, code, userMessage);
  if (raw?.code === "23505") return new ApiError(409, "DUPLICATE_VALUE", "資料重複，請使用其他名稱。" );
  return new ApiError(500, "DATABASE_ERROR", "目前無法確認預約管理操作結果，請先查看紀錄，避免重複操作。" );
}
function dbClient(body: Record<string, any> = {}): SupabaseClient {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "服務尚未完成設定，請聯絡管理員。" );
  return withBookingPrices(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...bookingPriceOptions(body) }), body);
}
function asText(value: unknown, max = 1000): string { return String(value ?? "").trim().slice(0, max); }
function preserveText(value: unknown, max = 2000): string { return String(value ?? "").replace(/\r\n?/g, "\n").slice(0, max); }
function requireUuid(value: unknown, label: string): string {
  const text = asText(value, 60);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) throw new ApiError(400, "INVALID_INPUT", `${label}格式不正確。`);
  return text;
}
function normalizeTime(value: unknown): string {
  const text = asText(value, 8);
  const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(text);
  if (!match) throw new ApiError(400, "INVALID_WORK_HOURS", "時間格式不正確。" );
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || minute % 5 !== 0 || (text.length === 8 && !text.endsWith(":00"))) throw new ApiError(400, "INVALID_WORK_HOURS", "工作時間必須以 5 分鐘為單位。" );
  return `${match[1]}:${match[2]}`;
}
function timeToMinutes(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}
async function verifyLineIdToken(idToken: string): Promise<Identity> {
  return await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: env("LINE_ADMIN_CHANNEL_ID") || "2010791619",
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  }) as Identity;
}

async function authorizeAdmin(supabase: SupabaseClient, identity: Identity): Promise<void> {
  await requireActiveAdminContract({
    supabase,
    identity,
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  });
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function consumeRateLimit(supabase: SupabaseClient, identity: Identity, isWrite: boolean): Promise<void> {
  const { data, error } = await supabase.rpc("consume_api_rate_limit", {
    p_principal_hash: await sha256(identity.lineUserId), p_is_write: isWrite, p_cost: 1, p_read_limit: READ_LIMIT, p_write_limit: WRITE_LIMIT,
  });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。" );
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。" );
}
function settingsClient(row: any, storeService?: any): Json {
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
    appendFrontdeskCopyLink: row?.append_frontdesk_copy_link !== false,
    frontdeskCopySettingAvailable: businessContext()?.features?.frontdesk === true,
    pendingBookingLimit: Number(row?.pending_booking_limit ?? 0),
    phoneBookingNumber: String(row?.phone_booking_number || ""),
    storeServiceMinutes: Number(storeService?.duration_minutes || 10),
    storeServiceName: displayStoreServiceName(storeService?.title),
    bookingNotice: String(row?.booking_notice || ""),
    holidayNotice: String(row?.holiday_notice || ""),
    outOfRangeNotice: String(row?.out_of_range_notice || ""),
    allowMemberBookingEdit: row?.allow_member_booking_edit !== false,
    bookingReceiptReviewEnabled: row?.booking_receipt_review_enabled !== false,
    onsiteEditMessage: String(row?.onsite_edit_message || "此預約已超過線上可修改時間，請至現場洽詢修改預約。"),
    pendingMessage: String(row?.pending_message || "我們已收到您的預約申請，請等待管理員確認；確認後會再透過 LINE 通知您。"),
    reminderMessage: String(row?.reminder_message || "請準時到場；如需調整請至預約頁操作。"),
    reminderEnabled: row?.reminder_enabled === true,
    snapshotLocationRequired: row?.snapshot_location_required === true,
    snapshotLocations: Array.isArray(row?.snapshot_locations) ? row.snapshot_locations : [],
    ticketBookingRequired: row?.ticket_booking_required !== false,
    reminderTime: String(row?.reminder_time || "18:00:00").slice(0, 5),
    updatedAt: row?.updated_at || null,
  };
}
function serviceClient(row: any): Json {
  return { serviceId: row.id, title: row.title, serviceType: row.service_type || "", durationMinutes: Number(row.duration_minutes || 30), priceAmount: Number(row.price_amount || 0), priceVersion: row.price_version || null, nextPriceAt: row.next_price_at || null, requiresCompanionService: Boolean(row.requires_companion_service), ...(typeof row.female_requires_female_technician === "boolean" ? {femaleRequiresFemaleTechnician:row.female_requires_female_technician} : {}), isActive: Boolean(row.is_active), createdAt: row.created_at, updatedAt: row.updated_at };
}
function typeClient(row: any, reward?: any, card?: any): Json {
  return {
    id: row.id,
    name: row.name,
    sortOrder: Number(row.sort_order || 0),
    rewardMinutesPerPoint: reward ? Number(reward.minutes_per_point || 0) : null,
    rewardPointCardId: reward?.point_card_id || null,
    rewardPointCardTitle: card?.title || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
function pointCardClient(row: any): Json {
  return { id: row.id, cardId: row.card_id, title: row.title, status: row.status, expiryMode: row.expiry_mode, expiresOn: row.expires_on || null };
}
function taipeiDateText(): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
async function audit(supabase: SupabaseClient, identity: Identity, action: string, targetType: string, targetId: string, metadata: Json = {}): Promise<void> {
  const result = await supabase.from("booking_audit_events").insert({ actor_line_user_id: identity.lineUserId, actor_role: "admin", action, target_type: targetType, target_id: targetId, result: "success", metadata });
  if (result.error) console.error("booking admin audit failed");
}
async function manageRosterHours(supabase: SupabaseClient, enabled: boolean): Promise<Json> {
  if(!enabled)return {};
  // This projection is optional for the settings editor; a transient read
  // cannot turn a roster-managed merchant back into editable legacy hours.
  const result=await supabase.rpc("platform_booking_roster_hours_summary");
  return {rosterHours:result.error?null:(result.data??null)};
}
async function bootstrap(supabase: SupabaseClient): Promise<Json> {
  const [settings, types, services, storeService, rewards, cards] = await Promise.all([
    supabase.from("booking_settings").select("*").eq("id", 1).maybeSingle(),
    supabase.from("booking_service_types").select("*").order("sort_order", { ascending: true }).order("created_at", { ascending: true }),
    supabase.from("booking_services").select("*").is("deleted_at", null).neq("id", STORE_SERVICE_ID).order("created_at", { ascending: true }),
    supabase.from("booking_services").select("id,title,duration_minutes,is_active,deleted_at").eq("id", STORE_SERVICE_ID).is("deleted_at", null).maybeSingle(),
    supabase.from("booking_service_type_rewards").select("service_type_id,point_card_id,minutes_per_point"),
    supabase.from("point_cards").select("id,card_id,title,status,expiry_mode,expires_on,sort_order").order("sort_order", { ascending: true }).order("created_at", { ascending: true }),
  ]);
  if (settings.error) throw mapDatabaseError(settings.error);
  if (!settings.data) throw new ApiError(503, "BOOKING_SETTINGS_MISSING", "預約共用設定尚未完成。" );
  if (types.error) throw mapDatabaseError(types.error);
  if (services.error) throw mapDatabaseError(services.error);
  if (storeService.error) throw mapDatabaseError(storeService.error);
  if (rewards.error) throw mapDatabaseError(rewards.error);
  if (cards.error) throw mapDatabaseError(cards.error);
  if (!storeService.data) throw new ApiError(503, "BOOKING_STORE_SERVICE_MISSING", "店內服務系統設定不存在，請聯絡管理員。");

  const rewardByType = new Map((rewards.data || []).map((row: any) => [String(row.service_type_id), row]));
  const cardById = new Map((cards.data || []).map((row: any) => [String(row.id), row]));
  const today = taipeiDateText();
  const availableCards = (cards.data || []).filter((row: any) =>
    row.status === "active" && (row.expiry_mode === "unlimited" || (row.expires_on && String(row.expires_on) >= today))
  );

  return {
    settings: { ...settingsClient(settings.data, storeService.data),
      ...await manageRosterHours(supabase,settings.data.technician_hours_enabled===true) },
    serviceTypes: (types.data || []).map((row: any) => {
      const reward = rewardByType.get(String(row.id));
      return typeClient(row, reward, reward ? cardById.get(String(reward.point_card_id)) : null);
    }),
    serverNow: new Date().toISOString(),
    services: (services.data || []).map(serviceClient),
    pointCards: availableCards.map(pointCardClient),
  };
}
async function pendingMessageSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  if (typeof body.pendingMessage !== 'string') {
    throw new ApiError(400, 'INVALID_PENDING_MESSAGE', '請輸入預約申請等待確認訊息。');
  }
  const pendingMessage = preserveText(body.pendingMessage, 401);
  if (!pendingMessage.trim() || pendingMessage.length > 400) {
    throw new ApiError(400, 'INVALID_PENDING_MESSAGE', '預約申請訊息必須為 1–400 字。');
  }
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!expectedUpdatedAt) throw new ApiError(409, 'BOOKING_SETTINGS_CONFLICT', '設定版本已變更，請重新載入。');
  const result = await supabase.from('booking_settings')
    .update({ pending_message: pendingMessage, updated_by: identity.lineUserId })
    .eq('id', 1).eq('updated_at', expectedUpdatedAt)
    .select('pending_message,updated_at').maybeSingle();
  if (result.error) throw mapDatabaseError(result.error);
  if (!result.data) throw new ApiError(409, 'BOOKING_SETTINGS_CONFLICT', '設定已由其他管理員變更，請重新載入。');
  await audit(supabase, identity, 'BOOKING_PENDING_MESSAGE_UPDATED', 'booking_settings', '1', {
    length: pendingMessage.length,
  });
  return { pendingMessage: result.data.pending_message, updatedAt: result.data.updated_at };
}

async function reminderMessageSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  if (typeof body.reminderMessage !== 'string') {
    throw new ApiError(400, 'INVALID_REMINDER_MESSAGE', '請輸入預約提醒訊息。');
  }
  const reminderMessage = preserveText(body.reminderMessage, 401);
  if (!reminderMessage.trim() || reminderMessage.length > 400) {
    throw new ApiError(400, 'INVALID_REMINDER_MESSAGE', '提醒訊息必須為 1–400 字。');
  }
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!expectedUpdatedAt) throw new ApiError(409, 'BOOKING_SETTINGS_CONFLICT', '設定版本已變更，請重新載入。');
  const result = await supabase.from('booking_settings')
    .update({ reminder_message: reminderMessage, updated_by: identity.lineUserId })
    .eq('id', 1).eq('updated_at', expectedUpdatedAt)
    .select('reminder_message,updated_at').maybeSingle();
  if (result.error) throw mapDatabaseError(result.error);
  if (!result.data) throw new ApiError(409, 'BOOKING_SETTINGS_CONFLICT', '設定已由其他管理員變更，請重新載入。');
  await audit(supabase, identity, 'BOOKING_REMINDER_MESSAGE_UPDATED', 'booking_settings', '1', {
    length: reminderMessage.length,
  });
  return { reminderMessage: result.data.reminder_message, updatedAt: result.data.updated_at };
}

// One atomic version-checked update for all editable booking message texts.
async function messagesSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  if (Object.prototype.hasOwnProperty.call(body,"rejectionMessage")) throw new ApiError(410,"REJECTION_SETTINGS_MOVED","預約未通過訊息已移至櫃檯設定管理。");
  for (const key of ["bookingNotice", "pendingMessage", "reminderMessage"]) {
    if (typeof body[key] !== "string") throw new ApiError(400, "INVALID_BOOKING_MESSAGE", "請完整填寫訊息設定後再儲存。");
  }
  const bookingNotice = preserveText(body.bookingNotice, 2001);
  const pendingMessage = preserveText(body.pendingMessage, 401);
  const reminderMessage = preserveText(body.reminderMessage, 401);
  // Older cached clients may send only the original three fields; preserve the
  // configured onsite text rather than silently resetting it.
  const hasOnsiteEditMessage = Object.prototype.hasOwnProperty.call(body, "onsiteEditMessage");
  if (hasOnsiteEditMessage && typeof body.onsiteEditMessage !== "string") {
    throw new ApiError(400, "INVALID_ONSITE_EDIT_MESSAGE", "現場修改提醒必須為 1–400 字。");
  }
  const onsiteEditMessage = hasOnsiteEditMessage ? preserveText(body.onsiteEditMessage, 401) : undefined;
  // Retired inputs still validate for cached clients; never write or erase historic texts.
  const hasHolidayNotice = Object.prototype.hasOwnProperty.call(body, "holidayNotice");
  if (hasHolidayNotice && typeof body.holidayNotice !== "string") throw new ApiError(400, "INVALID_HOLIDAY_NOTICE", "休假提醒格式不正確。");
  const holidayNotice = hasHolidayNotice ? preserveText(body.holidayNotice, 401) : undefined;
  if (hasHolidayNotice && (holidayNotice?.length ?? 0) > 400) throw new ApiError(400, "INVALID_HOLIDAY_NOTICE", "休假提醒不可超過 400 字。");
  const hasOutOfRangeNotice = Object.prototype.hasOwnProperty.call(body, "outOfRangeNotice");
  if (hasOutOfRangeNotice && typeof body.outOfRangeNotice !== "string") throw new ApiError(400, "INVALID_OUT_OF_RANGE_NOTICE", "超出可預約範圍提醒格式不正確。");
  const outOfRangeNotice = hasOutOfRangeNotice ? preserveText(body.outOfRangeNotice, 401) : undefined;
  if (hasOutOfRangeNotice && (outOfRangeNotice?.length ?? 0) > 400) throw new ApiError(400, "INVALID_OUT_OF_RANGE_NOTICE", "超出可預約範圍提醒不可超過 400 字。");
  if (hasOnsiteEditMessage && (!onsiteEditMessage?.trim() || onsiteEditMessage.length > 400)) {
    throw new ApiError(400, "INVALID_ONSITE_EDIT_MESSAGE", "現場修改提醒必須為 1–400 字。");
  }
  if (bookingNotice.length > 2000) throw new ApiError(400, "INVALID_BOOKING_NOTICE", "預約說明不可超過 2,000 字。");
  if (!pendingMessage.trim() || pendingMessage.length > 400) throw new ApiError(400, "INVALID_PENDING_MESSAGE", "預約申請訊息必須為 1–400 字。");
  if (!reminderMessage.trim() || reminderMessage.length > 400) throw new ApiError(400, "INVALID_REMINDER_MESSAGE", "預約提醒訊息必須為 1–400 字。");
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  if (!expectedUpdatedAt) throw new ApiError(409, "BOOKING_SETTINGS_CONFLICT", "設定版本已變更，請重新載入。");
  const result = await supabase.from("booking_settings")
    .update({
      booking_notice: bookingNotice,
      pending_message: pendingMessage,
      reminder_message: reminderMessage,
      ...(hasOnsiteEditMessage ? { onsite_edit_message: onsiteEditMessage } : {}),
      updated_by: identity.lineUserId,
    })
    .eq("id", 1).eq("updated_at", expectedUpdatedAt)
    .select("booking_notice,pending_message,reminder_message,onsite_edit_message,holiday_notice,out_of_range_notice,updated_at").maybeSingle();
  if (result.error) throw mapDatabaseError(result.error);
  if (!result.data) throw new ApiError(409, "BOOKING_SETTINGS_CONFLICT", "設定已由其他管理員變更，請重新載入。");
  await audit(supabase, identity, "BOOKING_MESSAGES_UPDATED", "booking_settings", "1", {
    noticeLength: bookingNotice.length,
    pendingLength: pendingMessage.length,
    reminderLength: reminderMessage.length,
    ...(hasOnsiteEditMessage ? { onsiteEditLength: onsiteEditMessage?.length ?? 0 } : {}),
  });
  return {
    messages: {
      bookingNotice: result.data.booking_notice,
      pendingMessage: result.data.pending_message,
      reminderMessage: result.data.reminder_message,
      onsiteEditMessage: result.data.onsite_edit_message,
      holidayNotice: result.data.holiday_notice,
      outOfRangeNotice: result.data.out_of_range_notice,
    },
    updatedAt: result.data.updated_at,
  };
}

async function settingsSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const storeServiceName = normalizeStoreServiceName(body.storeServiceName);
  if (storeServiceName === null) throw new ApiError(400, "INVALID_STORE_SERVICE_NAME", "店內服務名稱須為不超過 60 字的單行文字。");
  const legacyReminder = await supabase.from("booking_settings")
    .select("*").eq("id",1).single();
  if (legacyReminder.error) throw mapDatabaseError(legacyReminder.error);
  const usesRoster = legacyReminder.data.technician_hours_enabled === true;
  const workStartTime = usesRoster ? String(legacyReminder.data.work_start_time).slice(0,5) : normalizeTime(body.workStartTime);
  const workEndTime = usesRoster ? String(legacyReminder.data.work_end_time).slice(0,5) : normalizeTime(body.workEndTime);
  if (body.maxEndOverrunMinutes !== undefined && (!Number.isInteger(body.maxEndOverrunMinutes)
    || Number(body.maxEndOverrunMinutes) < 0 || Number(body.maxEndOverrunMinutes) > 1439)) {
    throw new ApiError(400, "INVALID_BOOKING_END_OVERRUN_MINUTES", "最多超過工作結束時間必須介於 0–1439 分鐘。");
  }
  let slotIntervalMinutes = Number(body.slotIntervalMinutes);
  if (body.slotIntervalMinutes === undefined) {
    slotIntervalMinutes = Number(legacyReminder.data.slot_interval_minutes);
  }
  const minAdvanceDays = Number(body.minAdvanceDays);
  const maxAdvanceDays = Number(body.maxAdvanceDays);
  const maxAdvanceMonths = body.maxAdvanceMonths;
  if (maxAdvanceMonths !== undefined && maxAdvanceMonths !== null && (typeof maxAdvanceMonths !== "number" || !Number.isInteger(maxAdvanceMonths) || maxAdvanceMonths < 0 || maxAdvanceMonths > 12)) {
    throw new ApiError(400, "INVALID_MAX_ADVANCE_MONTHS", "最多可預約月份須介於 0–12；留空代表不限。");
  }
  const storeServiceMinutes = Number(body.storeServiceMinutes);
  const phoneBookingNumber = body.phoneBookingNumber === undefined ? null : String(body.phoneBookingNumber ?? "").trim();
  // Existing clients may still submit bookingNotice. New shared settings saves
  // preserve the current notice without requiring the message editor in this tab.
  const bookingNotice = body.bookingNotice === undefined
    ? String(legacyReminder.data.booking_notice || "")
    : preserveText(body.bookingNotice, 2001);
  if (!usesRoster && (workStartTime === workEndTime || workWindow(workStartTime, workEndTime).end - timeToMinutes(workStartTime) < 5)) throw new ApiError(400, "INVALID_WORK_HOURS", "工作時段不可為零長度。" );
  if (!Number.isInteger(slotIntervalMinutes) || slotIntervalMinutes < 5 || slotIntervalMinutes > 120 || slotIntervalMinutes % 5 !== 0) throw new ApiError(400, "INVALID_SLOT_INTERVAL", "切分間隔須為 5–120 分鐘的 5 分鐘倍數。" );
  if (!Number.isInteger(minAdvanceDays) || minAdvanceDays < 0 || minAdvanceDays > 365) throw new ApiError(400, "INVALID_ADVANCE_DAYS", "提前預約天數必須介於 0–365 天。" );
  if (!Number.isInteger(maxAdvanceDays) || maxAdvanceDays < 0 || maxAdvanceDays > 365) throw new ApiError(400, "INVALID_MAX_ADVANCE_DAYS", "最遠可預約天數必須介於 0–365 天；0 代表不限制。" );
  if (maxAdvanceDays > 0 && maxAdvanceDays < minAdvanceDays) throw new ApiError(400, "INVALID_ADVANCE_WINDOW", "最遠可預約天數不可小於需要提前的天數。" );
  if (!Number.isInteger(storeServiceMinutes) || storeServiceMinutes < 1 || storeServiceMinutes > 720) throw new ApiError(400, "INVALID_STORE_SERVICE_MINUTES", "店內服務分鐘必須介於 1–720 分鐘。" );
  if (phoneBookingNumber && (phoneBookingNumber.length > 25 || !/^[+]?[0-9][0-9 ()-]{4,24}$/.test(phoneBookingNumber) || (phoneBookingNumber.match(/[0-9]/g) || []).length < 6 || (phoneBookingNumber.match(/[0-9]/g) || []).length > 15)) throw new ApiError(400, "INVALID_PHONE_BOOKING_NUMBER", "店家電話格式不正確。");
  if (bookingNotice.length > 2000) throw new ApiError(400, "INVALID_BOOKING_NOTICE", "預約說明不可超過 2,000 字。" );
  if (body.snapshotLocationRequired !== undefined && typeof body.snapshotLocationRequired !== "boolean") throw new ApiError(400, "INVALID_SNAPSHOT_LOCATION_POLICY", "請選擇是否要求快照定位。");
  if (body.ticketBookingRequired !== undefined && typeof body.ticketBookingRequired !== "boolean") throw new ApiError(400, "INVALID_TICKET_BOOKING_POLICY", "請選擇使用票券是否需要預約。");
  const snapshotLocations = body.snapshotLocations;
  if (!Array.isArray(snapshotLocations) || snapshotLocations.length > 20 || snapshotLocations.some((location: any) =>
    !location || typeof location !== "object" || typeof location.name !== "string"
    || !location.name.trim() || location.name.trim().length > 100
    || typeof location.latitude !== "number" || !Number.isFinite(location.latitude) || Math.abs(location.latitude) > 90
    || typeof location.longitude !== "number" || !Number.isFinite(location.longitude) || Math.abs(location.longitude) > 180
    || !Number.isInteger(location.radiusMeters) || location.radiusMeters < 50 || location.radiusMeters > 2000)) {
    throw new ApiError(400, "SNAPSHOT_LOCATION_CONFIG_INVALID", "快照地點名稱、座標或半徑設定不正確。");
  }
  if (body.snapshotLocationRequired === true && snapshotLocations.length === 0) {
    throw new ApiError(400, "SNAPSHOT_LOCATION_NOT_CONFIGURED", "請先設定至少一個允許快照的地點。");
  }
  const slotBufferMinutes = usesRoster ? null : body.slotBufferMinutes ?? null;
  if (slotBufferMinutes !== null && (typeof slotBufferMinutes !== "number" || !Number.isInteger(slotBufferMinutes) || slotBufferMinutes < 0 || slotBufferMinutes > 120)) {
    throw new ApiError(400, "INVALID_BOOKING_SLOT_BUFFER", "預約緩衝時間必須介於 0–120 分鐘。");
  }
  const expectedUpdatedAt = asText(body.expectedUpdatedAt, 80);
  const pendingBookingLimit = body.pendingBookingLimit;
  if (pendingBookingLimit !== undefined && (typeof pendingBookingLimit !== "number"
    || !Number.isInteger(pendingBookingLimit) || pendingBookingLimit < 0 || pendingBookingLimit > 100)) {
    throw new ApiError(400, "INVALID_PENDING_BOOKING_LIMIT", "每位用戶待確認預約上限必須介於 0–100 筆；0 代表不限制。");
  }
  const appendFrontdeskCopyLink = body.appendFrontdeskCopyLink;
  if (appendFrontdeskCopyLink !== undefined) {
    if (typeof appendFrontdeskCopyLink !== "boolean")
      throw new ApiError(400,"PLATFORM_INVALID_INPUT","請選擇是否附上櫃檯入口網址。");
    if (businessContext()?.features?.frontdesk !== true)
      throw new ApiError(403,"FRONTDESK_UNAVAILABLE","櫃檯功能尚未開啟。");
  }
  const {allowMemberBookingEdit, bookingReceiptReviewEnabled} = body;
  const memberOptionsChanged = allowMemberBookingEdit !== undefined || bookingReceiptReviewEnabled !== undefined;
  if ([allowMemberBookingEdit, bookingReceiptReviewEnabled].some(value => value !== undefined && typeof value !== "boolean"))
    throw new ApiError(400, "PLATFORM_INVALID_INPUT", "請確認會員改約與收據送審設定。");
  const result = await supabase.rpc(memberOptionsChanged ? "save_booking_shared_settings_v16"
    : appendFrontdeskCopyLink !== undefined ? "save_booking_shared_settings_v15"
    : maxAdvanceMonths === undefined ? "save_booking_shared_settings_v13" : "save_booking_shared_settings_v14", {
    ...(memberOptionsChanged ? {
      p_allow_member_booking_edit: allowMemberBookingEdit ?? null,
      p_booking_receipt_review_enabled: bookingReceiptReviewEnabled ?? null,
    } : {}),
    ...(memberOptionsChanged || appendFrontdeskCopyLink !== undefined ? { p_append_frontdesk_copy_link: appendFrontdeskCopyLink ?? null,
      p_change_max_advance_months: maxAdvanceMonths !== undefined, p_max_advance_months: maxAdvanceMonths ?? null }
      : maxAdvanceMonths === undefined ? {} : { p_max_advance_months: maxAdvanceMonths }),
    p_pending_booking_limit: pendingBookingLimit ?? null,
    p_store_service_name: storeServiceName ?? null,
    p_max_end_overrun_minutes: usesRoster ? null : body.maxEndOverrunMinutes ?? null,
    p_slot_buffer_minutes: slotBufferMinutes,
    p_phone_booking_number: phoneBookingNumber,
    p_snapshot_locations: snapshotLocations,
    p_ticket_booking_required: body.ticketBookingRequired ?? null,
    p_snapshot_location_required: body.snapshotLocationRequired ?? null,
    p_work_start_time: `${workStartTime}:00`,
    p_work_end_time: `${workEndTime}:00`,
    p_slot_interval_minutes: slotIntervalMinutes,
    p_min_advance_days: minAdvanceDays,
    p_max_advance_days: maxAdvanceDays,
    p_booking_notice: bookingNotice,
    p_store_service_minutes: storeServiceMinutes,
    p_reminder_enabled: legacyReminder.data.reminder_enabled === true,
    p_reminder_time: legacyReminder.data.reminder_time,
    p_expected_updated_at: expectedUpdatedAt || null,
    p_actor: identity.lineUserId,
  });
  if (result.error) throw mapDatabaseError(result.error);
  if (!result.data?.settings || typeof result.data?.store_service_name !== "string") {
    throw new ApiError(503, "BOOKING_SETTINGS_MISSING", "無法確認所儲存的預約共用設定。");
  }
  const settings = settingsClient(result.data.settings, {
    duration_minutes: storeServiceMinutes, title: result.data.store_service_name,
  });
  if (usesRoster) return {settings:{...settings,...await manageRosterHours(supabase,true)},preview:null};
  const previewDate = taipeiDateText();
  const window = workWindow(workStartTime, workEndTime);
  return { settings, preview: { businessDate: previewDate, startAt: timeOnBusinessDate(previewDate, window.start), endAt: timeOnBusinessDate(previewDate, window.end), firstSlots: Array.from({ length: Math.min(4, Math.ceil((window.end - window.start) / slotIntervalMinutes)) }, (_, n) => clockTime(window.start + n * slotIntervalMinutes)) } };
}
function normalizeRewardRule(body: Json): { provided: boolean; minutes: number | null; pointCardId: string | null } {
  const provided = Object.prototype.hasOwnProperty.call(body, "rewardMinutesPerPoint")
    || Object.prototype.hasOwnProperty.call(body, "rewardPointCardId");
  if (!provided) return { provided: false, minutes: null, pointCardId: null };

  const rawMinutes = body.rewardMinutesPerPoint;
  const rawCard = asText(body.rewardPointCardId, 60);
  const disabled = (rawMinutes === null || rawMinutes === undefined || rawMinutes === "" || Number(rawMinutes) === 0) && !rawCard;
  if (disabled) return { provided: true, minutes: null, pointCardId: null };

  const minutes = Number(rawMinutes);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 10080) {
    throw new ApiError(400, "INVALID_BOOKING_REWARD_MINUTES", "自動集點分鐘必須介於 1–10,080 分鐘。");
  }
  if (!rawCard) throw new ApiError(400, "INVALID_BOOKING_REWARD_RULE", "請選擇要自動加點的集點卡。");
  return { provided: true, minutes, pointCardId: requireUuid(rawCard, "集點卡") };
}

async function typeCreate(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  if (Object.hasOwn(body,"femaleRequiresFemaleTechnician")) throw new ApiError(409,"BOOKING_SERVICE_GENDER_RULE_MOVED","女性顧客服務限制已移至個別預約項目，請重新整理後設定。");
  const name = asText(body.name, 80);
  if (!name) throw new ApiError(400, "INVALID_SERVICE_TYPE_NAME", "項目類型名稱必須是 1–80 字。" );
  const reward = normalizeRewardRule(body);
  const result = await supabase.rpc("save_booking_service_type", {
    p_type_id: null,
    p_name: name,
    p_reward_minutes_per_point: reward.minutes,
    p_reward_point_card_id: reward.pointCardId,
    p_actor: identity.lineUserId,
  });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICE_TYPE_CREATED", "booking_service_type", String(result.data?.id || ""), {
    name, rewardMinutesPerPoint: reward.minutes, rewardPointCardId: reward.pointCardId,
  });
  return await bootstrap(supabase);
}

async function typeUpdate(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  if (Object.hasOwn(body,"femaleRequiresFemaleTechnician")) throw new ApiError(409,"BOOKING_SERVICE_GENDER_RULE_MOVED","女性顧客服務限制已移至個別預約項目，請重新整理後設定。");
  const typeId = requireUuid(body.typeId, "項目類型");
  const name = asText(body.name, 80);
  if (!name) throw new ApiError(400, "INVALID_SERVICE_TYPE_NAME", "項目類型名稱必須是 1–80 字。" );

  let reward = normalizeRewardRule(body);
  if (!reward.provided) {
    const current = await supabase.from("booking_service_type_rewards")
      .select("minutes_per_point,point_card_id")
      .eq("service_type_id", typeId)
      .maybeSingle();
    if (current.error) throw mapDatabaseError(current.error);
    reward = {
      provided: false,
      minutes: current.data ? Number(current.data.minutes_per_point) : null,
      pointCardId: current.data?.point_card_id || null,
    };
  }

  const result = await supabase.rpc("save_booking_service_type", {
    p_type_id: typeId,
    p_name: name,
    p_reward_minutes_per_point: reward.minutes,
    p_reward_point_card_id: reward.pointCardId,
    p_actor: identity.lineUserId,
  });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICE_TYPE_UPDATED", "booking_service_type", typeId, {
    name, rewardMinutesPerPoint: reward.minutes, rewardPointCardId: reward.pointCardId,
  });
  return await bootstrap(supabase);
}
async function typeReorder(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const orders = body.typeOrders;
  if (!Array.isArray(orders) || orders.length < 1 || orders.length > 1001) {
    throw new ApiError(400, "INVALID_SERVICE_TYPE_ORDER", "排序內容不完整，請重新整理。");
  }
  const ids: string[] = [];
  const versions: string[] = [];
  for (const entry of orders) {
    if (!entry || typeof entry !== "object" || typeof entry.expectedUpdatedAt !== "string"
      || !entry.expectedUpdatedAt || !Number.isFinite(Date.parse(entry.expectedUpdatedAt))) {
      throw new ApiError(400, "INVALID_SERVICE_TYPE_ORDER", "排序版本不正確，請重新整理。");
    }
    ids.push(requireUuid(entry.typeId, "項目類型"));
    versions.push(entry.expectedUpdatedAt);
  }
  if (new Set(ids).size !== ids.length) {
    throw new ApiError(400, "INVALID_SERVICE_TYPE_ORDER", "不可重複排列相同的項目類型。");
  }
  const result = await supabase.rpc("reorder_booking_service_types", {
    p_type_ids: ids, p_expected_updated_at: versions,
  });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICE_TYPES_REORDERED", "booking_service_type", "catalog", {
    typeCount: ids.length,
  });
  return { reordered: true };
}

async function typeDelete(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const typeId = requireUuid(body.typeId, "項目類型");
  const result = await supabase.rpc("delete_booking_service_type", { p_type_id: typeId, p_actor: identity.lineUserId });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICE_TYPE_DELETED", "booking_service_type", typeId);
  return await bootstrap(supabase);
}
async function serviceSave(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const serviceId = asText(body.serviceId, 60);
  if (serviceId) requireUuid(serviceId, "預約項目");
  if (serviceId === STORE_SERVICE_ID) throw new ApiError(409, "BOOKING_SYSTEM_SERVICE_IMMUTABLE", "店內固定服務不可修改或刪除。" );
  const title = asText(body.title, 100);
  const typeInput = asText(body.serviceType, 80);
  const durationMinutes = Number(body.durationMinutes);
  const priceAmount = Number(body.priceAmount);
  const femaleRule = body.femaleRequiresFemaleTechnician;
  if (femaleRule !== undefined && typeof femaleRule !== "boolean") throw new ApiError(400,"INVALID_SERVICE_GENDER_RULE","請確認預約項目的性別限制。");
  // An omitted field from an older admin must not reset a rule during edit.
  const genderPatch = femaleRule === undefined ? {} : { female_requires_female_technician: femaleRule };
  const requiresCompanionProvided = Object.prototype.hasOwnProperty.call(body, "requiresCompanionService");
  const requestedRequiresCompanionService = body.requiresCompanionService === true;
  let requiresCompanionService = requestedRequiresCompanionService;
  const isActive = body.isActive !== false;
  if (!title) throw new ApiError(400, "INVALID_SERVICE_TITLE", "預約項目名稱不可空白。" );
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > 720) throw new ApiError(400, "INVALID_SERVICE_DURATION", "服務時間必須介於 1–720 分鐘。" );
  if (!Number.isSafeInteger(priceAmount) || priceAmount < 0 || priceAmount > 10_000_000) throw new ApiError(400, "INVALID_SERVICE_PRICE", "價格必須是 0–10,000,000 元的整數。" );
  const typeResult = await supabase.from("booking_service_types").select("name").ilike("name", typeInput).maybeSingle();
  if (typeResult.error) throw mapDatabaseError(typeResult.error);
  if (!typeResult.data) throw new ApiError(400, "BOOKING_SERVICE_TYPE_INVALID", "所選項目類型不存在，請重新選擇。" );
  const serviceType = typeResult.data.name;
  let saved: any;
  if (serviceId) {
    const current = await supabase.from("booking_services").select("updated_at,requires_companion_service").eq("id", serviceId).is("deleted_at", null).maybeSingle();
    if (current.error) throw mapDatabaseError(current.error);
    if (!current.data) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "找不到這個預約項目。" );
    const expected = asText(body.expectedUpdatedAt, 80);
    if (expected && new Date(current.data.updated_at).getTime() !== new Date(expected).getTime()) throw new ApiError(409, "BOOKING_SERVICE_CONFLICT", "預約項目已被其他操作更新，請重新整理後再試。" );
    requiresCompanionService = requiresCompanionProvided ? requestedRequiresCompanionService : Boolean(current.data.requires_companion_service);
    const patch = { title, description: `__TYPE__:${serviceType}`, service_type: serviceType, duration_minutes: durationMinutes, price_amount: priceAmount, requires_companion_service: requiresCompanionService, is_active: isActive, counts_toward_membership: true, ...genderPatch };
    const updated = await supabase.from("booking_services").update(patch)
      .eq("id", serviceId)
      .is("deleted_at", null)
      .eq("updated_at", current.data.updated_at)
      .select("*")
      .maybeSingle();
    if (updated.error) throw mapDatabaseError(updated.error);
    if (!updated.data) throw new ApiError(409, "BOOKING_SERVICE_CONFLICT", "預約項目已被其他操作更新，請重新整理後再試。" );
    saved = updated.data;
    await audit(supabase, identity, "BOOKING_SERVICE_UPDATED", "booking_service", serviceId, { durationMinutes, priceAmount, serviceType, requiresCompanionService, ...(femaleRule !== undefined ? {femaleRequiresFemaleTechnician:femaleRule} : {}) });
  } else {
    const patch = { title, description: `__TYPE__:${serviceType}`, service_type: serviceType, duration_minutes: durationMinutes, price_amount: priceAmount, requires_companion_service: requiresCompanionService, is_active: isActive, counts_toward_membership: true, ...genderPatch };
    const inserted = await supabase.from("booking_services").insert({ ...patch, created_by: identity.lineUserId }).select("*").single();
    if (inserted.error) throw mapDatabaseError(inserted.error);
    saved = inserted.data;
    await audit(supabase, identity, "BOOKING_SERVICE_CREATED", "booking_service", String(saved.id), { durationMinutes, priceAmount, serviceType, requiresCompanionService, ...(femaleRule !== undefined ? {femaleRequiresFemaleTechnician:femaleRule} : {}) });
  }
  return { service: serviceClient(saved) };
}
async function serviceDelete(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const serviceId = requireUuid(body.serviceId, "預約項目");
  const operation = { op: "delete", serviceId, expectedUpdatedAt: asText(body.expectedUpdatedAt, 80) };
  const result = await supabase.rpc("apply_booking_service_batch", { p_operations: [operation], p_actor: identity.lineUserId });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICE_DELETED", "booking_service", serviceId);
  return { summary: result.data };
}
async function servicesBatch(supabase: SupabaseClient, identity: Identity, body: Json): Promise<Json> {
  const operations = Array.isArray(body.operations) ? body.operations : [];
  if (!operations.length || operations.length > 100) throw new ApiError(400, "INVALID_BATCH_OPERATIONS", "批次操作必須包含 1–100 筆資料。" );
  if (operations.some((operation:any) => operation && Object.hasOwn(operation,"femaleRequiresFemaleTechnician")
      && typeof operation.femaleRequiresFemaleTechnician !== "boolean")) {
    throw new ApiError(400,"INVALID_SERVICE_GENDER_RULE","請確認每個預約項目的性別限制。");
  }
  const result = await supabase.rpc("apply_booking_service_batch", { p_operations: operations, p_actor: identity.lineUserId });
  if (result.error) throw mapDatabaseError(result.error);
  await audit(supabase, identity, "BOOKING_SERVICES_BATCH_APPLIED", "booking_service_batch", crypto.randomUUID(), { count: operations.length, summary: result.data as Json });
  return { summary: result.data };
}

async function priceAction(supabase: SupabaseClient, identity: Identity, action: string, body: Json): Promise<Json> {
  if (body.pricePublishing !== true) throw new ApiError(403, 'PRICE_PUBLISHING_REQUIRED', '此入口尚未啟用價格發佈。');
  if (action === 'admin.booking.price.catalog') {
    const result = await supabase.rpc('booking_price_catalog', { p_service_id: requireUuid(body.serviceId, '預約項目') });
    if (result.error) throw mapDatabaseError(result.error);
    return { publications: result.data || [] };
  }
  const requestId = asText(body.requestId, 100);
  if (!requestId || !/^[a-zA-Z0-9:_-]{1,80}$/.test(requestId)) throw new ApiError(400, 'INVALID_PRICE_REQUEST', '請重新開啟價格設定後再試。');
  let name: string, args: Record<string, unknown>;
  if (action === 'admin.booking.price.cancel') {
    name = 'booking_price_cancel';
    args = { p_id: requireUuid(body.publicationId, '價格紀錄'), p_expected_updated_at: asText(body.expectedUpdatedAt, 100), p_actor: identity.lineUserId, p_request_id: requestId };
  } else {
    const price = Number(body.priceAmount);
    if (typeof body.priceAmount !== 'number' || !Number.isSafeInteger(price) || price < 0 || price > 10_000_000) throw new ApiError(400, 'INVALID_SERVICE_PRICE', '價格必須是 0–10,000,000 元的整數。');
    if (!['immediate', 'scheduled'].includes(String(body.mode))) throw new ApiError(400, 'INVALID_PRICE_PUBLISH_TIME', '請選擇立即或定時發佈。');
    const at = pricePublishTime(body.mode, body.publishAt);
    const common = { p_price: price, p_publish_at: at, p_request_id: requestId, p_actor: identity.lineUserId, p_expected_version: requireUuid(body.expectedPriceVersion, '價格版本') };
    if (action === 'admin.booking.price.reschedule') {
      name = 'booking_price_reschedule';
      args = { ...common, p_id: requireUuid(body.publicationId, '價格紀錄'), p_expected_updated_at: asText(body.expectedUpdatedAt, 100) };
    } else {
      name = 'booking_price_publish';
      args = { ...common, p_service_id: requireUuid(body.serviceId, '預約項目') };
    }
  }
  const result = await supabase.rpc(name, args);
  if (result.error) throw mapDatabaseError(result.error);
  return { publication: result.data };
}

async function legacyBookingClosures(supabase: SupabaseClient, identity: Identity, body: Json, archive: boolean): Promise<Json> {
  const tenant = businessContext();
  if (!tenant || tenant.owner_line_user_id !== identity.lineUserId)
    throw new ApiError(403, "LEGACY_CLOSURE_FORBIDDEN", "僅此商家的擁有者可以解除舊休假限制。");
  const item = archive ? asText(body.calendarItemId, 120) : null;
  const version = archive ? asText(body.expectedUpdatedAt, 80) : null;
  if (archive && (!item || !version || !Number.isFinite(Date.parse(version))))
    throw new ApiError(409, "CONFLICT", "休假限制已更新，請重新整理後再操作。");
  const result = await supabase.rpc("platform_booking_legacy_closures", {
    p_actor: identity.lineUserId, p_issued_at: new Date(identity.issuedAtMs).toISOString(), p_item: item, p_version: version,
  });
  if (result.error?.message?.includes("LEGACY_CLOSURE_FORBIDDEN")) throw new ApiError(403,"LEGACY_CLOSURE_FORBIDDEN","商家預約權限已變更。");
  if (result.error?.message?.includes("LEGACY_CLOSURE_CONFLICT")) throw new ApiError(409,"CONFLICT","休假限制已更新，請重新整理後再操作。");
  if (result.error) throw new ApiError(503,"LEGACY_CLOSURE_UNAVAILABLE","暫時無法更新舊休假限制。");
  return archive ? { closure: result.data } : { closures: result.data };
}

async function technicianLeaveCalendar(supabase: SupabaseClient, body: Json): Promise<Json> {
  const startDate = typeof body.startDate === 'string' ? body.startDate : '';
  const endDate = typeof body.endDate === 'string' ? body.endDate : '';
  const parseDate = (text: string) => {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(text)) return NaN;
    const date = new Date(text + 'T00:00:00Z');
    return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === text ? date.valueOf() : NaN;
  };
  const start = parseDate(startDate);
  const end = parseDate(endDate);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 365 * 86_400_000)
    throw new ApiError(400, 'INVALID_TECHNICIAN_LEAVE_RANGE', '無法確認要顯示的技師休假日期。');
  // The business-runtime client binds the verified tenant to the service RPC.
  const range = { p_start_date: startDate, p_end_date: endDate };
  if (body.scope === 'activity-exclusive') {
    const tenant = businessContext();
    if (!body.business || !tenant?.verifiedAdmin?.actor || tenant.slug !== body.business ||
        typeof tenant.id !== 'string' || tenant.runtime_schema !== 'business_' + tenant.id.replaceAll('-', ''))
      throw new ApiError(403, 'BUSINESS_FORBIDDEN', '目前沒有此商家的技師休假日曆權限。');
    const result = await supabase.rpc('platform_admin_booking_activity_exclusive_leave_calendar', range);
    if (result.error || !validScopedLeaveCalendar(result.data, body.scope, startDate, endDate))
      throw new ApiError(503, 'TECHNICIAN_LEAVE_CALENDAR_UNAVAILABLE', '暫時無法載入技師休假標記。');
    return result.data;
  }
  const primaryOnly = body.scope === 'primary';
  if (body.scope !== undefined && !primaryOnly)
    throw new ApiError(400, 'INVALID_TECHNICIAN_LEAVE_SCOPE', '無法確認要顯示的技師休假範圍。');
  // The legacy unscoped admin has no merchant technician portal.
  if (!body.business) return { technicianLeaves: [] };
  const result = await supabase.rpc(primaryOnly
    ? 'platform_admin_booking_primary_technician_leave_calendar'
    : 'platform_admin_booking_technician_leave_calendar', range);
  if (result.error || !Array.isArray(result.data) ||
      (primaryOnly && !validScopedLeaveCalendar({scope:'primary', technicianLeaves:result.data}, body.scope, startDate, endDate)))
    throw new ApiError(503, 'TECHNICIAN_LEAVE_CALENDAR_UNAVAILABLE', '暫時無法載入技師休假標記。');
  return { ...(primaryOnly ? {scope: 'primary'} : {}), technicianLeaves: result.data.map(row => ({
    technicianId: String(row?.technicianId || ''),
    displayName: String(row?.displayName || '').slice(0, 120),
    startDate: String(row?.startDate || ''),
    endDate: String(row?.endDate || ''),
  })) };
}

async function route(supabase: SupabaseClient, identity: Identity, action: string, body: Json): Promise<Json> {
  if (action === "admin.booking.member-technicians.get" || action === "admin.booking.member-technicians.save") {
    const tenant = businessContext();
    if (tenant && tenant.features?.membership !== true) throw new ApiError(403,"BUSINESS_FORBIDDEN","目前沒有會員管理權限。");
    const write = action.endsWith(".save");
    const input: { lineUserId: string; expectedUpdatedAt?: string; allowedTechnicianIds?: string[] | null; requirePrimaryTechnician?: boolean } | null = memberTechnicianPolicyInput(body,write);
    if (!input) throw new ApiError(400,"PLATFORM_INVALID_INPUT","請確認會員、技師及目前設定版本。");
    const result=await supabase.rpc("admin_member_booking_technician_policy",{
      p_actor:identity.lineUserId,p_line_user_id:input.lineUserId,p_write:write,
      p_expected_updated_at:input.expectedUpdatedAt??null,p_technicians:input.allowedTechnicianIds??null,
      ...(Object.hasOwn(input,'requirePrimaryTechnician')?{p_require_primary:input.requirePrimaryTechnician}:{}),
    });
    if(result.error){
      const code=String(result.error.message||"");
      if(code.includes("PLATFORM_CONFLICT"))throw new ApiError(409,"CONFLICT","會員設定已更新，請重新讀取。");
      if(code.includes("PLATFORM_INVALID_INPUT"))throw new ApiError(400,"PLATFORM_INVALID_INPUT","請確認所選技師均為此商家目前開放的技師。");
      if(code.includes("MEMBER_NOT_FOUND"))throw new ApiError(404,"MEMBER_NOT_FOUND","找不到指定會員。");
      throw mapDatabaseError(result.error);
    }
    return result.data;
  }
  if (["admin.booking.price.catalog", "admin.booking.price.publish", "admin.booking.price.cancel", "admin.booking.price.reschedule"].includes(action)) return await priceAction(supabase, identity, action, body);
  if (action === "admin.booking.legacy-closures.list" || action === "admin.booking.legacy-closures.archive")
    return await legacyBookingClosures(supabase, identity, body, action.endsWith(".archive"));
  if (action === "admin.booking.manage.bootstrap") return await bootstrap(supabase);
  if (action === "admin.booking.technician-leave.calendar") return await technicianLeaveCalendar(supabase, body);
  if (action === "admin.booking.settings.save") return await settingsSave(supabase, identity, body);
  if (action === "admin.booking.messages.save") return await messagesSave(supabase, identity, body);
  if (action === "admin.booking.pending-message.save") return await pendingMessageSave(supabase, identity, body);
  if (action === "admin.booking.rejection-message.save") throw new ApiError(410,"REJECTION_SETTINGS_MOVED","拒絕預約說明請改至櫃檯設定管理。");
  if (action === "admin.booking.reminder-message.save") return await reminderMessageSave(supabase, identity, body);
  if (action === "admin.booking.type.create") return await typeCreate(supabase, identity, body);
  if (action === "admin.booking.type.update") return await typeUpdate(supabase, identity, body);
  if (action === "admin.booking.type.reorder") return await typeReorder(supabase, identity, body);
  if (action === "admin.booking.type.delete") return await typeDelete(supabase, identity, body);
  if (action === "admin.booking.service.save") return await serviceSave(supabase, identity, body);
  if (action === "admin.booking.service.delete") return await serviceDelete(supabase, identity, body);
  if (action === "admin.booking.services.batch") return await servicesBatch(supabase, identity, body);
  throw new ApiError(404, "ACTION_NOT_FOUND", "不支援的預約管理操作。" );
}

serveBusiness('booking-admin-api',async (request: Request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return response(origin, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只支援 POST。" } }, 405);
  if (origin && !allowedOrigins().has(origin)) return response(origin, { ok: false, error: { code: "ORIGIN_DENIED", message: "不允許的來源。" } }, 403);
  try {
    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);

    const action = asText(body.action, 100);
    if (!action.startsWith("admin.booking.")) throw new ApiError(403, "CLIENT_ACTION_MISMATCH", "操作端與功能不相符。" );
    const identity = await verifyLineIdToken(asText(body.idToken, 5000));
    const supabase = dbClient(body);
    await authorizeAdmin(supabase, identity);
    await consumeRateLimit(supabase, identity, !["admin.booking.manage.bootstrap", "admin.booking.price.catalog", "admin.booking.technician-leave.calendar", "admin.booking.legacy-closures.list", "admin.booking.member-technicians.get"].includes(action));
    const data = await route(supabase, identity, action, body);
    return response(origin, { ok: true, status: 200, data });
  } catch (error) { return errorResponse(origin, error); }
});
