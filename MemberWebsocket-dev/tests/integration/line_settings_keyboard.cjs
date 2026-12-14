const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
test('AC-LINE-UX-007: arrow and Home/End keys follow granted modules, keep drafts and focus',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only'}),w=dom.window;
 try{
  w.AbortSignal=AbortSignal;w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
  const features={membership:true,points:true,booking:false};
  w.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{owner:true,permissions:{memberLineSettings:true},
    tenant:{slug:'synthetic',status:'active',version:1,features,line:{},moduleLine:{}}}})});
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  await w.BusinessLineSettings.apply({features});
  const d=w.document,first=d.querySelector('#businessLineFeatureTab-membership'),last=d.querySelector('#businessLineFeatureTab-points');
  const draft=d.querySelector('#businessLine-membership input');draft.value='2010123456-draft';draft.dispatchEvent(new w.Event('input',{bubbles:true}));
  first.focus();first.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
  assert.equal(d.activeElement,last);assert.equal(last.getAttribute('aria-selected'),'true');assert.equal(first.tabIndex,-1);assert.equal(d.querySelector('#businessLineSection-points').hidden,false);
  last.dispatchEvent(new w.KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));assert.equal(d.activeElement,first);assert.equal(draft.value,'2010123456-draft');
  first.dispatchEvent(new w.KeyboardEvent('keydown',{key:'End',bubbles:true,cancelable:true}));assert.equal(d.activeElement,last);
  await w.BusinessLineSettings.apply({features:{membership:true,points:false,booking:false}});
  assert.equal(d.querySelector('#businessLineFeatureTab-points'),null);assert.equal(d.querySelector('#businessLineFeatureTab-booking'),null);
  const remaining=d.querySelector('[role=tab]');remaining.focus();remaining.dispatchEvent(new w.KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}));assert.equal(d.activeElement,remaining);assert.equal(remaining.tabIndex,0);
 }finally{w.close();}
});

test('AC-FD-SYNC-003: a strictly newer server version may re-enable approved modules',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{
   url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only',pretendToBeVisual:true
 }),w=dom.window;
 try{
   w.AbortSignal=AbortSignal;
   w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
   const features={membership:true,points:false,booking:false};
   let version=1,remoteFeatures={...features};
   w.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{
     owner:true,permissions:{memberLineSettings:true},
     tenant:{slug:'synthetic',status:'active',version,features:remoteFeatures,line:{},moduleLine:{}}
   }})});
   w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
   await w.BusinessLineSettings.apply({features});
   assert.equal(w.document.querySelector('#businessLineFeatureTab-points'),null);
   // Root approval changes the authoritative tenant version.
   version=2;remoteFeatures={...features,points:true};
   w.dispatchEvent(new w.Event('focus'));
   for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
   assert.ok(w.document.querySelector('#businessLineFeatureTab-points'),
     'new server version must unlock a newly authorized module without re-login');
   // A subsequently revoked grant must remain revoked when a stale server
   // response reports the same version.
   await w.BusinessLineSettings.apply({features:{...remoteFeatures,points:false},business:{slug:'synthetic'}});
   w.dispatchEvent(new w.Event('focus'));
   for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
   assert.equal(w.document.querySelector('#businessLineFeatureTab-points'),null,
     'same-version old response must never undo local revocation');
 }finally{w.close();}
});


test('AC-SETTINGS-GRANT-004: delegated settings do not inherit or rewrite the operator’s operational grants',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{
  url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only',pretendToBeVisual:true
 }),w=dom.window;
 try{
  w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
  let permitted=true;
  w.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{owner:false,permissions:{memberLineSettings:permitted},
    tenant:{slug:'synthetic',status:'active',version:3,features:{membership:true,points:true},line:{},moduleLine:{}}}})});
  w.BusinessWorkspace={apply:()=>assert.fail('LINE settings must not rewrite operational grants')};
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  const operational={membership:true,points:false};
  await w.BusinessLineSettings.apply({features:operational,business:{slug:'synthetic'}});
  assert.ok(w.document.querySelector('#businessLineFeatureTab-points'),'explicit merchant settings grant permits enabled module');
  await w.BusinessLineSettings.apply({features:operational,business:{slug:'synthetic'}});
  assert.ok(w.document.querySelector('#businessLineFeatureTab-points'),'runtime subset does not narrow independent settings');
  permitted=false;w.dispatchEvent(new w.Event('focus'));
  for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(w.document.querySelector('#businessLineFeatureTab-points'),null,'same tenant version does not prevent actual ACL revocation');
 }finally{w.close();}
});

