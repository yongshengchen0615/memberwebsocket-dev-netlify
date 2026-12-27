import { memberTechnicianIds, memberGroupTechnicianAllowed, memberGuestOnsiteOptionsAllowed, filterMemberTechnicians, memberBookingPrimarySettings, activityExclusiveTechnicianIds, hasActivityExclusiveTechnicianList } from '../_shared/member-booking-technician-policy.mjs';
import { latestBookingDate as bookingHorizonEnd } from "../_shared/booking-date-horizon.mjs";
import { normalizeBookingReminder, bookingReminderMatches } from "../_shared/booking-reminder-preference.mjs";
import { createClient as createControlClient } from 'npm:@supabase/supabase-js@2.57.0';
import { pendingBookingCapError } from "../_shared/member-pending-booking-cap.ts";
import { technicianSetupInput } from '../_shared/technician-handler.mjs';
import { buildTechnicianAvailability } from '../_shared/technician-availability.mjs';
import { readBookingRosterSlots } from '../_shared/booking-roster-slots.ts';
import { activeMemberBookingQuery } from "../_shared/member-active-bookings.mjs";
import { readActiveBookingHoliday } from "../_shared/booking-holiday.mjs";
import { bookingPriceOptions, withBookingPrices, bookingPriceError } from '../_shared/booking-price-publishing.mjs';
import { bookingTechnicianViolation, findCommittedMemberOnsiteWrite, memberOnsiteViolation } from '../_shared/booking-technician-eligibility.mjs';
import { businessContext, businessEnv, serveBusiness } from '../_shared/business-runtime.ts';
import { formatBookingPhone } from '../_shared/booking-contact-phone.ts';
import { hasCurrentTermsConsent } from "../_shared/membership-terms.ts";
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract, requireActiveAdminContract } from "../_shared/auth-contract.ts";
import { resolveUserTestIdentity, TestModeAuthError } from "../_shared/test-mode-auth.ts";
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';
import { workWindow, slotFitsClosingTime, clockTime, occupiedRange, localRange, slotHasPassed, timeOnBusinessDate, localTimestamp, currentBusinessDate, overlapsWithBookingBuffer, occupiedDatePaddingDays } from "../_shared/booking-hours.ts";

type Json = Record<string, any>;
type Identity = { lineUserId: string; displayName: string };
type ClientType = "member" | "admin";
const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";
const SLOT_INTERVAL = 30;
const MAX_REQUEST_BYTES = 40000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;
const WRITE_ACTIONS = new Set([
  "user.booking.group.create",
  "user.booking.group.prepareOne",
  "user.booking.group.createPrepared",
  "user.booking.group.update",
  "admin.booking.resources.settings.save",
  "admin.booking.resources.technician.save",
  "admin.booking.resources.technician.profile.update",
  "admin.booking.resources.technician.services.update",
]);

class ApiError extends Error {
  status: number; code: string; details: unknown;
  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}

const env = (name: string) => (businessEnv(name) || "").trim();
function allowedOrigins() {
  return new Set([(env("ALLOWED_ORIGINS") || "https://yongshengchen0615.github.io"), "https://develop--memberwebsocket-dev-netlify.netlify.app"].join(",").split(",").map((v) => v.trim()).filter(Boolean));
}
function cors(origin: string | null): HeadersInit {
  return {
    "Access-Control-Allow-Origin": origin && allowedOrigins().has(origin) ? origin : "",
    "Access-Control-Allow-Headers": "content-type, apikey",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}
function reply(origin: string | null, payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { ...cors(origin), "Content-Type": "application/json; charset=utf-8" } });
}
function mapDbError(error: any): ApiError {
  const capError = pendingBookingCapError(error);
  if (capError) return new ApiError(409, capError.code, capError.message);
  const priceError = bookingPriceError(error); if (priceError) return new ApiError(priceError.status, priceError.code, priceError.message);
  const text = `${error?.message || ""} ${error?.details || ""}`;
  const rules: Array<[string, number, string, string]> = [
    ["INVALID_TECHNICIAN_GENDER",400,"INVALID_TECHNICIAN_GENDER","請選擇技師性別。"],
    ["BOOKING_ONSITE_UNAVAILABLE",409,"BOOKING_ONSITE_UNAVAILABLE","現場安排條件已變更，請重新整理並選擇可服務的技師。"],
    ["MEMBER_TECHNICIAN_RESTRICTED",409,"MEMBER_TECHNICIAN_RESTRICTED","請選擇商家為你開放的技師。"],
    ["BOOKING_TECHNICIAN_UNAVAILABLE",409,"BOOKING_TECHNICIAN_UNAVAILABLE","此時段不在技師可服務時間內，請重新選擇。"],
    ["INVALID_BOOKING_COMPANION",409,"INVALID_BOOKING_COMPANION","好友同行資料已變更，請重新整理並選擇好友。"],
    ["REQUEST_ID_CONFLICT",409,"REQUEST_ID_CONFLICT","同一操作識別不可更換受服務者。"],
    ["BOOKING_RESTRICTED",403,"BOOKING_RESTRICTED","目前暫停線上預約，請重新整理查看到期時間。"],
    ["BOOKING_SLOT_TAKEN",409,"BOOKING_SLOT_TAKEN","選擇的技師在這段時間剛被預約，請選擇其他時間。"],
    ["INVALID_BOOKING_BENEFITS",400,"INVALID_BOOKING_BENEFITS","選用優惠資料格式不正確。"],
    ["EVENT_TICKET_ALREADY_REGISTERED",409,"EVENT_TICKET_ALREADY_REGISTERED","這張活動票券已在一般預約或快照模式登記，不能重複登記。"],
    ["POINT_TICKET_DAILY_LIMIT_REACHED",409,"POINT_TICKET_DAILY_LIMIT_REACHED","當日集點卡票券已達上限，請減少勾選。"],
    ["EVENT_TICKET_DAILY_LIMIT_REACHED",409,"EVENT_TICKET_DAILY_LIMIT_REACHED","這個預約日期的票卷已達每日上限，請減少勾選或改選日期。"],
    ["POINT_TICKET_SELECTION_LIMIT_EXCEEDED",409,"POINT_TICKET_SELECTION_LIMIT_EXCEEDED","已達集點卡每日票券上限，請減少勾選。"],
    ["BOOKING_BENEFIT_NOT_AVAILABLE",409,"BOOKING_BENEFIT_NOT_AVAILABLE","其中一項優惠目前已不可使用，請重新整理後再選擇。"],
    ["BOOKING_BENEFIT_LOCATION_REQUIRED",409,"BOOKING_BENEFIT_LOCATION_REQUIRED","其中一張票券需要定位核銷，無法綁定至預約自動核銷。"],
    ["BOOKING_REDEEMED_BENEFIT_SERVICE_REQUIRED",409,"BOOKING_REDEEMED_BENEFIT_SERVICE_REQUIRED","已核銷票券所需的服務項目不能移除。"],
    ["BOOKING_BENEFIT_SERVICE_REQUIRED",409,"BOOKING_BENEFIT_SERVICE_REQUIRED","所選票券需要預約指定項目，請確認本次預約項目後再試。"],
    ["POINT_TICKET_INSUFFICIENT_POINTS",409,"POINT_TICKET_INSUFFICIENT_POINTS","集點卡點數不足，請取消部分票券後再預約。"],
    ["BOOKING_CONFLICT",409,"BOOKING_CONFLICT","預約已被更新，請重新整理後再操作。"],
    ["BOOKING_CANCELLATION_PENDING",409,"BOOKING_CANCELLATION_PENDING","這筆預約已有待確認的取消申請，請先完成取消審核後再修改。"],
    ["BOOKING_NOT_EDITABLE",409,"BOOKING_NOT_EDITABLE","這筆預約目前無法修改。"],
    ["INVALID_BOOKING_REMINDER",400,"INVALID_BOOKING_REMINDER","請選擇預約前 1–24 小時提醒。"],
    ["REMINDER_TIME_PASSED",409,"REMINDER_TIME_PASSED","這個提醒時間已過，請調整提醒時間或關閉提醒。"],
    ["BOOKING_REMINDER_OWNER_MISMATCH",403,"BOOKING_REMINDER_OWNER_MISMATCH","無法修改不屬於你的預約。"],
    ["BOOKING_TOO_EARLY",409,"BOOKING_TOO_EARLY","尚未符合提前預約天數。"],
    ["BOOKING_TOO_FAR",409,"BOOKING_TOO_FAR","此日期超過可預約範圍。"],
    ["BOOKING_TIME_PASSED",409,"BOOKING_TIME_PASSED","這個預約時間已經過了。"],
    ["BOOKING_SERVICE_DISABLED",409,"BOOKING_SERVICE_DISABLED","其中一個預約項目目前未開放。"],
    ["BOOKING_ADD_ON_REQUIRES_COMPANION",400,"BOOKING_ADD_ON_REQUIRES_COMPANION","加購項目不能單獨預約，請至少再選擇一個一般項目。"],
    ["BOOKING_SERVICE_NOT_FOUND",404,"BOOKING_SERVICE_NOT_FOUND","找不到其中一個預約項目。"],
    ["TECHNICIAN_NOT_FOUND",404,"BOOKING_TECHNICIAN_NOT_FOUND","找不到技師或該技師已移除。"],
    ["BOOKING_TECHNICIAN_NOT_FOUND",404,"BOOKING_TECHNICIAN_NOT_FOUND","找不到選擇的技師。"],
    ["BOOKING_TECHNICIAN_DISABLED",409,"BOOKING_TECHNICIAN_DISABLED","選擇的技師目前未開放預約。"],
    ["BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED",409,"BOOKING_TECHNICIAN_SERVICE_NOT_ALLOWED","所選技師不能提供這個預約項目，請重新選擇。"],
    ["BOOKING_FEMALE_TECHNICIAN_REQUIRED",409,"BOOKING_FEMALE_TECHNICIAN_REQUIRED","此預約項目的女性客人必須指定女性技師。"],
    ["BOOKING_PARTICIPANT_GENDER_REQUIRED",400,"BOOKING_PARTICIPANT_GENDER_REQUIRED","此項目類型有性別限制，請先選擇預約人性別。"],
    ["INVALID_PARTICIPANT_GENDER",400,"INVALID_PARTICIPANT_GENDER","預約人性別格式不正確。"],
    ["BOOKING_ACTIVITY_EXCLUSIVE_INVALID",409,"BOOKING_ACTIVITY_EXCLUSIVE_INVALID","活動專屬技師設定已變更，請重新讀取並選擇已開放的技師。"],
    ["BOOKING_PRIMARY_TECHNICIAN_MISSING",409,"BOOKING_PRIMARY_TECHNICIAN_MISSING","管理端尚未設定活動專屬技師，暫時無法建立預約。"],
    ["BOOKING_PRIMARY_TECHNICIAN_DISABLED",409,"BOOKING_PRIMARY_TECHNICIAN_DISABLED","活動專屬技師目前未開放預約，請聯絡店家。"],
    ["BOOKING_PRIMARY_TECHNICIAN_REQUIRED",400,"BOOKING_PRIMARY_TECHNICIAN_REQUIRED","第一位本人必須預約活動專屬技師。"],
    ["DUPLICATE_PARTICIPANT_TECHNICIAN",400,"DUPLICATE_PARTICIPANT_TECHNICIAN","同一筆多人預約中，同一位技師不能同時安排給兩位預約人。"],
    ["INVALID_PARTY_SIZE",400,"INVALID_PARTY_SIZE","預約人數超出目前允許範圍。"],
    ["INVALID_BOOKING_PARTICIPANTS",400,"INVALID_BOOKING_PARTICIPANTS","預約人員資料格式不正確。"],
    ["INVALID_BOOKING_ITEMS",400,"INVALID_BOOKING_ITEMS","每一位預約人都至少要選擇一個預約項目。"],
    ["INVALID_BOOKING_QUANTITY",400,"INVALID_BOOKING_QUANTITY","同一位預約人的單一項目最多選擇 2 次。"],
    ["DUPLICATE_BOOKING_SERVICE",400,"DUPLICATE_BOOKING_SERVICE","同一位預約人的相同項目請使用數量調整。"],
    ["INVALID_BOOKING_SLOT",400,"INVALID_BOOKING_SLOT","這段預約時間超出工作時間。"],
    ["INVALID_BOOKING_CONTACT",400,"INVALID_BOOKING_CONTACT","預約聯絡資料不完整。"],
    ["MEMBERSHIP_REQUIRED",403,"MEMBERSHIP_REQUIRED","請先加入會員並完成會員資料。"],
    ["MEMBER_DISABLED",403,"MEMBER_DISABLED","此會員目前已停用。"],
  ];
  for (const [needle, status, code, message] of rules) if (text.includes(needle)) return new ApiError(status, code, message);
  if (error?.code === "23P01" || error?.code === "23505") return new ApiError(409, "BOOKING_SLOT_TAKEN", "選擇的技師在這段時間已被預約。");
  return new ApiError(500, "DATABASE_ERROR", "目前無法確認預約操作結果，請先查看紀錄，避免重複操作。");
}
function fail(origin: string | null, error: unknown) {
  const e = error instanceof ApiError ? error : mapDbError(error);
  return reply(origin, { ok: false, error: { code: e.code, message: e.message, details: e.details } }, e.status);
}
function db(body: Record<string, any> = {}): SupabaseClient {
  const url = env("SUPABASE_URL"), key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "服務尚未完成設定，請聯絡管理員。");
  return withBookingPrices(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...bookingPriceOptions(body) }), body);
}
function asText(value: unknown, max = 1000) { return String(value ?? "").trim().slice(0, max); }
function uuid(value: unknown, label: string) {
  const v = asText(value, 60);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v)) throw new ApiError(400, "INVALID_INPUT", `${label}格式不正確。`);
  return v;
}
function optionalUuid(value: unknown, label: string) {
  const v = asText(value, 60); return v ? uuid(v, label) : "";
}
function dateValue(value: unknown) {
  const v = asText(value, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new ApiError(400, "INVALID_DATE", "日期格式不正確。"); return v;
}
function timeValue(value: unknown) {
  const v = asText(value, 8); const m = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(v);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[2]) % 5 !== 0 || (v.length === 8 && !v.endsWith(":00"))) throw new ApiError(400, "INVALID_TIME", "時間必須以 5 分鐘為起始單位。");
  return `${m[1]}:${m[2]}`;
}
const toMinutes = (v: string) => { const [h, m] = v.slice(0, 5).split(":").map(Number); return h * 60 + m; };
const usesRosterHours = (cfg:any) => cfg.technician_hours_enabled === true;
const bookingToday = (cfg:any) => usesRosterHours(cfg) ? taipeiDate() : currentBusinessDate(taipeiDate(),taipeiMinutes(),cfg.work_start_time,cfg.work_end_time);
const toTime = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
function taipeiDate() { const x: Record<string,string> = {}; new Intl.DateTimeFormat("en-CA", { timeZone:"Asia/Taipei", year:"numeric", month:"2-digit", day:"2-digit" }).formatToParts(new Date()).forEach((p) => { if (p.type !== "literal") x[p.type] = p.value; }); return `${x.year}-${x.month}-${x.day}`; }
function taipeiMinutes() { const x: Record<string,string> = {}; new Intl.DateTimeFormat("en-GB", { timeZone:"Asia/Taipei", hour:"2-digit", minute:"2-digit", hourCycle:"h23" }).formatToParts(new Date()).forEach((p) => { if (p.type !== "literal") x[p.type] = p.value; }); return Number(x.hour || 0) * 60 + Number(x.minute || 0); }
function addDays(date: string, days: number) { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function channelId(clientType: ClientType) {
  const value = env(clientType === "admin" ? "LINE_ADMIN_CHANNEL_ID" : "LINE_MEMBER_CHANNEL_ID") || (clientType === "admin" ? "2010791619" : "2010787602");
  if (!/^\d{5,30}$/.test(value)) throw new ApiError(503, "AUTH_CONFIG_MISSING", "LINE 驗證設定尚未完成。"); return value;
}
async function verifyLine(idToken: string, clientType: ClientType): Promise<Identity> {
  return await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: channelId(clientType),
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  }) as Identity;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function consumeRateLimit(s: SupabaseClient, i: Identity, action: string): Promise<void> {
  const { data, error } = await s.rpc("consume_api_rate_limit", {
    p_principal_hash: await sha256(i.lineUserId),
    p_is_write: WRITE_ACTIONS.has(action),
    p_cost: 1,
    p_read_limit: READ_LIMIT,
    p_write_limit: WRITE_LIMIT,
  });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。");
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。");
}

