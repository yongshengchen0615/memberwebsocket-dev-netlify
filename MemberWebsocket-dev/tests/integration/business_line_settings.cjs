const test=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const owner='U'+'2'.repeat(32),features={membership:true,points:true,events:false,calendar:false,booking:false,integrations:false,testing:false,usage:false};
const line={adminChannelId:'2010791619',memberChannelId:'2010787602',messagingChannelId:'2010123456',adminLiffId:'2010791619-admin',memberLiffId:'2010787602-member',pointsLiffId:'',eventLiffId:'',calendarLiffId:'',bookingLiffId:''};
const credentials={channelAccessToken:'synthetic-access-token-123456789',channelSecret:'a'.repeat(32)};
const until=async check=>{for(let i=0;i<150;i++){if(check())return;await new Promise(r=>setTimeout(r,20));}assert.ok(check(),'UI never reached expected state');};
test('AC-302/303/304: LINE settings tab owns module forms, isolated saves, module credentials and scoped links',async()=>{
 const h=await fixture();let dom;try{
  const t=await h.approve(owner,'inline-shop',features);
  dom=new JSDOM('<section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div><section id="membersPanel"></section><section id="cardsPanel"></section><section id="eventsPanel"></section>',{url:'https://allowed.test/admin/?business=inline-shop',runScripts:'outside-only'});
  const w=dom.window;w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:t.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'},idToken:'manager'})};
  let loseFirstSave=true;const calls=[];w.fetch=async(url,options)=>{const input=JSON.parse(options.body);calls.push(input);const response=await h.handler(new Request(url,{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));if(input.action==='platform.line.save'&&loseFirstSave){loseFirstSave=false;throw Error('synthetic lost response after committed SQL');}return response;};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  await w.BusinessLineSettings.apply({features,business:{slug:t.slug}});
  const d=w.document;await until(()=>d.querySelectorAll('[data-business-line-feature]').length===2);
  assert.equal(d.querySelector('[data-business-line-feature="events"]'),null);
  assert.equal(d.querySelectorAll('#businessLineFeatureNav button').length,2);
  assert.equal(d.querySelector('#membersPanel [data-business-line-feature]'),null,'LINE forms must no longer appear inline inside business management');
  assert.equal(d.querySelector('[data-business-line-feature="membership"]').hidden,false);
  assert.equal(d.querySelector('[data-business-line-feature="points"]').hidden,true);
  d.querySelector('#businessLineFeatureTab-points').click();
  assert.equal(d.querySelector('[data-business-line-feature="membership"]').hidden,true);
  assert.equal(d.querySelector('[data-business-line-feature="points"]').hidden,false);
  d.querySelector('#businessLineFeatureTab-membership').click();
  assert.equal(d.querySelector('#businessLineFeatureContent [data-business-line-feature="membership"] [data-feature-client]').getAttribute('href'),'https://allowed.test/member/?business=inline-shop');
  assert.equal(d.querySelector('#businessLineFeatureContent [data-business-line-feature="points"] [data-feature-client]').getAttribute('href'),'https://allowed.test/points/?business=inline-shop');
  const member=d.querySelector('#businessLine-membership'),points=d.querySelector('#businessLine-points');
  const shared=d.querySelector('#businessLineSharedForm');
  assert.ok(shared,'shared Login identity has its own always-visible form');
  assert.equal(d.querySelectorAll('[data-business-line-shared]').length,1);
  const fill=(form,key,value)=>{form.elements.namedItem(key).value=value;form.elements.namedItem(key).dispatchEvent(new w.Event('input',{bubbles:true}));};
  for(const input of d.querySelectorAll('input[pattern]'))assert.doesNotThrow(()=>new RegExp(input.pattern,'v'));
  fill(member,'memberLiffId','2010787602-invalid@');assert.equal(member.elements.memberLiffId.validity.patternMismatch,true);
  fill(points,'pointsLiffId','2010787602-unsaved');
  for(const [key,value]of Object.entries({...line,...credentials})){
    if(member.elements.namedItem(key))fill(member,key,value);
    if(shared.elements.namedItem(key))fill(shared,key,value);
  }
  member.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>d.querySelector('[data-business-line-feature="membership"] [role="status"]').textContent.includes('無法確認'));
  assert.equal(points.querySelector('button[type=submit]').disabled,true);
  member.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>d.querySelector('[data-business-line-feature="membership"] [role="status"]').textContent.includes('已儲存'));
  const row=(await h.db.query('select * from platform_private.tenants')).rows[0];
  assert.equal(row.line_config.memberLiffId,line.memberLiffId);assert.equal(row.line_config.pointsLiffId,'');
  assert.equal(calls.filter(c=>c.action==='platform.line.save')[0].requestId,calls.filter(c=>c.action==='platform.line.save')[1].requestId);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='MODULE_LINE_UPDATED'")).rows[0].n,1);
  assert.equal(points.elements.pointsLiffId.value,'2010787602-unsaved');assert.equal(member.elements.namedItem('channelAccessToken'),null);assert.equal(member.elements.namedItem('channelSecret'),null);
  assert.equal(d.querySelectorAll('#businessLineSharedForm').length,1,'shared identity must never be repeated for modules');
  assert.equal(shared.elements.adminChannelId.value,line.adminChannelId,'saved Channel must remain visible');
  assert.equal(shared.elements.adminLiffId.value,line.adminLiffId,'saved LIFF must remain visible');
  assert.equal(shared.elements.adminChannelId.readOnly,false,'saved common Channel can be revised to the pinned admin audience');
  assert.equal(shared.elements.adminLiffId.readOnly,false,'saved common LIFF remains editable');
  assert.equal(points.elements.namedItem('adminChannelId'),null,'feature forms must not duplicate shared identity');
  assert.equal(d.querySelector('#businessLine-membership [name=memberChannelId]').value,line.memberChannelId);
  assert.equal(d.querySelector('[data-line-webhook="membership"]'),null,'Webhook diagnostics must not appear in module settings');
  assert.equal(d.querySelector('[data-business-line-feature="membership"] details').open,true,'notification details should be expanded');
  fill(points,'memberChannelId','2099999999');
  fill(points,'pointsLiffId','2099999999-unsaved');
  points.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>d.querySelector('[data-business-line-feature="points"] [role="status"]').textContent.includes('已儲存'));
  const saved=(await h.db.query('select module_line from platform_private.tenants')).rows[0].module_line;
  assert.equal(saved.membership.line.memberLiffId,line.memberLiffId);assert.equal(saved.points.line.pointsLiffId,'2099999999-unsaved');
  assert.equal(saved.points.line.memberChannelId,'2099999999','points can use its own member Login Channel');
  assert.equal(saved.membership.line.memberChannelId,line.memberChannelId,'membership Login Channel must remain isolated');
  assert.deepEqual(calls.filter(c=>c.action==='platform.line.save').at(-1).credentials,{channelAccessToken:'',channelSecret:''});
  await w.BusinessLineSettings.apply({features:{...features,membership:false},business:{slug:t.slug}});
  assert.equal(d.querySelector('[data-business-line-feature="membership"]'),null);
  assert.equal(d.querySelector('#businessLineFeatureTab-membership'),null);
  assert.equal(d.querySelectorAll('#businessLineFeatureNav button').length,1);
  assert.equal(d.querySelector('[data-business-line-feature="points"]').hidden,false);
 }finally{dom?.window.close();await h.db.close();}
});
test('AC-303/305: real handler + SQL reject revoked, cross-business, cross-module and stale writes',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'scoped-shop',features),other=await h.approve('U'+'3'.repeat(32),'other-shop',features);
  const save=(body={})=>h.call({action:'platform.line.save',business:t.slug,feature:'membership',expectedVersion:1,requestId:crypto.randomUUID(),line,credentials,...body},'manager');
  const foreign=await save({business:other.slug});assert.equal(foreign.status,404);assert.equal(foreign.body.error.code,'PLATFORM_APPLICATION_NOT_FOUND');
  assert.equal((await save({feature:'events'})).body.error.code,'FEATURE_DISABLED');
  assert.equal((await save({line:{...line,pointsLiffId:'2010787602-forged'}})).body.error.code,'LINE_FEATURE_SCOPE');
  assert.equal((await save()).status,200);
  assert.equal((await save()).body.error.code,'PLATFORM_CONFLICT');
  let current=(await h.call({action:'platform.application.bootstrap',business:t.slug},'manager')).body.data.tenant;
  await h.call({action:'platform.tenant.features.save',tenantId:t.id,features:{...features,membership:false},expectedVersion:current.version,requestId:crypto.randomUUID()});
  assert.equal((await save({expectedVersion:current.version+1})).body.error.code,'FEATURE_DISABLED');
  const rows=(await h.db.query('select slug,line_config from platform_private.tenants order by slug')).rows;
  assert.deepEqual(rows.find(r=>r.slug==='other-shop').line_config,other.line_config);
 }finally{await h.db.close();}
});
test('AC-306: approved account Owner Channel cannot be overridden by merchant or caller LINE settings',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'channel-shop',{...features,points:false});
  const updated={...line,adminChannelId:'2099999999',adminLiffId:'2099999999-admin'};
  const saved=await h.call({action:'platform.line.save',feature:'membership',expectedVersion:1,requestId:crypto.randomUUID(),line:updated,credentials},'manager');
  assert.equal(saved.status,200);assert.equal(saved.body.data.tenant.moduleLine.membership.credentialsConfigured,true);
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  let selected;
  const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:new Set(),verifyApplicantIdentity:async(_token,channel)=>{selected=channel;return{lineUserId:owner,issuedAtMs:Date.now()};},verifyIdentity:()=>assert.fail('root verifier must not be used')});
  const response=await handler(new Request('https://backend.test',{method:'POST',body:JSON.stringify({action:'platform.application.bootstrap',idToken:'synthetic',business:t.slug,adminChannelId:'attacker-selected'})}));
  assert.equal(response.status,200);
  assert.equal(selected,undefined,'the account Owner verifier must use its pinned Channel, never a caller-provided audience');
 }finally{await h.db.close();}
});
test('AC-303: late-mounted modules immediately inherit current grants and settings integration',async()=>{
 const dom=new JSDOM('<main id="adminView"><nav class="surface-nav"></nav></main>',{url:'https://allowed.test/admin/?business=late-shop',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;let mounted=0;w.BusinessLineSettings={apply:()=>mounted++};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-workspace.js'),'utf8'));
  w.BusinessWorkspace.apply({features:{points:true},business:{name:'Late fixture'}});
  d.querySelector('.surface-nav').insertAdjacentHTML('beforeend','<button id="bookingTab"></button><button id="cardsTab"></button>');
  d.querySelector('#adminView').insertAdjacentHTML('beforeend','<section id="bookingPanel"></section><section id="cardsPanel"></section>');
  await until(()=>d.querySelector('#bookingTab').hidden);
  assert.equal(d.querySelector('#bookingPanel').hidden,true);assert.equal(d.querySelector('#cardsTab').hidden,false);assert.equal(d.querySelector('#cardsPanel').hidden,false);
  assert.ok(mounted>1,'late modules must also receive inline settings');
 }finally{dom.window.close();}
});

test('AC-307: approved feature-specific LINE settings do not require unrelated notification purposes',async()=>{
 const h=await fixture();let dom;
 try {
  const scoped={membership:false,points:false,events:false,calendar:true,booking:true,integrations:true,testing:true,usage:true};
  const t=await h.approve(owner,'per-feature-shop',scoped);
  dom=new JSDOM('<section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{url:'https://allowed.test/admin/?business=per-feature-shop',runScripts:'outside-only'});
  const w=dom.window;w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:t.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'},idToken:'manager'})};
  w.fetch=(url,options)=>h.handler(new Request(url,{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  await w.BusinessLineSettings.apply({features:scoped,business:{slug:t.slug}});
  const d=w.document;await until(()=>d.querySelectorAll('[data-business-line-feature]').length===2);
  assert.deepEqual([...d.querySelectorAll('[data-business-line-feature]')].map(el=>el.dataset.businessLineFeature),['calendar','booking']);
  assert.ok(d.querySelector('#businessLine-calendar [name=calendarLiffId]'));
  assert.ok(d.querySelector('#businessLine-booking [name=bookingLiffId]'));
  assert.ok(d.querySelector('#businessLine-booking [name=memberChannelId]'),'booking keeps its own member Login Channel');
  assert.equal(d.querySelector('#businessLine-calendar [name=bookingLiffId]'),null);
  assert.equal(d.querySelector('#businessLine-booking [name=calendarLiffId]'),null);
  assert.equal(d.querySelector('#notification-calendar-member'),null,'calendar has no active automatic push');
  assert.equal(d.querySelectorAll('form[id^="notification-booking-"]').length,2,'booking has admin and member notification purposes');
  // AC-309: LINE entry forms must not duplicate notification credentials.
  assert.equal(d.body.textContent.includes('通知帳號憑證（需要通知或 Webhook 時設定）'),false);
  for(const entry of d.querySelectorAll('[data-business-line-feature] > form')) {
    assert.equal(entry.elements.namedItem('messagingChannelId'),null);
    assert.equal(entry.elements.namedItem('channelAccessToken'),null);
    assert.equal(entry.elements.namedItem('channelSecret'),null);
  }
  assert.equal(d.body.textContent.includes('本功能通知接收用途（需要時設定）'),true);
  const bookingNotification=d.querySelector('#notification-booking-admin');
  assert.equal(bookingNotification.querySelector('select'),null,'no notification channel selector');
  assert.ok(bookingNotification.elements.namedItem('messagingChannelId'));
  assert.ok(bookingNotification.elements.namedItem('channelAccessToken'));
  assert.equal(bookingNotification.elements.namedItem('notificationDisabled').type,'checkbox');
  assert.equal(d.querySelector('[data-business-line-feature="integrations"]'),null);
  assert.equal(d.querySelector('[data-business-line-feature="testing"]'),null);
  assert.equal(d.querySelector('[data-business-line-feature="usage"]'),null);
  assert.equal(d.querySelector('#businessLineSharedForm input[name=adminLiffId]').readOnly,false,'first-time shared Login identity remains configurable');
  assert.equal(d.querySelectorAll('[data-business-line-shared]').length,1);
  assert.equal(d.querySelector('#notification-booking-admin').closest('[data-business-line-shared]')?.dataset.businessLineShared,'true',
    'admin notification settings must live in the shared merchant Login panel');
  assert.equal(d.querySelector('[data-business-line-feature="booking"] #notification-booking-admin'),null,
    'booking tab must not repeat the admin Channel/Token form');
  assert.equal(d.querySelector('#notification-booking-member').closest('details').open,true,
    'member notifications remain in booking-specific settings');
  assert.equal(d.querySelector('[data-line-webhook="booking"]'),null,'Webhook diagnostics must not appear in booking settings');
 } finally {dom?.window.close();await h.db.close();}
});
test('AC-308: utility-only merchants cannot open an empty LINE settings tab',async()=>{
 const dom=new JSDOM('<main id="adminView"><nav class="surface-nav"><button id="lineSettingsTab"></button></nav><section id="lineSettingsPanel"></section></main>',{url:'https://allowed.test/admin/',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-workspace.js'),'utf8'));
  w.BusinessWorkspace.apply({features:{membership:false,points:false,events:false,calendar:false,booking:false,integrations:true,testing:true,usage:true},business:{name:'Tools only'}});
  assert.equal(d.querySelector('#lineSettingsTab').hidden,true);
  assert.equal(d.querySelector('#lineSettingsTab').disabled,true);
  assert.equal(d.querySelector('#lineSettingsPanel').hidden,true);
  await new Promise(resolve=>setTimeout(resolve,0)); // flush MutationObserver before closing JSDOM
 }finally{dom.window.close();}
});

test('AC-LIFF-001: saved event LIFF and direct client link retain their merchant scope',()=>{
 const tenant={
  id:'11111111-1111-4111-8111-111111111111',slug:'event-shop',version:3,status:'active',
  features:{...features,membership:false,points:false,events:true},
  line:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin'},
  moduleLine:{events:{line:{memberChannelId:'2099999999',eventLiffId:'2099999999-event'},credentialsConfigured:false,notifications:{}}}
 };
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{
  url:'https://allowed.test/admin/?business=event-shop',runScripts:'outside-only'
 });
 try {
  const w=dom.window;
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({
   root:w.document.body,data:{tenant},
   request:async()=>{throw Error('Opening a configured link must not call a server');}
  });
  const section=w.document.querySelector('[data-business-line-feature="events"]');
  assert.ok(section,'events form renders when the merchant enables event tickets');
  assert.equal(section.querySelector('[data-feature-client]').href,'https://allowed.test/event/?business=event-shop');
  assert.equal(section.querySelector('.business-client-line-link').href,
   'https://liff.line.me/2099999999-event/?business=event-shop',
   'the generated LINE entry must carry the same merchant as the direct client link');
 }finally{dom.window.close();}
});


test('AC-SHARED-LOGIN-001..006: approved merchant can independently update stored shared admin LIFF without replacing module identities or secrets',async()=>{
 const h=await fixture();
 try{
  const merchant=await h.approve(owner,'shared-edit-shop',features);
  const original=(await h.call({action:'platform.line.save',business:merchant.slug,feature:'membership',
    expectedVersion:1,requestId:crypto.randomUUID(),line,
    credentials:{channelAccessToken:'',channelSecret:''}},'manager'));
  assert.equal(original.status,200,JSON.stringify(original.body.error));
  let current=original.body.data.tenant;
  const changed={adminChannelId:'2010791619',adminLiffId:'2010791619-updated'};
  const requestId=crypto.randomUUID();
  const save=()=>h.call({action:'platform.shared-login.save',business:merchant.slug,
    expectedVersion:current.version,requestId,line:changed},'manager');
  const good=await save();
  assert.equal(good.status,200,JSON.stringify(good.body.error)+' SQL: '+String(h.rpc.lastError?.message||'none'));
  assert.equal(good.body.data.tenant.line.adminLiffId,changed.adminLiffId);
  const modules=good.body.data.tenant.moduleLine;
  assert.equal(modules.membership.line.memberLiffId,'2010787602-member');
  assert.equal(modules.membership.line.memberChannelId,'2010787602');
  assert.equal(modules.membership.line.adminLiffId,changed.adminLiffId,'duplicated shared identity must be synchronized');
  assert.equal(good.body.data.tenant.line.memberLiffId,'2010787602-member');
  assert.equal(good.body.data.tenant.credentialsConfigured,false,'shared login edit must not demand notification secrets');
  assert.equal(JSON.stringify(good.body.data).includes('synthetic-access-token'),false);
  const replay=await save();
  assert.equal(replay.status,200,JSON.stringify(replay.body.error));
  assert.equal(replay.body.data.tenant.version,good.body.data.tenant.version);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action='MERCHANT_SHARED_LOGIN_UPDATED'")).rows[0].n,1);
  current=good.body.data.tenant;
  const switched=await h.call({action:'platform.shared-login.save',business:merchant.slug,
    expectedVersion:current.version,requestId:crypto.randomUUID(),
    line:{adminChannelId:'2099999999',adminLiffId:'2099999999-foreign'}},'manager');
  assert.equal(switched.status,200,'approved merchant must be able to switch to a paired Login Channel');
  assert.equal(switched.body.data.tenant.line.adminChannelId,'2099999999');
  assert.equal(switched.body.data.tenant.line.adminLiffId,'2099999999-foreign');
  assert.equal(switched.body.data.tenant.moduleLine.membership.line.adminChannelId,'2099999999');
  const mismatched=await h.call({action:'platform.shared-login.save',business:merchant.slug,
    expectedVersion:switched.body.data.tenant.version,requestId:crypto.randomUUID(),
    line:{adminChannelId:'2099999999',adminLiffId:'2010791619-other'}},'manager');
  assert.equal(mismatched.status,400);
  assert.equal(mismatched.body.error.code,'PLATFORM_INVALID_INPUT');
  const stale=await h.call({action:'platform.shared-login.save',business:merchant.slug,
    expectedVersion:1,requestId:crypto.randomUUID(),line:changed},'manager');
  assert.equal(stale.body.error.code,'PLATFORM_CONFLICT');
  const reused=await h.call({action:'platform.shared-login.save',business:merchant.slug,
    expectedVersion:1,requestId,line:{...changed,adminLiffId:'2010791619-replayed-forged'}},'manager');
  assert.equal(reused.body.error.code,'PLATFORM_REQUEST_CONFLICT');
  const session=await h.call({action:'platform.application.bootstrap',business:merchant.slug},'manager');
  assert.equal(session.status,200,'shared LIFF update must not invalidate original admin sign-in');
  assert.equal(session.body.data.tenant.line.adminLiffId,'2099999999-foreign');
 }finally{await h.db.close();}
});

test('AC-MERCHANT-LIFF-002/003: selected DB Channel is LINE-verified; forged caller Channel cannot change token audience',async()=>{
 const h=await fixture();
 try {
  const merchant=await h.approve(owner,'owner-liff-verify',{...features,booking:false});
  const saved=await h.call({action:'platform.shared-login.save',business:merchant.slug,
   expectedVersion:1,requestId:crypto.randomUUID(),
   line:{adminChannelId:'2012905119',adminLiffId:'2012905119-NewAdmin'}},'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body.error));
  const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
  const {verifyMerchantAdminIdToken}=await import('../../supabase/functions/_shared/platform-auth.mjs');
  const audiences=[];
  const handler=createPlatformHandler({
   db:{rpc:h.rpc},allowedOrigins:new Set(),
   trustedAdminChannelId:async()=> '2010791619',
   verifyIdentity:()=>assert.fail('merchant login cannot use root audience'),
   verifyApplicantIdentity:(idToken,channel)=>verifyMerchantAdminIdToken({
    idToken,fetchImpl:async(_url,req)=>{
     const aud=req.body.get('client_id');audiences.push(aud);
     return Response.json({sub:owner,aud,iss:'https://access.line.me',
      iat:Math.floor(Date.now()/1000)-10,exp:Math.floor(Date.now()/1000)+300});
    }
   },channel||'2010791619')
  });
  const jwt=aud=>'header.'+Buffer.from(JSON.stringify({aud})).toString('base64url')+'.signature';
  const call=async(aud)=>handler(new Request('https://backend.test',{method:'POST',
   body:JSON.stringify({action:'platform.application.bootstrap',business:merchant.slug,
    idToken:jwt(aud),adminChannelId:'2999999999'})}));
  const next=await call('2012905119');
  assert.equal(next.status,200,await next.text());
  assert.equal(audiences.at(-1),'2012905119','new merchant Channel was verified at LINE');
  const attacker=await call('2999999999');
  assert.equal(attacker.status,200,'old account owner can recover using pinned audience');
  assert.equal(audiences.at(-1),'2010791619','forged Channel from body or JWT is never accepted');
 }finally{await h.db.close();}
});

test('AC-SHARED-LOGIN-004/007: unknown-result retry preserves requestId; unsaved shared drafts never enter feature writes',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=shared-ui',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  let current={id:'11111111-1111-4111-8111-111111111111',slug:'shared-ui',status:'active',version:3,
    features:{...features,points:false},
    line:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},
    moduleLine:{membership:{line:{memberChannelId:'2010787602',memberLiffId:'2010787602-member',
      adminChannelId:'2010791619',adminLiffId:'2010791619-original'},credentialsConfigured:false,notifications:{}}}};
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-pinned'}})};
  w.confirm=()=>true;
  let drop=true;
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:current},request:async(action,payload)=>{
    calls.push({action,requestId:payload.requestId,line:{...payload.line}});
    if(action==='platform.shared-login.save'){
      current={...current,version:current.version+1,line:{...current.line,...payload.line},
        moduleLine:{membership:{...current.moduleLine.membership,
          line:{...current.moduleLine.membership.line,...payload.line}}}};
      if(drop){drop=false;throw Object.assign(Error('無法確認儲存結果'),{uncertain:true});}
    }
    return {tenant:current};
  }});
  const shared=d.querySelector('#merchant-businessLineSharedForm');
  assert.ok(shared,'mounted merchant scope must show independent shared form');
  assert.equal(shared.elements.adminLiffId.readOnly,false);
  const section=d.querySelector('[data-business-line-shared]');
  const submit=section.querySelector('[data-shared-actions] button[type=submit]');
  assert.ok(submit,'external footer submit remains attached to shared form');
  assert.equal(submit.getAttribute('form'),shared.id);
  assert.equal(submit.disabled,false);
  shared.elements.adminLiffId.value='2010791619-new';
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>section.textContent.includes('無法確認儲存結果'));
  assert.equal(submit.disabled,false,'uncertain result keeps external footer replay accessible');
  assert.equal(shared.elements.adminLiffId.disabled,true,'unknown outcome freezes the request snapshot');
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>section.textContent.includes('已儲存並從伺服器核對'));
  assert.equal(calls.filter(call=>call.action==='platform.shared-login.save').length,2);
  assert.equal(calls[0].requestId,calls[1].requestId);
  assert.deepEqual(calls[0].line,calls[1].line);
  assert.equal(shared.elements.adminLiffId.value,'2010791619-new');
  assert.equal(shared.elements.adminLiffId.readOnly,false);
  // Invalid Channel/LIFF pairing is still rejected before network writes.
  shared.elements.adminChannelId.value='2099999999';
  shared.elements.adminLiffId.value='2010791619-mismatch';
  shared.elements.adminChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  assert.equal(calls.filter(call=>call.action==='platform.shared-login.save').length,2,'invalid pairing cannot write');
  assert.match(section.textContent,/登入欄位未通過/);
  // A valid cross-Channel write receives an authoritative committed response,
  // then requires re-login rather than attempting bootstrap with a stale token.
  shared.elements.adminLiffId.value='2099999999-new';
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  const bootstrapBefore=calls.filter(call=>call.action==='platform.application.bootstrap').length;
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>current.line.adminChannelId==='2099999999'
    && section.textContent.includes('請使用新 LIFF 重新登入'));
  assert.equal(calls.filter(call=>call.action==='platform.application.bootstrap').length,bootstrapBefore,
    'cross-Channel save must not reuse a revoked audience for bootstrap');
  assert.equal(section.querySelector('a[href^="https://liff.line.me/"]').href,
    'https://liff.line.me/2099999999-new/?business=shared-ui');
  assert.equal(calls.filter(call=>call.action==='platform.shared-login.save').length,3);
  const crossChannelSave=calls.filter(call=>call.action==='platform.shared-login.save').at(-1);
  assert.deepEqual(crossChannelSave.line,{adminChannelId:'2099999999',adminLiffId:'2099999999-new'});
  // Drafts must not leak into independent member feature saves.
  shared.elements.adminChannelId.value='2088888888';
  shared.elements.adminLiffId.value='2088888888-draft';
  shared.elements.adminChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  const member=d.querySelector('#merchant-businessLine-membership');
  member.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>calls.some(c=>c.action==='platform.line.save'));
  const lastSave=calls.find(c=>c.action==='platform.line.save');
  assert.equal(lastSave.line.adminChannelId,'2099999999','only saved admin Channel may propagate');
  assert.equal(lastSave.line.adminLiffId,'2099999999-new');
 }finally{dom.window.close();}
});


