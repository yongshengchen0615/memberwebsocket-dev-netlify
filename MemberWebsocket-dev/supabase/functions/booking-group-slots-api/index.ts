import { memberTechnicianIds, memberGroupTechnicianAllowed, filterMemberTechnicians, memberBookingPrimarySettings, activityExclusiveTechnicianIds, hasActivityExclusiveTechnicianList } from '../_shared/member-booking-technician-policy.mjs';
import { latestBookingDate as bookingHorizonEnd } from "../_shared/booking-date-horizon.mjs";
import { readBookingRosterSlots } from "../_shared/booking-roster-slots.ts";
import { buildTechnicianAvailability } from '../_shared/technician-availability.mjs';
import { readActiveBookingHoliday } from "../_shared/booking-holiday.mjs";
import { bookingPriceOptions, withBookingPrices, bookingPriceError } from '../_shared/booking-price-publishing.mjs';
import { bookingTechnicianViolation, memberOnsiteViolation } from '../_shared/booking-technician-eligibility.mjs';
import { businessContext, businessEnv, businessHandler } from '../_shared/business-runtime.ts';
import { hasCurrentTermsConsent } from "../_shared/membership-terms.ts";
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract } from "../_shared/auth-contract.ts";
import { resolveUserTestIdentity, TestModeAuthError } from "../_shared/test-mode-auth.ts";
import { createClient } from '../_shared/business-runtime.ts';
import { workWindow, slotFitsClosingTime, clockTime, occupiedRange, localRange, slotHasPassed, timeOnBusinessDate, currentBusinessDate, overlapsWithBookingBuffer, occupiedDatePaddingDays } from "../_shared/booking-hours.ts";

type Json = Record<string, any>;
const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";
const SLOT_INTERVAL = 30;
const MAX_REQUEST_BYTES = 40000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;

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

const env = (name: string) => (businessEnv(name) || "").trim();
const asText = (value: unknown, max = 1000) => String(value ?? "").trim().slice(0, max);
const allowedOrigins = () => new Set([(env("ALLOWED_ORIGINS") || "https://yongshengchen0615.github.io"), "https://develop--memberwebsocket-dev-netlify.netlify.app"].join(",").split(",").map((value) => value.trim()).filter(Boolean));
const cors = (origin: string | null): HeadersInit => ({
  "Access-Control-Allow-Origin": origin && allowedOrigins().has(origin) ? origin : "",
  "Access-Control-Allow-Headers": "content-type, apikey",
  "Access-Control-Allow-Methods": "POST,OPTIONS",
  "Cache-Control": "no-store",
  "Vary": "Origin",
});
const reply = (origin: string | null, payload: unknown, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { ...cors(origin), "Content-Type": "application/json; charset=utf-8" },
});
const fail = (origin: string | null, error: unknown) => {
  const e = error instanceof ApiError ? error : new ApiError(500, "INTERNAL_ERROR", "目前無法取得多人預約時段。");
  return reply(origin, { ok: false, error: { code: e.code, message: e.message, details: e.details } }, e.status);
};
const uuid = (value: unknown, label: string) => {
  const text = asText(value, 60);
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(text)) throw new ApiError(400, "INVALID_INPUT", `${label}格式不正確。`);
  return text;
};
const optionalUuid = (value: unknown, label: string) => {
  const text = asText(value, 60);
  return text ? uuid(text, label) : "";
};
const dateValue = (value: unknown) => {
  const text = asText(value, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new ApiError(400, "INVALID_DATE", "日期格式不正確。");
  return text;
};
const toMinutes = (value: string) => {
  const [hour, minute] = String(value || "").slice(0, 5).split(":").map(Number);
  return hour * 60 + minute;
};
const toTime = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
const addDays = (date: string, days: number) => {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
};
const taipeiDate = () => {
  const values: Record<string, string> = {};
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date()).forEach((part) => { if (part.type !== "literal") values[part.type] = part.value; });
  return `${values.year}-${values.month}-${values.day}`;
};
const taipeiMinutes = () => {
  const values: Record<string, string> = {};
  new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).forEach((part) => { if (part.type !== "literal") values[part.type] = part.value; });
  return Number(values.hour || 0) * 60 + Number(values.minute || 0);
};

function db(body: Record<string, any> = {}) {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "預約服務設定尚未完成。");
  return withBookingPrices(createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, ...bookingPriceOptions(body) }), body);
}

