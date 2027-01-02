const {test}=require('node:test');
const assert=require('node:assert/strict');
test('native membership reads use the bound admin workbench, not caller scope or ordinary login',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {payloadHash}=await import('../supabase/functions/_shared/platform-crypto.mjs');
 const origin='https://fixture.test',business='same-merchant',tenantId='01234567-89ab-4def-8123-123456789abc',key='a'.repeat(64),member='U'+'2'.repeat(32);
 const body={business,surface:'admin',workbenchSession:key};
 let membership=true,booking=false,settingsOnly=false,revoked=false,afterRead=null,expectWrite=false;
 const reads=[];
 const handler=createPlatformHandler({
  allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('native workbench cannot impersonate merchant login'),
  db:{async rpc(name,args){
   if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,expectWrite);return {data:true};}
   if(name==='platform_root_merchant_workbench_session'){
    assert.equal(args.p_surface,'admin');
    assert.equal(args.p_session_hash,await payloadHash(['workbench-session',origin,key]));
    if(revoked)return {error:{message:'PLATFORM_ADMIN_REQUIRED'}};
    if(args.p_slug!==business)return {error:{message:'WORKBENCH_SESSION_INVALID'}};
    return {data:{business,tenantId,actor:'U'+'1'.repeat(32),settingsOnly,features:{membership,booking}}};
   }
   assert.fail('unexpected RPC '+name);
  }},
  readNativeMemberWorkspace:async (tenant,action,input)=>{
   reads.push([tenant.tenantId,action,input]);afterRead?.();
   if(action==='admin.members.list')return {members:[],memberPage:{page:1}};
   if(action==='admin.members.presence.list')return {members:[{lineUserId:member,isOnline:true,onlineSurfaces:['member']}]};
   return {member:{lineUserId:member,...(tenant.features.booking?{memberId:'fixture-360'}:{})},
    records:{bookings:[{title:'disabled module'}],presence:[]},counts:{bookings:1}};
  }
 });
 const send=payload=>handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({...body,...payload})}));
 const list=await send({action:'admin.members.list',memberPage:1,memberPageSize:20,memberQuery:'測試',memberKind:'real'});
 assert.equal(list.status,200);
 const usage=await send({action:'admin.member-records.list',lineUserId:member});
 assert.equal(usage.status,200);
 assert.deepEqual((await usage.json()).data.records.bookings,[]);
 assert.deepEqual(reads,[[tenantId,'admin.members.list',{memberPage:1,memberPageSize:20,memberQuery:'測試',memberKind:'real'}],[tenantId,'admin.member-records.list',{lineUserId:member}]]);
 const presence=await send({action:'admin.members.presence.list',lineUserIds:[member]});
 assert.equal(presence.status,200);
 assert.deepEqual((await presence.json()).data.members,[{lineUserId:member,isOnline:true,onlineSurfaces:['member']}]);
 assert.deepEqual(reads.at(-1),[tenantId,'admin.members.presence.list',{lineUserIds:[member]}]);
 for(const payload of [{lineUserIds:[member],runtimeSchema:'public'},{lineUserIds:Array(101).fill(member)},{lineUserIds:['invalid']}])
  assert.equal((await send({action:'admin.members.presence.list',...payload})).status,400);
 assert.equal((await send({action:'admin.members.presence.list',lineUserIds:[member],business:'other-merchant'})).status,401);
 assert.equal((await send({action:'admin.member-records.list',lineUserId:member,runtimeSchema:'public'})).status,400);
 assert.equal((await send({action:'admin.member-records.list',lineUserId:member,business:'other-merchant'})).status,401);
 assert.equal((await send({action:'admin.member-records.list',lineUserId:member,surface:'frontdesk'})).status,403);
 assert.equal((await send({action:'admin.member.remove',lineUserId:member,surface:'frontdesk'})).status,403);
 expectWrite=true;
 assert.equal((await send({action:'admin.member.remove',lineUserId:member})).status,400);
 expectWrite=false;
 membership=false;
 assert.equal((await send({action:'admin.members.list',memberPage:1,memberPageSize:20})).status,403);
 assert.equal(reads.length,3);
 membership=true;
 const detail=async()=> (await (await send({action:'admin.member-records.list',lineUserId:member})).json()).data;
 booking=true;
 assert.deepEqual((await detail()).member,{lineUserId:member,memberId:'fixture-360'});
 afterRead=()=>{booking=false;};
 const changed=await detail();
 assert.deepEqual(changed.records.bookings,[]);
 assert.deepEqual(changed.member,{lineUserId:member},'AC429: recheck booking access before returning the 360 identifier');
 booking=true;
 afterRead=()=>{settingsOnly=true;};
 assert.deepEqual((await detail()).member,{lineUserId:member});
 settingsOnly=false;
 afterRead=()=>{revoked=true;};
 const denied=await send({action:'admin.members.presence.list',lineUserIds:[member]});
 assert.equal(denied.status,403);
 assert.ok(!(await denied.text()).includes(member));
});

