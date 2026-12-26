import { groupDetails } from "./admin-booking-group-details.ts";

const a="00000000-0000-4000-8000-000000000001", b="00000000-0000-4000-8000-000000000002", c="00000000-0000-4000-8000-000000000003";
const bid="00000000-0000-4000-8000-000000000004", p1="00000000-0000-4000-8000-000000000005", p2="00000000-0000-4000-8000-000000000006", svc="00000000-0000-4000-8000-000000000007";
function equal(actual:unknown,expected:unknown):void {
 if(JSON.stringify(actual)!==JSON.stringify(expected))throw Error("expected "+JSON.stringify(expected)+" got "+JSON.stringify(actual));
}
Deno.test("AC505-089 ordinary admin actual group projection marks selected alternate B and preserves normal companion read",async()=>{
 const settings:Record<string,unknown>={primary_technician_id:a,primary_technician_ids:[a,b]};
 const data:Record<string,unknown>={
  booking_services:{duration_minutes:10},
  booking_participants:[
   {id:p1,booking_id:bid,position:1,technician_id:c,gender:"male",member_note:"owner",companion_selected:false,booking_technicians:{name:"C"}},
   {id:p2,booking_id:bid,position:2,technician_id:b,gender:"female",member_note:"friend",companion_selected:true,
    friend:{display_name:"合成好友"},booking_technicians:{name:"B"}}
  ],
  bookings:[{id:bid,recipient:null}],
  booking_participant_items:[{participant_id:p1,service_id:svc,service_title:"QA",unit_duration_minutes:30,unit_price_amount:100,quantity:1},
   {participant_id:p2,service_id:svc,service_title:"QA",unit_duration_minutes:60,unit_price_amount:200,quantity:1}]
 };
 const result={position:2,name:"合成好友",eligible:true};
 const client:any={
  from(table:string){
   let projection="";
   const query:any={
    select(columns:string){projection=columns;return query;},
    eq(){return query;},in(){return query;},order(){return query;},
    single(){return Promise.resolve({data:Object.fromEntries(projection.split(",").map(column=>[column,settings[column]])),error:null});},
    maybeSingle(){return Promise.resolve({data:data[table],error:null});},
    then(resolve:any,reject:any){return Promise.resolve({data:data[table],error:null}).then(resolve,reject);}
   };
   return query;
  },
  async rpc(name:string,args:any){equal(name,"booking_companion_primary_preview");equal(args.p_booking_ids,[bid]);return {data:{[bid]:result},error:null};}
 };
 const output=await groupDetails(client,{bookingIds:[bid]},(_status,_code,message)=>Error(message));
 equal(output.primaryTechnicianId,a);
 equal((output as any).primaryTechnicianIds,[a,b]);
 equal(output.bookingGroups[bid].participants.map((p:any)=>[p.technicianId,p.isPrimaryTechnician]),[[c,false],[b,true]]);
 equal(output.bookingGroups[bid].normalRewardFriend,result);
 equal(output.bookingGroups[bid].totalAmount,300);
 equal(output.bookingGroups[bid].totalDurationMinutes,70);
 equal(output.bookingGroups[bid].primaryTechnicianIds,[a,b]);
 delete settings.primary_technician_ids;
 settings.primary_technician_id=b;
 const legacy=await groupDetails(client,{bookingIds:[bid]},(_status,_code,message)=>Error(message));
 equal(legacy.primaryTechnicianIds,[b]);
 equal(legacy.bookingGroups[bid].participants.map((p:any)=>[p.technicianId,p.isPrimaryTechnician]),[[c,false],[b,true]]);
});