async function member(s: SupabaseClient, i: Identity) {
  const r = await s.from("members").select("*").eq("line_user_id", i.lineUserId).maybeSingle(); if (r.error) throw mapDbError(r.error);
  if (!r.data || r.data.membership_status !== "active") throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先加入會員。");
  if (r.data.status !== "active") throw new ApiError(403, "MEMBER_DISABLED", "會員目前已停用。");
  if (!(await hasCurrentTermsConsent(s, r.data.id))) throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先至會員卡同意新版條款。");
  return r.data;
}
async function admin(s: SupabaseClient, i: Identity) {
  return await requireActiveAdminContract({
    supabase: s,
    identity: i,
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  });
}

async function audit(s: SupabaseClient, i: Identity, role: string, action: string, targetType: string, targetId: string, metadata: Json = {}) {
  const r = await s.from("booking_audit_events").insert({ actor_line_user_id:i.lineUserId, actor_role:role, action, target_type:targetType, target_id:targetId, result:"success", metadata });
  if (r.error) console.error("audit failed");
}
function techClient(row: any) { return { technicianId:row.id, name:row.name, isActive:Boolean(row.is_active), sortOrder:Number(row.sort_order || 0), gender:row.gender || "unspecified", allowedServiceIds:row.allowed_service_ids ?? null, updatedAt:row.updated_at }; }
function itemClient(row: any) { const q=Number(row.quantity||1), price=Number(row.unit_price_amount||0), mins=Number(row.unit_duration_minutes||0); return { serviceId:row.service_id, serviceTitle:row.service_title, unitDurationMinutes:mins, unitPriceAmount:price, quantity:q, subtotalMinutes:mins*q, subtotalAmount:price*q }; }

async function settings(s: SupabaseClient) {
  const r = await s.from("booking_settings").select("*").eq("id",1).single(); if (r.error) throw mapDbError(r.error); return r.data;
}
async function memberBookingConfig(s: SupabaseClient, m: any) {
  const [cfg, result] = await Promise.all([settings(s), s.rpc("member_booking_tier_privileges", {p_member_id:m.id})]);
  if (result.error) throw mapDbError(result.error);
  const tier = result.data || {};
  const maxDays = Number(tier.maxOnlineBookingDays || 0);
  const effective=hasActivityExclusiveTechnicianList(cfg)||typeof m?.booking_require_primary_technician==='boolean'?memberBookingPrimarySettings(cfg,m):cfg;
  return {...effective, ...(maxDays > 0 ? {max_advance_days:maxDays} : {}),
    ...(tier.minOnlineBookingDays != null ? {min_advance_days:Number(tier.minOnlineBookingDays)} : {})};
}
function assertBookingDateWindow(cfg: any, date: string) {
  const today=bookingToday(cfg), earliest=addDays(today,Number(cfg.min_advance_days||0)), max=Number(cfg.max_advance_days||0), latest=bookingHorizonEnd(today,max,cfg.max_advance_months);
  if (date < earliest) throw new ApiError(409,"BOOKING_TOO_EARLY","尚未符合提前預約天數。");
  if (latest && date > latest) throw new ApiError(409,"BOOKING_TOO_FAR","此日期超過可預約範圍。");
}
async function activeTechs(s: SupabaseClient, memberRead = false) {
  if (memberRead && businessContext()) {
    const result = await s.rpc("platform_member_booking_active_technicians");
    if (result.error) throw mapDbError(result.error);
    return result.data || [];
  }
  const r = await s.from("booking_technicians").select("*").eq("is_active",true).order("sort_order",{ascending:true}).order("created_at",{ascending:true}); if (r.error) throw mapDbError(r.error); return r.data || [];
}

