const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),fixture=require('./business-platform-fixture.cjs'),{key}=require('./platform-fixture.cjs');
test('frontdesk API + real SQL: owner-scoped configuration, encrypted bot, verified applicant, per-person authorization and disable',async()=>{
 const h=await fixture({beforeWebhookMigration:true});try{
  const owner='U'+'2'.repeat(32),staff='U'+'4'.repeat(32),t=await h.approve(owner,'desk-api');
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql','20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql','20261119230000_frontdesk_staff_delete.sql','20261126210000_frontdesk_notification_preferences.sql'])await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  // The testing Supabase database already received this additive migration via
  // management API; the release ledger may replay it. Re-application must be safe.
  await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261126210000_frontdesk_notification_preferences.sql'),'utf8'));
  await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261126224000_frontdesk_staff_batch_permissions.sql'),'utf8'));
  for(const name of ['20261202184000_verified_line_display_name_sync.sql','20261204152000_current_frontdesk_line_display_name.sql'])
   await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs'),{createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
  const provider=[];let reachable=true,lineName='櫃檯初始名稱';
  const fetchImpl=async(url,options)=>{provider.push({url,options});return new Response(JSON.stringify(url.endsWith('/verify')?{client_id:'2010888888',expires_in:3600}:url.endsWith('/bot/info')?{basicId:'@desk',userId:'U'+'a'.repeat(32)}:{userId:reachable?staff:'U'+'f'.repeat(32),displayName:lineName}));};
  const allowedOrigins=new Set(['https://allowed.test']),db={rpc:h.rpc};
  const admin=createPlatformHandler({db,allowedOrigins,encryptionKey:()=>key,fetchImpl,verifyApplicantIdentity:async()=>({lineUserId:owner,issuedAtMs:Date.now()}),verifyIdentity:()=>assert.fail('must use merchant audience')});
  const desk=createFrontdeskHandler({db,allowedOrigins,encryptionKey:()=>key,fetchImpl,verifyIdentity:async(token,channel)=>{assert.equal(channel,'2010999999');assert.equal(token,'staff-token');return {lineUserId:staff,displayName:'櫃檯 A',issuedAtMs:Date.now()};}});
  const call=async(handler,body)=>{const r=await handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({idToken:handler===admin?'owner-token':'staff-token',business:t.slug,...body})}));return {status:r.status,body:await r.json()};};
  const settings={loginChannelId:'2010999999',liffId:'2010999999-desk',messagingChannelId:'2010888888',enabled:true},token='synthetic-frontdesk-channel-token-123456';
  const first={action:'platform.frontdesk.settings.save',requestId:crypto.randomUUID(),expectedVersion:1,settings,channelAccessToken:token};
  let result=await call(admin,first);assert.equal(result.status,200,JSON.stringify(result));const n=provider.length;assert.equal((await call(admin,first)).status,200);assert.equal(provider.length,n,'committed replay never recontacts LINE');
  assert.equal(JSON.stringify(result).includes(token),false);assert.equal(JSON.stringify(result).includes('envelope'),false);
  reachable=false;assert.equal((await call(desk,{action:'frontdesk.apply',actor:owner})).status,409);assert.equal((await h.db.query('select count(*)::int n from platform_private.frontdesk_staff')).rows[0].n,0);
  reachable=true;
  const applications=await Promise.all([
   call(desk,{action:'frontdesk.apply',actor:owner,permissionMode:'review',status:'approved'}),
   call(desk,{action:'frontdesk.apply'}),
  ]);
  for(const application of applications)assert.equal(application.status,200,JSON.stringify(application));
  result=applications[0];assert.equal(result.body.data.staff.status,'pending');
  const person=result.body.data.staff;
  assert.equal(applications[1].body.data.staff.id,person.id,'an overlapping join reuses the same application');
  assert.equal((await h.db.query('select count(*)::int n from platform_private.frontdesk_staff where tenant_id=$1',[t.id])).rows[0].n,1);
  assert.equal(result.body.data.lineApplicationMessage,undefined,'the backend must not impersonate the applicant with OA Push');
  assert.equal(provider.filter(call=>call.url==='https://api.line.me/v2/bot/message/push').length,0,
   'staff applications never use OA-to-user Push; user chat messaging belongs to the LIFF client');

  result=await call(admin,{action:'platform.frontdesk.staff.save',staffId:person.id,expectedVersion:person.version,status:'approved',permissionMode:'notify_only',requestId:crypto.randomUUID()});assert.equal(result.status,200,JSON.stringify(result));
  // AC-LINE-NAME-010: the same old ID-token name does not hide a rename.
  // Both the existing admin projection and the staff profile reflect the change.
  const beforeName=(await call(admin,{action:'platform.frontdesk.get'})).body.data.staff.find(x=>x.id===person.id);
  assert.equal(beforeName.displayName,'櫃檯初始名稱');
  lineName='櫃檯改名後';
  const rename=await call(desk,{action:'frontdesk.bootstrap',displayName:'不可信的瀏覽器值'});
  assert.equal(rename.status,200,JSON.stringify(rename));
  assert.equal(rename.body.data.staff.displayName,lineName,h.rpc.lastError?.message);
  const afterName=(await call(admin,{action:'platform.frontdesk.get'})).body.data.staff.find(x=>x.id===person.id);
  assert.deepEqual(afterName,{...beforeName,displayName:'櫃檯改名後'},'display name must not mutate approval, permission, or optimistic version');
  const args={p_tenant_id:t.id,p_actor:staff,p_channel_id:'2010999999',p_issued_at:new Date().toISOString(),
   p_display_name:'錯誤來源名稱',p_expected_name:'櫃檯改名後',p_messaging_channel_id:'2010888888',p_revision:2};
  const syncName=input=>h.rpc('platform_sync_current_frontdesk_name',{...args,...input});
  for(const overrides of [{p_revision:3},{p_channel_id:'2010111111'},{p_messaging_channel_id:'2010777777'},
   {p_actor:owner},{p_expected_name:'櫃檯初始名稱'}]){
   assert.deepEqual(await syncName(overrides),{data:false,error:null});
  }
  const acl=(await h.db.query(`select has_function_privilege('anon',$1,'execute') anon,
   has_function_privilege('authenticated',$1,'execute') authenticated,
   has_function_privilege('service_role',$1,'execute') service`,
  ['public.platform_sync_current_frontdesk_name(uuid,text,text,timestamptz,text,text,text,integer)'])).rows[0];
  assert.deepEqual(acl,{anon:false,authenticated:false,service:true});
  assert.equal((await call(desk,{action:'frontdesk.bookings'})).status,403);
  // AC-FD-NOTIFY-001..006: real SQL authorization, per-person switch and delivery.
  assert.equal((await call(desk,{action:'frontdesk.notifications.set',enabled:false})).status,403,
   'approved staff cannot change notifications without merchant delegation');
  const delegated=await call(admin,{action:'platform.frontdesk.staff.save',staffId:person.id,expectedVersion:2,status:'approved',permissionMode:'notify_only',allowNotificationToggle:true,requestId:crypto.randomUUID()});
  assert.equal(delegated.status,200,JSON.stringify(delegated));
  const off=await call(desk,{action:'frontdesk.notifications.set',enabled:false});
  assert.equal(off.status,200,JSON.stringify(off));
  assert.equal(off.body.data.staff.receiveNotifications,false);
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[t.id,staff])).rows[0].result.allowed,false);
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.frontdesk_notice_recipients where line_user_id=$1`,[staff])).rows[0].n,0);
  assert.equal((await call(desk,{action:'frontdesk.bookings'})).status,403,'notification switch does not confer review access');
  const on=await call(desk,{action:'frontdesk.notifications.set',enabled:true});
  assert.equal(on.status,200,JSON.stringify(on));
  assert.equal(on.body.data.staff.receiveNotifications,true);
  assert.equal((await h.db.query('select public.platform_frontdesk_delivery($1,$2) result',[t.id,staff])).rows[0].result.allowed,true);
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.frontdesk_notice_recipients where line_user_id=$1`,[staff])).rows[0].n,1);
  // AC-FD-DELETE-001..006: hard delete, no stale privilege, fresh pending approval.
  const deleteBody={action:'platform.frontdesk.staff.delete',staffId:person.id,expectedVersion:on.body.data.staff.version,requestId:crypto.randomUUID()};
  let deleted=await call(admin,deleteBody);
  assert.equal(deleted.status,200,JSON.stringify(deleted));
  assert.equal(deleted.body.data.staff.length,0);
  assert.equal((await h.db.query('select count(*)::int n from platform_private.frontdesk_staff where id=$1',[person.id])).rows[0].n,0);
  assert.equal((await h.db.query(`select count(*)::int n from ${t.runtime_schema}.frontdesk_notice_recipients where line_user_id=$1`,[staff])).rows[0].n,0);
  deleted=await call(admin,deleteBody);
  assert.equal(deleted.status,200,'same idempotency key must replay successful deletion');
  assert.equal((await call(desk,{action:'frontdesk.bootstrap'})).body.data.staff,null);
  assert.equal((await call(desk,{action:'frontdesk.bookings'})).status,403);
  assert.equal((await call(admin,{...deleteBody,requestId:crypto.randomUUID()})).status,404,'different deletion key cannot target absent account');
  const reapplied=await call(desk,{action:'frontdesk.apply'});
  assert.equal(reapplied.status,200,JSON.stringify(reapplied));
  assert.equal(reapplied.body.data.staff.status,'pending');
  assert.notEqual(reapplied.body.data.staff.id,person.id);
  assert.equal(provider.filter(call=>call.url==='https://api.line.me/v2/bot/message/push').length,0,
   'reapplication also must not create an OA-to-user Push');
  assert.equal((await call(desk,{action:'frontdesk.bookings'})).status,403,'reapplication must not restore old privileges');
    const disabled=await call(admin,{action:'platform.frontdesk.settings.save',settings:{...settings,enabled:false},channelAccessToken:'',expectedVersion:2,requestId:crypto.randomUUID()});assert.equal(disabled.status,200,JSON.stringify(disabled));assert.equal(disabled.body.data.frontdesk.oaId,'@desk');
  assert.equal((await call(desk,{action:'frontdesk.bootstrap'})).status,403);
  const secret=(await h.db.query("select envelope from platform_private.module_notification_routes where purpose='frontdesk'")).rows[0].envelope;assert.ok(secret.data);assert.equal(JSON.stringify(secret).includes(token),false);
 }finally{await h.db.close();}
});

