const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const {setup,installQualificationTakeover}=require('../integration/fixtures/merchant-http.cjs');
const root=path.resolve(__dirname,'../..');let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname,file=path.resolve(root,'.'+(pathname.endsWith('/')?pathname+'index.html':pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'application/json'});res.end(fs.readFileSync(file));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
async function wire(page,h,token='manager',{loseAction='',environment='production'}={}){
 const errors=[],calls=[],responses=[];let lost=false;page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.route('**/config.json*',route=>route.fulfill({json:{...JSON.parse(fs.readFileSync(path.join(root,'config',environment,'config.json'),'utf8')),merchantApprovalVersion:2,realtimeEnabled:false,supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture'}}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`window.liffInitIds=[];window.liff={init:async({liffId})=>{window.liffInitIds.push(liffId);},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>${JSON.stringify(token)}};`}));
 await page.route('https://*.tile.openstreetmap.org/**',route=>route.abort());
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
  const req=route.request(),body=req.method()==='POST'?req.postDataJSON():undefined;if(body)calls.push(body);
  const headers=new Headers(req.headers());headers.set('Origin',base);const response=await h.handler(new Request(req.url(),{method:req.method(),headers,...(body?{body:JSON.stringify(body)}:{})}));
  if(body?.action==='platform.title.save')responses.push({status:response.status,body:await response.clone().json().catch(()=>null)});
  if(!lost&&body?.action===loseAction&&response.ok){lost=true;return route.abort('failed');}
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
 });return{errors,calls,responses};
}
async function sendMerchant(page,name){if(!await page.locator('#merchantApplicationDialog').isVisible())await page.locator('#newMerchantApplication').click();await expect(page.locator('#merchantApplicationDialog')).toBeVisible();await expect(page.locator('#merchantApplicationForm [name="slug"]')).toHaveCount(0);await page.locator('#merchantApplicationForm [name="businessName"]').fill(name);await page.locator('#submitMerchantApplication').click();}
async function reviewMerchant(page,slug,decision='approved',feature='points'){
 await page.reload();await page.locator('#applicationList article').filter({hasText:slug}).locator(`[data-review-decision="${decision}"]`).click();
 if(decision==='approved')await page.locator(`[data-v2-feature="${feature}"]`).check();else await page.locator('#reviewReason').fill('請補上商家證明');
 await page.locator('#confirmV2Review').click();await expect(page.locator('#v2ReviewDialog')).not.toBeVisible();
}
async function configureRootAdminForBrowser(h,slug){
 const read=await h.platformCall({action:'platform.application.bootstrap',business:slug});
 expect(read.status).toBe(200);
 expect(read.body.data.tenant.status).toBe('active');
 const change=await h.platformCall({action:'platform.root.admin-line.save',
  tenantId:read.body.data.tenant.id,expectedVersion:read.body.data.tenant.version,
  adminChannelId:'2010791619',notificationMode:'disabled',notificationChannelId:'',
  requestId:crypto.randomUUID()},'root');
 expect(change.status).toBe(200,JSON.stringify(change.body.error));
 const confirmed=await h.platformCall({action:'platform.root.admin-line.confirm',tenantId:read.body.data.tenant.id,
  expectedVersion:change.body.data.tenant.version,adminLiffId:'2010791619-admin',
  requestId:crypto.randomUUID()},'root');
 expect(confirmed.status).toBe(200,JSON.stringify(confirmed.body.error));
 expect(confirmed.body.data.tenant.line.adminLiffId).toBe('2010791619-admin');
 return confirmed.body.data.tenant;
}
test('AC-GLOBAL-LIFF-008 — merchant-browser fixture reads real argument-free global LIFF SQL RPC',async()=>{
 const h=await setup({origins:[base]});
 try{
  const publicLogin=await h.platformCall({action:'platform.admin-login.public'});
  expect(publicLogin.status).toBe(200,JSON.stringify(publicLogin.body));
  expect(publicLogin.body.data).toEqual({adminLiffId:'2010791619-vhevCvvD',version:1});
  expect(h.rpcCalls.filter(c=>c.name==='platform_default_admin_login_get')).toHaveLength(1);
 }finally{await h.db.close();}
});
test('AC-SYNC-004 — real browser keeps root review lists current when another manager submits qualification and merchant',async({page,context})=>{
 test.setTimeout(60000);
 const h=await setup({origins:[base]}),rootPage=await context.newPage();
 try{
  const manager=await wire(page,h,'manager'),root=await wire(rootPage,h,'root');
  await rootPage.goto(base+'/platform/');
  await expect(rootPage.locator('#platformWorkspace')).toBeVisible();
  await expect(rootPage.locator('#qualificationList article')).toHaveCount(0);
  await page.goto(base+'/admin/');
  await expect(page.locator('#qualificationWorkspace')).toBeVisible();
  await page.locator('#submitQualification').click();
  await expect(page.locator('#qualificationStatus')).toContainText('等待');
  await rootPage.bringToFront();
  // No rootPage.reload(): the live interval must consume the new committed row.
  await expect(rootPage.locator('#qualificationList article')).toHaveCount(1,{timeout:15000});
  await expect(rootPage.locator('#qualificationList article')).toContainText('商家管理員');
  await expect(rootPage.locator('#rootSyncStatus')).toContainText('已同步');
  await rootPage.locator('#qualificationList [data-review-decision="approved"]').click();
  await rootPage.locator('#confirmV2Review').click();
  await expect(rootPage.locator('#v2ReviewDialog')).not.toBeVisible();
  await page.bringToFront();
  await page.locator('#refreshApplication').click();
  await expect(page.locator('#myMerchantsWorkspace')).toBeVisible();
  await sendMerchant(page,'即時同步商家');
  await expect(page.locator('#pendingMerchantList article')).toHaveCount(1);await expect(page.locator('#merchantApplicationDialog')).not.toBeVisible();
  await rootPage.bringToFront();
  await expect(rootPage.locator('#applicationList article')).toHaveCount(1,{timeout:15000});
  await expect(rootPage.locator('#applicationList article')).toContainText('即時同步商家');
  await expect(rootPage.locator('#applicationList article')).toContainText('管理員：商家管理員');
  await expect(rootPage.locator('#applicationList article')).toContainText('LINE User ID：U');
  expect(root.calls.filter(x=>x.action==='platform.bootstrap').length).toBeGreaterThan(1);
  expect(root.calls.filter(x=>x.action==='platform.qualification.list').length).toBeGreaterThan(1);
  expect(manager.errors).toEqual([]);expect(root.errors).toEqual([]);
 }finally{await rootPage.close();await page.close();await h.db.close();}
});
async function installOperatorPermissions(h){
 for(const name of ['20261205162700_merchant_operator_action_grants.sql','20261211092000_merchant_owner_operation_grants.sql','20261221231000_root_merchant_operator_live_snapshot.sql'])
  await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8'));
}
for(const trigger of ['reconnect','foreground'])
test('AC-OP-GRANT-SYNC-001 open root permission editor reconciles a committed change: '+trigger,async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'grant-sync-shop','同步測試商家'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'同步管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const write=(expectedVersion,memberLineSettings)=>h.platformCall({
    action:'platform.root.merchant-settings.save',tenantId:tenant.id,targetLineUserId:h.other,
    expectedVersion,accessVersion:3,memberLineSettings,clientPageTitle:false,
  },'root');
  expect((await write(0,true)).status).toBe(200);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').filter({hasText:tenant.slug}).locator('[data-merchant-operator-open]').click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const person=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  await person.locator('summary').click();
  const line=person.getByLabel('LINE 設定',{exact:true});
  await expect(line).toBeChecked();
  const before=browser.calls.filter(c=>c.action==='platform.root.merchant-settings.list').length;
  const title=person.getByLabel('網頁抬頭',{exact:true});
  if(trigger==='reconnect')await title.check();
  // A second authenticated client commits via the real Edge handler and SQL.
  expect((await write(1,false)).status).toBe(200);
  if(trigger==='reconnect')await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(line).not.toBeChecked({timeout:7500});
  await expect(person).toHaveAttribute('open','');
  if(trigger==='reconnect'){
   await expect(title).toBeChecked();
   await person.getByRole('button',{name:'更新核准功能',exact:true}).click();
   await expect(person.getByRole('status')).toContainText('權限已儲存');
   const payload=browser.calls.filter(c=>c.action==='platform.root.merchant-settings.save').at(-1);
   expect(payload).toMatchObject({expectedVersion:2,accessVersion:3,memberLineSettings:false,clientPageTitle:true});
  }
  expect(browser.calls.filter(c=>c.action==='platform.root.merchant-settings.list').length).toBeGreaterThan(before);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC-OP-GRANT-SYNC-002 open root dialog refreshes the selected operator status without losing another draft',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-sync-shop','操作同步商家'));
  await installOperatorPermissions(h);
  const editor='U'+'6'.repeat(32);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'甲管理員','operator_admin','active',3,'{"points":true}'),
          ($1,$3,'乙管理員','operator_admin','active',4,'{"points":true}')`,[tenant.id,h.other,editor]);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').filter({hasText:tenant.slug}).locator('[data-merchant-operator-open]').click();
  const dialog=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const a=dialog.locator(`[data-operator-line-user-id="${h.other}"]`);
  const b=dialog.locator(`[data-operator-line-user-id="${editor}"]`);
  await a.locator('summary').click();
  await b.locator('summary').click();
  const draft=b.getByLabel('網頁抬頭',{exact:true});
  await draft.check();
  const suspend=await h.platformCall({action:'platform.root.merchant-operator.review',tenantId:tenant.id,targetLineUserId:h.other,
    expectedVersion:3,decision:'suspended'},'root');
  expect(suspend.status).toBe(200,JSON.stringify(suspend.body));
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(a.locator('[data-status]')).toHaveText('已停權',{timeout:7500});
  await expect(a.getByLabel('網頁抬頭',{exact:true})).toHaveCount(0);
  await expect(b).toHaveAttribute('open','');
  await expect(draft).toBeChecked();
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC-OP-GRANT-SYNC-003 expanded owner controls reconcile only this merchant and reject ordinary readers',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'owner-sync-shop','原申請同步商家'));
  const {tenant:other}=await h.review(await h.submit(h.owner,'owner-sync-other','另一商家'));
  await installOperatorPermissions(h);
  const request={action:'platform.root.merchant-settings.list',tenantId:tenant.id,live:true,includeOwner:true};
  expect((await h.platformCall(request,'manager')).status).toBe(403);
  const write=(expectedVersion,actionGrants)=>h.platformCall({action:'platform.root.merchant-owner-permissions.save',
    tenantId:tenant.id,targetLineUserId:h.owner,expectedVersion,featureGrants:{points:true},actionGrants},'root');
  expect((await write(0,['points.grant'])).status).toBe(200);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').locator(`[data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const owner=modal.locator(`[data-merchant-owner-line-user-id="${h.owner}"]`);
  await owner.locator('summary').click();
  await expect(owner.getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await expect(owner.locator('input[value="points.grant"]')).toBeChecked();
  expect((await write(1,['points.manage'])).status).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(owner.locator('input[value="points.grant"]')).not.toBeChecked({timeout:7500});
  await expect(owner.locator('input[value="points.manage"]')).toBeChecked();
  await modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  const priorGlobalReads=browser.calls.filter(c=>c.action==='platform.root.merchant-operator.list').length;
  await page.locator('#tenantList .tenant-card').locator(`[data-merchant-operator-open="${other.id}"]`).click();
  await owner.locator('summary').click();
  await expect(owner.getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await expect(owner.locator('input[value="points.manage"]')).not.toBeChecked();
  expect(browser.calls.filter(c=>c.action==='platform.root.merchant-operator.list')).toHaveLength(priorGlobalReads);
  expect(browser.calls.some(c=>c.action===request.action&&c.tenantId===tenant.id&&c.includeOwner===true)).toBe(true);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-DIRECT-01 owner direct editor retries reads, retains unsaved grants and reloads conflicts without overwriting',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'direct-grant-reload','個人權限重新載入'));
  await installOperatorPermissions(h);
  const action='platform.root.merchant-owner-permissions.';
  const write=(expectedVersion,actionGrants)=>h.platformCall({action:action+'save',
   tenantId:tenant.id,targetLineUserId:h.owner,expectedVersion,featureGrants:{points:true},actionGrants},'root');
  expect((await write(0,['points.grant'])).status).toBe(200);
  const browser=await wire(page,h,'root');
  const attempts={get:0,save:0};
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request(),key=req.method()==='POST'?req.postDataJSON().action:'';
   if(!key.startsWith(action))return route.fallback();
   const kind=key.slice(action.length);
   attempts[kind]++;
   // Inject the competing write after dispatch, so the live poll cannot win the race.
   if(kind==='save'&&attempts.save===3)
    expect((await write(3,['points.manage'])).status).toBe(200);
   if(kind==='save'&&attempts.save===4)
    return route.fulfill({status:403,headers:{'access-control-allow-origin':base},
     json:{ok:false,error:{code:'PLATFORM_ROOT_REQUIRED',message:'已無設定權限'}}});
   if(attempts[kind]!==1)return route.fallback();
   return route.fulfill({status:503,headers:{'access-control-allow-origin':base},
    json:{ok:false,error:{code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法完成操作'}}});
  });
  await page.emulateMedia({colorScheme:'dark'});
  await page.setViewportSize({width:320,height:720});
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').locator(`[data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const summary=owner.locator('summary');
  const group=owner.getByRole('group',{name:'個人功能權限',exact:true});
  const retry=group.getByRole('button',{name:'重新讀取個人功能權限'});
  const save=group.getByRole('button',{name:'儲存個人功能權限'});
  const status=group.getByRole('status');
  const grant=group.locator('input[value="points.grant"]');
  const manage=group.locator('input[value="points.manage"]');
  await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
  await summary.press('Enter');
  await expect(retry).toBeVisible();
  await expect(save).toHaveCount(0);
  await retry.press('Enter');
  await expect(grant).toBeChecked();
  await expect(save).toBeFocused();
  await expect(save).toBeInViewport({ratio:0.9});
  expect(attempts.get).toBe(2);
  await manage.check();
  await expect(status).toContainText('尚未儲存');
  await summary.press('Enter');
  await expect(group).toBeHidden();
  await summary.press('Enter');
  await expect(manage).toBeChecked();
  expect(attempts.save).toBe(0);
  await save.click();
  await expect(status).toContainText('暫時無法完成操作');
  await expect(manage).toBeChecked();
  await expect(save).toBeEnabled();
  await expect(save).toBeFocused();
  await expect(save).toBeInViewport({ratio:0.9});
  await save.press('Enter');
  await expect(status).toContainText('個人功能權限已儲存');
  await expect(save).toBeFocused();
  await expect(save).toBeInViewport({ratio:0.9});
  expect(attempts.save).toBe(2);
  await grant.uncheck();
  expect((await write(2,['points.grant'])).status).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(status).toContainText('保留草稿');
  await expect(save).toBeDisabled();
  await expect(grant).not.toBeChecked();
  await expect(manage).toBeChecked();
  await retry.click();
  await expect(grant).toBeChecked();
  await expect(manage).not.toBeChecked();
  await expect(save).toBeEnabled();
  await expect(save).toBeFocused();
  await expect(save).toBeInViewport({ratio:0.9});
  expect(attempts.save).toBe(2);
  expect(attempts.get).toBe(3);
  // The server can also report a conflict before any live refresh arrives.
  await manage.check();
  await save.click();
  await expect(status).toContainText('保留草稿');
  await expect(grant).toBeChecked();
  await expect(save).toBeDisabled();
  await expect(retry).toBeFocused();
  await expect(retry).toBeInViewport({ratio:0.9});
  await retry.press('Enter');
  await expect(grant).not.toBeChecked();
  await expect(manage).toBeChecked();
  await grant.check();
  await save.click();
  await expect(status).toContainText('無法調整個人權限');
  await expect(save).toHaveCount(0);
  await expect(retry).toHaveCount(0);
  await expect(grant).toHaveCount(0);
  expect(attempts.save).toBe(4);
  expect(await modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-FOCUS a fast reply transfers focus and a slow reply respects a different focused control',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-focus','個人權限焦點'),'approved',h.features(['membership','points']));
  await installOperatorPermissions(h);
  const action='platform.root.merchant-owner-permissions.';
  const read=await h.platformCall({action:action+'get',tenantId:tenant.id},'root');
  expect(read.status).toBe(200);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const retry=owner.getByRole('button',{name:'重新讀取個人功能權限'});
  const save=owner.getByRole('button',{name:'儲存個人功能權限'});
  const close=modal.getByRole('button',{name:'關閉一般管理員審核視窗'});
  // Resolve before the next paint, while WebKit can still report the disabled button as focused.
  await page.evaluate(({action,tenantId,body})=>{
   const original=window.fetch;
   let reads=0,saves=0;
   window.fetch=async(url,init)=>{
    const request=typeof init?.body==='string'&&init.body.includes(action)?JSON.parse(init.body):{};
    if(request.tenantId===tenantId&&request.action?.startsWith(action)){
     const get=request.action===action+'get';
     const attempt=get?++reads:++saves;
     if(get&&attempt===1)return Response.json({ok:false,error:{code:'SYNTHETIC_UNAVAILABLE'}},{status:503});
     if(attempt>(get?2:1))await new Promise(resolve=>{window.finishOwnerRequest=resolve;});
     return get?Response.json(body):Response.json({ok:false,error:{code:'PLATFORM_CONFLICT'}},{status:409});
    }
    return original(url,init);
   };
  },{action,tenantId:tenant.id,body:read.body});
  await owner.locator('summary').press('Enter');
  await retry.press('Enter');
  await expect(save).toBeFocused();
  await owner.locator('input[value="points"]').uncheck();
  await save.press('Enter');
  await expect(retry).toBeFocused();
  const moveDuring=async trigger=>{
   await trigger.press('Enter');
   await page.waitForFunction(()=>typeof window.finishOwnerRequest==='function');
   await close.focus();
   await page.evaluate(()=>{window.finishOwnerRequest();delete window.finishOwnerRequest;});
  };
  await moveDuring(retry);
  await expect(save).toBeEnabled();
  await expect(close).toBeFocused();
  await owner.locator('input[value="points"]').uncheck();
  await moveDuring(save);
  await expect(retry).toBeVisible();
  await expect(close).toBeFocused();
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-DIRECT-02 late owner reads stay in their merchant and leaving a draft needs confirmation',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 const delayed=Promise.withResolvers();
 try{
  await h.qualify();
  const {tenant:a}=await h.review(await h.submit(h.owner,'owner-delay-a','個人權限甲'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'owner-delay-b','個人權限乙'));
  await installOperatorPermissions(h);
  const action='platform.root.merchant-owner-permissions.';
  expect((await h.platformCall({action:action+'save',tenantId:a.id,targetLineUserId:h.owner,
   expectedVersion:0,featureGrants:{points:true},actionGrants:['points.manage']},'root')).status).toBe(200);
  const browser=await wire(page,h,'root');
  const isOwnerRead=req=>req.url().endsWith('/platform-api')&&req.method()==='POST'&&req.postDataJSON().action===action+'get';
  const reads=[];
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(isOwnerRead(req)){
    const {tenantId}=req.postDataJSON();
    reads.push(tenantId);
    if(tenantId===a.id)await delayed.promise;
   }
   return route.fallback();
  });
  await page.goto(base+'/platform/');
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const group=owner.getByRole('group',{name:'個人功能權限',exact:true});
  const open=async id=>{
   await page.locator('#tenantList .tenant-card').locator(`[data-merchant-operator-open="${id}"]`).click();
   await owner.locator('summary').click();
  };
  const close=modal.getByRole('button',{name:'關閉一般管理員審核視窗'});
  await open(a.id);
  await expect(group).toHaveAttribute('aria-busy','true');
  await expect.poll(()=>reads).toEqual([a.id]);
  await close.click();
  await open(b.id);
  const points=group.locator('input[value="points"]');
  await expect(points).toBeChecked();
  await points.uncheck();
  await expect(group.getByRole('status')).toContainText('尚未儲存');
  const late=page.waitForResponse(res=>isOwnerRead(res.request())&&res.request().postDataJSON().tenantId===a.id);
  delayed.resolve();
  await (await late).finished();
  await expect(group).toContainText('沿用整店開通功能');
  await expect(points).not.toBeChecked();
  expect(reads).toEqual([a.id,b.id]);
  const warnings=[];
  page.removeAllListeners('dialog');
  page.on('dialog',async dialog=>{warnings.push(dialog.message());await dialog.dismiss();});
  const filter=modal.locator('#merchantOperatorStatusFilter');
  await filter.selectOption('pending');
  await expect(filter).toHaveValue('current');
  await close.click();
  await page.keyboard.press('Escape');
  await expect.poll(()=>warnings.length).toBe(3);
  expect(warnings.every(text=>text.includes('未儲存'))).toBe(true);
  await expect(points).not.toBeChecked();
  page.removeAllListeners('dialog');
  page.once('dialog',dialog=>dialog.accept());
  await close.click();
  await expect(modal).not.toBeVisible();
  await open(b.id);
  await expect(points).toBeChecked();
  expect(reads).toEqual([a.id,b.id,b.id]);
  expect(browser.calls.filter(call=>call.action.endsWith('.save'))).toHaveLength(0);
  expect(browser.errors).toEqual([]);
 }finally{delayed.resolve();await page.close();await h.db.close();}
});

