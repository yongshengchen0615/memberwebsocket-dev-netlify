import { memberTechnicianIds, memberTechnicianAllowed, restrictTechnicianDateProjection, activityExclusiveTechnicianIds } from '../_shared/member-booking-technician-policy.mjs';
import { latestBookingDate as bookingHorizonEnd } from "../_shared/booking-date-horizon.mjs";
import { activeMemberBookingQuery } from "../_shared/member-active-bookings.mjs";
import { businessEnv, serveBusiness } from '../_shared/business-runtime.ts';
import { hasCurrentTermsConsent } from "../_shared/membership-terms.ts";
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract } from "../_shared/auth-contract.ts";
import { resolveUserTestIdentity, TestModeAuthError } from "../_shared/test-mode-auth.ts";
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';
import { currentBusinessDate } from "../_shared/booking-hours.ts";

type Json = Record<string, unknown>;
type Identity = { lineUserId: string };

const MAX_REQUEST_BYTES = 10_000;
const READ_LIMIT = 90;
const PAGE_SIZE = 1000;
const MAX_PAGES = 10;
const HOLIDAY_LIMIT = 500;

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
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean));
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
  const apiError = error instanceof ApiError
    ? error
    : new ApiError(500, "INTERNAL_ERROR", "預約日曆暫時無法載入。");
  return response(origin, {
    ok: false,
    status: apiError.status,
    error: { code: apiError.code, message: apiError.message, details: apiError.details },
  }, apiError.status);
}

function dbClient(): SupabaseClient {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "服務尚未完成設定，請聯絡管理員。");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

function memberChannelId(): string {
  const value = env("LINE_MEMBER_CHANNEL_ID") || "2010787602";
  if (!/^\d{5,30}$/.test(value)) throw new ApiError(503, "AUTH_CONFIG_MISSING", "LINE 驗證設定尚未完成。");
  return value;
}

async function verifyLineIdToken(idToken: string): Promise<Identity> {
  const identity = await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: memberChannelId(),
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  });
  return { lineUserId: identity.lineUserId };
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function consumeRateLimit(supabase: SupabaseClient, identity: Identity): Promise<void> {
  const { data, error } = await supabase.rpc("consume_api_rate_limit", {
    p_principal_hash: await sha256(identity.lineUserId),
    p_is_write: false,
    p_cost: 1,
    p_read_limit: READ_LIMIT,
    p_write_limit: 30,
  });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。");
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。");
}

async function requireJoinedMember(supabase: SupabaseClient, identity: Identity): Promise<{ id: string; membership_status: string; status: string; booking_allowed_technician_ids?: string[] | null; booking_require_primary_technician?: boolean | null }> {
  const result = await supabase.from("members")
    .select("id,membership_status,status,booking_allowed_technician_ids,booking_require_primary_technician")
    .eq("line_user_id", identity.lineUserId)
    .maybeSingle();
  if (result.error) throw new ApiError(503, "DATABASE_ERROR", "會員資料暫時無法確認。");
  const member = result.data;
  if (!member || member.membership_status !== "active") {
    throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先加入會員並完成會員資料後再使用預約功能。");
  }
  if (member.status !== "active") throw new ApiError(403, "MEMBER_DISABLED", "此會員目前已停用，無法預約。");
  if (!(await hasCurrentTermsConsent(supabase, member.id))) throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先至會員卡同意新版條款。");
  return member;
}

function requireMonth(value: unknown): string {
  const text = String(value ?? "").trim();
  const match = /^(\d{4})-(\d{2})$/.exec(text);
  if (!match) throw new ApiError(400, "INVALID_MONTH", "月份格式不正確。");
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (year < 2000 || year > 2200 || month < 1 || month > 12) {
    throw new ApiError(400, "INVALID_MONTH", "月份超出可查詢範圍。");
  }
  return text;
}

