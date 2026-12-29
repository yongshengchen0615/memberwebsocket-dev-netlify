import { groupDetails } from '../_shared/admin-booking-group-details.ts';
import { businessEnv, serveBusiness } from '../_shared/business-runtime.ts';
import { readJsonObject } from "../_shared/request-body.ts";
import { verifyLineIdTokenContract, requireActiveAdminContract } from "../_shared/auth-contract.ts";
import { createClient } from '../_shared/business-runtime.ts';

const MAX_REQUEST_BYTES = 30000;
const READ_LIMIT = 90;
const WRITE_LIMIT = 30;

class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const env = (name: string) => (businessEnv(name) || "").trim();
const allowedOrigins = () => new Set([(env("ALLOWED_ORIGINS") || "https://yongshengchen0615.github.io"), "https://develop--memberwebsocket-dev-netlify.netlify.app"].join(",").split(",").map((v) => v.trim()).filter(Boolean));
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
  const e = error instanceof ApiError ? error : new ApiError(500, "INTERNAL_ERROR", "目前無法取得多人預約明細。");
  return reply(origin, { ok: false, error: { code: e.code, message: e.message } }, e.status);
};
const asText = (value: unknown, max = 1000) => String(value ?? "").trim().slice(0, max);

function db() {
  const url = env("SUPABASE_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new ApiError(503, "SUPABASE_CONFIG_MISSING", "預約資料服務設定尚未完成。");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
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


serveBusiness('booking-group-details-api',async (request: Request) => {
  const origin = request.headers.get("Origin");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(origin) });
  if (request.method !== "POST") return reply(origin, { ok: false, error: { code: "METHOD_NOT_ALLOWED", message: "只支援 POST。" } }, 405);
  if (origin && !allowedOrigins().has(origin)) return reply(origin, { ok: false, error: { code: "ORIGIN_DENIED", message: "不允許的來源。" } }, 403);

  try {
    const body = await readJsonObject(request, MAX_REQUEST_BYTES, ApiError);
    if (asText(body.action, 100) !== "admin.booking.group.details" || asText(body.clientType, 20) !== "admin") {
      throw new ApiError(403, "CLIENT_ACTION_MISMATCH", "操作端與功能不相符。");
    }
    const identity = await verifyLineIdTokenContract({
      idToken: asText(body.idToken, 5000),
      expectedChannelId: env("LINE_ADMIN_CHANNEL_ID") || "2010791619",
      createError: (status, code, message) => new ApiError(status, code, message),
    });
    const supabase = db();
    await requireActiveAdminContract({
      supabase,
      identity,
      createError: (status, code, message) => new ApiError(status, code, message),
    });
    await consumeRateLimit(supabase, identity.lineUserId);
    const data = await groupDetails(supabase, body, (status,code,message)=>new ApiError(status,code,message));
    return reply(origin, { ok: true, data });
  } catch (error) {
    return fail(origin, error);
  }
});
