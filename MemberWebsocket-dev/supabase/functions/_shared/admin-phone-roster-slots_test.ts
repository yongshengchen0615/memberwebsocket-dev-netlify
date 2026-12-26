import { readBookingRosterSlots } from "./booking-roster-slots.ts";
import { adminPhoneRosterSlotPolicy, normalizeAdminPhoneRosterPeople } from "./admin-phone-roster.mjs";

const a="00000000-0000-4000-8000-000000000001", b="00000000-0000-4000-8000-000000000002";
const c="00000000-0000-4000-8000-000000000003", svc="00000000-0000-4000-8000-000000000004";
function equal(actual:unknown,expected:unknown):void {
  if(JSON.stringify(actual)!==JSON.stringify(expected)) throw Error("expected "+JSON.stringify(expected)+" got "+JSON.stringify(actual));
}
class SlotError extends Error {
  constructor(_status:number,_code:string,message:string) {super(message);}
}
Deno.test("AC505-074 actual shared roster quote uses manual alternate B clock; member-first path stays strict",async()=>{
  const requested=[{gender:"male",technicianId:c,items:[{serviceId:svc,quantity:1}]},
    {gender:"female",technicianId:b,items:[{serviceId:svc,quantity:1}]}];
  const settings={primary_technician_id:a,primary_technician_ids:[a,b],require_primary_technician:true,slot_interval_minutes:30};
  const parsed=normalizeAdminPhoneRosterPeople(requested,{primary:a,primaryIds:[a,b],required:true,max:2,salutation:"mr"});
  if("code" in parsed)throw Error(parsed.code);
  const staffParticipants=parsed.participants.map((person:any)=>({...person,durationMinutes:30,
    services:[{id:svc,female_requires_female_technician:true}]}));
  const activeTechnicians=[{id:a,gender:"male"},{id:b,gender:"female"},{id:c,gender:"male"}];
  const shifts=[{technicianId:a,workStartTime:"09:00",workEndTime:"12:00"},
    {technicianId:b,workStartTime:"18:00",workEndTime:"23:00"},
    {technicianId:c,workStartTime:"18:00",workEndTime:"23:00"}];
  const supabase:any={
    async rpc(name:string,args:any){
      equal(name,"platform_technician_booking_availability");
      equal(args.p_technician_ids,[a,b,c]);
      return {data:{schedules:shifts,vacations:[]},error:null};
    },
    from(){
      const query:any={};
      for(const name of ["select","gte","lte","in","eq","like"])query[name]=()=>query;
      query.limit=async()=>({data:[],error:null});
      return query;
    }
  };
  const date="2099-01-05",policy=adminPhoneRosterSlotPolicy(settings,parsed.participants);
  const common={staffParticipants,activeTechnicians,duration:40};
  const read=(g:any)=>readBookingRosterSlots(supabase,g,date,"",0,30,SlotError,(error:any)=>new Error(String(error)));
  const slots=await read({...common,cfg:policy.cfg,primaryId:policy.primaryId});
  equal(slots[0]?.startTime,"18:00");
  if(slots.some(row=>String(row.startTime)<"18:00"))throw Error("scalar A clock leaked into admin quote");
  equal(await read({...common,cfg:settings,primaryId:b}),[]); // member first C cannot satisfy configured B second
  equal(settings.primary_technician_ids,[a,b]);
  equal(await read({...common,activeTechnicians:activeTechnicians.map(row=>row.id===b?{...row,gender:"male"}:row),
    cfg:policy.cfg,primaryId:policy.primaryId}),[]); // female-restricted service remains authoritative
});