test('native member read uses the actual records projection without fetching closed modules or a test account', async()=>{
 const fs=require('node:fs'), path=require('node:path'), vm=require('node:vm'), {stripTypeScriptTypes}=require('node:module');
 const {PlatformError}=await import('../supabase/functions/_shared/platform-policy.mjs');
 const src=fs.readFileSync(path.join(__dirname,'../supabase/functions/api/index.ts'),'utf8').replace(/^import .*\n/gm,'')
   .replace('export default { fetch:','globalThis.memberApi = { fetch:');
 const context=vm.createContext({businessHandler:(_name,fn)=>fn,PlatformError,Date,Intl,Map,Set,Promise,console});
 vm.runInContext(stripTypeScriptTypes(src),context);
 const member={id:'synthetic-member',line_user_id:'U'+'8'.repeat(32),member_code:'SYNTHETIC',display_name:'Fixture Member'};
 const queries=[];
 let testAccount=false,includeBooking=false;
 const scopedDb={from(table){
  queries.push({table,filters:[],projection:'',memberships:[]});
  const log=queries.at(-1);
  const q={
   select(columns){log.projection=columns;return q;},eq(key,value){log.filters.push([key,value]);return q;},in(key,values){log.memberships.push([key,Array.from(values)]);return q;},
   order(){return q;},
   maybeSingle(){return Promise.resolve({data:testAccount && log.filters.some(([k,v])=>k==='is_test_account'&&v===false)?null:member,error:null});},
   then(resolve,reject){
    const data=includeBooking&&table==='bookings'?[{id:'synthetic-booking',status:'completed'}]:
     includeBooking&&table==='booking_completion_settlements'?[{booking_id:'synthetic-booking',service_minutes:60,
      reward_details:[{pointCardId:'hidden-points-id'}],created_at:'2026-12-01T00:00:00Z'}]:
     table==='event_ticket_claims'?[{event_ticket_id:'ticket-fixture',ticket_title:'不可見票券資料'}]:
     table==='calendar_items'?[{calendar_item_id:'calendar-fixture',source_event_ticket_id:'ticket-fixture',title:'可查看的日曆紀錄'}]:
     table==='audit_logs'?[{id:'record-fixture',action:'user.member.presence.online',detail:{surface:'member',sessionId:'not-for-native-display'},created_at:'2026-12-01T00:00:00Z'}]:[];
    return Promise.resolve({data,error:null}).then(resolve,reject);
   },
  };
  return q;
 }};
 const read=context.memberApi.readNativeAdminMemberWorkspace;
 const result=await read(scopedDb,'admin.member-records.list',{lineUserId:member.line_user_id},{membership:true});
 assert.equal(Object.hasOwn(result.member,'memberId'),false,'a closed booking module does not expose the proxy identifier');
 assert.deepEqual(queries.map(x=>x.table),['members','audit_logs']);
 assert.deepEqual(queries[0].filters,[['line_user_id',member.line_user_id],['is_test_account',false]]);
 assert.equal(result.counts.presence,1);
 assert.equal(Object.hasOwn(result.records.presence[0],'sessionId'),false);
 assert.equal(JSON.stringify(result).includes('not-for-native-display'),false);
 queries.length=0;
 const calendarOnly=await read(scopedDb,'admin.member-records.list',{lineUserId:member.line_user_id},{membership:true,calendar:true,events:false});
 assert.equal(calendarOnly.counts.calendar,1);
 assert.equal(calendarOnly.records.calendar[0].title,'可查看的日曆紀錄');
 assert.equal(calendarOnly.counts.eventTickets,0);
 assert.equal(calendarOnly.records.calendar[0].relatedTicketTitle,'');
 assert.equal(JSON.stringify(calendarOnly).includes('不可見票券資料'),false);
 const association=queries.find(q=>q.table==='event_ticket_claims');
 assert.equal(association.projection,'event_ticket_id');
 assert.deepEqual(association.filters,[['member_id',member.id]]);
 assert.deepEqual(queries.find(q=>q.table==='calendar_items').memberships,[['source_event_ticket_id',['ticket-fixture']]]);
 queries.length=0;
 const presenceQueries=[];
 const presenceDb={from(table){
  const query={table,filters:[]};presenceQueries.push(query);
  const q={select(columns){query.columns=columns;return q;},in(k,v){query.filters.push([k,Array.from(v)]);return q;},
    eq(k,v){query.filters.push([k,v]);return q;},is(){return q;},gte(){return q;},order(){return q;},
    then(resolve,reject){return Promise.resolve({data:table==='members'?[member]:
      [{member_id:member.id,surface:'member',last_seen_at:'2026-12-01T00:00:00Z',session_id:'SECRET'}],error:null}).then(resolve,reject);}};
  return q;
 }};
 const presence=await read(presenceDb,'admin.members.presence.list',{lineUserIds:[member.line_user_id]},{membership:true});
 assert.ok(presence.members[0].isOnline);
 assert.equal(JSON.stringify(presence).includes('SECRET'),false);
 assert.deepEqual(presenceQueries[0].filters,[['line_user_id',[member.line_user_id]],['is_test_account',false]]);
 assert.equal(presenceQueries[1].columns,'member_id,surface,last_seen_at');
 queries.length=0;includeBooking=true;
 const noPoints=await read(scopedDb,'admin.member-records.list',{lineUserId:member.line_user_id},{membership:true,booking:true,points:false});
 assert.equal(noPoints.member.memberId,member.id,'AC429: use the 360 detail row to open the existing exact-member proxy');
 assert.equal(queries.filter(q=>q.table==='members').length,1);
 const settlementQuery=queries.find(q=>q.table==='booking_completion_settlements');
 assert.equal(settlementQuery.projection,'booking_id,service_minutes,created_at');
 assert.equal(noPoints.records.bookings[0].settlement.serviceMinutes,60);
 assert.equal(noPoints.records.bookings[0].settlement.rewardDetails,null);
 assert.doesNotMatch(JSON.stringify(noPoints),/hidden-points-id/);
 testAccount=true;
 await assert.rejects(read(scopedDb,'admin.member-records.list',{lineUserId:member.line_user_id},{membership:true}),
  e=>e.status===404&&e.code==='MEMBER_NOT_FOUND');
});

