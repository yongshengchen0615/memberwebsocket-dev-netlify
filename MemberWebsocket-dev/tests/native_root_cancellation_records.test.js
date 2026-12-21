const {test}=require('node:test');
const assert=require('node:assert/strict');

test('native cancellation records are lazy, read-only and returned only under the same verified merchant scope',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32), schema='business_'+tenantId.replaceAll('-','');
 const action='admin.booking.cancellation.records';
 const features={booking:true,frontdesk:true};
 let scope={tenantId,actor,business,features}, current={id:tenantId,slug:business,runtime_schema:schema,
   status:'active',version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',
   entitlements:DEFAULT_ENTITLEMENTS,features,module_line:{booking:{frontdesk:{enabled:true}}}};
 let afterRead=()=>{};
 const reads=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('no merchant login'),
  readNativeCancellationRecords:async(tenant,view)=>{
    reads.push({tenant,view});afterRead();
    return [{bookingId:'synthetic-visible-only-while-authorized'}];
  },
  db:{rpc:async(name,args)=>{
    if(name==='platform_root_merchant_workbench_session'){
     assert.equal(args.p_surface,'admin');
     return args.p_slug===business?{data:{...scope}}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
    }
    if(name==='platform_business_context_v2'){assert.deepEqual(args,{p_actor:null,p_slug:business});return {data:current};}
    assert.equal(name,'consume_api_rate_limit');assert.equal(args.p_is_write,false);return {data:true};
  }}});
 const send=(fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,surface:'admin',workbenchSession:'a'.repeat(64),business,view:'history',...fields})}));
 for(const fields of [{view:'all'},{view:undefined},{tenantId},{bookingId:tenantId},{limit:99999},{direct:true}])
  assert.equal((await send(fields)).status,400,JSON.stringify(fields));
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 scope={...scope,settingsOnly:true};assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};
 current={...current,runtime_schema:'other'};assert.equal((await send()).status,403);
 assert.equal(reads.length,0);
 current={...current,runtime_schema:schema};
 const ok=await send();
 assert.equal(ok.status,200);
 assert.equal(ok.headers.get('cache-control'),'no-store');
 assert.deepEqual((await ok.json()).data,{records:[{bookingId:'synthetic-visible-only-while-authorized'}],cancellationMode:'direct'});
 assert.deepEqual(reads,[{tenant:{tenantId},view:'history'}]);
 current={...current,module_line:{}};
 const request=await send({view:'requests'});
 assert.equal(request.status,200);
 assert.equal((await request.json()).data.cancellationMode,'approval');
 afterRead=()=>{current={...current,version:2}};
 assert.equal((await send()).status,409);
 afterRead=()=>{scope={...scope,business:'other-shop'};};
 const revoked=await send();
 assert.equal(revoked.status,401);
 assert.doesNotMatch(await revoked.text(),/synthetic-visible/);
});

