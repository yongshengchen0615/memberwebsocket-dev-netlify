import "../../../booking-copy-text.js";
import { adminBookingPersonGender } from "../_shared/booking-person-gender.mjs";
export const withCancellationHeader = (text:string):string =>
  (globalThis as any).BookingCopyText.withCancellationHeader(text);
export const withFrontdeskLink = (text:string, route:string, business:string):string =>
  (globalThis as any).BookingCopyText.withFrontdeskLink(text,route,business);
export async function frontdeskRouteForStore(db:any,business:string):Promise<string> {
  try {
    const result=await db.rpc('platform_booking_copy_frontdesk');
    if(result.error||typeof result.data?.frontdeskCopyRoute!=='string'||result.data.appendFrontdeskCopyLink!==true)return '';
    return (globalThis as any).BookingCopyText.frontdeskRouteForStore(result.data,business);
  } catch { return ''; }
}
const STORE = '00000000-0000-4000-8000-000000000010';
export async function loadAdminCopyText(db: any, bookingId: string): Promise<{copyText:string;status:string}> {
  const [booking, participants] = await Promise.all([
    db.from('bookings').select('id,status,booking_date,start_at,end_at,start_time,end_time,contact_source,contact_surname,contact_salutation,contact_phone,service_recipient_member_id,admin_note,technician_id,booking_technicians(name),members!bookings_member_id_fkey(surname,salutation,phone),recipient:members!bookings_service_recipient_member_id_fkey(salutation)').eq('id',bookingId).single(),
    db.from('booking_participants').select('id,position,gender,technician_id,member_note,booking_technicians(name)').eq('booking_id',bookingId).order('position',{ascending:true}),
  ]);
  if(booking.error || !booking.data || participants.error) throw new Error('BOOKING_COPY_UNAVAILABLE');
  const b=booking.data, people=participants.data || [], ids=people.map((p:any)=>p.id);
  const source=ids.length ? await db.from('booking_participant_items').select('participant_id,service_id,service_title,quantity').in('participant_id',ids).order('created_at',{ascending:true})
    : await db.from('booking_items').select('service_id,service_title,quantity').eq('booking_id',bookingId).order('created_at',{ascending:true});
  if(source.error) throw new Error('BOOKING_COPY_UNAVAILABLE');
  const items=(source.data || []).filter((x:any)=>x.service_id!==STORE);
  const mapItem=(x:any)=>({serviceTitle:x.service_title,quantity:x.quantity});
  const {firstParticipantGender}=adminBookingPersonGender(b);
  const legacyFemaleOnsite=ids.length===0&&firstParticipantGender==='female'&&!b.technician_id&&!b.booking_technicians?.name;
  const femaleOnsite=new Set(people.filter((p:any)=>p.gender==='female'&&!p.technician_id&&!p.booking_technicians?.name).map((p:any)=>p.id));
  const onsiteServices=[...new Set(items.filter((item:any)=>(legacyFemaleOnsite||femaleOnsite.has(item.participant_id))&&item.service_id).map((item:any)=>item.service_id))];
  let restricted=new Set<string>();
  if(onsiteServices.length){
    const rules=await db.from('booking_services').select('id,female_requires_female_technician').in('id',onsiteServices);
    if(rules.error)throw new Error('BOOKING_COPY_UNAVAILABLE');
    restricted=new Set((rules.data||[]).filter((row:any)=>row.female_requires_female_technician===true).map((row:any)=>String(row.id)));
  }
  const femaleRequired=new Set(items.filter((item:any)=>femaleOnsite.has(item.participant_id)&&restricted.has(String(item.service_id))).map((item:any)=>item.participant_id));
  const group=ids.length ? people.map((p:any)=>({position:Number(p.position),gender:p.gender,technicianName:p.booking_technicians?.name || (femaleRequired.has(p.id)?'現場安排女技師':'現場安排'),memberNote:p.member_note || '',items:items.filter((x:any)=>x.participant_id===p.id).map(mapItem)}))
    : [{technicianName:b.booking_technicians?.name || (legacyFemaleOnsite&&restricted.size?'現場安排女技師':'現場安排'),items:items.map(mapItem)}];
  const fallback=(b.contact_source || 'member')==='member' ? b.members || {} : {};
  const surname=String(b.contact_surname || fallback.surname || '').trim();
  const salutation=b.contact_salutation || fallback.salutation;
  const label=salutation==='mr' ? '先生' : salutation==='ms' ? '小姐' : '';
  const format=(globalThis as any).BookingCopyText.formatClipboard;
  return {status:b.status,copyText:format({bookingDate:b.booking_date,startAt:b.start_at,endAt:b.end_at,startTime:b.start_time,endTime:b.end_time,
    name:surname && label ? surname+label : '未取得預約人資料',phone:b.contact_phone || fallback.phone || '—',partySize:group.length,firstParticipantGender,participants:group,adminNote:b.admin_note||''})};
}
// Only verified worker context may supply the merchant and its admin LIFF.
export function adminBookingCopyUri(bookingId: string, liffId: string, business: string, mode: "copy" | "copy-cancelled" | "copy-cancel-requested" = "copy"): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(bookingId) ||
      !/^[0-9]{10}-[A-Za-z0-9_-]{1,160}$/.test(liffId) ||
      !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business) || business.length > 40) return '';
  return 'https://liff.line.me/' + liffId + '?' +
    new URLSearchParams({business,bookingId,bookingAction:mode});
}

