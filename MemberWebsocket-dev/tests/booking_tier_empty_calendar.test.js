'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const {stripTypeScriptTypes}=require('node:module');
const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-calendar-api/index.ts'),'utf8');
const start=source.indexOf('async function loadMemberPendingBookingGate(');
const finish=source.indexOf('\n}\n',source.indexOf('async function loadCalendar('))+2;
assert.ok(start>0&&finish>start,'read actual calendar implementation');
const occupiedStart=source.indexOf('async function loadMemberMonthTimes(');
const occupiedFinish=source.indexOf('\n}\n',occupiedStart)+2;
assert.ok(occupiedStart>0&&occupiedFinish>occupiedStart,'read actual scoped booking lookup');
const closure=source.indexOf('async function loadTechnicianClosedDates(');
const closureEnd=source.indexOf('function safeTechnicianDisplayName(',closure);
assert.ok(closure>0&&closureEnd>closure,'read actual scoped leave-date lookup and validator');
const implementation=stripTypeScriptTypes(source.slice(occupiedStart,occupiedFinish)+'\n'+source.slice(start,finish)+'\n'+source.slice(closure,source.indexOf("serveBusiness('booking-calendar-api'")));
// Execute the real calendar date helper and derive its pagination limits from
// the actual endpoint source. Do not replace the production contract with mocks.
const helperStart=source.indexOf('function nextMonthStart(');
const helperFinish=source.indexOf('\n}\n',helperStart)+2;
assert.ok(helperStart>0&&helperFinish>helperStart,'read actual next-month implementation');
const nextMonthHelper=stripTypeScriptTypes(source.slice(helperStart,helperFinish));
const limits=Object.fromEntries(['PAGE_SIZE','MAX_PAGES','HOLIDAY_LIMIT'].map(key=>{
  const match=new RegExp('const '+key+' = ([0-9]+);').exec(source);
  assert.ok(match,'real endpoint declares '+key);
  return [key,Number(match[1])];
}));
const addDays=(date,days)=>{
  const d=new Date(date+'T00:00:00Z');d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
};
class ApiError extends Error {
  constructor(status,code,message){super(message);this.status=status;this.code=code;}
}
function harness({min=13,tier=3,tierMin=null,merchant=50,monthLimit=null,holidays=[],bookings=[],tierError=false,configuration={},allowed=null,rosterProjection=null,optionalPrimary=false}={}){
  const calls=[];
  const from=(table)=>{
    calls.push(table);
    const q={
      select(){return q;},eq(){return q;},lt(){return q;},gte(){return q;},
      or(){return q;},order(){return q;},in(){return q;},
      maybeSingle(){return Promise.resolve({data:{
        min_advance_days:min,max_advance_days:merchant,max_advance_months:monthLimit,booking_notice:'預約說明',
        holiday_notice:'休假公告',out_of_range_notice:'線上範圍以外',
        work_start_time:'09:00:00',work_end_time:'19:00:00',phone_booking_number:'',...configuration
      },error:null});},
      limit(){return Promise.resolve({data:holidays,error:null});},
      range(){return Promise.resolve({data:bookings,error:null});}
    };
    return q;
  };
  const db={from,rpc(name,args){
    if(name==='platform_member_booking_date_technicians'||name==='platform_member_optional_booking_date_technicians'){
      calls.push(name);return Promise.resolve({data:rosterProjection,error:null});
    }
    if(name==='platform_member_booking_technician_closed_dates'||name==='platform_member_optional_booking_closed_dates'){
      calls.push(name);
      return Promise.resolve({data:{primaryDates:[],allDates:[]},error:null});
    }
    assert.equal(name,'member_booking_tier_privileges');
    assert.equal(args.p_member_id,'member-ci');
    return Promise.resolve(tierError?{error:{message:'failed'}}:{data:{maxOnlineBookingDays:tier,minOnlineBookingDays:tierMin},error:null});
  }};
  const fn=vm.runInNewContext(nextMonthHelper+'\n'+implementation+'\nloadCalendar',{
    activeMemberBookingQuery:require('../supabase/functions/_shared/member-active-bookings.mjs').activeMemberBookingQuery,
    bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,
    ApiError,addDays,taipeiDate:()=> '2026-11-29',currentBusinessDate:()=> '2026-11-29',
    ...limits,Intl,Date,Map,Number,String,Array,Promise,
    ...require('../supabase/functions/_shared/member-booking-technician-policy.mjs')
  });
  return {calls,load:()=>fn(db,'2026-11','member-ci',allowed,optionalPrimary)};
}
test('AC-013: empty tier window is a normal calendar response including holidays and existing bookings',async()=>{
  const holiday={calendar_item_id:'holiday-1',title:'休假',starts_on:'2026-11-30',ends_on:'2026-11-30',accent:'#abcabc'};
  const booking={booking_date:'2026-11-29',status:'confirmed',start_time:'11:00:00',end_time:'12:00:00',start_at:'2026-11-29',end_at:'2026-11-29'};
  const h=harness({min:13,tier:3,holidays:[holiday],bookings:[booking]});
  const result=await h.load();
  assert.equal(result.settings.minAdvanceDays,13);
  assert.equal(result.settings.maxAdvanceDays,3);
  assert.equal(result.earliestBookingDate,'2026-12-12');
  assert.equal(result.latestBookingDate,'2026-12-02');
  assert.ok(result.earliestBookingDate>result.latestBookingDate,'no eligible online date');
  assert.equal(result.holidays.length,1,'holiday decoration remains available');
  assert.equal(result.occupiedDates.length,1,'existing member booking still appears');
  assert.deepEqual(h.calls,['booking_settings','calendar_items','bookings','platform_member_booking_technician_closed_dates']);
});
test('AC-014: inherited and overlapping valid tier windows retain previous behavior',async()=>{
  const inherited=await harness({min:2,tier:0,merchant:30}).load();
  assert.equal(inherited.settings.maxAdvanceDays,30);
  assert.equal(inherited.earliestBookingDate,'2026-12-01');
  assert.equal(inherited.latestBookingDate,'2026-12-29');
  const eligible=await harness({min:13,tier:20,merchant:50}).load();
  assert.equal(eligible.latestBookingDate,'2026-12-19');
});
test('AC-017: null inherits, zero enables same day, positive tier lead time overrides merchant minimum',async()=>{
  const inherited=await harness({min:7,tierMin:null,tier:20}).load();
  assert.equal(inherited.settings.minAdvanceDays,7);
  const sameDay=await harness({min:7,tierMin:0,tier:20}).load();
  assert.equal(sameDay.settings.minAdvanceDays,0);
  assert.equal(sameDay.earliestBookingDate,'2026-11-29');
  const delayed=await harness({min:0,tierMin:5,tier:20}).load();
  assert.equal(delayed.settings.minAdvanceDays,5);
  assert.equal(delayed.earliestBookingDate,'2026-12-04');
});
test('AC-015: malformed settings or failed tier lookup still fail closed',async()=>{
  await assert.rejects(harness({min:-1}).load(),e=>e.code==='BOOKING_SETTINGS_INVALID'&&e.status===503);
  await assert.rejects(harness({tier:0,merchant:400}).load(),e=>e.code==='BOOKING_SETTINGS_INVALID'&&e.status===503);
  await assert.rejects(harness({tierError:true}).load(),e=>e.code==='TIER_PRIVILEGES_UNAVAILABLE'&&e.status===503);
});
test('AC-016: real booking date authorization and admin common setting checks are unchanged',()=>{
  const sql=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261129102000_tier_privileges.sql'),'utf8');
  assert.match(sql,/RAISE EXCEPTION 'BOOKING_TOO_EARLY'/);
  assert.match(sql,/RAISE EXCEPTION 'BOOKING_TOO_FAR'/);
  assert.doesNotMatch(source,/maxAdvanceDays > 0 && maxAdvanceDays < minAdvanceDays/);
});

