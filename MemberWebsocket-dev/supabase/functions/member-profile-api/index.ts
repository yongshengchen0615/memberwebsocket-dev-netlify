import { isMemberBirthdayInput, memberBirthdayValue } from '../_shared/member-birthday.ts';
import { businessEnv, businessContext, serveBusiness } from '../_shared/business-runtime.ts';
import { currentTaipeiMonth, monthlyTierBounds, buildMonthlyTierOverview, collectAllMonthlyRows } from '../_shared/monthly-tier-benefits.mjs';
import { requireMemberOaBeforeActivation, memberOaGuidance, strictLineAccessToken } from '../_shared/member-oa-registration-gate.mjs';
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract } from "../_shared/auth-contract.ts";
import { resolveUserTestIdentity, TestModeAuthError } from "../_shared/test-mode-auth.ts";
import { createClient, SupabaseClient } from '../_shared/business-runtime.ts';

import { hashInvitationToken, invitationDatabaseError, InvitationError } from '../_shared/member-invitations.mjs';

type Json = Record<string, unknown>;
type Identity = { lineUserId: string; displayName: string; pictureUrl?: string };

const MAX_REQUEST_BYTES = 20_000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;

class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  constructor(status: number, code: string, message: string, details: unknown = null) {
    super(message); this.status = status; this.code = code; this.details = details;
  }
}

function env(name: string): string { return (businessEnv(name) || "").trim(); }
function asText(value: unknown, max = 1000): string { return String(value ?? "").trim().slice(0, max); }
const DEFAULT_ALLOWED_ORIGINS = [
  "https://yongshengchen0615.github.io",
  "https://memberwebsocket-dev-netlify.netlify.app",
  "https://develop--memberwebsocket-dev-netlify.netlify.app",
  "https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app",
];
function allowedOrigins(): Set<string> {
  return new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...env("ALLOWED_ORIGINS").split(",").map(v => v.trim()).filter(Boolean),
  ]);
}
function corsHeaders(origin: string | null): HeadersInit {
  const resolved = origin && allowedOrigins().has(origin) ? origin : "";
  return { "Access-Control-Allow-Origin": resolved, "Access-Control-Allow-Headers": "content-type, apikey", "Access-Control-Allow-Methods": "POST,OPTIONS", "Access-Control-Max-Age": "86400", "Cache-Control": "no-store", "Vary": "Origin" };
}
function response(origin: string | null, payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), { status, headers: { ...corsHeaders(origin), "Content-Type": "application/json; charset=utf-8" } });
}
function dbClient(): SupabaseClient {
  const url = env("SUPABASE_URL"); const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "服務尚未完成設定，請聯絡管理員。");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}
async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}
async function verifyLineIdToken(idToken: string): Promise<Identity> {
  return await verifyLineIdTokenContract({
    idToken,
    expectedChannelId: env("LINE_MEMBER_CHANNEL_ID") || "2010787602",
    createError: (status, code, message, details = null) => new ApiError(status, code, message, details),
  }) as Identity;
}

async function consumeRateLimit(supabase: SupabaseClient, identity: Identity, write: boolean): Promise<void> {
  const { data, error } = await supabase.rpc("consume_api_rate_limit", { p_principal_hash: await sha256(identity.lineUserId), p_is_write: write, p_cost: 1, p_read_limit: READ_LIMIT, p_write_limit: WRITE_LIMIT });
  if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認請求頻率限制。");
  if (!data) throw new ApiError(429, "RATE_LIMITED", "請求過於密集，請稍後再試。");
}
async function ensureMember(supabase: SupabaseClient, identity: Identity): Promise<any> {
  let result = await supabase.from("members").select("*").eq("line_user_id", identity.lineUserId).maybeSingle();
  if (result.error) throw new ApiError(500, "DATABASE_ERROR", "會員資料暫時無法讀取。");
  let member = result.data;
  if (!member) {
    const inserted = await supabase.from("members").insert({ line_user_id: identity.lineUserId, display_name: identity.displayName, line_picture_url: identity.pictureUrl || null, member_code: "M" + crypto.randomUUID().replaceAll("-", "").slice(0, 10).toUpperCase(), last_login_at: new Date().toISOString() }).select("*").single();
    if (inserted.error) {
      result = await supabase.from("members").select("*").eq("line_user_id", identity.lineUserId).single();
      if (result.error) throw new ApiError(500, "DATABASE_ERROR", "會員資料暫時無法建立。");
      member = result.data;
    } else member = inserted.data;
  } else {
    const patch: Json = { last_login_at: new Date().toISOString() };
    if (identity.displayName && identity.displayName !== "LINE 使用者"
      && identity.displayName !== member.display_name) patch.display_name = identity.displayName;
    if (identity.pictureUrl && identity.pictureUrl !== member.line_picture_url) patch.line_picture_url = identity.pictureUrl;
    const updated = await supabase.from("members").update(patch).eq("id", member.id).select("*").single();
    if (!updated.error) member = updated.data;
  }
  return member;
}
// Catalogue reads must never auto-register members or touch last_login_at.
async function existingMemberForCatalogue(supabase: SupabaseClient, identity: Identity): Promise<any> {
  // Only membership state and current terms-consent fields are needed here.
  const result = await supabase.from("members").select("id,status,membership_status,is_test_account,joined_at,created_at").eq("line_user_id", identity.lineUserId).maybeSingle();
  if (result.error) throw new ApiError(503, "MEMBER_READ_UNAVAILABLE", "會員資料暫時無法讀取。");
  if (!result.data) throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先完成會員申請。");
  return result.data;
}

async function tierSettings(supabase: SupabaseClient): Promise<any[]> {
  const result = await supabase.from("membership_tier_settings").select("*").order("required_service_minutes", { ascending: true });
  if (result.error) throw new ApiError(500, "DATABASE_ERROR", "會員階級資料暫時無法讀取。");
  return result.data || [];
}
async function serviceMinutesTotal(supabase: SupabaseClient, memberId: string): Promise<number> {
  const result = await supabase.rpc("member_service_minute_totals", { p_member_ids: [memberId] });
  if (result.error) throw new ApiError(500, "DATABASE_ERROR", "會員服務時間暫時無法讀取。");
  return Number(result.data?.[0]?.total_minutes || 0);
}
function tierPresentations(settings: any[], includeMonthlyThresholds = false): Json[] {
  return settings.map((row: any) => ({
    tier_key: asText(row.tier_key, 20),
    tier_label: asText(row.tier_label, 40),
    style_key: asText(row.style_key, 24),
    ...(includeMonthlyThresholds ? { required_service_minutes: Number.isSafeInteger(row.required_service_minutes)
      && row.required_service_minutes >= 0 ? row.required_service_minutes : null } : {}),
    show_monthly_privileges: row.show_monthly_privileges !== false,
    point_tickets_per_use: Number(row.point_tickets_per_use || 0),
    event_tickets_per_day: Number(row.event_tickets_per_day || 0),
    max_online_booking_days: Number(row.max_online_booking_days || 0),
    min_online_booking_days: row.min_online_booking_days == null ? null : Number(row.min_online_booking_days),
    activity_bonus_percent: Number(row.activity_bonus_percent || 0),
    friend_booking_bonus_percent: Number(row.friend_booking_bonus_percent || 0),
    companion_booking_bonus_percent: Number(row.companion_booking_bonus_percent || 0),
    activity_bonus_points: Number(row.activity_bonus_points || 0),
  }));
}
function profileLastConfirmedAt(member: any): string | null {
  return member.membership_status === "active"
    ? String(member.profile_confirmed_at || member.joined_at || member.created_at || "") || null
    : null;
}