test('native calendar copy reads only the selected enabled merchant day and rechecks the workbench before returning it',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const {payloadHash}=await import('../supabase/functions/_shared/platform-crypto.mjs');
 const origin='https://fixture.test',business='same-merchant',tenantId='01234567-89ab-4def-8123-123456789abc',key='a'.repeat(64),date='2026-12-15';
 const request={action:'admin.booking.calendar.day-copy',business,surface:'admin',workbenchSession:key,date};
 let enabled=true,revoked=false,revokeAfterRead=false;
 const reads=[];
 const handler=createPlatformHandler({
  allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('a native read must not substitute a merchant identity'),
  db:{async rpc(name,args){
   if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,false);return {data:true};}
   assert.equal(name,'platform_root_merchant_workbench_session');
   if(args.p_slug!==business||args.p_surface!=='admin'||args.p_session_hash!==await payloadHash(['workbench-session',origin,key]))
    return {error:{message:'WORKBENCH_SESSION_INVALID'}};
   if(revoked)return {error:{message:'PLATFORM_ADMIN_REQUIRED'}};
   return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:enabled}}};
  }},
  readNativeBookingDay:async (tenant,day)=>{
   reads.push([tenant.tenantId,day]);
   if(revokeAfterRead)revoked=true;
   return {date:day,bookings:[{name:'Synthetic day record'}]};
  },
 });
 const send=extra=>handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({...request,...extra})}));
 const result=await send({});
 assert.equal(result.status,200);
 assert.deepEqual((await result.json()).data,{date,bookings:[{name:'Synthetic day record'}]});
 assert.equal((await send({date:'2026-02-30'})).status,400);
 assert.equal((await send({runtimeSchema:'public'})).status,400);
 assert.equal((await send({business:'other-merchant'})).status,401);
 assert.equal((await send({surface:'frontdesk'})).status,403);
 enabled=false;
 assert.equal((await send({})).status,403);
 assert.deepEqual(reads,[[tenantId,date]]);
 enabled=true;
 revokeAfterRead=true;
 const withheld=await send({});
 assert.equal(withheld.status,403);
 assert.ok(!(await withheld.text()).includes('Synthetic day record'));
});