test('AC417-DIRECT-03 initial and manual operator list responses preserve edits made during the read',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 const holds=[Promise.withResolvers(),Promise.withResolvers()];
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-list-delay','名單讀取延遲'));
  await installOperatorPermissions(h);
  const browser=await wire(page,h,'root');
  let requests=0;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(req.method()==='POST'&&req.postDataJSON().action==='platform.root.merchant-operator.list')
    await holds[requests++]?.promise;
   await route.fallback();
  });
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const points=owner.locator('input[value="points"]');
  const line=owner.getByLabel('LINE 設定',{exact:true});
  const reload=modal.getByRole('button',{name:'更新名單'});
  await owner.locator('summary').click();
  await expect.poll(()=>requests).toBe(1);
  await points.uncheck();
  await owner.getByRole('button',{name:'儲存個人功能權限'}).click();
  await expect(owner.getByRole('status')).toContainText('請稍後再儲存');
  holds[0].resolve();
  await expect(reload).toBeEnabled();
  await expect(owner).toHaveAttribute('open','');
  await expect(points).not.toBeChecked();
  await expect(line).toBeChecked();
  await points.check();
  await reload.click();
  await expect.poll(()=>requests).toBe(2);
  await points.uncheck();
  await line.uncheck();
  const title=owner.getByLabel('網頁抬頭',{exact:true});
  await expect(title).toBeChecked();
  expect((await h.platformCall({action:'platform.root.merchant-settings.save',tenantId:tenant.id,
   targetLineUserId:h.owner,expectedVersion:0,accessVersion:0,memberLineSettings:true,clientPageTitle:false},'root')).status).toBe(200);
  holds[1].resolve();
  await expect(reload).toBeEnabled();
  await expect(title).not.toBeChecked();
  expect(browser.calls.filter(c=>c.action==='platform.root.merchant-settings.list'&&!c.live)).toHaveLength(2);
  await expect(owner).toHaveAttribute('open','');
  await expect(points).not.toBeChecked();
  await expect(line).not.toBeChecked();
  await expect(owner.getByRole('status')).toContainText('尚未儲存');
  expect(browser.calls.filter(c=>c.action==='platform.root.merchant-owner-permissions.get')).toHaveLength(1);
  expect(browser.calls.filter(c=>c.action.endsWith('.save'))).toHaveLength(0);
  expect(browser.errors).toEqual([]);
 }finally{for(const hold of holds)hold.resolve();await page.close();await h.db.close();}
});