test('AC-MERCHANT-LIFF-008: changing a custom admin Channel returns committed status and re-login links without old-token readback',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',
   {url:'https://allowed.test/admin/workspace.html?business=custom-channel',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2012905119-CurrentAdmin'}})};
  w.confirm=()=>true;
  let saved={id:'11111111-1111-4111-8111-111111111111',slug:'custom-channel',
    status:'active',version:7,features:{...features},
    line:{adminChannelId:'2012905119',adminLiffId:'2012905119-CurrentAdmin'},
    moduleLine:{membership:{line:{memberChannelId:'2010787602',memberLiffId:'2010787602-member'}}}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:saved},request:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='platform.shared-login.save'){
    saved={...saved,version:saved.version+1,line:{...saved.line,...payload.line}};
    return {tenant:saved};
   }
   if(action==='platform.application.bootstrap')
    throw Object.assign(Error('old Channel A no longer matches the tenant'),{code:'AUTH_INVALID'});
   throw Error('unexpected operation: '+action);
  }});
  const form=d.querySelector('#merchant-businessLineSharedForm'),section=d.querySelector('[data-business-line-shared]');
  form.elements.adminChannelId.value='2099999999';
  form.elements.adminLiffId.value='2099999999-NewAdmin';
  form.elements.adminChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  form.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>section.textContent.includes('本次未使用舊登入憑證再次讀回'));
  assert.deepEqual(calls.map(x=>x.action),['platform.shared-login.save'],'old audience must not be used for readback');
  assert.equal(saved.line.adminChannelId,'2099999999');
  assert.equal(saved.version,8);
  assert.equal(form.elements.adminLiffId.value,'2099999999-NewAdmin');
  const submit=section.querySelector('[data-shared-actions] button[type=submit]');
  assert.equal(submit.disabled,false,'successful transaction must release the shared save action');
  assert.equal(submit.textContent.trim(),'儲存商家共用登入設定',
   'membership-only merchants must restore their original label, not remain in retry-pending state');
  const links=[...section.querySelectorAll('[role=status] a')];
  assert.equal(links.length,2,'new Login and pinned recovery must both be actionable');
  assert.equal(links[0].href,'https://liff.line.me/2099999999-NewAdmin/?business=custom-channel');
  assert.equal(new URL(links[1].href).searchParams.get('legacyAdminLogin'),'1');
  assert.match(section.textContent,/請使用新 LIFF 重新登入/);
 }finally{dom.window.close();}
});

