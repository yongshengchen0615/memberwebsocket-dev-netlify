import { readLineReplyMemberNotices } from './line-reply-member-notice-records.mjs';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.0';
import { verifiedFrontdeskReplacements } from './admin-booking-day-copy.ts';
import { localTimestamp } from './booking-hours.ts';
import { adminBookingPersonGender } from './booking-person-gender.mjs';
type Json = Record<string, unknown>;
const STORE_SERVICE_ID="00000000-0000-4000-8000-000000000010";
function asText(value:unknown,max:number){return String(value??"").trim().slice(0,max);}

export function cancellationClient(row: any): Json {
  return {
    bookingId: row.id,
    status: row.status,
    sourceStatus: row.cancellation_source_status || row.status,
    bookingDate: row.booking_date,
    startAt: row.start_at,
    endAt: row.end_at,
    startTime: String(row.start_time || "").slice(0, 5),
    endTime: String(row.end_time || "").slice(0, 5),
    cancellationRequestedAt: row.cancellation_requested_at || null,
    updatedAt: row.updated_at,
  };
}
export async function adminCancellationRecords(
  supabase: SupabaseClient,
  createError: (status:number,code:string,message:string)=>Error,
  view: 'legacy' | 'requests' | 'history' = 'legacy',
): Promise<Json> {
  let query = supabase.from("bookings").select("id,request_id,status,member_id,confirmed_by,confirmed_at,cancelled_at,cancellation_reviewed_at,cancellation_decision,booking_date,start_time,end_time,start_at,end_at,total_duration_minutes,member_note,admin_note,cancellation_source_status,cancellation_requested_at,updated_at,contact_source,contact_surname,contact_salutation,contact_phone,technician_id,party_size,members!bookings_member_id_fkey(display_name,member_code,surname,salutation,phone),booking_technicians(name),service_recipient_member_id,recipient:members!bookings_service_recipient_member_id_fkey(salutation)");
  if (view === 'history') {
    // Same rolling date floor as adminBookings, but only scan cancelled rows
    // and hydrate those rows rather than downloading the entire operations queue.
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-CA',{
      timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit',
    }).formatToParts(new Date()).map(part=>[part.type,part.value]));
    const floor=new Date(parts.year+'-'+parts.month+'-'+parts.day+'T00:00:00Z');
    floor.setUTCDate(floor.getUTCDate()-7);
    query = query.eq("status","cancelled").gte("booking_date",floor.toISOString().slice(0,10))
      .order("cancelled_at",{ascending:false,nullsFirst:false}).order("booking_date",{ascending:false})
      .order("id",{ascending:false}).limit(400);
  } else {
    query = query.in("status",["pending","confirmed"])
      .not("cancellation_requested_at","is",null).is("cancellation_reviewed_at",null);
    if (view === 'requests') {
      // Match the existing native decision contract; no snapshot / walk-in
      // details and no request whose booking state can no longer be reviewed.
      query=query.not("member_id","is",null).is("receipt_submission_id",null)
        .or("and(status.eq.pending,cancellation_source_status.eq.pending),and(status.eq.confirmed,cancellation_source_status.eq.confirmed)");
    }
    query=query.order("cancellation_requested_at",{ascending:true}).limit(250);
  }
  const result=await query;
  if (result.error) throw createError(500, "DATABASE_ERROR", "無法取得取消申請。");

  const rows = result.data || [];
  const replacements=view==='history'?await verifiedFrontdeskReplacements(supabase,rows,
    ()=>createError(500,"DATABASE_ERROR","無法確認已取消預約的櫃檯來源。")):new Set<string>();
  const notices = view==='history' ? await readLineReplyMemberNotices(supabase, rows
    .filter((row:any)=>row.confirmed_by==='system:line-quoted-reply'&&row.confirmed_at).map((row:any)=>String(row.id))) : new Map();
  const bookingIds = rows.map((row: any) => row.id);
  async function related(table:string,columns:string,key:string,ids:string[],order:string,message:string){
    if (!ids.length) return [];
    const select=(batch:string[])=>supabase.from(table).select(columns).in(key,batch).order(order,{ascending:true});
    if (view==='legacy') {
      const result=await select(ids);
      if(result.error)throw createError(500,"DATABASE_ERROR",message);
      return result.data||[];
    }
    // Keep the filter URL and response bounded. Build only two parallel read
    // streams, not one network request per booking or participant.
    const rows=[];
    for(let offset=0;offset<ids.length;offset+=40){
      const batch=ids.slice(offset,offset+40);
      for(let start=0;;start+=500){
        const result=await select(batch).order("id",{ascending:true}).range(start,start+499);
        if(result.error)throw createError(500,"DATABASE_ERROR",message);
        rows.push(...(result.data||[]));
        if((result.data||[]).length<500)break;
      }
    }
    return rows;
  }
  const [itemRows,participantRows]=await Promise.all([
    related("booking_items","booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity",
      "booking_id",bookingIds,"created_at","無法取得取消申請服務項目。"),
    related("booking_participants","id,booking_id,position,technician_id,gender,booking_technicians(name)",
      "booking_id",bookingIds,"position","無法取得取消申請預約人員。"),
  ]);
  const participantIds=participantRows.map((row:any)=>row.id);
  const participantItemRows=await related("booking_participant_items",
    "participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity",
    "participant_id",participantIds,"created_at","無法取得取消申請逐位預約項目。");

  const itemsByBooking = new Map<string, any[]>();
  for (const item of itemRows as any[]) {
    const list = itemsByBooking.get(item.booking_id) || [];
    list.push({
      serviceId: item.service_id,
      serviceTitle: item.service_title,
      unitDurationMinutes: Number(item.unit_duration_minutes || 0),
      unitPriceAmount: Number(item.unit_price_amount || 0),
      quantity: Number(item.quantity || 1),
    });
    itemsByBooking.set(item.booking_id, list);
  }

  const itemsByParticipant = new Map<string, any[]>();
  for (const item of participantItemRows as any[]) {
    const list = itemsByParticipant.get(item.participant_id) || [];
    list.push({
      serviceId: item.service_id,
      serviceTitle: item.service_title,
      unitDurationMinutes: Number(item.unit_duration_minutes || 0),
      unitPriceAmount: Number(item.unit_price_amount || 0),
      quantity: Number(item.quantity || 1),
    });
    itemsByParticipant.set(item.participant_id, list);
  }

  const participantsByBooking = new Map<string, any[]>();
  for (const participant of participantRows as any[]) {
    const list = participantsByBooking.get(participant.booking_id) || [];
    list.push({
      position: Number(participant.position || list.length + 1),
      technicianId: participant.technician_id || "",
      gender: participant.gender || "",
      technicianName: (participant.booking_technicians as any)?.name || "現場安排",
      items: itemsByParticipant.get(participant.id) || [],
    });
    participantsByBooking.set(participant.booking_id, list);
  }

  return { requests: rows.map((row: any) => {
    const member = row.members || {};
    const replacement=replacements.has(String(row.id));
    const source = asText(row.contact_source || "member", 20).toLowerCase() || "member";
    const contactSurname = asText(row.contact_surname, 40)
      || (source === "member" ? asText(member.surname, 40) : "");
    const contactSalutation = asText(row.contact_salutation, 10).toLowerCase()
      || (source === "member" ? asText(member.salutation, 10).toLowerCase() : "");
    const contactPhone = asText(row.contact_phone, 30)
      || (source === "member" ? asText(member.phone, 30) : "");
    const allItems = itemsByBooking.get(row.id) || [];
    const visibleItems = allItems.filter((item: any) => String(item.serviceId || "") !== STORE_SERVICE_ID);
    let participants = participantsByBooking.get(row.id) || [];
    if (!participants.length) {
      participants = [{
        position: 1,
        technicianId: row.technician_id || "",
        technicianName: (row.booking_technicians as any)?.name || "現場安排",
        items: visibleItems,
      }];
    }
    const totalAmount = allItems.reduce(
      (sum: number, item: any) => sum + Number(item.unitPriceAmount || 0) * Math.max(1, Number(item.quantity || 1)),
      0,
    );

    return {
      ...cancellationClient(row),
      ...(notices.get(String(row.id))?.length?{lineReplyMemberNotices:notices.get(String(row.id))}:{}),
      ...(view==='history'?{
        startAt:localTimestamp(row.start_at),endAt:localTimestamp(row.end_at),
        frontdeskReplacement:replacement,
        cancelledAt:row.cancelled_at||null,
        cancellationReviewedAt:row.cancellation_reviewed_at||null,
        cancellationDecision:row.cancellation_decision||null,
      }:{}),
      memberDisplayName: replacement ? "櫃檯人員預約" : member.display_name || "會員",
      memberCode: replacement ? "" : member.member_code || "",
      contactSource: source,
      contactSurname:replacement ? "" : contactSurname,
      contactSalutation:replacement ? "" : contactSalutation,
      recordedContactSalutation: replacement ? "" : asText(row.contact_salutation, 10).toLowerCase(),
      ...(replacement ? {bookingPersonSalutation:"",firstParticipantGender:""} : adminBookingPersonGender(row)),
      contactPhone:replacement ? "" : contactPhone,
      partySize: Math.max(1, Number(row.party_size || participants.length || 1)),
      totalDurationMinutes: Number(row.total_duration_minutes || 0),
      totalAmount,
      memberNote: row.member_note || "",
      adminNote: row.admin_note || "",
      items: visibleItems,
      participants,
    };
  }) };
}