test('AC-FD-BATCH-001..006: real SQL batch is atomic on stale staff, idempotent on replay and revokes recipients',async()=>{
 const h=await fixture({beforeWebhookMigration:true});try{
  const owner='U'+'2'.repeat(32),t=await h.approve(owner,'desk-batch'),staffA='U'+'4'.repeat(32),staffB='U'+'5'.repeat(32);
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql','20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql','20261119230000_frontdesk_staff_delete.sql','20261126210000_frontdesk_notification_preferences.sql','20261126224000_frontdesk_staff_batch_permissions.sql','20261215134500_frontdesk_booking_view_grants.sql'])
   await h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  const editGrant=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20270101153400_frontdesk_booking_edit_grant.sql'),'utf8');
  await h.db.exec(editGrant.split('-- Home and adopted desks')[0]);
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
  let lineStaff=staffA;
  const fetchImpl=async url=>new Response(JSON.stringify(url.endsWith('/verify')?{client_id:'2010888888',expires_in:3600}:url.endsWith('/bot/info')?{basicId:'@desk',userId:owner}:{userId:lineStaff}));
  const db={rpc:h.rpc},allowedOrigins=new Set(['https://allowed.test']);
  const admin=createPlatformHandler({db,allowedOrigins,encryptionKey:()=>key,fetchImpl,verifyApplicantIdentity:async()=>({lineUserId:owner,issuedAtMs:Date.now()})});
  const desk=createFrontdeskHandler({db,allowedOrigins,encryptionKey:()=>key,fetchImpl,verifyIdentity:async()=>({lineUserId:lineStaff,displayName:'合成櫃檯',issuedAtMs:Date.now()})});
  const call=async(handler,body)=>{const r=await handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({business:t.slug,idToken:'synthetic-token',...body})}));return{status:r.status,body:await r.json()};};
  const setup=await call(admin,{action:'platform.frontdesk.settings.save',expectedVersion:1,requestId:crypto.randomUUID(),settings:{loginChannelId:'2010999999',liffId:'2010999999-desk',messagingChannelId:'2010888888',enabled:true},channelAccessToken:'synthetic-frontdesk-channel-token-123456'});
  assert.equal(setup.status,200,JSON.stringify(setup));
  const first=(await call(desk,{action:'frontdesk.apply'})).body.data.staff;
  lineStaff=staffB;
  const second=(await call(desk,{action:'frontdesk.apply'})).body.data.staff;
  const rows=[
   {staffId:first.id,expectedVersion:first.version,status:'approved',permissionMode:'review',allowNotificationToggle:true,allowConfirmedBookings:false,allowModificationReview:true,allowBookingEdit:false},
   {staffId:second.id,expectedVersion:second.version,status:'approved',permissionMode:'notify_only',allowNotificationToggle:false}
  ];
  const requestBase={action:'platform.frontdesk.staff.batch',expectedVersion:2,requestId:crypto.randomUUID(),updates:rows};
  const stale=await call(admin,{...requestBase,updates:[rows[0],{...rows[1],expectedVersion:999}]});
  assert.equal(stale.status,409,JSON.stringify(stale));
  let dbRows=(await h.db.query('select id,status,version from platform_private.frontdesk_staff where tenant_id=$1 order by id',[t.id])).rows;
  assert.equal(dbRows.every(x=>x.status==='pending'&&Number(x.version)===1),true,'failure of row 2 rolls back row 1');
  const saved=await call(admin,requestBase);assert.equal(saved.status,200,JSON.stringify(saved));
  assert.equal(saved.body.data.staff.every(x=>x.status==='approved'&&x.version===2),true);
  assert.equal(saved.body.data.staff.find(x=>x.id===first.id).permissionMode,'review');
  assert.equal(saved.body.data.staff.find(x=>x.id===first.id).allowNotificationToggle,true);
  assert.equal(saved.body.data.staff.find(x=>x.id===first.id).allowConfirmedBookings,false);
  assert.equal(saved.body.data.staff.find(x=>x.id===first.id).allowModificationReview,true);
  assert.equal(saved.body.data.staff.find(x=>x.id===second.id).allowConfirmedBookings,true);
  assert.equal(saved.body.data.staff.find(x=>x.id===first.id).allowBookingEdit,false);
  assert.equal(saved.body.data.staff.find(x=>x.id===second.id).allowBookingEdit,true);
  lineStaff=staffA;
  const bootstrap=await call(desk,{action:'frontdesk.bootstrap'});
  assert.equal(bootstrap.status,200,JSON.stringify(bootstrap));
  assert.equal(bootstrap.body.data.staff.allowConfirmedBookings,false);
  assert.equal(bootstrap.body.data.staff.allowBookingEdit,false);
  assert.deepEqual((await call(admin,requestBase)).body.data,saved.body.data,'same request ID replays the same committed result');
  const rejected=await call(admin,{...requestBase,requestId:crypto.randomUUID()});
  assert.equal(rejected.status,409,'stale versions cannot overwrite approved staff');
  const revoked=await call(admin,{action:'platform.frontdesk.staff.batch',expectedVersion:2,requestId:crypto.randomUUID(),updates:[
   {staffId:first.id,expectedVersion:2,status:'suspended',permissionMode:'review',allowNotificationToggle:true},
   {...rows[1],expectedVersion:2,permissionMode:'review'}
  ]});
  assert.equal(revoked.status,200,JSON.stringify(revoked));
  const current=revoked.body.data.staff;
  assert.equal(current.find(x=>x.id===first.id).status,'suspended');
  assert.equal(current.find(x=>x.id===first.id).allowConfirmedBookings,false,'legacy writes preserve explicit off');
  assert.equal(current.find(x=>x.id===first.id).allowBookingEdit,false,'legacy client cannot restore editing');
  assert.equal(current.find(x=>x.id===second.id).permissionMode,'review');
  const single={action:'platform.frontdesk.staff.save',staffId:second.id,expectedVersion:3,status:'approved',
   permissionMode:'review',requestId:crypto.randomUUID(),allowBookingEdit:false};
  const limited=await call(admin,single);assert.equal(limited.status,200,JSON.stringify(limited));
  const person=limited.body.data.staff.find(x=>x.id===second.id);
  assert.equal(person.allowBookingEdit,false);assert.equal(person.allowConfirmedBookings,true);
  const restored=await call(admin,{...single,expectedVersion:person.version,requestId:crypto.randomUUID(),allowBookingEdit:true});
  assert.equal(restored.body.data.staff.find(x=>x.id===second.id).allowBookingEdit,true);
  assert.equal((await h.db.query('select count(*)::int n from '+t.runtime_schema+'.frontdesk_notice_recipients where line_user_id=$1',[staffA])).rows[0].n,0);
  assert.equal((await h.db.query('select count(*)::int n from '+t.runtime_schema+'.frontdesk_notice_recipients where line_user_id=$1',[staffB])).rows[0].n,1);
 }finally{await h.db.close();}
});

