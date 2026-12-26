const {test}=require('node:test'),assert=require('node:assert/strict');
const {stripTypeScriptTypes}=require('node:module'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.resolve(__dirname,'../supabase/functions/booking-calendar-api/index.ts'),'utf8').replace(/^import .*\n/gm,'');
const result={
 booking_settings:{data:{min_advance_days:2,max_advance_days:30,work_start_time:'09:00',work_end_time:'20:00',booking_notice:'提示'},error:null},
 calendar_items:{data:[{calendar_item_id:'C-1',title:'休假',description:'',starts_on:'2026-12-12',ends_on:'2026-12-12'}],error:null},
 bookings:{data:[{booking_date:'2026-12-13',status:'pending',start_time:'10:00',end_time:'11:00',start_at:'2026-12-13',end_at:'2026-12-13'},{booking_date:'2026-12-14',status:'completed',start_time:'08:00',end_time:'09:00'},{booking_date:'2026-12-15',status:'no_show',start_time:'10:00',end_time:'11:00'}],error:null},
};
test('booking calendar starts all independent scoped reads before waiting for settings',async()=>{
 const read=[],filters=[];let letSettingsComplete;
 const hold=new Promise(r=>{letSettingsComplete=r;});
 const db={rpc:function(name,args){read.push(name);
   if(name==='platform_member_booking_technician_closed_dates')return Promise.resolve({data:{primaryDates:[],allDates:['2026-12-10']},error:null});
   assert.equal(args.p_member_id,'real-member');return Promise.resolve({data:{minOnlineBookingDays:3,maxOnlineBookingDays:12},error:null});},
  from(table){
   read.push(table);let rows=result[table].data;const q={select(columns){if(table==='bookings')filters.push([table,'select',columns]);return q;},eq(...args){filters.push([table,...args]);return q;},in(field,values){filters.push([table,field,values]);if(table==='bookings')rows=rows.filter(row=>values.includes(row[field]));return q;},lt(){return q;},gte(){return q;},
    range(){return q;},or(expression){if(table==='bookings'){filters.push([table,'or',expression]);rows=rows.filter(row=>!row.cancellation_requested_at||row.cancellation_reviewed_at);}return q;},order(){return q;},limit(){return q;},
    maybeSingle(){return table==='booking_settings'?hold.then(()=>result[table]):Promise.resolve(result[table]);},
    then(a,b){return Promise.resolve({...result[table],data:rows}).then(a,b);}};
   return q;
  }};
 const ctx={bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,activeMemberBookingQuery:require('../supabase/functions/_shared/member-active-bookings.mjs').activeMemberBookingQuery,Intl,Date,serveBusiness(){},currentBusinessDate:()=> '2026-12-01'};
 vm.createContext(ctx);vm.runInContext(stripTypeScriptTypes(source),ctx);
 ctx.taipeiDate=()=> '2026-12-01';
 const pending=ctx.loadCalendar(db,'2026-12','real-member');
 try{
  for(let i=0;i<12;i++)await Promise.resolve();
  assert.deepEqual([...read].sort(),['booking_settings','bookings','calendar_items','member_booking_tier_privileges','platform_member_booking_technician_closed_dates'].sort());
 }finally{letSettingsComplete();}
 const data=await pending;
 assert.ok(read.includes('platform_member_booking_technician_closed_dates'));
 assert.equal(data.earliestBookingDate,'2026-12-04');
 assert.equal(data.latestBookingDate,'2026-12-13');
 assert.deepEqual(Array.from(data.allTechnicianLeaveDates),['2026-12-10']);
 assert.equal(data.holidays[0].title,'休假');
 assert.deepEqual(Array.from(data.occupiedDates, row=>row.date),['2026-12-13','2026-12-15']);
 assert.equal(data.occupiedDates[0].intervals[0].status,'pending','member calendar retains each active booking status');
 assert.equal(data.occupiedDates[1].intervals[0].status,'no_show');
 assert.deepEqual(filters.find(x=>x[0]==='bookings'&&x[1]==='select'),['bookings','select','booking_date,start_time,end_time,start_at,end_at,status,no_show_at'],'original minimal projection plus status');
 assert.deepEqual(Array.from(data.recordDates),['2026-12-13','2026-12-15']);
 assert.deepEqual(filters.find(x=>x[0]==='bookings'&&x[1]==='status'),['bookings','status',['pending','confirmed','no_show']]);
 assert.deepEqual(filters.find(x=>x[0]==='bookings'&&x[1]==='or'),['bookings','or','cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null']);
 assert.ok(filters.some(x=>x[0]==='bookings'&&x[1]==='member_id'&&x[2]==='real-member'));
});

