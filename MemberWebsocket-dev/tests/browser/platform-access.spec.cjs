const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const businessFixture=require('../integration/business-platform-fixture.cjs');
let server,base;
const root=path.resolve(__dirname,'../..');
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const uri=new URL(req.url,'http://localhost');
  const file=path.resolve(root,'.'+(uri.pathname.endsWith('/')?uri.pathname+'index.html':uri.pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/json'});
  res.end(fs.readFileSync(file));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));

test('AC-PLAT-207: LINE creates super_admins pending; only a Supabase Table Editor toggle activates and revokes in a real browser',async({context})=>{
 const h=await businessFixture();h.allowedOrigins.add(base);
 const pages=[],actions=[];
 let reportCapability=true;
 async function open(actor){
  const page=await context.newPage();pages.push(page);
  await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
   memberLiffId:'2010787602-member',platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
   'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'+JSON.stringify(actor)+'};'}));
  await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'text/javascript',body:''}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON();actions.push(body.action);
   const headers=new Headers(route.request().headers());headers.set('Origin',base);
   const response=await h.handler(new Request(route.request().url(),{
    method:'POST',headers,body:JSON.stringify(body)
   }));
   let json=await response.json();
   if (!reportCapability && body.action==='platform.bootstrap' && json.data)
     json={...json,data:{...json.data,canManageSharedFrontdesk:null}};
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),json});
  });
  await page.goto(base+'/platform/');
  return page;
 }
 try{
  const manager=await open('manager');
  await expect(manager.locator('#platformAuthorizationNotice')).toBeVisible();
  await expect(manager.locator('#platformWorkspace')).toBeHidden();
  await expect(manager.locator('#rootSharedFrontdeskSettings')).toBeHidden();
  await expect(manager.locator('#platformAuthorizationNotice')).toHaveText('總管理員權限尚未核准');
  await expect(manager.locator('#platformStatus')).toBeHidden();
  await expect(manager.locator('#platformHeader')).toBeHidden();
  await expect(manager.locator('#platformLoginGate,#platformLoginButton')).toHaveCount(0);
  const pending=(await h.db.query('select singleton,admin_id,enabled,display_name from platform_private.super_admins where line_user_id=$1',['U'+'2'.repeat(32)])).rows[0];
  expect(pending.singleton).toBe(null);
  expect(pending.admin_id).toBe(null);
  expect(pending.enabled).toBe(false);
  expect(pending.display_name).toBe('商家管理員');
  await h.db.exec("update platform_private.super_admins set enabled=true where line_user_id='U22222222222222222222222222222222'");
  await manager.reload();
  await expect(manager.locator('#platformWorkspace')).toBeVisible();
  await expect(manager.locator('#platformAccessPanel')).toHaveCount(0,'not approved through Platform UI');
  await expect(manager.locator('#rootSharedFrontdeskAccess')).toContainText('只有原始總管理員能設定共用櫃檯');
  await expect(manager.locator('#rootSharedFrontdeskSettings')).toBeHidden();
  await expect(manager.locator('#platformStatus')).toHaveText('平台管理員 商家管理員，已登入。');
  expect(actions.some(action=>action.startsWith('platform.root.frontdesk-shared.'))).toBe(false);
  reportCapability=false;
  await manager.locator('#rootSyncNow').click();
  await expect(manager.locator('#rootSharedFrontdeskAccess')).toContainText('暫時無法確認共用櫃檯權限');
  await expect(manager.locator('#rootSharedFrontdeskSettings')).toBeHidden();
  await expect(manager.locator('#platformWorkspace')).toBeVisible();
  reportCapability=true;
  await h.db.exec("update platform_private.super_admins set enabled=false where line_user_id='U22222222222222222222222222222222'");
  await manager.reload();
  await expect(manager.locator('#platformAuthorizationNotice')).toBeVisible();
  await expect(manager.locator('#platformWorkspace')).toBeHidden();
  expect((await h.db.query("select enabled from platform_private.super_admins where line_user_id='U22222222222222222222222222222222'")).rows[0].enabled).toBe(false);
 }finally{for(const page of pages)await page.close();await h.db.close();}
});


