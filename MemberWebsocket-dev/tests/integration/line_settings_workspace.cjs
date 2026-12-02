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
 w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));w.eval(fs.readFileSync(path.join(root,'platform/expiry-term.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'platform/app.js'),'utf8'));
 await until(()=>!w.document.querySelector('#merchantWorkspace').hidden);w.document.querySelector('#merchantLineSettingsTab').click();
 return{dom,w,d:w.document,calls,errors,close:()=>w.close()};
}
const fill=(h,form,name,value)=>{const input=form.elements.namedItem(name);assert.ok(input,name+' must exist in its feature form');input.value=value;input.dispatchEvent(new h.w.Event('input',{bubbles:true}));};

test('AC-OWN-LINE-002: approved owner can change root-assigned LIFF and administrator notifications without changing ownership',async()=>{
 const h=await fixture();try{
  const a=await h.approve(owner,'own-line-edit',features);
  const b=await h.approve(owner,'own-line-other',features);
  const assigned=await h.call({action:'platform.root.admin-line.save',tenantId:a.id,expectedVersion:a.version,
   requestId:crypto.randomUUID(),adminChannelId:'2012345678',notificationMode:'disabled'},'root');
  assert.equal(assigned.status,200,JSON.stringify(assigned.body));
  const saved=await h.call({action:'platform.shared-login-notification.save',business:a.slug,
   expectedVersion:assigned.body.data.tenant.version,requestId:crypto.randomUUID(),
   line:{adminChannelId:'2013456789',adminLiffId:'2013456789-own-admin'},
   notification:{mode:'custom',messagingChannelId:'2010123456',channelAccessToken:'synthetic-notification-token-for-owner'}},'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  assert.equal(saved.body.data.tenant.line.adminLiffId,'2013456789-own-admin');
  assert.equal(saved.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  assert.ok(!JSON.stringify(saved.body).includes('synthetic-notification-token-for-owner'));
  const reloaded=await h.call({action:'platform.application.bootstrap',business:a.slug},'manager');
  assert.equal(reloaded.body.data.tenant.line.adminLiffId,'2013456789-own-admin');
  const notification=await h.call({action:'platform.notifications.save',business:a.slug,
   expectedVersion:reloaded.body.data.tenant.version,requestId:crypto.randomUUID(),feature:'booking',purpose:'admin',mode:'disabled'},'manager');
  assert.equal(notification.status,200,JSON.stringify(notification.body));
  const untouched=(await h.db.query('select owner_line_user_id,line_config,version from platform_private.tenants where id=$1',[b.id])).rows[0];
  assert.equal(untouched.owner_line_user_id,owner);assert.deepEqual(untouched.line_config,b.line_config);assert.equal(untouched.version,b.version);
  assert.equal((await h.db.query('select owner_line_user_id from platform_private.tenants where id=$1',[a.id])).rows[0].owner_line_user_id,owner);
  const assignment=(await h.db.query('select login_channel_id,confirmed_at from platform_private.root_admin_line_assignments where tenant_id=$1',[a.id])).rows[0];
  assert.equal(assignment.login_channel_id,'2013456789');assert.ok(assignment.confirmed_at);
  const reserved=await h.call({action:'platform.root.admin-line.save',tenantId:b.id,expectedVersion:b.version,
   requestId:crypto.randomUUID(),adminChannelId:'2014567890',notificationMode:'disabled'},'root');
  assert.equal(reserved.status,200);
  const before=(await h.db.query('select line_config,module_line,version from platform_private.tenants where id=$1',[a.id])).rows[0];
  const collision=await h.call({action:'platform.shared-login-notification.save',business:a.slug,
   expectedVersion:before.version,requestId:crypto.randomUUID(),
   line:{adminChannelId:'2014567890',adminLiffId:'2014567890-conflict'},notification:{mode:'disabled'}},'manager');
  assert.equal(collision.status,409,JSON.stringify(collision.body));
  assert.deepEqual((await h.db.query('select line_config,module_line,version from platform_private.tenants where id=$1',[a.id])).rows[0],before,'Channel collision rolls back Login and notification together');
  const foreign=await h.call({action:'platform.shared-login.save',business:a.slug,expectedVersion:before.version,
   requestId:crypto.randomUUID(),line:{adminChannelId:'2013456789',adminLiffId:'2013456789-stolen'}},'root');
  assert.equal(foreign.status,403,'root identity does not inherit merchant owner editing rights');
 }finally{await h.db.close();}
});

test('actual selected-merchant workspace saves LIFF-only feature without requiring shared Messaging or showing Webhook diagnostics',async()=>{
 const h=await fixture();let ui;try{
  const tenant=await h.approve(owner,'simple-workspace',features);
   // Shared Login is saved from the central account hub before a feature-only LIFF write.
   const shared=await h.call({action:'platform.shared-login.save',business:tenant.slug,expectedVersion:tenant.version,
     requestId:crypto.randomUUID(),line:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin'}},'manager');
   assert.equal(shared.status,200,JSON.stringify(shared.body.error));
   ui=await mount(h,tenant);
  const form=ui.d.querySelector('#merchantSimpleLine [data-business-line-feature=membership] form');assert.ok(form,'actual merchant settings exposes the same simplified feature renderer');
  assert.equal(ui.d.querySelector('#merchantLineForm').hidden,true);assert.equal(ui.d.querySelector('#merchantLineForm [name=channelAccessToken]').disabled,true);
  fill(ui,form,'memberLiffId','https://liff.line.me/2010787602-member');
  assert.equal(ui.d.querySelector('#merchant-businessLineSharedForm'),null,'shared Login is not duplicated in merchant feature settings');
   assert.equal(ui.d.querySelector('[data-merchant-shared-shortcut] a')?.getAttribute('href'),
     '/admin/?settings=shared&merchant='+tenant.slug,
     'operation dashboard exposes only the scoped notification TEST shortcut, not shared Login settings');
   assert.ok(ui.d.querySelector('#merchantAdminNoticeTest [data-admin-notification-test]'),'merchant may inspect own notice test status');
   assert.equal(ui.d.querySelector('#merchantAdminNoticeTest [name=channelAccessToken]'),null,'test never renders notification secrets');
  form.dispatchEvent(new ui.w.Event('submit',{cancelable:true}));await until(()=>ui.d.querySelector('#merchantSimpleLine [data-business-line-feature=membership] > [role=status]').textContent.includes('已儲存'));
  const saves=ui.calls.filter(c=>c.action==='platform.line.save');assert.equal(saves.length,1);assert.equal(saves[0].feature,'membership');assert.equal(saves[0].business,tenant.slug);assert.equal(saves[0].idToken,'manager');assert.equal(saves[0].expectedVersion,tenant.version+1);assert.equal(saves[0].credentials.channelAccessToken,'');
  assert.equal(ui.d.querySelector('#merchantSimpleLine [data-feature-client=membership]').search,'?business=simple-workspace');
  assert.ok(ui.d.querySelector('#merchant-notification-booking-admin')?.hidden,'root-owned administrator notification form must remain hidden');
  assert.ok(ui.d.querySelector('#merchant-notification-booking-member'),'member notifications remain independently editable');
  assert.equal(ui.d.querySelector('#merchantSimpleLine [data-line-webhook=booking]'),null,'retired diagnostic panel must not render');
  const entry=await h.call({action:'platform.business.public',business:tenant.slug,feature:'membership'});assert.equal(entry.status,200);assert.equal(entry.body.data.line.memberLiffId,'2010787602-member');
  const invalid=await h.call({action:'platform.line.save',business:tenant.slug,feature:'points',line:saves[0].line,credentials:saves[0].credentials,expectedVersion:tenant.version+2,requestId:crypto.randomUUID()},'manager');assert.equal(invalid.status,403);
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