function profileNextEditableAt(member: any): string | null {
  const timestamp = profileLastConfirmedAt(member);
  const ms = timestamp ? Date.parse(timestamp) : NaN;
  return Number.isFinite(ms) ? new Date(ms + 14 * 24 * 60 * 60 * 1000).toISOString() : null;
}

function ensureProfileEditable(member: any): void {
  const nextEditableAt = profileNextEditableAt(member);
  if (member.membership_status === "active" && nextEditableAt && Date.now() < Date.parse(nextEditableAt)) {
    throw new ApiError(409, "MEMBER_PROFILE_COOLDOWN",
      "會員資料確認後 14 天內不可再次修改，請在期限結束後一次修改需要更新的資料。",
      { nextEditableAt });
  }
}

function memberProfileComplete(member: any): boolean {
  return member.membership_status === "active" && Boolean(
    isValidPhone(normalizePhone(member.phone)) && asText(member.surname,40)
    && ["mr","ms"].includes(asText(member.salutation,10).toLowerCase()));
}
async function profileFor(supabase: SupabaseClient, member: any, includeTierPresentations = false): Promise<Json> {
  const [settings, total] = await Promise.all([tierSettings(supabase), serviceMinutesTotal(supabase, member.id)]);
  let current = settings[0] || { tier_key: "general", tier_label: "銅級會員", required_service_minutes: 0, style_key: "forest" };
  for (const row of settings) if (Number(row.required_service_minutes || 0) <= total) current = row;
  const index = Math.max(0, settings.findIndex(row => row.tier_key === current.tier_key));
  const next = settings[index + 1] || null;
  const surname = asText(member.surname, 40);
  const salutation = asText(member.salutation, 10).toLowerCase();
  return {
    lineUserId: member.line_user_id,
    displayName: member.display_name || "LINE 使用者",
    memberCode: member.member_code,
    inviteCode: member.invite_code || "",
    referralRewardsEnabled: typeof businessContext !== "function" || !businessContext()?.entitlements?.disabledEventTicketTypes?.includes("referral"),
    status: member.status,
    joinedAt: member.joined_at || member.created_at,
    birthday: memberBirthdayValue(member.birthday),
    phone: normalizePhone(member.phone) || member.phone || "",
    phoneVerified: Boolean(member.phone_verified_at && member.phone_verified_e164 === normalizePhone(member.phone)),
    phoneVerificationRequired: requirePhoneOtp(),
    phoneVerificationCountryCodes: phoneVerificationCountryCodes(),
    profileLastConfirmedAt: profileLastConfirmedAt(member),
    profileNextEditableAt: profileNextEditableAt(member),
    surname,
    salutation,
    salutationLabel: salutation === "mr" ? "先生" : salutation === "ms" ? "小姐" : "",
    profileComplete: memberProfileComplete(member),
    membershipRequired: member.membership_status !== "active",
    serviceMinutesTotal: total,
    tierKey: current.tier_key,
    tier: current.tier_label,
    membershipTierEnabled: (typeof businessContext !== 'function' || businessContext()?.entitlements?.membershipTierEnabled !== false),
    tierStyleKey: (typeof businessContext === 'function' && businessContext()?.entitlements?.membershipTierEnabled === false) ? "platinum" : (current.style_key || "forest"),
    ...(includeTierPresentations ? { tierPresentations: tierPresentations(settings) } : {}),
    tierProgress: {
      serviceMinutesTotal: total,
      currentRequiredServiceMinutes: Number(current.required_service_minutes || 0),
      nextTierKey: next?.tier_key || "",
      nextTierLabel: next?.tier_label || "",
      nextRequiredServiceMinutes: next ? Number(next.required_service_minutes || 0) : null,
      remainingServiceMinutes: next ? Math.max(0, Number(next.required_service_minutes || 0) - total) : 0,
      isHighestTier: !next,
    },
  };
}
function preferencesAvailable(): boolean {
  const tenant = businessContext();
  return !tenant || (tenant.features?.booking === true && tenant.features?.membership === true);
}