test('AC-MERCHANT-LIFF-009: lost commit response and old-audience rejection retain explicit recovery',async()=> {
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',
  {url:'https://allowed.test/admin/workspace.html?business=recovery-shop',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2012905119-CurrentAdmin'}})};
  w.confirm=()=>true;
  const saved={id:'11111111-1111-4111-8111-111111111111',slug:'recovery-shop',status:'active',
   version:7,features:{...features},line:{adminChannelId:'2012905119',adminLiffId:'2012905119-CurrentAdmin'},
   moduleLine:{membership:{line:{memberChannelId:'2010787602',memberLiffId:'2010787602-member'}}}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:saved},request:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='platform.shared-login.save'){
    if(calls.filter(c=>c.action===action).length===1)
     throw Object.assign(Error('response lost after database commit'),{uncertain:true});
    throw Object.assign(Error('old Login channel no longer accepted'),{code:'AUTH_INVALID'});
   }
   throw Error('unexpected operation '+action);
  }});
  const form=d.querySelector('#merchant-businessLineSharedForm');
  const section=d.querySelector('[data-business-line-shared]');
  form.elements.adminChannelId.value='2099999999';
  form.elements.adminLiffId.value='2099999999-NewAdmin';
  form.elements.adminChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  form.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>section.textContent.includes('此次變更可能已寫入'));
  let links=[...section.querySelectorAll('[role=status] a')];
  assert.equal(links.length,2,'uncertain write must offer both recovery options');
  assert.equal(new URL(links[1].href).searchParams.get('legacyAdminLogin'),'1');
  assert.match(links[0].href,/2099999999-NewAdmin/);
  assert.doesNotMatch(section.textContent,/寫入成功/,'uncertain response is not proof of commit');
  const first=calls.find(c=>c.action==='platform.shared-login.save').payload;
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>section.textContent.includes('old Login channel no longer accepted'));
  links=[...section.querySelectorAll('[role=status] a')];
  assert.equal(links.length,2,'AUTH_INVALID after uncertain commit must not wipe recovery links');
  const writes=calls.filter(c=>c.action==='platform.shared-login.save');
  assert.equal(writes.length,2);
  assert.equal(writes[1].payload.requestId,first.requestId,'unknown-result replay keeps the original idempotency key');
 }finally{dom.window.close();}
});

