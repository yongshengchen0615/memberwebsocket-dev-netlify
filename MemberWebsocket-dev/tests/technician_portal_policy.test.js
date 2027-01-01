const {test}=require('node:test');
const assert=require('node:assert/strict');
const tenantId='11111111-1111-4111-8111-111111111111';
const techId='22222222-2222-4222-8222-222222222222';
const vacationId='33333333-3333-4333-8333-333333333333';
const lineUserId='U'+'a'.repeat(32);
const origin='https://testing.example';
const key=Buffer.alloc(32,7).toString('base64');
const issuedAtMs=Date.now();
const context={enabled:true,tenantId,loginChannelId:'20001',messagingChannelId:'20002',liffId:'20001-Liff',oaId:'@technician',name:'Fixture',revision:2};
const token='fixture-credential-only-not-a-real-token';
const identity={lineUserId,issuedAtMs,displayName:'Old LINE name'};
const imports=async()=>({
  ...await import('../supabase/functions/_shared/technician-handler.mjs'),
  ...await import('../supabase/functions/_shared/technician-admin.mjs'),
  ...await import('../supabase/functions/_shared/technician-availability.mjs'),
  ...await import('../supabase/functions/_shared/platform-crypto.mjs'),
  ...await import('../supabase/functions/_shared/platform-policy.mjs'),
});
const req=(body,reqOrigin=origin)=>new Request('https://edge.example/tech-portal-api',{
  method:'POST',headers:{'Content-Type':'application/json',Origin:reqOrigin},body:JSON.stringify({business:'shop-a',...body}),
});
const memberWrite=(action,body)=>req({action,idToken:'fixture',...body});
const tenant={id:tenantId,features:{booking:true}};

test('TECH-001 public only emits technician LIFF/OA and validates origin before any access',async()=>{
  const {createTechnicianHandler}=await imports();
  let calls=0;
  const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,
    db:{rpc:async name=>{calls++;return {data:name==='platform_technician_public'?{...context,applicationPageTitle:'網頁抬頭'}:true};}},
    verifyIdentity:async()=>assert.fail('public does not verify an ID token')});
  assert.equal((await handle(req({action:'technician.public'},'https://elsewhere.example'))).status,403);
  assert.equal(calls,0);
  const res=await handle(req({action:'technician.public'}));
  assert.equal(res.status,200);
  assert.deepEqual((await res.json()).data,{business:'shop-a',name:'Fixture',enabled:true,liffId:'20001-Liff',oaId:'@technician'});
  assert.equal(calls,2);
});

test('TECH-002 application uses current merchant OA proof; rejects wrong subject and ignores client identity/config',async()=>{
  const {createTechnicianHandler,sealCredentials,technicianCredentialScope}=await imports();
  const envelope=await sealCredentials(technicianCredentialScope(tenantId),{channelAccessToken:token},key);
  const writes=[];let matching=false;
  const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,
    db:{rpc:async(name,args)=>{
      if(name==='platform_technician_public')return {data:{...context,applicationPageTitle:'經絡預約服務站'}};
      if(name==='platform_technician_credentials'){assert.deepEqual(args,{p_tenant_id:tenantId,p_messaging_channel_id:'20002',p_revision:2});return {data:{envelope}};}
      if(name==='platform_technician_request'){writes.push(args);return {data:{applicationSubmitted:writes.length===1,application:{status:'pending'}}};}
      assert.equal(name,'consume_api_rate_limit');return {data:true};
    }},
    verifyIdentity:async(idToken,expected)=>{assert.equal(expected,context.loginChannelId);assert.equal(idToken,'fixture');return identity;},
    fetchImpl:async(url,opts)=>{
      assert.equal(url,'https://api.line.me/v2/bot/profile/'+lineUserId);
      assert.equal(opts.headers.Authorization,'Bearer '+token);
      return Response.json({userId:matching?lineUserId:'U'+'b'.repeat(32),displayName:'Verified technician'});
    },
  });
  assert.equal((await handle(memberWrite('technician.apply'))).status,409);assert.equal(writes.length,0);
  matching=true;
  const response=await handle(memberWrite('technician.apply',{displayName:'forged',lineUserId:'forged',verifiedConfigRevision:999,technicianId:techId,applicationPageTitle:'其他商家抬頭'}));
  assert.equal(response.status,200);
  assert.equal((await response.json()).data.applicationPageTitle,'經絡預約服務站');
  assert.deepEqual(writes[0],{p_actor:lineUserId,p_tenant_id:tenantId,p_channel_id:'20001',p_issued_at:new Date(issuedAtMs).toISOString(),
    p_action:'apply',p_body:{displayName:'Verified technician',oaVerified:true,verifiedMessagingChannelId:'20002',verifiedConfigRevision:2}});
  const replay=await handle(memberWrite('technician.apply'));
  assert.equal(Object.hasOwn((await replay.json()).data,'applicationPageTitle'),false);
});