test('staff leave calendar remains a separately authorized minimal projection for one month', async () => {
 const reads=[];
 let handler;
 const ctx={bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,Date,Intl,Request,Response,serveBusiness:(_name,handle)=>{handler=handle;},
  createClient:()=>db,businessEnv:(name)=>name==='ALLOWED_ORIGINS'?'https://client.test':'synthetic',
  readJsonObject:req=>req.json(),resolveUserTestIdentity:async()=>null,TestModeAuthError:class extends Error{}};
 vm.createContext(ctx);vm.runInContext(stripTypeScriptTypes(source),ctx);
 ctx.taipeiDate=()=> '2026-12-01';
 let joined=true,authorized=true,failed=false;
 const db={rpc:async(name,args)=>{
  reads.push([name,JSON.parse(JSON.stringify(args))]);
  return {error:failed?Error('synthetic private error'):null,data:{available:{
   '2026-12-02':[' 林技師 ', '林技師', {applicant:'private'}], '2026-12-03':[], '2026-12-99':['invalid'], '2027-01-01':['other month'],
  },leave:[
   {technicianId:'private-id',displayName:' 王技師 ',startDate:'2026-11-29',endDate:'2027-01-01',reason:'不要外洩'},
   {displayName:'不合法日期',startDate:'2026-12-99',endDate:'2026-12-99'},
   {displayName:'其他月',startDate:'2027-01-01',endDate:'2027-01-04'},
   {displayName:'',startDate:'2026-12-01',endDate:'2026-12-01'},
  ]}};
 }};
 ctx.verifyLineIdToken=async()=>{if(!authorized)throw new ctx.testApiError(401,'AUTH_INVALID','身分無效');return{lineUserId:'user'};};
 ctx.consumeRateLimit=async()=>{};
 ctx.requireJoinedMember=async()=>{if(!joined)throw new ctx.testApiError(403,'MEMBERSHIP_REQUIRED','須先加入會員');return{id:'member'};};
 vm.runInContext('globalThis.testApiError=ApiError',ctx);
 const call=month=>handler(new Request('https://edge.test',{method:'POST',headers:{Origin:'https://client.test'},body:JSON.stringify({
  action:'user.booking.calendar',view:'technician-leave',idToken:'synthetic',month,
  p_tenant_id:'forged',startDate:'2000-01-01',endDate:'2200-12-31',
 })}));
 joined=false;
 assert.equal((await call('2026-12')).status,403);
 authorized=false;joined=true;
 assert.equal((await call('2026-12')).status,401);
 assert.equal(reads.length,0,'no leave read before verified membership');
 authorized=true;
 let result=await call('2026-12');
 assert.equal(result.status,200);
 assert.deepEqual(await result.json(),{ok:true,data:{month:'2026-12',technicianLeave:[],bookableTechniciansByDate:{'2026-12-02':['林技師']}}});
 assert.deepEqual(reads,[['platform_member_booking_date_technicians',{
  p_start_date:'2026-12-01',p_end_date:'2026-12-31',p_member_id:'member',
 }]],'ignore caller-supplied tenant and range');
 const overnight=await call('2026-11');
 assert.equal(overnight.status,200);
 assert.deepEqual(reads.at(-1)[1],{p_start_date:'2026-11-30',p_end_date:'2026-11-30',p_member_id:'member'},
  'an overnight business day may still be in the previous calendar month');
 assert.deepEqual((await (await call('2026-10')).json()).data,{month:'2026-10',technicianLeave:[]});
 assert.equal(reads.length,2,'historical months do not read private staff data');
 failed=true;
 result=await call('2026-12');
 assert.equal(result.status,503);
 assert.equal((await result.json()).error.code,'TECHNICIAN_LEAVE_UNAVAILABLE');
});