async function isActiveBookingHoliday(s: SupabaseClient, date: string) {
  const result = await readActiveBookingHoliday(s, date);
  if (result.error) throw mapDbError(result.error);
  return Boolean(result.data?.length);
}

async function groupData(s: SupabaseClient, bookingIds: string[], companionFriends: any[] = []) {
  if (!bookingIds.length) return new Map<string,Json>();
  const [bookings, parts] = await Promise.all([
    s.from("bookings").select("id,technician_id,party_size,service_recipient_member_id,booking_technicians(name),recipient:members!bookings_service_recipient_member_id_fkey(member_code,display_name)").in("id",bookingIds),
    s.from("booking_participants").select("id,booking_id,position,technician_id,gender,member_note,friend_member_id,booking_technicians(name)").in("booking_id",bookingIds).order("position",{ascending:true}),
  ]);
  if (bookings.error) throw mapDbError(bookings.error); if (parts.error) throw mapDbError(parts.error);
  const partIds = (parts.data || []).map((p:any) => p.id); let itemRows:any[] = [];
  if (partIds.length) {
    const ir = await s.from("booking_participant_items").select("participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity").in("participant_id",partIds).order("created_at",{ascending:true});
    if (ir.error) throw mapDbError(ir.error); itemRows = ir.data || [];
  }
  const byPart = new Map<string,any[]>();
  for (const x of itemRows) { const a=byPart.get(x.participant_id)||[]; a.push(itemClient(x)); byPart.set(x.participant_id,a); }
  const companionNames = new Map((companionFriends||[]).map((f:any)=>[f.id,f.name]));
  const byBookingParts = new Map<string,any[]>();
  for (const p of parts.data || []) {
    const a = byBookingParts.get(p.booking_id) || [];
    a.push({ position:Number(p.position), technicianId:p.technician_id || "", technicianName:(p.booking_technicians as any)?.name || "現場安排", gender:p.gender || "", memberNote:p.member_note || "", friendMemberId:p.friend_member_id || null, friendName:companionNames.get(p.friend_member_id)||"", items:byPart.get(p.id) || [] });
    byBookingParts.set(p.booking_id,a);
  }
  const out = new Map<string,Json>();
  for (const b of bookings.data || []) out.set(b.id, { isDelegatedBooking:Boolean(b.service_recipient_member_id), serviceRecipientMemberCode:(b.recipient as any)?.member_code||"",serviceRecipientName:(b.recipient as any)?.display_name||"", technicianId:b.technician_id, technicianName:(b.booking_technicians as any)?.name || "", partySize:Number(b.party_size || 1), participants:byBookingParts.get(b.id) || [] });
  return out;
}

async function fullBooking(s: SupabaseClient, id: string) {
  const [br, ir, benefitResult] = await Promise.all([
    s.from("bookings").select("*, members!bookings_member_id_fkey(display_name,member_code), booking_technicians(name)").eq("id",id).single(),
    s.from("booking_items").select("booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity").eq("booking_id",id).order("created_at",{ascending:true}),
    s.from("booking_benefit_selections").select("benefit_kind,benefit_ref,title_snapshot,status,redeemed_at,selected_at,result").eq("booking_id",id).order("selected_at",{ascending:true}),
  ]);
  if (br.error) throw mapDbError(br.error);
  if (ir.error) throw mapDbError(ir.error);
  if (benefitResult.error) throw mapDbError(benefitResult.error);
  const friendList=await s.rpc("booking_companion_friends",{p_owner:br.data.member_id});
  if (friendList.error) throw mapDbError(friendList.error);
  const items=(ir.data||[]).map(itemClient), benefits=(benefitResult.data||[]).filter((x:any)=>["points","event"].includes(String(x.benefit_kind||""))).map((x:any)=>({kind:x.benefit_kind,id:x.benefit_ref,title:x.title_snapshot||"可用權益",status:x.status||"pending",cancellationReason:x.result?.cancellationReason||"",redeemedAt:x.redeemed_at||null})), g=(await groupData(s,[id],friendList.data||[])).get(id)||{}, r=br.data;
  return { bookingId:r.id, requestId:r.request_id, serviceId:r.service_id, serviceTitle:items.map((x:any)=>x.serviceTitle).join(" + ")||"預約項目", items, benefits, totalDurationMinutes:Number(r.total_duration_minutes||30), totalAmount:items.reduce((sum:number,x:any)=>sum+Number(x.subtotalAmount||0),0), memberId:r.member_id, memberDisplayName:r.members?.display_name||"", memberCode:r.members?.member_code||"", bookingDate:r.booking_date, startTime:String(r.start_time||"").slice(0,5), endTime:String(r.end_time||"").slice(0,5), startAt:localTimestamp(r.start_at), endAt:localTimestamp(r.end_at), status:r.status, memberNote:r.member_note||"", reminderEnabled:r.reminder_enabled===true, reminderLeadHours:r.reminder_lead_hours??null, reminderTime:String(r.reminder_time||"18:00:00").slice(0,5), adminNote:r.admin_note||"", completedAt:r.completed_at||null, confirmedAt:r.confirmed_at, rejectedAt:r.rejected_at, cancelledAt:r.cancelled_at, createdAt:r.created_at, updatedAt:r.updated_at, contactSource:r.contact_source||"member", contactSurname:r.contact_surname||"", contactSalutation:r.contact_salutation||"", contactPhone:r.service_recipient_member_id ? "" : formatBookingPhone(r.contact_phone||""), ...g, participants:Array.isArray(g.participants)?g.participants:[] };
}