test('TECH-003 write validates explicit dates and only forwards authorized self-service fields',async()=>{
  const {createTechnicianHandler}=await imports();const writes=[];
  const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,verifyIdentity:async()=>identity,
    db:{rpc:async(name,args)=>{
      if(name==='platform_technician_public')return {data:context};
      if(name==='platform_technician_request'){writes.push(args);return {error:{message:'TECHNICIAN_LINK_REQUIRED'}};}
      return {data:true};
    }},fetchImpl:async()=>assert.fail('not an OA operation')});
  assert.equal((await handle(memberWrite('technician.vacation.add',{startDate:'2030-02-30',endDate:'2030-03-04'}))).status,400);
  assert.equal((await handle(memberWrite('technician.schedule.save',{workStartTime:'19:30',workEndTime:'19:30'}))).status,400);
  const forbidden=await handle(memberWrite('technician.vacation.remove',{vacationId,technicianId:techId}));
  assert.equal(forbidden.status,403);
  assert.equal((await forbidden.json()).error.code,'TECHNICIAN_LINK_REQUIRED');
  assert.deepEqual(writes[0].p_body,{vacationId});
});

test('TECH-BATCH-001 only verified scope and validated distinct dates enter one batch RPC',async()=>{
  const {createTechnicianHandler}=await imports(),writes=[];
  const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,verifyIdentity:async()=>identity,
    db:{rpc:async(name,args)=>{
      if(name==='platform_technician_public')return {data:context};
      if(name==='consume_api_rate_limit')return {data:true};
      assert.equal(name,'platform_technician_vacations_add_batch');writes.push(args);return {data:{vacations:[]}};
    }},fetchImpl:async()=>assert.fail('not an OA operation')});
  for(const dates of [[],['2030-02-30'],['2030-02-02','2030-02-02'],Array(63).fill('2030-02-02')])
    assert.equal((await handle(memberWrite('technician.vacation.save',{dates}))).status,400);
  assert.equal(writes.length,0);
  assert.equal((await handle(memberWrite('technician.vacation.save',{
    dates:['2030-03-02','2030-02-02'],reason:'  休假  ',technicianId:techId,tenantId:'forged',actor:'forged'
  }))).status,200);
  assert.deepEqual(writes,[{p_actor:lineUserId,p_tenant_id:tenantId,p_channel_id:context.loginChannelId,
    p_issued_at:new Date(issuedAtMs).toISOString(),p_body:{dates:['2030-02-02','2030-03-02']}}]);
});

test('TECH-004 admin credential save is permission-gated before provider requests and encrypts a verified merchant token',async()=>{
  const {technicianAdmin,openCredentials,technicianCredentialScope}=await imports();
  let permitted=false,saved,fetches=0;
  const common={tenant,actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),encryptionKey:()=>key,
    body:{action:'platform.technician.settings.save',expectedVersion:2,settings:context,channelAccessToken:token},
    db:{rpc:async(name,args)=>{
      assert.equal(name,'platform_technician_admin');assert.equal(args.p_tenant_id,tenantId);
      if(args.p_action==='get')return {data:{canEditSettings:permitted,version:2}};
      saved=args.p_body;
      return {data:{version:3,technician:{oaId:'@technician',hasChannelAccessToken:true}}};
    }},
    fetchImpl:async url=>{
      fetches++;
      if(url.endsWith('/oauth/verify'))return Response.json({client_id:'20002',expires_in:999});
      return Response.json({basicId:'@technician',userId:lineUserId});
    },
  };
  await assert.rejects(technicianAdmin(common),e=>e.status===403);
  assert.equal(fetches,0);
  permitted=true;
  const returned=await technicianAdmin(common);
  assert.equal(fetches,2);
  assert.equal(JSON.stringify(returned).includes(token),false);
  assert.equal(JSON.stringify(saved).includes(token),false);
  assert.deepEqual(await openCredentials(technicianCredentialScope(tenantId),saved.envelope,key),{channelAccessToken:token});
});

test('TECH-005 review response never leaks LINE recipient and booking rebind delegates conflict checks',async()=>{
  const {technicianAdmin}=await imports();
  const calls=[];
  const fn=body=>technicianAdmin({tenant,actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),body,encryptionKey:()=>key,
    db:{rpc:async(name,args)=>{
      calls.push([name,args]);
      if(name==='platform_technician_credentials')return {data:null};
      if(args.p_action==='review')return {data:{version:2,notification:{recipientId:lineUserId,status:'approved',eventId:vacationId,messagingChannelId:'20002',revision:2}}};
      return {error:{message:'TECHNICIAN_PAIRING_BOOKING_CONFLICT'}};
    }},fetchImpl:async()=>assert.fail('no active credentials means no push')});
  const result=await fn({action:'platform.technician.review',applicationId:techId,expectedVersion:1,status:'approved'});
  assert.deepEqual(result,{version:2,notificationStatus:'not_sent'});
  await assert.rejects(fn({action:'platform.technician.roster.update',technicianId:techId,expectedUpdatedAt:new Date(issuedAtMs).toISOString(),
    name:'Fixture',sortOrder:0,isActive:true,applicantId:vacationId,requestId:vacationId,gender:'male',allowedServiceIds:[vacationId]}),e=>e.status===409);
  assert.equal(calls.at(-1)[1].p_action,'roster.update');
  assert.deepEqual(calls.at(-1)[1].p_body.serviceIds,[vacationId]);
});