async function verifyMember(idToken: string) {
  const identity = await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: env("LINE_MEMBER_CHANNEL_ID") || "2010787602",
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  });
  return identity.lineUserId;
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function consumeRateLimit(supabase: ReturnType<typeof db>, lineUserId: string): Promise<void> {
  const { data, error } = await supabase.rpc("consume_api_rate_limit", {
    p_principal_hash: await sha256(lineUserId),
    p_is_write: false,
    p_cost: 1,
    p_read_limit: READ_LIMIT,
    p_write_limit: WRITE_LIMIT,
  });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。");
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。");
}

async function activeMember(supabase: ReturnType<typeof db>, lineUserId: string) {
  const result = await supabase.from("members").select("id,membership_status,status,salutation,booking_allowed_technician_ids,booking_require_primary_technician").eq("line_user_id", lineUserId).maybeSingle();
  if (result.error) throw new ApiError(500, "DATABASE_ERROR", "無法確認會員資料。");
  if (!result.data || result.data.membership_status !== "active") throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先加入會員。");
  if (result.data.status !== "active") throw new ApiError(403, "MEMBER_DISABLED", "會員目前已停用。");
  if (!(await hasCurrentTermsConsent(supabase, result.data.id))) throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先至會員卡同意新版條款。");
  return result.data;
}

async function isActiveBookingHoliday(supabase: ReturnType<typeof db>, date: string): Promise<boolean> {
  const result = await readActiveBookingHoliday(supabase, date);
  if (result.error) throw new ApiError(500, "DATABASE_ERROR", "無法確認公休日。");
  return Boolean(result.data?.length);
}