// Only setup and the existing profile editor need names. Missing roster
// support during a staged release must not block consent or erase a draft.
async function preferenceChoices(s: SupabaseClient, member: any, view: unknown) {
  if (member.status !== "active" ||
      !(view === "first-screen" && !memberProfileComplete(member) ||
        view === "profile-edit" && member.membership_status === "active")) return undefined;
  if (!preferencesAvailable()) return undefined;
  try {
    const { data, error } = await s.rpc("member_technician_choices", { p_actor: member.line_user_id, p_joining: view === "first-screen" });
    return !error && Array.isArray(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

// Return a notice only. A hidden, inactive or foreign ID never leaves the
// service, and a stale selection cannot require resubmitting enrollment.
async function joinedProfile(s: SupabaseClient, member: any, requested: unknown) {
  const saved = new Set(member.preferred_technician_ids || []);
  const adjusted = Array.isArray(requested) && requested.some(id => !saved.has(String(id).toLowerCase()));
  return { profile: await profileFor(s, member), ...(adjusted ? { joinTechniciansAdjusted: true } : {}) };
}

function preferenceInput(body: Json, joining: boolean): string[] | undefined {
  if (!Object.hasOwn(body, "preferredTechnicianIds")) return undefined;
  if (!preferencesAvailable()) {
    if (joining) return undefined;
    throw new ApiError(403, "BOOKING_DISABLED", "目前無法修改常預約技師。");
  }
  const ids = body.preferredTechnicianIds;
  if (!Array.isArray(ids) || ids.length > 500 || ids.some(id =>
      typeof id !== "string" || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))) {
    throw new ApiError(400, "INVALID_PROFILE_FIELDS", "請重新選擇常預約技師。");
  }
  const normalized = ids.map(id => id.toLowerCase()).sort();
  if (new Set(normalized).size !== ids.length) {
    throw new ApiError(400, "INVALID_PROFILE_FIELDS", "請勿重複選擇同一位技師。");
  }
  return normalized;
}

async function termsForMember(supabase: SupabaseClient, member: any, includeContent = true): Promise<{ terms: any; consentRequired: boolean }> {
  const scopes = member?.is_test_account === true ? ["e2e", "production"] : ["production"];
  let terms: any = null;
  for (const scope of scopes) {
    // Preserve literal projections for the PostgREST type-level parser.
    // A union inside select() parses shared prefixes instead of complete lists.
    const table = supabase.from("membership_terms");
    const projected = includeContent
      ? table.select("id,scope,e2e_member_id,version,title,summary,body,required,effective_at,reconsent_existing,activated_at")
      : table.select("id,scope,e2e_member_id,version,required,effective_at,reconsent_existing,activated_at");
    let query = projected.eq("scope", scope).eq("status", "active");
    if (scope === "e2e") query = query.eq("e2e_member_id", member.id);
    const result = await query.maybeSingle();
    if (result.error) throw new ApiError(503, "TERMS_UNAVAILABLE", "暫時無法讀取會員條款。");
    if (result.data && new Date(result.data.effective_at).getTime() <= Date.now()) {
      terms = result.data;
      break;
    }
  }
  if (member.membership_status !== "active") return { terms, consentRequired: true };
  if (!terms?.reconsent_existing || (member.is_test_account !== true && new Date(member.joined_at || member.created_at).getTime() >= new Date(terms.activated_at).getTime())) {
    return { terms, consentRequired: false };
  }
  const consent = await supabase.from("membership_consents").select("id").eq("member_id", member.id).eq("terms_id", terms.id).maybeSingle();
  if (consent.error) throw new ApiError(503, "TERMS_UNAVAILABLE", "暫時無法確認條款同意紀錄。");
  return { terms, consentRequired: !consent.data };
}
function normalizePhone(value: unknown): string {
  const compact = asText(value, 30).replace(/[()\s.\-]/g, "");
  if (/^\+[1-9]\d{7,14}$/.test(compact)) return compact;
  if (/^0\d{8,9}$/.test(compact)) return `+886${compact.slice(1)}`;
  return compact;
}
function isValidE164(value: string): boolean { return /^\+[1-9]\d{7,14}$/.test(value); }
function hasSuspiciousPhoneRepetition(value: string): boolean { return /(\d)\1{6,}/.test(value.replace(/\D/g, "")); }
function isValidPhone(value: string): boolean {
  if (!isValidE164(value) || hasSuspiciousPhoneRepetition(value)) return false;
  if (value.startsWith("+886")) return /^\+886(?:9\d{8}|[2-8]\d{7,8})$/.test(value);
  return true;
}


function requirePhoneOtp(): boolean { return (env("PHONE_VERIFY_REQUIRED") || env("TWILIO_VERIFY_REQUIRED")).toLowerCase() === "true"; }
// Bird's six destinations were enabled by the owner; the explicit server
// setting remains authoritative, including a restrictive rollback. Keep the
// existing Twilio default and explicitly configured legacy selector regions.
const BIRD_DEFAULT_SMS_CODES = ["+886", "+86", "+852", "+853", "+65", "+60"];
const KNOWN_PHONE_COUNTRY_CODES = new Set([...BIRD_DEFAULT_SMS_CODES,
  "+81", "+82", "+66", "+84", "+63", "+62", "+1", "+44", "+61", "+64", "+91", "+971", "+33", "+49"]);
const SMS_MOBILE_FORMATS: Record<string, RegExp> = {
  "+886": /^\+8869\d{8}$/,
  "+86": /^\+861[3-9]\d{9}$/,
  "+852": /^\+852[4-9]\d{7}$/,
  "+853": /^\+8536\d{7}$/,
  "+65": /^\+65[89]\d{7}$/,
  "+60": /^\+60(?:11\d{8}|159\d{7}|1[02346789]\d{7})$/,
};
function phoneVerificationCountryCodes(): string[] {
  const explicit = env("PHONE_VERIFY_ALLOWED_COUNTRY_CODES") || env("TWILIO_VERIFY_ALLOWED_COUNTRY_CODES");
  if (!explicit) return (env("PHONE_VERIFY_PROVIDER") || "twilio").toLowerCase() === "bird"
    ? [...BIRD_DEFAULT_SMS_CODES] : ["+886"];
  return [...new Set(explicit.split(",").map(s => s.trim()).filter(code => KNOWN_PHONE_COUNTRY_CODES.has(code)))];
}
// Compare TEST's startup policy with the first authorized bootstrap in this
// isolate. Only known categories and selector codes may reach the server log.
let checkMemberSmsPolicy = env("SUPABASE_URL") === "https://bmwhojszsnxliekkhrka.supabase.co";
function reportTestSmsPolicy(stage: "boot" | "bootstrap", required: boolean, codes: unknown) {
  const configured = (env("PHONE_VERIFY_PROVIDER") || "twilio").toLowerCase();
  const provider = configured === "bird" || configured === "twilio" ? configured : "other";
  const source = env("PHONE_VERIFY_ALLOWED_COUNTRY_CODES") ? "explicit"
    : env("TWILIO_VERIFY_ALLOWED_COUNTRY_CODES") ? "legacy" : "default";
  const regions = Array.isArray(codes) ? BIRD_DEFAULT_SMS_CODES.filter(code => codes.includes(code)).join(",") || "none" : "absent";
  console.info(`member_sms_policy_test_v1 ${stage} provider=${provider} source=${source} required=${required} regions=${regions}`);
}
if (checkMemberSmsPolicy) reportTestSmsPolicy("boot", requirePhoneOtp(), phoneVerificationCountryCodes());
function checkSmsCountry(phone: string): void {
  const country = [...KNOWN_PHONE_COUNTRY_CODES].sort((a, b) => b.length - a.length).find(code => phone.startsWith(code));
  if (!country || !phoneVerificationCountryCodes().includes(country)) {
    throw new ApiError(400, "PHONE_COUNTRY_UNAVAILABLE", "目前尚未開放此國碼的手機簡訊驗證。");
  }
  const format = SMS_MOBILE_FORMATS[country];
  if (!isValidPhone(phone) || (format && !format.test(phone))) {
    throw new ApiError(400, "PHONE_MOBILE_REQUIRED", country === "+886"
      ? "請輸入可接收簡訊的台灣手機號碼。" : "請輸入此地區正確且可接收簡訊的手機號碼。");
  }
}
async function twilioVerify(endpoint: "Verifications" | "VerificationCheck", values: Record<string, string>): Promise<Record<string, unknown>> {
  const serviceSid = env("TWILIO_VERIFY_SERVICE_SID");
  const keySid = env("TWILIO_API_KEY_SID");
  const keySecret = env("TWILIO_API_KEY_SECRET");
  if (!/^VA[a-fA-F0-9]{32}$/.test(serviceSid) || !/^SK[a-fA-F0-9]{32}$/.test(keySid) || !keySecret) {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "手機認證尚未設定完成，請聯繫管理員。");
  }
  let remote: Response;
  try {
    remote = await fetch(`https://verify.twilio.com/v2/Services/${serviceSid}/${endpoint}`, {
      method: "POST",
      headers: {
        Authorization: "Basic " + btoa(`${keySid}:${keySecret}`),
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(values),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "暫時無法連線簡訊驗證服務，請稍後再試。");
  }
  const data = await remote.json().catch(() => null);
  if (!remote.ok || !data || typeof data !== "object") {
    if (remote.status === 429) throw new ApiError(429, "PHONE_VERIFY_RATE_LIMITED", "驗證要求過於頻繁，請稍後再試。");
    if (remote.status === 404 && endpoint === "VerificationCheck") throw new ApiError(400, "PHONE_OTP_EXPIRED", "驗證碼已失效，請重新發送。");
    if (remote.status >= 400 && remote.status < 500 && endpoint === "VerificationCheck") {
      throw new ApiError(400, "PHONE_OTP_INVALID", "驗證碼不正確或已失效，請重新確認。");
    }
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "簡訊驗證服務暫時無法使用，請稍後再試。");
  }
  return data as Record<string, unknown>;
}
async function phoneVerification(endpoint: "Verifications" | "VerificationCheck", values: Record<string, string>): Promise<Record<string, unknown>> {
  const provider = (env("PHONE_VERIFY_PROVIDER") || "twilio").toLowerCase();
  if (provider === "twilio") return twilioVerify(endpoint, values);
  const key = env("BIRD_API_KEY");
  const region = key.match(/^bk_(us1|eu1)_[A-Za-z0-9_-]+$/)?.[1];
  if (provider !== "bird" || !region) {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "手機認證尚未設定完成，請聯繫管理員。");
  }
  const checking = endpoint === "VerificationCheck";
  let remote: Response;
  try {
    remote = await fetch(`https://${region}.platform.bird.com/v1/verify/verifications${checking ? "/check" : ""}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to: { phone_number: values.To }, ...(checking ? { code: values.Code } : { options: { channels: ["sms"], code_length: 6 } }) }),
      signal: AbortSignal.timeout(12_000),
    });
  } catch {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "暫時無法連線簡訊驗證服務，請稍後再試。");
  }
  const data = await remote.json().catch(() => null);
  if (remote.status === 429) throw new ApiError(429, "PHONE_VERIFY_RATE_LIMITED", "驗證要求過於頻繁，請稍後再試。");
  if (remote.status === 404 && checking) throw new ApiError(400, "PHONE_OTP_EXPIRED", "驗證碼已失效，請重新發送。");
  // Credentials, upstream error bodies and OTPs never appear in client responses.
  if (!remote.ok || !data || typeof data !== "object" || Array.isArray(data)) {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "簡訊驗證服務暫時無法使用，請稍後再試。");
  }
  if (checking) {
    if (data.success !== true) {
      if (data.reason === "expired") throw new ApiError(400, "PHONE_OTP_EXPIRED", "驗證碼已失效，請重新發送。");
      throw new ApiError(400, "PHONE_OTP_INVALID", "驗證碼不正確、已失效或嘗試次數過多，請重新確認。");
    }
    return { status: "approved" };
  }
  // The create-only SMS channel option narrows the enabled destinations; it
  // cannot activate a disabled channel. Still require the actual returned
  // last_channel to be SMS and never resend on ambiguity.
  if (data.last_channel !== "sms") {
    throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "暫時無法確認簡訊已發送，請稍後再試或聯繫管理員。");
  }
  return data as Record<string, unknown>;
}
async function sendPhoneOtp(supabase: SupabaseClient, identity: Identity, member: any, phone: string): Promise<{ sent: boolean; alreadyVerified: boolean; retryAfterSeconds?: number }> {
  if (!requirePhoneOtp()) throw new ApiError(409, "PHONE_VERIFY_NOT_ENABLED", "目前未啟用手機簡訊驗證。");
  if (member.status !== "active" || member.is_test_account === true) {
    throw new ApiError(403, "PHONE_VERIFY_NOT_ALLOWED", "此會員目前無法進行手機驗證。");
  }
  if (!isValidPhone(phone)) throw new ApiError(400, "INVALID_PHONE", "請輸入正確的手機號碼。");
  checkSmsCountry(phone);
  // An already-verified binding is reusable by this same LINE member. Never
  // send another paid SMS merely because the UI was reopened or refreshed.
  if (member.phone_verified_at && member.phone_verified_e164 === phone) {
    return { sent: false, alreadyVerified: true };
  }
  if (member.membership_status === "active" && normalizePhone(member.phone) === phone) {
    return { sent: false, alreadyVerified: false };
  }
  // Fast failure prevents paying to verify another member's claimed phone.
  // The unique index remains the authority for simultaneous claims.
  const claimed = await supabase.from("members").select("id")
    .eq("phone_verified_e164", phone).neq("id", member.id).maybeSingle();
  if (claimed.error) throw new ApiError(503, "PHONE_BINDING_UNAVAILABLE", "暫時無法確認此電話的綁定狀態。");
  if (claimed.data) throw new ApiError(409, "PHONE_ALREADY_USED", "此電話已完成其他會員綁定，請使用其他電話或聯繫管理員。");
  const memberHash = await sha256(`otp-member:${identity.lineUserId}`);
  const destinationHash = await sha256(`otp-destination:${phone}`);
  for (const principalHash of [memberHash, destinationHash]) {
    const { data, error } = await supabase.rpc("consume_api_rate_limit", {
      p_principal_hash: principalHash,
      p_is_write: true, p_cost: 1, p_read_limit: 90, p_write_limit: 3,
    });
    if (error) throw new ApiError(503, "RATE_LIMIT_UNAVAILABLE", "無法確認發送頻率限制。");
    if (!data) throw new ApiError(429, "PHONE_VERIFY_RATE_LIMITED", "驗證碼發送過於頻繁，請稍後再試。");
  }
  // Use the shared public reservation for all tenants; a browser countdown
  // alone cannot prevent concurrent requests or direct calls to this API.
  const { data: cooldown, error: cooldownError } = await supabase.rpc("reserve_phone_sms_cooldown", {
    p_member_hash: memberHash,
    p_destination_hash: destinationHash,
  });
  if (cooldownError || !cooldown || typeof cooldown.allowed !== "boolean"
      || !Number.isInteger(cooldown.retryAfterSeconds) || cooldown.retryAfterSeconds < 1) {
    throw new ApiError(503, "PHONE_COOLDOWN_UNAVAILABLE", "暫時無法確認簡訊發送等待時間，請稍後再試。");
  }
  if (!cooldown.allowed) {
    throw new ApiError(429, "PHONE_VERIFY_COOLDOWN", "簡訊發送過於頻繁，請依倒數時間稍後重試。",
      { retryAfterSeconds: cooldown.retryAfterSeconds });
  }
  // A provider failure or ambiguous timeout keeps this reservation: the SMS
  // might already have been delivered, so automatic retries are unsafe.
  const sent = await phoneVerification("Verifications", { To: phone, Channel: "sms" });
  if (sent.status !== "pending") throw new ApiError(503, "PHONE_VERIFY_UNAVAILABLE", "驗證碼未能成功發送，請稍後再試。");
  return { sent: true, alreadyVerified: false, retryAfterSeconds: cooldown.retryAfterSeconds };
}
function verifiedPhoneWriteError(error: { code?: string; message?: string }): ApiError {
  const msg = String(error?.message || "");
  if (error?.code === "23505" || msg.includes("members_verified_phone_unique")) {
    return new ApiError(409, "PHONE_ALREADY_USED", "此電話已完成其他會員綁定，請使用其他電話或聯繫管理員。");
  }
  if (msg.includes("PROFILE_CONFLICT")) return new ApiError(409, "PROFILE_CONFLICT", "會員資料已更新，請重新載入後再試。");
  if (msg.includes("MEMBERSHIP_REQUIRED")) return new ApiError(403, "MEMBERSHIP_REQUIRED", "會員目前無法修改電話。");
  return new ApiError(503, "PHONE_BINDING_UNAVAILABLE", "電話驗證已完成，但儲存狀態不明，請重新整理確認，勿重複提交。");
}
async function verifyPhoneOtp(phone: string, code: string): Promise<void> {
  if (!/^\d{6}$/.test(code)) throw new ApiError(400, "PHONE_OTP_REQUIRED", "請輸入正確的簡訊驗證碼。");
  checkSmsCountry(phone);
  const checked = await phoneVerification("VerificationCheck", { To: phone, Code: code });
  if (checked.status !== "approved") {
    throw new ApiError(400, "PHONE_OTP_INVALID", "驗證碼不正確、已失效或嘗試次數過多，請重新確認。");
  }
}

async function requireCurrentSubmittedTerms(
  supabase: SupabaseClient,
  member: any,
  body: Json,
): Promise<{ terms: any; consentRequired: boolean }> {
  const snapshot = await termsForMember(supabase, member);
  if (!snapshot.terms) {
    throw new ApiError(503, "TERMS_UNAVAILABLE", "目前尚無有效會員條款，請聯繫管理員。");
  }
  const submittedId = asText(body.termsId, 100);
  const submittedVersion = asText(body.termsVersion, 200);
  if (
    submittedId !== String(snapshot.terms.id || "")
    || submittedVersion !== String(snapshot.terms.version || "")
  ) {
    throw new ApiError(
      409,
      "TERMS_VERSION_STALE",
      "會員條款已更新，請重新閱讀並確認。",
      { terms: snapshot.terms, consentRequired: snapshot.consentRequired },
    );
  }
  return snapshot;
}

async function throwTermsOperationError(
  supabase: SupabaseClient,
  member: any,
  error: { code?: string; message?: string; details?: string; hint?: string },
): Promise<never> {
  const mapped = termsError(error);
  if (mapped.code !== "TERMS_VERSION_STALE") throw mapped;
  try {
    const snapshot = await termsForMember(supabase, member);
    throw new ApiError(
      409,
      "TERMS_VERSION_STALE",
      "會員條款已更新，請重新閱讀並確認。",
      { terms: snapshot.terms, consentRequired: snapshot.consentRequired },
    );
  } catch (snapshotError) {
    if (snapshotError instanceof ApiError && snapshotError.code === "TERMS_VERSION_STALE") throw snapshotError;
    throw mapped;
  }
}

function termsError(error: { code?: string; message?: string; details?: string; hint?: string }): ApiError {
  const code = asText(error.code, 40).toUpperCase();
  const message = String(error.message || "");
  if (code === "PGRST202") {
    console.error("membership terms RPC schema cache miss", { code: "PGRST202" });
    return new ApiError(503, "MEMBERSHIP_RPC_UNAVAILABLE", "會員服務正在同步，請重新送出一次。");
  }
  if (message.includes("TERMS_CONSENT_REQUIRED")) return new ApiError(400, "TERMS_CONSENT_REQUIRED", "請閱讀並勾選同意會員條款。");
  if (message.includes("TERMS_VERSION_STALE")) return new ApiError(409, "TERMS_VERSION_STALE", "會員條款已更新，請重新閱讀並確認。");
  if (message.includes("TERMS_UNAVAILABLE")) return new ApiError(503, "TERMS_UNAVAILABLE", "目前尚無有效會員條款，請聯繫管理員。");
  if (message.includes("INVALID_PROFILE")) return new ApiError(400, "INVALID_PROFILE", "會員資料不完整或格式不正確。");
  console.error("membership terms RPC failed", { code: "DATABASE_ERROR" });
  return new ApiError(500, "DATABASE_ERROR", "會員資料暫時無法儲存。");
}

const MONTHLY_CATALOGUE_PAGE_SIZE = 200;

// Fail closed if any page fails; partial monthly catalogues must not look complete.
async function monthlyCatalogueRows(fetchPage: (cursor: string | null, first: boolean) => Promise<any>): Promise<any[]> {
  try {
    return await collectAllMonthlyRows(fetchPage);
  } catch {
    throw new ApiError(503, "MONTHLY_TIER_OFFERS_UNAVAILABLE", "本月階級優惠暫時無法讀取。");
  }
}

// A member can preview published tier offers without obtaining a physical ticket.
// Calendar opt-in only adds/removes a ticket-linked calendar_items mirror; the
// monthly ticket catalogue must read original event_tickets independently.
// Standalone calendar_items activities remain a separate collection; mirrors
// are filtered by buildMonthlyTierOverview. Keep merchant feature grants.
// Check merchant module grants before reading each collection.
async function monthlyTierBenefits(supabase: SupabaseClient, member: any): Promise<Json> {
  const month = currentTaipeiMonth();
  const { start, end } = monthlyTierBounds(month);
  const features = businessContext()?.features;
  const showTickets = !features || features.events === true;
  const showActivities = !features || features.calendar === true;
  // A plain select silently stops at the Supabase/PostgREST max-rows limit.
  // Read keyset pages in stable primary-key order until all matching rows exist.
  const [ticketRows, activityRows, settings] = await Promise.all([
    showTickets ? monthlyCatalogueRows(async (cursor, first) => {
      let query = supabase.from("event_tickets")
        .select("id,title,ticket_type,status,starts_on,ends_on,allowed_tier_keys,visibility_policy,deleted_at,referral_source_event_ticket_id,fixed_ticket_template_id",
          first ? { count: "exact" } : undefined)
        .eq("status", "active").is("deleted_at", null)
        .or(`starts_on.is.null,starts_on.lte.${end}`).or(`ends_on.is.null,ends_on.gte.${start}`);
      if (cursor) query = query.gt("id", cursor);
      return await query.order("id", { ascending: true }).range(0, MONTHLY_CATALOGUE_PAGE_SIZE - 1);
    }) : Promise.resolve([]),
    showActivities ? monthlyCatalogueRows(async (cursor, first) => {
      let query = supabase.from("calendar_items")
        .select("id,title,item_type,status,audience_type,starts_on,ends_on,allowed_tier_keys,visibility_policy,source_event_ticket_id,link_url",
          first ? { count: "exact" } : undefined)
        .eq("item_type", "event").eq("status", "active")
        .lte("starts_on", end).or(`ends_on.gte.${start},and(ends_on.is.null,starts_on.gte.${start})`);
      if (cursor) query = query.gt("id", cursor);
      return await query.order("id", { ascending: true }).range(0, MONTHLY_CATALOGUE_PAGE_SIZE - 1);
    }) : Promise.resolve([]),
    // The catalogue previews all tiers; it needs their settings, not the
    // viewer's private service total or a computed membership profile.
    tierSettings(supabase),
  ]);
  // The read-only monthly tier catalogue previews published offers across all
  // tiers. Claim/redemption and other surfaces still enforce tier eligibility;
  // never use this response as authorization to grant or redeem a ticket.
  const overview = buildMonthlyTierOverview({
    month,
    tickets: ticketRows.filter(row => !businessContext()?.entitlements?.disabledEventTicketTypes?.includes(row.ticket_type)),
    activities: activityRows,
    showTickets,
    showActivities,
    showBooking: !features || features.booking === true,
    showPoints: !features || features.points === true,
    tierSettings: tierPresentations(settings, true),
  });
  // Only the optional, already-open catalogue needs this fact. #505 keeps
  // the original scalar in sync with the first designation, also for legacy
  // shops. Never return a roster, an ID, or an individual eligibility claim.
  const hasReward = overview.tiers.some(({ privileges: p }) => p && (
    p.friendBookingBonusPercent || p.companionBookingBonusPercent ||
    p.activityBonusPercent || p.activityBonusPoints));
  if (!hasReward) return overview;
  let policy;
  try {
    const setting = await supabase.from("booking_settings")
      .select("primary_technician_id,max_party_size").eq("id", 1).maybeSingle();
    if (!setting.error) policy = setting.data;
  } catch {
    // A transport failure cannot imply that there is no designation.
    // Keep the existing read-only offers, but withhold reward estimates.
  }
  if (!policy) return { ...overview, exclusiveTechnicianConfigured: null };
  // A single-person shop cannot offer a companion bonus. The separate
  // bidirectional friend benefit does not depend on the party size.
  if (policy.max_party_size === 1) {
    for (const { privileges } of overview.tiers) {
      if (privileges) privileges.companionBookingBonusPercent = 0;
    }
  }
  return { ...overview, exclusiveTechnicianConfigured: Boolean(policy.primary_technician_id) };
}

serveBusiness('member-profile-api',async (request: Request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(origin) });
  if (request.method !== "POST") return response(origin, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只支援 POST。" } }, 405);
  if (origin && !allowedOrigins().has(origin)) return response(origin, { ok: false, error: { code: "ORIGIN_DENIED", message: "不允許的來源。" } }, 403);
  try {
    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);

    const action = asText(body.action, 80);
    const clientType = asText(body.clientType, 20);
    const isCatalogue = action === "user.member.monthly-tier-benefits";
    const catalogueSurfaces = ["member", "points", "event", "calendar", "booking"];
    if (!["user.member.invitation.claim", "user.member.oa.check", "user.member.bootstrap", "user.member.monthly-tier-benefits", "user.member.profile.save", "user.member.phone.send", "user.member.terms.accept", "user.member.card.open"].includes(action)
      || (isCatalogue ? !catalogueSurfaces.includes(clientType) : clientType !== "member"))
      throw new ApiError(403, "CLIENT_ACTION_MISMATCH", "操作端與功能不相符。");
    if (["user.member.invitation.claim","user.member.oa.check"].includes(action) && !businessContext()) {
      throw new ApiError(403,"INVITATION_TENANT_UNAVAILABLE","請由商家會員入口使用此功能。");
    }
    const supabase = dbClient();
    let identity: Identity;
    try {
      const testIdentity = await resolveUserTestIdentity(supabase, asText(body.testSessionToken, 200));
      if (testIdentity && ((isCatalogue && testIdentity.surface !== clientType)
        || (["user.member.invitation.claim", "user.member.oa.check"].includes(action) && testIdentity.surface !== "member"))) {
        throw new ApiError(403,"TEST_SESSION_SURFACE_MISMATCH","測試登入與目前功能不相符。");
      }
      identity = testIdentity
        ? { lineUserId: testIdentity.lineUserId, displayName: testIdentity.displayName }
        : await verifyLineIdToken(asText(body.idToken, 10_000));
    } catch (error) {
      if (error instanceof TestModeAuthError) throw new ApiError(error.status, error.code, error.message);
      throw error;
    }
    await consumeRateLimit(supabase, identity, !["user.member.bootstrap", "user.member.monthly-tier-benefits"].includes(action));
    if (action === "user.member.invitation.claim" && businessContext()?.entitlements?.disabledEventTicketTypes?.includes("referral")) {
      throw new ApiError(403, "REFERRAL_REWARD_UNAVAILABLE", "此商家目前未開放邀請優惠。");
    }
    const member = action === "user.member.monthly-tier-benefits"
      ? await existingMemberForCatalogue(supabase, identity)
      : await ensureMember(supabase, identity);
    if (action === "user.member.invitation.claim") {
      const hash = await hashInvitationToken(body.invitationToken);
      const result = await supabase.rpc("member_invitation_claim",{p_actor:identity.lineUserId,p_token_hash:hash});
      if (result.error) throw invitationDatabaseError(result.error);
      return response(origin,{ok:true,status:200,data:result.data});
    }
    if (action === "user.member.oa.check") {
      if (member.status !== "active") throw new ApiError(403,"MEMBERSHIP_REQUIRED","會員目前無法使用此功能。");
      if (member.membership_status === "active") return response(origin,{ok:true,status:200,data:{memberOa:{required:false}}});
      try {
        await requireMemberOaBeforeActivation({tenant:businessContext(),expectedChannelId:env("LINE_MEMBER_CHANNEL_ID") || "2010787602",
          identity,member,lineAccessToken:strictLineAccessToken(body.lineAccessToken),verifiedBindingsJson:env("MEMBER_OA_VERIFIED_LINKS_JSON")});
      } catch (error) {
        const failure = error as {status?:number;code?:string;message?:string};
        if (failure.status && failure.code) throw new ApiError(failure.status,failure.code,failure.message || "LINE 驗證失敗。");
        throw error;
      }
      return response(origin,{ok:true,status:200,data:{memberOa:{required:true,configured:true,friend:true}}});
    }
    if (action === "user.member.card.open") {
      const logged = await supabase.rpc("record_member_card_open", {p_actor:identity.lineUserId});
      if (logged.error) throw new ApiError(503,"AUDIT_UNAVAILABLE","會員卡開啟紀錄暫時無法儲存。");
      return response(origin,{ok:true,status:200,data:{recorded:true}});
    }
    if (action === "user.member.monthly-tier-benefits") {
      if ((typeof businessContext === 'function' && businessContext()?.entitlements?.membershipTierEnabled === false))
        throw new ApiError(403, 'FEATURE_DISABLED', '此商家未啟用會員階級功能。');
      if (member.status !== "active" || member.membership_status !== "active")
        throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先啟用會員資格。");
      // This read-only catalogue returns offers, never the terms contents.
      // Keep the same current terms and consent checks without transferring the body.
      if ((await termsForMember(supabase, member, false)).consentRequired)
        throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先同意更新後的會員條款。");
      return response(origin, { ok: true, status: 200, data: await monthlyTierBenefits(supabase, member) });
    }
    if (action === "user.member.bootstrap") {
      // Both reads use the same authenticated member, with no dependency on
      // each other. Do not emit a card if either required read fails.
      // A complete active member's first screen needs the consent decision,
      // not the title, summary or potentially large terms body. Both reads
      // still use the same verified member and run concurrently.
      const compactCandidate=body.view === "first-screen" && member.status === "active" && memberProfileComplete(member);
      const [profile, initialConsent, technicianChoices] = await Promise.all([
        profileFor(supabase, member),
        termsForMember(supabase, member, !compactCandidate),
        preferenceChoices(supabase, member, body.view),
      ]);
      // A required consent or any unexpected non-compact profile must get a
      // fresh full terms/consent snapshot; never show a metadata-only contract
      // or reuse a stale version after the current terms change.
      const consent=compactCandidate&&(initialConsent.consentRequired || profile.profileComplete!==true || profile.membershipRequired!==false)
        ? await termsForMember(supabase, member) : initialConsent;
      const firstScreen = compactCandidate && profile.profileComplete === true && profile.membershipRequired === false && !consent.consentRequired;
      const base = { profile, phoneVerificationRequired: requirePhoneOtp(), consentRequired: consent.consentRequired };
      const result = response(origin, { ok: true, status: 200, data: firstScreen ? base : {
        ...base, terms: consent.terms,
        technicianChoices: member.membership_status !== "active" || !consent.consentRequired ? technicianChoices : undefined,
        memberOa: memberOaGuidance({ tenant: businessContext(), expectedChannelId: env("LINE_MEMBER_CHANNEL_ID") || "2010787602",
          member, verifiedBindingsJson: env("MEMBER_OA_VERIFIED_LINKS_JSON") }),
      } });
      if (checkMemberSmsPolicy) {
        checkMemberSmsPolicy = false;
        reportTestSmsPolicy("bootstrap", base.phoneVerificationRequired, profile.phoneVerificationCountryCodes);
      }
      return result;
    }
    if (action === "user.member.phone.send") {
      if (member.membership_status === "active" && normalizePhone(body.phone) !== normalizePhone(member.phone)) ensureProfileEditable(member);
      const sending = await sendPhoneOtp(supabase, identity, member, normalizePhone(body.phone));
      return response(origin, { ok: true, status: 200, data: sending });
    }
    if (action === "user.member.terms.accept") {
      if (member.membership_status !== "active") throw new ApiError(403, "MEMBERSHIP_REQUIRED", "請先完成會員申請。");
      await requireCurrentSubmittedTerms(supabase, member, body);
      const accepted = await supabase.rpc("accept_membership_terms_api", {
        p_payload: {
          lineUserId: identity.lineUserId,
          termsId: body.termsId,
          termsVersion: body.termsVersion,
          accepted: body.accepted === true,
        }
      });
      if (accepted.error) await throwTermsOperationError(supabase, member, accepted.error);
      return response(origin, { ok: true, status: 200, data: { profile: await profileFor(supabase, member), ...await termsForMember(supabase, member) } });
    }

    if (member.membership_status === "active" && (await termsForMember(supabase, member)).consentRequired) {
      throw new ApiError(403, "TERMS_RECONSENT_REQUIRED", "請先同意更新後的會員條款。");
    }
    const hasBirthday = Object.prototype.hasOwnProperty.call(body, "birthday");
    const hasPhone = Object.prototype.hasOwnProperty.call(body, "phone");
    const hasSurname = Object.prototype.hasOwnProperty.call(body, "surname");
    const hasSalutation = Object.prototype.hasOwnProperty.call(body, "salutation");
    const preferences = preferenceInput(body, member.membership_status !== "active");
    const preferenceFields = preferences ? { preferredTechnicianIds: preferences } : {};
    if (!hasBirthday && !hasPhone && !hasSurname && !hasSalutation && !preferences) {
      throw new ApiError(400, "PROFILE_FIELDS_REQUIRED", "請提供要修改的會員資料。");
    }

    const currentBirthday = memberBirthdayValue(member.birthday);
    const birthday = hasBirthday ? body.birthday : currentBirthday;
    const phone = hasPhone ? normalizePhone(body.phone) : normalizePhone(member.phone);
    const surname = hasSurname ? asText(body.surname, 40) : asText(member.surname, 40);
    const salutation = hasSalutation ? asText(body.salutation, 10).toLowerCase() : asText(member.salutation, 10).toLowerCase();

    if (!isMemberBirthdayInput(birthday)) {
      throw new ApiError(400, "INVALID_BIRTHDAY", "請選擇正確的生日月、日，或兩欄都留空。");
    }
    if (hasPhone && !isValidPhone(phone)) throw new ApiError(400, "INVALID_PHONE", "請選擇國碼並填寫正確的電話號碼。");
    const phoneChanged = hasPhone && phone !== normalizePhone(member.phone);
    if (hasSurname && (!surname || surname.length > 40)) throw new ApiError(400, "INVALID_SURNAME", "請填寫姓氏。");
    if (hasSalutation && !["mr", "ms"].includes(salutation)) throw new ApiError(400, "INVALID_SALUTATION", "請選擇先生或小姐。");

    const patch: Json = { updated_at: new Date().toISOString() };
    const profileFields: string[] = [];
    if (hasBirthday) { patch.birthday = birthday; profileFields.push("birthday"); }
    if (hasPhone) { patch.phone = phone; profileFields.push("phone"); }
    if (hasSurname) { patch.surname = surname; profileFields.push("surname"); }
    if (hasSalutation) { patch.salutation = salutation; profileFields.push("salutation"); }

    const mergedComplete = Boolean(
      isValidPhone(phone)
      && surname
      && ["mr", "ms"].includes(salutation)
    );
    if (mergedComplete) {
      patch.membership_status = "active";
      patch.joined_at = member.joined_at || new Date().toISOString();
    }

    if (member.membership_status !== "active") {
      if (!mergedComplete) throw new ApiError(400, "PROFILE_FIELDS_REQUIRED", "請填妥完整資料再申請會員。");
      await requireCurrentSubmittedTerms(supabase, member, body);
      if (body.accepted !== true) throw new ApiError(400, "TERMS_CONSENT_REQUIRED", "請閱讀並勾選同意會員條款。");
      if (requirePhoneOtp()) {
        if (member.status !== "active") throw new ApiError(403, "MEMBER_SUSPENDED", "此會員帳號目前無法使用。");
        await verifyPhoneOtp(phone, asText(body.otpCode, 20));
        const committed = await supabase.rpc("member_commit_verified_phone", {
          p_actor: identity.lineUserId, p_phone: phone, p_expected_updated_at: null,
          p_join_payload: {
            lineUserId: identity.lineUserId, termsId: body.termsId,
            termsVersion: body.termsVersion, accepted: true,
            birthday, phone, surname, salutation, ...preferenceFields,
          },
        });
        if (committed.error) {
          if (committed.error.code === "23505" || String(committed.error.message || "").includes("members_verified_phone_unique")) {
            throw verifiedPhoneWriteError(committed.error);
          }
          await throwTermsOperationError(supabase, member, committed.error);
        }
        return response(origin, { ok: true, status: 200, data: await joinedProfile(supabase, committed.data, body.preferredTechnicianIds) });
      }
      // Temporary rollback to the pre-OA enforcement join flow (2026-10-22).
      // LINE ID token, current terms consent and the atomic membership RPC remain mandatory.
      const joined = await supabase.rpc("accept_membership_terms_api", {
        p_payload: {
          lineUserId: identity.lineUserId,
          termsId: body.termsId,
          termsVersion: body.termsVersion,
          accepted: body.accepted === true,
          birthday,
          phone,
          surname,
          salutation,
          ...preferenceFields,
        }
      });
      if (joined.error) await throwTermsOperationError(supabase, member, joined.error);
      const refreshed = await supabase.from("members").select("*").eq("id", member.id).single();
      if (refreshed.error) throw new ApiError(500, "DATABASE_ERROR", "會員資料暫時無法讀取。");
      return response(origin, { ok: true, status: 200, data: await joinedProfile(supabase, refreshed.data, body.preferredTechnicianIds) });
    }
    // Active profile modifications are one confirmation: all fields share
    // one cooldown, one reason and one DB transaction. Validate eligibility
    // before consuming an SMS code; recheck under the database row lock.
    const sameBirthday = birthday === currentBirthday
      || (birthday.length === 5 && birthday === currentBirthday.slice(-5));
    const changed = (preferences !== undefined && JSON.stringify(preferences) !== JSON.stringify(member.preferred_technician_ids ?? []))
      || (hasBirthday && !sameBirthday)
      || (hasPhone && phoneChanged)
      || (hasSurname && surname !== asText(member.surname, 40))
      || (hasSalutation && salutation !== asText(member.salutation, 10).toLowerCase());
    if (changed) ensureProfileEditable(member);
    const reason = asText(body.reason, 500);
    if (changed && reason.length < 5) {
      throw new ApiError(400, "PROFILE_REASON_REQUIRED", "再次修改會員資料，請填寫至少 5 個字的修改原因。");
    }
    if (phoneChanged && requirePhoneOtp()) {
      if (member.status !== "active" || member.is_test_account === true) {
        throw new ApiError(403, "PHONE_VERIFY_NOT_ALLOWED", "此會員目前無法修改電話。");
      }
      // A stale draft must not consume a code just to fail a known roster
      // check. The locked profile transaction still rechecks after verification.
      if (preferences !== undefined) {
        const choices = await preferenceChoices(supabase, member, "profile-edit");
        if (!choices) throw new ApiError(503, "TECHNICIAN_CHOICES_UNAVAILABLE", "暫時無法確認常預約技師，請稍後再試。");
        const permitted = new Set(choices.map((row: Json) => row?.technicianId).filter(Boolean));
        if (!permitted.size || preferences.some(id => !permitted.has(id))) {
          throw new ApiError(400, "INVALID_PROFILE_FIELDS", "可選技師已變更，請重新開啟會員資料並選擇。");
        }
      }
      await verifyPhoneOtp(phone, asText(body.otpCode, 20));
    }
    const updated = await supabase.rpc("member_save_confirmed_profile", {
      p_actor: identity.lineUserId,
      p_expected_updated_at: member.updated_at,
      p_fields: { ...Object.fromEntries(profileFields.map(field => [field, patch[field]])), ...preferenceFields },
      p_reason: reason,
      p_phone_verified: phoneChanged && requirePhoneOtp(),
    });
    if (updated.error) {
      const message = String(updated.error.message || "");
      if (updated.error.code === "23505" || message.includes("members_verified_phone_unique")) {
        throw verifiedPhoneWriteError(updated.error);
      }
      if (message.includes("MEMBER_PROFILE_COOLDOWN")) {
        throw new ApiError(409, "MEMBER_PROFILE_COOLDOWN",
          "會員資料確認後 14 天內不可再次修改，請重新整理確認可修改日期。");
      }
      if (message.includes("PROFILE_REASON_REQUIRED")) {
        throw new ApiError(400, "PROFILE_REASON_REQUIRED", "再次修改會員資料必須填寫至少 5 個字的原因。");
      }
      if (message.includes("INVALID_PROFILE_FIELDS")) {
        throw new ApiError(400, "INVALID_PROFILE_FIELDS", "會員資料格式不正確，請檢查後再試。");
      }
      if (message.includes("PROFILE_CONFLICT")) {
        throw new ApiError(409, "PROFILE_CONFLICT", "會員資料已更新，請重新載入後再試。");
      }
      if (message.includes("MEMBERSHIP_REQUIRED")) {
        throw new ApiError(403, "MEMBERSHIP_REQUIRED", "此會員目前無法修改資料。");
      }
      throw new ApiError(503, "PROFILE_SAVE_UNAVAILABLE", "會員資料儲存結果尚未確認，請重新整理後確認，勿重複送出。");
    }
    return response(origin, { ok: true, status: 200, data: { profile: await profileFor(supabase, updated.data) } });

  } catch (error) {
    const e = error instanceof ApiError || error instanceof InvitationError ? error : new ApiError(500, "INTERNAL_ERROR", "會員資料服務暫時無法完成操作。");
    return response(origin, { ok: false, status: e.status, error: { code: e.code, message: e.message, details: e.details } }, e.status);
  }
});

