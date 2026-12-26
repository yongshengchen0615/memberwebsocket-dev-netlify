const {test}=require('node:test');
const assert=require('node:assert/strict');
const implementation=()=>import('../supabase/functions/_shared/booking-roster-slot-plan.mjs');
const noon=Date.parse('2027-01-06T12:00:00Z');
test('named primary is required and explicit assignments cannot be changed',async()=>{
 const {assignBookingRoster}=await implementation();
 const tech=[{id:'A'},{id:'B'}], participants=[{technicianId:'B',durationMinutes:30},{durationMinutes:60}];
 const options={available:()=>true,eligible:()=>true,primaryId:'A',requirePrimary:true};
 assert.equal(assignBookingRoster(participants,tech,noon,options),null);
 assert.deepEqual(assignBookingRoster([{...participants[0],technicianId:'A'},participants[1]],tech,noon,options),['A',null]);
 assert.equal(assignBookingRoster(participants,tech,noon,{...options,requirePrimary:false,available:id=>id!=='B'}),null);
});
test('onsite positions do not consult or consume even a one-person roster',async()=>{
 const {assignBookingRoster}=await implementation();
 const parts=[{durationMinutes:30},{durationMinutes:60}];
 const tech=[{id:'A'}];
 const options={available:()=>{throw Error('unassigned must not read capacity');},
  eligible:()=>{throw Error('unassigned must not check roster');}};
 assert.deepEqual(assignBookingRoster(parts,tech,noon,options),[null,null]);
 assert.deepEqual(assignBookingRoster(parts,[],noon,options),[null,null]);
 const named={...parts[0],technicianId:'A'};
 const open={available:()=>true,eligible:()=>true};
 assert.deepEqual(assignBookingRoster([named,...parts],tech,noon,open),['A',null,null]);
 assert.equal(assignBookingRoster([named,named],tech,noon,open),null);
});
test('independent shifts keep gaps closed and overnight starts appear on the actual calendar date',async()=>{
 const {rosterShiftStarts}=await implementation();
 const shifts=[{workStartTime:'19:30',workEndTime:'01:00'},{workStartTime:'09:30',workEndTime:'10:30'}];
 const times=rosterShiftStarts(shifts,'2027-01-06',30).map(t=>new Date(t).toISOString().slice(11,16));
 assert.deepEqual(times,['00:00','00:30','09:30','10:00','19:30','20:00','20:30','21:00','21:30','22:00','22:30','23:00','23:30']);
 assert.deepEqual(rosterShiftStarts(shifts,'2027-02-31',30),[]);
});

