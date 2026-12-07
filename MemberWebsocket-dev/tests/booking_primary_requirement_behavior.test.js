const {test}=require('node:test');const assert=require('node:assert/strict');
const fs=require('./helpers/edge-test-fs.cjs');const path=require('node:path');const vm=require('node:vm');
const {stripTypeScriptTypes}=require('node:module');
const primary='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',service='20000000-0000-4000-8000-000000000001';
const store='00000000-0000-4000-8000-000000000010';
for(const slug of ['booking-group-api','booking-group-slots-api']) {
 const source=fs.readFileSync(path.join(__dirname,'../supabase/functions',slug,'index.ts'),'utf8');
 const code=stripTypeScriptTypes(source.replace(/^import .*;\r?\n/gm,''));
 const policyCode=fs.readFileSync(path.join(__dirname,'../supabase/functions/_shared/booking-technician-eligibility.mjs'),'utf8').replace(/^export /gm,'');
 const {bookingTechnicianViolation,memberOnsiteViolation}=vm.runInNewContext(policyCode+'\n({bookingTechnicianViolation,memberOnsiteViolation})');
 const handlers=vm.runInNewContext(code+'\n({normalizeGroup, slots, '+(slug==='booking-group-api'?'createBooking, updateBooking':'')+'})',{Deno:{env:{get:()=>''},serve(){}},TextEncoder,AbortSignal,bookingTechnicianViolation,memberOnsiteViolation});
 const actual=handlers.normalizeGroup;
 const normalize=(client,body)=>slug==='booking-group-api'?actual(client,{id:'member-verified'},body):actual(client,body);
 function db(required=true,primaryId=primary,allowOnsite=undefined,restricted=false) {
  const cfg={max_party_size:2,primary_technician_id:primaryId,require_primary_technician:required,...(allowOnsite===undefined?{}:{allow_member_onsite_female:allowOnsite,technician_hours_enabled:true})};
  return {async rpc(name,args){
    assert.equal(name,'member_booking_tier_privileges');
    assert.equal(args.p_member_id,'member-verified');
    return {data:{minOnlineBookingDays:null,maxOnlineBookingDays:0},error:null};
  },from(table){
   const value=table==='booking_settings'?cfg:table==='booking_technicians'?[{id:primary,is_active:true,gender:'male',allowed_service_ids:null},{id:other,is_active:true,gender:'female',allowed_service_ids:null}]:table==='booking_service_types'?[]:[
    {id:service,is_active:true,duration_minutes:30,price_amount:100,female_requires_female_technician:restricted},{id:store,is_active:true,duration_minutes:10,price_amount:0}
   ];
   const q={select(){return q;},eq(){return q;},order(){return q;},in(){return q;},single(){return q;},then(resolve,reject){return Promise.resolve({data:value,error:null}).then(resolve,reject);}};return q;
  }};
 }
 const body=technicianId=>({requirePrimaryTechnician:false,participants:[{technicianId,gender:'male',items:[{serviceId:service,quantity:1}]}]});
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