test('AC-SETTINGS-GRANT-007: same-version owner ACL regrant restores only independently enabled features',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{
  url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only',pretendToBeVisual:true
 }),w=dom.window;
 try{
  w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
  const all={membership:true,points:true};let permitted=false,version=4;
  const visible=[];
  w.BusinessWorkspace={setLineSettingsAccess:(_slug,allowed)=>visible.push(allowed)};
  w.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{owner:true,permissions:{memberLineSettings:permitted},
    tenant:{slug:'synthetic',status:'active',version,...(permitted?{features:all,line:{},moduleLine:{}}:{})}}})});
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  const tab=feature=>w.document.querySelector('#businessLineFeatureTab-'+feature);
  const refresh=async()=>{w.dispatchEvent(new w.Event('focus'));for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
  await w.BusinessLineSettings.apply({features:all,business:{slug:'synthetic'}});
  assert.equal(tab('membership'),null);assert.equal(visible.at(-1),false);
  permitted=true;await refresh();
  assert.ok(tab('membership'));assert.ok(tab('points'));assert.equal(visible.at(-1),true,'initially disabled owner opens the tab after a same-version grant');
  await w.BusinessLineSettings.apply({features:{membership:true,points:false},business:{slug:'synthetic'}});
  assert.equal(tab('points'),null,'previous tenant-feature revocation is observed at version 4');
  permitted=false;await refresh();
  assert.equal(tab('membership'),null);assert.equal(visible.at(-1),false);
  permitted=true;await refresh();
  assert.ok(tab('membership'),'settings ACL regrant restores the still-approved module at unchanged tenant version');
  assert.equal(tab('points'),null,'regrant does not restore a previously removed feature from a same-version snapshot');
  version=5;await refresh();
  assert.ok(tab('points'),'a strictly fresher tenant snapshot can re-enable the feature');
 }finally{w.close();}
});

test('AC-SETTINGS-GRANT-008: mounted owner editor supports initially disabled and unchanged-version grants',()=>{
 const dom=new JSDOM('<section id="setup"><nav data-line-feature-nav></nav><div data-line-feature-content></div></section>',
  {url:'https://fixture.test/admin/workspace.html?business=synthetic',runScripts:'outside-only'}),w=dom.window;
 try{
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  const root=w.document.querySelector('#setup');
  const checked=()=>root.querySelector('[data-business-line-feature=membership]');
  const settings=(allowed,slug='synthetic',version=7)=>({id:slug,slug,status:'active',version,
   settingsPermissions:{memberLineSettings:allowed},features:{membership:true},line:{},moduleLine:{}});
  const mount=data=>w.BusinessLineSettings.mount({root,request:async()=>assert.fail('mount uses authorized server data'),data:{tenant:data}});
  mount(settings(false));assert.equal(checked(),null);
  mount(settings(true));assert.ok(checked());
  mount(settings(false));assert.equal(checked(),null);
  mount(settings(true));assert.ok(checked(),'same tenant version permits restoring the independently granted editor');
  mount(settings(false,'another-merchant'));assert.equal(checked(),null,'one merchant’s grant never leaks to the next merchant');
 }finally{w.close();}
});

test('owner operational snapshot cannot hide authorized technician LINE settings by omitting the merchant flag',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div>',{
  url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only',pretendToBeVisual:true
 }),w=dom.window;
 try{
  const {operatorFeatureScope}=await import('../../supabase/functions/_shared/merchant-operator-policy.mjs');
  w.AbortSignal=AbortSignal;
  w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
  let remote={booking:true,technician:true},version=4;
  w.fetch=async()=>({ok:true,json:async()=>({ok:true,data:{owner:true,permissions:{memberLineSettings:true},
   tenant:{slug:'synthetic',status:'active',version,features:remote,line:{},moduleLine:{}}}})});
  let reads=0,disposals=0;
  w.TechnicianPortalAdmin={mount:()=>({load:()=>reads++,dispose:()=>disposals++})};
  w.eval(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8'));
  const apply=features=>w.BusinessLineSettings.apply({features,business:{slug:'synthetic'}});
  const tab=()=>w.document.querySelector('#businessLineFeatureTab-technician');
  const refresh=async()=>{w.dispatchEvent(new w.Event('focus'));for(let i=0;i<5;i++)await new Promise(resolve=>setImmediate(resolve));};
  const runtime=()=>operatorFeatureScope(remote,{booking:true});
  await apply(runtime());
  assert.ok(tab());assert.equal(reads,0,'technician settings are still lazy');
  tab().click();
  assert.ok(reads>0);
  await apply(runtime()); // projection intentionally omits the positive merchant flag
  assert.ok(tab(),'omitted technician flag is not a revocation');
  assert.equal(disposals,0);
  await apply(operatorFeatureScope({booking:true,technician:false},{booking:true}));
  assert.equal(tab(),null);assert.equal(disposals,1);
  await refresh();
  assert.equal(tab(),null,'stale same-version authorization must not undo an explicit disable');
  version++;await refresh();
  assert.ok(tab(),'fresh authoritative enable restores the tab');
  remote={booking:true};version++;await refresh();
  assert.ok(tab(),'legacy merchant with implicit technician enablement');
  await apply(operatorFeatureScope({booking:true,technician:false},{booking:true}));
  assert.equal(tab(),null,'explicit disable closes an implicitly enabled legacy tab');
  await refresh();
  assert.equal(tab(),null,'same-version omission cannot clear an explicit disable');
  version++;await refresh();
  assert.ok(tab());
  await apply({booking:false});
  assert.equal(tab(),null,'booking revocation still closes technician LINE');
 }finally{w.close();}
});