test('gated Edge preview uses civil-date starts and honors the shopwide phone fence without an unassigned technician buffer',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04';
 const shifts=[
  {technicianId:'night',workStartTime:'19:00',workEndTime:'02:00'},
  {technicianId:'evening',workStartTime:'19:00',workEndTime:'22:00'},
 ];
 const phone=[
  {id:'p',start_at:date+'T20:00:00',end_at:date+'T21:00:00',roster_civil_date:false},
  {id:'roster-phone',start_at:date+'T19:00:00',end_at:date+'T20:00:00',roster_civil_date:true},
 ];
 const client={
  rpc:async()=>({data:{schedules:shifts,vacations:[]}}),
  from:()=>{
   const q={data:[]};let legacy=false;
   for(const k of ['select','gte','lte','in','limit'])q[k]=()=>q;
   q.like=()=>{q.data=legacy?phone.filter(row=>!row.roster_civil_date):phone;return q;};
   q.eq=(key,value)=>{
    if(key==='roster_civil_date'&&value===false){legacy=true;q.data=q.data.filter(row=>!row.roster_civil_date);}
    return q;
   };
   return q;
  },
 };
 const participant={durationMinutes:60,services:[{}]};
 const g={cfg:{require_primary_technician:false,slot_interval_minutes:30},duration:60,staffParticipants:[participant],
  activeTechnicians:[{id:'night'},{id:'evening'}]};
 const starts=async(input,buffer)=>[...await readBookingRosterSlots(client,input,date,'',buffer,30,Error,Error)].map(s=>s.startTime);
 const single=await starts(g,0);
 assert.ok(single.includes('00:00')&&single.includes('19:00')&&single.includes('21:00'));
 assert.ok(!single.includes('10:00')&&!single.includes('19:30')&&!single.includes('20:00'));
 const buffered=await starts({...g,staffParticipants:[participant,participant]},10);
 assert.ok(buffered.includes('00:00')&&buffered.includes('19:00')&&buffered.includes('21:00'));
 assert.ok(!buffered.includes('19:30')&&!buffered.includes('20:00'));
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

test('roster slot preview requires the primary clock only when the primary is required',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04';
 const shifts=[{technicianId:'A',workStartTime:'01:00',workEndTime:'03:00'},
  {technicianId:'B',workStartTime:'03:00',workEndTime:'05:00'}];
 const vacations=[];
 const client={rpc:async()=>({data:{schedules:shifts,vacations}}),
  from:()=>{const q={data:[]};for(const k of ['select','gte','lte','in','eq','limit','like'])q[k]=()=>q;return q;}};
 const cfg={require_primary_technician:false,slot_interval_minutes:30};
 const options={cfg,duration:40,activeTechnicians:[{id:'A'},{id:'B'}]};
 const starts=async(technicianId,clockPrimary='',required=false)=>(await readBookingRosterSlots(client,{...options,
  cfg:{...cfg,primary_technician_id:clockPrimary,require_primary_technician:required},primaryId:clockPrimary,
  staffParticipants:[{durationMinutes:30,technicianId,services:[{}]}]},date,'',0,30,Error,Error)).map(x=>x.startTime);
 assert.deepEqual(await starts('A'),['01:00','01:30','02:00','02:30']);
 assert.deepEqual(await starts('B'),['03:00','03:30','04:00']);
 assert.deepEqual(await starts(null,'A'),['01:00','01:30','02:00','02:30','03:00','03:30','04:00']);
 assert.deepEqual(await starts('A','A'),['01:00','01:30','02:00','02:30']);
 assert.deepEqual(await starts('B','A'),['03:00','03:30','04:00']);
 assert.deepEqual(await starts('A','A',true),['01:00','01:30','02:00']);
 assert.deepEqual(await starts('B','A',true),[]);
 shifts[1].workStartTime='03:30';
 assert.deepEqual(await starts('A'),['01:00','01:30','02:00'],'uncovered gap must not be bridged');
 shifts[1].workStartTime='02:00';
 const startsWithB=['02:00','02:30','03:00','03:30','04:00'];
 assert.deepEqual(await starts('B','A'),startsWithB);
 vacations.push({technicianId:'A',startDate:date,endDate:date});
 assert.deepEqual(await starts('B','A'),startsWithB,'optional primary taking leave cannot block the other shift');
 assert.deepEqual(await starts('A','A',true),[]);
});

test('resolved technician buffers apply to each chosen candidate and the full phone overlap period',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04',ts=time=>date+'T'+time+':00';
 const shifts=[
  {technicianId:'A',workStartTime:'08:00',workEndTime:'17:00',bookingBufferMinutes:0},
  {technicianId:'B',workStartTime:'08:00',workEndTime:'17:00',bookingBufferMinutes:45},
  {technicianId:'C',workStartTime:'08:00',workEndTime:'17:00',bookingBufferMinutes:null},
 ];
 let phone=[{id:'phone',start_at:ts('09:00'),end_at:ts('10:00')}], reads=[];
 const reservations=[
  {booking_id:'current-A',technician_id:'A',start_at:ts('13:00'),end_at:ts('14:00')},
  {booking_id:'current-B',technician_id:'B',start_at:ts('13:00'),end_at:ts('14:00')},
 ];
 const client={rpc:async()=>({data:{schedules:shifts,vacations:[]}}),
  from:table=>{
   const q={data:table==='bookings'?[]:reservations};
   for(const k of ['select','in','eq','limit'])q[k]=()=>q;
   for(const k of ['gte','lte'])q[k]=(...args)=>{reads.push(args);return q;};
   q.like=()=>{q.data=phone;return q;};return q;
  }};
 const participant=technicianId=>({durationMinutes:30,technicianId,services:[{}]});
 const starts=async(...ids)=>(await readBookingRosterSlots(client,{
  cfg:{require_primary_technician:false,slot_interval_minutes:30},duration:60,
  staffParticipants:ids.map(participant),activeTechnicians:shifts.map(s=>({id:s.technicianId})),
 },date,'',30,30,Error,Error)).map(s=>s.startTime);
 assert.ok((await starts('A')).includes('10:00'),'explicit zero overrides the inherited phone gap');
 assert.ok(!(await starts('B')).includes('10:30'),'B’s explicit phone gap is 45 minutes');
 assert.ok((await starts('C')).includes('10:30'),'null C buffer uses 30-minute merchant gap');
 assert.ok(!(await starts('A','B')).includes('10:30'),'all chosen technicians must clear shopwide telephone gap');
 assert.ok((await starts(null)).includes('10:00'),'onsite neither chooses A nor applies any worker’s gap');
 phone=[];
 assert.ok((await starts('A')).includes('14:00'),'A can follow their own reservation immediately');
 assert.ok(!(await starts('B')).includes('14:30') && (await starts('B')).includes('15:00'));
 assert.ok(reads.some(([,d])=>d==='2098-02-02')&&reads.some(([,d])=>d==='2098-02-06'),
  'parallel queries cover neighboring date offsets for explicit technician buffers');
});