test('TECH-006 technician vacation and overnight shift use whole civil timestamp ranges without affecting unassigned staff',async()=>{
  const {buildTechnicianAvailability}=await imports();
  const available=buildTechnicianAvailability({schedules:[{technicianId:techId,workStartTime:'21:00',workEndTime:'03:00'}],
    vacations:[{technicianId:techId,startDate:'2032-07-06',endDate:'2032-07-07'}]});
  const range=(start,end,tech=techId)=>available(tech,{start:Date.parse(start+'Z'),end:Date.parse(end+'Z')});
  assert.equal(range('2032-07-05T22:00','2032-07-06T00:00'),true);
  assert.equal(range('2032-07-05T22:00','2032-07-06T00:01'),false);
  assert.equal(range('2032-07-08T01:00','2032-07-08T03:00'),true);
  assert.equal(range('2032-07-08T01:00','2032-07-08T03:01'),false);
  assert.equal(range('2032-07-06T22:00','2032-07-07T01:00','another-technician'),true);
});

test('TECH-007 review with profile validates once and sends only the authorized atomic provisioning request',async()=>{
  const {technicianAdmin}=await imports();
  const profile={name:' 測試技師 ',gender:'female',sortOrder:3,allowedServiceIds:[vacationId]};
  const form={action:'platform.technician.review',applicationId:techId,expectedVersion:2,
    requestId:'10000000-0000-4000-8000-000000000099',status:'approved',roster:profile};
  const calls=[];
  const fn=body=>technicianAdmin({tenant,actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),body,encryptionKey:()=>key,
    db:{rpc:async(name,args)=>{
      calls.push([name,args]);
      return {data:args.p_action==='get'?{reviewServices:[]}:{createdTechnicianId:techId}};
    }},fetchImpl:async()=>assert.fail('no notification was issued by the DB')});
  await assert.rejects(fn({...form,roster:{...profile,allowedServiceIds:[]}}),e=>e.status===400);
  for(const gender of [undefined,'','unspecified']) {
    await assert.rejects(fn({...form,roster:{...profile,gender}}),e=>e.status===400);
    await assert.rejects(fn({action:'platform.technician.roster.create',requestId:form.requestId,
      ...profile,gender,isActive:true}),e=>e.status===400);
  }
  await assert.rejects(fn({...form,status:'rejected'}),e=>e.status===400);
  assert.equal(calls.length,0);
  assert.deepEqual(await fn(form),{createdTechnicianId:techId});
  assert.deepEqual(calls[0],['platform_technician_review_provisioning',{
    p_actor:lineUserId,p_tenant_id:tenant.id,p_issued_at:new Date(issuedAtMs).toISOString(),p_action:'approve',
    p_body:{applicationId:techId,expectedVersion:2,status:'approved',requestId:form.requestId,
      roster:{name:'測試技師',gender:'female',sortOrder:3,serviceIds:[vacationId]}}
  }]);
  assert.deepEqual(await fn({action:'platform.technician.get',includeReviewServices:true}),{reviewServices:[]});
  assert.deepEqual(calls[1],['platform_technician_review_provisioning',{
    p_actor:lineUserId,p_tenant_id:tenant.id,p_issued_at:new Date(issuedAtMs).toISOString(),p_action:'get',p_body:{}
  }]);
  const append={...profile};
  delete append.sortOrder;
  await fn({...form,roster:append});
  assert.equal(Object.hasOwn(calls[2][1].p_body.roster,'sortOrder'),false);
  await fn({action:'platform.technician.roster.create',requestId:form.requestId,...append,isActive:true});
  assert.equal(Object.hasOwn(calls[3][1].p_body,'sortOrder'),false);
  await assert.rejects(fn({...form,roster:{...append,sortOrder:-1}}),e=>e.status===400);
  assert.equal(calls.length,4);
});

test('TECH-008 merchant availability accepts only the intended roster fields and requires a current version',async()=>{
  const {technicianAdmin}=await imports();
  const calls=[];
  const fn=body=>technicianAdmin({tenant,actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),body,encryptionKey:()=>key,
    db:{rpc:async(name,args)=>{calls.push([name,args]);return {data:{version:'a'.repeat(64),vacations:[]}};}},
    fetchImpl:async()=>assert.fail('availability never sends LINE')});
  const action='platform.technician.availability.schedule.save';
  await assert.rejects(fn({action,technicianId:techId,workStartTime:'19:00',workEndTime:'02:00'}),e=>e.status===400);
  await assert.rejects(fn({action,technicianId:techId,expectedVersion:'a'.repeat(64),workStartTime:'19:00',workEndTime:'19:00'}),e=>e.status===400);
  assert.equal(calls.length,0);
  await fn({action,technicianId:techId,expectedVersion:'a'.repeat(64),workStartTime:'19:00',workEndTime:'02:00',tenantId:'other',actor:'forged'});
  assert.deepEqual(calls,[['platform_admin_technician_availability',{
    p_actor:lineUserId,p_tenant_id:tenant.id,p_issued_at:new Date(issuedAtMs).toISOString(),
    p_technician_id:techId,p_action:'schedule.save',p_body:{expectedVersion:'a'.repeat(64),workStartTime:'19:00',workEndTime:'02:00'}
  }]]);
});

