// RETIRED COMPATIBILITY ENDPOINT.
// CalendarSystem moved to its dedicated Supabase project.
const REPLACEMENT_ENDPOINT = "https://zrdpsobxaehqukacjjss.supabase.co/functions/v1/calendar-system-api";

Deno.serve((request: Request) => {
  const origin = request.headers.get("Origin");
  const allowOrigin = ["https://yongshengchen0615.github.io", "https://memberwebsocket-dev-netlify.netlify.app", "https://develop--memberwebsocket-dev-netlify.netlify.app"].includes(origin || "") ? (origin || "") : "";
  const headers = {
    "Access-Control-Allow-Origin": allowOrigin,
    "Access-Control-Allow-Headers": "content-type, apikey",
    "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Vary": "Origin",
  };
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });
  return new Response(JSON.stringify({
    ok: false,
    status: 410,
    error: {
      code: "CALENDAR_SYSTEM_MOVED",
      message: "此行事曆服務已移至新版，請重新整理後使用。",
      details: { endpoint: REPLACEMENT_ENDPOINT },
    },
  }), { status: 410, headers });
});
