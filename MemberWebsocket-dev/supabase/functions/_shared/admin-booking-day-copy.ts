import type { SupabaseClient } from "./business-runtime.ts";
import { readCompleteBookingDay, validBookingCopyDate } from "./admin-booking-day-page.mjs";
import { formatBookingPhone } from "./booking-contact-phone.ts";
import { adminBookingPersonGender } from "./booking-person-gender.mjs";
import { localTimestamp } from "./booking-hours.ts";

export async function verifiedFrontdeskReplacements(supabase: SupabaseClient, rows: any[], mapDatabaseError: (error: unknown) => Error): Promise<Set<string>> {
  const auditUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  const candidates = new Map<string, any>(rows.filter((row) => {
    const request = String(row.request_id || "");
    return !row.member_id && !row.service_recipient_member_id && request.startsWith("PHONE-")
      && auditUuid.test(request.slice(6));
  }).map((row) => [String(row.id), row]));
  if (!candidates.size) return new Set();

  // Bound PostgREST query-string size on the largest admin history page.
  const readBatches = async (
    keys: string[],
    run: (chunk: string[]) => PromiseLike<{ data: any[] | null; error: any }>,
  ): Promise<any[]> => {
    const chunks: string[][] = [];
    for (let i = 0; i < keys.length; i += 80) chunks.push(keys.slice(i, i + 80));
    const results = await Promise.all(chunks.map(run));
    for (const result of results) if (result.error) throw mapDatabaseError(result.error);
    return results.flatMap((result) => result.data || []);
  };
  const auditFields = "target_id,actor_role,actor_line_user_id,created_at,metadata";
  const creations = await readBatches([...candidates.keys()], (ids) =>
    supabase.from("booking_audit_events").select(auditFields)
      .in("target_id", ids).eq("target_type", "booking").eq("result", "success")
      .eq("action", "BOOKING_PHONE_CREATED").in("actor_role", ["frontdesk", "admin"]));
  const legacyLink = /^原預約 [0-9a-f-]{36} 拒絕後的現場／電話預約$/;
  const createdEvents = creations.filter((event) =>
    event.metadata?.source === "phone" && (typeof event.metadata?.durationMinutes === "number"
      || legacyLink.test(String(candidates.get(String(event.target_id))?.admin_note || ""))));
  if (!createdEvents.length) return new Set();

  const rejections = await readBatches([...new Set(createdEvents.map((event) => String(event.created_at)))], (times) =>
    supabase.from("booking_audit_events").select(auditFields)
      .in("created_at", times).eq("target_type", "booking").eq("result", "success")
      .eq("action", "BOOKING_REJECTED").in("actor_role", ["frontdesk", "admin"])
      .eq("metadata->>rejectionReason", "unrecorded_phone_booking"));
  const rejectedEvents = rejections.filter((event) => auditUuid.test(String(event.target_id)));
  if (!rejectedEvents.length) return new Set();

  const originals = await readBatches([...new Set(rejectedEvents.map((event) => String(event.target_id)))], (ids) =>
    supabase.from("bookings").select("id,status,rejection_reason,rejected_by,rejected_at,booking_date").in("id", ids));
  const originalsById = new Map(originals.map((original) => [String(original.id), original]));
  const matched = new Map<string, Set<string>>();
  const auditKey = (event: any) => JSON.stringify([event.created_at, event.actor_role, event.actor_line_user_id]);
  const rejectedByAudit = new Map<string, any[]>();
  for (const rejected of rejectedEvents) {
    const key = auditKey(rejected);
    const events = rejectedByAudit.get(key) || [];
    events.push(rejected);
    rejectedByAudit.set(key, events);
  }
  for (const created of createdEvents) {
    const id = String(created.target_id);
    const row = candidates.get(id);
    if (!row) continue;
    for (const rejected of rejectedByAudit.get(auditKey(created)) || []) {
      const original = originalsById.get(String(rejected.target_id));
      if (!original || original.status !== "rejected" || original.rejection_reason !== "unrecorded_phone_booking"
        || !original.rejected_at || original.booking_date !== row.booking_date || String(original.id) === id
        || original.rejected_by !== rejected.actor_line_user_id) continue;
      if (typeof created.metadata?.durationMinutes !== "number"
        && row.admin_note !== `原預約 ${original.id} 拒絕後的現場／電話預約`) continue;
      const origins = matched.get(id) || new Set<string>();
      origins.add(String(original.id));
      matched.set(id, origins);
    }
  }
  return new Set([...matched].filter(([, origins]) => origins.size === 1).map(([id]) => id));
}