test('AC417-DIRECT-04 a revoked shop loses all open controls and drafts, a temporary sync failure preserves them',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'grant-lifecycle','同步中停用'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const browser=await wire(page,h,'root');
  let failure;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(!failure||req.method()!=='POST'||!req.postDataJSON().live)return route.fallback();
   const {status,code,message}=failure;
   return route.fulfill({status,headers:{'access-control-allow-origin':base},json:{ok:false,error:{code,message}}});
  });
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const other=modal.locator('[data-operator-line-user-id]');
  const points=owner.locator('input[value="points"]');
  const line=owner.getByLabel('LINE 設定',{exact:true});
  const title=other.getByLabel('網頁抬頭',{exact:true});
  const sync=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await owner.locator('summary').click();
  await other.locator('summary').click();
  await line.uncheck();
  await points.uncheck();
  await title.check();
  failure={status:503,code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法同步'};
  await sync();
  await expect(modal).toContainText('暫時無法同步');
  await expect(points).not.toBeChecked();
  await expect(line).not.toBeChecked();
  await expect(title).toBeChecked();
  await expect(owner.getByRole('button',{name:'儲存個人功能權限'})).toBeEnabled();
  failure=null;
  await h.db.query("update platform_private.tenants set status='suspended' where id=$1",[tenant.id]);
  await sync();
  await expect(modal).toContainText('授權已停用');
  const list=modal.locator('#merchantOperatorReviewList');
  await expect(list.locator('input, button')).toHaveCount(0);
  await modal.locator('select').selectOption('active');
  await expect(list.locator('input, button')).toHaveCount(0);
  await h.db.query("update platform_private.tenants set status='active' where id=$1",[tenant.id]);
  await sync();
  await owner.locator('summary').click();
  await other.locator('summary').click();
  await expect(points).toBeChecked();
  await expect(line).toBeChecked();
  await expect(title).not.toBeChecked();
  failure={status:404,code:'PLATFORM_TENANT_NOT_FOUND',message:'找不到商家'};
  await sync();
  await expect(modal).toContainText('找不到商家');
  await expect(list.locator('input, button')).toHaveCount(0);
  expect(browser.calls.filter(c=>c.action.endsWith('.save')||c.action.endsWith('.review'))).toEqual([]);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

for(const operation of ['get','save'])test('AC417-DIRECT-07 owner '+operation+' reporting an unavailable tenant clears every editor even when the next refresh fails',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'owner-unavailable-'+operation,'商家權限中止'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const browser=await wire(page,h,'root');
  let phase='initial',denials=0;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(req.method()!=='POST'||phase==='initial')return route.fallback();
   const body=req.postDataJSON();
   if(phase==='deny'&&body.action==='platform.root.merchant-owner-permissions.'+operation){
    denials++;
    return route.fulfill({status:404,headers:{'access-control-allow-origin':base},
     json:{ok:false,error:{code:'PLATFORM_TENANT_NOT_FOUND',message:'找不到商家'}}});
   }
   if(body.live)return route.fulfill({status:503,headers:{'access-control-allow-origin':base},
    json:{ok:false,error:{code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法同步'}}});
   return route.fallback();
  });
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const list=modal.locator('#merchantOperatorReviewList');
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const other=modal.locator('[data-operator-line-user-id]');
  const title=other.getByLabel('網頁抬頭',{exact:true});
  const grant=other.locator('input[value="points.grant"]');
  await other.locator('summary').click();
  await other.getByRole('button',{name:/^會員與集點/}).click();
  await grant.check();
  await title.check();
  await expect(other.getByRole('button',{name:'更新核准功能',exact:true})).toBeEnabled();
  phase='deny';
  await owner.locator('summary').click();
  if(operation==='save'){
   await expect(owner.locator('input[value="points"]')).toBeChecked();
   await owner.getByRole('button',{name:'儲存個人功能權限'}).click();
  }
  await expect.poll(()=>denials).toBe(1);
  await expect(list.locator('input, button')).toHaveCount(0);
  await expect(modal).toContainText('找不到商家');
  const sync=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await sync();
  await expect(modal).toContainText('暫時無法同步');
  await expect(list.locator('input, button')).toHaveCount(0);
  phase='initial';
  await sync();
  await other.locator('summary').click();
  await other.getByRole('button',{name:/^會員與集點/}).click();
  await expect(grant).not.toBeChecked();
  await expect(title).not.toBeChecked();
  expect(browser.calls.filter(c=>c.action.endsWith('.save')||c.action.endsWith('.review'))).toEqual([]);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

for(const person of ['owner','operator'])test('AC417-DIRECT-10 '+person+' keeps the committed settings notice when the shop disappears during the next write',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'partial-'+person,'中途停用商家'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const isOwner=person==='owner';
  const target=isOwner?h.owner:h.other;
  const second=isOwner?'platform.root.merchant-owner-permissions.save':'platform.root.merchant-operator.review';
  const browser=await wire(page,h,'root');
  const writes=[];
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(req.method()==='POST'){
    const {action}=req.postDataJSON();
    if(/\.(save|review)$/.test(action))writes.push(action);
    if(action===second){
     await h.db.query("update platform_private.tenants set status='suspended' where id=$1",[tenant.id]);
    }
   }
   return route.fallback();
  });
  await page.goto(base+'/platform/');
  await page.locator('#tenantList [data-merchant-operator-open="'+tenant.id+'"]').click();
  const panel=page.locator('#merchantOperatorReview');
  const row=panel.locator(isOwner?'[data-merchant-owner-line-user-id]':'[data-operator-line-user-id]');
  await row.locator('summary').click();
  const line=row.getByLabel('LINE 設定',{exact:true});
  await expect(line).toBeVisible();
  await line.setChecked(!isOwner);
  await row.getByRole('button',{name:/^會員與集點/}).click();
  await row.locator('input[value="points.grant"]').check();
  await row.getByRole('button',{name:isOwner?'儲存個人功能權限':'更新核准功能',exact:true}).click();
  await expect(panel.locator('#merchantOperatorReviewList input, #merchantOperatorReviewList button')).toHaveCount(0);
  expect(writes).toEqual(['platform.root.merchant-settings.save',second]);
  const {rows}=await h.db.query('select version,member_line from platform_private.merchant_setting_grants where tenant_id=$1 and admin_line_user_id=$2',[tenant.id,target]);
  expect(rows).toEqual([{version:1,member_line:!isOwner}]);
  await expect(panel).toContainText('LINE 與網頁抬頭已儲存，其餘功能請重新確認。');
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

for(const trigger of ['sync','review'])test(`AC417-DIRECT-09 ${trigger} revocation survives another revoked shop and restores only a fresh operator list`,async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant:a}=await h.review(await h.submit(h.owner,'lost-a-'+trigger,'失效商家甲'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'lost-b-'+trigger,'失效商家乙'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[a.id,h.other]);
  const browser=await wire(page,h,'root');
  let offline=false;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   const body=req.method()==='POST'?req.postDataJSON():{};
   if(offline&&body.tenantId===a.id&&body.action==='platform.root.merchant-settings.list')
    return route.fulfill({status:503,headers:{'access-control-allow-origin':base},
      json:{ok:false,error:{code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法核對甲店'}}});
   return route.fallback();
  });
  await page.goto(base+'/platform/');
  const open=t=>page.locator(`#tenantList [data-merchant-operator-open="${t.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const close=()=>modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  const sync=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
  const list=modal.locator('#merchantOperatorReviewList');
  const other=list.locator('[data-operator-line-user-id]');
  const controls=list.locator('input, button');
  await open(a);
  await other.locator('summary').click();
  await expect(other.getByLabel('網頁抬頭',{exact:true})).toBeVisible();
  await h.db.query("update platform_private.tenants set status='suspended' where id in ($1,$2)",[a.id,b.id]);
  if(trigger==='review'){
   offline=true;
   await other.getByRole('button',{name:'更新核准功能'}).click();
  }else await sync();
  await expect(modal).toContainText('授權已停用');
  await expect(controls).toHaveCount(0);
  await close();
  await open(b);
  await expect(modal).toContainText('授權已停用');
  await expect(controls).toHaveCount(0);
  await close();
  offline=true;
  await open(a);
  await expect(modal).toContainText('暫時無法核對甲店');
  await expect(controls).toHaveCount(0);
  await close();
  await h.db.query("update platform_private.tenants set status='active' where id=$1",[a.id]);
  await h.db.query('delete from platform_private.merchant_admin_grants where tenant_id=$1 and login_line_user_id=$2',[a.id,h.other]);
  offline=false;
  await open(a);
  await expect(list.locator('[data-merchant-owner-line-user-id]')).toHaveCount(1);
  await expect(other).toHaveCount(0);
  expect(browser.calls.filter(c=>c.action.endsWith('.review'))).toHaveLength(trigger==='review'?1:0);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-DIRECT-05 saving a different operator preserves a draft without submitting it or overriding a new version',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-drafts','共同管理員草稿'));
  await installOperatorPermissions(h);
  const other='U'+'6'.repeat(32);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'甲管理員','operator_admin','active',3,'{"points":true}'),
          ($1,$3,'乙管理員','operator_admin','active',4,'{"points":true}')`,[tenant.id,h.other,other]);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const a=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  const b=modal.locator(`[data-operator-line-user-id="${other}"]`);
  const line=a.getByLabel('LINE 設定',{exact:true});
  const title=a.getByLabel('網頁抬頭',{exact:true});
  const action=a.locator('input[value="points.grant"]');
  const save=person=>person.getByRole('button',{name:'更新核准功能',exact:true});
  const writes=()=>browser.calls.filter(c=>c.action.endsWith('.save')||c.action.endsWith('.review'));
  await a.locator('summary').click();
  await b.locator('summary').click();
  await a.getByRole('button',{name:/^會員與集點/}).click();
  await action.check();
  await line.check();
  const warnings=[];
  page.removeAllListeners('dialog');
  page.on('dialog',async dialog=>{warnings.push(dialog.message());await dialog.dismiss();});
  await modal.locator('select').selectOption('active');
  await expect(modal.locator('select')).toHaveValue('current');
  await modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  await page.keyboard.press('Escape');
  await expect.poll(()=>warnings.length).toBe(3);
  expect(warnings.every(text=>text.includes('未儲存'))).toBe(true);
  await expect(action).toBeChecked();
  await expect(line).toBeChecked();
  await expect(title).not.toBeChecked();
  expect((await h.platformCall({action:'platform.root.merchant-settings.save',tenantId:tenant.id,
   targetLineUserId:h.other,expectedVersion:0,accessVersion:3,memberLineSettings:false,clientPageTitle:true},'root')).status).toBe(200);
  await b.getByRole('button',{name:/^會員與集點/}).click();
  await b.locator('input[value="points.manage"]').check();
  await save(b).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('功能授權已更新');
  await expect(a).toHaveAttribute('open','');
  await expect(action).toBeChecked();
  await expect(title).toBeChecked();
  await expect(line).toBeChecked();
  await expect(save(a)).toBeEnabled();
  expect(writes()).toEqual([expect.objectContaining({targetLineUserId:other,expectedVersion:4,actionGrants:['points.manage']})]);
  const change=(expectedVersion,decision)=>h.platformCall({action:'platform.root.merchant-operator.review',
    tenantId:tenant.id,targetLineUserId:h.other,expectedVersion,decision,
    ...(decision==='active'?{features:{points:true},actionGrants:['points.manage']}:{})},'root');
  // A different administrator commits after we click Save and before the server handles our old version.
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(req.method()==='POST'&&req.postDataJSON().action==='platform.root.merchant-settings.save')
    expect((await change(3,'active')).status).toBe(200);
   return route.fallback();
  });
  const reloaded=page.waitForResponse(res=>{
   const req=res.request();
   if(!res.url().endsWith('/platform-api')||req.method()!=='POST')return false;
   const body=req.postDataJSON();
   return body.action==='platform.root.merchant-settings.list'&&!body.live;
  });
  await save(a).click();
  await (await reloaded).finished();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('名單版本已變動');
  await expect(save(a)).toBeDisabled();
  await expect(a.getByRole('status')).toContainText('保留草稿');
  await expect(action).toBeChecked();
  await expect(line).toBeChecked();
  await expect(line).toBeDisabled();
  await expect(title).toBeChecked();
  expect(writes()[1]).toMatchObject({targetLineUserId:h.other,expectedVersion:1,accessVersion:3});
  const fresh=await h.platformCall({action:'platform.root.merchant-settings.list',tenantId:tenant.id},'root');
  expect(fresh.body.data.administrators.find(x=>x.lineUserId===h.other).grants)
   .toMatchObject({version:1,memberLineSettings:false,clientPageTitle:true});
  expect((await change(4,'suspended')).status).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(a.locator('[data-status]')).toHaveText('已停權');
  await expect(line).toHaveCount(0);
  await expect(action).not.toBeChecked();
  expect(writes()).toHaveLength(2);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

for(const conflict of [false,true])test('AC417-DIRECT-08 filters and reopening must not unlock a stale '+(conflict?'conflicted':'committed')+' operator after list failure',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-after-write','核准後名單失敗'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const other=modal.locator('[data-operator-line-user-id]');
  const save=other.getByRole('button',{name:'更新核准功能'});
  const grant=other.locator('input[value="points.grant"]');
  await other.locator('summary').click();
  await other.getByRole('button',{name:/^會員與集點/}).click();
  await grant.check();
  let unavailable=true,submits=0;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   const body=req.method()==='POST'?req.postDataJSON():{};
   if(body.action==='platform.root.merchant-operator.review'){
    submits++;
    if(conflict)return route.fulfill({status:409,headers:{'access-control-allow-origin':base},
     json:{ok:false,error:{code:'PLATFORM_CONFLICT',message:'名單版本已變更'}}});
   }
   if(unavailable&&(body.action==='platform.root.merchant-operator.list'||body.live))
    return route.fulfill({status:503,headers:{'access-control-allow-origin':base},
     json:{ok:false,error:{code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法更新名單'}}});
   return route.fallback();
  });
  await save.click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText(conflict?'名單版本已變動':'暫時無法更新名單');
  await expect(save).toBeDisabled();
  const select=modal.locator('select');
  await select.selectOption('active');
  await expect(select).toHaveValue('active');
  await other.locator('summary').click();
  await expect(save).toBeDisabled();
  await expect(grant).toBeDisabled();
  await modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  await other.locator('summary').click();
  await expect(save).toBeDisabled();
  await expect(grant).toBeDisabled();
  unavailable=false;
  await modal.getByRole('button',{name:'更新名單'}).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('已更新管理員名單');
  await other.locator('summary').click();
  await expect(save).toBeEnabled();
  await expect(grant).toBeChecked({checked:!conflict});
  expect(submits).toBe(1);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-DIRECT-06 an accepted review followed by a failed list refresh locks the old row without replaying it',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'operator-after-write','核准後名單失敗'));
  await installOperatorPermissions(h);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const browser=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  await page.locator(`#tenantList [data-merchant-operator-open="${tenant.id}"]`).click();
  const modal=page.locator('#merchantOperatorReview');
  const owner=modal.locator('[data-merchant-owner-line-user-id]');
  const other=modal.locator('[data-operator-line-user-id]');
  const line=owner.getByLabel('LINE 設定',{exact:true});
  const save=other.getByRole('button',{name:'更新核准功能'});
  const grant=other.locator('input[value="points.grant"]');
  await owner.locator('summary').click();
  await line.uncheck();
  await other.locator('summary').click();
  await other.getByRole('button',{name:/^會員與集點/}).click();
  await grant.check();
  let unavailable=true;
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   const body=req.method()==='POST'?req.postDataJSON():{};
   if(unavailable&&(body.action==='platform.root.merchant-operator.list'||body.live))
    return route.fulfill({status:503,headers:{'access-control-allow-origin':base},
     json:{ok:false,error:{code:'SYNTHETIC_UNAVAILABLE',message:'暫時無法更新名單'}}});
   return route.fallback();
  });
  await save.click();
  await expect(other.getByRole('status')).toContainText('變更已儲存');
  await expect(save).toBeDisabled();
  await expect(grant).toBeDisabled();
  await expect(line).not.toBeChecked();
  unavailable=false;
  await modal.getByRole('button',{name:'更新名單'}).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('已更新管理員名單');
  await other.locator('summary').click();
  await expect(grant).toBeChecked();
  await expect(save).toBeEnabled();
  await expect(line).not.toBeChecked();
  expect(browser.calls.filter(c=>c.action.endsWith('.review'))).toHaveLength(1);
  expect(browser.calls.filter(c=>c.action.endsWith('.save'))).toHaveLength(0);
  // A settings denial may apply only to this operator. Keep the owner's unrelated draft.
  await other.getByLabel('LINE 設定',{exact:true}).check();
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request();
   if(req.method()==='POST'&&req.postDataJSON().action==='platform.root.merchant-settings.save')
    expect((await h.platformCall({action:'platform.root.merchant-operator.review',tenantId:tenant.id,
     targetLineUserId:h.other,expectedVersion:4,decision:'suspended'},'root')).status).toBe(200);
   return route.fallback();
  });
  await save.click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('已無法調整');
  await expect(save).toHaveCount(0);
  await expect(line).not.toBeChecked();
  expect(browser.calls.filter(c=>c.action.endsWith('.save'))).toHaveLength(1);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC-SETTINGS-GRANT-003 — LINE and title are grouped within each approved administrator on mobile',async({page})=>{
 test.setTimeout(45000);const h=await setup({origins:[base]});
 try{
  await h.qualify();const {tenant:a}=await h.review(await h.submit(h.owner,'settings-scope-a','設定店家 A'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'settings-scope-b','設定店家 B'));
  await installOperatorPermissions(h);
  const pending='U'+'5'.repeat(32);
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'一般管理員甲','operator_admin','active',3,'{"points":true}'),
      ($1,$3,'待審管理員乙','notification_admin','pending',1,'{}')`,[a.id,h.other,pending]);
  await h.platformCall({action:'platform.root.merchant-settings.save',tenantId:a.id,targetLineUserId:h.other,
    expectedVersion:0,accessVersion:3,memberLineSettings:true,clientPageTitle:false},'root').then(result=>expect(result.status).toBe(200));
  const browser=await wire(page,h,'root');
  await page.setViewportSize({width:390,height:844});
  // Keep the automatic five-second reconciliation separate from foreground reads.
  const now=Date.now();
  await page.clock.install({time:now});
  await page.clock.pauseAt(now+1000);
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').filter({hasText:a.slug}).locator('[data-merchant-operator-open]').click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const operator=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  const pendingCard=modal.locator(`[data-operator-line-user-id="${pending}"]`);
  const owner=modal.locator(`[data-merchant-owner-line-user-id="${h.owner}"]`);
  const permissionGroup=card=>card.getByRole('group',{name:'此管理員獨立功能權限'});
  const operations=card=>permissionGroup(card).getByRole('group',{name:'此管理員的功能及操作',exact:true});
  const line=card=>operations(card).getByLabel('LINE 設定',{exact:true});
  const title=card=>operations(card).getByLabel('網頁抬頭',{exact:true});
  const name=card=>operations(card).getByLabel('修改商家名稱',{exact:true});
  const inlineOptions=async card=>{
    await expect(operations(card).locator('.merchant-operator-features > label').filter({hasText:/^(LINE 設定|網頁抬頭)$/})).toHaveCount(2);
    await expect(permissionGroup(card).getByLabel('LINE 設定',{exact:true})).toHaveCount(1);
    await expect(permissionGroup(card).getByLabel('網頁抬頭',{exact:true})).toHaveCount(1);
  };
  await operator.locator('summary').click();
  await expect(modal.getByRole('group',{name:'設定權限',exact:true})).toHaveCount(0);
  await inlineOptions(operator);
  await expect(line(operator)).toBeChecked();await expect(title(operator)).not.toBeChecked();
  await expect(name(operator)).not.toBeChecked();
  await name(operator).check();
  await expect(line(pendingCard)).toHaveCount(0);
  await expect(modal.getByText('獨立設定權限',{exact:true})).toHaveCount(0);
  await expect(modal.getByText('一般管理員甲',{exact:true})).toHaveCount(1);
  await expect.poll(()=>modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await expect(modal.getByRole('button',{name:'儲存 LINE 與網頁抬頭權限',exact:true})).toHaveCount(0);
  await title(operator).check();
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-settings.save')).toHaveLength(0);
  await operator.getByRole('button',{name:'更新核准功能',exact:true}).click();
  await expect(operator.getByRole('status')).toContainText('權限已儲存');
  await owner.locator('summary').click();
  await expect(permissionGroup(owner).getByRole('button',{name:'調整已核准功能',exact:true})).toHaveCount(0);
  await expect(permissionGroup(owner).getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await inlineOptions(owner);
  await expect(line(owner)).toBeChecked();await expect(title(owner)).toBeChecked();
  await expect(name(owner)).toBeChecked();
  await owner.getByRole('button',{name:'調整已核准功能',exact:true}).click({timeout:2500});
  const merchantGrant=page.getByRole('dialog',{name:'調整已核准功能',exact:true});
  await expect(merchantGrant).toBeVisible();
  await expect(merchantGrant.locator('#grantDescription')).toContainText(a.slug);
  await expect(merchantGrant.getByText('功能細項與數量限制',{exact:true})).toBeVisible();
  await merchantGrant.getByRole('button',{name:'取消',exact:true}).click();
  await expect(owner).toBeVisible();
  expect(browser.calls.filter(call=>call.action==='platform.tenant.features.save')).toHaveLength(0);
  await line(owner).uncheck();
  await owner.getByRole('button',{name:'儲存個人功能權限',exact:true}).click();
  await expect(owner.getByRole('status')).toContainText('權限已儲存');
  const writes=browser.calls.filter(call=>call.action==='platform.root.merchant-settings.save');
  expect(writes.map(({tenantId,targetLineUserId,memberLineSettings,clientPageTitle})=>
    [tenantId,targetLineUserId,memberLineSettings,clientPageTitle])).toEqual([[a.id,h.other,true,true],[a.id,h.owner,false,true]]);
  expect(writes.map(write=>write.merchantName)).toEqual([true,undefined]);
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-operator.review')).toHaveLength(0);
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-owner-permissions.save')).toHaveLength(0);
  const access=async business=>(await h.platformCall({action:'platform.settings.access',business})).body.data.permissions;
  expect(await access(a.slug)).toEqual({memberLineSettings:false,clientPageTitle:true});
  expect(await access(b.slug)).toEqual({memberLineSettings:true,clientPageTitle:true});
  // A single explicit click persists both changed permission categories, without switching tenants.
  // Saving this operator must not reset the same merchant's unsaved owner controls.
  const ownerPoints=operations(owner).locator('input[value="points"]');
  await ownerPoints.uncheck();
  await title(owner).uncheck();
  const operationsCount=browser.calls.length;
  const detail=operator.getByRole('group',{name:'操作細項'});
  await detail.getByRole('button',{name:/^會員與集點/}).click();
  await detail.getByLabel('發放點數',{exact:true}).check();
  await line(operator).uncheck();
  await operator.getByRole('button',{name:'更新核准功能',exact:true}).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('功能授權已更新');
  expect(browser.calls.slice(operationsCount).filter(call=>['platform.root.merchant-settings.save','platform.root.merchant-operator.review'].includes(call.action)))
    .toEqual([
      expect.objectContaining({action:'platform.root.merchant-settings.save',tenantId:a.id,targetLineUserId:h.other,accessVersion:3,memberLineSettings:false,clientPageTitle:true}),
      expect.objectContaining({action:'platform.root.merchant-operator.review',tenantId:a.id,targetLineUserId:h.other,expectedVersion:3,features:{points:true},actionGrants:['points.grant']}),
    ]);
  await expect(owner).toHaveAttribute('open','');
  await expect(ownerPoints).not.toBeChecked();
  await expect(title(owner)).not.toBeChecked();
  await expect(owner.getByRole('status')).toContainText('尚未儲存');
  await modal.getByRole('combobox',{name:'篩選此商家的一般管理員審核狀態'}).selectOption('pending');
  await expect(owner).toHaveCount(0);await expect(operator).toHaveCount(0);await expect(line(pendingCard)).toHaveCount(0);
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-settings.list').map(call=>call.tenantId)).toEqual([a.id,a.id]);
  await modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  await page.locator('#tenantList .tenant-card').filter({hasText:b.slug}).locator('[data-merchant-operator-open]').click();
  await owner.locator('summary').click();
  await expect(permissionGroup(owner).getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await inlineOptions(owner);
  await expect(line(owner)).toBeChecked();await expect(title(owner)).toBeChecked();
  await expect(name(owner)).toBeChecked();
  await expect(operator).toHaveCount(0);
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-settings.list').map(call=>call.tenantId)).toEqual([a.id,a.id,b.id]);
  await page.clock.fastForward(5000);
  const reads=()=>browser.calls.filter(call=>call.action==='platform.root.merchant-settings.list');
  await expect.poll(()=>reads().length).toBe(4);
  expect(reads().map(call=>call.tenantId)).toEqual([a.id,a.id,b.id,b.id]);
  expect(reads().map(call=>call.live===true)).toEqual([false,false,false,true]);
  expect(reads().at(-1).includeOwner).toBe(true);
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});
test('V2_REAL_HANDLER_JOURNEY — explicit qualification, root decisions, independent A/B, uncertain retry and scoped LINE saves',async({page,context},info)=>{
 test.setTimeout(60000);await page.setViewportSize({width:390,height:844});const h=await setup({origins:[base]}),rootPage=await context.newPage();try{
  const account=await wire(page,h,'manager',{loseAction:'platform.merchant.submit'}),reviewer=await wire(rootPage,h,'root');
  await page.goto(base+'/admin/');await expect(page.locator('#qualificationWorkspace')).toBeVisible();expect(await h.count('admin_qualifications')).toBe(0);expect(await h.count('applications')).toBe(0);
  await page.locator('#submitQualification').click();await expect(page.locator('#qualificationStatus')).toContainText('等待');expect(await h.count('admin_qualifications')).toBe(1);expect(await h.count('applications')).toBe(0);
  await rootPage.goto(base+'/platform/');await expect(rootPage.locator('#qualificationList article')).toHaveCount(1);await rootPage.locator('#qualificationList [data-review-decision="approved"]').click();await rootPage.locator('#confirmV2Review').click();await expect(rootPage.locator('#v2ReviewDialog')).not.toBeVisible();
  await page.locator('#refreshApplication').click();await expect(page.locator('#myMerchantsWorkspace')).toBeVisible();await expect(page.locator('#merchantApplicationDialog')).not.toBeVisible();await sendMerchant(page,'商家 A');await expect(page.locator('#submitMerchantApplication')).toHaveText('重試相同商家申請');await expect(page.locator('#merchantApplicationForm [name="businessName"]')).toBeDisabled();await page.locator('#submitMerchantApplication').click();
  await expect(page.locator('#pendingMerchantList article')).toHaveCount(1);await expect(page.locator('#myMerchantList article')).toHaveCount(0);expect(await h.count('applications')).toBe(1);const submits=account.calls.filter(x=>x.action==='platform.merchant.submit');expect(submits).toHaveLength(2);expect(submits[0]).toEqual(submits[1]);await expect(page.locator('[data-manage-merchant]')).toHaveCount(0);
  const a=(await h.list()).find(x=>x.businessName==='商家 A');expect(a.slug).toMatch(/^m-[a-f0-9]{32}$/);await reviewMerchant(rootPage,a.slug);
  await expect(rootPage.locator('#tenantList .tenant-card').filter({hasText:a.slug})).toContainText('管理員：商家管理員');
  await expect(rootPage.locator('#tenantList .tenant-card').filter({hasText:a.slug})).toContainText('LINE User ID：U');await page.locator('#refreshApplication').click();await expect(page.locator('[data-manage-merchant]')).toHaveCount(1);await expect(page.locator('[data-merchant-shared-settings]')).toHaveCount(1);await expect(page.locator('[data-merchant-shared-settings]')).toHaveText('設定會員端 LINE／綁定管理員通知');await expect(page.locator('[data-merchant-line]')).toHaveCount(0);const primaryAction=page.locator('[data-manage-merchant]').first();await expect(primaryAction).toHaveClass(/tenant-action-primary/);const mainColor=await page.evaluate(()=>{const node=document.createElement('div');node.style.backgroundColor='var(--platform-primary)';document.body.append(node);const color=getComputedStyle(node).backgroundColor;node.remove();return color;});await expect(primaryAction).toHaveCSS('background-color',mainColor);await expect(primaryAction).toHaveCSS('min-height','44px');
  await page.locator('#newMerchantApplication').click();await sendMerchant(page,'商家 B');await expect(page.locator('#myMerchantList article')).toHaveCount(1);await expect(page.locator('#pendingMerchantList article')).toHaveCount(1);await expect(page.locator('[data-manage-merchant]')).toHaveCount(1);const b=(await h.list()).find(x=>x.businessName==='商家 B');expect(b.slug).not.toBe(a.slug);await reviewMerchant(rootPage,b.slug,'rejected');
  await page.locator('#refreshApplication').click();const bCard=page.locator('#myMerchantList article').filter({hasText:b.slug});await expect(bCard).toContainText('請補上商家證明');await bCard.locator('[data-resubmit-merchant]').click();await page.locator('#merchantApplicationForm [name="businessName"]').fill('商家 B 修正');await page.locator('#submitMerchantApplication').click();await expect(page.locator('#pendingMerchantList article').filter({hasText:b.slug})).toContainText('等待商家審核');await expect(page.locator('#merchantApplicationDialog')).not.toBeVisible();
  await reviewMerchant(rootPage,b.slug,'approved','booking');await page.locator('#refreshApplication').click();await expect(page.locator('[data-manage-merchant]')).toHaveCount(2);await expect(page).toHaveURL(base+'/admin/');
  const last=account.calls.filter(x=>x.action==='platform.merchant.submit').at(-1);expect(last.expectedVersion).toBe(2);expect(last.slug).toBeUndefined();expect((await h.get(b.id)).slug).toBe(b.slug);expect(last.applicationId).toBeTruthy();for(const input of account.calls.filter(x=>/^platform\.(qualification|merchant)\./.test(x.action)))expect(input.business).toBeUndefined();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await configureRootAdminForBrowser(h,a.slug);
  await page.locator('#myMerchantList article').filter({hasText:a.slug}).locator('[data-manage-merchant]').click();
  await expect(page).toHaveURL(base+'/admin/?business='+a.slug);
  await page.goto(base+'/admin/?settings=shared&merchant='+a.slug);
  await expect(page.locator('#merchantSharedBusinessSelect')).toHaveValue(a.slug);
  const memberLine=page.locator('#merchantCentralLineMount');
  await expect(memberLine).toBeVisible();
  await expect(memberLine.locator('[data-business-line-feature=points] [name=pointsLiffId]')).toBeVisible();
  await expect(memberLine.locator('[data-business-line-feature=booking]')).toHaveCount(0);
  await expect(memberLine.locator('[name=adminLiffId], [name=adminChannelId]')).toHaveCount(0);
  await expect(page.locator('#merchantCentralSharedLineSettings #merchant-businessLineSharedForm')).toHaveCount(0);
  await expect(page.locator('#merchantCentralSharedLineSettings [name=adminLiffId], #merchantCentralSharedLineSettings [name=adminChannelId]')).toHaveCount(0);
  expect(account.calls.some(c=>c.action==='platform.shared-login.save'||c.action==='platform.notifications.save')).toBe(false);
  await page.goto(base+'/admin/workspace.html?business='+a.slug);/* The approved points panel canonicalizes its selected feature into the deep-link. */await expect(page).toHaveURL(base+'/admin/workspace.html?business='+a.slug+'&feature=points');await expect(page.locator('#merchantWorkspace')).toBeVisible();await expect(page.locator('#applicationWorkspace')).toBeHidden();await expect(page.locator('#merchantSharedLineSettings [data-business-line-shared]')).toHaveCount(0);await page.locator('#merchantLineSettingsTab').click();await expect(page.locator('#merchantSimpleLine [data-business-line-shared]')).toHaveCount(0);
  const lineForm=page.locator('#merchantSimpleLine [data-business-line-feature=points] > form'),lineStatus=page.locator('#merchantSimpleLine [data-business-line-feature=points] > [role=status]');
  await lineForm.locator('[name=pointsLiffId]').fill('2010123456-points-first');
  await expect(lineForm.locator('[name=channelSecret], [name=channelAccessToken], [name=messagingChannelId]')).toHaveCount(0);
  const notify=page.locator('#merchant-notification-points-member');await expect(notify.locator('select')).toHaveCount(0);
  await expect(notify.locator('[name=messagingChannelId]')).toHaveCount(1);await expect(notify.locator('[name=channelAccessToken]')).toHaveCount(1);
  await lineForm.getByRole('button',{name:/儲存.*入口設定/}).click();await expect(lineStatus).toContainText('已儲存');
  await lineForm.locator('[name=pointsLiffId]').fill('2010123456-points-a');await lineForm.getByRole('button',{name:/儲存.*入口設定/}).click();await expect(lineStatus).toContainText('已儲存');
  const tenants=(await h.db.query('select slug,line_config,module_line,features from platform_private.tenants order by slug')).rows;expect(tenants).toHaveLength(2);expect(tenants.find(t=>t.slug===a.slug).module_line.points.line.pointsLiffId).toBe('2010123456-points-a');expect(tenants.find(t=>t.slug===a.slug).features.points).toBe(true);expect(tenants.find(t=>t.slug===b.slug).line_config).toEqual({});expect(tenants.find(t=>t.slug===b.slug).module_line).toEqual({});expect(tenants.find(t=>t.slug===b.slug).features.booking).toBe(true);
  const publicEntry=await h.platformCall({action:'platform.business.public',business:a.slug,feature:'points'});expect(publicEntry.status).toBe(200);expect(publicEntry.body.data.line.pointsLiffId).toBe('2010123456-points-a');
  await page.locator('#backToMyMerchants').click();await expect(page).toHaveURL(base+'/admin/');await expect(page.locator('#myMerchantList article')).toHaveCount(2);expect(account.errors).toEqual([]);expect(reviewer.errors).toEqual([]);await info.attach('v2-my-merchants-mobile',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await rootPage.close();await page.close();await h.db.close();}
});
test('V2_REVOCATION — reads clear account cards and selected LINE secrets after qualification suspension',async({page,context})=>{
 test.setTimeout(45000);const h=await setup({origins:[base]}),settings=await context.newPage();try{
  const q=await h.qualify(),a=await h.submit(h.owner,'browser-revoke','Revocation');await h.review(a);const account=await wire(page,h),selected=await wire(settings,h);
  await page.goto(base+'/admin/');await expect(page.locator('[data-manage-merchant]')).toHaveCount(1);await settings.goto(base+'/admin/workspace.html?business=browser-revoke');await expect(settings.locator('#merchantWorkspace')).toBeVisible();await settings.locator('#merchantLineSettingsTab').click();const secret=settings.locator('#merchantSimpleLine [name=channelAccessToken]').first();await expect(secret.locator('xpath=ancestor::details[1]')).toHaveAttribute('open','');await secret.fill('unsaved-private-draft');
  await h.call('platform_review_admin_qualification',[h.root,q.id,q.version,'suspended','資格停用',crypto.randomUUID()]);await page.locator('#refreshApplication').click();await expect(page.locator('#myMerchantsWorkspace')).toBeHidden();await expect(page.locator('#myMerchantList article')).toHaveCount(0);await expect(page.locator('#qualificationStatus')).toContainText('停用');
  await settings.locator('#refreshApplication').click();await expect(settings.locator('#merchantWorkspace')).toBeHidden();await expect(settings.locator('#merchantSimpleLine form')).toHaveCount(0);expect(await settings.locator('#merchantLineForm [name="channelAccessToken"]').inputValue()).toBe('');expect(account.calls.filter(x=>x.action==='platform.qualification.submit')).toHaveLength(0);expect(selected.calls.filter(x=>/^platform\.(qualification|merchant)\./.test(x.action))).toHaveLength(0);expect(account.errors).toEqual([]);expect(selected.errors).toEqual([]);
 }finally{await settings.close();await page.close();await h.db.close();}
});

for(const width of [390,1280])test('LINE_SIMPLE_WORKSPACE_'+width+' — actual account-to-merchant setup, LIFF-only save, advanced validation and preserved links',async({page},info)=>{
 test.setTimeout(45000);await page.setViewportSize({width,height:900});const h=await setup({origins:[base]});try{
  await h.qualify();const slug='simple-line-'+width,a=await h.submit(h.owner,slug,'簡易 LINE 商家');await h.review(a,'approved',h.features(['membership','booking']));
  await configureRootAdminForBrowser(h,slug);
  const observed=await wire(page,h);await page.goto(base+'/admin/');
  await expect(page.locator('#myMerchantList [data-merchant-line]')).toHaveCount(0);
  await page.locator('#myMerchantList [data-merchant-shared-settings]').click();
  await expect(page.locator('#merchantSharedBusinessSelect')).toHaveValue(slug);
  await expect(page.locator('#merchantCentralSharedLineSettings #merchant-businessLineSharedForm')).toHaveCount(0);
  await expect(page.locator('#merchantCentralSharedLineSettings [name=adminLiffId], #merchantCentralSharedLineSettings [name=adminChannelId], #merchantCentralSharedLineSettings [name=channelAccessToken]')).toHaveCount(0);
  expect(observed.calls.some(call=>call.action==='platform.shared-login.save' || call.action==='platform.notifications.save')).toBe(false);
  await page.reload();
  const owned=(await h.db.query('select line_config from platform_private.tenants where slug=$1',[slug])).rows[0].line_config;
  expect(owned.adminLiffId).toBe('2010791619-admin');
  // Root alone writes administrative Login; merchant feature LIFF is still editable.
  await page.goto(base+'/admin/workspace.html?business='+slug);
  await expect(page.locator('#merchantOverviewPanel')).toBeVisible();
  await expect(page.locator('#merchantSharedLineSettings [data-business-line-shared]')).toHaveCount(0);
  await expect(page.locator('#merchantSharedLineSettings [href*="settings=shared"]')).toBeVisible();
  await page.locator('#merchantLineSettingsTab').click();
  const host=page.locator('#merchantSimpleLine');
  await expect(host).toBeVisible();await expect(page.locator('#merchantLineForm')).toBeHidden();
  await expect(host.getByRole('tab')).toHaveText(['會員卡','預約','技師']);
  const form=host.locator('[data-business-line-feature=membership] > form'),status=host.locator('[data-business-line-feature=membership] > [role=status]');
  await expect(form.locator('input:visible')).toHaveCount(2);
  await form.locator('[name=memberLiffId]').fill('https://liff.line.me/2010787602-member');
  await expect(form.locator('[name=memberChannelId]')).toHaveValue('2010787602');
  await form.getByRole('button',{name:/儲存.*入口設定/}).click();
  await expect(status).toContainText('已儲存');await expect(form.locator('input:visible')).toHaveCount(2);
  let saves=observed.calls.filter(c=>c.action==='platform.line.save');expect(saves).toHaveLength(1);expect(saves[0].business).toBe(slug);expect(saves[0].feature).toBe('membership');expect(saves[0].credentials).toEqual({channelAccessToken:'',channelSecret:''});
  await expect(form.locator('[name=memberChannelId]')).toBeVisible();
  await form.locator('[name=memberChannelId]').fill('2099999999');await form.getByRole('button',{name:/儲存.*入口設定/}).click();await expect(form.locator('[name=memberChannelId]')).toBeFocused();expect(observed.calls.filter(c=>c.action==='platform.line.save')).toHaveLength(1);
  await form.locator('[name=memberLiffId]').press('Enter');await expect(form.locator('[name=memberChannelId]')).toBeFocused();expect(observed.calls.filter(c=>c.action==='platform.line.save')).toHaveLength(1);
  await form.locator('[name=memberChannelId]').fill('2010787602');await form.getByRole('button',{name:/儲存.*入口設定/}).click();await expect(status).toContainText('已儲存');
  await expect(host.locator('[data-feature-client=membership]')).toHaveAttribute('href',base+'/member/?business='+slug);await expect(host.getByRole('link',{name:'開啟已儲存的 LINE 入口'})).toHaveAttribute('href','https://liff.line.me/2010787602-member/?business='+slug);
  await host.getByRole('tab',{name:'預約',exact:true}).click();
  await expect(host.locator('#merchant-notification-booking-admin')).toHaveCount(0);
  await expect(page.locator('#merchantSharedLineSettings #merchant-notification-booking-admin')).toHaveCount(0);
  await expect(page.locator('#merchantSharedLineSettings [data-merchant-shared-shortcut]')).toHaveCount(0);
  await expect(page.locator('#merchantAdminNoticeTest [data-admin-notification-test-send]')).toBeDisabled();
  await expect(page.locator('#merchantAdminNoticeTest [role=status]')).toContainText('管理員通知已由總管理員停用');
  await expect(host.locator('#merchant-notification-booking-member')).toHaveCount(1);
  await expect(host.locator('[data-line-webhook=booking]')).toHaveCount(0);
  expect((await h.db.query('select count(*)::int n from platform_private.module_secrets')).rows[0].n).toBe(0);expect(h.providerCalls.some(c=>c.url.includes('/message/'))).toBe(false);expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(observed.errors).toEqual([]);
  await info.attach('line-simple-workspace-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await page.close();await h.db.close();}
});

test('MEMBER_CARD_ADMIN_ROLLBACK: merchant member settings match October 27 without newer OA readiness panel',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try {
  await h.qualify();
  const app=await h.submit(h.owner,'oa-admin-rollback','商家會員卡舊版設定');
  await h.review(app,'approved',h.features(['membership']));
  const session=await wire(page,h,'manager');
  await page.goto(base+'/admin/workspace.html?business=oa-admin-rollback');
  await expect(page.locator('#merchantWorkspace')).toBeVisible();
  await expect(page.locator('#memberOaAdminReadinessNotice')).toHaveCount(0);
  await page.locator('#merchantLineSettingsTab').click();
  await expect(page.locator('#merchantLineSettingsPanel')).toBeVisible();
  const panel=page.locator('#merchantSimpleLine [data-business-line-feature=membership]');
  await expect(panel).toBeVisible();
  await expect(panel.locator('[name=memberLiffId]')).toHaveCount(1);
  await expect(panel.locator('[name=memberChannelId]')).toHaveCount(1);
  await expect(panel.locator('.member-registration-readiness')).toHaveCount(0);
  expect(session.calls.some(item=>['platform.member-oa.inspect','platform.member-oa.readiness'].includes(item.action))).toBe(false);
  expect(session.errors).toEqual([]);
 } finally {await page.close();await h.db.close();}
});

test('AC-TITLE-UI-001 — merchant may edit scoped title with real browser and isolated PostgreSQL',async({page})=>{
  const h=await setup({origins:[base]}),slug='merchant-title-ui';
  try{
    await h.qualify();
    const app=await h.submit(h.owner,slug,'商家原本名稱');
    await h.review(app,'approved',h.features(['booking','membership']));
    const session=await wire(page,h);
    await page.goto(base+'/admin/workspace.html?business='+slug);
    const form=page.locator('#merchantTitleForm');
    await expect(form).toBeVisible();
    await expect(form.locator('[name=title]')).toHaveValue('');
    await expect(page.locator('#merchantTitlePreview')).toHaveText('商家原本名稱｜預約');
    await form.locator('[name=title]').fill('晨光工作室');
    await expect(page.locator('#merchantTitlePreview')).toHaveText('晨光工作室｜預約');
    await page.locator('#saveMerchantTitle').click();
    await expect(page.locator('#merchantTitleStatus')).toContainText('已儲存');
    const a=(await h.db.query('select name,site_title,version from platform_private.tenants where slug=$1',[slug])).rows[0];
    expect(a.name).toBe('商家原本名稱');
    expect(a.site_title).toBe('晨光工作室');
    expect(a.version).toBeGreaterThan(1);
    expect(session.calls.filter(x=>x.action==='platform.title.save')).toHaveLength(1);
    const context=await h.platformCall({action:'platform.business.public',business:slug,feature:'booking'});
    expect(context.status).toBe(200);
    expect(context.body.data.siteTitle).toBe('晨光工作室');
    // The previously selected LINE feature survives reload in the feature query.
    // Return to the overview before editing its intentionally hidden title form.
    await page.reload();
    await expect(page.locator('#merchantWorkspace')).toBeVisible();
    await page.locator('#merchantOverviewTab').click();
    await expect(form).toBeVisible();
    await expect(form.locator('[name=title]')).toHaveValue('晨光工作室');
    await form.locator('[name=title]').fill('');
    await page.locator('#saveMerchantTitle').click();
    await expect(page.locator('#merchantTitleStatus')).toContainText('已儲存');
    const reverted=(await h.db.query('select site_title from platform_private.tenants where slug=$1',[slug])).rows[0];
    expect(reverted.site_title).toBeNull();
    expect(session.errors).toEqual([]);
  }finally{await h.db.close();}
});

for(const width of [390,1280]) test('AC-TITLE-TAB-'+width+' — merchant title save stays in a dedicated admin tab',async({page})=>{
 test.setTimeout(45000);
 await page.setViewportSize({width,height:900});
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const slug='inline-title-'+width,a=await h.submit(h.owner,slug,'原本商家名稱');
  await h.review(a);
  // The shared fixture installs real title and permission migrations.
  const observed=await wire(page,h);
  await page.route(base+'/',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><html><body></body></html>'}));
  await page.goto(base+'/');
  const full=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
  const section=full.match(/<section id="clientPageTitleShortcut"[\s\S]*?<\/section>/)?.[0];
  expect(section).toBeTruthy();
  const tab=full.match(/<button id="clientPageTitleTab"[^>]*>網頁抬頭<\/button>/)?.[0];
  expect(tab).toBeTruthy();
  await page.setContent('<!doctype html><html><body><nav role="tablist">'+tab+'</nav>'+section+'</body></html>');
  await page.addScriptTag({url:base+'/admin/client-title-shortcut.js'});
  const form=page.locator('#clientPageTitleForm'),panel=page.locator('#clientPageTitleShortcut');
  await expect(panel).toBeHidden();
  await page.evaluate(business=>window.ClientPageTitleShortcut.sync({
   productizedAdmin:true,business,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture'},'manager'),slug);
  await expect(page.locator('#clientPageTitleTab')).toBeVisible();
  await expect(page.locator('#clientPageTitleTab')).toBeEnabled();
  await expect(panel).toBeHidden();
  // This test isolates real backend title writes; admin/app.js routing is separately
  // verified by the dedicated-tab controller test and the full Chromium journeys.
  await panel.evaluate(node=>{node.hidden=false;node.classList.remove('hidden');});
  await expect(panel).toBeVisible();
  await expect(form.locator('#clientPageTitleInput')).toBeEnabled();
  await expect(page.locator('#clientPageTitlePreview')).toHaveText('原本商家名稱｜預約');
  await form.locator('#clientPageTitleInput').fill('晨光工作室');
  await expect(page.locator('#clientPageTitlePreview')).toHaveText('晨光工作室｜預約');
  await form.locator('#clientPageTitleSave').click();
  await expect(page.locator('#clientPageTitleStatus')).not.toContainText('正在儲存');
  const actual=await page.locator('#clientPageTitleStatus').textContent();
  if(!actual.includes('已儲存'))throw new Error('Inline title save diagnostic: '+JSON.stringify({
    feedback:actual,responses:observed.responses,actions:observed.calls.map(x=>({action:x.action,business:x.business,expectedVersion:x.expectedVersion,title:x.title})),
    errors:observed.errors,
  }));
  const saved=(await h.db.query('select name,site_title,version from platform_private.tenants where slug=$1',[slug])).rows[0];
  expect(saved.name).toBe('原本商家名稱');
  expect(saved.site_title).toBe('晨光工作室');
  expect(saved.version).toBeGreaterThan(1);
  expect(observed.calls.filter(c=>c.action==='platform.title.save')).toHaveLength(1);
  await form.locator('#clientPageTitleInput').fill('');
  await form.locator('#clientPageTitleSave').click();
  await expect(page.locator('#clientPageTitleStatus')).toContainText('已儲存');
  await expect(page.locator('#clientPageTitlePreview')).toHaveText('原本商家名稱｜預約');
  const reverted=(await h.db.query('select site_title from platform_private.tenants where slug=$1',[slug])).rows[0];
  expect(reverted.site_title).toBeNull();
  await page.evaluate(()=>window.ClientPageTitleShortcut.clear());
  await expect(panel).toBeHidden();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(observed.errors).toEqual([]);
 }finally{await h.db.close();}
});

for(const environment of ['production','testing'])test('GLOBAL_LIFF_'+environment+' — minimal global profile preserves management and missing merchant feature IDs never initialize LINE',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();const slug='global-liff-'+environment,a=await h.submit(h.owner,slug,'商家 LINE 設定');
  await h.review(a,'approved',h.features(['membership','points','events','calendar','booking']));
  const observed=await wire(page,h,'manager',{environment});
  await page.route('https://cdn.jsdelivr.net/**',route=>route.abort());
  await page.goto(base+'/admin/');await expect(page.locator('#myMerchantsWorkspace')).toBeVisible();
  const profile=JSON.parse(fs.readFileSync(path.join(root,'config',environment,'config.json'),'utf8'));
  expect(await page.evaluate(()=>window.liffInitIds)).toEqual([profile.adminLiffId]);
  for(const surface of ['member','points','event','calendar','booking']){
   await page.goto(base+'/'+surface+'/?business='+slug);
   await expect(page.locator('#errorMessage')).toContainText('商家的 LINE 設定');
   expect(await page.evaluate(()=>window.liffInitIds)).toEqual([]);
  }
  await page.goto(base+'/member/');
  await expect(page.locator('#errorMessage')).toContainText('商家專屬入口');
  expect(await page.evaluate(()=>window.liffInitIds)).toEqual([]);
  expect(observed.calls.filter(c=>c.action==='platform.business.public')).toHaveLength(5);
  expect(observed.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC-DETAILS-003 — root saves fine actions for only one administrator and tenant',async({page})=>{
 test.setTimeout(45000);const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant:a}=await h.review(await h.submit(h.owner,'details-shop-a','權限細項商家甲'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'details-shop-b','權限細項商家乙'));
  await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261205162700_merchant_operator_action_grants.sql'),'utf8'));
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員甲','operator_admin','active',3,'{}'),
      ($3,$2,'共同管理員甲','operator_admin','active',8,'{"points":true}')`,[a.id,h.other,b.id]);
  const browser=await wire(page,h,'root');
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').filter({hasText:a.slug}).locator('[data-merchant-operator-open]').click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const person=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  await person.locator('summary').click();
  const fine=person.getByRole('group',{name:'操作細項'});
  await expect(fine.getByLabel('自訂操作權限',{exact:true})).toHaveCount(0);
  const cancelDetails=fine.getByRole('button',{name:'取消細項設定',exact:true});
  await expect(cancelDetails).toBeHidden();
  await expect(person.locator('input[value=points]')).not.toBeChecked();
  const memberGroup=fine.getByRole('button',{name:/^會員與集點/});
  await expect(memberGroup).toBeVisible();
  await expect(memberGroup).toContainText('未授權');
  await expect(fine.getByText('只讓這位管理員發點數？', {exact:true})).toBeVisible();
  await expect(memberGroup).toContainText('會員資料、服務時數與點數');
  await memberGroup.click();
  const grantPoints=fine.getByLabel('發放點數',{exact:true});
  await grantPoints.check();
  await expect(memberGroup).toContainText('已選 1 項操作');
  await expect(cancelDetails).toBeVisible();
  await expect(person.locator('input[value=points]')).toBeChecked();
  await cancelDetails.click();
  await expect(cancelDetails).toBeHidden();
  await expect(person.locator('input[value=points]')).not.toBeChecked();
  await expect(grantPoints).not.toBeChecked();
  await grantPoints.check();
  await expect(fine.getByLabel('管理集點卡及兌換券',{exact:true})).not.toBeChecked();
  await expect.poll(()=>modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await person.getByRole('button',{name:'更新核准功能'}).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('功能授權已更新');
  expect(browser.calls.filter(call=>call.action==='platform.root.merchant-operator.review')).toEqual([
    expect.objectContaining({tenantId:a.id,targetLineUserId:h.other,expectedVersion:3,features:{points:true},actionGrants:['points.grant']}),
  ]);
  const stored=(await h.db.query(`select tenant_id,version,action_grants from platform_private.merchant_admin_grants
    where login_line_user_id=$1 and tenant_id=any($2::uuid[])`,[h.other,[a.id,b.id]])).rows;
  expect(stored).toEqual(expect.arrayContaining([
    {tenant_id:a.id,version:4,action_grants:['points.grant']},{tenant_id:b.id,version:8,action_grants:null},
  ]));
  await person.locator('summary').click();
  await expect(fine.getByLabel('發放點數',{exact:true})).toBeChecked();
 }finally{await h.db.close();}
});