test('AC-GLOBAL-LIFF-005: root edits unscoped admin LIFF, keeps merchant and root identities',async({page})=>{
 const h=await businessFixture(),errors=[],actions=[];
 try{
  const tenant=await h.approve('U'+'2'.repeat(32),'global-login-separated-shop');
  const before=(await h.db.query('select line_config,version from platform_private.tenants where id=$1',[tenant.id])).rows[0];
  h.allowedOrigins.add(base);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept());
  await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-vhevCvvD',
   platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
   body:"window.liff={init:async data=>{window.rootLiffUsed=data.liffId},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'root'};"}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const data=route.request().postDataJSON();actions.push(data.action);
   const headers=new Headers(route.request().headers());headers.set('Origin',base);
   const res=await h.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(data)}));
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.goto(base+'/platform/');
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  await expect(page.locator('#globalAdminLoginId')).toHaveValue('2010791619-vhevCvvD');
  await expect(page.locator('#globalAdminLoginSave')).toBeEnabled();
  await page.locator('#globalAdminLoginId').fill('2012905119-globalNew');
  await page.locator('#globalAdminLoginSave').click();
  await expect(page.locator('#globalAdminLoginMessage')).toContainText('已更新');
  const result=(await h.db.query('select admin_liff_id,version from platform_private.default_admin_login')).rows[0];
  expect(result).toEqual({admin_liff_id:'2012905119-globalNew',version:2});
  expect((await h.db.query('select line_config,version from platform_private.tenants where id=$1',[tenant.id])).rows[0]).toEqual(before);
  expect(await page.evaluate(()=>window.rootLiffUsed)).toBe('2012065297-VunxFBj8');
  expect(actions.filter(x=>x==='platform.root.admin-login.save')).toHaveLength(1);
  expect(actions.filter(x=>x==='platform.root.admin-line.save')).toHaveLength(0);
  await page.reload();
  await expect(page.locator('#globalAdminLoginId')).toHaveValue('2012905119-globalNew');
  expect(errors).toEqual([]);
 }finally{await h.db.close();}
});