test('AC-FD-OP-001: approved operators can open and manage only a doubly granted frontdesk; SQL fences revocation',{timeout:60000},async t=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const migration=name=>h.db.exec(fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8'));
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
    '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
    '20261119230000_frontdesk_staff_delete.sql','20261121180000_frontdesk_review_history.sql',
    '20261126210000_frontdesk_notification_preferences.sql'])await migration(name);
  const rejection=fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations/20261124120000_frontdesk_configurable_rejection.sql'),'utf8');
  await h.db.exec(rejection.slice(rejection.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),rejection.indexOf('-- Add nullable snapshots')));
  for(const name of ['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
    '20261204123000_frontdesk_operator_settings_access.sql'])await migration(name);
  const owner='U'+'2'.repeat(32), delegated='U'+'3'.repeat(32), other='U'+'4'.repeat(32);
  const merchant=await h.approve(owner,'desk-operator'), foreign=await h.approve(other,'desk-foreign');
  await h.db.query(`update platform_private.tenants set features=features||'{"frontdesk":true}'::jsonb
   where id in ($1,$2)`,[merchant.id,foreign.id]);
  const grant=async(role,state,features)=>h.db.query(`insert into platform_private.merchant_admin_grants
   (tenant_id,login_line_user_id,display_name,role,state,feature_grants) values ($1,$2,'測試商家管理員',$3,$4,$5)
   on conflict(tenant_id,login_line_user_id) do update set role=excluded.role,state=excluded.state,feature_grants=excluded.feature_grants`,
   [merchant.id,delegated,role,state,features]);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:new Set(['https://allowed.test']),
   encryptionKey:()=>assert.fail('no credentials used'),fetchImpl:()=>assert.fail('no LINE requests'),
   verifyApplicantIdentity:async token=>({lineUserId:token==='owner'?owner:delegated,issuedAtMs:Date.now()})});
  const call=async(action,token='operator',business=merchant.slug,extra={})=>{
   const r=await handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({action,business,idToken:token,...extra})}));
   return {status:r.status,body:await r.json()};
  };
  for(const [role,state,features] of [
   ['notification_admin','active',{booking:true,frontdesk:true}],
   ['operator_admin','pending',{booking:true,frontdesk:true}],
   ['operator_admin','active',{booking:true}],
   ['operator_admin','active',{frontdesk:true}],
  ]){
   await grant(role,state,features);
   for(const action of ['platform.frontdesk.access','platform.frontdesk.get','platform.frontdesk.history.list'])
    assert.equal((await call(action,'operator',merchant.slug,{status:'confirmed'})).status,403,role+' '+state+' '+action);
  }
  await grant('operator_admin','active',{booking:true,frontdesk:true});
  assert.notEqual((await call('platform.application.bootstrap')).status,200,'the existing owner-only API does not authorize operators');
  const access=await call('platform.frontdesk.access');
  assert.equal(access.status,200,JSON.stringify(access));
  assert.deepEqual(access.body.data.tenant.features,{booking:true,frontdesk:true});
  assert.equal(access.body.data.tenant.slug,merchant.slug);
  assert.equal(access.body.data.tenant.line,undefined);
  assert.equal((await call('platform.frontdesk.access','owner')).status,200);
  assert.equal((await call('platform.frontdesk.get','owner')).status,200);
  assert.equal((await call('platform.frontdesk.access','operator',foreign.slug)).status,403);
  assert.equal((await call('platform.frontdesk.get','operator',foreign.slug)).status,403);
  const {JSDOM}=require('jsdom');
  const src=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');
  const adminPage=new JSDOM('<main id="adminView"></main>',{url:'https://allowed.test/admin/?business='+merchant.slug,runScripts:'outside-only'});
  let entry;
  const observers=[];
  const Observer=adminPage.window.MutationObserver;
  adminPage.window.MutationObserver=class extends Observer{constructor(callback){super(callback);observers.push(this);}};
  try{
   adminPage.window.eval(src('admin/business-workspace.js'));
   adminPage.window.BusinessWorkspace.apply({business:{slug:merchant.slug},features:{booking:true}});
   assert.equal(adminPage.window.document.querySelector('[data-frontdesk-settings-entry]'),null);
   adminPage.window.BusinessWorkspace.apply({business:{slug:merchant.slug},features:{booking:true,frontdesk:true}});
   entry=adminPage.window.document.querySelector('[data-frontdesk-settings-entry]').href;
   adminPage.window.BusinessWorkspace.apply({business:{slug:merchant.slug},features:{frontdesk:true}});
   assert.equal(adminPage.window.document.querySelector('[data-frontdesk-settings-entry]'),null);
  }finally{for(const observer of observers)observer.disconnect();adminPage.window.close();}
  assert.equal(new URL(entry).pathname,'/admin/frontdesk-settings/');
  assert.equal(new URL(entry).searchParams.get('business'),merchant.slug);
  const page=new JSDOM(src('admin/frontdesk-settings/index.html'),{url:entry,runScripts:'outside-only',pretendToBeVisual:true});
  try {
   const w=page.window;w.BusinessContext={slug:merchant.slug,configure:async x=>x};
   const startup=[];
   w.liff={init:async({liffId})=>startup.push(liffId),isLoggedIn:()=>true,getIDToken:()=> 'operator'};
   w.fetch=(url,options)=>String(url)==='/config/config.json'
    ?(startup.push('config'),Promise.resolve(Response.json({
     supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
     supabasePublishableKey:'synthetic-publishable-key',adminLiffId:'2010999999-desk'
    })))
    :handler(new Request(url,{method:options.method,body:options.body,headers:{Origin:'https://allowed.test'}}));
   w.eval(src('member-system.js'));
   // Mount the same editor used on the real page, not a fake access result.
   w.eval(src('frontdesk-conflict-cadence.js'));
   w.eval(src('admin/frontdesk-settings.js'));
   const section=w.document.getElementById('frontdeskPageContent');
   const gate=w.document.getElementById('frontdeskPageGate');
   const status=w.document.getElementById('frontdeskPageStatus');
   const root=w.document.getElementById('frontdeskSettingsRoot');
   let observer, onAbort;
   const settled=new Promise((resolve,reject)=>{
    // Finish only when the real page exposes a usable editor or shows denial.
    observer=new w.MutationObserver(()=>{
     if((!section.hidden&&root.querySelector('[data-frontdesk-settings]')) || !gate.hidden)resolve();
    });
    observer.observe(w.document.getElementById('frontdeskSettingsPage'),
     {attributes:true,attributeFilter:['hidden'],childList:true,subtree:true});
    onAbort=()=>reject(t.signal.reason);
    t.signal.addEventListener('abort',onAbort,{once:true});
   });
   try{
    w.eval(src('admin/frontdesk-settings/frontdesk-settings-page.js'));
    await settled;
    assert.equal(section.hidden,false,status.textContent);
    assert.ok(root.querySelector('[data-frontdesk-settings]'),'the authorized editor mounted');
    assert.deepEqual(startup,['config','2010999999-desk'],'the real startup uses the configured LINE app exactly once');
   }finally{observer.disconnect();t.signal.removeEventListener('abort',onAbort);}
  }finally{page.window.dispatchEvent(new page.window.Event('pagehide'));page.window.close();}
  const get=await call('platform.frontdesk.get');assert.equal(get.status,200,JSON.stringify(get));
  const save={expectedVersion:get.body.data.version,requestId:crypto.randomUUID(),preferences:{pageTitle:'合成櫃檯'}};
  const saved=await call('platform.frontdesk.preferences.save','operator',merchant.slug,save);
  assert.equal(saved.status,200,JSON.stringify(saved));
  assert.equal((await call('platform.frontdesk.preferences.save','operator',merchant.slug,save)).status,200);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{frontdesk}','false') where id=$1",[merchant.id]);
  assert.equal((await call('platform.frontdesk.get')).status,403);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{frontdesk}','true') where id=$1",[merchant.id]);
  await grant('operator_admin','suspended',{booking:true,frontdesk:true});
  assert.equal((await call('platform.frontdesk.access')).status,403);
  assert.equal((await call('platform.frontdesk.preferences.save','operator',merchant.slug,save)).status,403,'revocation fences committed replay');
  for(const [name,args] of [
   ['platform_frontdesk_admin',[delegated,merchant.id,new Date().toISOString(),'get',{}]],
   ['platform_frontdesk_history',[delegated,merchant.id,new Date().toISOString(),'confirmed']],
   ['platform_frontdesk_replay',[delegated,merchant.id,new Date().toISOString(),crypto.randomUUID(),'a'.repeat(64),'settings.save']],
  ])await assert.rejects(h.db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args),/BUSINESS_FORBIDDEN/);
  const privileges=(await h.db.query(`select has_function_privilege('anon','public.platform_frontdesk_settings_access(text,uuid,timestamptz)','execute') anon,
   has_function_privilege('authenticated','public.platform_frontdesk_settings_access(text,uuid,timestamptz)','execute') authenticated`)).rows[0];
  assert.deepEqual(privileges,{anon:false,authenticated:false});
 }finally{await h.db.close();}
});

