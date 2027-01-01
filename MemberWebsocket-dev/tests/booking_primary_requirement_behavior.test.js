const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('./helpers/edge-test-fs.cjs');const path=require('node:path');const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const memberTechnicianPolicy=require('../supabase/functions/_shared/member-booking-technician-policy.mjs');
const bookingHorizonEnd=require('../supabase/functions/_shared/booking-date-horizon.mjs').latestBookingDate;
const {normalizeBookingReminder}=require('../supabase/functions/_shared/booking-reminder-preference.mjs');
const {formatBookingPhone}=require('../supabase/functions/_shared/booking-contact-phone.ts');
const {localTimestamp}=require('../supabase/functions/_shared/booking-hours.ts');
const primary='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',service='20000000-0000-4000-8000-000000000001';
const store='00000000-0000-4000-8000-000000000010',ordinary='10000000-0000-4000-8000-000000000003';
for(const slug of ['booking-group-api','booking-group-slots-api']) {
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions',slug,'index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
 const policyCode=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-technician-eligibility.mjs'),'utf8').replace(/^export /gm,'');
 const {bookingTechnicianViolation,memberOnsiteViolation}=vm.runInNewContext(policyCode+'\n({bookingTechnicianViolation,memberOnsiteViolation})');
 const handlers=vm.runInNewContext(code+'\n({normalizeGroup, slots, '+(slug==='booking-group-api'?'createBooking, updateBooking, memberBootstrap':'')+'})',{Deno:{env:{get:()=>''},serve(){}},TextEncoder,AbortSignal,bookingTechnicianViolation,memberOnsiteViolation,businessContext:()=>null,bookingHorizonEnd,normalizeBookingReminder,formatBookingPhone,localTimestamp,...memberTechnicianPolicy});
 const actual=handlers.normalizeGroup;
 const normalize=(client,body)=>slug==='booking-group-api'?actual(client,{id:'member-verified'},body):actual(client,body);
 function db(required=true,primaryId=primary,allowOnsite=undefined,restricted=false,multi=undefined) {
  const cfg={max_party_size:2,primary_technician_id:primaryId,require_primary_technician:required,...(multi===undefined?{}:{primary_technician_ids:multi}),...(allowOnsite===undefined?{}:{allow_member_onsite_female:allowOnsite,technician_hours_enabled:true})};
  return {async rpc(name,args){
    if(name==='booking_companion_friends'){assert.equal(args.p_owner,'member-verified');return {data:[],error:null};}
    assert.equal(name,'member_booking_tier_privileges');
    assert.equal(args.p_member_id,'member-verified');
    return {data:{minOnlineBookingDays:null,maxOnlineBookingDays:0},error:null};
  },from(table){
   const value=table==='booking_settings'?cfg:table==='booking_technicians'?[{id:primary,name:'10',is_active:true,gender:'male',allowed_service_ids:null},{id:other,name:'37',is_active:true,gender:'female',allowed_service_ids:null},...(multi===undefined?[]:[{id:ordinary,name:'55',is_active:true,gender:'female',allowed_service_ids:null}])]:table==='booking_service_types'?[]:[
    {id:service,is_active:true,duration_minutes:30,price_amount:100,female_requires_female_technician:restricted},{id:store,is_active:true,duration_minutes:10,price_amount:0}
   ];
   const q={select(){return q;},eq(){return q;},order(){return q;},in(){return q;},single(){return q;},then(resolve,reject){return Promise.resolve({data:value,error:null}).then(resolve,reject);}};return q;
  }};
 }
 const body=technicianId=>({requirePrimaryTechnician:false,participants:[{technicianId,gender:'male',items:[{serviceId:service,quantity:1}]}]});
 if(slug==='booking-group-api')test('AC518: preferences are annotations on the permission-filtered roster only',async()=>{
   const member={id:'member-verified',preferred_technician_ids:[primary,other],booking_allowed_technician_ids:[other,ordinary]};
   const response=await handlers.memberBootstrap(db(false,primary,true,false,[primary,other]),member,
     {view:'date-first',preferredTechnicianIds:[ordinary],booking_allowed_technician_ids:null});
   assert.deepEqual(Array.from(response.technicians,t=>[t.technicianId,t.preferred===true]),[[other,true],[ordinary,false]]);
   assert.equal(response.settings.memberTechnicianRestricted,true);
   assert.equal(response.settings.requirePrimaryTechnician,false);
   assert.equal(response.settings.preferredTechnicianIds,undefined,'no stale or unauthorized preference id dump');
 });
 if(slug==='booking-group-api')test('AC505-060 actual member create and update submit verified ownership and selected B, ignoring forged identity',async()=>{
  const member={id:'member-verified',booking_allowed_technician_ids:[other,ordinary],booking_require_primary_technician:true};
  const identity={lineUserId:'U-verified'},client=db(true,primary,true,false,[primary,other]);
  const stop=Error('stop after real writer dispatch'),calls=[],filters=[];
  const originalRpc=client.rpc.bind(client),originalFrom=client.from.bind(client);
  client.rpc=async(name,args)=>{if(name.endsWith('_benefits_reminder_v2')){calls.push([name,args]);throw stop;}return originalRpc(name,args);};
  const bookingId='40000000-0000-4000-8000-000000000001',day='2098-02-04',stamp='2098-01-01T00:00:00Z';
  client.from=table=>{if(table!=='bookings')return originalFrom(table);
   const q={select(){return q;},eq(key,value){filters.push([key,value]);return q;},
    maybeSingle(){return Promise.resolve({data:{contact_source:'member',booking_date:day,start_at:day+'T20:00:00',status:'confirmed',roster_civil_date:true},error:null});}};return q;};
  const input={...body(other),bookingDate:day,startTime:'20:00',requestId:'BOOK-505-WRITE-UI',memberId:'forged-member',tenantId:'forged-shop',primaryTechnicianId:primary};
  await assert.rejects(handlers.createBooking(client,identity,member,input),e=>e===stop);
  await assert.rejects(handlers.updateBooking(client,identity,member,{...input,bookingId,expectedUpdatedAt:stamp}),e=>e===stop);
  assert.deepEqual(calls.map(([name])=>name),['create_group_booking_with_benefits_reminder_v2','update_group_booking_with_benefits_reminder_v2']);
  for(const [,args] of calls){assert.equal(args.p_member_id,'member-verified');assert.equal(args.p_participants[0].technicianId,other);assert.equal(Object.hasOwn(args,'p_tenant_id'),false);}
  assert.equal(calls[1][1].p_actor,'U-verified');
  assert.deepEqual(filters,[['id',bookingId],['member_id','member-verified']]);
 });
 test(slug+' AC505-056 required multi designation checks first member only and preserves authorized roster and gender',async()=>{
  const member={id:'member-verified',booking_allowed_technician_ids:[other,ordinary],booking_require_primary_technician:null};
  const standard={id:'member-verified'};
  const invoke=(m,p,genderRule=false)=>slug==='booking-group-api'?actual(db(true,primary,true,genderRule,[primary,other]),m,{participants:p}):actual(db(true,primary,true,genderRule,[primary,other]),{participants:p},'',false,memberTechnicianPolicy.memberTechnicianIds(m),m);
  const item=(id,gender='male')=>({...body(id).participants[0],gender});
  const result=await invoke(member,[item(other)]);
  assert.equal(result.primaryId,other,'the actual selected exclusive controls the member slot');
  await invoke(standard,[item(primary)]);
  await invoke(member,[item(other),item(ordinary)]);
  await assert.rejects(invoke(member,[item(ordinary),item(other)]),{code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED',message:'第一位本人必須預約活動專屬技師。'});
  await assert.rejects(invoke(member,[item(other),item(primary)]),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
  await invoke(member,[item(other),item(null,'female')],true);
  await invoke(standard,[item(other,'female')],true);
  await assert.rejects(invoke(standard,[item(primary,'female')],true),{code:'BOOKING_FEMALE_TECHNICIAN_REQUIRED'});
  const exempt={...member,booking_require_primary_technician:false};
  await invoke(exempt,[item(ordinary)]);
  await assert.rejects(invoke(exempt,[item(primary)]),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
 });
 test(slug+' reads required rule from server, ignores a forged override and validates all selected technicians',async()=>{
  const verifiedFemale = [{technicianId:other,gender:'',items:[{serviceId:service,quantity:1}]}];
  const forgedFemale = [{technicianId:other,gender:'male',items:[{serviceId:service,quantity:1}]}];
  const authenticatedFemale = slug === 'booking-group-api'
    ? actual(db(false),{id:'member-verified',salutation:'ms'},{participants:verifiedFemale},'ms')
    : actual(db(false),{participants:verifiedFemale},'ms');
  assert.equal((await authenticatedFemale).participants[0].gender,'female');
  await assert.rejects(slug === 'booking-group-api'
    ? actual(db(false),{id:'member-verified',salutation:'ms'},{participants:forgedFemale},'ms')
    : actual(db(false),{participants:forgedFemale},'ms'),{code:'BOOKING_PROFILE_GENDER_MISMATCH'});
  await assert.rejects(normalize(db(true),body(other)),{code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED'});
  await normalize(db(true),body(primary));
  await normalize(db(false),body(other));
  await normalize(db(false),body(null));
  await normalize(db(false,null),body(null));
  await normalize(db(false,null),body(other));
  await assert.rejects(normalize(db(false,null),body('10000000-0000-4000-8000-000000000099')),{code:'BOOKING_TECHNICIAN_DISABLED'});
  const p=body(other).participants[0];await assert.rejects(normalize(db(false,null),{participants:[p,p]}),{code:'DUPLICATE_PARTICIPANT_TECHNICIAN'});
  await assert.rejects(normalize(db(true,null),body(null)),{code:'BOOKING_PRIMARY_TECHNICIAN_MISSING'});
 });
 test(slug+' AC894-603 requires the member rather than a companion to choose the designated technician',async()=>{
  const first=body(other).participants[0],second=body(primary).participants[0];
  await assert.rejects(normalize(db(true),{participants:[first,second]}),{code:'BOOKING_PRIMARY_TECHNICIAN_REQUIRED'});
  await normalize(db(true),{participants:[second,first]});
  const exempt={id:'member-verified',booking_require_primary_technician:false};
  const invoke=slug==='booking-group-api'
    ?actual(db(true),exempt,{participants:[first,second]})
    :actual(db(true),{participants:[first,second]},'',false,null,exempt);
  assert.equal((await invoke).participants[0].technicianId,other);
 });
 test(slug+' only reads and accepts verified member technician list, including rejecting unassigned and forged IDs',async()=>{
  const verified={id:'member-verified',booking_allowed_technician_ids:[other]};
  const invoke=(client,selection)=>slug==='booking-group-api'
    ?actual(client,verified,{...body(selection),booking_allowed_technician_ids:[primary]})
    :actual(client,{...body(selection),booking_allowed_technician_ids:[primary]},'',false,memberTechnicianPolicy.memberTechnicianIds(verified));
  const result=await invoke(db(false,null),other);
  assert.deepEqual(Array.from(result.activeTechnicians,x=>x.id),[other]);
  await assert.rejects(invoke(db(false,null),primary),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
  await assert.rejects(invoke(db(false,null),null),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
  await assert.rejects(invoke(db(true,primary),other),{code:'BOOKING_PRIMARY_TECHNICIAN_DISABLED'});
 });
 test(slug+' uses the verified individual choice without allowing other staff or single anonymous service',async()=>{
  const member={id:'member-verified',booking_allowed_technician_ids:[other],booking_require_primary_technician:false};
  const invoke=(person,selection)=>slug==='booking-group-api'
    ?actual(db(true,primary),person,body(selection))
    :actual(db(true,primary),body(selection),'',false,memberTechnicianPolicy.memberTechnicianIds(person),person);
  const optional=await invoke(member,other);
  assert.equal((optional.cfg||optional.settings).require_primary_technician,false);
  assert.equal(optional.primaryId,primary);
  await assert.rejects(invoke(member,primary),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
  await assert.rejects(invoke(member,null),{code:'MEMBER_TECHNICIAN_RESTRICTED'});
  await assert.rejects(invoke({...member,booking_require_primary_technician:true},other),{code:'BOOKING_PRIMARY_TECHNICIAN_DISABLED'});
  await assert.rejects(invoke({...member,booking_require_primary_technician:null},other),{code:'BOOKING_PRIMARY_TECHNICIAN_DISABLED'});
 });
 if(slug==='booking-group-api')test('member bootstrap displays optional primary designation without expanding permitted roster',async()=>{
  const member={id:'member-verified',booking_allowed_technician_ids:[other],booking_require_primary_technician:false};
  const result=await handlers.memberBootstrap(db(true,primary),member,{view:'date-first',requirePrimaryTechnician:true});
  assert.equal(result.settings.requirePrimaryTechnician,false);
  assert.equal(result.settings.primaryTechnicianId,primary);
  assert.equal(result.settings.primaryTechnicianName,'10');
  assert.deepEqual(Array.from(result.technicians,t=>t.technicianId),[other]);
  assert.equal(result.settings.memberTechnicianRestricted,true);
 });
 if(slug==='booking-group-api')test('AC505-051 group bootstrap projects merchant-owned list and retains Member360 exception without widening roster',async()=>{
  const member={id:'member-verified',booking_allowed_technician_ids:[other],booking_require_primary_technician:false};
  const modern=await handlers.memberBootstrap(db(true,primary,true,false,[primary,other]),member,{view:'date-first',requirePrimaryTechnician:true,primaryTechnicianIds:[]});
  assert.deepEqual(Array.from(modern.settings.primaryTechnicianIds),[primary,other]);
  assert.equal(modern.settings.requirePrimaryTechnician,false);
  assert.deepEqual(Array.from(modern.technicians,t=>t.technicianId),[other]);
  const required=await handlers.memberBootstrap(db(true,primary,true,false,[primary,other]),{...member,booking_require_primary_technician:null},{view:'date-first'});
  assert.equal(required.settings.requirePrimaryTechnician,true);
  assert.equal(required.settings.allowMemberOnsiteFemale,true);
  assert.deepEqual(Array.from(required.settings.primaryTechnicianIds),[primary,other]);
  const legacy=await handlers.memberBootstrap(db(true,primary),member,{view:'date-first'});
  assert.equal(Object.hasOwn(legacy.settings,'primaryTechnicianIds'),false,'legacy absence stays legacy');
  const cleared=await handlers.memberBootstrap(db(true,primary,true,false,[]),member,{view:'date-first'});
  assert.deepEqual(Array.from(cleared.settings.primaryTechnicianIds),[]);
  assert.equal(cleared.settings.requirePrimaryTechnician,false);
 });
 test(slug+' enforces merchant onsite policy, item and participant gender regardless of supplied flags',async()=>{
  const onsite={...body(null).participants[0],gender:'female'};
  const female={...onsite,technicianId:other};
  const male={...onsite,gender:'male'};
  for(const [allowed,restricted,participants] of [
    [false,true,[onsite]],[true,false,[onsite]],[true,true,[male]],[true,true,[female,male]],
  ]) await assert.rejects(normalize(db(false,primary,allowed,restricted),{allowMemberOnsiteFemale:true,participants}),{code:'BOOKING_ONSITE_UNAVAILABLE'});
  await normalize(db(false,primary,true,true),{participants:[onsite]});
  await normalize(db(false,primary,false,true),{participants:[female]});
 });
 test(slug+' rejects a stale or forged delegated request before touching the database',async()=>{
  for (const name of ['slots','createBooking','updateBooking']) {
   if (!handlers[name]) continue;
   const db=new Proxy({}, {get(){throw new Error('unexpected database work');}});
   const body={serviceRecipientMemberCode:'LEGACY-CODE'};
   await assert.rejects(name==='slots'?handlers[name](db,{},body):handlers[name](db,{},{},body),
    {code:'BOOKING_DELEGATION_DISABLED'});
  }
 });
 test(slug+' requires a valid explicit gender for every customer without their own verified profile',async()=>{
  const own=body(null).participants[0];
  const unknown={...own,gender:''};
  const invalid={...own,gender:'unspecified'};
  await assert.rejects(normalize(db(false),{participants:[unknown]}),{code:'BOOKING_PARTICIPANT_GENDER_REQUIRED'});
  await assert.rejects(normalize(db(false),{participants:[invalid]}),{code:'INVALID_PARTICIPANT_GENDER'});
  await assert.rejects(normalize(db(false),{participants:[own,unknown]}),{code:'BOOKING_PARTICIPANT_GENDER_REQUIRED',message:/第 2 位/});
  const submitted=await normalize(db(false),{participants:[own,{...own,gender:'female'}]});
  assert.equal(submitted.participants.map(p=>p.gender).join(','),'male,female');
 });
}

// Invoke the verified member route so a SQL replay alone cannot make this pass.
test('group write reconciles a committed onsite retry without reapplying it',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-group-api/index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
 const policyCode=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-technician-eligibility.mjs'),'utf8').replace(/^export /gm,'');
 const findCommittedMemberOnsiteWrite=vm.runInNewContext(policyCode+'\nfindCommittedMemberOnsiteWrite');
 const reminderDeps=await import('../supabase/functions/_shared/booking-reminder-preference.mjs');
 const hooks={...reminderDeps,findCommittedMemberOnsiteWrite,Deno:{env:{get:()=>''},serve(){}},TextEncoder,AbortSignal,hasCurrentTermsConsent:async()=>true,formatBookingPhone:s=>s,pendingBookingCapError:()=>null,bookingPriceError:()=>null};
 const route=vm.runInNewContext(code+`
   normalizeGroup=async(s)=>{
    if(s.closedDuringWrite)return {cfg:{},participants:[]};
    throw new ApiError(409,"BOOKING_ONSITE_UNAVAILABLE","closed");
   };
   assertBookingDateWindow=()=>{};
   assertOriginalBookingOnlineEditable=()=>{};
   fullBooking=async(s,id)=>s.details(id);
   route`,hooks);
 const member='30000000-0000-4000-8000-000000000001', booking='40000000-0000-4000-8000-000000000001';
 const requestId='BOOK-committed-onsite', identity={lineUserId:'verified-member'};
 const body={requestId,bookingDate:'2026-12-15',startTime:'15:00',reminderEnabled:true,reminderTime:'18:00'};
 const row={id:booking,member_id:member,request_id:requestId,service_recipient_member_id:null};
 const detail={bookingId:booking,memberId:member,requestId,bookingDate:body.bookingDate,startTime:body.startTime,reminderEnabled:true,reminderTime:'18:00:00',isDelegatedBooking:false};
 function db({committed=row,lookupError=null,afterLookup=detail,closedDuringWrite=false}={}){
  let writes=0;
  return {closedDuringWrite,details(id){assert.equal(id,booking);return afterLookup;},
   rpc(name){
    assert.equal(closedDuringWrite,true,'Edge rejection must not call a write RPC');
    assert.match(name,/^(create|update)_group_booking_with_benefits_reminder_v2$/);
    assert.equal(++writes,1,'recovery never resubmits the rejected write');
    return {error:{message:'BOOKING_ONSITE_UNAVAILABLE'}};
   },
   from(table){
    const filters={};let excludesDelegated=false;
    const q={select(){return q;},eq(key,value){filters[key]=value;return q;},
     is(key,value){assert.equal(key,'service_recipient_member_id');assert.equal(value,null);excludesDelegated=true;return q;},
     async maybeSingle(){
      if(table==='members'){
       assert.deepEqual(filters,{line_user_id:identity.lineUserId});
       return {data:{id:member,salutation:'ms',status:'active',membership_status:'active'}};
      }
      assert.equal(table,'bookings');
      assert.equal(filters.member_id,member,'ownership must use verified identity');
      if(!filters.request_id)return {data:filters.id===booking?row:null};
      assert.equal(excludesDelegated,true);
      const found=committed&&Object.entries(filters).every(([k,v])=>committed[k]===v)&&!committed.service_recipient_member_id;
      return {data:found?committed:null,error:lookupError};
     }};return q;
   }};
 }
 for(const operation of ['create','update']){
  const action='user.booking.group.'+operation;
  const input=operation==='update'?{...body,bookingId:booking,expectedUpdatedAt:'2026-12-07T10:00:00Z'}:body;
  assert.equal((await route(db(),identity,'member',action,input)).booking.bookingId,booking);
  assert.equal((await route(db({closedDuringWrite:true}),identity,'member',action,input)).booking.bookingId,booking);
  await assert.rejects(route(db({closedDuringWrite:true,committed:null}),identity,'member',action,input),{code:'BOOKING_ONSITE_UNAVAILABLE'});
  for(const committed of [null,{...row,member_id:'other'},{...row,request_id:'BOOK-other-request'},{...row,service_recipient_member_id:'other'}]){
   await assert.rejects(route(db({committed}),identity,'member',action,input),{code:'BOOKING_ONSITE_UNAVAILABLE'});
  }
  await assert.rejects(route(db({afterLookup:{...detail,requestId:'BOOK-changed-concurrently'}}),identity,'member',action,input),{code:'BOOKING_ONSITE_UNAVAILABLE'});
  await assert.rejects(route(db({lookupError:{code:'57014'}}),identity,'member',action,input),{code:'API_RESPONSE_UNCERTAIN'});
  await assert.rejects(route(db(),identity,'member',action,{...input,reminderTime:'19:00'}),{code:'REQUEST_ID_CONFLICT'});
  const companion='30000000-0000-4000-8000-000000000002';
  const linkedParticipants=[{friendMemberId:null},{friendMemberId:companion}];
  const linkedDetail={...detail,participants:linkedParticipants};
  assert.equal((await route(db({afterLookup:linkedDetail}),identity,'member',action,{...input,participants:linkedParticipants})).booking.bookingId,booking);
  for(const participants of [undefined,[],[{friendMemberId:null}],[{friendMemberId:null},{friendMemberId:null}],[{friendMemberId:null},{friendMemberId:'30000000-0000-4000-8000-000000000003'}]]) {
   await assert.rejects(route(db({afterLookup:linkedDetail}),identity,'member',action,{...input,participants}),{code:'REQUEST_ID_CONFLICT'});
  }
 }
});

test('compatibility single create and edit also recover only owned single-member onsite bookings',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-api/index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,'').replace(/^export default .+;$/gm,''));
 const policyCode=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-technician-eligibility.mjs'),'utf8').replace(/^export /gm,'');
 const findCommittedMemberOnsiteWrite=vm.runInNewContext(policyCode+'\nfindCommittedMemberOnsiteWrite');
 const member='30000000-0000-4000-8000-000000000001', bookingId='40000000-0000-4000-8000-000000000001';
 const reminderDeps=await import('../supabase/functions/_shared/booking-reminder-preference.mjs');
 const route=vm.runInNewContext(code+`
   requireJoinedMember=async()=>({id:verifiedMember});
   userCreate=userUpdate=async()=>{ throw new ApiError(409,"BOOKING_ONSITE_UNAVAILABLE","closed"); };
   hydrateBookings=async(_,rows)=>rows.map(r=>({
    bookingId:r.id,bookingDate:'2026-12-15',startTime:'15:00',reminderEnabled:false,reminderTime:'18:00'
   }));
   route`,{...reminderDeps,Deno:{env:{get:()=>''},serve(){}},serveBusiness(){},TextEncoder,findCommittedMemberOnsiteWrite,verifiedMember:member});
 const body={requestId:'BOOK-compat-retry',bookingDate:'2026-12-15',startTime:'15:00',bookingId};
 const original={id:bookingId,request_id:body.requestId,member_id:member,contact_source:'member',party_size:1,service_recipient_member_id:null};
 const db=row=>({from(table){
  assert.equal(table,'bookings');
  const filters={};const q={select(){return q;},eq(key,v){filters[key]=v;return q;},is(key,v){filters[key]=v;return q;},
   async maybeSingle(){return {data:Object.entries(filters).every(([k,v])=>row[k]===v)?row:null};}};
  return q;
 }});
 for(const key of ['create','update']){
  const action='user.booking.'+key;
  assert.equal((await route(db(original),{},'member',action,body)).booking.bookingId,bookingId);
  for (const patch of [{party_size:2},{member_id:'other'},{contact_source:'custom'},{service_recipient_member_id:'other'}]){
   await assert.rejects(route(db({...original,...patch}),{},'member',action,body),{code:'BOOKING_ONSITE_UNAVAILABLE'});
  }
 }
 const unrelated='40000000-0000-4000-8000-000000000002';
 await assert.rejects(route(db(original),{},'member','user.booking.update',{...body,bookingId:unrelated}),{code:'BOOKING_ONSITE_UNAVAILABLE'});
});

test('saving booking resources derives primary requirement from explicit choice, not a stale checkbox',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-group-api/index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
 const save=vm.runInNewContext(code+`
   settings=async client=>client.resource;
   audit=async()=>{};
   saveSettings`,{...memberTechnicianPolicy,Deno:{env:{get:()=>''},serve(){}},TextEncoder,AbortSignal,serveBusiness(){}});
 const client={
  resource:{primary_technician_id:other,require_primary_technician:true,updated_at:'2026-12-09T00:00:00.000Z'},
  from(table){
   let patch;
   const q={select(){return q;},eq(){return q;},update(payload){patch=payload;return q;},
    async maybeSingle(){
     if(table==='booking_technicians')return {data:{id:primary,is_active:true},error:null};
     assert.equal(table,'booking_settings');
     assert.ok(patch);
     client.resource={...client.resource,...patch};
     return {data:client.resource,error:null};
    }};
   return q;
  },
 };
 const actor={lineUserId:'test-operator'};
 const choice=await save(client,actor,{maxPartySize:3,primaryTechnicianId:primary,requirePrimaryTechnician:false});
 assert.equal(choice.settings.requirePrimaryTechnician,true);
 assert.equal(choice.settings.primaryTechnicianId,primary);
 const maxOnly=await save(client,actor,{maxPartySize:4});
 assert.equal(maxOnly.settings.primaryTechnicianId,primary,'absent field does not clear an existing selection');
 assert.equal(maxOnly.settings.requirePrimaryTechnician,true);
 const clear=await save(client,actor,{maxPartySize:4,primaryTechnicianId:'',requirePrimaryTechnician:true});
 assert.equal(clear.settings.primaryTechnicianId,'');
 assert.equal(clear.settings.requirePrimaryTechnician,false);
});

test("AC505-061 ordered admin exclusive settings preserve legacy and explicit clear",async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions/booking-group-api/index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
 const save=vm.runInNewContext(code+`
 settings=async client=>client.resource; audit=async()=>{}; saveSettings
 `,{...memberTechnicianPolicy,Deno:{env:{get:()=>''},serve(){}},TextEncoder,AbortSignal,serveBusiness(){}});
 const version='2026-12-09T00:00:00.000Z';
 const roster=[{id:primary,is_active:true},{id:other,is_active:true},{id:ordinary,is_active:false}];
 const c={resource:{primary_technician_id:primary,primary_technician_ids:[primary,other],require_primary_technician:true,updated_at:version},
 from(table){let patch,filters={},ids;const q={select(){return q;},eq(k,v){filters[k]=v;return q;},in(k,v){ids=v;return Promise.resolve({data:roster.filter(r=>v.includes(r.id)),error:null});},update(p){patch=p;return q;},async maybeSingle(){
 if(table==='booking_technicians')return {data:roster.find(r=>r.id===filters.id)||null,error:null};
 assert.equal(table,'booking_settings'); if(filters.updated_at&&filters.updated_at!==version)return {data:null,error:null};
 c.resource={...c.resource,...patch}; if(Object.hasOwn(patch,'primary_technician_ids'))c.resource.primary_technician_id=patch.primary_technician_ids[0]||null;
 return {data:c.resource,error:null};}};return q;}};
 const actor={lineUserId:'test-operator'}, base={maxPartySize:3,expectedUpdatedAt:version};
 const reorder=await save(c,actor,{...base,primaryTechnicianIds:[other,primary]});
 assert.deepEqual(Array.from(reorder.settings.primaryTechnicianIds),[other,primary]);assert.equal(reorder.settings.primaryTechnicianId,other);
 const legacySame=await save(c,actor,{...base,primaryTechnicianId:other});
 assert.deepEqual(Array.from(legacySame.settings.primaryTechnicianIds),[other,primary]);
 const maxOnly=await save(c,actor,{...base,maxPartySize:4});
 assert.deepEqual(Array.from(maxOnly.settings.primaryTechnicianIds),[other,primary]);
 await assert.rejects(save(c,actor,{...base,primaryTechnicianIds:[other,other]}));
 await assert.rejects(save(c,actor,{...base,primaryTechnicianIds:[ordinary]}));
 await assert.rejects(save(c,actor,{...base,primaryTechnicianIds:['10000000-0000-4000-8000-000000000099']}));
 await assert.rejects(save(c,actor,{...base,expectedUpdatedAt:'2020-01-01T00:00:00Z',primaryTechnicianIds:[]}));
 const clear=await save(c,actor,{...base,primaryTechnicianIds:[]});
 assert.deepEqual(Array.from(clear.settings.primaryTechnicianIds),[]);assert.equal(clear.settings.requirePrimaryTechnician,false);
});