test('member slot reads offer onsite even with fully occupied staff, but named requests still conflict',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04',ts=time=>date+'T'+time+':00';
 const phone=[{id:'phone',start_at:ts('11:00'),end_at:ts('12:00')}];
 const staff=[{booking_id:'named',technician_id:'A',start_at:ts('10:00'),end_at:ts('10:30')}];
 const reads=[];
 const client={rpc:async()=>({data:{schedules:[{technicianId:'A',workStartTime:'09:00',workEndTime:'13:00'}],vacations:[]}}),
  from:table=>{reads.push(table);const q={data:table==='bookings'?[]:staff};
   for(const k of ['select','gte','lte','in','eq','limit'])q[k]=()=>q;
   q.like=()=>{q.data=phone;return q;};return q;}};
 const onsite={durationMinutes:30,gender:'female',services:[{female_requires_female_technician:true}]};
 const named={...onsite,technicianId:'A'};
 const starts=async(parts,excluded='')=>(await readBookingRosterSlots(client,{
  cfg:{require_primary_technician:false,slot_interval_minutes:30},duration:30,
  staffParticipants:parts,activeTechnicians:[{id:'A',gender:'female'}],
 },date,excluded,0,30,class extends Error{constructor(_status,code){super(code);}},Error)).map(s=>s.startTime);
 const allOnsite=await starts([onsite,onsite,onsite]);
 assert.deepEqual(reads,['bookings'],'onsite only needs shopwide occupancy, not roster reservations');
 assert.ok(allOnsite.includes('10:00')&&!allOnsite.includes('11:00')&&allOnsite.includes('12:00'));
 assert.ok(!(await starts([onsite,named])).includes('10:00'));
 assert.ok((await starts([onsite,named])).includes('10:30'));
 assert.ok((await starts([onsite,named],'named')).includes('10:00'));
 await assert.rejects(starts([{...onsite,gender:''}]),/BOOKING_PARTICIPANT_GENDER_REQUIRED/);
});

