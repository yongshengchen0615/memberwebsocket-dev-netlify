const test=require('node:test'),assert=require('node:assert/strict');
const {JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const fixture=require('./business-platform-fixture.cjs');
const owner='U'+'2'.repeat(32),features={membership:true,points:true,events:false,calendar:false,booking:false,integrations:false,testing:false,usage:false};
const line={adminChannelId:'',memberChannelId:'2010787602',messagingChannelId:'2010123456',adminLiffId:'',memberLiffId:'2010787602-member',pointsLiffId:'',eventLiffId:'',calendarLiffId:'',bookingLiffId:''};
const credentials={channelAccessToken:'synthetic-access-token-123456789',channelSecret:'a'.repeat(32)};
const until=async check=>{for(let i=0;i<150;i++){if(check())return;await new Promise(r=>setTimeout(r,20));}assert.ok(check(),'UI never reached expected state');};
test('AC-302/303/304: LINE settings tab owns module forms, isolated saves, module credentials and scoped links',async()=>{
 const h=await fixture();let dom;try{
  const t=await h.approve(owner,'inline-shop',features);
  dom=new JSDOM('<section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div><section id="membersPanel"></section><section id="cardsPanel"></section><section id="eventsPanel"></section>',{url:'https://allowed.test/admin/?business=inline-shop',runScripts:'outside-only',pretendToBeVisual:true});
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
  assert.equal(shared,null,'root-owned admin Login credentials cannot appear in merchant settings');
  assert.equal(d.querySelectorAll('[data-business-line-shared]').length,0);
  const fill=(form,key,value)=>{form.elements.namedItem(key).value=value;form.elements.namedItem(key).dispatchEvent(new w.Event('input',{bubbles:true}));};
  for(const input of d.querySelectorAll('input[pattern]'))assert.doesNotThrow(()=>new RegExp(input.pattern,'v'));
  fill(member,'memberLiffId','2010787602-invalid@');assert.equal(member.elements.memberLiffId.validity.patternMismatch,true);
  fill(points,'pointsLiffId','2010787602-unsaved');
  for(const [key,value]of Object.entries({...line,...credentials})){
    if(member.elements.namedItem(key))fill(member,key,value);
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
  assert.equal(d.querySelectorAll('#businessLineSharedForm').length,0,'merchant must not edit root-owned Login/LIFF');
  assert.equal(row.line_config.adminChannelId||'', '', 'member-scoped write must never assign root Channel');
  assert.equal(row.line_config.adminLiffId||'', '', 'member-scoped write must never assign root LIFF');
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
  const now=(await h.call({action:'platform.application.bootstrap',business:t.slug},'manager')).body.data.tenant;
  assert.equal((await h.call({action:'platform.tenant.features.save',tenantId:t.id,
    features:{...features,membership:false},expectedVersion:now.version,requestId:crypto.randomUUID()})).status,200);
  w.dispatchEvent(new w.Event('focus'));
  await until(()=>d.querySelector('[data-business-line-feature="membership"]')===null);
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
  const foreign=await save({business:other.slug});assert.equal(foreign.status,403);assert.equal(foreign.body.error.code,'BUSINESS_FORBIDDEN');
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
  const forged=await h.call({action:'platform.line.save',feature:'membership',expectedVersion:1,requestId:crypto.randomUUID(),line:updated,credentials},'manager');
  assert.equal(forged.status,400,'member module cannot set root-admin Login identity');
  assert.equal(forged.body.error.code,'LINE_ADMIN_IDENTITY_IMMUTABLE');
  const saved=await h.call({action:'platform.line.save',feature:'membership',expectedVersion:1,
   requestId:crypto.randomUUID(),line,credentials},'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body.error));
  assert.equal(saved.body.data.tenant.moduleLine.membership.credentialsConfigured,true);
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
  assert.equal(d.querySelectorAll('form[id^="notification-booking-"]').length,1,'only member notification credentials are merchant-editable');
  // AC-309: LINE entry forms must not duplicate notification credentials.
  assert.equal(d.body.textContent.includes('通知帳號憑證（需要通知或 Webhook 時設定）'),false);
  for(const entry of d.querySelectorAll('[data-business-line-feature] > form')) {
    assert.equal(entry.elements.namedItem('messagingChannelId'),null);
    assert.equal(entry.elements.namedItem('channelAccessToken'),null);
    assert.equal(entry.elements.namedItem('channelSecret'),null);
  }
  assert.equal(d.body.textContent.includes('本功能通知接收用途（需要時設定）'),true);
  const bookingNotification=d.querySelector('#notification-booking-admin');
  assert.equal(bookingNotification,null,'root-owned admin notification settings must not render an editable merchant form');
  assert.ok(d.querySelector('#notification-booking-member').elements.namedItem('messagingChannelId'));
  assert.equal(d.querySelector('[data-business-line-feature="integrations"]'),null);
  assert.equal(d.querySelector('[data-business-line-feature="testing"]'),null);
  assert.equal(d.querySelector('[data-business-line-feature="usage"]'),null);
  assert.equal(d.querySelector('#businessLineSharedForm'),null,'root owns admin Login/LIFF even before first setup');
  assert.equal(d.querySelectorAll('[data-business-line-shared]').length,0);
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


const adminFeatures={...features,booking:true};
const stageRoot=(h,t,expectedVersion=t.version,overrides={})=>h.call({
 action:'platform.root.admin-line.save',tenantId:t.id,expectedVersion,
 requestId:crypto.randomUUID(),adminChannelId:'2010791619',
 notificationMode:'disabled',notificationChannelId:null,...overrides
});
const confirmRoot=(h,t,expectedVersion,adminLiffId='2010791619-admin')=>h.call({
 action:'platform.root.admin-line.confirm',tenantId:t.id,
 expectedVersion,requestId:crypto.randomUUID(),adminLiffId
});

test('AC-ROOT-LOGIN-001: root configures merchant admin Login; feature LIFF remains independently editable',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-login-single',adminFeatures);
  const member=await h.call({action:'platform.line.save',business:t.slug,feature:'membership',
   expectedVersion:1,requestId:crypto.randomUUID(),line:{...line,memberLiffId:'2010787602-member'},
   credentials:{channelAccessToken:'',channelSecret:''}},'manager');
  assert.equal(member.status,200,JSON.stringify(member.body));
  const staged=await stageRoot(h,t,2);
  assert.equal(staged.status,200,JSON.stringify(staged.body));
  const confirmed=await confirmRoot(h,t,3);
  assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  const updated=confirmed.body.data.tenant;
  assert.equal(updated.line.adminChannelId,'2010791619');
  assert.equal(updated.line.adminLiffId,'2010791619-admin');
  assert.equal(updated.moduleLine.membership.line.memberLiffId,'2010787602-member');
  assert.equal(updated.moduleLine.membership.line.adminLiffId,'2010791619-admin');
  assert.equal(JSON.stringify(updated).includes('channelAccessToken'),false);
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-002: merchant cannot call root-owned shared Login or admin notification routes',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-owned-deny',adminFeatures);
  const actions=[
   {action:'platform.shared-login.save',line:{adminChannelId:'2010791619',adminLiffId:'2010791619-forged'}},
   {action:'platform.shared-login-notification.save',line:{adminChannelId:'2010791619',adminLiffId:'2010791619-forged'}},
   {action:'platform.assigned-liff.confirm',adminLiffId:'2010791619-forged'},
   {action:'platform.notifications.save',feature:'booking',purpose:'admin',mode:'disabled'},
   {action:'platform.notification-recipient.config.save',loginChannelId:'2010791619',loginLiffId:'2010791619-forged'}
  ];
  for(const action of actions){
   const response=await h.call({...action,business:t.slug,expectedVersion:1,requestId:crypto.randomUUID()},'manager');
   assert.equal(response.status,403,JSON.stringify(response.body));
   assert.equal(response.body.error.code,'PLATFORM_ROOT_LINE_MANAGED');
  }
  const persisted=(await h.db.query('select version,line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(persisted.version,1);
  assert.deepEqual(persisted.line_config,{});
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-003: root stage request replays idempotently without duplicating audits',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-stage-replay',adminFeatures),requestId=crypto.randomUUID();
  const payload={action:'platform.root.admin-line.save',tenantId:t.id,
   expectedVersion:1,requestId,adminChannelId:'2010791619',
   notificationMode:'disabled',notificationChannelId:null};
  const first=await h.call(payload),second=await h.call(payload);
  assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(second.status,200,JSON.stringify(second.body));
  assert.equal(first.body.data.tenant.version,second.body.data.tenant.version);
  assert.equal((await h.db.query('select version from platform_private.tenants where id=$1',[t.id])).rows[0].version,2);
  const altered=await h.call({...payload,adminChannelId:'2010791620'});
  assert.equal(altered.status,409);
  assert.equal(altered.body.error.code,'PLATFORM_REQUEST_CONFLICT');
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-004: malformed or mismatched LIFF cannot activate a staged Login Channel',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-liff-match',adminFeatures);
  const staged=await stageRoot(h,t);assert.equal(staged.status,200,JSON.stringify(staged.body));
  const wrong=await confirmRoot(h,t,2,'2999999999-foreign');
  assert.notEqual(wrong.status,200);
  const invalid=await confirmRoot(h,t,2,'2010791619-invalid@');
  assert.equal(invalid.status,400);
  assert.equal((await h.db.query('select version from platform_private.tenants where id=$1',[t.id])).rows[0].version,2);
  assert.equal((await h.db.query('select line_config from platform_private.tenants where id=$1',[t.id])).rows[0].line_config.adminLiffId||'','');
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-005: root confirmation replays by requestId but changing the same request is rejected',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-confirm-replay',adminFeatures);
  assert.equal((await stageRoot(h,t)).status,200);
  const requestId=crypto.randomUUID(),payload={action:'platform.root.admin-line.confirm',
   tenantId:t.id,expectedVersion:2,requestId,adminLiffId:'2010791619-confirmed'};
  const first=await h.call(payload),again=await h.call(payload);
  assert.equal(first.status,200,JSON.stringify(first.body));assert.equal(again.status,200);
  assert.equal(first.body.data.tenant.version,again.body.data.tenant.version);
  const forged=await h.call({...payload,adminLiffId:'2010791619-changed'});
  assert.equal(forged.status,409);
  assert.equal((await h.db.query("select count(*)::int n from platform_private.audit_events where tenant_id=$1 and action='ROOT_ADMIN_LIFF_CONFIRMED'",[t.id])).rows[0].n,1);
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-006: root cannot overwrite a different tenant when configuring merchant A',async()=>{
 const h=await fixture();try{
  const a=await h.approve(owner,'root-tenant-a',adminFeatures);
  const b=await h.approve(owner,'root-tenant-b',adminFeatures);
  const before=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[b.id])).rows[0];
  const stage=await stageRoot(h,a);assert.equal(stage.status,200,JSON.stringify(stage.body));
  const confirmed=await confirmRoot(h,a,2);assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
  const after=(await h.db.query('select version,line_config,module_line from platform_private.tenants where id=$1',[b.id])).rows[0];
  assert.deepEqual(after,before);
  assert.equal((await h.db.query('select line_config from platform_private.tenants where id=$1',[a.id])).rows[0].line_config.adminLiffId,'2010791619-admin');
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-007: merchant member LIFF change cannot modify an already assigned admin Login',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-member-isolated',adminFeatures);
  assert.equal((await stageRoot(h,t)).status,200);
  assert.equal((await confirmRoot(h,t,2)).status,200);
  const saved=await h.call({action:'platform.line.save',business:t.slug,feature:'membership',
   expectedVersion:3,requestId:crypto.randomUUID(),
   line:{memberChannelId:'2010787602',messagingChannelId:'',memberLiffId:'2010787602-member'},
   credentials:{channelAccessToken:'',channelSecret:''}},'manager');
  assert.equal(saved.status,200,JSON.stringify(saved.body));
  const row=(await h.db.query('select line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(row.line_config.adminChannelId,'2010791619');
  assert.equal(row.line_config.adminLiffId,'2010791619-admin');
 }finally{await h.db.close();}
});

test('AC-ROOT-LOGIN-008: root stage does not change active Login until explicitly confirmed',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-staged-login',adminFeatures);
  const stage=await stageRoot(h,t);
  assert.equal(stage.status,200,JSON.stringify(stage.body));
  const before=(await h.db.query('select line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(before.line_config.adminLiffId||'','');
  const confirm=await confirmRoot(h,t,2,'2010791619-new-entry');
  assert.equal(confirm.status,200);
  const after=(await h.db.query('select line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.equal(after.line_config.adminLiffId,'2010791619-new-entry');
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTICE-001: only root may configure admin notification Channel; no raw Token readback',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-notice-credential',adminFeatures);
  const secret='synthetic-root-admin-notice-token-123456789';
  const result=await stageRoot(h,t,1,{
   notificationMode:'custom',notificationChannelId:'2010123456',channelAccessToken:secret
  });
  assert.equal(result.status,200,JSON.stringify(result.body));
  assert.equal(result.body.data.tenant.moduleLine.booking.notifications.admin.mode,'custom');
  const read=await h.call({action:'platform.root.admin-line.assignments'});
  assert.equal(read.status,200,JSON.stringify(read.body));
  assert.ok(Array.isArray(read.body.data.assignments),'root assignments must preserve the PostgREST list shape');
  assert.ok(Array.isArray(read.body.data.recipientLogins),'recipient LIFF assignments must preserve the PostgREST list shape');
  assert.ok(read.body.data.assignments.some(item=>item.tenant_id===t.id));
  assert.doesNotMatch(JSON.stringify(read.body),/synthetic-root-admin-notice-token/);
  assert.doesNotMatch(JSON.stringify(result.body),/synthetic-root-admin-notice-token/);
  const denied=await h.call({action:'platform.notifications.save',business:t.slug,
   feature:'booking',purpose:'admin',expectedVersion:2,mode:'disabled',
   requestId:crypto.randomUUID()},'manager');
  assert.equal(denied.status,403);
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTICE-002: disabled admin notification prevents unapproved or unbound tests',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-notice-disabled',adminFeatures);
  assert.equal((await stageRoot(h,t)).status,200);
  assert.equal((await confirmRoot(h,t,2)).status,200);
  const response=await h.call({action:'platform.notification-recipient.test',business:t.slug,
   expectedVersion:3,requestId:crypto.randomUUID()},'manager');
  assert.notEqual(response.status,200);
  assert.equal(response.body.error.code,'NOTIFICATION_NOT_CONFIGURED');
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTICE-003: root recipient-login LIFF must be tied to its own Login Channel',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-recipient-pair',adminFeatures);
  const stage=await stageRoot(h,t,1,{
   notificationMode:'custom',notificationChannelId:'2010123456',
   channelAccessToken:'synthetic-root-paired-token-123456789'});
  assert.equal(stage.status,200,JSON.stringify(stage.body));
  const confirm=await confirmRoot(h,t,2);assert.equal(confirm.status,200);
  const bad=await h.call({action:'platform.root.notification-recipient.save',
   tenantId:t.id,expectedVersion:3,requestId:crypto.randomUUID(),
   loginChannelId:'2010791619',loginLiffId:'2999999999-bad'});
  assert.equal(bad.status,400);
  const good=await h.call({action:'platform.root.notification-recipient.save',
   tenantId:t.id,expectedVersion:3,requestId:crypto.randomUUID(),
   loginChannelId:'2010791619',loginLiffId:'2010791619-recipient'});
  assert.equal(good.status,200,JSON.stringify(good.body));
  const row=(await h.db.query('select login_channel_id,login_liff_id from platform_private.merchant_notification_login where tenant_id=$1',[t.id])).rows[0];
  assert.equal(row.login_liff_id,'2010791619-recipient');
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTICE-004: rotating recipient-login invalidates its own old bindings, no other shop',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-recipient-rotation',adminFeatures),other=await h.approve(owner,'root-recipient-neighbor',adminFeatures);
  assert.equal((await stageRoot(h,t,1,{notificationMode:'custom',notificationChannelId:'2010123456',
   channelAccessToken:'synthetic-root-rotation-token-123456789'})).status,200);
  assert.equal((await confirmRoot(h,t,2)).status,200);
  const save=async(version,liff)=>h.call({action:'platform.root.notification-recipient.save',
   tenantId:t.id,expectedVersion:version,requestId:crypto.randomUUID(),
   loginChannelId:'2010791619',loginLiffId:liff});
  assert.equal((await save(3,'2010791619-one')).status,200);
  const uid='U'+'9'.repeat(32);
  await h.db.query("insert into platform_private.merchant_notification_recipients(tenant_id,login_line_user_id,messaging_channel_id,notification_line_user_id)values($1,$2,$3,$4)",[t.id,owner,'2010123456',uid]);
  assert.equal((await save(4,'2010791619-two')).status,200);
  assert.equal((await h.db.query('select status from platform_private.merchant_notification_recipients where tenant_id=$1',[t.id])).rows[0].status,'revoked');
  assert.equal((await h.db.query('select count(*)::int n from platform_private.merchant_notification_recipients where tenant_id=$1',[other.id])).rows[0].n,0);
 }finally{await h.db.close();}
});