test('AC-SFD-ROOT-UI: root settings are lazy, merchant opt-in is separate, and failed writes retry the same request', async ({page}) => {
 const h=await businessFixture();
 const calls=[];
 const person={id:'staff-1',version:3,displayName:'共用人員',status:'approved'};
 const stores=[
  {tenantId:'store-a',name:'本地店',business:'local-store',merchantOptedIn:false,enabled:true,allowConfirm:true},
  {tenantId:'store-b',name:'共用店',business:'shared-store',merchantOptedIn:true,enabled:true,allowConfirm:true,allowNotify:true}
 ];
 let state={version:7,portal:{enabled:false,liffId:'',loginChannelId:''},staff:[person],stores,grants:[],
  rejectionPolicy:{dropdownTitle:'新預約拒絕原因',reasons:[],modification:{dropdownTitle:'改約拒絕原因',reasons:[]}}};
 let failPortal=true, revoked='';
 let source={version:21,tenantId:null,sourceReady:false,stores:[stores[0]]};
 const prefix='platform.root.frontdesk-shared.';
 page.on('dialog',dialog=>dialog.accept());
 await page.setViewportSize({width:390,height:844});
 h.allowedOrigins.add(base);
 try {
  await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
   platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
   body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'root'};"}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON();
   const headers=new Headers(route.request().headers());headers.set('Origin',base);
   if (!body.action.startsWith(prefix)) {
    const response=await h.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(body)}));
    return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
   }
   calls.push(body);
   const fulfill=(status,json)=>route.fulfill({status,headers:{'Access-Control-Allow-Origin':base},json});
   if (body.action===prefix+'get') return revoked
    ? fulfill(403,{ok:false,error:{code:revoked}})
    : fulfill(200,{ok:true,data:state});
   if (body.action===prefix+'source.get') return fulfill(200,{ok:true,data:source});
   if (body.action===prefix+'source.save') {
    source={...source,tenantId:body.tenantId,sourceReady:true,version:source.version+1};
    return fulfill(200,{ok:true,data:{version:source.version}});
   }
   if (body.action===prefix+'portal.save' && failPortal) {
    failPortal=false;
    return fulfill(503,{ok:false,error:{code:'PLATFORM_UNAVAILABLE'}});
   }
   if (body.action===prefix+'portal.save') state.portal={enabled:body.enabled,loginChannelId:body.loginChannelId,liffId:body.liffId};
   if (body.action===prefix+'store.save') {
    Object.assign(stores[0],{enabled:body.enabled,shareStaffRoster:body.shareStaffRoster,
     shareRejectionPolicy:body.shareRejectionPolicy,allowConfirm:body.allowConfirm,
     allowReject:body.allowReject,allowNotify:body.allowNotify});
   }
   if (body.action===prefix+'grant.save') state.grants=[{tenantId:body.tenantId,staffId:body.staffId,canReview:body.canReview,canNotify:body.canNotify}];
   if (body.action===prefix+'rejection-policy.save') state.rejectionPolicy=body.rejectionPolicy;
   if (body.action===prefix+'staff.review') return fulfill(409,{ok:false,error:{code:'PLATFORM_CONFLICT'}});
   return fulfill(200,{ok:true,data:{version:++state.version}});
  });
  await page.goto(base+'/platform/');
  const ui=page.locator('#rootSharedFrontdeskSettings');
  await expect(ui).toBeVisible();
  expect(calls).toHaveLength(0);
  await ui.locator('summary').click();
  await expect(ui.getByText(/共用入口目前未開放/)).toBeVisible();
  await expect(ui.getByText(base+'/frontdesk-shared/', {exact:true})).toBeVisible();
  const panel=page.getByRole('region',{name:'預設櫃檯通知'});
  const token=panel.getByLabel('通知用 Channel access token');
  await expect(token).toHaveAttribute('type','password');
  await expect(panel.getByLabel('通知用 Messaging API Channel ID')).toBeVisible();
  await ui.getByRole('button',{name:'複製 Endpoint URL'}).click();
  await expect(ui.getByRole('status')).toContainText('已複製 Endpoint URL');
  expect(await page.evaluate(()=>navigator.clipboard.readText())).toBe(base+'/frontdesk-shared/');
  await ui.getByLabel('登入 Channel ID').fill('2012065297');
  const liff=ui.getByLabel('櫃檯 LIFF ID／入口網址');
  await liff.fill('https://liff.line.me.example/2012065297-desk-LIFF');
  await ui.getByRole('button',{name:'儲存共用入口'}).click();
  expect(calls.filter(call=>call.action===prefix+'portal.save')).toHaveLength(0);
  await liff.fill('https://liff.line.me/2012065297-desk-LIFF');
  await ui.getByLabel('啟用共用櫃檯入口').check();
  await ui.getByRole('button',{name:'儲存共用入口'}).click();
  await expect(ui.getByRole('status')).toContainText('儲存結果尚未確認');
  await ui.getByRole('button',{name:'重試同一筆儲存'}).click();
  await expect(ui.getByRole('status')).toContainText('設定已儲存');
  const portals=calls.filter(call=>call.action===prefix+'portal.save');
  expect(portals[0]).toEqual(portals[1]);
  expect(portals[0]).toMatchObject({expectedVersion:7,enabled:true, liffId:'2012065297-desk-LIFF'});
  await ui.getByLabel('設定分類').selectOption('grants');
  await expect(ui.getByText(/商家目前使用本地櫃檯/)).toBeVisible();
  await expect(ui.getByRole('button',{name:'儲存此商家的人員權限'})).toBeDisabled();
  await ui.getByLabel('商家',{exact:true}).selectOption('store-b');
  await expect(ui.getByText(/商家已選擇共用櫃檯/)).toBeVisible();
  await ui.getByLabel('可依此商家的確認／拒絕設定處理預約').check();
  await ui.getByRole('button',{name:'儲存此商家的人員權限'}).click();
  await expect(ui.getByRole('status')).toContainText('設定已儲存');
  expect(calls.find(call=>call.action===prefix+'grant.save')).toMatchObject({
   tenantId:'store-b',staffId:'staff-1',canReview:true,canNotify:false,expectedVersion:8
  });
  await ui.getByLabel('設定分類').selectOption('policy');
  const mod=ui.getByRole('group',{name:'拒絕修改預約',exact:true});
  await mod.getByRole('button',{name:'新增原因'}).click();
  await mod.getByLabel('櫃檯端選項名稱').fill('改約當天已滿');
  await mod.getByLabel('會員端拒絕原因說明').fill('請再選其他日期。');
  await ui.getByRole('button',{name:'儲存兩類拒絕原因'}).click();
  await expect(ui.getByRole('status')).toContainText('設定已儲存');
  expect(calls.find(call=>call.action===prefix+'rejection-policy.save').rejectionPolicy).toMatchObject({
   reasons:[],modification:{reasons:[{label:'改約當天已滿',memberDescription:'請再選其他日期。'}]}
  });
  await ui.getByLabel('設定分類').selectOption('staff');
  await ui.getByLabel('審核結果').selectOption('suspended');
  await ui.getByRole('button',{name:'儲存審核結果'}).click();
  await expect(ui.getByRole('status')).toContainText('已被其他總管理員更新');
  await expect(ui.getByLabel('審核結果')).toBeDisabled();
  expect(calls.find(call=>call.action===prefix+'staff.review')).toMatchObject({
   staffVersion:3,staffId:'staff-1',status:'suspended',expectedVersion:10
  });
  await ui.getByRole('button',{name:'重新讀取設定'}).click();
  await expect(ui.getByLabel('審核結果')).toBeEnabled();
  await ui.getByLabel('設定分類').selectOption('stores');
  await ui.getByLabel('商家',{exact:true}).selectOption('store-a');
  await ui.getByLabel('採用共用拒絕預約設定').check();
  await ui.getByRole('button',{name:'儲存商家範圍'}).click();
  await expect(ui.getByRole('status')).toContainText('設定已儲存');
  await expect(ui.getByText(/商家目前使用本地櫃檯/)).toBeVisible();
  const storeSave=calls.find(call=>call.action===prefix+'store.save');
  expect(storeSave).toMatchObject({tenantId:'store-a',shareRejectionPolicy:true,expectedVersion:10});
  expect(storeSave).not.toHaveProperty('merchantOptedIn');
  await ui.getByLabel('設定分類').selectOption('source');
  await ui.getByLabel('共用入口與通知來源商家').selectOption('store-a');
  await ui.getByRole('button',{name:'儲存來源商家'}).click();
  await expect(ui.getByRole('status')).toContainText('設定已儲存');
  expect(calls.find(call=>call.action===prefix+'source.save')).toMatchObject({
   tenantId:'store-a',expectedVersion:21
  });
  await expect(ui.getByLabel('共用入口與通知來源商家')).toHaveValue('store-a');
  expect(await ui.evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(await ui.evaluate(el=>el.clientWidth+1));
  // A strict revocation between bootstrap and a settings RPC clears the
  // editor immediately but does not dismiss the wider Platform workspace.
  revoked='PLATFORM_ROOT_REQUIRED';
  await ui.getByRole('button',{name:'重新讀取設定'}).click();
  await expect(ui).toBeHidden();
  await expect(ui.locator('[data-shared-frontdesk-editor]')).toBeEmpty();
  await expect(page.locator('#rootSharedFrontdeskAccess')).toContainText('只有原始總管理員能設定共用櫃檯');
  await expect(page.locator('#platformWorkspace')).toBeVisible();
  revoked='';
  await page.locator('#rootSyncNow').click();
  await expect(ui).toBeVisible();
  await ui.locator('summary').click();
  await expect(ui.getByRole('button',{name:'重新讀取設定'})).toBeEnabled();
  await token.fill('synthetic-token-unsaved');
  revoked='PLATFORM_ADMIN_REQUIRED';
  await ui.getByRole('button',{name:'重新讀取設定'}).click();
  await expect(page.locator('#platformAuthorizationNotice')).toBeVisible();
  await expect(ui).toBeHidden();
  await expect(ui.locator('[data-shared-frontdesk-editor]')).toBeEmpty();
  await expect(page.locator('#rootDefaultFrontdeskToken')).toHaveValue('');
 } finally {await h.db.close();}
});