test('each shift overrun is bounded and only extends an appointment begun before nominal closing',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const {buildTechnicianAvailability,technicianPolicyMinutes}=await import('../supabase/functions/_shared/technician-availability.mjs');
 const date='2098-02-04',base=Date.parse(date+'T00:00:00Z'),clock=n=>base+n*60_000;
 const shifts=[
  {technicianId:'A',workStartTime:'09:00',workEndTime:'10:00',earlyBookingMinutes:30,maxEndOverrunMinutes:30},
  {technicianId:'B',workStartTime:'09:00',workEndTime:'10:00',maxEndOverrunMinutes:0},
  {technicianId:'N',workStartTime:'22:00',workEndTime:'02:00',maxEndOverrunMinutes:60},
 ];
 const data={schedules:shifts,vacations:[]};
 const available=buildTechnicianAvailability(data,{requireShift:true});
 assert.equal(available('A',{start:clock(570),end:clock(630)}),true);
 assert.equal(available('A',{start:clock(600),end:clock(630)}),false);
 assert.equal(available('N',{start:clock(90),end:clock(180)}),true,'previous overnight extension works before actual close');
 assert.equal(available('N',{start:clock(120),end:clock(180)}),false);
 assert.equal(buildTechnicianAvailability(data)('A',{start:clock(570),end:clock(630)}),false,'legacy reading ignores roster-only overrun');
 assert.equal(buildTechnicianAvailability(data)('A',{start:clock(510),end:clock(540)}),false,'legacy reading ignores previously saved early opening');
 assert.equal(available('A',{start:clock(510),end:clock(540)}),true,'roster reading can still use the same early preference');
 assert.equal(technicianPolicyMinutes(-1,20,120),0);
 assert.equal(technicianPolicyMinutes(181),180);
 assert.equal(technicianPolicyMinutes(180,20,120),120);
 assert.equal(technicianPolicyMinutes(undefined,20,120),20);
 const client={rpc:async()=>({data}),
  from:()=>{const q={data:[]};for(const k of ['select','gte','lte','in','eq','limit','like'])q[k]=()=>q;return q;}};
 const starts=async(technicianId,primary='',duration=60)=>(await readBookingRosterSlots(client,{
  cfg:{require_primary_technician:false,primary_technician_id:primary,slot_interval_minutes:30,max_end_overrun_minutes:180},
  duration,staffParticipants:[{durationMinutes:duration-10,technicianId,services:[{}]}],activeTechnicians:shifts.map(s=>({id:s.technicianId})),
 },date,'',0,30,Error,Error)).map(s=>s.startTime);
 assert.ok((await starts('A','A')).includes('09:30'),'optional primary overrun applies to the full group range');
 assert.ok(!(await starts('B','A')).includes('09:30'),'actual assignee must also fit their own overrun');
 assert.ok((await starts('A')).includes('09:30'),'no-primary common opening coverage can extend a started booking');
 assert.ok(!(await starts('A')).includes('10:00'),'candidate starts never originate after nominal close');
 assert.ok((await starts('N')).includes('01:30')&&!(await starts('N')).includes('02:00'));
 shifts[0].maxEndOverrunMinutes=null;
 assert.ok(!(await starts('A','A')).includes('09:30'),'missing roster overrun never inherits previously unused merchant allowance');
 data.vacations.push({technicianId:'N',startDate:'2098-02-05',endDate:'2098-02-05'});
 assert.ok(!(await starts('N')).includes('23:30'),'overruns never consume leave dates');
});

test('AC505-058 real slot preview uses selected second exclusive clock and retains occupancy guards',async()=>{
 const {readBookingRosterSlots}=await import('../supabase/functions/_shared/booking-roster-slots.ts');
 const date='2098-02-04',ts=time=>date+'T'+time+':00';
 const A='10000000-0000-4000-8000-000000000001',B='10000000-0000-4000-8000-000000000002',C='10000000-0000-4000-8000-000000000003';
 const shifts=[{technicianId:B,workStartTime:'22:00',workEndTime:'02:00'},{technicianId:C,workStartTime:'22:00',workEndTime:'02:00'}];
 const phone=[{id:'phone',start_at:ts('22:30'),end_at:ts('23:00')}];
 const reserved=[{booking_id:'held',technician_id:B,start_at:ts('00:00'),end_at:ts('00:45')}];
 const calls=[];
 const client={rpc:async(name,args)=>{calls.push([name,args]);return {data:{schedules:shifts,vacations:[]}};},
  from:table=>{const q={data:table==='booking_participant_reservations'?reserved:[]};for(const k of ['select','gte','lte','eq','limit','in'])q[k]=()=>q;
   q.like=()=>{q.data=phone;return q;};return q;}};
 const person=(id,gender='male')=>({durationMinutes:30,technicianId:id,gender,services:[{female_requires_female_technician:true}]});
 const cfg={require_primary_technician:true,primary_technician_id:A,primary_technician_ids:[A,B],slot_interval_minutes:30};
 const g={cfg,primaryId:B,duration:40,staffParticipants:[person(B,'female'),person(C)],activeTechnicians:[{id:B,gender:'female'},{id:C,gender:'male'}]};
 const starts=async(input)=>(await readBookingRosterSlots(client,input,date,'',0,30,Error,Error)).map(s=>s.startTime);
 const v=await starts(g);
 assert.ok(v.includes('01:00')&&v.includes('23:00'),'B owns actual overnight and evening slots');
 assert.ok(!v.includes('00:30')&&!v.includes('22:00')&&!v.includes('22:30'),'named hold and shopwide phone fence remain');
 assert.deepEqual(calls[0],['platform_technician_booking_availability',{p_technician_ids:[B,C],p_date:date}]);
 assert.deepEqual(await starts({...g,staffParticipants:[person(C),person(B,'female')]}),[],'companion B does not satisfy the selected first member');
 assert.deepEqual(await starts({...g,cfg:{...cfg,primary_technician_ids:undefined}}),[],'legacy required scalar does not silently widen');
});