test('primary and collective leave block only scoped days and never reveal staff identity',async()=>{
 const context={bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,Date,Intl,serveBusiness(){},currentBusinessDate:()=> '2026-12-01',
  activeMemberBookingQuery:require('../supabase/functions/_shared/member-active-bookings.mjs').activeMemberBookingQuery};
 vm.createContext(context);vm.runInContext(stripTypeScriptTypes(source),context);
 context.taipeiDate=()=> '2026-12-01';
 const calls=[];let required=false;let unavailable=false;
 const db={
  from(table){
   const data=table==='booking_settings'?{...result.booking_settings.data,require_primary_technician:required}:[];
   const q={maybeSingle:()=>Promise.resolve({data}),then:(a,b)=>Promise.resolve({data}).then(a,b)};
   for(const key of ['select','eq','in','lt','gte','or','order','limit','range'])q[key]=()=>q;
   return q;
  },
  rpc:async(name,params)=>{
   if(name==='member_booking_tier_privileges')return{data:{}};
   calls.push([name,JSON.parse(JSON.stringify(params))]);
   return unavailable?{error:Error('synthetic')}:{data:{
    primaryDates:required?['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-05','2026-12-99','2027-01-01']:[],
    allDates:required?[]:['2026-12-09','2026-12-09','2026-12-31','2026-12-99'],
    technicianId:'private-identity',reason:'private-note',
   }};
  },
 };
 const optional=await context.loadCalendar(db,'2026-12','joined-member');
 assert.deepEqual(Array.from(optional.primaryTechnicianLeaveDates),[]);
 assert.deepEqual(Array.from(optional.allTechnicianLeaveDates),['2026-12-09','2026-12-31']);
 assert.equal(calls.length,1,'optional mode has one parallel closure lookup');
 assert.doesNotMatch(JSON.stringify(optional),/private/);
 required=true;
 const mandatory=await context.loadCalendar(db,'2026-12','joined-member');
 assert.deepEqual(calls,[['platform_member_booking_technician_closed_dates',{p_start_date:'2026-12-01',p_end_date:'2026-12-31',p_member_id:'joined-member'}],
  ['platform_member_booking_technician_closed_dates',{p_start_date:'2026-12-01',p_end_date:'2026-12-31',p_member_id:'joined-member'}]]);
 assert.deepEqual(Array.from(mandatory.primaryTechnicianLeaveDates),['2026-12-01','2026-12-02','2026-12-03','2026-12-05']);
 assert.doesNotMatch(JSON.stringify(mandatory),/technicianId|displayName|private/);
 unavailable=true;
 await assert.rejects(context.loadCalendar(db,'2026-12','joined-member'),error=>error.code==='TECHNICIAN_LEAVE_UNAVAILABLE');
});