async function normalizeGroup(s: SupabaseClient, m: any, body: Json, recipientSalutation = "", memberRead = false) {
  const cfg = await memberBookingConfig(s,m), raw = Array.isArray(body.participants) ? body.participants : [];
  if (raw.length < 1 || raw.length > Number(cfg.max_party_size || 1)) throw new ApiError(400,"INVALID_PARTY_SIZE","預約人數超出目前允許範圍。");
  const modernDesignation=hasActivityExclusiveTechnicianList(cfg);
  let primaryId = modernDesignation?(activityExclusiveTechnicianIds(cfg)[0]||""):optionalUuid(cfg.primary_technician_id,"活動專屬技師");
  const primaryIds=modernDesignation?activityExclusiveTechnicianIds(cfg):(primaryId?[primaryId]:[]);
  if (cfg.require_primary_technician !== false && !primaryIds.length) throw new ApiError(409,"BOOKING_PRIMARY_TECHNICIAN_MISSING","管理端尚未設定活動專屬技師。");
  const allowed = m?.booking_allowed_technician_ids == null ? null : memberTechnicianIds(m);
  const active = allowed === null ? await activeTechs(s, memberRead) : filterMemberTechnicians(await activeTechs(s, true), allowed), techMap = new Map(active.map((x:any)=>[String(x.id),x]));
  if (cfg.require_primary_technician !== false && !primaryIds.some(id=>techMap.has(id))) throw new ApiError(409,"BOOKING_PRIMARY_TECHNICIAN_DISABLED","活動專屬技師目前未開放預約。");

  const selectedFriends = new Set<string>();
  const serviceIds = new Set<string>(), selectedTechs = new Set<string>(), normalized:Json[] = [];
  for (const p of raw) {
    if (!p || !Array.isArray(p.items) || p.items.length < 1 || p.items.length > 20) throw new ApiError(400,"INVALID_BOOKING_ITEMS","每一位預約人都至少要選擇一個項目。");
    const techId = optionalUuid(p.technicianId,"技師");
    if (!memberGroupTechnicianAllowed(allowed,techId,cfg,raw,normalized.length)) throw new ApiError(409,"MEMBER_TECHNICIAN_RESTRICTED","請選擇商家為你開放的技師。");
    if (techId) {
      if (!techMap.has(techId)) throw new ApiError(409,"BOOKING_TECHNICIAN_DISABLED","選擇的技師目前未開放預約。");
      if (selectedTechs.has(techId)) throw new ApiError(400,"DUPLICATE_PARTICIPANT_TECHNICIAN","同一位技師不能同時安排給兩位預約人。");
      selectedTechs.add(techId);
    }
    const items:Json[] = [], seen = new Set<string>();
    for (const x of p.items) {
      const id = uuid(x.serviceId,"預約項目"), q=Number(x.quantity??1);
      if (id === STORE_SERVICE_ID) throw new ApiError(400,"INVALID_BOOKING_ITEMS","店內服務由系統自動加入。");
      if (!Number.isInteger(q) || q < 1 || q > 2) throw new ApiError(400,"INVALID_BOOKING_QUANTITY","項目數量不正確。");
      if (seen.has(id)) throw new ApiError(400,"DUPLICATE_BOOKING_SERVICE","同一位預約人的相同項目不可重複列出。");
      seen.add(id); serviceIds.add(id); items.push({serviceId:id,quantity:q});
    }
    const hasNote = Object.prototype.hasOwnProperty.call(p, "memberNote");
    if (hasNote && (typeof p.memberNote !== "string" || Array.from(p.memberNote).length > 500)) {
      throw new ApiError(400,"INVALID_BOOKING_NOTE","個別備註最多 500 字。");
    }
    const requestedGender = p.gender ?? "";
    const salutation = String(recipientSalutation || "").toLowerCase();
    const persistedGender = normalized.length === 0 ? (salutation === "mr" ? "male" : salutation === "ms" ? "female" : "") : "";
    if (requestedGender !== "" && requestedGender !== "male" && requestedGender !== "female") {
      throw new ApiError(400,"INVALID_PARTICIPANT_GENDER",`第 ${normalized.length + 1} 位預約人的性別不正確。`);
    }
    if (!persistedGender && !requestedGender) {
      throw new ApiError(400,"BOOKING_PARTICIPANT_GENDER_REQUIRED",`請選擇第 ${normalized.length + 1} 位預約人的性別。`);
    }
    if (persistedGender && requestedGender && requestedGender !== persistedGender) throw new ApiError(409,"BOOKING_PROFILE_GENDER_MISMATCH","預約人性別與會員稱謂不一致，請重新整理或更新會員資料。");
    const hasFriend = Object.prototype.hasOwnProperty.call(p,"friendMemberId");
    const friendMemberId = hasFriend && p.friendMemberId !== null ? uuid(p.friendMemberId,"同行好友") : null;
    if (friendMemberId && (!normalized.length || friendMemberId===m.id || selectedFriends.has(friendMemberId))) {
      throw new ApiError(409,"INVALID_BOOKING_COMPANION","同一筆多人預約不可重複選擇好友，第一位必須是本人。");
    }
    if (friendMemberId) selectedFriends.add(friendMemberId);
    normalized.push({ technicianId:techId || null, gender:persistedGender || requestedGender, items, ...(hasNote ? {memberNote:p.memberNote.trim()} : {}), ...(hasFriend ? {friendMemberId} : {}) });
  }
  if (cfg.require_primary_technician !== false && !primaryIds.includes(normalized[0]?.technicianId)) throw new ApiError(400,"BOOKING_PRIMARY_TECHNICIAN_REQUIRED","第一位本人必須預約活動專屬技師。");
  if(cfg.require_primary_technician!==false && modernDesignation && primaryIds.length>1)primaryId=normalized[0].technicianId;

  const sr = await s.from("booking_services").select("*").in("id",[...serviceIds,STORE_SERVICE_ID]);
  if (sr.error) throw mapDbError(sr.error);
  const sm = new Map((sr.data||[]).map((x:any)=>[String(x.id),x])), store=sm.get(STORE_SERVICE_ID);
  if (!store || !store.is_active) throw new ApiError(409,"BOOKING_SERVICE_DISABLED","店內服務目前未開放。");
  let maxParticipantDuration=0, amount=Number(store.price_amount||0); const assignments:Json[]=[], staffParticipants:Json[]=[];
  for (const p of normalized) {
    const services=p.items.map((x:any)=>sm.get(x.serviceId)).filter(Boolean);
    const violation = bookingTechnicianViolation(p,p.technicianId ? techMap.get(p.technicianId) : null,services)
      || memberOnsiteViolation(p,services,cfg.allow_member_onsite_female,cfg.allow_member_onsite_general);
    if (violation) throw new ApiError(409,violation.code,violation.message);
    let participantDuration=0, hasAddOn=false, hasRegular=false;
    for (const x of p.items) {
      const svc=sm.get(x.serviceId); if (!svc) throw new ApiError(404,"BOOKING_SERVICE_NOT_FOUND","找不到其中一個預約項目。");
      if (!svc.is_active) throw new ApiError(409,"BOOKING_SERVICE_DISABLED","其中一個預約項目目前未開放。");
      if (Boolean(svc.requires_companion_service)) hasAddOn=true; else hasRegular=true;
      const mins=Number(svc.duration_minutes||0)*x.quantity, price=Number(svc.price_amount||0)*x.quantity;
      participantDuration += mins; amount += price;
    }
    if (hasAddOn && !hasRegular) throw new ApiError(400,"BOOKING_ADD_ON_REQUIRES_COMPANION","加購項目不能單獨預約，請至少再選擇一個一般項目。");
    maxParticipantDuration = Math.max(maxParticipantDuration, participantDuration);
    staffParticipants.push({...p,durationMinutes:participantDuration,services:p.items.map((x:any)=>sm.get(x.serviceId)).filter(Boolean)});
    if (p.technicianId) assignments.push({ technicianId:p.technicianId, durationMinutes:participantDuration });
  }
  const duration=maxParticipantDuration+Number(store.duration_minutes||0);
  return { cfg, primaryId, participants:normalized, duration, amount, assignments, staffParticipants, activeTechnicians:active };
}

function assertOriginalBookingOnlineEditable(original: any, cfg: any) {
  if (!['pending', 'confirmed'].includes(String(original?.status || ''))
      || (original.cancellation_requested_at && !original.cancellation_reviewed_at)) {
    throw new ApiError(409,"BOOKING_NOT_EDITABLE","此預約目前無法修改。");
  }
  const today=original.roster_civil_date===true ? taipeiDate() : currentBusinessDate(taipeiDate(),taipeiMinutes(),cfg.work_start_time,cfg.work_end_time);
  const earliest=addDays(today,Number(cfg.min_advance_days||0));
  const startsAt=Date.parse(original.roster_civil_date===true || cfg.technician_hours_enabled===true
    ? localTimestamp(original.start_at) : String(original.start_at||''));
  if (String(original.booking_date||'')<earliest || !Number.isFinite(startsAt) || startsAt<=Date.now()) {
    throw new ApiError(409,"BOOKING_ONSITE_EDIT_REQUIRED",
      String(cfg.onsite_edit_message||'此預約已超過線上可修改時間，請至現場洽詢修改預約。'));
  }
}

async function memberDayHistory(s: SupabaseClient, m: any, body: Json) {
  const date = dateValue(body.bookingDate);
  const parsed = new Date(date + "T00:00:00Z");
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) {
    throw new ApiError(400, "INVALID_DATE", "請選擇正確的預約日期。");
  }
  const query = s.from("bookings").select("id").eq("member_id",m.id).eq("booking_date", date);
  const [br,friends] = await Promise.all([
    (body.activeHistory === true ? activeMemberBookingQuery(query) : query).order("start_time",{ascending:false}).order("id",{ascending:false}).limit(101),
    s.rpc("booking_companion_friends",{p_owner:m.id}),
  ]);
  if(friends.error)throw mapDbError(friends.error);
  if (br.error) throw mapDbError(br.error);
  const rows = br.data || [];
  if (rows.length > 100) throw new ApiError(503,"BOOKING_HISTORY_RESULT_LIMIT","當日預約紀錄過多，請聯絡店家查詢。");
  const groups = await groupData(s,rows.map((row:any)=>row.id),friends.data||[]);
  return {historyDate:date,bookingGroups:Object.fromEntries(groups)};
}

async function memberBootstrap(s: SupabaseClient, m: any, body:Json = {}) {
  const settingsOnly = body.view === "date-first";
  const query = settingsOnly ? null : s.from("bookings").select("id").eq("member_id",m.id);
  const recent = query && (body.activeHistory === true ? activeMemberBookingQuery(query) : query)
    .order("created_at",{ascending:false}).limit(50);
  const [merchantCfg,unfilteredTechs,br,friends] = await Promise.all([
    settings(s), activeTechs(s, true),
    recent,
    s.rpc("booking_companion_friends",{p_owner:m.id}),
  ]);
  if (br?.error) throw mapDbError(br.error);
  if (friends.error) throw mapDbError(friends.error);
  const modernDesignation=hasActivityExclusiveTechnicianList(merchantCfg);
  const cfg=modernDesignation || typeof m?.booking_require_primary_technician==='boolean'?memberBookingPrimarySettings(merchantCfg,m):merchantCfg;
  const designatedIds=activityExclusiveTechnicianIds(cfg);
  let primaryTechnicianName="";
  if(cfg.member_primary_optional===true && cfg.primary_technician_id){
    let designated=unfilteredTechs.find((tech:any)=>String(tech.id)===String(cfg.primary_technician_id));
    if(!designated){
      // The exact configured designation is display-only when unavailable.
      // Never expand the permitted roster with this row.
      const result=await s.from("booking_technicians").select("id,name").eq("id",cfg.primary_technician_id).maybeSingle();
      if(result.error)throw mapDbError(result.error);
      designated=result.data;
    }
    primaryTechnicianName=String(designated?.name||"").slice(0,120);
  }
  const allowed = m?.booking_allowed_technician_ids == null ? null : memberTechnicianIds(m);
  const techs = allowed === null ? unfilteredTechs : filterMemberTechnicians(unfilteredTechs,allowed);
  const onsiteAllowed=memberGuestOnsiteOptionsAllowed(allowed,cfg) && (allowed===null || techs.some((tech:any)=>designatedIds.includes(String(tech.id).toLowerCase())));
  const ids=(br?.data||[]).map((x:any)=>x.id), groups=await groupData(s,ids,friends.data||[]);
  return { settings:{ maxPartySize:Number(cfg.max_party_size||1), requirePrimaryTechnician:cfg.require_primary_technician !== false,primaryTechnicianId:modernDesignation?(designatedIds[0]||""):(cfg.primary_technician_id||""), ...(modernDesignation?{primaryTechnicianIds:designatedIds}:{}), ...(cfg.member_primary_optional===true?{memberPrimaryOptional:true,primaryTechnicianName}:{}), memberTechnicianRestricted:allowed!==null,allowMemberOnsiteFemale:onsiteAllowed?cfg.allow_member_onsite_female:false,allowMemberOnsiteGeneral:onsiteAllowed?cfg.allow_member_onsite_general:false, updatedAt:cfg.updated_at }, technicians:techs.map(techClient), companionFriends:friends.data||[], bookingGroups:Object.fromEntries([...groups.entries()]), ...(settingsOnly ? {historyMode:"settings-only"} : {}) };
}