for(const [path,feature,identity] of [
 ['/admin/',undefined,'admin'],
 ['/admin/frontdesk-settings/',undefined,'admin'],
 ['/member/','membership','member'],
 ['/booking/','booking','booking']
]){
 test('AC-STARTUP-RECOVERY: '+path+' keeps scoped discovery through one interrupted connection',async({page})=>{
  const seen=[];
  const config={supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',productizedAdmin:true};
  await page.route('**/config.json*',r=>r.fulfill({json:config}));
  await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
   'window.liff={init:async({liffId})=>{window.fixtureStartupLiff=liffId},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"synthetic-browser-fixture"};'}));
  await page.route('https://cdn.jsdelivr.net/**',r=>r.fulfill({contentType:'text/javascript',body:''}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
   const body=r.request().postDataJSON();
   if(body.action!=='platform.business.public')return r.fulfill({status:401,json:{ok:false,error:{code:'AUTH_REQUIRED'}}});
   seen.push(body);
   if(seen.length===1)return r.abort('failed');
   return r.fulfill({json:{ok:true,data:{business:'scope-a',name:'測試商家',features:{membership:true,booking:true},
    line:{adminChannelId:'2010791619',adminLiffId:'2010791619-admin',memberLiffId:'2010787602-member',bookingLiffId:'2010787603-booking'}}}});
  });
  await page.goto(base+path+'?business=scope-a',{waitUntil:'domcontentloaded'});
  await expect.poll(()=>page.evaluate(()=>window.fixtureStartupLiff||'')).toMatch(new RegExp('-'+identity+'$'));
  expect(seen).toEqual(Array.from({length:2},()=>({action:'platform.business.public',business:'scope-a',...(feature&&{feature})})));
 });
}

