import { readLineReplyMemberNotices } from './line-reply-member-notice-records.mjs';
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2.57.0';
import { adminBookingContactClient } from './admin-booking-contact.ts';
import { groupDetails } from './admin-booking-group-details.ts';
import { verifiedFrontdeskReplacements } from './admin-booking-day-copy.ts';

type Input = { bookingId:string; expectedUpdatedAt:string };
type CreateError = (status:number,code:string,message:string)=>Error;
const storedId = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function verifiedLegacyCopy(row:any,bookingId:string) {
  if (row?.id!==bookingId||typeof row.technician_id!=='string'||!storedId.test(row.technician_id)
    ||typeof row.booking_technicians?.name!=='string'||!row.booking_technicians.name.trim()
    ||!Array.isArray(row.booking_items)||!row.booking_items.length||row.booking_items.length>20) return undefined;
  const items=[];
  for(const item of row.booking_items){
    if(typeof item?.service_id!=='string'||!storedId.test(item.service_id)
      ||typeof item.service_title!=='string'||!item.service_title.trim()
      ||!Number.isInteger(item.quantity)||item.quantity<1||item.quantity>2) return undefined;
    items.push({serviceId:item.service_id,serviceTitle:item.service_title,quantity:item.quantity});
  }
  return [{position:1,technicianName:row.booking_technicians.name,items}];
}

export async function adminBookingRecordDetail(supabase:SupabaseClient,input:Input,createError:CreateError) {
  const {bookingId,expectedUpdatedAt}=input;
  function versionError() { return createError(409,'BOOKING_CONFLICT','預約資料已更新或不存在，請重新讀取清單。'); }
  function readError() { return createError(503,'DATABASE_ERROR','暫時無法取得預約明細，請重新讀取。'); }

  // The version is compared by the database, preserving microseconds and SQL's
  // timestamp semantics. The browser never supplies a tenant, member or schema.
  const row=await supabase.from('bookings')
    .select('id,request_id,updated_at,member_id,service_recipient_member_id,booking_date,admin_note,party_size,confirmed_by,confirmed_at')
    .eq('id',bookingId).eq('updated_at',expectedUpdatedAt).maybeSingle();
  if (row.error) throw readError();
  if (!row.data) throw versionError();

  const replacements=await verifiedFrontdeskReplacements(supabase,[row.data],readError);
  const omitted=replacements.has(bookingId);
  const groupPromise=groupDetails(supabase,{bookingIds:[bookingId]},createError);
  const contactPromise=omitted ? null : supabase.from('bookings').select(
    'id,service_recipient_member_id,contact_source,contact_surname,contact_salutation,contact_phone,'+
    'members!bookings_member_id_fkey(surname,salutation,phone),recipient:members!bookings_service_recipient_member_id_fkey(salutation)',
  ).eq('id',bookingId).eq('updated_at',expectedUpdatedAt).maybeSingle();
  const [details,contact]=await Promise.all([groupPromise,contactPromise]);
  if(contact?.error) throw readError();
  if(!omitted&&!contact?.data) throw versionError();

  const group=details.bookingGroups[bookingId];
  if (!group || !Array.isArray(group.participants)) throw readError();
  // Some single-person bookings predate participant rows. Only check the
  // original stored items and named assignment after both scope and version
  // match. Never promote this copy-only projection to canonical attendees.
  let legacyCopyParticipants;
  if(!omitted&&row.data.party_size===1&&group.participants.length===0){
    const legacy=await supabase.from('bookings')
      .select('id,technician_id,booking_technicians(name),booking_items(service_id,service_title,quantity)')
      .eq('id',bookingId).eq('updated_at',expectedUpdatedAt).maybeSingle();
    if(legacy.error) throw readError();
    if(!legacy.data) throw versionError();
    legacyCopyParticipants=verifiedLegacyCopy(legacy.data,bookingId);
  }

  const notices=row.data.confirmed_by==='system:line-quoted-reply'&&row.data.confirmed_at
    ? (await readLineReplyMemberNotices(supabase,[bookingId])).get(bookingId) : undefined;
  const current=await supabase.from('bookings').select('id')
    .eq('id',bookingId).eq('updated_at',expectedUpdatedAt).maybeSingle();
  if(current.error) throw readError();
  if(!current.data) throw versionError();

  if(omitted) {
    // This is a capacity placeholder, not a customer appointment.
    group.serviceRecipientMemberCode='';
    group.serviceRecipientName='';
  }
  return {
    bookingId,updatedAt:row.data.updated_at,partySize:Math.max(1,Number(row.data.party_size||1)),frontdeskReplacement:omitted,
    contact:omitted?null:adminBookingContactClient(contact?.data),
    group,
    ...(notices?.length?{lineReplyMemberNotices:notices}:{}),
    ...(legacyCopyParticipants?{legacyCopyParticipants}:{}),
  };
}