test('AC-SHARED-LOGIN-008: shared admin notification keeps one editable form, masked secret and booking-grant boundary',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=notify-shared',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-live'}})};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  const current={id:'11111111-1111-4111-8111-111111111111',slug:'notify-shared',status:'active',version:7,
    features:{membership:true,booking:true},
    line:{adminChannelId:'2010791619',adminLiffId:'2010791619-live'},
    moduleLine:{booking:{line:{bookingLiffId:'2010787602-booking',memberChannelId:'2010787602'},notifications:{
      admin:{mode:'custom',channelId:'2010123456',verifiedAt:'2026-12-01T12:00:00Z'}
    }},membership:{line:{memberLiffId:'2010787602-member',memberChannelId:'2010787602'},notifications:{}}}};
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:current},request:async()=>({tenant:current})});
  const group=d.querySelector('[data-shared-admin-notifications]');
  assert.ok(group,'admin notice fields should be located in shared Login section');
  const admin=d.querySelector('#merchant-notification-booking-admin');
  assert.ok(group.contains(admin));
  assert.equal(d.querySelectorAll('#merchant-notification-booking-admin').length,1);
  assert.equal(d.querySelector('[data-business-line-feature="booking"]').contains(admin),false);
  assert.equal(admin.elements.messagingChannelId.value,'2010123456');
  assert.equal(admin.elements.channelAccessToken.value,'','secret must never be returned to DOM');
  assert.equal(admin.elements.channelAccessToken.required,false,'unchanged saved Channel keeps encrypted Token');
  assert.equal(group.querySelectorAll('button[type=submit]').length,0,'admin notice must not have a separate save button');
  const footer=d.querySelector('[data-business-line-shared] [data-shared-actions]');
  const submit=footer.querySelector('button[type=submit]');
  assert.equal(footer.parentElement.lastElementChild,footer,'shared save must follow all notification settings');
  assert.equal(d.querySelectorAll('[data-business-line-shared] button[type=submit]').length,1,'one shared settings submit');
  assert.equal(submit.getAttribute('form'),'merchant-businessLineSharedForm','footer save stays bound to Login form');
  assert.equal(footer.previousElementSibling,group,'save footer follows admin notification fields');
  admin.elements.messagingChannelId.value='2010123457';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(admin.elements.channelAccessToken.required,true,'changing Channel requires fresh Token');
  assert.ok(d.querySelector('[data-business-line-feature="booking"] #merchant-notification-booking-member'),'member notices remain scoped to booking');
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:current},request:async()=>({tenant:current})});
  assert.equal(d.querySelectorAll('[data-shared-admin-notifications]').length,1,'no repeated admin notice panel on rerender');
  assert.equal(d.querySelectorAll('[data-shared-actions]').length,1,'no duplicate action bar on rerender');
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:{...current,features:{membership:true,booking:false}}},request:async()=>({tenant:current})});
  assert.equal(d.querySelector('[data-shared-admin-notifications]'),null,'revoked booking grant hides its admin notice controls');
 }finally{dom.window.close();}
});