test('calendar horizon respects merchant month cap even if a tier grants longer day limit', async()=>{
  const capped=await harness({min:0,tier:90,monthLimit:1}).load();
  assert.equal(capped.settings.maxAdvanceMonths,1);
  assert.equal(capped.latestBookingDate,'2026-12-31');
  const shorter=await harness({min:0,tier:7,monthLimit:1}).load();
  assert.equal(shorter.latestBookingDate,'2026-12-06');
});

test('AC505-052 calendar authorized second designation keeps its date available without exposing other staff',async()=>{
 const a='10000000-0000-4000-8000-000000000001',b='10000000-0000-4000-8000-000000000002',x='10000000-0000-4000-8000-000000000003';
 const date='2026-11-29',next='2026-11-30';
 const rosterProjection={leave:[],available:{[date]:['B','X'],[next]:['X']},selectable:{[date]:[b,x],[next]:[x]},working:{[date]:['B','X'],[next]:['X']},workingIds:{[date]:[b,x],[next]:[x]}};
 const configuration={primary_technician_id:a,primary_technician_ids:[a,b],require_primary_technician:true};
 const result=await harness({configuration,allowed:new Set([b]),rosterProjection}).load();
 assert.deepEqual(Array.from(result.settings.primaryTechnicianIds),[a,b]);
 assert.equal(result.settings.requirePrimaryTechnician,true);
 assert.equal(result.allTechnicianLeaveDates.includes(date),false,'any permitted designation on duty enables the date');
 assert.equal(result.allTechnicianLeaveDates.includes(next),true,'unauthorized technician never enables a date');
 assert.deepEqual(Array.from(result.memberTechnicianRoster.workingTechnicianIdsByDate[date]),[b]);
 const exempt=await harness({configuration,allowed:new Set([x]),rosterProjection,optionalPrimary:true}).load();
 assert.equal(exempt.settings.requirePrimaryTechnician,false);
 assert.equal(exempt.allTechnicianLeaveDates.includes(date),false);
 assert.equal(exempt.allTechnicianLeaveDates.includes(next),false);
});
