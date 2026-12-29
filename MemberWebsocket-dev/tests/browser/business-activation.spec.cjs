const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const businessFixture=require('../integration/business-platform-fixture.cjs');
let server,base;const root=path.resolve(__dirname,'../..');
test.beforeAll(async()=>{server=http.createServer((req,res)=>{const u=new URL(req.url,'http://localhost');const file=path.resolve(root,'.'+(u.pathname.endsWith('/')?u.pathname+'index.html':u.pathname));if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/json'});res.end(fs.readFileSync(file));});await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
test('BUSINESS_APPROVAL_ACTIVATES — real approval/SQL immediately opens grant-scoped admin and client links without LINE setup',async({context},info)=>{
 const h=await businessFixture();h.allowedOrigins.add(base);const errors=[];
 async function wire(page,token){
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
  await page.route('**/config.json',r=>r.fulfill({json:{brandName:'QA',supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',platformLiffId:'2012065297-VunxFBj8',productizedAdmin:true,merchantApprovalVersion:2}}));
  await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:`window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>${JSON.stringify(token)}};`}));
  await page.route('https://cdn.jsdelivr.net/**',r=>r.fulfill({contentType:'text/javascript',body:''}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON(),headers=new Headers(route.request().headers());headers.set('Origin',base);
   if(route.request().url().endsWith('/platform-api')){const response=await h.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(body)}));return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});}
   // This transport renders the real admin UI from the newly provisioned DB.
   // Authentication/routing/feature enforcement are tested by the production
   // request adapter test; only the browser's external business HTTP is replaced.
   const t=(await h.db.query('select * from platform_private.tenants where slug=$1',[body.business])).rows[0];
   if(!t)return route.fulfill({status:403,json:{ok:false,error:{code:'BUSINESS_NOT_FOUND',message:'missing'}}});
   const {assertBusinessAction,businessResponse}=await import('../../supabase/functions/_shared/business-policy.mjs');
   try{assertBusinessAction(t,body.action,body);}catch(e){return route.fulfill({status:403,json:{ok:false,error:{code:e.code,message:e.message}}});}
   let data={};
   if(body.action==='admin.bootstrap')data={profile:{displayName:t.name},role:'Admin',business:{name:t.name,slug:t.slug},features:t.features,members:[],memberPage:{page:1,pageSize:100,total:0,totalPages:1,query:''},tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[],bookingServices:[],stats:{memberCount:4,activeMemberCount:3,activeCardCount:2,activeEventTicketCount:6,todayEntryCount:20}};
   return route.fulfill({json:{ok:true,data:businessResponse(data,t,body.action)}});
  });
 }
 const manager=await context.newPage(),platform=await context.newPage();
 try{
  await wire(manager,'manager');await manager.goto(base+'/admin/workspace.html');
  await expect(manager.locator('#qualificationWorkspace')).toBeVisible();
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(0);
  await manager.locator('#submitQualification').click();
  await expect(manager.locator('#qualificationStatus')).toContainText('等待');
  await wire(platform,'root');await platform.goto(base+'/platform/');
  await platform.locator('#qualificationList [data-review-decision="approved"]').click();await platform.locator('#confirmV2Review').click();await expect(platform.locator('#v2ReviewDialog')).not.toBeVisible();
  await manager.locator('#refreshApplication').click();await expect(manager.locator('#myMerchantsWorkspace')).toBeVisible();
  await expect(manager.locator('#merchantApplicationDialog')).not.toBeVisible();
  await manager.locator('#newMerchantApplication').click();await expect(manager.locator('#merchantApplicationDialog')).toBeVisible();
  await manager.locator('#merchantApplicationForm [name="businessName"]').fill('經審核商家');
  await expect(manager.locator('#merchantApplicationForm [name="slug"]')).toHaveCount(0);
  await manager.locator('#submitMerchantApplication').click();
  await expect(manager.locator('#merchantApplicationDialog')).not.toBeVisible();
  await expect(manager.locator('#pendingMerchantList')).toContainText('等待商家審核');
  expect((await h.db.query('select count(*)::int n from platform_private.applications')).rows[0].n).toBe(1);
  await platform.reload();await platform.locator('#applicationList [data-review-decision="approved"]').click();
  await expect(platform.locator('#v2ReviewFeatures [data-v2-feature]')).toHaveCount(7);
  expect(await platform.locator('#v2ReviewFeatures [data-v2-feature]').evaluateAll(
    nodes => nodes.map(node => node.dataset.v2Feature)
  )).toEqual(['membership','points','events','calendar','booking','technician','frontdesk']);
  await platform.locator('[data-v2-feature="membership"]').check();await platform.locator('[data-v2-feature="points"]').check();await platform.locator('#confirmV2Review').click();await expect(platform.locator('#v2ReviewDialog')).not.toBeVisible();
  await expect(platform.locator('#tenantList')).toContainText('可立即使用');
  const row=(await h.db.query('select * from platform_private.tenants')).rows[0];expect(row.status).toBe('active');expect(row.credentials_configured).toBe(false);expect(row.features.technician).toBe(false);
  await manager.locator('#refreshApplication').click();await expect(manager.locator('[data-manage-merchant]')).toHaveCount(1);
  await expect(manager).toHaveURL(base+'/admin/workspace.html');await manager.locator('[data-manage-merchant]').click();
  await expect(manager).toHaveURL(base+'/admin/?business='+row.slug);
  // AC-LNN-001/004: only the grant-controlled tab remains, at all viewport sizes.
  await expect(manager.locator('#adminView .account-menu a[href="#productizedAdmin"]')).toHaveCount(0);
  await expect(manager.locator('#lineSettingsTab')).toHaveCount(1);
  await expect(manager.locator('#lineSettingsPanel')).toHaveCount(1);
  await expect(manager.locator('#operationsHubTab, #operationsHubPanel')).toHaveCount(0);
  await expect(manager.locator('#bookingTab')).toHaveCount(1);
  expect(await manager.locator('#adminView .surface-nav > button[role="tab"]').evaluateAll(
    nodes => nodes.map(node => node.id)
  )).toEqual(['membersTab','cardsTab','eventsTab','calendarTab','bookingTab','technicianTab','lineSettingsTab','clientPageTitleTab']);
  await expect(manager.locator('#clientPageTitleTab')).toHaveCount(1);
  await expect(manager.locator('#membersTab')).toBeVisible();await expect(manager.locator('#cardsTab')).toBeVisible();await expect(manager.locator('#eventsTab')).toBeHidden();await expect(manager.locator('#bookingTab')).toBeHidden();
  await expect(manager.locator('#memberUsageTab')).toBeVisible();
  // The real merchant response policy must preserve authorized KPI numbers.
  await expect(manager.locator('#memberCount')).toHaveText('4');
  await expect(manager.locator('#activeMemberCount')).toHaveText('3');
  await expect(manager.locator('#activeCardCount')).toHaveText('2');
  await expect(manager.locator('#todayEntryCount')).toHaveText('20');
  // This tenant has no events grant: its event count must remain concealed.
  await expect(manager.locator('#activeEventTicketCount')).toHaveText('—');
  await manager.locator('#memberDirectoryTab').focus();await manager.keyboard.press('ArrowRight');
  await expect(manager.locator('#memberUsageTab')).toBeFocused();
  await manager.keyboard.press('ArrowRight');await expect(manager.locator('#memberTierSettingsTab')).toBeFocused();
  await manager.evaluate(()=>window.MemberWorkspaceTabs.select('usage'));await expect(manager.locator('#memberUsagePanel')).toBeVisible();
  await expect(manager.locator('#businessWorkspaceStatus a[href*="workspace.html"]')).toHaveCount(0);
  await expect(manager.locator('#lineSettingsTab')).toBeVisible();
  await manager.locator('#lineSettingsTab').click();
  await expect(manager.locator('#lineSettingsPanel')).toBeVisible();
  await expect(manager.locator('#membersPanel [data-business-line-feature]')).toHaveCount(0);
  await expect(manager.locator('#businessLineFeatureNav [role=tab]')).toHaveCount(2);
  const memberSection=manager.locator('[data-business-line-feature="membership"]');const memberLine=memberSection.locator('#businessLine-membership');
  const pointsSection=manager.locator('[data-business-line-feature="points"]');const pointsLine=pointsSection.locator('#businessLine-points');
  await expect(memberLine).toBeVisible();
  await expect(manager.locator('[data-business-line-feature="events"]')).toHaveCount(0);
  await expect(memberSection.locator('[data-feature-client]')).toHaveAttribute('href',base+'/member/?business='+row.slug);
  await memberLine.locator('[name=memberLiffId]').fill('2010787602-invalid@');
  expect(await memberLine.locator('[name=memberLiffId]').evaluate(input=>input.validity.patternMismatch)).toBe(true);
  await memberLine.locator('details').evaluateAll(nodes=>nodes.forEach(x=>x.open=true));
  const fields={memberChannelId:'2010787602',memberLiffId:'2010787602-member'};
  await expect(manager.locator('[data-business-line-shared]')).toHaveCount(0);
  await expect(manager.locator('[data-merchant-shared-shortcut]')).toHaveCount(0);
  await expect(manager.locator('[data-merchant-admin-self-notice]')).toHaveCount(1);
  await expect(manager.locator('[name=adminChannelId], [name=adminLiffId]')).toHaveCount(0);
  // Common login and administrator notification are now root-owned, not
  // something the merchant admin can edit from a shared account form.
  for(const [key,value]of Object.entries(fields))await memberLine.locator('[name="'+key+'"]').fill(value);
  await memberLine.getByRole('button',{name:'儲存會員卡入口設定',exact:true}).click();
  await expect(memberSection.locator(':scope > [role=status]')).toContainText('已儲存');
  let state=(await h.db.query('select version,line_config,module_line from platform_private.tenants')).rows[0];
  expect(state.version).toBe(row.version+1);
  expect(state.line_config.adminChannelId||'').toBe('');
  expect(state.module_line.membership.line.memberLiffId).toBe(fields.memberLiffId);
  const rootSave=await h.call({action:'platform.root.admin-line.save',
    tenantId:row.id,expectedVersion:state.version,requestId:crypto.randomUUID(),
    adminChannelId:'2010791619',notificationMode:'disabled',notificationChannelId:''},'root');
  expect(rootSave.status,JSON.stringify(rootSave.body.error)).toBe(200);
  const assigned=await h.call({action:'platform.assigned-liff.get',business:row.slug},'manager');
  expect(assigned.status,JSON.stringify(assigned.body.error)).toBe(200);
  expect(assigned.body.data.assignment.loginChannelId).toBe('2010791619');
  const merchantDenied=await h.call({action:'platform.assigned-liff.confirm',business:row.slug,
    expectedVersion:rootSave.body.data.tenant.version,requestId:crypto.randomUUID(),
    adminLiffId:'2010791619-forged'},'manager');
  expect(merchantDenied.status).toBe(403);
  const confirmed=await h.call({action:'platform.root.admin-line.confirm',tenantId:row.id,
    expectedVersion:rootSave.body.data.tenant.version,requestId:crypto.randomUUID(),
    adminLiffId:'2010791619-admin'},'root');
  expect(confirmed.status,JSON.stringify(confirmed.body.error)).toBe(200);
  const configured=(await h.db.query('select line_config from platform_private.tenants')).rows[0].line_config;
  expect(configured.adminChannelId).toBe('2010791619');
  expect(configured.adminLiffId).toBe('2010791619-admin');
  await manager.reload();
  await manager.locator('#lineSettingsTab').click();
  for(const [key,value]of Object.entries(fields))await memberLine.locator('[name="'+key+'"]').fill(value);
  await memberLine.getByRole('button',{name:'儲存會員卡入口設定',exact:true}).click();
  await expect(memberSection.locator(':scope > [role=status]')).toContainText('已儲存');
  await expect(memberSection.locator('.business-client-line-link')).toHaveAttribute('href','https://liff.line.me/2010787602-member/?business='+row.slug);
  await expect(memberLine.locator('[name=channelAccessToken]')).toHaveCount(0);
  await expect(memberSection.locator('#notification-membership-member [name=channelAccessToken]')).toHaveCount(1);
  expect((await h.db.query('select module_line from platform_private.tenants')).rows[0].module_line.points).toBeUndefined();
  await manager.locator('#businessLineFeatureTab-points').click();await expect(pointsLine).toBeVisible();
  await expect(memberLine).toBeHidden();
  await pointsLine.locator('[name=pointsLiffId]').fill('2010787602-points');
  await pointsLine.locator('details').evaluateAll(nodes=>nodes.forEach(x=>x.open=true));
  await expect(pointsLine.locator('[name=channelSecret], [name=channelAccessToken]')).toHaveCount(0);
  await expect(pointsSection.locator('#notification-points-member [name=messagingChannelId]')).toHaveCount(1);
  await pointsLine.getByRole('button',{name:'儲存集點卡入口設定',exact:true}).click();
  await expect(pointsSection.locator(':scope > [role=status]')).toContainText('已儲存');
  await expect(pointsSection.locator('.business-client-line-link')).toHaveAttribute('href','https://liff.line.me/2010787602-points/?business='+row.slug);
  expect((await h.db.query('select module_line from platform_private.tenants')).rows[0].module_line.membership.line.memberLiffId).toBe(fields.memberLiffId);
  await manager.locator('#cardsTab').click();
  await expect(manager.locator('#lineSettingsPanel')).toBeHidden();
  await expect(manager.locator('#cardsPanel')).toBeVisible();
  await manager.locator('#lineSettingsTab').click();
  await expect(pointsLine).toBeVisible();
  await pointsSection.getByRole('button',{name:'複製用戶端連結'}).click();await expect(pointsSection.locator(':scope > [role=status]')).toContainText('已複製');
  await manager.setViewportSize({width:390,height:844});
  expect(await manager.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(errors).toEqual([]);await info.attach('approved-business-admin',{body:await manager.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await manager.close();await platform.close();await h.db.close();}
});