test('TECH-009 existing technician review pushes use standard Flex cards without widening delivery',async()=>{
 const {technicianAdmin,sealCredentials,technicianCredentialScope}=await imports();
 const {renderTechnicianReviewNotice}=await import('../supabase/functions/_shared/technician-review-notice.ts');
 const envelope=await sealCredentials(technicianCredentialScope(tenantId),{channelAccessToken:token},key);
 let sent;
 const recipient='U'+'b'.repeat(32);
 for (const [status,title,message,accent] of [
  ['approved','技師申請已核准','你的技師資格已核准，可從商家的技師入口設定上班時間及休假。','#2F8F61'],
  ['rejected','技師申請未通過','你的技師申請未通過。如有疑問，請聯絡此商家。','#A85543'],
 ]) {
  sent=null;
  const result=await technicianAdmin({tenant:{...tenant,name:'合成商家',siteTitle:'合成店名'},actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),
   renderTechnicianReviewNotice,encryptionKey:()=>key,body:{action:'platform.technician.review',applicationId:techId,expectedVersion:2,status,
    ...(status==='approved'?{requestId:techId,roster:{name:'已核准技師',gender:'female',sortOrder:1,allowedServiceIds:[vacationId]}}:{})},
   db:{rpc:async(name,args)=>{
    if(name==='platform_technician_credentials') {
     assert.equal(args.p_tenant_id,tenantId);
     return {data:{envelope}};
    }
    return {data:{version:3,...(status==='approved'?{createdTechnicianId:techId}:{}),
     notification:{recipientId:recipient,status,eventId:vacationId,messagingChannelId:'20002',revision:2,note:'do not send'}}};
   }},
   fetchImpl:async(url,options)=>{sent={url,options};return new Response(null,{status:200});},
  });
  assert.equal(result.notificationStatus,'accepted');
  assert.equal(result.notification,undefined);
  assert.equal(sent.url,'https://api.line.me/v2/bot/message/push');
  assert.equal(sent.options.headers['X-Line-Retry-Key'],vacationId);
  assert.equal(sent.options.headers.Authorization,'Bearer '+token);
  assert.equal(sent.options.redirect,'error');
  const payload=JSON.parse(sent.options.body);
  assert.equal(payload.to,recipient);
  assert.equal(payload.messages.length,1);
  const card=payload.messages[0];
  assert.equal(card.type,'flex');
  assert.equal(card.contents.header.backgroundColor,accent);
  assert.ok(card.contents.header.contents.some(x=>x.text===title));
  assert.match(JSON.stringify(card.contents.body),new RegExp(message));
  assert.match(JSON.stringify(card),/合成店名 會員系統/);
  assert.doesNotMatch(JSON.stringify(card),/do not send|https:\/\/|fixture-credential|已核准技師/);
 }
});

test('TECH-LEAVE-EDIT batches date additions/removals with the verified technician scope and version',async()=>{
  const {createTechnicianHandler}=await imports(), writes=[];
  const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,verifyIdentity:async()=>identity,
    db:{rpc:async(name,args)=>{
      if(name==='platform_technician_public')return {data:context};
      if(name==='consume_api_rate_limit')return {data:true};
      assert.equal(name,'platform_technician_request');writes.push(args);
      return {error:{message:'TECHNICIAN_VACATION_MANAGED'}};
    }},fetchImpl:async()=>assert.fail('not an OA operation')});
  const expectedVersion='a'.repeat(64), valid={addDates:['2030-03-02','2030-02-02'],removeDates:['2030-03-03'],expectedVersion};
  for(const draft of [
    {...valid,expectedVersion:'missing'},
    {...valid,removeDates:['2030-02-02']},
    {...valid,addDates:['2030-02-30']},
    {...valid,addDates:[],removeDates:[]},
  ]) assert.equal((await handle(memberWrite('technician.vacation.save',draft))).status,400);
  assert.equal(writes.length,0);
  const denied=await handle(memberWrite('technician.vacation.save',{...valid,technicianId:techId,source:'admin',canRemove:true}));
  assert.equal(denied.status,409);
  assert.equal((await denied.json()).error.code,'TECHNICIAN_VACATION_MANAGED');
  assert.deepEqual(writes,[{p_actor:lineUserId,p_tenant_id:tenantId,p_channel_id:context.loginChannelId,
    p_issued_at:new Date(issuedAtMs).toISOString(),p_action:'vacation.edit',
    p_body:{addDates:['2030-02-02','2030-03-02'],removeDates:['2030-03-03'],expectedVersion}}]);
});