test('pending capacity projection matches the write guard without exposing other members or querying for an unlimited merchant', async () => {
 const ctx={bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,Date,Intl,serveBusiness(){}};
 vm.createContext(ctx);vm.runInContext(stripTypeScriptTypes(source),ctx);
 const calls=[];
 const rows=[
  {member_id:'member-a',status:'pending',booking_date:'2027-01-31',start_time:'10:00',end_time:'11:00',cancellation_requested_at:'2026-12-02'},
  {member_id:'member-a',status:'pending',booking_date:'2027-01-31',start_time:'12:00',end_time:'13:00'},
  {member_id:'member-a',status:'confirmed',booking_date:'2027-01-15',start_time:'16:00',end_time:'17:00'},
  {member_id:'member-a',status:'confirmed',booking_date:'2027-01-12',cancellation_requested_at:'2026-12-02'},
  {member_id:'member-b',status:'pending',booking_date:'2026-12-15'},
 ];
 let readFailure=false;
 const db={from(table){
  calls.push(['table',table]);let scoped=rows,limit=Infinity,fields='',from=0;
  const q={select(value){fields=value;calls.push(['select',fields]);return q;},eq(key,value){
   calls.push(['eq',key,value]);scoped=scoped.filter(row=>row[key]===value);return q;},
   in(key,values){calls.push(['in',key,Array.from(values)]);scoped=scoped.filter(row=>values.includes(row[key]));return q;},or(expression){calls.push(['or',expression]);scoped=scoped.filter(row=>row.status==='pending'||!row.cancellation_requested_at||row.cancellation_reviewed_at);return q;},order(){return q;},range(first,last){from=first;limit=last+1;return q;},limit(value){limit=value;return q;},then(a,b){return Promise.resolve(readFailure?{error:Error('fixture')}:
    {data:scoped.slice(from,limit).map(row=>Object.fromEntries(fields.split(',').map(key=>[key,row[key]])))}).then(a,b);}};
  return q;
 }};
 const run=async(member,limit)=>JSON.parse(JSON.stringify(await ctx.loadMemberPendingBookingGate(db,member,limit)));
 assert.deepEqual(await run('member-a',0),{blocked:false,limit:0,recordDates:[]});
 assert.equal(calls.length,0);
 const capped=await run('member-a',2);
 assert.equal(capped.blocked,true);assert.equal(capped.limit,2);
 assert.deepEqual(capped.recordDates,['2027-01-15','2027-01-31']);
 assert.deepEqual(capped.records.map(row=>[row.date,row.status,row.startTime,row.endTime]),[
  ['2027-01-31','pending','10:00','11:00'],['2027-01-31','pending','12:00','13:00'],['2027-01-15','confirmed','16:00','17:00']]);
 assert.doesNotMatch(JSON.stringify(capped),/member_id|member-b|cancellation_requested_at/);
 assert.deepEqual(calls.slice(0,4),[['table','bookings'],['select','booking_date'],['eq','member_id','member-a'],['eq','status','pending']]);
 assert.deepEqual(calls.slice(4),[['table','bookings'],['select','booking_date,status,start_time,end_time,start_at,end_at,no_show_at'],['eq','member_id','member-a'],['in','status',['pending','confirmed']],['or','status.eq.pending,cancellation_requested_at.is.null,cancellation_reviewed_at.not.is.null']]);
 const priorCalls=calls.length;
 assert.deepEqual(await run('member-a',3),{blocked:false,limit:3,recordDates:[]});
 assert.equal(calls.length-priorCalls,4,'non-capped path performs no extra history query');
 assert.deepEqual(await run('member-b',2),{blocked:false,limit:2,recordDates:[]});
 assert.equal((await run('member-a',1)).blocked,true);
 rows[0].status='cancelled';
 assert.deepEqual(await run('member-a',2),{blocked:false,limit:2,recordDates:[]});
 readFailure=true;
 await assert.rejects(run('member-a',1),error=>error.code==='PENDING_BOOKING_LIMIT_UNAVAILABLE');
});

