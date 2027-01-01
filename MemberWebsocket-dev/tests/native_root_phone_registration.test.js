const {test}=require('node:test');
const assert=require('node:assert/strict');

test('native registration quotes require a live selected shop before and after calculation',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='sample-shop',tenantId='01234567-89ab-4def-8123-123456789abc';
 const workbenchSession='a'.repeat(64), bookingDate='2026-12-22',serviceId='70000000-0000-4000-8000-000000000041';
 const items=[{serviceId,quantity:1}], action='admin.booking.phone.slots';
 const quotes=[],limits=[];
 let enabled=true,active=true,revokeOnQuote=false,sessionChecks=0;
 const handler=createPlatformHandler({
  allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('use the selected workbench, not merchant LINE'),
  readNativePhoneSlots:async(tenant,input)=>{
   quotes.push([tenant.tenantId,input]);
   if(revokeOnQuote)active=false;
   return {totalDurationMinutes:30,storeServiceMinutes:0,slots:[]};
  },
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session'){
    sessionChecks++;
    assert.match(args.p_session_hash,/^[a-f0-9]{64}$/);
    assert.equal(args.p_surface,'admin');
    return active&&args.p_slug===business
     ?{data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:enabled}}}
     :{error:{message:'WORKBENCH_SESSION_INVALID'}};
   }
   assert.equal(name,'consume_api_rate_limit');
   limits.push(args.p_is_write);
   return {data:true};
  }},
 });
 const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,business,surface:'admin',workbenchSession,bookingDate,items,...extra})}));
 const accepted=await send();
 assert.equal(accepted.status,200);
 assert.deepEqual((await accepted.json()).data,{totalDurationMinutes:30,storeServiceMinutes:0,slots:[]});
 assert.deepEqual(quotes,[[tenantId,{bookingDate,items}]]);
 assert.deepEqual(limits,[false]);
 assert.equal(sessionChecks,2);
 assert.equal((await send({business:'different-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 assert.equal((await send({bookingDate:'2026-02-30'})).status,400);
 assert.equal((await send({bookingId:serviceId})).status,400);
 assert.equal((await send({items:[{serviceId,quantity:1,priceAmount:0}]})).status,400);
 assert.equal((await send({items:[...items,...items]})).status,400);
 enabled=false;
 assert.equal((await send()).status,403);
 assert.equal(quotes.length,1);
 enabled=true;
 revokeOnQuote=true;
 const stale=await send();
 assert.equal(stale.status,401);
 assert.equal((await stale.json()).data,undefined);
 assert.equal(quotes.length,2);
});

test('native quote reuses the canonical booking calculator in its verified tenant scope',async()=>{
 const {readFileSync}=require('node:fs');
 const path=require('node:path');
 const {runInNewContext}=require('node:vm');
 const {stripTypeScriptTypes}=require('node:module');
 const tenantId='01234567-89ab-4def-8123-123456789abc';
 const body={bookingDate:'2026-12-22',items:[{serviceId:'70000000-0000-4000-8000-000000000041',quantity:1}]};
 const calls=[];
 const source=readFileSync(path.join(__dirname,'../supabase/functions/booking-api/index.ts'),'utf8');
 const start=source.indexOf('async function readNativePhoneSlots('),end=source.indexOf('export default',start);
 assert.ok(start>=0&&end>start);
 const read=runInNewContext(stripTypeScriptTypes(source.slice(start,end))+'\nreadNativePhoneSlots',{
  scope:{run(context,fn){calls.push(JSON.stringify(context));return fn();}},
  dbClient(input){calls.push(JSON.stringify(input));return 'scoped-db';},
  adminPhoneSlots(db,input){assert.equal(db,'scoped-db');assert.equal(input,body);return {slots:[]};},
  PlatformError:class extends Error{constructor(status,code){super(code);this.status=status;this.code=code;}},
 });
 await assert.rejects(read({tenantId:'public'},body),{status:503});
 assert.deepEqual(calls,[]);
 assert.deepEqual(await read({tenantId},body),{slots:[]});
 assert.deepEqual(calls.map(JSON.parse),[
  {id:tenantId,runtime_schema:'business_'+tenantId.replaceAll('-','')},
  {...body,action:'admin.booking.phone.slots'},
 ]);
});

test('native create routes the already scoped request into its authoritative transaction',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='sample-shop',tenantId='01234567-89ab-4def-8123-123456789abc';
 const serviceId='70000000-0000-4000-8000-000000000041', workbenchSession='c'.repeat(64);
 const requestId='PHONE-00000000-0000-4000-8000-000000000003',bookingDate='2026-12-22';
 const action='admin.booking.phone.create', items=[{serviceId,quantity:1}], writes=[], limits=[];
 const handler=createPlatformHandler({
  allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('do not substitute tenant LINE'),
  registerNativePhoneBooking:async(args,quote)=>{
   writes.push({args,quote});return {bookingId:'result-id',bookingSource:'phone',status:'confirmed'};
  },
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session'){
    return args.p_slug===business?{data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true}}}
     :{error:{message:'WORKBENCH_SESSION_INVALID'}};
   }
   assert.equal(name,'consume_api_rate_limit');limits.push(args.p_is_write);return {data:true};
  }},
 });
 const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,business,surface:'admin',workbenchSession,bookingDate,items,requestId,startTime:'10:30',contactSurname:'',
   contactSalutation:'mr',adminNote:'合成確認',...extra})}));
 const accepted=await send();
 assert.equal(accepted.status,200);
 assert.deepEqual((await accepted.json()).data,{bookingId:'result-id',bookingSource:'phone',status:'confirmed'});
 assert.deepEqual(limits,[true]);
 assert.match(writes[0].args.p_session_hash,/^[a-f0-9]{64}$/);
 assert.notEqual(writes[0].args.p_session_hash,workbenchSession);
 assert.deepEqual({...writes[0].args,p_session_hash:'omitted'},{p_slug:business,p_session_hash:'omitted',p_request_id:requestId,
  p_booking_date:bookingDate,p_start_time:'10:30:00',p_items:items,p_participants:null,p_contact_surname:'',p_contact_salutation:'mr',
  p_contact_phone:null,p_admin_note:'合成確認'});
 assert.equal((await send({business:'different-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 assert.equal((await send({requestId:'unscoped'})).status,400);
 assert.equal((await send({startTime:'24:00'})).status,400);
 assert.equal((await send({contactSalutation:'unknown'})).status,400);
 assert.equal((await send({actor:'not accepted'})).status,400);
 assert.equal(writes.length,1);
});

for(const operation of ['slots','create']){
 test('AC429-R1 root guest '+operation+' accepts the real TEST price payload and keeps the quote separate from authority',async()=>{
  const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
  const window={};
  require('node:vm').runInNewContext(require('node:fs').readFileSync(require.resolve('../booking-price-publishing.js'),'utf8'),{window});
  const origin='https://fixture.test',business='sample-shop',tenantId='01234567-89ab-4def-8123-123456789abc';
  const serviceId='70000000-0000-4000-8000-000000000041',priceVersion='10000000-0000-4000-8000-000000000001';
  const items=[{serviceId,quantity:1}],catalog=[{serviceId,priceVersion,priceAmount:300}];
  const calls=[],create=operation==='create';
  const handler=createPlatformHandler({
   allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('use workbench authority'),
   db:{async rpc(name){
    if(name==='consume_api_rate_limit')return {data:true};
    assert.equal(name,'platform_root_merchant_workbench_session');
    return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true}}};
   }},
   readNativePhoneSlots:async(tenant,input)=>{
    assert.equal(tenant.tenantId,tenantId);
    calls.push({operation:'slots',input,prices:input.expectedPrices});
    return {slots:[]};
   },
   registerNativePhoneBooking:async(input,quote)=>{
    assert.equal(input.p_slug,business);
    assert.equal(Object.hasOwn(input,'expectedPrices'),false);
    calls.push({operation:'create',input,prices:quote.expectedPrices});
    return {bookingId:'phone-test',status:'confirmed'};
   },
  });
  const send=(selection,extra={})=>{
   const body={bookingDate:'2027-01-15',...selection,...create?{requestId:'PHONE-'+crypto.randomUUID(),
    startTime:'10:30',contactSurname:'',contactSalutation:'mr',adminNote:''}:{}};
   const prepared=window.BookingPricePublishing.payload({pricePublishing:true},body,catalog);
   assert.equal(prepared.pricePublishing,true);
   return handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
    body:JSON.stringify({...prepared,action:'admin.booking.phone.'+operation,business,surface:'admin',
     workbenchSession:'a'.repeat(64),...extra})}));
  };
  const participants=[{technicianId:null,gender:'male',items},{technicianId:null,gender:'female',items}];
  for(const selection of [{items},{participants,contactSalutation:'mr'}]){
   const response=await send(selection);
   assert.equal(response.status,200,await response.text());
   const call=calls.pop();
   assert.equal(call.operation,operation);
   assert.deepEqual(call.prices,catalog);
   assert.equal(Object.hasOwn(call.input,'pricePublishing'),false);
   assert.deepEqual(call.input[create?'p_items':'items']??null,selection.items??null);
   assert.deepEqual(call.input[create?'p_participants':'participants']??null,selection.participants??null);
  }
  for(const pricePublishing of [false,'true',1,null])assert.equal((await send({items},{pricePublishing})).status,400);
  for(const expectedPrices of [undefined,null,[],[...catalog,...catalog],[{...catalog[0],priceAmount:-1}],
   [{...catalog[0],priceVersion:'bad'}],[{...catalog[0],serviceId:tenantId}],[{...catalog[0],extra:true}]]){
   const invalid=await send({items},{expectedPrices});
   assert.equal(invalid.status,400);
   assert.equal((await invalid.json()).error.code,'INVALID_BOOKING_PRICE_QUOTE');
  }
  assert.equal((await send({items},{memberId:tenantId})).status,400);
  assert.deepEqual(calls,[]);
  assert.equal((await send({items},{pricePublishing:undefined})).status,200);
  assert.deepEqual(calls[0].prices,catalog);
 });
}
