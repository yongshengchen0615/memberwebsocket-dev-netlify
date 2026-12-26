'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');

test('workbench ticket edit binds a verified shop and version, hides withheld kinds, and writes once only',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {PlatformError}=await import('../supabase/functions/_shared/platform-policy.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32),schema='business_'+tenantId.replaceAll('-','');
 const bookingId='70000000-0000-4000-8000-0000000000ac',version='2099-01-08T02:00:00.123456+00:00';
 const features={booking:true,points:true,events:false};
 let scope={tenantId,actor,business,features},config={id:tenantId,slug:business,runtime_schema:schema,status:'active',
  version:5,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',entitlements:DEFAULT_ENTITLEMENTS,features};
 const visible={kind:'points',id:'PT-dummy'},hidden={kind:'event',id:'hidden-event-ident'};
 const read={booking:{bookingId,updatedAt:version,benefits:[visible,hidden]},catalog:{items:[visible,hidden]}};
 let dbResult={data:{bookingId,updatedAt:'2099-01-08T02:00:00.123457+00:00',shouldNotLeak:true}};
 let reads=[],writes=[],afterRead=()=>{},denyChoice=false;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not ordinary identity'),
  readNativeBookingBenefitCatalog:async(target,input)=>{
   reads.push({target,input});
   assert.equal(target.tenantId,tenantId);
   assert.equal(target.features.events,false);
   if(denyChoice)throw new PlatformError(409,'BOOKING_BENEFIT_NOT_AVAILABLE','票券不可選');
   afterRead();
   return read;
  },
  db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session')return args.p_slug===business?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='platform_business_context_v2')return {data:config};
   if(name==='consume_api_rate_limit')return {data:true};
   assert.equal(name,'platform_root_native_booking_benefits_update');
   writes.push(args);return dbResult;
  }}});
 const send=(write=false,fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:'admin.booking.benefits.'+(write?'update':'list'),surface:'admin',
    workbenchSession:'a'.repeat(64),business,bookingId,expectedUpdatedAt:version,...(write?{benefits:[visible]}:{}),...fields})}));
 assert.equal((await send(true,{actor})).status,400);
 assert.equal((await send(true,{benefits:[visible,visible]})).status,400);
 assert.equal((await send(true,{benefits:[{...visible,title:'x'}]})).status,400);
 assert.equal((await send(true,{benefits:[hidden]})).status,403);
 assert.equal((await send(false,{business:'other-shop'})).status,401);
 assert.equal((await send(false,{surface:'frontdesk'})).status,403);
 assert.equal((await send(false,{expectedUpdatedAt:'2099-02-31T02:00:00Z'})).status,400);
 assert.equal(reads.length,0);
 const list=await send(), listData=(await list.json()).data;
 assert.equal(list.status,200);assert.equal(list.headers.get('cache-control'),'no-store');
 assert.deepEqual(listData.booking.benefits,[visible]);assert.deepEqual(listData.catalog.items,[visible]);
 assert.equal(writes.length,0);
 const ok=await send(true);
 assert.equal(ok.status,200);
 assert.deepEqual((await ok.json()).data,{booking:{bookingId,updatedAt:dbResult.data.updatedAt}});
 assert.deepEqual(writes[0].p_selections,[visible]);assert.equal(writes[0].p_expected_config_version,5);
 assert.equal(writes[0].p_expected,version);assert.equal(writes[0].p_slug,business);
 assert.deepEqual(reads[1].input,{bookingId,expectedUpdatedAt:version,benefits:[visible]});
 denyChoice=true;
 const rejected=await send(true);assert.equal(rejected.status,409);assert.equal((await rejected.json()).error.code,'BOOKING_BENEFIT_NOT_AVAILABLE');
 assert.equal(writes.length,1);
 denyChoice=false;afterRead=()=>{config={...config,version:6};};
 assert.equal((await send(true)).status,409);assert.equal(writes.length,1);
 afterRead=()=>{scope={...scope,actor:'U'+'9'.repeat(32)};};
 assert.equal((await send()).status,401);
 afterRead=()=>{};
 dbResult={error:{message:'PLATFORM_CONFLICT'}};
 const conflict=await send(true);assert.equal(conflict.status,409);
 assert.equal((await conflict.json()).error.code,'BOOKING_CONFLICT');
 dbResult={data:{bookingId,updatedAt:version}};
 assert.equal((await send(true)).status,503);
 assert.equal(writes.length,3,'no server replay');
});