test('AC-OPERATOR-LISTED-008 — root grants individual membership, offer and technician options without affecting a second manager',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant:t}=await h.review(await h.submit(h.owner,'listed-detail-grants','指定細項商家'));
  const otherManager='U'+'5'.repeat(32);
  const features={membership:true,events:true,calendar:true,booking:true};
  await h.db.query('update platform_private.tenants set features=features||$2::jsonb where id=$1',[t.id,features]);
  const migration=file=>fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
  await h.db.exec(migration('20261205162700_merchant_operator_action_grants.sql'));
  // This browser fixture exercises only the real root authorization function.
  // The full migration, including technician RPCs, runs in the SQL fixture.
  const expanded=migration('20261210142116_individual_operator_listed_permissions.sql');
  const rootOnly=expanded.indexOf(" SELECT pg_get_functiondef('platform_private.require_operator_action(");
  expect(rootOnly).toBeGreaterThan(0);
  await h.db.exec(expanded.slice(0,rootOnly)+'END $migration$;');
  await h.db.exec(migration('20261211081800_individual_operator_membership_actions.sql'));
  await h.db.query(`insert into platform_private.merchant_admin_grants
    (tenant_id,login_line_user_id,display_name,role,state,version,feature_grants,action_grants)
    values($1,$2,'指定操作人員','operator_admin','active',3,$3,'[]'),
          ($1,$4,'其他共同管理員','operator_admin','active',1,$3,null)`,[t.id,h.other,features,otherManager]);
  const browser=await wire(page,h,'root');
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/platform/');
  await page.locator('#tenantList .tenant-card').filter({hasText:t.slug}).locator('[data-merchant-operator-open]').click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const person=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  await person.locator('summary').click();
  const fine=person.getByRole('group',{name:'操作細項'});
  // Compact categories start closed on narrow screens, but closing a
  // category must never reset its current choices or change the payload.
  await page.locator('html').evaluate(node=>node.style.fontSize='150%');
  const group=(name)=>fine.getByRole('button',{name:new RegExp('^'+name)});
  const memberGroup=group('會員與集點'),eventGroup=group('活動與票券');
  await expect(memberGroup).toHaveAttribute('aria-expanded','false');
  await expect(eventGroup).toHaveAttribute('aria-expanded','false');
  await expect(group('預約與櫃檯')).toBeVisible();
  await expect(group('技師')).toBeVisible();
  await expect(group('測試')).toHaveCount(0);
  await expect(fine.getByText('商家尚未開通',{exact:true})).toBeVisible();
  await expect(fine.locator('input[value="testing.manage"]')).toHaveCount(0);
  await memberGroup.focus();
  await page.keyboard.press('Enter');
  await expect(memberGroup).toHaveAttribute('aria-expanded','true');
  const records=fine.getByLabel('會員卡：查看使用紀錄',{exact:true});
  await expect(records).toBeChecked();
  await records.uncheck();
  await fine.getByLabel('會員卡：會員申請條款',{exact:true}).check();
  await fine.getByLabel('會員卡：啟用或停用會員',{exact:true}).check();
  await expect(fine.getByLabel('會員卡：移除會員資料',{exact:true})).not.toBeChecked();
  await memberGroup.click();
  await expect(memberGroup).toHaveAttribute('aria-expanded','false');
  await expect(fine.getByLabel('會員卡：會員申請條款',{exact:true})).not.toBeVisible();
  await eventGroup.click();
  await fine.getByLabel('活動票券：一般預約最低金額',{exact:true}).check();
  await fine.getByLabel('會員活動：人數限制方式',{exact:true}).check();
  await group('技師').click();
  await fine.getByLabel('技師：技師申請審核',{exact:true}).check();
  await expect.poll(()=>modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await expect(fine.getByLabel('活動票券：完整管理票券及發放規則',{exact:true})).not.toBeChecked();
  await person.getByRole('button',{name:'更新核准功能'}).click();
  await expect(modal.locator('#merchantOperatorFeedback')).toContainText('功能授權已更新');
  expect(browser.calls.find(call=>call.action==='platform.root.merchant-operator.review')).toMatchObject({
   tenantId:t.id,targetLineUserId:h.other,features,actionGrants:expect.arrayContaining([
    'membership.terms','events.amount','calendar.party','booking.technician-review','membership.records-scoped','membership.member-actions-scoped','membership.member-status',
   ]),
  });
  const stored=(await h.db.query('select login_line_user_id,action_grants from platform_private.merchant_admin_grants where tenant_id=$1',[t.id])).rows;
  expect(stored).toEqual(expect.arrayContaining([
    {login_line_user_id:h.other,action_grants:['booking.technician-review','calendar.party','events.amount','membership.member-actions-scoped','membership.member-status','membership.records-scoped','membership.terms']},
    {login_line_user_id:otherManager,action_grants:null},
  ]));
  await person.locator('summary').click();
  await memberGroup.click();
  await eventGroup.click();
  await expect(records).not.toBeChecked();
  await expect(fine.getByLabel('活動票券：一般預約最低金額',{exact:true})).toBeChecked();
  // A stale-capability form can still edit unrelated grants without losing
  // the new choices. In the current form the marker makes unchecking explicit.
  const review=async(actor,version,actions)=>h.rpc('platform_root_review_merchant_operator',{
   p_actor:actor,p_tenant_id:t.id,p_target:h.other,p_expected_version:version,
   p_decision:'active',p_features:{...features,_actionGrants:actions}
  });
  expect((await review(h.owner,4,['membership.member-removal'])).error?.message).toContain('PLATFORM_ADMIN_REQUIRED');
  expect((await review(h.root,3,['membership.member-removal'])).error?.message).toContain('PLATFORM_CONFLICT');
  expect((await review(h.root,4,['membership.terms'])).error).toBeNull();
  const loadGrants=async()=>(await h.db.query(`select action_grants from platform_private.merchant_admin_grants
   where tenant_id=$1 and login_line_user_id=$2`,[t.id,h.other])).rows[0].action_grants;
  expect(await loadGrants()).toEqual(['membership.member-actions-scoped','membership.member-status','membership.records-scoped','membership.terms']);
  expect((await review(h.root,5,['membership.member-actions-scoped','membership.records-scoped'])).error).toBeNull();
  expect(await loadGrants()).toEqual(['membership.member-actions-scoped','membership.records-scoped']);
  expect(browser.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('Root edits only the original owner personal modules and grouped operations, not tenant opening',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const {tenant:a}=await h.review(await h.submit(h.owner,'owner-scope-ui-a','原申請設定 A'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'owner-scope-ui-b','原申請設定 B'));
  await h.db.query("update platform_private.tenants set features=features||'{\"membership\":true}'::jsonb where id=any($1::uuid[])",[[a.id,b.id]]);
  await installOperatorPermissions(h);
  const browser=await wire(page,h,'root');
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/platform/');
  const open=tenant=>page.locator('#tenantList .tenant-card').filter({hasText:tenant.slug}).locator('[data-merchant-operator-open]').click();
  const modal=page.getByRole('dialog',{name:'一般管理員審核與權限'});
  const card=modal.locator('[data-merchant-owner-line-user-id]');
  const personal=card.getByRole('group',{name:'個人功能權限',exact:true});
  await open(a);
  await expect(card.locator('summary')).toBeVisible();
  const ownerReads=()=>browser.calls.filter(x=>x.action==='platform.root.merchant-owner-permissions.get');
  expect(ownerReads()).toHaveLength(0);
  await card.locator('summary').click();
  await expect(card.getByRole('button',{name:'調整已核准功能'})).toBeVisible();
  await expect(card.getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await expect(personal).toContainText('沿用整店開通功能');
  expect(ownerReads()).toHaveLength(1);
  await expect(personal.locator('input[value=membership]')).toBeChecked();
  await expect(personal.getByRole('button',{name:/^會員與集點/})).toContainText('沿用功能授權');
  await personal.locator('input[value=points]').uncheck();
  await personal.locator('input[value=membership]').uncheck();
  await personal.getByRole('button',{name:/^會員與集點/}).click();
  await personal.getByLabel('會員卡：啟用或停用會員',{exact:true}).check();
  await expect(personal.getByLabel('自訂操作權限',{exact:true})).toHaveCount(0);
  await expect(personal.getByRole('button',{name:'取消細項設定',exact:true})).toBeVisible();
  await expect(personal.locator('input[value=membership]')).toBeChecked();
  await expect(personal.getByLabel('會員卡：查看使用紀錄',{exact:true})).not.toBeChecked();
  await personal.getByRole('button',{name:'儲存個人功能權限'}).click();
  await expect(personal.getByRole('status')).toContainText('個人功能權限已儲存');
  expect(browser.calls.find(x=>x.action==='platform.root.merchant-owner-permissions.save')).toMatchObject({
   tenantId:a.id,targetLineUserId:h.owner,expectedVersion:0,featureGrants:{membership:true},
   actionGrants:expect.arrayContaining(['membership.member-status','membership.records-scoped','membership.member-actions-scoped']),
  });
  expect(browser.calls.some(x=>x.action==='platform.tenant.features.save')).toBe(false);
  const persisted=(await h.db.query('select tenant_id,feature_grants,action_grants from platform_private.merchant_owner_permissions')).rows;
  expect(persisted).toEqual([{tenant_id:a.id,feature_grants:{membership:true},
   action_grants:['membership.member-actions-scoped','membership.member-status','membership.records-scoped']}]);
  expect((await h.db.query('select features from platform_private.tenants where id=$1',[a.id])).rows[0].features.points).toBe(true);
  await expect.poll(()=>modal.evaluate(node=>node.scrollWidth<=node.clientWidth)).toBe(true);
  await personal.getByRole('button',{name:'改為沿用整店權限'}).click();
  await expect(personal.getByRole('status')).toContainText('已改為沿用整店開通功能');
  const reset=browser.calls.filter(x=>x.action==='platform.root.merchant-owner-permissions.save').at(-1);
  expect(reset).toMatchObject({tenantId:a.id,expectedVersion:1,featureGrants:null,actionGrants:null});
  await page.keyboard.press('Escape');
  await expect(modal).not.toBeVisible();
  await open(b);await card.locator('summary').click();
  await expect(card.getByRole('button',{name:'編輯個人功能權限'})).toHaveCount(0);
  await expect(personal).toContainText('沿用整店開通功能');
  await expect(personal.locator('input[value=points]')).toBeChecked();
  expect(browser.errors).toEqual([]);
 }finally{await h.db.close();}
});

test('AC-MERCHANT-NAME-004 — root selects the merchant, retries the same write, and the owner reopens the same URL',async({page,context})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]}),ownerPage=await context.newPage();
 try{
  await h.qualify();
  const a=(await h.review(await h.submit(h.owner,'rename-browser-a','瀏覽器商家甲'),'approved',h.features(['points']))).tenant;
  const b=(await h.review(await h.submit(h.owner,'rename-browser-b','瀏覽器商家乙'),'approved',h.features(['points']))).tenant;
  const reviewer=await wire(page,h,'root',{loseAction:'platform.root.merchant-name.save'});
  const owner=await wire(ownerPage,h,'manager');
  await page.goto(base+'/platform/');
  const card=page.locator('#tenantList article').filter({hasText:a.slug});
  await card.getByRole('button',{name:'修改商家名稱'}).click();
  const dialog=page.getByRole('dialog',{name:'修改商家名稱'});
  await expect(dialog).toContainText(a.slug);
  await dialog.getByLabel('商家名稱',{exact:true}).fill('甲商家新名稱');
  await dialog.getByRole('button',{name:'儲存商家名稱'}).click();
  await expect(dialog.getByLabel('商家名稱',{exact:true})).toBeDisabled();
  await dialog.getByRole('button',{name:'重試相同操作'}).click();
  await expect(dialog).toBeHidden();
  await expect(card.getByRole('heading')).toHaveText('甲商家新名稱');
  await expect(page.locator('#tenantList article').filter({hasText:b.slug}).getByRole('heading')).toHaveText('瀏覽器商家乙');
  const saves=reviewer.calls.filter(c=>c.action==='platform.root.merchant-name.save');
  expect(saves).toHaveLength(2);expect(saves[0]).toEqual(saves[1]);expect(saves[0].tenantId).toBe(a.id);
  await configureRootAdminForBrowser(h,a.slug);
  await ownerPage.goto(base+'/admin/workspace.html?business='+a.slug);
  await expect(ownerPage.locator('#merchantInfo')).toContainText('甲商家新名稱');
  await ownerPage.locator('#merchantLineSettingsTab').click();
  await expect(ownerPage.locator('#merchantSimpleLine [data-line-merchant-name]:visible')).toHaveText('甲商家新名稱');
  await ownerPage.locator('#merchantOverviewTab').click();
  await ownerPage.locator('#merchantWorkspace').getByRole('button',{name:'修改商家名稱'}).click();
  const ownerDialog=ownerPage.getByRole('dialog',{name:'修改商家名稱'});
  await ownerDialog.getByLabel('商家名稱',{exact:true}).fill('管理員修正名稱');
  await ownerDialog.getByRole('button',{name:'儲存商家名稱'}).click();
  await expect(ownerDialog).toBeHidden();
  await expect(ownerPage.locator('#merchantInfo')).toContainText('管理員修正名稱');
  await ownerPage.locator('#merchantLineSettingsTab').click();
  await expect(ownerPage.locator('#merchantSimpleLine [data-line-merchant-name]:visible')).toHaveText('管理員修正名稱');
  expect(new URL(ownerPage.url()).searchParams.get('business')).toBe(a.slug);
  expect(owner.calls.filter(c=>c.action==='platform.merchant-name.save')).toHaveLength(1);
  expect(reviewer.errors).toEqual([]);expect(owner.errors).toEqual([]);
 }finally{await ownerPage.close();await page.close();await h.db.close();}
});