test('root merchant entry uses dedicated LINE at both requested routes without granting merchant writes',async({page})=>{
 const h=await businessFixture(),requests=[];
 try{
  await h.db.exec(fs.readFileSync(path.resolve(root,'supabase/migrations/20261205163260_root_merchant_entry_read_only.sql'),'utf8'));
  const actor='U'+'2'.repeat(32);
  const tenant=await h.approve(actor,'root-merchant-view-shop');
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb, module_line=jsonb_build_object('booking',jsonb_build_object('frontdesk',jsonb_build_object('enabled',true))) where id=$1",[tenant.id]);
  await h.call({action:'platform.bootstrap'},'manager');
  await h.db.exec(`update platform_private.super_admins set enabled=true where line_user_id='${actor}'`);
  h.allowedOrigins.add(base);
  let token='root';
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
   body:'window.liff={init:async cfg=>{window.testLiff=cfg.liffId},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'+JSON.stringify(token)+'};'}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const request=route.request().postDataJSON();requests.push(request);
   const headers=new Headers(route.request().headers());headers.set('Origin',base);
   const res=await h.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(request)}));
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  const query='?business='+tenant.slug+'&platformView=1';
  await page.setViewportSize({width:320,height:780});
  await page.goto(base+'/admin/'+query);
  await expect(page.locator('#rootMerchantEntryTitle')).toHaveText('管理商家｜'+tenant.name);
  await expect(page.locator('#rootMerchantEntry')).toBeVisible();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.testLiff)).toBe('2012065297-VunxFBj8');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await expect(page.getByText('總管理員檢視（唯讀）。不變更商家設定、人員或預約。')).toBeVisible();
  await page.goto(base+'/admin/frontdesk-settings/'+query);
  await expect(page.locator('#rootMerchantEntryTitle')).toHaveText('櫃檯設定｜'+tenant.name);
  await expect(page.locator('#rootMerchantEntrySummary')).toContainText('已啟用');
  expect(requests.map(({action,business,surface})=>({action,business,surface}))).toEqual(['admin','frontdesk']
   .map(surface=>({action:'platform.root.merchant-entry.get',business:tenant.slug,surface})));
  const body={action:'platform.root.merchant-entry.get',business:tenant.slug,surface:'frontdesk'};
  const entry=(await h.call(body)).body.data;
  expect(Object.keys(entry).sort()).toEqual(['business','expiresAt','features','frontdeskEnabled','name','readOnly','surface']);
  expect((await h.call(body,'invalid')).status).toBe(401);
  expect((await h.call({...body,business:'some-other-shop'})).status).toBe(403);
  expect((await h.call({action:'platform.application.bootstrap',business:tenant.slug})).status).not.toBe(200);
  const grants=await h.db.query("select has_function_privilege('authenticated','public.platform_root_merchant_entry(text,text,timestamptz,text)','EXECUTE') as can_call");
  expect(grants.rows[0].can_call).toBe(false);
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":false}'::jsonb where id=$1",[tenant.id]);
  expect((await h.call(body)).status).toBe(403);
  await h.db.query("update platform_private.tenants set expires_at=now()-interval '1 minute' where id=$1",[tenant.id]);
  expect((await h.call({...body,surface:'admin'})).status).toBe(403);
  token='manager';
  await page.goto(base+'/admin/'+query);
  await expect(page.locator('#platformAuthorizationNotice')).toBeVisible();
  await expect(page.locator('#rootMerchantEntry')).toBeHidden();
 }finally{await h.db.close();}
});