async function slots(s: SupabaseClient, m: any, body: Json) {
  assertSelfBookingRequest(body);
  const g=await normalizeGroup(s,m,body,m.salutation || "",true), date=dateValue(body.bookingDate), cfg=g.cfg, today=bookingToday(cfg), earliest=addDays(today,Number(cfg.min_advance_days||0)), max=Number(cfg.max_advance_days||0), latest=bookingHorizonEnd(today,max,cfg.max_advance_months);
  if (date < earliest || (latest && date > latest)) return { settings:{maxPartySize:Number(cfg.max_party_size||1),requirePrimaryTechnician:cfg.require_primary_technician !== false,primaryTechnicianId:g.primaryId,maxAdvanceDays:max}, totalDurationMinutes:g.duration, totalAmount:g.amount, slots:[] };
  if (await isActiveBookingHoliday(s,date)) return { settings:{maxPartySize:Number(cfg.max_party_size||1),requirePrimaryTechnician:cfg.require_primary_technician !== false,primaryTechnicianId:g.primaryId,maxAdvanceDays:max}, totalDurationMinutes:g.duration, totalAmount:g.amount, holidayBlocked:true, slots:[] };
  let excluded="";
  if (body.bookingId) {
    excluded=uuid(body.bookingId,"預約"); const r=await s.from("bookings").select("id,status,service_recipient_member_id").eq("id",excluded).eq("member_id",m.id).maybeSingle();
    if (r.error) throw mapDbError(r.error); if (r.data?.service_recipient_member_id) throw new ApiError(409,"BOOKING_NOT_EDITABLE","舊有代約只能查閱或取消；如需修改請聯絡店家。");
    if (!r.data || !["pending","confirmed"].includes(r.data.status)) throw new ApiError(409,"BOOKING_NOT_EDITABLE","找不到可修改的預約。");
  }
  const slotBufferMinutes=Number(cfg.slot_buffer_minutes??0), occupiedPaddingDays=occupiedDatePaddingDays(slotBufferMinutes);
  if (usesRosterHours(cfg)) {
    const options=await readBookingRosterSlots(s,g,date,excluded,slotBufferMinutes,SLOT_INTERVAL,ApiError,mapDbError);
    return { settings:{maxPartySize:Number(cfg.max_party_size||1),requirePrimaryTechnician:cfg.require_primary_technician!==false,
      primaryTechnicianId:g.primaryId,maxAdvanceDays:max,slotBufferMinutes},totalDurationMinutes:g.duration,totalAmount:g.amount,slots:options };
  }
  const legacyTechnicianIds=[...new Set([...g.assignments.map((x:any)=>x.technicianId),...(cfg.require_primary_technician !== false && g.primaryId ? [g.primaryId] : [])])];
  const primaryRows=legacyTechnicianIds.length ? await s.from("bookings").select("id,start_at,end_at").gte("booking_date",addDays(date,-occupiedPaddingDays)).lte("booking_date",addDays(date,occupiedPaddingDays)).in("technician_id",legacyTechnicianIds).eq("party_size",1).in("status",["pending","confirmed"]) : {data:[],error:null};
  if (primaryRows.error) throw mapDbError(primaryRows.error);
  const primaryOccupied=(primaryRows.data||[]).filter((x:any)=>x.id!==excluded).map(occupiedRange);

  const techIds=[...new Set(g.assignments.map((x:any)=>x.technicianId))]; let reservationRows:any[]=[];
  if (techIds.length) {
    const rr=await s.from("booking_participant_reservations").select("booking_id,technician_id,start_at,end_at").gte("booking_date",addDays(date,-occupiedPaddingDays)).lte("booking_date",addDays(date,occupiedPaddingDays)).eq("is_active",true).in("technician_id",techIds);
    if (rr.error) throw mapDbError(rr.error); reservationRows=(rr.data||[]).filter((x:any)=>x.booking_id!==excluded);
  }
  const availabilityResult=techIds.length?await s.rpc("platform_technician_booking_availability",{p_technician_ids:techIds,p_date:date}):{data:null,error:null};
  if (availabilityResult.error) throw new ApiError(503,"TECHNICIAN_AVAILABILITY_UNAVAILABLE","暫時無法確認技師上班及休假時間，請稍後重試。");
  const technicianAvailable=buildTechnicianAvailability(availabilityResult.data);
  const occupiedByTech=new Map<string,any[]>();
  for (const row of reservationRows) { const a=occupiedByTech.get(row.technician_id)||[]; a.push(occupiedRange(row)); occupiedByTech.set(row.technician_id,a); }

  const workStart=toMinutes(cfg.work_start_time), workEnd=workWindow(cfg.work_start_time,cfg.work_end_time).end, interval=Number(cfg.slot_interval_minutes||SLOT_INTERVAL), out:Json[]=[];
  for (let cursor=workStart; slotFitsClosingTime(cursor, g.duration, workEnd, Number(cfg.max_end_overrun_minutes ?? 0)); cursor+=interval) {
    const groupEnd=cursor+g.duration;
    const candidate=localRange(date,cursor,g.duration);
    const mainOverlap=primaryOccupied.some((x:any)=>overlapsWithBookingBuffer(candidate,x,slotBufferMinutes));
    const assignmentOverlap=g.assignments.some((a:any)=>(occupiedByTech.get(a.technicianId)||[]).some((x:any)=>overlapsWithBookingBuffer({start:candidate.start,end:localRange(date,cursor,Number(a.durationMinutes||0)).end},x,slotBufferMinutes)));
    const passed=slotHasPassed(date,cursor);
    const technicianAway=g.assignments.some((a:any)=>!technicianAvailable(a.technicianId,localRange(date,cursor,Number(a.durationMinutes||0))));
    out.push({startTime:clockTime(cursor),endTime:clockTime(groupEnd),startAt:timeOnBusinessDate(date,cursor),endAt:timeOnBusinessDate(date,groupEnd),available:!mainOverlap&&!assignmentOverlap&&!technicianAway&&!passed});
  }
  return { settings:{maxPartySize:Number(cfg.max_party_size||1),requirePrimaryTechnician:cfg.require_primary_technician !== false,primaryTechnicianId:g.primaryId,maxAdvanceDays:max,slotBufferMinutes}, totalDurationMinutes:g.duration, totalAmount:g.amount, slots:out };
}


type BookingContact = { source: string; surname: string | null; salutation: string | null; phone: string | null };

// Historical delegated bookings remain readable and cancellable. A stale
// client must never silently turn a delegated request into a self booking.
function assertSelfBookingRequest(body: Json) {
  if (String(body.serviceRecipientMemberCode ?? "").trim()) {
    throw new ApiError(400,"BOOKING_DELEGATION_DISABLED","已停止受理代約，請由受服務人本人預約。");
  }
}