test('frontdesk queue pages: SQL keyset reaches all pending bookings and preserves grants and detail scope',async()=>{
 const h=await fixture({beforeWebhookMigration:true});
 try{
  const readMigration=name=>fs.readFileSync(path.resolve(__dirname,'../../supabase/migrations',name),'utf8');
  const owner='U'+'2'.repeat(32),staff='U'+'4'.repeat(32),channel='2010999999';
  const t=await h.approve(owner,'desk-queue'),s=t.runtime_schema;
  for(const name of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
   '20261109115000_booking_participant_individual_notes.sql','20261118190000_frontdesk_safeupdate_projection.sql',
   '20261119150000_frontdesk_independent_feature_grant.sql','20261121224500_frontdesk_conflict_history_policy.sql',
   '20261122133000_frontdesk_history_booking_scope.sql'])await h.db.exec(readMigration(name));
  const settings=readMigration('20261124120000_frontdesk_configurable_rejection.sql');
  // This fixture predates the unrelated prerequisites for configurable rejection.
  // Install the exact defaults and the exact production bookings transformation.
  await h.db.exec(settings.slice(settings.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),settings.indexOf('-- Add nullable snapshots')));
  const start=settings.indexOf('do $patch_frontdesk_requests$');
  const end=settings.indexOf('end $patch_frontdesk_requests$;',start)+'end $patch_frontdesk_requests$;'.length;
  await h.db.exec(settings.slice(start,end));
  await h.db.exec(readMigration('20261204185000_frontdesk_pending_queue_pagination.sql'));
  const call=async(name,args)=>(await h.db.query(`select public.${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) result`,args)).rows[0].result;
  const now=()=>new Date().toISOString();
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[t.id]);
  const admin=(action,body)=>call('platform_frontdesk_admin',[owner,t.id,now(),action,{requestId:crypto.randomUUID(),payloadHash:'a'.repeat(64),...body}]);
  const req=(action,body={},actor=staff,tid=t.id,aud=channel)=>call('platform_frontdesk_request',[tid,actor,aud,now(),action,body]);
  await admin('settings.save',{loginChannelId:channel,liffId:channel+'-desk',messagingChannelId:'2010888888',oaId:'@desk',enabled:true,expectedVersion:1,envelope:{version:1,iv:'a'.repeat(16),data:'b'.repeat(48)}});
  const person=(await req('apply',{displayName:'QA Staff',oaVerified:true,verifiedMessagingChannelId:'2010888888',verifiedConfigRevision:2})).staff;
  await admin('staff.save',{staffId:person.id,expectedVersion:person.version,status:'approved',permissionMode:'review'});
  await h.db.exec(`alter table ${s}.bookings add column if not exists rejection_reason text;
   update ${s}.booking_settings set require_primary_technician=false,work_start_time='08:00',work_end_time='22:00';
   insert into ${s}.booking_service_types(name) values('FD')`);
  const member=(await h.db.query(`insert into ${s}.members(line_user_id,member_code,invite_code,status,membership_status,is_test_account)
   values($1,'FD-Q','ABCD123456','active','active',true) returning id`,['U'+'3'.repeat(32)])).rows[0].id;
  await h.db.query(`update ${s}.members set is_test_account=false where id=$1`,[member]);
  const service=(await h.db.query(`insert into ${s}.booking_services(title,duration_minutes,price_amount,service_type,created_by)
   values('FD',30,100,'FD',$1) returning id`,[owner])).rows[0].id;
  await h.db.query(`select ${s}.create_group_booking_request_v2('FD-QUEUE-TEST-'||n,$1,current_date+3,'10:00',$2,'')
   from generate_series(1,52) as n`,[member,[{technicianId:null,items:[{serviceId:service,quantity:1}]}]]);
  // All rows have the same start time: ordering by UUID must break ties consistently.
  const confirmed=(await h.db.query(`update ${s}.bookings set status='confirmed' where request_id='FD-QUEUE-TEST-52' returning id`)).rows[0].id;
  const first=await req('bookings'),second=await req('bookings',{cursor:first.nextCursor});
  assert.equal(first.bookings.length,50);
  assert.equal(second.bookings.length,1);
  assert.equal(second.nextCursor,null);
  const all=[...first.bookings,...second.bookings].map(row=>row.id);
  assert.deepEqual(all,all.slice().sort());
  assert.equal(new Set(all).size,51);
  assert.ok(!all.includes(confirmed));
  assert.deepEqual((await req('bookings',{bookingId:confirmed})).bookings.map(row=>row.id),[confirmed]);
  const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
  const api=createFrontdeskHandler({db:{rpc:h.rpc},allowedOrigins:new Set(),verifyIdentity:async()=>({lineUserId:staff,issuedAtMs:Date.now()})});
  const apiPage=async extra=>api(new Request('https://fixture.test',{method:'POST',body:JSON.stringify({action:'frontdesk.bookings',business:t.slug,idToken:'staff',...extra})}));
  const ok=await apiPage({cursor:first.nextCursor});
  assert.equal(ok.status,200);
  assert.deepEqual((await ok.json()).data.bookings.map(row=>row.id),[all[50]]);
  assert.equal((await apiPage({cursor:first.nextCursor,bookingId:confirmed})).status,400);
  assert.equal((await apiPage({cursor:{...first.nextCursor,startAt:'invalid'}})).status,400);
  await assert.rejects(req('bookings',{cursor:first.nextCursor},owner),/FRONTDESK_REVIEW_REQUIRED/);
  await assert.rejects(req('bookings',{cursor:first.nextCursor},staff,t.id,'2010000000'),/FRONTDESK_AUTH_INVALID/);
  const foreignOwner='U'+'5'.repeat(32),foreignChannel='2010999998';
  const foreign=await h.approve(foreignOwner,'desk-queue-foreign');
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[foreign.id]);
  await call('platform_frontdesk_admin',[foreignOwner,foreign.id,now(),'settings.save',{
   loginChannelId:foreignChannel,liffId:foreignChannel+'-desk',messagingChannelId:'2010888887',oaId:'@fdforeign',
   enabled:true,expectedVersion:1,envelope:{version:1,iv:'a'.repeat(16),data:'b'.repeat(48)},
   requestId:crypto.randomUUID(),payloadHash:'b'.repeat(64)}]);
  await assert.rejects(req('bookings',{cursor:first.nextCursor},staff,foreign.id,foreignChannel),/FRONTDESK_REVIEW_REQUIRED/);
  const current=(await req('bootstrap')).staff;
  await admin('staff.save',{staffId:current.id,expectedVersion:current.version,status:'approved',permissionMode:'notify_only'});
  assert.equal((await apiPage({cursor:first.nextCursor})).status,403);
 }finally{await h.db.close();}
});