test('AC-001/002/003: combined login + booking/admin notice writes atomically, reads back after reload and replays once',async()=>{
 const h=await fixture();try{
  const flags={...features,booking:true};
  const t=await h.approve(owner,'unified-notice-shop',flags);
  const initial=await h.call({action:'platform.line.save',business:t.slug,feature:'membership',
    expectedVersion:1,requestId:crypto.randomUUID(),line,
    credentials:{channelAccessToken:'',channelSecret:''}},'manager');
  assert.equal(initial.status,200,JSON.stringify(initial.body.error));
  const changed={adminChannelId:'2010791619',adminLiffId:'2010791619-unified'};
  const notification={mode:'custom',messagingChannelId:'2010123456',
    channelAccessToken:'synthetic-admin-notification-token-123456789'};
  const requestId=crypto.randomUUID();
  const payload={action:'platform.shared-login-notification.save',business:t.slug,
    expectedVersion:initial.body.data.tenant.version,requestId,line:changed,notification};
  const saved=await h.call(payload,'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body.error)+' SQL: '+String(h.rpc.lastError?.message||'none'));
  assert.equal(saved.body.data.tenant.line.adminLiffId,changed.adminLiffId);
  assert.equal(saved.body.data.tenant.moduleLine.booking.notifications.admin.mode,'custom');
  assert.equal(saved.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  const replay=await h.call(payload,'manager');
  assert.equal(replay.status,200,JSON.stringify(replay.body.error));
  assert.equal(replay.body.data.tenant.version,saved.body.data.tenant.version);
  const refresh=await h.call({action:'platform.application.bootstrap',business:t.slug},'manager');
  assert.equal(refresh.status,200);
  assert.equal(refresh.body.data.tenant.line.adminLiffId,changed.adminLiffId);
  assert.equal(refresh.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  const rows=(await h.db.query("select action,detail from platform_private.audit_events where action in ('MERCHANT_SHARED_LOGIN_UPDATED','NOTIFICATION_ROUTE_UPDATED')")).rows;
  assert.equal(rows.filter(x=>x.action==='MERCHANT_SHARED_LOGIN_UPDATED').length,1);
  assert.equal(rows.filter(x=>x.action==='NOTIFICATION_ROUTE_UPDATED').length,1);
  const raw=(await h.db.query("select envelope from platform_private.module_notification_routes where feature='booking' and purpose='admin'")).rows[0];
  const {openCredentials}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const {key}=require('./platform-fixture.cjs');
  assert.equal((await openCredentials(t.id+':booking:notify:admin',raw.envelope,key)).channelAccessToken,notification.channelAccessToken);
  assert.equal(JSON.stringify([saved.body,refresh.body,rows]).includes(notification.channelAccessToken),false,'secrets never appear in responses or audit');
 }finally{await h.db.close();}
});

test('AC-003/004: failure in notification step rolls back login update, version, audit and idempotency writes',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'atomic-rollback-shop',{...features,booking:false});
  const before=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[t.id])).rows[0];
  const requestId=crypto.randomUUID();
  const rpc=await h.rpc('platform_save_shared_login_with_admin_notice',{
    p_actor:owner,p_tenant_id:t.id,p_issued_at:new Date().toISOString(),
    p_expected_version:before.version,p_request_id:requestId,p_payload_hash:'a'.repeat(64),
    p_admin_channel_id:'2010791619',p_admin_liff_id:'2010791619-rollback',p_trusted_channel_id:'2010791619',
    p_mode:'disabled',p_channel_id:null,p_envelope:null
  });
  assert.ok(rpc.error,'booking grant must reject notification step');
  const after=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.deepEqual(after,before,'a second-step rejection cannot persist the first-step LIFF update');
  assert.equal((await h.db.query("select count(*)::int n from platform_private.requests where operation in ('merchant_shared_login','notification:booking:admin')")).rows[0].n,0);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where action in ('MERCHANT_SHARED_LOGIN_UPDATED','NOTIFICATION_ROUTE_UPDATED')")).rows[0].n,0);
  await h.db.exec('set role authenticated');
  await assert.rejects(h.db.query("select public.platform_save_shared_login_with_admin_notice('x',null,null,1,null,null,null,null,null,'disabled',null,null)"),/permission denied/);
  await h.db.exec('reset role');
 }finally{await h.db.close();}
});