test('TECH-AGENDA edge scopes all booking actions to the verified subject, never caller role or recipient',async()=>{
 const {createTechnicianHandler}=await imports(),record=[],rates=[];
 const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,
  verifyIdentity:async(_token,channel)=>{assert.equal(channel,context.loginChannelId);return identity;},
  fetchImpl:async()=>assert.fail('booking operations must not call a client-selected provider'),
  db:{rpc:async(name,args)=>{
   if(name==='platform_technician_public')return {data:context};
   if(name==='consume_api_rate_limit'){rates.push(args.p_is_write);return {data:true};}
   assert.equal(name,'platform_technician_booking_workspace');
   record.push(args);
   return args.p_action==='booking.complete'?{error:{message:'BOOKING_CONFLICT'}}:{data:{}};
  }}});
 const bookingId=vacationId,expectedUpdatedAt='2026-12-01T00:00:00.123456+00:00';
 for(const [action,body] of [['list',{status:'completed'}],['list',{status:'confirmed',cursor:{id:bookingId,startAt:'x'}}],
  ['day',{date:'2026-02-30'}],['day',{date:'2026-12-07T00:00:00Z'}],
  ['month',{month:'2026-13-01'}],['month',{month:'2026-12-02'}],['month',{month:'1899-01-01'}],
  ['complete',{bookingId}],['preview',{bookingId,expectedUpdatedAt:'not-a-date'}]]){
  assert.equal((await handle(memberWrite('technician.booking.'+action,body))).status,400);
 }
 assert.equal(record.length,0);
 assert.equal((await handle(memberWrite('technician.booking.list',{status:'cancelled',technicianId:techId}))).status,200);
 assert.equal((await handle(memberWrite('technician.booking.preview',{bookingId,expectedUpdatedAt}))).status,200);
 assert.equal((await handle(memberWrite('technician.booking.day',{date:'2026-12-07',tenantId:'wrong',technicianId:techId}))).status,200);
 assert.equal((await handle(memberWrite('technician.booking.month',{month:'2026-12-01',tenantId:'wrong',technicianId:techId}))).status,200);
 const res=await handle(memberWrite('technician.booking.complete',{bookingId,expectedUpdatedAt,
  requestId:techId,tenantId:'wrong',recipient:lineUserId,role:'admin',technicianId:techId}));
 assert.equal(res.status,409);
 assert.equal((await res.json()).error.code,'BOOKING_CONFLICT');
 assert.deepEqual(record.map(x=>x.p_body),[{status:'cancelled'},{bookingId,expectedUpdatedAt},{date:'2026-12-07'},{month:'2026-12-01'},{bookingId,expectedUpdatedAt}]);
 assert.ok(record.every(x=>x.p_tenant_id===tenantId && x.p_actor===lineUserId && x.p_channel_id===context.loginChannelId));
 assert.deepEqual(rates,[false,false,false,false,false,false,false,false,false,true]);
});

test('我的預約 is the last technician workspace section after working hours and leave', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '../technician/index.html'), 'utf8');
  const panels = [...html.matchAll(/<section id="([^"]+)"/g)].map(match => match[1]);
  require('node:assert/strict').deepEqual(panels.slice(-3), ['workHoursPanel', 'vacationsPanel', 'bookingWorkspace']);
});

test('technician roster booking rejection keeps its specific 409 reason',async()=>{
  const {technicianDatabaseError}=await imports();
  const removal=technicianDatabaseError({message:'TECHNICIAN_PAIRING_BOOKING_CONFLICT'});
  assert.equal(removal.code,'TECHNICIAN_PAIRING_BOOKING_CONFLICT');
  assert.equal(removal.status,409);
  assert.match(removal.message,/已有未完成的預約/);
  const stale=technicianDatabaseError({message:'BOOKING_CONFLICT'});
  assert.equal(stale.code,'BOOKING_CONFLICT');
  assert.match(stale.message,/預約已更新/);
});

test('admin technician setup validates explicit leave, distinct clocks, civil dates, and edit version',async()=>{
  const {technicianSetupInput}=await imports();
  const overnight={workStartTime:'18:00',workEndTime:'02:00',vacationDates:[]};
  assert.deepEqual(technicianSetupInput(overnight),overnight,'an explicit empty list means no leave');
  assert.equal(technicianSetupInput(overnight,true),null,'existing profile requires current availability version');
  const edit={...overnight,expectedVersion:'f'.repeat(64),vacationDates:['2028-03-01','2028-02-29']};
  assert.deepEqual(technicianSetupInput(edit,true),{...edit,vacationDates:[...edit.vacationDates].reverse()});
  for(const invalid of [null,[],{...overnight,vacationDates:undefined},{...overnight,workEndTime:'18:00'},
    {...overnight,workStartTime:'24:00'},{...overnight,vacationDates:['2027-02-29']},
    {...overnight,vacationDates:['2028-02-29','2028-02-29']},{...overnight,expectedVersion:'stale'},
    {...overnight,tenantId},{...overnight,vacationDates:Array(63).fill('2028-03-01')}])
    assert.equal(technicianSetupInput(invalid),null);
  const added='2028-03-01',removed='2028-03-02';
  const mixed={...overnight,expectedVersion:'f'.repeat(64),vacationDates:[added],removeVacationDates:[removed]};
  assert.deepEqual(technicianSetupInput(mixed,true),mixed);
  assert.equal(technicianSetupInput({...mixed,removeVacationDates:[added]}),null);
  assert.equal(technicianSetupInput({...mixed,expectedVersion:undefined}),null);
});