test('frontdesk edit transport validates the selection, binds the tenant and actor, and only wakes after the write',async()=>{
 const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
 const tid=crypto.randomUUID(),bookingId=crypto.randomUUID(),technicianId=crypto.randomUUID(),serviceId=crypto.randomUUID();
 const channel='2010999999',staff='U'+'4'.repeat(32);
 const calls=[];
 const handler=createFrontdeskHandler({
  allowedOrigins:new Set(['https://allowed.test']),
  verifyIdentity:async(token,aud)=>{assert.equal(token,'staff-token');assert.equal(aud,channel);return {lineUserId:staff,issuedAtMs:0};},
  db:{rpc:async(name,args)=>{
   calls.push({name,args});
   if(name==='platform_frontdesk_context')return {data:{id:tid,frontdesk:{loginChannelId:channel}}};
   if(name==='platform_frontdesk_booking_edit')return {data:{changed:true}};
   return {data:true};
  }},
 });
 const send=body=>handler(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
  body:JSON.stringify({...body,business:'desk-api',idToken:'staff-token'})}));
 const request={action:'frontdesk.booking.edit.save',bookingId,expectedUpdatedAt:'2099-01-01T01:00:00Z',requestId:crypto.randomUUID(),
  participants:[{position:1,technicianId,items:[{serviceId,quantity:1}]}]};
 assert.equal((await send({...request,participants:request.participants.concat(request.participants)})).status,400);
 assert.equal(calls.length,0);
 const result=await send({...request,actor:'fake',tenantId:'outside',status:'confirmed'});
 assert.equal(result.status,200);
 const edit=calls.find(x=>x.name==='platform_frontdesk_booking_edit').args;
 assert.deepEqual(edit,{p_tenant_id:tid,p_actor:staff,p_channel_id:channel,p_issued_at:'1970-01-01T00:00:00.000Z',p_action:'save',
  p_body:{bookingId,expectedUpdatedAt:request.expectedUpdatedAt,requestId:request.requestId,participants:request.participants}});
 assert.ok(calls.some(x=>x.name==='consume_api_rate_limit'&&x.args.p_is_write));
 assert.deepEqual(calls.at(-1),{name:'platform_dispatch_booking',args:{p_tenant_id:tid}});
 const people=[...request.participants.map(p=>({...p,sourcePosition:1})),
  {position:2,sourcePosition:3,technicianId:null,items:[{serviceId,quantity:2}]}];
 const n=calls.length;
 for(const broken of [
  [people[0],{...people[1],sourcePosition:1}], [{...people[0],sourcePosition:'1'},people[1]],
  [{...people[0],sourcePosition:null,gender:'male'},people[1]], [request.participants[0],people[1]],
 ])assert.equal((await send({...request,participants:broken})).status,400);
 assert.equal(calls.length,n);
 assert.equal((await send({...request,requestId:crypto.randomUUID(),participants:people})).status,200);
 assert.deepEqual(calls.slice(n).find(x=>x.name==='platform_frontdesk_booking_edit').args.p_body.participants,people);
});

