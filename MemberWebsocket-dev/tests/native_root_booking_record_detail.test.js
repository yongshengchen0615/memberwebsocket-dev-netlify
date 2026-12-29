'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const bookingId='70000000-0000-4000-8000-000000000037';
const version='2099-01-08T02:00:00.123456+00:00';

test('native booking detail accepts one selected-shop booking version and denies data after revocation',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32),schema='business_'+tenantId.replaceAll('-','');
 const action='admin.booking.record.detail', features={booking:true};
 let scope={tenantId,actor,business,features}, config={id:tenantId,slug:business,runtime_schema:schema,status:'active',
  version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',entitlements:DEFAULT_ENTITLEMENTS,features};
 let afterRead=()=>{};
 const data={bookingId,updatedAt:version,contact:{contactSurname:'合成讀取'},group:{participants:[{position:1},{position:2}]}};
 const reads=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not ordinary identity'),
  readNativeBookingRecordDetail:async(tenant,input)=>{reads.push({tenant,input});afterRead();return data;},
  db:{rpc:async(name,args)=>{
   if(name==='platform_root_merchant_workbench_session'){
    assert.equal(args.p_surface,'admin');
    return args.p_slug===business?{data:scope}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   }
   if(name==='platform_business_context_v2')return {data:config};
   assert.equal(name,'consume_api_rate_limit');assert.equal(args.p_is_write,false);return {data:true};
  }}});
 const send=(fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,surface:'admin',workbenchSession:'a'.repeat(64),business,bookingId,expectedUpdatedAt:version,...fields})}));
 for(const fields of [{bookingId:'bad'},{expectedUpdatedAt:undefined},{expectedUpdatedAt:'2099-01-08'},{
  expectedUpdatedAt:'2099-01-08T02:00:00.1234567Z'},{tenantId},{scope:'business'},{bookingIds:[bookingId]}])
  assert.equal((await send(fields)).status,400,JSON.stringify(fields));
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 scope={...scope,settingsOnly:true};assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};config={...config,runtime_schema:'other'};assert.equal((await send()).status,403);
 assert.equal(reads.length,0);
 config={...config,runtime_schema:schema};
 const ok=await send();assert.equal(ok.status,200);assert.equal(ok.headers.get('cache-control'),'no-store');
 assert.deepEqual((await ok.json()).data,data);
 assert.deepEqual(reads,[{tenant:{tenantId},input:{bookingId,expectedUpdatedAt:version}}]);
 afterRead=()=>{config={...config,version:2};}; assert.equal((await send()).status,409);
 afterRead=()=>{scope={...scope,actor:'U'+'9'.repeat(32)};};
 const revoked=await send();assert.equal(revoked.status,401);assert.doesNotMatch(await revoked.text(),/合成讀取/);
});