test('TECH-ROSTER-ONLY pairing forwards no profile, service or lifecycle fields',async()=>{
 const {technicianAdmin}=await imports();
 const calls=[];
 const fn=body=>technicianAdmin({
  tenant, actor:lineUserId, issuedAt:new Date(issuedAtMs).toISOString(), body,
  encryptionKey:()=>key, db:{rpc:async(name,args)=>{calls.push({name,args});return {data:{technician:{technicianId:techId}}};}},
  fetchImpl:async()=>assert.fail('pairing does not send a real message'),
 });
 const {action,...input}={
  action:'platform.technician.roster.update',rosterOnly:true,technicianId:techId,
  expectedUpdatedAt:new Date(issuedAtMs).toISOString(),applicantId:vacationId,requestId:vacationId,
 };
 const result=await fn({action,...input});
 assert.equal(result.technician.technicianId,techId);
 assert.deepEqual(calls.map(call=>[call.name,call.args.p_action,call.args.p_body]),[['platform_technician_admin','roster.update',input]]);
 await assert.rejects(fn({action,...input,name:'Unrequested profile update'}),error=>error.status===400);
 assert.equal(calls.length,1);
});

test('AC-IDLE-FLP-TECH-001: configured technician route verifies idle before protected reads and writes',async()=>{
 const {createTechnicianHandler}=await imports(),calls=[];let expired=false,revoked=false;
 const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,verifyIdentity:async()=>identity,
  db:{rpc:async(name,args)=>{calls.push({name,args});if(name==='platform_technician_public')return {data:{...context,portalIdleMinutes:5}};
   if(name==='consume_api_rate_limit')return {data:true};if(name==='platform_portal_idle_session')return {data:!expired};
   if(name==='platform_technician_request')return {data:{application:{status:revoked?'suspended':'approved',linked:true}}};
   if(name==='platform_technician_booking_workspace')return {data:{bookings:[]}};assert.fail(name);}}});
 const pub=await handle(req({action:'technician.public'}));assert.equal((await pub.json()).data.portalIdleMinutes,5);
 const missing=await handle(memberWrite('technician.bootstrap',{}));assert.equal(missing.status,401);assert.equal((await missing.json()).error.code,'PORTAL_IDLE_REQUIRED');
 assert.equal(calls.filter(c=>c.name==='platform_technician_request').length,0);
 const portalIdle={key:'a'.repeat(64),operation:'begin'};
 assert.equal((await handle(memberWrite('technician.bootstrap',{portalIdle}))).status,200);
 assert.equal(calls.find(c=>c.name==='platform_portal_idle_session').args.p_role,'technician');
 assert.equal(calls.find(c=>c.name==='platform_portal_idle_session').args.p_tenant_id,tenantId);
 const prior=calls.length;assert.equal((await handle(memberWrite('technician.idle',{portalIdle:{...portalIdle,operation:'touch'}}))).status,200);
 assert.deepEqual(calls.slice(prior).filter(c=>['platform_technician_request','platform_portal_idle_session'].includes(c.name)).map(c=>c.name),['platform_technician_request','platform_portal_idle_session']);
 revoked=true;const count=calls.filter(c=>c.name==='platform_portal_idle_session').length;assert.equal((await handle(memberWrite('technician.idle',{portalIdle:{...portalIdle,operation:'touch'}}))).status,403);assert.equal(calls.filter(c=>c.name==='platform_portal_idle_session').length,count);revoked=false;
 expired=true;const denied=await handle(memberWrite('technician.booking.list',{status:'confirmed',portalIdle:{...portalIdle,operation:'check'}}));
 assert.equal(denied.status,401);assert.equal((await denied.json()).error.code,'PORTAL_IDLE_EXPIRED');
 assert.equal(calls.filter(c=>c.name==='platform_technician_booking_workspace').length,0);
});

