const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {fixture}=require('../integration/platform-fixture.cjs');
const root=path.resolve(__dirname,'../..');
let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const file=path.resolve(root,'.'+(pathname.endsWith('/')?pathname+'index.html':pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/json'});res.end(fs.readFileSync(file));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
async function setup(page,token='root',{loseFirstSave=false,loseFirstLineSave=false,platformLiffId='2012065297-VunxFBj8',inClient=true,loggedIn=true,rootLoginReturn=true,entry='platform',manualGrant=true}={}) {
 const h=await fixture(1,manualGrant);h.allowedOrigins.add(base);let lost=false;const errors=[],requestActions=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 if(rootLoginReturn&&token==='root')await page.addInitScript(()=>{
  // Simulate a genuine LINE return for the pre-existing root-control cases.
  sessionStorage.setItem('platform-line-login-return-v1',String(Date.now()));
 });
 await page.route('**/config.json',route=>route.fulfill({json:{brandName:'QA Platform',supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',productizedAdmin:true,platformLiffId}}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`window.loginCalls=[];window.logoutCalls=0;window.liff={init:async options=>{window.initializedLiffId=options.liffId;},isInClient:()=>${inClient},isLoggedIn:()=>${loggedIn}||sessionStorage.getItem('qaLoggedIn')==='1',login:(...args)=>{window.loginCalls.push(args);},logout:()=>{window.logoutCalls+=1;sessionStorage.setItem('qaRootLogoutCount',String(Number(sessionStorage.getItem('qaRootLogoutCount')||'0')+1));},getIDToken:()=>${JSON.stringify(token)}};`}));
 // A legacy Leaflet map can request OpenStreetMap tiles even while the admin
 // workspace is hidden. Unavailable remote images must not block goto(load)
 // or make the application/authorization E2E depend on a third-party CDN.
 await page.route('https://*.tile.openstreetmap.org/**',route=>route.fulfill({
  status:200,contentType:'image/png',
  body:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==','base64')
 }));
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
  const method=route.request().method();
  const input=method==='POST'?route.request().postDataJSON():null;
  if(input?.action)requestActions.push(input.action);
  const headers=new Headers(route.request().headers());headers.set('Origin',base);
  const response=await h.handler(new Request(route.request().url(),{method,headers,...(method==='POST'?{body:JSON.stringify(input)}:{})}));
  if(loseFirstSave&&!lost&&input?.action==='platform.tenant.features.save'){lost=true;return route.abort('failed');}
  if(loseFirstLineSave&&!lost&&input?.action==='platform.line.save'){lost=true;return route.abort('failed');}
  await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
 });
 await page.goto(base+(entry==='admin'?'/admin/':'/platform/'));return {...h,errors,requestActions};
}

async function submitMerchantApplication(page,name='測試商家',slug='ui-manual-review') {
 await expect(page.locator('#applicationForm')).toBeVisible();
 await page.locator('#applicationForm [name="businessName"]').fill(name);
 await page.locator('#applicationForm [name="slug"]').fill(slug);
 await page.locator('#submitApplication').click();
 await expect(page.locator('#applicationProgress')).toContainText('等待總管理員審核');
}
test('PLATFORM_APPLICANT_ROOT_GRANTS — review applicant, grant features only, preserve merchant LINE ownership',async({page},info)=>{
 const h=await setup(page);try{
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.getByRole('button',{name:'新增商家管理員'})).toBeHidden();
  const submitted=await h.call({action:'platform.application.submit',businessName:'申請商家 A',slug:'merchant-a'},'manager');
  expect(submitted.status).toBe(200);
  await page.reload();
  await expect(page.locator('#applicationList .tenant-card')).toContainText('管理員：名稱待確認');
  await expect(page.locator('#applicationList .tenant-card')).toContainText('LINE User ID：U');
  await page.getByRole('button',{name:'審核與選擇功能'}).click();
  await page.locator('[data-approve-feature="membership"]').check();
  await page.locator('[data-approve-feature="booking"]').check();
  await page.getByRole('button',{name:'審核通過'}).click();
  await expect(page.locator('#tenantList .tenant-card')).toContainText('申請商家 A');
  await expect(page.locator('#tenantList .tenant-card')).toContainText('管理員：名稱待確認');
  await expect(page.locator('#tenantList .tenant-card')).toContainText('LINE User ID：U');
  const before=(await h.db.query('select * from platform_private.tenants')).rows[0];
  expect(before.credentials_configured).toBe(false);
  await page.getByRole('button',{name:'調整開放功能'}).click();
  // Technician permission is a separate merchant switch; old and retired
  // products keep their original compatibility and visibility.
  for(const [key,label] of Object.entries({membership:'會員卡',points:'集點卡',events:'活動票券',calendar:'會員活動',booking:'預約',technician:'技師'}))
    await expect(page.locator('#grantFeatures [data-grant-feature="'+key+'"]')).toHaveAccessibleName(label);
  await expect(page.locator('#grantFeatures [data-grant-feature]')).toHaveCount(7);
  await expect(page.locator('#grantFeatures [data-grant-feature="integrations"], #grantFeatures [data-grant-feature="testing"], #grantFeatures [data-grant-feature="usage"]')).toHaveCount(0);
  const technician=page.locator('[data-grant-feature="technician"]');
  await expect(technician).not.toBeChecked();
  await technician.check();
  await page.getByRole('button',{name:'儲存功能授權'}).click();
  await expect(page.locator('#grantDialog')).toBeHidden();
  expect((await h.db.query('select features from platform_private.tenants')).rows[0].features)
    .toMatchObject({booking:true,technician:true});
  await page.getByRole('button',{name:'調整開放功能'}).click();
  await expect(technician).toBeChecked();
  await technician.uncheck();
  await page.locator('[data-grant-feature="booking"]').uncheck();
  await page.getByRole('button',{name:'儲存功能授權'}).click();
  await expect(page.locator('#grantDialog')).toBeHidden();
  const after=(await h.db.query('select * from platform_private.tenants')).rows[0];
  expect(after.features.membership).toBe(true);expect(after.features.booking).toBe(false);
  expect(after.features.technician).toBe(false);expect(Object.keys(after.features)).toHaveLength(9);
  expect(after.features.testing).toBe(false);expect(after.features.usage).toBe(false);
  expect(after.line_config).toEqual(before.line_config);
  expect(after.credentials_configured).toBe(false);
  expect(after.status).toBe('pending_provisioning');expect(after.version).toBe(3);
  expect(h.errors).toEqual([]);
  await info.attach('platform-root-grants',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});
test('ONBOARDING_GUIDE — exact LINE sources, saved checklist, responsible next step and no unusable links on mobile',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});const h=await setup(page,'manager',{entry:'admin'});try{
  await submitMerchantApplication(page);
  await expect(page.locator('#onboardingJourney')).toContainText('送出申請');
  await expect(page.locator('#unifiedPortalNav [data-portal-entry="member"]')).toBeHidden();
  await expect(page.locator('#applicationNextStep')).toContainText('總管理員');
  const app=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const features=Object.fromEntries(Object.keys(h.tenant.features).map(k=>[k,['membership','booking'].includes(k)]));
  expect((await h.call({action:'platform.application.approve',applicationId:app.id,features,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.locator('#refreshApplication').click();await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await page.locator('#merchantSetupGuide summary').click();
  await expect(page.locator('#merchantSetupGuide')).toContainText('Basic settings');
  await expect(page.locator('#merchantSetupGuide')).toContainText('Endpoint URL');
  await expect(page.locator('#merchantSetupGuide')).toContainText('重新發行會讓原 token 失效');
  await expect(page.locator('#merchantLineForm [name="adminChannelId"]')).toHaveAttribute('aria-describedby','lineHelp-adminChannelId');
  await expect(page.locator('#merchantChecklist')).toContainText('尚缺：會員卡 LIFF ID');
  await page.locator('[data-setup-feature="booking"]').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  await page.locator('#merchantLineForm [name="bookingLiffId"]').fill(h.tenant.line.bookingLiffId);
  await page.locator('#saveMerchantLine').click();
  await expect(page.locator('[data-merchant-panel="shared"]')).toBeVisible();
  await expect(page.locator('#merchantMessage')).toContainText('請先完成');
  for(const k of ['adminChannelId','memberChannelId','messagingChannelId','adminLiffId'])await page.locator('#merchantLineForm [name="'+k+'"]').fill(h.tenant.line[k]);
  for(const [k,v] of Object.entries(h.tenant.credentials))await page.locator('#merchantLineForm [name="'+k+'"]').fill(v);
  await page.locator('#saveMerchantLine').click();await expect(page.locator('#merchantMessage')).toContainText('管理端登入由總管理員設定');
  const denied=(await h.db.query('select line_config,credentials_configured,version from platform_private.tenants')).rows[0];
  expect(denied.line_config).toEqual({});expect(denied.credentials_configured).toBe(false);expect(denied.version).toBe(1);
  await page.locator('#merchantOverviewTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeHidden();
  await expect(page.locator('#merchantLaunchMessage')).toContainText('由總管理員設定');
  await expect(page.locator('#merchantLaunchStatus')).toHaveAttribute('data-ready','false');
  await expect(page.getByRole('button',{name:'用戶端尚未開放',exact:true})).toBeDisabled();
  expect(await page.locator('#merchantLaunchStatus a').count()).toBe(0);
  await page.locator('#copySetupSummary').click();await expect(page.locator('#copySetupMessage')).toContainText('已複製');
  const copied=await page.evaluate(()=>navigator.clipboard.readText());
  expect(copied).toContain('尚未開放');expect(copied).not.toContain(h.tenant.credentials.channelAccessToken);expect(copied).not.toContain(h.tenant.credentials.channelSecret);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(h.errors).toEqual([]);
  await info.attach('onboarding-mobile',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});
test('ONBOARDING_DRAFT — refresh preserves edited secrets; newer settings require explicit reload; revoked access discards draft',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await submitMerchantApplication(page);
  await expect(page.locator('#applicationProgress')).toBeVisible();
  const app=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const features=Object.fromEntries(Object.keys(h.tenant.features).map(k=>[k,k==='membership']));
  expect((await h.call({action:'platform.application.approve',applicationId:app.id,features,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.locator('#refreshApplication').click();await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  await page.locator('#merchantLineForm [name="channelAccessToken"]').fill('unsaved-synthetic-token');
  const current=(await h.call({action:'platform.application.bootstrap'},'manager')).body.data.tenant;
  const saved=await h.call({action:'platform.tenant.features.save',tenantId:current.id,requestId:crypto.randomUUID(),expectedVersion:current.version,features:{...current.features}});
  expect(saved.status).toBe(200);
  await page.locator('#refreshApplication').click();await expect(page.locator('#reloadMerchantSettings')).toBeVisible();
  await expect(page.locator('#merchantLineForm [name="channelAccessToken"]')).toHaveValue('unsaved-synthetic-token');
  await page.locator('#reloadMerchantSettings').click();
  await expect(page.locator('#merchantLineForm [name="channelAccessToken"]')).toHaveValue('');
  await page.locator('#merchantLineForm [name="channelAccessToken"]').fill('another-unsaved-synthetic-token');
  expect((await h.call({action:'platform.tenant.suspend',tenantId:current.id,expectedVersion:saved.body.data.tenant.version,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.locator('#refreshApplication').click();await expect(page.locator('#merchantWorkspace')).toBeHidden();
  await expect(page.locator('#merchantLineForm [name="channelAccessToken"]')).toHaveValue('');
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ONBOARDING_LINE_RETRY — legacy root-owned writes replay the same uncertain request, then reject without mutation',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin',loseFirstLineSave:true});try{
  await submitMerchantApplication(page);
  await expect(page.locator('#applicationProgress')).toBeVisible();
  const app=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const features=Object.fromEntries(Object.keys(h.tenant.features).map(k=>[k,k==='membership']));
  expect((await h.call({action:'platform.application.approve',applicationId:app.id,features,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.locator('#refreshApplication').click();await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  for(const k of ['adminChannelId','memberChannelId','messagingChannelId','adminLiffId'])await page.locator('#merchantLineForm [name="'+k+'"]').fill(h.tenant.line[k]);
  for(const [k,v] of Object.entries(h.tenant.credentials))await page.locator('#merchantLineForm [name="'+k+'"]').fill(v);
  await page.locator('#saveMerchantLine').click();await expect(page.locator('#merchantMessage')).toContainText('尚未確認');
  await expect(page.getByRole('button',{name:'重試相同儲存操作'})).toBeVisible();
  await page.getByRole('button',{name:'重試相同儲存操作'}).click();
  await expect(page.locator('#merchantMessage')).toContainText('管理端登入由總管理員設定');
  await expect(page.getByRole('button',{name:'重試相同儲存操作'})).toHaveCount(0);
  expect(h.requestActions.filter(action=>action==='platform.line.save')).toHaveLength(2);
  expect((await h.db.query('select version from platform_private.tenants')).rows[0].version).toBe(1);
  expect((await h.db.query("select count(*)::int n from platform_private.audit_events where action='MERCHANT_LINE_UPDATED'")).rows[0].n).toBe(0);
  await expect(page.locator('#merchantLineForm [name="channelAccessToken"]')).toHaveValue(h.tenant.credentials.channelAccessToken);
  await page.reload();
  await expect(page.locator('#merchantLineForm [name="channelAccessToken"]')).toHaveValue('');
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_RETRY — lost root grant response reuses request id without double updates',async({page})=>{
 const h=await setup(page,'root',{loseFirstSave:true});try{
  await h.call({action:'platform.application.submit',businessName:'重試商家',slug:'retry-shop'},'manager');
  const app=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  expect((await h.call({action:'platform.application.approve',applicationId:app.id,features:h.tenant.features,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.reload();
  await page.getByRole('button',{name:'調整開放功能'}).click();
  await page.locator('[data-grant-feature="booking"]').uncheck();
  await page.getByRole('button',{name:'儲存功能授權'}).click();
  await expect(page.locator('#grantMessage')).toContainText('尚未確認');
  await page.getByRole('button',{name:'儲存功能授權'}).click();
  await expect(page.locator('#grantDialog')).toBeHidden();
  expect((await h.db.query("select count(*)::int n from platform_private.audit_events where action='TENANT_FEATURES_UPDATED'")).rows[0].n).toBe(1);
  expect((await h.db.query('select version from platform_private.tenants')).rows[0].version).toBe(2);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_APPLY — admin entry reads status without applying; explicit submission is persisted once',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await expect(page).toHaveURL(/\/admin\/?(?:\?.*)?$/);
  await expect(page.locator('#productizedAdmin')).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();
  expect(await page.evaluate(()=>document.title)).toBe('管理端｜會員系統');
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  await expect(page.locator('#applicationForm')).toBeVisible();
  await expect(page.locator('#applicationProgress')).toBeHidden();
  await expect(page.locator('#merchantWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.initializedLiffId)).toBe('2010791619-vhevCvvD');
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  await page.reload();
  await expect(page.locator('#applicationForm')).toBeVisible();
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  await submitMerchantApplication(page,'手動送審商家','manual-review-shop');
  await expect(page.locator('#applicationForm')).toBeHidden();
  await page.reload();
  await expect(page.locator('#applicationProgress')).toContainText('等待總管理員審核');
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(1);
  expect((await h.db.query("select count(*)::int n from platform_private.audit_events where action='APPLICATION_SUBMITTED'")).rows[0].n).toBe(1);
  expect((await h.db.query('select count(*)::int n from platform_private.tenants')).rows[0].n).toBe(0);
  expect(h.providerCalls.every(call=>call.channel==='2010791619')).toBe(true);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
for(const deniedCode of ['BUSINESS_FORBIDDEN','BUSINESS_ADMIN_REQUIRED'])test('AC-403-001 — approved merchant handles '+deniedCode+' without granting foreign access',async({page})=>{
 // The legacy platform fixture approves into pending_provisioning (not active).
 // Use the actual merchant-application fixture with a verified isolated tenant
 // so this is a real authorization and LOGIN fallback test, not a bypass.
 const {setup:merchantFixture}=require('../integration/fixtures/merchant-http.cjs');
 const h=await merchantFixture({origins:[base]});const slug='scoped-admin-merchant';
 const actions=[],errors=[],legacyDenied=[];
 try{
  await h.qualify();
  const application=await h.submit(h.owner,slug,'選擇商家入口');
  await h.review(application,'approved',h.features(['booking','membership']));
  const proof=await h.platformCall({action:'platform.application.bootstrap',business:slug});
  expect(proof.status).toBe(200);
  expect(proof.body.data.tenant.status).toBe('active');
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/config.json*',route=>route.fulfill({json:{
   ...JSON.parse(fs.readFileSync(path.join(root,'config/testing/config.json'),'utf8')),
   merchantApprovalVersion:2,realtimeEnabled:false,productizedAdmin:true,
   supabaseUrl:'https://fixture.supabase.co',
   supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture'
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
   contentType:'text/javascript',body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> location.pathname.endsWith('/merchant-admin-request.html') ? 'other' : 'manager'};"
  }));
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request(),body=req.method()==='POST'?req.postDataJSON():null;
   if(body?.action)actions.push(body.action);
   const headers=new Headers(req.headers());headers.set('Origin',base);
   const response=await h.handler(new Request(req.url(),{method:req.method(),headers,...(body?{body:JSON.stringify(body)}:{})}));
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.route('https://fixture.supabase.co/functions/v1/api',route=>{
   const body=route.request().postDataJSON();
   if(body.action==='admin.bootstrap'){
    legacyDenied.push(body.action);
    return route.fulfill({status:403,json:{ok:false,error:{code:deniedCode,message:'你沒有此商家的管理權限。'}}});
   }
   throw Error('Unexpected legacy admin operation: '+body.action);
  });
  await page.goto(base+'/admin/?business='+slug);
  if(deniedCode==='BUSINESS_ADMIN_REQUIRED'){
   await expect(page.locator('#errorView')).toBeVisible();
   await expect(page.locator('[data-admin-login-recovery]')).toHaveAttribute('href','/admin/?business='+slug+'&legacyAdminLogin=1');
   const requestLink=page.locator('[data-admin-operator-request]');
   await expect(requestLink).toHaveAttribute('href',
     new RegExp('^/admin/merchant-admin-request\\.html\\?business='+slug+'&liffId=\\d{5,30}-[A-Za-z0-9_-]+$'));
   await expect(page.locator('[data-admin-settings-recovery]')).toHaveCount(0);
   expect(await page.evaluate(()=>document.documentElement.dataset.memberAdminReady)).toBeUndefined();
   expect(legacyDenied).toEqual(['admin.bootstrap'],'403 must never bootstrap an unapproved manager');
   expect(actions).not.toContain('platform.root.merchant-operator.review');
   await requestLink.click();
   await expect(page.getByRole('heading',{name:'申請商家管理員身分'})).toBeVisible();
   await expect(page.locator('#merchantAdminRequestStatus')).toContainText('等待總管理員審核');
   await expect(page.locator('#submitMerchantAdminRequest')).toBeHidden();
   const ownRequestCount=()=>actions.filter(action=>action==='platform.merchant-admin.request').length;
   expect(ownRequestCount()).toBe(1);
   await page.getByRole('button',{name:'重新整理審核狀態'}).click();
   await expect(page.locator('#merchantAdminRequestStatus')).toContainText('等待總管理員審核');
   expect(ownRequestCount()).toBe(2);
   expect(legacyDenied).toEqual(['admin.bootstrap']);
   expect(actions).not.toContain('platform.root.merchant-operator.review');
   expect(errors).toEqual([]);
   return;
  }
  await expect(page.locator('#productizedAdmin')).toBeVisible();
  await expect(page.locator('#app')).toBeHidden();
  await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await expect(page.locator('#merchantAdminNoticeTest [data-admin-notification-test-send]')).toHaveCount(1);
  await expect(page.locator('#merchantSimpleLine [data-business-line-shared]')).toHaveCount(0);
  expect(legacyDenied).toEqual(['admin.bootstrap'],'operational API denied access; fallback never mints a grant');
  expect(actions).toContain('platform.application.bootstrap');
  expect(errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_STALE_BUSINESS — missing merchant entry returns to unscoped LINE admin without cross-tenant access',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await expect(page.locator('#applicationForm')).toBeVisible();
  // The public endpoint has a deliberate negative contract: a missing slug
  // returns BUSINESS_NOT_FOUND. Keep all authenticated calls on the real
  // platform handler; only inject this precise external lookup failure.
  let missingLookups=0;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
    const input=route.request().method()==='POST'?route.request().postDataJSON():null;
    if(input?.action!=='platform.business.public')return route.fallback();
    missingLookups++;
    await route.fulfill({status:404,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'BUSINESS_NOT_FOUND',message:'找不到商家入口。'}})});
  });
  await page.goto(base+'/admin/?business=missing-merchant&feature=membership');
  await expect(page).toHaveURL(base+'/admin/?feature=membership');
  await expect(page.locator('#applicationForm')).toBeVisible();
  await expect(page.locator('#merchantWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.initializedLiffId)).toBe('2010791619-vhevCvvD');
  expect(missingLookups).toBe(1);
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  expect((await h.db.query('select count(*)::int n from platform_private.tenants')).rows[0].n).toBe(0);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_STALE_BACKGROUND_BUSINESS — failed runner keeps merchant scope and never bootstraps an unscoped data plane',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await page.addInitScript(()=>{
    if(new URLSearchParams(location.search).get('e2eBackgroundRunner')!=='1')return;
    Object.defineProperty(window,'opener',{configurable:true,value:{closed:false,MemberAdminE2EControl:{
      provideBackgroundSession:runId=>({runId,idToken:'manager',config:{
        productizedAdmin:true,business:'missing-merchant',brandName:'QA Platform',
        supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
        supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
      }}),
    }}});
  });
  const bootstraps=[];
  await page.route('https://fixture.supabase.co/functions/v1/api',async route=>{
    const input=route.request().postDataJSON();bootstraps.push(input);
    // External failure boundary only; browser boot, handoff, MemberSystem and
    // BusinessContext request serialization remain the production code.
    await route.fulfill({status:input.business?404:403,json:{ok:false,error:{
      code:input.business?'BUSINESS_NOT_FOUND':'FORBIDDEN',message:'找不到商家入口。',
    }}});
  });
  const entry=base+'/admin/?business=missing-merchant&e2eBackgroundRunner=1&e2eRunId=BG-missing';
  await page.goto(entry);
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#errorMessage')).toContainText('找不到商家入口');
  await expect(page).toHaveURL(entry);
  await expect(page.locator('#adminView')).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.dataset.memberAdminReady)).toBeUndefined();
  expect(bootstraps.map(input=>({action:input.action,business:input.business}))).toEqual([
    {action:'admin.bootstrap',business:'missing-merchant'},
  ]);
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_INCLIENT_UNAUTH — signed-out LIFF browser retries initialization once without a login button or loop',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin',inClient:true,loggedIn:false});try{
  await expect(page.locator('#platformStatus')).toContainText('LINE 登入未完成');
  await expect(page.locator('#applicationWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>sessionStorage.getItem('admin-line-auto-attempt-v1'))).not.toBeNull();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(h.providerCalls).toEqual([]);
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  await page.reload();
  await expect(page.locator('#platformStatus')).toContainText('LINE 登入未完成');
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_INCLIENT_RECOVERY — automatic LIFF reinit restores login without manual buttons or duplicate applications',async({page})=>{
 await page.addInitScript(()=>{
  if(sessionStorage.getItem('admin-line-auto-attempt-v1'))sessionStorage.setItem('qaLoggedIn','1');
 });
 const h=await setup(page,'manager',{entry:'admin',inClient:true,loggedIn:false});try{
  await expect(page.locator('#applicationForm')).toBeVisible();
  await expect(page.locator('#applicationProgress')).toBeHidden();
  expect(await page.evaluate(()=>window.initializedLiffId)).toBe('2010791619-vhevCvvD');
  expect(await page.evaluate(()=>sessionStorage.getItem('admin-line-auto-attempt-v1'))).toBeNull();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(h.providerCalls.length).toBeGreaterThan(0);
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_EXTERNAL_UNAUTH — external visitor launches LINE login, callback authenticates without auto-submitting review',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin',inClient:false,loggedIn:false});try{
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  await expect(page.locator('#applicationForm')).toBeHidden();
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  await page.evaluate(()=>sessionStorage.setItem('qaLoggedIn','1'));
  await page.reload();
  await expect(page.locator('#applicationForm')).toBeVisible();
  expect(await page.evaluate(()=>window.initializedLiffId)).toBe('2010791619-vhevCvvD');
  expect(await page.evaluate(()=>sessionStorage.getItem('admin-line-auto-attempt-v1'))).toBeNull();
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('ADMIN_EXTERNAL_CALLBACK_FAILED — rejected or missing session stops without repeated redirects',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin',inClient:false,loggedIn:false});try{
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  await page.reload();
  await expect(page.locator('#platformStatus')).toContainText('LINE 登入未完成');
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  await page.reload();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_MANAGER_SETUP — root-owned LINE cannot be edited by merchant, while feature grants remain root-only',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await submitMerchantApplication(page);
  await expect(page.locator('#applicationProgress')).toContainText('等待總管理員審核');
  const app=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const features=Object.fromEntries(Object.keys(h.tenant.features).map(k=>[k,k==='membership']));
  const result=await h.call({action:'platform.application.approve',applicationId:app.id,features,requestId:crypto.randomUUID()});
  expect(result.status).toBe(200);
  await page.getByRole('button',{name:'重新檢查申請與功能權限'}).click();await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  await expect(page.locator('#merchantFeatures')).toContainText('會員卡');
  await expect(page.locator('#merchantFeatures')).not.toContainText('預約');
  await expect(page.locator('#merchantOverviewPanel')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  await expect(page.locator('#merchantFeatureNav [data-line-feature]')).toHaveCount(2);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="booking"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="events"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav')).toBeVisible();
  await expect(page.locator('#adminView .surface-nav')).toBeHidden();
  for(const k of ['adminChannelId','memberChannelId','messagingChannelId','adminLiffId'])await page.locator('#merchantLineForm [name="'+k+'"]').fill(h.tenant.line[k]);
  for(const [k,v] of Object.entries(h.tenant.credentials))await page.locator('#merchantLineForm [name="'+k+'"]').fill(v);
  await page.getByRole('button',{name:'儲存此頁 LINE 設定'}).click();
  await expect(page.locator('#merchantMessage')).toContainText('管理端登入由總管理員設定');
  const partial=(await h.db.query('select line_config,credentials_configured,version from platform_private.tenants')).rows[0];
  expect(partial.line_config).toEqual({});expect(partial.credentials_configured).toBe(false);expect(partial.version).toBe(1);
  await page.reload();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="booking"]')).toHaveCount(0);
  const tenant=(await h.db.query('select features,credentials_configured,status,owner_line_user_id from platform_private.tenants where id=$1',[result.body.data.tenant.id])).rows[0];
  expect(tenant.owner_line_user_id).toBe(app.applicantLineUserId);
  expect(tenant.features.booking).toBe(false);
  expect(tenant.credentials_configured).toBe(false);
  expect(tenant.status).toBe('pending_provisioning');
  const current=(await h.call({action:'platform.application.bootstrap'},'manager')).body.data.tenant;
  const reduced=await h.call({action:'platform.tenant.features.save',tenantId:current.id,expectedVersion:current.version,requestId:crypto.randomUUID(),features:{...current.features,membership:false,booking:true}});
  expect(reduced.status).toBe(200);
  await page.getByRole('button',{name:'重新檢查申請與功能權限'}).click();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="membership"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="booking"]')).toHaveCount(1);
  const suspended=await h.call({action:'platform.tenant.suspend',tenantId:current.id,expectedVersion:reduced.body.data.tenant.version,requestId:crypto.randomUUID()});
  expect(suspended.status).toBe(200);
  await page.getByRole('button',{name:'重新檢查申請與功能權限'}).click();
  await expect(page.locator('#merchantWorkspace')).toBeHidden();
  await expect(page.locator('#applicationProgress')).toContainText('停用');
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_REVIEW — root checks requested grants and approves pending admin in UI',async({page})=>{
 const h=await setup(page);try{
  const submitted=await h.call({action:'platform.application.submit',businessName:'待審核商家',slug:'new-review'},'manager');
  expect(submitted.status).toBe(200);
  await page.reload();
  await expect(page.locator('#applicationList .tenant-card')).toHaveCount(1);
  await page.getByRole('button',{name:'審核與選擇功能'}).click();
  const choices=page.locator('#approvalFeatures [data-approve-feature]');
  await expect(choices).toHaveCount(7);
  expect(await choices.evaluateAll(nodes=>nodes.map(node=>node.dataset.approveFeature).sort())).toEqual(
    ['booking','calendar','events','frontdesk','membership','points','technician']);
  await expect(page.locator('#approvalFeatures [data-approve-feature="integrations"], #approvalFeatures [data-approve-feature="testing"], #approvalFeatures [data-approve-feature="usage"]')).toHaveCount(0);
  await page.locator('[data-approve-feature="booking"]').check();
  await page.getByRole('button',{name:'審核通過'}).click();
  await expect(page.locator('#approvalDialog')).toBeHidden();
  await expect(page.locator('#applicationList .tenant-card')).toHaveCount(0);
  await expect(page.locator('#tenantList .tenant-card')).toHaveCount(1);
  const tenant=(await h.db.query("select features,status from platform_private.tenants where slug='new-review'")).rows[0];
  expect(tenant.features.booking).toBe(true);
  expect(tenant.features.membership).toBe(false);
  expect(tenant.features.technician).toBe(false);
  expect(tenant.features.testing).toBe(false);
  expect(tenant.features.usage).toBe(false);
  expect(tenant.status).toBe('pending_provisioning');
 }finally{await h.db.close();}
});
test('PLATFORM_CHANNEL_DENIED — root identity using the old admin channel is rejected',async({page})=>{
 const h=await setup(page,'legacy-root');try{await expect(page.locator('#platformStatus')).toContainText('LINE 身分驗證未通過');await expect(page.locator('#platformWorkspace')).toBeHidden();expect(h.errors).toEqual([]);}finally{await h.db.close();}
});
test('PLATFORM_CONFIG_REQUIRED — missing platform LIFF never falls back to merchant admin login',async({page})=>{
 const h=await setup(page,'root',{platformLiffId:''});try{await expect(page.locator('#platformStatus')).toContainText('總管理員專用 LIFF');await expect(page.locator('#platformWorkspace')).toBeHidden();expect(await page.evaluate(()=>window.initializedLiffId)).toBeUndefined();expect(h.providerCalls).toEqual([]);expect(h.errors).toEqual([]);}finally{await h.db.close();}
});
test('PLATFORM_EXTERNAL_LOGIN — external browser uses the configured LIFF endpoint without custom redirect query',async({page})=>{
 // A first login cannot already have a successful callback marker.
 const h=await setup(page,'root',{inClient:false,loggedIn:false,rootLoginReturn:false});try{
  await expect(page.locator('#platformStatus')).toContainText('正在前往 LINE 登入');
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  expect(new URL(page.url()).searchParams.has('member_system_reauth')).toBe(false);
  expect(h.providerCalls).toEqual([]);await expect(page.locator('#platformWorkspace')).toBeHidden();expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_EXTERNAL_RETURN — valid external LINE session loads the root workspace without a redirect loop',async({page})=>{
 const h=await setup(page,'root',{inClient:false,loggedIn:true});try{
  await expect(page.locator('#platformWorkspace')).toBeVisible();expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(h.providerCalls.length).toBeGreaterThan(0);expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_MOBILE — applicant identity and approved grant panel stay safe on narrow screens',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});const h=await setup(page);try{
  const name='<img src=x onerror=alert(1)>';
  await h.call({action:'platform.application.submit',businessName:name,slug:'safe-mobile'},'manager');
  await page.reload();
  await expect(page.locator('#applicationList .tenant-card h3')).toHaveText(name);
  expect(await page.locator('#applicationList .tenant-card img').count()).toBe(0);
  await page.getByRole('button',{name:'審核與選擇功能'}).click();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await info.attach('platform-mobile-grants',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_ROOT_REAUTH — LIFF visits and BFCache restore reverify the server without unsupported forced logout',async({page})=>{
 const h=await setup(page,'root',{rootLoginReturn:false,inClient:true});try{
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBeNull();
  expect(h.requestActions.filter(a=>a==='platform.bootstrap').length).toBe(1);
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect.poll(()=>h.requestActions.filter(a=>a==='platform.bootstrap').length).toBe(2);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect.poll(()=>h.requestActions.filter(a=>a==='platform.bootstrap').length).toBe(3);
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBeNull();
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-line-login-return-v1'))).toBeNull();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_ROOT_EXTERNAL_REAUTH — external LINE authentication starts automatically on each visit',async({page})=>{
 const h=await setup(page,'root',{rootLoginReturn:false,inClient:false,loggedIn:true});try{
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.logoutCalls)).toBe(1);
  await page.reload(); // LINE callback with its one-use return marker
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  await page.reload(); // A new visit must reauthenticate without any extra click.
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  await page.reload(); // Next LINE callback
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_BAD_TOKEN_RECOVERY — wrong-channel LINE token never exposes workspace or causes login loop',async({page})=>{
 const h=await setup(page,'legacy-root',{rootLoginReturn:false});try{
  await expect(page.locator('#platformStatus')).toContainText('LINE 身分驗證未通過');
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBeNull();
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBeNull();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-line-login-return-v1'))).toBeNull();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_EXTERNAL_FIRST_SIGNIN — signed-out entry and subsequent visits automatically launch LINE',async({page})=>{
 const h=await setup(page,'root',{inClient:false,loggedIn:false,rootLoginReturn:false});try{
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-line-login-return-v1'))).not.toBeNull();
  await page.evaluate(()=>sessionStorage.setItem('qaLoggedIn','1'));
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  await page.reload();
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_EXTERNAL_CALLBACK_FAILED — failed callback is rejected without repeated login redirects or extra UI',async({page})=>{
 const h=await setup(page,'root',{inClient:false,loggedIn:false,rootLoginReturn:false});try{
  await expect.poll(()=>page.evaluate(()=>window.loginCalls)).toEqual([[]]);
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-line-login-return-v1'))).not.toBeNull();
  await page.reload(); // LINE returned without a signed-in session.
  await expect(page.locator('#platformStatus')).toContainText('LINE 登入未完成');
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  await page.reload();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_EXPIRED_RETURN — expired callback cannot trigger redirects or root access',async({page})=>{
 await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now()-181000)));
 const h=await setup(page,'root',{rootLoginReturn:false,inClient:false,loggedIn:true});try{
  await expect(page.locator('#platformStatus')).toContainText('回跳已過期');
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.loginCalls)).toEqual([]);
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-line-login-return-v1'))).toBeNull();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_INCLIENT_UNAUTH — signed-out in-client LIFF retries automatically at most once, without a login card',async({page})=>{
 const h=await setup(page,'root',{inClient:true,loggedIn:false,rootLoginReturn:false});try{
  await expect(page.locator('#platformStatus')).toContainText('LINE 登入未完成');
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBe('1');
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>sessionStorage.getItem('qaRootLogoutCount'))).toBe('1');
  expect(h.providerCalls).toEqual([]);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_UNIFIED_PORTALS — navigation never bypasses per-role authentication',async({page})=>{
 const h=await setup(page);try{
  const nav=page.locator('#unifiedPortalNav');
  await expect(nav).toHaveCount(0);
  // The root workspace has no link to merchant or client entrances.
  await expect(page.locator('a[href^="/admin/"],a[href^="../admin/"],a[href^="/member/"]')).toHaveCount(0);
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('PLATFORM_ROOT_UNAPPROVED — verified but unapproved LINE displays only pending text until DBA grants access',async({page})=>{
 const h=await setup(page,'root',{manualGrant:false});try{
  const notice=page.locator('#platformAuthorizationNotice');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveText('總管理員權限尚未核准');
  for(const id of ['#platformHeader','#platformStatus','#platformWorkspace'])await expect(page.locator(id)).toBeHidden();
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  await page.reload();
  await expect(notice).toHaveText('總管理員權限尚未核准');
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  // Only a privileged change to the isolated test database can grant access.
  await h.db.exec('update platform_private.super_admins set enabled=true where singleton');
  await page.reload(); // No manual LINE login button; reauthenticate on page entry.
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(notice).toBeHidden();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_UNMATCHED_ROOT — an unbound LINE identity sees only pending status, never an automatic grant',async({page})=>{
 const h=await setup(page,'manager');try{
  await expect(page.locator('#platformAuthorizationNotice')).toHaveText('總管理員權限尚未核准');
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  await expect(page.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  expect((await h.db.query('select enabled from platform_private.super_admins where singleton')).rows[0].enabled).toBe(true);
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
test('PLATFORM_ADMIN_TOP_GRANTS — Lumen header exposes only server-approved modules, rejects forged feature links',async({page})=>{
 const h=await setup(page,'manager',{entry:'admin'});try{
  await submitMerchantApplication(page);
  await expect(page).toHaveURL(/\/admin\/?$/);
  await expect(page.locator('#applicationProgress')).toContainText('等待總管理員審核');
  await expect(page.locator('#merchantFeatureNav')).toBeHidden();
  await expect(page.locator('#app')).toBeHidden();
  const application=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const allowed=Object.fromEntries(Object.keys(h.tenant.features).map(k=>[k,k==='membership'||k==='points']));
  const grant=await h.call({action:'platform.application.approve',applicationId:application.id,features:allowed,requestId:crypto.randomUUID()});
  expect(grant.status).toBe(200);
  await page.getByRole('button',{name:'重新檢查申請與功能權限'}).click();
  await expect(page.locator('#merchantLineSettingsTab')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  await expect(page.locator('#merchantFeatureNav [data-line-feature]')).toHaveCount(3);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="membership"]')).toBeVisible();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="points"]')).toBeVisible();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="booking"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="testing"]')).toHaveCount(0);
  await page.goto(base+'/admin/?feature=booking');
  await expect(page.locator('#merchantLineSettingsTab')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantFeatureNav')).toBeVisible();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="booking"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="shared"]')).toHaveAttribute('aria-current','page');
  const before=await h.call({action:'platform.application.bootstrap'},'manager');
  expect(before.body.data.tenant.status).toBe('pending_provisioning');
  const change=await h.call({action:'platform.tenant.features.save',tenantId:grant.body.data.tenant.id,
    expectedVersion:before.body.data.tenant.version,features:{...allowed,membership:false,points:false,events:true},
    requestId:crypto.randomUUID()});
  expect(change.status).toBe(200);
  await page.getByRole('button',{name:'重新檢查申請與功能權限'}).click();
  await expect(page.locator('#merchantFeatureNav [data-line-feature="membership"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="points"]')).toHaveCount(0);
  await expect(page.locator('#merchantFeatureNav [data-line-feature="events"]')).toBeVisible();
  // Disabling everything still provides only shared configuration, not business modules.
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('PLATFORM_ENTITLEMENT_CARDS — desktop and mobile use grouped limits with one membership-tier switch',async({page},info)=>{
 const h=await setup(page);try{
  const submitted=await h.call({action:'platform.application.submit',businessName:'功能排版測試商家',slug:'entitlement-layout'},'manager');
  expect(submitted.status).toBe(200);
  const application=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  expect((await h.call({action:'platform.application.approve',applicationId:application.id,features:h.tenant.features,requestId:crypto.randomUUID()})).status).toBe(200);
  await page.reload();
  await page.getByRole('button',{name:'調整開放功能'}).click();
  await expect(page.locator('[data-grant-tier-enabled]')).toHaveCount(1);
  await expect(page.locator('[data-grant-tier]')).toHaveCount(0);
  await expect(page.locator('.grant-entitlement-card')).toHaveCount(5);
  await expect(page.locator('[data-grant-limit]')).toHaveCount(4);
  const eventTypes=page.locator('[data-entitlement-feature="events"] input[data-grant-event-ticket-type]');
  await expect(eventTypes).toHaveCount(5);
  expect(await eventTypes.evaluateAll(nodes=>nodes.map(node=>[node.dataset.grantEventTicketType,node.checked])))
   .toEqual([['lottery',true],['referral',true],['membership_join',true],['fixed',true],['birthday',true]]);
  await page.locator('[data-grant-event-ticket-type="referral"]').uncheck();
  await expect(page.locator('[data-grant-event-ticket-type="lottery"]')).toBeChecked();
  await expect(page.locator('[data-grant-lottery]')).toBeChecked();
  await page.locator('[data-grant-feature="events"]').uncheck();
  await expect(page.locator('[data-grant-event-ticket-type="referral"]')).toBeDisabled();
  await page.locator('[data-grant-feature="events"]').check();
  await expect(page.locator('[data-grant-event-ticket-type="referral"]')).not.toBeChecked();
  const grid=page.locator('.grant-entitlement-grid');
  await page.setViewportSize({width:1280,height:900});
  const desktop=await grid.locator('.grant-entitlement-card').evaluateAll(nodes=>nodes.map(n=>({x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y})));
  expect(desktop[0].y).toBe(desktop[1].y);
  expect(desktop[0].x).toBeLessThan(desktop[1].x);
  await page.locator('[data-grant-feature="booking"]').uncheck();
  await expect(page.locator('[data-grant-limit="technicianLimit"]')).toBeDisabled();
  await page.locator('[data-grant-feature="booking"]').check();
  await expect(page.locator('[data-grant-limit="technicianLimit"]')).toBeEnabled();
  await page.locator('[data-grant-tier-enabled]').uncheck();
  expect(await page.locator('[data-grant-tier-enabled]').isChecked()).toBe(false);
  for(const width of [390,320]){
   await page.setViewportSize({width,height:812});
   const mobile=await grid.locator('.grant-entitlement-card').evaluateAll(nodes=>nodes.map(n=>({x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y,w:n.getBoundingClientRect().width})));
   expect(Math.abs(mobile[0].x-mobile[1].x)).toBeLessThan(2);
   expect(mobile[0].y).toBeLessThan(mobile[1].y);
   const geometry=await page.evaluate(()=>({dialogWidth:document.querySelector('#grantDialog').getBoundingClientRect().width,scrollWidth:document.querySelector('#grantDialog').scrollWidth,innerWidth}));
   expect(geometry.dialogWidth).toBeLessThanOrEqual(width);
   expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.dialogWidth+2);
  }
  await info.attach('platform-entitlement-mobile',{body:await page.screenshot(),contentType:'image/png'});
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('ROOT_LINE_ENDPOINT_ASSIGNED — approved merchant receives canonical LIFF Endpoint without secrets',async({page})=>{
 const h=await setup(page);try{
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  const submission=await h.call({action:'platform.application.submit',businessName:'商家專屬 LINE 入口',slug:'merchant-liff'},'manager');
  expect(submission.status).toBe(200);
  await page.reload();
  await page.getByRole('button',{name:'審核與選擇功能'}).click();
  await page.locator('[data-approve-feature="membership"]').check();
  await page.getByRole('button',{name:'審核通過'}).click();
  await page.getByRole('button',{name:'設定 LINE 登入與通知'}).click();
  await expect(page.locator('#rootLineDialog')).toBeVisible();
  const endpoint=await page.locator('#rootLineEndpoint').inputValue();
  const url=new URL(endpoint);
  expect(url.pathname).toBe('/admin/');
  expect(url.searchParams.get('business')).toBe('merchant-liff');
  expect(url.origin).toBe('https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app');
  expect(endpoint).not.toContain('access_token');
  expect(endpoint).not.toContain('Channel');
  await page.locator('#rootLineCancel').click();
  await expect(page.locator('#rootLineDialog')).toBeHidden();
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('AC-637-001..008: merchant card opens isolated compact manager modal on desktop and mobile',async({page})=>{
 const h=await setup(page);
 const owner=h.tenant.ownerLineUserId;
 const managerA='U'+'5'.repeat(32),managerB='U'+'3'.repeat(32),managerC='U'+'4'.repeat(32);
 let decisions=[];
 try{
  const submitted=await h.call({action:'platform.application.submit',businessName:'同一商家',slug:'shop-a'},'manager');
  expect(submitted.status).toBe(200);
  const application=(await h.call({action:'platform.bootstrap'})).body.data.applications[0];
  const granted=await h.call({action:'platform.application.approve',applicationId:application.id,
   features:{...h.tenant.features,membership:true,booking:true},requestId:crypto.randomUUID()});
  expect(granted.status).toBe(200);
  const shopA=granted.body.data.tenant.id;
  const shopB='00000000-0000-4000-8000-000000000222';
  const requests=[
   {tenantId:shopA,lineUserId:managerA,business:'shop-a',businessName:'同一商家',displayName:'管理員甲',role:'operator_admin',status:'active',version:3,featureGrants:{booking:true},tenantFeatures:{booking:true,membership:true}},
   // A stale former operator row must not replace the owner's dedicated card
   // or count the owner as an independently editable common manager.
   {tenantId:shopA,lineUserId:owner,business:'shop-a',businessName:'同一商家',displayName:'舊共同管理員資料',role:'operator_admin',status:'active',version:2,featureGrants:{booking:true},tenantFeatures:{booking:true,membership:true}},
   {tenantId:shopA,lineUserId:managerB,business:'shop-a',businessName:'同一商家',displayName:'管理員乙',role:'notification_admin',status:'pending',version:1,featureGrants:{},tenantFeatures:{booking:true,membership:true}},
   {tenantId:shopB,lineUserId:managerC,business:'shop-b',businessName:'另一商家',displayName:'管理員丙',role:'operator_admin',status:'suspended',version:2,featureGrants:{},tenantFeatures:{booking:true,membership:true}}
  ];
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const body=route.request().method()==='POST'?route.request().postDataJSON():{};
   if(body.action==='platform.root.merchant-operator.list'){
    return route.fulfill({status:200,json:{ok:true,data:{operators:requests.map(r=>({
      ...r,requestedAt:'2026-12-03T05:00:00Z',approvedAt:r.status==='pending'?null:'2026-12-03T06:00:00Z'
    }))}}});
   }
   if(body.action==='platform.root.merchant-operator.purge'){
    decisions.push(body);
    const index=requests.findIndex(r=>r.tenantId===body.tenantId&&r.lineUserId===body.targetLineUserId&&r.version===body.expectedVersion);
    if(index<0||!body.requestId||body.features!==undefined)return route.fulfill({status:400,json:{ok:false,error:{code:'PLATFORM_INVALID_INPUT'}}});
    requests.splice(index,1);
    return route.fulfill({status:200,json:{ok:true,data:{status:'removed'}}});
   }
   if(body.action==='platform.root.merchant-operator.review'){
    decisions.push(body);
    const record=requests.find(r=>r.tenantId===body.tenantId&&r.lineUserId===body.targetLineUserId);
    const validGrants=body.features&&typeof body.features==='object'&&!Array.isArray(body.features)
      &&Object.keys(body.features).length>0
      &&Object.entries(body.features).every(([feature,value])=>record?.tenantFeatures?.[feature]===true&&value===true);
    if(!record||body.expectedVersion!==record.version
      ||(body.decision==='active'&&!validGrants)
      ||(body.decision==='removed'&&body.features!==undefined)
      ||!['active','removed'].includes(body.decision))
     return route.fulfill({status:400,json:{ok:false,error:{code:'PLATFORM_INVALID_INPUT'}}});
    record.status=body.decision;record.version++;
    record.role=body.decision==='active'?'operator_admin':record.role;
    record.featureGrants=body.decision==='active'?body.features:{};
    return route.fulfill({status:200,json:{ok:true,data:{review:{status:record.status,version:record.version}}}});
   }
   return route.fallback();
  });
  await page.reload();
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.locator('#merchantOperatorReview')).toBeHidden();
  await expect(page.locator('#merchantOperatorReview')).toHaveCount(1);
  await expect(page.locator('#tenantList [data-merchant-operator-open]')).toHaveCount(1);
  const entry=page.locator('#tenantList [data-merchant-operator-open="'+shopA+'"]');
  await expect(entry).toContainText('一般管理員審核與權限');
  await expect(entry.locator('[data-merchant-operator-pending]')).toContainText('待審 1');
  await entry.click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  await expect(modal).toBeVisible();
  await expect(page.locator('#merchantOperatorMerchantName')).toContainText('同一商家');
  await expect(page.locator('#merchantOperatorReviewCounts')).toContainText('待審核 1 · 已核准 1');
  await expect(page.locator('[data-merchant-operator-tenant]')).toHaveCount(1);
  const groupA=page.locator('[data-merchant-operator-tenant="'+shopA+'"]');
  await expect(groupA.locator('[data-merchant-owner-line-user-id="'+owner+'"]')).toContainText('原申請商家管理員');
  await expect(groupA.locator('[data-operator-line-user-id="'+owner+'"]')).toHaveCount(0);
  const a=groupA.locator('[data-operator-line-user-id="'+managerA+'"]');
  const b=groupA.locator('[data-operator-line-user-id="'+managerB+'"]');
  await expect(a).toContainText('管理員甲');
  await expect(a).toContainText('已核准');
  await expect(b).toContainText('管理員乙');
  await expect(b).toContainText('待審核');
  await expect(a).not.toHaveAttribute('open',/./);
  await expect(b).toHaveAttribute('open','');
  await expect(modal).not.toContainText('管理員丙');
  await expect(b.locator('input[value="booking"]')).not.toBeChecked();
  await expect(b.locator('input[value="membership"]')).not.toBeChecked();
  // Approve B for membership only; A must keep booking only.
  await b.locator('input[value="membership"]').check();
  await b.getByRole('button',{name:'核准所選功能'}).click();
  await expect(page.locator('#merchantOperatorReviewCounts')).toContainText('已核准 2');
  await expect(b).toContainText('已核准');
  await expect(b.locator('input[value="membership"]')).toBeChecked();
  await expect(a.locator('input[value="booking"]')).toBeChecked();
  await expect(a.locator('input[value="membership"]')).not.toBeChecked();
  // Edit only A. Expand the collapsed manager row in the small dialog.
  await a.locator('summary').click();
  await a.locator('input[value="membership"]').check();
  await a.getByRole('button',{name:'更新核准功能'}).click();
  await expect(a.locator('input[value="booking"]')).toBeChecked();
  await expect(a.locator('input[value="membership"]')).toBeChecked();
  await expect(b.locator('input[value="membership"]')).toBeChecked();
  await expect(b.locator('input[value="booking"]')).not.toBeChecked();
  // Removal is scoped to A; B and the other merchant's C are unchanged.
  await a.locator('summary').click();
  await a.locator('[data-remove-merchant-operator]').click();
  await expect(page.locator('#merchantOperatorFeedback')).toContainText('已永久移除此商家的管理員資料');
  await expect(page.locator('#merchantOperatorReviewCounts')).toContainText('已移除 0');
  await expect(page.locator('#merchantOperatorReviewCounts')).toContainText('已核准 1');
  await expect(a).toHaveCount(0);
  await expect(b).toContainText('已核准');
  await expect(b.locator('input[value="membership"]')).toBeChecked();
  await expect(b.locator('input[value="booking"]')).not.toBeChecked();
  await page.locator('#merchantOperatorStatusFilter').selectOption('removed');
  await expect(a).toHaveCount(0);
  await expect(modal).not.toContainText('管理員甲');
  await expect(modal).not.toContainText('管理員丙');
  // The dialog remains usable on a 390px phone: no horizontal overflow.
  await page.setViewportSize({width:390,height:844});
  await expect(modal).toBeVisible();
  const bounds=await modal.evaluate(node=>({width:node.getBoundingClientRect().width,viewport:window.innerWidth,
   scrollWidth:node.scrollWidth,clientWidth:node.clientWidth}));
  expect(bounds.width).toBeLessThanOrEqual(bounds.viewport);
  expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth+2);
  await page.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  await expect(modal).toBeHidden();
  await expect(entry.locator('[data-merchant-operator-pending]')).toBeHidden();
  await entry.click();
  await expect(modal).toBeVisible();
  await expect(page.locator('#merchantOperatorStatusFilter')).toHaveValue('current');
  await expect(modal).not.toContainText('管理員甲');
  await page.keyboard.press('Escape');
  await expect(modal).toBeHidden();
  expect(decisions).toHaveLength(3);
  expect(decisions[0]).toMatchObject({tenantId:shopA,targetLineUserId:managerB,decision:'active',features:{membership:true}});
  expect(decisions[1]).toMatchObject({tenantId:shopA,targetLineUserId:managerA,decision:'active',features:{booking:true,membership:true}});
  expect(decisions[2]).toMatchObject({tenantId:shopA,targetLineUserId:managerA,action:'platform.root.merchant-operator.purge'});
  expect(decisions[2].features).toBeUndefined();
  expect(requests.find(r=>r.lineUserId===managerB).featureGrants).toEqual({membership:true});
  expect(requests.find(r=>r.lineUserId===managerC).status).toBe('suspended');
  expect(h.errors).toEqual([]);
 }finally{await h.db.close();}
});