function contact(body: Json) { const source=asText(body.contactSource,20)||"member"; return { source, surname:asText(body.contactSurname,40)||null, salutation:asText(body.contactSalutation,10)||null, phone:formatBookingPhone(asText(body.contactPhone,20))||null }; }
function normalizeBookingBenefits(value: unknown): Json[] {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 20) throw new ApiError(400,"INVALID_BOOKING_BENEFITS","選用優惠資料格式不正確。");
  const seen = new Set<string>();
  return value.map((raw:any) => {
    const kind=asText(raw?.kind,20).toLowerCase(), id=asText(raw?.id,160), key=`${kind}:${id}`;
    if (!["points","event"].includes(kind) || !id || seen.has(key)) throw new ApiError(400,"INVALID_BOOKING_BENEFITS","選用優惠資料格式不正確。");
    seen.add(key);
    return {kind,id};
  });
}
async function validateBookingBenefitSelectionLimit(s: SupabaseClient, value: unknown): Promise<Json[]> {
  const benefits=normalizeBookingBenefits(value);
  const eventCount=benefits.filter((item:any)=>item.kind==="event").length;
  const pointCount=benefits.filter((item:any)=>item.kind==="points").length;
  if (!eventCount && !pointCount) return benefits;
  const [eventSetting,pointSetting]=await Promise.all([
    eventCount
      ? s.from("event_ticket_settings").select("max_tickets_per_day").eq("id",1).maybeSingle()
      : Promise.resolve({data:null,error:null}),
    pointCount
      ? s.from("point_card_settings").select("max_tickets_per_redemption").eq("id",1).maybeSingle()
      : Promise.resolve({data:null,error:null}),
  ]);
  if (eventSetting.error) throw mapDbError(eventSetting.error);
  if (pointSetting.error) throw mapDbError(pointSetting.error);
  const rawEvent=Number(eventSetting.data?.max_tickets_per_day??1);
  const maxEvent=Number.isInteger(rawEvent)&&rawEvent>=0&&rawEvent<=50?rawEvent:1;
  const rawPoint=Number(pointSetting.data?.max_tickets_per_redemption??1);
  const maxPoint=Number.isInteger(rawPoint)&&rawPoint>=0&&rawPoint<=50?rawPoint:1;
  if (maxEvent>0&&eventCount>maxEvent) throw new ApiError(409,"EVENT_TICKET_SELECTION_LIMIT_EXCEEDED",`活動票券每日最多可選 ${maxEvent} 張。`);
  if (maxPoint>0&&pointCount>maxPoint) throw new ApiError(409,"POINT_TICKET_SELECTION_LIMIT_EXCEEDED",`集點卡票券每日最多可選 ${maxPoint} 張。`);
  return benefits;
}
function reminderInput(body: Json) {
  const reminder = normalizeBookingReminder(body);
  if (!reminder) throw new ApiError(400,"INVALID_BOOKING_REMINDER","請選擇預約前 1–24 小時提醒。");
  return reminder;
}
async function createBooking(s: SupabaseClient, i: Identity, m: any, body: Json) {
  assertSelfBookingRequest(body);
  const requestId=asText(body.requestId,100), bookingDate=dateValue(body.bookingDate);
  if (!/^BOOK-[A-Za-z0-9-]{8,95}$/.test(requestId)) throw new ApiError(400,"INVALID_REQUEST_ID","操作識別碼格式不正確。");
  const c=contact({contactSource:"member"});
  const g=await normalizeGroup(s,m,body,m.salutation || "");
  assertBookingDateWindow(g.cfg,bookingDate);
  const benefits=await validateBookingBenefitSelectionLimit(s,body.benefits);
  // A distinct action keeps an older server from silently creating an
  // ordinary booking. No prepared action can fall back to the split audit.
  if (body.action==="user.booking.group.prepareOne" || body.action==="user.booking.group.createPrepared") {
    const tenant=businessContext(), url=env("SUPABASE_URL");
    const preview=body.action==="user.booking.group.prepareOne";
    const stop=()=>new ApiError(409,"OA_BOOKING_NOT_BOUND","TEST 無法核對本次授權或預約內容，請停止送件並聯絡總管核對原單。");
    const oa=env("MOBILERUN_OA_SINGLE_ACCOUNT");
    const reminder=reminderInput(body);
    if (url!=="https://bmwhojszsnxliekkhrka.supabase.co" || (env("SUPABASE_PUBLIC_URL")||url)!==url ||
        env("MOBILERUN_OA_SINGLE_ENABLED")!=="true" || env("MOBILERUN_RELAY_ENABLED")!=="true" ||
        env("MOBILERUN_OA_TRIAL_ENABLED")!=="true" || env("MOBILERUN_OA_TRIAL_CONFIRM_ENABLED")==="true" ||
        !/^@[a-z0-9._-]{4,18}$/.test(oa) || !tenant?.id || tenant.features?.booking!==true ||
        !tenant.isolation_verified_at || tenant.runtime_schema!=="business_"+tenant.id.replaceAll("-","") ||
        m.line_user_id!==i.lineUserId || m.is_test_account!==false || body.testSessionToken ||
        body.requestId!==requestId || body.reminderEnabled!==false || reminder.p_reminder_time!=="18:00:00" ||
        g.participants.length!==1 || !g.participants[0].technicianId || g.participants[0].friendMemberId!==null ||
        body.bookingId || benefits.length!==0 || body.contactSource && body.contactSource!=="member") throw stop();
    const options=JSON.stringify({requestId,bookingDate,startTime:timeValue(body.startTime),
      participants:g.participants,memberNote:asText(body.memberNote,500),benefits,
      expectedPrices:body.expectedPrices??[],reminderEnabled:false});
    // Use the original request's price headers for the same checks inside
    // the tenant procedure. Never accept a tenant or actor from the body.
    const control=createControlClient(url,env("SUPABASE_SERVICE_ROLE_KEY"),{
      auth:{persistSession:false,autoRefreshToken:false},...bookingPriceOptions(body),
    });
    const args={p_tenant:tenant.id,p_actor:i.lineUserId,p_member:m.id,p_options:options};
    if (preview) {
      const result=await control.rpc("platform_mobilerun_oa_prepare",{...args,p_oa:oa});
      if (result.error || result.data?.stage!=="prepared") throw stop();
      return {stage:"prepared"};
    }
    const result=await control.rpc("platform_mobilerun_oa_create",{...args,p_metadata:{
      partySize:1,requirePrimaryTechnician:g.cfg.require_primary_technician!==false,
      primaryTechnicianId:g.primaryId,participantTechnicians:[g.participants[0].technicianId],
    }});
    if (result.error || !result.data?.id) throw stop();
    const booking=await fullBooking(s,result.data.id);
    if (booking.memberId!==m.id || booking.requestId!==requestId) throw stop();
    return {booking};
  }
  const r=await s.rpc("create_group_booking_with_benefits_reminder_v2", { p_member_id:m.id, p_request_id:requestId, p_booking_date:bookingDate, p_start_time:`${timeValue(body.startTime)}:00`, p_participants:g.participants, p_member_note:asText(body.memberNote,500), p_contact_source:c.source, p_contact_surname:c.surname, p_contact_salutation:c.salutation, p_contact_phone:c.phone, p_benefits:benefits, ...reminderInput(body) });
  if (r.error) throw mapDbError(r.error); const row=Array.isArray(r.data)?r.data[0]:r.data, booking=await fullBooking(s,row.id);
  await audit(s,i,"member","BOOKING_GROUP_REQUESTED","booking",row.id,{partySize:g.participants.length,requirePrimaryTechnician:g.cfg.require_primary_technician !== false,primaryTechnicianId:g.primaryId,participantTechnicians:g.participants.map((p:any)=>p.technicianId||null)});
  return {booking};
}
async function updateBooking(s: SupabaseClient, i: Identity, m: any, body: Json) {
  assertSelfBookingRequest(body);
  const bookingId=uuid(body.bookingId,"預約"), expected=asText(body.expectedUpdatedAt,80), bookingDate=dateValue(body.bookingDate);
  if (!expected || !Number.isFinite(Date.parse(expected))) throw new ApiError(400,"INVALID_INPUT","缺少預約版本，請重新整理。");
  const existing=await s.from("bookings").select("service_recipient_member_id,contact_source,contact_surname,contact_salutation,contact_phone,booking_date,start_at,status,cancellation_requested_at,cancellation_reviewed_at,roster_civil_date").eq("id",bookingId).eq("member_id",m.id).maybeSingle();
  if(existing.error)throw mapDbError(existing.error);
  if(!existing.data)throw new ApiError(404,"BOOKING_NOT_EDITABLE","找不到可修改的預約。");
  if (existing.data.service_recipient_member_id) {
    throw new ApiError(409,"BOOKING_NOT_EDITABLE","舊有代約只能查閱或取消；如需修改請聯絡店家。");
  }
  const c=existing.data.contact_source === "custom"
    ? {source:"custom",surname:existing.data.contact_surname,salutation:existing.data.contact_salutation,phone:existing.data.contact_phone}
    : contact({contactSource:"member"});
  const g=await normalizeGroup(s,m,body,m.salutation || "");
  assertBookingDateWindow(g.cfg,bookingDate);
  assertOriginalBookingOnlineEditable(existing.data,g.cfg);
  const benefits=await validateBookingBenefitSelectionLimit(s,body.benefits);
  const r=await s.rpc("update_group_booking_with_benefits_reminder_v2", { p_booking_id:bookingId, p_expected_updated_at:expected, p_actor:i.lineUserId, p_request_id:asText(body.requestId,100), p_member_id:m.id, p_booking_date:bookingDate, p_start_time:`${timeValue(body.startTime)}:00`, p_participants:g.participants, p_member_note:asText(body.memberNote,500), p_contact_source:c.source, p_contact_surname:c.surname, p_contact_salutation:c.salutation, p_contact_phone:c.phone, p_benefits:benefits, ...reminderInput(body) });
  if (r.error) throw mapDbError(r.error); return {booking:await fullBooking(s,bookingId)};
}

