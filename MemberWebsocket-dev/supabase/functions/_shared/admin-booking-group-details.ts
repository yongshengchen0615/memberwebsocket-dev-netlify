import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.0';

const STORE_SERVICE_ID = "00000000-0000-4000-8000-000000000010";
const asText = (value: unknown, max = 1000) => String(value ?? "").trim().slice(0, max);
const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

function itemClient(row: any) {
  const quantity = Math.max(1, Number(row.quantity || 1));
  const unitDurationMinutes = Math.max(0, Number(row.unit_duration_minutes || 0));
  const unitPriceAmount = Math.max(0, Number(row.unit_price_amount || 0));
  return {
    serviceId: String(row.service_id || ""),
    serviceTitle: String(row.service_title || "預約項目"),
    unitDurationMinutes,
    unitPriceAmount,
    quantity,
    subtotalMinutes: unitDurationMinutes * quantity,
    subtotalAmount: unitPriceAmount * quantity,
  };
}

export async function groupDetails(
  supabase: SupabaseClient,
  body: Record<string, any>,
  createError: (status:number,code:string,message:string)=>Error,
): Promise<{bookingGroups:Record<string,any>; primaryTechnicianId?:string; primaryTechnicianIds?:string[]; storeServiceMinutes?:number}> {
  const rawIds = Array.isArray(body.bookingIds) ? body.bookingIds : [];
  const bookingIds = [...new Set(rawIds.map((id) => asText(id, 60)).filter(Boolean))];
  if (!bookingIds.length) return { bookingGroups: {} };
  if (bookingIds.length > 250 || bookingIds.some((id) => !isUuid(id))) {
    throw createError(400, "INVALID_BOOKING_IDS", "預約識別資料格式不正確。");
  }

  const [settingsResult, storeResult, participantsResult,recipientResult] = await Promise.all([
    supabase.from("booking_settings").select("primary_technician_id,primary_technician_ids").eq("id", 1).single(),
    supabase.from("booking_services").select("duration_minutes").eq("id", STORE_SERVICE_ID).maybeSingle(),
    supabase.from("booking_participants")
      .select("id,booking_id,position,technician_id,gender,member_note,companion_selected,friend:members!booking_participants_friend_member_id_fkey(display_name),booking_technicians(name)")
      .in("booking_id", bookingIds)
      .order("position", { ascending: true }),
    supabase.from("bookings").select("id,recipient:members!bookings_service_recipient_member_id_fkey(member_code,display_name)").in("id",bookingIds),
  ]);
  if (settingsResult.error || participantsResult.error || recipientResult.error) throw createError(500, "DATABASE_ERROR", "無法讀取多人預約資料。");
  if (storeResult.error) throw createError(500, "DATABASE_ERROR", "無法讀取店內服務時間。");

  const primaryTechnicianId = String(settingsResult.data?.primary_technician_id || "");
  const primaryTechnicianIds = Array.isArray(settingsResult.data?.primary_technician_ids)
    ? [...new Set<string>(settingsResult.data.primary_technician_ids.filter((id:unknown)=>typeof id==="string"&&isUuid(id)))]
    : primaryTechnicianId ? [primaryTechnicianId] : [];
  const activityExclusiveIds = new Set(primaryTechnicianIds);
  const storeServiceMinutes = Math.max(0, Number(storeResult.data?.duration_minutes || 0));
  const participants = participantsResult.data || [];
  const companionPreview = bookingIds.length===1 && participants.some((p:any)=>p.companion_selected===true)
    ? await supabase.rpc("booking_companion_primary_preview",{p_booking_ids:bookingIds}) : {data:{},error:null};
  if(companionPreview.error)throw createError(500,"DATABASE_ERROR","無法確認同行好友的獎勵資格。");
  const participantIds = participants.map((row: any) => String(row.id));
  let itemRows: any[] = [];
  if (participantIds.length) {
    const itemResult = await supabase.from("booking_participant_items")
      .select("participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity")
      .in("participant_id", participantIds)
      .order("created_at", { ascending: true });
    if (itemResult.error) throw createError(500, "DATABASE_ERROR", "無法讀取多人預約項目。");
    itemRows = itemResult.data || [];
  }

  const itemsByParticipant = new Map<string, any[]>();
  for (const row of itemRows) {
    const key = String(row.participant_id || "");
    const list = itemsByParticipant.get(key) || [];
    list.push(itemClient(row));
    itemsByParticipant.set(key, list);
  }

  const groups = new Map<string, any[]>();
  for (const row of participants as any[]) {
    const items = itemsByParticipant.get(String(row.id)) || [];
    const serviceMinutes = items.reduce((sum, item) => sum + Number(item.subtotalMinutes || 0), 0);
    const amount = items.reduce((sum, item) => sum + Number(item.subtotalAmount || 0), 0);
    const technicianId = String(row.technician_id || "");
    const list = groups.get(String(row.booking_id)) || [];
    list.push({
      position: Number(row.position || list.length + 1),
      technicianId,
      gender: String(row.gender || ""),
      memberNote: String(row.member_note || ''),
      friendName: String((row.friend as any)?.display_name || ''),
      companionSelected: row.companion_selected===true,
      technicianName: technicianId ? String((row.booking_technicians as any)?.name || "未命名技師") : "現場安排",
      isPrimaryTechnician: Boolean(technicianId && activityExclusiveIds.has(technicianId)),
      items,
      serviceMinutes,
      storeServiceMinutes,
      totalMinutes: items.length ? serviceMinutes + storeServiceMinutes : 0,
      amount,
    });
    groups.set(String(row.booking_id), list);
  }

  const recipients=new Map((recipientResult.data||[]).map((b:any)=>[b.id,b.recipient]));
  const bookingGroups: Record<string, any> = {};
  for (const bookingId of bookingIds) {
    const rows = (groups.get(bookingId) || []).sort((a, b) => a.position - b.position);
    bookingGroups[bookingId] = {
      serviceRecipientMemberCode:(recipients.get(bookingId) as any)?.member_code||"",
      serviceRecipientName:(recipients.get(bookingId) as any)?.display_name||"",
      normalRewardFriend:companionPreview.data?.[bookingId]||null,
      primaryTechnicianIds,
      partySize: rows.length,
      participants: rows,
      totalDurationMinutes: rows.reduce((max, row) => Math.max(max, Number(row.totalMinutes || 0)), 0),
      totalAmount: rows.reduce((sum, row) => sum + Number(row.amount || 0), 0),
    };
  }
  return { bookingGroups, primaryTechnicianId, primaryTechnicianIds, storeServiceMinutes };
}
