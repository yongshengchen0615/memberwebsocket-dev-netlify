import type { SupabaseClient } from './business-runtime.ts';
import { assignBookingRoster, rosterShiftStarts, rosterOpeningCoverage } from './booking-roster-slot-plan.mjs';
import { buildTechnicianAvailability, technicianPolicyMinutes } from './technician-availability.mjs';
import { bookingTechnicianViolation } from './booking-technician-eligibility.mjs';
import { clockTime, occupiedRange, localRange, slotHasPassed, timeOnBusinessDate, overlapsWithBookingBuffer, occupiedDatePaddingDays } from './booking-hours.ts';

type SlotError = new(status:number,code:string,message:string)=>Error;
function addDays(date:string, days:number) {
  const d=new Date(date+'T00:00:00Z');
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
// This read candidate is gated on the coordinated tenant write contract.
// Never expose the new clock until the database can enforce the same plan.
export async function readBookingRosterSlots(s:SupabaseClient,g:any,date:string,excluded:string,slotBufferMinutes:number,
  defaultInterval:number,ErrorType:SlotError,errorFromDb:(error:any)=>Error) {
  const ids=g.activeTechnicians.map((row:any)=>String(row.id));
  if (!ids.length) return [];
  const primaryRequired=g.cfg.require_primary_technician!==false;
  const multipleExclusive=Array.isArray(g.cfg.primary_technician_ids)&&g.cfg.primary_technician_ids.length>1;
  const selectedFirst=String(g.staffParticipants[0]?.technicianId||'');
  // The request's normalized first participant already passed membership,
  // designation and gender rules; never let a companion own that clock.
  if(primaryRequired&&multipleExclusive&&(!g.cfg.primary_technician_ids.includes(selectedFirst)||g.primaryId!==selectedFirst||!ids.includes(selectedFirst)))return [];
  const primaryClock=primaryRequired?(multipleExclusive?selectedFirst:String(g.cfg.primary_technician_id||'')):'';
  for (const participant of g.staffParticipants) {
    if (participant.technicianId) continue;
    const violation=bookingTechnicianViolation(participant,null,participant.services);
    if (violation) throw new ErrorType(409,violation.code,violation.message);
  }
  const namedIds=[...new Set<string>(g.staffParticipants
    .map((participant:any)=>String(participant.technicianId||'')).filter(Boolean))];
  const empty=Promise.resolve({data:[],error:null});
  // We fetch schedules and occupancy in parallel. Always include the
  // adjacent booking-date offsets that a technician's 120-minute buffer
  // could reach across a civil/overnight boundary.
  const padding=occupiedDatePaddingDays(120);
  const bounds={from:addDays(date,-padding),to:addDays(date,padding)};
  const [shiftResult,individual,legacy,phone]=await Promise.all([
    s.rpc("platform_technician_booking_availability",{p_technician_ids:ids,p_date:date}),
    namedIds.length ? s.from("booking_participant_reservations").select("booking_id,technician_id,start_at,end_at")
      .gte("booking_date",bounds.from).lte("booking_date",bounds.to).in("technician_id",namedIds).eq("is_active",true).limit(1000) : empty,
    namedIds.length ? s.from("bookings").select("id,technician_id,start_at,end_at").gte("booking_date",bounds.from).lte("booking_date",bounds.to)
      .in("technician_id",namedIds).eq("party_size",1).in("status",["pending","confirmed"]).limit(1000) : empty,
    s.from("bookings").select("id,start_at,end_at").gte("booking_date",bounds.from).lte("booking_date",bounds.to)
      .like("request_id","PHONE-%").eq("roster_civil_date",false).in("status",["pending","confirmed"]).limit(1000),
  ]);
  if (shiftResult.error) throw new ErrorType(503,"TECHNICIAN_AVAILABILITY_UNAVAILABLE","暫時無法確認技師上班及休假時間，請稍後重試。");
  if (individual.error) throw errorFromDb(individual.error);
  if (legacy.error) throw errorFromDb(legacy.error);
  if (phone.error) throw errorFromDb(phone.error);
  if ([individual.data,legacy.data,phone.data].some(rows=>(rows?.length??0)>=1000))
    throw new ErrorType(503,"BOOKING_AVAILABILITY_RESULT_LIMIT","當日預約時段過多，請聯絡店家確認。");
  const phoneOccupied=(phone.data||[]).filter((row:any)=>row.id!==excluded).map(occupiedRange);
  const occupiedByTech=new Map<string,any[]>();
  const parentsByTech=new Map<string,any[]>();
  const record=(index:Map<string,any[]>,row:any)=>{
    const list=index.get(row.technician_id)||[];
    list.push(occupiedRange(row));index.set(row.technician_id,list);
  };
  for (const row of individual.data||[]) if(row.booking_id!==excluded) record(occupiedByTech,row);
  // A named one-person parent still owns its full range in the DB exclusion.
  for (const row of legacy.data||[]) if(row.id!==excluded) record(parentsByTech,row);
  const namedSingle=g.staffParticipants.length===1 ? g.staffParticipants[0].technicianId : null;
  const shiftCalendar=buildTechnicianAvailability(shiftResult.data,{requireShift:true});
  // The configured/selected technician only owns the booking clock when required.
  const source=(shiftResult.data?.schedules||[]).filter((row:any)=>!primaryClock||row.technicianId===primaryClock);
  const hasOpeningCoverage=rosterOpeningCoverage({schedules:source,vacations:shiftResult.data?.vacations},date);
  const buffers=new Map<string,number>((shiftResult.data?.schedules||[]).map((row:any)=>[
    String(row.technicianId),technicianPolicyMinutes(row.bookingBufferMinutes,slotBufferMinutes,120),
  ]));
  const out:Record<string,unknown>[]=[];
  const midnight=localRange(date,0,1).start;
  for (const start of rosterShiftStarts(source,date,Number(g.cfg.slot_interval_minutes||defaultInterval))) {
    const cursor=(start-midnight)/60_000;
    if (slotHasPassed(date,cursor) || cursor+g.duration>=2880) continue;
    const groupRange={start,end:start+g.duration*60_000};
    if (primaryClock ? !shiftCalendar(primaryClock,groupRange)
      : !hasOpeningCoverage(groupRange)) continue;
    const phoneBlockedByBuffer=new Map<number,boolean>();
    const phoneBlocked=(buffer:number)=>{
      if (!phoneBlockedByBuffer.has(buffer)) {
        phoneBlockedByBuffer.set(buffer,phoneOccupied.some(occupied=>overlapsWithBookingBuffer(groupRange,occupied,buffer)));
      }
      return phoneBlockedByBuffer.get(buffer);
    };
    // A phone record blocks the whole shop even when no worker was named.
    // The extra gap below belongs only to an explicitly chosen worker.
    if (phoneBlocked(0)) continue;
    const assigned=assignBookingRoster(g.staffParticipants,g.activeTechnicians,start,{
      primaryId:g.primaryId,requirePrimary:primaryRequired,
      eligible:(p:any,t:any)=>!bookingTechnicianViolation({...p,technicianId:t.id},t,p.services),
      available:(id:string,range:{start:number;end:number})=>{
        if (!shiftCalendar(id,range)) return false;
        const gap=buffers.get(id) ?? slotBufferMinutes;
        return !phoneBlocked(gap) &&
          !(occupiedByTech.get(id)||[]).some(occupied=>overlapsWithBookingBuffer(range,occupied,gap)) &&
          !(parentsByTech.get(id)||[]).some(occupied=>overlapsWithBookingBuffer(namedSingle===id ? groupRange : range,occupied,gap));
      },
    });
    if (!assigned) continue;
    const finish=cursor+g.duration;
    out.push({startTime:clockTime(cursor),endTime:clockTime(finish),startAt:timeOnBusinessDate(date,cursor),
      endAt:timeOnBusinessDate(date,finish),available:true});
  }
  return out;
}