export function isAdminNewBooking(job: {channel:string; booking_id?:string; event_key?:string}): boolean {
  return job.channel === 'admin' && Boolean(job.booking_id) && job.event_key === job.booking_id + ':created';
}

export type MemberCancellationCopyMode = 'requested' | 'cancelled';

type AdminBookingEvent = {channel:string;booking_id?:string;event_key?:string};
const memberLineId = /^U[0-9a-f]{32}$/;
// The outbox event keys use the trigger-assigned booking updated_at (now()),
// not the actual cancellation/request wall clock (which may be later).
// Normalize SQL and REST timestamp spellings, retaining SQL microseconds.
function bookingVersion(value:unknown):string|null {
  const stamp=String(value||'').trim(), ms=Date.parse(stamp);
  if(!Number.isFinite(ms))return null;
  const fraction=stamp.match(/\.(\d{1,6})(?:Z|[+-]\d{2}(?::?\d{2})?)$/i)?.[1]||'';
  return ms+':'+fraction.padEnd(6,'0').slice(3);
}
function cancellationEvent(job:AdminBookingEvent): {mode:MemberCancellationCopyMode;version:string} | null {
  if(job.channel!=='admin'||!job.booking_id)return null;
  const key=String(job.event_key||'');
  for(const mode of ['requested','cancelled'] as const){
    const prefix=job.booking_id+(mode==='requested'?':cancellation_requested:':':cancelled:');
    if(!key.startsWith(prefix))continue;
    const version=bookingVersion(key.slice(prefix.length));
    if(version)return {mode,version};
  }
  return null;
}
export function adminMemberCancellationCopyEventMatches(job:AdminBookingEvent, mode?:MemberCancellationCopyMode): boolean {
  return Boolean(mode && cancellationEvent(job)?.mode===mode);
}

// Invoked only on the independently verified administrator delivery route.
// This lookup does not broaden recipients or change the notice.
export async function loadAdminMemberCancellationCopyMode(db:any,job:AdminBookingEvent):Promise<MemberCancellationCopyMode|null>{
  const event=cancellationEvent(job);
  if(!event)return null;
  const {data:row,error}=await db.from('bookings')
    .select('status,updated_at,cancellation_requested_at,cancellation_requested_by,cancellation_reviewed_at,cancellation_decision,cancelled_at,members!bookings_member_id_fkey(line_user_id)')
    .eq('id',job.booking_id).maybeSingle();
  if(error||!row)return null;
  const member=Array.isArray(row.members)?row.members[0]:row.members;
  if(bookingVersion(row.updated_at)!==event.version||
    !memberLineId.test(member?.line_user_id||'')||row.cancellation_requested_by!==member.line_user_id||
    !bookingVersion(row.cancellation_requested_at))return null;
  if(event.mode==='cancelled')return row.status==='cancelled'&&row.cancellation_decision==='approved'&&
    row.cancellation_reviewed_at&&row.cancelled_at?'cancelled':null;
  return ['pending','confirmed'].includes(row.status)&&!row.cancellation_reviewed_at?'requested':null;
}