test('cancellation projection keeps legacy fields, while native history reads only cancelled rows and batches related data',async()=>{
 const {adminCancellationRecords}=await import('../supabase/functions/_shared/admin-cancellation-records.ts');
 const store='00000000-0000-4000-8000-000000000010';
 const calls=[];
 const sample={id:'booking-0',status:'confirmed',member_id:'member-0',booking_date:'2099-01-09',
  start_time:'21:00:00',end_time:'23:30:00',cancellation_source_status:'confirmed',cancellation_requested_at:'2099-01-08T12:00:00Z',
  updated_at:'2099-01-08T12:00:01.123456Z',contact_source:'member',technician_id:'t0',party_size:2,
  members:{display_name:'合成會員',member_code:'QA',salutation:'mr',surname:'王',phone:'0900000000'},
  service_recipient_member_id:'receiver',recipient:{salutation:'ms'},total_duration_minutes:150};
 const item={service_id:'service',service_title:'合成服務',unit_duration_minutes:30,unit_price_amount:400,quantity:1};
 const makeClient=(view,count)=>({from(table){
  const steps=[];calls.push({table,steps});
  const query={then(resolve,reject){
   const ids=steps.find(([method])=>method==='in')?.[2]||[];
   const data=table==='bookings'?Array.from({length:count},(_,i)=>({
    ...sample,id:'booking-'+i,
    ...(view==='history'?{status:'cancelled',cancelled_at:'2099-01-08T12:01:00Z',cancellation_decision:'approved'}:{}),
   })):table==='booking_items'?ids.flatMap(id=>[{...item,booking_id:id},{...item,booking_id:id,service_id:store,unit_price_amount:50}]):
    table==='booking_participants'?ids.map(id=>({id:'participant-'+id,booking_id:id,position:1,technician_id:'tech',
     gender:'female',booking_technicians:{name:'合成技師'}})):
     ids.map(id=>({...item,participant_id:id}));
   return Promise.resolve({error:null,data}).then(resolve,reject);
  }};
  for(const method of ['select','eq','order','in','limit','is','not','or','gte','range'])
   query[method]=(...args)=>{steps.push([method,...args]);return query;};
  return query;
 }});
 const error=(status,code,message)=>Object.assign(new Error(message),{status,code});
 const {requests:[legacy]}=await adminCancellationRecords(makeClient('legacy',1),error);
 const {requests:[pending]}=await adminCancellationRecords(makeClient('requests',1),error,'requests');
 assert.deepEqual(legacy,pending,'ordinary and native derive contact, supplied gender, amount and services from the same projection');
 const nativePending=calls.filter(call=>call.table==='bookings').at(-1);
 assert.ok(nativePending.steps.some(step=>step[0]==='or'&&step[1].includes('cancellation_source_status.eq.confirmed')));
 assert.ok(nativePending.steps.some(step=>step[0]==='not'&&step[1]==='member_id'));
 assert.ok(nativePending.steps.some(step=>step[0]==='is'&&step[1]==='receipt_submission_id'&&step[2]===null));
 assert.strictEqual(pending.updatedAt,'2099-01-08T12:00:01.123456Z');
 assert.strictEqual(pending.firstParticipantGender,'female');
 assert.strictEqual(pending.contactPhone,'0900000000');
 assert.strictEqual(pending.participants[0].items[0].serviceTitle,'合成服務');
 assert.strictEqual(pending.items.length,1);
 assert.strictEqual(pending.totalAmount,450);

 calls.length=0;
 const {requests:history}=await adminCancellationRecords(makeClient('history',85),error,'history');
 assert.equal(history.length,85);
 assert.equal(history[0].status,'cancelled');
 assert.equal(history[0].cancelledAt,'2099-01-08T12:01:00Z');
 assert.equal(history[0].cancellationDecision,'approved');
 const [historyQuery,...details]=calls;
 assert.ok(historyQuery.steps.some(step=>step[0]==='eq'&&step[1]==='status'&&step[2]==='cancelled'));
 assert.ok(historyQuery.steps.some(step=>step[0]==='gte'&&step[1]==='booking_date'&&/^\d{4}-\d{2}-\d{2}$/.test(step[2])));
 assert.ok(historyQuery.steps.some(step=>step[0]==='limit'&&step[1]===400));
 assert.equal(details.length,9);
 assert.ok(details.every(call=>call.steps.find(step=>step[0]==='in')[2].length<=40));
 assert.ok(details.every(call=>call.steps.some(step=>step[0]==='range'&&step[2]===499)));
});

test('cancelled frontdesk replacement redacts the inherited contact only when canonical audit links agree',async()=>{
 const {adminCancellationRecords}=await import('../supabase/functions/_shared/admin-cancellation-records.ts');
 const id='70000000-0000-4000-8000-000000000101',originalId='70000000-0000-4000-8000-000000000102';
 const phone='0900000000',day='2026-12-20',at='2026-12-20T12:00:00Z',actor='U'+'1'.repeat(32);
 const synthetic={id,request_id:'PHONE-70000000-0000-4000-8000-000000000103',status:'cancelled',booking_date:day,
  contact_source:'phone',contact_surname:'不應回傳的承接姓名',contact_phone:phone,contact_salutation:'ms',party_size:1};
 const makeClient=hasPair=>({from(table){
  const calls=[];const q={then(resolve,reject){
   const filters=Object.fromEntries(calls.filter(step=>step[0]==='eq').map(step=>step.slice(1)));
   let data=[];
   if(table==='bookings'&&filters.status==='cancelled')data=[synthetic];
   if(table==='bookings'&&!filters.status)data=[{id:originalId,status:'rejected',rejection_reason:'unrecorded_phone_booking',
     rejected_by:actor,rejected_at:at,booking_date:day}];
   if(table==='booking_audit_events'){
    const row={actor_role:'frontdesk',actor_line_user_id:actor,created_at:at};
    if(filters.action==='BOOKING_PHONE_CREATED')data=[{...row,target_id:id,metadata:{source:'phone',durationMinutes:60}}];
    if(filters.action==='BOOKING_REJECTED'&&hasPair)data=[{...row,target_id:originalId}];
   }
   return Promise.resolve({data,error:null}).then(resolve,reject);
  }};
  for(const method of ['select','eq','order','in','limit','is','not','or','gte','range'])
   q[method]=(...args)=>{calls.push([method,...args]);return q;};
  return q;
 }});
 const error=(status,code,message)=>Object.assign(new Error(message),{status,code});
 const {requests:[safe]}=await adminCancellationRecords(makeClient(true),error,'history');
 assert.equal(safe.frontdeskReplacement,true);
 assert.equal(safe.contactPhone,'');
 assert.equal(safe.contactSurname,'');
 assert.equal(safe.memberDisplayName,'櫃檯人員預約');
 assert.doesNotMatch(JSON.stringify(safe),/不應回傳|0900000000/);
 const {requests:[ordinaryPhoneBooking]}=await adminCancellationRecords(makeClient(false),error,'history');
 assert.equal(ordinaryPhoneBooking.frontdeskReplacement,false);
 assert.equal(ordinaryPhoneBooking.contactPhone,phone);
});