test('AC-FD-AUTO-002: saved redirect is private to verified LINE users and only applies when unapproved',async()=>{
 const {createFrontdeskHandler}=await import('../../supabase/functions/_shared/frontdesk-handler.mjs');
 const target='https://help.example.test/frontdesk-wait',tenant='10000000-0000-4000-8000-000000000007';
 let staff=null,tracked=false,proof=false,verified=true;
 let copyReads=0,copyAllowed=true;
 const desk=createFrontdeskHandler({allowedOrigins:new Set(['https://allowed.test']),encryptionKey:()=>assert.fail('no secrets'),
  verifyIdentity:async token=>{assert.equal(token,'synthetic-staff');if(!verified)throw Error('unverified');return {lineUserId:'U'+'4'.repeat(32),issuedAtMs:Date.now()};},
  fetchImpl:()=>assert.fail('no provider call'), db:{rpc:async(name,args)=>{
   if(name==='consume_api_rate_limit')return {data:true};
   if(name==='platform_frontdesk_context')return {data:{id:tenant,slug:'shop-a',name:'合成商家',frontdesk:{
    enabled:true,liffId:'2010999999-desk',loginChannelId:'2010999999',...(tracked?{notificationSource:'borrowed'}:{}),pendingRedirectUrl:target}}};
   if(name==='platform_booking_copy_frontdesk'){
    copyReads++;assert.equal(args.p_tenant_id,tenant);
    return {data:{business:'shop-a',appendFrontdeskCopyLink:copyAllowed,frontdeskCopyRoute:copyAllowed?'https://liff.line.me/2010999999-desk?business=shop-a':'',private:'must not expose'}};
   }
   if(name==='platform_frontdesk_notification_route')return {data:{tracked:true,key:'borrowed-fixture',enabled:true}};
   if(name==='platform_frontdesk_notification_binding')return {data:proof};
   if(name==='platform_frontdesk_request'){assert.equal(args.p_tenant_id,tenant);return {data:{staff:staff&&{...staff}}};}
   throw Error('unexpected '+name);
  }}});
 const run=async(action,extra={})=>(await desk(new Request('https://api.test',{method:'POST',headers:{Origin:'https://allowed.test'},
  body:JSON.stringify({action,business:'shop-a',idToken:'synthetic-staff',syncLineName:false,pendingRedirectUrl:'https://ignored.example.test',...extra})}))).json();
 const get=async()=> (await run('frontdesk.bootstrap')).data;
 assert.equal((await run('frontdesk.public')).data.frontdesk.pendingRedirectUrl,undefined);
 assert.equal(copyReads,0,'ordinary frontdesk login must not need a copy-entrance read');
 const projection=(await run('frontdesk.public',{includeCopyRoute:true})).data;
 assert.equal(projection.frontdeskCopyRoute,'https://liff.line.me/2010999999-desk?business=shop-a');
 assert.equal(projection.private,undefined);
 copyAllowed=false;assert.equal((await run('frontdesk.public',{includeCopyRoute:true})).data.frontdeskCopyRoute,'');
 assert.equal(copyReads,2);

 verified=false; assert.equal((await run('frontdesk.bootstrap')).data,undefined);
 verified=true; assert.equal((await get()).pendingRedirectUrl,target);
 for(const status of ['rejected','suspended','pending']){
  staff={status,oaVerified:false};
  assert.equal((await get()).pendingRedirectUrl,target,status);
 }
 for(const mode of ['review','notify_only']){
  staff={status:'approved',permissionMode:mode,oaVerified:false};
  assert.equal((await get()).pendingRedirectUrl,undefined,mode);
 }
 staff={status:'pending',oaVerified:true};tracked=true;
 assert.equal((await get()).pendingRedirectUrl,target);
 proof=true;assert.equal((await get()).pendingRedirectUrl,target);
});