test('AC-ROOT-NOTICE-005: root notification config rejects stale versions without updating Login or audit',async()=>{
 const h=await fixture();try{
  const t=await h.approve(owner,'root-notice-stale',adminFeatures);
  const stage=await stageRoot(h,t);assert.equal(stage.status,200);
  const before=(await h.db.query('select version,line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  const stale=await stageRoot(h,t,1);
  assert.equal(stale.status,409);
  const after=(await h.db.query('select version,line_config from platform_private.tenants where id=$1',[t.id])).rows[0];
  assert.deepEqual(after,before);
 }finally{await h.db.close();}
});

test('AC-ROOT-UI-001: merchant overview renders only personal recipient binding/test, no root credential editor',async()=>{
 const dom=new JSDOM('<section id="merchantOverviewPanel"><div id="sharedDestination" data-line-shared-content></div></section><section id="merchantLineSettingsPanel"><div id="merchantSimpleLine"><nav data-line-feature-nav></nav><div data-line-feature-content></div></div></section>',{
  url:'https://allowed.test/admin/?business=root-only-ui',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document,root=d.querySelector('#merchantSimpleLine'),destination=d.querySelector('#sharedDestination');
  const t={id:'11111111-1111-4111-8111-111111111111',slug:'root-only-ui',status:'active',version:7,
   features:{...features,booking:true},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-root'},
   moduleLine:{booking:{line:{},notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root,sharedRoot:destination,data:{tenant:t},
   request:async()=>({configured:false,bound:false})});
  assert.equal(destination.querySelectorAll('form[data-business-line-shared]').length,0);
  assert.equal(destination.querySelector('[data-business-line-shared]'),null);
  assert.equal(destination.querySelector('[data-merchant-admin-self-notice]')!==null,true);
  assert.equal(destination.querySelectorAll('input[name=adminLiffId], input[name=channelAccessToken]').length,0);
  assert.equal(destination.querySelectorAll('[data-self-notice-test]').length,1);
  w.BusinessLineSettings.mount({root,sharedRoot:destination,data:{tenant:t},
   request:async()=>({configured:false,bound:false})});
  assert.equal(destination.querySelectorAll('[data-merchant-admin-self-notice]').length,1);
  w.BusinessLineSettings.clear();
  assert.equal(destination.querySelectorAll('[data-merchant-admin-self-notice]').length,0);
 }finally{dom.window.close();}
});

test('AC-ROOT-UI-002: merchants without booking grant have no admin notification edit or send ability',()=>{
 const dom=new JSDOM('<section id="root"><nav data-line-feature-nav></nav><div data-line-feature-content></div></section>',{
  url:'https://allowed.test/admin/?business=ungranted',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  const t={id:'11111111-1111-4111-8111-111111111111',slug:'ungranted',status:'active',version:5,
   features:{...features,booking:false},line:{},moduleLine:{}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.querySelector('#root'),data:{tenant:t},request:async()=>({})});
  const testButton=d.querySelector('[data-self-notice-test]');
  assert.ok(testButton);
  assert.equal(testButton.disabled,true);
  assert.equal(d.querySelector('#merchant-businessLineSharedForm'),null);
  assert.equal(d.querySelector('#merchant-notification-booking-admin'),null);
 }finally{dom.window.close();}
});

test('AC-ROOT-UI-003: no notification Channel or admin credentials may be edited in feature forms',()=>{
 const dom=new JSDOM('<section id="root"><nav data-line-feature-nav></nav><div data-line-feature-content></div></section>',{
  url:'https://allowed.test/admin/?business=feature-only',runScripts:'outside-only'});
 try{
  const w=dom.window,d=w.document;
  const t={id:'11111111-1111-4111-8111-111111111111',slug:'feature-only',status:'active',version:4,
   features:{...adminFeatures},line:{adminChannelId:'2010791619',adminLiffId:'2010791619-root'},
   moduleLine:{booking:{line:{},notifications:{admin:{mode:'disabled'}}}}};
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  w.BusinessLineSettings.mount({root:d.querySelector('#root'),data:{tenant:t},request:async()=>({})});
  assert.equal(d.querySelector('#merchant-notification-booking-admin'),null);
  assert.equal(d.querySelector('#merchant-businessLineSharedForm'),null);
  assert.ok(d.querySelector('[data-business-line-feature="membership"]'));
  assert.ok(d.querySelector('[data-business-line-feature="booking"]'));
  assert.ok(d.querySelector('#merchant-notification-booking-member'));
 }finally{dom.window.close();}
});

test('AC-LINE-OPERATOR-001: approved staff without independent LINE access sees a useful notice, not editable credentials',async()=>{
 const dom=new JSDOM('<div id="businessWorkspaceStatus"></div><section id="lineSettingsPanel"><nav id="businessLineFeatureNav"></nav><div id="businessLineFeatureContent"></div><p id="businessLineLoadStatus" role="status"></p></section>',{url:'https://allowed.test/admin/?business=operator-shop',runScripts:'outside-only'});
 const w=dom.window,d=w.document;
 try{
  w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:'operator-shop',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'},idToken:'operator'})};
  let requests=0;let owner=false;
  w.fetch=async(url,options)=>{
   assert.equal(JSON.parse(options.body).action,'platform.settings.access');
   requests++;
   return Response.json({ok:true,data:{tenant:{id:'operator-test',slug:'operator-shop',status:'active',version:3},owner,permissions:{memberLineSettings:false,clientPageTitle:false}}});
  };
  w.eval(fs.readFileSync(path.join(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  await w.BusinessLineSettings.apply({features,business:{slug:'operator-shop'}});
  assert.equal(requests,1);
  assert.match(d.getElementById('businessLineLoadStatus').textContent,/尚未取得會員端 LINE 設定權限/);
  assert.equal(d.querySelector('#businessWorkspaceStatus [role=alert]'),null,'error belongs to settings, not an unrelated tab');
  assert.equal(d.querySelectorAll('#lineSettingsPanel form').length,0);
  assert.equal(d.querySelector('[data-personal-admin-notice-link]'),null);
  w.BusinessLineSettings.clear();owner=true;
  await w.BusinessLineSettings.apply({features,business:{slug:'operator-shop'}});
  assert.equal(d.querySelectorAll('#lineSettingsPanel form').length,0,'owner cannot edit LINE while own grant is off');
  const shortcut=d.querySelector('#businessWorkspaceStatus [data-personal-admin-notice-link]');
  assert.equal(shortcut.getAttribute('href'),'/admin/?settings=shared&merchant=operator-shop');
  assert.equal(shortcut.dataset.businessSwitch,'true');
 }finally{dom.window.close();}
});