// Date-scoped export, independent of the capped operational bootstrap. Keep
// the returned fields narrower than a booking detail or contact response.
export async function adminDayBookingCopy(
  supabase: SupabaseClient, rawDate: unknown,
  mapDatabaseError: (error: unknown) => Error,
  makeError: (status: number, code: string, message: string) => Error,
): Promise<Record<string, unknown>> {
  const date = typeof rawDate === "string" ? rawDate : "";
  if (!validBookingCopyDate(date)) {
    throw makeError(400, "INVALID_DATE", "請選擇正確的預約日期。");
  }
  const tomorrow = new Date(date + "T00:00:00Z");
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  const next = date === "9999-12-31" ? "10000-01-01" : tomorrow.toISOString().slice(0, 10);
  const columns = "id,booking_date,start_at,end_at,status,party_size,member_id,service_recipient_member_id,request_id," +
    "contact_source,contact_surname,contact_salutation,contact_phone,cancellation_requested_at,cancellation_reviewed_at," +
    "members!bookings_member_id_fkey(display_name,surname,salutation,phone),recipient:members!bookings_service_recipient_member_id_fkey(salutation),booking_technicians(name)," +
    "booking_items(service_title,quantity),booking_participants(position,gender,booking_technicians(name),booking_participant_items(service_title,quantity))";
  const rows = await readCompleteBookingDay(async (from: number, to: number) => {
    const result = await supabase.from("bookings").select(columns, { count: "exact" })
      .in("status", ["pending", "confirmed", "completed"])
      .lt("start_at", next + "T00:00:00").gt("end_at", date + "T00:00:00")
      .order("start_at", { ascending: true }).order("id", { ascending: true }).range(from, to);
    if (result.error) throw mapDatabaseError(result.error);
    return result;
  }, () => makeError(409, "BOOKING_DAY_COPY_INCOMPLETE", "無法確認當日預約已完整載入，請重新讀取再複製。"));
  const replacements = await verifiedFrontdeskReplacements(supabase, rows, mapDatabaseError);
  const nameText = (value: unknown, max: number) => typeof value === "string" ? value.trim().slice(0, max) : "";
  const serviceLabels = (items: any[]) => (items || []).map((item: any) => {
    const service = nameText(item?.service_title, 120);
    return service && item.quantity > 1 ? service + " × " + Number(item.quantity) : service;
  }).filter(Boolean);
  const bookings = rows.map(row => {
    const replacement = replacements.has(String(row.id));
    const fromMember = (row.contact_source || "member") === "member";
    const { firstParticipantGender } = adminBookingPersonGender(row);
    const bookingPersonSalutation = nameText(row.contact_salutation, 10).toLowerCase()
      || (fromMember ? nameText(row.members?.salutation, 10).toLowerCase() : "");
    const gender = bookingPersonSalutation === "mr" ? "male" : bookingPersonSalutation === "ms" ? "female" : "";
    const surname = nameText(row.contact_surname, 80) || (fromMember ? nameText(row.members?.surname, 80) : "");
    const title = bookingPersonSalutation === "mr" ? "先生" : bookingPersonSalutation === "ms" ? "小姐" : "";
    const names = (row.booking_participants || []).map((member: any) => nameText(member?.booking_technicians?.name, 80)).filter(Boolean);
    const fallback = nameText(row.booking_technicians?.name, 80);
    const contact = surname ? surname + title : nameText(row.members?.display_name, 100);
    const phone = replacement ? "" : formatBookingPhone(nameText(row.contact_phone, 30)
      || (fromMember ? nameText(row.members?.phone, 30) : ""));
    return {
      startAt: localTimestamp(row.start_at).replace("T", " ").slice(0, 16),
      endAt: localTimestamp(row.end_at).replace("T", " ").slice(0, 16),
      name: replacement ? "櫃檯人員預約" : contact || (!row.member_id ? "電話預約" : "會員"),
      phone,
      gender: replacement ? "" : gender,
      status: row.cancellation_requested_at && !row.cancellation_reviewed_at && row.status !== "completed" ? "cancellation_requested" : row.status,
      partySize: Math.max(1, Number(row.party_size || 1)),
      technicianNames: [...new Set(names.length ? names : fallback ? [fallback] : [])],
      services: serviceLabels(row.booking_items),
      participants: (row.booking_participants || []).map((person: any) => ({
        position: Number(person.position),
        gender: nameText(person.gender, 12) || (Number(person.position) === 1 ? firstParticipantGender : ""),
        services: serviceLabels(person.booking_participant_items),
        technicianName: nameText(person.booking_technicians?.name, 80),
      })),
    };
  });
  return { date, bookings };
}