test('AC-005: merchant shared Login plus dirty admin notice emits one atomic save and server readback',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=unified-ui',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-admin'}})};
  w.confirm=()=>true;
  let stored={id:'11111111-1111-4111-8111-111111111111',slug:'unified-ui',status:'active',version:5,
    features:{...features,booking:true},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-old'},
    moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}},
      membership:{line:{memberChannelId:'2010787602',memberLiffId:'2010787602-member'}}}};
  const calls=[];
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:stored},request:async(action,payload)=>{
    calls.push({action,payload});
    if(action==='platform.shared-login-notification.save'){
      stored={...stored,version:stored.version+2,line:{...stored.line,...payload.line},
        moduleLine:{...stored.moduleLine,booking:{...stored.moduleLine.booking,notifications:{admin:{mode:payload.notification.mode,channelId:payload.notification.messagingChannelId}}}}};
    }
    return {tenant:stored,application:{status:'approved'}};
  }});
  const shared=d.querySelector('#merchant-businessLineSharedForm');
  const admin=d.querySelector('#merchant-notification-booking-admin');
  assert.equal(admin.querySelectorAll('button[type=submit]').length,0);
  shared.elements.adminLiffId.value='2010791619-new';
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  admin.elements.messagingChannelId.value='2010123457';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  admin.elements.channelAccessToken.value='synthetic-new-notice-token-123456789';
  admin.elements.channelAccessToken.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>shared.textContent.includes('伺服器核對'));
  assert.deepEqual(calls.map(c=>c.action),['platform.shared-login-notification.save','platform.application.bootstrap']);
  assert.equal(calls[0].payload.notification.messagingChannelId,'2010123457');
  assert.equal(shared.elements.adminLiffId.value,'2010791619-new');
  assert.equal(admin.elements.channelAccessToken.value,'');
  // Explicit reload discards stale local draft, replacing it with server values.
  shared.elements.adminLiffId.value='2010791619-local-old';
  shared.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  d.querySelector('[data-business-line-shared] [data-shared-actions] button[type=button]').click();
  await until(()=>shared.elements.adminLiffId.value==='2010791619-new');
 }finally{dom.window.close();}
});
test('AC-LINE-401: multi-merchant manager atomically saves selected merchant Login and admin notice without touching another shop',async()=>{
 const h=await fixture();try{
  const bookingGrants={...features,booking:true};
  const first=await h.approve(owner,'atomic-multi-first',bookingGrants);
  const initial=await h.call({action:'platform.line.save',business:first.slug,feature:'membership',
    expectedVersion:1,requestId:crypto.randomUUID(),line,
    credentials:{channelAccessToken:'',channelSecret:''}},'manager');
  assert.equal(initial.status,200,JSON.stringify(initial.body.error));
  const one=async(name,args)=>(await h.db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') result',args)).rows[0].result;
  const secondApplication=await one('platform_submit_merchant_application',[owner,'第二間商家','atomic-multi-second',crypto.randomUUID(),null,null]);
  const second=(await one('platform_review_merchant_application',[h.root,secondApplication.id,secondApplication.version,
    'approved','',bookingGrants,crypto.randomUUID()])).tenant;
  const before=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[second.id])).rows[0];
  const payload={action:'platform.shared-login-notification.save',business:first.slug,
    expectedVersion:initial.body.data.tenant.version,requestId:crypto.randomUUID(),
    line:{adminChannelId:'2010791619',adminLiffId:'2010791619-multi-saved'},
    notification:{mode:'disabled',messagingChannelId:'',channelAccessToken:''}};
  const saved=await h.call(payload,'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body.error)+' SQL: '+String(h.rpc.lastError?.message||'none'));
  assert.equal(saved.body.data.tenant.line.adminLiffId,'2010791619-multi-saved');
  assert.equal(saved.body.data.tenant.moduleLine.booking.notifications.admin.mode,'disabled');
  const replay=await h.call(payload,'manager');
  assert.equal(replay.status,200,JSON.stringify(replay.body.error));
  assert.equal(replay.body.data.tenant.version,saved.body.data.tenant.version);
  const latest=await h.call({action:'platform.application.bootstrap',business:first.slug},'manager');
  assert.equal(latest.body.data.tenant.line.adminLiffId,'2010791619-multi-saved');
  assert.equal(latest.body.data.tenant.moduleLine.booking.notifications.admin.mode,'disabled');
  const untouched=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[second.id])).rows[0];
  assert.deepEqual(untouched,before,'a shared setting save must never alter a different approved merchant');
 }finally{await h.db.close();}
});
test('AC-LINE-402: a saved admin notification can be tested after an input change is reverted',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=saved-notice',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  const saved={id:'11111111-1111-4111-8111-111111111111',slug:'saved-notice',status:'active',version:8,
   features:{...features,booking:true},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-saved'},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}};
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-saved'}})};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:saved},
   request:async(action,payload)=>{calls.push({action,payload});return action==='platform.application.bootstrap'?{tenant:saved,application:{status:'approved'}}:{tenant:saved};}});
  const admin=d.querySelector('#merchant-notification-booking-admin');
  const testButton=admin.querySelector('button[type=button]');
  assert.equal(testButton.disabled,false,'the stored custom notice starts testable');
  admin.elements.messagingChannelId.value='2010123457';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(testButton.disabled,true,'a changed Channel cannot be tested without saving');
  admin.elements.messagingChannelId.value='2010123456';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(testButton.disabled,false,'restoring saved Channel must restore ability to test');
  testButton.click();
  await until(()=>calls.some(c=>c.action==='platform.notifications.test'));
  assert.equal(calls.filter(c=>c.action==='platform.notifications.save').length,0);
 }finally{dom.window.close();}
});

