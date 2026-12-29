const test=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs'),root=path.resolve(__dirname,'../..'),owner='U'+'2'.repeat(32);
const features={membership:true,points:false,events:false,calendar:false,booking:true,integrations:false,testing:false,usage:false};
const until=async check=>{for(let i=0;i<250;i++){if(check())return;await new Promise(r=>setTimeout(r,15));}assert.ok(check(),'workspace did not reach expected state');};
async function mount(h,tenant){
 const dom=new JSDOM(fs.readFileSync(path.join(root,'admin/workspace.html'),'utf8'),{url:'https://allowed.test/admin/workspace.html?business='+tenant.slug,runScripts:'outside-only'}),w=dom.window,calls=[],errors=[];
 w.AbortController=AbortController;w.AbortSignal=AbortSignal;w.confirm=()=>true;w.structuredClone=structuredClone;
 w.MemberSystem={validateConfig(){}};w.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>'manager'};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 w.fetch=async(url,options)=>{
  if(String(url).includes('config.json'))return Response.json({...JSON.parse(fs.readFileSync(path.join(root,'config/production/config.json'),'utf8')),merchantApprovalVersion:2,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'});
  const input=JSON.parse(options.body);calls.push(input);return h.handler(new Request(String(url),{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));
 };
 w.addEventListener('error',e=>errors.push(e.message));w.eval(fs.readFileSync(path.join(root,'business-context.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'admin/merchant-notification-recipients.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'platform/expiry-term.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'platform/app.js'),'utf8'));
 await until(()=>!w.document.querySelector('#merchantWorkspace').hidden);w.document.querySelector('#merchantLineSettingsTab').click();
 return{dom,w,d:w.document,calls,errors,close:()=>w.close()};
}
const fill=(h,form,name,value)=>{const input=form.elements.namedItem(name);assert.ok(input,name+' must exist in its feature form');input.value=value;input.dispatchEvent(new h.w.Event('input',{bubbles:true}));};

test('AC-OWN-LINE-002: root exclusively configures merchant LIFF and admin notification without modifying ownership',async()=>{
 const h=await fixture();try{
  const a=await h.approve(owner,'own-line-edit',features),b=await h.approve(owner,'own-line-other',features);
  const rootStage=async(tenant,channel,mode='disabled',secret='')=>h.call({
   action:'platform.root.admin-line.save',tenantId:tenant.id,
   expectedVersion:(await h.db.query('select version from platform_private.tenants where id=$1',[tenant.id])).rows[0].version,
   requestId:crypto.randomUUID(),adminChannelId:channel,notificationMode:mode,
   notificationChannelId:mode==='custom'?'2010123456':null,
   ...(mode==='custom'?{channelAccessToken:secret}:{})
  },'root');
  const assigned=await rootStage(a,'2012345678');
  assert.equal(assigned.status,200,JSON.stringify(assigned.body));
  const denied=await h.call({action:'platform.shared-login-notification.save',business:a.slug,
   expectedVersion:2,requestId:crypto.randomUUID(),line:{adminChannelId:'2013456789',adminLiffId:'2013456789-forged'},
   notification:{mode:'custom',messagingChannelId:'2010123456',channelAccessToken:'synthetic-forged-token-123456789'}},'manager');
  assert.equal(denied.status,403);
  const confirmed=await h.call({action:'platform.root.admin-line.confirm',tenantId:a.id,expectedVersion:2,
   requestId:crypto.randomUUID(),adminLiffId:'2012345678-own-admin'},'root');
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  assert.equal(confirmed.body.data.tenant.line.adminLiffId,'2012345678-own-admin');
  const adminNotice=await rootStage(a,'2012345678','custom','synthetic-root-notification-token-123456789');
  assert.equal(adminNotice.status,200,JSON.stringify(adminNotice.body));
  assert.equal(adminNotice.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  assert.ok(!JSON.stringify(adminNotice.body).includes('synthetic-root-notification-token'));
  const reloaded=await h.call({action:'platform.application.bootstrap',business:a.slug},'manager');
  assert.equal(reloaded.status,200);
  assert.equal(reloaded.body.data.tenant.line.adminLiffId,'2012345678-own-admin');
  const untouched=(await h.db.query('select owner_line_user_id,line_config,version from platform_private.tenants where id=$1',[b.id])).rows[0];
  assert.equal(untouched.owner_line_user_id,owner);assert.deepEqual(untouched.line_config,b.line_config);assert.equal(untouched.version,b.version);
  assert.equal((await h.db.query('select owner_line_user_id from platform_private.tenants where id=$1',[a.id])).rows[0].owner_line_user_id,owner);
  const assignment=(await h.db.query('select login_channel_id from platform_private.root_admin_line_assignments where tenant_id=$1',[a.id])).rows[0];
  assert.equal(assignment.login_channel_id,'2012345678');
  const reserved=await rootStage(b,'2014567890');
  assert.equal(reserved.status,200);
  const before=(await h.db.query('select line_config,module_line,version from platform_private.tenants where id=$1',[a.id])).rows[0];
  const collision=await rootStage(a,'2014567890');
  assert.equal(collision.status,409,'root must not allocate one merchant Login Channel to another tenant');
  assert.deepEqual((await h.db.query('select line_config,module_line,version from platform_private.tenants where id=$1',[a.id])).rows[0],before);
 }finally{await h.db.close();}
});

test('actual selected-merchant workspace saves LIFF-only feature without requiring shared Messaging or showing Webhook diagnostics',async()=>{
 const h=await fixture();let ui;try{
  const tenant=await h.approve(owner,'simple-workspace',features);
   // Membership LIFF may be configured before root has allocated an admin Login.
   ui=await mount(h,tenant);
  const form=ui.d.querySelector('#merchantSimpleLine [data-business-line-feature=membership] form');assert.ok(form,'actual merchant settings exposes the same simplified feature renderer');
  assert.equal(ui.d.querySelector('#merchantLineForm').hidden,true);assert.equal(ui.d.querySelector('#merchantLineForm [name=channelAccessToken]').disabled,true);
  fill(ui,form,'memberLiffId','https://liff.line.me/2010787602-member');
  assert.equal(ui.d.querySelector('#merchant-businessLineSharedForm'),null,'shared Login is not duplicated in merchant feature settings');
   assert.equal(ui.d.querySelector('[data-merchant-shared-shortcut]'),null,
     'merchant workspace must not link to root-only shared Login editor');
   assert.ok(ui.d.querySelector('#merchantAdminNoticeTest [data-admin-notification-test]'),'merchant may inspect own notice test status');
   assert.equal(ui.d.querySelector('#merchantAdminNoticeTest [name=channelAccessToken]'),null,'test never renders notification secrets');
  form.dispatchEvent(new ui.w.Event('submit',{cancelable:true}));await until(()=>ui.d.querySelector('#merchantSimpleLine [data-business-line-feature=membership] > [role=status]').textContent.includes('已儲存'));
  const saves=ui.calls.filter(c=>c.action==='platform.line.save');assert.equal(saves.length,1);assert.equal(saves[0].feature,'membership');assert.equal(saves[0].business,tenant.slug);assert.equal(saves[0].idToken,'manager');assert.equal(saves[0].expectedVersion,tenant.version);assert.equal(saves[0].credentials.channelAccessToken,'');
  assert.equal(ui.d.querySelector('#merchantSimpleLine [data-feature-client=membership]').search,'?business=simple-workspace');
  assert.equal(ui.d.querySelector('#merchant-notification-booking-admin'),null,'root-owned notification credential form must not render');
  assert.ok(ui.d.querySelector('#merchant-notification-booking-member'),'member notifications remain independently editable');
  assert.equal(ui.d.querySelector('#merchantSimpleLine [data-line-webhook=booking]'),null,'retired diagnostic panel must not render');
  const entry=await h.call({action:'platform.business.public',business:tenant.slug,feature:'membership'});assert.equal(entry.status,200);assert.equal(entry.body.data.line.memberLiffId,'2010787602-member');
  const invalid=await h.call({action:'platform.line.save',business:tenant.slug,feature:'points',line:saves[0].line,credentials:saves[0].credentials,expectedVersion:tenant.version+1,requestId:crypto.randomUUID()},'manager');assert.equal(invalid.status,403);
  assert.deepEqual(ui.errors,[]);
 }finally{ui?.close();await h.db.close();}
});

test('actual merchant workspace clears simplified secret drafts and controls when qualification is revoked',async()=>{
 const h=await fixture();let ui;try{
  const tenant=await h.approve(owner,'simple-revoke',features);ui=await mount(h,tenant);
  const secret=ui.d.querySelector('#merchant-notification-booking-member [name=channelAccessToken]');assert.ok(secret);secret.value='synthetic-unsaved-token';secret.dispatchEvent(new ui.w.Event('input',{bubbles:true}));
  await h.db.query("update platform_private.admin_qualifications set status='suspended' where applicant_line_user_id=$1",[owner]);
  ui.d.querySelector('#refreshApplication').click();await until(()=>ui.d.querySelector('#merchantWorkspace').hidden);
  assert.equal(secret.value,'');assert.equal(ui.d.querySelectorAll('#merchantSimpleLine form').length,0);assert.equal(ui.d.querySelector('#merchantLineForm [name=channelAccessToken]').value,'');assert.deepEqual(ui.errors,[]);
 }finally{ui?.close();await h.db.close();}
});


test('AC-LINE-ACCOUNT-001: account-level merchant LINE settings become visible, save only selected merchant, and clear on deselection',async()=>{
 const h=await fixture();let w;try{
  const tenant=await h.approve(owner,'account-member-line',features);
  const dom=new JSDOM(fs.readFileSync(path.join(root,'admin/workspace.html'),'utf8'),
   {url:'https://allowed.test/admin/',runScripts:'outside-only'});
  w=dom.window;
  w.AbortController=AbortController;w.AbortSignal=AbortSignal;w.confirm=()=>true;w.structuredClone=structuredClone;
  w.MemberSystem={validateConfig(){}};
  w.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>'manager'};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  const calls=[];
  w.fetch=async(url,options)=>{
   if(String(url).includes('config.json'))return Response.json({
    ...JSON.parse(fs.readFileSync(path.join(root,'config/production/config.json'),'utf8')),
    merchantApprovalVersion:2,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'
   });
   const input=JSON.parse(options.body);calls.push(input);
   return h.handler(new Request(String(url),{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));
  };
  w.eval(fs.readFileSync(path.join(root,'business-context.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(root,'platform/expiry-term.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(root,'platform/app.js'),'utf8'));
  const d=w.document,selector=d.getElementById('merchantSharedBusinessSelect');
  await until(()=>!d.getElementById('myMerchantsWorkspace').hidden&&
   [...selector.options].some(o=>o.value===tenant.slug));
  assert.equal(d.getElementById('merchantCentralLineMount').hidden,true,
   'member LINE forms stay hidden until an approved merchant is selected');
  selector.value=tenant.slug;selector.dispatchEvent(new w.Event('change',{bubbles:true}));
  await until(()=>d.querySelector('#merchantCentralLineMount [data-business-line-feature="membership"]')
   &&!d.getElementById('merchantCentralLineMount').hidden);
  const member=d.querySelector('#merchantCentralLineMount [data-business-line-feature="membership"]');
  assert.equal(member.hidden,false);
  assert.ok(d.querySelector('#merchantCentralLineMount [data-business-line-feature="booking"]'));
  assert.equal(d.querySelector('#merchantCentralLineMount [data-business-line-feature="points"]'),null,
   'feature without approval must stay inaccessible');
  assert.equal(member.querySelector('[name=adminLiffId]'),null,
   'merchant member editor must not expose root-owned admin Login');
  const form=member.querySelector('form');
  fill({w},form,'memberLiffId','2010787602-account-visible');
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>member.querySelector('[role=status]').textContent.includes('已儲存'));
  const saves=calls.filter(c=>c.action==='platform.line.save');
  assert.equal(saves.length,1);
  assert.equal(saves[0].business,tenant.slug);
  assert.equal(saves[0].feature,'membership');
  const read=await h.call({action:'platform.application.bootstrap',business:tenant.slug},'manager');
  assert.equal(read.body.data.tenant.moduleLine.membership.line.memberLiffId,'2010787602-account-visible');
  fill({w},form,'memberLiffId','2010787602-unsaved-draft');
  let confirmAttempts=0;
  w.confirm=()=>{confirmAttempts++;return false;};
  selector.value='';selector.dispatchEvent(new w.Event('change',{bubbles:true}));
  assert.equal(confirmAttempts,1,'switching away with a modified member LIFF requires confirmation');
  assert.equal(selector.value,tenant.slug,'rejecting the warning preserves the selected merchant');
  assert.equal(d.getElementById('merchantCentralLineMount').hidden,false);
  assert.equal(form.elements.namedItem('memberLiffId').value,'2010787602-unsaved-draft',
   'rejecting the warning preserves the unsaved module draft');
  w.confirm=()=>true;
  selector.value='';selector.dispatchEvent(new w.Event('change',{bubbles:true}));
  await until(()=>d.getElementById('merchantCentralLineMount').hidden);
  assert.equal(d.querySelectorAll('#merchantCentralLineMount form').length,0,
   'confirmed switch clears merchant-specific forms and secret drafts');
 }finally{w?.close();await h.db.close();}
});

test('AC-SETTINGS-GRANT-001: separate root-only settings grants are tenant/person scoped and deny former recipients',async()=>{
 const h=await fixture();try{
  const other='U'+'3'.repeat(32),a=await h.approve(owner,'setting-grant-a',features),b=await h.approve(owner,'setting-grant-b',features);
  await h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,role,state,feature_grants) values($1,$2,'operator_admin','active','{\"booking\":true}'),($3,$2,'operator_admin','active','{\"booking\":true}')",[a.id,other,b.id]);
  const context=async(actor,id)=>h.rpc('platform_merchant_setting_context',{p_actor:actor,p_tenant_id:id,p_issued_at:new Date().toISOString()});
  const permission=async(actor,id,expected,line,title,target=other)=>h.rpc('platform_root_set_merchant_settings',{p_actor:actor,p_tenant_id:id,p_target:target,p_expected_version:expected,p_member_line:line,p_client_title:title,p_access_version:target===owner?0:1});
  const access=async(actor,id)=>(await context(actor,id)).data?.permissions;
  assert.deepEqual(await access(owner,a.id),{memberLineSettings:true,clientPageTitle:true});
  assert.deepEqual(await access(other,a.id),{memberLineSettings:false,clientPageTitle:false});
  assert.ok((await permission(other,a.id,0,true,true)).error);
  assert.equal((await permission(h.root,a.id,0,true,false)).error,null);
  assert.ok((await permission(h.root,a.id,0,false,true)).error,'CAS rejects stale dialogue');
  assert.deepEqual(await access(other,a.id),{memberLineSettings:true,clientPageTitle:false});
  assert.deepEqual(await access(other,b.id),{memberLineSettings:false,clientPageTitle:false});
  const title=()=>h.rpc('platform_save_title_for_merchant',{p_actor:other,p_tenant_id:a.id,p_issued_at:new Date().toISOString(),p_expected_version:a.version,p_request_id:crypto.randomUUID(),p_payload_hash:'1'.repeat(64),p_title:'新抬頭'});
  assert.ok((await title()).error,'LINE permission cannot write title');
  assert.equal((await permission(h.root,a.id,1,false,true)).error,null);
  assert.equal((await title()).error,null);
  assert.equal((await permission(h.root,a.id,2,false,false)).error,null);
  assert.equal((await h.db.query('select site_title from platform_private.tenants where id=$1',[a.id])).rows[0].site_title,'新抬頭');
  assert.equal((await permission(h.root,a.id,0,false,true,owner)).error,null);
  assert.deepEqual(await access(owner,a.id),{memberLineSettings:false,clientPageTitle:true});
  await h.db.query("update platform_private.merchant_admin_grants set state='suspended' where tenant_id=$1 and login_line_user_id=$2",[a.id,other]);
  assert.ok((await context(other,a.id)).error);
  await h.db.query("update platform_private.merchant_admin_grants set state='active' where tenant_id=$1 and login_line_user_id=$2",[a.id,other]);
  assert.deepEqual(await access(other,a.id),{memberLineSettings:false,clientPageTitle:false});
 }finally{await h.db.close();}
});

test('AC-SETTINGS-GRANT-002: granted operator edits member LINE but cannot send retired tests, edit admin routes, foreign shops or title',async()=>{
 const {setup}=require('./fixtures/merchant-http.cjs'),h=await setup();
 try{
  await h.qualify();
  const a=await h.review(await h.submit(h.owner,'member-line-grant','測試 A'),'approved',{...features});
  const b=await h.review(await h.submit(h.owner,'member-line-foreign','測試 B'),'approved',{...features});
  await h.db.query("insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,role,state,feature_grants) values($1,$2,'operator_admin','active','{\"membership\":true}')",[a.tenant.id,h.other]);
  const post=(action,payload={},token='other')=>h.platformCall({action,business:a.slug,...payload},token);
  const change=(memberLineSettings,clientPageTitle,expectedVersion)=>h.platformCall({
   action:'platform.root.merchant-settings.save',tenantId:a.tenant.id,targetLineUserId:h.other,
   expectedVersion,accessVersion:1,memberLineSettings,clientPageTitle
  },'root');
  const init=await post('platform.settings.access');assert.equal(init.status,200,JSON.stringify(init.body));
  assert.deepEqual(init.body.data.permissions,{memberLineSettings:false,clientPageTitle:false});
  assert.equal(init.body.data.tenant.line,undefined);
  assert.equal((await change(true,false,0)).status,200);
  const read=await post('platform.settings.access');assert.equal(read.status,200);
  assert.equal(read.body.data.tenant.line.adminLiffId,undefined);
  const expectedVersion=read.body.data.tenant.version;
  const save=await post('platform.line.save',{feature:'membership',expectedVersion,requestId:crypto.randomUUID(),
    line:{memberChannelId:'2010123456',memberLiffId:'2010123456-approved-operator'},credentials:{}});
  assert.equal(save.status,200,JSON.stringify(save.body));assert.equal(save.body.data.tenant.moduleLine.membership.line.memberLiffId,'2010123456-approved-operator');
  const version=save.body.data.tenant.version;
  const foreign=await post('platform.settings.access',{business:b.slug});assert.equal(foreign.status,403);
  const title=await post('platform.title.save',{title:'不得修改',expectedVersion:version,requestId:crypto.randomUUID()});assert.equal(title.status,403);
  const admin=await post('platform.notifications.save',{feature:'booking',purpose:'admin',mode:'disabled',expectedVersion:version,requestId:crypto.randomUUID()});
  assert.equal(admin.body.error.code,'PLATFORM_ROOT_LINE_MANAGED');
  const configured=await post('platform.notifications.save',{feature:'membership',purpose:'member',mode:'custom',
    expectedVersion:version,requestId:crypto.randomUUID(),messagingChannelId:'2010123456',channelAccessToken:'synthetic-only-notification-token-123456789'});
  assert.equal(configured.status,200,JSON.stringify(configured.body));
  assert.ok(!JSON.stringify(configured.body).includes('synthetic-only-notification-token'));
  const testRequest={feature:'membership',purpose:'member',requestId:crypto.randomUUID(),expectedVersion:configured.body.data.tenant.version,to:h.owner};
  const externalCalls=h.providerCalls.length;
  const testClaims=h.rpcCalls.filter(v=>v.name==='platform_notification_test'||v.name==='platform_notification_test_for_merchant').length;
  for(const [feature,token] of [['membership','other'],['points','manager'],['events','manager'],['booking','manager'],['membership','manager']]){
   const retired=await post('platform.notifications.test',{...testRequest,feature},token);
   assert.equal(retired.status,410,JSON.stringify(retired.body));
   assert.equal(retired.body.error.code,'MEMBER_NOTIFICATION_TEST_RETIRED');
  }
  assert.equal(h.providerCalls.length,externalCalls,'retired member tests do not call LINE');
  assert.equal(h.rpcCalls.filter(v=>v.name==='platform_notification_test'||v.name==='platform_notification_test_for_merchant').length,testClaims,
   'retired member tests do not claim or replay jobs');
  assert.equal((await change(false,true,1)).status,200);
  const blocked=await post('platform.notifications.save',{feature:'membership',purpose:'member',mode:'disabled',
    expectedVersion:testRequest.expectedVersion,requestId:crypto.randomUUID()});
  assert.equal(blocked.status,403,'revoking LINE still blocks configuration saves');
  const allowed=await post('platform.title.save',{title:'新抬頭',expectedVersion:testRequest.expectedVersion,requestId:crypto.randomUUID()});
  assert.equal(allowed.status,200,JSON.stringify(allowed.body));assert.equal(allowed.body.data.tenant.siteTitle,'新抬頭');
  assert.equal(allowed.body.data.tenant.moduleLine,undefined,'title-only settings responses cannot retrieve LINE configuration');
 }finally{await h.db.close();}
});


test('AC-SETTINGS-GRANT-006: selected merchant retains personal admin recipient binding with member LINE off',async()=>{
 const h=await fixture();let ui;
 try{
  const tenant=await h.approve(owner,'member-line-off-admin-notice',features);
  const configured=await h.call({action:'platform.root.admin-line.save',tenantId:tenant.id,expectedVersion:tenant.version,
   requestId:crypto.randomUUID(),adminChannelId:'2012345678',notificationMode:'custom',notificationChannelId:'2010123456',
   channelAccessToken:'synthetic-root-notice-abcdefghijklm-12345678'},'root');
  assert.equal(configured.status,200,JSON.stringify(configured.body));
  const denied=await h.call({action:'platform.root.merchant-settings.save',tenantId:tenant.id,targetLineUserId:owner,
   expectedVersion:0,accessVersion:0,memberLineSettings:false,clientPageTitle:true},'root');
  assert.equal(denied.status,200,JSON.stringify(denied.body));
  ui=await mount(h,tenant);
  assert.equal(ui.d.querySelectorAll('#merchantSimpleLine form').length,0);
  assert.equal(ui.d.querySelector('#merchantSimpleLine').hidden,true);
  const personal=ui.d.querySelector('#merchantAdminNoticeTest [data-merchant-recipient-binding]');
  assert.ok(personal,'independent personal binding panel must not be cleared with member settings');
  assert.equal(ui.d.querySelector('#merchantAdminNoticeTest [data-admin-notification-test-send]').disabled,false);
  assert.equal(personal.querySelector('[name=channelAccessToken], [name=adminLiffId]'),null);
 }finally{ui?.close();await h.db.close();}
});

test('merchant badge visibility is public display-only, per-feature and restricted to the same authorized merchant',async()=>{
 const h=await fixture();try {
  await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261205112000_merchant_client_version_visibility.sql'),'utf8'));
  const ta=await h.approve(owner,'version-merchant-a',features);
  const tb=await h.approve('U'+'3'.repeat(32),'version-merchant-b',features);
  const get=(t,feature)=>h.call({action:'platform.business.public',business:t.slug,feature},null);
  assert.deepEqual((await get(ta,'booking')).body.data.clientVersionVisibility,{});
  const requested={action:'platform.title.save',business:ta.slug,title:'會員測試版',expectedVersion:ta.version,
   requestId:crypto.randomUUID(),versionVisibility:{booking:false,membership:true}};
  const bad=await h.call({...requested,versionVisibility:{booking:'false'}},'manager');
  assert.equal(bad.status,400);
  const hidden=await h.call({...requested,versionVisibility:{points:false}},'manager');
  assert.notEqual(hidden.status,200,'a disabled client cannot be modified');
  const saved=await h.call(requested,'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.deepEqual(saved.body.data.tenant.clientVersionVisibility,{booking:false,membership:true});
  assert.equal(saved.body.data.tenant.siteTitle,'會員測試版');
  const replay=await h.call(requested,'manager');assert.equal(replay.status,200);
  assert.equal(replay.body.data.tenant.version,saved.body.data.tenant.version);
  const stale=await h.call({...requested,requestId:crypto.randomUUID(),versionVisibility:{membership:false}},'manager');
  assert.equal(stale.status,409);
  const wrong=await h.call({...requested,business:tb.slug,requestId:crypto.randomUUID()},'manager');
  assert.notEqual(wrong.status,200);
  const va=(await get(ta,'booking')).body.data.clientVersionVisibility;
  assert.equal(va.booking,false);assert.equal(va.membership,true);assert.equal(va.points,undefined);
  assert.deepEqual((await get(tb,'booking')).body.data.clientVersionVisibility,{});
  const grants=await h.db.query("select has_function_privilege('anon','public.platform_save_client_display_for_merchant(text,uuid,timestamptz,integer,uuid,text,text,jsonb)','execute') allowed");
  assert.equal(grants.rows[0].allowed,false);
 }finally{await h.db.close();}
});