test('AC-IDLE-FLP-TECH-IDENTITY-GATE: provider-verified scoped identity conflict is bootstrap-only and never returns private data',async()=>{
 const {createTechnicianHandler}=await imports();const calls=[];
 let mismatch=true,expired=true;
 const handle=createTechnicianHandler({allowedOrigins:new Set([origin]),encryptionKey:()=>key,verifyIdentity:async(idToken,channel)=>{assert.equal(idToken,'fixture');assert.equal(channel,context.loginChannelId);return identity;},
  db:{rpc:async(name,args)=>{calls.push({name,args});if(name==='platform_technician_public')return {data:{...context,portalIdleMinutes:5}};
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_portal_idle_session')return {data:!expired};
   if(name==='platform_portal_idle_identity_changed')return {data:mismatch};
   if(name==='platform_technician_request')return {data:{application:{status:'approved',linked:true}}};
   assert.fail(name);}}});
 const marker={key:'a'.repeat(64),operation:'begin'};
 let res=await handle(memberWrite('technician.bootstrap',{portalIdle:marker}));
 assert.equal(res.status,409);assert.equal((await res.json()).error.code,'IDLE_IDENTITY_CHANGED');
 const scope=calls.find(c=>c.name==='platform_portal_idle_identity_changed').args;
 assert.equal(scope.p_role,'technician');assert.equal(scope.p_actor,lineUserId);assert.equal(scope.p_channel,context.loginChannelId);assert.equal(scope.p_tenant_id,tenantId);
 assert.equal(calls.filter(c=>c.name==='platform_technician_request').length,0);
 const conflicts=()=>calls.filter(c=>c.name==='platform_portal_idle_identity_changed').length;
 res=await handle(memberWrite('technician.bootstrap',{portalIdle:{...marker,operation:'check'}}));assert.equal(res.status,401);assert.equal(conflicts(),1);
 res=await handle(memberWrite('technician.booking.list',{status:'confirmed',portalIdle:marker}));assert.equal(res.status,400);assert.equal(conflicts(),1);
 mismatch=false;res=await handle(memberWrite('technician.bootstrap',{portalIdle:marker}));assert.equal(res.status,401);assert.equal((await res.json()).error.code,'PORTAL_IDLE_EXPIRED');assert.equal(calls.filter(c=>c.name==='platform_technician_request').length,0);
 expired=false;res=await handle(memberWrite('technician.bootstrap',{portalIdle:{...marker,key:'b'.repeat(64)}}));assert.equal(res.status,200);assert.equal(calls.filter(c=>c.name==='platform_technician_request').length,1);
});

test('AC452: operator permission for technician parameters needs explicit opt-in',async()=>{
 const {validOperatorActionGrants,assertOperatorAction}=await import('../supabase/functions/_shared/merchant-operator-policy.mjs');
 const {businessBootstrap}=await import('../supabase/functions/_shared/business-policy.mjs');
 const parameters='booking.technician-parameters';
 const caps=(details,enabled=true)=>businessBootstrap({},{features:{booking:true,technician:enabled},operatorActionGrants:details}).operatorCapabilities;
 assert.equal(validOperatorActionGrants([parameters],{booking:true}),true);
 assert.equal(validOperatorActionGrants([parameters],{booking:false}),false);
 for(const grants of [undefined,null,[],['booking.roster'],['booking.technician-review','booking.technician-profile','booking.technician-services']])
   assert.equal(caps(grants).technicianParameters,false);
 assert.equal(caps([parameters],false).technicianParameters,false);
 assert.equal(caps([parameters]).technicianParameters,true);
 assert.equal(caps([parameters]).technicianRoster,false);
 assert.equal(caps([parameters]).technicianReview,false);
 assert.throws(()=>assertOperatorAction([parameters],'booking-group-api','admin.booking.resources.technician.save',{}),{code:'OPERATOR_ACTION_FORBIDDEN'});
});

test('AC452: technician settings forward exact version, work allowance, separate limits and single leave grant',async()=>{
 const {technicianAdmin,technicianSetupInput}=await imports();
 const base={technicianId:techId,expectedVersion:'a'.repeat(64)};
 const hours={workStartTime:'09:00',workEndTime:'19:00',vacationDates:[]};
 const calls=[];
 const save=(operation,fields)=>technicianAdmin({tenant,actor:lineUserId,issuedAt:new Date(issuedAtMs).toISOString(),encryptionKey:()=>key,
  body:{action:'platform.technician.availability.'+operation,...base,...fields},
  db:{rpc:async(name,args)=>{calls.push([name,args]);return {data:{version:'a'.repeat(64)}};}},
  fetchImpl:async()=>assert.fail('schedule edits never call LINE')});
 for (const earlyBookingMinutes of [0,1,30,180]){
  const setup={...hours,earlyBookingMinutes};
  assert.equal(technicianSetupInput(setup),null);
  await assert.rejects(save('schedule.save',setup),e=>e.status===400);
  await save('parameters.save',{earlyBookingMinutes,bookingBufferMinutes:0,maxEndOverrunMinutes:0});
  assert.equal(calls.at(-1)[1].p_body.earlyBookingMinutes,earlyBookingMinutes);
 }
 for (const earlyBookingMinutes of [-1,181,0.5,NaN,null,'0']){
   assert.equal(technicianSetupInput({...hours,earlyBookingMinutes}),null);
   await assert.rejects(save('parameters.save',{earlyBookingMinutes,bookingBufferMinutes:0,maxEndOverrunMinutes:0}),e=>e.status===400);
 }
 await save('parameters.save',{earlyBookingMinutes:15,maxEndOverrunMinutes:20});
 assert.deepEqual(calls.at(-1)[1].p_body,{expectedVersion:base.expectedVersion,earlyBookingMinutes:15,maxEndOverrunMinutes:20});
 calls.length=0;
 for(const invalid of [{bookingBufferMinutes:121,maxEndOverrunMinutes:0},{bookingBufferMinutes:0,maxEndOverrunMinutes:181},
  {bookingBufferMinutes:0},{bookingBufferMinutes:-1,maxEndOverrunMinutes:0},{bookingBufferMinutes:null,maxEndOverrunMinutes:0}])
  await assert.rejects(save('parameters.save',invalid),e=>e.status===400);
 for(const temporaryEditVersion of [-1,null,1.5,'1',undefined])
  await assert.rejects(save('vacation.grant',{temporaryEditVersion}),e=>e.status===400);
 assert.equal(calls.length,0);
 await save('parameters.save',{workStartTime:'06:00',bookingBufferMinutes:0,maxEndOverrunMinutes:180});
 await save('vacation.grant',{temporaryEditVersion:0,grants:10});
 assert.deepEqual(calls.map(([rpc,x])=>[rpc,x.p_action,x.p_body]),[
  ['platform_admin_technician_availability','parameters.save',{expectedVersion:base.expectedVersion,bookingBufferMinutes:0,maxEndOverrunMinutes:180}],
  ['platform_admin_technician_availability','vacation.grant',{expectedVersion:base.expectedVersion,temporaryEditVersion:0}]]);
});