async function adminBootstrap(s: SupabaseClient) {
  const [cfg,tr,svc] = await Promise.all([settings(s),s.from("booking_technicians").select("*").order("sort_order",{ascending:true}).order("created_at",{ascending:true}),s.from("booking_services").select("id,title,service_type").eq("is_active",true).is("deleted_at",null).neq("id",STORE_SERVICE_ID)]);
  if (tr.error) throw mapDbError(tr.error); if (svc.error) throw mapDbError(svc.error);
  return { settings:{maxPartySize:Number(cfg.max_party_size||1),requirePrimaryTechnician:activityExclusiveTechnicianIds(cfg).length>0,primaryTechnicianId:activityExclusiveTechnicianIds(cfg)[0]||"",primaryTechnicianIds:activityExclusiveTechnicianIds(cfg),allowMemberOnsiteFemale:cfg.allow_member_onsite_female,allowMemberOnsiteGeneral:cfg.allow_member_onsite_general,updatedAt:cfg.updated_at}, technicians:(tr.data||[]).filter((row:any)=>!row.removed_at).map(techClient), services:(svc.data||[]).map((row:any)=>({serviceId:row.id,title:row.title,serviceType:row.service_type||""})) };
}
async function saveSettings(s: SupabaseClient, i: Identity, body: Json) {
  const max=Number(body.maxPartySize); if (!Number.isInteger(max)||max<1||max>10) throw new ApiError(400,"INVALID_PARTY_SIZE","預約人數上限必須介於 1–10 人。");
  const expected=asText(body.expectedUpdatedAt,80);
  const cfg=await settings(s);
  const previous=activityExclusiveTechnicianIds(cfg);
  const explicit=Object.hasOwn(body,"primaryTechnicianIds");
  let ids=previous;
  if (explicit) {
    if (!expected || !Number.isFinite(Date.parse(expected))) throw new ApiError(400,"INVALID_INPUT","請重新讀取預約設定後再儲存。");
    if (!Array.isArray(body.primaryTechnicianIds)||body.primaryTechnicianIds.length>500) throw new ApiError(400,"INVALID_INPUT","活動專屬技師設定無效。");
    ids=body.primaryTechnicianIds.map(id=>{
      if(typeof id!=="string"||!id.trim()) throw new ApiError(400,"INVALID_INPUT","活動專屬技師設定無效。");
      return optionalUuid(id,"活動專屬技師").toLowerCase();
    });
    if(new Set(ids).size!==ids.length) throw new ApiError(400,"INVALID_INPUT","活動專屬技師不可重複。");
  } else if (Object.hasOwn(body,"primaryTechnicianId")) {
    const legacy=optionalUuid(body.primaryTechnicianId,"活動專屬技師").toLowerCase();
    if(legacy!==(previous[0]||"")) ids=legacy?[legacy]:[];
  }
  const primary=ids[0]||"",required=ids.length>0;
  if (body.requirePrimaryTechnician !== undefined && typeof body.requirePrimaryTechnician !== "boolean")
    throw new ApiError(400,"INVALID_INPUT","活動專屬技師必填設定必須是布林值。");
  const allowOnsite=body.allowMemberOnsiteFemale,allowGeneral=body.allowMemberOnsiteGeneral;
  if ([allowOnsite,allowGeneral].some(flag=>flag!==undefined && typeof flag!=="boolean"))
    throw new ApiError(400,"INVALID_INPUT","現場安排設定必須是布林值。");
  if (explicit && ids.length && (ids.length!==previous.length||ids.some((id,index)=>id!==previous[index]))) {
    const tr=await s.from("booking_technicians").select("id,is_active,removed_at").in("id",ids);
    if(tr.error)throw mapDbError(tr.error);
    if(ids.some(id=>!tr.data?.some(t=>String(t.id)===id)))throw new ApiError(404,"BOOKING_TECHNICIAN_NOT_FOUND","找不到選擇的活動專屬技師。");
    if(tr.data?.some(t=>!t.is_active||t.removed_at))throw new ApiError(409,"BOOKING_TECHNICIAN_DISABLED","活動專屬技師必須是開放狀態。");
  } else if (!explicit && primary && primary!==(previous[0]||"")) {
    const tr=await s.from("booking_technicians").select("id,is_active,removed_at").eq("id",primary).maybeSingle(); if (tr.error) throw mapDbError(tr.error);
    if (!tr.data) throw new ApiError(404,"BOOKING_TECHNICIAN_NOT_FOUND","找不到選擇的活動專屬技師。");
    if (!tr.data.is_active||tr.data.removed_at) throw new ApiError(409,"BOOKING_TECHNICIAN_DISABLED","活動專屬技師必須是開放狀態。");
  }
  let q=s.from("booking_settings").update({max_party_size:max,...(explicit?{primary_technician_ids:ids}:Object.hasOwn(body,"primaryTechnicianId")?{primary_technician_id:primary||null}:{}),require_primary_technician:required,...(allowOnsite===undefined?{}:{allow_member_onsite_female:allowOnsite}),...(allowGeneral===undefined?{}:{allow_member_onsite_general:allowGeneral}),updated_by:i.lineUserId}).eq("id",1); if (expected) q=q.eq("updated_at",expected);
  const r=await q.select("*").maybeSingle(); if (r.error) throw mapDbError(r.error); if (!r.data) throw new ApiError(409,"CONFLICT","預約設定已被其他操作更新，請重新整理。");
  const savedIds=activityExclusiveTechnicianIds(r.data);
  await audit(s,i,"admin","BOOKING_RESOURCE_SETTINGS_UPDATED","booking_settings","1",{maxPartySize:max,requirePrimaryTechnician:savedIds.length>0,primaryTechnicianId:savedIds[0]||null,primaryTechnicianIds:savedIds,allowMemberOnsiteFemale:r.data.allow_member_onsite_female,allowMemberOnsiteGeneral:r.data.allow_member_onsite_general});
  return {settings:{maxPartySize:max,requirePrimaryTechnician:savedIds.length>0,primaryTechnicianId:savedIds[0]||"",primaryTechnicianIds:savedIds,allowMemberOnsiteFemale:r.data.allow_member_onsite_female,allowMemberOnsiteGeneral:r.data.allow_member_onsite_general,updatedAt:r.data.updated_at}};
}
async function saveTechnician(s: SupabaseClient, i: Identity, body: Json) {
  const id=asText(body.technicianId,60), expected=asText(body.expectedUpdatedAt,80);
  const tenant=businessContext(), rosterOnly=body.rosterOnly===true;
  if (Object.hasOwn(body,"rosterOnly") && (!rosterOnly || !tenant || !id ||
      !expected || !Number.isFinite(Date.parse(expected)) || body.availability===undefined ||
      ["applicantId","name","sortOrder","gender","allowedServiceIds","serviceIds","isActive","lifecycleOnly"].some(key=>Object.hasOwn(body,key)))) {
    throw new ApiError(400,"INVALID_INPUT","請確認班表資料，並分開儲存技師基本資料或服務項目。");
  }
  if (body.lifecycleOnly === true) {
    uuid(id,"技師");
    if (!expected || !Number.isFinite(Date.parse(expected)) || typeof body.isActive !== "boolean" ||
        ["name","sortOrder","gender","allowedServiceIds"].some(key=>Object.hasOwn(body,key))) {
      throw new ApiError(400,"INVALID_INPUT","請重新讀取技師狀態後再試。");
    }
    if (!body.isActive) {
      const cfg=await settings(s);
      if (activityExclusiveTechnicianIds(cfg).includes(id)) throw new ApiError(409,"BOOKING_PRIMARY_TECHNICIAN_DISABLED","活動專屬技師不可停用，請先變更活動專屬技師。");
    }
    const result=await s.from("booking_technicians").update({is_active:body.isActive,updated_at:new Date().toISOString()})
      .eq("id",id).eq("updated_at",expected).select("*").maybeSingle();
    if (result.error) throw mapDbError(result.error);
    if (!result.data) throw new ApiError(409,"CONFLICT","技師資料已被其他操作更新，請重新整理。");
    await audit(s,i,"admin","BOOKING_TECHNICIAN_UPDATED","booking_technician",id,{isActive:body.isActive});
    return {technician:techClient(result.data)};
  }
  const name=asText(body.name,80); if (!rosterOnly && !name) throw new ApiError(400,"INVALID_INPUT","請輸入技師名稱。");
  const isActive=body.isActive!==false, sortOrder=Number(body.sortOrder||0); if (!rosterOnly && (!Number.isInteger(sortOrder)||sortOrder<0||sortOrder>9999)) throw new ApiError(400,"INVALID_INPUT","技師排序必須介於 0–9999。");
  const gender = body.gender;
  if (!rosterOnly && gender !== "male" && gender !== "female") throw new ApiError(400,"INVALID_TECHNICIAN_GENDER","請選擇技師性別。");
  let allowedServiceIds: string[] | undefined;
  if (body.allowedServiceIds !== undefined) {
    if (!Array.isArray(body.allowedServiceIds) || body.allowedServiceIds.length > 200) throw new ApiError(400,"INVALID_TECHNICIAN_SERVICES","技師可服務項目格式不正確。");
    allowedServiceIds=body.allowedServiceIds.map((value:any)=>uuid(value,"預約項目"));
    if (new Set(allowedServiceIds).size !== allowedServiceIds.length || allowedServiceIds.includes(STORE_SERVICE_ID)) throw new ApiError(400,"INVALID_TECHNICIAN_SERVICES","技師可服務項目不得重複或包含店內固定服務。");
    if (allowedServiceIds.length) {
      const existing = await s.from("booking_services").select("id").in("id",allowedServiceIds).eq("is_active",true).is("deleted_at",null);
      if (existing.error) throw mapDbError(existing.error);
      if ((existing.data||[]).length !== allowedServiceIds.length) throw new ApiError(400,"INVALID_TECHNICIAN_SERVICES","其中一個可服務項目未開放，請更新項目清單。");
    }
  }
  if (!id && isActive && allowedServiceIds !== undefined && !allowedServiceIds.length) throw new ApiError(400,"TECHNICIAN_SERVICE_REQUIRED","公開新技師前，請至少設定一項可服務項目。");
  const capabilityPatch = { gender, ...(allowedServiceIds !== undefined ? {allowed_service_ids:allowedServiceIds} : {}) };
  if (id && !isActive) { const cfg=await settings(s); if (activityExclusiveTechnicianIds(cfg).includes(id)) throw new ApiError(409,"BOOKING_PRIMARY_TECHNICIAN_DISABLED","活動專屬技師不可停用，請先變更活動專屬技師。"); }
  if (tenant) {
    const authority=tenant.verifiedAdmin;
    if (authority?.actor!==i.lineUserId || !authority.issuedAt) throw new ApiError(403,"ADMIN_FORBIDDEN","目前沒有權限儲存技師資料。");
    const setup=body.availability===undefined?undefined:technicianSetupInput(body.availability,Boolean(id));
    if (setup===null) throw new ApiError(400,"PLATFORM_INVALID_INPUT","請檢查上班時間與休假日期。");
    if (!id && !setup) throw new ApiError(400,"TECHNICIAN_SETUP_REQUIRED","請設定上班時間與休假日，或選擇沒有休假日。");
    const requestId=uuid(body.requestId,"操作識別碼");
    // The control RPC derives no authority from the browser payload.
    // It locks and rechecks the verified tenant's current roster grant.
    const control=createControlClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{
      auth:{persistSession:false,autoRefreshToken:false},
    });
    const result=await control.rpc("platform_technician_admin",{
      p_tenant_id:tenant.id,p_actor:authority.actor,p_issued_at:authority.issuedAt,
      p_action:id?"roster.update":"roster.create",
      p_body:{requestId,requireSetup:true,...(rosterOnly?{rosterOnly:true}:{name,sortOrder,gender,isActive,serviceIds:allowedServiceIds??[]}),
        ...(setup!==undefined?{availability:setup}:{}),
        ...(id?{technicianId:uuid(id,"技師"),expectedUpdatedAt:expected}:{})},
    });
    if (result.error) {
      const code=result.error.message;
      if (code==="TECHNICIAN_SETUP_REQUIRED") throw new ApiError(400,code,"請設定上班時間與休假日，或選擇沒有休假日。");
      if (code==="PLATFORM_INVALID_INPUT") throw new ApiError(400,code,"請檢查上班時間與休假日期。");
      if (code==="PLATFORM_CONFLICT") throw new ApiError(409,"CONFLICT","技師資料已被其他操作更新，請重新開啟技師資料。");
      if (code==="BUSINESS_FORBIDDEN"||code==="TECHNICIAN_UNAVAILABLE") throw new ApiError(403,code,"目前沒有權限儲存這位技師的設定。");
      if (code==="TECHNICIAN_SERVICE_REQUIRED"||code==="INVALID_TECHNICIAN_SERVICES") throw new ApiError(400,code,"請確認這位技師的可服務項目。");
      if (code==="DUPLICATE_TECHNICIAN") throw new ApiError(409,code,"技師名稱不可重複。");
      if (code==="TECHNICIAN_BOOKING_CONFLICT") throw new ApiError(409,code,"上班時間或休假與既有預約衝突。");
      if (code==="TECHNICIAN_VACATION_OVERLAP") throw new ApiError(409,code,"休假日期與已設定的休假重疊。");
      throw mapDbError(result.error);
    }
    return {technician:result.data?.technician};
  }
  let saved:any;
  if (id) {
    uuid(id,"技師"); let q=s.from("booking_technicians").update({name,is_active:isActive,sort_order:sortOrder,...capabilityPatch,updated_at:new Date().toISOString()}).eq("id",id); if (expected) q=q.eq("updated_at",expected);
    const r=await q.select("*").maybeSingle(); if (r.error) throw mapDbError(r.error); if (!r.data) throw new ApiError(409,"CONFLICT","技師資料已被其他操作更新，請重新整理。"); saved=r.data;
  } else {
    const r=await s.from("booking_technicians").insert({name,is_active:isActive,sort_order:sortOrder,...capabilityPatch,created_by:i.lineUserId}).select("*").single();
    if (r.error) { if (r.error.code==="23505") throw new ApiError(409,"DUPLICATE_TECHNICIAN","技師名稱不可重複。"); throw mapDbError(r.error); } saved=r.data;
  }
  await audit(s,i,"admin",id?"BOOKING_TECHNICIAN_UPDATED":"BOOKING_TECHNICIAN_CREATED","booking_technician",saved.id,{name,isActive,sortOrder,gender:saved.gender,allowedServiceIds:saved.allowed_service_ids}); return {technician:techClient(saved)};
}