test('AC-LINE-403: the shared save button persists changed admin notice without forcing a legacy Login Channel replacement',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=legacy-login',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  let stored={id:'11111111-1111-4111-8111-111111111111',slug:'legacy-login',status:'active',version:8,
   features:{...features,booking:true},line:{adminChannelId:'2012890611',adminLiffId:'2012890611-legacy'},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2012905116'}}}}};
  // The effective admin LINE identity is pinned to the shared deployment
  // Channel; an existing merchant may still have a different historical one.
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-pinned'}})};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:stored},
   request:async(action,payload)=>{
    calls.push({action,payload});
    if(action==='platform.notifications.save'){
      stored={...stored,version:stored.version+1,moduleLine:{booking:{notifications:{admin:{mode:payload.mode,channelId:payload.messagingChannelId}}}}};
      return {tenant:stored};
    }
    if(action==='platform.application.bootstrap')return {tenant:stored,application:{status:'approved'}};
    throw Error('only a scoped notification save is authorized without replacing the Login Channel');
   }});
  const shared=d.querySelector('#merchant-businessLineSharedForm'),admin=d.querySelector('#merchant-notification-booking-admin');
  assert.equal(shared.elements.adminChannelId.value,'2012890611');
  admin.elements.messagingChannelId.value='2012905117';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  admin.elements.channelAccessToken.value='synthetic-new-admin-notice-token-123456789';
  admin.elements.channelAccessToken.dispatchEvent(new w.Event('input',{bubbles:true}));
  shared.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>calls.some(c=>c.action==='platform.notifications.save'));
  await until(()=>shared.textContent.includes('伺服器核對'));
  assert.deepEqual(calls.map(c=>c.action),['platform.notifications.save','platform.application.bootstrap']);
  assert.equal(stored.line.adminChannelId,'2012890611','legacy admin identity remains untouched');
  assert.equal(stored.line.adminLiffId,'2012890611-legacy');
  assert.equal(stored.moduleLine.booking.notifications.admin.channelId,'2012905117');
  assert.equal(admin.elements.channelAccessToken.value,'','token must be cleared after success');
  assert.equal(admin.querySelector('button[type=button]').disabled,false,'test immediately enabled after persistent save');
  d.querySelector('[data-business-line-shared] [data-shared-actions] button[type=button]').click();
  // The Login LIFF was intentionally unchanged, so its value alone is not
  // evidence that the asynchronous authoritative reload has finished.
  await until(()=>calls.filter(c=>c.action==='platform.application.bootstrap').length===2
    && shared.querySelector('[role=status]').textContent.includes('目前顯示伺服器已儲存'));
  assert.equal(shared.elements.adminLiffId.value,'2012890611-legacy');
  assert.equal(admin.elements.messagingChannelId.value,'2012905117','reload reads back the newly saved notification Channel');
 }finally{dom.window.close();}
});
test('AC-LINE-404: a scoped notice-only SQL update commits without changing a legacy merchant Login Channel',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'legacy-notice-db',{...features,booking:true});
  const original={...line,adminChannelId:'2012890611',adminLiffId:'2012890611-legacy'};
  const created=await h.call({action:'platform.line.save',business:t.slug,feature:'membership',
    expectedVersion:1,requestId:crypto.randomUUID(),line:original,
    credentials:{channelAccessToken:'',channelSecret:''}},'manager');
  assert.equal(created.status,200,JSON.stringify(created.body.error));
  const start=created.body.data.tenant.version;
  const payload={action:'platform.notifications.save',business:t.slug,feature:'booking',purpose:'admin',
    mode:'custom',messagingChannelId:'2010123456',
    channelAccessToken:'synthetic-notice-only-token-12345678',
    requestId:crypto.randomUUID(),expectedVersion:start};
  const saved=await h.call(payload,'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body.error));
  const reload=await h.call({action:'platform.application.bootstrap',business:t.slug},'manager');
  assert.equal(reload.status,200);
  assert.equal(reload.body.data.tenant.version,start+1);
  assert.equal(reload.body.data.tenant.line.adminChannelId,original.adminChannelId);
  assert.equal(reload.body.data.tenant.line.adminLiffId,original.adminLiffId);
  assert.equal(reload.body.data.tenant.moduleLine.booking.notifications.admin.channelId,'2010123456');
  const persisted=(await h.db.query(
    'select version,line_config,module_line from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(persisted.line_config.adminChannelId,original.adminChannelId);
  assert.equal(persisted.module_line.booking.notifications.admin.channelId,'2010123456');
  const repeated=await h.call(payload,'manager');
  assert.equal(repeated.status,200,JSON.stringify(repeated.body.error));
  assert.equal(repeated.body.data.tenant.version,start+1);
  assert.equal((await h.db.query(
    "select count(*)::int n from platform_private.audit_events where tenant_id=$1 and action='NOTIFICATION_ROUTE_UPDATED'",[t.id]
  )).rows[0].n,1,'the repeated notice-only request cannot duplicate the save');
 }finally{await h.db.close();}
});