test('AC452-04: live leave updates recheck the linked technician, idle session and merchant on every signal',async()=>{
 const {createTechnicianHandler}=await imports();
 const calls=[],listeners=[];
 let linked=true,active=true,expiresAtMs=Date.now()+120000,revision=7,detached=0;
 const handle=createTechnicianHandler({
  allowedOrigins:new Set([origin]),encryptionKey:()=>key,
  verifyIdentity:async()=>({...identity,expiresAtMs}),
  listenLeave(topic,callbacks){listeners.push({topic,callbacks});return ()=>{detached++;};},
  db:{rpc:async(name,args)=>{
   if(name==='consume_api_rate_limit'){assert.equal(args.p_is_write,false);return {data:true};}
   if(name==='platform_technician_public')return {data:{...context,portalIdleMinutes:15}};
   calls.push([name,args]);
   if(name==='platform_portal_idle_session')return {data:active};
   assert.equal(name,'platform_technician_request');
   assert.equal(args.p_action,'bootstrap');
   assert.equal(args.p_tenant_id,tenantId);
   assert.equal(args.p_actor,lineUserId);
   return {data:{application:{status:'approved',linked},schedule:{},leavePolicy:{revision},vacations:[{reason:'private'}]}};
  }},
 });
 const watch=(action='technician.leave.watch',extra={})=>handle(memberWrite(action,{
   portalIdle:{key:'d'.repeat(64),operation:'check'},...extra,
 }));
 const initial=await watch('technician.bootstrap');
 assert.equal(initial.status,200);
 assert.equal((await initial.json()).data.leaveWatch,true);
 for(const operation of ['touch','end','begin']){
   assert.equal((await watch(undefined,{portalIdle:{key:'d'.repeat(64),operation}})).status,400);
 }
 assert.equal(listeners.length,0);
 const response=await watch(undefined,{business:'shop-a',tenantId:techId,topic:'frontdesk-alert:'+'a'.repeat(64)});
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-type'),/^application\/x-ndjson/);
 const expected=require('node:crypto').createHash('sha256').update(tenantId).digest('hex');
 assert.equal(listeners[0].topic,'technician-leave:'+expected);
 const reader=response.body.getReader();
 const next=async()=>JSON.parse(new TextDecoder().decode((await reader.read()).value));
 const {callbacks}=listeners[0];
 revision++;
 callbacks.ready();
 assert.deepEqual(await next(),{type:'revision',revision:8});
 revision++;
 callbacks.change({data:{revision:120}});
 assert.deepEqual(await next(),{type:'revision',revision:9});
 linked=false;
 callbacks.change();
 assert.deepEqual(await next(),{type:'revoked',status:403});
 assert.equal((await reader.read()).done,true);
 assert.equal(detached,1);
 assert.equal((await watch()).status,403);
 assert.equal(listeners.length,1);
 linked=true;
 const more=await watch();
 const last=more.body.getReader();
 active=false;
 listeners[1].callbacks.ready();
 assert.equal(JSON.parse(new TextDecoder().decode((await last.read()).value)).status,401);
 assert.equal(detached,2);
 active=true;
 await (await watch()).body.cancel();
 assert.equal(detached,3);
 expiresAtMs=Date.now()-1;
 assert.equal((await watch()).status,401);
 assert.equal(listeners.length,3);
 const checks=calls.filter(([name])=>name==='platform_portal_idle_session');
 assert.ok(checks.length>=8);
 assert.ok(checks.every(([,a])=>a.p_operation==='check'&&a.p_tenant_id===tenantId&&a.p_actor===lineUserId));
});

test('AC452-04: technician and frontdesk private channels cannot subscribe to each other',async()=>{
 const {createFrontdeskBroadcastListener,createTechnicianLeaveListener}=await import('../supabase/functions/_shared/frontdesk-alert-broadcast.mjs');
 const tech='technician-leave:'+'a'.repeat(64);
 const desk='frontdesk-alert:'+'a'.repeat(64);
 assert.throws(()=>createFrontdeskBroadcastListener({})(tech,{}),/Invalid private/);
 const listen=createTechnicianLeaveListener({});
 assert.throws(()=>listen(desk,{}),/Invalid private/);
 assert.throws(()=>listen('technician-leave:shop-a',{}),/Invalid private/);
});