// Reconcile only when the new policy would otherwise give an uncertain retry
// a definitive rejection. Never replay benefits, reminders, audit, or notices
// to obtain the result of a request that already committed.
async function recoverCommittedMemberOnsiteWrite(s: SupabaseClient, m: any, body: Json, updating: boolean) {
  const requestId=asText(body.requestId,100);
  if (!/^BOOK-[A-Za-z0-9-]{8,95}$/.test(requestId)) return null;
  const bookingId=updating ? uuid(body.bookingId,"預約") : "";
  let booking: Awaited<ReturnType<typeof fullBooking>>;
  try {
    const committed=await findCommittedMemberOnsiteWrite(s,m.id,requestId,bookingId);
    if (!committed) return null;
    booking=await fullBooking(s,committed.id);
  } catch {
    throw new ApiError(503,"API_RESPONSE_UNCERTAIN","目前無法確認預約送出結果，請稍後以相同內容確認。");
  }
  if (booking.memberId!==m.id || booking.requestId!==requestId
      || ("isDelegatedBooking" in booking && booking.isDelegatedBooking)) return null;
  const reminder=reminderInput(body);
  const submittedParticipants=Array.isArray(body.participants)?body.participants:[];
  const committedParticipants=Array.isArray(booking.participants)?booking.participants:[];
  const companionMismatch = (submittedParticipants.some(p=>p?.friendMemberId) || committedParticipants.some(p=>p?.friendMemberId))
    && (submittedParticipants.length!==committedParticipants.length || submittedParticipants.some((p:any,index:number)=>(p?.friendMemberId||null)!==(committedParticipants[index]?.friendMemberId||null)));
  if (booking.bookingDate!==dateValue(body.bookingDate) || booking.startTime!==timeValue(body.startTime)
      || !bookingReminderMatches(booking,reminder)
      || companionMismatch) {
    throw new ApiError(409,"REQUEST_ID_CONFLICT","操作識別碼已用於其他內容，請重新整理。");
  }
  return {booking};
}

async function route(s: SupabaseClient, i: Identity, clientType: ClientType, action: string, body: Json) {
  if (clientType === "member") {
    const m=await member(s,i);
    if (action==="user.booking.group.bootstrap") {
      return body.view === "day-history" ? memberDayHistory(s,m,body) : memberBootstrap(s,m,body);
    }
    if (action==="user.booking.group.slots") return slots(s,m,body);
    if (action==="user.booking.group.prepareOne" || action==="user.booking.group.createPrepared") {
      if (action!==body.action) throw new ApiError(400,"INVALID_INPUT","操作格式不正確。");
      return createBooking(s,i,m,body);
    }
    if (action==="user.booking.group.create" || action==="user.booking.group.update") {
      const updating=action==="user.booking.group.update";
      try {
        return await (updating ? updateBooking(s,i,m,body) : createBooking(s,i,m,body));
      } catch (error) {
        if (!(error instanceof ApiError) || error.code!=="BOOKING_ONSITE_UNAVAILABLE") throw error;
        const committed=await recoverCommittedMemberOnsiteWrite(s,m,body,updating);
        if (committed) return committed;
        throw error;
      }
    }
    throw new ApiError(404,"ACTION_NOT_FOUND","不支援的多人預約操作。");
  }
  await admin(s,i);
  if (action==="admin.booking.resources.bootstrap") return adminBootstrap(s);
  if (action==="admin.booking.resources.settings.save") return saveSettings(s,i,body);
  if (action==="admin.booking.resources.technician.profile.update" || action==="admin.booking.resources.technician.services.update") {
    const tenant=businessContext(), authority=tenant?.verifiedAdmin;
    if (!tenant || tenant.features?.technician===false || authority?.actor!==i.lineUserId || !authority.issuedAt)
      throw new ApiError(403,"ADMIN_FORBIDDEN","目前沒有權限儲存技師資料。");
    const kind=action.endsWith(".profile.update")?"profile":"services";
    const common={ technicianId:body.technicianId, requestId:body.requestId, expectedUpdatedAt:body.expectedUpdatedAt };
    const fields=kind==="profile"?{ name:body.name, gender:body.gender, sortOrder:body.sortOrder }:{ serviceIds:body.serviceIds };
    const result=await s.rpc("platform_admin_patch_technician",{
      p_actor:i.lineUserId,p_kind:kind,p_body:{...common,...fields},
    });
    if (result.error) {
      const code=result.error.message;
      if (code==="PLATFORM_CONFLICT") throw new ApiError(409,"CONFLICT","技師資料已更新，請重新開啟再修改。");
      if (code==="TECHNICIAN_NOT_FOUND") throw new ApiError(404,code,"找不到這位技師，請重新整理。");
      if (code==="TECHNICIAN_GENDER_REQUIRED_FOR_SERVICES")
        throw new ApiError(409,code,"這位技師尚未設定性別。請有技師基本資料編輯權限的管理員先補填性別，再調整可服務項目。");
      if (code==="INVALID_TECHNICIAN_GENDER") throw new ApiError(400,code,"請選擇技師性別。");
      if (code==="DUPLICATE_TECHNICIAN") throw new ApiError(409,code,"技師名稱不可重複。");
      if (["BUSINESS_FORBIDDEN","TECHNICIAN_UNAVAILABLE"].includes(code)) throw new ApiError(403,code,"目前沒有權限儲存技師資料。");
      if (["PLATFORM_INVALID_INPUT","TECHNICIAN_SERVICE_REQUIRED","INVALID_TECHNICIAN_SERVICES"].includes(code))
        throw new ApiError(400,code,kind==="profile"?"請檢查技師基本資料。":"請確認這位技師的可服務項目。");
      throw mapDbError(result.error);
    }
    return result.data;
  }
  if (action==="admin.booking.resources.technician.save") {
    if (businessContext()?.features?.technician===false) throw new ApiError(403,"FEATURE_DISABLED","總管理員尚未開放此商家的技師功能。");
    return saveTechnician(s,i,body);
  }
  throw new ApiError(404,"ACTION_NOT_FOUND","不支援的預約資源管理操作。");
}

serveBusiness('booking-group-api',async (req: Request) => {
  const origin=req.headers.get("Origin");
  if (req.method==="OPTIONS") return new Response(null,{status:204,headers:cors(origin)});
  if (req.method!=="POST") return reply(origin,{ok:false,error:{code:"METHOD_NOT_ALLOWED",message:"只支援 POST。"}},405);
  if (origin && !allowedOrigins().has(origin)) return reply(origin,{ok:false,error:{code:"ORIGIN_DENIED",message:"不允許的來源。"}},403);
  try {
    const body=await readJsonObject(req,MAX_REQUEST_BYTES,ApiError), action=asText(body.action,100), clientType=asText(body.clientType,20) as ClientType;
    if (!action || !["member","admin"].includes(clientType)) throw new ApiError(400,"INVALID_INPUT","請求格式不正確。");
    if (clientType==="member" && !action.startsWith("user.booking.group.")) throw new ApiError(403,"CLIENT_ACTION_MISMATCH","操作端與功能不相符。");
    if (clientType==="admin" && !action.startsWith("admin.booking.resources.")) throw new ApiError(403,"CLIENT_ACTION_MISMATCH","操作端與功能不相符。");
    if ((action==="user.booking.group.prepareOne" || action==="user.booking.group.createPrepared") &&
        (origin!=="https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app" ||
         body.testSessionToken || !asText(body.idToken,5000))) {
      throw new ApiError(403,"OA_BOOKING_UNAVAILABLE","TEST 單筆預約未開放。");
    }
    const supabase = db(body);
    let identity: Identity;
    if (clientType === "member") {
      try {
        const testIdentity = await resolveUserTestIdentity(supabase, asText(body.testSessionToken,200));
        identity = testIdentity
          ? { lineUserId:testIdentity.lineUserId, displayName:testIdentity.displayName }
          : await verifyLine(asText(body.idToken,5000),clientType);
      } catch (error) {
        if (error instanceof TestModeAuthError) throw new ApiError(error.status,error.code,error.message);
        throw error;
      }
    } else {
      identity = await verifyLine(asText(body.idToken,5000),clientType);
    }
    await consumeRateLimit(supabase,identity,action);
    const data=await route(supabase,identity,clientType,action,body);
    return reply(origin,{ok:true,data});
  } catch (error) { return fail(origin,error); }
});