test('AC-LINE-405: an unexpected owner conflict reports precise scoped guidance without changing Login',async()=>{
 const dom=new JSDOM('<nav data-line-feature-nav></nav><div data-line-feature-content></div>',{url:'https://allowed.test/admin/?business=notice-conflict',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,calls=[];
  const original={id:'11111111-1111-4111-8111-111111111111',slug:'notice-conflict',status:'active',version:4,
   features:{...features,booking:true},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2012905116'}}}}};
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-live'}})};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.body,data:{tenant:original},request:async(action,payload)=>{
   calls.push({action,payload});
   if(action==='platform.notifications.save')
    throw Object.assign(Error('此 Messaging API Channel 已綁定其他商家。'),{code:'LINE_CHANNEL_IN_USE'});
   return {tenant:original};
  }});
  const form=d.querySelector('#merchant-businessLineSharedForm');
  const admin=d.querySelector('#merchant-notification-booking-admin');
  admin.elements.messagingChannelId.value='2012685235';
  admin.elements.messagingChannelId.dispatchEvent(new w.Event('input',{bubbles:true}));
  admin.elements.channelAccessToken.value='synthetic-shared-channel-token-123456789';
  admin.elements.channelAccessToken.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.equal(form.elements.adminLiffId.value,original.line.adminLiffId);
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>d.querySelector('[data-business-line-shared] [role=status]').textContent.includes('管理員通知的純推播通道允許共用'));
  assert.deepEqual(calls.map(call=>call.action),['platform.notifications.save']);
  assert.equal(calls[0].payload.messagingChannelId,'2012685235');
  assert.equal(calls[0].payload.feature,'booking');
  assert.equal(calls[0].payload.purpose,'admin');
  assert.equal(calls[0].payload.expectedVersion,original.version);
  assert.equal(form.elements.adminLiffId.value,original.line.adminLiffId);
  assert.equal(d.querySelectorAll('[data-shared-actions] button[type=submit]').length,1);
 }finally{dom.window.close();}
});

test('AC-MERCHANT-ENTRY-001..003: merchant overview owns the single shared Login and admin notice panel',()=>{
 const dom=new JSDOM('<section id="merchantOverviewPanel"><div id="sharedDestination" data-line-shared-content></div></section><section id="merchantLineSettingsPanel"><div id="merchantSimpleLine"><nav data-line-feature-nav></nav><div data-line-feature-content></div></div></section>',{
  url:'https://allowed.test/admin/?business=overview-shop',runScripts:'outside-only'
 });
 try{
  const w=dom.window,d=w.document,root=d.querySelector('#merchantSimpleLine'),destination=d.querySelector('#sharedDestination');
  const original={id:'11111111-1111-4111-8111-111111111111',slug:'overview-shop',status:'active',version:7,
   features:{...features,booking:true},
   line:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2012905116'}}}}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root,sharedRoot:destination,data:{tenant:original},request:async()=>({tenant:original})});
  assert.equal(destination.querySelectorAll('[data-business-line-shared]').length,1,'one shared panel belongs to merchant overview');
  assert.equal(root.querySelectorAll('[data-business-line-shared]').length,0,'feature LINE panel must not duplicate shared settings');
  assert.equal(destination.querySelectorAll('[data-shared-admin-notifications]').length,1,'admin notification stays in the unified shared panel');
  const form=destination.querySelector('#merchant-businessLineSharedForm');
  const save=destination.querySelector('[data-shared-actions] button[type=submit]');
  assert.equal(save.getAttribute('form'),form.id,'out-of-form save still submits the same atomic request');
  assert.equal(destination.querySelector('#merchant-notification-booking-admin [name=channelAccessToken]').type,'password');
  w.BusinessLineSettings.mount({root,sharedRoot:destination,data:{tenant:original},request:async()=>({tenant:original})});
  assert.equal(destination.querySelectorAll('[data-business-line-shared]').length,1,'refresh must not duplicate the shared panel');
  w.BusinessLineSettings.clear();
  assert.equal(destination.querySelectorAll('[data-business-line-shared]').length,0,'switching merchant clears private settings');
 }finally{dom.window.close();}
});


test('AC-SHARED-UI-001: approved merchant can edit shared Login without feature grants',async()=>{
 const dom=new JSDOM('<section id="merchantOverviewPanel"><div id="sharedDestination"></div></section><section id="merchantLineSettingsPanel"><div id="merchantSimpleLine"><nav data-line-feature-nav></nav><div data-line-feature-content></div></div></section>',{
  url:'https://allowed.test/admin/workspace.html?business=common-only&settings=shared',runScripts:'outside-only'
 });
 try{
  const w=dom.window,d=w.document,actions=[];
  let saved={id:'11111111-1111-4111-8111-111111111111',slug:'common-only',status:'active',version:8,
   features:{membership:false,points:false,events:false,calendar:false,booking:false},
   line:{adminChannelId:'2010791619',adminLiffId:'2010791619-original'},moduleLine:{}};
  w.MemberAdminSession={get:()=>({config:{adminLiffId:'2010791619-live'}})};
  w.confirm=()=>true;
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.querySelector('#merchantSimpleLine'),sharedRoot:d.querySelector('#sharedDestination'),data:{tenant:saved},
   request:async(action,payload)=>{
    actions.push(action);
    if(action==='platform.shared-login.save')saved={...saved,line:{...saved.line,...payload.line},version:saved.version+1};
    return {tenant:saved,application:{status:'approved'}};
   }});
  const group=d.querySelector('#sharedDestination [data-business-line-shared]');
  assert.ok(group,'shared Login form must render independently of module grant');
  assert.equal(d.querySelectorAll('[data-business-line-feature]').length,0);
  assert.match(group.textContent,/尚未開放管理員通知/,'unapproved booking notification should be explained, not silently omitted');
  const form=group.querySelector('form');
  assert.ok(form);
  assert.match(group.querySelector('[data-shared-actions] button[type=submit]').textContent,/儲存商家共用登入設定/);
  form.elements.adminLiffId.value='2010791619-new';
  form.elements.adminLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert.match(group.querySelector('[role=status]').textContent,/尚未儲存/);
  w.BusinessLineSettings.mount({root:d.querySelector('#merchantSimpleLine'),sharedRoot:d.querySelector('#sharedDestination'),data:{tenant:saved},request:async(action,payload)=>{actions.push(action);if(action==='platform.shared-login.save')saved={...saved,line:{...saved.line,...payload.line},version:saved.version+1};return {tenant:saved,application:{status:'approved'}};}});
  assert.equal(form.elements.adminLiffId.value,'2010791619-new','remount does not discard a draft');
  assert.match(group.querySelector('[role=status]').textContent,/尚未儲存/,'remount does not falsely announce a saved draft');
  form.dispatchEvent(new w.Event('submit',{cancelable:true}));
  await until(()=>group.textContent.includes('已儲存並從伺服器核對'));
  assert.deepEqual(actions,['platform.shared-login.save','platform.application.bootstrap']);
  assert.equal(saved.line.adminLiffId,'2010791619-new');
 }finally{dom.window.close();}
});
