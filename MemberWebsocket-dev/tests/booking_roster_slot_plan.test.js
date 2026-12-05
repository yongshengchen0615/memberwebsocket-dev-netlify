const {test}=require('node:test');
const assert=require('node:assert/strict');
const implementation=()=>import('../supabase/functions/_shared/booking-roster-slot-plan.mjs');
const noon=Date.parse('2027-01-06T12:00:00Z');
test('named primary is required and explicit assignments cannot be changed',async()=>{
 const {assignBookingRoster}=await implementation();
 const tech=[{id:'A'},{id:'B'}], participants=[{technicianId:'B',durationMinutes:30},{durationMinutes:60}];
 const options={available:()=>true,eligible:()=>true,primaryId:'A',requirePrimary:true};
 assert.equal(assignBookingRoster(participants,tech,noon,options),null);
 assert.deepEqual(assignBookingRoster([{...participants[0],technicianId:'A'},participants[1]],tech,noon,options),['A','B']);
 assert.equal(assignBookingRoster(participants,tech,noon,{...options,requirePrimary:false,available:id=>id!=='B'}),null);
});
test('unnamed group matches distinct eligible technicians for each actual duration',async()=>{
 const {assignBookingRoster}=await implementation();
 const parts=[{durationMinutes:30,services:['general']},{durationMinutes:60,services:['special']}];
 const tech=[{id:'A',services:['general','special']},{id:'B',services:['general']},{id:'C',services:['special']}];
 const options={available:(id,range)=>id!=='C'&&range.end-noon<=(id==='B'?30:60)*60_000,
  eligible:(p,t)=>p.services.every(service=>t.services.includes(service))};
 assert.deepEqual(assignBookingRoster(parts,tech,noon,options),['B','A']);
 assert.equal(assignBookingRoster(parts,tech.slice(0,1),noon,options),null);
});
test('independent shifts keep gaps closed and overnight starts appear on the actual calendar date',async()=>{
 const {rosterShiftStarts}=await implementation();
 const shifts=[{workStartTime:'19:30',workEndTime:'01:00'},{workStartTime:'09:30',workEndTime:'10:30'}];
 const times=rosterShiftStarts(shifts,'2027-01-06',30).map(t=>new Date(t).toISOString().slice(11,16));
 assert.deepEqual(times,['00:00','00:30','09:30','10:00','19:30','20:00','20:30','21:00','21:30','22:00','22:30','23:00','23:30']);
 assert.deepEqual(rosterShiftStarts(shifts,'2027-02-31',30),[]);
});

test('gated Edge preview uses civil-date starts and honors unassigned phone reservations and buffer',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04';
 const shifts=[
  {technicianId:'night',workStartTime:'19:00',workEndTime:'02:00'},
  {technicianId:'evening',workStartTime:'19:00',workEndTime:'22:00'},
 ];
 const phone=[{id:'p',start_at:date+'T20:00:00',end_at:date+'T21:00:00'}];
 const client={
  rpc:async()=>({data:{schedules:shifts,vacations:[]}}),
  from:()=>{const q={data:[]};for(const k of ['select','gte','lte','in','eq','limit'])q[k]=()=>q;
    q.like=()=>{q.data=phone;return q;};return q;},
 };
 const participant={durationMinutes:60,services:[{}]};
 const g={cfg:{require_primary_technician:false,slot_interval_minutes:30},duration:60,staffParticipants:[participant],
  activeTechnicians:[{id:'night'},{id:'evening'}]};
 const starts=async(input,buffer)=>[...await readBookingRosterSlots(client,input,date,'',buffer,30,Error,Error)].map(s=>s.startTime);
 const single=await starts(g,0);
 assert.ok(single.includes('00:00')&&single.includes('19:00')&&single.includes('21:00'));
 assert.ok(!single.includes('10:00')&&!single.includes('19:30')&&!single.includes('20:00'));
 const buffered=await starts({...g,staffParticipants:[participant,participant]},10);
 assert.ok(!buffered.includes('00:00')&&!buffered.includes('19:00')&&!buffered.includes('21:00'));
 await assert.rejects(readBookingRosterSlots({...client,rpc:async()=>({error:new Error()})},
  g,date,'',0,30,class extends Error{constructor(a,code){super(code);}},Error),/TECHNICIAN_AVAILABILITY_UNAVAILABLE/);
});

test('named one-person booking cannot overlap the existing parent store-service period',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04',ts=time=>date+'T'+time+':00';
 const parent={id:'first',technician_id:'A',start_at:ts('10:00'),end_at:ts('11:30')};
 const staff={booking_id:'first',technician_id:'A',start_at:ts('10:00'),end_at:ts('11:00')};
 const client={
  rpc:async()=>({data:{schedules:[{technicianId:'A',workStartTime:'08:00',workEndTime:'17:00'}],vacations:[]}}),
  from:table=>{const q={data:table==='bookings'?[parent]:[staff]};for(const k of ['select','gte','lte','in','eq','limit'])q[k]=()=>q;
    q.like=()=>{q.data=[];return q;};return q;},
 };
 const g={cfg:{require_primary_technician:false,slot_interval_minutes:30},duration:90,
  staffParticipants:[{technicianId:'A',durationMinutes:60,services:[{}]}],activeTechnicians:[{id:'A'}]};
 const starts=async(excluded='')=>(await readBookingRosterSlots(client,g,date,excluded,0,30,Error,Error)).map(s=>s.startTime);
 const available=await starts();
 assert.ok(available.includes('08:30')&&available.includes('11:30'));
 assert.ok(!available.includes('09:00')&&!available.includes('11:00'));
 assert.ok((await starts('first')).includes('11:00'));
});

test('roster slot preview uses designated primary hours or continuous staffed hours including store time',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04';
 const shifts=[{technicianId:'A',workStartTime:'01:00',workEndTime:'03:00'},
  {technicianId:'B',workStartTime:'03:00',workEndTime:'05:00'}];
 const vacations=[];
 const client={rpc:async()=>({data:{schedules:shifts,vacations}}),
  from:()=>{const q={data:[]};for(const k of ['select','gte','lte','in','eq','limit','like'])q[k]=()=>q;return q;}};
 const cfg={require_primary_technician:false,slot_interval_minutes:30};
 const options={cfg,duration:40,activeTechnicians:[{id:'A'},{id:'B'}]};
 const starts=async(technicianId,clockPrimary='',primaryId=null)=>(await readBookingRosterSlots(client,{...options,
  cfg:{...cfg,primary_technician_id:clockPrimary},primaryId,
  staffParticipants:[{durationMinutes:30,technicianId,services:[{}]}]},date,'',0,30,Error,Error)).map(x=>x.startTime);
 assert.deepEqual(await starts('A'),['01:00','01:30','02:00','02:30']);
 assert.deepEqual(await starts('B'),['03:00','03:30','04:00']);
 assert.deepEqual(await starts(null,'A'),['01:00','01:30','02:00'],
  'the legacy single read has a designated clock but leaves assignment unspecified');
 assert.deepEqual(await starts('A','A'),['01:00','01:30','02:00']);
 assert.deepEqual(await starts('B','A'),[]);
 shifts[1].workStartTime='03:30';
 assert.deepEqual(await starts('A'),['01:00','01:30','02:00'],'uncovered gap must not be bridged');
 shifts[1].workStartTime='02:00';
 assert.deepEqual(await starts('B','A'),['02:00'],'optional primary controls the clock, not the service assignment');
 vacations.push({technicianId:'A',startDate:date,endDate:date});
 assert.deepEqual(await starts('B','A'),[]);
});