function nextMonthStart(monthKey: string): string {
  const [year, month] = monthKey.split("-").map(Number);
  const next = new Date(Date.UTC(year, month, 1));
  return `${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

function taipeiDate(): string {
  const parts: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(new Date()).forEach((part) => {
    if (part.type !== "literal") parts[part.type] = part.value;
  });
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function addDays(date: string, days: number): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  parsed.setUTCDate(parsed.getUTCDate() + Number(days || 0));
  return parsed.toISOString().slice(0, 10);
}

// Dates, published holidays and this member's existing reservations share only
// the authorized month/member parameters, not each other's results.
async function loadMemberMonthTimes(supabase: SupabaseClient, memberId: string, startDate: string, endDate: string) {
  const rows: Array<{ booking_date: string; status: string; start_time: string; end_time: string; start_at: string; end_at: string; no_show_at?: string }> = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const to = from + PAGE_SIZE - 1;
    const query = supabase.from("bookings")
      .select("booking_date,start_time,end_time,start_at,end_at,status,no_show_at")
      .eq("member_id", memberId);
    const result = await activeMemberBookingQuery(query)
      .gte("booking_date", startDate)
      .lt("booking_date", endDate)
      .order("booking_date", { ascending: true })
      .order("start_time", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to);

    if (result.error) throw new ApiError(503, "DATABASE_ERROR", "預約日曆暫時無法載入。");
    const pageRows = (result.data || []) as Array<{ booking_date: string; status: string; start_time: string; end_time: string; start_at: string; end_at: string; no_show_at?: string }>;
    rows.push(...pageRows);
    if (pageRows.length < PAGE_SIZE) break;
    if (page === MAX_PAGES - 1) throw new ApiError(503, "CALENDAR_RESULT_LIMIT", "本月預約資料量過大，請稍後再試。");
  }

  return rows;
}

async function loadMemberPendingBookingGate(supabase: SupabaseClient, memberId: string, rawLimit: unknown) {
  const limit = rawLimit == null ? 0 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 0 || limit > 100) {
    throw new ApiError(503, "BOOKING_SETTINGS_INVALID", "預約共用設定不正確。");
  }
  if (limit === 0) return { blocked: false, limit, recordDates: [] };
  // Match the insert guard, not the calendar's active-history filter: a pending
  // cancellation still counts, and pending bookings can be in another month.
  const result = await supabase.from("bookings").select("booking_date")
    .eq("member_id", memberId).eq("status", "pending")
    .order("booking_date", { ascending: true }).order("id", { ascending: true }).limit(101);
  if (result.error || !Array.isArray(result.data))
    throw new ApiError(503, "PENDING_BOOKING_LIMIT_UNAVAILABLE", "暫時無法確認待確認預約名額。");
  const blocked = result.data.length >= limit;
  if (!blocked) return { blocked, limit, recordDates: [] };
  // When the cap replaces the calendar, render the member's active bookings
  // across months without additional month navigation or exposing other members.
  const records: Array<{ date: string; status: string; startTime: string; endTime: string; startAt: string; endAt: string; noShowRestored?: boolean }> = [];
  let moreRecords = false;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    const history = await supabase.from("bookings")
      .select("booking_date,status,start_time,end_time,start_at,end_at,no_show_at")
      .eq("member_id", memberId).in("status", ["pending", "confirmed"])
      .or("status.eq.pending,cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null")
      .order("booking_date", { ascending: true }).order("start_time", { ascending: true })
      .order("id", { ascending: true }).range(from, from + PAGE_SIZE - 1);
    if (history.error || !Array.isArray(history.data))
      throw new ApiError(503, "PENDING_BOOKING_LIMIT_UNAVAILABLE", "暫時無法確認待確認預約名額。");
    for (const row of history.data) {
      const date = safeLeaveDate(row.booking_date);
      if (!date || !["pending", "confirmed"].includes(row.status)) continue;
      records.push({ date, status: row.status, startTime: String(row.start_time || "").slice(0, 5),
        endTime: String(row.end_time || "").slice(0, 5), startAt: String(row.start_at || "").slice(0, 10),
        endAt: String(row.end_at || "").slice(0, 10), ...(row.status==="confirmed"&&row.no_show_at?{noShowRestored:true}:{}) });
    }
    if (history.data.length < PAGE_SIZE) break;
    if (page === MAX_PAGES - 1) moreRecords = true;
  }
  const recordDates = [...new Set(records.map(row => row.date))].sort();
  return { blocked, limit, recordDates, records, ...(moreRecords ? { moreRecords: true } : {}) };
}

async function loadCalendar(supabase: SupabaseClient, month: string, memberId: string, allowed: Set<string> | null = null, optionalPrimary = false): Promise<Json> {
  const startDate = `${month}-01`;
  const endDate = nextMonthStart(month);
  const [settingsResult, tierResult, holidaysResult, rows, leave, restrictedRoster] = await Promise.all([
    supabase.from("booking_settings")
      .select("min_advance_days,max_advance_days,max_advance_months,booking_notice,work_start_time,work_end_time,phone_booking_number,require_primary_technician,primary_technician_id,primary_technician_ids,technician_hours_enabled,pending_booking_limit")
      .eq("id", 1)
      .maybeSingle().then(async result => ({
        ...result,
        gate: result.error || !result.data ? null
          : await loadMemberPendingBookingGate(supabase, memberId, result.data.pending_booking_limit),
      })),
    supabase.rpc("member_booking_tier_privileges", {p_member_id: memberId}),
    supabase.from("calendar_items")
      .select("calendar_item_id,title,description,starts_on,ends_on,accent")
      .eq("item_type", "holiday")
      .eq("status", "active")
      .lt("starts_on", endDate)
      .or(`ends_on.gte.${startDate},and(ends_on.is.null,starts_on.gte.${startDate})`)
      .order("starts_on", { ascending: true })
      .limit(HOLIDAY_LIMIT + 1),
    loadMemberMonthTimes(supabase, memberId, startDate, endDate),
    loadTechnicianClosedDates(supabase, startDate, endDate,optionalPrimary?memberId:undefined,memberId),
    allowed === null && !optionalPrimary ? null : loadTechnicianLeave(supabase,month,allowed,optionalPrimary?memberId:undefined,memberId),
  ]);
  if (settingsResult.error || !settingsResult.data) {
    throw new ApiError(503, "BOOKING_SETTINGS_MISSING", "預約共用設定暫時無法載入。");
  }
  // Effective horizon belongs to the authenticated member, not the query body.
  if (tierResult.error) throw new ApiError(503, "TIER_PRIVILEGES_UNAVAILABLE", "會員階級預約限制暫時無法載入。");
  const minAdvanceDays = tierResult.data?.minOnlineBookingDays == null ? Number(settingsResult.data.min_advance_days || 0) : Number(tierResult.data.minOnlineBookingDays);
  const tierDays = Number(tierResult.data?.maxOnlineBookingDays || 0);
  const maxAdvanceDays = tierDays > 0 ? tierDays : Number(settingsResult.data.max_advance_days || 0);
  // An independent tier maximum below merchant lead time means no online dates.
  // Return calendar/holidays normally; booking-date authorization stays separate.
  if (!Number.isInteger(minAdvanceDays) || minAdvanceDays < 0 || minAdvanceDays > 365
      || !Number.isInteger(maxAdvanceDays) || maxAdvanceDays < 0 || maxAdvanceDays > 365) {
    throw new ApiError(503, "BOOKING_SETTINGS_INVALID", "預約共用設定不正確。");
  }
  const bookingNotice = String(settingsResult.data.booking_notice || "");

  if (holidaysResult.error) throw new ApiError(503, "DATABASE_ERROR", "休假日資料暫時無法載入。");
  if ((holidaysResult.data || []).length > HOLIDAY_LIMIT) {
    throw new ApiError(503, "HOLIDAY_RESULT_LIMIT", "本月休假日資料量過大，請稍後再試。");
  }

  const recordDates = new Set<string>();
  const grouped = new Map<string, Array<{ startTime: string; endTime: string; startAt: string; endAt: string; status?: string; noShowRestored?: boolean }>>();
  for (const row of rows) {
    const date = String(row.booking_date || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    recordDates.add(date);
    const startTime = String(row.start_time || "").slice(0, 5);
    const endTime = String(row.end_time || "").slice(0, 5);
    if (!/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) continue;
    const intervals = grouped.get(date) || [];
    intervals.push({ startTime, endTime, startAt: String(row.start_at || '').slice(0, 10), endAt: String(row.end_at || '').slice(0, 10), ...(['pending', 'confirmed', 'no_show'].includes(row.status) ? { status: row.status } : {}), ...(row.status==='confirmed'&&row.no_show_at?{noShowRestored:true}:{}) });
    grouped.set(date, intervals);
  }

  const holidays = (holidaysResult.data || []).map((row: any) => ({
    calendarItemId: String(row.calendar_item_id || ""),
    title: String(row.title || "休假日"),
    description: String(row.description || ""),
    startsOn: String(row.starts_on || "").slice(0, 10),
    endsOn: String(row.ends_on || row.starts_on || "").slice(0, 10),
    accent: String(row.accent || ""),
  })).filter((row: any) => /^\d{4}-\d{2}-\d{2}$/.test(row.startsOn) && /^\d{4}-\d{2}-\d{2}$/.test(row.endsOn));

  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date());
  const hours = Number(parts.find((part) => part.type === "hour")?.value || 0);
  const minutes = Number(parts.find((part) => part.type === "minute")?.value || 0);
  const today = settingsResult.data.technician_hours_enabled === true ? taipeiDate()
    : currentBusinessDate(taipeiDate(), hours * 60 + minutes, settingsResult.data.work_start_time, settingsResult.data.work_end_time);
  const latestBookingDate = bookingHorizonEnd(today, maxAdvanceDays, settingsResult.data.max_advance_months) || null;
  const explicitDesignation=settingsResult.data.primary_technician_ids!=null;
  const designationIds=explicitDesignation?activityExclusiveTechnicianIds(settingsResult.data):null;
  const required = !optionalPrimary && (designationIds!==null ? designationIds.length>0 : settingsResult.data.require_primary_technician !== false);
  const primaryTechnicianLeaveDates = leave.primaryDates.filter(date => date >= today);
  const allTechnicianLeaveDates = leave.allDates.filter(date => date >= today);
  // Apply the authenticated member restriction before showing the first date
  // cards. The normal unconfigured path keeps its existing parallel reads.
  if (restrictedRoster !== null && allowed !== null) {
    const primary = settingsResult.data.primary_technician_id;
    const requiredIds=designationIds??[primary];
    const closed = new Set(allTechnicianLeaveDates);
    for(let date=startDate;date<endDate;date=addDays(date,1)){
      if(date<today)continue;
      const candidates = restrictedRoster.selectableTechnicianIdsByDate?.[date] || [];
      if (!candidates.length || required && !requiredIds.some(id=>memberTechnicianAllowed(allowed,id) && candidates.includes(id))) closed.add(date);
    }
    allTechnicianLeaveDates.splice(0,allTechnicianLeaveDates.length,...[...closed].sort());
  }
  return {
    month,
    today,
    technicianLeaveSupported: true,
    technicianLeaveMonthReady: leave.monthReady,
    pendingBookingGate: settingsResult.gate,
    hoursByDate: leave.hoursByDate,
    primaryTechnicianLeaveDates,
    allTechnicianLeaveDates,
    ...(restrictedRoster === null ? {} : {memberTechnicianRoster:restrictedRoster}),
    settings: { minAdvanceDays, maxAdvanceDays, bookingNotice, phoneBookingNumber: String(settingsResult.data.phone_booking_number || ""),
      maxAdvanceMonths: settingsResult.data.max_advance_months ?? null, latestBookingDate, memberTechnicianRestricted: allowed !== null,
      ...(designationIds!==null?{primaryTechnicianIds:designationIds,requirePrimaryTechnician:required}:{}),
      ...(settingsResult.data.technician_hours_enabled === true ? {rosterHours:leave.rosterHours} : {
        legacyHours: {
          startTime: String(settingsResult.data.work_start_time || "").slice(0,5),
          endTime: String(settingsResult.data.work_end_time || "").slice(0,5),
          endsNextDay: String(settingsResult.data.work_end_time || "") < String(settingsResult.data.work_start_time || ""),
        },
      }) },
    earliestBookingDate: addDays(today, minAdvanceDays),
    latestBookingDate,
    recordDates: [...recordDates],
    occupiedDates: [...grouped.entries()].map(([date, intervals]) => ({ date, intervals })),
    holidays,
  };
}

async function loadTechnicianClosedDates(supabase: SupabaseClient, startDate: string, endExclusive: string, optionalMemberId?: string, verifiedMemberId?: string) {
  const yesterdayInTaipei = addDays(taipeiDate(), -1);
  const from = startDate < yesterdayInTaipei ? yesterdayInTaipei : startDate;
  const through = addDays(endExclusive, -1);
  if (from > through) return { primaryDates: [], allDates: [], rosterHours:null, hoursByDate:{}, monthReady: undefined };
  // Both scheduling modes share one authorized lookup, parallel with other
  // month reads. Only civil dates, never identities or leave notes, leave it.
  const result = await supabase.rpc(optionalMemberId?"platform_member_optional_booking_closed_dates":"platform_member_booking_technician_closed_dates",{
    p_start_date: from,p_end_date: through,...((optionalMemberId||verifiedMemberId)?{p_member_id:optionalMemberId||verifiedMemberId}:{}),
  });
  if (result.error || !Array.isArray(result.data?.primaryDates) || !Array.isArray(result.data?.allDates))
    throw new ApiError(503,"TECHNICIAN_LEAVE_UNAVAILABLE","暫時無法確認技師的休假日。");
  const dates = (values: unknown[]): string[] => [...new Set(values.map(safeLeaveDate)
    .filter(date => date && date >= from && date <= through))].sort();
  const raw=result.data?.rosterHours;
  const hhmm=(input:unknown)=>typeof input==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(input)?input:null;
  const rosterHours=raw&&(raw.source==='primary'||raw.source==='roster')
    ? {source:raw.source,startTime:hhmm(raw.startTime),endTime:hhmm(raw.endTime),endsNextDay:raw.endsNextDay===true} : null;
  const hoursByDate = Object.fromEntries(Object.entries(result.data.hoursByDate ?? {}).flatMap(([day, value]) => {
    if (!safeLeaveDate(day) || day < from || day > through || !value || typeof value !== "object") return [];
    const hours = value as Record<string, unknown>;
    const startTime = hhmm(hours.startTime), endTime = hhmm(hours.endTime);
    return startTime && endTime ? [[day, { startTime, endTime, endsNextDay: hours.endsNextDay === true }]] : [];
  }));
  return { primaryDates: dates(result.data.primaryDates), allDates: dates(result.data.allDates), rosterHours, hoursByDate,
    monthReady: typeof result.data.technicianLeaveMonthReady === "boolean" ? result.data.technicianLeaveMonthReady : undefined };
}

function safeLeaveDate(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === value ? value : "";
}

function safeTechnicianDisplayName(value: unknown): string {
  return typeof value === "string"
    ? Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim()).slice(0, 120).join("")
    : "";
}

type TechnicianLeaveProjection = Json & { selectableTechnicianIdsByDate?: Record<string, string[]> };

async function loadTechnicianLeave(supabase: SupabaseClient, month: string, allowed: Set<string> | null = null, optionalMemberId?: string, verifiedMemberId?: string): Promise<TechnicianLeaveProjection> {
  // Work in Taipei civil days, including yesterday for an open overnight
  // business day. Never browse historical leave data through this surface.
  const first = `${month}-01`;
  const previousCivilDay = addDays(taipeiDate(), -1);
  const startDate = first < previousCivilDay ? previousCivilDay : first;
  const endDate = addDays(nextMonthStart(month), -1);
  if (startDate > endDate) return { month, technicianLeave: [] };
  // The scoped client binds p_tenant_id server-side. Ignore body tenant IDs,
  // staff IDs and arbitrary date ranges; the member can only request a month.
  const result = await supabase.rpc(optionalMemberId?"platform_member_optional_booking_date_technicians":"platform_member_booking_date_technicians", {
    p_start_date: startDate, p_end_date: endDate,...((optionalMemberId||verifiedMemberId)?{p_member_id:optionalMemberId||verifiedMemberId}:{}),
  });
  if (result.error || !Array.isArray(result.data?.leave))
    throw new ApiError(503, "TECHNICIAN_LEAVE_UNAVAILABLE", "可預約技師名單暫時無法載入。");
  const projection = allowed === null ? result.data : restrictTechnicianDateProjection(result.data,allowed);
  // Keep the old response key empty for cached clients. Leave names and
  // ranges remain internal; members receive bookable staff only.
  const projectNames = (source: unknown) => Object.fromEntries(
    Object.entries(source && typeof source === "object" && !Array.isArray(source) ? source : {}).flatMap(([date, names]) => {
      if (!safeLeaveDate(date) || date < startDate || date > endDate || !Array.isArray(names)) return [];
      const safeNames = [...new Set(names.map(safeTechnicianDisplayName).filter(Boolean))];
      return safeNames.length ? [[date, safeNames]] : [];
    }),
  );
  const bookableTechniciansByDate = projectNames(projection.available);
  const working = projection.working;
  const workingTechniciansByDate = working && typeof working === "object" && !Array.isArray(working)
    ? projectNames(working) : undefined;
  const projectIds = (source: unknown): Record<string, string[]> | undefined => source && typeof source === "object" && !Array.isArray(source)
    ? Object.fromEntries(Object.entries(source).flatMap(([date, ids]) => {
      if (!safeLeaveDate(date) || date < startDate || date > endDate || !Array.isArray(ids)) return [];
      const safeIds = [...new Set(ids.filter((id): id is string => typeof id === "string" &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)))];
      return [[date,safeIds]];
    })) : undefined;
  const selectableTechnicianIdsByDate = projectIds(projection.selectable);
  const workingTechnicianIdsByDate = projectIds(projection.workingIds);
  return { month, technicianLeave: [], bookableTechniciansByDate, workingTechniciansByDate, selectableTechnicianIdsByDate, workingTechnicianIdsByDate };
}

serveBusiness('booking-calendar-api',async (request) => {
  const origin = request.headers.get("origin");
  if (origin && !allowedOrigins().has(origin)) {
    return response(null, { ok: false, error: { code: "ORIGIN_NOT_ALLOWED", message: "不允許的來源。" } }, 403);
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return errorResponse(origin, new ApiError(405, "METHOD_NOT_ALLOWED", "只支援 POST 請求。"));

  try {
    const contentLength = Number(request.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_REQUEST_BYTES) {
      throw new ApiError(413, "REQUEST_TOO_LARGE", "請求內容過大。");
    }

    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);

    const idToken = typeof body.idToken === "string" ? body.idToken.trim() : "";
    const month = requireMonth(body.month);
    const supabase = dbClient();
    let identity: Identity;
    try {
      const testIdentity = await resolveUserTestIdentity(supabase, typeof body.testSessionToken === "string" ? body.testSessionToken : "");
      identity = testIdentity
        ? { lineUserId:testIdentity.lineUserId }
        : await verifyLineIdToken(idToken);
    } catch (error) {
      if (error instanceof TestModeAuthError) throw new ApiError(error.status,error.code,error.message);
      throw error;
    }
    await consumeRateLimit(supabase, identity);
    const member = await requireJoinedMember(supabase, identity);
    const allowed = member.booking_allowed_technician_ids == null ? null : memberTechnicianIds(member);
    const optionalPrimary=member.booking_require_primary_technician===false;
    const data = body.view === "technician-leave"
      ? await loadTechnicianLeave(supabase, month,allowed,optionalPrimary?member.id:undefined,member.id)
      : optionalPrimary?await loadCalendar(supabase, month, member.id, allowed,true):await loadCalendar(supabase, month, member.id, allowed);
    return response(origin, { ok: true, data });
  } catch (error) {
    return errorResponse(origin, error);
  }
});
