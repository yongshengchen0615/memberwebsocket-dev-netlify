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
  readLineReplyMemberNotices:(await import('../supabase/functions/_shared/line-reply-member-notice-records.mjs')).readLineReplyMemberNotices,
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

test('only the current confirmed booking with the matching successful system audit gets the LINE badge projection', async()=>{
 const {readFileSync}=require('node:fs');
 const vm=require('node:vm');
 const {stripTypeScriptTypes}=require('node:module');
 const source=readFileSync(new URL('../supabase/functions/booking-api/index.ts','file://'+__filename),'utf8');
 const actor='system:line-quoted-reply';
 const ids=Array.from({length:8},(_,i)=>'01234567-89ab-4def-8123-123456789ab'+i);
 const rows=ids.map((id,i)=>({id,status:i===6?'cancelled':i===7?'pending':'confirmed',confirmed_by:i===1?'U'+'a'.repeat(32):actor,confirmed_at:'2026-12-23T09:00:00Z',booking_date:'2026-12-24',start_time:'09:00'}));
 const audits=[
  {target_id:ids[0]},
  {target_id:ids[1]},
  {target_id:ids[2],actor_role:'admin'},
  {target_id:ids[3],result:'failed'},
  {target_id:ids[4],metadata:{source:'manual'}},
  // id 5 unknown history
  {target_id:ids[6]},
  {target_id:ids[7]},
 ].map(a=>({actor_line_user_id:actor,actor_role:'system',target_type:'booking',action:'BOOKING_CONFIRMED',result:'success',metadata:{source:'line-quoted-reply',previousStatus:'pending'},...a}));
 const queryLog=[];
 let auditError=false;
 const db={from(table){
  let data=table==='bookings'?rows:audits;
  const q={then(ok,fail){return Promise.resolve({data,error:table==='booking_audit_events'&&auditError?{message:'unavailable'}:null}).then(ok,fail)}};
  for(const method of ['select','eq','gte','order','limit','in'])q[method]=(...args)=>{
   queryLog.push([table,method,...args]);
   if(table==='booking_audit_events'){
    if(method==='eq')data=data.filter(row=>args[0].startsWith('metadata->>')?row.metadata?.[args[0].slice(11)]===args[1]:row[args[0]]===args[1]);
    if(method==='in')data=data.filter(row=>args[1].includes(row[args[0]]));
   }
   return q;
  };return q;
 }};
 const context=vm.createContext({readLineReplyMemberNotices:(await import('../supabase/functions/_shared/line-reply-member-notice-records.mjs')).readLineReplyMemberNotices,taipeiDate:()=> '2026-12-24',addDays:()=> '2026-12-17',
  hydrateBookings:async(db,rows)=>rows.map(r=>({bookingId:r.id,status:r.status,requestId:'private'})),mapDatabaseError:e=>e});
 vm.runInContext(stripTypeScriptTypes(source.slice(source.indexOf('type AdminBookingRecordView'),source.indexOf('async function adminBookingSummary('))),context);
 for(const view of ['confirmed','all',undefined]){
  const output=await context.adminBookings(db,view);
  assert.deepEqual(Array.from(output.filter(b=>b.lineReplyConfirmed===true),b=>b.bookingId),[ids[0]]);
  for(const row of output)assert.equal(JSON.stringify(row).includes(actor),false);
 }
 auditError=true;
 const unavailable=await context.adminBookings(db,'confirmed');
 assert.equal(unavailable.length,6);
 assert.equal(unavailable.some(row=>row.lineReplyConfirmed===true),false);
 assert.ok(queryLog.some(q=>q[0]==='booking_audit_events'&&q[1]==='in'&&q[2]==='target_id'));
 const badgeQueries=queryLog.filter((q,i)=>q[0]==='booking_audit_events'&&q[1]==='in'&&queryLog[i-1]?.[2]==='target_id');
 assert.ok(badgeQueries.length>0);
 assert.ok(badgeQueries.every(q=>!q[3].includes(ids[1])&&!q[3].includes(ids[6])&&!q[3].includes(ids[7])));
 const noticeQueries=queryLog.filter((q,i)=>q[0]==='booking_audit_events'&&q[1]==='in'&&queryLog[i-1]?.[2]==='target_id,created_at');
 assert.ok(noticeQueries.length>0&&noticeQueries.every(q=>!q[3].includes(ids[1])));
});