async function normalizeGroup(supabase: ReturnType<typeof db>, body: Json, salutation = "", useMemberRoster = false, allowed: Set<string> | null = null, verifiedMember: any = null) {
  const settingsFields = "max_party_size,primary_technician_id,primary_technician_ids,require_primary_technician,min_advance_days,max_advance_days,max_advance_months,work_start_time,work_end_time,slot_interval_minutes,slot_buffer_minutes,max_end_overrun_minutes,technician_hours_enabled";
  // Keep both projections literal so PostgREST infers the selected columns.
  const settingsQuery = supabase.from("booking_settings");
  const settingsRead = (supabase as any).businessFeatures
    ? settingsQuery.select(`${settingsFields},allow_member_onsite_female,allow_member_onsite_general` as const).eq("id", 1).single()
    : settingsQuery.select(settingsFields).eq("id", 1).single();
  const [settingsResult, techResult] = await Promise.all([
    settingsRead,
    useMemberRoster ? supabase.rpc("platform_member_booking_active_technicians")
      : supabase.from("booking_technicians").select("id,is_active,gender,allowed_service_ids").eq("is_active", true),
  ]);
  if (settingsResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法讀取預約設定。");
  const settings = hasActivityExclusiveTechnicianList(settingsResult.data)||typeof verifiedMember?.booking_require_primary_technician==='boolean'?memberBookingPrimarySettings(settingsResult.data,verifiedMember):settingsResult.data;
  const allowMemberOnsiteFemale = "allow_member_onsite_female" in settings
    ? settings.allow_member_onsite_female === true : undefined;
  const allowMemberOnsiteGeneral = "allow_member_onsite_general" in settings
    ? settings.allow_member_onsite_general === true : undefined;
  const rawParticipants = Array.isArray(body.participants) ? body.participants : [];
  if (rawParticipants.length < 1 || rawParticipants.length > Number(settings.max_party_size || 1)) {
    throw new ApiError(400, "INVALID_PARTY_SIZE", "預約人數超出目前允許範圍。");
  }
  const modernDesignation=settings.primary_technician_ids!=null;
  let primaryId = modernDesignation?(activityExclusiveTechnicianIds(settings)[0]||""):optionalUuid(settings.primary_technician_id, "活動專屬技師");
  const primaryIds=modernDesignation?activityExclusiveTechnicianIds(settings):(primaryId?[primaryId]:[]);
  if (settings.require_primary_technician !== false && !primaryIds.length) throw new ApiError(409, "BOOKING_PRIMARY_TECHNICIAN_MISSING", "管理端尚未設定活動專屬技師。");

  if (techResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法讀取技師設定。");
  const permitted = allowed === null ? techResult.data || [] : filterMemberTechnicians(techResult.data || [], allowed);
  const activeTechnicians = new Set(permitted.map((row: any) => String(row.id)));
  const technicianMap = new Map(permitted.map((row: any) => [String(row.id), row]));
  if (settings.require_primary_technician !== false && !primaryIds.some(id=>activeTechnicians.has(id))) throw new ApiError(409, "BOOKING_PRIMARY_TECHNICIAN_DISABLED", "活動專屬技師目前未開放預約。");

  const serviceIds = new Set<string>();
  const selectedTechnicians = new Set<string>();
  const normalized: Json[] = [];
  for (const participant of rawParticipants) {
    if (!participant || !Array.isArray(participant.items) || participant.items.length < 1 || participant.items.length > 20) {
      throw new ApiError(400, "INVALID_BOOKING_ITEMS", "每一位預約人都至少要選擇一個項目。");
    }
    const technicianId = optionalUuid(participant.technicianId, "技師");
    if (!memberGroupTechnicianAllowed(allowed,technicianId,settings,rawParticipants,normalized.length)) throw new ApiError(409,"MEMBER_TECHNICIAN_RESTRICTED","請選擇商家為你開放的技師。");
    if (technicianId) {
      if (!activeTechnicians.has(technicianId)) throw new ApiError(409, "BOOKING_TECHNICIAN_DISABLED", "選擇的技師目前未開放預約。");
      if (selectedTechnicians.has(technicianId)) throw new ApiError(400, "DUPLICATE_PARTICIPANT_TECHNICIAN", "同一位技師不能同時安排給兩位預約人。");
      selectedTechnicians.add(technicianId);
    }
    const seen = new Set<string>();
    const items: Json[] = [];
    for (const rawItem of participant.items) {
      const serviceId = uuid(rawItem.serviceId, "預約項目");
      const quantity = Number(rawItem.quantity ?? 1);
      if (serviceId === STORE_SERVICE_ID) throw new ApiError(400, "INVALID_BOOKING_ITEMS", "店內服務由系統自動加入。");
      if (!Number.isInteger(quantity) || quantity < 1 || quantity > 2) throw new ApiError(400, "INVALID_BOOKING_QUANTITY", "項目數量不正確。");
      if (seen.has(serviceId)) throw new ApiError(400, "DUPLICATE_BOOKING_SERVICE", "同一位預約人的相同項目不可重複列出。");
      seen.add(serviceId);
      serviceIds.add(serviceId);
      items.push({ serviceId, quantity });
    }
    const requestedGender = participant.gender ?? "";
    const persistedSalutation = String(salutation || "").toLowerCase();
    const persistedGender = normalized.length === 0 ? (persistedSalutation === "mr" ? "male" : persistedSalutation === "ms" ? "female" : "") : "";
    if (requestedGender !== "" && requestedGender !== "male" && requestedGender !== "female") {
      throw new ApiError(400,"INVALID_PARTICIPANT_GENDER",`第 ${normalized.length + 1} 位預約人的性別不正確。`);
    }
    if (!persistedGender && !requestedGender) {
      throw new ApiError(400,"BOOKING_PARTICIPANT_GENDER_REQUIRED",`請選擇第 ${normalized.length + 1} 位預約人的性別。`);
    }
    if (persistedGender && requestedGender && requestedGender !== persistedGender) throw new ApiError(409, "BOOKING_PROFILE_GENDER_MISMATCH", "預約人性別與會員稱謂不一致，請重新整理或更新會員資料。");
    normalized.push({ technicianId: technicianId || null, gender: persistedGender || requestedGender, items });
  }
  if (settings.require_primary_technician !== false && !primaryIds.includes(normalized[0]?.technicianId)) throw new ApiError(400, "BOOKING_PRIMARY_TECHNICIAN_REQUIRED", "第一位本人必須預約活動專屬技師。");
  if(settings.require_primary_technician!==false && modernDesignation && primaryIds.length>1)primaryId=normalized[0].technicianId;

  const servicesResult = await supabase.from("booking_services").select("id,is_active,duration_minutes,price_amount,requires_companion_service,title,service_type,description,female_requires_female_technician,counts_toward_membership").in("id", [...serviceIds, STORE_SERVICE_ID]);
  if (servicesResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法讀取預約項目規則。");
  const serviceMap = new Map((servicesResult.data || []).map((row: any) => [String(row.id), row]));
  const storeService = serviceMap.get(STORE_SERVICE_ID);
  if (!storeService || !storeService.is_active) throw new ApiError(409, "BOOKING_SERVICE_DISABLED", "店內服務目前未開放。");

  let maxParticipantServiceMinutes = 0;
  let totalAmount = Number(storeService.price_amount || 0);
  const assignments: Json[] = [], staffParticipants: Json[] = [];
  for (const participant of normalized) {
    const services=participant.items.map((item:any)=>serviceMap.get(item.serviceId)).filter(Boolean);
    const violation=bookingTechnicianViolation(participant,participant.technicianId?technicianMap.get(participant.technicianId):null,services)
      || memberOnsiteViolation(participant,services,allowMemberOnsiteFemale,allowMemberOnsiteGeneral);
    if (violation) throw new ApiError(409,violation.code,violation.message);
    let participantServiceMinutes = 0;
    let hasAddOn = false;
    let hasRegular = false;
    for (const item of participant.items) {
      const service = serviceMap.get(item.serviceId);
      if (!service) throw new ApiError(404, "BOOKING_SERVICE_NOT_FOUND", "找不到其中一個預約項目。");
      if (!service.is_active) throw new ApiError(409, "BOOKING_SERVICE_DISABLED", "其中一個預約項目目前未開放。");
      if (Boolean(service.requires_companion_service)) hasAddOn = true; else hasRegular = true;
      participantServiceMinutes += Number(service.duration_minutes || 0) * Number(item.quantity || 1);
      totalAmount += Number(service.price_amount || 0) * Number(item.quantity || 1);
    }
    if (hasAddOn && !hasRegular) throw new ApiError(400, "BOOKING_ADD_ON_REQUIRES_COMPANION", "加購項目不能單獨預約，請至少再選擇一個一般項目。");
    maxParticipantServiceMinutes = Math.max(maxParticipantServiceMinutes, participantServiceMinutes);
    staffParticipants.push({...participant,durationMinutes:participantServiceMinutes,
      services:participant.items.map((item:any)=>serviceMap.get(item.serviceId)).filter(Boolean)});
    if (participant.technicianId) assignments.push({ technicianId: participant.technicianId, durationMinutes: participantServiceMinutes });
  }

  const storeServiceMinutes = Number(storeService.duration_minutes || 0);
  const totalDurationMinutes = maxParticipantServiceMinutes + storeServiceMinutes;
  if (totalDurationMinutes < 1 || totalDurationMinutes > 1440) throw new ApiError(400, "INVALID_BOOKING_DURATION", "預約總時間不正確。");
  return { settings, primaryId, participants: normalized, assignments, totalDurationMinutes, totalAmount, storeServiceMinutes, staffParticipants, activeTechnicians:permitted };
}

async function slots(supabase: ReturnType<typeof db>, member: any, body: Json, origin?: string | null, useMemberRoster = false, adminQuote = false) {
  if (String(body.serviceRecipientMemberCode ?? "").trim()) {
    throw new ApiError(400,"BOOKING_DELEGATION_DISABLED","已停止受理代約，請由受服務人本人預約。");
  }
  const [group, tierResult] = await Promise.all([
    normalizeGroup(supabase, body, member.salutation || "", useMemberRoster, member?.booking_allowed_technician_ids == null ? null : memberTechnicianIds(member),member),
    supabase.rpc("member_booking_tier_privileges", {p_member_id:member.id}),
  ]);
  if (tierResult.error) throw new ApiError(503, "TIER_PRIVILEGES_UNAVAILABLE", "會員階級預約限制暫時無法載入。");
  const tier = tierResult.data || {};
  const bookingDate = dateValue(body.bookingDate);
  const rosterHours = group.settings.technician_hours_enabled === true;
  const today = rosterHours ? taipeiDate() : currentBusinessDate(taipeiDate(), taipeiMinutes(), group.settings.work_start_time, group.settings.work_end_time);
  const minAdvanceDays = tier.minOnlineBookingDays == null ? Number(group.settings.min_advance_days || 0) : Number(tier.minOnlineBookingDays);
  const earliestDate = addDays(today, minAdvanceDays);
  const tierMax = Number(tier.maxOnlineBookingDays || 0);
  const maxAdvanceDays = tierMax > 0 ? tierMax : Number(group.settings.max_advance_days || 0);
  const latestDate = bookingHorizonEnd(today, maxAdvanceDays, group.settings.max_advance_months);
  const dateWindow = { earliestBookingDate: earliestDate, latestBookingDate: latestDate || null };
  if (bookingDate < earliestDate || (latestDate && bookingDate > latestDate)) {
    return {
      settings: { maxPartySize: Number(group.settings.max_party_size || 1), requirePrimaryTechnician: group.settings.require_primary_technician !== false, primaryTechnicianId: group.primaryId, maxAdvanceDays },
      ...(adminQuote?{storeServiceMinutes:group.storeServiceMinutes}:{}),
      totalDurationMinutes: group.totalDurationMinutes,
      totalAmount: group.totalAmount,
      ...dateWindow,
      slots: [],
    };
  }
  if (await isActiveBookingHoliday(supabase, bookingDate)) {
    return {
      settings: { maxPartySize: Number(group.settings.max_party_size || 1), requirePrimaryTechnician: group.settings.require_primary_technician !== false, primaryTechnicianId: group.primaryId, maxAdvanceDays },
      ...(adminQuote?{storeServiceMinutes:group.storeServiceMinutes}:{}),
      totalDurationMinutes: group.totalDurationMinutes,
      totalAmount: group.totalAmount,
      ...dateWindow,
      holidayBlocked: true,
      slots: [],
    };
  }

  let excludedBookingId = "";
  if (body.bookingId) {
    excludedBookingId = uuid(body.bookingId, "預約");
    const bookingResult = await supabase.from("bookings").select("id,status,service_recipient_member_id").eq("id", excludedBookingId).eq("member_id", member.id).maybeSingle();
    if (bookingResult.data?.service_recipient_member_id) throw new ApiError(409,"BOOKING_NOT_EDITABLE","舊有代約只能查閱或取消；如需修改請聯絡店家。");
    if (bookingResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法確認修改中的預約。");
    if (!bookingResult.data || !["pending", "confirmed"].includes(bookingResult.data.status)) throw new ApiError(409, "BOOKING_NOT_EDITABLE", "找不到可修改的預約。");
  }

  const ownerRewardPreview=adminQuote?Promise.resolve(undefined):readOwnerRewardPreview(supabase,member,group,bookingDate,excludedBookingId,useMemberRoster);
  const slotBufferMinutes = Number(group.settings.slot_buffer_minutes ?? 0);
  const summary = {
    ...(adminQuote?{storeServiceMinutes:group.storeServiceMinutes}:{}),
    settings: { maxPartySize: Number(group.settings.max_party_size || 1), requirePrimaryTechnician: group.settings.require_primary_technician !== false, primaryTechnicianId: group.primaryId, maxAdvanceDays, slotBufferMinutes },
    totalDurationMinutes: group.totalDurationMinutes,
    totalAmount: group.totalAmount,
    ...dateWindow,
  };
  if (rosterHours) {
    const slots = await readBookingRosterSlots(supabase,{...group,cfg:group.settings,duration:group.totalDurationMinutes},
      bookingDate,excludedBookingId,slotBufferMinutes,SLOT_INTERVAL,ApiError,
      ()=>new ApiError(500,"DATABASE_ERROR","無法確認技師預約時段。"));
    return bookingSlotWithOwnerPreview(body,origin,summary,slots.values(),ownerRewardPreview);
  }

  const technicianIds = [...new Set(group.assignments.map((assignment: any) => String(assignment.technicianId)))];
  const legacyTechnicianIds = group.settings.require_primary_technician !== false && group.primaryId
    ? [...new Set([...technicianIds, group.primaryId])]
    : technicianIds;
  const occupiedPaddingDays = occupiedDatePaddingDays(slotBufferMinutes);
  const firstDate = addDays(bookingDate, -occupiedPaddingDays);
  const lastDate = addDays(bookingDate, occupiedPaddingDays);

  const primaryQuery = legacyTechnicianIds.length ? supabase.from("bookings")
    .select("id,start_at,end_at")
    .gte("booking_date", firstDate).lte("booking_date", lastDate)
    .in("technician_id", legacyTechnicianIds)
    .eq("party_size", 1)
    .in("status", ["pending", "confirmed"]) : { data: [], error: null };

  // Telephone bookings have no technician assignment. A separate occupied-range
  // check is required for group bookings (even when no technician is selected).
  // This also mirrors the PostgreSQL phone reservation conflict trigger.
  const phoneQuery = supabase.from("bookings")
    .select("id,start_at,end_at")
    .gte("booking_date", firstDate).lte("booking_date", lastDate)
    .like("request_id", "PHONE-%")
    .in("status", ["pending", "confirmed"]);
  const reservationQuery = technicianIds.length ? supabase.from("booking_participant_reservations")
    .select("booking_id,technician_id,start_at,end_at")
    .gte("booking_date", firstDate).lte("booking_date", lastDate)
    .eq("is_active", true)
    .in("technician_id", technicianIds) : { data: [], error: null };

  const availabilityQuery = technicianIds.length
    ? supabase.rpc("platform_technician_booking_availability",{p_technician_ids:technicianIds,p_date:bookingDate})
    : {data:null,error:null};
  const [primaryRows, phoneResult, reservationResult, availabilityResult] =
    await Promise.all([primaryQuery, phoneQuery, reservationQuery, availabilityQuery]);
  if (availabilityResult.error)
    throw new ApiError(503,"TECHNICIAN_AVAILABILITY_UNAVAILABLE","暫時無法確認技師上班及休假時間，請稍後重試。");
  const technicianAvailable = buildTechnicianAvailability(availabilityResult.data);
  if (primaryRows.error) throw new ApiError(500, "DATABASE_ERROR", "無法讀取活動專屬技師時段。");
  if (phoneResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法確認電話預約佔用時段。");
  if (reservationResult.error) throw new ApiError(500, "DATABASE_ERROR", "無法讀取技師預約時段。");

  const primaryOccupied = (primaryRows.data || [])
    .filter((row: any) => String(row.id) !== excludedBookingId)
    .map(occupiedRange);
  const phoneOccupied = (phoneResult.data || []).map(occupiedRange);
  const occupiedByTechnician = new Map<string, any[]>();
  for (const row of reservationResult.data || []) {
    if (String(row.booking_id) === excludedBookingId) continue;
    const key = String(row.technician_id || "");
    const list = occupiedByTechnician.get(key) || [];
    list.push(occupiedRange(row));
    occupiedByTechnician.set(key, list);
  }

  const workStart = toMinutes(group.settings.work_start_time);
  const workEnd = workWindow(group.settings.work_start_time, group.settings.work_end_time).end;
  const interval = Number(group.settings.slot_interval_minutes || SLOT_INTERVAL);
  const generatedAt = Date.now();
  function* candidates(): Generator<Json> {
    for (let start = workStart; slotFitsClosingTime(start, group.totalDurationMinutes, workEnd, Number(group.settings.max_end_overrun_minutes ?? 0)); start += interval) {
      const groupEnd = start + group.totalDurationMinutes;
      const candidate = localRange(bookingDate, start, group.totalDurationMinutes);
      const primaryOverlap = primaryOccupied.some((occupied: any) => overlapsWithBookingBuffer(candidate, occupied, slotBufferMinutes));
      const assignmentOverlap = group.assignments.some((assignment: any) => {
        const participantEnd = localRange(bookingDate, start, Number(assignment.durationMinutes || 0)).end;
        return (occupiedByTechnician.get(String(assignment.technicianId)) || [])
          .some((occupied: any) => overlapsWithBookingBuffer({ start: candidate.start, end: participantEnd }, occupied, slotBufferMinutes));
      });
      const technicianAway = group.assignments.some((assignment:any)=>!
        technicianAvailable(String(assignment.technicianId),localRange(bookingDate,start,Number(assignment.durationMinutes||0))));
      const phoneOverlap = phoneOccupied.some((occupied: any) => overlapsWithBookingBuffer(candidate, occupied, slotBufferMinutes));
      const passed = slotHasPassed(bookingDate, start, generatedAt);
      yield {
        startTime: clockTime(start), endTime: clockTime(groupEnd),
        startAt: timeOnBusinessDate(bookingDate, start), endAt: timeOnBusinessDate(bookingDate, groupEnd),
        available: !primaryOverlap && !assignmentOverlap && !phoneOverlap && !technicianAway && !passed,
        unavailableReason: technicianAway ? "technician_unavailable" : (phoneOverlap || primaryOverlap || assignmentOverlap) ? "occupied" : passed ? "past" : null,
      };
    }
  }
  return bookingSlotWithOwnerPreview(body,origin,summary,candidates(),ownerRewardPreview);
}

// A best-effort read attached to the existing verified owner's quote.
// It never carries another participant identity and never authorizes awards.
async function readOwnerRewardPreview(supabase:ReturnType<typeof db>,member:any,group:any,bookingDate:string,editingBookingId:string,useMemberRoster:boolean):Promise<Json|undefined> {
  let timer:Parameters<typeof clearTimeout>[0];
  try{
    if(!useMemberRoster || !member?.id || businessContext()?.features?.membership!==true || businessContext()?.features?.booking!==true ||
       businessContext()?.entitlements?.membershipTierEnabled===false) return undefined;
    const self=group.staffParticipants?.[0],technicianId=String(self?.technicianId||"");
    if(!technicianId || !activityExclusiveTechnicianIds(group.settings).includes(technicianId))return undefined;
    if(!Array.isArray(self.items)||!Array.isArray(self.services)||!Array.isArray(group.participants))return undefined;
    const services=new Map(self.services.map((service:any)=>[String(service.id),service]));
    const draftItems=[];
    let minutes=0;
    for(const item of self.items){
      const service:any=services.get(String(item.serviceId));
      const quantity=Number(item.quantity),price=Number(service?.price_amount),duration=Number(service?.duration_minutes);
      if(service?.is_active!==true||typeof service.counts_toward_membership!=="boolean"||
         typeof service.service_type!=="string"||service.price_amount==null||service.duration_minutes==null||
         !Number.isSafeInteger(quantity)||quantity<1||quantity>2||!Number.isSafeInteger(price)||price<0||
         !Number.isSafeInteger(duration)||duration<1)return undefined;
      draftItems.push({service_id:String(service.id),quantity,unit_price:price,duration_minutes:duration,
        service_type:service.service_type,counts_toward_membership:service.counts_toward_membership});
      if(service.counts_toward_membership)minutes+=duration*quantity;
    }
    if(!draftItems.length||!Number.isSafeInteger(minutes)||minutes<0||minutes>1440)return undefined;
    // Start with the existing slot reads; a slow optional preview is omitted.
    // It must not extend the first-batch path or block normal booking.
    const controller=new AbortController();
    const result=await Promise.race([
      supabase.rpc("booking_owner_rewards_preview",{p_owner:member.id,p_technician:technicianId,p_date:bookingDate,
        p_party:group.participants.length,p_items:draftItems,p_service_minutes:minutes,p_booking:editingBookingId||null})
        .abortSignal(controller.signal),
      new Promise<null>(resolve=>{
        // timer-policy: deadline; reason=bound optional reward preview without delaying early slot batches; cleanup=abort RPC on deadline and clear in finally; test=tests/booking-owner-friend-preview.test.js
        timer=setTimeout(()=>{resolve(null);controller.abort();},700);
      }),
    ]);
    if(!result || result.error || !result.data || typeof result.data!=="object")return undefined;
    const preview:Json={};
    const friendRewards=(Array.isArray(result.data.friendRewards)?result.data.friendRewards:[]).filter((row:any)=>Number.isSafeInteger(row?.minutes)&&row.minutes>0&&
      Array.isArray(row.names)&&row.names.length&&row.names.every((name:any)=>typeof name==="string"&&name.trim()!==""))
      .map((row:any)=>({minutes:row.minutes,names:row.names}));
    if(friendRewards.length)preview.friendRewards=friendRewards;
    if(Number.isSafeInteger(result.data.activityMinutes)&&result.data.activityMinutes>0)preview.activityMinutes=result.data.activityMinutes;
    const activityPoints=(Array.isArray(result.data.activityPoints)?result.data.activityPoints:[]).filter((row:any)=>
      Number.isSafeInteger(row?.points)&&row.points>0&&typeof row.pointCardTitle==="string"&&row.pointCardTitle.trim()!=="")
      .map((row:any)=>({pointCardTitle:row.pointCardTitle,points:row.points}));
    if(activityPoints.length)preview.activityPoints=activityPoints;
    if(Number.isSafeInteger(result.data.companionRate)&&result.data.companionRate>0&&result.data.companionRate<=100&&group.staffParticipants.length===group.participants.length){
      const companionMinutesByPosition=group.staffParticipants.slice(1).map((participant:any)=>{
        if(!Array.isArray(participant.items)||!Array.isArray(participant.services))return null;
        const known=new Map(participant.services.map((service:any)=>[String(service.id),service]));
        let qualified=0;
        for(const item of participant.items){
          const service:any=known.get(String(item.serviceId)),quantity=Number(item.quantity),duration=Number(service?.duration_minutes);
          if(service?.is_active!==true||typeof service.counts_toward_membership!=="boolean"||
             !Number.isSafeInteger(quantity)||quantity<1||quantity>2||!Number.isSafeInteger(duration)||duration<1)return null;
          if(service.counts_toward_membership)qualified+=duration*quantity;
        }
        return Number.isSafeInteger(qualified)&&qualified>=0&&qualified<=1440?qualified:null;
      });
      if(companionMinutesByPosition.length){
        preview.companionRate=result.data.companionRate;
        preview.companionMinutesByPosition=companionMinutesByPosition;
      }
    }
    return Object.keys(preview).length?preview:undefined;
  }catch(_){return undefined;}finally{if(timer!==undefined)clearTimeout(timer);}
}

async function bookingSlotWithOwnerPreview(body:Json,origin:string|null|undefined,summary:Json,iterator:Iterator<Json>,preview:Promise<Json|undefined>){
  if(body.slotStream===1&&origin!==undefined)return slotResponse(body,origin,summary,iterator,preview);
  const result=await preview.catch(()=>undefined);
  return slotResponse(body,origin,result?{...summary,ownerRewardPreview:result}:summary,iterator);
}

function slotResponse(body:Json,origin:string|null|undefined,summary:Json,iterator:Iterator<Json>,preview?:Promise<Json|undefined>) {
  // The same authorized snapshot and candidate iterator serve both clients.
  if (body.slotStream === 1 && origin !== undefined) {
    const encoder = new TextEncoder();
    const batchSize = 8;
    let cancelled=false;
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const batch: Json[] = [];
        while (batch.length < batchSize) {
          const next = iterator.next();
          if (next.done) {
            if (batch.length) controller.enqueue(encoder.encode(JSON.stringify({ type: "batch", slots: batch }) + "\n"));
            // The final metadata alone can wait on the bounded optional read.
            const result=preview?await preview.catch(()=>undefined):undefined;
            const data=result?{...summary,ownerRewardPreview:result}:summary;
            if(cancelled)return;
            controller.enqueue(encoder.encode(JSON.stringify({ type: "done", data }) + "\n"));
            controller.close();
            return;
          }
          batch.push(next.value);
        }
        controller.enqueue(encoder.encode(JSON.stringify({ type: "batch", slots: batch }) + "\n"));
      },
      cancel() { cancelled=true; iterator.return?.(undefined); },
    });
    return new Response(stream, { headers: { ...cors(origin), "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform" } });
  }
  return { ...summary, slots: Array.from({[Symbol.iterator]:()=>iterator}) };
}

// Like booking-api this entry is also imported by the root workbench.
// Importing it must not start a second listener.
async function handleRequest(request: Request) {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (request.method !== "POST") return reply(origin, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只支援 POST。" } }, 405);
  if (origin && !allowedOrigins().has(origin)) return reply(origin, { ok: false, error: { code: "ORIGIN_DENIED", message: "不允許的來源。" } }, 403);
  try {
    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);
    if (asText(body.action, 100) !== "user.booking.group.slots" || asText(body.clientType, 20) !== "member") {
      throw new ApiError(403, "CLIENT_ACTION_MISMATCH", "操作端與功能不相符。");
    }
    const supabase = db(body);
    let lineUserId: string;
    try {
      const testIdentity = await resolveUserTestIdentity(supabase, asText(body.testSessionToken, 200));
      lineUserId = testIdentity ? testIdentity.lineUserId : await verifyMember(asText(body.idToken, 5000));
    } catch (error) {
      if (error instanceof TestModeAuthError) throw new ApiError(error.status, error.code, error.message);
      throw error;
    }
    await consumeRateLimit(supabase, lineUserId);
    const member = await activeMember(supabase, lineUserId);
    const result = await slots(supabase, member, body, origin, Boolean(businessContext()));
    return result instanceof Response ? result : reply(origin, { ok: true, data: result });
  } catch (error) {
    return fail(origin, error);
  }
}

async function readAdminMemberSlots(supabase: ReturnType<typeof db>, member: Json, input: Json): Promise<Json> {
  const result = await slots(supabase, member, input, undefined, true, true);
  if (result instanceof Response) throw new ApiError(500,"INVALID_SLOT_RESPONSE","無法取得預約時段。");
  return result;
}

export default { fetch: businessHandler('booking-group-slots-api', handleRequest), readAdminMemberSlots, ApiError };