test('AC-MERCHANT-NAME-005 — normal admin page renames independently from the web title',async({page})=>{
 test.setTimeout(30000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const slug='rename-direct-admin';
  await h.review(await h.submit(h.owner,slug,'管理端原名稱'),'approved',h.features(['membership']));
  const tenant=await configureRootAdminForBrowser(h,slug);
  const custom=await h.platformCall({action:'platform.title.save',business:slug,
    expectedVersion:tenant.version,requestId:crypto.randomUUID(),title:'保留自訂抬頭'},'manager');
  expect(custom.status).toBe(200,JSON.stringify(custom.body));
  const browser=await wire(page,h,'manager');
  // The ordinary operational bootstrap is already covered by admin-human;
  // the rename, scope, role, persistence and independent title use real SQL.
  await page.route('https://fixture.supabase.co/functions/v1/api',async route=>{
    const input=route.request().postDataJSON();
    if(input.action==='admin.bootstrap'){
      return route.fulfill({json:{ok:true,data:{members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],
        calendarItems:[],messagePresets:[],memberPage:{page:1,total:0},stats:{},profile:{displayName:'管理員'}}}});
    }
    return route.fulfill({json:{ok:true,data:{members:[],cards:[],items:[]}}});
  });
  await page.goto(base+'/admin/?business='+slug);
  await expect(page.locator('#adminView')).toBeVisible();
  const open=page.locator('#merchantNameAdminButton');
  await open.click({timeout:10000});
  const dialog=page.getByRole('dialog',{name:'修改商家名稱'});
  await dialog.getByLabel('商家名稱',{exact:true}).fill('管理端新名稱');
  await dialog.getByRole('button',{name:'儲存商家名稱'}).click();
  await expect(page.locator('#merchantNameAdminStatus')).toContainText('管理端新名稱');
  await expect(page).toHaveURL(base+'/admin/?business='+slug);
  const after=(await h.db.query('select name,site_title,slug from platform_private.tenants where id=$1',[tenant.id])).rows[0];
  expect(after).toEqual({name:'管理端新名稱',site_title:'保留自訂抬頭',slug});
  expect(browser.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-R3 owner change clears only the previous owner controls and preserves independent drafts',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await installQualificationTakeover(h);
  await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261221231000_root_merchant_operator_live_snapshot.sql'),'utf8'));
  const q=await h.qualify();
  const {tenant}=await h.review(await h.submit(h.owner,'takeover-editor','接管測試商家'));
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id,display_name,role,state,version,feature_grants)
    values($1,$2,'共同管理員','operator_admin','active',3,'{"points":true}')`,[tenant.id,h.other]);
  const observed=await wire(page,h,'root');
  await page.goto(base+'/platform/');
  const opener=page.locator(`[data-merchant-operator-open="${tenant.id}"]`);
  await opener.click();
  const modal=page.locator('#merchantOperatorReview');
  const old=modal.locator(`[data-merchant-owner-line-user-id="${h.owner}"]`);
  const next=modal.locator(`[data-merchant-owner-line-user-id="${h.root}"]`);
  const other=modal.locator(`[data-operator-line-user-id="${h.other}"]`);
  await other.locator('summary').click();
  const draft=other.getByLabel('網頁抬頭',{exact:true});
  await draft.check();
  await old.locator('summary').click();
  await old.getByLabel('網頁抬頭',{exact:true}).uncheck();
  await old.getByRole('button',{name:/^會員與集點/}).click();
  await old.locator('input[value="points.grant"]').check();
  const scope={qualificationId:q.id,expectedVersion:q.version};
  const preview=await h.platformCall({action:'platform.qualification.removalPreview',...scope},'root');
  expect(preview.status).toBe(200);
  const transferred=await h.platformCall({action:'platform.qualification.remove',...scope,
   scopeHash:preview.body.data.impact.scopeHash,reason:'商家交接',requestId:crypto.randomUUID()},'root');
  expect(transferred.status).toBe(200);
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(old).toHaveCount(0);
  await expect(next.locator('summary')).toBeFocused();
  await expect(draft).toBeChecked();
  await next.locator('summary').press('Enter');
  await expect(next.getByLabel('網頁抬頭',{exact:true})).toBeChecked();
  await expect(next.locator('input[value="points.grant"]')).not.toBeChecked();
  await modal.getByRole('button',{name:'關閉一般管理員審核視窗'}).click();
  await opener.click();
  await expect(next).toBeVisible();
  await expect(old).toHaveCount(0);
  expect(observed.calls.filter(c=>c.action.endsWith('.save'))).toEqual([]);
  expect(observed.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC417-R3 preview is on demand, blocks malformed or late data and requires a new review on conflict',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 let release;
 const delayed=new Promise(resolve=>{release=resolve;});
 try{
  await installQualificationTakeover(h);
  const first=await h.qualify(),second=await h.qualify(h.other);
  const action='platform.qualification.removalPreview',original=h.handler;
  let previews=0;
  h.handler=async request=>{
   const input=request.method==='POST'&&await request.clone().json();
   if(input.action!==action)return original(request);
   const headers={'Access-Control-Allow-Origin':base};
   if(++previews===1){
    await delayed;
    return Response.json({ok:false,error:{code:'PLATFORM_ADMIN_REQUIRED'}},{status:403,headers});
   }
   if(previews===4)return Response.json({ok:false,error:{code:'PLATFORM_CONFLICT'}},{status:409,headers});
   const impact={ownerName:'接管總管理員',merchants:[{name:'<i>商家</i>',slug:'takeover-name'}],
    pendingCount:2,createsOwnerQualification:false,scopeHash:previews===2?'invalid':'a'.repeat(64)};
   return Response.json({ok:true,data:{impact}},{headers});
  };
  const observed=await wire(page,h,'root',{environment:'testing'});
  await page.goto(base+'/platform/');
  const remove=q=>page.locator(`[data-qualification-id="${q.id}"] [data-review-decision="removed"]`);
  const dialog=page.locator('#v2ReviewDialog'),submit=page.locator('#confirmV2Review');
  await expect(remove(first)).toBeVisible();
  expect(previews).toBe(0);
  await remove(first).press('Enter');
  await expect.poll(()=>previews).toBe(1);
  await expect(submit).toBeDisabled();
  await page.locator('#reviewReason').fill('過期草稿');
  await page.locator('#v2ReviewForm').evaluate(form=>form.requestSubmit());
  await page.keyboard.press('Escape');
  await expect(remove(first)).toBeFocused();
  await remove(second).click();
  await expect(submit).toBeDisabled();
  const retry=dialog.getByRole('button',{name:'重新載入移除範圍'});
  await expect(retry).toBeVisible();
  await expect(page.locator('#reviewReason')).toHaveValue('');
  await page.locator('#reviewReason').fill('保留本次理由');
  await retry.press('Enter');
  await expect(submit).toBeEnabled();
  await expect(page.locator('#reviewReason')).toHaveValue('保留本次理由');
  await expect(dialog).toContainText('<i>商家</i>');
  await expect(dialog.locator('i')).toHaveCount(0);
  const late=page.waitForResponse(response=>response.status()===403&&response.request().postDataJSON().action===action);
  release();
  await (await late).finished();
  await expect(dialog).toBeVisible();
  await expect(submit).toBeEnabled();
  await page.locator('#closeV2Review').click();
  await expect(dialog).not.toContainText('takeover-name');
  await remove(first).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#platformStatus')).toContainText('重新');
  expect(observed.calls.filter(c=>c.action===action).map(c=>c.qualificationId)).toEqual([first.id,second.id,second.id,first.id]);
  expect(observed.calls.filter(c=>c.action==='platform.qualification.remove')).toEqual([]);
  expect(observed.errors).toEqual([]);
 }finally{release();await page.close();await h.db.close();}
});

test('AC417-R3 root checks a real transfer, reconfirms changed scope and refreshes open account and review pages',async({page,context},info)=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]}),account=await context.newPage(),reviewer=await context.newPage();
 try{
  await installQualificationTakeover(h);
  const q=await h.qualify();
  const {tenant:a}=await h.review(await h.submit(h.owner,'owned-shop-a','甲現有商家'));
  const {tenant:b}=await h.review(await h.submit(h.owner,'owned-shop-b','乙現有商家'));
  const c=await h.submit(h.owner,'pending-shop-c','丙待審商家');
  const observed=await wire(page,h,'root',{environment:'testing'});
  const owner=await wire(account,h,'manager',{environment:'testing'});
  const observer=await wire(reviewer,h,'root',{environment:'testing'});
  await page.goto(base+'/platform/');
  const row=page.locator(`[data-qualification-id="${q.id}"]`);
  const remove=row.getByRole('button',{name:'移除管理員資格'});
  const dialog=page.locator('#v2ReviewDialog'),summary=page.locator('#v2RemovalSummary');
  const submit=page.locator('#confirmV2Review'),reason=page.locator('#reviewReason');
  const previews=()=>observed.calls.filter(c=>c.action==='platform.qualification.removalPreview');
  const writes=()=>observed.calls.filter(c=>c.action==='platform.qualification.remove');
  await expect(remove).toBeVisible();
  expect(previews()).toHaveLength(0);
  const ownerName=(await h.db.query('select display_name from platform_private.super_admins where line_user_id=$1',[h.root])).rows[0].display_name;
  await remove.press('Enter');
  await expect(page.locator('#v2ReviewTitle')).toBeFocused();
  await expect(summary).toContainText('「'+ownerName+'」');
  await expect(summary).toContainText('接管以下 2 間商家');
  await expect(summary).toContainText('移除 1 件待審商家申請');
  await expect(summary).toContainText('建立你的商家管理員資格');
  await expect(dialog).toContainText(q.displayName);
  await expect(dialog.locator('li')).toHaveText([a.name+a.slug,b.name+b.slug]);
  await expect(dialog).not.toContainText(c.slug);
  for(const width of [320,1280])for(const theme of ['light','dark']){
   await page.setViewportSize({width,height:width===320?740:900});
   await page.evaluate(value=>window.LumenTheme.set(value),theme);
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
   expect(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
   await expect(submit).toBeInViewport({ratio:0.9});
   const name='takeover-'+theme+'-'+width;
   const screenshot=info.outputPath(name+'.png');
   await page.screenshot({path:screenshot});
   await info.attach(name,{path:screenshot,contentType:'image/png'});
  }
  expect(previews()).toEqual([{action:'platform.qualification.removalPreview',idToken:'root',qualificationId:q.id,expectedVersion:q.version}]);
  await page.keyboard.press('Escape');
  await expect(remove).toBeFocused();
  expect(writes()).toHaveLength(0);
  await remove.click();
  await expect(submit).toBeEnabled();
  await reason.fill('   ');await submit.click();
  await expect(reason).toBeFocused();
  await reason.fill('字'.repeat(501));await submit.click();
  await expect(page.locator('#v2ReviewMessage')).toContainText('500');
  expect(writes()).toHaveLength(0);
  const d=await h.submit(h.owner,'pending-shop-d','丁待審商家');
  await reason.fill('範圍已變更');await submit.click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#platformStatus')).toContainText('重新確認');
  await expect(page.locator(`[data-application-id="${d.id}"]`)).toBeVisible();
  expect(writes()).toHaveLength(1);
  await account.goto(base+'/admin/');
  await expect(account.locator('#myMerchantList')).toContainText(a.name);
  await reviewer.goto(base+'/platform/');
  await expect(reviewer.locator(`[data-qualification-id="${q.id}"]`)).toBeVisible();
  await account.evaluate(()=>{
   window.hints=[];
   const channel=new BroadcastChannel('platform-admin-access-v1');
   channel.onmessage=event=>window.hints.push(event.data);
   window.addEventListener('pagehide',()=>channel.close(),{once:true});
  });
  await remove.press('Enter');
  await expect(summary).toContainText('移除 2 件待審商家申請');
  await expect(reason).toHaveValue('');
  await reason.fill('  隔離移交  ');
  await submit.press('Enter');
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#qualificationReviewsTitle')).toBeFocused();
  await expect(row).toHaveCount(0);
  await expect(page.locator('#applicationList')).not.toContainText(c.slug);
  await expect(page.locator('#applicationList')).not.toContainText(d.slug);
  for(const tenant of [a,b])await expect(page.locator('#tenantList article').filter({hasText:tenant.slug})).toContainText(h.root);
  expect(previews()).toHaveLength(3);
  expect(writes()).toHaveLength(2);
  expect(writes()[1]).toMatchObject({decision:'removed',reason:'隔離移交',qualificationId:q.id,expectedVersion:q.version,scopeHash:expect.stringMatching(/^[a-f0-9]{64}$/)});
  expect(writes()[1].scopeHash).not.toEqual(writes()[0].scopeHash);
  expect(writes()[1].requestId).not.toEqual(writes()[0].requestId);
  await expect.poll(()=>account.evaluate(()=>window.hints)).toEqual(['qualification-removed']);
  await expect(account.locator('#qualificationStatus')).toContainText('資格已移除');
  await expect(account.locator('#myMerchantList')).toBeEmpty();
  await expect(reviewer.locator(`[data-qualification-id="${q.id}"]`)).toHaveCount(0);
  expect([...observed.errors,...observer.errors,...owner.errors]).toEqual([]);
 }finally{await account.close();await reviewer.close();await page.close();await h.db.close();}
});

test('AC-QUAL-REMOVE — root removal is explicit, idempotent after a lost response, and requires reapplication',async({page,context})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]}),applicant=await context.newPage();
 try{
  await installQualificationTakeover(h);
  const submitted=await h.platformCall({action:'platform.qualification.submit',requestId:crypto.randomUUID()},'manager');
  expect(submitted.status).toBe(200);
  const q=submitted.body.data.qualification;
  const approved=await h.platformCall({action:'platform.qualification.review',qualificationId:q.id,expectedVersion:q.version,decision:'approved',requestId:crypto.randomUUID()},'root');
  expect(approved.status).toBe(200);
  await h.rpc('platform_record_access_request',{p_actor:h.owner,p_display_name:'未核准的 Platform 訪客'});
  const one=await wire(page,h,'root',{loseAction:'platform.qualification.remove'});
  const two=await wire(applicant,h,'manager');
  await page.setViewportSize({width:390,height:844});
  await page.goto(base+'/platform/');
  const row=page.locator('#qualificationList article').filter({hasText:'商家管理員'});
  await expect(row).toHaveCount(1);
  const remove=row.getByRole('button',{name:'移除管理員資格'});
  await remove.click();
  const dialog=page.locator('#v2ReviewDialog');
  await expect(dialog).toContainText('須重新申請及審核');
  await expect(dialog).toContainText('無需接管商家');
  await expect(dialog).toContainText('待審商家申請共 0 件');
  await expect(dialog).not.toContainText('建立你的商家管理員資格');
  await page.locator('#closeV2Review').click();
  await expect(dialog).not.toBeVisible();
  expect(one.calls.filter(c=>c.action==='platform.qualification.remove')).toHaveLength(0);
  await remove.click();
  await page.locator('#reviewReason').fill('合成測試：移除資格');
  await page.getByRole('button',{name:'確認移除'}).click();
  await expect(page.locator('#confirmV2Review')).toHaveText('重試相同審核操作');
  await expect(row).toHaveCount(1);
  await page.locator('#confirmV2Review').click();
  await expect(dialog).not.toBeVisible();
  await expect(row).toHaveCount(0);
  await expect(page.locator('#qualificationList')).toHaveText('目前沒有管理員資格申請。');
  const writes=one.calls.filter(c=>c.action==='platform.qualification.remove');
  expect(writes).toHaveLength(2);expect(writes[0].requestId).toBe(writes[1].requestId);
  expect(writes[0].scopeHash).toMatch(/^[a-f0-9]{64}$/);
  expect(writes[0]).toEqual(writes[1]);
  await page.reload();
  await expect(page.locator('#qualificationList')).toHaveText('目前沒有管理員資格申請。');
  await expect(row).toHaveCount(0);
  await applicant.goto(base+'/admin/');
  await expect(applicant.locator('#qualificationStatus')).toContainText('資格已移除');
  await applicant.getByRole('button',{name:'重新申請管理員資格'}).click();
  await expect(applicant.locator('#qualificationStatus')).toContainText('等待');
  await page.reload();
  await expect(row.getByRole('button',{name:'核准資格'})).toBeVisible();
  expect(one.errors).toEqual([]);expect(two.errors).toEqual([]);
 }finally{await applicant.close();await h.db.close();}
});

test('LINE merchant picker and heading follow the current verified merchant name rather than original application name',async({page})=>{
 test.setTimeout(60000);
 const h=await setup({origins:[base]});
 try{
  await h.qualify();
  const a=(await h.review(await h.submit(h.owner,'line-name-a','原申請甲店'),'approved',h.features(['points']))).tenant;
  const b=(await h.review(await h.submit(h.owner,'line-name-b','乙店'),'approved',h.features(['points']))).tenant;
  // Central settings are available before operational login configuration.
  const observed=await wire(page,h);
  await page.goto(base+'/admin/?settings=shared&merchant='+a.slug);
  await expect(page.locator('#merchantUnifiedLineStatus')).toContainText('目前編輯：原申請甲店');
  const read=await h.platformCall({action:'platform.application.bootstrap',business:a.slug},'manager');
  const result=await h.platformCall({action:'platform.root.merchant-name.save',tenantId:a.id,
    expectedVersion:read.body.data.tenant.version,name:'改名甲店',requestId:crypto.randomUUID()},'root');
  expect(result.status).toBe(200);
  await page.locator('#refreshApplication').click();
  await expect(page.locator('#merchantUnifiedLineStatus')).toContainText('目前編輯：改名甲店');
  await expect(page.locator('#merchantSharedBusinessSelect option:checked')).toContainText('改名甲店');
  await expect(page.locator('#merchantCentralLineMount [data-line-merchant-name]:visible')).toHaveText('改名甲店');
  await page.locator('#merchantSharedBusinessSelect').selectOption(b.slug);
  await expect(page.locator('#merchantUnifiedLineStatus')).toContainText('目前編輯：乙店');
  await page.locator('#merchantSharedBusinessSelect').selectOption(a.slug);
  await expect(page.locator('#merchantUnifiedLineStatus')).toContainText('目前編輯：改名甲店');
  expect(observed.calls.filter(c=>c.action==='platform.notifications.save'||c.action==='platform.shared-login.save')).toHaveLength(0);
  expect(observed.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});

test('AC473-005 mobile owner and platform reviewer confirm only a rejected application, refresh both lists and reapply',async({page,context})=>{
 test.setTimeout(60000);
 await page.setViewportSize({width:360,height:800});
 const h=await setup({origins:[base]}),reviewPage=await context.newPage();
 try{
  await require('../integration/fixtures/merchant-applications.cjs').installApplicationRemoval(h);
  await h.qualify();
  const a=await h.review(await h.submit(h.owner,'merchant-a','商家甲'),'rejected',null,'請補文件');
  const b=await h.review(await h.submit(h.owner,'merchant-b','商家乙'));
  const c=await h.review(await h.submit(h.owner,'merchant-c','商家丙'),'rejected',null,'待修正');
  await h.submit(h.owner,'merchant-d','等待核准商家丁');
  const account=await wire(page,h,'manager',{environment:'testing'}),reviewer=await wire(reviewPage,h,'root',{environment:'testing'});
  const ownerCard=app=>page.locator('#myMerchantList article').filter({hasText:app.slug});
  const rootCard=app=>reviewPage.locator('#applicationList article').filter({hasText:app.slug});
  const remove=card=>card.getByRole('button',{name:'移除申請',exact:true});
  const messages=[];
  for(const tab of [page,reviewPage]){
   tab.removeAllListeners('dialog');
   tab.on('dialog',d=>{messages.push(d.message());return messages.length===1?d.dismiss():d.accept();});
  }
  await page.goto(base+'/admin/');
  await expect(ownerCard(a)).toContainText('請補文件');
  await expect(remove(ownerCard(a))).toBeVisible();
  expect(await remove(ownerCard(a)).evaluate(button=>{
   const rect=button.getBoundingClientRect();return rect.left>=0&&rect.right<=window.innerWidth;
  })).toBe(true);
  await expect(remove(page.locator('#myMerchantsWorkspace'))).toHaveCount(2);
  await expect(ownerCard(b).locator('[data-manage-merchant]')).toHaveCount(1);
  await expect(ownerCard(a).locator('[data-resubmit-merchant]')).toBeEnabled();
  await remove(ownerCard(a)).click();
  expect(messages[0]).toContain(a.businessName);expect(messages[0]).toContain(a.slug);
  await expect(ownerCard(a)).toBeVisible();
  const writes=client=>client.calls.filter(x=>x.action.endsWith('merchant-application.remove'));
  expect(writes(account)).toHaveLength(0);
  await remove(ownerCard(a)).evaluate(button=>{button.click();button.click();});
  await expect(ownerCard(a)).toHaveCount(0);
  await expect(page.locator('#merchantApplicationStatus')).toContainText('已移除');
  expect(writes(account)).toHaveLength(1);
  await expect(ownerCard(b).locator('[data-manage-merchant]')).toHaveCount(1);
  await sendMerchant(page,a.businessName);
  await expect(page.locator('#pendingMerchantList article')).toHaveCount(2);
  await reviewPage.goto(base+'/platform/');
  await expect(rootCard(c)).toContainText('待修正');
  await expect(rootCard(a)).toHaveCount(0);
  await expect(remove(reviewPage.locator('#applicationList'))).toHaveCount(1);
  await remove(rootCard(c)).click();
  expect(messages.at(-1)).toContain(c.businessName);
  await expect(rootCard(c)).toHaveCount(0);
  await expect(reviewPage.locator('#platformStatus')).toContainText('已移除');
  expect(writes(reviewer)).toHaveLength(1);
  await page.bringToFront();await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(ownerCard(c)).toHaveCount(0);
  await expect(ownerCard(b).locator('[data-manage-merchant]')).toHaveCount(1);
  await expect(page.locator('#newMerchantApplication')).toBeEnabled();
  expect((await h.list()).map(row=>row.id)).not.toContain(a.id);
  expect(account.errors).toEqual([]);expect(reviewer.errors).toEqual([]);
 }finally{await reviewPage.close();await page.close();await h.db.close();}
});

test('AC417-R3 a lost removal receipt followed by reapplication releases the dialog without removing the new request',async({page})=>{
 test.setTimeout(45000);
 const h=await setup({origins:[base]});
 try{
  await installQualificationTakeover(h);
  const q=await h.qualify();
  const observed=await wire(page,h,'root',{loseAction:'platform.qualification.remove'});
  await page.goto(base+'/platform/');
  const row=page.locator(`[data-qualification-id="${q.id}"]`);
  await row.getByRole('button',{name:'移除管理員資格'}).click();
  await page.locator('#reviewReason').fill('合成資料移除');
  await page.getByRole('button',{name:'確認移除'}).click();
  const confirm=page.locator('#confirmV2Review');
  await expect(confirm).toHaveText('重試相同審核操作');
  const newer=await h.call('platform_submit_admin_qualification',[h.owner,'重新申請',crypto.randomUUID()]);
  expect(newer.status).toBe('pending');
  await confirm.click();
  await expect(page.locator('#v2ReviewDialog')).toBeHidden();
  await expect(row.getByRole('button',{name:'核准資格'})).toBeVisible();
  await expect(page.locator('#platformStatus')).toContainText('資格已有後續異動');
  const writes=observed.calls.filter(c=>c.action==='platform.qualification.remove');
  expect(writes).toHaveLength(2);expect(writes[1]).toEqual(writes[0]);
  expect(await h.call('platform_my_admin_qualification',[h.owner])).toEqual(newer);
  expect(observed.errors).toEqual([]);
 }finally{await page.close();await h.db.close();}
});
