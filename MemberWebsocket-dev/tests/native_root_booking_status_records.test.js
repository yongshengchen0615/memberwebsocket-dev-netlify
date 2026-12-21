'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');

test('native status history accepts only a listed read and verifies selected merchant access before and after it',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {DEFAULT_ENTITLEMENTS}=await import('../supabase/functions/_shared/platform-entitlements.mjs');
 const business='fixture-shop',tenantId='01234567-89ab-4def-8123-123456789abc',origin='https://fixture.test';
 const actor='U'+'8'.repeat(32), schema='business_'+tenantId.replaceAll('-','');
 const action='admin.booking.status.records',features={booking:true};
 let scope={tenantId,actor,business,features}, current={id:tenantId,slug:business,runtime_schema:schema,
   status:'active',version:1,isolation_verified_at:'2025-01-01',isolation_version:'business-v1-20261019',
   entitlements:DEFAULT_ENTITLEMENTS,features};
 let afterRead=()=>{};
 const reads=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('no merchant login'),
  readNativeBookingStatusRecords:async(tenant,view)=>{
    reads.push({tenant,view});afterRead();return [{bookingId:'synthetic-only',status:view==='all'?'completed':view}];
  },
  db:{rpc:async(name,args)=>{
    if(name==='platform_root_merchant_workbench_session'){
     assert.equal(args.p_surface,'admin');
     return args.p_slug===business?{data:{...scope}}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
    }
    if(name==='platform_business_context_v2'){
      assert.deepEqual(args,{p_actor:null,p_slug:business});return {data:current};
    }
    assert.equal(name,'consume_api_rate_limit');assert.equal(args.p_is_write,false);return {data:true};
  }}});
 const send=(fields={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action,surface:'admin',workbenchSession:'a'.repeat(64),business,view:'confirmed',...fields})}));
 for(const fields of [{view:'pending'},{view:'cancelled'},{view:undefined},{tenantId},{bookingId:tenantId},{limit:99999},{date:'2026-01-01'}])
  assert.equal((await send(fields)).status,400,JSON.stringify(fields));
 assert.equal((await send({business:'other-shop'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 scope={...scope,settingsOnly:true};assert.equal((await send()).status,403);
 scope={...scope,settingsOnly:false};
 current={...current,runtime_schema:'other'};assert.equal((await send()).status,403);
 assert.equal(reads.length,0);
 current={...current,runtime_schema:schema};
 for(const view of ['confirmed','completed','no_show','all']){
  const res=await send({view});
  assert.equal(res.status,200);
  assert.equal(res.headers.get('cache-control'),'no-store');
  assert.deepEqual((await res.json()).data,{bookings:[{bookingId:'synthetic-only',status:view==='all'?'completed':view}]});
 }
 assert.deepEqual(reads.map(row=>row.tenant),Array(4).fill({tenantId}));
 afterRead=()=>{current={...current,version:2};};
 assert.equal((await send()).status,409);
 afterRead=()=>{scope={...scope,actor:'U'+'6'.repeat(32)};};
 const revoked=await send();
 assert.equal(revoked.status,401);
 assert.doesNotMatch(await revoked.text(),/synthetic-only/);
});

test('status records retain the ordinary date windows, avoid duplicate bookings and hydrate only bounded matching rows',async()=>{
 const {readFileSync}=require('node:fs');
 const vm=require('node:vm');
 const {stripTypeScriptTypes}=require('node:module');
 const source=readFileSync(new URL('../supabase/functions/booking-api/index.ts','file://'+__filename),'utf8');
 const context=vm.createContext({
  taipeiDate:()=> '2026-12-21',
  addDays:(today,offset)=>{
   assert.equal(today,'2026-12-21');assert.equal(offset,-7);return '2026-12-14';
  },
  mapDatabaseError:err=>err,
  hydrateBookings:async(db,rows)=>{
   db.slices.push(rows.map(row=>row.id));
   return rows.map(row=>({bookingId:row.id,status:row.status,requestId:'not-part-of-this-screen'}));
  },
 });
 vm.runInContext(stripTypeScriptTypes(source.slice(
  source.indexOf('type AdminBookingRecordView'),source.indexOf('async function adminBookingSummary('))),context);
 const row=(id,status,day)=>({id,status,booking_date:day,start_time:'09:00'});
 const pending=row('p-recent','pending','2026-12-19');
 const late=row('n-recent','no_show','2026-12-17');
 const recent=[pending,late,row('a-1','confirmed','2026-12-19'),...Array.from({length:85},(_,idx)=>row('d-'+idx,'completed','2026-12-20'))];
 const fixtures={250:[row('p-past','pending','2026-11-11'),pending],400:recent,100:[late,row('n-past','no_show','2026-11-05')]};
 function database(){
  return {queries:[],slices:[],from(table){
   assert.equal(table,'bookings');
   const steps=[];
   this.queries.push(steps);
   const q={then(ok,fail){
    const maximum=steps.find(([method])=>method==='limit')[1];
    return Promise.resolve({data:fixtures[maximum],error:null}).then(ok,fail);
   }};
   for(const method of ['select','eq','gte','order','limit'])q[method]=(...args)=>{steps.push([method,...args]);return q;};
   return q;
  }};
 }
 const normal=database();
 const legacy=await context.adminBookings(normal);
 assert.deepEqual(normal.queries.map(q=>q.find(x=>x[0]==='limit')[1]),[250,400,100]);
 assert.equal(normal.slices.length,1);
 assert.ok(legacy.every(row=>row.requestId));
 for(const [view,limits,expectedSlices] of [
  ['confirmed',[400],[1]],['completed',[400],[40,40,5]],['no_show',[400,100],[2]],['all',[250,400,100],[40,40,10]],
 ]){
  const client=database();
  const rows=await context.adminBookings(client,view);
  assert.deepEqual(client.queries.map(q=>q.find(x=>x[0]==='limit')[1]),limits);
  assert.deepEqual(client.queries.find(q=>q.some(x=>x[0]==='limit'&&x[1]===400)).find(x=>x[0]==='gte'),['gte','booking_date','2026-12-14']);
  assert.deepEqual(client.slices.map(slice=>slice.length),expectedSlices);
  const expected=legacy.filter(row=>view==='all'||row.status===view).map(row=>row.bookingId);
  assert.deepEqual(Array.from(rows,row=>row.bookingId),Array.from(expected));
  assert.equal(new Set(expected).size,expected.length);
  assert.equal(rows.some(row=>Object.hasOwn(row,'requestId')),false);
 }
});