test('shared legacy ticket validation retains claim, service compatibility, category caps and card balances',async()=>{
 const {editableBenefitContext,validateAdminBenefitChoices}=await import('../supabase/functions/_shared/admin-booking-benefits.ts');
 const error=(status,code,message)=>Object.assign(new Error(message),{status,code});
 const choices=[
  {kind:'event',selectionId:'claim',selectable:true,requiredServiceTypes:['身體']},
  {kind:'event',selectionId:'unclaimed',selectable:false},
  {kind:'points',selectionId:'point-one',selectable:true,cardId:'point-card',pointBalance:5,pointCost:3},
  {kind:'points',selectionId:'point-two',selectable:true,cardId:'point-card',pointBalance:6,pointCost:3},
 ];
 const context={booking:{items:[{serviceType:'身體'}]},catalog:{items:choices,eventTicketMaxPerDay:2,eventTicketRemaining:1,pointTicketMaxPerRedemption:2}};
 const validate=(requested,value=context)=>validateAdminBenefitChoices(requested,value,error);
 validate([{kind:'event',id:'claim'},{kind:'points',id:'point-one'}]);
 assert.throws(()=>validate([{kind:'event',id:'unclaimed'}]),{code:'BOOKING_BENEFIT_NOT_AVAILABLE'});
 assert.throws(()=>validate([{kind:'event',id:'claim'}],{...context,booking:{items:[{serviceType:'足底'}]}}),{code:'BOOKING_BENEFIT_SERVICE_REQUIRED'});
 assert.throws(()=>validate([{kind:'event',id:'claim'}],{...context,catalog:{...context.catalog,eventTicketRemaining:0}}),{code:'EVENT_TICKET_DAILY_LIMIT_REACHED'});
 assert.throws(()=>validate([{kind:'points',id:'point-one'}],{...context,catalog:{...context.catalog,pointTicketRemaining:0}}),{code:'POINT_TICKET_DAILY_LIMIT_REACHED'});
 assert.throws(()=>validate([{kind:'points',id:'point-one'},{kind:'points',id:'point-two'}]),{code:'POINT_TICKET_INSUFFICIENT_POINTS'});
 assert.throws(()=>validate([{kind:'points',id:'point-one'},{kind:'points',id:'point-two'}],
  {...context,catalog:{...context.catalog,pointTicketMaxPerRedemption:1}}),{code:'POINT_TICKET_SELECTION_LIMIT_EXCEEDED'});
 const expected='2099-01-08T02:00:00.123456Z';
 const dto={id:'booking',member_id:'member',request_id:'BOOK-fixture',status:'confirmed'};
 async function denied(row,code) {
  const predicates=[];
  const db={from(table){
    assert.equal(table,'bookings','no catalog read may follow an ineligible booking');
    return {select(){return this;},eq(key,value){predicates.push([key,value]);return this;},
     async maybeSingle(){return {data:row};}};
  }};
  await assert.rejects(editableBenefitContext(db,'booking',error,assert.fail,expected),{code});
  assert.deepEqual(predicates,[['id','booking'],['updated_at',expected]]);
 }
 await denied(null,'BOOKING_CONFLICT');
 await denied({...dto,request_id:'PHONE-fixture'},'BOOKING_NOT_EDITABLE');
 await denied({...dto,request_id:'receipt-register:fixture'},'BOOKING_NOT_EDITABLE');
 await denied({...dto,cancellation_requested_at:expected},'BOOKING_CANCELLATION_PENDING');
});