test('read detail shares ordinary data projection, checks exact version again and never asks for a replacement contact',async()=>{
 const {adminBookingRecordDetail}=await import('../supabase/functions/_shared/admin-booking-record-detail.ts');
 const {groupDetails}=await import('../supabase/functions/_shared/admin-booking-group-details.ts');
 const {adminBookingContactClient,contactClient}=await import('../supabase/functions/_shared/admin-booking-contact.ts');
 const originalId='70000000-0000-4000-8000-000000000038',actor='U'+'1'.repeat(32),day='2099-01-08';
 const at='2099-01-08T01:00:00Z';
 const readFor=(replacement=false,staleAfter=false,found=true,legacy=null)=>{
  const calls=[];
  const source={id:bookingId,request_id:replacement?'PHONE-70000000-0000-4000-8000-000000000039':'BOOK-fixture',
   member_id:replacement?null:'same-shop-member',service_recipient_member_id:replacement?null:'same-shop-recipient',
   booking_date:day,admin_note:'',updated_at:version,party_size:legacy?.partySize??2,contact_source:replacement?'phone':'member',contact_surname:replacement?'應遮蔽':'',
   contact_phone:'',contact_salutation:'',members:{surname:'林',salutation:'mr',phone:'0900000000'},
   recipient:{member_code:'FIXTURE-02',display_name:'同店使用者',salutation:'ms'}};
  return {source,calls,from(table){
   const steps=[];calls.push({table,steps});
   const q={then(ok,fail){
    const fields=steps.find(([method])=>method==='select')[1];
    const filters=Object.fromEntries(steps.filter(step=>step[0]==='eq').map(step=>step.slice(1)));
    let data;
    if(table==='booking_settings')data={primary_technician_id:'primary'};
    if(table==='booking_services')data={duration_minutes:10};
    if(table==='booking_participants')data=legacy?[]:[
     {id:'p1',booking_id:bookingId,position:1,technician_id:'primary',gender:'female',member_note:'個別備註',booking_technicians:{name:'甲'}},
     {id:'p2',booking_id:bookingId,position:2,technician_id:'second',gender:'male',booking_technicians:{name:'乙'}},
    ];
    if(table==='booking_participant_items')data=['p1','p2'].map((id,i)=>({participant_id:id,service_id:'s'+i,
     service_title:i?'服務乙':'服務甲',unit_duration_minutes:30*(i+1),unit_price_amount:400,quantity:1}));
    if(table==='booking_audit_events'){
     const common={actor_role:'frontdesk',actor_line_user_id:actor,created_at:at};
     data=filters.action==='BOOKING_PHONE_CREATED'?[{...common,target_id:bookingId,metadata:{source:'phone',durationMinutes:60}}]
      :[{...common,target_id:originalId}];
    }
    if(table==='bookings'){
     if(fields.includes('rejected_at'))data=[{id:originalId,status:'rejected',rejection_reason:'unrecorded_phone_booking',
      rejected_by:actor,rejected_at:at,booking_date:day}];
     else if(fields.startsWith('id,recipient:'))data=[source];
     else {
      assert.equal(filters.id,bookingId);
      assert.equal(filters.updated_at,version,'database must compare the exact microseconds');
      data=!found||(fields==='id'&&staleAfter)?null:fields.includes('booking_items(')?legacy?.row:fields.includes('contact_surname')?source:
       Object.fromEntries(fields.split(',').map(key=>[key,source[key]]));
     }
    }
    return Promise.resolve({data,error:null}).then(ok,fail);
   }};
   for(const method of ['select','eq','order','in','maybeSingle','single'])q[method]=(...args)=>{steps.push([method,...args]);return q;};
   return q;
  }};
 };
 const input={bookingId,expectedUpdatedAt:version};
 const error=(status,code,message)=>Object.assign(new Error(message),{status,code});
 const ordinary=readFor();
 const {bookingGroups}=await groupDetails(ordinary,{bookingIds:[bookingId]},error);
 const native=readFor();
 const detail=await adminBookingRecordDetail(native,input,error);
 assert.deepEqual(detail.contact,adminBookingContactClient(native.source));
 assert.equal(detail.contact.contactSurname,'林');
 assert.equal(detail.contact.contactPhone,'0900000000');
 assert.equal(contactClient(native.source,true).contactPhone,'','member-facing friend redaction is separate and unchanged');
 assert.equal(detail.group.totalDurationMinutes,70);
 assert.deepEqual(detail.group,bookingGroups[bookingId]);
 assert.deepEqual(detail.group.participants.map(x=>[x.technicianName,x.isPrimaryTechnician]),[['甲',true],['乙',false]]);
 assert.equal(detail.updatedAt,version);
 assert.equal(detail.partySize,2);

 const replaced=readFor(true);
 const safe=await adminBookingRecordDetail(replaced,input,error);
 assert.equal(safe.frontdeskReplacement,true);
 assert.equal(safe.contact,null);
 assert.deepEqual([safe.group.serviceRecipientName,safe.group.serviceRecipientMemberCode],['','']);
 assert.equal(replaced.calls.some(x=>x.steps.some(step=>step[0]==='select'&&step[1].includes('contact_surname'))),false);
 assert.doesNotMatch(JSON.stringify(safe),/應遮蔽|0900000000|同店使用者/);

 const assigned='70000000-0000-4000-8000-000000000031';
 const serviceId='70000000-0000-4000-8000-000000000032';
 const oldRow={id:bookingId,technician_id:assigned,booking_technicians:{name:'有紀錄的技師'},
  booking_items:[{service_id:serviceId,service_title:'項目快照',quantity:2}]};
 const old=readFor(false,false,true,{partySize:1,row:oldRow});
 const oldDetail=await adminBookingRecordDetail(old,input,error);
 assert.deepEqual(oldDetail.group.participants,[],'copy fallback must never become canonical booking data');
 assert.deepEqual(oldDetail.legacyCopyParticipants,[{position:1,technicianName:'有紀錄的技師',
  items:[{serviceId,serviceTitle:'項目快照',quantity:2}]}]);
 assert.ok(old.calls.find(x=>x.table==='bookings'&&x.steps[0][1].includes('booking_items(')));
 for(const unsafe of [
  {partySize:2,row:oldRow},
  {partySize:1,row:{...oldRow,technician_id:null}},
  {partySize:1,row:{...oldRow,booking_technicians:null}},
  {partySize:1,row:{...oldRow,booking_items:[]}},
  {partySize:1,row:{...oldRow,booking_items:[{...oldRow.booking_items[0],service_title:''}]}},
 ]) assert.equal((await adminBookingRecordDetail(readFor(false,false,true,unsafe),input,error)).legacyCopyParticipants,undefined);
 assert.equal((await adminBookingRecordDetail(readFor(true,false,true,{partySize:1,row:oldRow}),input,error)).legacyCopyParticipants,undefined);
 assert.equal(native.calls.some(x=>x.steps[0][1].includes('booking_items(')),false,'no fallback join on modern result');

 const stale=readFor(false,true);
 await assert.rejects(adminBookingRecordDetail(stale,input,error),{code:'BOOKING_CONFLICT'});
 const absent=readFor(false,false,false);
 await assert.rejects(adminBookingRecordDetail(absent,input,error),{code:'BOOKING_CONFLICT'});
 assert.equal(absent.calls.length,1);
});
