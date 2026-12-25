const {test}=require('node:test');
const assert=require('node:assert/strict');

test('total admin writes service selections through the bound same-shop workbench at the current booking version', async ()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', business='same-merchant', tenantId='01234567-89ab-4def-8123-123456789abc';
 const session='a'.repeat(64), bookingId='10000000-0000-4000-8000-000000000001', expectedUpdatedAt='2026-12-15T02:00:00Z';
 const serviceId='20000000-0000-4000-8000-000000000002', date='2026-12-15';
 const items=[{serviceId,quantity:1}], participants=[{position:1,items}];
 const list='admin.booking.participants.items.list', write='admin.booking.participants.items.update';
 const calls=[], limits=[];
 let enabled=true, valid=true;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('do not substitute merchant identity'),
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session'){
    if(!valid||args.p_slug!==business)return {error:{message:'WORKBENCH_SESSION_INVALID'}};
    return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:enabled}}};
   }
   if(name==='consume_api_rate_limit'){limits.push(args.p_is_write);return {data:true};}
   calls.push([name,args]);return {data:{bookingId}};
  }},
 });
 const send=(action,extra)=>handler(new Request('https://fixture.test/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({action,business,surface:'admin',workbenchSession:session,...extra})}));
 assert.equal((await send(list,{date})).status,200);
 const payload={bookingId,expectedUpdatedAt,participants};
 assert.equal((await send(write,payload)).status,200);
 assert.deepEqual(limits,[false,true]);
 assert.equal(calls[0][0],'platform_root_native_booking_service_items_list');
 assert.deepEqual(Object.keys(calls[0][1]).sort(),['p_date','p_session_hash','p_slug']);
 assert.match(calls[0][1].p_session_hash,/^[a-f0-9]{64}$/);
 assert.deepEqual(calls[1],['platform_root_native_booking_service_items_update',{
  p_slug:business,p_session_hash:calls[0][1].p_session_hash,p_booking:bookingId,p_expected:expectedUpdatedAt,p_participants:participants,
 }]);
 for(const bad of [
  {participants:[...participants,{position:2,items}]},{participants:[{position:2,items}]},
  {participants:[{position:1,items:[...items,...items]}]},{participants:[{position:1,items:[{serviceId,quantity:3}]}]},
  {participants:[{position:1,items:[{serviceId,quantity:1,price:0}]}]},
  {bookingId:'invalid'},{actor:'not-caller-supplied'},
 ])assert.equal((await send(write,{...payload,...bad})).status,400);
 assert.equal((await send(write,{...payload,expectedUpdatedAt:'invalid'})).status,409);
 assert.equal((await send(write,{...payload,business:'other-merchant'})).status,401);
 assert.equal((await send(write,{...payload,surface:'frontdesk'})).status,403);
 enabled=false;
 assert.equal((await send(write,payload)).status,403);
 valid=false;
 assert.equal((await send(list,{date})).status,401);
 assert.equal(calls.length,2);
});


test('new workbench entry, transport and booking renderer are independently cache-busted', ()=>{
 const {readFileSync}=require('node:fs'),{join}=require('node:path');
 const read=name=>readFileSync(join(__dirname,'../admin',name),'utf8');
 const html=read('index.html');
 assert.match(html,/native-admin-workbench\.js\?[^"]+root-booking-service-items=20261215-1/);
 assert.match(html,/booking-panel\.js\?[^"]+root-booking-service-items=20261215-1/);
 assert.match(read('booking-panel.js'),/searchParams\.set\('root-booking-service-items', '20261215-1'\)/);
});

test('native ordinary booking edit list reads a bounded date in the selected workbench only',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='same-merchant',surface='admin',workbenchSession='b'.repeat(64),date='2026-12-16';
 const calls=[];
 let live=true,enabled=true;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('merchant login not allowed'),db:{async rpc(name,args){
  if(name==='platform_root_merchant_workbench_session')return live&&args.p_slug===business
   ?{data:{business,tenantId:'01234567-89ab-4def-8123-123456789abc',actor:'U'+'1'.repeat(32),features:{booking:enabled}}}
   :{error:{message:'WORKBENCH_SESSION_INVALID'}};
  if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,false);return {data:true};}
  calls.push([name,args]);return {data:{bookings:[],groups:{}}};
 }}});
 const send=(extra={})=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:'admin.booking.participants.edit-list',business,surface,workbenchSession,date,...extra})}));
 const accepted=await send();
 assert.equal(accepted.status,200);
 assert.equal(calls[0][0],'platform_root_native_booking_edit_list');
 assert.deepEqual({...calls[0][1],p_session_hash:'omitted'},{p_slug:business,p_date:date,p_session_hash:'omitted'});
 assert.match(calls[0][1].p_session_hash,/^[a-f0-9]{64}$/);
 assert.equal((await send({date:'not-a-date'})).status,400);
 assert.equal((await send({range:30})).status,400);
 assert.equal((await send({business:'other-merchant'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 enabled=false;
 assert.equal((await send()).status,403);
 live=false;
 assert.equal((await send()).status,401);
 assert.equal(calls.length,1);
});

test('AC952-012 native day read adds only tenant-bound reply notice records and rechecks revocation',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test',business='same-merchant',tenantId='01234567-89ab-4def-8123-123456789abc';
 const id='10000000-0000-4000-8000-000000000001',pending='10000000-0000-4000-8000-000000000002';
 const records=[{status:'accepted',time:'2026-12-25T09:00:00Z'}];
 let live=true,revoke=false,reads=0;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('not merchant login'),
  readNativeLineReplyMemberNotices:async(tenant,ids)=>{
   assert.deepEqual(tenant,{tenantId});assert.deepEqual(ids,[id]);reads++;
   if(revoke)live=false;
   return new Map([[id,records],[pending,records]]);
  },
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session')return live&&args.p_slug===business
    ?{data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true}}}:{error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(name==='consume_api_rate_limit')return {data:true};
   assert.equal(name,'platform_root_native_booking_edit_list');
   return {data:{bookings:[{bookingId:id,status:'confirmed'},{bookingId:pending,status:'pending'}],groups:{}}};
  }}});
 const send=()=>handler(new Request(origin+'/functions/v1/platform-api',{method:'POST',headers:{Origin:origin},
  body:JSON.stringify({action:'admin.booking.participants.edit-list',business,surface:'admin',workbenchSession:'b'.repeat(64),date:'2026-12-25'})}));
 const good=await send();assert.equal(good.status,200);
 assert.deepEqual((await good.json()).data.bookings,[{bookingId:id,status:'confirmed',lineReplyMemberNotices:records},{bookingId:pending,status:'pending'}]);
 assert.equal(reads,1);
 revoke=true;const denied=await send();assert.equal(denied.status,401);assert.doesNotMatch(await denied.text(),/accepted/);
});