test('restricted calendar hides days without assigned on-duty staff and never returns a forbidden name or id',async()=>{
 const policy=require('../supabase/functions/_shared/member-booking-technician-policy.mjs');
 const a='10000000-0000-4000-8000-000000000001', b='10000000-0000-4000-8000-000000000002';
 const ctx={...policy,bookingHorizonEnd:require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate,Date,Intl,serveBusiness(){},
  currentBusinessDate:()=> '2026-12-01',activeMemberBookingQuery:require('../supabase/functions/_shared/member-active-bookings.mjs').activeMemberBookingQuery};
 vm.createContext(ctx);vm.runInContext(stripTypeScriptTypes(source),ctx);ctx.taipeiDate=()=> '2026-12-01';
 let required=false;
 const calls=[];
 const roster={leave:[],available:{'2026-12-01':['10'],'2026-12-02':['20 SECRET']},
  working:{'2026-12-01':['10'],'2026-12-02':['20 SECRET']},
  workingIds:{'2026-12-01':[a],'2026-12-02':[b]},selectable:{'2026-12-01':[a],'2026-12-02':[b]}};
 const db={from(table){
   const data=table==='booking_settings'?{...result.booking_settings.data,require_primary_technician:required,primary_technician_id:b}:[];
   const q={maybeSingle:()=>Promise.resolve({data}),then:(x,y)=>Promise.resolve({data}).then(x,y)};
   for(const key of ['select','eq','in','lt','gte','or','order','limit','range'])q[key]=()=>q;return q;
 },rpc:async(name,args)=>{calls.push([name,args]);return {data:name==='platform_member_booking_date_technicians'||name==='platform_member_optional_booking_date_technicians'?roster:name==='member_booking_tier_privileges'?{}:{primaryDates:name==='platform_member_booking_technician_closed_dates'&&required?['2026-12-01']:[],allDates:[]}}}};
 const allowed=new Set([a]);
 const data=await ctx.loadCalendar(db,'2026-12','verified',allowed);
 assert.ok(!data.allTechnicianLeaveDates.includes('2026-12-01'));
 assert.ok(data.allTechnicianLeaveDates.includes('2026-12-02'));
 assert.ok(data.memberTechnicianRoster,'the restricted first calendar reuses its authorized roster projection');
 assert.doesNotMatch(JSON.stringify(data.memberTechnicianRoster),/20 SECRET|10000000-0000-4000-8000-000000000002/);
 const names=await ctx.loadTechnicianLeave(db,'2026-12',allowed);
 assert.doesNotMatch(JSON.stringify(names),/20 SECRET|10000000-0000-4000-8000-000000000002/);
 assert.deepEqual(Array.from(names.workingTechnicianIdsByDate['2026-12-01']),[a]);
 required=true;
 const blocked=await ctx.loadCalendar(db,'2026-12','verified',allowed);
 assert.ok(blocked.allTechnicianLeaveDates.includes('2026-12-01'));
 calls.length=0;
 const memberOptedOut=await ctx.loadCalendar(db,'2026-12','verified',allowed,true);
 assert.ok(!memberOptedOut.allTechnicianLeaveDates.includes('2026-12-01'));
 assert.ok(!memberOptedOut.primaryTechnicianLeaveDates.includes('2026-12-01'));
 assert.ok(memberOptedOut.allTechnicianLeaveDates.includes('2026-12-02'));
 const memberSpecific=calls.filter(([name])=>name.startsWith('platform_member_optional_booking_'));
 assert.deepEqual(memberSpecific.map(([name])=>name).sort(),['platform_member_optional_booking_closed_dates','platform_member_optional_booking_date_technicians']);
 assert.ok(memberSpecific.every(([,args])=>args.p_member_id==='verified'));
 assert.doesNotMatch(JSON.stringify(memberOptedOut.memberTechnicianRoster),/20 SECRET/);
 const unrestrictedOptOut=await ctx.loadCalendar(db,'2026-12','verified',null,true);
 assert.ok(!unrestrictedOptOut.allTechnicianLeaveDates.includes('2026-12-03'),'legacy unrestricted unknown roster is not affirmative closure');

});

test('AC505-055 scoped calendar routing keeps verified member ID and ignores caller tenant',()=>{
 const runtime=fs.readFileSync(path.resolve(__dirname,'../supabase/functions/_shared/business-runtime.ts'),'utf8');
 const start=runtime.indexOf("if(name==='platform_member_optional_booking_closed_dates'");
 const end=runtime.indexOf("if(name==='platform_booking_legacy_closures'",start);
 assert.ok(start>=0&&end>start);
 const routed=new Function('name','params','current','control',runtime.slice(start,end));
 const invoke=(name,params)=>routed(name,params,{id:'verified-shop'},()=>({rpc:(rpc,args)=>({rpc,args})}));
 for(const name of ['platform_member_booking_technician_closed_dates','platform_member_booking_date_technicians']){
  const params={p_tenant_id:'forged-shop',p_member_id:'verified-member',p_start_date:'2026-12-01',p_end_date:'2026-12-31'};
  assert.deepEqual(invoke(name,params),{rpc:name,args:{p_tenant_id:'verified-shop',p_member_id:'verified-member',p_start_date:params.p_start_date,p_end_date:params.p_end_date}});
  assert.equal(Object.hasOwn(invoke(name,{p_start_date:params.p_start_date,p_end_date:params.p_end_date}).args,'p_member_id'),false,'cached caller keeps legacy argument shape');
 }
});