test('native legacy cancellation reads remain scoped, review is retired without writing',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', business='same-merchant', tenantId='01234567-89ab-4def-8123-123456789abc';
 const session='a'.repeat(64), bookingId='10000000-0000-4000-8000-000000000001', expectedUpdatedAt='2026-12-15T02:00:00Z';
 const queue='admin.booking.cancellation.queue', review='admin.booking.cancellation.review';
 const calls=[], limits=[];
 let enabled=true, revoked=false;
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('never substitute merchant identity'),
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session'){
    if(args.p_slug!==business||revoked)return {error:{message:'WORKBENCH_SESSION_INVALID'}};
    return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:enabled}}};
   }
   if(name==='consume_api_rate_limit'){limits.push(args.p_is_write);return {data:true};}
   calls.push([name,args]);
   assert.equal(args.p_slug,business);
   assert.match(args.p_session_hash,/^[a-f0-9]{64}$/);
   return name.endsWith('_queue')?{data:{requests:[{bookingId}]}}
    :args.p_decision==='rejected'?{error:{message:'CANCELLATION_NOT_PENDING'}}:{data:{booking:{bookingId,status:'cancelled',decision:'approved'}}};
  }},
 });
 const send=(action,extra={})=>handler(new Request('https://fixture.test/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({action,business,surface:'admin',workbenchSession:session,...extra})}));
 const list=await send(queue);
 assert.equal(list.status,200);
 assert.deepEqual((await list.json()).data.requests,[{bookingId}]);
 const decision={bookingId,expectedUpdatedAt,decision:'approved'};
 const retired=await send(review,decision);assert.equal(retired.status,410);
 assert.equal((await retired.json()).error.code,'CANCELLATION_APPROVAL_RETIRED');
 assert.deepEqual(limits,[false,true]);
 assert.deepEqual(calls.map(([name])=>name),['platform_root_native_cancellation_queue']);
 const conflict=await send(review,{...decision,decision:'rejected'});
 assert.equal(conflict.status,410);
 assert.equal((await conflict.json()).error.code,'CANCELLATION_APPROVAL_RETIRED');
 assert.equal((await send(review,{...decision,p_actor:'custom'})).status,400);
 assert.equal((await send(review,{...decision,decision:'cancelled'})).status,400);
 assert.equal((await send(review,{...decision,expectedUpdatedAt:'invalid'})).status,409);
 assert.equal((await send(queue,{business:'other-merchant'})).status,401);
 assert.equal((await send(queue,{surface:'frontdesk'})).status,403);
 enabled=false;
 assert.equal((await send(review,decision)).status,403);
 revoked=true;
 assert.equal((await send(queue)).status,401);
 assert.equal(calls.length,1);
});

test('total admin can submit participant technician assignments for a selected shop at the current booking version', async () => {
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', business='same-merchant', tenantId='01234567-89ab-4def-8123-123456789abc';
 const session='a'.repeat(64), bookingId='10000000-0000-4000-8000-000000000001', expectedUpdatedAt='2026-12-15T02:00:00Z';
 const participants=[{position:1,technicianId:'20000000-0000-4000-8000-000000000002'},{position:2,technicianId:''}];
 const calls=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('use only the selected-shop workbench session'),
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session')return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true}}};
   if(name==='consume_api_rate_limit')return {data:args.p_is_write===true};
   calls.push([name,args]);
   return {data:{bookingId}};
  }},
 });
 const send=extra=>handler(new Request('https://fixture.test/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({action:'admin.booking.participants.technicians.update',business,surface:'admin',workbenchSession:session,bookingId,expectedUpdatedAt,participants,...extra})}));
 const result=await send({});
 assert.equal(result.status,200);
 assert.equal(calls.length,1);
 assert.equal(calls[0][0],'platform_root_native_booking_technicians_update');
 assert.equal(calls[0][1].p_slug,business);
 assert.equal(calls[0][1].p_booking,bookingId);
 assert.equal(calls[0][1].p_expected,expectedUpdatedAt);
 assert.deepEqual(calls[0][1].p_participants,participants);
 assert.match(calls[0][1].p_session_hash,/^[a-f0-9]{64}$/);
});

test('total admin reads only one date of technician-edit projections as a read request',async()=>{
 const {createPlatformHandler}=await import('../supabase/functions/_shared/platform-handler.mjs');
 const origin='https://fixture.test', business='same-merchant', tenantId='01234567-89ab-4def-8123-123456789abc';
 const session='a'.repeat(64), date='2026-12-15';
 const calls=[];
 const handler=createPlatformHandler({allowedOrigins:new Set([origin]),verifyIdentity:()=>assert.fail('do not substitute merchant identity'),
  db:{async rpc(name,args){
   if(name==='platform_root_merchant_workbench_session')return {data:{business,tenantId,actor:'U'+'1'.repeat(32),features:{booking:true}}};
   if(name==='consume_api_rate_limit')return {data:args.p_is_write===false};
   calls.push([name,args]);return {data:{bookings:[],technicians:[]}};
  }},
 });
 const send=extra=>handler(new Request('https://fixture.test/functions/v1/platform-api',
  {method:'POST',headers:{Origin:origin},body:JSON.stringify({action:'admin.booking.participants.technicians.list',business,surface:'admin',workbenchSession:session,date,...extra})}));
 assert.equal((await send({})).status,200);
 assert.equal(calls[0][0],'platform_root_native_booking_technicians_list');
 assert.equal(calls[0][1].p_date,date);
 assert.deepEqual(Object.keys(calls[0][1]).sort(),['p_date','p_session_hash','p_slug']);
 assert.equal((await send({date:'2026-02-31'})).status,400);
 assert.equal((await send({bookingId:'unrelated'})).status,400);
 assert.equal(calls.length,1);
});
