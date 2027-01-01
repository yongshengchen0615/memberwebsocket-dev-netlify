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


for(const width of [390,1280])test('LIFF HTML pattern v rejects invalid IDs without console errors '+width,async({page})=>{
 await page.setViewportSize({width,height:850});
 const errors=[];page.on('console',m=>{if(m.type()==='error'&&/pattern attribute|invalid regular expression/i.test(m.text()))errors.push(m.text());});
 const html=fs.readFileSync(path.join(root,'platform/index.html'),'utf8');
 const result=await page.evaluate(html=>{
  const source=new DOMParser().parseFromString(html,'text/html');
  const selectors=['#globalAdminLoginId','input[name=adminLiffId][pattern]:not(#globalAdminLoginId)','input[name=recipientLoginLiffId][pattern]'];
  return selectors.map(selector=>{
   const field=source.querySelector(selector);
   if(!field)return {selector,missing:true};
   const input=document.importNode(field,true);document.body.append(input);
   const valid=[];for(const value of ['2010791619-Ab_9-Z','2010791619-A','2010791619-','2010791619-A B','2010791619-A/B','1234-A','12345-A','1234567890123456789012345678901-A']){input.value=value;valid.push(input.validity.patternMismatch);input.checkValidity();}
   const pattern=input.getAttribute('pattern');let compiled=true;try{new RegExp(pattern,'v');}catch{compiled=false;}
   input.remove();return {selector,compiled,valid};
  });
 },html);
 expect(result).toEqual([
  {selector:'#globalAdminLoginId',compiled:true,valid:[false,false,true,true,true,true,true,true]},
  {selector:'input[name=adminLiffId][pattern]:not(#globalAdminLoginId)',compiled:true,valid:[false,false,true,true,true,true,false,true]},
  {selector:'input[name=recipientLoginLiffId][pattern]',compiled:true,valid:[false,false,true,true,true,true,false,true]}
 ]);
 expect(errors).toEqual([]);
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

async function installRootSettingsFixture(db){
 const read=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
 await db.exec(read('20261205163260_root_merchant_entry_read_only.sql'));
 await db.exec(read('20261205112000_merchant_client_version_visibility.sql'));
 const cadence=read('20261205162400_frontdesk_conflict_cadence.sql').match(
  /create function platform_private\.frontdesk_conflict_cadence_valid[\s\S]+?\$fn\$;/)[0];
 await db.exec(cadence);
 const leave=read('20261205163000_technician_self_leave_policy.sql').split('-- Fence all existing entry points:')[0];
 await db.exec(leave);
 await db.exec(read('20261124120000_frontdesk_configurable_rejection.sql').split('-- Add nullable snapshots')[0]);
 await db.exec(read('20261124134500_frontdesk_vacation_technicians.sql').split('-- Service-role only.')[0]);
 await db.exec(read('20261124163000_rejection_reason_removal.sql'));
 await db.exec(read('20261124163500_rejection_reasons_saved_or_removed.sql').split('do $simplify_rejection_selection$')[0]);
 const modifications=read('20261124233000_frontdesk_modification_review_and_rejection_reasons.sql');
 await db.exec(modifications.slice(modifications.indexOf('create or replace function platform_private.frontdesk_rejection_defaults()'),
  modifications.indexOf('-- Preserve existing merchant policy exactly;')));
 const source=read('20261205103000_merchant_shared_frontdesk_source.sql').split('create function platform_private.merchant_frontdesk_shared_route')[0];
 const choices=read('20261205162200_shared_frontdesk_display_name.sql').split('CREATE FUNCTION public.platform_merchant_frontdesk_labeled_choice')[0];
 const labels=read('20261205163250_frontdesk_source_own_display_name.sql').split('DO $patch$')[0];
 await db.exec(source);await db.exec(choices);await db.exec(labels);
 // Isolate upstream LINE/OA readiness. Root authorization, label writes,
 // adoption, version checks and all stored state use the real SQL.
 await db.exec(`create function platform_private.merchant_frontdesk_shared_route(id uuid)
   returns jsonb language sql stable as $$select jsonb_build_object('name',t.name)
   from platform_private.tenants t where t.id=$1 and t.module_line#>>'{booking,frontdesk,enabled}'='true'$$;
   create function platform_private.merchant_frontdesk_shared_recipients(r jsonb)
   returns setof text language sql stable as $$select 'fixture'::text where r is not null$$;`);
 const prices=read('20261105044538_booking_item_price_publishing.sql');
 const priceLock=prices.match(/create or replace function platform_private\.booking_price_authority_lock\(\)[\s\S]*?end \$locks\$;/i)[0];
 await db.exec(priceLock);
 await db.exec("alter table platform_private.tenants add column if not exists entitlements jsonb not null default '{}'::jsonb");
 await db.exec(read('20261205164000_root_merchant_settings_authority.sql'));
 await db.exec(read('20261224005900_retire_booking_date_custom_messages.sql'));
 // This fixture omits the service-price migration; install the exact lock
 // into the native LINE writers before exercising the root-specific copies.
 await db.exec(`do $x$ declare sig text; body text; begin
  foreach sig in array array['platform_save_module_line_for_merchant(text,uuid,timestamptz,text,integer,uuid,text,jsonb,jsonb)',
    'platform_save_notification_route_for_merchant(text,uuid,timestamptz,text,text,text,integer,uuid,text,text,jsonb)'] loop
   select pg_get_functiondef(('public.'||sig)::regprocedure) into strict body;
   if position('platform_private.booking_price_authority_lock()' in body)=0 then
    if position('BEGIN'||chr(10) in body)>0 then
     execute replace(body,'BEGIN'||chr(10),'BEGIN PERFORM platform_private.booking_price_authority_lock();'||chr(10));
    else
     execute replace(body,'begin'||chr(10),'begin PERFORM platform_private.booking_price_authority_lock();'||chr(10));
    end if;
   end if;
  end loop;
 end $x$;`);
 await db.exec(read('20261205164010_root_merchant_module_line.sql'));
 await db.exec(read('20261205164040_root_merchant_membership_terms.sql'));
 await db.exec(read('20261205164050_root_merchant_membership_tiers.sql'));
 await db.exec(read('20261205164060_root_merchant_ticket_rules.sql'));
 await db.exec(read('20261205164070_root_merchant_booking_catalog.sql'));
 await db.exec(read('20261205164080_root_merchant_booking_receipt_policy.sql'));
 await db.exec(read('20261205164090_root_merchant_technician_schedule.sql'));
 await db.exec(read('20261205164100_root_merchant_technician_roster.sql'));
 await db.exec(read('20261205164110_root_merchant_point_cards.sql'));
 await db.exec(read('20261205164120_root_merchant_booking_resources.sql'));
 await db.exec(read('20261205164130_root_merchant_point_ticket_templates.sql'));
 await db.exec(read('20261205164140_root_merchant_booking_no_show_policy.sql'));
 await db.exec(read('20261205164150_root_merchant_event_tickets.sql'));
 await db.exec(read('20261205164160_root_merchant_member_activities.sql'));
 await db.exec(read('20261205164170_root_merchant_fixed_ticket_settings.sql'));
 const priceFixture=read('20261105044538_booking_item_price_publishing.sql');
 const before=priceFixture.match(/create or replace function platform_private\.booking_price_authority_before_statement\([\s\S]+?end \$statement\$;/i)[0];
 await db.exec(before);
 await db.exec(read('20261205164180_root_merchant_booking_prices.sql'));
 await db.exec(read('20261205164190_root_merchant_catalog_order.sql'));
 await db.exec(read('20261205164200_root_merchant_grant_message_presets.sql'));
}
test('root merchant settings use dedicated LINE at both requested routes without becoming the merchant owner',async({page})=>{
 const h=await businessFixture(),requests=[];
 try{
  await installRootSettingsFixture(h.db);
  const actor='U'+'2'.repeat(32);
  const tenant=await h.approve(actor,'root-merchant-view-shop');
  for(const file of ['20261129102000_tier_privileges.sql','20261129130000_monthly_tier_privilege_visibility.sql',
    '20261130062000_tier_min_online_booking_days.sql'])
   await h.db.exec(fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8'));
  const readTierMigration=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
  await h.db.exec(readTierMigration('20261205164529_root_preconfigure_membership_tiers.sql').split('DO $patch$')[0]);
  await h.db.exec(readTierMigration('20261205164552_tier_ticket_category_limits.sql'));
  await h.db.exec(readTierMigration('20261205164555_friend_booking_service_time_bonus.sql'));
  await h.db.exec(readTierMigration('20261224006900_companion_booking_bonus_settings.sql'));
  await h.db.exec(readTierMigration('20261226010700_tier_daily_ticket_settings.sql'));

  const schema='business_'+tenant.id.replaceAll('-','');
  expect(schema).toMatch(/^business_[0-9a-f]{32}$/);
  // This projection test needs the latest notice columns, not unrelated
  // booking workflows. All test data remains in the disposable merchant schema.
  await h.db.exec(`alter table ${schema}.booking_settings
   add column if not exists pending_message text not null default '待確認',
   add column if not exists reminder_message text not null default '預約提醒',
   add column if not exists onsite_edit_message text not null default '現場修改提醒',
   add column if not exists holiday_notice text not null default '',
   add column if not exists out_of_range_notice text not null default '',
   add column if not exists pending_booking_limit integer not null default 0,
   add column if not exists max_advance_days integer not null default 0,
   add column if not exists phone_booking_number text not null default '',
   add column if not exists ticket_booking_required boolean not null default true;`);
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb, module_line=jsonb_build_object('booking',jsonb_build_object('frontdesk',jsonb_build_object('enabled',true))) where id=$1",[tenant.id]);
  await h.call({action:'platform.bootstrap'},'manager');
  await h.db.exec(`update platform_private.super_admins set enabled=true where line_user_id='${actor}'`);
  h.allowedOrigins.add(base);
  await h.db.exec(`alter table ${schema}.event_ticket_settings add column if not exists max_tickets_per_day integer,
    add column if not exists visibility_policy text not null default 'eligible_only';
    insert into ${schema}.event_ticket_settings(id) values(1) on conflict(id) do nothing;`);
  const initialRoot=(await h.call({action:'platform.root.merchant-entry.settings.get',business:tenant.slug,surface:'admin'}));
  expect(initialRoot.status,JSON.stringify(initialRoot)+' '+h.rpc.lastError?.message).toBe(200);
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
  await h.db.query('update platform_private.merchant_frontdesk_shared_source set tenant_id=$1 where singleton',[tenant.id]);
  const query='?business='+tenant.slug+'&platformView=1';
  await page.setViewportSize({width:320,height:780});
  await page.goto(base+'/admin/'+query);
  await expect(page.locator('#rootMerchantEntryTitle')).toHaveText('管理商家｜'+tenant.name);
  await expect(page.locator('#rootMerchantEntry')).toBeVisible();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(await page.evaluate(()=>window.testLiff)).toBe('2012065297-VunxFBj8');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.getByLabel('商家網頁抬頭').fill('總管理員設定的抬頭');
  await page.getByRole('checkbox',{name:'預約',exact:true}).uncheck();
  await page.getByRole('button',{name:'儲存網頁顯示'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await page.reload();
  await expect(page.getByLabel('商家網頁抬頭')).toHaveValue('總管理員設定的抬頭');
  await expect(page.getByRole('checkbox',{name:'預約',exact:true})).not.toBeChecked();
  await page.getByLabel('啟用技師排休限制').check();
  await page.getByLabel('最多可排幾個月').fill('2');
  await page.getByRole('button',{name:'新增開放時段'}).click();
  await page.getByLabel('開放開始').fill('2027-01-03T09:00');
  await page.getByLabel('開放截止').fill('2027-01-03T11:00');
  await page.getByRole('button',{name:'儲存技師排休限制'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const leaveResult=(await h.db.query('select version,policy from platform_private.technician_self_leave_policies where tenant_id=$1',[tenant.id])).rows[0];
  expect(leaveResult).toMatchObject({version:1,policy:{enabled:true,maxMonths:2,windows:[{opensAt:'2027-01-03T09:00',closesAt:'2027-01-03T11:00'}]}});
  await page.getByRole('button',{name:'載入預約訊息設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入預約訊息。');
  await page.getByLabel('預約申請訊息').fill('根端測試訊息');
  await page.getByRole('button',{name:'儲存預約訊息設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const bookingMessages=(await h.call({action:'platform.root.merchant-entry.booking-messages.get',business:tenant.slug})).body.data;
  expect(bookingMessages.messages.pendingMessage).toBe('根端測試訊息');
  expect(bookingMessages).not.toHaveProperty('bookings');
  const messageSave=requests.find(r=>r.action==='platform.root.merchant-entry.booking-messages.save');
  expect(Object.keys(messageSave.messages).sort()).toEqual(['bookingNotice','onsiteEditMessage','pendingMessage','reminderMessage']);
  await expect(page.locator('#rootMerchantBookingMessagesForm textarea[name=holidayNotice], #rootMerchantBookingMessagesForm textarea[name=outOfRangeNotice]')).toHaveCount(0);
  expect((await h.call({...messageSave,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.call({...messageSave,messages:{...messageSave.messages,sendTo:'U'+'2'.repeat(32)}})).status).toBe(400);
  expect((await h.call({...messageSave,expectedUpdatedAt:bookingMessages.updatedAt},'manager')).status).toBe(403);
  await page.getByRole('button',{name:'載入共用預約設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入共用預約設定。');
  await page.getByLabel('每位用戶待確認預約上限').fill('2');
  await page.getByRole('button',{name:'儲存共用預約設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const common=(await h.call({action:'platform.root.merchant-entry.booking-common.get',business:tenant.slug})).body.data;
  expect(common.settings.pendingBookingLimit).toBe(2);
  expect(common).not.toHaveProperty('bookings');
  await expect(page.locator('#rootMerchantTicketRule option[value=pointcard-limit]')).toHaveText('集點卡票券每日使用上限');
  await page.locator('#rootMerchantTicketRule').selectOption('event-ticket-limit');
  await page.getByRole('button',{name:'載入票券規則'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入票券規則。');
  await page.getByLabel('每日使用上限（0 不限）').fill('4');
  await page.getByRole('button',{name:'儲存票券規則'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const ticketSettings=(await h.call({action:'platform.root.merchant-entry.ticket-rules.get',business:tenant.slug,rule:'event-ticket-limit'})).body.data;
  expect(ticketSettings).toMatchObject({rule:'event-ticket-limit',value:4});
  await page.getByRole('button',{name:'載入會員階級'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入會員階級。');
  // AC448-BOTH-UI: the recipient's own rate applies in either direction, independently of companions.
  const rewardHelp=page.locator('#rootMerchantTiersForm').locator('p').filter({hasText:'回饋好友時數'});
  await expect(rewardHelp).toBeVisible();
  await expect(rewardHelp).toContainText(/不論誰邀請誰.*本人預約活動專屬技師.*完成合格服務.*同店所有有效好友.*各自的階級比例.*不足 1 分鐘不計/);
  await expect(rewardHelp).toContainText(/好友同行加贈時數.*第二位起.*完成服務.*預約人.*設為 0.*不加贈/);
  await expect(rewardHelp).not.toContainText(/受邀好友|邀請人的階級|推薦人/);
  const gold=page.locator('#rootMerchantTierRows [data-tier-key="gold"]');
  await gold.getByLabel('卡面樣式').selectOption('ocean');
  await gold.getByLabel('會員活動加成百分比').fill('8');
  await gold.getByLabel('每日最多使用集點卡票券數').fill('2');
  await gold.getByLabel('每日最多使用活動票券數').fill('4');
  const silverCaps=page.locator('#rootMerchantTierRows [data-tier-key="silver"]');
  await silverCaps.getByLabel('每日最多使用集點卡票券數').fill('0');
  await silverCaps.getByLabel('每日最多使用活動票券數').fill('');
  await gold.getByLabel('回饋好友時數（%）').fill('33');
  await gold.getByLabel('好友同行加贈時數（%）').fill('17');
  await page.getByRole('button',{name:'儲存會員階級'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await expect(gold.getByLabel('卡面樣式')).toHaveValue('ocean');
  const tierGet={action:'platform.root.merchant-entry.membership-tiers.get',business:tenant.slug};
  const silverPayload=requests.find(r=>r.action.endsWith('membership-tiers.save')).tiers.find(t=>t.tierKey==='silver');
  expect(silverPayload).toMatchObject({pointTicketsPerUse:0,eventTicketsPerDay:null});
  await expect(silverCaps.getByLabel('每日最多使用集點卡票券數')).toHaveValue('0');
  await expect(silverCaps.getByLabel('每日最多使用活動票券數')).toHaveValue('');
  expect((await h.call(tierGet)).body.data.tiers.find(t=>t.tierKey==='gold')).toMatchObject({styleKey:'ocean',activityBonusPercent:8,pointTicketsPerUse:2,eventTicketsPerDay:4,friendBookingBonusPercent:33,companionBookingBonusPercent:17});
  expect((await h.call(tierGet,'manager')).status).toBe(403);
  await page.getByRole('button',{name:'載入會員條款'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入會員條款。');
  const termsForm=page.locator('#rootMerchantTermsForm');
  await termsForm.getByLabel('版本',{exact:true}).fill('root-test-terms-1');
  await termsForm.getByLabel('標題',{exact:true}).fill('根端測試條款');
  await termsForm.getByLabel('完整條款').fill('這是一筆隔離的驗收條款。');
  await termsForm.getByLabel('生效時間（台灣時間）').fill('2026-12-01T09:00');
  await termsForm.getByRole('button',{name:'儲存條款草稿'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await expect(termsForm.getByLabel('標題',{exact:true})).toHaveValue('根端測試條款');
  page.once('dialog',dialog=>dialog.accept());
  await termsForm.getByRole('button',{name:'啟用已儲存的條款'}).click();
  await expect(termsForm.getByLabel('標題',{exact:true})).toBeDisabled();
  const termsList={action:'platform.root.merchant-entry.membership-terms.list',business:tenant.slug};
  const published=(await h.call(termsList)).body.data.terms.find(t=>t.version==='root-test-terms-1');
  expect(published).toMatchObject({status:'active',required:true});
  expect((await h.call(termsList,'manager')).status).toBe(403);
  expect((await h.call({...termsList,action:'platform.root.merchant-entry.membership-terms.activate',id:published.id,
   expectedUpdatedAt:published.updatedAt,requestId:crypto.randomUUID()})).status).toBe(409);
  await page.locator('#rootMerchantLineFeature').selectOption('membership');
  await page.getByRole('button',{name:'載入 LINE 設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入此用戶端的 LINE 設定。');
  await page.getByLabel('用戶端 Login Channel ID').fill('2010000123');
  await page.getByLabel('用戶端 LIFF ID').fill('2010000123-root-fixture');
  await page.locator('#rootMerchantModuleLoginForm').getByLabel('Messaging API Channel ID',{exact:true}).fill('2010123456');
  await page.getByLabel('更新模組 Token').fill('synthetic-root-token-fixture-01234567');
  await page.getByLabel('更新模組 Secret').fill('a'.repeat(32));
  await page.getByRole('button',{name:'儲存用戶端 LINE 入口'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await expect(page.getByLabel('更新模組 Token')).toHaveValue('');
  await expect(page.getByLabel('更新模組 Secret')).toHaveValue('');
  await page.getByRole('button',{name:'儲存會員通知設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const moduleRead={action:'platform.root.merchant-entry.module-line.get',business:tenant.slug,feature:'membership'};
  const moduleData=(await h.call(moduleRead)).body.data;
  expect(moduleData).toMatchObject({memberLiffId:'2010000123-root-fixture',credentialsConfigured:true,notification:{mode:'inherit',channelId:'2010123456'}});
  expect(moduleData).not.toHaveProperty('tenantId');
  expect(JSON.stringify(moduleData)).not.toContain('synthetic-root-token');
  expect((await h.call(moduleRead,'manager')).status).toBe(403);
  await h.db.exec('truncate public.api_rate_limits'); // Start the next simulated minute for the frontdesk scenario.
  await page.goto(base+'/admin/frontdesk-settings/'+query);
  await expect(page.locator('#rootMerchantEntryTitle')).toHaveText('櫃檯設定｜'+tenant.name);
  await expect(page.locator('#rootMerchantEntrySummary')).toContainText('已啟用');
  await page.getByLabel('櫃檯頁面抬頭').fill('測試櫃檯');
  await page.getByLabel('設定衝突預約刻度與服務時長').check();
  await page.getByLabel('開始時間間距').fill('2');
  await page.getByLabel('最短服務時長').fill('30');
  await page.getByLabel('最長服務時長').fill('90');
  await page.getByLabel('服務時長間距').fill('2');
  await page.getByRole('button',{name:'儲存櫃檯設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await page.getByLabel('改單原因清單標題').fill('請選擇測試改單原因');
  await page.getByRole('button',{name:'儲存櫃檯拒絕原因'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await page.getByRole('button',{name:'載入共用櫃檯設定'}).click();
  await expect(page.locator('#rootMerchantFrontdeskShareState')).toContainText('指定的共用來源');
  await expect(page.getByLabel('使用指定的共用櫃檯入口與通知')).toBeHidden();
  await page.getByLabel('商家櫃檯顯示名稱').fill('根端設定的來源名稱');
  await page.getByRole('button',{name:'儲存共用櫃檯設定'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const share={action:'platform.root.merchant-entry.frontdesk-share.get',business:tenant.slug};
  const state=(await h.call(share)).body.data;
  expect(state.displayName).toBe('根端設定的來源名稱');
  expect(state).not.toHaveProperty('envelope');
  expect((await h.call({...share,action:'platform.root.merchant-entry.frontdesk-share.save',kind:'label',
   sourceVersion:state.sourceVersion,displayNameVersion:0,displayName:'過期標籤'})).status).toBe(409);
  await h.db.exec('truncate public.api_rate_limits'); // Next isolated operator action window.
  const adopting=await h.approve('U'+'3'.repeat(32),'root-settings-adopting');
  await h.db.query("update platform_private.tenants set features=features||'{\"frontdesk\":true}'::jsonb where id=$1",[adopting.id]);
  const choice={action:'platform.root.merchant-entry.frontdesk-share.save',business:adopting.slug,kind:'choice',
   enabled:true,sourceVersion:state.sourceVersion,displayNameVersion:0,displayName:'共用櫃檯識別名稱'};
  const adopted=await h.call(choice);
  expect(adopted.status).toBe(200);
  expect(adopted.body.data).toMatchObject({isSource:false,selected:true,active:true,displayName:'共用櫃檯識別名稱'});
  const stopped=await h.call({...choice,enabled:false,displayNameVersion:adopted.body.data.displayNameVersion});
  expect(stopped.body.data.active).toBe(false);
  expect((await h.call(share)).body.data.displayName).toBe('根端設定的來源名稱');
  const reads=requests.filter(r=>r.action==='platform.root.merchant-entry.settings.get');
  expect(reads.map(({business,surface})=>[business,surface])).toEqual(['admin','admin','frontdesk'].map(surface=>[tenant.slug,surface]));
  const saves=requests.filter(r=>r.action.endsWith('.save'));
  expect(saves.map(({action,business})=>[action,business])).toEqual([
   ['platform.root.merchant-entry.title.save',tenant.slug],['platform.root.merchant-entry.technician-leave.save',tenant.slug],
   ['platform.root.merchant-entry.booking-messages.save',tenant.slug],['platform.root.merchant-entry.booking-common.save',tenant.slug],
   ['platform.root.merchant-entry.ticket-rules.save',tenant.slug],['platform.root.merchant-entry.membership-tiers.save',tenant.slug],['platform.root.merchant-entry.membership-terms.draft.save',tenant.slug],
   ['platform.root.merchant-entry.module-line.save',tenant.slug],['platform.root.merchant-entry.module-notification.save',tenant.slug],
   ['platform.root.merchant-entry.frontdesk-preferences.save',tenant.slug],
   ['platform.root.merchant-entry.frontdesk-preferences.save',tenant.slug],
   ['platform.root.merchant-entry.frontdesk-share.save',tenant.slug]]);
  const desk=(await h.call({action:'platform.root.merchant-entry.settings.get',business:tenant.slug,surface:'frontdesk'})).body.data;
  expect(desk.pageTitle).toBe('測試櫃檯');
  expect(desk.rejectionSettings.modification.dropdownTitle).toBe('請選擇測試改單原因');
  expect(desk.conflictCadence).toEqual({startStep:2,durationMin:30,durationMax:90,durationStep:2});
  expect(desk).not.toHaveProperty('staff');expect(desk).not.toHaveProperty('module_line');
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

test('root settings title writes are explicit, versioned, audited and cannot inherit merchant authority',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const merchant='U'+'2'.repeat(32),other='U'+'3'.repeat(32);
  const first=await h.approve(merchant,'root-settings-primary');
  const second=await h.approve(other,'root-settings-separate');
  await h.call({action:'platform.bootstrap'},'manager');
  await h.db.query('update platform_private.super_admins set enabled=true where line_user_id=$1',[merchant]);
  const action='platform.root.merchant-entry.title.save';
  const version=(await h.db.query('select version from platform_private.tenants where id=$1',[first.id])).rows[0].version;
  const req={action,business:first.slug,expectedVersion:version,requestId:crypto.randomUUID(),title:'測試網頁抬頭'};
  expect((await h.call({...req,actor:h.root},'manager')).status).toBe(403);
  expect((await h.call(req,'invalid')).status).toBe(401);
  const ok=await h.call(req);
  expect(ok.status).toBe(200);
  expect(ok.body.data).toEqual({business:first.slug,title:req.title,version:version+1,versionVisibility:{}});
  expect((await h.call(req)).body.data).toEqual(ok.body.data);
  expect((await h.call({...req,business:second.slug})).status).toBe(409);
  expect((await h.call({...req,requestId:crypto.randomUUID(),title:'舊版本'})).status).toBe(409);
  const contract=(await h.db.query(`select
    (select count(*)::int from platform_private.audit_events where action='ROOT_MERCHANT_SITE_TITLE_UPDATED' and actor=$1 and tenant_id=$2) as audits,
    (select site_title from platform_private.tenants where id=$3) as separate_title,
    has_function_privilege('authenticated','public.platform_root_merchant_settings_title(text,text,timestamptz,integer,uuid,text,text,jsonb)','EXECUTE') as direct_access`,[h.root,first.id,second.id])).rows[0];
  expect(contract).toEqual({audits:1,separate_title:null,direct_access:false});
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await h.call(req)).status).toBe(403);
 }finally{await h.db.close();}
});

// These root-only fixtures omit operator RPCs. PG17 also checks the complete installation.
async function installRootRosterAppend(db,read,through='END $draft_append$;'){
 const sql=read('20270101160002_technician_display_order.sql'),end=sql.indexOf(through);
 expect(end).toBeGreaterThan(0);
 await db.exec(sql.slice(0,end+through.length));
}

test('root catalog, snapshot policy and technician scheduling remain merchant scoped',async({page})=>{
 test.setTimeout(45000);
 const h=await businessFixture(),requests=[];
 try{
  await installRootSettingsFixture(h.db);
  for(const f of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261205164280_root_native_booking_settings.sql',
    '20261205164505_root_preconfigure_booking_basics.sql','20261205164506_root_preconfigure_booking_messages.sql','20261205164507_root_preconfigure_booking_risk.sql',
    '20261223063100_booking_no_show_policy_public.sql','20261223063200_root_booking_no_show_optional_contact.sql'])
    await h.db.exec(fs.readFileSync(path.resolve(root,'supabase/migrations',f),'utf8'));

  const other='U'+'2'.repeat(32);
  const first=await h.approve(other,'root-settings-catalog');
  const second=await h.approve(other,'root-settings-catalog-other');
  const schema=tenant=>'business_'+tenant.id.replaceAll('-','');
  const migration=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
  // This fixture installs the catalog editor only. The complete PG17 suite
  // exercises the same SQL together with provisioning, transfers and drafts.
  await h.db.exec(migration('20261229150500_friend_ticket_transfer_policy.sql')
    .match(/DO \$ticket_editor\$[\s\S]+?END \$ticket_editor\$;/)[0]);
  await installRootRosterAppend(h.db,migration,'END $catalog_append$;');
  const technicianPortal=migration('20261204161000_technician_line_portal.sql');
  const eventGuard=migration('20261205162100_event_ticket_type_issuance.sql')
    .match(/CREATE FUNCTION platform_private\.activity_ticket_type_enabled\([\s\S]+?\$\$;/)[0];
  await h.db.exec(eventGuard);
  await h.db.exec(technicianPortal.slice(technicianPortal.indexOf('create table platform_private.technician_schedules'),
    technicianPortal.indexOf('alter table platform_private.technician_routes enable')));
  await h.db.exec("alter table platform_private.technician_vacations add column source text not null default 'legacy'");
  const originalAvailability=migration('20261205145000_technician_admin_leave_lock.sql');
  for(const [sql,name] of [[technicianPortal,'technician_shift_contains'],
     [originalAvailability,'technician_availability_state'],[originalAvailability,'technician_availability_write_by_authority'],
     [originalAvailability,'technician_availability_edit_dates']]){
   const at=sql.indexOf('function platform_private.'+name+'(');
   expect(at).toBeGreaterThan(-1);
   await h.db.exec('create '+sql.slice(at,sql.indexOf('$fn$;',at)+5));
  }
  const typeId=crypto.randomUUID();
  for(const t of [first,second]){
   expect(schema(t)).toMatch(/^business_[0-9a-f]{32}$/);
   // Provision this narrow fixture only with the catalog columns required by
   // the deployed catalog migrations, never a copy of customer records.
   await h.db.exec(`create table if not exists ${schema(t)}.booking_service_types
      (id uuid primary key default gen_random_uuid(),name text not null);
    alter table ${schema(t)}.booking_service_types
     add column if not exists sort_order integer not null default 0,
     add column if not exists created_at timestamptz not null default now(),
     add column if not exists updated_at timestamptz not null default now();
    create table if not exists ${schema(t)}.booking_service_type_rewards
     (service_type_id uuid primary key,point_card_id uuid not null,minutes_per_point integer not null,
      created_by text not null,updated_by text not null,created_at timestamptz not null,updated_at timestamptz not null);
    alter table ${schema(t)}.point_cards
      add column if not exists expiry_mode text not null default 'unlimited',
      add column if not exists expires_on date;
    alter table ${schema(t)}.ticket_templates
      add column if not exists requires_location boolean not null default false,
      add column if not exists redemption_locations jsonb not null default '[]'::jsonb;
    create table if not exists ${schema(t)}.grant_message_presets (
      id uuid primary key default gen_random_uuid(),preset_id text unique not null,title text not null,message text not null,
      status text not null,sort_order integer not null,created_by text not null,updated_by text not null,
      updated_at timestamptz not null default now());
    alter table ${schema(t)}.event_tickets
      add column if not exists allow_transfer boolean not null default true,
      add column if not exists activity_url text not null default '',
      add column if not exists activity_link_name text not null default '',
      add column if not exists requires_location boolean not null default false,
      add column if not exists redemption_locations jsonb not null default '[]'::jsonb,
      add column if not exists validity_mode text not null default 'fixed',
      add column if not exists validity_days integer,
      add column if not exists visibility_policy text not null default 'eligible_only',
      add column if not exists referral_source_event_ticket_id uuid,
      add column if not exists fixed_ticket_template_id uuid,
      add column if not exists deleted_at timestamptz,
      add column if not exists required_service_ids uuid[] not null default '{}',
      add column if not exists required_service_match_mode text not null default 'any',
      add column if not exists required_service_groups jsonb not null default '[]'::jsonb,
      add column if not exists min_booking_amount_mode text not null default 'none',
      add column if not exists min_booking_amount integer not null default 0,
      add column if not exists min_booking_service_ids uuid[] not null default '{}',
      add column if not exists min_booking_party_size integer not null default 0,
      add column if not exists max_booking_party_size integer not null default 0;
    alter table ${schema(t)}.fixed_ticket_templates
      add column if not exists notify_time time,
      add column if not exists calendar_enabled boolean not null default false,
      add column if not exists requires_location boolean not null default false,
      add column if not exists redemption_locations jsonb not null default '[]'::jsonb,
      add column if not exists deleted_at timestamptz;
    alter table ${schema(t)}.calendar_items
      add column if not exists source_event_ticket_id uuid,
      add column if not exists visibility_policy text not null default 'eligible_only',
      add column if not exists required_service_ids uuid[] not null default '{}',
      add column if not exists required_service_match_mode text not null default 'any',
      add column if not exists required_service_groups jsonb not null default '[]'::jsonb,
      add column if not exists min_booking_amount_mode text not null default 'none',
      add column if not exists min_booking_amount integer not null default 0,
      add column if not exists min_booking_service_ids uuid[] not null default '{}',
      add column if not exists min_booking_party_size smallint not null default 0,
      add column if not exists max_booking_party_size smallint not null default 0;
    alter table ${schema(t)}.point_card_rewards
      add column if not exists required_service_match_mode text not null default 'any',
      add column if not exists required_service_groups jsonb not null default '[]'::jsonb;
    alter table ${schema(t)}.booking_items add column if not exists service_type text;
    alter table ${schema(t)}.booking_participant_items add column if not exists service_type text;
    alter table ${schema(t)}.bookings
      add column if not exists party_size integer not null default 1;
    alter table ${schema(t)}.booking_technicians
      add column if not exists gender text not null default 'unspecified',
      add column if not exists allowed_service_ids uuid[],
      add column if not exists removed_at timestamptz;
    create table if not exists ${schema(t)}.booking_participant_reservations
      (booking_id uuid,technician_id uuid,is_active boolean,start_at timestamp,end_at timestamp);
    alter table ${schema(t)}.booking_settings
    add column if not exists snapshot_location_required boolean not null default false,
    add column if not exists snapshot_locations jsonb not null default '[]'::jsonb;
    alter table ${schema(t)}.booking_services
    add column if not exists service_type text,
    add column if not exists deleted_at timestamptz,
    add column if not exists requires_companion_service boolean not null default false,
    add column if not exists female_requires_female_technician boolean not null default false;
    insert into ${schema(t)}.booking_services(id,title,duration_minutes,price_amount,counts_toward_membership,is_active,created_by)
      values('00000000-0000-4000-8000-000000000010','測試店內服務',30,0,false,true,'fixture') on conflict (id) do nothing;`);
   const native=fs.readFileSync(path.resolve(root,'supabase/migrations/20260919084927_booking_service_type_completion_rewards.sql'),'utf8')
     .match(/create or replace function public\.save_booking_service_type\([\s\S]+?\$function\$;/)[0]
     .replaceAll('public.',schema(t)+'.');
   await h.db.exec(native);
   const groupSql=migration('20261109175000_restore_tenant_ticket_service_groups.sql')
     .match(/create or replace function %1\$I\.ticket_service_groups_valid\([\s\S]+?\$body\$;/)[0]
     .replaceAll('%1$I',schema(t));
   await h.db.exec(groupSql);
   const risk=migration('20261021045611_booking_no_show_policy.sql');
   await h.db.exec(risk.slice(risk.indexOf('create table if not exists S.booking_no_show_policy'),
     risk.indexOf('create table if not exists S.booking_no_show_events')).replaceAll('S.',schema(t)+'.')
     .replace('appeal_enabled boolean not null default true','appeal_enabled boolean not null default false'));
   const pointWriter=migration('20261003211500_accessible_free_time_and_reward_service_guard.sql')
     .match(/create or replace function public\.save_point_card_service_items\([\s\S]+?\$\$;/)[0]
     .replaceAll('public.',schema(t)+'.')
     .replace("v_reward_id uuid;","v_reward_id uuid; v_groups jsonb;")
     .replace("v_required_service_ids := '{}'::uuid[];","v_required_service_ids := '{}'::uuid[]; v_groups := coalesce(v_reward->'requiredServiceGroups','[]'::jsonb);")
     .replace("required_service_match_mode = v_required_service_match_mode,","required_service_match_mode = v_required_service_match_mode, required_service_groups=v_groups,");
   await h.db.exec(pointWriter);
   const calendarWriter=migration('20261127180000_event_and_activity_booking_usage_rules.sql')
     .match(/CREATE OR REPLACE FUNCTION public\.apply_calendar_batch\([\s\S]+?\$function\$\s*;/)[0]
     .replaceAll('public.',schema(t)+'.');
   await h.db.exec(calendarWriter);
   const priceInstaller=migration('20261105044538_booking_item_price_publishing.sql');
   await h.db.exec(priceInstaller.slice(priceInstaller.indexOf('  alter table %1$I.booking_services add column'),
     priceInstaller.indexOf('  create or replace function %1$I.booking_price_require_admin')).replaceAll('%1$I',schema(t)));
   await h.db.query(`insert into ${schema(t)}.booking_service_types (id,name) values ($1,$2)`,[typeId,'測試服務類型']);
  }
  await h.call({action:'platform.bootstrap'},'manager');
  await h.db.query('update platform_private.super_admins set enabled=true where line_user_id=$1',[other]);
  h.allowedOrigins.add(base);
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2,pricePublishing:true
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
   body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"root"};'}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON();requests.push(body);
   const headers=new Headers(route.request().headers());headers.set('Origin',base);
   const res=await h.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(body)}));
   await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
  });
  await page.setViewportSize({width:320,height:780});
  await page.goto(base+'/admin/?platformView=1&business='+first.slug);
  await page.getByRole('button',{name:'載入預約項目'}).click();
  const form=page.locator('#rootMerchantCatalogForm'),status=page.locator('#rootMerchantSettingsStatus');
  await expect(status).toHaveText('已載入預約項目。');
  const typeForm=page.locator('#rootMerchantBookingTypeForm');
  await typeForm.getByLabel('類型名稱',{exact:true}).fill('根端新增類型');
  await typeForm.getByRole('button',{name:'儲存項目類型'}).click();
  await expect(status).toHaveText('已儲存項目類型。');
  const createdType=await typeForm.getByLabel('選擇要編輯的類型').inputValue();
  const typeCreate=requests.find(r=>r.action.endsWith('booking-type.save'));
  expect((await h.call(typeCreate)).body.data.id).toBe(createdType);
  expect((await h.call({...typeCreate,business:second.slug})).status).toBe(409);
  await typeForm.getByLabel('類型名稱',{exact:true}).fill('根端修改類型');
  await typeForm.getByRole('button',{name:'儲存項目類型'}).click();
  await expect(typeForm.locator('[name="typeId"] option:checked')).toHaveText('根端修改類型');
  const typeEdit=requests.filter(r=>r.action.endsWith('booking-type.save'))[1];
  expect((await h.call({...typeEdit,requestId:crypto.randomUUID()})).status).toBe(409);
  await form.getByLabel('項目名稱').fill('根端項目');
  await form.getByLabel('項目類型').selectOption(createdType);
  await form.getByLabel('服務分鐘').fill('60');
  await form.getByLabel('初始價格').fill('500');
  await form.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(status).toHaveText('已儲存預約項目。');
  const id=await form.locator('[name="serviceId"]').inputValue();
  const create=requests.find(r=>r.action.endsWith('booking-catalog.save'));
  expect(id).toMatch(/^[\w-]{36}$/);
  expect((await h.call(create)).body.data.id).toBe(id);
  expect((await h.call({...create,business:second.slug})).status).toBe(409);
  expect((await h.call({...create,requestId:crypto.randomUUID()},'manager')).status).toBe(403);
  await expect(form.getByLabel('初始價格')).toBeHidden();
  await form.getByLabel('項目名稱').fill('根端項目（修改）');
  await form.getByLabel('服務分鐘').fill('75');
  await form.getByLabel('女性顧客限定女性技師').check();
  await form.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(form.locator('[name="serviceId"] option:checked')).toHaveText('根端項目（修改）');
  const edits=requests.filter(r=>r.action.endsWith('booking-catalog.save'));
  expect(edits).toHaveLength(2);
  const stale={...edits[1],requestId:crypto.randomUUID()};
  expect((await h.call(stale)).status).toBe(409);
  expect((await h.call({...stale,business:second.slug})).status).toBe(409);
  expect((await h.call({...stale,item:{...stale.item,initialPrice:999}})).status).toBe(400);
  const row=(await h.db.query(`select title,price_amount,duration_minutes,female_requires_female_technician,created_by
    from ${schema(first)}.booking_services where id=$1`,[id])).rows[0];
  expect(row).toEqual({title:'根端項目（修改）',price_amount:500,duration_minutes:75,female_requires_female_technician:true,created_by:h.root});
  expect((await h.db.query(`select id from ${schema(second)}.booking_services where id=$1`,[id])).rows).toEqual([]);
  expect((await h.db.query("select count(*)::int n from platform_private.audit_events where action='ROOT_MERCHANT_BOOKING_SERVICE_SAVED' and actor=$1 and tenant_id=$2",[h.root,first.id])).rows[0].n).toBe(2);
  expect((await h.db.query("select has_function_privilege('authenticated','public.platform_root_merchant_booking_catalog(text,text,timestamptz,text,uuid,timestamptz,uuid,text,jsonb)','EXECUTE') allowed")).rows[0].allowed).toBe(false);
  // Real rate limits still apply; begin the next independent isolated
  // scenario with a new local time bucket, without modifying product limits.
  await h.db.exec('truncate public.api_rate_limits');
  await h.db.query("update platform_private.tenants set features=features||'{\"events\":true}'::jsonb where id=$1",[first.id]);
  await h.db.query("update platform_private.tenants set features=features||'{\"events\":false,\"points\":false,\"calendar\":false}'::jsonb where id=$1",[second.id]);
  await page.getByRole('button',{name:'載入店內服務與快照設定'}).click();
  await expect(status).toHaveText('已載入店內服務與快照設定。');
  await page.getByLabel('店內服務分鐘').fill('42');
  await page.getByLabel('快照須符合定位').check();
  await page.getByRole('button',{name:'儲存店內服務與快照設定'}).click();
  await expect(status).toHaveText('請先新增至少一個允許的快照地點。');
  await page.getByRole('button',{name:'新增允許地點'}).click();
  await page.getByLabel('地點名稱').fill('測試允許地點');
  await page.getByLabel('緯度').fill('25.02');
  await page.getByLabel('經度').fill('121.50');
  await page.getByLabel('允許半徑（公尺）').fill('200');
  await page.getByRole('button',{name:'儲存店內服務與快照設定'}).click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  const receipt=requests.find(r=>r.action.endsWith('booking-receipt-policy.save'));
  expect((await h.call({...receipt,settings:{...receipt.settings,locations:[{...receipt.settings.locations[0],longitude:181}]},requestId:crypto.randomUUID()})).status).toBe(400);
  expect((await h.call({...receipt,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.call({...receipt,business:second.slug})).status).toBe(403);
  expect((await h.call({action:'platform.root.merchant-entry.booking-receipt-policy.get',business:first.slug})).body.data)
    .toMatchObject({storeMinutes:42,snapshotRequired:true,locations:[{name:'測試允許地點',latitude:25.02,longitude:121.50,radiusMeters:200}]});
  expect((await h.call({action:'platform.root.merchant-entry.booking-receipt-policy.get',business:second.slug})).body.data)
    .toMatchObject({canConfigureSnapshot:false,locations:null});
  await h.db.exec('truncate public.api_rate_limits');
  await h.db.query("update platform_private.tenants set entitlements=jsonb_set(entitlements,'{pointLotteryEnabled}','false') where id=$1",[first.id]);
  await page.getByRole('button',{name:'載入兌換票券範本'}).click();
  await expect(status).toHaveText('已載入票券範本。');
  const ticketForm=page.locator('#rootMerchantPointTicketTemplatesForm');
  await expect(ticketForm.locator('[name=ticketType] option')).toHaveCount(1);
  await ticketForm.getByLabel('票券名稱').fill('測試集點券');
  await ticketForm.getByLabel('票券說明',{exact:true}).fill('合成範本');
  await ticketForm.getByLabel('票券使用方式').fill('在店內出示');
  await ticketForm.getByLabel('票券使用說明').fill('由櫃檯驗證');
  await ticketForm.getByLabel('公開狀態').selectOption('active');
  await ticketForm.getByLabel('核銷需符合定位').check();
  await ticketForm.getByRole('button',{name:'新增核銷地點'}).click();
  await ticketForm.getByLabel('地點名稱').fill('測試核銷地點');
  await ticketForm.getByLabel('緯度').fill('25.02');
  await ticketForm.getByLabel('經度').fill('121.50');
  await ticketForm.getByLabel('允許半徑（公尺）').fill('200');
  await ticketForm.getByRole('button',{name:'儲存兌換票券範本'}).click();
  await expect(status).toHaveText('已儲存票券範本。');
  const templateId=await ticketForm.locator('[name=ticketId]').inputValue();
  const templateCreate=requests.find(r=>r.action.endsWith('point-ticket-templates.save'));
  expect((await h.call(templateCreate)).body.data.id).toBe(templateId);
  expect((await h.call({...templateCreate,ticket:{...templateCreate.ticket,redemptionLocations:[{name:'錯誤',latitude:91,longitude:0,radiusMeters:200}]},requestId:crypto.randomUUID()})).status).toBe(400);
  const draw={...templateCreate.ticket,ticketType:'lottery',prizes:[{prizeTitle:'測試獎項',prizeDescription:'',winRate:100}]};
  expect((await h.call({...templateCreate,ticket:draw,requestId:crypto.randomUUID()})).status).toBe(403);
  expect((await h.call({...templateCreate,business:second.slug})).status).toBe(403);
  const own=(await h.call({action:'platform.root.merchant-entry.point-ticket-templates.get',business:first.slug})).body.data;
  expect(own.templates[0]).toMatchObject({id:templateId,ticketType:'coupon',requiresLocation:true});
  expect(own.templates[0]).not.toHaveProperty('pointTickets');
  await ticketForm.getByLabel('票券名稱').fill('測試集點券（修改）');
  await ticketForm.getByRole('button',{name:'儲存兌換票券範本'}).click();
  await expect(ticketForm.locator('[name=ticketId] option:checked')).toHaveText('測試集點券（修改）');
  const updateTemplate=requests.filter(r=>r.action.endsWith('point-ticket-templates.save'))[1];
  expect((await h.call({...updateTemplate,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.call(updateTemplate,'manager')).status).toBe(403);
  expect((await h.db.query(`select scope from ${schema(first)}.realtime_events where event_type='admin.tickets.save'
    group by scope order by scope`)).rows.map(r=>r.scope)).toEqual(['admin','points']);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入集點卡設定',exact:true}).click();
  await expect(status).toHaveText('已載入集點卡設定。');
  const cardForm=page.locator('#rootMerchantPointCardsForm');
  await cardForm.getByLabel('集點卡名稱').fill('測試集點卡');
  await cardForm.getByRole('button',{name:'新增兌換節點'}).click();
  await cardForm.getByLabel('集滿點數').fill('5');
  await cardForm.getByLabel('兌換票券').selectOption(templateId);
  await cardForm.getByLabel('預約條件方式').selectOption('groups');
  await cardForm.getByRole('button',{name:'新增一組服務項目'}).click();
  await cardForm.getByText('選擇此組必備項目').click();
  await cardForm.getByRole('checkbox',{name:'根端項目（修改）'}).check();
  await cardForm.getByRole('button',{name:'儲存集點卡設定'}).click();
  await expect(status,JSON.stringify(h.rpc.lastError?.message)).toHaveText('已儲存集點卡設定。');
  const cardId=await cardForm.locator('[name=cardId]').inputValue();
  const cardCreate=requests.find(r=>r.action.endsWith('point-cards.save'));
  expect((await h.call(cardCreate)).body.data.id).toBe(cardId);
  const cardRead=(await h.call({action:'platform.root.merchant-entry.point-cards.get',business:first.slug})).body.data;
  expect(cardRead.cards[0]).toMatchObject({id:cardId,title:'測試集點卡',
    rewards:[{thresholdStamps:5,ticketTemplateId:templateId,requiredServiceGroups:[[id]]}]});
  expect(cardRead).not.toHaveProperty('pointBalances');
  expect((await h.call({...cardCreate,business:second.slug})).status).toBe(403);
  expect((await h.call({...cardCreate,cardId,expectedUpdatedAt:cardRead.cards[0].updatedAt},'manager')).status).toBe(403);
  await cardForm.getByLabel('集點卡名稱').fill('修改集點卡');
  await cardForm.getByRole('button',{name:'儲存集點卡設定'}).click();
  await expect(cardForm.locator('[name=cardId] option:checked')).toHaveText('修改集點卡');
  const editCard=requests.filter(r=>r.action.endsWith('point-cards.save'))[1];
  expect((await h.call({...editCard,requestId:crypto.randomUUID()})).status).toBe(409);
  const savedCard=(await h.call({action:'platform.root.merchant-entry.point-cards.get',business:first.slug})).body.data.cards[0];
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1",[first.id]);
  const unbookable=(await h.call({action:'platform.root.merchant-entry.point-cards.get',business:first.slug})).body.data;
  expect(unbookable).toMatchObject({canConfigureBooking:false,services:[]});
  const editWithoutBooking={...editCard,expectedUpdatedAt:savedCard.updatedAt,requestId:crypto.randomUUID()};
  const invalidReward={...editWithoutBooking.card.rewards[0],requiredServiceGroups:[]};
  expect((await h.call({...editWithoutBooking,card:{...editWithoutBooking.card,rewards:[invalidReward]}})).status).toBe(403);
  expect((await h.call(editWithoutBooking)).status).toBe(200);
  expect((await h.db.query(`select scope from ${schema(first)}.realtime_events where event_type='admin.pointcards.save'
    group by scope order by scope`)).rows.map(r=>r.scope)).toEqual(['admin','points']);
  expect((await h.db.query(`select card_id from ${schema(second)}.point_cards`)).rows).toEqual([]);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','true'), entitlements=jsonb_set(entitlements,'{disabledEventTicketTypes}',to_jsonb(array['referral'])) where id=$1",[first.id]);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入活動票券',exact:true}).click();
  await expect(status).toHaveText('已載入活動票券。');
  const eventForm=page.locator('#rootMerchantEventTicketsForm');
  await expect(eventForm.locator('[name=ticketType] option[value=referral]')).toHaveCount(0);
  const transferToggle=eventForm.getByRole('checkbox',{name:/允許轉贈給好友/});
  await expect(transferToggle).toBeChecked();
  await expect(eventForm.locator('#rootMerchantEventTransferToggle')).toContainText('已發放的票券也無法轉贈');
  for(const name of ['allowTransfer','requiresLocation']){
    const box=await eventForm.locator('input[name='+name+']').boundingBox();
    expect(box.width).toBeLessThanOrEqual(44);
    expect(box.x+box.width).toBeLessThanOrEqual(page.viewportSize().width);
  }
  await transferToggle.uncheck();
  await expect(eventForm.locator('input[name=requiresLocation]')).not.toBeChecked();
  await eventForm.getByLabel('活動票券名稱').fill('總管理活動票券');
  await eventForm.getByLabel('票券說明').fill('活動說明');
  await eventForm.getByLabel('使用方式',{exact:true}).fill('出示使用');
  await eventForm.getByLabel('使用說明',{exact:true}).fill('限有效期限內');
  await eventForm.getByLabel('期限方式').selectOption('relative');
  await eventForm.getByLabel('獲得後有效天數').fill('14');
  await eventForm.getByLabel('活動票券連結名稱').fill('活動詳情');
  await eventForm.getByLabel('活動票券連結',{exact:true}).fill('https://example.test/event');
  await eventForm.getByLabel('最低預約金額計算').selectOption('total');
  await eventForm.getByLabel('最低預約金額',{exact:true}).fill('600');
  await eventForm.getByLabel('人數限制').selectOption('exact');
  await eventForm.getByLabel('預約人數',{exact:true}).fill('2');
  await eventForm.getByRole('button',{name:'儲存活動票券'}).click();
  await expect(status).toHaveText('已儲存活動票券。');
  const eventId=await eventForm.locator('[name=ticketId]').inputValue();
  const createEvent=requests.find(r=>r.action.endsWith('event-tickets.save'));
  expect(createEvent.event.definition.allowTransfer).toBe(false);
  expect((await h.call(createEvent)).body.data.id).toBe(eventId);
  expect((await h.call({...createEvent,business:second.slug})).status).toBe(403);
  const blocked=await h.call({...createEvent,requestId:crypto.randomUUID(),event:{...createEvent.event,
    definition:{...createEvent.event.definition,ticketType:'referral'}}});
  expect(blocked.body.error.code).toBe('EVENT_TICKET_TYPE_DISABLED');
  const eventCatalog=(await h.call({action:'platform.root.merchant-entry.event-tickets.get',business:first.slug})).body.data;
  expect(eventCatalog.tickets[0].definition.allowTransfer).toBe(false);
  await expect(transferToggle).not.toBeChecked();
  expect(eventCatalog.tickets[0]).toMatchObject({id:eventId,validityMode:'relative',validityDays:14,
    linkUrl:'https://example.test/event',linkLabel:'活動詳情',rules:{
    minBookingAmount:600,minBookingPartySize:2,maxBookingPartySize:2}});
  expect(eventCatalog.tickets[0]).not.toHaveProperty('claims');
  await eventForm.getByLabel('活動票券名稱').fill('總管理活動票券（修改）');
  await transferToggle.check();
  await eventForm.getByRole('button',{name:'儲存活動票券'}).click();
  await expect(eventForm.locator('[name=ticketId] option:checked')).toHaveText('總管理活動票券（修改）');
  const editEvent=requests.filter(r=>r.action.endsWith('event-tickets.save'))[1];
  expect((await h.call({...editEvent,requestId:crypto.randomUUID()})).status).toBe(409);
  const origEvent=(await h.call({action:'platform.root.merchant-entry.event-tickets.get',business:first.slug})).body.data.tickets[0];
  expect(origEvent.definition.allowTransfer).toBe(true);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1",[first.id]);
  const retainEvent={...editEvent,expectedUpdatedAt:origEvent.updatedAt,requestId:crypto.randomUUID()};
  const deniedRewrite={...retainEvent.event,rules:{...retainEvent.event.rules,minBookingPartySize:0,maxBookingPartySize:0}};
  expect((await h.call({...retainEvent,event:deniedRewrite})).status).toBe(403);
  expect((await h.call(retainEvent)).status).toBe(200);
  const linked=(await h.call({action:'platform.root.merchant-entry.event-tickets.get',business:first.slug})).body.data.tickets[0];
  await h.db.query(`update ${schema(first)}.event_tickets set activity_url='https://example.test/latest' where event_ticket_id=$1`,[eventId]);
  const linkRace={...retainEvent,expectedUpdatedAt:linked.updatedAt,requestId:crypto.randomUUID()};
  expect((await h.call(linkRace)).status).toBe(409);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','true') where id=$1",[first.id]);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入會員活動',exact:true}).click();
  await expect(status).toHaveText('已載入會員活動。');
  const activityForm=page.locator('#rootMerchantMemberActivitiesForm');
  await activityForm.getByLabel('會員活動名稱').fill('總管理會員活動');
  await activityForm.getByLabel('會員活動說明').fill('測試會員活動說明');
  await activityForm.getByLabel('活動開始日期').fill('2030-04-01');
  await activityForm.getByLabel('活動結束日期').fill('2030-04-07');
  await activityForm.getByLabel('活動連結名稱').fill('活動詳情');
  await activityForm.getByLabel('活動網址').fill('https://example.test/activity');
  await activityForm.getByLabel('最低預約金額計算').selectOption('selected_services');
  await activityForm.getByLabel('最低預約金額',{exact:true}).fill('500');
  await activityForm.getByText('選擇金額計算項目',{exact:true}).click();
  await activityForm.getByRole('checkbox',{name:'根端項目（修改）'}).check();
  await activityForm.getByRole('button',{name:'儲存會員活動'}).click();
  await expect(status).toHaveText('已儲存會員活動。');
  const activityId=await activityForm.locator('[name=activityId]').inputValue();
  const createActivity=requests.find(r=>r.action.endsWith('member-activities.save'));
  expect((await h.call(createActivity)).body.data.id).toBe(activityId);
  expect((await h.call({...createActivity,business:second.slug})).status).toBe(403);
  const unsafeUrl={...createActivity.activity,linkUrl:'javascript:alert(1)'};
  expect((await h.call({...createActivity,activity:unsafeUrl,requestId:crypto.randomUUID()})).status).toBe(400);
  const activityCatalog=(await h.call({action:'platform.root.merchant-entry.member-activities.get',business:first.slug})).body.data;
  expect(activityCatalog.activities[0]).toMatchObject({id:activityId,rules:{
    minBookingAmountMode:'selected_services',minBookingAmount:500,minBookingServiceIds:[id]}});
  expect(activityCatalog).not.toHaveProperty('members');
  await activityForm.getByLabel('會員活動名稱').fill('總管理會員活動（修改）');
  await activityForm.getByRole('button',{name:'儲存會員活動'}).click();
  await expect(activityForm.locator('[name=activityId] option:checked')).toHaveText('總管理會員活動（修改）');
  const editActivity=requests.filter(r=>r.action.endsWith('member-activities.save'))[1];
  expect((await h.call({...editActivity,requestId:crypto.randomUUID()})).status).toBe(409);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入固定票券',exact:true}).click();
  await expect(status).toHaveText('已載入固定票券。');
  const fixedForm=page.locator('#rootMerchantFixedTicketsForm');
  await fixedForm.getByLabel('固定票券名稱').fill('總管理固定券');
  await fixedForm.getByLabel('票券說明').fill('測試週期票券');
  await fixedForm.getByLabel('使用方式',{exact:true}).fill('出示使用');
  await fixedForm.getByLabel('使用說明',{exact:true}).fill('依定期發放設定');
  await fixedForm.getByLabel('公開狀態').selectOption('active');
  await fixedForm.getByLabel('發放週期').selectOption('monthly');
  await fixedForm.getByLabel('每月幾號').fill('7');
  await fixedForm.getByLabel('到期方式').selectOption('days_after_issue');
  await fixedForm.getByLabel('有效天數').fill('20');
  await fixedForm.getByLabel('發放時發送 LINE 通知').check();
  await fixedForm.getByLabel('通知時間（台灣時間；留空沿用預設）').fill('09:30');
  await fixedForm.getByRole('button',{name:'儲存固定票券設定'}).click();
  await expect(status).toHaveText('已儲存固定票券設定。');
  const fixedId=await fixedForm.locator('[name=templateId]').inputValue();
  const createFixed=requests.find(r=>r.action.endsWith('fixed-tickets.save'));
  expect((await h.call(createFixed)).body.data.id).toBe(fixedId);
  expect((await h.call({...createFixed,business:second.slug})).status).toBe(403);
  expect((await h.db.query(`select count(*)::int as n from ${schema(first)}.fixed_ticket_grants`)).rows[0].n).toBe(0);
  const fixedCatalog=(await h.call({action:'platform.root.merchant-entry.fixed-tickets.get',business:first.slug})).body.data;
  expect(fixedCatalog.templates[0]).toMatchObject({id:fixedId,scheduleType:'monthly',scheduleDay:7,expiryDays:20,notifyTime:'09:30'});
  expect(fixedCatalog).not.toHaveProperty('grants');
  await h.db.query("update platform_private.tenants set entitlements=jsonb_set(entitlements,'{disabledEventTicketTypes}',to_jsonb(array['birthday'])) where id=$1",[first.id]);
  const blockedBirthday={...createFixed.settings,scheduleType:'birthday_month',scheduleDay:null};
  const disabledFixed=await h.call({...createFixed,requestId:crypto.randomUUID(),settings:blockedBirthday});
  expect(disabledFixed.body.error.code).toBe('EVENT_TICKET_TYPE_DISABLED');
  const invalidFixed={...createFixed.settings,expiryDays:0};
  expect((await h.call({...createFixed,requestId:crypto.randomUUID(),settings:invalidFixed})).status).toBe(400);
  await fixedForm.getByLabel('固定票券名稱').fill('總管理固定券（修改）');
  await fixedForm.getByRole('button',{name:'儲存固定票券設定'}).click();
  await expect(fixedForm.locator('[name=templateId] option:checked')).toHaveText('總管理固定券（修改）');
  const editFixed=requests.filter(r=>r.action.endsWith('fixed-tickets.save'))[1];
  expect((await h.call({...editFixed,requestId:crypto.randomUUID()})).status).toBe(409);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入技師資料',exact:true}).click();
  await expect(status).toHaveText('已載入技師資料。');
  const rosterForm=page.locator('#rootMerchantTechnicianRosterForm');
  await rosterForm.getByLabel('技師名稱').fill('總管理測試技師');
  await rosterForm.getByLabel('技師性別').selectOption('female');
  await expect(rosterForm.getByLabel('技師排序')).toHaveCount(0);
  await rosterForm.getByLabel('啟用技師').check();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('啟用技師前請選擇至少一個可服務項目。');
  await rosterForm.getByRole('checkbox',{name:'根端項目（修改）'}).check();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('已儲存技師資料。');
  const tech=await rosterForm.locator('[name=technicianId]').inputValue();
  const rosterCreate=requests.find(r=>r.action.endsWith('technician-roster.save'));
  expect(rosterCreate.profile).not.toHaveProperty('sortOrder');
  expect((await h.call(rosterCreate)).body.data.id).toBe(tech);
  expect((await h.call({...rosterCreate,business:second.slug})).status).toBe(409);
  expect((await h.call({...rosterCreate,business:second.slug,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.call({...rosterCreate,profile:{...rosterCreate.profile,applicantId:'fake'}})).status).toBe(400);
  await page.getByRole('button',{name:'載入預約人數與活動專屬技師'}).click();
  await expect(status).toHaveText('已載入預約人數與活動專屬技師。');
  const resourceForm=page.locator('#rootMerchantBookingResourcesForm');
  await resourceForm.getByLabel('每筆預約最多人數').fill('3');
  await expect(resourceForm.getByRole('checkbox',{name:'必須預約活動專屬技師才能成立預約'})).toHaveCount(0);
  await resourceForm.getByRole('combobox',{name:'活動專屬技師',exact:true}).selectOption('');
  await resourceForm.getByRole('button',{name:'儲存預約人數與活動專屬技師'}).click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  const resourceRead=()=>h.call({action:'platform.root.merchant-entry.booking-resources.get',business:first.slug});
  expect((await resourceRead()).body.data).toMatchObject({maxPartySize:3,primaryTechnicianId:null,requirePrimaryTechnician:false});
  await resourceForm.getByRole('combobox',{name:'活動專屬技師',exact:true}).selectOption(tech);
  await resourceForm.getByRole('button',{name:'儲存預約人數與活動專屬技師'}).click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  const resources=(await resourceRead()).body.data;
  expect(resources).toMatchObject({maxPartySize:3,primaryTechnicianId:tech,requirePrimaryTechnician:true});
  const resourceSave=requests.find(r=>r.action.endsWith('booking-resources.save')&&r.primaryTechnicianId===tech);
  const missingSelection={...resourceSave};delete missingSelection.primaryTechnicianId;
  expect((await h.call(missingSelection)).status).toBe(400);
  expect((await h.call(resourceSave)).status).toBe(409);
  expect((await h.call({...resourceSave,business:second.slug})).status).toBe(409);
  await rosterForm.getByLabel('啟用技師').uncheck();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('請先將這位技師解除活動專屬技師，再停用。');
  await rosterForm.getByLabel('啟用技師').check();
  await expect(rosterForm.getByLabel('技師排序')).toHaveCount(0);
  await rosterForm.getByLabel('技師名稱').fill('總管理改名技師');
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('已儲存技師資料。');
  const roster=(await h.call({action:'platform.root.merchant-entry.technician-roster.get',business:first.slug})).body.data;
  expect(roster.technicians[0]).toMatchObject({id:tech,name:'總管理改名技師',gender:'female',sortOrder:0,active:true,allowedServiceIds:[id]});
  expect(roster.technicians[0]).not.toHaveProperty('applicantId');
  expect(roster.technicians[0]).not.toHaveProperty('lineUserId');
  expect((await h.call({action:'platform.root.merchant-entry.technician-roster.get',business:second.slug})).body.data.technicians).toEqual([]);
  await h.db.exec('truncate public.api_rate_limits');
  const day=(await h.db.query("select (timezone('Asia/Taipei',now())::date+3)::text AS iso_day")).rows[0].iso_day;
  const bookingDate=(await h.db.query("select (timezone('Asia/Taipei',now())::date+4)::text AS iso_day")).rows[0].iso_day;
  await page.getByRole('button',{name:'載入技師班表'}).click();
  await expect(status).toHaveText('請選擇要設定的技師。');
  await page.getByRole('combobox',{name:'選擇技師',exact:true}).selectOption(tech);
  await expect(status).toHaveText('已載入技師班表與休假。');
  await page.getByLabel('技師上班時間').fill('09:07');
  await page.getByLabel('技師下班時間').fill('18:00');
  await page.getByRole('button',{name:'儲存技師班表'}).click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  const schedule=requests.find(r=>r.action.endsWith('technician-schedule.schedule.save'));
  expect((await h.call(schedule)).status).toBe(409);
  expect((await h.call({...schedule,business:second.slug})).status).toBe(404);
  expect((await h.call(schedule,'manager')).status).toBe(403);
  const month=page.getByLabel('排休月份');
  await month.fill(day.slice(0,7));
  await month.dispatchEvent('change');
  await page.getByRole('button',{name:day+' 休假'}).click();
  await expect(page.getByRole('button',{name:day+' 休假'})).toHaveAttribute('aria-pressed','true');
  expect((await h.db.query('select source from platform_private.technician_vacations where technician_id=$1',[tech])).rows).toEqual([]);
  await page.getByRole('button',{name:'儲存技師休假'}).click();
  await expect(page.locator('#rootMerchantTechnicianVacationDraft')).toHaveText('沒有未儲存的變更。');
  const vacationReq=requests.find(r=>r.action.endsWith('technician-schedule.vacation.save'));
  expect((await h.db.query('select source,reason from platform_private.technician_vacations where technician_id=$1',[tech])).rows).toEqual([{source:'admin',reason:''}]);
  expect((await h.call(vacationReq)).status).toBe(409);
  const state=(await h.call({action:'platform.root.merchant-entry.technician-schedule.get',business:first.slug,technicianId:tech})).body.data;
  expect(state.vacations[0]).not.toHaveProperty('reason');
  const member=(await h.db.query(`insert into ${schema(first)}.members(line_user_id,display_name,member_code)
    values($1,'測試預約會員','M99901') returning id`,['U'+'7'.repeat(32)])).rows[0].id;
  await h.db.transaction(async tx=>{
   await tx.exec('set constraints all deferred');
   const booked=(await tx.query(`insert into ${schema(first)}.bookings
     (request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
     values($1,$2,$3,$4,time '10:00',time '11:57',117,'pending',$5) returning id`,
     [crypto.randomUUID(),id,member,bookingDate,tech])).rows[0].id;
   await tx.query(`insert into ${schema(first)}.booking_items
      (booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity,service_type)
      select $1,id,title,duration_minutes,price_amount,1,service_type from ${schema(first)}.booking_services
      where id=$2 or id='00000000-0000-4000-8000-000000000010'`,[booked,id]);
  });
  const conflict=await h.call({...vacationReq,expectedVersion:state.version,addDates:[bookingDate]});
  expect(conflict.status).toBe(409);
  expect(conflict.body.error.code).toBe('TECHNICIAN_BOOKING_CONFLICT');
  await h.db.exec('truncate public.api_rate_limits');
  await h.db.query(`update ${schema(first)}.booking_no_show_policy set recording_since='2020-01-01' where id`);
  await page.getByRole('button',{name:'載入爽約限制'}).click();
  await expect(status).toHaveText('已載入爽約限制。');
  const riskForm=page.locator('#rootMerchantNoShowForm');
  await riskForm.getByRole('checkbox',{name:'啟用爽約限制'}).check();
  await riskForm.getByLabel('計算最近幾天').fill('60');
  await riskForm.getByLabel('累計幾次開始限制').fill('2');
  await riskForm.getByLabel('限制期限數量').fill('3');
  await riskForm.getByRole('combobox',{name:'限制期限單位'}).selectOption('weeks');
  await riskForm.getByLabel('超過預約時間多久（分鐘）').fill('15');
  await expect(riskForm.getByLabel('顯示給用戶的聯絡方式')).toHaveCount(0);
  await riskForm.getByRole('button',{name:'儲存爽約限制'}).click();
  await expect(status).toHaveText('已儲存爽約限制。');
  const riskGet=(await h.call({action:'platform.root.merchant-entry.booking-no-show.get',business:first.slug})).body.data;
  expect(riskGet).toMatchObject({version:2,policy:{enabled:true,lookbackDays:60,thresholdCount:2,durationUnit:'weeks',
    graceMinutes:15,contactText:''}});
  expect(riskGet).not.toHaveProperty('restrictions');
  expect(riskGet).not.toHaveProperty('events');
  const riskSave=requests.find(r=>r.action.endsWith('booking-no-show.save'));
  expect((await h.call(riskSave)).status).toBe(409);
  expect((await h.call({...riskSave,version:2,policy:{...riskSave.policy,graceMinutes:1441}})).status).toBe(400);
  expect((await h.call(riskSave,'manager')).status).toBe(403);
  expect((await h.db.query(`select recording_since>'2020-01-01'::timestamptz recent,appeal_enabled
    from ${schema(first)}.booking_no_show_policy where id`)).rows[0]).toEqual({recent:true,appeal_enabled:false});
  expect((await h.call({action:'platform.root.merchant-entry.booking-no-show.get',business:second.slug})).body.data.policy.enabled).toBe(false);
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByRole('button',{name:'載入發放預設訊息'}).click();
  await expect(status).toHaveText('已載入發放預設訊息。');
  const presetForm=page.locator('#rootMerchantGrantMessagesForm');
  await presetForm.getByLabel('預設訊息名稱').fill('測試發放範本');
  await presetForm.getByLabel('預設訊息內容').fill('謝謝您參加。\n這只是隔離測試範本。');
  await presetForm.getByRole('button',{name:'儲存發放預設訊息'}).click();
  await expect(status).toHaveText('已儲存發放預設訊息。');
  const presetId=await presetForm.locator('[name=presetId]').inputValue();
  const createPreset=requests.find(r=>r.action.endsWith('grant-message-presets.save'));
  expect((await h.call(createPreset)).body.data.id).toBe(presetId);
  expect((await h.call({...createPreset,business:second.slug})).status).toBe(409);
  expect((await h.call(createPreset,'manager')).status).toBe(403);
  await presetForm.getByLabel('範本狀態').selectOption('archived');
  await presetForm.getByRole('button',{name:'儲存發放預設訊息'}).click();
  await expect(presetForm.locator('fieldset')).toBeEnabled();
  const presetCatalog=(await h.call({action:'platform.root.merchant-entry.grant-message-presets.get',business:first.slug})).body.data;
  expect(presetCatalog.presets[0]).toMatchObject({id:presetId,status:'archived'});
  expect(presetCatalog).not.toHaveProperty('recipients');
  await h.db.exec('truncate public.api_rate_limits');
  await page.getByText('修訂預約項目類型排序',{exact:true}).click();
  await page.getByRole('button',{name:'根端修改類型：向上移'}).click();
  await page.getByRole('button',{name:'儲存項目類型排序'}).click();
  await expect(status).toHaveText('已儲存排序。');
  const typeOrder=requests.find(r=>r.action.endsWith('catalog-order.save'));
  expect((await h.call({...typeOrder,order:typeOrder.order.slice(0,1)})).status).toBe(409);
  expect((await h.call({...typeOrder,business:second.slug})).status).toBe(409);
  const sorted=(await h.call({action:'platform.root.merchant-entry.booking-catalog.get',business:first.slug})).body.data;
  expect(sorted.types.map(t=>t.id)).toEqual([createdType,typeId]);
  const secondCard=(await h.call({...cardCreate,requestId:crypto.randomUUID(),card:{...cardCreate.card,title:'第二張測試集點卡',rewards:[]}})).body.data.id;
  await page.getByRole('button',{name:'載入集點卡設定',exact:true}).click();
  await expect(status).toHaveText('已載入集點卡設定。');
  await page.getByText('修訂集點卡排序',{exact:true}).click();
  await page.getByRole('button',{name:'第二張測試集點卡：向上移'}).click();
  await page.getByRole('button',{name:'儲存集點卡排序'}).click();
  await expect(status).toHaveText('已儲存排序。');
  const cardsSorted=(await h.call({action:'platform.root.merchant-entry.point-cards.get',business:first.slug})).body.data;
  expect(cardsSorted.cards.map(c=>c.id)).toEqual([secondCard,cardId]);
  await h.db.exec('truncate public.api_rate_limits');
  page.on('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'載入預約價格'}).click();
  await expect(status).toHaveText('請選擇要檢視價格的項目。');
  await page.getByRole('combobox',{name:'選擇預約項目',exact:true}).selectOption(id);
  await expect(status).toHaveText('已載入預約價格。');
  const priceForm=page.locator('#rootMerchantPricesForm');
  await priceForm.getByLabel('新價格（元）').fill('600');
  await priceForm.getByRole('button',{name:'發布價格',exact:true}).click();
  await expect(page.locator('#rootMerchantPriceCurrent')).toHaveText('目前生效價格：600 元');
  const published=requests.find(r=>r.action.endsWith('booking-prices.publish'));
  expect((await h.call(published)).status).toBe(200);
  expect((await h.call({...published,business:second.slug})).status).toBe(409);
  expect((await h.call({...published,requestId:crypto.randomUUID()})).status).toBe(409);
  await priceForm.getByLabel('生效方式').selectOption('scheduled');
  await priceForm.getByLabel('生效時間（台灣時間）').fill('2030-12-04T12:00');
  await priceForm.getByLabel('新價格（元）').fill('720');
  await priceForm.getByRole('button',{name:'發布價格',exact:true}).click();
  await expect(page.getByRole('button',{name:'修改定時價格'})).toBeVisible();
  await page.getByRole('button',{name:'修改定時價格'}).click();
  await priceForm.getByLabel('生效時間（台灣時間）').fill('2030-12-04T13:00');
  await priceForm.getByLabel('新價格（元）').fill('750');
  await priceForm.getByRole('button',{name:'儲存定時價格'}).click();
  await expect(page.getByText(/750 元.*待生效/)).toBeVisible();
  await expect(page.getByText(/720 元.*已取消/)).toBeVisible();
  await page.getByRole('button',{name:'取消定時價格',exact:true}).click();
  await expect(page.getByText(/750 元.*已取消/)).toBeVisible();
  await priceForm.getByLabel('生效方式').selectOption('scheduled');
  await priceForm.getByLabel('生效時間（台灣時間）').fill('2030-12-05T13:00');
  await priceForm.getByLabel('新價格（元）').fill('800');
  await priceForm.getByRole('button',{name:'發布價格',exact:true}).click();
  await expect(page.getByText(/800 元.*待生效/)).toBeVisible();
  await h.db.query(`insert into ${schema(first)}.booking_service_price_publications(service_id,price_amount,publish_at,publish_mode,request_id,actor_line_user_id)
      values($1,810,'2030-12-06T05:00:00Z','scheduled','merchant-price',$2)`,[id,other]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);

  // AC505-095: only after all historical root catalog/roster/price journeys,
  // install the exact current ordered configuration contract in this
  // disposable fixture. Read/save via the real existing root UI and handler.
  await h.db.exec('truncate public.api_rate_limits');
  for(const target of ['public',schema(first),schema(second)])
    await h.db.exec(`alter table ${target}.booking_settings add column if not exists allow_member_onsite_female boolean not null default false,
       add column if not exists allow_member_onsite_general boolean not null default false;
      alter table ${target}.booking_technicians add column if not exists removed_at timestamptz,add column if not exists gender text,
       add column if not exists allowed_service_ids uuid[]`);
  for(const name of ['20261205164550_booking_primary_selection_policy.sql','20261226031000_booking_activity_exclusive_settings.sql'])
   await h.db.exec(migration(name));
  await h.db.exec(migration('20261204204600_booking_roster_internal_base_writers.sql').match(/create function platform_private\.booking_roster_replace_once\([\s\S]+?\$fn\$;/)[0]);
  for(const name of ['20261205164533_root_native_member_onsite_settings.sql','20261205164538_root_native_member_onsite_general_settings.sql','20261226040100_booking_activity_exclusive_root_resources.sql','20261226041400_booking_activity_exclusive_root_direct_resources.sql'])
   await h.db.exec(migration(name));
  const alternate=(await h.db.query(`insert into ${schema(first)}.booking_technicians(name,is_active,sort_order,gender,allowed_service_ids,created_by)
   values('總管專屬B',true,90000,'female',array[$1]::uuid[],$2) returning id`,[id,h.root])).rows[0].id;
  await h.db.query(`update ${schema(first)}.booking_settings set primary_technician_ids=array[$1,$2]::uuid[] where id=1`,[tech,alternate]);
  await page.locator('#rootMerchantLoadBookingResources').click();
  const modern=page.locator('#rootMerchantBookingResourcesForm');
  const aCheck=modern.locator('input[data-root-exclusive-technician][value="'+tech+'"]');
  const bCheck=modern.locator('input[data-root-exclusive-technician][value="'+alternate+'"]');
  await expect(aCheck).toBeChecked();
  await expect(bCheck).toBeChecked();
  await expect(modern.getByLabel('每筆預約最多人數')).toHaveValue('3');
  await expect(modern.locator('#rootMerchantActivityExclusiveSummary')).toContainText('已選 2 位');
  await expect(aCheck.locator('..').locator('[data-root-exclusive-order]')).toHaveText('排序 1');
  await expect(bCheck.locator('..').locator('[data-root-exclusive-order]')).toHaveText('排序 2');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await modern.getByLabel('每筆預約最多人數').fill('4');
  await aCheck.uncheck();await aCheck.check();
  await expect(bCheck.locator('..').locator('[data-root-exclusive-order]')).toHaveText('排序 1');
  await expect(aCheck.locator('..').locator('[data-root-exclusive-order]')).toHaveText('排序 2');
  await modern.locator('button[type="submit"]').click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  let multi=(await resourceRead()).body.data;
  expect(multi).toMatchObject({maxPartySize:4,primaryTechnicianId:alternate,primaryTechnicianIds:[alternate,tech],requirePrimaryTechnician:true});
  const multiSave=requests.filter(r=>r.action.endsWith('booking-resources.save')).at(-1);
  expect(multiSave.primaryTechnicianIds).toEqual([alternate,tech]);
  await page.locator('#rootMerchantLoadBookingResources').click();
  await expect(aCheck).toBeChecked();await expect(bCheck).toBeChecked();
  await aCheck.uncheck();await bCheck.uncheck();
  await modern.locator('button[type="submit"]').click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  multi=(await resourceRead()).body.data;
  expect(multi).toMatchObject({maxPartySize:4,primaryTechnicianId:null,primaryTechnicianIds:[],requirePrimaryTechnician:false});
  expect((await h.db.query(`select primary_technician_ids from ${schema(second)}.booking_settings`)).rows[0].primary_technician_ids).toEqual([]);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  const prices=(await h.db.query(`select price_amount,cancellation_reason from ${schema(first)}.booking_service_price_publications
    where price_amount in (600,800,810) order by price_amount`)).rows;
  expect(prices).toEqual([{price_amount:600,cancellation_reason:null},{price_amount:800,cancellation_reason:'authority_revoked'},
    {price_amount:810,cancellation_reason:null}]);
  expect((await h.call({action:'platform.root.merchant-entry.booking-catalog.get',business:first.slug})).status).toBe(403);
 }finally{await h.db.close();}
});

test('native workbench preflight verifies the actual platform root and the bound tenant profile',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations/20261205164210_root_native_workbench_authority.sql'),'utf8'));
  const merchant='U'+'2'.repeat(32);
  const first=await h.approve(merchant,'native-workbench-one');
  const second=await h.approve(merchant,'native-workbench-two');
  const preflight={action:'platform.root.merchant-workbench.access',business:first.slug,surface:'admin'};
  expect((await h.call({...preflight,actor:h.root},'manager')).status).toBe(403);
  expect((await h.call(preflight,'invalid')).status).toBe(401);
  const approved=await h.call(preflight);
  expect(approved.status).toBe(200);
  expect(approved.body.data).toMatchObject({business:first.slug,surface:'admin',tenantId:first.id});
  expect(Object.keys(approved.body.data).sort()).toEqual(
    ['business','expiresAt','features','frontdeskEnabled','name','surface','tenantId'].sort());
  const bound=[h.root,first.slug,new Date().toISOString(),first.id,'business_'+first.id.replaceAll('-','')];
  const lock="select (platform_private.lock_root_native_workbench_target($1,$2,$3,$4,$5)).id";
  const authorized=await h.db.query(lock,bound);
  expect(authorized.rows).toEqual([{id:first.id}]);
  await expect(h.db.query(lock,[...bound.slice(0,3),second.id,'business_'+second.id.replaceAll('-','')]))
    .rejects.toThrow(/BUSINESS_FORBIDDEN/);
  await expect(h.db.query(lock,[...bound.slice(0,2),'infinity',...bound.slice(3)]))
    .rejects.toThrow(/PLATFORM_INVALID_INPUT/);
  const grants=(await h.db.query(`select has_function_privilege('authenticated',
    'public.platform_root_merchant_workbench_access(text,text,timestamptz,text)','execute') as browser_rpc,
    has_function_privilege('service_role',
    'platform_private.lock_root_native_workbench_target(text,text,timestamptz,uuid,text)','execute') as private_lock`)).rows[0];
  expect(grants).toEqual({browser_rpc:false,private_lock:false});
  await h.db.query("update platform_private.tenants set features=features-'frontdesk' where id=$1",[first.id]);
  expect((await h.call({...preflight,surface:'frontdesk'})).status).toBe(403);
  expect((await h.call(preflight)).status).toBe(200);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await h.call(preflight)).status).toBe(403);
  await expect(h.db.query(lock,bound)).rejects.toThrow(/PLATFORM_ADMIN_REQUIRED/);
 }finally{await h.db.close();}
});

test('native workbench handoff is one-use, origin and tenant bound and expires with platform identity',async()=>{
 const h=await businessFixture(), token='root', allowed='https://allowed.test';
 const send=async(body,origin=allowed)=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:origin},body:JSON.stringify(body)}));
   return {status:response.status,body:await response.json(),cache:response.headers.get('cache-control')};
 };
 try{
  await installRootSettingsFixture(h.db);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const merchant='U'+'2'.repeat(32);
  const first=await h.approve(merchant,'native-handoff-one');
  const second=await h.approve(merchant,'native-handoff-two');
  const open={action:'platform.root.merchant-workbench.open',business:first.slug,surface:'admin',idToken:token};
  expect((await send({...open,idToken:'manager'})).status).toBe(403);
  const minted=await send(open);
  expect(minted.status).toBe(200);
  expect(minted.cache).toBe('no-store');
  expect(Object.keys(minted.body.data).sort()).toEqual(['business','expiresAt','handoff','surface']);
  const handoff=minted.body.data.handoff;
  expect(handoff).toMatch(/^[a-f0-9]{64}$/);
  const stored=(await h.db.query('select handoff_hash,token_expires_at from platform_private.root_native_workbench_handoffs')).rows[0];
  expect(stored.handoff_hash).not.toBe(handoff);
  const exchange={action:'platform.root.merchant-workbench.exchange',business:first.slug,surface:'admin',handoff};
  h.allowedOrigins.add('https://other.test');
  expect((await send(exchange,'https://other.test')).status).toBe(401);
  expect((await send({...exchange,surface:'frontdesk'})).status).toBe(401);
  expect((await send({...exchange,business:second.slug})).status).toBe(401);
  const result=await send(exchange);
  expect(result.status).toBe(200);
  expect(result.cache).toBe('no-store');
  expect(result.body.data).not.toHaveProperty('actor');
  expect(result.body.data).not.toHaveProperty('tenantId');
  expect(Date.parse(result.body.data.sessionExpiresAt)).toBeLessThanOrEqual(+new Date(stored.token_expires_at));
  expect((await send(exchange)).status).toBe(401);
  const {payloadHash}=await import(path.join(root,'supabase/functions/_shared/platform-crypto.mjs'));
  const sessionHash=await payloadHash(['workbench-session',allowed,result.body.data.session]);
  const session='select public.platform_root_merchant_workbench_session($1,$2,$3) as session';
  const sessionArgs=[first.slug,'admin',sessionHash];
  const sessionData=(await h.db.query(session,sessionArgs)).rows[0].session;
  expect(sessionData).toMatchObject({actor:h.root,tenantId:first.id});
  const lock='select platform_private.lock_root_native_workbench_session_target($1,$2,$3,$4,$5) as session';
  const writeArgs=[...sessionArgs,first.id,'business_'+first.id.replaceAll('-','')];
  expect((await h.db.query(lock,writeArgs)).rows[0].session).toMatchObject({actor:h.root,tenantId:first.id});
  await expect(h.db.query(lock,[...sessionArgs,second.id,'business_'+second.id.replaceAll('-','')]))
    .rejects.toThrow(/BUSINESS_FORBIDDEN/);
  await expect(h.db.query(session,[second.slug,...sessionArgs.slice(1)])).rejects.toThrow(/WORKBENCH_SESSION_INVALID/);
  // Root revocation invalidates an already exchanged native session.
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  await expect(h.db.query(session,sessionArgs)).rejects.toThrow(/PLATFORM_ADMIN_REQUIRED/);
  await expect(h.db.query(lock,writeArgs)).rejects.toThrow(/PLATFORM_ADMIN_REQUIRED/);
 }finally{await h.db.close();}
});

test('native workbench browser handoff does not carry a LINE token or credential in the URL',async({page})=>{
 await page.goto(base+'/platform/');
 await page.addScriptTag({url:base+'/admin/native-workbench-session.js'});
 const work=await page.evaluate(async()=>{
  const flow=window.NativeMerchantWorkbench, business='test-native';
  const expires=new Date(Date.now()+60000).toISOString();
  const captured=[];
  const path=await flow.prepare({business,surface:'frontdesk',request:async(action,data)=>{
   captured.push({action,data});return {...data,expiresAt:expires,handoff:'a'.repeat(64)};
  }});
  const first=await flow.enter(async(action,data)=>{
   captured.push({action,data});return {business,surface:'frontdesk',session:'c'.repeat(64),sessionExpiresAt:expires};
  },{url:path});
  const reopened=await flow.enter(null,{url:path});
  const publicPage=await flow.enter(null,{url:'/admin/?business=test-native'});
  const otherOrigin=flow.selected('https://example.com'+path);
  let mismatch=null;
  try {await flow.enter(null,{url:path.replace('test-native','other-native')});} catch(error){mismatch=error.code;}
  return {path,captured,first,reopened,publicPage,otherOrigin,mismatch,remaining:sessionStorage.getItem('platform-native-workbench-session-v1')};
 });
 expect(work.path).toBe('/admin/frontdesk-settings/?business=test-native&platformWorkbench=1');
 expect(work.captured).toEqual([
  {action:'platform.root.merchant-workbench.open',data:{business:'test-native',surface:'frontdesk'}},
  {action:'platform.root.merchant-workbench.exchange',data:{business:'test-native',surface:'frontdesk',handoff:'a'.repeat(64)}},
 ]);
 expect(work.first).toEqual(work.reopened);
 expect(work.publicPage).toBeNull();
 expect(work.otherOrigin).toBeNull();
 expect(work.mismatch).toBe('WORKBENCH_SESSION_INVALID');
 expect(work.remaining).toBeNull();
});

test('a native frontdesk session explicitly identifies the root and is not a generic platform grant',async({page})=>{
 test.setTimeout(45000);
 const h=await businessFixture({beforeWebhookMigration:true}), origin='https://allowed.test';
 const send=async(body)=>{
  const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:origin},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json()};
 };
 try {
  await installNativeFrontdeskLineFixture(h.db);
  const read=file=>fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
  const paired=read('20261121134500_frontdesk_paired_audit_timestamp.sql');
  await h.db.exec(paired.slice(0,paired.indexOf('-- This helper runs as a trusted private function')));
  await h.db.exec(read('20261121180000_frontdesk_review_history.sql'));
  await h.db.exec(read('20261212075300_root_native_frontdesk_history.sql'));
  const redirectPolicy=fs.readFileSync(path.join(root,'supabase/migrations','20261211165001_frontdesk_pending_redirect.sql'),'utf8');
  await h.db.exec(redirectPolicy.split('-- active-writers')[0]+redirectPolicy.split('-- native-closed-drafts')[1]);
  const merchant='U'+'2'.repeat(32);
  const first=await h.approve(merchant,'native-desk-access-one');
  const second=await h.approve(merchant,'native-desk-access-two');
  await h.db.query("update platform_private.tenants set features=features||jsonb_build_object('frontdesk',true) where id in ($1,$2)",[first.id,second.id]);
  const records=new Map();
  for(const tenant of [first,second]){
   // This compact fixture does not automatically apply the existing
   // rejection-notice migration's tenant column.
   expect(tenant.runtime_schema).toMatch(/^business_[0-9a-f]{32}$/);
   await h.db.exec(`alter table ${tenant.runtime_schema}.bookings add column if not exists rejection_reason text`);
   for(const category of ['confirmed','rejected']){
    const id=crypto.randomUUID();
    await h.db.query(`insert into ${tenant.runtime_schema}.booking_audit_events
      (actor_line_user_id,actor_role,action,target_type,target_id,result)
      values ($1,'frontdesk',$2,'booking',$3,'success')`,['U'+'4'.repeat(32),'BOOKING_'+category.toUpperCase(),id]);
    records.set(tenant.id+category,id);
   }
  }
  const target={business:first.slug,surface:'frontdesk'};
  const open=await send({action:'platform.root.merchant-workbench.open',...target,idToken:'root'});
  expect(open.status).toBe(200);
  const exchange=await send({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const request={action:'platform.frontdesk.access',...target,workbenchSession:exchange.body.data.session};
  const response=await send(request);
  expect(response.status).toBe(200);
  expect(response.body.data).toEqual({authorization:'platform-root',tenant:{
   name:first.name,slug:first.slug,status:'active',expired:false,onboarding:{adminReady:true},
   features:{booking:true,frontdesk:true},
  }});
  expect((await send({...request,business:second.slug})).status).toBe(401);
  expect((await send({...request,action:'platform.bootstrap',idToken:'root'})).status).toBe(403);
  const history=status=>send({...request,action:'platform.frontdesk.history.list',status});
  for(const status of ['confirmed','rejected']){
   const rows=await history(status);
   expect(rows.status,JSON.stringify(rows.body)+" "+h.rpc.lastError?.message).toBe(200);
   expect(rows.body.data).toMatchObject({status,limit:50,items:[{bookingId:records.get(first.id+status)}]});
   expect(rows.body.data.items).toHaveLength(1);
   const legacy=await h.db.query("select public.platform_frontdesk_history($1,$2,now(),$3) as result",[merchant,first.id,status]);
   expect(legacy.rows[0].result).toEqual(rows.body.data);
  }
  expect((await history('waiting')).status).toBe(400);
  expect((await send({...request,action:'platform.frontdesk.history.list',status:'confirmed',business:second.slug})).status).toBe(401);
  expect((await send({...request,action:'platform.frontdesk.history.list',status:'confirmed',surface:'admin'})).status).toBe(403);
  const acl=await h.db.query(`select has_function_privilege('anon',$1,'execute') as anon,
   has_function_privilege('authenticated',$1,'execute') as browser,
   has_function_privilege('service_role',$1,'execute') as service`,
   ['public.platform_root_native_frontdesk_history(text,text,text)']);
  expect(acl.rows[0]).toEqual({anon:false,browser:false,service:true});
  const browserTraffic=[];
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin'
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:''}));
  await page.addInitScript(value=>sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify(value)),exchange.body.data);
  await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
   const req=route.request().postDataJSON();
   browserTraffic.push(req.action);
   // Render existing settings; access and both history tabs use the actual
   // scoped backend and test database, not a success response fixture.
   const response=req.action==='platform.business.public'
    ? {status:200,body:{ok:true,data:{business:first.slug,name:first.name,booking:true,features:{booking:true,frontdesk:true},version:1}}}
    : req.action==='platform.frontdesk.get'
     ? {status:200,body:{ok:true,data:{version:1,frontdesk:{enabled:true,liffId:'2010999999-desk',loginChannelId:'2010999999'},staff:[]}}}
    : req.action.startsWith('platform.frontdesk.shared-ops.')
     ? {status:200,body:{ok:true,data:{canManage:false}}}
     : await send(req);
   return route.fulfill({status:response.status,headers:{'Access-Control-Allow-Origin':base},json:response.body});
  });
  await page.setViewportSize({width:390,height:800});
  await page.goto(base+'/admin/frontdesk-settings/?business='+first.slug+'&platformWorkbench=1');
  const settings=page.locator('#frontdeskSettingsRoot');
  await expect(page.locator('#frontdeskPageContent')).toBeVisible();
  for(const name of ['確認預約','拒絕預約']){
   await settings.getByRole('tab',{name,exact:true}).click();
   await expect(settings.locator('.frontdesk-history-card')).toHaveCount(1);
   await expect(page.locator('#frontdeskPageGate')).toBeHidden();
  }
  await settings.getByRole('tab',{name:'LINE 設定',exact:true}).click();
  await expect(settings.locator('[name=loginChannelId]')).toBeVisible();
  expect(browserTraffic.filter(action=>action==='platform.frontdesk.history.list')).toHaveLength(2);
  // Expiry of the original handoff is independent of browsing history. An
  // expired session never recovers data through the new projection.
  const oldSession=await h.db.query(
   "update platform_private.root_native_workbench_sessions set expires_at=now()-interval '1 second' where tenant_id=$1 and surface='frontdesk' returning 1 as expired",
   [first.id]);
  expect(oldSession.rows).toHaveLength(1);
  expect((await history('confirmed')).status).toBe(401);
  await settings.getByRole('tab',{name:'確認預約',exact:true}).click();
  await expect(page.getByRole('heading',{name:'請重新開啟總管理工作台',exact:true})).toBeVisible();
  await expect(settings.locator('.frontdesk-history-card')).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('platform-native-workbench-session-v1'))).toBeNull();
  await page.goto('about:blank');

  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{booking}','false'),'{frontdesk}','false') WHERE id=$1",[first.id]);
  const reopened=await send({action:'platform.root.merchant-workbench.open',...target,idToken:'root'});
  expect(reopened.status).toBe(200);
  const newSession=await send({action:'platform.root.merchant-workbench.exchange',...target,handoff:reopened.body.data.handoff});
  expect(newSession.status).toBe(200);
  const closedCall=(action,payload={})=>send({action,...target,workbenchSession:newSession.body.data.session,...payload});
  const closed=await closedCall('platform.frontdesk.access');
  expect(closed.status,JSON.stringify(closed.body)).toBe(200);
  expect(closed.body.data).toMatchObject({authorization:'platform-root',settingsOnly:true,tenant:{features:{booking:false,frontdesk:false}}});
  expect((await closedCall('platform.frontdesk.history.list',{status:'confirmed'})).status).toBe(403);
  expect((await closedCall('platform.frontdesk.staff.batch',{updates:[]})).status).toBe(403);
  const before=await closedCall('platform.frontdesk.get');
  expect(before.status,JSON.stringify(before.body)).toBe(200);
  const live=async()=>(await h.db.query("SELECT module_line#>'{booking,frontdesk}' AS cfg FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].cfg;
  const prior=await live();
  const preferences={pageTitle:'未開通先預存的櫃檯',pendingRedirectUrl:'https://help.example.test/pending',conflictCadence:{startStep:2,durationMin:30,durationMax:90,durationStep:2}};
  const payload={preferences,expectedVersion:before.body.data.version,requestId:crypto.randomUUID()};
  const saved=await closedCall('platform.frontdesk.preferences.save',payload);
  expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(saved.body.data).toMatchObject({pendingActivation:true,frontdesk:preferences,staff:[]});
  expect(await closedCall('platform.frontdesk.preferences.save',payload)).toEqual(saved);
  expect((await closedCall('platform.frontdesk.preferences.save',{...payload,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await closedCall('platform.frontdesk.get')).body.data).toEqual(saved.body.data);
  const rejection={...saved.body.data.frontdesk.rejectionSettings,dropdownTitle:'預存拒絕原因選單'};
  const rejected=await closedCall('platform.frontdesk.rejection-settings.save',{expectedVersion:saved.body.data.version,
   requestId:crypto.randomUUID(),rejectionSettings:rejection});
  expect(rejected.status,JSON.stringify(rejected.body)).toBe(200);
  expect(rejected.body.data.frontdesk).toMatchObject({...preferences,rejectionSettings:{dropdownTitle:rejection.dropdownTitle}});
  expect(await live()).toEqual(prior);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  expect(await live()).toEqual(prior);
  const activated=await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','true') WHERE id=$1 RETURNING version,module_line#>'{booking,frontdesk}' AS cfg",[first.id]);
  expect(activated.rows[0].version).toBeGreaterThan(rejected.body.data.version);
  expect(activated.rows[0].cfg).toMatchObject({...preferences,rejectionSettings:{dropdownTitle:rejection.dropdownTitle}});
  expect(await live()).toEqual(activated.rows[0].cfg);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await closedCall('platform.frontdesk.access')).status).toBe(403);
  expect((await closedCall('platform.frontdesk.history.list',{status:'rejected'})).status).toBe(403);
 }finally{await h.db.close();}
});

async function installNativeFrontdeskLineFixture(db){
 const read=file=>fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
 for(const file of ['20261026050904_line_webhook.sql','20261118122150_frontdesk_booking_access.sql',
    '20261118190000_frontdesk_safeupdate_projection.sql','20261119150000_frontdesk_independent_feature_grant.sql',
    '20261119230000_frontdesk_staff_delete.sql','20261126210000_frontdesk_notification_preferences.sql',
    '20261126224000_frontdesk_staff_batch_permissions.sql'])await db.exec(read(file));
 await installRootSettingsFixture(db);
 for(const file of ['20261201203000_frontdesk_shared_outbound_oa.sql','20261201215000_frontdesk_line_settings_edit.sql',
    '20261204123000_frontdesk_operator_settings_access.sql','20261204183000_root_default_frontdesk_notifications.sql','20261204184000_merchant_share_frontdesk_oa.sql']){
  const migration=read(file);
  await db.exec(file.startsWith('20261204123000')?
    migration.replace("'public.platform_frontdesk_history(text,uuid,timestamptz,text)'::regprocedure,", ''):migration);
  }
 const shared=read('20261205103000_merchant_shared_frontdesk_source.sql');
 const sourceGuard=shared.indexOf('create function platform_private.is_merchant_frontdesk_shared_source');
 await db.exec(shared.slice(sourceGuard,shared.indexOf('$fn$;',sourceGuard)+5));
 const operatorPatch=read('20261205162800_merchant_operator_action_platform_rpc.sql');
 const patchStart=operatorPatch.indexOf('do $patch$');
 await db.exec(operatorPatch.slice(patchStart,operatorPatch.indexOf('end $patch$;',patchStart)+12)
   .replace('where permission is not null', "where permission is not null AND signature LIKE 'public.platform_frontdesk_%'"));
 await db.exec(read('20261205164020_root_merchant_frontdesk_line.sql'));
 for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164518_root_preconfigure_frontdesk_preferences.sql','20261205164519_root_preconfigure_frontdesk_line.sql',
    '20261205164520_root_preconfigure_assigned_frontdesk.sql'])
  await db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
}

test('closed native frontdesk LINE settings stage a verified route rather than enabling it',async()=>{
 const token='fixture-frontdesk-notification-token-only-314159',proofs=[];
 const h=await businessFixture({beforeWebhookMigration:true,lineProvider:async(url,options)=>{
  proofs.push(url);
  if(url==='https://api.line.me/v2/oauth/verify'&&options.body.get('access_token')===token)
   return Response.json({client_id:'2010123456',expires_in:3600});
  if(url==='https://api.line.me/v2/bot/info'&&options.headers.Authorization==='Bearer '+token)
   return Response.json({basicId:'@fixtureDesk',userId:'U'+'3'.repeat(32)});
  throw Error('Unexpected outbound provider call');
 }});
 try{
  await installNativeFrontdeskLineFixture(h.db);
  const first=await h.approve('U'+'2'.repeat(32),'closed-native-frontdesk-line');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{booking}','false'),'{frontdesk}','false') WHERE id=$1",[first.id]);
  const target={business:first.slug,surface:'frontdesk'};
  const open=await h.call({action:'platform.root.merchant-workbench.open',...target});
  expect(open.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({action,...target,workbenchSession:exchange.body.data.session,...payload});
  const initial=await call('platform.frontdesk.get');expect(initial.status).toBe(200);
  const payload={requestId:crypto.randomUUID(),expectedVersion:initial.body.data.version,settings:{
   notificationSource:'custom',loginChannelId:'2010787602',liffId:'2010787602-desk',messagingChannelId:'2010123456',enabled:true},
   channelAccessToken:token};
  const save=await call('platform.frontdesk.settings.save',payload);
  expect(save.status,JSON.stringify(save.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(save.body.data).toMatchObject({pendingActivation:true,frontdesk:{liffId:payload.settings.liffId,messagingChannelId:payload.settings.messagingChannelId}});
  expect(JSON.stringify(save.body)).not.toContain(token);expect(JSON.stringify(save.body)).not.toContain('envelope');
  expect(await call('platform.frontdesk.settings.save',payload)).toEqual(save);
  expect(await call('platform.frontdesk.get')).toEqual(save);
  expect(proofs).toEqual(['https://api.line.me/v2/oauth/verify','https://api.line.me/v2/bot/info']);
  const live=async()=>(await h.db.query("SELECT module_line#>'{booking,frontdesk}' AS cfg FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].cfg;
  const route=async()=>(await h.db.query("SELECT channel_id,envelope FROM platform_private.module_notification_routes WHERE tenant_id=$1 AND feature='booking' AND purpose='frontdesk'",[first.id])).rows[0];
  expect(await live()).toBe(null);expect(await route()).toBeUndefined();
  const preference=await call('platform.frontdesk.preferences.save',{expectedVersion:save.body.data.version,requestId:crypto.randomUUID(),preferences:{pageTitle:'一起預存的抬頭'}});
  expect(preference.status,JSON.stringify(preference.body)).toBe(200);
  expect(preference.body.data.frontdesk).toMatchObject({pageTitle:'一起預存的抬頭',liffId:payload.settings.liffId});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  expect(await route()).toBeUndefined();
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','true') WHERE id=$1",[first.id]);
  expect(await live()).toMatchObject({pageTitle:'一起預存的抬頭',liffId:payload.settings.liffId,enabled:true});
  expect(await route()).toMatchObject({channel_id:payload.settings.messagingChannelId,envelope:{version:1}});
  expect(JSON.stringify(await route())).not.toContain(token);
  expect(proofs).toHaveLength(2);
 }finally{await h.db.close();}
});

test('closed native frontdesk default LINE is adopted only on activation, and only when still available',async()=>{
 const h=await businessFixture({beforeWebhookMigration:true,lineProvider:async()=>{throw Error('Unexpected LINE call');}});
 try{
  await installNativeFrontdeskLineFixture(h.db);
  const first=await h.approve('U'+'2'.repeat(32),'closed-native-frontdesk-default');
  const setFeature=(name,enabled)=>h.db.query(
   'UPDATE platform_private.tenants SET features=jsonb_set(features,ARRAY[$2]::text[],to_jsonb($3::boolean)) WHERE id=$1',
   [first.id,name,enabled]);
  const source=async()=>(await h.db.query('SELECT mode FROM platform_private.frontdesk_notification_source WHERE tenant_id=$1',[first.id])).rows[0]?.mode;
  const live=async()=>(await h.db.query("SELECT module_line#>'{booking,frontdesk}' AS cfg FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].cfg;
  await setFeature('booking',false);await setFeature('frontdesk',false);
  await h.db.query(`UPDATE platform_private.default_frontdesk_notification SET enabled=true,channel_id='2010123456',
    oa_id='@fixtureDesk',bot_user_id=$1,envelope='{"data":"fixture-secret-default-route"}'::jsonb WHERE singleton`,
    ['U'+'3'.repeat(32)]);
  const target={business:first.slug,surface:'frontdesk'};
  const open=await h.call({action:'platform.root.merchant-workbench.open',...target});
  expect(open.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({action,...target,workbenchSession:exchange.body.data.session,...payload});
  const initial=await call('platform.frontdesk.get');expect(initial.status).toBe(200);
  const payload={requestId:crypto.randomUUID(),expectedVersion:initial.body.data.version,settings:{
   notificationSource:'default',loginChannelId:'2010787602',liffId:'2010787602-desk',enabled:true}};
  const save=await call('platform.frontdesk.settings.save',payload);
  expect(save.status,JSON.stringify(save.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(save.body.data).toMatchObject({pendingActivation:true,notificationSource:{mode:'default',defaultAvailable:true},
   frontdesk:{liffId:'2010787602-desk',hasPendingLine:true}});
  expect(JSON.stringify(save.body)).not.toContain('fixture-secret-default-route');
  expect(await call('platform.frontdesk.settings.save',payload)).toEqual(save);
  expect(await call('platform.frontdesk.get')).toEqual(save);
  expect(await source()).toBeUndefined();expect(await live()).toBeNull();
  await setFeature('booking',true);
  expect(await source()).toBeUndefined();expect(await live()).toBeNull();
  await h.db.query('UPDATE platform_private.default_frontdesk_notification SET enabled=false WHERE singleton');
  await expect(setFeature('frontdesk',true)).rejects.toThrow('FRONTDESK_DEFAULT_NOT_CONFIGURED');
  expect(await source()).toBeUndefined();expect(await live()).toBeNull();
  await h.db.query('UPDATE platform_private.default_frontdesk_notification SET enabled=true,identity_version=identity_version+1 WHERE singleton');
  await expect(setFeature('frontdesk',true)).rejects.toThrow('FRONTDESK_LINE_DRAFT_CONFLICT');
  expect(await source()).toBeUndefined();expect(await live()).toBeNull();
  const refreshed=await call('platform.frontdesk.get');
  expect(refreshed.status).toBe(200);
  const accepted=await call('platform.frontdesk.settings.save',{...payload,requestId:crypto.randomUUID(),expectedVersion:refreshed.body.data.version});
  expect(accepted.status,JSON.stringify(accepted.body)).toBe(200);
  await setFeature('frontdesk',true);
  expect(await source()).toBe('default');
  expect(await live()).toMatchObject({liffId:'2010787602-desk',enabled:true});
  const tenantRoutes=await h.db.query("SELECT channel_id FROM platform_private.module_notification_routes WHERE tenant_id=$1 AND purpose='frontdesk'",[first.id]);
  expect(tenantRoutes.rows).toEqual([]);
 }finally{await h.db.close();}
});

test('closed native frontdesk borrowed LINE cannot bypass consent or adopt a revoked source',async()=>{
 const h=await businessFixture({beforeWebhookMigration:true,lineProvider:async()=>{throw Error('Unexpected LINE call');}});
 try{
  await installNativeFrontdeskLineFixture(h.db);
  const donor=await h.approve('U'+'2'.repeat(32),'fixture-donor-frontdesk');
  const first=await h.approve('U'+'4'.repeat(32),'closed-native-frontdesk-borrowed');
  const other=await h.approve('U'+'5'.repeat(32),'fixture-other-merchant');
  const setFeature=(name,enabled)=>h.db.query(
   'UPDATE platform_private.tenants SET features=jsonb_set(features,ARRAY[$2]::text[],to_jsonb($3::boolean)) WHERE id=$1',
   [first.id,name,enabled]);
  await setFeature('booking',false);await setFeature('frontdesk',false);
  await h.db.query(`UPDATE platform_private.tenants SET features=features||'{"frontdesk":true}'::jsonb,
   module_line=coalesce(module_line,'{}')||'{"booking":{"frontdesk":{"enabled":true,"revision":12,"oaId":"@donorDesk"}}}'::jsonb WHERE id=$1`,[donor.id]);
  const envelope={version:1,iv:'A'.repeat(16),data:'Z'.repeat(50)};
  await h.db.query(`INSERT INTO platform_private.module_notification_routes(tenant_id,feature,purpose,mode,channel_id,envelope,verified_at)
   VALUES($1,'booking','frontdesk','custom','2010456789',$2,now())`,[donor.id,JSON.stringify(envelope)]);
  await h.db.query('INSERT INTO platform_private.frontdesk_notification_shares(source_tenant_id,recipient_tenant_id) VALUES($1,$2)',[donor.id,first.id]);
  const target={business:first.slug,surface:'frontdesk'};
  const open=await h.call({action:'platform.root.merchant-workbench.open',...target});
  expect(open.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({action,...target,workbenchSession:exchange.body.data.session,...payload});
  const initial=await call('platform.frontdesk.get');
  expect(initial.status).toBe(200);
  const payload={requestId:crypto.randomUUID(),expectedVersion:initial.body.data.version,settings:{
   notificationSource:'borrowed',sourceTenantId:donor.id,loginChannelId:'2010787602',liffId:'2010787602-desk',enabled:true}};
  const save=await call('platform.frontdesk.settings.save',payload);
  expect(save.status,JSON.stringify(save.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(save.body.data.notificationSource).toMatchObject({mode:'borrowed',borrowedSourceTenantId:donor.id,
   offeredShares:[{sourceTenantId:donor.id,sourceName:donor.name,oaId:'@donorDesk'}]});
  expect(JSON.stringify(save.body)).not.toContain(envelope.data);
  const ungranted=await call('platform.frontdesk.settings.save',{...payload,requestId:crypto.randomUUID(),expectedVersion:save.body.data.version,
   settings:{...payload.settings,sourceTenantId:other.id}});
  expect(ungranted.body.error?.code).toBe('FRONTDESK_SHARE_UNAVAILABLE');
  const selected=async()=>(await h.db.query('SELECT mode,source_tenant_id FROM platform_private.frontdesk_notification_source WHERE tenant_id=$1',[first.id])).rows[0];
  expect(await selected()).toBeUndefined();
  await setFeature('booking',true);
  expect(await selected()).toBeUndefined();
  await h.db.query('UPDATE platform_private.frontdesk_notification_shares SET active=false,version=version+1 WHERE source_tenant_id=$1 AND recipient_tenant_id=$2',[donor.id,first.id]);
  await expect(setFeature('frontdesk',true)).rejects.toThrow('FRONTDESK_SHARE_UNAVAILABLE');
  expect(await selected()).toBeUndefined();
  await h.db.query('UPDATE platform_private.frontdesk_notification_shares SET active=true,version=version+1 WHERE source_tenant_id=$1 AND recipient_tenant_id=$2',[donor.id,first.id]);
  await expect(setFeature('frontdesk',true)).rejects.toThrow('FRONTDESK_LINE_DRAFT_CONFLICT');
  const reopened=await call('platform.frontdesk.get');
  const confirmed=await call('platform.frontdesk.settings.save',{...payload,requestId:crypto.randomUUID(),expectedVersion:reopened.body.data.version});
  expect(confirmed.status,JSON.stringify(confirmed.body)).toBe(200);
  await setFeature('frontdesk',true);
  expect(await selected()).toEqual({mode:'borrowed',source_tenant_id:donor.id});
  const tenantRoutes=await h.db.query("SELECT channel_id FROM platform_private.module_notification_routes WHERE tenant_id=$1 AND purpose='frontdesk'",[first.id]);
  expect(tenantRoutes.rows).toEqual([]);
 }finally{await h.db.close();}
});

test('closed native frontdesk can discard stale LINE without changing saved preferences or accepting an old version',async()=>{
 const h=await businessFixture({beforeWebhookMigration:true,lineProvider:async()=>{throw Error('Unexpected LINE call');}});
 try{
  await installNativeFrontdeskLineFixture(h.db);
  const t=await h.approve('U'+'2'.repeat(32),'closed-native-frontdesk-discard');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','false') WHERE id=$1",[t.id]);
  await h.db.query(`UPDATE platform_private.default_frontdesk_notification SET enabled=true,channel_id='2010123456',
   oa_id='@fixtureDesk',bot_user_id=$1,envelope='{"data":"fixture-secret-default-route"}'::jsonb WHERE singleton`,['U'+'3'.repeat(32)]);
  const target={business:t.slug,surface:'frontdesk'};
  const open=await h.call({action:'platform.root.merchant-workbench.open',...target});
  expect(open.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({action,...target,workbenchSession:exchange.body.data.session,...payload});
  const initial=await call('platform.frontdesk.get');expect(initial.status).toBe(200);
  const prefs=await call('platform.frontdesk.preferences.save',{requestId:crypto.randomUUID(),expectedVersion:initial.body.data.version,
   preferences:{pageTitle:'保留這份抬頭'}});
  expect(prefs.status).toBe(200);
  const stage={requestId:crypto.randomUUID(),expectedVersion:prefs.body.data.version,settings:{
   notificationSource:'default',loginChannelId:'2010787602',liffId:'2010787602-desk',enabled:true}};
  const saved=await call('platform.frontdesk.settings.save',stage);
  expect(saved.status).toBe(200);
  await h.db.query('UPDATE platform_private.default_frontdesk_notification SET enabled=false WHERE singleton');
  const request={requestId:crypto.randomUUID(),expectedVersion:saved.body.data.version};
  const discarded=await call('platform.frontdesk.settings.discard',request);
  expect(discarded.status,JSON.stringify(discarded.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(discarded.body.data).toMatchObject({frontdesk:{pageTitle:'保留這份抬頭',hasPendingLine:false,liffId:null}});
  expect(discarded.body.data.version).toBeGreaterThan(saved.body.data.version);
  expect(await call('platform.frontdesk.get')).toEqual(discarded);
  expect(await call('platform.frontdesk.settings.discard',request)).toEqual(discarded);
  const stale=await call('platform.frontdesk.settings.save',{...stage,requestId:crypto.randomUUID(),expectedVersion:saved.body.data.version});
  expect(stale.body.error?.code).toBe('PLATFORM_CONFLICT');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','true') WHERE id=$1",[t.id]);
  const live=(await h.db.query("SELECT module_line#>'{booking,frontdesk}' AS cfg FROM platform_private.tenants WHERE id=$1",[t.id])).rows[0].cfg;
  expect(live.pageTitle).toBe('保留這份抬頭');expect(live.liffId).toBeUndefined();
  expect((await h.db.query('SELECT mode FROM platform_private.frontdesk_notification_source WHERE tenant_id=$1',[t.id])).rows).toEqual([]);
 }finally{await h.db.close();}
});

test('closed native frontdesk can preselect the assigned shared entrance without adopting it before activation',async()=>{
 const h=await businessFixture({beforeWebhookMigration:true});
 try{
  await installNativeFrontdeskLineFixture(h.db);
  const source=await h.approve('U'+'2'.repeat(32),'fixture-assigned-source');
  const t=await h.approve('U'+'4'.repeat(32),'fixture-assigned-recipient');
  await h.db.query(`UPDATE platform_private.tenants SET features=features||'{"frontdesk":true}'::jsonb,
   module_line=coalesce(module_line,'{}')||'{"booking":{"frontdesk":{"enabled":true}}}'::jsonb WHERE id=$1`,[source.id]);
  await h.db.query('UPDATE platform_private.merchant_frontdesk_shared_source SET tenant_id=$1,version=2 WHERE singleton',[source.id]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','false') WHERE id=$1",[t.id]);
  const target={business:t.slug,surface:'frontdesk'};
  const open=await h.call({action:'platform.root.merchant-workbench.open',...target});
  expect(open.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',...target,handoff:open.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({action,...target,workbenchSession:exchange.body.data.session,...payload});
  const prefix='platform.frontdesk.shared-ops.source.';
  const before=await call(prefix+'get');
  expect(before.status,JSON.stringify(before.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(before.body.data).toMatchObject({version:2,pendingActivation:true,sourceReady:true,active:false,selected:false});
  const payload={sourceVersion:2,displayNameVersion:before.body.data.displayNameVersion,enabled:true,displayName:'接收店櫃檯顯示'};
  const stage=await call(prefix+'save',payload);
  expect(stage.status,JSON.stringify(stage.body)).toBe(200);
  expect(stage.body.data).toMatchObject({version:2,pendingActivation:true,active:false,selected:true,displayName:'接收店櫃檯顯示'});
  expect(stage.body.data.liffId??null).toBeNull();
  expect(await call(prefix+'get')).toEqual(stage);
  const live=async()=>(await h.db.query('SELECT source_version,display_name FROM platform_private.merchant_frontdesk_shared_choices WHERE tenant_id=$1',[t.id])).rows;
  expect(await live()).toEqual([]);
  const enable=()=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','true') WHERE id=$1",[t.id]);
  await h.db.query('UPDATE platform_private.merchant_frontdesk_shared_source SET version=3 WHERE singleton');
  await expect(enable()).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await live()).toEqual([]);
  const refreshed=await call(prefix+'get');
  const confirmed=await call(prefix+'save',{...payload,sourceVersion:3,displayNameVersion:refreshed.body.data.displayNameVersion});
  expect(confirmed.status,JSON.stringify(confirmed.body)).toBe(200);
  await enable();
  expect(await live()).toEqual([{source_version:3,display_name:'接收店櫃檯顯示'}]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','false') WHERE id=$1",[source.id]);
  const sourceTarget={...target,business:source.slug};
  const sourceOpen=await h.call({action:'platform.root.merchant-workbench.open',...sourceTarget});
  expect(sourceOpen.status).toBe(200);
  const sourceExchange=await h.call({action:'platform.root.merchant-workbench.exchange',...sourceTarget,handoff:sourceOpen.body.data.handoff});
  expect(sourceExchange.status).toBe(200);
  const sourceCall=(action,input={})=>h.call({action,...sourceTarget,workbenchSession:sourceExchange.body.data.session,...input});
  expect((await sourceCall('platform.frontdesk.shared-ops.get')).status).toBe(403);
  expect((await sourceCall('platform.frontdesk.history.list',{status:'confirmed'})).status).toBe(403);
  const original=await sourceCall(prefix+'get');
  expect(original.body.data).toMatchObject({version:3,isSource:true,selected:false,active:false,pendingActivation:true});
  expect((await sourceCall(prefix+'save',{...payload,sourceVersion:3,displayNameVersion:original.body.data.displayNameVersion})).body.error?.code)
   .toBe('MERCHANT_SHARED_FRONTDESK_SELF');
  const own=await sourceCall(prefix+'label.save',{sourceVersion:3,displayNameVersion:original.body.data.displayNameVersion,displayName:'來源櫃檯名稱'});
  expect(own.status,JSON.stringify(own.body)).toBe(200);
  expect(own.body.data).toMatchObject({isSource:true,active:false,hasPendingSource:true,displayName:'來源櫃檯名稱'});
  const labels=async()=>(await h.db.query('SELECT display_name FROM platform_private.merchant_frontdesk_source_labels WHERE tenant_id=$1',[source.id])).rows;
  expect(await labels()).toEqual([]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{frontdesk}','true') WHERE id=$1",[source.id]);
  expect(await labels()).toEqual([{display_name:'來源櫃檯名稱'}]);
 }finally{await h.db.close();}
});

test('native frontdesk root loads and saves in the existing settings form without a merchant LINE login',async({page})=>{
 await page.setViewportSize({width:390,height:860});
 await page.addInitScript(()=>{
  sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
    business:'native-desk-ui',surface:'frontdesk',session:'f'.repeat(64),sessionExpiresAt:new Date(Date.now()+60000).toISOString()
  }));
 });
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 let liffInitializations=0;
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:()=>{throw new Error('Merchant LIFF initialized');}}"
 }));
 page.on('pageerror',e=>{if(e.message.includes('Merchant LIFF initialized'))liffInitializations++;});
 let value='原櫃檯抬頭',version=1,revoked=false,liff='2010787602-deskOriginal';
 const calls=[];
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const body=r.request().postDataJSON();calls.push(body);
  const respond=(status,json)=>r.fulfill({status,headers:{'Access-Control-Allow-Origin':base},json});
  if(body.action==='platform.admin-login.public')return respond(200,{ok:true,data:{adminLiffId:'2010791619-admin',version:1}});
  expect(body.business).toBe('native-desk-ui');
  if(body.action==='platform.business.public')return respond(200,{ok:true,data:{
   business:body.business,name:'原生測試商家',features:{booking:false,frontdesk:false},
  }});
  expect(body.workbenchSession).toBe('f'.repeat(64));
  expect(body).not.toHaveProperty('idToken');
  if(revoked) return respond(403,{ok:false,error:{code:'PLATFORM_ADMIN_REQUIRED'}});
  if(body.action==='platform.frontdesk.access')return respond(200,{ok:true,data:{authorization:'platform-root',settingsOnly:true,tenant:{
   name:'原生測試商家',slug:body.business,status:'active',expired:false,onboarding:{adminReady:true},features:{booking:false,frontdesk:false}
  }}});
  if(body.action==='platform.frontdesk.shared-ops.get')return respond(200,{ok:true,data:{
   enabled:false,rootConfigured:true,rootEnabled:true,active:false,
  }});
  if(body.action==='platform.frontdesk.shared-ops.source.get')return respond(200,{ok:true,data:{
   version:1,isSource:false,selected:false,active:false,sourceReady:false,canManage:true,
  }});
  if(body.action==='platform.frontdesk.preferences.save'){
   expect(body.expectedVersion).toBe(version);
   value=body.preferences.pageTitle;version++;
  }else if(body.action==='platform.frontdesk.settings.save'){
   expect(body.expectedVersion).toBe(version);
   liff=body.settings.liffId;version++;
  }else expect(body.action).toBe('platform.frontdesk.get');
  return respond(200,{ok:true,data:{version,pendingActivation:true,canPreconfigureLine:true,
   frontdesk:{pageTitle:value,enabled:true,liffId:liff,loginChannelId:'2010787602',messagingChannelId:'2010123456',oaId:'@fixtureDesk'},
   notificationSource:{mode:'custom'},staff:[]}});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=native-desk-ui&platformWorkbench=1');
 await expect(page.locator('#frontdeskMerchantTitle')).toHaveText('原生測試商家');
 const input=page.getByLabel('櫃檯頁面抬頭');
 await expect(input).toHaveValue('原櫃檯抬頭');
 const draftLiff=page.getByRole('textbox',{name:'櫃檯 LIFF ID／入口網址'});
 await expect(draftLiff).toHaveValue('2010787602-deskOriginal');
 await expect(page.getByRole('button',{name:'複製 Endpoint URL'})).toHaveCount(0);
 await expect(page.getByRole('tab',{name:'櫃檯人員申請與權限'})).toBeHidden();
 await input.fill('從原本的櫃檯設定儲存');
 await page.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間'}).click();
 await expect.poll(()=>value).toBe('從原本的櫃檯設定儲存');
 await expect(page.getByText('已預存櫃檯設定，開通後才生效。',{exact:true})).toBeVisible();
 await page.reload();
 await expect(input).toHaveValue('從原本的櫃檯設定儲存');
 await draftLiff.fill('2010787602-deskDraft');
 await page.getByRole('button',{name:'驗證並預存櫃檯 LINE 設定'}).click();
 await expect.poll(()=>liff).toBe('2010787602-deskDraft');
 await expect(draftLiff).toHaveValue('2010787602-deskDraft');
 expect(liffInitializations).toBe(0);
 expect(calls.some(c=>c.action==='platform.frontdesk.preferences.save')).toBe(true);
 revoked=true;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.locator('#frontdeskPageContent')).toBeHidden();
 await expect(page.locator('#frontdeskPageGate')).toBeVisible();
});

test('native admin uses actual scoped tier and terms transactions without exporting membership data',async()=>{
 const memberReads=[];
 const h=await businessFixture({readNativeMemberWorkspace:async (tenant,action,input)=>{
  memberReads.push({tenantId:tenant.tenantId,action,input});
  return {members:[],memberPage:{page:1,pageSize:100,total:0,totalPages:1}};
 }}),origin='https://allowed.test';
 const send=async(body)=>{
  const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:origin},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json()};
 };
 try{
  await installRootSettingsFixture(h.db);
  const memberFeatures={membership:true,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-admin-settings-one',memberFeatures);
  const second=await h.approve('U'+'2'.repeat(32),'native-admin-settings-two',memberFeatures);
  const read=name=>fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8');
  await h.db.exec(read('20261129102000_tier_privileges.sql').split('DO $template$')[0].split('do $template$')[0].split('DO $sync_template$')[0]);
  await h.db.exec(read('20261129130000_monthly_tier_privilege_visibility.sql').split('$monthly$;')[0]+'$monthly$;');
  await h.db.exec(read('20261130062000_tier_min_online_booking_days.sql').split('$tier_min$;')[0]+'$tier_min$;');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164240_root_native_admin_workspace.sql','20261205164500_root_native_shared_member_terms.sql',
    '20261205164529_root_preconfigure_membership_tiers.sql']) await h.db.exec(read(file));
  const schema='business_'+first.id.replaceAll('-','');
  const before=(await h.db.query('select count(*)::integer as admin_count from '+schema+'.admins')).rows[0].admin_count;
  const target={business:first.slug,surface:'admin'};
  const opened=await send({...target,action:'platform.root.merchant-workbench.open',idToken:'root'});
  expect(opened.status).toBe(200);
  const exchanged=await send({...target,action:'platform.root.merchant-workbench.exchange',handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const session=exchanged.body.data.session;
  const call=(action,args={})=>send({...target,workbenchSession:session,action,...args});
  for(const action of ['platform.frontdesk.get','platform.root.merchant-entry.get'])
   expect((await call(action,{idToken:'root'})).status).toBe(403);
  // Removal is now scoped to the admin workbench, but never accepts a
  // merchant LINE token, missing confirmation, or the wrong surface.
  const invalidRemoval=await call('admin.member.remove',{idToken:'root'});
  expect(invalidRemoval).toMatchObject({status:400,body:{ok:false,error:{code:'PLATFORM_INVALID_INPUT'}}});
  expect((await call('admin.member.remove',{surface:'frontdesk'})).status).toBe(403);
  expect((await call('admin.bootstrap',{business:second.slug})).status).toBe(401);
  expect((await call('admin.members.list',{idToken:'root'})).status).toBe(400);
  expect((await call('admin.members.list',{business:second.slug})).status).toBe(401);
  expect(memberReads).toEqual([]);
  const roster=await call('admin.members.list',{memberPage:1});
  expect(roster).toMatchObject({status:200,body:{ok:true,data:{members:[]}}});
  expect(memberReads).toEqual([{tenantId:first.id,action:'admin.members.list',input:{memberPage:1}}]);
  const boot=await call('admin.bootstrap');
  expect(boot.body,h.rpc.lastError?.message).toMatchObject({ok:true,data:{authorization:'platform-root',business:{slug:first.slug},members:[],stats:{}}});
  expect(boot.body.data.tierSettings).toHaveLength(4);
  const tierSettings=boot.body.data.tierSettings.map(({label,updatedAt,...tier})=>({...tier,expectedUpdatedAt:updatedAt}));
  tierSettings[0].styleKey='rose';
  const savedTier=await call('admin.member-tiers.save',{tierSettings});
  expect(savedTier.body).toMatchObject({ok:true,data:{tierSettings:[{tierKey:'general',styleKey:'rose'},{},{},{}]}});
  expect((await call('admin.member-tiers.save',{tierSettings})).status).toBe(409);
  const draft={version:'native-fixture-v1',title:'測試商家條款',summary:'測試摘要',body:'測試條款內容',
   required:true,reconsentExisting:true,effectiveAt:'2025-01-01T00:00:00.000Z',requestId:crypto.randomUUID()};
  const created=await call('admin.terms.draft.save',draft);
  expect(created.status).toBe(200);
  expect((await call('admin.terms.draft.save',draft)).body.data.id).toBe(created.body.data.id);
  const list=await call('admin.terms.list');
  const row=list.body.data.terms.find(item=>item.id===created.body.data.id);
  expect(row).toMatchObject({title:draft.title,status:'draft',scope:'production',reconsent_existing:true});
  expect(row).not.toHaveProperty('created_by');
  expect((await call('admin.terms.activate',{id:row.id,expectedUpdatedAt:'2020-01-01T00:00:00Z',requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.terms.activate',{id:row.id,expectedUpdatedAt:row.updated_at,requestId:crypto.randomUUID()})).status).toBe(200);
  expect((await call('admin.terms.list')).body.data.terms.find(item=>item.id===row.id).status).toBe('active');
  const audit=(await h.db.query("select distinct actor from platform_private.audit_events where tenant_id=$1 and action in ('ROOT_MERCHANT_MEMBERSHIP_TERMS_UPDATED','ROOT_MERCHANT_MEMBERSHIP_TIERS_UPDATED')",[first.id])).rows;
  expect(audit).toEqual([{actor:h.root}]);
  expect((await h.db.query('select count(*)::integer as admin_count from '+schema+'.admins')).rows[0].admin_count).toBe(before);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[first.id]);
  expect(await call('admin.members.list')).toMatchObject({status:403,body:{error:{code:'PLATFORM_FEATURE_DISABLED'}}});
  expect(await call('admin.member-records.list',{lineUserId:'U'+'2'.repeat(32)})).toMatchObject({status:403,body:{error:{code:'PLATFORM_FEATURE_DISABLED'}}});
  expect(memberReads).toHaveLength(1);
  const parkedDraft={...draft,requestId:crypto.randomUUID(),version:'unopened-v2',title:'未開通預先設定條款'};
  const parked=await call('admin.terms.draft.save',parkedDraft);
  expect(parked.status,h.rpc.lastError?.message).toBe(200);
  expect((await call('admin.terms.list')).body.data.terms.find(item=>item.id===parked.body.data.id))
   .toMatchObject({title:parkedDraft.title,status:'draft'});
  expect((await h.db.query('select features from platform_private.tenants where id=$1',[first.id])).rows[0].features)
   .toMatchObject({booking:false,membership:false,points:false,events:false,calendar:false});
  const {DEFAULT_ENTITLEMENTS}=await import('../../supabase/functions/_shared/platform-entitlements.mjs');
  await h.db.query('update platform_private.tenants set entitlements=$1 where id=$2',[DEFAULT_ENTITLEMENTS,first.id]);
  const publicState=await send({action:'platform.business.public',business:first.slug});
  expect(publicState.status,JSON.stringify(publicState.body)).toBe(200);
  expect(publicState.body.data.features).toMatchObject({booking:false,membership:false,points:false,events:false,calendar:false});
  expect(publicState.body.data).not.toHaveProperty('configurableFeatures');
  const memberEntry=await send({action:'platform.business.public',business:first.slug,feature:'membership'});
  expect(memberEntry).toMatchObject({status:403,body:{error:{code:'FEATURE_DISABLED'}}});
  // Booking uses the same membership terms even without the membership-card
  // module. Do not make a root join the merchant or enable the membership card.
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','true') where id=$1",[first.id]);
  const bookingOnly=await call('admin.terms.list');
  expect(bookingOnly.status).toBe(200);
  expect(bookingOnly.body.data.terms.find(item=>item.id===row.id)).toMatchObject({status:'active'});
  const sharedDraft={...draft,requestId:crypto.randomUUID(),version:'booking-only-v2',title:'預約共用條款'};
  const shared=await call('admin.terms.draft.save',sharedDraft);
  expect(shared.status).toBe(200);
  const sharedRow=(await call('admin.terms.list')).body.data.terms.find(item=>item.id===shared.body.data.id);
  expect(sharedRow).toMatchObject({title:sharedDraft.title,status:'draft'});
  expect((await call('admin.terms.activate',{id:sharedRow.id,expectedUpdatedAt:sharedRow.updated_at,requestId:crypto.randomUUID()})).status).toBe(200);
  expect((await call('admin.member-tiers.save',{tierSettings})).status).toBe(403);
  const closedBootstrap=await call('admin.bootstrap');
  expect(closedBootstrap.body).toMatchObject({ok:true,data:{tierSettingsPending:true,members:[],features:{booking:true},
   configurableFeatures:{membership:true},tierSettings:[{tierKey:'general',styleKey:'rose'},{},{},{}]}});
  expect(closedBootstrap.body.data.features.membership).not.toBe(true);
  const closedSettings=closedBootstrap.body.data.tierSettings.map(({label,updatedAt,...tier})=>({...tier,expectedUpdatedAt:updatedAt}));
  closedSettings[0].styleKey='mint';
  closedSettings[1].activityBonusPoints=7;
  const staged=await call('admin.member-tiers.save',{draftOnly:true,tierSettings:closedSettings});
  expect(staged.body,h.rpc.lastError?.message).toMatchObject({ok:true,data:{tierSettingsPending:true,
   tierSettings:[{tierKey:'general',styleKey:'mint'},{tierKey:'silver',activityBonusPoints:7},{},{}]}});
  const liveTiers=() => h.db.query(`SELECT style_key,activity_bonus_points FROM ${schema}.membership_tier_settings WHERE tier_key IN ('general','silver') ORDER BY tier_key`);
  expect((await liveTiers()).rows).toEqual([{style_key:'rose',activity_bonus_points:0},{style_key:tierSettings[1].styleKey,activity_bonus_points:tierSettings[1].activityBonusPoints}]);
  expect((await call('admin.bootstrap')).body.data.tierSettings).toEqual(staged.body.data.tierSettings);
  expect((await call('admin.member-tiers.save',{draftOnly:true,tierSettings:closedSettings})).status).toBe(409);
  expect((await h.db.query('select features from platform_private.tenants where id=$1',[first.id])).rows[0].features).toMatchObject({booking:true,membership:false});
  const activateMembership=()=>h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[first.id]);
  await h.db.query(`UPDATE ${schema}.membership_tier_settings SET style_key='midnight',updated_at=clock_timestamp() WHERE tier_key='general'`);
  await expect(activateMembership()).rejects.toThrow('PLATFORM_CONFLICT');
  expect((await liveTiers()).rows[0]).toMatchObject({style_key:'midnight'});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const currentOnConflict=(await call('admin.bootstrap')).body.data;
  expect(currentOnConflict).toMatchObject({tierSettingsConflict:true,tierSettings:[{styleKey:'midnight'},{},{},{}]});
  expect(currentOnConflict.features.membership).not.toBe(true);
  const reconfirmed=currentOnConflict.tierSettings.map(({label,updatedAt,...tier})=>({...tier,expectedUpdatedAt:updatedAt}));
  reconfirmed[0].styleKey='mint';
  reconfirmed[1].activityBonusPoints=7;
  const invalidSettings=reconfirmed.map((tier,i)=>i===1?{...tier,activityBonusPoints:51}:tier);
  expect((await call('admin.member-tiers.save',{draftOnly:true,tierSettings:invalidSettings})).status).toBe(400);
  expect((await call('admin.member-tiers.save',{draftOnly:true,tierSettings:reconfirmed})).body.data).toMatchObject({tierSettingsConflict:false});
  await activateMembership();
  expect((await liveTiers()).rows).toEqual([{style_key:'mint',activity_bonus_points:0},{style_key:tierSettings[1].styleKey,activity_bonus_points:7}]);
  expect((await call('admin.member-tiers.save',{draftOnly:true,tierSettings:closedSettings})).status).toBe(409);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false'),entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','false') where id=$1",[first.id]);
  const disabledTier=await call('admin.bootstrap');
  expect(disabledTier.body.data).toMatchObject({configurableFeatures:{membership:false},tierSettings:[]});
  expect(disabledTier.body.data).not.toHaveProperty('tierSettingsPending');
  expect((await call('admin.member-tiers.save',{draftOnly:true,tierSettings:reconfirmed})).status).toBe(403);
  expect((await h.db.query('select count(*)::integer as admin_count from '+schema+'.admins')).rows[0].admin_count).toBe(before);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('admin.bootstrap')).status).toBe(403);
 }finally{await h.db.close();}
});

test('root removal SQL internals have no API grants for existing or future merchants',async()=>{
 const h=await businessFixture();
 try{
  const actor='U'+'2'.repeat(32);
  const existing=await h.approve(actor,'native-removal-existing');
  for(const file of ['20261108020933_admin_self_member_card_removal.sql','20261109115000_booking_participant_individual_notes.sql','20261109123500_member_removal_scrub_participant_notes.sql','20261128214500_member_removal_booking_risk_cleanup.sql','20261128223000_member_removal_admin_activity_reset.sql','20261128234500_member_removal_skip_readonly_views.sql','20261205164557_allow_admin_member_card_removal.sql','20261212191500_root_native_member_removal.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const future=await h.approve(actor,'native-removal-future');
  for(const shop of [existing,future]){
   const schema='business_'+shop.id.replaceAll('-','');
   for(const signature of ['begin_member_removal(text,text,text)','member_removal_storage_paths(text,uuid)','finish_member_removal(text,uuid)']){
    const {rows}=await h.db.query(`select has_function_privilege('anon',$1,'execute') anon,
       has_function_privilege('authenticated',$1,'execute') authenticated,
       has_function_privilege('service_role',$1,'execute') service_role,
       has_function_privilege('service_role',$2,'execute') legacy
    `,[schema+'.root_internal_'+signature,schema+'.'+signature]);
    expect(rows[0]).toEqual({anon:false,authenticated:false,service_role:false,legacy:true});
   }
  }
 }finally{await h.db.close();}
});

test('native root removes only the selected merchant member card without revoking administrator access',async()=>{
 const deletedPaths=[];
 let storageUnavailable=true;
 const h=await businessFixture({
  lineProvider:async()=>{throw new Error('Member removal must not call LINE');},
  storage:{from:bucket=>({remove:async paths=>{
   deletedPaths.push({bucket,paths});
   if(storageUnavailable)return {error:new Error('isolated storage outage')};
   await h.db.query('delete from storage.objects where bucket_id=$1 and name=any($2::text[])',[bucket,paths]);
   return {error:null};
  }})},
 });
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const member='U'+'2'.repeat(32);
  const first=await h.approve(member,'native-member-removal-one',features);
  const second=await h.approve(member,'native-member-removal-two',features);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261108020933_admin_self_member_card_removal.sql','20261109115000_booking_participant_individual_notes.sql','20261109123500_member_removal_scrub_participant_notes.sql','20261128214500_member_removal_booking_risk_cleanup.sql','20261128223000_member_removal_admin_activity_reset.sql','20261128234500_member_removal_skip_readonly_views.sql','20261205164557_allow_admin_member_card_removal.sql','20261212191500_root_native_member_removal.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const schema=shop=>'business_'+shop.id.replaceAll('-','');
  const seed=(shop,code)=>h.db.query('insert into '+schema(shop)+".members(line_user_id,member_code,display_name,status) values($1,$2,'合成會員','active')",[member,code]);
  await seed(first,'REMOVAL-FIXTURE-A');
  await seed(second,'REMOVAL-FIXTURE-B');
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchange.status).toBe(200);
  const payload={action:'admin.member.remove',business,surface,workbenchSession:exchange.body.data.session,
   lineUserId:member,confirmMemberCode:'REMOVAL-FIXTURE-A',requestId:crypto.randomUUID()};
  const call=async extra=>{
   const r=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...payload,...extra})}));
   return {status:r.status,body:await r.json()};
  };
  const memberRows=async shop=>(await h.db.query('select member_code,status from '+schema(shop)+'.members where line_user_id=$1',[member])).rows;
  const adminRows=async shop=>(await h.db.query('select line_user_id,role,status from '+schema(shop)+'.admins where line_user_id=$1',[member])).rows;
  const oldAdmin=await adminRows(first);
  expect(oldAdmin).toEqual([{line_user_id:member,role:'admin',status:'active'}]);
  expect(await memberRows(first)).toEqual([{member_code:'REMOVAL-FIXTURE-A',status:'active'}]);
  expect(await memberRows(second)).toEqual([{member_code:'REMOVAL-FIXTURE-B',status:'active'}]);
  const wrong=await call({confirmMemberCode:'REMOVAL-FIXTURE-B'});
  expect(wrong.body).toMatchObject({ok:false,error:{code:'CONFIRMATION_MISMATCH'}});
  expect(await memberRows(first)).toEqual([{member_code:'REMOVAL-FIXTURE-A',status:'active'}]);
  const firstId=(await h.db.query('select id from '+schema(first)+'.members where line_user_id=$1',[member])).rows[0].id;
  // Even matching relative object names in another merchant must survive.
  const relative=firstId+'/synthetic.jpg';
  await h.db.query("insert into storage.objects(bucket_id,name)values('booking-receipts',$1),('booking-receipts',$2)",
    [first.id+'/'+relative,second.id+'/'+relative]);
  expect((await call({business:second.slug})).status).toBeGreaterThanOrEqual(400);
  expect((await call()).body).toMatchObject({ok:false,error:{code:'MEMBER_REMOVAL_PENDING'}});
  expect(await memberRows(first)).toEqual([{member_code:'REMOVAL-FIXTURE-A',status:'disabled'}]);
  expect(await adminRows(first)).toEqual(oldAdmin);
  expect(deletedPaths).toEqual([{bucket:'booking-receipts',paths:[first.id+'/'+relative]}]);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call()).status).toBe(403);
  expect(deletedPaths).toHaveLength(1);
  await h.db.query('update platform_private.super_admins set enabled=true where line_user_id=$1',[h.root]);
  storageUnavailable=false;
  const removed=await call();
  expect(removed.status,JSON.stringify({response:removed.body,sqlFixtureError:h.rpc.lastError?.message})).toBe(200);
  expect(removed.body.data.state).toBe('complete');
  expect(await memberRows(first)).toEqual([]);
  expect(await memberRows(second)).toEqual([{member_code:'REMOVAL-FIXTURE-B',status:'active'}]);
  expect(await adminRows(first)).toEqual(oldAdmin);
  expect((await h.db.query('select name from storage.objects')).rows).toEqual([{name:second.id+'/'+relative}]);
  expect((await h.db.query('select actor_role,actor_line_user_id from '+schema(first)+".audit_logs where action='MEMBER_REMOVAL_COMPLETE'")).rows)
   .toEqual([{actor_role:'platform-root',actor_line_user_id:h.root}]);
  await h.db.query('select '+schema(first)+".member_login_claim($1,$2,$3,$4,'login')",[member,'a'.repeat(64),'b'.repeat(64),Date.now()+10000]);
  await seed(first,'REMOVAL-FIXTURE-NEW');
  expect((await call()).body.data).toEqual({state:'complete',alreadyApplied:true});
  expect(await memberRows(first)).toEqual([{member_code:'REMOVAL-FIXTURE-NEW',status:'active'}]);
  expect(deletedPaths).toHaveLength(2);
 }finally{await h.db.close();}
});

test('native root confirms a fresh same-merchant pending booking without a merchant login',async()=>{
 const h=await businessFixture({lineProvider:async()=>{throw new Error('Confirmation must enqueue and not call LINE inline');}});
 try{
  await installRootSettingsFixture(h.db);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const read=file=>fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8');
  await h.db.exec(read('20261205164205_admin_confirmation_both_notices.sql').split('-- Retain existing event keys')[0]);
  await h.db.exec(read('20261213001500_root_native_booking_confirmation.sql'));
  await h.db.exec(read('20261124120000_frontdesk_configurable_rejection.sql').split('create or replace function platform_private.validate_frontdesk_rejection_settings')[0]);
  await h.db.exec(read('20261124233000_frontdesk_modification_review_and_rejection_reasons.sql').split('-- The existing reason IDs')[0]);
  await h.db.exec(read('20261213122500_root_native_booking_rejection.sql'));
  await h.db.exec(read('20261215070000_root_native_cancellation_review.sql'));
  const flags={membership:true,booking:true,points:false,events:false,calendar:false,integrations:false,testing:false,usage:false};
  const owner='U'+'2'.repeat(32);
  const first=await h.approve(owner,'native-booking-confirm-first',flags);
  const second=await h.approve(owner,'native-booking-confirm-second',flags);
  const schema=t=>'business_'+t.id.replaceAll('-','');
  const seed=async (tenant,suffix,memberChar='7')=>h.db.transaction(async tx=>{
   const s=schema(tenant), day=new Date(Date.now()+3*86400000).toISOString().slice(0,10);
   await tx.exec('set constraints all deferred');
   const member=(await tx.query(`insert into ${s}.members(line_user_id,display_name,member_code)
    values($1,'測試預約會員',$2) returning id`,['U'+memberChar.repeat(32),'BOOK-DIRECT-'+suffix])).rows[0].id;
   await tx.exec('insert into '+s+".booking_service_types(name) values('測試分類') on conflict do nothing");
   const service=(await tx.query(`insert into ${s}.booking_services(title,duration_minutes,is_active,created_by,service_type)
    values('測試預約服務',60,true,'fixture','測試分類') returning id`)).rows[0].id;
   const technician=(await tx.query(`insert into ${s}.booking_technicians(name,created_by,is_active)
    values($1,'fixture',true) returning id`,[suffix==='first'?'測試技師':'測試技師-'+suffix])).rows[0].id;
   const storeHours=(await tx.query("select duration_minutes from "+s+".booking_services where id='00000000-0000-4000-8000-000000000010'")).rows[0];
   const booking=(await tx.query(`insert into ${s}.bookings(request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
     values($1,$2,$3,$4,time '10:00',time '10:00'+$6::integer*interval '1 minute',$6,'pending',$5) returning id,to_jsonb(updated_at)#>>'{}' as version`,
     ['BOOK-root-review-'+suffix,service,member,day,technician,60+storeHours.duration_minutes])).rows[0];
   await tx.query(`insert into ${s}.booking_items
    (booking_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity,service_type)
    select $1,id,title,duration_minutes,price_amount,1,service_type from ${s}.booking_services where id=$2 or id='00000000-0000-4000-8000-000000000010'`,[booking.id,service]);
   return booking;
  });
  const subject=await seed(first,'first'), other=await seed(second,'second'), business=first.slug,surface='admin';
  await h.db.exec('alter table '+schema(first)+'.bookings add column if not exists cancellation_requested_at timestamptz, '+
    'add column if not exists cancellation_reviewed_at timestamptz, '+
   ['rejection_reason','rejection_reason_id','rejection_reason_label','rejection_member_description']
     .map(name=>'add column if not exists '+name+' text').join(', '));
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=async(extra={})=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({action:'admin.booking.status.update',status:'confirmed',bookingId:subject.id,
      expectedUpdatedAt:subject.version,business,surface,workbenchSession:exchange.body.data.session,...extra})}));
   return {status:response.status,body:await response.json()};
  };
  const queue=(extra={})=>call({action:'admin.booking.pending-confirmations',status:undefined,
   bookingId:undefined,expectedUpdatedAt:undefined,...extra});
  // Each real RPC starts its own transaction. Keep the 16 writes in the
  // same minute regardless of runner speed, then exercise the next bucket.
  // Only the bucket clock in this disposable PGlite instance is replaced.
  const rateSql=(await h.db.query(
   "select pg_get_functiondef('public.consume_api_rate_limit(text,boolean,integer,integer,integer)'::regprocedure) as source"
  )).rows[0].source;
  const bucketClock="date_trunc('minute', now())";
  expect(rateSql.split(bucketClock)).toHaveLength(2);
  await h.db.query("select set_config('fixture.booking_clock',(date_trunc('minute',now())+interval '59.999 seconds')::text,false)");
  await h.db.exec(rateSql.replace(bucketClock,"date_trunc('minute', current_setting('fixture.booking_clock')::timestamptz)"));
  const before=await queue();
  expect(before.status,JSON.stringify({before,sql:h.rpc.lastError?.message})).toBe(200);
  expect(before.body.data.bookings).toMatchObject([{
   bookingId:subject.id,rejectionEligible:true,memberDisplayName:'測試預約會員',status:'pending',technicianName:'測試技師',
   items:[{serviceTitle:'測試預約服務',quantity:1}],
  }]);
  expect(before.body.data.bookings[0]).not.toHaveProperty('memberId');
  expect((await queue({business:second.slug})).status).toBe(401);
  expect((await call({adminNote:'原備註',actorLineUserId:owner})).status).toBe(400);
  expect((await call({status:'rejected'})).body.error.code).toBe('BOOKING_REJECTION_REASON_REQUIRED');
  expect((await call({expectedUpdatedAt:'2000-01-01T00:00:00Z'})).body.error.code).toBe('BOOKING_CONFLICT');
  const setCancel=async value=>(await h.db.query('update '+schema(first)+
   ".bookings set cancellation_requested_at=$2,cancellation_requested_by=case when $2::timestamptz is null then null else $3 end,"+
   "cancellation_source_status=case when $2::timestamptz is null then null else 'pending' end where id=$1 returning to_jsonb(updated_at)#>>'{}' as version",[subject.id,value,'U'+'7'.repeat(32)])).rows[0];
  const pendingCancel=await setCancel(new Date().toISOString());
  expect((await queue()).body.data.bookings[0]).toMatchObject({cancellationRequestedAt:expect.any(String)});
  expect((await call({expectedUpdatedAt:pendingCancel.version})).body.error.code).toBe('BOOKING_CANCELLATION_PENDING');
  const reopened=(await h.db.query('update '+schema(first)+
    ".bookings set cancellation_requested_at=null,cancellation_requested_by=null,cancellation_source_status=null,"+
    "cancellation_reviewed_at=now(),cancellation_reviewed_by=$2,cancellation_decision='rejected' "+
    "where id=$1 returning to_jsonb(updated_at)#>>'{}' as version",[subject.id,owner])).rows[0];
  const saved=await call({expectedUpdatedAt:reopened.version,adminNote:'確認測試'});
  expect(saved.status,JSON.stringify({response:saved.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect((await h.db.query(`select status,confirmed_by from ${schema(first)}.bookings where id=$1`,[subject.id])).rows)
   .toEqual([{status:'confirmed',confirmed_by:h.root}]);
  expect((await call({bookingId:other.id,expectedUpdatedAt:other.version})).status).toBe(404);
  expect((await call({business:second.slug,bookingId:other.id,expectedUpdatedAt:other.version})).status).toBe(401);
  expect((await call()).status).toBe(409);
  expect((await queue()).body.data.bookings).toEqual([]);
  const reason={id:'custom_11111111-1111-4111-8111-111111111111',enabled:true,
    label:'暫時無法安排',memberDescription:'請另選可預約時間。',requiresConflictTime:false,hasVacationTechnicians:false};
  await h.db.query("update platform_private.tenants set module_line=module_line || $2::jsonb where id=$1",
    [first.id,JSON.stringify({booking:{frontdesk:{rejectionSettings:{reasons:[reason]}}}})]);
  const legacyNotice=read('20261120223000_booking_rejection_reason_notices.sql');
  // Install the original deferred augmentation plus its real custom-reason patch.
  // The reduced booking fixture does not include the unrelated admin/frontdesk review migrations.
  await h.db.exec(legacyNotice.slice(legacyNotice.indexOf('create or replace function platform_private.append_booking_rejection_notice()'),
   legacyNotice.indexOf('-- Every newly provisioned')));
  const noticePatch=read('20261124120000_frontdesk_configurable_rejection.sql');
  await h.db.exec(noticePatch.slice(noticePatch.indexOf('do $patch_rejection_notification$'),
   noticePatch.indexOf('-- The only new write route')));
  await h.db.query('select platform_private.install_booking_rejection($1)',[schema(first)]);
  const rejectedSubject=await seed(first,'rejection','8');
  const reject=(extra={})=>call({status:'rejected',bookingId:rejectedSubject.id,
    expectedUpdatedAt:rejectedSubject.version,adminNote:'拒絕測試',rejectionReason:reason.id,...extra});
  const modification=await seed(first,'modification','9');
  await h.db.query(`insert into ${schema(first)}.booking_audit_events
    (actor_line_user_id,actor_role,action,target_type,target_id,result,metadata)
    values($1,'member','BOOKING_UPDATED','booking',$2,'success','{}')`,
    ['U'+'9'.repeat(32),modification.id]);
  const scopedQueue=(await queue()).body.data;
  expect(scopedQueue.rejectionReasons).toEqual([{id:reason.id,label:reason.label}]);
  expect(scopedQueue.bookings).toEqual(expect.arrayContaining([
    expect.objectContaining({bookingId:rejectedSubject.id,rejectionEligible:true}),
    expect.objectContaining({bookingId:modification.id,rejectionEligible:false}),
  ]));
  expect((await reject({business:second.slug})).status).toBe(401);
  expect((await reject({bookingId:other.id,expectedUpdatedAt:other.version})).status).toBe(404);
  expect((await reject({expectedUpdatedAt:'2000-01-01T00:00:00Z'})).body.error.code).toBe('BOOKING_CONFLICT');
  expect((await reject({rejectionReason:'unrecorded_phone_booking'})).body.error.code).toBe('BOOKING_REJECTION_REASON_REQUIRED');
  expect((await reject({rejectionReason:'technician_leave'})).body.error.code).toBe('BOOKING_REJECTION_REASON_REQUIRED');
  expect((await reject({rejectionReasonLabel:'未授權的標籤'})).status).toBe(400);
  const cancelVersion=(await h.db.query(`update ${schema(first)}.bookings set cancellation_requested_at=clock_timestamp(),
    cancellation_requested_by=$2,cancellation_source_status='pending' where id=$1 returning to_jsonb(updated_at)#>>'{}' as version`,
    [rejectedSubject.id,'U'+'8'.repeat(32)])).rows[0].version;
  expect((await reject({expectedUpdatedAt:cancelVersion})).body.error.code).toBe('BOOKING_CANCELLATION_PENDING');
  const actionableVersion=(await h.db.query(`update ${schema(first)}.bookings set cancellation_requested_at=null,
    cancellation_requested_by=null,cancellation_source_status=null,cancellation_reviewed_at=clock_timestamp(),
    cancellation_reviewed_by=$2,cancellation_decision='rejected' where id=$1 returning to_jsonb(updated_at)#>>'{}' as version`,
    [rejectedSubject.id,owner])).rows[0].version;
  const rejected=await reject({expectedUpdatedAt:actionableVersion});
  expect(rejected.status,JSON.stringify({body:rejected.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect((await h.db.query(`select status,rejected_by,rejection_reason_id,rejection_reason_label,rejection_member_description
    from ${schema(first)}.bookings where id=$1`,[rejectedSubject.id])).rows).toEqual([{
    status:'rejected',rejected_by:h.root,rejection_reason_id:reason.id,rejection_reason_label:reason.label,
    rejection_member_description:reason.memberDescription,
  }]);
  expect((await reject({expectedUpdatedAt:actionableVersion})).status).toBe(409);
  const rejectAcl=(await h.db.query("select has_function_privilege('service_role','platform_private.root_ordinary_booking_reasons(jsonb)','execute') as helper,"+
    "has_function_privilege('authenticated','public.platform_root_native_booking_reject(text,text,uuid,timestamptz,text,text)','execute') as member")).rows[0];
  expect(rejectAcl).toEqual({helper:false,member:false});
  expect((await h.db.query(`select actor_line_user_id,metadata from ${schema(first)}.booking_audit_events
    where target_id=$1 and action='BOOKING_REJECTED'`,[rejectedSubject.id])).rows)
   .toEqual([{actor_line_user_id:h.root,metadata:{previousStatus:'pending',rejectionReason:reason.id}}]);
  const rejectNotices=(await h.db.query(`select recipient,status,message_text from ${schema(first)}.notice_outbox
    where booking_id=$1 and channel='member' AND event_key like '%:rejected:%'`,[rejectedSubject.id])).rows;
  expect(rejectNotices).toHaveLength(1);
  expect(rejectNotices[0]).toMatchObject({recipient:'U'+'8'.repeat(32),status:'pending',
    message_text:expect.stringContaining(reason.memberDescription)});
  expect((await queue()).body.data.bookings.map(b=>b.bookingId)).toEqual([modification.id]);
  expect((await reject({expectedUpdatedAt:actionableVersion})).body.error.code).toBe('RATE_LIMITED');
  await h.db.query("select set_config('fixture.booking_clock',(current_setting('fixture.booking_clock')::timestamptz+interval '1 millisecond')::text,false)");
  expect((await reject({expectedUpdatedAt:actionableVersion})).body.error.code).toBe('BOOKING_CONFLICT');
  // The same principal is admitted in the new minute, but the stale
  // booking remains rejected and the previous counter is unchanged.
  expect((await h.db.query(`select a.request_count as previous, b.request_count as current
   from public.api_rate_limits a join public.api_rate_limits b using (principal_hash,bucket_type)
   where a.bucket_type='write' and a.request_count=16
     and b.bucket_at=a.bucket_at+interval '1 minute'`)).rows).toEqual([{previous:16,current:1}]);
  await h.db.exec(rateSql);
  // Reset only the isolated fixture budget for separate policy checks.
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const modificationDecision=await reject({bookingId:modification.id,expectedUpdatedAt:modification.version});
  expect(modificationDecision.body).toMatchObject({ok:false,error:{code:'BOOKING_MODIFICATION_REVIEW_REQUIRED'}});
  expect(modificationDecision.status).toBe(409);
  expect((await h.db.query(`select status,rejection_reason_id from ${schema(first)}.bookings where id=$1`,
    [modification.id])).rows).toEqual([{status:'pending',rejection_reason_id:null}]);
  expect((await h.db.query(`select 1 from ${schema(first)}.notice_outbox
    where booking_id=$1 and event_key like '%:rejected:%'`,[modification.id])).rows).toEqual([]);
  const retained=await seed(first,'retained','6');
  const requestCancel=async (tenant,id,status,member)=> (await h.db.query(`update ${schema(tenant)}.bookings
   set cancellation_requested_at=clock_timestamp(),cancellation_requested_by=$2,cancellation_source_status=$3,
      cancellation_reviewed_at=null,cancellation_reviewed_by=null,cancellation_decision=null
   where id=$1 returning to_jsonb(updated_at)#>>'{}' as version`,[id,member,status])).rows[0].version;
  const subjectCancel=await requestCancel(first,subject.id,'confirmed','U'+'7'.repeat(32));
  const retainedCancel=await requestCancel(first,retained.id,'pending','U'+'6'.repeat(32));
  const otherCancel=await requestCancel(second,other.id,'pending','U'+'7'.repeat(32));
  const cancellations=extra=>call({action:'admin.booking.cancellation.queue',status:undefined,bookingId:undefined,expectedUpdatedAt:undefined,...extra});
  const decide=(bookingId,expectedUpdatedAt,decision,extra={})=>call({action:'admin.booking.cancellation.review',status:undefined,
   bookingId,expectedUpdatedAt,decision,...extra});
  const queueResult=await cancellations();
  expect(queueResult.status,JSON.stringify({body:queueResult.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect(queueResult.body.data.requests.map(r=>r.bookingId)).toEqual([subject.id,retained.id]);
  expect(queueResult.body.data.requests[0]).not.toHaveProperty('phone');
  expect((await cancellations({business:second.slug})).status).toBe(401);
  // Retired approvals fail before record lookup, so neither cross-tenant ID
  // probing nor stale, repeated or otherwise valid legacy approvals can mutate.
  const beforeRows=await h.db.query(`select id,status,cancellation_requested_at,cancellation_requested_by,
    cancellation_source_status,cancellation_reviewed_at,cancellation_reviewed_by,cancellation_decision
    from ${schema(first)}.bookings where id in ($1,$2) order by id`,[subject.id,retained.id]);
  const beforeNotices=await h.db.query(`select id,status,event_key from ${schema(first)}.notice_outbox
    where booking_id in ($1,$2) order by id`,[subject.id,retained.id]);
  for(const result of [
    await decide(other.id,otherCancel,'approved'),
    await decide(subject.id,'2000-01-01T00:00:00Z','approved'),
    await decide(subject.id,subjectCancel,'approved'),
    await decide(subject.id,subjectCancel,'approved'),
    await decide(retained.id,retainedCancel,'rejected'),
  ]){
    expect(result.status).toBe(410);
    expect(result.body.error.code).toBe('CANCELLATION_APPROVAL_RETIRED');
  }
  expect((await decide(other.id,otherCancel,'approved',{business:second.slug})).status).toBe(401);
  expect((await decide(subject.id,'invalid','approved')).status).toBe(409);
  expect((await cancellations()).body.data.requests.map(r=>r.bookingId)).toEqual([subject.id,retained.id]);
  expect((await h.db.query(`select id,status,cancellation_requested_at,cancellation_requested_by,
    cancellation_source_status,cancellation_reviewed_at,cancellation_reviewed_by,cancellation_decision
    from ${schema(first)}.bookings where id in ($1,$2) order by id`,[subject.id,retained.id])).rows).toEqual(beforeRows.rows);
  expect((await h.db.query(`select id,status,event_key from ${schema(first)}.notice_outbox
    where booking_id in ($1,$2) order by id`,[subject.id,retained.id])).rows).toEqual(beforeNotices.rows);
  expect((await h.db.query(`select actor_line_user_id,action,metadata from ${schema(first)}.booking_audit_events
   where target_id in ($1,$2) and action in ('BOOKING_CANCELLATION_APPROVED','BOOKING_CANCELLATION_REJECTED')`,[subject.id,retained.id])).rows)
   .toEqual([]);
  expect((await h.db.query("select has_function_privilege('authenticated','public.platform_root_native_cancellation_review(text,text,uuid,timestamptz,text)','execute') as allowed")).rows)
   .toEqual([{allowed:false}]);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{booking}','false') where id=$1",[first.id]);
  expect((await queue()).body.error.code).toBe('PLATFORM_FEATURE_DISABLED');
  expect((await call()).body.error.code).toBe('PLATFORM_FEATURE_DISABLED');
  expect((await reject()).body.error.code).toBe('PLATFORM_FEATURE_DISABLED');
  expect((await h.db.query('select actor_line_user_id,actor_role,metadata from '+schema(first)+
    ".booking_audit_events where target_id=$1 and action='BOOKING_CONFIRMED'",[subject.id])).rows)
   .toEqual([{actor_line_user_id:h.root,actor_role:'admin',metadata:{previousStatus:'pending',source:'management-confirmation'}}]);
  const acl=(await h.db.query("select has_function_privilege('service_role','platform_private.confirm_authorized_merchant_booking(text,text,uuid,timestamptz,text,timestamptz)','execute') as service,"+
   "has_function_privilege('authenticated','public.platform_root_native_booking_confirm(text,text,uuid,timestamptz,text)','execute') as member")).rows[0];
  expect(acl).toEqual({service:false,member:false});
  expect((await h.db.query(`select status from ${schema(second)}.bookings where id=$1`,[other.id])).rows).toEqual([{status:'pending'}]);
 }finally{await h.db.close();}
});

async function openRootPending(page, {onRead, onConfirm, onDayCopy, onLeaveCalendar, onCancellation, onStatusRecords, onRecordDetail, onFrontdeskPublic, onTechnicians, onServiceItems, onEditList, onRegistration, recordMembers, onCompletion, onNoShow, onNoShowRestore, onDirectCancel, onBenefitsList, onBenefitsUpdate, onCorrection, onRisk, onSnapshot, catalog, resources, pricePublishing = false, featureOverrides = {}, failRisk = false, rejectTest = false, bookingSummary = null, syncRevision = null, relayRevision = null, onRelayRooms = null, shop = 'native-booking-confirm-ui'} = {}) {
 const reason={id:'custom_11111111-1111-4111-8111-111111111111',label:'暫時無法安排'};
 const calls=[], id='70000000-0000-4000-8000-000000000021', updatedAt='2099-01-01T00:00:00.000Z';
 const modifiedId='70000000-0000-4000-8000-000000000022';
 const features={booking:true,membership:true,events:false,points:false,calendar:false,...featureOverrides};
 let confirmed=false;
 await page.setViewportSize({width:320,height:740});
 await page.addInitScript(business=>{
  sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
   business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
  }));
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',productizedAdmin:true,pricePublishing,
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'測試商家',features});
  if(b.action==='frontdesk.public'){
   expect(new URL(r.request().url()).pathname).toBe('/functions/v1/frontdesk-api');
   expect(b).toEqual({action:'frontdesk.public',business:shop,includeCopyRoute:true});
   const projection=await onFrontdeskPublic?.();
   return ok({business:shop,frontdesk:{enabled:true,loginChannelId:'2010791619',liffId:'2010791619-rootfixture'},appendFrontdeskCopyLink:true,frontdeskCopyRoute:'https://liff.line.me/2010791619-rootfixture?business='+shop,...projection});
  }
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  if(recordMembers&&b.action==='admin.member-records.list'){
   const member=recordMembers.find(m=>m.lineUserId===b.lineUserId);
   expect(member).toBeTruthy();
   return ok({member,records:{},counts:{}});
  }
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'測試商家'},
   role:'總管理員',features,...(syncRevision?{syncRevision:syncRevision()}:{}),...(relayRevision?{relayDeliveryRevision:relayRevision()}:{}),...(bookingSummary?{bookingSummary:bookingSummary({confirmed})}:{}),memberPage:{page:1,pageSize:100,total:recordMembers?.length||0,totalPages:1},stats:{},members:recordMembers?.map(({memberId,...row})=>row)||[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.booking.technician-leave.calendar'&&onLeaveCalendar)return onLeaveCalendar({r,ok,body:b,shop});
  if(b.action==='admin.booking.relay.sent-rooms'&&onRelayRooms)return onRelayRooms({r,ok,body:b});
  if(b.action==='admin.sync.status'&&relayRevision)return ok({revision:syncRevision?.()||'native',relayDeliveryRevision:relayRevision()});
  if(b.action==='platform.native-line.get')return ok({authorization:'platform-root',permissions:{memberLineSettings:true},
   tenant:{slug:shop,name:'測試商家',features,version:1,status:'active',expired:false}});
  if(b.action==='admin.booking.manage.bootstrap')return ok({settings:{},services:[],serviceTypes:[],pointCards:[],...catalog});
  if(b.action==='admin.booking.resources.bootstrap')return ok({settings:{},technicians:[],...resources});
  if(b.action==='admin.booking.status.no-show'&&onNoShow)return onNoShow({r,ok,body:b,shop});
  if(b.action==='admin.booking.status.no-show-restore'&&onNoShowRestore)return onNoShowRestore({r,ok,body:b,shop});
  if(b.action==="admin.booking.status.cancel"&&onDirectCancel)return onDirectCancel({r,ok,body:b,shop});
  if(b.action==='admin.booking.benefits.list'&&onBenefitsList)return onBenefitsList({r,ok,body:b,shop});
  if(b.action==='admin.booking.benefits.update'&&onBenefitsUpdate)return onBenefitsUpdate({r,ok,body:b,shop});
  if(b.action.startsWith('admin.booking.completed.')&&onCorrection)return onCorrection({r,ok,body:b,shop});
  if(b.action==='admin.booking.risk.get'&&onRisk)return onRisk({r,ok,body:b,shop});
  if(b.action==='admin.booking.risk.get'&&failRisk)return r.abort();
  if(b.action==='admin.booking.risk.get')return ok({policy:{enabled:false}});
  if(b.action==='admin.booking.record.detail'&&onRecordDetail)return onRecordDetail({r,ok,body:b,shop});
  if(b.action==='admin.booking.status.records'&&onStatusRecords)return onStatusRecords({r,ok,body:b,shop});
  if(b.action.startsWith('admin.booking.cancellation.')&&onCancellation)return onCancellation({r,ok,body:b,shop});
  if((b.action.startsWith('admin.booking.phone.')||b.action.startsWith('admin.booking.proxy.'))&&onRegistration){
   expect(new URL(r.request().url()).pathname).toBe('/functions/v1/platform-api');
   return onRegistration({r,ok,body:b,shop});
  }
  if(b.action.startsWith('admin.booking.receipt.')&&onSnapshot){
   expect(new URL(r.request().url()).pathname).toBe('/functions/v1/platform-api');
   return onSnapshot({r,ok,body:b,shop});
  }
  if(b.action.startsWith('admin.booking.status.complete')&&onCompletion)return onCompletion({r,ok,body:b,shop});
  if(b.action==='admin.booking.participants.edit-list'&&onEditList)return onEditList({r,ok,body:b,shop,id,updatedAt});
  if(b.action.startsWith('admin.booking.participants.technicians.')&&onTechnicians)return onTechnicians({r,ok,body:b,shop,id});
  if(b.action.startsWith('admin.booking.participants.items.')&&onServiceItems)return onServiceItems({r,ok,body:b,shop,id});
  if(b.action==='admin.booking.calendar.day-copy'&&onDayCopy)return onDayCopy({r,ok,body:b,shop});
  if(b.action==='admin.booking.pending-confirmations'){
  const changed={bookingId:modifiedId,bookingDate:'2099-01-15',startTime:'12:00:00',endTime:'13:00:00',
    status:'pending',updatedAt,memberDisplayName:'合成改約人',partySize:1,rejectionEligible:false};
   const extra=rejectTest?[changed]:[];
   const rows=confirmed?extra:[{
   bookingId:id,bookingDate:'2099-01-15',startTime:'10:00:00',endTime:'11:00:00',status:'pending',updatedAt,
   rejectionEligible:true,memberDisplayName:'合成預約人',contactSurname:'測試',contactSalutation:'mr',partySize:1,technicianName:'合成技師',
   items:[{serviceTitle:'合成服務項目',quantity:1}],
   },...extra];
   return onRead ? onRead({r,ok,rows}) : ok({bookings:rows,rejectionReasons:rejectTest?[reason]:[]});
  }
  if(b.action==='admin.booking.status.update'){
   if(onConfirm)return onConfirm({r,ok,id});
   expect(b).toEqual({action:b.action,business:shop,surface:'admin',workbenchSession:'d'.repeat(64),
    bookingId:id,expectedUpdatedAt:updatedAt,status:rejectTest?'rejected':'confirmed',adminNote:'處理測試',...(rejectTest?{rejectionReason:reason.id}:{})});
   confirmed=true;
   return ok({booking:{bookingId:id,status:rejectTest?'rejected':'confirmed'}});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.evaluate(()=>{document.documentElement.style.fontSize='125%';});
 const queueTab=page.locator('#bookingAdminQueueSubtab');
 if(recordMembers)return {queueTab,calls};
 await page.locator('#bookingTab').click();
 await expect(queueTab).toBeVisible();
 await expect(queueTab).toHaveAttribute('aria-selected','false');
 await expect(page.locator('#bookingAdminQueuePanel')).toBeHidden();
 const queueReads=()=>calls.filter(x=>x.action==='admin.booking.pending-confirmations');
 expect(queueReads()).toHaveLength(0);
 const card=page.locator('[data-booking-id="'+id+'"]');
 const refresh=page.locator('[data-booking-filter=pending]');
 const count=page.locator('#bookingAdminQueueSubtabCount');
 return {queueTab,calls,card,queueReads,refresh,count,reason,modifiedId};
}

test('AC452-05/06/07/08/09: native root shares the technician editor with the selected business only',async({page})=>{
 const shop='native-shift-calendar',technicianId='70000000-0000-4000-8000-000000000452';
 const technicians=[{technicianId,name:'合成早班技師',gender:'male',allowedServiceIds:[],isActive:true,sortOrder:1,updatedAt:'2026-12-31T01:00:00Z'}];
 await page.route('https://**',route=>route.abort());
 await openRootPending(page,{shop,featureOverrides:{technician:true},resources:{technicians}});
 const saved=[],shifts=[{startTime:'09:00',endTime:'19:00'}];
 const policy={enabled:true,restrictWindows:false,windows:[],maxMonths:1,quotas:[],shiftQuotas:[{...shifts[0],maxPeople:2}]};
 const schedule={workStartTime:'09:00',workEndTime:'19:00',earlyBookingMinutes:30,bookingBufferMinutes:10,maxEndOverrunMinutes:15};
 const data={technicianId,version:'d'.repeat(64),schedule,vacations:[],canEditParameters:true,
   canGrantTemporaryEdit:true,temporaryEditOpen:false,temporaryEditVersion:5};
 await page.route('https://fixture.supabase.co/functions/v1/platform-api',async route=>{
  const body=route.request().postDataJSON();
  if(!body.action.startsWith('platform.technician.'))return route.fallback();
  expect(body).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(body).not.toHaveProperty('idToken');
  const ok=data=>route.fulfill({headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(body.action==='platform.technician.get')return ok({canReview:true,technicians:[],applications:[]});
  if(body.action==='platform.technician.leave-policy.get')return ok({version:1,canSave:true,shifts,policy});
  expect(body.technicianId).toBe(technicianId);
  if(body.action==='platform.technician.availability.get')return ok(data);
  expect(body.expectedVersion).toBe(data.version);
  if(body.action==='platform.technician.availability.parameters.save'){
   expect(body).toMatchObject({earlyBookingMinutes:30,bookingBufferMinutes:20,maxEndOverrunMinutes:15});
   expect(body).not.toHaveProperty('workStartTime');
   data.version='e'.repeat(64);data.schedule.bookingBufferMinutes=body.bookingBufferMinutes;
  }else{
   expect(body.action).toBe('platform.technician.availability.vacation.grant');
   expect(body.temporaryEditVersion).toBe(5);
   data.temporaryEditOpen=true;data.temporaryEditVersion++;
  }
  saved.push(body.action);
  return ok(data);
 });
 await page.locator('#technicianTab').click();
 await page.locator('#bookingAdminTechniciansSubtab').click();
 const leave=page.locator('[data-technician-leave-policy]');
 await leave.locator('summary').click();
 await expect(leave.getByRole('combobox',{name:'上班時段'})).toHaveValue('09:00|19:00');
 await expect(leave.getByLabel('最多可休假人數')).toHaveValue('2');
 await page.locator('#bookingAdminTechnicianList').getByRole('button',{name:/修改技師 合成早班技師/}).click();
 const panel=page.locator('#bookingAdminTechnicianAvailability');
 await panel.locator(':scope > summary').click();
 await expect(panel.getByLabel('上班開始')).toHaveValue('09:00');
 await expect(panel.locator('[name=earlyBookingMinutes]')).toHaveValue('30');
 await panel.locator('[name=bookingBufferMinutes]').fill('20');
 await panel.getByRole('button',{name:'儲存預約參數'}).click();
 await expect(panel.locator('[data-status]')).toHaveText('已儲存預約參數。');
 await panel.getByRole('button',{name:'開放臨時改假'}).click();
 await expect(panel.getByRole('button',{name:'已開放臨時改假'})).toBeDisabled();
 expect(saved).toEqual(['platform.technician.availability.parameters.save','platform.technician.availability.vacation.grant']);
 expect(await page.evaluate(()=>window.testMerchantLiffUsed)).toBeUndefined();
});

test('AC-RELAY-ROOT-ROOMS-003: root compact records retain successful history after forwarding stops; authorization loss clears labels',async({page})=>{
 const createdId='70000000-0000-4000-8000-000000000021',cancelledId='70000000-0000-4000-8000-000000000036';
 const anotherId='70000000-0000-4000-8000-000000000022';
 let marker='relay-1';
 const {queueTab,calls}=await openRootPending(page,{rejectTest:true,syncRevision:()=> 'native-1',relayRevision:()=>marker,
  onRelayRooms:({ok,body})=>ok({revision:marker,rooms:body.bookingIds.includes(createdId)?{
   [createdId]:{created:['收件 A','超長聊天室名稱'.repeat(10)],cancelled:['不應顯示的取消']},
  }:{[cancelledId]:{created:['不應顯示的新預約'],cancelled:['已取消 A','已取消 B']}},
  receipts:body.bookingIds.includes(createdId)?{
    [createdId]:{created:[{name:'收件 A',sentAt:'2026-12-23T01:02:15Z'},{name:'超長聊天室名稱'.repeat(10),sentAt:null}],cancelled:[{name:'不應顯示的取消',sentAt:'2026-12-23T02:04:10Z'}]},
  }:{[cancelledId]:{created:[{name:'不應顯示的新預約',sentAt:'2026-12-23T01:02:15Z'}],cancelled:[
   {name:'已取消 A',sentAt:'2026-12-23T01:03:10Z'},{name:'已取消 B',sentAt:'2026-12-23T16:03:55Z'}]}}}),
  onCancellation:({ok})=>ok({cancellationMode:'direct',records:[{bookingId:cancelledId,updatedAt:'2099-01-08T02:00:00Z',status:'cancelled',memberDisplayName:'合成取消人'}]}),
 });
 const relayCalls=()=>calls.filter(c=>c.action==='admin.booking.relay.sent-rooms');
 await queueTab.click();
 const queue=page.locator('#bookingAdminQueue');
 const card=queue.locator('[data-booking-id="'+createdId+'"]');
 const label=card.locator('summary .booking-relay-sent-rooms');
 await expect(label).toContainText('已轉傳：收件 A');
 await expect(label).toContainText('2026-12-23 09:02:15');
 await expect(label).toContainText('時間未記錄');
 await expect(label).not.toContainText('10:04:10');
 await expect(label).not.toContainText('取消');
 await expect(queue.locator('[data-booking-id="'+anotherId+'"] .booking-relay-sent-rooms')).toHaveCount(0);
 expect(relayCalls()).toHaveLength(1);
 expect(relayCalls()[0].bookingIds.sort()).toEqual([createdId,anotherId].sort());
 for(const width of [320,390,768,1280]){
  await page.setViewportSize({width,height:844});
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  await expect(label).toContainText('2026-12-23 09:02:15');
  await expect(label.locator('time')).toHaveAttribute('datetime','2026-12-23T01:02:15.000Z');
 }
 await page.evaluate(()=>window.NativeBookingRelayRooms.refresh());
 expect(relayCalls()).toHaveLength(1);
 await page.locator('#bookingCancelledFilter').click();
 const cancellation=page.locator('#bookingCancellationReviewList [data-booking-id="'+cancelledId+'"]');
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).toContainText('已轉傳：已取消 A');
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).toContainText('2026-12-23 09:03:10');
 // AC-895-R5: cancellation receipts keep each room's independent Taiwan date, including rollover.
 const cancelledRooms=cancellation.locator('summary .booking-relay-sent-rooms');
 await expect(cancelledRooms).toContainText('已取消 B');
 await expect(cancelledRooms.locator('time')).toHaveText(['2026-12-23 09:03:10','2026-12-24 00:03:55']);
 await expect(cancelledRooms.locator('time').last()).toHaveAttribute('datetime','2026-12-23T16:03:55.000Z');
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).not.toContainText('09:02:15');
 await expect(cancellation).not.toContainText('不應顯示的新預約');
 expect(relayCalls()).toHaveLength(2);
 // Disabled forwarding retains a historical marker for sent receipts.
 marker='relay-historical-off';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>relayCalls().length).toBe(3);
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).toContainText('已轉傳：已取消 A');
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).toContainText('2026-12-23 09:03:10');
 expect(relayCalls()).toHaveLength(3);
 await page.evaluate(()=>window.NativeBookingRelayRooms.refresh());
 expect(relayCalls()).toHaveLength(3);
 // No marker means absent successful history or revoked scope, not just off.
 marker=null;
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(cancellation.locator('summary .booking-relay-sent-rooms')).toHaveCount(0);
 await expect(page.locator('.booking-relay-sent-rooms')).toHaveCount(0);
 expect(relayCalls()).toHaveLength(3);
});

test('AC-RELAY-ROOT-ROOMS-004: each root historical status and date summary reuses the successful-event room projection',async({page})=>{
 const id='70000000-0000-4000-8000-000000000036';
 const row={bookingId:id,updatedAt:'2099-01-08T02:00:00Z',bookingDate:'2099-01-15',startTime:'10:00',endTime:'10:30',memberDisplayName:'合成名單',partySize:1};
 let marker='relay-1',created=['A'],receipts;
 const {queueTab,calls}=await openRootPending(page,{syncRevision:()=> 'native-1',relayRevision:()=>marker,
  onRelayRooms:({ok,body})=>ok({revision:marker,rooms:body.bookingIds.includes(id)?{[id]:{created,cancelled:['取消 B']}}:{},...(receipts?{receipts}:{} )}),
  onStatusRecords:({ok,body})=>ok({bookings:[{...row,status:body.view==='all'?'cancelled':body.view}]}),
  onEditList:({ok})=>ok({bookings:[{...row,status:'confirmed'}],groups:{}}),
 });
 await queueTab.click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 const label=card.locator('summary .booking-relay-sent-rooms');
 for(const filter of ['confirmed','completed','no_show','all']){
  await page.locator('[data-booking-filter="'+filter+'"]').click();
  await expect(label).toHaveText(filter==='all'?'已轉傳：取消 B':'已轉傳：A');
 }
 await openRootCalendarDate(page,'2099-01-15');
 await expect(label).toHaveText('已轉傳：A');
 const readsBefore=calls.filter(c=>c.action==='admin.booking.relay.sent-rooms').length;
 created=['A','新增 C'];marker='relay-2';
 receipts={[id]:{created:[{name:'A',sentAt:'2026-12-23T01:02:15Z'},{name:'新增 C',sentAt:'2026-12-23T01:03:10Z'}]}};
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(label).toContainText('已轉傳：A');
 await expect(label).toContainText('新增 C');
 await expect(label).toContainText('2026-12-23 09:03:10');
 expect(calls.filter(c=>c.action==='admin.booking.relay.sent-rooms').length).toBe(readsBefore+1);
});

test('AC-OP-GRANT-SYNC-004 native merchant workbench revalidates on reconnection without opening a new session',async({page})=>{
 const {calls}=await openRootPending(page);
 const count=()=>calls.filter(c=>c.action==='admin.bootstrap').length;
 const before=count();
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(count).toBe(before+1);
 expect(calls.filter(c=>c.action==='admin.bootstrap').every(c=>c.business==='native-booking-confirm-ui'&&
  c.workbenchSession==='d'.repeat(64)&&c.idToken===undefined)).toBe(true);
 await expect(page.locator('#adminView')).toBeVisible();
});

// Shared production UI with independent, isolated transports for each role.
for (const width of [390,1280]) test('AC-QUEUE-PARITY '+width+': same merchant general-booking entry exposes the same visible controls',async({page,context})=>{
 const {startFixture,fixture}=require('./admin-fixture.cjs');
 const ordinaryHost=await startFixture();
 const ordinary=await context.newPage();
 try {
  const scenario=fixture();
  scenario.features={booking:true,membership:true,events:true,points:true,calendar:true};
  ordinaryHost.sessions.set('queue-parity',scenario);
  await ordinary.setViewportSize({width,height:844});
  await ordinary.route(/https?:\/\/(?!127\.0\.0\.1)/,r=>r.abort());
  await ordinary.goto(ordinaryHost.base+'/admin/?run=queue-parity&directAwardScope=1');
  await expect(ordinary.locator('#adminView')).toBeVisible();
  expect(await ordinary.evaluate(()=>window.NativeBookingRelayRooms===undefined)).toBe(true);
  await ordinary.locator('#bookingTab').click();
  await ordinary.locator('#bookingAdminQueueSubtab').click();
  const {queueTab}=await openRootPending(page,{shop:'fixture-merchant',featureOverrides:{events:true,points:true,calendar:true}});
  await page.setViewportSize({width,height:844});
  await queueTab.click();
  async function layout(p) {
   const view=p.locator('#bookingAdminStandardQueueView');
   await expect(view).toBeVisible();
   return p.evaluate(()=>{
    const isVisible=node=>Boolean(node.getClientRects().length)&&getComputedStyle(node).visibility!=='hidden';
    const normalize=node=>node.textContent.trim().replace(/\s+/g,' ');
    const mode=document.querySelector('#bookingAdminStandardMode small');
    const bar=document.querySelector('.booking-admin-queue-toolbar');
    return {mode:normalize(mode),hint:normalize(bar.querySelector('small')),
     actions:Array.from(bar.querySelectorAll('button')).filter(isVisible).map(normalize)};
   });
  }
  const [general,root]=await Promise.all([layout(ordinary),layout(page)]);
  expect(general.actions).toContain('登記預約');
  expect(general.actions).toContain('待確認');
  expect(root).toEqual(general);
 } finally {
  await ordinary.close();
  await ordinaryHost.close();
 }
});

async function openRootCalendarDate(page,date,{tap=false}={}) {
 const calendar=page.locator('#bookingOverviewCalendarWorkspace');
 const month=calendar.getByLabel('預約選擇月份',{exact:true});
 await month.fill(date.slice(0,7));
 const day=calendar.locator('button[data-booking-calendar-date="'+date+'"]');
 if(tap) await day.tap();
 else await day.click();
 await expect(calendar.locator('[data-calendar-day-view]')).toBeVisible();
}
test('AC505 native root booking calendar requests activity-exclusive leave for its own workbench',async({page})=>{
 const date='2026-12-06';
 await page.clock.setFixedTime(new Date('2026-12-04T12:00:00+08:00'));
 const rows=['10','37'].map(number=>({
  technicianId:'10000000-0000-4000-8000-0000000000'+number,
  displayName:number+'號技師',startDate:date,endDate:date,
 }));
 // A transient missing initial revision must not swallow the first real change.
 let revision;
 const {calls}=await openRootPending(page,{
  syncRevision:()=>revision,
  shop:'shop-a',featureOverrides:{technician:true},
  onLeaveCalendar:({r,ok,body})=>{
   expect(new URL(r.request().url()).pathname).toBe('/functions/v1/platform-api');
   if(body.scope!=='activity-exclusive')return ok({technicianLeaves:[{...rows[0],displayName:'未標範圍的名冊'}]});
   const current=revision===undefined?rows:rows.slice(1);
   return ok({scope:body.scope,technicianIds:current.map(row=>row.technicianId),technicianLeaves:current});
  },
  onEditList:({ok})=>ok({bookings:[],groups:{}}),
 });
 const calendar=page.locator('#bookingOverviewCalendarWorkspace');
 const cell=calendar.locator('article[data-booking-calendar-date="'+date+'"]');
 for(const width of [320,1280]){
  await page.setViewportSize({width,height:900});
  for(const theme of ['light','dark']){
   await page.evaluate(value=>window.LumenTheme.set(value),theme);
   await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
   const markers=cell.locator('[data-calendar-technician-leave] span');
   await expect(markers).toHaveText(rows.map(row=>'活動專屬技師休假 · '+row.displayName));
   await expect(markers.last()).toBeVisible();
   await expect(calendar).not.toContainText('未標範圍的名冊');
   await cell.locator('button[data-booking-calendar-date]').click();
   await expect(calendar.locator('.calendar-technician-leave-day .calendar-time-label')).toHaveText('活動專屬技師休假');
   await expect(calendar.locator('.calendar-technician-leave-names li')).toHaveText(rows.map(row=>row.displayName));
   await expect(calendar.locator('[data-calendar-add],[data-calendar-create]')).toHaveCount(0);
   await calendar.locator('[data-calendar-month-view]').click();
  }
 }
 const reads=calls.filter(c=>c.action==='admin.booking.technician-leave.calendar');
 expect(reads).toHaveLength(1);
 for(const read of reads){
  expect(read).toMatchObject({business:'shop-a',surface:'admin',scope:'activity-exclusive'});
  expect(read).not.toHaveProperty('technicianIds');
 }
 revision='technician-removed';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(cell.locator('[data-calendar-technician-leave] span')).toHaveText(['活動專屬技師休假 · 37號技師']);
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>calls.filter(c=>c.action==='admin.bootstrap').length).toBeGreaterThanOrEqual(3);
 expect(calls.filter(c=>c.action==='admin.booking.technician-leave.calendar')).toHaveLength(2);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});

test('AC-ROOT-CALENDAR-PARITY: shared calendar replaces duplicate root controls',async({page})=>{
 const {card,calls,queueReads}=await openRootPending(page,{
  onEditList:({ok,id,updatedAt,body})=>ok({bookings:[{bookingId:id,updatedAt,status:'pending',
   bookingDate:body.date,startTime:'10:00',endTime:'10:30',memberDisplayName:'合成日期查詢結果'}],groups:{}}),
 });
 const calendar=page.locator('#bookingOverviewCalendarWorkspace');
 await expect(calendar.getByRole('form',{name:'依日期查詢一般預約'})).toHaveCount(0);
 for(const label of ['查詢當日預約','返回待確認','更新待確認預約'])
  await expect(calendar.getByRole('button',{name:label,exact:true})).toHaveCount(0);
 expect(queueReads()).toHaveLength(0);
 const day=calendar.locator('button[data-booking-calendar-date]').filter({hasText:/^15$/}).first();
 await day.click();
 await expect(calendar.locator('[data-calendar-day-view]')).toBeVisible();
 await expect(card).toContainText('合成日期查詢結果');
 await page.locator('[data-booking-filter=pending]').click();
 await expect(card).toContainText('合成預約人');
 await expect(card).not.toContainText('合成日期查詢結果');
 expect(calls.filter(c=>c.action==='admin.booking.participants.edit-list')).toHaveLength(1);
});

test('AC-ROOT-CALENDAR-PARITY: rapidly changing dates keeps only the latest results',async({page})=>{
 const waitFirst=Promise.withResolvers(), firstStarted=Promise.withResolvers();
 const first='2099-01-15', next='2099-01-16';
 let seen=[];
 const {card,queueReads}=await openRootPending(page,{
  onEditList:async({ok,id,updatedAt,body})=>{
   seen.push(body.date);
   if(body.date===first){
    firstStarted.resolve();
    await waitFirst.promise;
   }
   return ok({bookings:[{bookingId:id,updatedAt,status:'confirmed',bookingDate:body.date,
    startTime:'10:00',endTime:'10:30',memberDisplayName:body.date===first?'合成過期日期':'合成最新日期'}],groups:{}});
  },
 });
 try {
  await openRootCalendarDate(page,first);
  await firstStarted.promise;
  await page.locator('#bookingOverviewCalendarWorkspace [data-calendar-next-day]').click();
  await expect(card).toContainText('合成最新日期');
  const delivered=page.waitForResponse(res=>res.request().method()==='POST' &&
   res.request().postDataJSON()?.action==='admin.booking.participants.edit-list' && res.request().postDataJSON()?.date===first);
  waitFirst.resolve();
  await delivered;
  await expect(card).not.toContainText('合成過期日期');
  expect(seen).toEqual([first,next]);
  expect(queueReads()).toHaveLength(1);
 } finally {
  waitFirst.resolve();
 }
});

for(const navigation of ['date','back','refresh']) test('AC-QUEUE-CALENDAR-ENTRY: initial tab can open pending reviews via '+navigation,async({page})=>{
 const {card,calls,queueReads,reason}=await openRootPending(page,{rejectTest:true,
  onEditList:({ok,id,updatedAt})=>ok({bookings:[{bookingId:id,updatedAt,status:'pending',bookingDate:'2099-01-15',
   startTime:'10:00',endTime:'11:00',memberDisplayName:'合成預約人'}],groups:{}}),
 });
 expect(queueReads()).toHaveLength(0);
 const tab=page.locator('#bookingAdminQueueSubtab'), pending=page.locator('[data-booking-filter=pending]');
 if(navigation==='date') await openRootCalendarDate(page,'2099-01-15');
 else {
  await tab.click();
  await expect(card).toBeVisible();
  if(navigation==='refresh') await pending.click();
 }
 await card.locator('summary').click();
 await expect(card.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
 await card.getByRole('button',{name:'拒絕預約',exact:true}).click();
 await expect(card.getByLabel('拒絕原因').locator('option').filter({hasText:reason.label})).toHaveCount(1);
 expect(queueReads()).toHaveLength(navigation==='refresh'?2:1);
 expect(calls.filter(c=>c.action==='admin.booking.participants.edit-list')).toHaveLength(navigation==='date'?1:0);
 expect(calls.filter(c=>c.action==='admin.booking.status.update')).toHaveLength(0);
});

test.describe('touch-enabled date widths',()=>{
 test.use({hasTouch:true});
for(const width of [320,390,768]) {
test('date width root '+width+': shared date field fits and only explicit date selection queries',async({page})=>{
 const primary='70000000-0000-4000-8000-000000000042',other='70000000-0000-4000-8000-000000000044';
 const date='2099-01-15',revision='2099-01-01T00:00:00.000Z';
 const technicians=[{technicianId:primary,name:'合成主技師',isActive:true},{technicianId:other,name:'合成其他技師',isActive:true}];
 const {queueTab,card,calls}=await openRootPending(page,{
  resources:{technicians},
  onEditList:({ok,id})=>ok({
   bookings:[{bookingId:id,bookingDate:date,updatedAt:revision,status:'confirmed',memberDisplayName:'合成單人預約',
    startTime:'10:00',endTime:'10:30',editCapabilities:{technician:true,items:false}}],
   groups:{[id]:{partySize:1,participants:[{position:1,gender:'male',technicianId:other,technicianName:'合成其他技師',items:[]}]}},
   settings:{requirePrimaryTechnician:true},primaryTechnicianId:primary,
  }),
 });
 await page.setViewportSize({width,height:830});
 await queueTab.click();
 const reads=()=>calls.filter(c=>c.action==='admin.booking.participants.edit-list');
 expect(reads()).toHaveLength(0);
 await openRootCalendarDate(page,date,{tap:true});
 const dateInput=page.locator('#bookingOverviewCalendarWorkspace [data-calendar-date-picker]');
 const bounds=await dateInput.boundingBox();
 expect(bounds.x).toBeGreaterThanOrEqual(0);
 expect(bounds.x+bounds.width).toBeLessThanOrEqual(width+.5);
 await expect(dateInput).toHaveValue(date);
 await expect(page.getByText('已載入當日預約。')).toBeVisible();
 expect(reads()).toHaveLength(1);
 await card.locator('summary').click();
 await card.getByRole('button',{name:'修改此位技師'}).click();
 const modal=page.locator('#bookingAdminCrudModal'), tech=modal.getByLabel('預約技師');
 await expect(tech).toHaveValue(primary);
 await expect(tech.locator('option')).toHaveCount(1);
 await expect(tech).toBeDisabled();
 await modal.getByRole('button',{name:'取消',exact:true}).click();
 expect(calls.filter(c=>c.action==='admin.booking.participants.technicians.update')).toHaveLength(0);
});
}
});

test('native root saves both edits in ordinary per-person booking dialogs',async({page})=>{
 const startService='70000000-0000-4000-8000-000000000041',nextService='70000000-0000-4000-8000-000000000043';
 const startTech='70000000-0000-4000-8000-000000000042',nextTech='70000000-0000-4000-8000-000000000044';
 const date='2099-01-15';
 const services=[{serviceId:startService,title:'合成原項目',serviceType:'腳底',isActive:true,durationMinutes:30,priceAmount:200},
  {serviceId:nextService,title:'合成新項目',serviceType:'指壓',isActive:true,durationMinutes:45,priceAmount:300}];
 const technicians=[{technicianId:startTech,name:'合成原技師',isActive:true},{technicianId:nextTech,name:'合成新技師',isActive:true}];
 let serviceId=startService,technicianId=startTech,revision='2099-01-01T00:00:00.000Z';
 const {queueTab,card,calls}=await openRootPending(page,{
  catalog:{services},resources:{technicians},failRisk:true,
  onEditList:({ok,body,id})=>{
   expect(body.date).toBe(date);
   const items=[{serviceId,serviceTitle:services.find(row=>row.serviceId===serviceId).title,quantity:1}];
   return ok({bookings:[{bookingId:id,bookingDate:date,updatedAt:revision,status:'confirmed',memberDisplayName:'合成預約人',
    startTime:'10:00',endTime:serviceId===startService?'10:30':'10:45',editCapabilities:{technician:true,items:true}}],groups:{
    [id]:{partySize:1,participants:[{position:1,gender:'male',technicianId,
      technicianName:technicians.find(row=>row.technicianId===technicianId).name,items}]},
   },settings:{requirePrimaryTechnician:false}});
  },
  onTechnicians:({ok,body,shop,id})=>{
   expect(body).toEqual({action:'admin.booking.participants.technicians.update',business:shop,surface:'admin',
    workbenchSession:'d'.repeat(64),bookingId:id,expectedUpdatedAt:revision,participants:[{position:1,technicianId:nextTech}]});
   technicianId=nextTech;
   revision='2099-01-01T00:00:01.000Z';
   return ok({bookingId:id});
  },
  onServiceItems:({ok,body,shop,id})=>{
   expect(body).toEqual({action:'admin.booking.participants.items.update',business:shop,surface:'admin',
    workbenchSession:'d'.repeat(64),bookingId:id,expectedUpdatedAt:'2099-01-01T00:00:01.000Z',
    participants:[{position:1,items:[{serviceId:nextService,quantity:1}]}]});
   serviceId=nextService;
   revision='2099-01-01T00:00:02.000Z';
   return ok({bookingId:id});
  }
 });
 await expect(page.getByRole('tab',{name:'改派技師',exact:true})).toHaveCount(0);
 await expect(page.getByRole('tab',{name:'修改服務項目',exact:true})).toHaveCount(0);
 await queueTab.click();
 await openRootCalendarDate(page,date);
 await expect(page.getByText('已載入當日預約。')).toBeVisible();
 await card.locator('summary').click();
 const detail=card.getByRole('region',{name:'逐位預約明細'});
 const tech=detail.getByRole('button',{name:'修改此位技師'});
 const item=detail.getByRole('button',{name:'修改此位項目'});
 await expect(tech).toBeVisible();
 await expect(item).toBeVisible();
 await expect(card.getByRole('button',{name:'確認預約',exact:true})).toHaveCount(0);
 const modal=page.locator('#bookingAdminCrudModal');
 const countWrites=()=>calls.filter(c=>c.action.startsWith('admin.booking.participants.')&&c.action.endsWith('.update')).length;
 await tech.click();
 await modal.getByLabel('預約技師').selectOption(nextTech);
 await modal.getByRole('button',{name:'取消',exact:true}).click();
 expect(countWrites()).toBe(0);
 await tech.click();
 await modal.getByLabel('預約技師').selectOption(nextTech);
 page.once('dialog',dialog=>dialog.dismiss());
 await modal.getByRole('button',{name:'儲存修改'}).click();
 expect(countWrites()).toBe(0);
 page.once('dialog',dialog=>dialog.accept());
 await modal.getByRole('button',{name:'儲存修改'}).click();
 await expect(detail.getByText('預約技師：合成新技師')).toBeVisible();
 expect(countWrites()).toBe(1);
 await item.click();
 const foot=modal.getByRole('region',{name:'腳底服務'}), body=modal.getByRole('region',{name:'指壓服務'});
 await expect(foot).toHaveAttribute('data-service-type-color',/^\d+$/);
 await expect(modal.locator('[data-editable-selected]').locator('input[value="'+startService+'"]')).toBeChecked();
 await foot.getByRole('button',{name:'移除 合成原項目'}).click();
 const bodyTrigger=body.locator('.service-category-trigger');
 if(await bodyTrigger.isVisible()) await bodyTrigger.click();
 await body.getByRole('button',{name:'增加 合成新項目'}).click();
 await expect(modal.locator('[data-editable-selected]').locator('input[value="'+nextService+'"]')).toBeChecked();
 page.once('dialog',dialog=>dialog.accept());
 await modal.getByRole('button',{name:'儲存修改'}).click();
 await expect(detail.getByText('預約項目：合成新項目')).toBeVisible();
 await expect(card).toHaveAttribute('data-booking-end-time','10:45');
 expect(countWrites()).toBe(2);
 await page.locator('[data-booking-filter=pending]').click();
 // The pending list now has its own read-only participant summary. Returning
 // must discard the dated projection and its edit controls, not all details.
 await expect(card.locator('.booking-admin-status.status-pending')).toHaveText('待確認');
 await expect(detail.getByText('預約項目：合成服務項目',{exact:true})).toBeVisible();
 await expect(detail.getByText('預約技師：合成技師',{exact:true})).toBeVisible();
 await expect(card).not.toContainText('合成新項目');
 await expect(card).not.toContainText('合成新技師');
 await expect(card).toHaveAttribute('data-booking-end-time','11:00');
 await expect(tech).toHaveCount(0);
 await expect(item).toHaveCount(0);
 await expect(card.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
 expect(countWrites()).toBe(2);
});

test('native root swaps two assigned technicians in a single booking write',async({page})=>{
 const date='2099-01-15', a='70000000-0000-4000-8000-000000000042', b='70000000-0000-4000-8000-000000000044';
 const technicians=[{technicianId:a,name:'主要合成技師',isActive:true},{technicianId:b,name:'同行合成技師',isActive:true}];
 let swapped=false;
 const {queueTab,card,calls}=await openRootPending(page,{resources:{technicians},
  onEditList:({ok,id,updatedAt})=>ok({bookings:[{bookingId:id,bookingDate:date,updatedAt,status:'confirmed',startTime:'10:00',partySize:2,editCapabilities:{technician:true}}],
   groups:{[id]:{partySize:2,participants:(swapped?[b,a]:[a,b]).map((technicianId,index)=>({position:index+1,technicianId,items:[],
    technicianName:technicians.find(t=>t.technicianId===technicianId).name}))}},settings:{requirePrimaryTechnician:true},primaryTechnicianId:a}),
  onTechnicians:({ok,id,body})=>{
   expect(body.participants).toEqual([{position:1,technicianId:b},{position:2,technicianId:a}]);
   swapped=true;return ok({bookingId:id});
  }
 });
 await queueTab.click();
 await openRootCalendarDate(page,date);
 await expect(page.getByText('已載入當日預約。')).toBeVisible();
 await card.locator('summary').click();
 await card.getByRole('button',{name:'同時修改多人技師'}).click({timeout:3000});
 const modal=page.locator('#bookingAdminCrudModal');
 await modal.getByLabel('第一位預約技師').selectOption(b);
 page.once('dialog',dialog=>dialog.accept());
 await modal.getByRole('button',{name:'儲存修改'}).click();
 await expect(modal.getByText('同一筆多人預約不可重複指定同一位技師。')).toBeVisible();
 expect(calls.filter(c=>c.action==='admin.booking.participants.technicians.update')).toHaveLength(0);
 await modal.getByLabel('第二位預約技師').selectOption(a);
 page.once('dialog',dialog=>dialog.accept());
 await modal.getByRole('button',{name:'儲存修改'}).click();
 await expect(modal).toBeHidden();
 await expect.poll(()=>swapped).toBe(true);
 expect(calls.filter(c=>c.action==='admin.booking.participants.technicians.update')).toHaveLength(1);
});

test('ordinary native date results are discarded when leaving the booking queue',async({page})=>{
 const gate=Promise.withResolvers(),entered=Promise.withResolvers(),delivered=Promise.withResolvers();
 const {queueTab}=await openRootPending(page,{onEditList:async({ok,body,id,updatedAt})=>{
  entered.resolve();
  await gate.promise;
  await ok({bookings:[{bookingId:id,bookingDate:body.date,updatedAt,status:'confirmed',
   startTime:'10:00',memberDisplayName:'不得重新出現的合成預約',editCapabilities:{technician:true,items:false}}],
   groups:{[id]:{partySize:1,participants:[{position:1,technicianName:'合成技師',items:[]}]}}});
  delivered.resolve();
 }});
 await queueTab.click();
 await openRootCalendarDate(page,'2099-01-15');
 await entered.promise;
 await page.getByRole('tab',{name:'預約共用設定',exact:true}).click();
 gate.resolve();
 await delivered.promise;
 await queueTab.click();
 await expect(page.locator('[data-booking-filter=pending]')).toHaveClass(/active/);
 await expect(page.locator('#bookingAdminQueue')).not.toContainText('不得重新出現的合成預約');
 await expect(page.locator('#bookingAdminQueue').getByRole('button',{name:'修改此位技師'})).toHaveCount(0);
});

test('native root only shows cancellation history, never approves legacy applications',async({page})=>{
 const {calls,queueTab}=await openRootPending(page,{onCancellation:({ok,body,shop})=>{
  expect(body).toMatchObject({business:shop,surface:'admin',action:'admin.booking.cancellation.records',view:'history'});
  return ok({cancellationMode:'direct',records:[]});
 }});
 await queueTab.click();
 await expect(page.locator('#bookingCancellationRequestFilter')).toHaveCount(0);
 await page.locator('#bookingCancelledFilter').click();
 const panel=page.locator('#bookingCancellationReview');
 await expect(panel.getByText('目前沒有已取消的預約')).toBeVisible();
 await expect(panel.getByRole('button',{name:'保留預約'})).toHaveCount(0);
 await expect(panel.getByRole('button',{name:'確認取消'})).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.cancellation.review')).toHaveLength(0);
 await page.locator('[data-booking-filter=pending]').click();
 await expect(panel).toBeHidden();
});
test('native cancellation history refreshes once from scoped workbench revision while visible',async({page})=>{
 let revision='initial',records=[],reads=0;
 const {queueTab,calls}=await openRootPending(page,{syncRevision:()=>revision,onCancellation:({ok,body})=>{
  expect(body.view).toBe('history');reads++;return ok({cancellationMode:'direct',records});
 }});
 await queueTab.click();
 await page.locator('#bookingCancelledFilter').click();
 const panel=page.locator('#bookingCancellationReview');
 await expect(panel.getByText('目前沒有已取消的預約')).toBeVisible();
 expect(reads).toBe(1);
 records=[{bookingId:'70000000-0000-4000-8000-000000000036',updatedAt:'2099-01-08T02:00:00Z',
   status:'cancelled',memberDisplayName:'新取消紀錄'}];
 revision='booking-changed';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(panel).toContainText('新取消紀錄');
 expect(reads).toBe(2);
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>calls.filter(c=>c.action==='admin.bootstrap').length).toBeGreaterThanOrEqual(3);
 expect(reads).toBe(2);
 await page.locator('[data-booking-filter=pending]').click();
 revision='another-booking-changed';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(()=>calls.filter(c=>c.action==='admin.bootstrap').length).toBeGreaterThanOrEqual(4);
 await expect(panel).toBeHidden();
 expect(reads).toBe(2);
 expect(calls.filter(c=>c.action==='admin.booking.cancellation.review')).toHaveLength(0);
});

for(const width of [390,1280])test('AC-439-CANCEL-TIME native root '+width+' — same collapsed time and sync order',async({page})=>{
 await page.setViewportSize({width,height:844});
 let revision='initial';
 const row=(id,bookingDate,cancelledAt,updatedAt='2026-12-25T00:00:00Z')=>({bookingId:id,bookingDate,cancelledAt,updatedAt,status:'cancelled',memberDisplayName:'合成會員',startTime:'09:00',endTime:'10:00',items:[{serviceTitle:'合成服務',quantity:1}]});
 let records=[
  row('cancel-a','2026-12-30','2026-12-24T11:00:00Z'),
  row('cancel-b','2026-12-27','2026-12-24T12:00:00Z'),
  row('cancel-c','2026-12-27','2026-12-24T12:00:00Z'),
  row('cancel-unknown','2026-12-31',null,'2026-12-26T23:59:00Z'),
  row('cancel-invalid','2026-12-29','not-a-time','2026-12-26T23:58:00Z'),
 ];
 const {queueTab,calls}=await openRootPending(page,{syncRevision:()=>revision,onCancellation:({ok,body,shop})=>{
  expect(body).toMatchObject({business:shop,surface:'admin',view:'history'});
  return ok({cancellationMode:'direct',records});
 }});
 await queueTab.click();await page.locator('#bookingCancelledFilter').click();
 const list=page.locator('#bookingCancellationReviewList'),cards=list.locator('details[data-booking-id]');
 const order=()=>cards.evaluateAll(rows=>rows.map(row=>row.dataset.bookingId));
 await expect(cards).toHaveCount(5);
 await expect.poll(order).toEqual(['cancel-c','cancel-b','cancel-a','cancel-unknown','cancel-invalid']);
 for(const [id,stamp] of [['cancel-c','2026/12/24 20:00'],['cancel-b','2026/12/24 20:00'],['cancel-a','2026/12/24 19:00']]){
  const card=list.locator('[data-booking-id="'+id+'"]');
  await expect(card).not.toHaveAttribute('open','');
  await expect(card.locator('summary')).toContainText('取消時間：'+stamp);
 }
 for(const id of ['cancel-unknown','cancel-invalid'])await expect(list.locator('[data-booking-id="'+id+'"] summary')).not.toContainText('取消時間：');
 records=[...records,row('cancel-new','2026-12-26','2026-12-24T13:00:00Z')];revision='booking-changed';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect.poll(order).toEqual(['cancel-new','cancel-c','cancel-b','cancel-a','cancel-unknown','cancel-invalid']);
 await expect(list.locator('[data-booking-id="cancel-new"] summary')).toContainText('取消時間：2026/12/24 21:00');
 expect(calls.filter(c=>c.action==='admin.booking.cancellation.review')).toHaveLength(0);
});

test('native cancellation history coalesces revisions during a read and discards superseded and closed-view results',async({page})=>{
 let reads=0;
 const held=Promise.withResolvers(),late=Promise.withResolvers();
 const {queueTab}=await openRootPending(page,{syncRevision:()=> 'initial',onCancellation:async({ok})=>{
  const count=++reads;
  if(count===2)await held.promise;
  if(count===4)await late.promise;
  const name=count===2?'已過期讀取':count===3?'最新取消紀錄':'離開後的取消紀錄';
  return ok({cancellationMode:'direct',records:count===1?[]:[{bookingId:'70000000-0000-4000-8000-000000000036',updatedAt:'2099-01-08T02:00:00Z',status:'cancelled',memberDisplayName:name}]});
 }});
 const signal=(revisions,generationOffset=0)=>page.evaluate(({revisions,generationOffset})=>{
  const business=window.NativeAdminWorkbench.getSession().config.business;
  for(const revision of revisions)window.dispatchEvent(new CustomEvent('native-admin:booking-summary-updated',{
   detail:{revision,business,generation:window.BusinessContext.generation+generationOffset}
  }));
 },{revisions,generationOffset});
 await queueTab.click();
 await page.locator('#bookingCancelledFilter').click();
 const panel=page.locator('#bookingCancellationReview');
 await expect(panel.getByText('目前沒有已取消的預約')).toBeVisible();
 await signal(['wrong-scope'],1);
 expect(reads).toBe(1);
 await signal(['r2']);
 await expect.poll(()=>reads).toBe(2);
 await signal(['r3','r4','r4']);
 expect(reads).toBe(2);
 held.resolve();
 await expect(panel).toContainText('最新取消紀錄');
 await expect(panel).not.toContainText('已過期讀取');
 expect(reads).toBe(3);
 await signal(['r5']);
 await expect.poll(()=>reads).toBe(4);
 await page.locator('[data-booking-filter=pending]').click();
 late.resolve();
 await expect(panel).toBeHidden();
 await expect(panel.locator('[data-booking-id]')).toHaveCount(0);
 await signal(['r6']);
 expect(reads).toBe(4);
});

test('native cancellation queue drops late results after leaving its tab',async({page})=>{
 let release, received;
 const gate=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{received=resolve;});
 const {queueTab,calls}=await openRootPending(page,{onCancellation:async({ok})=>{
  received();
  await gate;
  return ok({cancellationMode:'direct',records:[{bookingId:'70000000-0000-4000-8000-000000000036',updatedAt:'2099-01-08T02:00:00Z',
   status:'cancelled',memberDisplayName:'過期取消紀錄'}]});
 }});
 await queueTab.click();
 await page.locator('#bookingCancelledFilter').click();
 await started;
 await page.getByRole('tab',{name:'預約共用設定',exact:true}).click();
 const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.cancellation.records');
 release();
 await late;
 await expect(page.getByText('過期取消紀錄')).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.cancellation.review')).toHaveLength(0);
});

test('native root sees shared cancellation history in the ordinary booking filters',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async value=>{(window.fixtureCancellationCopies ||= []).push(value);},
 }}));
 const bookingId='70000000-0000-4000-8000-000000000037';
 let reads=0;
 const {queueTab,calls}=await openRootPending(page,{onCancellation:({ok,body,r})=>{
  expect(body.action).toBe('admin.booking.cancellation.records');
  expect(body.view).toBe('history');
  if (++reads===3) return r.fulfill({status:503,contentType:'text/plain',body:'synthetic unavailable'});
  return ok({cancellationMode:'direct',records:[{bookingId,status:'cancelled',bookingDate:'2099-01-09',
    startTime:'10:00',memberDisplayName:'合成歷史會員',contactSurname:'王',contactSalutation:'mr',contactPhone:'0900000000',partySize:1,
    participants:[{position:1,technicianName:'合成技師',items:[{serviceTitle:'合成服務',unitDurationMinutes:30,quantity:1}]}],
    updatedAt:'2099-01-08T02:00:00.123456Z'}]});
 }});
 await queueTab.click();
 expect(calls.filter(c=>c.action.startsWith('admin.booking.cancellation.'))).toHaveLength(0);
 const filter=page.locator('#bookingCancelledFilter');
 await expect(filter).toBeVisible({timeout:3000});
 await filter.click();
 const card=page.locator('#bookingCancellationReviewList [data-booking-id="'+bookingId+'"]');
 await expect(card).toContainText('合成技師');
 await expect(card).toHaveJSProperty('open',false);
 const compact=card.locator('summary.booking-general-compact-summary');
 await expect(compact).toContainText('日期：2099-01-09');
 await expect(compact).toContainText('預約時間：10:00');
 await expect(compact).toContainText('預約項目：合成服務');
 await compact.click();await expect(card).toHaveJSProperty('open',true);
 await expect(card.locator('.booking-received-summary')).toBeVisible();
 await expect(card.getByRole('button',{name:'確認取消'})).toHaveCount(0);
 const copy=card.getByRole('button',{name:/複製.*預約內容/});
 await expect(copy).toBeVisible();
 await copy.click();
 await expect.poll(async()=>Boolean(await copy.getAttribute('title'))||
  await page.evaluate(()=>Boolean(window.fixtureCancellationCopies?.length))).toBe(true);
 if(await copy.getAttribute('title')){await expect(copy).toBeEnabled();await copy.click();}
 await expect.poll(()=>page.evaluate(()=>window.fixtureCancellationCopies?.length||0)).toBe(1);
 const content=await page.evaluate(()=>window.fixtureCancellationCopies[0]);
 expect(content).toMatch(/^------取消預約-----\n/);
 expect(content).toContain('預約人：王先生\n電話：0900000000');
 expect(content).toMatch(/\n\nhttps:\/\/liff.line.me\/2010791619-rootfixture\?business=native-booking-confirm-ui$/);
 expect(calls.filter(c=>c.action==='admin.booking.group.details')).toHaveLength(0);
 // An unrelated booking revision refreshes the same immutable history row.
 // The actual rendered button must remain usable without a manual refresh.
 await page.evaluate(()=>window.dispatchEvent(new CustomEvent('native-admin:booking-summary-updated',{
  detail:{revision:'unrelated-booking-update',business:window.NativeAdminWorkbench.getSession().config.business,
   generation:window.BusinessContext.generation}
 })));
 await expect.poll(()=>calls.filter(c=>c.action==='admin.booking.cancellation.records').length).toBe(2);
 await expect(page.getByRole('button',{name:'重新讀取取消預約'})).toBeEnabled();
 await copy.click();
 await expect.poll(async()=>Boolean(await copy.getAttribute('title'))||
  (await page.evaluate(()=>window.fixtureCancellationCopies?.length||0))===2).toBe(true);
 if(await copy.getAttribute('title')){await expect(copy).toBeEnabled();await copy.click();}
 await expect.poll(()=>page.evaluate(()=>window.fixtureCancellationCopies?.length||0)).toBe(2);
 expect(await page.evaluate(()=>window.fixtureCancellationCopies[1])).toBe(content);
 const signal=revision=>page.evaluate(revision=>window.dispatchEvent(new CustomEvent('native-admin:booking-summary-updated',{
  detail:{revision,business:window.NativeAdminWorkbench.getSession().config.business,
   generation:window.BusinessContext.generation}
 })),revision);
 await signal('unavailable-history');
 await expect(page.locator('#bookingCancellationReviewMessage')).toBeVisible();
 await expect(page.getByRole('button',{name:'重新讀取取消預約'})).toBeEnabled();
 await copy.click();
 expect(await page.evaluate(()=>window.fixtureCancellationCopies.length)).toBe(2);
 await signal('history-recovered');
 await expect.poll(()=>reads).toBe(4);
 await expect(page.locator('#bookingCancellationReviewMessage')).toBeHidden();
 await copy.click();
 await expect.poll(async()=>Boolean(await copy.getAttribute('title'))||
  (await page.evaluate(()=>window.fixtureCancellationCopies?.length||0))===3).toBe(true);
 if(await copy.getAttribute('title')){await expect(copy).toBeEnabled();await copy.click();}
 await expect.poll(()=>page.evaluate(()=>window.fixtureCancellationCopies?.length||0)).toBe(3);
 expect(await page.evaluate(()=>window.fixtureCancellationCopies[2])).toBe(content);
 await expect(filter).toContainText('取消預約');
 await page.getByRole('tab',{name:'預約共用設定',exact:true}).click();
 await expect(card).toHaveCount(0);
});

test('native read-only cancellation history recovers from an uncertain read without a mutation',async({page})=>{
 let readCount=0;
 const {queueTab,calls}=await openRootPending(page,{onCancellation:({ok,r,body})=>{
  expect(body.action).toBe('admin.booking.cancellation.records');expect(body.view).toBe('history');
  if(++readCount===1)return r.fulfill({status:503,contentType:'text/plain',body:'unexpected gateway response'});
  return ok({cancellationMode:'direct',records:[]});
 }});
 await queueTab.click();
 await page.locator('#bookingCancelledFilter').click();
 const view=page.locator('#bookingCancellationReview');
 await expect(view.getByRole('status')).toBeVisible();
 await expect(view.getByRole('button',{name:'確認取消'})).toHaveCount(0);
 await expect(view.getByRole('button',{name:'重新讀取取消預約'})).toBeEnabled();
 expect(readCount).toBe(1);
 await view.getByRole('button',{name:'重新讀取取消預約'}).click();
 await expect(view.getByText('目前沒有已取消的預約')).toBeVisible();
 expect(readCount).toBe(2);
 expect(calls.filter(c=>c.action==='admin.booking.cancellation.review')).toHaveLength(0);
});
test('native root uses ordinary confirmed and no-show status filters without eager history',async({page})=>{
 const id='70000000-0000-4000-8000-000000000039';
 const {queueTab,calls}=await openRootPending(page,{onStatusRecords:({ok,body,shop})=>{
  expect(body).toEqual({action:'admin.booking.status.records',business:shop,surface:'admin',
   workbenchSession:'d'.repeat(64),view:body.view});
  expect(['confirmed','no_show']).toContain(body.view);
  return ok({bookings:[{bookingId:id,status:body.view,bookingDate:'2099-01-09',
   startTime:'14:30',endTime:'15:30',updatedAt:'2099-01-08T02:00:00.123456Z',
   memberDisplayName:body.view==='confirmed'?'合成已確認':'合成爽約',
   items:[{serviceTitle:'合成服務',quantity:1}]}]});
 },onRecordDetail:({ok,body})=>ok({bookingId:id,updatedAt:body.expectedUpdatedAt,frontdeskReplacement:false,
  contact:{bookingId:id},group:{participants:[],partySize:0}})});
 await queueTab.click();
 expect(calls.filter(c=>c.action==='admin.booking.status.records')).toHaveLength(0);
 const confirmed=page.locator('[data-booking-filter=confirmed]');
 await expect(confirmed).toBeVisible({timeout:3000});
 await confirmed.click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await expect(row).toContainText('合成已確認');
 await page.locator('[data-booking-filter=no_show]').click();
 await expect(row).toContainText('合成爽約');
 await expect(row).not.toContainText('合成已確認');
 const {checkTone,setTheme}=require('./booking-tone.cjs');
 for(const theme of ['light','dark']){
  await setTheme(page,theme);
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   await checkTone(row,'no_show','summary .booking-queue-tone-label',theme,width);
  }
 }
 await row.locator('summary').click();
 await expect(row.locator('.booking-admin-status.status-no_show')).toHaveText('爽約');
 await expect(row).toContainText('合成服務');
 // The summary can request a fresh verified copy; unverified expanded
 // content still must not expose a direct copy action.
 await expect(row.locator('summary [data-booking-admin-action=copy-booking]')).toHaveCount(1);
 await expect(row.locator(':scope > :not(summary) [data-booking-admin-action=copy-booking]')).toHaveCount(0);
 await page.locator('[data-booking-filter=pending]').click();
 await expect(row).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['confirmed','no_show']);
});

test('native confirmed history preserves bookings and refreshes without the retired recognition label',async({page})=>{
 const id='70000000-0000-4000-8000-000000000039',manual='70000000-0000-4000-8000-000000000038';
 let source=false,revision='booking-source-initial',reads=0;
 const receipts=[{status:'accepted',time:'2026-12-25T09:00:00Z'}];
 const {queueTab}=await openRootPending(page,{syncRevision:()=>revision,onStatusRecords:({ok,body})=>{
  reads++;
  const base={status:body.view,bookingDate:'2099-01-09',startTime:'14:30',endTime:'15:30',
   updatedAt:'2099-01-08T02:00:00.123456Z',items:[{serviceTitle:'合成服務',quantity:1}]};
  return ok({bookings:[{...base,bookingId:id,memberDisplayName:'合成來源',lineReplyConfirmed:source,...(source?{lineReplyMemberNotices:receipts}:{})},
    {...base,bookingId:manual,memberDisplayName:'人工確認'}]});
 },onRecordDetail:({ok,body})=>ok({bookingId:body.bookingId,updatedAt:body.expectedUpdatedAt,frontdeskReplacement:false,
  contact:{bookingId:body.bookingId},group:{participants:[],partySize:0},
  ...(source&&body.bookingId===id?{lineReplyMemberNotices:receipts}:{})})});
 await queueTab.click();
 await page.locator('[data-booking-filter=confirmed]').click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 const badge=row.locator('summary .booking-line-reply-confirmed');
 const notice=row.locator(':scope > .booking-line-reply-member-notice');
 await expect(row).toContainText('合成來源');
 await expect(badge).toHaveCount(0);
 await expect(notice).toHaveCount(0);
 expect(reads).toBe(1);
 source=true;revision='booking-source-now-confirmed';
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(badge).toHaveCount(0);
 await expect(notice).toHaveCount(0);
 await expect(page.locator('#bookingAdminQueue [data-booking-id="'+manual+'"] .booking-line-reply-confirmed')).toHaveCount(0);
 await expect.poll(()=>reads).toBe(2);
 for(const colorScheme of ['light','dark']){
  await page.emulateMedia({colorScheme});
  await page.evaluate(theme=>{document.documentElement.dataset.theme=theme;},colorScheme);
  await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:740});
   await expect(badge).toHaveCount(0);
   expect(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
  }
 }
 await row.locator('summary').click();
 await expect(row).toHaveJSProperty('open',true);
 await expect(badge).toHaveCount(0);
 await expect(notice).toHaveCount(0);
 await row.locator('summary').click();
 await expect(badge).toHaveCount(0);
 await expect(notice).toHaveCount(0);
 // A source/booking state change must not leave a formerly confirmed label.
 source=false;revision='booking-source-manual';
 await page.locator('[data-booking-filter=confirmed]').click();
 await expect(badge).toHaveCount(0);
 source=true;
 await page.locator('[data-booking-filter=no_show]').click();
 await expect(row).toContainText('合成來源');
 await expect(badge).toHaveCount(0);
});

test('native root status read does not show stale rows after switching to cancellation',async({page})=>{
 const id='70000000-0000-4000-8000-000000000040';
 let release, notify;
 const gate=new Promise(resolve=>{release=resolve;});
 const requested=new Promise(resolve=>{notify=resolve;});
 const {queueTab,calls}=await openRootPending(page,{
  onStatusRecords:async({ok})=>{
   notify();
   await gate;
   return ok({bookings:[{bookingId:id,status:'completed',bookingDate:'2099-01-09',
    startTime:'14:30',memberDisplayName:'切頁後不可顯示的預約'}]});
  },
  onCancellation:({ok,body})=>{
   expect(body.view).toBe('history');
   return ok({records:[],cancellationMode:'approval'});
  },
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=completed]').click();
 await requested;
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('正在讀取預約紀錄');
 await page.locator('#bookingCancelledFilter').click();
 await expect(page.getByText('目前沒有已取消的預約')).toBeVisible();
 const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.status.records');
 release();
 await late;
 await expect(page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]')).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.status.records')).toHaveLength(1);
});

test('native root status read failure can retry only the active view',async({page})=>{
 let reads=0;
 const {queueTab,calls}=await openRootPending(page,{onStatusRecords:({ok,r,body})=>{
  expect(body.view).toBe('completed');
  if(++reads===1) return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'TEST_READ_FAILED',message:'暫時無法讀取紀錄'}}});
  return ok({bookings:[]});
 }});
 await queueTab.click();
 const completedFilter=page.getByRole('button',{name:'已完成',exact:true});
 await completedFilter.click();
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('暫時無法讀取紀錄');
 await expect(page.locator('#bookingAdminQueueEmpty')).toBeHidden();
 await expect(completedFilter).toHaveClass(/\bactive\b/);
 expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['completed']);
 await completedFilter.click();
 await expect(page.locator('#bookingAdminQueueEmpty')).toBeVisible();
 expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['completed','completed']);
});

test('native status filters load verified contact and both participants only when expanded',async({page})=>{
 const id='70000000-0000-4000-8000-000000000041',updatedAt='2099-01-08T02:00:00.123456+00:00';
 const items=[{serviceTitle:'合成項目',quantity:1,unitDurationMinutes:30,unitPriceAmount:500}];
 const {queueTab,calls}=await openRootPending(page,{
  onStatusRecords:({ok})=>ok({bookings:[{bookingId:id,updatedAt,status:'confirmed',bookingDate:'2099-01-09',
    startTime:'14:30',endTime:'15:30',memberDisplayName:'合成會員',bookingSource:'member',items}]}),
  onRecordDetail:({ok,body,shop})=>{
   expect(body).toEqual({action:'admin.booking.record.detail',business:shop,surface:'admin',
    workbenchSession:'d'.repeat(64),bookingId:id,expectedUpdatedAt:updatedAt});
   return ok({bookingId:id,updatedAt,partySize:3,frontdeskReplacement:false,contact:{bookingId:id,contactSurname:'林',
    contactSalutation:'ms',contactSalutationLabel:'小姐',contactPhone:'0900000000',firstParticipantGender:'female'},
    group:{partySize:2,totalAmount:1000,totalDurationMinutes:30,participants:[
     {position:1,gender:'female',technicianName:'測試技師甲',items},
     {position:2,gender:'male',technicianName:'測試技師乙',items},
    ]}});
  },
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=confirmed]').click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await expect(row).toContainText('合成會員');
 expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(0);
 await row.locator('summary').click();
 await expect(row.getByText('預約技師：測試技師甲')).toBeVisible();
 await expect(row.getByText('預約技師：測試技師乙')).toBeVisible();
 await expect(row.getByText('電話：0900000000')).toBeVisible();
 await expect(row.getByRole('button',{name:/修改此位/})).toHaveCount(0);
 await expect(row.locator('.booking-copy-button:not(.booking-compact-copy-button)')).toHaveCount(0);
 await row.locator('summary').click();
 await expect(row.getByText('電話：0900000000')).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(1);
});

test('native booking detail ignores a late contact response after collapsing its card',async({page})=>{
 const id='70000000-0000-4000-8000-000000000042',updatedAt='2099-01-08T02:00:00.123456Z';
 let release, notify;
 const gate=new Promise(resolve=>{release=resolve;});
 const requested=new Promise(resolve=>{notify=resolve;});
 const {queueTab}=await openRootPending(page,{
  onStatusRecords:({ok})=>ok({bookings:[{bookingId:id,updatedAt,status:'confirmed',bookingDate:'2099-01-09',
    startTime:'14:30',endTime:'15:30',memberDisplayName:'測試收合卡片',bookingSource:'member'}]}),
  onRecordDetail:async({ok})=>{
   notify();
   await gate;
   return ok({bookingId:id,updatedAt,frontdeskReplacement:false,contact:{bookingId:id,contactPhone:'0900000002'},
    group:{partySize:0,participants:[]}});
  },
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=confirmed]').click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await row.locator('summary').click();
 await requested;
 await expect(row.getByRole('status')).toContainText('正在讀取聯絡資料');
 await row.locator('summary').click();
 await expect(row.getByRole('status')).toHaveCount(0);
 const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.record.detail');
 release();
 await late;
 await expect(row.getByText('電話：0900000002')).toHaveCount(0);
});

for(const replacement of [false,true]) test('native verified clipboard uses the scoped route and preserves booking privacy: '+replacement,async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async value=>{(window.fixtureBookingCopies ||= []).push(value);},
 }}));
 const id='70000000-0000-4000-8000-000000000043',updatedAt='2099-01-08T02:00:00.123456Z';
 const items=[{serviceTitle:'合成指壓',quantity:1}];
 const {queueTab,calls}=await openRootPending(page,{
  onStatusRecords:({ok,body})=>ok({bookings:[{bookingId:id,updatedAt,
   status:body.view==='all'?'cancelled':'confirmed',bookingDate:'2099-01-09',startTime:'14:30',endTime:'15:30',
   memberDisplayName:'合成會員',bookingSource:replacement?'phone':'member',frontdeskReplacement:replacement,items}]}),
  onRecordDetail:({ok})=>ok({bookingId:id,updatedAt,partySize:1,frontdeskReplacement:replacement,
   contact:replacement?null:{bookingId:id,contactSurname:'林',contactSalutation:'ms',contactPhone:'0900000033'},
   group:{partySize:1,participants:[{position:1,gender:'female',technicianName:'測試技師（主要技師）',items}]}}),
 });
 await queueTab.click();
 await page.locator(replacement?'[data-booking-filter=all]':'[data-booking-filter=confirmed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await expect(card).toBeVisible();
 const action=card.locator('.booking-copy-button:not(.booking-compact-copy-button)');
 await expect(action).toHaveCount(0);
 await card.locator('summary').click();
 await expect(action).toBeEnabled({timeout:3500});
 await action.click();
 // The public route may still be resolving; never write partial text while it is pending.
 await expect.poll(async()=>Boolean(await action.getAttribute('title'))||
  await page.evaluate(()=>Boolean(window.fixtureBookingCopies?.length))).toBe(true);
 if(await action.getAttribute('title'))await action.click();
 await expect.poll(()=>page.evaluate(()=>window.fixtureBookingCopies?.length||0)).toBe(1);
 const copied=await page.evaluate(()=>window.fixtureBookingCopies||[]);
 expect(copied).toHaveLength(1);
 expect(copied[0]).toContain('日期：2099-01-09\n時間：14:30');
 expect(copied[0]).toContain('預約項目：合成指壓\n預約技師：測試技師');
 expect(copied[0]).toMatch(/\n\nhttps:\/\/liff.line.me\/2010791619-rootfixture\?business=native-booking-confirm-ui$/);
 if(replacement){
  expect(copied[0]).toMatch(/^------取消預約-----\n/);
  expect(copied[0]).toContain('預約來源：櫃檯人員');
  expect(copied[0]).not.toMatch(/電話：|預約人：|合成會員/);
 }else{
  expect(copied[0]).toContain('預約人：林小姐\n電話：0900000033');
  expect(copied[0]).not.toContain('取消預約');
 }
 expect(calls.filter(c=>c.action==='admin.booking.group.details')).toHaveLength(0);
 await card.locator('summary').click();
 await expect(action).toHaveCount(0);
});

test('native verified clipboard never writes after collapsing during public route lookup',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{
  writeText:async value=>{(window.fixtureBookingCopies ||= []).push(value);},
 }}));
 const id='70000000-0000-4000-8000-000000000044',updatedAt='2099-01-08T02:00:00.123456Z';
 let release, notify;
 const gate=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{notify=resolve;});
 const items=[{serviceTitle:'合成指壓',quantity:1}];
 const {queueTab}=await openRootPending(page,{
  onFrontdeskPublic:async()=>{notify();await gate;},
  onStatusRecords:({ok})=>ok({bookings:[{bookingId:id,updatedAt,status:'confirmed',bookingDate:'2099-01-09',
   startTime:'14:30',endTime:'15:30',memberDisplayName:'合成會員',bookingSource:'member',items}]}),
  onRecordDetail:({ok})=>ok({bookingId:id,updatedAt,partySize:1,frontdeskReplacement:false,
   contact:{bookingId:id,contactSurname:'林',contactSalutation:'ms',contactPhone:'0900000033'},
   group:{partySize:1,participants:[{position:1,gender:'female',technicianName:'甲',items}]}}),
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=confirmed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await card.locator('summary').click();
 await started;
 const copy=card.locator('.booking-copy-button:not(.booking-compact-copy-button)');
 await copy.click();
 await expect(copy).toBeDisabled();
 await expect(copy).toHaveText('正在確認櫃檯入口…');
 await card.locator('summary').click();
 await expect(card.getByText('電話：0900000033')).toHaveCount(0);
 const late=page.waitForResponse(res=>new URL(res.url()).pathname==='/functions/v1/frontdesk-api');
 release();
 await late;
 expect(await page.evaluate(()=>window.fixtureBookingCopies||[])).toHaveLength(0);
});

test('native root copies a selected booking-calendar day through its workbench',async({page})=>{
 await page.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.fixtureDayCopy=value;}}}));
 const {calls}=await openRootPending(page,{onDayCopy:({ok,body,shop})=>{
  expect(body).toEqual({action:'admin.booking.calendar.day-copy',business:shop,surface:'admin',
   workbenchSession:'d'.repeat(64),date:'2026-12-15'});
  return ok({date:body.date,bookings:['甲','乙'].map((name,i)=>({
   startAt:body.date+' '+(10+i)+':00',endAt:body.date+' '+(11+i)+':00',
   status:'confirmed',name,phone:'0900000000',services:['腳底60分'],technicianNames:['06'],partySize:1,
  }))});
 }});
 const workspace=page.locator('#bookingOverviewCalendarWorkspace');
 await expect(workspace).toBeVisible();
 expect(calls.filter(x=>x.action==='admin.booking.calendar.day-copy')).toHaveLength(0);
 await workspace.locator('[data-calendar-month-picker]').fill('2026-12');
 await workspace.locator('[data-booking-calendar-date="2026-12-15"] button').first().click();
 const copy=workspace.getByRole('button',{name:'複製當日預約'});
 await expect(copy).toBeEnabled({timeout:4000});
 await copy.click();
 await expect(workspace).toContainText('請再按一次複製');
 expect(await page.evaluate(()=>window.fixtureDayCopy)).toBeUndefined();
 await expect(copy).toBeEnabled();await copy.click();
 await expect.poll(()=>page.evaluate(()=>window.fixtureDayCopy)).toContain('預約人：甲');
 const text=await page.evaluate(()=>window.fixtureDayCopy);
 expect(text).toContain('預約人：甲');
 expect(text).toContain('──────────');
 expect(text).toContain('預約人：乙');
 expect(text).toContain('預約技師：06');
 expect(text).toMatch(/\n\nhttps:\/\/liff.line.me\/2010791619-rootfixture\?business=native-booking-confirm-ui$/);
 expect(calls.filter(x=>x.action==='admin.booking.calendar.day-copy')).toHaveLength(1);
});

test('native root never uses merchant LINE rename lookup on entry or cached return', async({page})=>{
 const {calls,queueTab}=await openRootPending(page);
 const bootCount=()=>calls.filter(c=>c.action==='admin.bootstrap').length;
 const before=bootCount();
 expect(before).toBeGreaterThan(0);
 const rename=page.locator('#merchantNameAdminButton');
 await expect(rename).toHaveCount(1);
 await expect(rename).toBeHidden();
 await page.evaluate(()=>{
  dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
  dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
 });
 await expect.poll(bootCount).toBe(before+1);
 await expect(page.locator('#adminView')).toBeVisible();
 await expect(queueTab).toBeVisible();
 await expect(rename).toBeHidden();
 expect(calls.filter(c=>c.action.startsWith('platform.merchant-name.'))).toEqual([]);
});

test('AC-QUEUE-CARD: native pending renders shared summary and statuses without fetching contact',async({page})=>{
 const {queueTab,card,calls}=await openRootPending(page);
 await queueTab.click();
 await expect(card).toBeVisible();
 await expect(card.locator('.booking-received-phone, [data-booking-copy-phone]')).toHaveCount(0);
 await card.locator('summary').click();
 await expect(card.locator('.booking-received-summary .booking-received-datetime')).toContainText('10:00–11:00');
 const participants=card.locator('.booking-received-summary .booking-group-admin-details');
 await expect(participants).toContainText('合成技師');
 await expect(participants).toContainText('合成服務項目');
 await expect(card.locator('.booking-admin-booking-heading .status-pending')).toHaveText('待確認');
 await expect(card.locator('.booking-received-phone')).toHaveCount(0);
 await expect(card.locator('.booking-received-summary')).not.toContainText('總金額');
 expect(calls.filter(x=>x.action==='admin.booking.record.detail')).toHaveLength(0);
 await card.locator('summary').click();
 await expect(card.locator('.booking-received-summary')).toBeHidden();
});

for(const rejecting of [false,true])test('native root opens only the pending queue and '+(rejecting?'rejects':'confirms')+' without merchant LINE on mobile',async({page})=>{
 const {queueTab,calls,card,queueReads,count,reason,modifiedId}=await openRootPending(page,{rejectTest:rejecting,featureOverrides:{points:true},bookingSummary:({confirmed})=>({
  pendingCount:(rejecting?2:1)-(confirmed?1:0),accessibleReceiptPendingCount:3,
 })});
 await queueTab.click();
 await card.locator('summary').click();
 await expect(count).toHaveText(rejecting?'（5）':'（4）');
 expect(queueReads()).toHaveLength(1);
 await expect(card).toContainText('合成服務項目');
 await expect(card.getByRole('button',{name:'不通過',exact:true})).toHaveCount(0);
 await expect(card.locator('summary [data-booking-admin-action=copy-booking]')).toHaveCount(1);
 await expect(card.locator(':scope > :not(summary) [data-booking-admin-action=copy-booking]')).toHaveCount(0);
 expect(calls.filter(x=>x.action==='admin.booking.record.detail')).toHaveLength(0);
 // Registration is an explicit toolbar action, not part of loading the pending queue.
 await expect(page.locator('#bookingAdminPhoneCreateButton')).toBeVisible();
 expect(calls.filter(x=>x.action.startsWith('admin.booking.phone.'))).toHaveLength(0);
 expect(await card.evaluate(n=>n.scrollWidth<=n.clientWidth+1)).toBe(true);
 await card.getByRole('textbox',{name:'管理端說明（選填）'}).fill('處理測試');
 const openReject=card.getByRole('button',{name:'拒絕預約',exact:true});
 if(rejecting){
  const changedCard=page.locator('[data-booking-id="'+modifiedId+'"]');
  await changedCard.locator('summary').click();
  await expect(changedCard.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
  await expect(changedCard.getByRole('button',{name:'拒絕預約',exact:true})).toHaveCount(0);
  await openReject.click();
  const selector=card.getByLabel('拒絕原因');
  await expect(card.getByRole('button',{name:'送出拒絕',exact:true})).toBeDisabled();
  await selector.selectOption(reason.id);
 }else await expect(openReject).toHaveCount(0);
 const confirm=card.getByRole('button',{name:rejecting?'送出拒絕':'確認預約',exact:true});
 const writes=()=>calls.filter(x=>x.action==='admin.booking.status.update');
 let dialog=page.waitForEvent('dialog').then(async modal=>{
  expect(modal.message()).toContain('合成預約人');
  expect(modal.message()).toContain('10:00–11:00');
  if(rejecting)expect(modal.message()).toContain(reason.label);
  await modal.dismiss();
 });
 await confirm.click(); await dialog;
 expect(writes()).toHaveLength(0);
 dialog=page.waitForEvent('dialog').then(modal=>modal.accept());
 await confirm.click(); await dialog;
 await expect(card).toHaveCount(0);
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText(rejecting?'已拒絕預約':'已確認預約');
 expect(calls.filter(x=>x.action==='admin.booking.status.update')).toHaveLength(1);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
 await expect.poll(()=>queueReads().length).toBe(2);
 await expect(count).toHaveText(rejecting?'（4）':'（3）');
 await expect(page.locator('#bookingTab')).toHaveAttribute('data-badge-count',rejecting?'4':'3');
 await expect(page.locator('#bookingAdminStandardModeCount')).toHaveText(rejecting?'1':'0');
 await expect(page.locator('#bookingAdminAccessibleModeCount')).toHaveText('3');
 expect(calls.filter(x=>x.action==='admin.bootstrap')).toHaveLength(2);
});


test('native root pending refresh reads only the queue, merges overlaps and preserves the open note',async({page})=>{
 let release,reads=0;
 const held=new Promise(resolve=>{release=resolve;});
 const {queueTab,card,calls,refresh,queueReads}=await openRootPending(page,{onRead:async({ok,rows})=>{
  if(++reads===2)await held;
  return ok({bookings:rows});
 }});
 await expect(page.locator('#bookingAdminSyncStatus')).toContainText('已同步');
 const start=calls.length;
 await queueTab.click();
 await card.locator('summary').click();
 const note=card.getByRole('textbox');
 await note.fill('未儲存的備註');
 await refresh.evaluate(button=>{
  for(let i=0;i<10;i++)button.click();
  window.dispatchEvent(new Event('member-admin-session-ready'));
 });
 await expect.poll(()=>queueReads().length).toBe(2);
 release();
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('待確認預約已更新');
 await expect(note).toHaveValue('未儲存的備註');
 expect(calls.slice(start).map(c=>c.action)).toEqual(Array(2).fill('admin.booking.pending-confirmations'));
});

test('native root pending queue stays independent of unavailable settings and clears customer data on denial',async({page})=>{
 let denied=false;
 const {queueTab,card,refresh,count}=await openRootPending(page,{failRisk:true,onRead:({r,ok,rows})=>denied?
  r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'預約功能已停用'}}}):ok({bookings:rows})});
 await queueTab.click();
 await expect(card).toBeVisible();
 denied=true;
 await refresh.click();
 await expect(card).toHaveCount(0);
 await expect(page.locator('#bookingAdminQueue')).not.toContainText('合成預約人');
 await expect(count).toHaveText('');
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('停用');
});

test('native root pending discards a delayed reply after leaving and reopening the queue',async({page})=>{
 let release,reads=0;
 const held=new Promise(resolve=>{release=resolve;});
 const {queueTab,card,queueReads}=await openRootPending(page,{onRead:async({ok,rows})=>{
  const old=++reads===1;
  if(old)await held;
  return ok({bookings:old?rows:[]});
 }});
 await queueTab.click();
 await expect.poll(()=>queueReads().length).toBe(1);
 await page.locator('#bookingAdminSettingsSubtab').click();
 await queueTab.click();
 await expect.poll(()=>queueReads().length).toBe(2);
 await expect(page.locator('#bookingAdminQueueEmpty')).toBeVisible();
 const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.pending-confirmations');
 release();
 await (await late).finished();
 await expect(card).toHaveCount(0);
});

test('native root pending clears idle customer data exactly at workbench expiry with no refresh',async({page})=>{
 await page.clock.install({time:new Date('2026-12-13T06:00:00Z')});
 const {queueTab,card,queueReads,count}=await openRootPending(page);
 await queueTab.click();
 await expect(card).toBeVisible();
 await expect(count).toHaveText('（1）');
 await page.clock.fastForward(120001);
 await expect(card).toHaveCount(0);
 await expect(count).toHaveText('');
 await expect(page.locator('#adminView')).toBeHidden();
 expect(await page.evaluate(()=>window.NativeAdminWorkbench.getSession())).toBeNull();
 expect(queueReads()).toHaveLength(1);
});

test('native root pending does not supply customer rows to the operational calendar',async({page})=>{
 const {queueTab,card,calls}=await openRootPending(page);
 await queueTab.click();
 await expect(card).toBeVisible();
 const start=calls.length;
 const published=await page.evaluate(()=>{
  const snapshots=[];
  const receive=event=>snapshots.push(event.detail.bookings.length);
  window.addEventListener('member-admin:booking-snapshot',receive);
  try{window.dispatchEvent(new CustomEvent('member-admin:booking-snapshot-request'));}
  finally{window.removeEventListener('member-admin:booking-snapshot',receive);}
  return snapshots;
 });
 expect(published).toEqual([]);
 await page.locator('#bookingAdminSettingsSubtab').click();
 expect(calls.slice(start).filter(c=>c.action.startsWith('admin.booking.'))).toEqual([]);
});

test('native root pending releases rows on switching to LINE and rejects a late refresh',async({page})=>{
 let reads=0;
 const {promise,resolve}=Promise.withResolvers();
 const {queueTab,card,refresh,count,queueReads}=await openRootPending(page,{onRead:async({ok,rows})=>{
  const version=++reads;
  if(version===2)await promise;
  return ok({bookings:version===3?[]:rows});
 }});
 await queueTab.click();
 await expect(card).toBeVisible();
 await refresh.click();
 await expect.poll(()=>queueReads().length).toBe(2);
 await page.locator('#lineSettingsTab').click();
 await expect(page.locator('#lineSettingsPanel')).toBeVisible();
 let late;
 try{
  expect(await card.count()).toBe(0);
  await expect(count).toHaveText('');
  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingAdminQueueEmpty')).toBeVisible();
  expect(queueReads()).toHaveLength(3);
  late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.pending-confirmations');
 }finally{resolve();}
 await (await late).finished();
 await expect(card).toHaveCount(0);
});

for(const status of [200,409])test('native root pending ignores confirmation after pagehide '+status,async({page})=>{
 const {promise,resolve}=Promise.withResolvers();
 const {queueTab,card,calls,queueReads}=await openRootPending(page,{onConfirm:async({r,ok,id})=>{
  await promise;
  if(status===200)return ok({booking:{bookingId:id,status:'confirmed'}});
  return r.fulfill({status,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'BOOKING_CONFLICT'}}});
 }});
 await queueTab.click();
 await card.locator('summary').click();
 page.once('dialog',modal=>modal.accept());
 await card.getByRole('button',{name:'確認預約',exact:true}).click();
 try{
  await expect.poll(()=>calls.filter(c=>c.action==='admin.booking.status.update').length).toBe(1);
  await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(card).toHaveCount(0);
 }finally{resolve();}
 await expect(page.locator('body')).not.toHaveAttribute('data-admin-booking-pending','true');
 expect(queueReads()).toHaveLength(1);
 await expect(card).toHaveCount(0);
 await expect(page.locator('#bookingAdminQueueMessage')).toHaveText('');
});

test('native root pending conflict reconciles once without retrying the confirmation',async({page})=>{
 let reads=0;
 const {queueTab,card,calls,count,queueReads}=await openRootPending(page,{
  onRead:({ok,rows})=>ok({bookings:++reads===1?rows:[]}),
  onConfirm:({r})=>r.fulfill({status:409,headers:{'Access-Control-Allow-Origin':base},
   json:{ok:false,error:{code:'BOOKING_CONFLICT',message:'預約已更新'}}}),
 });
 await queueTab.click();
 await card.locator('summary').click();
 page.once('dialog',modal=>modal.accept());
 await card.getByRole('button',{name:'確認預約',exact:true}).click();
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('預約已更新');
 await expect(card).toHaveCount(0);
 await expect(count).toHaveText('');
 expect(queueReads()).toHaveLength(2);
 expect(calls.filter(x=>x.action==='admin.booking.status.update')).toHaveLength(1);
});

test('native root pending clears withheld rows on confirmation denial and never replays the write',async({page})=>{
 const {queueTab,card,calls,count}=await openRootPending(page,{onConfirm:({r})=>r.fulfill({
  status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'預約功能已停用'}}})});
 await queueTab.click();
 await card.locator('summary').click();
 page.once('dialog',modal=>modal.accept());
 await card.getByRole('button',{name:'確認預約',exact:true}).click();
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText('停用');
 await expect(card).toHaveCount(0);
 await expect(count).toHaveText('');
 expect(calls.filter(x=>x.action==='admin.booking.status.update')).toHaveLength(1);
});

test('native root issues repeatable direct event tickets to a selected member, not another merchant',async()=>{
 const h=await businessFixture({lineProvider:async()=>{throw new Error('Direct issuance must not call LINE');}});
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:false,events:true,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const member='U'+'4'.repeat(32),owner='U'+'2'.repeat(32);
  const shop=await h.approve(owner,'native-direct-ticket-first',features);
  const other=await h.approve(owner,'native-direct-ticket-second',features);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261111122500_event_ticket_friend_transfer.sql','20261111122600_event_ticket_friend_transfer_tenant.sql','20261126093000_repeatable_event_ticket_gifts.sql','20261212204500_root_native_member_direct_event_ticket.sql','20261205162700_merchant_operator_action_grants.sql','20261211092000_merchant_owner_operation_grants.sql','20261211055200_friend_coupon_line_notice.sql','20261213111500_merchant_member360_direct_awards.sql','20261214170000_member360_direct_award_tier_label.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  // The reduced fixture omits the wider automatic-issuer migrations.
  // Load the actual ticket-type policy used by the direct issuance RPC.
  const policy=fs.readFileSync(path.join(root,'supabase/migrations/20261205162100_event_ticket_type_issuance.sql'),'utf8');
  await h.db.exec(policy.split('CREATE FUNCTION platform_private.guard_activity_ticket_definition()')[0]);
  const schema=shop=>'business_'+shop.id.replaceAll('-','');
  const future=await h.approve(owner,'native-direct-ticket-future',features);
  const futureContract=await h.db.query(
   "select exists(select 1 from information_schema.columns where table_schema=$1 and table_name='event_ticket_claims' and column_name='administrator_issued') as source_installed,"+
   " strpos(pg_get_functiondef(to_regprocedure(format('%I.redeem_event_ticket(text,text,jsonb)',$1))),'v_claim.administrator_issued')>0 as policy_installed",
   [schema(future)]);
  expect(futureContract.rows[0]).toEqual({source_installed:true,policy_installed:true});
  const seed=async tenant=>{
   const s=schema(tenant);
   const {rows:[event]}=await h.db.query('insert into '+s+`.event_tickets(event_ticket_id,title,ticket_type,status,allowed_tier_keys,created_by,updated_by)
     values('DIRECT-FIXTURE','合成活動票券','coupon','active',array['platinum'],$1,$1) returning id`,[owner]);
   const {rows:[m]}=await h.db.query('insert into '+s+`.members(line_user_id,member_code,display_name,status) values($1,'DIRECT-MEMBER','合成會員','active') returning id`,[member]);
   const {rows:[terms]}=await h.db.query('insert into '+s+`.membership_terms(version,title,body,scope,status,created_by,updated_by)
     values('direct-award-fixture','Fixture','Fixture','production','active',$1,$1) returning id`,[owner]);
   await h.db.query('insert into '+s+'.membership_consents(member_id,terms_id) values($1,$2)',[m.id,terms.id]);
   await h.db.query('update '+s+".members set membership_status='active' where id=$1",[m.id]);
   return event.id;
  };
  const event=await seed(shop),otherEvent=await seed(other);
  await h.db.query('insert into '+schema(shop)+`.event_tickets(event_ticket_id,title,ticket_type,status,allowed_tier_keys,created_by,updated_by)
   values('DIRECT-DRAFT','合成草稿','coupon','draft',array['platinum'],$1,$1)`,[owner]);
  const business=shop.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchange=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchange.status).toBe(200);
  const input={action:'admin.member-event-tickets.issue',business,surface,workbenchSession:exchange.body.data.session,
   eventId:event,lineUserId:member,requestId:crypto.randomUUID()};
  const call=async (extra={})=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...input,...extra})}));
   return {status:response.status,body:await response.json()};
  };
  const catalog = await call({action:'admin.member-event-tickets.catalog',lineUserId:undefined,eventId:undefined,requestId:undefined});
  expect(catalog.status,JSON.stringify({body:catalog.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect(catalog.body.data.tickets).toEqual([{eventId:event,title:'合成活動票券',type:'coupon',endsOn:null,minimumTierLabel:'最低：白金會員'}]);
  await h.db.query('update '+schema(shop)+".membership_tier_settings set tier_label='合成白金特權' where tier_key='platinum'");
  const catalogCall=()=>call({action:'admin.member-event-tickets.catalog',lineUserId:undefined,eventId:undefined,requestId:undefined});
  expect((await catalogCall()).body.data.tickets[0].minimumTierLabel).toBe('最低：合成白金特權');
  await h.db.query(`update platform_private.tenants set entitlements=coalesce(entitlements,'{}'::jsonb)||'{"membershipTierEnabled":false}'::jsonb where id=$1`,[shop.id]);
  expect((await catalogCall()).body.data.tickets[0].minimumTierLabel).toBe('不限階級');
  await h.db.query("update platform_private.tenants set entitlements=entitlements-'membershipTierEnabled' where id=$1",[shop.id]);
  const first=await call();
  expect(first.status,JSON.stringify({body:first.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect(first.body.data).toMatchObject({sourceLabel:'管理員發放'});
  expect((await call()).body.data.claimId).toBe(first.body.data.claimId);
  const second=await call({requestId:crypto.randomUUID()});
  expect(second.status,JSON.stringify({body:second.body,sql:h.rpc.lastError?.message})).toBe(200);
  expect(second.body.data.claimId).not.toBe(first.body.data.claimId);
  expect((await call({eventId:otherEvent,requestId:crypto.randomUUID()})).status).toBe(404);
  const rows=tenant=>h.db.query('select claim_id from '+schema(tenant)+'.event_ticket_claims');
  expect((await rows(shop)).rows).toHaveLength(2);
  expect((await rows(other)).rows).toEqual([]);
  const s=schema(shop);
  const {rows:[current]}=await h.db.query('select id from '+s+'.members where line_user_id=$1',[member]);
  await h.db.query('insert into '+s+`.event_ticket_claims
   (claim_id,event_ticket_id,member_id,ticket_type,ticket_title,status)
   values('ORDINARY-SAME-TEMPLATE',$1,$2,'coupon','普通票券','claimed')`,[event,current.id]);
  const validate=claim=>h.db.query('select '+s+'.validate_snapshot_ticket_selection($1::uuid,null::uuid,$2::jsonb) as selected',
   [current.id,JSON.stringify([{kind:'event',id:claim}])]);
  await expect(validate('ORDINARY-SAME-TEMPLATE')).rejects.toThrow('BOOKING_BENEFIT_NOT_AVAILABLE');
  const validated=await validate(first.body.data.claimId);
  expect(validated.rows[0].selected).toMatchObject([{kind:'event',id:first.body.data.claimId}]);
  const count=await h.db.query('select '+s+'.count_today_usable_event_tickets($1) as result',[member]);
  expect(count.rows[0].result).toMatchObject({availableTodayCount:2});
  const supports=await h.db.query(
   "select has_function_privilege('authenticated','public.platform_root_native_member_direct_event_ticket(text,text,text,uuid,uuid)','execute') as can_issue,"+
   " has_column_privilege('authenticated',$1,'administrator_issued','update') as can_change_source",
   [s+'.event_ticket_claims']);
  expect(supports.rows[0]).toEqual({can_issue:false,can_change_source:false});
  const redeem=claim=>h.db.query('select '+s+'.redeem_event_ticket($1,$2,null::jsonb) as result',[member,claim]);
  await expect(redeem('ORDINARY-SAME-TEMPLATE')).rejects.toThrow('TIER_NOT_ALLOWED');
  const redeemed=await redeem(second.body.data.claimId);
  expect(redeemed.rows[0].result).toMatchObject({claimId:second.body.data.claimId,alreadyUsed:false});
  await expect(redeem(first.body.data.claimId)).rejects.toThrow('EVENT_TICKET_DAILY_LIMIT_REACHED');
  await h.db.query('update '+s+".event_tickets set ends_on='2000-01-01' where id=$1",[event]);
  await expect(validate(first.body.data.claimId)).rejects.toThrow('BOOKING_BENEFIT_NOT_AVAILABLE');
  // The same request can confirm an earlier success even after closure;
  // a different request rejected after that lookup has never issued a ticket.
  expect((await call()).body.data.claimId).toBe(first.body.data.claimId);
  expect(await call({requestId:crypto.randomUUID()})).toMatchObject({
   status:409,body:{error:{code:'PLATFORM_DIRECT_EVENT_TICKET_CLOSED'}},
  });
  expect((await rows(shop)).rows).toHaveLength(3);
  await h.db.query('update '+s+'.event_tickets set ends_on=null where id=$1',[event]);
  const permission='events.member360-direct-award',operator='U'+'6'.repeat(32),featuresGranted={membership:true,events:true};
  const dbCall=async (name,args)=>(await h.db.query('select public.'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+') as result',args)).rows[0].result;
  const issue=(actor=owner,tenant=shop.id,requestId=crypto.randomUUID(),awardId=event,notice=false)=>dbCall(
    'platform_merchant_member_direct_event_ticket',[tenant,actor,new Date(Date.now()+1000).toISOString(),member,awardId,requestId,notice]);
  const catalogFor=(actor,tenant=shop.id)=>dbCall('platform_merchant_member_event_ticket_catalog',[tenant,actor,new Date(Date.now()+1000).toISOString()]);
  const ownerGrant=(version,grants,features=featuresGranted)=>dbCall('platform_root_save_merchant_owner_permissions',
    [h.root,shop.id,owner,version,features,grants]);
  await expect(catalogFor(owner)).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  await expect(ownerGrant(0,[permission],{events:true})).rejects.toThrow('PLATFORM_INVALID_ENTITLEMENTS');
  await ownerGrant(0,['events.grant']);
  await expect(issue()).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  await ownerGrant(1,[permission]);
  expect((await catalogFor(owner)).tickets.map(x=>x.eventId)).toEqual([event]);
  await expect(issue(owner,other.id)).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  const merchantRequest=crypto.randomUUID(),merchantGranted=await issue(owner,shop.id,merchantRequest);
  expect(merchantGranted.sourceLabel).toBe('管理員發放');
  expect(await issue(owner,shop.id,merchantRequest)).toEqual(merchantGranted);
  await ownerGrant(2,[]);
  await expect(issue(owner,shop.id,merchantRequest)).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  await h.db.query(`insert into platform_private.merchant_admin_grants(tenant_id,login_line_user_id) values($1,$2)`,[shop.id,operator]);
  const operatorGrant=(version,actions)=>dbCall('platform_root_review_merchant_operator',
    [h.root,shop.id,operator,version,'active',{...featuresGranted,_actionGrants:actions}]);
  await operatorGrant(1,['events.grant']);
  await expect(issue(operator)).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  await operatorGrant(2,[permission]);
  expect((await catalogFor(operator)).tickets.map(x=>x.eventId)).toEqual([event]);
  await expect(issue(operator,shop.id,crypto.randomUUID(),otherEvent)).rejects.toThrow('PLATFORM_DIRECT_EVENT_TICKET_NOT_FOUND');
  const operatorRequest=crypto.randomUUID();
  const operatorGranted=await issue(operator,shop.id,operatorRequest,event,true);
  expect(operatorGranted.notification).toBe('queued');
  expect(await issue(operator,shop.id,operatorRequest,event,true)).toEqual(operatorGranted);
  await expect(issue(operator,shop.id,operatorRequest,event,false)).rejects.toThrow('PLATFORM_REQUEST_CONFLICT');
  await operatorGrant(3,[]);
  await expect(catalogFor(operator)).rejects.toThrow('OPERATOR_ACTION_FORBIDDEN');
  expect((await h.db.query(`select actor_role,actor_line_user_id from ${s}.audit_logs where target_id in ($1,$2) order by actor_line_user_id`,
    [merchantGranted.claimId,operatorGranted.claimId])).rows).toEqual([
      {actor_role:'admin',actor_line_user_id:owner},{actor_role:'admin',actor_line_user_id:operator},
    ]);
  const noticeRows=(await h.db.query(`select request_id,line_user_id,message_text from ${s}.scheduled_grant_messages
   where created_by='direct-event-award-automation'`)).rows;
  expect(noticeRows).toEqual([{request_id:'DIRECT-EVENT-AWARD-'+operatorGranted.claimId,
   line_user_id:member,message_text:'你已收到管理員發放的活動票券「合成活動票券」。請到活動票券查看。'}]);
  expect((await h.db.query('select request_id from '+s+'.claim_due_grant_messages(10,true)')).rows).toEqual([]);
  expect((await h.db.query('select request_id from '+s+'.claim_due_grant_messages(10,true,true)')).rows)
   .toEqual([{request_id:noticeRows[0].request_id}]);
  expect((await h.db.query('select request_id from '+s+'.claim_due_grant_messages(10,true,true)')).rows).toEqual([]);
  expect((await rows(shop)).rows).toHaveLength(5);
  expect((await rows(other)).rows).toEqual([]);

 }finally{await h.db.close();}
});

test('native root service grant catalog lists only active services for the selected merchant',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:true,events:false,calendar:false,integrations:false,booking:true,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-service-grant-one',features);
  const second=await h.approve('U'+'2'.repeat(32),'native-service-grant-two',features);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261212171000_root_native_service_item_grants.sql','20261224100000_service_grant_catalog_categories.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const seed=async(shop,title,active)=>{
   const schema='business_'+shop.id.replaceAll('-','');
   await h.db.query('insert into '+schema+".booking_service_types(name) values('測試分類') on conflict do nothing");
   const {rows}=await h.db.query('insert into '+schema+".booking_services(title,duration_minutes,service_type,is_active,counts_toward_membership,requires_companion_service,created_by) values($1,31,'測試分類',$2,true,false,'catalog-fixture') returning id",[title,active]);
   return rows[0].id;
  };
  const active=await seed(first,'本店服務',true);
  await seed(first,'本店停用服務',false);
  await seed(second,'另一店服務',true);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const args={action:'admin.service-grants.catalog',business,surface,workbenchSession:exchanged.body.data.session};
  const call=async(overrides={})=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...args,...overrides})}));
   return {status:response.status,body:await response.json()};
  };
  const catalog=await call();
  expect(catalog.status,JSON.stringify(catalog.body)).toBe(200);
  expect(catalog.body.data.serviceTypes).toContain('測試分類');
  expect(catalog.body.data.services.map(({priceAmount,...item})=>item)).toEqual([
   {serviceId:active,title:'本店服務',serviceType:'測試分類',durationMinutes:31,countsTowardMembership:true,requiresCompanionService:false},
   {serviceId:'00000000-0000-4000-8000-000000000010',title:'到店準備',serviceType:null,durationMinutes:10,countsTowardMembership:false,requiresCompanionService:false},
  ]);
  expect(catalog.body.data.services.every(item=>typeof item.priceAmount==='number')).toBe(true);
  expect((await call({business:second.slug})).status).toBeGreaterThanOrEqual(400);
  expect((await call({tenantId:second.id})).status).toBe(400);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{points}','false') where id=$1",[first.id]);
  expect((await call()).status).toBe(403);
  const rpc='public.platform_root_native_service_grant_catalog(text,text)';
  expect((await h.db.query("select has_function_privilege('anon',$1,'execute') anon,has_function_privilege('authenticated',$1,'execute') authenticated",[rpc])).rows[0])
   .toEqual({anon:false,authenticated:false});
 }finally{await h.db.close();}
});

test('native root previews service time and points without changing member balances',async()=>{
 const h=await businessFixture({lineProvider:async()=>{throw new Error('Service grant must never call LINE');}});
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:true,events:false,calendar:false,integrations:false,booking:true,testing:false,usage:false};
  const shop=await h.approve('U'+'2'.repeat(32),'native-service-preview',features);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261212145000_root_native_member_manual_grant.sql','20261212171000_root_native_service_item_grants.sql','20261221040000_root_native_member_grant_notification.sql'])
   await h.db.exec(fs.readFileSync(path.join(root,'supabase/migrations',file),'utf8'));
  const schema='business_'+shop.id.replaceAll('-','');
  const one=async(sql,args=[])=>(await h.db.query(sql,args)).rows[0];
  const lineUserId='U'+'9'.repeat(32);
  const member=await one('insert into '+schema+".members(line_user_id,display_name,member_code,status) values($1,'合成會員','ROOTPREVIEW','active') returning id",[lineUserId]);
  const terms=await one('insert into '+schema+".membership_terms(version,title,body,scope,status,created_by,updated_by) values('preview-fixture','Fixture','Fixture','production','active','fixture','fixture') returning id");
  await h.db.query('insert into '+schema+'.membership_consents(member_id,terms_id) values($1,$2)',[member.id,terms.id]);
  await h.db.query('update '+schema+".members set membership_status='active' where id=$1",[member.id]);
  const type=await one('insert into '+schema+".booking_service_types(name) values('測試服務') returning id");
  const card=await one('insert into '+schema+".point_cards(card_id,title,status,created_by,updated_by) values('FIXTURE-PREVIEW','測試集點','active','fixture','fixture') returning id");
  await h.db.query('insert into '+schema+'.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point) values($1,$2,30)',[type.id,card.id]);
  const service=await one('insert into '+schema+".booking_services(title,duration_minutes,service_type,is_active,counts_toward_membership,requires_companion_service,created_by) values('測試 31 分',31,'測試服務',true,true,false,'fixture') returning id");
  const business=shop.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const args={action:'admin.service-grants.preview',business,surface,workbenchSession:exchanged.body.data.session,lineUserId,items:[{serviceId:service.id,quantity:2}]};
  const totals=()=>one('select (select count(*)::int from '+schema+'.service_time_entries where member_id=$1) minutes,(select count(*)::int from '+schema+'.point_entries where member_id=$1) points',[member.id]);
  const before=await totals();
  const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify(args)}));
  const body=await response.json();
  expect(response.status,JSON.stringify(body)).toBe(200);
  expect(body.data.preview).toMatchObject({
   totalMinutes:62,serviceMinutes:62,points:[{cardId:'FIXTURE-PREVIEW',cardTitle:'測試集點',amount:2}],
   items:[{serviceId:service.id,quantity:2,durationMinutes:31}],
  });
  const merchantAdmin='U'+'2'.repeat(32);
  const legacy=await one('select '+schema+'.preview_service_member_grant($1,$2,$3) preview',[merchantAdmin,lineUserId,JSON.stringify(args.items)]);
  expect(body.data.preview).toEqual(legacy.preview);
  expect(await totals()).toEqual(before);
  const submit=async(expectedPreview,requestId,items=args.items)=>{
   const write=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify({...args,action:'admin.service-grants.add',items,requestId,expectedPreview})}));
   return {status:write.status,body:await write.json()};
  };
  const requestId=crypto.randomUUID();
  const expected=body.data.preview;
  await h.db.query('update '+schema+'.booking_services set duration_minutes=32 where id=$1',[service.id]);
  const stale=await submit(expected,requestId);
  expect(stale.body).toMatchObject({ok:false,error:{code:'SERVICE_GRANT_PREVIEW_STALE'}});
  expect(stale.status).toBe(409);
  expect(await totals()).toEqual(before);
  const refresh=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify(args)}));
  const fresh=(await refresh.json()).data.preview;
  expect(fresh.serviceMinutes).toBe(64);
  const applied=await submit(fresh,requestId);
  expect(applied.status,JSON.stringify(applied.body)).toBe(200);
  expect(applied.body.data.grant).toMatchObject({applied:true,preview:fresh});
  const replayed=await submit(fresh,requestId);
  expect(replayed.body.data.grant).toMatchObject({applied:false,alreadyApplied:true});
  expect((await submit(fresh,requestId,[{serviceId:service.id,quantity:1}])).status).toBe(409);
  expect(await totals()).toEqual({minutes:before.minutes+1,points:before.points+1});
  expect(await one('select coalesce(sum(minutes),0)::int minutes from '+schema+'.service_time_entries where member_id=$1',[member.id])).toEqual({minutes:64});
  expect(await one('select coalesce(sum(amount),0)::int points from '+schema+'.point_entries where member_id=$1',[member.id])).toEqual({points:2});
  expect(await one('select actor_line_user_id,actor_role from '+schema+".audit_logs where action='admin.service-grants.add' and target_id=$1",[lineUserId]))
   .toEqual({actor_line_user_id:h.root,actor_role:'platform-root'});

  const countEvents=()=>one('select count(*)::int as n from '+schema+".realtime_events where scope='all' and event_type='admin.member-grants.add'");
  expect(await countEvents()).toEqual({n:1});
  const blocked=crypto.randomUUID();
  await h.db.exec(`create function platform_private.fixture_cancel_service_grant() returns trigger language plpgsql as $$
   begin raise exception 'FIXTURE_FORCE_ROLLBACK'; end $$;
   create trigger fixture_cancel_service_grant before insert on platform_private.requests
   for each row when (NEW.request_id='${blocked}'::uuid) execute function platform_private.fixture_cancel_service_grant();`);
  expect((await submit(fresh,blocked)).status).toBe(503);
  expect(await totals()).toEqual({minutes:before.minutes+1,points:before.points+1});
  expect(await countEvents()).toEqual({n:1});
  expect(await one('select count(*)::int n from platform_private.requests where request_id=$1',[blocked])).toEqual({n:0});
  await h.db.query("update platform_private.super_admins set enabled=false where line_user_id=$1",[h.root]);
  expect((await submit(fresh,requestId)).status).toBe(403);
 }finally{await h.db.close();}
});

test('native root manual service-time grants require the selected merchant and preserve grant idempotency',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-manual-grants-one',features);
  const second=await h.approve('U'+'2'.repeat(32),'native-manual-grants-two',features);
  const read=name=>fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql','20261212145000_root_native_member_manual_grant.sql','20261212171000_root_native_service_item_grants.sql','20261221040000_root_native_member_grant_notification.sql'])await h.db.exec(read(file));
  const business=first.slug,surface='admin',member='U'+'9'.repeat(32);
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const seed=async(shop,code)=>{
   const schema='business_'+shop.id.replaceAll('-','');
   const {rows}=await h.db.query('insert into '+schema+".members(line_user_id,display_name,member_code,status) values($1,'測試會員',$2,'active') returning id",[member,code]);
   return async()=>(await h.db.query('select count(*)::integer as count,coalesce(sum(minutes),0)::integer as minutes from '+schema+'.service_time_entries where member_id=$1',[rows[0].id])).rows[0];
  };
  const firstTotal=await seed(first,'NATIVE-GRANT-A'),secondTotal=await seed(second,'NATIVE-GRANT-B');
  const payload={action:'admin.member-grants.add',business,surface,workbenchSession:exchanged.body.data.session,
   lineUserId:member,requestId:crypto.randomUUID(),serviceTime:{minutes:40}};
  const call=async args=>{
   const res=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},body:JSON.stringify(args)}));
   return {status:res.status,body:await res.json()};
  };
  const schema='business_'+first.id.replaceAll('-','');
  const unauthorizedPoints={...payload,requestId:crypto.randomUUID(),points:[{cardId:'ROOT-GRANT-CARD',amount:5}]};
  expect((await call(unauthorizedPoints)).body.error.code).toBe('PLATFORM_FEATURE_DISABLED');
  const invalidPreset=await call({...payload,messagePresetId:'NO-LINE'});
  expect(invalidPreset.body,h.rpc.lastError?.message||JSON.stringify(invalidPreset.body)).toMatchObject({ok:false,error:{code:'MESSAGE_PRESET_NOT_AVAILABLE'}});
  expect(invalidPreset.status).toBe(400);
  const grant=await call(payload);
  expect(grant.body,h.rpc.lastError?.message||JSON.stringify(grant.body)).toMatchObject({ok:true});
  expect((await call(payload)).status).toBe(200);
  expect((await call({...payload,business:second.slug})).status).toBe(401);
  expect(await firstTotal()).toEqual({count:1,minutes:40});
  expect(await secondTotal()).toEqual({count:0,minutes:0});
  expect((await call({...payload,serviceTime:{minutes:41}})).body.error.code).toBe('PLATFORM_REQUEST_CONFLICT');
  expect((await h.db.query('select actor_line_user_id,actor_role from '+schema+".audit_logs where action='admin.member-grants.add'")).rows)
   .toEqual([{actor_line_user_id:h.root,actor_role:'platform-root'}]);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{points}','true') where id=$1",[first.id]);
  await h.db.query('insert into '+schema+".point_cards(card_id,title,status,created_by,updated_by) values('ROOT-GRANT-CARD','測試集點卡','active',$1,$1)",[h.root]);
  const rollback={...unauthorizedPoints,points:[{cardId:'ROOT-GRANT-CARD',amount:5},{cardId:'MISSING-CARD',amount:1}]};
  expect((await call(rollback)).body.error.code).toBe('POINT_CARD_NOT_AVAILABLE');
  expect((await h.db.query('select count(*)::integer as count from '+schema+'.point_entries')).rows[0].count).toBe(0);
  const points=await call(unauthorizedPoints);
  expect(points.body,h.rpc.lastError?.message||JSON.stringify(points.body)).toMatchObject({ok:true,data:{applied:true}});
  expect((await call(unauthorizedPoints)).body).toMatchObject({ok:true,data:{applied:false,alreadyApplied:true}});
  expect((await h.db.query('select stamps from '+schema+'.point_balances')).rows).toEqual([{stamps:5}]);
  expect(await firstTotal()).toEqual({count:2,minutes:80});
  await h.db.query(`insert into ${schema}.calendar_items
    (calendar_item_id,title,item_type,starts_on,status,bonus_points_enabled,bonus_points,created_by,updated_by)
    values('ROOT-GRANT-BONUS','測試活動加碼','event',(clock_timestamp() at time zone 'Asia/Taipei')::date,'active',true,3,$1,$1)`,[h.root]);
  const bonusGrant={...unauthorizedPoints,requestId:crypto.randomUUID()};
  expect((await call(bonusGrant)).body).toMatchObject({ok:false,error:{code:'PLATFORM_CALENDAR_GRANT_REQUIRED'}});
  expect((await h.db.query('select stamps from '+schema+'.point_balances')).rows).toEqual([{stamps:5}]);
  expect(await firstTotal()).toEqual({count:2,minutes:80});
  expect((await h.db.query('select count(*)::integer as count from platform_private.requests where request_id=$1',[bonusGrant.requestId])).rows[0].count).toBe(0);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{calendar}','true') where id=$1",[first.id]);
  expect((await call(bonusGrant)).body).toMatchObject({ok:true,data:{applied:true}});
  expect((await h.db.query('select stamps from '+schema+'.point_balances')).rows).toEqual([{stamps:13}]);
  expect(await firstTotal()).toEqual({count:3,minutes:120});
  await h.db.query('update '+schema+".members set status='disabled' where line_user_id=$1",[member]);
  expect((await call({...payload,requestId:crypto.randomUUID()})).body.error.code).toBe('PLATFORM_MEMBER_GRANT_INACTIVE');
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call({...payload,requestId:crypto.randomUUID()})).status).toBe(403);
 }finally{await h.db.close();}
});

test('native root member logout revokes one tenant without changing member or admin status',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-member-logout-one',features);
  const second=await h.approve('U'+'2'.repeat(32),'native-member-logout-two',features);
  const read=name=>fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261212132000_root_native_member_force_logout.sql'])await h.db.exec(read(file));
  const schema='business_'+first.id.replaceAll('-',''),business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=async(action,args={})=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({action,business,surface,workbenchSession:exchanged.body.data.session,...args})}));
   return {status:response.status,body:await response.json()};
  };
  const subject='U'+'9'.repeat(32);
  const otherSchema='business_'+second.id.replaceAll('-','');
  const seed=async (profile,code)=>{
   const member=(await h.db.query(`insert into ${profile}.members(line_user_id,display_name,member_code,status)
    values($1,'測試會員',$2,'active') returning id`,[subject,code])).rows[0].id;
   await h.db.query(`insert into ${profile}.member_presence_sessions(member_id,surface,session_id) values($1,'member',$2)`,[member,'fixture-presence-'+code]);
   return member;
  };
  const id=await seed(schema,'NATIVE-LOGOUT-A'),otherId=await seed(otherSchema,'NATIVE-LOGOUT-B');
  const administrators=profile=>h.db.query(`select line_user_id,role,status from ${profile}.admins order by line_user_id`);
  const beforeAdmins=(await administrators(schema)).rows;
  expect(beforeAdmins.length).toBeGreaterThan(0);
  const insertLegacy=async(profile,member,token)=>h.db.query(`insert into ${profile}.test_login_sessions
   (token_hash,admin_line_user_id,member_id,expires_at) values($1,$2,$3,now()+interval '1 day')`,[token,(await administrators(profile)).rows[0].line_user_id,member]);
  await insertLegacy(schema,id,'a'.repeat(64));
  await insertLegacy(otherSchema,otherId,'b'.repeat(64));
  const payload={lineUserId:subject,requestId:crypto.randomUUID()};
  const ended=await call('admin.member.force-logout',payload);
  expect(ended.body,h.rpc.lastError?.message||JSON.stringify(ended.body)).toMatchObject({ok:true,data:{lineUserId:subject,revokedAt:expect.any(String)}});
  const member=async(profile,target)=>(await h.db.query(`select status,force_logout_after from ${profile}.members where id=$1`,[target])).rows[0];
  const presence=async(profile,target)=>(await h.db.query(`select session_id,offline_reason,offline_at from ${profile}.member_presence_sessions where member_id=$1 order by session_id`,[target])).rows;
  expect(await member(schema,id)).toMatchObject({status:'active',force_logout_after:expect.anything()});
  expect(await member(otherSchema,otherId)).toEqual({status:'active',force_logout_after:null});
  expect(await presence(schema,id)).toMatchObject([{offline_reason:'admin_force_logout',offline_at:expect.anything()}]);
  expect(await presence(otherSchema,otherId)).toMatchObject([{offline_reason:null,offline_at:null}]);
  expect((await administrators(schema)).rows).toEqual(beforeAdmins);
  const legacy=async(profile,member)=>(await h.db.query(`select revoked_reason,revoked_at from ${profile}.test_login_sessions where member_id=$1`,[member])).rows;
  expect(await legacy(schema,id)).toMatchObject([{revoked_reason:'admin_force_logout',revoked_at:expect.anything()}]);
  expect(await legacy(otherSchema,otherId)).toMatchObject([{revoked_reason:null,revoked_at:null}]);

  await h.db.query(`insert into ${schema}.member_presence_sessions(member_id,surface,session_id) values($1,'member','new-session-fixture')`,[id]);
  expect((await call('admin.member.force-logout',payload)).body.data).toEqual(ended.body.data);
  expect((await presence(schema,id)).find(row=>row.session_id==='new-session-fixture')).toMatchObject({offline_at:null});
  expect((await call('admin.member.force-logout',{...payload,lineUserId:'U'+'8'.repeat(32)})).body.error.code).toBe('PLATFORM_REQUEST_CONFLICT');
  expect((await call('admin.member.force-logout',{...payload,business:second.slug})).status).toBe(401);
  expect((await call('admin.member.force-logout',{...payload,idToken:'root'})).status).toBe(400);
  expect((await call('admin.member.force-logout',{...payload,status:'disabled'})).status).toBe(400);
  expect((await h.db.query(`select actor_line_user_id,actor_role,target_id from ${schema}.audit_logs where action='MEMBER_FORCE_LOGOUT'`)).rows)
    .toEqual([{actor_line_user_id:h.root,actor_role:'platform-root',target_id:subject}]);
  expect((await h.db.query(`select scope from ${schema}.realtime_events where event_type='admin.member.force-logout' order by scope`)).rows.map(r=>r.scope))
    .toEqual(['all']);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[first.id]);
  expect(await call('admin.member.force-logout',payload)).toMatchObject({status:403,body:{error:{code:'PLATFORM_FEATURE_DISABLED'}}});
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('admin.member.force-logout',payload)).status).toBe(403);
 }finally{await h.db.close();}
});

test('native root member status is scoped, audited and safe to replay',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:true,points:false,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-member-status-one',features);
  const second=await h.approve('U'+'2'.repeat(32),'native-member-status-two',features);
  const read=name=>fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261212122100_root_native_member_status.sql'])await h.db.exec(read(file));
  const schema='business_'+first.id.replaceAll('-',''),business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=async(action,args={})=>{
   const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:'https://allowed.test'},
    body:JSON.stringify({action,business,surface,workbenchSession:exchanged.body.data.session,...args})}));
   return {status:response.status,body:await response.json()};
  };
  const subject='U'+'9'.repeat(32);
  const original=(await h.db.query(`insert into ${schema}.members(line_user_id,display_name,member_code,status)
    values($1,'測試會員','NATIVE-STATUS-FIXTURE','active') returning updated_at::text as version`,[subject])).rows[0];
  const statusChange={lineUserId:subject,status:'disabled',expectedUpdatedAt:original.version.replace(' ','T').replace(/([+-]\d{2})$/,'$1:00'),requestId:crypto.randomUUID()};
  const statusSaved=await call('admin.member.update',statusChange);
  expect(statusSaved.body,h.rpc.lastError?.message||JSON.stringify(statusSaved.body)).toMatchObject({ok:true,data:{member:{lineUserId:subject,status:'disabled'}}});
  expect((await h.db.query(`select status from ${schema}.members where line_user_id=$1`,[subject])).rows[0].status).toBe('disabled');
  expect((await call('admin.member.update',statusChange)).body.data).toEqual(statusSaved.body.data);
  expect((await call('admin.member.update',{...statusChange,status:'active'})).body.error.code).toBe('PLATFORM_REQUEST_CONFLICT');
  expect((await call('admin.member.update',{...statusChange,status:'active',requestId:crypto.randomUUID()})).body.error.code).toBe('PLATFORM_CONFLICT');
  expect((await call('admin.member.update',{...statusChange,profile:{surname:'不應改'}})).status).toBe(400);
  expect((await call('admin.member.update',{...statusChange,idToken:'root'})).status).toBe(400);
  expect((await call('admin.member.update',{...statusChange,business:second.slug})).status).toBe(401);
  expect((await h.db.query(`select actor_line_user_id,actor_role,target_id from ${schema}.audit_logs where action='ADMIN_MEMBER_UPDATE'`)).rows)
    .toEqual([{actor_line_user_id:h.root,actor_role:'platform-root',target_id:subject}]);
  expect((await h.db.query(`select scope from ${schema}.realtime_events where event_type='admin.member.update' order by scope`)).rows.map(r=>r.scope))
    .toEqual(['admin','calendar','event','member','points']);
  const resumed=await call('admin.member.update',{...statusChange,status:'active',requestId:crypto.randomUUID(),expectedUpdatedAt:statusSaved.body.data.member.updatedAt});
  expect(resumed.body).toMatchObject({ok:true,data:{member:{lineUserId:subject,status:'active'}}});
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[first.id]);
  expect(await call('admin.member.update',statusChange)).toMatchObject({status:403,body:{error:{code:'PLATFORM_FEATURE_DISABLED'}}});
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('admin.member.update',statusChange)).status).toBe(403);
 }finally{await h.db.close();}
});

for (const failure of ['network','closed on retry','HTTP 503','invalid JSON envelope','LINE 503','pagehide','feature denied']) test('native Member 360 awards a selected event ticket and retries the same issuance: '+failure,async({page})=>{
 const closedOnRetry=failure==='closed on retry', notify=failure==='LINE 503';
 const calls=[], shop='native-event-award-ui', eventId='70000000-0000-4000-8000-000000000001';
 const replacementId='70000000-0000-4000-8000-000000000002';
 let closed=false;
 const member={lineUserId:'U'+'9'.repeat(32),displayName:'合成會員',memberCode:'MEM-EVENT-FIXTURE',status:'active',membershipStatus:'active'};
 const features={membership:true,points:false,events:true,calendar:false,booking:false};
 let networkFailed=false, readFailed=false;
 await page.setViewportSize({width:320,height:740});
 await page.addInitScript(business=>{
  sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
   business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
  }));
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  const memberPage={page:1,pageSize:100,total:1,totalPages:1};
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'商家'},
   role:'總管理員',features,memberPage,stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:[member],memberPage});
  if(b.action==='admin.member-records.list')return ok({member,records:{},counts:{}});
  if(b.action==='admin.member-event-tickets.catalog'){
   if(!readFailed){readFailed=true;return r.abort();}
   return ok({tickets:[{eventId:closed?replacementId:eventId,title:closed?'另一張活動券':'合成活動券',type:'coupon',endsOn:null}]});
  }
  if(b.action==='admin.member-event-tickets.issue'){
   expect(b).toMatchObject({lineUserId:member.lineUserId,eventId:closed?replacementId:eventId});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b).not.toHaveProperty('messagePresetId');
   if(!networkFailed){
    networkFailed=true;
    if(failure==='feature denied'){
     features.events=false;
     return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},
      json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'活動功能已停用'}}});
    }
    if(failure==='HTTP 503'||notify)return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},
     json:{ok:false,error:{code:'PLATFORM_DATABASE_UNAVAILABLE',message:'暫時無法取得結果'}}});
    if(failure==='invalid JSON envelope')return r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{unexpected:true}});
    return r.abort();
   }
   if(closedOnRetry&&!closed){
    closed=true;
    return r.fulfill({status:409,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_DIRECT_EVENT_TICKET_CLOSED',message:'這張活動票券目前未開放發放。'}}});
   }
   return ok({claimId:'CLAIM-'+b.requestId,sourceLabel:'管理員發放'});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.evaluate(()=>{document.documentElement.style.fontSize='125%';});
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 const grants=()=>calls.filter(b=>b.action==='admin.member-event-tickets.issue');
 const action=page.getByRole('button',{name:'發放活動票券',exact:true});
 await expect(action).toBeVisible({timeout:5000});
 await action.click();
 await page.getByRole('button',{name:'重新載入票券'}).click();
 const form=page.locator('#directEventAwardForm');
 await expect(form).toContainText('合成會員');
 expect(await form.evaluate(node=>node.scrollWidth<=node.clientWidth+1)).toBe(true);
 await expect(form.getByRole('button',{name:'確認發放'})).toBeDisabled();
 await form.getByLabel('活動票券').selectOption(eventId);
 await form.getByRole('button',{name:'取消'}).click();
 expect(grants()).toHaveLength(0);
 await action.click();
 await form.getByLabel('活動票券').selectOption(eventId);
 if(notify)await form.locator('#directEventAwardNotifyLine').check();
 const bootCount=()=>calls.filter(row=>row.action==='admin.bootstrap').length;
 const before=bootCount();
 await form.getByRole('button',{name:'確認發放'}).click();
 if(failure==='feature denied'){
  await expect(form).toBeHidden();
  await expect(page.locator('#directEventAwardMember')).toHaveText('');
  await expect.poll(bootCount).toBe(before+1);
  await expect(page.getByRole('button',{name:'會員 360',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'會員 360',exact:true}).click();
  await expect(page.locator('#memberRecordsIdentity')).toContainText('合成會員');
  await expect(action).toHaveCount(0);
  expect(grants()).toHaveLength(1);
  expect(await page.evaluate(()=>Boolean(window.NativeAdminWorkbench.getSession()))).toBe(true);
  return;
 }
 await expect(form).toContainText('尚未確認');
 await expect(form.getByLabel('活動票券')).toBeDisabled();
 const retryState=await page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('member360-event-award-v1:'))
  .map(key=>({key,value:JSON.parse(sessionStorage.getItem(key))})));
 expect(retryState).toHaveLength(1);
 expect(retryState[0].key).toMatch(/^member360-event-award-v1:[a-f0-9]{64}$/);
 expect(retryState[0].value).toEqual({eventId,requestId:grants()[0].requestId,...(notify?{notifyLine:true}:{})});
 if(failure==='pagehide'){
  await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  await expect(page.locator('#directEventAwardMember')).toHaveText('');
  await expect(page.locator('#directEventAwardTicket option')).toHaveCount(0);
  await expect(page.locator('#memberRecordsIdentity')).toHaveText('');
  await expect(page.locator('#memberTableBody')).not.toContainText('合成會員');
  await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await expect(page.getByRole('button',{name:'會員 360',exact:true})).toBeVisible();
  expect(grants()).toHaveLength(1);
 }
 await page.reload();
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 await action.click();
 await form.getByRole('button',{name:'重試確認'}).click();
 if(closedOnRetry){
  await expect(form).toContainText('這張活動票券目前未開放發放。');
  await expect(form.getByLabel('活動票券')).toBeEnabled();
  await expect(form.getByLabel('活動票券').locator('option')).toHaveText(['請選擇活動票券','另一張活動券']);
  expect(grants()).toHaveLength(2);
  expect(grants()[1].requestId).toBe(grants()[0].requestId);
  expect(await page.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('member360-event-award-v1:')))).toEqual([]);
  await form.getByLabel('活動票券').selectOption(replacementId);
  await form.getByRole('button',{name:'確認發放'}).click();
  await expect(page.locator('#memberRecordsModalMessage')).toContainText('已發放');
  expect(grants()[2].requestId).not.toBe(grants()[1].requestId);
  return;
 }
 await expect(page.locator('#memberRecordsModalMessage')).toContainText('已發放');
 expect(grants()).toHaveLength(2);
 expect(grants()[0].requestId).toBe(grants()[1].requestId);
 if(notify)expect(grants().map(row=>row.notifyLine)).toEqual([true,true]);
 await action.click();
 await form.getByLabel('活動票券').selectOption(eventId);
 await form.getByRole('button',{name:'確認發放'}).click();
 await expect(page.locator('#memberRecordsModalMessage')).toContainText('已發放');
 expect(grants()[2].requestId).not.toBe(grants()[1].requestId);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});

test('native Member 360 selects services, confirms a preview and sends no LINE preset',async({page})=>{
 const calls=[],shop='native-services-ui-fixture',serviceId='70000000-0000-4000-8000-000000000001';
 const member={lineUserId:'U'+'9'.repeat(32),displayName:'合成會員',memberCode:'MEM-SVC-FIXTURE',status:'active',membershipStatus:'active',serviceMinutesTotal:0};
 const features={membership:true,points:true,events:false,calendar:false,booking:true};
 const service={serviceId,title:'測試服務',serviceType:'測試類別',durationMinutes:45,countsTowardMembership:true,requiresCompanionService:false};
 const preview={items:[{...service,quantity:1}],totalMinutes:45,serviceMinutes:45,points:[],rules:[]};
 await page.setViewportSize({width:390,height:860});
 await page.addInitScript(business=>{
  if(new URL(location.href).searchParams.has('platformWorkbench')&&!sessionStorage.getItem('fixture-entered')){
   sessionStorage.setItem('fixture-entered','true');
   sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
    business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
   }));
  }
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  const memberPage={page:1,pageSize:100,total:1,totalPages:1};
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'商家'},
   role:'總管理員',features,memberPage,stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:[member],memberPage});
  if(b.action==='admin.member-grants.notice-presets')return ok({presets:[]});
  if(b.action==='admin.member-records.list')return ok({member,records:{},counts:{}});
  if(b.action==='admin.pointcards.list')return ok({cards:[]});
  if(b.action==='admin.service-grants.catalog')return ok({services:[service]});
  if(b.action==='admin.service-grants.preview'){
   expect(b.items).toEqual([{serviceId,quantity:1}]);
   return ok({preview});
  }
  if(b.action==='admin.service-grants.add'){
   expect(b).toMatchObject({lineUserId:member.lineUserId,items:[{serviceId,quantity:1}],expectedPreview:preview});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b).not.toHaveProperty('messagePresetId');
   member.serviceMinutesTotal=45;
   return ok({grant:{applied:true,preview}});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 await expect(page.getByRole('button',{name:'發放活動票券',exact:true})).toHaveCount(0);
 await page.locator('#memberRecordsOverview').getByRole('button',{name:'＋ 發放',exact:true}).click();
 await expect(page.locator('#grantMode')).toBeVisible();
 await page.locator('#grantMode').selectOption('services');
 await expect(page.locator('#saveGrantButton')).toBeDisabled();
 await page.locator('[data-service-grant-id="'+serviceId+'"]').check();
 await expect(page.locator('#grantMessageSection')).toBeVisible();
 await expect(page.locator('#grantMessagePreset')).toBeEnabled();
 await expect(page.locator('#grantMessagePreset option')).toHaveCount(1);
 await expect(page.locator('#grantMessagePreset')).toHaveValue('');
 await expect(page.locator('#previewServiceGrantButton')).toHaveCount(0);
 await expect(page.locator('#grantServicePreview')).toContainText('45 分鐘');
 expect(calls.filter(b=>b.action==='admin.service-grants.add')).toHaveLength(0);
 await page.locator('#saveGrantButton').click();
 await expect(page.locator('#grantModal')).toBeHidden();
 await expect(page.locator('#syncStatus')).toContainText('發放完成');
 expect(calls.filter(b=>b.action==='admin.service-grants.add')).toHaveLength(1);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});

test('native root member 360 technician choices use compact accessible controls',async({page})=>{
 const shop='native-technician-ui-fixture',id='U'+'8'.repeat(32),calls=[];
 const member={lineUserId:id,displayName:'合成會員',memberCode:'QA-894',status:'active',membershipStatus:'active',updatedAt:'2026-12-01T09:00:00Z',tier:'銅級會員'};
 const features={membership:true,booking:true,points:false,events:false,calendar:false};
 let allowedTechnicianIds=null;
 const technicians=[{technicianId:'tech-10',name:'10'},{technicianId:'tech-37',name:'37'},{technicianId:'tech-long',name:'50 號技師完整的長名稱不應超出畫面'}];
 await page.setViewportSize({width:320,height:740});
 await page.addInitScript(business=>sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
  business,surface:'admin',session:'e'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
 })),shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin'}}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'}));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'合成商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'e'.repeat(64)});
  const memberPage={page:1,pageSize:100,total:1,totalPages:1};
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'合成商家'},profile:{displayName:'合成管理員'},role:'總管理員',features,memberPage,stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:[member],memberPage});
  if(b.action==='admin.member-records.list')return ok({member,records:{},counts:{}});
  if(b.action==='admin.booking.member-technicians.get')return ok({member:{...member,allowedTechnicianIds},technicians,primaryTechnicianId:'tech-10'});
  if(b.action==='admin.booking.member-technicians.save'){
    expect(b).toMatchObject({lineUserId:id,expectedUpdatedAt:member.updatedAt,allowedTechnicianIds:['tech-10']});
    allowedTechnicianIds=b.allowedTechnicianIds;
    member.updatedAt='2026-12-01T10:00:00Z';
    return ok({member:{...member,allowedTechnicianIds}});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 await page.getByRole('button',{name:'可預約技師',exact:true}).click();
 const panel=page.getByRole('region',{name:'指定會員可預約技師'});
 const checkbox=panel.getByLabel('只允許預約以下技師');
 await expect(checkbox).toBeEnabled();
 const primary=panel.locator('fieldset input[value="tech-10"]');
 await expect(primary).toBeChecked();await expect(primary).toBeDisabled();
 await checkbox.check();
 await expect(primary).toBeChecked();await expect(primary).toBeDisabled();
 await expect(panel.locator('fieldset input[value="tech-37"]')).toBeEnabled();
 await expect.poll(()=>panel.evaluate(root=>Array.from(root.querySelectorAll('label')).every(label=>{
  const input=label.querySelector('input'),name=label.querySelector('span');const rect=input.getBoundingClientRect();
  return rect.width<=24&&rect.height<=24&&name.scrollWidth<=name.clientWidth+1&&label.scrollWidth<=label.clientWidth+1;
 }))).toBe(true);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await panel.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(panel.getByRole('status')).toContainText('已儲存');
 expect(calls.filter(c=>c.action==='admin.booking.member-technicians.save')).toHaveLength(1);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});
test('native root member 360 saves status on mobile without changing member details',async({page})=>{
 let removed=false,removeAttempts=0;
 const calls=[],shop='native-status-ui-fixture',rosterName='測試會員';
 const nativeMember={lineUserId:'U'+'9'.repeat(32),displayName:rosterName,memberCode:'MEM-STATUS-FIXTURE',
  status:'active',isOnline:true,updatedAt:'2026-12-01T09:00:00Z',joinedAt:'2026-12-01T00:00:00Z',tier:'銅級會員',serviceMinutesTotal:30};
 const features={membership:true,points:false,events:false,calendar:false,booking:false};
 await page.setViewportSize({width:390,height:860});
 await page.addInitScript(business=>{
  if(new URL(location.href).searchParams.has('platformWorkbench')&&!sessionStorage.getItem('fixture-entered')){
   sessionStorage.setItem('fixture-entered','true');
   sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
    business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
   }));
  }
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'狀態測試商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  const memberPage={page:1,pageSize:100,total:1,totalPages:1};
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'狀態測試商家'},
   profile:{displayName:'狀態測試商家'},role:'總管理員',features,memberPage,stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:removed?[]:[nativeMember],memberPage:removed?{...memberPage,total:0}:memberPage});
  if(b.action==='admin.member-grants.notice-presets')return ok({presets:[]});
  if(b.action==='admin.member-records.list')return ok({member:nativeMember,records:{},counts:{}});
  if(b.action==='admin.member-grants.add'){
   expect(b).toMatchObject({lineUserId:nativeMember.lineUserId,serviceTime:{minutes:40}});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b).not.toHaveProperty('messagePresetId');
   expect(b).not.toHaveProperty('points');
   nativeMember.serviceMinutesTotal+=40;
   return ok({applied:true});
  }
  if(b.action==='admin.member.remove'){
   expect(b).toMatchObject({lineUserId:nativeMember.lineUserId,confirmMemberCode:nativeMember.memberCode});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   if(++removeAttempts===1)return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},
    json:{ok:false,error:{code:'MEMBER_REMOVAL_PENDING',message:'會員已停用，請重試移除。'}}});
   removed=true;
   return ok({state:'complete'});
  }
  if(b.action==='admin.member.force-logout'){
   expect(b).toMatchObject({lineUserId:nativeMember.lineUserId});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b).not.toHaveProperty('status');
   nativeMember.isOnline=false;nativeMember.updatedAt='2026-12-12T10:00:00Z';
   return ok({lineUserId:nativeMember.lineUserId,revokedAt:nativeMember.updatedAt});
  }
  if(b.action==='admin.member.update'){
   expect(b).toMatchObject({lineUserId:nativeMember.lineUserId,status:'disabled',expectedUpdatedAt:nativeMember.updatedAt});
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   nativeMember.status=b.status;nativeMember.updatedAt='2026-12-12T09:00:00Z';
   return ok({member:{lineUserId:nativeMember.lineUserId,status:nativeMember.status,updatedAt:nativeMember.updatedAt}});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 const memberOverview=page.locator('#memberRecordsOverview');
 const grantButton=memberOverview.getByRole('button',{name:'＋ 發放',exact:true});
 await grantButton.click();
 await expect(page.locator('#grantModal')).toBeVisible();
 await expect(page.locator('#grantMessageSection')).toBeVisible();
 await expect(page.locator('#grantMessagePreset')).toBeEnabled();
 await expect(page.locator('#grantMessagePreset option')).toHaveCount(1);
 await expect(page.locator('#grantMessagePreset')).toHaveValue('');
 await expect(page.locator('#grantMode option[value="services"]')).toBeHidden();
 await page.locator('#closeGrantModal').click();
 expect(calls.filter(call=>call.action==='admin.member-grants.add')).toHaveLength(0);
 await grantButton.click();
 await expect(page.locator('#grantMessagePreset')).toBeEnabled();
 await page.locator('#grantServiceTimeEnabled').check();
 await page.locator('#grantServiceTimeMinutes').fill('40');
 await page.locator('#saveGrantButton').click();
 await expect(page.locator('#grantModal')).toBeHidden();
 expect(calls.filter(call=>call.action==='admin.member-grants.add')).toHaveLength(1);
 await expect(page.locator('#syncStatus')).toContainText('發放完成');
 await memberOverview.getByRole('button',{name:'狀態',exact:true}).click();
 await page.locator('#memberStatus').selectOption('disabled');
 await page.locator('#cancelMemberButton').click();
 expect(calls.filter(call=>call.action==='admin.member.update')).toHaveLength(0);
 await memberOverview.getByRole('button',{name:'狀態',exact:true}).click();
 await expect(page.locator('#memberStatus')).toHaveValue('active');
 await page.locator('#memberStatus').selectOption('disabled');
 await page.locator('#saveMemberButton').click();
 await expect(page.locator('#memberModal')).toBeHidden();
 await expect(memberOverview).toContainText(rosterName);
 await expect(memberOverview).toContainText('已停用');
 await memberOverview.getByRole('button',{name:'狀態',exact:true}).click();
 await expect(page.locator('#memberStatus')).toHaveValue('disabled');
 await page.locator('#cancelMemberButton').click();
 await expect(memberOverview.getByRole('button',{name:'強制下線',exact:true})).toHaveCount(0);
 await page.locator('#closeMemberRecordsModal').click();
 const logout=page.locator('#memberTableBody').getByRole('button',{name:'強制下線',exact:true});
 await expect(logout).toBeVisible();
 page.once('dialog',dialog=>dialog.dismiss());
 await logout.click();
 expect(calls.filter(call=>call.action==='admin.member.force-logout')).toHaveLength(0);
 page.once('dialog',dialog=>dialog.accept());
 await logout.click();
 await expect(page.locator('#syncStatus')).toContainText('已強制結束');
 expect(calls.filter(call=>call.action==='admin.member.force-logout')).toHaveLength(1);
 await expect(page.locator('#memberTableBody')).toContainText('已停用');
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 await expect(memberOverview).toContainText('已停用');
 await expect(memberOverview.getByRole('button',{name:'強制下線',exact:true})).toHaveCount(0);
 await page.locator('#closeMemberRecordsModal').click();

 await expect(page.locator('#memberTableBody')).toContainText('已停用');
 expect(calls.filter(call=>call.action==='admin.member.update')).toHaveLength(1);
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 const remove=memberOverview.getByRole('button',{name:'移除會員全部資料',exact:true});
 page.once('dialog',dialog=>dialog.accept('WRONG'));
 await remove.click();
 await expect(page.locator('#memberRecordsModalMessage')).toContainText('會員編號不符');
 expect(removeAttempts).toBe(0);
 const confirmRemoval=async confirm=>{
  const dialogue=dialog=>dialog.type()==='prompt'?dialog.accept(nativeMember.memberCode):confirm?dialog.accept():dialog.dismiss();
  page.on('dialog',dialogue);
  try{await remove.click();}finally{page.off('dialog',dialogue);}
 };
 await confirmRemoval(false);
 expect(removeAttempts).toBe(0);
 await confirmRemoval(true);
 await expect(page.locator('#memberRecordsModalMessage')).toContainText('請重試移除');
 await confirmRemoval(true);
 await expect(page.locator('#syncStatus')).toContainText('已移除會員資料');
 await expect(page.locator('#memberTableBody')).not.toContainText(rosterName);
 const removals=calls.filter(call=>call.action==='admin.member.remove');
 expect(removals).toHaveLength(2);
 expect(removals[0].requestId).toBe(removals[1].requestId);
});

test('native roster refreshes visible real-member presence independently',async({page})=>{
 const shop='presence-fixture',member='U'+'9'.repeat(32),calls=[];
 let online=true;
 await page.addInitScript(business=>{
  sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
    business,surface:'admin',session:'e'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
  }));
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();
  const ok=data=>r.fulfill({headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  const features={membership:true,events:true};
  const record={lineUserId:member,displayName:'上線測試會員',memberCode:'MEM-PRESENCE',status:'active'};
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'原生商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'e'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  calls.push(b.action);
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',
    business:{slug:shop,name:'原生商家'},profile:{displayName:'原生商家'},role:'總管理員',
    configurableFeatures:{points:true,membership:false},tierSettingsPending:false,features,
    entitlements:{membershipTierEnabled:true,membershipTiers:['general','silver','gold','platinum']},
    memberPage:{page:1,pageSize:100,total:0,totalPages:1},stats:{},members:[],
    tierSettings:['general','silver','gold','platinum'].map((tierKey,i)=>({tierKey,styleKey:'mint',requiredServiceMinutes:i*60,
      updatedAt:'2026-12-08T12:01:00Z',usableTicketsPerBooking:0,maxOnlineBookingDays:0,activityBonusPoints:0,activityBonusPercent:0})),
    cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:[record],memberPage:{page:1,pageSize:100,total:1,totalPages:1}});
  if(b.action==='admin.members.presence.list'){
    expect(b.lineUserIds).toEqual([member]);
    return ok({members:[{lineUserId:member,isOnline:online,onlineSurfaces:online?['member']:[]}]});
  }
  if(b.action==='admin.event-tickets.list')return ok({eventTickets:[]});
  return ok({});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.locator('#membersTab').click();
 await expect(page.locator('#memberDirectoryTab')).toBeVisible();
 await page.locator('#memberDirectoryTab').click();
 const badge=page.locator('#memberTableBody .member-presence-pill');
 await expect(badge).toHaveText('上線');
 online=false;
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await expect(badge).toHaveText('下線');
 await page.locator('#eventsTab').click();
 const checked=calls.filter(a=>a==='admin.members.presence.list').length;
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await expect(page.locator('#memberDirectoryPanel')).not.toBeVisible();
 expect(calls.filter(a=>a==='admin.members.presence.list')).toHaveLength(checked);
});

test('AC489-ROOT native merchant timeline pages by 20, resets selection and discards the previous shop',async({page})=>{
 const shop='usage-shop',actor='U'+'9'.repeat(32),calls=[];
 const member={lineUserId:actor,displayName:'王小姐',memberCode:'M-WANG',status:'active',tier:'銅級會員'};
 const features={membership:true};
 let release;
 const gate=new Promise(resolve=>{release=resolve;});
 await page.setViewportSize({width:390,height:860});
 await page.addInitScript(business=>sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
   business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
 })),shop);
 await page.route('https://**',r=>r.abort());
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();
  const ok=data=>r.fulfill({status:200,headers:{'Access-Control-Allow-Origin':base},json:{ok:true,data}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'A 店',features});
  if(b.action==='admin.sync.status')return ok({revision:'stable'});
  if(b.action==='admin.bootstrap')return ok({syncRevision:'stable',authorization:'platform-root',business:{slug:shop,name:'A 店'},profile:{displayName:'A 店'},
    role:'總管理員',features,stats:{},memberPage:{page:1,pageSize:100,total:1,totalPages:1},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.members.list')return ok({members:[member],memberPage:{page:1,pageSize:100,total:1,totalPages:1}});
  if(b.action==='admin.members.presence.list')return ok({members:[]});
  if(b.action!=='admin.member-records.list')return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
  expect(r.request().url()).toMatch(/\/platform-api$/);
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64),usagePage:{filter:'all',subfilter:'all'}});
  expect(b).not.toHaveProperty('idToken');
  calls.push(b);
  const offset=Number(b.usagePage.cursor||0),size=b.lineUserId===actor?8:55;
  if(calls.length===6)await gate;
  const presence=Array.from({length:Math.min(20,size-offset)},(_,i)=>({
   recordId:'presence:'+(offset+i),event:'online',occurredAt:'2027-01-01T00:00:00Z',pageOrder:i,
   displayName:b.lineUserId?'王小姐':'A 店會員 '+(offset+i),
  }));
  return ok({records:{presence},nextCursor:size>offset+20?String(offset+20):null});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await expect(page.locator('#roleLabel')).toHaveText('總管理員');
 await page.locator('#memberUsageTab').click();
 const rows=page.locator('#memberRecordsList article'),select=page.locator('#memberUsageSelect'),more=page.locator('#memberUsageLoadMore');
 await expect(rows).toHaveCount(20);
 await more.scrollIntoViewIfNeeded();
 await expect(rows).toHaveCount(40);
 await more.scrollIntoViewIfNeeded();
 await expect(rows).toHaveCount(55);
 await select.selectOption(actor);
 await expect(rows).toHaveCount(8);
 await expect(rows.first()).toContainText('王小姐');
 await select.selectOption('');
 await expect(rows).toHaveCount(20);
 expect(calls.map(c=>c.lineUserId)).toEqual([undefined,undefined,undefined,actor,undefined]);
 await more.evaluate(b=>b.click());
 await expect.poll(()=>calls.length).toBe(6);
 await page.evaluate(()=>window.BusinessContext.set('another-shop'));
 release();
 await expect(rows).toHaveCount(0);
 await expect(select.locator('option')).toHaveCount(1);
 await expect(page.locator('#memberUsagePanel')).not.toContainText('A 店會員');
});

test('native admin mounts the original workbench and saves terms with no merchant LINE sign-in',async({page})=>{
 test.setTimeout(45000);
 await page.route('https://cdn.jsdelivr.net/**',route=>route.abort());
 const calls=[];let term,pointCard,revoked=false,membership=true,benefitModules=true;
 const rosterRequests=[];let presenceOnline=true;let rosterName="名冊測試會員";
 const demoTicket={ticketTemplateId:'TEMPLATE-DEMO',title:'原生兌換優惠券',ticketType:'coupon',status:'active'};
 const shop='original-admin-fixture';
 const nativeMember={lineUserId:'U'+'9'.repeat(32),displayName:'名冊測試會員',memberCode:'MEM-FIXTURE-READ',
   status:'active',joinedAt:'2026-12-01T00:00:00Z',tier:'銅級會員',serviceMinutesTotal:30};
 await page.setViewportSize({width:390,height:860});
 let eventTicket=null,calendarItem=null,fixedTicket=null,calendarModule=true;
 let tierRows=['general','silver','gold','platinum'].map((tierKey,index)=>({tierKey,styleKey:'mint',requiredServiceMinutes:index*60,
   updatedAt:'2026-12-08T12:01:00Z',usableTicketsPerBooking:0,maxOnlineBookingDays:0,activityBonusPoints:0,activityBonusPercent:0}));
 let pointCap=1,pointCapVersion='2026-12-08T12:01:00Z';
 const readMock=name=>name==='eventTickets'?(eventTicket?[eventTicket]:[]):(calendarItem?[calendarItem]:[]);
 await page.addInitScript(business=>{
  if(new URL(location.href).searchParams.has('platformWorkbench')&&!sessionStorage.getItem('fixture-entered')){
   sessionStorage.setItem('fixture-entered','true');
   sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
    business,surface:'admin',prepareFeatures:true,session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString(),
   }));
  }
 },shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
 }));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push({action:b.action,endpoint:new URL(r.request().url()).pathname});
  const respond=(status,body)=>r.fulfill({status,headers:{'Access-Control-Allow-Origin':base},json:body});
  const ok=data=>respond(200,{ok:true,data});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'原生工作台測試商家',features:{membership,points:benefitModules,events:benefitModules,calendar:benefitModules&&calendarModule}});
  if(!b.workbenchSession)return respond(403,{ok:false,error:{code:'BUSINESS_FORBIDDEN'}});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  if(revoked)return respond(403,{ok:false,error:{code:'PLATFORM_ADMIN_REQUIRED',message:'僅總管理員可管理商家。'}});
  if(b.action==='admin.sync.status')return ok({revision:'fixture-stable'});
  if(b.action==='admin.bootstrap')return ok({syncRevision:'fixture-stable',
   authorization:'platform-root',business:{slug:shop,name:'原生工作台測試商家'},profile:{displayName:'原生工作台測試商家'},role:'總管理員',configurableFeatures:{points:true,membership:!membership},tierSettingsPending:!membership,
   features:{membership,points:benefitModules,events:benefitModules,calendar:benefitModules&&calendarModule},entitlements:{membershipTierEnabled:true,membershipTiers:['general','silver','gold','platinum']},
   memberPage:{page:1,pageSize:100,total:0,totalPages:1},stats:{},members:[],tierSettings:tierRows,cards:pointCard?[pointCard]:[],tickets:[demoTicket],eventTickets:readMock('eventTickets'),calendarItems:readMock('calendarItems'),messagePresets:[],
  });
  if(b.action==='admin.members.list'){
   rosterRequests.push([b.memberPage,b.memberQuery]);
   return ok({members:[{...nativeMember,displayName:rosterName}],memberPage:{page:b.memberPage,pageSize:100,total:101,totalPages:2,query:b.memberQuery}});
  }
  if(b.action==='admin.members.presence.list'){
   expect(b.lineUserIds).toEqual([nativeMember.lineUserId]);
   return ok({members:[{lineUserId:nativeMember.lineUserId,isOnline:presenceOnline,
     lastSeenAt:'2026-12-01T12:00:00Z',onlineSurfaces:presenceOnline?['member']:[]}]});
  }
  if(b.action==='admin.member-records.list'){
   if(b.lineUserId===undefined){
    expect(b.usagePage).toEqual({filter:'all',subfilter:'all'});
    return ok({records:{},nextCursor:null});
   }
   expect(b.lineUserId).toBe(nativeMember.lineUserId);
   return ok({member:nativeMember,records:{pointCards:[{recordId:'point-fixture',recordType:'point_entry',title:'既有集點紀錄',occurredAt:'2026-12-01T00:00:00Z'}]},counts:{pointCards:1}});
  }
  if(b.action==='admin.member-tiers.save'){
   expect(b.draftOnly).toBe(true);
   expect(b.tierSettings[0]).toMatchObject({styleKey:'rose',expectedUpdatedAt:tierRows[0].updatedAt});
   tierRows=b.tierSettings.map(({expectedUpdatedAt,...item})=>({...item,updatedAt:'2026-12-08T12:02:00Z'}));
   return ok({tierSettingsPending:true,tierSettings:tierRows});
  }
  if(b.action==='admin.pointcard.settings.get'||b.action==='admin.pointcard.settings.save'){
   if(b.action.endsWith('.save')){
    expect(b.expectedUpdatedAt).toBe(pointCapVersion);
    pointCap=b.maxTicketsPerRedemption;pointCapVersion='2026-12-08T12:02:00Z';
   }
   return ok({maxTicketsPerRedemption:pointCap,updatedAt:pointCapVersion,pendingActivation:!benefitModules});
  }
  if(b.action==='admin.pointcards.list')return ok({cards:pointCard?[pointCard]:[],tickets:[demoTicket]});
  if(b.action==='admin.event-tickets.list')return ok({eventTickets:readMock('eventTickets')});
  if(b.action==='admin.calendar-items.list')return ok({calendarItems:readMock('calendarItems')});
  if(b.action==='admin.event-tickets.save'){
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b.calendarEnabled).toBe(true);
   if(!calendarModule)expect(b.calendarDraftOnly).toBe(true);
   eventTicket={...b.eventTicket,eventTicketId:'EVT-DEMO',updatedAt:new Date().toISOString(),
     ...(!calendarModule?{pendingCalendarEnabled:true}:{})};
   return ok({eventTicket});
  }
  if(b.action==='admin.calendar-items.save'){
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   calendarItem={...b.calendarItem,calendarItemId:'CAL-DEMO',updatedAt:new Date().toISOString()};
   return ok({calendarItem});
  }
  if(b.action==='admin.fixed-tickets.list')return ok({templates:fixedTicket?[fixedTicket]:[]});
  if(b.action==='admin.fixed-tickets.save'){
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b.template.calendarEnabled).toBe(true);
   if(!calendarModule)expect(b.calendarDraftOnly).toBe(true);
   fixedTicket={...b.template,fixedTicketId:'FT-DEMO',updatedAt:new Date().toISOString()};
   return ok({template:fixedTicket,templates:[fixedTicket]});
  }
  if(b.action==='admin.grant-message-presets.list')return ok({messagePresets:[]});
  if(b.action==='admin.terms.list')return ok({terms:term?[term]:[]});
  if(b.action==='admin.terms.draft.save'){
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   const version=new Date().toISOString();
   if(b.id)expect(b.expectedUpdatedAt).toBe(term.updated_at);
   else expect(b.expectedUpdatedAt).toBeNull();
   term={id:'fd42683e-60d1-4ccc-af72-675a97a88b53',version:b.version,title:b.title,summary:b.summary,body:b.body,
    required:b.required,effective_at:b.effectiveAt,reconsent_existing:b.reconsentExisting,updated_at:version,status:'draft',scope:'production'};
   return ok({id:term.id});
  }
  if(b.action==='admin.pointcards.save'){
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   expect(b.card.rewards[0].ticketTemplateId).toBe(demoTicket.ticketTemplateId);
   pointCard={...b.card,cardId:'CARD-DEMO',updatedAt:new Date().toISOString()};
   return ok({card:pointCard});
  }
  return respond(403,{ok:false,error:{code:'NOT_ALLOWED'}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1&prepareFeatures=1');
 await expect(page.getByRole('heading',{name:'管理工作台',exact:true})).toBeVisible();
 await expect(page.locator('#roleLabel')).toHaveText('總管理員');
 await expect(page.locator('#memberDirectoryTab')).toBeVisible();
 await expect(page.locator('#memberUsageTab')).toBeVisible();
 await expect(page.locator('#memberTableBody')).toContainText('名冊測試會員');
 expect(calls.filter(call=>call.action==='admin.members.list')).toHaveLength(1);
 await expect(page.locator('#memberTableBody').getByRole('button',{name:'強制下線'})).toBeVisible();

 await page.locator('#memberSearch').fill('名冊');
 await expect.poll(()=>rosterRequests.at(-1)).toEqual([1,'名冊']);
 await page.locator('#memberNextPageButton').click();
 await expect.poll(()=>rosterRequests.at(-1)).toEqual([2,'名冊']);
 await expect(page.locator('#memberPageStatus')).toContainText('2 / 2');
 const beforeManualRefresh=rosterRequests.length;
 rosterName='已更新名冊會員';
 await expect(page.getByRole('button',{name:'重新整理',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'重新整理',exact:true}).click();
 await expect(page.locator('#memberTableBody')).toContainText('已更新名冊會員');
 expect(rosterRequests.slice(beforeManualRefresh)).toEqual([[2,'名冊']]);

 await page.locator('#memberUsageTab').click();
 await page.locator('#memberUsageSelect').selectOption(nativeMember.lineUserId);
 await expect(page.locator('#memberUsagePanel')).toContainText('既有集點紀錄');
 await expect(page.getByRole('button',{name:'移除會員全部資料'})).toHaveCount(0);

 await page.locator('#memberTierSettingsTab').click();
 await expect(page.locator('#memberTierSettingsPanel')).toBeVisible();
 await page.locator('#memberTermsTab').click();
 await page.locator('#termsVersion').fill('test-v1');
 await page.locator('#termsTitle').fill('原生條款測試');
 await page.locator('#termsBody').fill('此內容僅用來驗證既有工作台。');
 await page.locator('#termsEffectiveAt').fill('2026-11-01T09:00');
 await page.locator('#termsSave').click();
 await expect.poll(()=>term?.title).toBe('原生條款測試');
 await expect(page.locator('#termsAdminMessage')).toHaveText('草稿已儲存。確認內容後再啟用。');
 await page.reload();
 await page.locator('#memberTermsTab').click();
 await expect(page.locator('#termsVersionList')).toContainText('原生條款測試');
 expect(await page.evaluate(()=>window.testMerchantLiffUsed)).toBeUndefined();
 expect(calls.filter(c=>c.action==='admin.terms.draft.save')).toEqual([{action:'admin.terms.draft.save',endpoint:'/functions/v1/platform-api'}]);
 await page.locator('#cardsTab').click();
 await page.locator('#newCardButton').click();
 await page.locator('#cardTitle').fill('原本工作台新增集點卡');
 await page.locator('#cardUsageMethod').fill('店內使用');
 await page.locator('#cardUsageInstructions').fill('兌換時出示卡片');
 await page.locator('#cardBenefitDescription').fill('可集點兌換');
 await page.locator('#cardStatus').selectOption('draft');
 await page.locator('#rewardRows [data-field="ticketTemplateId"]').selectOption(demoTicket.ticketTemplateId);
 await page.locator('#saveCardButton').click();
 await expect.poll(()=>pointCard?.title).toBe('原本工作台新增集點卡');
 await page.reload();
 await page.locator('#cardsTab').click();
 await expect(page.locator('#cardListItems')).toContainText('原本工作台新增集點卡');
 expect(calls.filter(c=>c.action==='admin.pointcards.save')).toEqual([{action:'admin.pointcards.save',endpoint:'/functions/v1/platform-api'}]);
 await page.locator('#eventsTab').click();
 await page.locator('#newEventTicketButton').click();
 await page.locator('#eventTicketTitle').fill('原生測試活動票券');
 await page.locator('#eventTicketDescription').fill('測試活動票券說明');
 await page.locator('#eventTicketUsageMethod').fill('到店出示');
 await page.locator('#eventTicketUsageInstructions').fill('限當日');
 await page.locator('#eventTicketStartsOn').fill('2030-04-01');
 await page.locator('#eventTicketStatus').selectOption('draft');
 await page.locator('#eventTicketAddToCalendar').check();
 await page.locator('#saveEventTicketButton').click();
 await expect.poll(()=>eventTicket?.title).toBe('原生測試活動票券');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.locator('#newEventTicketButton').click();
 await page.locator('#eventTicketType').selectOption('fixed');
 await page.locator('#eventTicketTitle').fill('原生測試固定票券');
 await page.locator('#eventTicketDescription').fill('固定票券測試說明');
 await page.locator('#eventTicketUsageMethod').fill('到店出示');
 await page.locator('#eventTicketUsageInstructions').fill('於期限內使用');
 await page.locator('#eventTicketStatus').selectOption('draft');
 await page.locator('#fixedTicketCalendarEnabled').check();
 await expect(page.locator('#fixedTicketRunButton')).toBeHidden();
 await page.locator('#saveEventTicketButton').click();
 await expect.poll(()=>fixedTicket?.title).toBe('原生測試固定票券');
 await expect(page.locator('#fixedTicketCalendarEnabled')).toBeChecked();
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.locator('#calendarTab').click();
 await page.locator('#newCalendarItemButton').click();
 await page.locator('#calendarItemTitle').fill('原生測試會員活動');
 await page.locator('#calendarItemStatus').selectOption('draft');
 await page.locator('#saveCalendarItemButton').click();
 await expect.poll(()=>calendarItem?.title).toBe('原生測試會員活動');
 expect(calls.filter(c=>['admin.event-tickets.save','admin.fixed-tickets.save','admin.calendar-items.save'].includes(c.action))).toEqual([
  {action:'admin.event-tickets.save',endpoint:'/functions/v1/platform-api'},
  {action:'admin.fixed-tickets.save',endpoint:'/functions/v1/platform-api'},
  {action:'admin.calendar-items.save',endpoint:'/functions/v1/platform-api'},
 ]);
 calendarModule=false;
 await page.reload();
 await page.locator('#eventsTab').click();
 await page.locator('#newEventTicketButton').click();
 await page.locator('#eventTicketTitle').fill('票券已開但日曆未開的表單');
 await page.locator('#eventTicketDescription').fill('測試獨立日曆選項');
 await page.locator('#eventTicketUsageMethod').fill('出示使用');
 await page.locator('#eventTicketUsageInstructions').fill('限活動日');
 await page.locator('#eventTicketStartsOn').fill('2099-12-20');
 await page.locator('#eventTicketStatus').selectOption('draft');
 const independentChoice=page.locator('#eventTicketAddToCalendar');
 await expect(independentChoice).toBeVisible();
 await independentChoice.check();
 await page.locator('#saveEventTicketButton').click();
 await expect.poll(()=>eventTicket?.title).toBe('票券已開但日曆未開的表單');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.getByRole('button',{name:/票券已開但日曆未開的表單/}).click();
 await expect(independentChoice).toBeChecked();
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.locator('#newEventTicketButton').click();
 await page.locator('#eventTicketType').selectOption('fixed');
 await page.locator('#eventTicketTitle').fill('固定券已開但日曆未開的表單');
 await page.locator('#eventTicketDescription').fill('測試固定券獨立日曆選項');
 await page.locator('#eventTicketUsageMethod').fill('出示使用');
 await page.locator('#eventTicketUsageInstructions').fill('限活動日');
 await page.locator('#eventTicketStatus').selectOption('draft');
 const independentFixedChoice=page.locator('#fixedTicketCalendarEnabled');
 await expect(independentFixedChoice).toBeVisible();
 await independentFixedChoice.check();
 await page.locator('#saveEventTicketButton').click();
 await expect.poll(()=>fixedTicket?.title).toBe('固定券已開但日曆未開的表單');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.getByRole('button',{name:/固定券已開但日曆未開的表單/}).click();
 await expect(independentFixedChoice).toBeChecked();
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 calendarModule=true;
 // With the membership card closed, points still uses the same terms.
 membership=false;
 await page.reload();
 await expect(page.getByRole('tab',{name:'會員卡（未啟用）'})).toBeVisible();
 const sharedTerms=page.getByRole('button',{name:'設定會員加入條款',exact:true});
 await sharedTerms.click();
 await expect(page.locator('#termsVersionList')).toContainText('原生條款測試');
 await page.locator('#termsNewDraft').click();
 await page.locator('#termsVersion').fill('points-v2');
 await page.locator('#termsTitle').fill('集點卡共用條款');
 await page.locator('#termsBody').fill('未開通會員卡，不影響已開通功能共用條款。');
 await page.locator('#termsEffectiveAt').fill('2026-11-01T09:00');
 await page.locator('#termsSave').click();
 await expect.poll(()=>term?.title).toBe('集點卡共用條款');
 await page.reload();
 await sharedTerms.click();
 await expect(page.locator('#termsVersionList')).toContainText('集點卡共用條款');
 benefitModules=false;
 await page.reload();
 await sharedTerms.click();
 await expect(page.locator('#termsVersionList')).toContainText('集點卡共用條款');
 await sharedTerms.click();
 await page.getByRole('tab',{name:'會員卡（未啟用）'}).click();
 await expect(page.locator('#memberDirectoryTab')).toBeHidden();
 await expect(page.locator('#memberUsageTab')).toBeHidden();
 await expect(page.locator('#tierGeneralStyle')).toHaveValue('mint');
 await page.locator('#tierGeneralStyle').selectOption('rose');
 const generalCaps=page.locator('[data-tier-group="general"]');
 await generalCaps.getByLabel('每日最多使用集點卡票券數').fill('');
 await generalCaps.getByLabel('每日最多使用活動票券數').fill('0');
 await page.locator('#saveTierSettingsButton').click();
 await expect(page.locator('#tierSettingsFormMessage')).toContainText('已預存');
 await page.reload();
 await page.getByRole('tab',{name:'會員卡（未啟用）'}).click();
 await expect(page.locator('#tierGeneralStyle')).toHaveValue('rose');
 expect(tierRows[0]).toMatchObject({pointTicketsPerUse:null,eventTicketsPerDay:0});
 await expect(generalCaps.getByLabel('每日最多使用集點卡票券數')).toHaveValue('');
 await expect(generalCaps.getByLabel('每日最多使用活動票券數')).toHaveValue('0');
 expect(await page.evaluate(()=>['membership','points','events','calendar','booking'].every(key=>!window.BusinessWorkspace.allows(key)))).toBe(true);
 await page.getByRole('button',{name:'管理發放預設訊息'}).click();
 await expect(page.locator('#messagePresetTitle')).toBeEditable();
 await page.locator('#closeMessagePresetModal').click();
 await page.getByRole('tab',{name:'集點卡（未啟用）'}).click();
 const pointCapForm=page.locator('#pointCardGlobalTicketSettings');
 await expect(pointCapForm.getByLabel('每日最多使用集點卡票券數')).toHaveValue('1');
 await pointCapForm.getByLabel('每日最多使用集點卡票券數').fill('3');
 await pointCapForm.getByRole('button',{name:'儲存票券使用設定'}).click();
 await expect(pointCapForm.getByRole('status')).toContainText('已預存集點卡票券使用設定，開通後才套用');
 expect(pointCap).toBe(3);
 await expect(page.locator('#cardListItems')).toContainText('原本工作台新增集點卡');
 await page.locator('#newCardButton').click();
 await expect(page.locator('#cardTitle')).toBeEditable();
 await page.locator('#cardEditorModal .editor-modal-close').click();
 revoked=true;
 await page.waitForTimeout(1000);
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.locator('#adminView')).toBeHidden();
 await expect(page.locator('#errorMessage')).toContainText('僅總管理員');
});

test('native points settings preserve drafts, order, rewards and existing member history',async()=>{
 const h=await businessFixture(),origin='https://allowed.test';
 const send=async(body)=>{
  const response=await h.handler(new Request('https://backend.test',{method:'POST',headers:{Origin:origin},body:JSON.stringify(body)}));
  return {status:response.status,body:await response.json()};
 };
 try{
  await installRootSettingsFixture(h.db);
  const features={membership:false,points:true,events:false,calendar:false,integrations:false,booking:false,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-points-first',features);
  const second=await h.approve('U'+'2'.repeat(32),'native-points-second',features);
  const schema='business_'+first.id.replaceAll('-','');
  const read=name=>fs.readFileSync(path.join(root,'supabase/migrations',name),'utf8');
  await h.db.exec(`ALTER TABLE ${schema}.point_card_rewards ADD COLUMN IF NOT EXISTS required_service_groups jsonb NOT NULL DEFAULT '[]';
   ALTER TABLE ${schema}.ticket_templates ADD COLUMN IF NOT EXISTS redemption_locations jsonb NOT NULL DEFAULT '[]';
   ALTER TABLE ${schema}.booking_services ADD COLUMN IF NOT EXISTS deleted_at timestamptz;`);
  await h.db.exec(read('20261109175000_restore_tenant_ticket_service_groups.sql')
    .match(/create or replace function %1\$I\.ticket_service_groups_valid\([\s\S]+?\$body\$;/)[0].replaceAll('%1$I',schema));
  await h.db.exec(read('20261003211500_accessible_free_time_and_reward_service_guard.sql')
    .match(/create or replace function public\.save_point_card_service_items\([\s\S]+?\$\$;/)[0].replaceAll('public.',schema+'.'));
  const deleteTicket=read('20261010130000_admin_delete_point_ticket_template.sql')
    .match(/create or replace function public\.delete_point_ticket_template\([\s\S]+?\$function\$;/)[0]
    .replaceAll('public.',schema+'.').replace('search_path = public, pg_temp','search_path = '+schema+', pg_temp');
  await h.db.exec(deleteTicket);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164240_root_native_admin_workspace.sql','20261205164250_root_native_admin_points.sql',
    '20261205164370_root_native_ticket_rules.sql','20261205164504_root_preconfigure_points.sql','20261205164525_root_preconfigure_pointcard_ticket_limit.sql']) await h.db.exec(read(file));
  const target={business:first.slug,surface:'admin'};
  const opened=await send({...target,action:'platform.root.merchant-workbench.open',idToken:'root'});
  expect(opened.status).toBe(200);
  const exchanged=await send({...target,action:'platform.root.merchant-workbench.exchange',handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,args={})=>send({...target,workbenchSession:exchanged.body.data.session,action,...args});
  const check=async(action,args={})=>{
   const res=await call(action,args);
   expect(res.status,JSON.stringify(res.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
   return res.body.data;
  };
  const ticket={ticketType:'coupon',title:'原生票券模板',description:'測試說明',usageInstructions:'測試使用方式',usageMethod:'到場使用',
   requiresLocation:false,redemptionLocations:[],status:'active',prizes:[]};
  const saved=(await check('admin.tickets.save',{ticket,requestId:crypto.randomUUID()})).ticket;
  expect(saved).toMatchObject({title:ticket.title,status:'active'});
  const card={title:'原生集點卡',accent:'#e47845',styleKey:'citrus',expiryMode:'unlimited',expiresOn:'',usageMethod:'使用方式',
   usageInstructions:'使用說明',benefitDescription:'可兌換',status:'active',
   rewards:[{thresholdStamps:5,ticketTemplateId:saved.ticketTemplateId,requiredServiceIds:[],requiredServiceGroups:[],requiredServiceMatchMode:'any'}]};
  const requestId=crypto.randomUUID();
  const created=(await check('admin.pointcards.save',{card,requestId})).card;
  expect(created).toMatchObject({title:card.title,rewards:[{thresholdStamps:5,ticketTemplateId:saved.ticketTemplateId}]});
  expect((await check('admin.pointcards.save',{card,requestId})).card.cardId).toBe(created.cardId);
  expect((await call('admin.tickets.delete',{ticketTemplateId:saved.ticketTemplateId,expectedUpdatedAt:saved.updatedAt})).status).toBe(409);
  const copy={kind:'card',sourceId:created.cardId,title:'原生集點卡複本',requestId:'COPY-'+crypto.randomUUID()};
  const copied=await check('admin.settings.copy',copy);
  expect((await check('admin.settings.copy',copy)).publicId).toBe(copied.publicId);
  const boot=await check('admin.bootstrap');
  expect(boot.cards).toHaveLength(2);
  expect(boot.stats.activeCardCount).toBe(1);
  expect(boot.members).toEqual([]);
  expect(boot.tickets).toHaveLength(2);
  const cloned=boot.cards.find(row=>row.cardId===copied.publicId);
  expect(cloned).toMatchObject({title:copy.title,status:'draft',rewards:[{thresholdStamps:5,rewardTitle:ticket.title}]});
  expect(cloned.rewards[0].ticketTemplateId).not.toBe(saved.ticketTemplateId);
  const reordered=await check('admin.pointcards.reorder',{cardOrders:[cloned,created].map((r,i)=>({cardId:r.cardId,
   expectedUpdatedAt:r.updatedAt,sortOrder:i}))});
  expect(reordered.cards.map(r=>r.cardId)).toEqual([cloned.cardId,created.cardId]);
  expect((await call('admin.pointcards.archive',{cardId:created.cardId,expectedUpdatedAt:created.updatedAt})).status).toBe(409);
  const active=reordered.cards.find(row=>row.cardId===created.cardId);
  const synthetic=(await h.db.query(`INSERT INTO ${schema}.members(line_user_id,member_code,status,membership_status,is_test_account)
    VALUES($1,'ROOT-POINT-FIXTURE','active','pending',true) RETURNING id`,['U'+'3'.repeat(32)])).rows[0].id;
  await h.db.query(`INSERT INTO ${schema}.point_balances(member_id,point_card_id,stamps)
    SELECT $1,c.id,1 FROM ${schema}.point_cards c WHERE c.card_id=$2`,[synthetic,created.cardId]);
  expect((await call('admin.pointcards.delete',{cardId:active.cardId,expectedUpdatedAt:active.updatedAt})).body.error?.code)
   .toBe('WORKBENCH_POINT_CARD_HISTORY');
  const archived=(await check('admin.pointcards.archive',{cardId:active.cardId,expectedUpdatedAt:active.updatedAt})).card;
  expect(archived.status).toBe('archived');
  const ready=reordered.cards.find(row=>row.cardId===cloned.cardId);
  expect(await check('admin.pointcards.delete',{cardId:ready.cardId,expectedUpdatedAt:ready.updatedAt}))
   .toMatchObject({deleted:true,cardId:ready.cardId});
  expect((await h.db.query(`SELECT stamps FROM ${schema}.point_balances`)).rows).toEqual([{stamps:1}]);
  expect((await call('admin.pointcards.list',{business:second.slug})).status).toBe(401);
  const remaining=await check('admin.pointcards.list');
  expect(remaining).not.toHaveProperty('memberBalances');
  const leftover=remaining.tickets.find(row=>row.ticketTemplateId!==saved.ticketTemplateId);
  expect(await check('admin.tickets.delete',{ticketTemplateId:leftover.ticketTemplateId,expectedUpdatedAt:leftover.updatedAt}))
    .toMatchObject({deleted:true});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{points}','false') WHERE id=$1",[first.id]);
  // Separate the enabled and disabled scenarios without waiting a real minute.
  // Only this disposable DB's test actor bucket is cleared.
  const {payloadHash}=await import('../../supabase/functions/_shared/platform-crypto.mjs');
  const bucket=await payloadHash(['workbench',h.root,first.id]);
  await h.db.query("delete from public.api_rate_limits where principal_hash=$1 and bucket_type='write'",[bucket]);
  const preconfigured=(await check('admin.tickets.save',{ticket:{...ticket,title:'尚未開通的兌換券'},requestId:crypto.randomUUID()})).ticket;
  const preconfiguredCard=(await check('admin.pointcards.save',{
   card:{...card,title:'尚未開通的集點卡',rewards:[{...card.rewards[0],ticketTemplateId:preconfigured.ticketTemplateId}]},
   requestId:crypto.randomUUID(),
  })).card;
  expect((await check('admin.pointcards.list')).cards).toContainEqual(expect.objectContaining({cardId:preconfiguredCard.cardId}));
  expect(await check('admin.bootstrap')).toMatchObject({configurableFeatures:{points:true}});
  const storedPointLimit=async()=>(await h.db.query(`SELECT max_tickets_per_redemption,updated_at FROM ${schema}.point_card_settings WHERE id=1`)).rows[0];
  const livePointLimit=await storedPointLimit();
  const limit=await check('admin.pointcard.settings.get');
  expect(limit).toMatchObject({maxTicketsPerRedemption:livePointLimit.max_tickets_per_redemption,pendingActivation:true});
  const pointLimitInput={maxTicketsPerRedemption:3,expectedUpdatedAt:limit.updatedAt};
  const parkedLimit=await check('admin.pointcard.settings.save',pointLimitInput);
  expect(parkedLimit).toMatchObject({maxTicketsPerRedemption:3,pendingActivation:true,draftConflict:false});
  expect(await storedPointLimit()).toEqual(livePointLimit);
  expect(await check('admin.pointcard.settings.get')).toEqual(parkedLimit);
  expect((await call('admin.pointcard.settings.save',pointLimitInput)).status).toBe(409);
  await h.db.query(`UPDATE ${schema}.point_card_settings SET max_tickets_per_redemption=7,updated_at=clock_timestamp()+interval '1 second' WHERE id=1`);
  const setPointsOn=()=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{points}','true') WHERE id=$1",[first.id]);
  await expect(setPointsOn()).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await storedPointLimit()).toMatchObject({max_tickets_per_redemption:7});
  const pointLimitConflict=await check('admin.pointcard.settings.get');
  expect(pointLimitConflict).toMatchObject({maxTicketsPerRedemption:3,pendingActivation:true,draftConflict:true});
  await check('admin.pointcard.settings.save',{...pointLimitInput,expectedUpdatedAt:pointLimitConflict.updatedAt});
  expect((await call('admin.pointcards.delete',{cardId:preconfiguredCard.cardId,expectedUpdatedAt:preconfiguredCard.updatedAt})).status).toBe(403);
  expect((await call('admin.points.grant',{})).status).toBe(403);
  expect((await h.db.query(`SELECT stamps FROM ${schema}.point_balances`)).rows).toEqual([{stamps:1}]);
  const {DEFAULT_ENTITLEMENTS}=await import('../../supabase/functions/_shared/platform-entitlements.mjs');
  await h.db.query('update platform_private.tenants set entitlements=$1 where id=$2',[DEFAULT_ENTITLEMENTS,first.id]);
  expect(await send({action:'platform.business.public',business:first.slug,feature:'points'}))
   .toMatchObject({status:403,body:{error:{code:'FEATURE_DISABLED'}}});
  await setPointsOn();
  expect(await storedPointLimit()).toMatchObject({max_tickets_per_redemption:3});
 }finally{await h.db.close();}
});

test('native merchant offer forms use exact tenant definitions and keep ticket calendar writes atomic',async()=>{
 test.setTimeout(45000);
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
  for(const f of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164240_root_native_admin_workspace.sql','20261205164260_root_native_admin_offers.sql',
    '20261205164270_root_native_fixed_offer_settings.sql','20261205164526_root_preconfigure_new_event_tickets.sql','20261205164527_root_preconfigure_member_activities.sql','20261205164528_root_preconfigure_fixed_tickets.sql',
    '20261205164530_root_preconfigure_offer_copy.sql','20261205164531_root_defer_calendar_integration.sql']) await h.db.exec(read(f));
  await h.db.exec(read('20261205162100_event_ticket_type_issuance.sql')
    .match(/CREATE FUNCTION platform_private\.activity_ticket_type_enabled\([\s\S]+?\$\$;/)[0]);
  const allowed={membership:true,points:false,events:true,calendar:true,integrations:false,booking:true,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-offers-shop',allowed);
  const other=await h.approve('U'+'2'.repeat(32),'native-offers-other',allowed);
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`ALTER TABLE ${schema}.event_tickets
     ADD COLUMN IF NOT EXISTS requires_location boolean NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS redemption_locations jsonb NOT NULL DEFAULT '[]',
     ADD COLUMN IF NOT EXISTS validity_mode text NOT NULL DEFAULT 'fixed',
     ADD COLUMN IF NOT EXISTS validity_days int,
     ADD COLUMN IF NOT EXISTS referral_source_event_ticket_id uuid,
     ADD COLUMN IF NOT EXISTS fixed_ticket_template_id uuid,
     ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
     ADD COLUMN IF NOT EXISTS activity_url text NOT NULL DEFAULT '',
     ADD COLUMN IF NOT EXISTS activity_link_name text NOT NULL DEFAULT '';
   ALTER TABLE ${schema}.fixed_ticket_templates ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
     ADD COLUMN IF NOT EXISTS requires_location boolean NOT NULL DEFAULT false,
     ADD COLUMN IF NOT EXISTS redemption_locations jsonb NOT NULL DEFAULT '[]',
     ADD COLUMN IF NOT EXISTS notify_time time,
     ADD COLUMN IF NOT EXISTS calendar_enabled boolean NOT NULL DEFAULT false;
   ALTER TABLE ${schema}.booking_services ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
   ALTER TABLE ${schema}.calendar_items ADD COLUMN IF NOT EXISTS source_event_ticket_id uuid;
   ALTER TABLE ${schema}.membership_tier_settings ADD COLUMN IF NOT EXISTS usable_tickets_per_booking int,
     ADD COLUMN IF NOT EXISTS min_online_booking_days int, ADD COLUMN IF NOT EXISTS max_online_booking_days int,
     ADD COLUMN IF NOT EXISTS activity_bonus_percent int, ADD COLUMN IF NOT EXISTS activity_bonus_points int,
     ADD COLUMN IF NOT EXISTS show_monthly_privileges boolean;`);
  for(const table of ['event_tickets','calendar_items']) await h.db.exec(`ALTER TABLE ${schema}.${table}
     ADD COLUMN IF NOT EXISTS visibility_policy text NOT NULL DEFAULT 'eligible_only',
     ADD COLUMN IF NOT EXISTS required_service_ids uuid[] NOT NULL DEFAULT '{}',
     ADD COLUMN IF NOT EXISTS required_service_match_mode text NOT NULL DEFAULT 'any',
     ADD COLUMN IF NOT EXISTS required_service_groups jsonb NOT NULL DEFAULT '[]',
     ADD COLUMN IF NOT EXISTS min_booking_amount_mode text NOT NULL DEFAULT 'none',
     ADD COLUMN IF NOT EXISTS min_booking_amount int NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS min_booking_service_ids uuid[] NOT NULL DEFAULT '{}',
     ADD COLUMN IF NOT EXISTS min_booking_party_size int NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS max_booking_party_size int NOT NULL DEFAULT 0;`);
  await h.db.exec(read('20261109175000_restore_tenant_ticket_service_groups.sql')
    .match(/create or replace function %1\$I\.ticket_service_groups_valid\([\s\S]+?\$body\$;/)[0].replaceAll('%1$I',schema));
  await h.db.exec(read('20261127180000_event_and_activity_booking_usage_rules.sql')
    .match(/CREATE OR REPLACE FUNCTION public\.apply_calendar_batch\([\s\S]+?\$function\$\s*;/)[0].replaceAll('public.',schema+'.'));
  await h.db.exec(read('20260928101903_event_coupon_inventory_location.sql')
    .match(/create or replace function public\.event_ticket_claim_counts\([\s\S]+?\$function\$;/)[0]
    .replaceAll('public.',schema+'.').replace('search_path = public, pg_temp','search_path = '+schema+', pg_temp'));
  await h.db.exec(read('20261123133000_event_ticket_redemption_quota_not_issuance.sql')
    .match(/create or replace function public\.event_ticket_used_counts\([\s\S]+?\$body\$;/)[0].replaceAll('public.',schema+'.'));
  const target={business:first.slug,surface:'admin'};
  const opened=await h.call({...target,action:'platform.root.merchant-workbench.open'});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({...target,action:'platform.root.merchant-workbench.exchange',handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,args={})=>h.call({...target,workbenchSession:exchanged.body.data.session,action,...args});
  const check=async(action,args={})=>{
   const res=await call(action,args);
   expect(res.status,JSON.stringify(res.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
   return res.body.data;
  };
  const rule={allowedTierKeys:['silver','gold'],visibilityPolicy:'higher_preview',requiredServiceIds:[],requiredServiceGroups:[],
    requiredServiceMatchMode:'any',minBookingAmountMode:'total',minBookingAmount:500,minBookingServiceIds:[],
    minBookingPartySize:2,maxBookingPartySize:2};
  const common={title:'原生工作台樣本',description:'測試資料',status:'draft',startsOn:'2030-04-01',endsOn:'2030-04-07',...rule};
  const eventTicket={...common,ticketType:'coupon',usageMethod:'到店出示',usageInstructions:'期限內使用',prizes:[],
    requiresLocation:false,redemptionLocations:[],validityMode:'both',validityDays:10,quota:5};
  const request={eventTicket,calendarEnabled:true,requestId:crypto.randomUUID()};
  const {eventTicket:ticket}=await check('admin.event-tickets.save',request);
  expect(ticket).toMatchObject({title:common.title,validityDays:10,usedCount:0,claimedCount:0,minBookingAmount:500,visibilityPolicy:'higher_preview'});
  expect((await check('admin.event-tickets.save',request)).eventTicket.eventTicketId).toBe(ticket.eventTicketId);
  const listing=await check('admin.calendar-items.list');
  expect(listing.calendarItems).toHaveLength(1);
  const mirror=listing.calendarItems[0];
  expect(mirror.linkUrl).toContain('source=event-ticket-calendar&eventTicketId='+ticket.eventTicketId);
  expect((await call('admin.calendar-items.delete',{calendarItemId:mirror.calendarItemId,expectedUpdatedAt:mirror.updatedAt})).status).toBe(409);
  const {calendarItem:manual}=await check('admin.calendar-items.save',{calendarItem:{...common,itemType:'event',visibilityPolicy:'eligible_only',
    title:'原生會員活動',linkLabel:'詳情',linkUrl:'https://example.test/events'},requestId:crypto.randomUUID()});
  expect(manual).toMatchObject({title:'原生會員活動',minBookingPartySize:2,maxBookingPartySize:2,linkLabel:'詳情'});
  expect(manual.visibilityPolicy).toBe('eligible_only');
  expect((await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===ticket.eventTicketId).visibilityPolicy)
    .toBe('higher_preview');
  expect((await call('admin.event-tickets.list',{business:other.slug})).status).toBe(401);
  expect((await call('admin.event-tickets.list',{surface:'frontdesk'})).status).toBe(403);
  const update={eventTicket:{...eventTicket,eventTicketId:ticket.eventTicketId,title:'原生工作台新標題'},
    expectedUpdatedAt:ticket.updatedAt,calendarEnabled:false,requestId:crypto.randomUUID()};
  const updated=(await check('admin.event-tickets.save',update)).eventTicket;
  expect((await check('admin.event-tickets.save',update)).eventTicket.updatedAt).toBe(updated.updatedAt);
  expect((await call('admin.event-tickets.save',{...update,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await check('admin.calendar-items.list')).calendarItems.map(item=>item.calendarItemId)).toEqual([manual.calendarItemId]);
  await check('admin.calendar-items.delete',{calendarItemId:manual.calendarItemId,expectedUpdatedAt:manual.updatedAt});
  expect(await check('admin.event-tickets.delete',{eventTicketId:updated.eventTicketId,expectedUpdatedAt:updated.updatedAt}))
    .toMatchObject({deleted:true,preservedClaimCount:0});
  const eventBase=(await check('admin.event-tickets.save',{eventTicket,requestId:crypto.randomUUID()})).eventTicket;
  const eventCopy={kind:'event',sourceId:eventBase.eventTicketId,title:'草稿複本',requestId:'COPY-'+crypto.randomUUID()};
  const copied=await check('admin.settings.copy',eventCopy);
  expect(await check('admin.settings.copy',eventCopy)).toEqual(copied);
  const copies=(await check('admin.event-tickets.list')).eventTickets;
  expect(copies.find(row=>row.eventTicketId===copied.publicId)).toMatchObject({status:'draft',title:eventCopy.title,claimedCount:0});
  for(const row of copies)await check('admin.event-tickets.delete',{eventTicketId:row.eventTicketId,expectedUpdatedAt:row.updatedAt});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const fixedTemplate={fixedTicketId:'',title:'原生固定票券',description:'測試',usageMethod:'出示使用',usageInstructions:'期限內有效',
   status:'draft',scheduleType:'weekly',scheduleMonth:null,scheduleDay:null,scheduleWeekday:3,expiryMode:'days_after_issue',
   expiryDate:null,expiryDays:5,quota:3,accent:'#df6b4d',allowedTierKeys:['general'],requiresLocation:false,redemptionLocations:[],
   notifyLine:true,notifyTime:'09:00',calendarEnabled:true};
  const fixed=await check('admin.fixed-tickets.save',{template:fixedTemplate,requestId:crypto.randomUUID()});
  expect(fixed).toMatchObject({run:null,template:{title:fixedTemplate.title,notifyTime:'09:00',scheduleWeekday:3,calendarEnabled:true}});
  const fixedCopy={kind:'fixed',sourceId:fixed.template.fixedTicketId,title:'原生固定券複本',requestId:'COPY-'+crypto.randomUUID()};
  const freshCopy=await check('admin.settings.copy',fixedCopy);
  const allFixed=(await check('admin.fixed-tickets.list')).templates;
  expect(allFixed.find(row=>row.fixedTicketId===freshCopy.publicId)).toMatchObject({status:'draft',notifyLine:false,calendarEnabled:false});
  expect((await call('admin.fixed-tickets.run',{fixedTicketId:fixed.template.fixedTicketId})).status).toBe(403);
  expect((await h.db.query(`SELECT count(*)::integer n FROM ${schema}.fixed_ticket_grants`)).rows[0].n).toBe(0);
  for(const row of allFixed)await check('admin.fixed-tickets.delete',{fixedTicketId:row.fixedTicketId,expectedUpdatedAt:row.updatedAt});
  const boot=await check('admin.bootstrap');
  expect(boot).toMatchObject({authorization:'platform-root',eventTickets:[],calendarItems:[],members:[]});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','false') WHERE id=$1",[first.id]);
  const liveOfferCounts=async()=>(await h.db.query(`SELECT
    (SELECT count(*)::int FROM ${schema}.event_tickets) tickets,
    (SELECT count(*)::int FROM ${schema}.event_ticket_claims) claims,
    (SELECT count(*)::int FROM ${schema}.calendar_items) calendar,
    (SELECT count(*)::int FROM ${schema}.realtime_events) realtime`)).rows[0];
  const beforeOffer=await liveOfferCounts();
  expect(await check('admin.event-tickets.list')).toMatchObject({eventTickets:[],pendingActivation:true});
  const closedOffer={eventTicket:{...eventTicket,title:'活動未開通先存票券定義',status:'active'},
    calendarEnabled:true,draftOnly:true,requestId:crypto.randomUUID()};
  const closedSave=await check('admin.event-tickets.save',closedOffer);
  expect(closedSave).toMatchObject({pendingActivation:true,eventTicket:{title:closedOffer.eventTicket.title,status:'active'}});
  expect(closedSave.eventTicket.eventTicketId).toBeTruthy();
  expect(await check('admin.event-tickets.save',closedOffer)).toEqual(closedSave);
  expect((await call('admin.event-tickets.save',{...closedOffer,eventTicket:{...closedOffer.eventTicket,title:'同請求不可換資料'}})).status).toBe(409);
  expect((await call('admin.event-tickets.list',{business:other.slug})).status).toBe(401);
  expect((await check('admin.event-tickets.list')).eventTickets).toContainEqual(expect.objectContaining({eventTicketId:closedSave.eventTicket.eventTicketId}));
  const draft=closedSave.eventTicket;
  const edit={...closedOffer,eventTicket:{...closedOffer.eventTicket,eventTicketId:draft.eventTicketId,title:'開通後採用修訂稿'},
   expectedUpdatedAt:draft.updatedAt,requestId:crypto.randomUUID()};
  const edited=(await check('admin.event-tickets.save',edit)).eventTicket;
  expect(edited).toMatchObject({eventTicketId:draft.eventTicketId,title:edit.eventTicket.title});
  expect((await call('admin.event-tickets.save',{...edit,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.event-tickets.delete',{eventTicketId:draft.eventTicketId,expectedUpdatedAt:draft.updatedAt,draftOnly:true})).status).toBe(409);
  const discarded=(await check('admin.event-tickets.save',{...closedOffer,requestId:crypto.randomUUID()})).eventTicket;
  expect(await check('admin.event-tickets.delete',{eventTicketId:discarded.eventTicketId,expectedUpdatedAt:discarded.updatedAt,draftOnly:true}))
   .toMatchObject({deleted:true,draftOnly:true});
  expect((await check('admin.event-tickets.list')).eventTickets.map(row=>row.eventTicketId)).toEqual([draft.eventTicketId]);
  expect(await liveOfferCounts()).toEqual(beforeOffer);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','false') WHERE id=$1",[first.id]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','true') WHERE id=$1",[first.id]);
  expect(await liveOfferCounts()).toMatchObject({tickets:beforeOffer.tickets+1,calendar:beforeOffer.calendar,claims:beforeOffer.claims});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','true') WHERE id=$1",[first.id]);
  expect(await liveOfferCounts()).toMatchObject({tickets:beforeOffer.tickets+1,calendar:beforeOffer.calendar+1,claims:beforeOffer.claims});
  expect((await check('admin.event-tickets.list')).eventTickets).toContainEqual(expect.objectContaining({
   eventTicketId:edited.eventTicketId,title:edited.title,status:'active',
  }));
  const pendingBeforeRace=await liveOfferCounts();
  expect((await call('admin.event-tickets.save',{...closedOffer,draftOnly:true,requestId:crypto.randomUUID()})).status).toBe(409);
  expect(await liveOfferCounts()).toEqual(pendingBeforeRace);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','false') WHERE id=$1",[first.id]);
  const existing=(await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===edited.eventTicketId);
  expect(existing).toMatchObject({eventTicketId:edited.eventTicketId,title:edited.title});
  const existingSave={eventTicket:{...closedOffer.eventTicket,eventTicketId:existing.eventTicketId,title:'既有活動票券預存修改'},
   expectedUpdatedAt:existing.updatedAt,draftOnly:true,requestId:crypto.randomUUID()};
  const stagedExisting=(await check('admin.event-tickets.save',existingSave)).eventTicket;
  expect(stagedExisting).toMatchObject({eventTicketId:edited.eventTicketId,title:existingSave.eventTicket.title,pendingActivation:true});
  expect(await liveOfferCounts()).toEqual(pendingBeforeRace);
  const liveDefinition=async()=>(await h.db.query(`SELECT title,updated_at FROM ${schema}.event_tickets WHERE event_ticket_id=$1`,[edited.eventTicketId])).rows[0];
  expect(await liveDefinition()).toMatchObject({title:edited.title});
  const openEvents=()=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','true') WHERE id=$1",[first.id]);
  await h.db.query(`UPDATE ${schema}.event_tickets SET title='外部最新版本',updated_at=clock_timestamp()+interval '1 second' WHERE event_ticket_id=$1`,[edited.eventTicketId]);
  const afterExternalEdit=await liveOfferCounts();
  await expect(openEvents()).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await liveOfferCounts()).toEqual(afterExternalEdit);
  expect(await liveDefinition()).toMatchObject({title:'外部最新版本'});
  expect((await h.db.query("SELECT features->>'events' events FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].events).toBe('false');
  expect((await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===existing.eventTicketId))
   .toMatchObject({title:stagedExisting.title,hasPendingDefinition:true,existingDefinition:true});
  expect(await check('admin.event-tickets.delete',{eventTicketId:existing.eventTicketId,expectedUpdatedAt:stagedExisting.updatedAt,draftOnly:true}))
   .toMatchObject({deleted:true,restoredExisting:true,draftOnly:true});
  const restored=(await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===existing.eventTicketId);
  expect(restored).toMatchObject({title:'外部最新版本',hasPendingDefinition:false,existingDefinition:true});
  expect((await call('admin.event-tickets.delete',{eventTicketId:restored.eventTicketId,expectedUpdatedAt:restored.updatedAt,draftOnly:true})).status).toBe(409);
  const revised=(await check('admin.event-tickets.save',{...existingSave,expectedUpdatedAt:restored.updatedAt,requestId:crypto.randomUUID()})).eventTicket;
  expect(await liveDefinition()).toMatchObject({title:'外部最新版本'});
  expect(await liveOfferCounts()).toEqual(afterExternalEdit);
  await openEvents();
  expect(await liveDefinition()).toMatchObject({title:revised.title});
  expect(await liveOfferCounts()).toMatchObject({tickets:pendingBeforeRace.tickets,claims:pendingBeforeRace.claims,calendar:pendingBeforeRace.calendar});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{events}','false'),'{calendar}','false') WHERE id=$1",[first.id]);
  const beforeUnlink=await liveOfferCounts();
  const linkedClosed=(await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===existing.eventTicketId);
  const unlink=(await check('admin.event-tickets.save',{...existingSave,eventTicket:{...existingSave.eventTicket,title:'預存取消加入日曆'},
    expectedUpdatedAt:linkedClosed.updatedAt,calendarEnabled:false,requestId:crypto.randomUUID()})).eventTicket;
  expect(unlink).toMatchObject({pendingCalendarEnabled:false,hasPendingDefinition:true});
  expect(await liveOfferCounts()).toEqual(beforeUnlink);
  await openEvents();
  expect(await liveDefinition()).toMatchObject({title:unlink.title});
  expect(await liveOfferCounts()).toMatchObject({calendar:beforeUnlink.calendar});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','true') WHERE id=$1",[first.id]);
  expect(await liveOfferCounts()).toMatchObject({calendar:beforeUnlink.calendar-1,claims:beforeUnlink.claims,tickets:beforeUnlink.tickets});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{events}','false'),'{calendar}','false') WHERE id=$1",[first.id]);
  const unlinkedClosed=(await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===existing.eventTicketId);
  await check('admin.event-tickets.save',{...existingSave,expectedUpdatedAt:unlinkedClosed.updatedAt,calendarEnabled:true,requestId:crypto.randomUUID()});
  await openEvents();
  await h.db.query('SELECT platform_private.sync_root_native_ticket_calendar($1,$2,$3,true,$4)',
   [schema,h.root,existing.eventTicketId,'https://external-calendar.example']);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','true') WHERE id=$1",[first.id]);
  const externalMirror=(await h.db.query(`SELECT link_url FROM ${schema}.calendar_items WHERE source_event_ticket_id IS NOT NULL`)).rows;
  expect(externalMirror).toEqual([{link_url:'https://external-calendar.example/event/?source=event-ticket-calendar&eventTicketId='+existing.eventTicketId}]);
  expect((await h.db.query("SELECT count(*)::int n FROM platform_private.audit_events WHERE tenant_id=$1 AND action='ROOT_EVENT_CALENDAR_DRAFT_NOT_APPLIED' AND detail->>'reason'='calendar_changed'",[first.id])).rows[0].n).toBe(1);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','false') WHERE id=$1",[first.id]);
  const targetedFixture=(await h.db.query(`INSERT INTO ${schema}.calendar_items(calendar_item_id,title,item_type,status,starts_on,created_by,updated_by)
    VALUES('CAL-INTERNAL-BIRTHDAY','自動產生的壽星日期','event','targeted','2099-12-08',$1,$1) RETURNING to_jsonb(updated_at)#>>'{}' AS updated_at`,[h.root])).rows[0];
  const closedActivities=await check('admin.calendar-items.list');
  expect(closedActivities).toMatchObject({pendingActivation:true,calendarItems:[]}); // No managed ticket mirror or targeted system item.
  const beforeActivity=await liveOfferCounts();
  const parkActivity={calendarItem:{...common,itemType:'event',visibilityPolicy:'eligible_only',
    title:'會員活動未開通先預存',linkLabel:'詳情',linkUrl:'https://example.test/parked'},draftOnly:true,requestId:crypto.randomUUID()};
  expect((await call('admin.calendar-items.save',{...parkActivity,calendarItem:{...parkActivity.calendarItem,calendarItemId:'CAL-INTERNAL-BIRTHDAY'},
    expectedUpdatedAt:targetedFixture.updated_at,requestId:crypto.randomUUID()})).status).toBe(409);
  const parkedActivity=(await check('admin.calendar-items.save',parkActivity)).calendarItem;
  expect(parkedActivity).toMatchObject({title:parkActivity.calendarItem.title,pendingActivation:true});
  expect(await check('admin.calendar-items.save',parkActivity)).toMatchObject({calendarItem:{calendarItemId:parkedActivity.calendarItemId}});
  const draftUpdate={...parkActivity,calendarItem:{...parkActivity.calendarItem,title:'會員活動預存改稿',calendarItemId:parkedActivity.calendarItemId},
   expectedUpdatedAt:parkedActivity.updatedAt,requestId:crypto.randomUUID()};
  const editedActivity=(await check('admin.calendar-items.save',draftUpdate)).calendarItem;
  expect(editedActivity).toMatchObject({title:draftUpdate.calendarItem.title,calendarItemId:parkedActivity.calendarItemId});
  expect((await call('admin.calendar-items.save',{...draftUpdate,requestId:crypto.randomUUID()})).status).toBe(409);
  const discardedActivity=(await check('admin.calendar-items.save',{...parkActivity,calendarItem:{...parkActivity.calendarItem,title:'不發布的活動'},requestId:crypto.randomUUID()})).calendarItem;
  expect(await check('admin.calendar-items.delete',{calendarItemId:discardedActivity.calendarItemId,expectedUpdatedAt:discardedActivity.updatedAt,draftOnly:true}))
   .toMatchObject({deleted:true,draftOnly:true});
  expect((await call('admin.calendar-items.save',{...parkActivity,calendarItem:{...parkActivity.calendarItem,linkUrl:'https://example.test/event/?source=event-ticket-calendar'},requestId:crypto.randomUUID()})).status).toBe(400);
  expect(await liveOfferCounts()).toEqual(beforeActivity);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','true') WHERE id=$1",[first.id]);
  expect((await check('admin.calendar-items.list')).calendarItems).toContainEqual(expect.objectContaining({title:editedActivity.title,linkUrl:editedActivity.linkUrl}));
  expect((await call('admin.calendar-items.save',{...parkActivity,requestId:crypto.randomUUID()})).status).toBe(409);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const publishedActivities=(await check('admin.calendar-items.list')).calendarItems;
  const originalActivity=publishedActivities.find(row=>row.title===editedActivity.title);
  const toggleCalendar=enabled=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}',$2::jsonb) WHERE id=$1",[first.id,String(enabled)]);
  await toggleCalendar(false);
  const existingSettings=(await check('admin.calendar-items.list')).calendarItems;
  expect(existingSettings).toMatchObject([{calendarItemId:originalActivity.calendarItemId,title:originalActivity.title,
    pendingActivation:true,existingDefinition:true,hasPendingDefinition:false}]);
  const existingActivitySave={...parkActivity,calendarItem:{...parkActivity.calendarItem,title:'既有會員活動預存改名',calendarItemId:originalActivity.calendarItemId},
   expectedUpdatedAt:existingSettings[0].updatedAt,requestId:crypto.randomUUID()};
  const activityBeforeEdit=await liveOfferCounts();
  const stagedActivity=(await check('admin.calendar-items.save',existingActivitySave)).calendarItem;
  expect(stagedActivity).toMatchObject({title:existingActivitySave.calendarItem.title,existingDefinition:true,hasPendingDefinition:true});
  expect(await liveOfferCounts()).toEqual(activityBeforeEdit);
  const readManual=async()=>(await h.db.query(`SELECT title FROM ${schema}.calendar_items WHERE calendar_item_id=$1`,[originalActivity.calendarItemId])).rows[0].title;
  expect(await readManual()).toBe(originalActivity.title);
  await h.db.query(`UPDATE ${schema}.calendar_items SET title='外部最新會員活動',updated_at=clock_timestamp() WHERE calendar_item_id=$1`,[originalActivity.calendarItemId]);
  await expect(toggleCalendar(true)).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await readManual()).toBe('外部最新會員活動');
  expect(await check('admin.calendar-items.delete',{calendarItemId:stagedActivity.calendarItemId,expectedUpdatedAt:stagedActivity.updatedAt,draftOnly:true}))
   .toMatchObject({deleted:true,restoredExisting:true,draftOnly:true});
  const restoredManual=(await check('admin.calendar-items.list')).calendarItems;
  expect(restoredManual).toMatchObject([{calendarItemId:originalActivity.calendarItemId,
   title:'外部最新會員活動',existingDefinition:true,hasPendingDefinition:false}]);
  expect((await call('admin.calendar-items.save',{...existingActivitySave,calendarItem:{...existingActivitySave.calendarItem,calendarItemId:publishedActivities.find(row=>row.linkUrl===externalMirror[0].link_url).calendarItemId},
   requestId:crypto.randomUUID()})).status).toBe(409);
  const ready=(await check('admin.calendar-items.save',{...existingActivitySave,expectedUpdatedAt:restoredManual[0].updatedAt,requestId:crypto.randomUUID()})).calendarItem;
  await toggleCalendar(true);
  expect(await readManual()).toBe(ready.title);
  expect(await liveOfferCounts()).toMatchObject({tickets:activityBeforeEdit.tickets,claims:activityBeforeEdit.claims,calendar:activityBeforeEdit.calendar});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','false') WHERE id=$1",[first.id]);
  const beforeFixedDraft=await liveOfferCounts();
  const fixedCounts=async()=>(await h.db.query(`SELECT
    (SELECT count(*)::int FROM ${schema}.fixed_ticket_templates) templates,
    (SELECT count(*)::int FROM ${schema}.fixed_ticket_grants) grants`)).rows[0];
  const originalFixed=await fixedCounts();
  expect(await check('admin.fixed-tickets.list')).toMatchObject({templates:[],pendingActivation:true});
  const fixedDraft={template:{...fixedTemplate,title:'預存週期發放設定',status:'active',calendarEnabled:false},draftOnly:true,requestId:crypto.randomUUID()};
  const fixedPending=await check('admin.fixed-tickets.save',fixedDraft);
  expect(fixedPending).toMatchObject({pendingActivation:true,run:null,template:{title:fixedDraft.template.title,scheduleType:'weekly',notifyLine:true}});
  expect(await check('admin.fixed-tickets.save',fixedDraft)).toEqual(fixedPending);
  const birthdayDraft={...fixedDraft,template:{...fixedDraft.template,title:'預存生日券',scheduleType:'birthday_month',
   scheduleWeekday:null,expiryMode:'month_end',expiryDays:null},requestId:crypto.randomUUID()};
  const birthday=(await check('admin.fixed-tickets.save',birthdayDraft)).template;
  expect(birthday).toMatchObject({title:birthdayDraft.template.title,scheduleType:'birthday_month',pendingActivation:true});
  const birthdayEdit={...birthdayDraft,template:{...birthdayDraft.template,fixedTicketId:birthday.fixedTicketId,title:'預存生日券改稿'},
   expectedUpdatedAt:birthday.updatedAt,requestId:crypto.randomUUID()};
  const revisedBirthday=(await check('admin.fixed-tickets.save',birthdayEdit)).template;
  expect(revisedBirthday).toMatchObject({fixedTicketId:birthday.fixedTicketId,title:birthdayEdit.template.title});
  expect((await call('admin.fixed-tickets.save',{...birthdayEdit,requestId:crypto.randomUUID()})).status).toBe(409);
  expect(await check('admin.fixed-tickets.delete',{fixedTicketId:birthday.fixedTicketId,expectedUpdatedAt:revisedBirthday.updatedAt,draftOnly:true}))
   .toMatchObject({fixedTicketId:birthday.fixedTicketId,deleted:true,draftOnly:true});
  expect((await call('admin.fixed-tickets.run',{fixedTicketId:fixedPending.template.fixedTicketId})).status).toBe(403);
  expect(await fixedCounts()).toEqual(originalFixed);
  expect(await liveOfferCounts()).toEqual(beforeFixedDraft);
  await openEvents();
  expect(await fixedCounts()).toMatchObject({templates:originalFixed.templates+1,grants:originalFixed.grants});
  expect((await check('admin.fixed-tickets.list')).templates).toContainEqual(expect.objectContaining({title:fixedDraft.template.title,notifyLine:true}));
  expect((await call('admin.fixed-tickets.save',{...fixedDraft,requestId:crypto.randomUUID()})).status).toBe(409);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const publishedFixed=(await check('admin.fixed-tickets.list')).templates.find(row=>row.title===fixedDraft.template.title);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','false') WHERE id=$1",[first.id]);
  const currentFixed=(await check('admin.fixed-tickets.list')).templates.find(row=>row.fixedTicketId===publishedFixed.fixedTicketId);
  expect(currentFixed).toMatchObject({title:publishedFixed.title,existingDefinition:true,hasPendingDefinition:false});
  const reviseExistingFixed={...fixedDraft,template:{...fixedDraft.template,title:'既有固定票券預存調整',fixedTicketId:publishedFixed.fixedTicketId},
   expectedUpdatedAt:currentFixed.updatedAt,requestId:crypto.randomUUID()};
  const actualFixedBefore=await fixedCounts();
  const stagedFixed=(await check('admin.fixed-tickets.save',reviseExistingFixed)).template;
  expect(stagedFixed).toMatchObject({title:reviseExistingFixed.template.title,existingDefinition:true,hasPendingDefinition:true});
  expect(await fixedCounts()).toEqual(actualFixedBefore);
  const readFixed=async()=>(await h.db.query(`SELECT title FROM ${schema}.fixed_ticket_templates WHERE fixed_ticket_id=$1`,[publishedFixed.fixedTicketId])).rows[0].title;
  expect(await readFixed()).toBe(publishedFixed.title);
  await h.db.query(`UPDATE ${schema}.fixed_ticket_templates SET title='外部既有固定票券更新',updated_at=clock_timestamp() WHERE fixed_ticket_id=$1`,[publishedFixed.fixedTicketId]);
  await expect(openEvents()).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await readFixed()).toBe('外部既有固定票券更新');
  expect(await check('admin.fixed-tickets.delete',{fixedTicketId:stagedFixed.fixedTicketId,expectedUpdatedAt:stagedFixed.updatedAt,draftOnly:true}))
   .toMatchObject({deleted:true,restoredExisting:true,draftOnly:true});
  const latestFixed=(await check('admin.fixed-tickets.list')).templates.find(row=>row.fixedTicketId===publishedFixed.fixedTicketId);
  expect(latestFixed).toMatchObject({title:'外部既有固定票券更新',existingDefinition:true,hasPendingDefinition:false});
  const reapproved=(await check('admin.fixed-tickets.save',{...reviseExistingFixed,expectedUpdatedAt:latestFixed.updatedAt,requestId:crypto.randomUUID()})).template;
  await openEvents();
  expect(await readFixed()).toBe(reapproved.title);
  expect(await fixedCounts()).toEqual(actualFixedBefore);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const closeBoth=()=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{events}','false'),'{calendar}','false') WHERE id=$1",[first.id]);
  await closeBoth();
  const beforeClosedDependency=await fixedCounts();
  const operationalBefore=await liveOfferCounts();
  const scheduledCount=async()=>(await h.db.query(`SELECT count(*)::int AS n FROM ${schema}.scheduled_grant_messages`)).rows[0].n;
  const scheduledBefore=await scheduledCount();
  const stagedFixedCalendar={...fixedDraft,template:{...fixedDraft.template,title:'先存固定票券的日曆選擇',
   calendarEnabled:true},requestId:crypto.randomUUID()};
  expect(await check('admin.fixed-tickets.save',stagedFixedCalendar)).toMatchObject({pendingActivation:true,run:null,
   template:{title:stagedFixedCalendar.template.title,calendarEnabled:true}});
  const changedExternally={...stagedFixedCalendar,template:{...stagedFixedCalendar.template,title:'會有較新版本的日曆設定'},
   requestId:crypto.randomUUID()};
  await check('admin.fixed-tickets.save',changedExternally);
  expect(await fixedCounts()).toEqual(beforeClosedDependency);
  expect(await liveOfferCounts()).toEqual(operationalBefore);
  expect(await scheduledCount()).toBe(scheduledBefore);
  await openEvents();
  const ownFixedCalendar=async(title)=>(await h.db.query(`SELECT fixed_ticket_id,calendar_enabled FROM ${schema}.fixed_ticket_templates WHERE title=$1 AND deleted_at IS NULL`,[title])).rows[0];
  expect(await ownFixedCalendar(stagedFixedCalendar.template.title)).toMatchObject({calendar_enabled:false});
  const changedId=(await ownFixedCalendar(changedExternally.template.title)).fixed_ticket_id;
  await h.db.query(`UPDATE ${schema}.fixed_ticket_templates SET quota=32,updated_at=clock_timestamp() WHERE fixed_ticket_id=$1`,[changedId]);
  await toggleCalendar(true);
  expect(await ownFixedCalendar(stagedFixedCalendar.template.title)).toMatchObject({calendar_enabled:true});
  expect((await h.db.query(`SELECT quota,calendar_enabled FROM ${schema}.fixed_ticket_templates WHERE fixed_ticket_id=$1`,[changedId])).rows)
   .toEqual([{quota:32,calendar_enabled:false}]);
  expect((await h.db.query("SELECT detail->>'reason' AS reason FROM platform_private.audit_events WHERE tenant_id=$1 AND action='ROOT_FIXED_CALENDAR_DRAFT_NOT_APPLIED' AND detail->>'templateId'=$2",[first.id,changedId])).rows)
   .toEqual([{reason:'definition_changed'}]);
  await closeBoth();
  const removeTitle=stagedFixedCalendar.template.title;
  const removalBase=(await check('admin.fixed-tickets.list')).templates.find(row=>row.title===removeTitle);
  await check('admin.fixed-tickets.save',{...stagedFixedCalendar,expectedUpdatedAt:removalBase.updatedAt,requestId:crypto.randomUUID(),
   template:{...stagedFixedCalendar.template,fixedTicketId:removalBase.fixedTicketId,calendarEnabled:false}});
  await openEvents();
  expect(await ownFixedCalendar(removeTitle)).toEqual({fixed_ticket_id:removalBase.fixedTicketId,calendar_enabled:true});
  await toggleCalendar(true);
  expect(await ownFixedCalendar(removeTitle)).toEqual({fixed_ticket_id:removalBase.fixedTicketId,calendar_enabled:false});
  await closeBoth();
  const birthdayWithCalendar={...birthdayDraft,template:{...birthdayDraft.template,title:'日曆先開通的預存生日券',calendarEnabled:true},
   requestId:crypto.randomUUID()};
  await check('admin.fixed-tickets.save',birthdayWithCalendar);
  await toggleCalendar(true);
  expect(await ownFixedCalendar(birthdayWithCalendar.template.title)).toBeUndefined();
  await openEvents();
  expect(await ownFixedCalendar(birthdayWithCalendar.template.title)).toMatchObject({calendar_enabled:true});
  expect(await fixedCounts()).toEqual({templates:beforeClosedDependency.templates+3,grants:beforeClosedDependency.grants});
  const {realtime,...operationalCounts}=operationalBefore;
  expect(await liveOfferCounts()).toMatchObject(operationalCounts);
  expect(await scheduledCount()).toBe(scheduledBefore);
  await closeBoth();
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const beforePrivateCopies=await liveOfferCounts(),fixedBeforePrivateCopies=await fixedCounts();
  const closedOffers=(await check('admin.event-tickets.list')).eventTickets;
  const closedFixed=(await check('admin.fixed-tickets.list')).templates;
  const sourceManualOffer=closedOffers.find(row=>row.existingDefinition&&row.ticketType==='coupon');
  expect(sourceManualOffer).toBeTruthy();
  const sourceFixed=closedFixed.find(row=>row.title===birthdayWithCalendar.template.title);
  const firstCopy={title:'活動票券私有複本',kind:'event',sourceId:sourceManualOffer.eventTicketId,
   draftOnly:true,expectedUpdatedAt:sourceManualOffer.updatedAt,requestId:'COPY-'+crypto.randomUUID()};
  const secondCopy={title:'固定票券私有複本',kind:'fixed',sourceId:sourceFixed.fixedTicketId,
   draftOnly:true,expectedUpdatedAt:sourceFixed.updatedAt,requestId:'COPY-'+crypto.randomUUID()};
  expect((await call('admin.settings.copy',{...firstCopy,expectedUpdatedAt:'2020-01-01T00:00:00Z'})).status).toBe(409);
  expect((await call('admin.settings.copy',{...secondCopy,sourceId:'FT-other-tenant-fixture'})).status).toBe(409);
  expect((await call('admin.settings.copy',{...firstCopy,business:other.slug})).status).toBe(401);
  const firstCopied=await check('admin.settings.copy',firstCopy);
  expect(firstCopied).toMatchObject({kind:'event',status:'draft',pendingActivation:true});
  expect(await check('admin.settings.copy',firstCopy)).toEqual(firstCopied);
  const secondCopied=await check('admin.settings.copy',secondCopy);
  expect(secondCopied).toMatchObject({kind:'fixed',status:'draft',pendingActivation:true});
  expect(await check('admin.settings.copy',secondCopy)).toEqual(secondCopied);
  const offersAfterCopy=(await check('admin.event-tickets.list')).eventTickets;
  expect(offersAfterCopy.find(row=>row.eventTicketId===firstCopied.publicId)).toMatchObject({title:firstCopy.title,status:'draft',
   pendingCalendarEnabled:false,hasPendingDefinition:true,existingDefinition:false});
  const fixedAfterCopy=(await check('admin.fixed-tickets.list')).templates;
  expect(fixedAfterCopy.find(row=>row.fixedTicketId===secondCopied.publicId)).toMatchObject({title:secondCopy.title,status:'draft',
   calendarEnabled:false,notifyLine:false,hasPendingDefinition:true,existingDefinition:false});
  expect(await liveOfferCounts()).toEqual(beforePrivateCopies);
  expect(await fixedCounts()).toEqual(fixedBeforePrivateCopies);
  expect(await scheduledCount()).toBe(scheduledBefore);
  expect((await call('admin.settings.copy',{...firstCopy,title:'不是同一次複製'})).status).toBe(409);
  await openEvents();
  expect((await call('admin.settings.copy',firstCopy)).status).toBe(409);
  expect((await call('admin.settings.copy',{...firstCopy,draftOnly:false})).status).toBe(409);
  const nowOpenOffers=(await check('admin.event-tickets.list')).eventTickets;
  expect(nowOpenOffers.find(row=>row.eventTicketId===firstCopied.publicId)).toMatchObject({title:firstCopy.title,status:'draft',claimedCount:0});
  const nowOpenFixed=(await check('admin.fixed-tickets.list')).templates;
  expect(nowOpenFixed.find(row=>row.title===secondCopy.title)).toMatchObject({status:'draft',calendarEnabled:false,notifyLine:false});
  expect(await fixedCounts()).toEqual({...fixedBeforePrivateCopies,templates:fixedBeforePrivateCopies.templates+1});
  expect(await scheduledCount()).toBe(scheduledBefore);
  // Events are now independently open; only their calendar integration is still closed.
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const beforeIndependentCalendar=await liveOfferCounts();
  const pendingLink={eventTicket:{...eventTicket,title:'票券已開，預存加入日曆'},calendarDraftOnly:true,calendarEnabled:true,requestId:crypto.randomUUID()};
  const resultForPending=(await check('admin.event-tickets.save',pendingLink)).eventTicket;
  expect(resultForPending).toMatchObject({title:pendingLink.eventTicket.title,pendingCalendarEnabled:true});
  expect((await check('admin.event-tickets.list')).eventTickets.find(row=>row.eventTicketId===resultForPending.eventTicketId))
    .toMatchObject({pendingCalendarEnabled:true});
  expect((await liveOfferCounts()).calendar).toBe(beforeIndependentCalendar.calendar);
  expect((await check('admin.event-tickets.save',pendingLink)).eventTicket.eventTicketId).toBe(resultForPending.eventTicketId);
  expect((await call('admin.event-tickets.save',{...pendingLink,calendarDraftOnly:undefined,requestId:crypto.randomUUID()})).status).toBe(403);
  expect((await call('admin.event-tickets.save',{...pendingLink,eventTicket:{...pendingLink.eventTicket,startsOn:''},
    requestId:crypto.randomUUID()})).status).toBe(400);
  const calendarStillClosed=await check('admin.calendar-items.list');
  expect(calendarStillClosed.pendingActivation).toBe(true);
  expect(calendarStillClosed.calendarItems.every(row=>!row.linkUrl.includes('source=event-ticket-calendar'))).toBe(true);
  const independentFixed={template:{...fixedTemplate,title:'固定券已開，預存加入日曆',calendarEnabled:true},
    calendarDraftOnly:true,requestId:crypto.randomUUID()};
  const resultFixedPending=(await check('admin.fixed-tickets.save',independentFixed)).template;
  expect(resultFixedPending).toMatchObject({title:independentFixed.template.title,calendarEnabled:true});
  expect((await ownFixedCalendar(independentFixed.template.title)).calendar_enabled).toBe(false);
  expect((await check('admin.fixed-tickets.list')).templates.find(row=>row.fixedTicketId===resultFixedPending.fixedTicketId))
    .toMatchObject({calendarEnabled:true});
  const fixedUnrelated=await check('admin.fixed-tickets.save',{template:{...independentFixed.template,quota:15,
    calendarEnabled:false,fixedTicketId:resultFixedPending.fixedTicketId},
    expectedUpdatedAt:resultFixedPending.updatedAt,requestId:crypto.randomUUID()});
  expect(fixedUnrelated.template).toMatchObject({quota:15,calendarEnabled:true});
  expect((await ownFixedCalendar(independentFixed.template.title)).calendar_enabled).toBe(false);
  expect(await scheduledCount()).toBe(scheduledBefore);
  await toggleCalendar(true);
  expect((await check('admin.calendar-items.list')).calendarItems)
    .toContainEqual(expect.objectContaining({linkUrl:expect.stringContaining(resultForPending.eventTicketId),title:pendingLink.eventTicket.title}));
  expect((await ownFixedCalendar(independentFixed.template.title)).calendar_enabled).toBe(true);
  expect((await call('admin.fixed-tickets.save',{...independentFixed,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.event-tickets.save',{...pendingLink,requestId:crypto.randomUUID()})).status).toBe(409);

 }catch(error){if(error.where)error.message+= ' ('+error.where+')';throw error;}finally{await h.db.close();}
});

const runNativeBookingSettings=focused=>async({page})=>{
 test.setTimeout(focused?30000:45000);
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
  for(const f of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164280_root_native_booking_settings.sql','20261205164290_root_native_booking_catalog.sql',
    '20261205164505_root_preconfigure_booking_basics.sql','20261205164506_root_preconfigure_booking_messages.sql',
    '20261205164507_root_preconfigure_booking_risk.sql','20261205164508_root_preconfigure_booking_snapshot_location.sql',
    '20261205164509_root_preconfigure_booking_type_names.sql','20261205164510_root_native_type_rename_snapshot_compat.sql',
    '20261205164511_root_preconfigure_new_booking_services.sql',
    '20261205164512_root_preconfigure_booking_prices.sql','20261223063100_booking_no_show_policy_public.sql','20261223063200_root_booking_no_show_optional_contact.sql']) await h.db.exec(read(f));
  const flags={membership:true,points:false,events:true,calendar:true,integrations:false,booking:true,testing:false,usage:false};
  const first=await h.approve('U'+'2'.repeat(32),'native-booking-config-shop',flags);
  const other=await h.approve('U'+'2'.repeat(32),'native-booking-config-other',flags);
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`
   ALTER TABLE ${schema}.booking_settings
    ADD COLUMN IF NOT EXISTS technician_hours_enabled boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS work_start_time time NOT NULL DEFAULT '09:00',
    ADD COLUMN IF NOT EXISTS work_end_time time NOT NULL DEFAULT '17:00',
    ADD COLUMN IF NOT EXISTS allow_end_overrun boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS max_end_overrun_minutes int NOT NULL DEFAULT 15,
    ADD COLUMN IF NOT EXISTS slot_interval_minutes int NOT NULL DEFAULT 30,
    ADD COLUMN IF NOT EXISTS slot_buffer_minutes int NOT NULL DEFAULT 10,
    ADD COLUMN IF NOT EXISTS min_advance_days int NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS max_advance_days int NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS pending_booking_limit int NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS phone_booking_number text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS booking_notice text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS holiday_notice text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS out_of_range_notice text NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS onsite_edit_message text NOT NULL DEFAULT '原提醒',
    ADD COLUMN IF NOT EXISTS pending_message text NOT NULL DEFAULT '原申請訊息',
    ADD COLUMN IF NOT EXISTS reminder_message text NOT NULL DEFAULT '原預約提醒',
    ADD COLUMN IF NOT EXISTS reminder_enabled boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS reminder_time time NOT NULL DEFAULT '18:00',
    ADD COLUMN IF NOT EXISTS snapshot_location_required boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS snapshot_locations jsonb NOT NULL DEFAULT '[]',
    ADD COLUMN IF NOT EXISTS ticket_booking_required boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS max_party_size int NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS require_primary_technician boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS allow_member_onsite_female boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS allow_member_onsite_general boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS primary_technician_id uuid;
   ALTER TABLE ${schema}.calendar_items ADD COLUMN IF NOT EXISTS required_service_groups jsonb NOT NULL DEFAULT '[]';
   ALTER TABLE ${schema}.booking_services
    ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
    ADD COLUMN IF NOT EXISTS service_type text,
    ADD COLUMN IF NOT EXISTS requires_companion_service boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS female_requires_female_technician boolean NOT NULL DEFAULT false;
   ALTER TABLE ${schema}.booking_service_types
    ADD COLUMN IF NOT EXISTS created_at timestamptz DEFAULT now(),ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();
   ALTER TABLE ${schema}.booking_technicians ADD COLUMN IF NOT EXISTS removed_at timestamptz,
    ADD COLUMN IF NOT EXISTS gender text DEFAULT 'unspecified',ADD COLUMN IF NOT EXISTS allowed_service_ids uuid[];
   INSERT INTO ${schema}.booking_services(id,title,duration_minutes,price_amount,counts_toward_membership,is_active,created_by)
    VALUES('00000000-0000-4000-8000-000000000010','測試店內服務',30,0,false,true,'fixture')
    ON CONFLICT(id) DO NOTHING;
   UPDATE ${schema}.booking_settings SET slot_buffer_minutes=10,reminder_enabled=true WHERE id=1;
  `);
  const rosterInstaller=read('20261204204600_booking_roster_internal_base_writers.sql');
  await h.db.exec(rosterInstaller.slice(0,rosterInstaller.indexOf('create function platform_private.install_booking_roster_internal_base_writers')));
  await h.db.exec(read('20261205164533_root_native_member_onsite_settings.sql'));
  await h.db.exec(read('20261205164538_root_native_member_onsite_general_settings.sql'));
  await h.db.exec(read('20261210222057_booking_store_service_name.sql'));
  if(focused){
  // Root fixture has a deliberately reduced booking schema; install the
  // actual root settings patch against it, while the settings-chain fixture
  // separately exercises the current/future-tenant installer and guard.
  for (const tenant of [first,other])
    await h.db.exec(`ALTER TABLE business_${tenant.id.replaceAll('-','')}.booking_settings ADD COLUMN max_advance_months integer CHECK(max_advance_months BETWEEN 0 AND 12)`);
  const monthMigration=read('20261223040000_booking_calendar_month_limit.sql');
  await h.db.exec(monthMigration.slice(monthMigration.indexOf('-- Root native')));


   const policyMigration=read('20261223043000_member_booking_technician_policy.sql');
   const setter=policyMigration.slice(policyMigration.indexOf('CREATE FUNCTION public.admin_member_booking_technician_policy('),policyMigration.indexOf('-- Check the final persisted assignments'));
   for(const tenant of [first,other]){
    const s='business_'+tenant.id.replaceAll('-','');
    await h.db.exec(`ALTER TABLE ${s}.members ADD COLUMN booking_allowed_technician_ids uuid[]`);
    await h.db.exec(setter.replaceAll('public.',s+'.'));
   }
   await h.db.exec(policyMigration.slice(policyMigration.indexOf('-- Root workbench:')));
   await h.db.exec('ALTER TABLE public.members ADD COLUMN IF NOT EXISTS booking_allowed_technician_ids uuid[]');
   await h.db.exec(setter);
   await h.db.exec(read('20261223070600_member_booking_primary_lock.sql'));
   await h.db.exec(read('20261224006000_member_primary_preference.sql'));
  for(const tenant of [first,other])
   await h.db.exec(`ALTER TABLE business_${tenant.id.replaceAll('-','')}.booking_settings ADD COLUMN append_frontdesk_copy_link boolean NOT NULL DEFAULT true`);
  const copyPreference=read('20261224006600_booking_copy_frontdesk_preference.sql');
  await h.db.exec(copyPreference.slice(copyPreference.indexOf('-- Root native')));

  }

  const typeSql=read('20260919084927_booking_service_type_completion_rewards.sql')
    .match(/create or replace function public\.save_booking_service_type\([\s\S]+?\$function\$;/)[0];
  const typeRemove=read('20260910233000_booking_admin_crud_batch.sql')
    .match(/create or replace function public\.delete_booking_service_type\([\s\S]+?\$\$;/)[0];
  const serviceLegacy=read('20260919081500_preserve_booking_addon_flag_in_batch.sql');
  const servicePatch=read('20261204180000_booking_item_female_technician_policy.sql');
  const patch=servicePatch.slice(servicePatch.indexOf("v_signature:=format('%I.apply_booking_service_batch"),
    servicePatch.indexOf('-- Persist the recorded salutation'));
  await h.db.exec(typeSql.replaceAll('public.',schema+'.'));
  await h.db.exec(typeRemove.replaceAll('public.',schema+'.'));
  await h.db.exec(serviceLegacy.replaceAll('public.',schema+'.'));
  await h.db.exec(`do $native$ declare v_schema text:='${schema}'; v_signature text; v_definition text;begin
    ${patch}
   end $native$;`);
  const priceInstaller=read('20261105044538_booking_item_price_publishing.sql');
  await h.db.exec(priceInstaller.slice(priceInstaller.indexOf('  alter table %1$I.booking_services add column'),
    priceInstaller.indexOf('  create or replace function %1$I.booking_price_require_admin')).replaceAll('%1$I',schema));
  await h.db.exec(`CREATE VIEW ${schema}.booking_services_priced AS
    SELECT s.id,s.title,s.description,s.service_type,s.duration_minutes,(price.entry->>'priceAmount')::int price_amount,
    s.created_at,s.updated_at,s.deleted_at,s.is_active,s.requires_companion_service,s.female_requires_female_technician,
    price.entry->>'priceVersion' price_version,price.entry->>'nextPriceAt' next_price_at
    FROM ${schema}.booking_services s CROSS JOIN LATERAL (SELECT ${schema}.booking_price_resolve(s.id) entry OFFSET 0) price;`);
  const risk=read('20261021045611_booking_no_show_policy.sql');
  await h.db.exec(risk.slice(risk.indexOf('create table if not exists S.booking_no_show_policy'),
    risk.indexOf('create table if not exists S.booking_no_show_events')).replaceAll('S.',schema+'.')
    .replace('appeal_enabled boolean not null default true','appeal_enabled boolean not null default false'));
  const technician=(await h.db.query(`INSERT INTO ${schema}.booking_technicians(name,created_by) VALUES('班表技師','fixture')
    RETURNING id`)).rows[0].id;
  const selection={business:first.slug,surface:'admin'};
  const prepare=await h.call({...selection,action:'platform.root.merchant-workbench.open'});
  expect(prepare.status).toBe(200);
  const exchange=await h.call({...selection,action:'platform.root.merchant-workbench.exchange',handoff:prepare.body.data.handoff});
  expect(exchange.status).toBe(200);
  const call=(action,payload={})=>h.call({...selection,workbenchSession:exchange.body.data.session,action,...payload});
  const check=async(action,payload={})=>{
   const res=await call(action,payload);
   expect(res.status,JSON.stringify(res.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
   return res.body.data;
  };
  const catalog=await check('admin.booking.manage.bootstrap');
  expect(catalog.settings).toMatchObject({pendingBookingLimit:0,storeServiceMinutes:10,slotBufferMinutes:10});
  expect(catalog).not.toHaveProperty('bookings');
  const config={expectedUpdatedAt:catalog.settings.updatedAt,pendingBookingLimit:2,storeServiceMinutes:45,storeServiceName:'  到店暖身  ',
    workStartTime:'08:00',workEndTime:'23:00',minAdvanceDays:1,maxAdvanceDays:21,...(focused?{maxAdvanceMonths:1}:{}),slotIntervalMinutes:15,
    snapshotLocationRequired:true,snapshotLocations:[{name:'測試門市',latitude:25,longitude:121,radiusMeters:100}],
    phoneBookingNumber:'0912345678'};
  let saved=(await check('admin.booking.settings.save',config)).settings;
  expect(saved).toMatchObject({pendingBookingLimit:2,storeServiceMinutes:45,slotBufferMinutes:10,storeServiceName:'到店暖身',
    reminderEnabled:true,minAdvanceDays:1,...(focused?{maxAdvanceMonths:1}:{}),workStartTime:'08:00',snapshotLocations:config.snapshotLocations});
  expect((await call('admin.booking.settings.save',config)).body.error.code).toBe('BOOKING_SETTINGS_CONFLICT');
  expect((await check('admin.booking.manage.bootstrap')).settings.storeServiceName).toBe('到店暖身');
  expect((await call('admin.booking.settings.save',{...config,expectedUpdatedAt:saved.updatedAt,storeServiceName:'兩\n行'})).status).toBe(400);
  expect((await call('admin.booking.manage.bootstrap',{business:other.slug})).status).toBe(401);
  if(focused){
  expect((await h.db.query(`SELECT max_advance_months FROM business_${other.id.replaceAll('-','')}.booking_settings WHERE id=1`)).rows[0].max_advance_months).toBeNull();
  for(const maxAdvanceMonths of [-1,13,1.5,'1']) expect((await call('admin.booking.settings.save',{...config,expectedUpdatedAt:saved.updatedAt,maxAdvanceMonths})).status).toBe(400);
  const {maxAdvanceMonths:ignored,...legacyConfig}=config;
  saved=(await check('admin.booking.settings.save',{...legacyConfig,expectedUpdatedAt:saved.updatedAt})).settings;
  expect(saved.maxAdvanceMonths).toBe(1);
  saved=(await check('admin.booking.settings.save',{...config,expectedUpdatedAt:saved.updatedAt,maxAdvanceMonths:0})).settings;
  expect(saved.maxAdvanceMonths).toBe(0);
  saved=(await check('admin.booking.settings.save',{...config,expectedUpdatedAt:saved.updatedAt,maxAdvanceMonths:null})).settings;
  expect(saved.maxAdvanceMonths).toBeNull();
  // Root still has full management rights, but a disabled frontdesk cannot
  // configure a URL preference; other booking settings remain editable.
  expect(saved.frontdeskCopySettingAvailable).toBe(false);
  expect((await call('admin.booking.settings.save',{...legacyConfig,expectedUpdatedAt:saved.updatedAt,appendFrontdeskCopyLink:false})).status).toBe(403);
  await h.db.query("UPDATE platform_private.tenants SET features=features||'{\"frontdesk\":true}'::jsonb WHERE id=$1",[first.id]);
  const copyConfig=(await check('admin.booking.manage.bootstrap')).settings;
  expect(copyConfig).toMatchObject({frontdeskCopySettingAvailable:true,appendFrontdeskCopyLink:true});
  saved=(await check('admin.booking.settings.save',{...legacyConfig,expectedUpdatedAt:copyConfig.updatedAt,appendFrontdeskCopyLink:false})).settings;
  expect(saved).toMatchObject({appendFrontdeskCopyLink:false,maxAdvanceMonths:null});
  expect((await h.db.query(`SELECT append_frontdesk_copy_link FROM business_${other.id.replaceAll('-','')}.booking_settings WHERE id=1`)).rows[0].append_frontdesk_copy_link).toBe(true);
  saved=(await check('admin.booking.settings.save',{...legacyConfig,expectedUpdatedAt:saved.updatedAt})).settings;
  expect(saved.appendFrontdeskCopyLink).toBe(false);
  await h.db.query("UPDATE platform_private.tenants SET features=features||'{\"frontdesk\":false}'::jsonb WHERE id=$1",[first.id]);
  expect((await check('admin.booking.manage.bootstrap')).settings).toMatchObject({frontdeskCopySettingAvailable:false,appendFrontdeskCopyLink:false});
  expect((await call('admin.booking.settings.save',{...legacyConfig,expectedUpdatedAt:saved.updatedAt,appendFrontdeskCopyLink:true})).status).toBe(403);
  await h.db.exec('TRUNCATE public.api_rate_limits'); // New focused policy journey.


   const lineUserId='U'+'7'.repeat(32);
   for(const tenant of [first,other])await h.db.query(`INSERT INTO business_${tenant.id.replaceAll('-','')}.members(line_user_id,member_code,status,membership_status,is_test_account)
    VALUES($1,'QA-894','active','active',true)`,[lineUserId]);
   await h.db.query(`UPDATE ${schema}.booking_settings SET primary_technician_id=$1 WHERE id=1`,[technician]);
   const original=await check('admin.booking.member-technicians.get',{lineUserId});
   expect(original.primaryTechnicianId).toBe(technician);
   expect(original.member.allowedTechnicianIds).toBeNull();
   expect(original.technicians).toContainEqual(expect.objectContaining({technicianId:technician}));
   const policy={lineUserId,expectedUpdatedAt:original.member.updatedAt,allowedTechnicianIds:[technician]};
   expect((await call('admin.booking.member-technicians.save',{...policy,business:other.slug})).status).toBe(401);
   expect((await call('admin.booking.member-technicians.save',{...policy,allowedTechnicianIds:['90000000-0000-4000-8000-000000000001']})).status).toBe(400);
   expect((await call('admin.booking.member-technicians.save',{...policy,allowedTechnicianIds:[]})).status).toBe(400);
   const changed=await check('admin.booking.member-technicians.save',policy);
   expect(changed.member.allowedTechnicianIds).toEqual([technician]);
   expect((await check('admin.booking.member-technicians.get',{lineUserId})).member).toEqual(changed.member);
   expect((await call('admin.booking.member-technicians.save',policy)).status).toBe(409);
   expect((await h.db.query(`SELECT booking_allowed_technician_ids FROM business_${other.id.replaceAll('-','')}.members WHERE line_user_id=$1`,[lineUserId])).rows[0].booking_allowed_technician_ids).toBeNull();
   const cleared=await check('admin.booking.member-technicians.save',{...policy,expectedUpdatedAt:changed.member.updatedAt,allowedTechnicianIds:null});
   expect(cleared.member.allowedTechnicianIds).toBeNull();
   expect(cleared.member.requirePrimaryTechnician).toBe(true);
   expect((await call('admin.booking.member-technicians.save',{...policy,expectedUpdatedAt:cleared.member.updatedAt,requirePrimaryTechnician:'false'})).status).toBe(400);
   const optionalTech=(await h.db.query(`insert into ${schema}.booking_technicians(name,is_active,created_by) values('可選技師',true,'fixture') returning id`)).rows[0].id;
   const optional=await check('admin.booking.member-technicians.save',{...policy,expectedUpdatedAt:cleared.member.updatedAt,allowedTechnicianIds:[optionalTech],requirePrimaryTechnician:false});
   expect(optional.member.requirePrimaryTechnician).toBe(false);expect(optional.primaryTechnicianId).toBe(technician);
   expect(optional.member.allowedTechnicianIds).toEqual([optionalTech]);
   expect((await check('admin.booking.member-technicians.get',{lineUserId})).member).toEqual(optional.member);
   expect((await h.db.query(`select booking_require_primary_technician from business_${other.id.replaceAll('-','')}.members where line_user_id=$1`,[lineUserId])).rows[0].booking_require_primary_technician).toBeNull();

   await h.db.query('UPDATE platform_private.super_admins SET enabled=false WHERE line_user_id=$1',[h.root]);
   expect((await call('admin.booking.member-technicians.get',{lineUserId})).status).toBe(403);
   return;
  }

  const messages={expectedUpdatedAt:saved.updatedAt,requestId:crypto.randomUUID(),bookingNotice:'原表單預約規則',
   pendingMessage:'請候確認',reminderMessage:'請準時',onsiteEditMessage:'請至現場詢問'};
  await h.db.exec(`update ${schema}.booking_settings set holiday_notice='native old holiday',out_of_range_notice='native old range'`);
  messages.expectedUpdatedAt=(await check('admin.booking.manage.bootstrap')).settings.updatedAt;
  const updated=await check('admin.booking.messages.save',messages);
  expect(updated.messages.pendingMessage).toBe('請候確認');
  expect(await check('admin.booking.messages.save',messages)).toEqual(updated);
  const legacyMessage={...messages,expectedUpdatedAt:updated.updatedAt,requestId:crypto.randomUUID(),holidayNotice:'ignore holiday',outOfRangeNotice:'ignore range'};
  const legacySaved=await check('admin.booking.messages.save',legacyMessage);
  expect(await check('admin.booking.messages.save',legacyMessage)).toEqual(legacySaved);
  expect((await h.db.query(`select holiday_notice,out_of_range_notice from ${schema}.booking_settings where id=1`)).rows[0]).toEqual({holiday_notice:'native old holiday',out_of_range_notice:'native old range'});
  const resource=await check('admin.booking.resources.bootstrap');
  expect(resource.technicians).toEqual(expect.arrayContaining([expect.objectContaining({technicianId:technician})]));
  expect(resource.settings).toMatchObject({allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:false});
  const editResources={expectedUpdatedAt:resource.settings.updatedAt,
    requirePrimaryTechnician:false,primaryTechnicianId:technician,maxPartySize:3};
  expect((await call('admin.booking.resources.settings.save',{...editResources,allowMemberOnsiteFemale:'false'})).status).toBe(400);
  expect((await call('admin.booking.resources.settings.save',{...editResources,business:other.slug,allowMemberOnsiteFemale:false})).status).toBe(401);
  const resources=await check('admin.booking.resources.settings.save',{...editResources,allowMemberOnsiteFemale:false});
  expect(resources.settings).toMatchObject({requirePrimaryTechnician:true,primaryTechnicianId:technician,maxPartySize:3,allowMemberOnsiteFemale:false});
  expect((await check('admin.booking.resources.bootstrap')).settings.allowMemberOnsiteFemale).toBe(false);
  expect((await call('admin.booking.resources.settings.save',{...editResources,allowMemberOnsiteFemale:true})).status).toBe(409);
  const oldClient=await check('admin.booking.resources.settings.save',{...editResources,expectedUpdatedAt:resources.settings.updatedAt});
  expect(oldClient.settings).toMatchObject({allowMemberOnsiteFemale:false,allowMemberOnsiteGeneral:false});
  const enableGeneral={...editResources,expectedUpdatedAt:oldClient.settings.updatedAt,allowMemberOnsiteGeneral:true};
  expect((await call('admin.booking.resources.settings.save',{...enableGeneral,allowMemberOnsiteGeneral:'true'})).status).toBe(400);
  const generalOnly=await check('admin.booking.resources.settings.save',enableGeneral);
  expect(generalOnly.settings).toMatchObject({allowMemberOnsiteFemale:false,allowMemberOnsiteGeneral:true});
  const both=await check('admin.booking.resources.settings.save',{...editResources,expectedUpdatedAt:generalOnly.settings.updatedAt,allowMemberOnsiteFemale:true});
  expect(both.settings).toMatchObject({allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:true});
  expect((await check('admin.booking.resources.bootstrap')).settings)
   .toMatchObject({allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:true});
  const onsiteAudit=(await h.db.query('SELECT actor,detail FROM platform_private.audit_events WHERE tenant_id=$1 AND action=$2',
   [first.id,'ROOT_NATIVE_BOOKING_ONSITE_SETTING_UPDATED'])).rows;
  expect(onsiteAudit).toHaveLength(3);
  expect(onsiteAudit).toEqual(expect.arrayContaining([
   {actor:h.root,detail:{allowMemberOnsiteFemale:false}},
   {actor:h.root,detail:{allowMemberOnsiteGeneral:true}},
   {actor:h.root,detail:{allowMemberOnsiteFemale:true}},
  ]));
  await h.db.exec('TRUNCATE public.api_rate_limits'); // Next isolated minute for unrelated technician operations.
  const portalSql=read('20261204161000_technician_line_portal.sql');
  await h.db.exec(portalSql.slice(portalSql.indexOf('create table platform_private.technician_vacations'),
    portalSql.indexOf('alter table platform_private.technician_routes')));
  const calendarSql=read('20261205091000_admin_technician_availability.sql');
  await h.db.exec(read('20261204202000_technician_calendar_grant.sql'));
  await h.db.exec(calendarSql.slice(calendarSql.indexOf('create or replace function public.platform_admin_booking_primary_technician_leave_calendar'),
    calendarSql.indexOf('-- The new projection remains inactive')));
  const secondary=(await h.db.query(`INSERT INTO ${schema}.booking_technicians(name,created_by) VALUES('非主要技師','fixture') RETURNING id`)).rows[0].id;
  // Availability only includes current/future leave. Derive the fixture
  // range from the same Taipei calendar as the SQL, even after midnight.
  const fixtureDate=(await h.db.query("SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date+n,'YYYY-MM-DD') AS date FROM generate_series(0,5) AS n ORDER BY n")).rows.map(row=>row.date);
  const [rangeStart,firstLeave,secondaryStart,secondaryEnd,foreignLeave,rangeEnd]=fixtureDate;
  await h.db.query(`INSERT INTO platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date,reason)
    VALUES($1,$2,$5,$5,'不回傳理由'),($1,$3,$6,$7,'不回傳理由'),($4,$2,$8,$8,'非本店資料')`,
    [first.id,technician,secondary,other.id,firstLeave,secondaryStart,secondaryEnd,foreignLeave]);
  const range={startDate:rangeStart,endDate:rangeEnd};
  const calendar=await check('admin.booking.technician-leave.calendar',range);
  expect(calendar).toEqual({technicianLeaves:[
    {technicianId:technician,displayName:'班表技師',startDate:firstLeave,endDate:firstLeave},
    {technicianId:secondary,displayName:'非主要技師',startDate:secondaryStart,endDate:secondaryEnd},
  ]});
  expect(await check('admin.booking.technician-leave.calendar',{...range,scope:'primary'}))
   .toEqual({scope:'primary',technicianLeaves:calendar.technicianLeaves.slice(0,1)});
  expect((await call('admin.booking.technician-leave.calendar',{...range,startDate:'2026-11-31'})).status).toBe(400);
  expect((await call('admin.booking.technician-leave.calendar',{...range,business:other.slug})).status).toBe(401);
  await h.db.exec(`
    INSERT INTO ${schema}.calendar_items(calendar_item_id,title,item_type,status,starts_on,updated_at,created_by,updated_by) VALUES
      ('legacy-active','舊歇業規則','holiday','active','2099-01-02','2026-11-01T00:00:00Z','fixture','fixture'),
      ('legacy-expired','已過期','holiday','active','2021-01-01','2026-11-01T00:00:00Z','fixture','fixture'),
      ('not-holiday','會員活動','event','active','2099-01-02','2026-11-01T00:00:00Z','fixture','fixture');
  `);
  const closures=await check('admin.booking.legacy-closures.list');
  expect(closures.closures).toEqual([expect.objectContaining({calendarItemId:'legacy-active',title:'舊歇業規則'})]);
  const archive={calendarItemId:'legacy-active',expectedUpdatedAt:closures.closures[0].updatedAt};
  expect((await call('admin.booking.legacy-closures.archive',{...archive,business:other.slug})).status).toBe(401);
  for(const patch of [{calendarItemId:'legacy-expired'},{calendarItemId:'not-holiday'},{expectedUpdatedAt:'2026-11-02T00:00:00Z'}])
    expect((await call('admin.booking.legacy-closures.archive',{...archive,...patch})).status).toBe(409);
  expect(await check('admin.booking.legacy-closures.archive',archive)).toEqual({closure:{calendarItemId:'legacy-active',status:'archived'}});
  expect(await check('admin.booking.legacy-closures.list')).toEqual({closures:[]});
  expect((await h.db.query(`SELECT updated_by,status FROM ${schema}.calendar_items WHERE calendar_item_id='legacy-active'`)).rows)
    .toEqual([{updated_by:h.root,status:'archived'}]);
  const availSql=read('20261205145000_technician_admin_leave_lock.sql');
  for(const name of ['technician_availability_state','technician_availability_write_by_authority','technician_availability_edit_dates']){
    const start=availSql.indexOf('function platform_private.'+name+'(');
    expect(start).toBeGreaterThan(-1);
    await h.db.exec('create '+availSql.slice(start,availSql.indexOf('$fn$;',start)+5));
  }
  await h.db.exec(portalSql.slice(portalSql.indexOf('create table platform_private.technician_schedules'),
    portalSql.indexOf('create table platform_private.technician_vacations')));
  await h.db.exec("alter table platform_private.technician_vacations add column source text not null default 'legacy'");
  await h.db.exec(read('20261205164300_root_native_technician_availability.sql'));
  await h.db.exec(read('20261205164513_root_preconfigure_technician_leave_policy.sql'));
  await h.db.exec(read('20261205164515_root_preconfigure_technician_schedules.sql'));
  await h.db.exec(read('20261205164516_root_preconfigure_technician_vacations.sql'));
  await h.db.exec(read('20261205164380_root_native_roster_profile.sql'));
  await h.db.exec(read('20261205164517_root_preconfigure_technician_roster.sql'));
  await h.db.exec(read('20261205164521_root_preconfigure_unpublished_technician_hours.sql'));
  await h.db.exec(read('20261205164522_root_discard_technician_profile_draft.sql'));
  // This fixture installs the root surface, not the regular operator RPCs.
  await h.db.exec(read('20261205164547_admin_technician_initial_availability.sql').split('DO $patch$')[0]);
  await h.db.exec(read('20261205164548_root_admin_technician_initial_availability.sql').split('-- Native review pairing transaction.')[0]);
  await installRootRosterAppend(h.db,read);
  await h.db.exec(read('20261211191734_booking_month_technician_leave_ready.sql').split('-- The existing, service-only calendar')[0]);
  const monthlySql=read('20261211191837_admin_confirm_no_leave_month.sql');
  await h.db.exec(monthlySql.split('-- The ordinary merchant route')[0]);
  await h.db.exec('-- The native root route'+monthlySql.split('-- The native root route')[1]);

  await h.db.exec(`ALTER TABLE ${schema}.bookings ADD COLUMN IF NOT EXISTS party_size int DEFAULT 1,
      ADD COLUMN IF NOT EXISTS start_at timestamp, ADD COLUMN IF NOT EXISTS end_at timestamp;
    CREATE TABLE IF NOT EXISTS ${schema}.booking_participant_reservations
      (booking_id uuid,technician_id uuid,is_active boolean,start_at timestamp,end_at timestamp);`);
  const shiftStart=portalSql.indexOf('function platform_private.technician_shift_contains(');
  await h.db.exec('create '+portalSql.slice(shiftStart,portalSql.indexOf('$fn$;',shiftStart)+5));
  const leavePolicy={enabled:true,restrictWindows:true,maxMonths:3,
    windows:[{opensAt:'2030-01-04T09:00',closesAt:'2030-01-04T11:00'}],
    quotas:[{date:null,startTime:'13:00',endTime:'18:00',maxPeople:2}]};
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:0,canSave:true});
  expect(await check('platform.technician.leave-policy.save',{version:0,policy:leavePolicy}))
    .toEqual({version:1,policy:leavePolicy,canSave:true});
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:1,policy:leavePolicy});
  expect((await call('platform.technician.leave-policy.save',{version:0,policy:leavePolicy})).status).toBe(409);
  expect((await call('platform.technician.leave-policy.save',{version:1,policy:{...leavePolicy,maxMonths:50}})).status).toBe(400);
  expect((await call('platform.technician.leave-policy.get',{business:other.slug})).status).toBe(401);
  expect((await call('platform.technician.leave-policy.get',{surface:'frontdesk'})).status).toBe(403);
  await h.db.query("UPDATE platform_private.tenants SET features=features||'{\"technician\":false}'::jsonb WHERE id=$1",[first.id]);
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:1,policy:leavePolicy,pendingActivation:true});
  expect(await check('platform.technician.availability.get',{technicianId:technician})).toMatchObject({pendingActivation:true});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','true'::jsonb) WHERE id=$1",[first.id]);
  const availability=await check('platform.technician.availability.get',{technicianId:technician});
  expect(availability.version).toMatch(/^[a-f0-9]{64}$/);
  expect(availability.vacations).toContainEqual(expect.objectContaining({startDate:firstLeave}));
  expect(JSON.stringify(availability)).not.toContain('不回傳理由');
  const work={technicianId:technician,expectedVersion:availability.version,workStartTime:'10:00',workEndTime:'19:00'};
  const schedule=await check('platform.technician.availability.schedule.save',work);
  expect(schedule.schedule).toMatchObject({workStartTime:'10:00',workEndTime:'19:00'});
  expect((await call('platform.technician.availability.schedule.save',work)).status).toBe(409);
  const day=(await h.db.query("SELECT to_char((now() at time zone 'Asia/Taipei')::date+15,'YYYY-MM-DD') AS test_date")).rows[0].test_date;
  const leave=await check('platform.technician.availability.vacation.save',
    {technicianId:technician,expectedVersion:schedule.version,addDates:[day],removeDates:[]});
  expect(leave.vacations).toContainEqual(expect.objectContaining({startDate:day,source:'admin'}));
  const nextLeaveMonth=(await h.db.query("select to_char(date_trunc('month',now() at time zone 'Asia/Taipei')+interval '3 month','YYYY-MM') v")).rows[0].v;
  const monthlyAction='platform.technician.availability.vacation.month-confirm';
  const monthly={technicianId:technician,expectedVersion:leave.version,month:nextLeaveMonth,confirmed:true};
  expect((await call(monthlyAction,{...monthly,business:other.slug})).status).toBe(401);
  expect((await call(monthlyAction,{...monthly,surface:'frontdesk'})).status).toBe(403);
  const monthlyReply=await check(monthlyAction,monthly);
  expect(monthlyReply.noLeaveMonths).toEqual([nextLeaveMonth]);
  expect((await call(monthlyAction,{...monthly,confirmed:false})).status).toBe(409);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','false'::jsonb) WHERE id=$1",[first.id]);
  expect((await call(monthlyAction,{...monthly,confirmed:false,expectedVersion:monthlyReply.version})).status).toBe(403);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','true'::jsonb) WHERE id=$1",[first.id]);
  expect((await check(monthlyAction,{...monthly,confirmed:false,expectedVersion:monthlyReply.version})).noLeaveMonths).toEqual([]);

  expect((await h.db.query('SELECT actor FROM platform_private.audit_events WHERE tenant_id=$1 AND action=$2',
    [first.id,'TECHNICIAN_SELF_LEAVE_POLICY_UPDATED'])).rows).toEqual([{actor:h.root}]);
  expect((await call('platform.technician.availability.get',{technicianId:crypto.randomUUID()})).status).toBe(404);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const riskData=await check('admin.booking.risk.get');
  expect(riskData).toMatchObject({settingsOnly:true,policy:{enabled:false}});
  expect(riskData).not.toHaveProperty('events');
  const riskChange={policy:{version:riskData.policy.version,enabled:true,threshold_count:'2',
    lookback_days:'14',duration_count:'2',duration_unit:'weeks',grace_minutes:'15'}};
  const riskSaved=await check('admin.booking.risk.save',riskChange);
  expect(riskSaved.policy).toMatchObject({enabled:true,threshold_count:2});
  expect((await call('admin.booking.risk.save',riskChange)).body.error.code).toBe('BOOKING_CONFLICT');
  expect((await call('admin.booking.bootstrap')).status).toBe(403);
  expect((await call('admin.booking.risk.release')).status).toBe(403);
  const actor=(await h.db.query('SELECT actor FROM platform_private.audit_events WHERE tenant_id=$1 AND action=$2',
    [first.id,'ROOT_NATIVE_BOOKING_COMMON_UPDATED'])).rows[0].actor;
  expect(actor).toBe(h.root);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const newType=await check('admin.booking.type.create',{name:'原生身體按摩',requestId:crypto.randomUUID()});
  const type=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===newType.id);
  expect(type.name).toBe('原生身體按摩');
  const draft={title:'原生服務',serviceType:type.name,priceAmount:400,durationMinutes:30,requiresCompanionService:false,
    femaleRequiresFemaleTechnician:true,isActive:true};
  const create={...draft,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.service.save',create)).toMatchObject({summary:{created:1}});
  expect(await check('admin.booking.service.save',create)).toMatchObject({summary:{created:1}});
  const service=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.title===draft.title);
  expect(service).toMatchObject({priceAmount:400,femaleRequiresFemaleTechnician:true});
  const technicianDraft={name:'同次儲存技師',gender:'female',sortOrder:9,isActive:true,
    allowedServiceIds:[service.serviceId],requestId:crypto.randomUUID()};
  await h.db.exec('TRUNCATE public.api_rate_limits');
  expect((await call('admin.booking.resources.technician.save',technicianDraft)).body.error.code).toBe('TECHNICIAN_SETUP_REQUIRED');
  const setup={workStartTime:'18:00',workEndTime:'02:00',vacationDates:[day]};
  async function profiles(){
    return (await h.db.query(`select id from ${schema}.booking_technicians where name=$1`,[technicianDraft.name])).rows;
  }
  expect(await profiles()).toEqual([]);
  const complete={...technicianDraft,availability:setup};
  const newTechnician=(await check('admin.booking.resources.technician.save',complete)).technician;
  expect(await profiles()).toEqual([{id:newTechnician.technicianId}]);
  expect((await check('admin.booking.resources.technician.save',complete)).technician.technicianId).toBe(newTechnician.technicianId);
  const createdAvailability=await check('platform.technician.availability.get',{technicianId:newTechnician.technicianId});
  expect(createdAvailability).toMatchObject({
    schedule:{workStartTime:'18:00',workEndTime:'02:00'},vacations:[expect.objectContaining({startDate:day,source:'admin'})],
    profileSetup:{hoursConfigured:true,leaveConfigured:true},
  });
  const differentDay=new Date(new Date(day+'T00:00:00Z').getTime()+86400000).toISOString().slice(0,10);
  const technicianEdit={...technicianDraft,technicianId:newTechnician.technicianId,expectedUpdatedAt:newTechnician.updatedAt,
    name:'同次修改班表與休假',requestId:crypto.randomUUID(),
    availability:{workStartTime:'19:00',workEndTime:'03:00',vacationDates:[differentDay],removeVacationDates:[day],expectedVersion:createdAvailability.version}};
  expect((await call('admin.booking.resources.technician.save',{...technicianEdit,
    availability:{...technicianEdit.availability,expectedVersion:'0'.repeat(64)}})).status).toBe(409);
  expect(await profiles()).toEqual([{id:newTechnician.technicianId}]);
  const combined=await check('admin.booking.resources.technician.save',technicianEdit);
  expect(combined.technician.name).toBe(technicianEdit.name);
  expect(await check('admin.booking.resources.technician.save',technicianEdit)).toEqual(combined);
  const editedAvailability=await check('platform.technician.availability.get',{technicianId:newTechnician.technicianId});
  expect(editedAvailability.schedule).toEqual({workStartTime:'19:00',workEndTime:'03:00'});
  expect(editedAvailability.vacations.map(v=>v.startDate)).toEqual([differentDay]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const priceResult=await check('admin.booking.price.publish',{mode:'immediate',serviceId:service.serviceId,
    expectedPriceVersion:service.priceVersion,priceAmount:450,requestId:crypto.randomUUID()});
  expect(priceResult.publication.publicationId).toMatch(/^[a-f0-9-]+$/);
  const updatedPrice=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===service.serviceId);
  expect(updatedPrice.priceAmount).toBe(450);
  expect((await check('admin.booking.price.catalog',{serviceId:service.serviceId})).publications[0]).toMatchObject({priceAmount:450});
  const serviceEdit={...draft,title:'原生服務修改',serviceId:service.serviceId,expectedUpdatedAt:updatedPrice.updatedAt,
    priceAmount:450,femaleRequiresFemaleTechnician:false,requestId:crypto.randomUUID()};
  expect((await call('admin.booking.service.save',serviceEdit)).status).toBe(409);
  expect(await check('admin.booking.service.save',{...serviceEdit,expectedPrices:[{
    serviceId:service.serviceId,priceAmount:450,priceVersion:updatedPrice.priceVersion
  }]})).toMatchObject({summary:{updated:1}});
  expect((await h.db.query(`SELECT price_amount FROM ${schema}.booking_services WHERE id=$1`,[service.serviceId])).rows[0].price_amount).toBe(400);
  const typesAt=(await check('admin.booking.manage.bootstrap')).serviceTypes;
  expect(await check('admin.booking.type.reorder',{typeOrders:typesAt.map(row=>({typeId:row.id,expectedUpdatedAt:row.updatedAt})).reverse(),
    requestId:crypto.randomUUID()})).toMatchObject({reordered:true});
  const currentType=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===type.id);
  expect((await call('admin.booking.type.delete',{typeId:type.id,expectedUpdatedAt:currentType.updatedAt,requestId:crypto.randomUUID()})).body.error.code).toBe('BOOKING_SERVICE_TYPE_IN_USE');
  const serviceAfter=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===service.serviceId);
  expect(await check('admin.booking.services.batch',{operations:[{op:'delete',serviceId:service.serviceId,
   expectedUpdatedAt:serviceAfter.updatedAt}],requestId:crypto.randomUUID()})).toMatchObject({summary:{deleted:1}});
  await check('admin.booking.type.delete',{typeId:type.id,expectedUpdatedAt:currentType.updatedAt,requestId:crypto.randomUUID()});
  const baseType=(await check('admin.booking.type.create',{name:'正式目錄舊類型',requestId:crypto.randomUUID()})).id;
  await check('admin.booking.service.save',{...draft,title:'正式目錄服務',serviceType:'正式目錄舊類型',requestId:crypto.randomUUID()});
  const typeAt=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===baseType);
  const oldService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.title==='正式目錄服務');
  const oldBooking=await h.db.transaction(async tx=>{
   const m=(await tx.query(`INSERT INTO ${schema}.members(line_user_id,member_code,display_name)
    VALUES($1,'FIXTURE-OLD-CATALOG','舊預約測試會員') RETURNING id`,['U'+'4'.repeat(32)])).rows[0].id;
   const bid=(await tx.query(`INSERT INTO ${schema}.bookings(request_id,service_id,member_id,booking_date,start_time,end_time,total_duration_minutes,status,technician_id)
    VALUES($1,$2,$3,(now() AT TIME ZONE 'Asia/Taipei')::date+2,'10:00','11:15',75,'confirmed',$4) RETURNING id`,
    [crypto.randomUUID(),oldService.serviceId,m,technician])).rows[0].id;
   await tx.query(`INSERT INTO ${schema}.booking_items(booking_id,service_id,service_title,unit_duration_minutes,service_type)
    VALUES($1,$2,$3,30,$4)`,[bid,oldService.serviceId,oldService.title,typeAt.name]);
   await tx.query(`INSERT INTO ${schema}.booking_items(booking_id,service_id,service_title,unit_duration_minutes,counts_toward_membership)
    SELECT $1,id,title,duration_minutes,false FROM ${schema}.booking_services WHERE id='00000000-0000-4000-8000-000000000010'`,[bid]);
   return bid;
  });
  const bookingSnapshot=async()=>(await h.db.query(`SELECT service_type FROM ${schema}.booking_items
    WHERE booking_id=$1 AND service_id=$2`,[oldBooking,oldService.serviceId])).rows;
  const removableServiceId=(await h.db.query(`INSERT INTO ${schema}.booking_services
    (title,description,service_type,duration_minutes,price_amount,counts_toward_membership,is_active,created_by)
    VALUES('可移除的既有服務','__TYPE__:'||$1,$1,30,200,true,true,'fixture') RETURNING id`,[typeAt.name])).rows[0].id;
  const getRemovableLive=async()=>(await h.db.query(`SELECT is_active,deleted_at FROM ${schema}.booking_services WHERE id=$1`,
    [removableServiceId])).rows[0];
  const originalBookingSnapshot=await bookingSnapshot();
  expect(originalBookingSnapshot).toEqual([{service_type:typeAt.name}]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.exec(`INSERT INTO ${schema}.calendar_items(calendar_item_id,title,item_type,status,starts_on,created_by,updated_by)
    VALUES('legacy-browser','原工作台休假','holiday','active','2099-01-02','fixture','fixture')`);
  h.allowedOrigins.add(base);
  const browserCall=async payload=>{
   const res=await h.handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',
    {method:'POST',headers:{Origin:base},body:JSON.stringify(payload)}));
   return res.json();
  };
  const browserHandoff=await browserCall({...selection,action:'platform.root.merchant-workbench.open',idToken:'root'});
  const browserSession=await browserCall({...selection,action:'platform.root.merchant-workbench.exchange',handoff:browserHandoff.data.handoff});
  const w=browserSession.data;
  await page.addInitScript(value=>{
   if(!sessionStorage.getItem('platform-native-workbench-session-v1')&&!sessionStorage.getItem('platform-native-workbench-handoff-v1'))
    sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify(value));
  },{...w,business:selection.business,surface:'admin'});
  await page.route('**/config/config.json',r=>r.fulfill({json:{
    supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
    supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',pricePublishing:true,
  }}));
  await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
   'window.liff={init:()=>{window.testMerchantLiffUsed=true;throw new Error("unexpected merchant LINE login");}}'
  }));
  const seen=[];
  let allowBooking=true;
  let allowSnapshot=true;
  let failNextDraftRoster=false;
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON();
   seen.push({action:body.action,url:new URL(route.request().url()).pathname});
   if(failNextDraftRoster&&body.action==='admin.booking.resources.bootstrap'){
    failNextDraftRoster=false;
    return route.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'TEST_ROSTER_UNAVAILABLE',message:'暫時無法載入技師名單'}}});
   }
   const data=body.action==='admin.bootstrap'
     ? {ok:true,data:{authorization:'platform-root',business:{slug:first.slug,name:'原生預約設定'},profile:{displayName:'原生預約設定'},
        role:'總管理員',features:{booking:allowBooking,points:allowSnapshot,events:allowSnapshot,calendar:allowSnapshot},configurableFeatures:{booking:true},entitlements:{membershipTierEnabled:true,membershipTiers:['general','silver','gold','platinum']},
        memberPage:{page:1,pageSize:100,total:0,totalPages:1},stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]}}
     : ['platform.admin-login.public','platform.business.public'].includes(body.action)
       ? {ok:true,data:{business:first.slug,booking:allowBooking,features:{booking:allowBooking,points:allowSnapshot,events:allowSnapshot,calendar:allowSnapshot},adminLiffId:'2010791619-admin',version:1}}
       : await browserCall(body);
   await route.fulfill({status:data.ok?200:data.status||403,headers:{'Access-Control-Allow-Origin':base},json:data});
  });
  page.on('dialog',dialog=>dialog.accept());
  await page.setViewportSize({width:390,height:800});
  await page.goto(base+'/admin/?business='+first.slug+'&platformWorkbench=1');
  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingAdminQueueSubtab')).toBeVisible();
  await expect(page.locator('#bookingAdminQueueSubtab')).toHaveAttribute('aria-selected','false');
  await expect(page.locator('#bookingAdminQueuePanel')).toBeHidden();
  await expect(page.locator('#bookingAdminPendingBookingLimit')).toHaveValue('2');
  await page.locator('#bookingAdminPendingBookingLimit').fill('4');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  await page.locator('#bookingAdminMessagesSubtab').click();
  await expect(page.locator('#bookingAdminPendingMessage')).toHaveValue('請候確認');
  await page.locator('#bookingAdminPendingMessage').fill('櫃檯將確認您的預約');
  await page.locator('#bookingAdminMessagesSave').click();
  await expect(page.locator('#bookingAdminMessagesStatus')).toContainText('已一次儲存');
  await page.locator('#bookingAdminRiskSubtab').click();
  await expect(page.locator('#bookingRisk-enabled')).toBeChecked();
  await expect(page.locator('.booking-risk-records')).toHaveCount(0);
  const archiveButton=page.getByRole('button',{name:/解除限制：原工作台休假/});
  await expect(archiveButton).toBeVisible();
  await archiveButton.click();
  await expect(page.locator('#calendarLegacyClosures')).toBeHidden();
  expect((await h.db.query(`SELECT updated_by,status FROM ${schema}.calendar_items WHERE calendar_item_id='legacy-browser'`)).rows)
    .toEqual([{updated_by:h.root,status:'archived'}]);
  await page.locator('#technicianTab').click();
  await page.locator('[data-technician-leave-policy] summary').click();
  await expect(page.locator('[data-leave-form] input[name=maxMonths]')).toHaveValue('3');
  await page.locator('[data-leave-form] input[name=maxMonths]').fill('4');
  await page.locator('[data-leave-form] button[type=submit]').click();
  await expect(page.locator('[data-leave-status]')).toHaveText('已儲存排休設定。');
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:2,policy:{maxMonths:4}});
  const operationalReads=new Set(['admin.booking.bootstrap','admin.booking.summary',
   'admin.booking.pending-confirmations','admin.booking.contacts','admin.booking.group.details']);
  expect(seen.filter(row=>operationalReads.has(row.action))).toEqual([]);
  expect(seen.filter(row=>row.action?.startsWith('admin.booking.')).every(row=>row.url==='/functions/v1/platform-api')).toBe(true);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','false') WHERE id=$1",[first.id]);
  const liveLeavePolicy=async()=>(await h.db.query('SELECT version,policy FROM platform_private.technician_self_leave_policies WHERE tenant_id=$1',[first.id])).rows[0];
  const beforeClosedLeavePolicy=await liveLeavePolicy();
  const preconfiguredLeave={...beforeClosedLeavePolicy.policy,maxMonths:6};
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:2,canSave:true});
  expect(await check('platform.technician.leave-policy.save',{version:2,policy:preconfiguredLeave}))
   .toMatchObject({version:3,policy:preconfiguredLeave,canSave:true,pendingActivation:true});
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:3,policy:preconfiguredLeave,pendingActivation:true});
  expect((await call('platform.technician.leave-policy.save',{version:2,policy:preconfiguredLeave})).status).toBe(409);
  expect(await liveLeavePolicy()).toEqual(beforeClosedLeavePolicy);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const liveShift=async()=>(await h.db.query(`SELECT to_char(work_start_time,'HH24:MI') AS start,to_char(work_end_time,'HH24:MI') AS finish
    FROM platform_private.technician_schedules WHERE tenant_id=$1 AND technician_id=$2 AND archived_at IS NULL`,[first.id,technician])).rows[0];
  const beforeStagedShift=await liveShift();
  const stagedAvailability=await check('platform.technician.availability.get',{technicianId:technician});
  expect(stagedAvailability).toMatchObject({pendingActivation:true,schedule:{workStartTime:beforeStagedShift.start,workEndTime:beforeStagedShift.finish}});
  const stagedShift={technicianId:technician,expectedVersion:stagedAvailability.version,workStartTime:'09:00',workEndTime:'20:00'};
  expect(await check('platform.technician.availability.schedule.save',stagedShift)).toMatchObject({
   schedule:{workStartTime:'09:00',workEndTime:'20:00'},pendingActivation:true});
  expect((await call('platform.technician.availability.schedule.save',stagedShift)).status).toBe(409);
  expect((await call('platform.technician.availability.get',{technicianId:technician,business:other.slug})).status).toBe(401);
  expect(await liveShift()).toEqual(beforeStagedShift);
  const draftDay=(await h.db.query("SELECT to_char((now() at time zone 'Asia/Taipei')::date+16,'YYYY-MM-DD') AS day")).rows[0].day;
  const liveLeaveDays=async()=>(await h.db.query(`SELECT to_char(start_date,'YYYY-MM-DD') AS day,source
    FROM platform_private.technician_vacations WHERE tenant_id=$1 AND technician_id=$2 AND start_date IN ($3,$4)
    ORDER BY start_date`,[first.id,technician,day,draftDay])).rows;
  const parkedLeave=(await check('platform.technician.availability.get',{technicianId:technician}));
  const stageDates={technicianId:technician,expectedVersion:parkedLeave.version,addDates:[draftDay],removeDates:[day]};
  const stagedDates=await check('platform.technician.availability.vacation.save',stageDates);
  expect(stagedDates).toMatchObject({pendingActivation:true});
  expect(stagedDates.vacations).toContainEqual(expect.objectContaining({startDate:draftDay}));
  expect(stagedDates.vacations.some(row=>row.startDate<=day&&row.endDate>=day)).toBe(false);
  expect((await call('platform.technician.availability.vacation.save',stageDates)).status).toBe(409);
  expect(await liveLeaveDays()).toEqual([{day,source:'admin'}]);
  const discardDates={technicianId:technician,expectedVersion:stagedDates.version};
  expect((await call('platform.technician.availability.vacation.discard-draft',{...discardDates,business:other.slug})).status).toBe(401);
  const discarded=await check('platform.technician.availability.vacation.discard-draft',discardDates);
  expect(discarded).toMatchObject({hasVacationDraft:false,pendingActivation:true,schedule:{workEndTime:'20:00'}});
  expect(discarded.vacations).toContainEqual(expect.objectContaining({startDate:day}));
  expect(await check('platform.technician.availability.vacation.save',{...stageDates,expectedVersion:discarded.version}))
   .toMatchObject({hasVacationDraft:true});
  expect(await liveLeaveDays()).toEqual([{day,source:'admin'}]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const removableTypeName='關閉期間預存移除';
  const removableType=(await h.db.query(`INSERT INTO ${schema}.booking_service_types(name,sort_order)
    VALUES($1,900) RETURNING id`,[removableTypeName])).rows[0].id;
  const realtimeCount=async()=>Number((await h.db.query(`SELECT count(*) AS n FROM ${schema}.realtime_events
    WHERE event_type IN ('admin.booking.settings.save','admin.booking.resources.settings.save','admin.booking.messages.save')`)).rows[0].n);
  const previousEvents=await realtimeCount();
  const closed=(await check('admin.booking.manage.bootstrap')).settings;
  expect(closed.pendingBookingLimit).toBe(4);
  const closedSave=await check('admin.booking.settings.save',{...config,expectedUpdatedAt:closed.updatedAt,pendingBookingLimit:5});
  expect(closedSave.settings.pendingBookingLimit).toBe(5);
  const queuedNotifications=async()=>Number((await h.db.query(`SELECT count(*) AS n FROM ${schema}.notice_outbox`)).rows[0].n);
  const beforeQueued=await queuedNotifications();
  const catalogNotificationCount=async()=>Number((await h.db.query(`SELECT count(*) n FROM ${schema}.realtime_events
    WHERE event_type IN ('admin.booking.type.update','admin.booking.type.reorder')`)).rows[0].n);
  const beforeCatalogNotification=await catalogNotificationCount();
  const closedRename={typeId:baseType,name:'開通後的新類型',expectedUpdatedAt:typeAt.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.type.update',closedRename)).toMatchObject({id:baseType});
  expect(await check('admin.booking.type.update',closedRename)).toMatchObject({id:baseType});
  expect((await call('admin.booking.type.update',{...closedRename,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.booking.type.update',{...closedRename,business:other.slug})).status).toBe(401);
  const rootCatalog=await check('admin.booking.manage.bootstrap');
  expect(rootCatalog.serviceTypes.find(row=>row.id===baseType)).toMatchObject({name:closedRename.name});
  expect(rootCatalog.services.find(row=>row.title==='正式目錄服務')).toMatchObject({serviceType:closedRename.name});
  const liveNames=async()=>(await h.db.query(`SELECT t.name,s.service_type FROM ${schema}.booking_service_types t
    CROSS JOIN ${schema}.booking_services s WHERE t.id=$1 AND s.id=$2 AND s.deleted_at IS NULL`,[baseType,oldService.serviceId])).rows[0];
  expect(await liveNames()).toEqual({name:typeAt.name,service_type:typeAt.name});
  expect(await catalogNotificationCount()).toBe(beforeCatalogNotification);
  expect(await bookingSnapshot()).toEqual(originalBookingSnapshot);
  const readLiveService=async()=>(await h.db.query(`SELECT title,duration_minutes,price_amount,updated_at
    FROM ${schema}.booking_services WHERE id=$1`,[oldService.serviceId])).rows[0];
  let beforeExistingEdit=await readLiveService();
  const visibleExisting=rootCatalog.services.find(row=>row.serviceId===oldService.serviceId);
  const editExisting={...draft,serviceId:oldService.serviceId,serviceType:closedRename.name,
    title:'正式項目預存新名稱',durationMinutes:35,priceAmount:visibleExisting.priceAmount,
    expectedUpdatedAt:visibleExisting.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.service.save',editExisting)).toMatchObject({summary:{updated:1}});
  expect(await check('admin.booking.service.save',editExisting)).toMatchObject({summary:{updated:1}});
  const existingAfter=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===oldService.serviceId);
  expect(existingAfter).toMatchObject({title:editExisting.title,serviceType:closedRename.name,durationMinutes:35,priceAmount:visibleExisting.priceAmount});
  expect((await call('admin.booking.service.save',{...editExisting,requestId:crypto.randomUUID()})).status).toBe(409);
  expect(await readLiveService()).toEqual(beforeExistingEdit);
  expect(await bookingSnapshot()).toEqual(originalBookingSnapshot);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const discardEdit={serviceId:oldService.serviceId,expectedUpdatedAt:existingAfter.updatedAt,requestId:crypto.randomUUID()};
  expect((await call('admin.booking.service.discard-draft',{...discardEdit,business:other.slug})).status).toBe(401);
  expect((await call('admin.booking.service.discard-draft',{...discardEdit,expectedUpdatedAt:editExisting.expectedUpdatedAt,requestId:crypto.randomUUID()})).status).toBe(409);
  await h.db.query(`UPDATE ${schema}.booking_services SET updated_at=clock_timestamp()+interval '1 second' WHERE id=$1`,[oldService.serviceId]);
  const conflictingLive=await readLiveService();
  const pendingExisting=(await check('admin.booking.manage.bootstrap')).pendingServiceEdits.find(row=>row.serviceId===oldService.serviceId);
  expect(pendingExisting).toMatchObject({serviceId:oldService.serviceId,title:editExisting.title,conflicted:true,updatedAt:existingAfter.updatedAt});
  expect(await check('admin.booking.service.discard-draft',discardEdit)).toMatchObject({discarded:true});
  expect(await check('admin.booking.service.discard-draft',discardEdit)).toMatchObject({discarded:true});
  expect(await readLiveService()).toEqual(conflictingLive);
  const refreshedExisting=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===oldService.serviceId);
  expect(refreshedExisting.title).toBe(oldService.title);
  beforeExistingEdit=conflictingLive;
  expect(await check('admin.booking.service.save',{...editExisting,expectedUpdatedAt:refreshedExisting.updatedAt,requestId:crypto.randomUUID()})).toMatchObject({summary:{updated:1}});
  await h.db.exec('TRUNCATE public.api_rate_limits');

  const removableService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===removableServiceId);
  const stageServiceRemoval={serviceId:removableServiceId,expectedUpdatedAt:removableService.updatedAt,requestId:crypto.randomUUID()};
  const createCalendarDependency=(tx,key)=>tx.query(`INSERT INTO ${schema}.calendar_items
    (calendar_item_id,title,item_type,status,starts_on,created_by,updated_by,required_service_groups)
    VALUES($1,'限定服務的會員活動','event','active','2099-01-02','fixture','fixture',jsonb_build_array(jsonb_build_array($2::uuid)))`,
    [key,removableServiceId]);
  await createCalendarDependency(h.db,'service-remove-active-dependency');
  expect((await call('admin.booking.service.delete',{...stageServiceRemoval,requestId:crypto.randomUUID()})).body.error?.code).toBe('BOOKING_SERVICE_IN_USE');
  await h.db.query(`DELETE FROM ${schema}.calendar_items WHERE calendar_item_id='service-remove-active-dependency'`);

  expect(await check('admin.booking.service.delete',stageServiceRemoval)).toMatchObject({summary:{deleted:1}});
  expect(await check('admin.booking.service.delete',stageServiceRemoval)).toMatchObject({summary:{deleted:1}});
  const afterServiceRemoval=await check('admin.booking.manage.bootstrap');
  expect(afterServiceRemoval.services.some(row=>row.serviceId===removableServiceId)).toBe(false);
  const serviceRemoval=afterServiceRemoval.pendingServiceRemovals.find(row=>row.serviceId===removableServiceId);
  expect(serviceRemoval).toMatchObject({serviceId:removableServiceId,title:removableService.title});
  expect(await getRemovableLive()).toEqual({is_active:true,deleted_at:null});
  expect(await check('admin.booking.service.discard-draft',{
    serviceId:removableServiceId,expectedUpdatedAt:serviceRemoval.updatedAt,requestId:crypto.randomUUID(),
  })).toMatchObject({discarded:true});
  const restoredService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===removableServiceId);
  expect(restoredService).toMatchObject({title:removableService.title});
  expect(await check('admin.booking.service.delete',{...stageServiceRemoval,expectedUpdatedAt:restoredService.updatedAt,requestId:crypto.randomUUID()}))
    .toMatchObject({summary:{deleted:1}});
  await h.db.exec('TRUNCATE public.api_rate_limits');

  const priceAt=(hours)=>new Date(Math.floor((Date.now()+hours*60*60*1000)/60000)*60000).toISOString().replace('.000Z','Z');
  const stagedPriceAt=priceAt(24);
  const stagedPriceInput={mode:'scheduled',serviceId:oldService.serviceId,expectedPriceVersion:refreshedExisting.priceVersion,
    priceAmount:520,publishAt:stagedPriceAt,requestId:crypto.randomUUID()};
  const stagedPrice=await check('admin.booking.price.publish',stagedPriceInput);
  expect(stagedPrice.publication).toMatchObject({publicationId:expect.any(String),pendingActivation:true});
  expect(await check('admin.booking.price.publish',stagedPriceInput)).toEqual(stagedPrice);
  expect((await check('admin.booking.price.catalog',{serviceId:oldService.serviceId})).publications)
   .toEqual(expect.arrayContaining([expect.objectContaining({id:stagedPrice.publication.publicationId,priceAmount:520,pendingActivation:true})]));
  const publishedDraftRows=async()=>(await h.db.query(`SELECT id,price_amount,publish_at FROM ${schema}.booking_service_price_publications
    WHERE service_id=$1 AND cancelled_at IS NULL`,[oldService.serviceId])).rows;
  expect(await publishedDraftRows()).toEqual([]);
  expect((await call('admin.booking.price.publish',{...stagedPriceInput,mode:'immediate',publishAt:null,requestId:crypto.randomUUID()})).status).toBe(400);
  expect((await call('admin.booking.price.publish',{...stagedPriceInput,business:other.slug,requestId:crypto.randomUUID()})).status).toBe(401);
  await h.db.exec('TRUNCATE public.api_rate_limits');

  const draftTypeCreate={name:'預存新增類型',requestId:crypto.randomUUID()};
  const newDraftType=await check('admin.booking.type.create',draftTypeCreate);
  expect(await check('admin.booking.type.create',draftTypeCreate)).toEqual(newDraftType);
  const readNewDraft=async()=>(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===newDraftType.id);
  const draftRow=await readNewDraft();
  expect(draftRow).toMatchObject({name:draftTypeCreate.name,rewardPointCardId:null});
  const newDraftRename={typeId:newDraftType.id,name:'預存新增類型改名',expectedUpdatedAt:draftRow.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.type.update',newDraftRename)).toEqual(newDraftType);
  expect(await readNewDraft()).toMatchObject({name:newDraftRename.name});
  const persistedNewType=async()=>(await h.db.query(`SELECT id,name FROM ${schema}.booking_service_types WHERE id=$1`,[newDraftType.id])).rows[0];
  expect(await persistedNewType()).toBeUndefined();
  expect((await call('admin.booking.type.create',{...draftTypeCreate,name:newDraftRename.name,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.booking.type.update',{...newDraftRename,requestId:crypto.randomUUID()})).status).toBe(409);
  const discardDraft=await check('admin.booking.type.create',{name:'不用開通的草稿',requestId:crypto.randomUUID()});
  const discardView=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===discardDraft.id);
  const discardReq={typeId:discardDraft.id,expectedUpdatedAt:discardView.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.type.delete',discardReq)).toMatchObject({deleted:true});
  expect(await check('admin.booking.type.delete',discardReq)).toMatchObject({deleted:true});
  expect((await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===discardDraft.id)).toBeUndefined();
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const liveTypeOrder=async()=>(await h.db.query(`SELECT id,sort_order,updated_at FROM ${schema}.booking_service_types
    ORDER BY sort_order,created_at,id`)).rows;
  const initialLiveOrder=await liveTypeOrder();
  const currentDraftOrder=(await check('admin.booking.manage.bootstrap')).serviceTypes;
  const targetDraftOrder=[...currentDraftOrder].reverse();
  const reorderDraft={requestId:crypto.randomUUID(),
    typeOrders:targetDraftOrder.map(row=>({typeId:row.id,expectedUpdatedAt:row.updatedAt}))};
  expect(await check('admin.booking.type.reorder',reorderDraft)).toMatchObject({reordered:true});
  expect(await check('admin.booking.type.reorder',reorderDraft)).toMatchObject({reordered:true});
  expect((await call('admin.booking.type.reorder',{...reorderDraft,requestId:crypto.randomUUID(),typeOrders:reorderDraft.typeOrders.slice(1)})).status).toBe(409);
  expect((await call('admin.booking.type.reorder',{...reorderDraft,requestId:crypto.randomUUID()})).status).toBe(409);
  const readOrderedDraft=(await check('admin.booking.manage.bootstrap')).serviceTypes;
  expect(readOrderedDraft.map(row=>row.id)).toEqual(targetDraftOrder.map(row=>row.id));
  expect(await liveTypeOrder()).toEqual(initialLiveOrder);
  expect(await bookingSnapshot()).toEqual(originalBookingSnapshot);
  const serviceForClosedType={...draft,title:'原工作台預存服務',serviceType:newDraftRename.name,
    priceAmount:650,durationMinutes:45,isActive:true,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.service.save',serviceForClosedType)).toMatchObject({summary:{created:1}});
  expect(await check('admin.booking.service.save',serviceForClosedType)).toMatchObject({summary:{created:1}});
  const closedService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.title===serviceForClosedType.title);
  expect(closedService).toMatchObject({serviceType:newDraftRename.name,priceAmount:650,durationMinutes:45,isActive:true});
  expect(closedService.serviceId).toBeTruthy();
  const liveClosedService=async()=>(await h.db.query(`SELECT id,title,service_type,price_amount FROM ${schema}.booking_services
    WHERE id=$1`,[closedService.serviceId])).rows[0];
  expect(await liveClosedService()).toBeUndefined();
  const blockedServiceTitle='失敗的整批不能留草稿';
  expect((await call('admin.booking.services.batch',{requestId:crypto.randomUUID(),operations:[
    {...serviceForClosedType,op:'create',title:blockedServiceTitle},
    {...serviceForClosedType,op:'create',serviceType:'沒有這個類型'},
  ]})).body.error?.code).toBe('BOOKING_SERVICE_TYPE_INVALID');
  expect((await check('admin.booking.manage.bootstrap')).services.some(row=>row.title===blockedServiceTitle)).toBe(false);
  const deleteUsedDraftType=await call('admin.booking.type.delete',{typeId:newDraftType.id,
    expectedUpdatedAt:readOrderedDraft.find(row=>row.id===newDraftType.id).updatedAt,requestId:crypto.randomUUID()});
  expect(deleteUsedDraftType.body.error?.code).toBe('BOOKING_SERVICE_TYPE_IN_USE');

  const editDraftService={...serviceForClosedType,serviceId:closedService.serviceId,expectedUpdatedAt:closedService.updatedAt,
    title:'預存服務修改後',priceAmount:680,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.service.save',editDraftService)).toMatchObject({summary:{updated:1}});
  expect(await check('admin.booking.service.save',editDraftService)).toMatchObject({summary:{updated:1}});
  expect((await call('admin.booking.service.save',{...editDraftService,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('admin.booking.service.save',{...editDraftService,business:other.slug,requestId:crypto.randomUUID()})).status).toBe(401);
  const draftAfterEdit=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===closedService.serviceId);
  expect(draftAfterEdit).toMatchObject({title:editDraftService.title,priceAmount:680});
  expect(await liveClosedService()).toBeUndefined();
  const discardServiceTitle='捨棄的預存服務';
  await check('admin.booking.service.save',{...serviceForClosedType,title:discardServiceTitle,requestId:crypto.randomUUID()});
  const discardService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.title===discardServiceTitle);
  const discardServiceOp={serviceId:discardService.serviceId,expectedUpdatedAt:discardService.updatedAt};
  expect((await call('admin.booking.services.batch',{requestId:crypto.randomUUID(),operations:[
    {...discardServiceOp,op:'delete'},
    {...editDraftService,op:'update',expectedUpdatedAt:closedService.updatedAt},
  ]})).status).toBe(409);
  expect((await check('admin.booking.manage.bootstrap')).services.some(row=>row.serviceId===discardService.serviceId)).toBe(true);
  const discardServiceRequest={...discardServiceOp,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.service.delete',discardServiceRequest)).toMatchObject({summary:{deleted:1}});
  expect(await check('admin.booking.service.delete',discardServiceRequest)).toMatchObject({summary:{deleted:1}});
  expect((await check('admin.booking.manage.bootstrap')).services.some(row=>row.serviceId===discardService.serviceId)).toBe(false);
  await h.db.exec('TRUNCATE public.api_rate_limits');

  const movedDraft=readOrderedDraft.find(row=>row.id===newDraftType.id);
  await check('admin.booking.type.update',{...newDraftRename,expectedUpdatedAt:movedDraft.updatedAt,requestId:crypto.randomUUID()});
  expect((await check('admin.booking.manage.bootstrap')).serviceTypes.map(row=>row.id)).toEqual(targetDraftOrder.map(row=>row.id));
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const closedMessages={...messages,expectedUpdatedAt:closedSave.settings.updatedAt,requestId:crypto.randomUUID(),
   pendingMessage:'尚未開通的申請訊息'};
  const closedMessagesSaved=await check('admin.booking.messages.save',closedMessages);
  expect(closedMessagesSaved.messages.pendingMessage).toBe('尚未開通的申請訊息');
  expect(await check('admin.booking.messages.save',closedMessages)).toEqual(closedMessagesSaved);
  expect((await call('admin.booking.messages.save',{...closedMessages,business:other.slug})).status).toBe(401);
  expect((await call('admin.booking.messages.save',{...closedMessages,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await check('admin.booking.manage.bootstrap')).settings.pendingMessage).toBe('尚未開通的申請訊息');
  const getLivePolicy=async()=>(await h.db.query(`SELECT to_jsonb(p) AS data FROM ${schema}.booking_no_show_policy p WHERE id`)).rows[0].data;
  const livePolicyBeforeDraft=await getLivePolicy();
  const liveSnapshot=async()=>(await h.db.query(`SELECT snapshot_location_required AS required,snapshot_locations AS locations
    FROM ${schema}.booking_settings WHERE id=1`)).rows[0];
  const originalSnapshot=await liveSnapshot();
  await h.db.query("UPDATE platform_private.tenants SET features=features||'{\"points\":false,\"events\":false,\"calendar\":false}'::jsonb WHERE id=$1",[first.id]);
  const snapshotVersion=(await check('admin.booking.manage.bootstrap')).settings.updatedAt;
  const snapshotLocations=[{name:'預先設定測試門市',latitude:25,longitude:121,radiusMeters:200}];
  const snapshotCandidate={...config,expectedUpdatedAt:snapshotVersion,pendingBookingLimit:5,snapshotLocations};
  const snapshotSaved=await check('admin.booking.settings.save',snapshotCandidate);
  expect(snapshotSaved.settings).toMatchObject({snapshotLocationRequired:true,snapshotLocations,snapshotLocationPreactivation:true});
  expect((await check('admin.booking.manage.bootstrap')).settings).toMatchObject({snapshotLocations,snapshotLocationPreactivation:true});
  expect(await liveSnapshot()).toEqual(originalSnapshot);
  expect((await call('admin.booking.settings.save',snapshotCandidate)).status).toBe(409);
  expect((await call('admin.booking.settings.save',{...snapshotCandidate,business:other.slug})).status).toBe(401);

  const closedRisk=await check('admin.booking.risk.get');
  const draftRisk={policy:{...riskChange.policy,version:closedRisk.policy.version,grace_minutes:'55',contact_text:'開通後才套用'}};
  const closedRiskSaved=await check('admin.booking.risk.save',draftRisk);
  expect(closedRiskSaved).toMatchObject({settingsOnly:true,policy:{grace_minutes:55,contact_text:'開通後才套用'}});
  expect(await check('admin.booking.risk.get')).toEqual(closedRiskSaved);
  expect(await getLivePolicy()).toEqual(livePolicyBeforeDraft);
  expect((await call('admin.booking.risk.save',draftRisk)).status).toBe(409);
  expect((await call('admin.booking.risk.save',{...draftRisk,business:other.slug})).status).toBe(401);
  expect((await call('admin.booking.risk.release')).status).toBe(403);
  const closedResource=await check('admin.booking.resources.bootstrap');
  expect(closedResource.settings).toMatchObject({allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:true});
  expect((await check('admin.booking.resources.settings.save',{expectedUpdatedAt:closedResource.settings.updatedAt,
    maxPartySize:4,primaryTechnicianId:technician,requirePrimaryTechnician:true,allowMemberOnsiteGeneral:false})).settings)
    .toMatchObject({maxPartySize:4,allowMemberOnsiteFemale:true,allowMemberOnsiteGeneral:false});
  expect(await realtimeCount()).toBe(previousEvents);
  expect((await call('admin.booking.bootstrap')).status).toBe(403);
  expect((await call('admin.booking.legacy-closures.list')).status).toBe(403);
  expect((await call('admin.booking.technician-leave.calendar',range)).status).toBe(403);
  expect((await h.db.query("SELECT features->>'booking' AS booking FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].booking).toBe('false');
  allowBooking=false;
  allowSnapshot=false;
  await page.reload();
  // Current requirement: root retains the normal merchant entry even when
  // booking/technician services are closed; operative queues remain gated.
  await expect(page.locator('#technicianTab')).toBeVisible();
  await expect(page.locator('#technicianTab')).toContainText('未啟用');
  const prepareClosed=await browserCall({...selection,action:'platform.root.merchant-workbench.open',idToken:'root'});
  expect(prepareClosed.ok).toBe(true);
  const closedPath=await page.evaluate(async opened=>window.NativeMerchantWorkbench.prepare({
   business:opened.business,surface:'admin',prepareFeatures:true,request:async()=>opened,
  }),prepareClosed.data);
  await page.goto(base+closedPath);
  const closedStart=seen.length;
  await page.locator('#technicianTab').click();
  const closedLeaveForm=page.locator('[data-technician-leave-policy]');
  await expect(closedLeaveForm.locator('summary')).toBeVisible();
  await closedLeaveForm.locator('summary').click();
  await expect(closedLeaveForm.locator('input[name=maxMonths]')).toHaveValue('6');
  await closedLeaveForm.locator('input[name=maxMonths]').fill('7');
  await closedLeaveForm.getByRole('button',{name:'儲存排休設定'}).click();
  await expect(closedLeaveForm.locator('[data-leave-status]')).toContainText('開通後才生效');
  expect(await liveLeavePolicy()).toEqual(beforeClosedLeavePolicy);
  expect(await check('platform.technician.leave-policy.get')).toMatchObject({version:4,policy:{maxMonths:7},pendingActivation:true});
  await expect(page.locator('#bookingAdminTechnicianList')).toBeHidden();
  const scheduleDraft=page.locator('[data-root-technician-scheduling]');
  await page.setViewportSize({width:320,height:800});
  await page.evaluate(()=>document.documentElement.style.fontSize='125%');
  await expect(scheduleDraft.locator(':scope > summary')).toContainText('開通後才生效');
  await expect(scheduleDraft).not.toHaveAttribute('open','');
  const rosterReads=()=>seen.filter(entry=>entry.action==='admin.booking.resources.bootstrap').length;
  const beforeRoster=rosterReads();
  failNextDraftRoster=true;
  await scheduleDraft.locator(':scope > summary').focus();
  await page.keyboard.press('Enter');
  await expect(scheduleDraft.locator('[data-load-status]')).toContainText('無法載入');
  const retryRoster=scheduleDraft.getByRole('button',{name:'重新載入技師名單'});
  await expect(retryRoster).toBeVisible();
  await retryRoster.press('Enter');
  await expect(retryRoster).toBeHidden();
  expect(rosterReads()-beforeRoster).toBe(2);
  const scheduleSelector=scheduleDraft.getByLabel('選擇要設定班表的技師');
  await expect(scheduleSelector.locator('option').filter({hasText:'班表技師'})).toHaveCount(1);
  await expect(scheduleSelector).toBeFocused();
  await scheduleSelector.selectOption(technician);
  await expect(scheduleDraft.getByLabel('上班開始')).toHaveValue('09:00');
  await expect(scheduleDraft.getByRole('heading',{name:'上班時段',exact:true})).toBeVisible();
  await expect(scheduleDraft.getByRole('heading',{name:'休假日期',exact:true})).toBeVisible();
  expect(await scheduleDraft.evaluate(element=>element.scrollWidth-element.clientWidth)).toBeLessThanOrEqual(1);
  await page.evaluate(()=>document.documentElement.style.removeProperty('font-size'));
  await page.setViewportSize({width:390,height:800});
  await scheduleDraft.getByLabel('上班結束').fill('20:30');
  await scheduleDraft.getByRole('button',{name:'預存上班時段'}).click();
  await expect(scheduleDraft.locator('[data-status]')).toContainText('開通後才生效');
  expect(await liveShift()).toEqual(beforeStagedShift);
  await expect(scheduleDraft.getByRole('button',{name:'預存技師休假'})).toBeVisible();
  await expect(scheduleDraft.getByText('撤回所有預存休假',{exact:true})).toBeVisible();
  const uiDraftDay=(await h.db.query("SELECT to_char((now() at time zone 'Asia/Taipei')::date+17,'YYYY-MM-DD') AS day")).rows[0].day;
  const visibleDay=scheduleDraft.locator('[data-vacation-date="'+uiDraftDay+'"]');
  if(await visibleDay.count()===0)await scheduleDraft.getByRole('button',{name:'下一個月'}).click();
  await expect(visibleDay).toHaveAttribute('data-saved','false');
  await visibleDay.click();
  await scheduleDraft.getByRole('button',{name:'預存技師休假'}).click();
  await expect(scheduleDraft.locator('[data-status]')).toContainText('已預存技師休假');
  await expect(visibleDay).toHaveAttribute('data-saved','true');
  expect(await liveLeaveDays()).toEqual([{day,source:'admin'}]);
  await scheduleDraft.getByRole('button',{name:'修改技師資料'}).click();
  const draftRosterEditor=page.locator('#bookingAdminTechnicianModal');
  await expect(draftRosterEditor).toBeVisible();
  await expect(draftRosterEditor).not.toHaveAttribute('inert','');
  await expect(draftRosterEditor.locator('#bookingAdminTechnicianLineName')).toBeHidden();
  await expect(draftRosterEditor.getByLabel('分配已核准的 LINE 帳號')).toBeHidden();
  await draftRosterEditor.getByLabel('技師名稱').fill('預存班表技師名稱');
  await draftRosterEditor.getByLabel('技師性別').selectOption('female');
  await draftRosterEditor.locator('input[value="'+oldService.serviceId+'"]').check();
  await draftRosterEditor.getByRole('button',{name:'預存技師設定'}).click();
  await expect(draftRosterEditor).toBeHidden();
  await expect(scheduleDraft.locator('[data-load-status]')).toContainText('已預存技師設定');
  const liveRosterName=async()=>(await h.db.query(`SELECT name FROM ${schema}.booking_technicians WHERE id=$1`,[technician])).rows[0].name;
  expect(await liveRosterName()).toBe('班表技師');
  await scheduleDraft.getByRole('button',{name:'撤回預存技師資料',exact:true}).click();
  await scheduleDraft.getByRole('button',{name:'保留預存技師資料',exact:true}).click();
  await expect(scheduleSelector.locator('option:checked')).toContainText('預存班表技師名稱');
  await scheduleDraft.getByRole('button',{name:'撤回預存技師資料',exact:true}).click();
  await scheduleDraft.getByRole('button',{name:'確認撤回預存技師資料',exact:true}).click();
  await expect(scheduleDraft.locator('[data-load-status]')).toContainText('已撤回預存技師資料');
  await expect(scheduleSelector.locator('option:checked')).toHaveText('班表技師');
  await expect(scheduleDraft.getByLabel('上班結束')).toHaveValue('20:30');
  await scheduleDraft.getByRole('button',{name:'修改技師資料'}).click();
  await draftRosterEditor.getByLabel('技師名稱').fill('預存班表技師名稱');
  await draftRosterEditor.getByLabel('技師性別').selectOption('female');
  await draftRosterEditor.locator('input[value="'+oldService.serviceId+'"]').check();
  await draftRosterEditor.getByRole('button',{name:'預存技師設定'}).click();
  await expect(draftRosterEditor).toBeHidden();
  // Keep each isolated fixture phase within the production write budget.
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await scheduleDraft.getByRole('button',{name:'新增技師',exact:true}).click();
  await draftRosterEditor.getByLabel('技師名稱').fill('新名冊表單草稿');
  await draftRosterEditor.getByLabel('技師性別').selectOption('female');
  await draftRosterEditor.locator('input[value="'+oldService.serviceId+'"]').check();
  await draftRosterEditor.getByRole('button',{name:'預存技師設定'}).click();
  await expect(draftRosterEditor).toBeHidden();
  await expect(scheduleSelector.locator('option:checked')).toContainText('新名冊表單草稿');
  const configuredHours=(await h.db.query(`SELECT to_char(work_end_time,'HH24:MI') AS closes FROM ${schema}.booking_settings WHERE id=1`)).rows[0].closes;
  await expect(scheduleDraft.getByLabel('上班結束')).toHaveValue(configuredHours);
  await scheduleDraft.getByRole('button',{name:'撤回預存技師資料',exact:true}).click();
  await scheduleDraft.getByRole('button',{name:'確認撤回預存技師資料',exact:true}).click();
  await expect(scheduleSelector.locator('option').filter({hasText:'新名冊表單草稿'})).toHaveCount(0);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await expect(page.locator('#bookingTab')).toBeVisible();
  await page.locator('#bookingTab').click();
  await expect(page.locator('#bookingOverviewCalendarWorkspace')).toBeHidden();
  await expect(page.locator('#bookingAdminQueueSubtab')).toBeHidden();
  await page.locator('#bookingAdminMessagesSubtab').click();
  await expect(page.locator('#bookingAdminPendingMessage')).toHaveValue('尚未開通的申請訊息');
  await page.locator('#bookingAdminPendingMessage').fill('從原工作台預存訊息');
  await page.locator('#bookingAdminMessagesSave').click();
  await expect(page.locator('#bookingAdminMessagesStatus')).toContainText('預先儲存');
  await page.reload();
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminMessagesSubtab').click();
  await expect(page.locator('#bookingAdminPendingMessage')).toHaveValue('從原工作台預存訊息');
  await page.locator('#bookingAdminRiskSubtab').click();
  await expect(page.locator('#bookingRisk-enabled')).toBeChecked();
  await expect(page.locator('#bookingRisk-grace_minutes')).toHaveValue('55');
  await expect(page.locator('.booking-risk-records')).toHaveCount(0);
  await page.locator('#bookingRisk-grace_minutes').fill('60');
  await page.getByRole('button',{name:'儲存政策',exact:true}).click();
  await expect(page.locator('#bookingAdminRiskMount').getByRole('status')).toContainText('另行開通預約後才套用');
  expect(await getLivePolicy()).toEqual(livePolicyBeforeDraft);
  const latestDraft=(await check('admin.booking.risk.get')).policy;
  expect(latestDraft).toMatchObject({grace_minutes:60,version:closedRiskSaved.policy.version+1});
  await page.reload();
  await page.locator('#bookingTab').click();
  await page.locator('#bookingAdminRiskSubtab').click();
  await expect(page.locator('#bookingRisk-grace_minutes')).toHaveValue('60');
  await page.locator('#bookingAdminSettingsSubtab').click();
  await expect(page.locator('#bookingAdminPendingBookingLimit')).toHaveValue('5');
  await expect(page.locator('#bookingAdminSnapshotSettings')).toBeVisible();
  await expect(page.locator('#bookingAdminSnapshotLocationRequired')).toBeChecked();
  await expect(page.locator('#bookingAdminSnapshotPreactivation')).toBeVisible();
  const locationName=page.locator('#bookingAdminSnapshotLocationRows').getByLabel('地點名稱');
  await expect(locationName).toHaveValue('預先設定測試門市');
  await locationName.fill('原工作台預存定位');
  await page.locator('#bookingAdminPendingBookingLimit').fill('6');
  await page.locator('#bookingAdminSaveSettingsButton').click();
  await expect(page.locator('#bookingAdminSettingsMessage')).toContainText('已儲存');
  const activeSnapshotLocations=[{...snapshotLocations[0],name:'原工作台預存定位'}];
  expect((await check('admin.booking.manage.bootstrap')).settings).toMatchObject({pendingBookingLimit:6,snapshotLocations:activeSnapshotLocations});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await page.locator('#technicianTab').click();
  await page.locator('#bookingAdminServicesSubtab').click();
  const names=page.locator('#bookingAdminTypeList strong');
  await expect(names).toHaveText(targetDraftOrder.map(row=>row.name));
  await page.getByRole('button',{name:'下移項目類型'+targetDraftOrder[0].name,exact:true}).click();
  await expect(page.locator('#bookingAdminTypeOrderStatus')).toContainText('開通預約後才套用');
  await page.locator('#bookingAdminSaveTypeOrderButton').click();
  await expect(page.locator('#bookingAdminTypeMessage')).toContainText('順序已預先儲存');
  const uiDraftOrder=[targetDraftOrder[1],targetDraftOrder[0],...targetDraftOrder.slice(2)];
  await page.reload();
  await page.locator('#technicianTab').click();
  await page.locator('#bookingAdminServicesSubtab').click();
  await expect(names).toHaveText(uiDraftOrder.map(row=>row.name));
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const typeDialog=page.locator('#bookingAdminCrudModal');
  const draftFromUi='從原工作台新增草稿';
  const renamedFromUi='從原工作台修改草稿';
  await page.locator('#bookingAdminNewTypeButton').click();
  await expect(typeDialog).toBeVisible();
  await expect(typeDialog).not.toHaveAttribute('inert','');
  await typeDialog.getByLabel('項目類型名稱').fill(draftFromUi);
  await typeDialog.getByRole('button',{name:'新增類型',exact:true}).click();
  const rowFor=name=>page.locator('#bookingAdminTypeList .booking-admin-service-row').filter({has:page.getByText(name,{exact:true})});
  await expect(rowFor(draftFromUi)).toBeVisible();
  await rowFor(draftFromUi).getByRole('button',{name:'修改',exact:true}).click();
  await typeDialog.getByLabel('項目類型名稱').fill(renamedFromUi);
  await typeDialog.getByRole('button',{name:'儲存修改',exact:true}).click();
  await expect(rowFor(renamedFromUi)).toBeVisible();
  const uiType=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.name===renamedFromUi);
  expect(uiType).toBeDefined();
  await page.reload();
  await page.locator('#technicianTab').click();
  await page.locator('#bookingAdminServicesSubtab').click();
  await expect(rowFor(renamedFromUi)).toBeVisible();
  await rowFor(renamedFromUi).getByRole('button',{name:'刪除',exact:true}).click();
  await expect(rowFor(renamedFromUi)).toHaveCount(0);
  expect((await check('admin.booking.manage.bootstrap')).serviceTypes.some(row=>row.id===uiType.id)).toBe(false);
  await expect(typeDialog).toHaveAttribute('inert','');
  const uiServiceTitle='從原工作台新增服務項目';
  await page.locator('#bookingAdminNewServiceButton').click();
  await expect(typeDialog).toBeVisible();
  await typeDialog.getByLabel('預約項目名稱').fill(uiServiceTitle);
  await typeDialog.locator('select[data-field=serviceType]').selectOption(newDraftRename.name);
  await typeDialog.getByLabel('服務時間（分鐘）').fill('60');
  await typeDialog.getByLabel('價格（NT$）').fill('720');
  await typeDialog.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(page.locator('#bookingAdminServiceList').getByText(uiServiceTitle,{exact:true})).toBeVisible();
  const uiService=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.title===uiServiceTitle);
  expect(uiService).toMatchObject({serviceType:newDraftRename.name,durationMinutes:60,priceAmount:720});
  expect((await h.db.query(`SELECT id FROM ${schema}.booking_services WHERE id=$1`,[uiService.serviceId])).rows).toEqual([]);


  await h.db.exec('TRUNCATE public.api_rate_limits');
  const serviceRowFor=name=>page.locator('#bookingAdminServiceList .booking-admin-service-row').filter({has:page.getByText(name,{exact:true})});
  const updatedUiTitle='從原工作台修改服務草稿';
  await serviceRowFor(uiServiceTitle).getByRole('button',{name:'修改',exact:true}).click();
  await expect(typeDialog).not.toHaveAttribute('inert','');
  await typeDialog.getByLabel('預約項目名稱').fill(updatedUiTitle);
  await typeDialog.getByLabel('價格（NT$）').fill('750');
  await typeDialog.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(serviceRowFor(updatedUiTitle)).toBeVisible();
  await serviceRowFor(updatedUiTitle).getByRole('checkbox').check();
  await page.locator('#bookingAdminBatchEditButton').click();
  await typeDialog.getByLabel('價格（NT$）').fill('760');
  await typeDialog.getByRole('button',{name:'套用批次操作'}).click();
  await expect(typeDialog).toBeHidden();
  await page.reload();
  await page.locator('#technicianTab').click();
  await page.locator('#bookingAdminServicesSubtab').click();
  await expect(serviceRowFor(updatedUiTitle)).toBeVisible();
  await expect(serviceRowFor(updatedUiTitle).getByRole('button',{name:'調整價格',exact:true})).toHaveCount(0);
  const priceA=async()=>(await check('admin.booking.price.catalog',{serviceId:oldService.serviceId})).publications;
  const priceB=async()=>(await check('admin.booking.price.catalog',{serviceId:uiService.serviceId})).publications;
  const reloadedUi=(await check('admin.booking.manage.bootstrap')).services.find(row=>row.serviceId===uiService.serviceId);
  const priceBAt=priceAt(48);
  const taipei=new Date(Date.parse(priceBAt)+8*60*60*1000).toISOString().slice(0,16);
  await serviceRowFor(updatedUiTitle).getByRole('button',{name:'預存調價',exact:true}).click();
  const priceModal=page.getByRole('dialog',{name:updatedUiTitle+'｜價格設定'});
  await expect(priceModal).toBeVisible();
  await expect(priceModal.getByRole('option',{name:'立即發佈',exact:true})).toHaveCount(0);
  await priceModal.getByLabel('新價格（NT$）').fill('810');
  await priceModal.getByLabel('生效時間（台北時間 UTC+08:00）').fill(taipei);
  await priceModal.getByRole('button',{name:'預存調價',exact:true}).click();
  await expect(priceModal).toBeHidden();
  const [publishedB]=await priceB();
  expect(publishedB).toMatchObject({priceAmount:810,pendingActivation:true});
  expect(new Date(publishedB.publishAt)).toEqual(new Date(priceBAt));
  expect(await liveClosedService()).toBeUndefined();
  expect((await call('admin.booking.service.delete',{serviceId:uiService.serviceId,expectedUpdatedAt:reloadedUi.updatedAt,requestId:crypto.randomUUID()})).body.error?.code)
   .toBe('BOOKING_SERVICE_PRICE_DRAFT_IN_USE');
  const [aBefore]=await priceA();
  const aChange={...stagedPriceInput,publicationId:aBefore.id,expectedUpdatedAt:aBefore.updatedAt,publishAt:priceAt(36),priceAmount:535,requestId:crypto.randomUUID()};
  expect((await check('admin.booking.price.reschedule',aChange)).publication).toMatchObject({publicationId:aBefore.id,pendingActivation:true});
  expect((await call('admin.booking.price.reschedule',{...aChange,requestId:crypto.randomUUID()})).status).toBe(409);
  expect(await priceB()).toEqual([publishedB]);
  const cancelDraft=await check('admin.booking.price.publish',{...stagedPriceInput,publishAt:priceAt(72),requestId:crypto.randomUUID()});
  const cancelAt=(await priceA()).find(row=>row.id===cancelDraft.publication.publicationId);
  const withdrawal={serviceId:oldService.serviceId,publicationId:cancelAt.id,expectedUpdatedAt:cancelAt.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.price.cancel',withdrawal)).toMatchObject({publication:{pendingActivation:false}});
  expect(await check('admin.booking.price.cancel',withdrawal)).toMatchObject({publication:{pendingActivation:false}});
  expect((await priceA()).map(row=>row.priceAmount)).toEqual([535]);
  expect(await priceB()).toEqual([publishedB]);
  expect(await publishedDraftRows()).toEqual([]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const revisedExistingTitle='原表單修改既有預約項目';
  const existingRow=serviceRowFor(editExisting.title);
  await expect(existingRow.getByRole('button',{name:'刪除',exact:true})).toHaveCount(0);
  await expect(existingRow.getByRole('button',{name:'修改',exact:true})).toBeVisible();
  await existingRow.getByRole('button',{name:'修改',exact:true}).click();
  await expect(typeDialog.getByLabel('價格（NT$）')).toHaveAttribute('readonly','');
  await typeDialog.getByLabel('預約項目名稱').fill(revisedExistingTitle);
  await typeDialog.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(serviceRowFor(revisedExistingTitle)).toBeVisible();
  const pendingServiceEdits=page.locator('#bookingAdminPendingServiceEdits');
  await expect(pendingServiceEdits).toBeVisible();
  await pendingServiceEdits.getByRole('button',{name:'撤回預存修改 '+revisedExistingTitle,exact:true}).click();
  await expect(pendingServiceEdits).toBeHidden();
  await expect(serviceRowFor(oldService.title)).toBeVisible();
  await serviceRowFor(oldService.title).getByRole('button',{name:'修改',exact:true}).click();
  await typeDialog.getByLabel('預約項目名稱').fill(revisedExistingTitle);
  await typeDialog.getByLabel('服務時間（分鐘）').fill('35');
  await typeDialog.getByRole('button',{name:'儲存預約項目'}).click();
  await expect(serviceRowFor(revisedExistingTitle)).toBeVisible();
  expect(await readLiveService()).toEqual(beforeExistingEdit);

  await h.db.exec('TRUNCATE public.api_rate_limits');
  const stagedServiceSection=page.locator('#bookingAdminPendingServiceRemovals');
  await expect(stagedServiceSection).toBeVisible();
  await stagedServiceSection.getByRole('button',{name:'撤回移除 '+removableService.title,exact:true}).click();
  await expect(stagedServiceSection).toBeHidden();
  await serviceRowFor(removableService.title).getByRole('button',{name:'刪除',exact:true}).click();
  await expect(stagedServiceSection).toBeVisible();
  await expect(serviceRowFor(removableService.title)).toHaveCount(0);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const beforeDeletion=await check('admin.booking.manage.bootstrap');
  const liveTypeVersion=beforeDeletion.serviceTypes.find(row=>row.id===baseType).updatedAt;
  const removableVersion=beforeDeletion.serviceTypes.find(row=>row.id===removableType).updatedAt;
  const stageDelete={typeId:removableType,expectedUpdatedAt:removableVersion,requestId:crypto.randomUUID()};
  const deleteInUse=await call('admin.booking.type.delete',{...stageDelete,typeId:baseType,expectedUpdatedAt:liveTypeVersion,requestId:crypto.randomUUID()});
  expect(deleteInUse.body.error?.code).toBe('BOOKING_SERVICE_TYPE_IN_USE');
  expect(await check('admin.booking.type.delete',stageDelete)).toMatchObject({deleted:true,pendingActivation:true});
  expect(await check('admin.booking.type.delete',stageDelete)).toMatchObject({deleted:true,pendingActivation:true});
  expect((await call('admin.booking.type.delete',{...stageDelete,requestId:crypto.randomUUID()})).status).toBe(409);
  const afterDeletion=await check('admin.booking.manage.bootstrap');
  expect(afterDeletion.serviceTypes.some(row=>row.id===removableType)).toBe(false);
  const pending=afterDeletion.pendingServiceTypeRemovals.find(row=>row.id===removableType);
  expect(pending.name).toBe(removableTypeName);
  expect(await liveTypeOrder()).toEqual(initialLiveOrder);
  const lateService=(await h.db.query(`INSERT INTO ${schema}.booking_services
    (title,description,service_type,duration_minutes,price_amount,counts_toward_membership,is_active,created_by)
    VALUES('遲到的既有項目','__TYPE__:'||$1,$1,30,0,true,true,'fixture') RETURNING id`,[removableTypeName])).rows[0].id;
  const activateBooking=()=>h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  await expect(activateBooking()).rejects.toThrow('BOOKING_SERVICE_TYPE_IN_USE');
  expect(await liveTypeOrder()).toEqual(initialLiveOrder);
  expect(await bookingSnapshot()).toEqual(originalBookingSnapshot);
  const undo={typeId:removableType,expectedUpdatedAt:pending.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.type.restore',undo)).toMatchObject({restored:true});
  expect(await check('admin.booking.type.restore',undo)).toMatchObject({restored:true});
  const restored=await check('admin.booking.manage.bootstrap');
  expect(restored.pendingServiceTypeRemovals).toEqual([]);
  const restoredVersion=restored.serviceTypes.find(row=>row.id===removableType).updatedAt;
  expect(restoredVersion).not.toBe(removableVersion);
  await h.db.query(`DELETE FROM ${schema}.booking_services WHERE id=$1`,[lateService]);
  expect(await check('admin.booking.type.delete',{...stageDelete,expectedUpdatedAt:restoredVersion,requestId:crypto.randomUUID()}))
   .toMatchObject({deleted:true,pendingActivation:true});
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await page.reload();
  await page.locator('#technicianTab').click();
  await page.locator('#bookingAdminServicesSubtab').click();
  const removalSection=page.locator('#bookingAdminPendingTypeRemovals');
  await expect(removalSection).toBeVisible();
  await expect(rowFor(removableTypeName)).toHaveCount(0);
  await removalSection.getByRole('button',{name:'撤回移除項目類型'+removableTypeName}).click();
  await expect(removalSection).toBeHidden();
  await expect(rowFor(removableTypeName)).toBeVisible();
  await rowFor(removableTypeName).getByRole('button',{name:'刪除',exact:true}).click();
  await expect(removalSection).toBeVisible();
  await expect(rowFor(removableTypeName)).toHaveCount(0);
  expect(await liveTypeOrder()).toEqual(initialLiveOrder);
  expect(await catalogNotificationCount()).toBe(beforeCatalogNotification);
  expect(await liveSnapshot()).toEqual(originalSnapshot);
  // Unlike legacy fixture calls, the scoped receipt route rejects extraneous idToken fields.
  const blockedReceipt=await h.handler(new Request('https://backend.test',{method:'POST',
   headers:{Origin:'https://allowed.test'},body:JSON.stringify({...selection,
    workbenchSession:exchange.body.data.session,action:'admin.booking.receipt.list'})}));
  expect(blockedReceipt.status).toBe(403);
  expect(await blockedReceipt.json()).toMatchObject({ok:false,error:{code:'PLATFORM_FEATURE_DISABLED'}});
  expect(await realtimeCount()).toBe(previousEvents);
  expect(await queuedNotifications()).toBe(beforeQueued);
  expect((await h.db.query("SELECT features->>'booking' AS booking FROM platform_private.tenants WHERE id=$1",[first.id])).rows[0].booking).toBe('false');
  expect(seen.slice(closedStart).some(({action})=>
   ['admin.booking.bootstrap','admin.booking.legacy-closures.list','admin.booking.technician-leave.calendar','admin.booking.summary'].includes(action))).toBe(false);
  await expect(h.db.transaction(async tx=>{
   await tx.query(`UPDATE ${schema}.booking_services SET updated_at=clock_timestamp()+interval '1 second' WHERE id=$1`,[oldService.serviceId]);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await readLiveService()).toEqual(beforeExistingEdit);
  expect(await bookingSnapshot()).toEqual(originalBookingSnapshot);
  await expect(h.db.transaction(async tx=>{
   await createCalendarDependency(tx,'service-remove-late-dependency');
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('BOOKING_SERVICE_IN_USE');
  expect(await getRemovableLive()).toEqual({is_active:true,deleted_at:null});
  const recordedPrice=async()=>(await h.db.query(`SELECT unit_price_amount FROM ${schema}.booking_items
    WHERE booking_id=$1 AND service_id=$2`,[oldBooking,oldService.serviceId])).rows;
  const originalRecordedPrice=await recordedPrice();
  await expect(h.db.transaction(async tx=>{
   await tx.query("UPDATE platform_private.root_booking_price_drafts SET publish_at=now()-interval '1 hour' WHERE tenant_id=$1 AND id=$2",
    [first.id,publishedB.id]);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('BOOKING_PRICE_DRAFT_INVALID_TIME');
  expect(await publishedDraftRows()).toEqual([]);
  expect(await recordedPrice()).toEqual(originalRecordedPrice);
  await expect(h.db.transaction(async tx=>{
   await tx.query('UPDATE platform_private.technician_self_leave_policies SET version=version+1 WHERE tenant_id=$1',[first.id]);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('TECHNICIAN_LEAVE_DRAFT_CONFLICT');
  expect(await liveLeavePolicy()).toEqual(beforeClosedLeavePolicy);
  await expect(h.db.transaction(async tx=>{
   const readPolicy=async()=>(await tx.query('SELECT version,policy FROM platform_private.technician_self_leave_policies WHERE tenant_id=$1',[first.id])).rows[0];
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{booking}','true'),'{technician}','false') WHERE id=$1",[first.id]);
   expect(await readPolicy()).toEqual(beforeClosedLeavePolicy);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','true') WHERE id=$1",[first.id]);
   expect(await readPolicy()).toEqual({version:4,policy:{...preconfiguredLeave,maxMonths:7}});
   throw Error('discard synthetic dual-activation branch');
  })).rejects.toThrow('discard synthetic dual-activation branch');
  await expect(h.db.transaction(async tx=>{
   await tx.query("UPDATE platform_private.technician_vacations SET source='technician' WHERE tenant_id=$1 AND technician_id=$2 AND start_date=$3",
    [first.id,technician,day]);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('TECHNICIAN_VACATION_DRAFT_CONFLICT');
  expect(await liveLeaveDays()).toEqual([{day,source:'admin'}]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const notLive=(await check('admin.booking.resources.technician.save',{technicianId:null,expectedUpdatedAt:null,requestId:crypto.randomUUID(),
   name:'尚未發布的技師',sortOrder:12,gender:'female',allowedServiceIds:[oldService.serviceId],isActive:true})).technician;
  const newTechId=notLive.technicianId;
  const newAvailable=await check('platform.technician.availability.get',{technicianId:newTechId});
  expect(newAvailable).toMatchObject({pendingActivation:true,vacations:[]});
  expect((await call('platform.technician.availability.get',{technicianId:newTechId,business:other.slug})).status).toBe(401);
  const newShift=await check('platform.technician.availability.schedule.save',{technicianId:newTechId,expectedVersion:newAvailable.version,
   workStartTime:'10:00',workEndTime:'16:00'});
  const newDay=(await h.db.query("SELECT to_char((now() at time zone 'Asia/Taipei')::date+19,'YYYY-MM-DD') AS day")).rows[0].day;
  const newLeave=await check('platform.technician.availability.vacation.save',{technicianId:newTechId,expectedVersion:newShift.version,
   addDates:[newDay],removeDates:[]});
  expect(newLeave.vacations).toContainEqual(expect.objectContaining({startDate:newDay}));
  const newRows=async()=>(await h.db.query(`SELECT t.name,to_char(s.work_start_time,'HH24:MI') AS opens,to_char(s.work_end_time,'HH24:MI') AS closes,
    to_char(v.start_date,'YYYY-MM-DD') AS day FROM ${schema}.booking_technicians t
    LEFT JOIN platform_private.technician_schedules s ON s.tenant_id=$1 AND s.technician_id=t.id AND s.archived_at IS NULL
    LEFT JOIN platform_private.technician_vacations v ON v.tenant_id=$1 AND v.technician_id=t.id WHERE t.id=$2`,[first.id,newTechId])).rows;
  expect(await newRows()).toEqual([]);
  await activateBooking();
  expect((await check('admin.booking.resources.bootstrap')).settings.allowMemberOnsiteFemale).toBe(true);
  expect(await newRows()).toEqual([{name:'尚未發布的技師',opens:'10:00',closes:'16:00',day:newDay}]);
  expect(await liveShift()).toEqual({start:'09:00',finish:'20:30'});
  expect(await liveRosterName()).toBe('預存班表技師名稱');
  expect(await liveLeaveDays()).toEqual([{day:draftDay,source:'admin'}]);
  expect((await h.db.query('SELECT 1 FROM platform_private.technician_vacations WHERE tenant_id=$1 AND technician_id=$2 AND $3::date BETWEEN start_date AND end_date',
   [first.id,technician,uiDraftDay])).rows).toHaveLength(1);
  expect(await liveLeavePolicy()).toEqual({version:4,policy:{...preconfiguredLeave,maxMonths:7}});
  expect(await getLivePolicy()).toMatchObject({grace_minutes:60,contact_text:'開通後才套用',version:latestDraft.version+1});
  expect(await liveSnapshot()).toEqual(originalSnapshot);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{calendar}','true') WHERE id=$1",[first.id]);
  expect(await liveSnapshot()).toEqual({required:true,locations:activeSnapshotLocations});
  expect(await liveNames()).toEqual({name:closedRename.name,service_type:closedRename.name});
  expect(await getRemovableLive()).toMatchObject({is_active:false,deleted_at:expect.any(Date)});
  expect(await publishedDraftRows()).toEqual([{id:stagedPrice.publication.publicationId,price_amount:535,publish_at:new Date(aChange.publishAt)}]);
  expect((await h.db.query(`SELECT id,price_amount,publish_at FROM ${schema}.booking_service_price_publications
    WHERE service_id=$1 AND cancelled_at IS NULL`,[uiService.serviceId])).rows).toEqual([
      {id:publishedB.id,price_amount:810,publish_at:new Date(priceBAt)},
    ]);
  const twoQuotesAt=at=>h.db.transaction(async tx=>{
   await tx.query("SELECT set_config($1,$2,true)",['booking_prices.'+schema,at]);
   return (await tx.query(`SELECT ${schema}.booking_price_resolve($1)->>'priceAmount' AS a,
     ${schema}.booking_price_resolve($2)->>'priceAmount' AS b`,[oldService.serviceId,uiService.serviceId])).rows[0];
  });
  expect((await twoQuotesAt(priceAt(12))).b).toBe('760');
  expect(await twoQuotesAt(priceAt(42))).toEqual({a:'535',b:'760'});
  expect(await twoQuotesAt(priceAt(60))).toEqual({a:'535',b:'810'});
  expect(await recordedPrice()).toEqual(originalRecordedPrice);

  expect(await readLiveService()).toMatchObject({title:revisedExistingTitle,duration_minutes:35,price_amount:beforeExistingEdit.price_amount});
  expect((await h.db.query(`SELECT service_title,unit_duration_minutes FROM ${schema}.booking_items
    WHERE booking_id=$1 AND service_id=$2`,[oldBooking,oldService.serviceId])).rows)
   .toEqual([{service_title:oldService.title,unit_duration_minutes:30}]);
  expect(await bookingSnapshot()).toEqual([{service_type:closedRename.name}]);
  expect(await persistedNewType()).toEqual({id:newDraftType.id,name:newDraftRename.name});
  expect(await liveClosedService()).toEqual({id:closedService.serviceId,title:editDraftService.title,
    service_type:newDraftRename.name,price_amount:680});
  expect((await h.db.query(`SELECT id,price_amount FROM ${schema}.booking_services WHERE id=$1`,[uiService.serviceId])).rows)
   .toEqual([{id:uiService.serviceId,price_amount:760}]);
  expect((await h.db.query(`SELECT id FROM ${schema}.booking_services WHERE id=$1`,[discardService.serviceId])).rows).toEqual([]);
  expect((await liveTypeOrder()).map(row=>row.id)).toEqual(uiDraftOrder.filter(row=>row.id!==removableType).map(row=>row.id));
  expect((await h.db.query(`SELECT id FROM ${schema}.booking_service_types WHERE id=$1`,[discardDraft.id])).rows).toEqual([]);
  expect((await check('admin.booking.manage.bootstrap')).settings).toMatchObject({snapshotLocations:activeSnapshotLocations,snapshotLocationPreactivation:false});
  expect(await queuedNotifications()).toBe(beforeQueued);
  expect((await h.db.query('SELECT count(*)::int AS n FROM platform_private.root_booking_risk_drafts WHERE tenant_id=$1',[first.id])).rows)
    .toEqual([{n:0}]);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  expect((await call('admin.booking.risk.save',{policy:{...draftRisk.policy,version:latestDraft.version}})).status).toBe(409);
  expect((await check('admin.booking.risk.get')).policy).toMatchObject({grace_minutes:60});
  // Real production snapshots have no service_type column on participant items.
  const preservedCard=(await h.db.query(`INSERT INTO ${schema}.point_cards(card_id,title,created_by,updated_by)
    VALUES('CARD-FIXTURE-TYPE','保留集點卡','fixture','fixture') RETURNING id`)).rows[0].id;
  await h.db.query(`INSERT INTO ${schema}.booking_service_type_rewards(service_type_id,point_card_id,minutes_per_point)
    VALUES($1,$2,30)`,[baseType,preservedCard]);
  const liveType=(await check('admin.booking.manage.bootstrap')).serviceTypes.find(row=>row.id===baseType);
  const liveRename={typeId:baseType,name:'集點關閉時更名',expectedUpdatedAt:liveType.updatedAt,requestId:crypto.randomUUID()};
  expect(await check('admin.booking.type.update',liveRename)).toMatchObject({id:baseType});
  expect(await liveNames()).toEqual({name:liveRename.name,service_type:liveRename.name});
  expect(await bookingSnapshot()).toEqual([{service_type:liveRename.name}]);
  expect((await h.db.query(`SELECT point_card_id,minutes_per_point FROM ${schema}.booking_service_type_rewards WHERE service_type_id=$1`,
    [baseType])).rows).toEqual([{point_card_id:preservedCard,minutes_per_point:30}]);
  expect(await queuedNotifications()).toBe(beforeQueued);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','false') WHERE id=$1",[first.id]);
  expect((await check('admin.booking.risk.get')).policy).toMatchObject({grace_minutes:60});
  await h.db.query('UPDATE platform_private.super_admins SET enabled=false WHERE line_user_id=$1',[h.root]);
  expect((await call('admin.booking.resources.bootstrap')).status).toBe(403);
  expect((await call('admin.booking.risk.get')).status).toBe(403);
 }finally{await h.db.close();}
};
test('native booking settings retain the real settings transactions without reading operational records',runNativeBookingSettings(false));
test('native calendar month and member technician policy preserve version, isolated tenant and root authorization',runNativeBookingSettings(true));

test('closed native technician roster preconfigures profiles without exposing or activating technicians',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164280_root_native_booking_settings.sql','20261205164380_root_native_roster_profile.sql','20261205164505_root_preconfigure_booking_basics.sql','20261205164517_root_preconfigure_technician_roster.sql']){
    await h.db.exec(read(file));
  }
  await h.db.exec(read('20261205164515_root_preconfigure_technician_schedules.sql').split('CREATE FUNCTION platform_private.root_closed_technician_schedule')[0]);
  await h.db.exec(read('20261205164516_root_preconfigure_technician_vacations.sql').split('CREATE FUNCTION platform_private.root_closed_technician_vacation_projection')[0]);
  await h.db.exec(read('20261205164522_root_discard_technician_profile_draft.sql'));
  await installRootRosterAppend(h.db,read);
  const merchant='U'+'2'.repeat(32),first=await h.approve(merchant,'test-closed-native-roster');
  const other=await h.approve(merchant,'test-closed-native-roster-other');
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`ALTER TABLE ${schema}.booking_technicians ADD COLUMN IF NOT EXISTS removed_at timestamptz,
    ADD COLUMN IF NOT EXISTS gender text DEFAULT 'unspecified',ADD COLUMN IF NOT EXISTS allowed_service_ids uuid[],
    ADD COLUMN IF NOT EXISTS sort_order integer DEFAULT 0;
    ALTER TABLE ${schema}.booking_settings ADD COLUMN IF NOT EXISTS max_party_size int DEFAULT 1,
     ADD COLUMN IF NOT EXISTS require_primary_technician boolean DEFAULT false,ADD COLUMN IF NOT EXISTS primary_technician_id uuid;
    ALTER TABLE ${schema}.booking_services ADD COLUMN IF NOT EXISTS deleted_at timestamptz,
     ADD COLUMN IF NOT EXISTS service_type text;`);
  await h.db.query(`INSERT INTO ${schema}.booking_service_types(name) VALUES('設定用類型') ON CONFLICT DO NOTHING`);
  const service=(await h.db.query(`INSERT INTO ${schema}.booking_services(title,duration_minutes,price_amount,is_active,created_by,service_type)
    VALUES('設定用服務',30,400,true,'fixture','設定用類型') RETURNING id`)).rows[0].id;
  const technician=(await h.db.query(`INSERT INTO ${schema}.booking_technicians(name,created_by)
    VALUES('正式原名稱','fixture') RETURNING id`)).rows[0].id;
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{booking}','false'),'{technician}','false') WHERE id=$1",[first.id]);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({action,business,surface,workbenchSession:exchanged.body.data.session,...payload});
  const check=async(action,payload={})=>{const response=await call(action,payload);expect(response.status,JSON.stringify(response.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);return response.body.data;};
  const profileView=()=>check('admin.booking.resources.bootstrap');
  const row=(await profileView()).technicians.find(t=>t.technicianId===technician);
  const write={technicianId:technician,expectedUpdatedAt:row.updatedAt,requestId:crypto.randomUUID(),name:'預存技師名稱',
    sortOrder:9999,gender:'female',allowedServiceIds:[service],isActive:true};
  const saved=await check('admin.booking.resources.technician.save',write);
  expect(saved.technician).toMatchObject({technicianId:technician,name:write.name,pendingActivation:true});
  expect(await check('admin.booking.resources.technician.save',write)).toEqual(saved);
  expect((await call('admin.booking.resources.technician.save',{...write,business:other.slug})).status).toBe(401);
  expect((await call('admin.booking.resources.technician.save',{...write,requestId:crypto.randomUUID()})).status).toBe(409);
  const create={...write,technicianId:null,expectedUpdatedAt:null,requestId:crypto.randomUUID(),name:'預存新技師'};
  const created=await check('admin.booking.resources.technician.save',create);
  expect(created.technician).toMatchObject({pendingActivation:true,name:create.name});
  expect(await check('admin.booking.resources.technician.save',create)).toEqual(created);
  expect((await profileView()).technicians).toEqual(expect.arrayContaining([saved.technician,created.technician]));
  const discarded=await check('admin.booking.resources.technician.save',{...create,sortOrder:undefined,requestId:crypto.randomUUID(),name:'不發布的技師草稿'});
  expect(discarded.technician).toMatchObject({sortOrder:9999,pendingOrdinal:1,pendingActivation:true});
  expect((await profileView()).technicians.at(-1)).toEqual(discarded.technician);
  const discardAction='admin.booking.resources.technician.discard-draft';
  const discard={technicianId:discarded.technician.technicianId,expectedUpdatedAt:discarded.technician.updatedAt,requestId:crypto.randomUUID()};
  const hasDraftChildren=async id=>(await h.db.query(`SELECT
   EXISTS(SELECT 1 FROM platform_private.root_technician_schedule_drafts WHERE tenant_id=$1 AND technician_id=$2) AS shift,
   EXISTS(SELECT 1 FROM platform_private.root_technician_vacation_drafts WHERE tenant_id=$1 AND technician_id=$2) AS leave`,[first.id,id])).rows[0];
  await h.db.query("INSERT INTO platform_private.root_technician_schedule_drafts(tenant_id,technician_id,opens,closes,updated_by) VALUES($1,$2,'10:00','16:00','fixture')",
   [first.id,discard.technicianId]);
  await h.db.query("INSERT INTO platform_private.root_technician_vacation_drafts(tenant_id,technician_id,day,on_leave,updated_by) VALUES($1,$2,current_date+7,true,'fixture')",
   [first.id,discard.technicianId]);
  expect(await hasDraftChildren(discard.technicianId)).toEqual({shift:true,leave:true});
  expect((await call(discardAction,{...discard,expectedUpdatedAt:row.updatedAt,requestId:crypto.randomUUID()})).status).toBe(409);
  expect(await check(discardAction,discard)).toEqual({discarded:true,technicianId:discard.technicianId});
  expect(await check(discardAction,discard)).toEqual({discarded:true,technicianId:discard.technicianId});
  expect((await call(discardAction,{...discard,business:other.slug})).status).toBe(401);
  expect((await profileView()).technicians.some(row=>row.technicianId===discard.technicianId)).toBe(false);
  expect(await hasDraftChildren(discard.technicianId)).toEqual({shift:false,leave:false});
  const live=async()=>(await h.db.query(`SELECT id,name FROM ${schema}.booking_technicians WHERE id=ANY($1) ORDER BY name`,
   [[technician,created.technician.technicianId]])).rows;
  expect(await live()).toEqual([{id:technician,name:'正式原名稱'}]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[first.id]);
  expect(await live()).toEqual([{id:technician,name:'正式原名稱'}]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','true') WHERE id=$1",[first.id]);
  expect(await live()).toEqual(expect.arrayContaining([{id:technician,name:write.name},{id:created.technician.technicianId,name:create.name}]));
 }finally{await h.db.close();}
});

test('native technician LINE settings reuse original proof, version and tenant boundaries',async()=>{
 const token='fixture-only-access-token-123456789',otherToken='fixture-only-other-token-0987654321',providerCalls=[];
 const h=await businessFixture({lineProvider:async(url,options)=>{
  providerCalls.push(url);
  if(url==='https://api.line.me/v2/oauth/verify' && options.body.get('access_token')===token)
   return Response.json({client_id:'2010123456',expires_in:3600});
  if(url==='https://api.line.me/v2/bot/info' && options.headers.Authorization==='Bearer '+token)
   return Response.json({basicId:'@fixtureTech',userId:'U'+'3'.repeat(32)});
  if(url==='https://api.line.me/v2/oauth/verify' && options.body.get('access_token')===otherToken)
   return Response.json({client_id:'2010123457',expires_in:3600});
  if(url==='https://api.line.me/v2/bot/info' && options.headers.Authorization==='Bearer '+otherToken)
   return Response.json({basicId:'@fixtureNewTech',userId:'U'+'4'.repeat(32)});
  throw Error('UNEXPECTED_FIXTURE_PROVIDER_CALL');
 }});
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  const tech=read('20261204161000_technician_line_portal.sql');
  await h.db.exec(tech.slice(tech.indexOf('create table platform_private.technician_routes'),
    tech.indexOf('create table platform_private.technician_schedules')));
  const original=tech.indexOf('create function public.platform_technician_admin(');
  await h.db.exec(tech.slice(original,tech.indexOf('$fn$;',original)+5));
  for(const file of ['20261205164030_root_merchant_technician_line.sql','20261205164210_root_native_workbench_authority.sql',
    '20261205164220_root_native_workbench_handoff.sql','20261205164310_root_native_technician_line.sql',
    '20261205164514_root_preconfigure_technician_line.sql','20261205164320_root_native_technician_review_read.sql']){
    await h.db.exec(read(file));
  }
  const merchant='U'+'2'.repeat(32);
  const first=await h.approve(merchant,'test-native-tech-line');
  const second=await h.approve(merchant,'test-native-tech-other');
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,
   handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({action,business,surface,workbenchSession:exchanged.body.data.session,...payload});
  const source=await call('platform.technician.get');
  expect(source.status,JSON.stringify(source.body)).toBe(200);
  expect(source.body.data).toEqual({business,version:1,canEditSettings:true,technician:{
    enabled:false,liffId:null,loginChannelId:null,messagingChannelId:null,oaId:null,hasChannelAccessToken:false}});
  const settings={enabled:true,loginChannelId:'2010787602',liffId:'2010787602-technician',
    messagingChannelId:'2010123456',oaId:'@fixtureTech'};
  const save=(payload={})=>call('platform.technician.settings.save',{expectedVersion:1,settings,...payload});
  expect((await save()).status).toBe(400);
  expect((await save({business:second.slug})).status).toBe(401);
  expect((await save({surface:'frontdesk'})).status).toBe(403);
  expect((await call('platform.technician.review',{status:'approved',surface:'frontdesk'})).status).toBe(403);
  expect((await save({settings:{...settings,oaId:'@wrongAccount'},channelAccessToken:token})).status).toBe(400);
  expect(await call('platform.technician.get')).toEqual(source);
  const saved=await save({channelAccessToken:token});
  expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(saved.body.data).toEqual({business,version:2,canEditSettings:true,technician:{...settings,hasChannelAccessToken:true}});
  expect(await call('platform.technician.get')).toEqual(saved);
  expect((await save()).status).toBe(409);
  const preserved=(await h.db.query('select envelope from platform_private.technician_routes where tenant_id=$1',[first.id])).rows[0].envelope;
  expect(preserved).toMatchObject({version:1});
  expect(JSON.stringify(preserved)).not.toContain(token);
  const switched=await save({expectedVersion:2,settings:{...settings,enabled:false}});
  expect(switched.status).toBe(200);
  expect(switched.body.data).toEqual({business,version:3,canEditSettings:true,technician:{...settings,enabled:false,hasChannelAccessToken:true}});
  expect((await h.db.query('select envelope from platform_private.technician_routes where tenant_id=$1',[first.id])).rows[0].envelope).toEqual(preserved);
  expect(providerCalls).toEqual(Array.from({length:2},()=>['https://api.line.me/v2/oauth/verify','https://api.line.me/v2/bot/info']).flat());
  expect((await h.db.query("select actor,tenant_id from platform_private.audit_events where action='TECHNICIAN_LINE_SETTINGS_UPDATED'")).rows)
    .toEqual(Array.from({length:2},()=>({actor:h.root,tenant_id:first.id})));
  expect((await h.db.query(`select count(*)::int as routes,
   has_function_privilege('authenticated','public.platform_root_native_technician_line(text,text,text,jsonb)','EXECUTE') as direct
   from platform_private.technician_routes`)).rows).toEqual([{routes:1,direct:false}]);
  await h.db.query("update platform_private.tenants set features=features||'{\"technician\":false}'::jsonb where id=$1",[first.id]);
  const liveTechLine=async()=>(await h.db.query('select config,envelope from platform_private.technician_routes where tenant_id=$1',[first.id])).rows[0];
  const originalRoute=await liveTechLine();
  const draftRead=await call('platform.technician.get');
  expect(draftRead.status,JSON.stringify(draftRead.body)).toBe(200);
  expect(draftRead.body.data).toMatchObject({version:3,canEditSettings:true,pendingActivation:true,technician:{enabled:false}});
  const nextSettings={...settings,liffId:'2010787602-technicianNew'};
  const draft=await save({expectedVersion:3,settings:nextSettings});
  expect(draft.status,JSON.stringify(draft.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(draft.body.data).toMatchObject({version:4,pendingActivation:true,
    technician:{...nextSettings,hasChannelAccessToken:true}});
  expect(JSON.stringify(draft.body)).not.toContain(token);
  expect(JSON.stringify(draft.body)).not.toContain('envelope');
  expect(await call('platform.technician.get')).toEqual(draft);
  expect(await liveTechLine()).toEqual(originalRoute);
  expect((await save({expectedVersion:3,settings:nextSettings})).status).toBe(409);
  expect((await call('platform.technician.get',{includeReviewServices:true})).status).toBe(403);
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{technician}','true') where id=$1",[first.id]);
  expect((await liveTechLine()).config).toMatchObject(nextSettings);
  expect((await liveTechLine()).envelope).toEqual(preserved);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{booking}','false'),'{technician}','false') WHERE id=$1",[second.id]);
  const otherOpen=await h.call({action:'platform.root.merchant-workbench.open',business:second.slug,surface});
  expect(otherOpen.status).toBe(200);
  const otherSession=await h.call({action:'platform.root.merchant-workbench.exchange',business:second.slug,surface,handoff:otherOpen.body.data.handoff});
  expect(otherSession.status).toBe(200);
  const callOther=(action,payload={})=>h.call({action,business:second.slug,surface,workbenchSession:otherSession.body.data.session,...payload});
  const coldSettings={...settings,messagingChannelId:'2010123457',oaId:'@fixtureNewTech'};
  const coldDraft=await callOther('platform.technician.settings.save',{expectedVersion:1,settings:coldSettings,channelAccessToken:otherToken});
  expect(coldDraft.status,JSON.stringify(coldDraft.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(coldDraft.body.data).toMatchObject({version:2,pendingActivation:true,technician:{...coldSettings,hasChannelAccessToken:true}});
  expect(JSON.stringify(coldDraft.body)).not.toContain(otherToken);
  expect(JSON.stringify(coldDraft.body)).not.toContain('envelope');
  const coldEdited=await callOther('platform.technician.settings.save',{expectedVersion:2,settings:{...coldSettings,liffId:'2010787602-techFirst'}});
  expect(coldEdited.status,JSON.stringify(coldEdited.body)).toBe(200);
  const coldRoute=async()=>(await h.db.query('SELECT config,envelope FROM platform_private.technician_routes WHERE tenant_id=$1',[second.id])).rows[0];
  expect(await coldRoute()).toBeUndefined();
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{booking}','true') WHERE id=$1",[second.id]);
  expect(await coldRoute()).toBeUndefined();
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{technician}','true') WHERE id=$1",[second.id]);
  expect(await coldRoute()).toMatchObject({config:{...coldSettings,revision:4,liffId:'2010787602-techFirst'},envelope:{version:1}});
  expect(JSON.stringify(await coldRoute())).not.toContain(otherToken);
  expect(providerCalls).toEqual(Array.from({length:3},()=>['https://api.line.me/v2/oauth/verify','https://api.line.me/v2/bot/info']).flat());
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await save({expectedVersion:4})).status).toBe(403);
 }finally{await h.db.close();}
});

test('native technician review lists the current shop and approved route without private identifiers',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  const tech=read('20261204161000_technician_line_portal.sql');
  await h.db.exec(tech.slice(tech.indexOf('create table platform_private.technician_routes'),
    tech.indexOf('create table platform_private.technician_schedules')));
  const original=tech.indexOf('create function public.platform_technician_admin(');
  await h.db.exec(tech.slice(original,tech.indexOf('$fn$;',original)+5));
  const standard=read('20261204201000_merchant_technician_feature_grant.sql');
  const active=standard.indexOf('create or replace function public.platform_technician_admin(');
  await h.db.exec(standard.slice(active,standard.indexOf('$fn$;',active)+5));
  for(const file of ['20261205164030_root_merchant_technician_line.sql','20261205164210_root_native_workbench_authority.sql',
    '20261205164220_root_native_workbench_handoff.sql','20261205164310_root_native_technician_line.sql',
    '20261205164320_root_native_technician_review_read.sql','20261205164535_admin_technician_line_assignment.sql',
    '20261205164536_root_native_technician_line_assignment.sql','20261205164546_project_suspended_technician_roster_entrances.sql']){
    await h.db.exec(read(file));
  }
  const first=await h.approve('U'+'2'.repeat(32),'test-native-tech-review');
  const second=await h.approve('U'+'2'.repeat(32),'test-native-tech-other');
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`alter table ${schema}.booking_technicians add column if not exists removed_at timestamptz;
    alter table ${schema}.booking_services add column if not exists deleted_at timestamptz;
    alter table ${schema}.booking_services add column if not exists service_type text;
    insert into ${schema}.booking_technicians(name,created_by,removed_at,is_active)
      values('原名冊技師','fixture',null,true),('保留歷史已移除','fixture',now(),false);
    insert into ${schema}.booking_service_types(name) values('測試技師項目');
    insert into ${schema}.booking_services(title,duration_minutes,price_amount,counts_toward_membership,is_active,created_by,service_type)
      values('可核准項目',60,900,true,true,'fixture','測試技師項目'),('不可選舊項目',60,900,true,false,'fixture','測試技師項目');`);
  const applicant='U'+'5'.repeat(32),bot='U'+'6'.repeat(32);
  await h.db.query(`insert into platform_private.technician_routes(tenant_id,messaging_channel_id,envelope,bot_user_id,config)
    values($1,'2010123456','{}',$2,'{"enabled":true,"revision":5,"loginChannelId":"2010787602","messagingChannelId":"2010123456","identityRevision":5}')`,[first.id,bot]);
  await h.db.query(`insert into platform_private.technician_applications(tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values($1,'2010787602',$3,'同店申請人','2010123456',5),
          ($2,'2010787602',$3,'外店申請人','2010123456',5),
          ($1,'2010791619',$3,'舊登入來源','2010123456',2)`,[first.id,second.id,applicant]);
  const [ready,stale,foreign]=(await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision,status)
    values($1,'2010787602',$3,'可分配測試帳號','2010123456',5,'approved'),
          ($1,'2010787602',$4,'過期證明帳號','2010123456',4,'approved'),
          ($2,'2010787602',$5,'外店核准帳號','2010123456',5,'approved')
    returning id`,[first.id,second.id,'U'+'7'.repeat(32),'U'+'8'.repeat(32),'U'+'9'.repeat(32)])).rows;
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const prior={action:'platform.technician.get',includeReviewServices:true,business,surface,workbenchSession:exchanged.body.data.session};
  const result=await h.call(prior);
  expect(result.status,JSON.stringify(result.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  const plan=result.body.data;
  expect(plan.version).toBe(5);
  expect(plan.applications).toEqual(expect.arrayContaining([expect.objectContaining({displayName:'同店申請人',status:'pending',version:1})]));
  expect(plan.rosterLineAccounts).toEqual([{id:ready.id,displayName:'可分配測試帳號',technicianId:null,assignable:true}]);
  expect(plan.rosterLineAccounts.map(row=>row.id)).not.toContain(stale.id);
  expect(plan.rosterLineAccounts.map(row=>row.id)).not.toContain(foreign.id);
  expect(plan.technicians).toEqual([expect.objectContaining({name:'原名冊技師'})]);
  expect(plan.reviewServices).toEqual([expect.objectContaining({name:'可核准項目'})]);
  const json=JSON.stringify(result);
  for(const excluded of [applicant,bot,'外店申請人','舊登入來源','保留歷史已移除','不可選舊項目','envelope','proofRevision'])
    expect(json).not.toContain(excluded);
  const oldLink=(await h.db.query(`update platform_private.technician_applications
    set technician_id=(select id from ${schema}.booking_technicians where name='原名冊技師'),status='suspended'
    where tenant_id=$1 and login_channel_id='2010791619' returning id,technician_id`,[first.id])).rows[0];
  const afterRouteChange=(await h.call(prior)).body.data;
  expect(afterRouteChange.applications.map(row=>row.id)).not.toContain(oldLink.id);
  expect(afterRouteChange.rosterLineAccounts.find(row=>row.id===oldLink.id)).toEqual({
    id:oldLink.id,displayName:'舊登入來源',technicianId:oldLink.technician_id,assignable:false,entranceSuspended:true
  });
  expect((await h.call({...prior,surface:'frontdesk'})).status).toBe(403);
  expect((await h.call({...prior,business:second.slug})).status).toBe(401);
  expect((await h.db.query("select has_function_privilege('authenticated','public.platform_root_native_technician_review_read(text,text)','EXECUTE') as direct")).rows)
    .toEqual([{direct:false}]);
  await h.db.query("update platform_private.tenants set features=features||'{\"technician\":false}'::jsonb where id=$1",[first.id]);
  expect((await h.call(prior)).body.error.code).toBe('PLATFORM_FEATURE_DISABLED');
  await h.db.query("update platform_private.tenants set features=features-'technician' where id=$1",[first.id]);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await h.call(prior)).status).toBe(403);
 }finally{await h.db.close();}
});

test('native technician roster unlink and removal honor original locks, replay and history',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  const tech=read('20261204161000_technician_line_portal.sql');
  await h.db.exec(tech.slice(tech.indexOf('create table platform_private.technician_routes'),
    tech.indexOf('alter table platform_private.technician_routes enable')));
  const lifecycle=read('20261204200000_technician_roster_lifecycle.sql');
  const start=lifecycle.indexOf('create function public.platform_technician_roster_lifecycle(');
  const original=lifecycle.slice(start,lifecycle.indexOf('$fn$;',start)+5)
    .replace(" perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));",
      " perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.roster');\n perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));");
  await h.db.exec(original);
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164330_root_native_technician_roster_lifecycle.sql','20261205164544_technician_removal_unsettled_guard.sql',
    '20261205164545_require_suspended_technician_entrance.sql']){
    await h.db.exec(read(file));
  }
  const owner='U'+'2'.repeat(32),first=await h.approve(owner,'test-root-roster'),other=await h.approve(owner,'test-root-roster-second');
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`alter table ${schema}.booking_technicians add column if not exists removed_at timestamptz;
   alter table ${schema}.booking_settings add column if not exists primary_technician_id uuid;
   alter table ${schema}.bookings add column if not exists party_size int default 1,
      add column if not exists start_at timestamp, add column if not exists end_at timestamp;
   create table if not exists ${schema}.booking_participant_reservations
      (booking_id uuid,technician_id uuid,is_active boolean,start_at timestamp,end_at timestamp);
   alter table ${schema}.bookings add column if not exists technician_id uuid;`);
  const row=(await h.db.query(`insert into ${schema}.booking_technicians(name,created_by,is_active)
    values('待解除技師','fixture',false) returning id,to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version`)).rows[0];
  const app=(await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,status,technician_id,proof_channel_id,proof_revision)
    values($1,'2010787602',$2,'已核准技師','approved',$3,'2010123456',2) returning id`,
    [first.id,'U'+'5'.repeat(32),row.id])).rows[0];
  await h.db.query(`insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)
    values($1,$2,'08:00','18:00')`,[first.id,row.id]);
  await h.db.query(`insert into platform_private.technician_vacations(tenant_id,technician_id,start_date,end_date)
    values($1,$2,'2099-12-01','2099-12-01')`,[first.id,row.id]);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,
    handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload)=>h.call({action,business,surface,workbenchSession:exchanged.body.data.session,...payload});
  const args={requestId:crypto.randomUUID(),technicianId:row.id,expectedApplicationId:app.id,expectedUpdatedAt:row.version};
  const unlinked=await call('platform.technician.roster.unlink',args);
  expect(unlinked.status,JSON.stringify(unlinked.body)+' '+(h.rpc.lastError?.message||'')).toBe(200);
  expect(unlinked.body.data).toMatchObject({unlinked:true,removed:false,technicianId:row.id});
  expect(await call('platform.technician.roster.unlink',args)).toEqual(unlinked);
  expect((await call('platform.technician.roster.unlink',{...args,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('platform.technician.roster.unlink',{...args,business:other.slug})).status).toBe(401);
  expect((await call('platform.technician.roster.unlink',{...args,surface:'frontdesk'})).status).toBe(403);
  const after=(await h.db.query(`select
    (select technician_id from platform_private.technician_applications where id=$1) as link,
    (select count(*)::int from platform_private.technician_schedules where tenant_id=$2) as schedules,
    (select count(*)::int from platform_private.technician_vacations where tenant_id=$2) as leave,
    (select status from platform_private.technician_applications where id=$1) as status`,[app.id,first.id])).rows;
  expect(after).toEqual([{link:null,schedules:0,leave:0,status:'approved'}]);
  const removal={requestId:crypto.randomUUID(),technicianId:row.id,expectedUpdatedAt:unlinked.body.data.updatedAt};
  await h.db.query(`update ${schema}.booking_settings set primary_technician_id=$1 where id=1`,[row.id]);
  expect((await call('platform.technician.roster.remove',removal)).body.error.code).toBe('BOOKING_PRIMARY_TECHNICIAN_DISABLED');
  const alternative=(await h.db.query(`insert into ${schema}.booking_technicians(name,created_by,is_active)
    values('替代主要技師','fixture',true) returning id,to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version`)).rows[0];
  const keepActive={requestId:crypto.randomUUID(),technicianId:alternative.id,expectedUpdatedAt:alternative.version};
  expect((await call('platform.technician.roster.remove',keepActive)).body.error.code).toBe('TECHNICIAN_MUST_BE_DISABLED');
  const resetPrimary=await h.db.query(`update ${schema}.booking_settings set primary_technician_id=$2 where primary_technician_id=$1 returning primary_technician_id`,[row.id,alternative.id]);
  expect(resetPrimary.rows).toEqual([{primary_technician_id:alternative.id}]);
  await h.db.query(`insert into ${schema}.booking_service_types(name) values('技師移除測試')`);
  const past=await h.db.transaction(async tx=>{
    // Import a historical confirmed fixture without changing normal creation rules.
    await tx.exec(`alter table ${schema}.bookings disable trigger booking_enforce_advance_window; alter table ${schema}.bookings disable trigger bookings_zz_enforce_live_clock`);
    const member=(await tx.query(`insert into ${schema}.members(line_user_id,display_name,member_code)
      values($1,'帶技師的合成測試會員','TEST-STOP-01') returning id`,['U'+'9'.repeat(32)])).rows[0].id;
    const service=(await tx.query(`insert into ${schema}.booking_services(title,duration_minutes,price_amount,created_by,service_type)
      values('移除守門測試項目',30,200,'fixture','技師移除測試') returning id`)).rows[0].id;
    const booking=(await tx.query(`insert into ${schema}.bookings(request_id,service_id,member_id,
      booking_date,start_time,end_time,total_duration_minutes,status,technician_id,party_size)
      values('root-remove-unsettled-fixture',$1,$2,current_date-3,'10:00','11:15',75,'confirmed',$3,2) returning id`,[service,member,alternative.id])).rows[0].id;
    await tx.query(`insert into ${schema}.booking_items(booking_id,service_id,service_title,unit_duration_minutes,service_type)
      values($1,$2,'移除守門測試項目',30,'技師移除測試')`,[booking,service]);
    await tx.query(`insert into ${schema}.booking_items(booking_id,service_id,service_title,unit_duration_minutes,counts_toward_membership)
      select $1,id,title,duration_minutes,false from ${schema}.booking_services where id='00000000-0000-4000-8000-000000000010'`,[booking]);
    for(const [position,assigned] of [[1,row.id],[2,alternative.id]]){
      const participant=(await tx.query(`insert into ${schema}.booking_participants(booking_id,position,technician_id)
        values($1,$2,$3) returning id`,[booking,position,assigned])).rows[0].id;
      await tx.query(`insert into ${schema}.booking_participant_reservations
       (participant_id,booking_id,technician_id,booking_date,start_time,end_time)
       values($1,$2,$3,current_date-3,'10:00','10:30')`,[participant,booking,assigned]);
      await tx.query(`insert into ${schema}.booking_participant_items
       (participant_id,service_id,service_title,unit_duration_minutes,unit_price_amount,quantity)
       values($1,$2,'移除守門測試項目',30,200,1)`,[participant,service]);
    }
    await tx.exec(`set constraints all immediate; alter table ${schema}.bookings enable trigger booking_enforce_advance_window; alter table ${schema}.bookings enable trigger bookings_zz_enforce_live_clock`);
    return booking;
  });
  const blocked=await call('platform.technician.roster.remove',removal);
  expect(blocked.status).toBe(409);
  expect(blocked.body.error.code).toBe('TECHNICIAN_PAIRING_BOOKING_CONFLICT');
  expect((await h.db.query(`select removed_at from ${schema}.booking_technicians where id=$1`,[row.id])).rows).toEqual([{removed_at:null}]);
  await h.db.query(`insert into ${schema}.admins(line_user_id,display_name,role,status) values($1,'測試管理員','admin','active')
    on conflict(line_user_id) do update set role='admin',status='active'`,[owner]);
  await h.db.query(`update ${schema}.bookings set status='cancelled',cancelled_by=$2,cancelled_at=now() where id=$1`,[past,owner]);
  const removed=await call('platform.technician.roster.remove',removal);
  expect(removed.status,JSON.stringify(removed.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(removed.body.data).toMatchObject({removed:true,technicianId:row.id});
  expect((await h.db.query(`select removed_at is not null as removed from ${schema}.booking_technicians where id=$1`,[row.id])).rows)
    .toEqual([{removed:true}]);
  expect((await h.db.query(`select action,actor from platform_private.audit_events where tenant_id=$1
   and action in ('TECHNICIAN_ROSTER_UNLINKED','TECHNICIAN_ROSTER_REMOVED') order by action`,[first.id])).rows)
    .toEqual([{action:'TECHNICIAN_ROSTER_REMOVED',actor:h.root},{action:'TECHNICIAN_ROSTER_UNLINKED',actor:h.root}]);
  const linked=(await h.db.query(`insert into ${schema}.booking_technicians(name,created_by,is_active)
    values('另位已核准技師','fixture',true) returning id,to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version`)).rows[0];
  await h.db.query('update platform_private.technician_applications set technician_id=$2 where id=$1',[app.id,linked.id]);
  const linkedRemoval={requestId:crypto.randomUUID(),technicianId:linked.id,expectedApplicationId:app.id,expectedUpdatedAt:linked.version};
  expect((await call('platform.technician.roster.remove',linkedRemoval)).body.error.code).toBe('TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED');
  await h.db.query("update platform_private.technician_applications set status='suspended' where id=$1",[app.id]);
  expect((await call('platform.technician.roster.remove',{...linkedRemoval,business:other.slug})).status).toBe(401);
  const linkedRemoved=await call('platform.technician.roster.remove',linkedRemoval);
  expect(linkedRemoved.body.data).toMatchObject({removed:true,unlinked:true,technicianId:linked.id});
  expect(await call('platform.technician.roster.remove',linkedRemoval)).toEqual(linkedRemoved);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('platform.technician.roster.remove',removal)).status).toBe(403);
 }finally{await h.db.close();}
});

test('native technician review saves proofs, creates and reassigns roster atomically',async()=>{
 const {shared,key}=require('../integration/platform-fixture.cjs');
 const token='fixture-tech-review-token-only-1234567',sent=[];
 const h=await businessFixture({
  renderTechnicianReviewNotice:text=>({type:'text',text}),
  lineProvider:async(url,options)=>{
   expect(url).toBe('https://api.line.me/v2/bot/message/push');
   expect(options.headers.Authorization).toBe('Bearer '+token);
   sent.push({payload:JSON.parse(options.body),eventId:options.headers['X-Line-Retry-Key']});
   return Response.json({accepted:true});
  },
 });
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  const tech=read('20261204161000_technician_line_portal.sql');
  await h.db.exec(tech.slice(tech.indexOf('create table platform_private.technician_routes'),
    tech.indexOf('alter table platform_private.technician_routes enable')));
  const credential=tech.indexOf('create function public.platform_technician_credentials(');
  await h.db.exec(tech.slice(credential,tech.indexOf('$fn$;',credential)+5));
  const active=read('20261204201000_merchant_technician_feature_grant.sql');
  const authority=active.indexOf('create or replace function platform_private.technician_tenant(');
  await h.db.exec(active.slice(authority,active.indexOf('$fn$;',authority)+5));
  await h.db.exec('grant select on platform_private.technician_routes to service_role');
  const begin=active.indexOf('create or replace function public.platform_technician_admin(');
  await h.db.exec(active.slice(begin,active.indexOf('$fn$;',begin)+5));
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164340_root_native_technician_review_write.sql','20261205164380_root_native_roster_profile.sql']){
    await h.db.exec(read(file));
  }
  await h.db.exec("ALTER TABLE platform_private.technician_vacations ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'legacy'");
  const shift=tech.indexOf('function platform_private.technician_shift_contains(');
  await h.db.exec('create or replace '+tech.slice(shift,tech.indexOf('$fn$;',shift)+5));
  const availSql=read('20261205145000_technician_admin_leave_lock.sql');
  for(const name of ['technician_availability_state','technician_availability_write_by_authority','technician_availability_edit_dates']){
    const at=availSql.indexOf('function platform_private.'+name+'(');
    await h.db.exec('create or replace '+availSql.slice(at,availSql.indexOf('$fn$;',at)+5));
  }
  await h.db.exec(read('20261205164547_admin_technician_initial_availability.sql').split('DO $patch$')[0]);
  // This fixture installs the native review RPC, not the other native availability routes.
  const nativePairing=read('20261205164548_root_admin_technician_initial_availability.sql').split('-- Native review pairing transaction.')[1];
  await h.db.exec(nativePairing);
  const lifecycle=read('20261204200000_technician_roster_lifecycle.sql');
  const lifecycleStart=lifecycle.indexOf('create function public.platform_technician_roster_lifecycle(');
  await h.db.exec(lifecycle.slice(lifecycleStart,lifecycle.indexOf('$fn$;',lifecycleStart)+5)
    .replace(' perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));',
     " perform platform_private.require_operator_action(p_actor,p_tenant_id,p_issued_at,'booking.roster');\n perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));"));
  for(const file of ['20261205164320_root_native_technician_review_read.sql',
    '20261205164330_root_native_technician_roster_lifecycle.sql','20261205164544_technician_removal_unsettled_guard.sql',
    '20261205164545_require_suspended_technician_entrance.sql','20261205164549_technician_review_archive.sql']){
    await h.db.exec(read(file));
  }
  const first=await h.approve('U'+'2'.repeat(32),'test-root-real-tech-review');
  const other=await h.approve('U'+'2'.repeat(32),'test-root-other-tech-review');
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`alter table ${schema}.booking_technicians add column if not exists removed_at timestamptz,
      add column if not exists gender text default 'unspecified', add column if not exists allowed_service_ids uuid[];
   alter table ${schema}.booking_settings add column if not exists primary_technician_id uuid;
   alter table ${schema}.bookings add column if not exists party_size int default 1,
      add column if not exists start_at timestamp, add column if not exists end_at timestamp;
   create table if not exists ${schema}.booking_participant_reservations
      (booking_id uuid,technician_id uuid,is_active boolean,start_at timestamp,end_at timestamp);
   alter table ${schema}.booking_services add column if not exists deleted_at timestamptz;
   insert into ${schema}.booking_service_types(name) values('配對測試項目');`);
  const service=(await h.db.query(`insert into ${schema}.booking_services(title,duration_minutes,price_amount,
    counts_toward_membership,is_active,created_by,service_type)
    values('技師審核測試項目',60,900,true,true,'fixture','配對測試項目') returning id`)).rows[0].id;
  const {sealCredentials}=await shared('platform-crypto.mjs'),{technicianCredentialScope}=await shared('technician-handler.mjs');
  const envelope=await sealCredentials(technicianCredentialScope(first.id),{channelAccessToken:token},key);
  await h.db.query(`insert into platform_private.technician_routes(tenant_id,messaging_channel_id,envelope,bot_user_id,config)
    values($1,'2010123456',$3,$2,'{"enabled":true,"revision":5,"loginChannelId":"2010787602",
    "messagingChannelId":"2010123456","identityRevision":5}')`,[first.id,'U'+'3'.repeat(32),envelope]);
  const app=async(number,tenant=first.id,proof=5)=>(await h.db.query(`insert into platform_private.technician_applications
    (tenant_id,login_channel_id,line_user_id,display_name,proof_channel_id,proof_revision)
    values($1,'2010787602',$2,'核准測試','2010123456',$3) returning id`,[tenant,'U'+number.repeat(32),proof])).rows[0].id;
  const primary=await app('6'),next=await app('7'),stale=await app('8',first.id,4),outside=await app('9',other.id);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const args={business,surface,workbenchSession:exchanged.body.data.session};
  const call=(action,payload={})=>h.call({...args,action,...payload});
  const editor={name:'原審核技師',gender:'female',sortOrder:1,allowedServiceIds:[service]};
  const approval={applicationId:primary,status:'approved',expectedVersion:1,requestId:crypto.randomUUID(),roster:editor};
  const fail=await call('platform.technician.review',{...approval,roster:{...editor,allowedServiceIds:[crypto.randomUUID()]}});
  expect(fail.body.error.code).toBe('INVALID_TECHNICIAN_SERVICES');
  expect((await h.db.query('select status,version from platform_private.technician_applications where id=$1',[primary])).rows)
    .toEqual([{status:'pending',version:1}]);
  expect((await call('platform.technician.review',{...approval,applicationId:stale})).status).toBe(409);
  expect((await call('platform.technician.review',{...approval,applicationId:outside})).status).toBe(404);
  const saved=await call('platform.technician.review',approval);
  expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  const technicianId=saved.body.data.createdTechnicianId;
  expect(technicianId).toMatch(/^[0-9a-f-]{36}$/);
  expect(saved.body.data).not.toHaveProperty('notification');
  expect(saved.body.data.notificationStatus,h.rpc.lastError?.message||'').toBe('accepted');
  expect(JSON.stringify(saved)).not.toMatch(new RegExp(token+'|U'+'6'.repeat(32)));
  expect(sent).toEqual([{payload:expect.objectContaining({to:'U'+'6'.repeat(32)}),eventId:expect.stringMatching(/^[0-9a-f-]{36}$/)}]);
  expect((await call('platform.technician.review',approval)).body.data.createdTechnicianId).toBe(technicianId);
  expect(sent).toHaveLength(1);
  const original=(await h.db.query(`select to_char(updated_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as version
    from ${schema}.booking_technicians where id=$1`,[technicianId])).rows[0].version;
  const linked=await call('platform.technician.review',{applicationId:next,status:'approved',expectedVersion:1});
  expect(linked.status).toBe(200);
  expect(linked.body.data.notificationStatus).toBe('accepted');
  expect(sent.map(row=>row.payload.to)).toEqual(['U'+'6'.repeat(32),'U'+'7'.repeat(32)]);
  await h.db.query(`insert into platform_private.technician_schedules(tenant_id,technician_id,work_start_time,work_end_time)
    values($1,$2,'10:00','18:00')`,[first.id,technicianId]);
  const pairState=async()=>(await h.db.query(`select encode(sha256(convert_to(platform_private.technician_availability_state(t,$2,false)::text,'UTF8')),'hex') as hash,
    platform_private.technician_availability_state(t,$2,false) as snapshot from platform_private.tenants t where id=$1`,[first.id,technicianId])).rows[0];
  const previous=await pairState();
  const leave=(await h.db.query("select (timezone('Asia/Taipei',now())::date+7)::text as day")).rows[0].day;
  const update={technicianId,expectedUpdatedAt:original,applicantId:next,requestId:crypto.randomUUID(),
    ...editor,name:'重新分配技師',isActive:true,
    availability:{expectedVersion:previous.hash,workStartTime:'19:00',workEndTime:'02:00',vacationDates:[leave]}};
  expect((await call('platform.technician.roster.update',{...update,
    availability:{...update.availability,expectedVersion:'0'.repeat(64)}})).status).toBe(409);
  expect(await pairState()).toEqual(previous);
  expect((await call('platform.technician.roster.update',{...update,
    availability:{...update.availability,vacationDates:['2026-02-30']}})).status).toBe(400);
  expect(await pairState()).toEqual(previous);
  const updated=await call('platform.technician.roster.update',update);
  expect(updated.status,JSON.stringify(updated.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(updated.body.data.technician.name).toBe('重新分配技師');
  expect((await pairState()).snapshot).toMatchObject({
    schedule:{workStartTime:'19:00',workEndTime:'02:00'},
    vacations:[{startDate:leave,endDate:leave,source:'admin'}],
  });
  expect((await h.db.query('select count(*)::int n from platform_private.technician_schedules where technician_id=$1 and archived_at is not null',
    [technicianId])).rows[0].n).toBe(1);
  expect(await call('platform.technician.roster.update',update)).toEqual(updated);
  expect((await call('platform.technician.roster.update',{...update,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('platform.technician.roster.create',{...editor,applicantId:next,isActive:true,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.db.query('select id,technician_id,reviewed_by from platform_private.technician_applications where id in ($1,$2)',[primary,next])).rows)
   .toEqual(expect.arrayContaining([{id:primary,technician_id:null,reviewed_by:h.root},{id:next,technician_id:technicianId,reviewed_by:h.root}]));
  const manual={technicianId,expectedUpdatedAt:updated.body.data.technician.updatedAt,
    ...editor,name:'保留分配改名',isActive:true,requestId:crypto.randomUUID()};
  const profile=await call('admin.booking.resources.technician.save',manual);
  expect(profile.status,JSON.stringify(profile.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(profile.body.data.technician).toMatchObject({technicianId,name:manual.name,isActive:true});
  expect((await call('admin.booking.resources.technician.save',{...manual,requestId:crypto.randomUUID()})).status).toBe(409);
  const disabled=await call('admin.booking.resources.technician.save',{technicianId,
    expectedUpdatedAt:profile.body.data.technician.updatedAt,isActive:false,lifecycleOnly:true});
  expect(disabled.status).toBe(200);
  expect(disabled.body.data.technician).toMatchObject({technicianId,name:manual.name,isActive:false,allowedServiceIds:[service]});
  expect((await h.db.query('select technician_id from platform_private.technician_applications where id=$1',[next])).rows)
    .toEqual([{technician_id:technicianId}]);
  expect((await call('platform.technician.review',{...approval,business:other.slug})).status).toBe(401);
  // Move the independent archive scenarios to a fresh rate-limit window.
  await h.db.exec('TRUNCATE public.api_rate_limits');
  // Both stopped card shapes use the native selected-merchant API.
  const listReview=async()=>{
    const result=await call('platform.technician.get',{includeReviewServices:true});
    expect(result.status,JSON.stringify(result.body)).toBe(200);
    return result.body.data;
  };
  const row=(await listReview()).applications.find(x=>x.id===primary);
  const alone={applicationId:primary,expectedVersion:row.version,status:'archived'};
  expect((await call('platform.technician.review',alone)).body.error.code).toBe('TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED');
  expect((await call('platform.technician.review',{...alone,status:'suspended'})).status).toBe(200);
  expect((await call('platform.technician.review',alone)).body.error.code).toBe('PLATFORM_CONFLICT');
  const fresh={...alone,expectedVersion:row.version+1};
  expect((await call('platform.technician.review',{...fresh,business:other.slug})).status).toBe(401);
  const archived=await call('platform.technician.review',fresh);
  expect(archived.body.data).toEqual({applicationId:primary,archived:true});
  expect(await call('platform.technician.review',fresh)).toEqual(archived);
  const remaining=await listReview();
  expect(remaining.applications.some(x=>x.id===primary)).toBe(false);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const selected=remaining.applications.find(x=>x.id===next);
  const roster=remaining.technicians.find(x=>x.id===technicianId);
  const remove={technicianId,expectedApplicationId:next,expectedUpdatedAt:roster.updatedAt,requestId:crypto.randomUUID()};
  const removeAction='platform.technician.roster.remove-review';
  expect((await call(removeAction,remove)).body.error.code).toBe('TECHNICIAN_ENTRANCE_MUST_BE_SUSPENDED');
  expect((await call('platform.technician.review',{applicationId:next,expectedVersion:selected.version,status:'suspended'})).status).toBe(200);
  expect((await call('platform.technician.review',{applicationId:next,expectedVersion:selected.version+1,status:'archived'})).body.error.code).toBe('PLATFORM_CONFLICT');
  const removed=await call(removeAction,remove);
  expect(removed.status,JSON.stringify(removed.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(removed.body.data).toMatchObject({removed:true,unlinked:true,technicianId});
  expect(await call(removeAction,remove)).toEqual(removed);
  expect((await call('platform.technician.roster.remove',remove)).body.error.code).toBe('PLATFORM_CONFLICT');
  const afterRemoval=await listReview();
  expect(afterRemoval.applications.some(x=>x.id===next)).toBe(false);
  expect(afterRemoval.technicians.some(x=>x.id===technicianId)).toBe(false);
  expect((await h.db.query(`select status,reapply_allowed from platform_private.technician_applications
    where id in ($1,$2) and review_archived_at is not null`,[primary,next])).rows)
    .toEqual([{status:'suspended',reapply_allowed:false},{status:'suspended',reapply_allowed:false}]);
  expect(sent).toHaveLength(2);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('platform.technician.review',approval)).status).toBe(403);
 }finally{await h.db.close();}
});

test('platform merchant card and both original settings pages use separate native handoffs',async({page})=>{
 test.setTimeout(45000);
 const business='original-merchant-links',adminToken='d'.repeat(64),deskToken='f'.repeat(64),login='fixture-platform-login';
 const org={id:'11111111-1111-4111-8111-111111111111',slug:business,name:'原商家入口測試',
  ownerLineUserId:'U'+'2'.repeat(32),features:{membership:true,booking:true,technician:false,frontdesk:false},
  status:'active',expired:false,onboarding:{adminReady:true}};
 const opened=[],exchanged=[];
 let closedEventLimit=2,eventLimitVersion='2026-12-08T12:00:00Z';
 let parkedEvent=null, existingOfferDraft=null, parkedActivityUi=null, existingActivityUiDraft=null, parkedFixedUi=null, existingFixedUiDraft=null, fixedUiCopy=null;
 const existingFixedUi={fixedTicketId:'FT-existing-fixture',title:'原本的固定票券',description:'原本說明',usageMethod:'出示使用',usageInstructions:'限活動期間',
  scheduleType:'weekly',scheduleWeekday:4,expiryMode:'month_end',status:'draft',notifyLine:true,calendarEnabled:true,
  pendingActivation:true,existingDefinition:true,hasPendingDefinition:false,updatedAt:'2026-12-08T09:00:00Z'};
 const existingActivityUi={calendarItemId:'CAL-existing-fixture',title:'原本的會員活動',startsOn:'2099-12-20',itemType:'event',status:'draft',
  pendingActivation:true,existingDefinition:true,hasPendingDefinition:false,updatedAt:'2026-12-08T10:00:00Z'};
 const existingOffer={eventTicketId:'EVT-legacy',title:'既有活動票券',description:'原設定',usageMethod:'出示使用',
  usageInstructions:'限活動期間。',ticketType:'coupon',status:'draft',updatedAt:'2026-12-08T11:00:00Z',
  pendingActivation:true,hasPendingDefinition:false,existingDefinition:true,pendingCalendarEnabled:true,startsOn:'2099-12-21'};
 let visibility='eligible_only',visibilityVersion='2026-12-08T12:00:00Z',visibilityConflict=false;
 let siteTitle='原本的頁面抬頭',siteVersion=1,lineLiff='2010777777-originalMember',preset=null,displayVisibility={},technicianRevision=3,technicianLiff='2010787602-nativeTech';
 await page.setViewportSize({width:390,height:860});
 await page.route(/\/(?:config\/)?config\.json(?:\?|$)/,r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
  platformLiffId:'2012065297-root',merchantApprovalVersion:2,
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:async()=>{if(location.pathname!=="/platform/")throw Error("unexpected merchant LINE");},'+
  'isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'+JSON.stringify(login)+'};'
 }));
 await page.route('https://cdn.jsdelivr.net/**',r=>r.fulfill({contentType:'text/javascript',body:''}));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();
  const respond=(status,json)=>r.fulfill({status,headers:{'Access-Control-Allow-Origin':base},json});
  const ok=data=>respond(200,{ok:true,data});
  if(b.action==='platform.bootstrap')return ok({
   tenants:[org],applications:[],features:{membership:'會員卡',booking:'預約',technician:'技師',frontdesk:'櫃檯設定'},
   profile:{displayName:'測試總管理員'},canManageSharedFrontdesk:true,
  });
  if(b.action==='platform.qualification.list')return ok({qualifications:[]});
  if(b.action==='platform.root.merchant-workbench.open'){
   expect(b).toMatchObject({business,idToken:login});
   expect(['admin','frontdesk']).toContain(b.surface);opened.push(b.surface);
   return ok({business,surface:b.surface,handoff:(b.surface==='admin'?'a':'c').repeat(64),expiresAt:new Date(Date.now()+60000).toISOString()});
  }
  if(b.action==='platform.root.merchant-workbench.exchange'){
   expect(b).toMatchObject({business,handoff:(b.surface==='admin'?'a':'c').repeat(64)});
   expect(b).not.toHaveProperty('idToken');exchanged.push(b.surface);
   return ok({business,surface:b.surface,session:b.surface==='admin'?adminToken:deskToken,
    sessionExpiresAt:new Date(Date.now()+120000).toISOString()});
  }
  if(b.action==='platform.business.public')return ok({business,name:org.name,features:org.features});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.workbenchSession){
   expect(b).toMatchObject({business,workbenchSession:b.surface==='admin'?adminToken:deskToken});
   expect(b).not.toHaveProperty('idToken');
   if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:business,name:org.name},
    features:org.features,configurableFeatures:{events:true,eventDefinitions:true,activityDefinitions:true},profile:{displayName:'測試總管理員'},role:'總管理員',memberPage:{page:1,pageSize:100,total:0,totalPages:1},
    entitlements:{},stats:{},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
   if(b.action==='admin.event-ticket.settings.get'||b.action==='admin.event-ticket.settings.save'){
    if(b.action.endsWith('.save')){
     expect(b.expectedUpdatedAt).toBe(eventLimitVersion);
     closedEventLimit=b.maxTicketsPerDay;eventLimitVersion='2026-12-08T12:01:00Z';
    }
    return ok({maxTicketsPerDay:closedEventLimit,updatedAt:eventLimitVersion,pendingActivation:true});
   }
   if(b.action==='admin.ticket-visibility.get'||b.action==='admin.ticket-visibility.save'){
    if(b.action.endsWith('.save')){
     expect(b.expectedUpdatedAt).toBe(visibilityVersion);
     visibility=b.visibilityPolicy;visibilityVersion='2026-12-08T12:02:00Z';visibilityConflict=false;
    }
    return ok({visibilityPolicy:visibility,updatedAt:visibilityVersion,pendingActivation:true,draftConflict:visibilityConflict});
   }
   if(b.action==='admin.event-tickets.list')return ok({eventTickets:[existingOfferDraft||existingOffer,...(parkedEvent?[parkedEvent]:[])],pendingActivation:true});
   if(b.action==='admin.event-tickets.save'){
    expect(b.requestId).toMatch(/^[a-f0-9-]{36}$/);
    expect(b.draftOnly).toBe(true);
    if(b.eventTicket.eventTicketId===existingOffer.eventTicketId){
     expect(b.expectedUpdatedAt).toBe(existingOffer.updatedAt);
     expect(b.calendarEnabled).toBe(false);
     existingOfferDraft={...b.eventTicket,updatedAt:'2026-12-08T12:03:00Z',pendingActivation:true,
      existingDefinition:true,hasPendingDefinition:true};
     return ok({eventTicket:existingOfferDraft,pendingActivation:true});
    }
    expect(b.calendarEnabled).toBe(true);
    parkedEvent={...b.eventTicket,pendingCalendarEnabled:true,eventTicketId:'EVT-parked',updatedAt:'2026-12-08T12:02:01Z',pendingActivation:true,hasPendingDefinition:true};
    return ok({eventTicket:parkedEvent,pendingActivation:true});
   }
   if(b.action==='admin.event-tickets.delete'){
    if(b.eventTicketId===existingOffer.eventTicketId){
     expect(b).toMatchObject({expectedUpdatedAt:existingOfferDraft.updatedAt,draftOnly:true});
     existingOfferDraft=null;
     return ok({deleted:true,draftOnly:true,restoredExisting:true});
    }
    expect(b).toMatchObject({eventTicketId:parkedEvent.eventTicketId,expectedUpdatedAt:parkedEvent.updatedAt,draftOnly:true});
    parkedEvent=null;
    return ok({deleted:true,draftOnly:true});
   }
   if(b.action==='admin.calendar-items.list')return ok({pendingActivation:true,calendarItems:[existingActivityUiDraft||existingActivityUi,...(parkedActivityUi?[parkedActivityUi]:[])],bookingServices:[]});
   if(b.action==='admin.calendar-items.save'){
    expect(b.draftOnly).toBe(true);
    expect(b.calendarItem.itemType).toBe('event');
    if(b.calendarItem.calendarItemId===existingActivityUi.calendarItemId){
     expect(b.expectedUpdatedAt).toBe(existingActivityUi.updatedAt);
     existingActivityUiDraft={...b.calendarItem,existingDefinition:true,hasPendingDefinition:true,pendingActivation:true,updatedAt:'2026-12-08T12:05:00Z'};
     return ok({calendarItem:existingActivityUiDraft,pendingActivation:true});
    }
    parkedActivityUi={...b.calendarItem,calendarItemId:'CAL-DRAFT-fixture',pendingActivation:true,hasPendingDefinition:true,updatedAt:'2026-12-08T12:04:00Z'};
    return ok({calendarItem:parkedActivityUi,pendingActivation:true});
   }
   if(b.action==='admin.calendar-items.delete'){
    if(b.calendarItemId===existingActivityUi.calendarItemId){
     expect(b).toMatchObject({expectedUpdatedAt:existingActivityUiDraft.updatedAt,draftOnly:true});
     existingActivityUiDraft=null;
     return ok({deleted:true,draftOnly:true,restoredExisting:true});
    }
    expect(b).toMatchObject({calendarItemId:parkedActivityUi.calendarItemId,expectedUpdatedAt:parkedActivityUi.updatedAt,draftOnly:true});
    parkedActivityUi=null;
    return ok({deleted:true,draftOnly:true});
   }
   const fixedRows=()=>[existingFixedUiDraft||existingFixedUi,...(parkedFixedUi?[parkedFixedUi]:[]),...(fixedUiCopy?[fixedUiCopy]:[])];
   if(b.action==='admin.settings.copy'){
    expect(b).toMatchObject({kind:'fixed',draftOnly:true,expectedUpdatedAt:existingFixedUi.updatedAt,
      sourceId:existingFixedUi.fixedTicketId,title:'未開通固定券複本'});
    expect(b.requestId).toMatch(/^COPY-[a-f0-9-]{36}$/);
    fixedUiCopy={...existingFixedUi,title:b.title,fixedTicketId:'FT-DRAFT-copy-fixture',existingDefinition:false,
      hasPendingDefinition:true,calendarEnabled:false,notifyLine:false,updatedAt:'2026-12-08T12:10:00Z'};
    return ok({kind:'fixed',publicId:fixedUiCopy.fixedTicketId,status:'draft',pendingActivation:true});
   }
   if(b.action==='admin.fixed-tickets.list')return ok({pendingActivation:true,templates:fixedRows()});
   if(b.action==='admin.fixed-tickets.save'){
    expect(b.draftOnly).toBe(true);
    if(b.template.fixedTicketId===existingFixedUi.fixedTicketId){
     expect(b.expectedUpdatedAt).toBe(existingFixedUi.updatedAt);
     existingFixedUiDraft={...b.template,existingDefinition:true,hasPendingDefinition:true,pendingActivation:true,updatedAt:'2026-12-08T12:06:30Z'};
     return ok({template:existingFixedUiDraft,templates:fixedRows(),pendingActivation:true,run:null});
    }
    expect(b.template).toMatchObject({title:'尚未開通先存生日券',scheduleType:'birthday_month',notifyLine:true});
    parkedFixedUi={...b.template,fixedTicketId:'FT-DRAFT-fixture',pendingActivation:true,hasPendingDefinition:true,updatedAt:'2026-12-08T12:06:00Z'};
    return ok({template:parkedFixedUi,templates:fixedRows(),pendingActivation:true,run:null});
   }
   if(b.action==='admin.fixed-tickets.delete'){
    expect(b).toMatchObject({fixedTicketId:existingFixedUi.fixedTicketId,expectedUpdatedAt:existingFixedUiDraft.updatedAt,draftOnly:true});
    existingFixedUiDraft=null;
    return ok({templates:fixedRows(),deleted:true,restoredExisting:true,draftOnly:true,pendingActivation:true});
   }
   if(b.action==='admin.fixed-tickets.run')throw Error('Closed settings must not run the issuer');
   if(b.action==='admin.grant-message-presets.list')return ok({messagePresets:preset?[preset]:[]});
   if(b.action==='admin.grant-message-presets.save'){
    expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
    preset={...b.messagePreset,presetId:'FIXTURE-GRANT',updatedAt:'2026-12-07T10:03:00Z'};
    return ok({messagePresets:[preset],messagePreset:preset});
   }
   if(b.action==='platform.client-display.get'||b.action==='platform.title.save'){
    if(b.action==='platform.title.save'){
     expect(b.expectedVersion).toBe(siteVersion);expect(b.surface).toBe('admin');
     expect(b.versionVisibility).toEqual({calendar:false});siteVersion++;siteTitle=b.title;displayVisibility={...displayVisibility,...b.versionVisibility};
    }
    return ok({authorization:'platform-root',permissions:{clientPageTitle:true},
     tenant:{...org,siteTitle,version:siteVersion,clientVersionVisibility:displayVisibility,clientVersionFeatures:['membership','points','events','calendar','booking']}});
   }
   if(b.action==='platform.technician.get'||b.action==='platform.technician.settings.save'){
    expect(b.surface).toBe('admin');expect(b.includeReviewServices).toBeUndefined();
    if(b.action.endsWith('.save')){
     expect(b.expectedVersion).toBe(technicianRevision);technicianRevision++;technicianLiff=b.settings.liffId;
    }
    return ok({business,version:technicianRevision,pendingActivation:true,canEditSettings:true,
     technician:{enabled:true,liffId:technicianLiff,loginChannelId:'2010787602',messagingChannelId:'2010123456',
      oaId:'@fixtureTech',hasChannelAccessToken:true}});
   }
   if(b.action==='platform.native-line.get'||b.action==='platform.line.save'){
    if(b.action==='platform.line.save'){
     expect(b.expectedVersion).toBe(siteVersion);expect(b.feature).toBe('membership');
     siteVersion++;lineLiff=b.line.memberLiffId;
    }
    return ok({authorization:'platform-root',permissions:{memberLineSettings:true},
     tenant:{...org,version:siteVersion,line:{},configurableLineFeatures:['membership','calendar'],
      moduleLine:{membership:{line:{memberChannelId:'2010777777',memberLiffId:lineLiff}},calendar:{line:{}}}}});
   }
   if(b.action==='platform.frontdesk.access')return ok({authorization:'platform-root',settingsOnly:true,tenant:org});
   const offeredShares=[{sourceTenantId:'12345678-1234-4234-8234-123456789abc',sourceName:'已授權測試商家',oaId:'@fixtureDonor'}];
   if(b.action==='platform.frontdesk.get')return ok({version:1,pendingActivation:true,canPreconfigureLine:true,
    frontdesk:{pageTitle:'原櫃檯設定'},notificationSource:{mode:'custom',defaultAvailable:true,offeredShares},staff:[]});
   if(b.action==='platform.frontdesk.settings.save'){
    expect(b.settings).toMatchObject({loginChannelId:'2010787602',liffId:'2010787602-presetDesk',enabled:true});
    expect(b.channelAccessToken).toBe('');
    if(b.expectedVersion===1)expect(b.settings.notificationSource).toBe('default');
    else expect(b.settings).toMatchObject({notificationSource:'borrowed',sourceTenantId:offeredShares[0].sourceTenantId});
    return ok({version:b.expectedVersion+1,pendingActivation:true,canPreconfigureLine:true,
     frontdesk:{pageTitle:'原櫃檯設定',liffId:b.settings.liffId,loginChannelId:b.settings.loginChannelId,hasPendingLine:true},
     notificationSource:{mode:b.settings.notificationSource,borrowedSourceTenantId:b.settings.sourceTenantId,defaultAvailable:true,offeredShares},staff:[]});
   }
   if(b.action==='platform.frontdesk.settings.discard'){
    expect(b.expectedVersion).toBe(3);
    return ok({version:4,pendingActivation:true,canPreconfigureLine:true,
     frontdesk:{pageTitle:'原櫃檯設定',hasPendingLine:false},notificationSource:{mode:'custom',defaultAvailable:true,offeredShares},staff:[]});
   }
   if(b.action==='platform.frontdesk.shared-ops.get')throw Error('Closed settings must not load operational consent');
   if(b.action==='platform.frontdesk.shared-ops.source.get')return ok({version:1,canManage:true,
    sourceReady:true,sourceName:'指定來源測試商家',isSource:false,active:false,selected:false,pendingActivation:true,displayNameVersion:0});
   if(b.action==='platform.frontdesk.shared-ops.source.save'){
    expect(b).toMatchObject({enabled:true,sourceVersion:1,displayNameVersion:0,displayName:'預存共用名稱'});
    return ok({version:1,canManage:true,sourceReady:true,sourceName:'指定來源測試商家',isSource:false,
     active:false,selected:true,pendingActivation:true,hasPendingSource:true,displayNameVersion:1,displayName:b.displayName});
   }
  }
  return ok({});
 });
 await page.goto(base+'/platform/');
 const card=page.locator('.tenant-card').filter({hasText:org.name});
 await expect(card).toBeVisible();
 await expect(card.getByRole('link',{name:'櫃檯設定',exact:true})).toBeVisible();
 await card.getByRole('link',{name:'管理商家',exact:true}).click();
 await expect(page).toHaveURL(new RegExp('/admin/\\?business='+business+'&platformWorkbench=1$'));
 await expect(page.getByRole('heading',{name:'管理工作台',exact:true})).toBeVisible();
 await expect(page.locator('#roleLabel')).toHaveText('總管理員');
 await expect(page.locator('#platformMerchantViewLink')).toHaveCount(0);
 // Jasper's 12/22 rule supersedes the old root-only hidden-tab expectation.
 // Keep ordinary roles/feature activation and separate handoff assertions intact.
 await expect(page.locator('#calendarTab')).toBeVisible();
 await expect(page.locator('#calendarTab')).toContainText('未啟用');
 await expect(page.locator('#eventsTab')).toBeVisible();
 await expect(page.locator('#eventsTab')).toContainText('未啟用');
 await page.locator('#clientPageTitleTab').click();
 await expect(page.locator('[data-version-feature="membership"]')).toBeVisible();
 await expect(page.locator('[data-version-feature="calendar"]')).toBeVisible();
 await expect(page.locator('[data-version-feature="calendar"]').locator('..')).toContainText('未啟用');
 await page.locator('#lineSettingsTab').click();
 await expect(page.locator('#businessLineFeatureTab-membership')).toBeVisible();
 await expect(page.locator('#businessLineFeatureTab-calendar')).toBeVisible();
 await expect(page.locator('#businessLineFeatureTab-calendar')).toContainText('未啟用');
 await expect(page.locator('#businessLineFeatureTab-technician')).toBeVisible();
 await expect(page.locator('#businessLineFeatureTab-technician')).toContainText('未啟用');
 await expect(page.getByRole('button',{name:'返回總管理端',exact:true})).toHaveCount(1);
 await page.goto(base+'/platform/');
 await card.getByRole('link',{name:'未開通功能預先設定',exact:true}).click();
 await expect(page).toHaveURL(/platformWorkbench=1&prepareFeatures=1$/);
 await page.getByRole('tab',{name:'會員活動（未啟用）'}).click();
 await expect(page.locator('#adminCalendarGrid')).toBeHidden();
 await page.getByRole('button',{name:'＋ 新增會員活動'}).click();
 await page.locator('#calendarItemTitle').fill('尚未開通先存會員活動');
 await page.locator('#calendarItemStatus').selectOption('draft');
 await page.locator('#saveCalendarItemButton').click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('已預存會員活動');
 await page.locator('#calendarEditorModal .editor-modal-close').click();
 await page.getByRole('button',{name:/尚未開通先存會員活動/}).click();
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'捨棄預存活動'}).click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('已捨棄預存會員活動');
 await page.locator('#calendarEditorModal .editor-modal-close').click();
 expect(parkedActivityUi).toBeNull();
 await page.getByRole('button',{name:/原本的會員活動/}).click();
 await expect(page.locator('#deleteCalendarItemButton')).toBeDisabled();
 await page.locator('#calendarItemTitle').fill('原本會員活動的預存修改');
 await page.locator('#saveCalendarItemButton').click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('已預存會員活動');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'撤回預存修改'}).click();
 await expect(page.locator('#calendarItemFormMessage')).toContainText('原會員活動未變更');
 await expect(page.locator('#calendarItemTitle')).toHaveValue(existingActivityUi.title);
 await page.locator('#calendarEditorModal .editor-modal-close').click();
 await page.getByRole('tab',{name:'活動票券（未啟用）'}).click();
 const globalLimit=page.locator('#eventTicketGlobalUsageSettings');
 await expect(globalLimit.getByLabel('每日最多使用活動票券數')).toHaveValue('2');
 await expect(page.locator('#eventTicketCalendarWorkspace')).toBeHidden();
 await expect(page.locator('#newEventTicketButton')).toBeVisible();
 await page.locator('#newEventTicketButton').click();
 await expect(page.locator('#eventTicketType option[value="fixed"]')).toHaveJSProperty('disabled',false);
 await page.locator('#eventTicketType').selectOption('fixed');
 await page.locator('#eventTicketTitle').fill('尚未開通先存生日券');
 await page.locator('#eventTicketDescription').fill('預存生日票券');
 await page.locator('#eventTicketUsageMethod').fill('出示使用');
 await page.locator('#eventTicketUsageInstructions').fill('限活動期間');
 await page.locator('#eventTicketStatus').selectOption('draft');
 await page.locator('#fixedTicketScheduleType').selectOption('birthday_month');
 await expect(page.locator('#fixedTicketRunButton')).toBeHidden();
 const fixedCalendarControl=page.locator('#fixedTicketCalendarEnabled');
 await expect(fixedCalendarControl).toBeVisible();
 await fixedCalendarControl.check();
 await expect(page.locator('#fixedTicketCalendarSummary')).toContainText('開通後');
 await page.locator('#saveEventTicketButton').click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已預存固定票券');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await expect(page.locator('#eventTicketListItems')).toContainText('尚未開通先存生日券');
 expect(parkedFixedUi.calendarEnabled).toBe(true);
 await page.getByRole('button',{name:/尚未開通先存生日券/}).click();
 await expect(fixedCalendarControl).toBeChecked();
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.getByRole('button',{name:/原本的固定票券/}).click();
 await expect(fixedCalendarControl).toBeChecked();
 await fixedCalendarControl.uncheck();
 await expect(page.locator('#deleteEventTicketButton')).toBeHidden();
 await page.locator('#eventTicketTitle').fill('原本固定票券的預存修改');
 await page.locator('#saveEventTicketButton').click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已預存固定票券');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'撤回預存修改'}).click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('原固定票券設定未變更');
 await expect(page.locator('#eventTicketTitle')).toHaveValue(existingFixedUi.title);
 await expect(fixedCalendarControl).toBeChecked();
 await expect(page.locator('#copySettings-event')).toBeVisible();
 await page.locator('#copySettings-event').click();
 await page.getByLabel('複本名稱').fill('未開通固定券複本');
 await page.getByRole('button',{name:'建立草稿複本'}).click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已預存票券複本');
 await expect(page.locator('#eventTicketTitle')).toHaveValue('未開通固定券複本');
 await expect(fixedCalendarControl).not.toBeChecked();
 await expect(page.locator('#fixedTicketNotifyLine')).not.toBeChecked();
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await page.locator('#newEventTicketButton').click();
 await page.locator('#eventTicketTitle').fill('未開通也能預存活動票券');
 await page.locator('#eventTicketDescription').fill('預存，不先顯示給會員。');
 await page.locator('#eventTicketUsageMethod').fill('出示使用');
 await page.locator('#eventTicketUsageInstructions').fill('限活動期間。');
 await page.locator('#eventTicketStatus').selectOption('draft');
 await page.locator('#eventTicketStartsOn').fill('2099-12-20');
 await expect(page.locator('#eventTicketAddToCalendar')).toBeVisible();
 await page.locator('#eventTicketAddToCalendar').check();
 await page.locator('#saveEventTicketButton').click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已預存活動票券，開通前不會對會員開放');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await expect(page.locator('#eventTicketListItems')).toContainText('未開通也能預存活動票券');
 await page.locator('#eventTicketListItems [data-event-ticket-id="EVT-parked"]').click();
 page.once('dialog',dialog=>dialog.accept());
 await page.locator('#deleteEventTicketButton').click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已捨棄預存活動票券');
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 expect(parkedEvent).toBeNull();
 await page.locator('#eventTicketListItems [data-event-ticket-id="EVT-legacy"]').click();
 await expect(page.locator('#deleteEventTicketButton')).toBeHidden();
 await page.locator('#eventTicketTitle').fill('既有活動票券預存修改');
 await expect(page.locator('#eventTicketAddToCalendar')).toBeChecked();
 await page.locator('#eventTicketAddToCalendar').uncheck();
 await page.locator('#saveEventTicketButton').click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('已預存活動票券');
 await expect(page.getByRole('button',{name:'撤回預存修改'})).toBeVisible();
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'撤回預存修改'}).click();
 await expect(page.locator('#eventTicketFormMessage')).toContainText('原票券設定未變更');
 await expect(page.locator('#eventTicketTitle')).toHaveValue(existingOffer.title);
 await page.locator('#eventTicketEditorModal .editor-modal-close').click();
 await globalLimit.getByLabel('每日最多使用活動票券數').fill('6');
 await globalLimit.getByRole('button',{name:'儲存活動票券使用設定'}).click();
 await expect(globalLimit.getByRole('status')).toContainText('已預存活動票券使用設定，開通後才套用');
 expect(closedEventLimit).toBe(6);
 const visibilityPanel=page.locator('#ticketVisibilitySettings');
 await expect(visibilityPanel).toBeVisible();
 await expect(visibilityPanel.getByLabel('會員端顯示方式')).toHaveValue('eligible_only');
 await expect(visibilityPanel.getByRole('button',{name:'儲存顯示規則'})).toBeDisabled();
 await visibilityPanel.getByLabel('會員端顯示方式').selectOption('higher_preview');
 await visibilityPanel.getByRole('button',{name:'儲存顯示規則'}).click();
 await expect(visibilityPanel.getByRole('status')).toContainText('已預存顯示規則，開通後才套用');
 expect(visibility).toBe('higher_preview');
 visibilityConflict=true;
 await visibilityPanel.getByRole('button',{name:'重新載入'}).click();
 await expect(visibilityPanel.locator('#ticketVisibilityChangeStatus')).toContainText('原設定已變更');
 await visibilityPanel.getByRole('button',{name:'儲存顯示規則'}).click();
 await expect(visibilityPanel.getByRole('status')).toContainText('已預存顯示規則，開通後才套用');
 expect(visibilityConflict).toBe(false);
 await page.locator('#membersTab').click();
 await page.getByRole('button',{name:'管理發放預設訊息'}).click();
 await page.locator('#messagePresetTitle').fill('原版預設訊息表單');
 await page.locator('#messagePresetBody').fill('驗證預設訊息，可保存不發送。');
 await page.locator('#saveMessagePresetButton').click();
 await expect.poll(()=>preset?.title).toBe('原版預設訊息表單');
 await page.locator('#closeMessagePresetModal').click();
 await page.locator('#clientPageTitleTab').click();
 const title=page.locator('#clientPageTitleInput');
 await expect(title).toHaveValue('原本的頁面抬頭');
 const closedCalendarVersion=page.locator('[data-version-feature="calendar"]');
 await expect(closedCalendarVersion).toBeVisible();
 await expect(closedCalendarVersion).toBeEnabled();
 await closedCalendarVersion.uncheck();
 await title.fill('從原工作台更新抬頭');
 await page.getByRole('button',{name:'儲存用戶端設定'}).click();
 await expect(page.locator('#clientPageTitleStatus')).toContainText('已儲存');
 await page.reload();
 await page.locator('#clientPageTitleTab').click();
 await expect(title).toHaveValue('從原工作台更新抬頭');
 await expect(closedCalendarVersion).not.toBeChecked();
 await page.locator('#lineSettingsTab').click();
 const memberLine=page.locator('#businessLine-membership');
 await expect(memberLine.locator('[name="memberLiffId"]')).toHaveValue('2010777777-originalMember');
 await expect(page.getByRole('button',{name:'傳送測試給我'})).toHaveCount(0);
 await memberLine.locator('[name="memberLiffId"]').fill('2010777777-editedMember');
 await memberLine.getByRole('button',{name:'儲存會員卡入口設定'}).click();
 await expect.poll(()=>lineLiff).toBe('2010777777-editedMember');
 await page.reload();
 await page.locator('#lineSettingsTab').click();
 await expect(memberLine.locator('[name="memberLiffId"]')).toHaveValue('2010777777-editedMember');
 await page.locator('#businessLineFeatureTab-calendar').click();
 const calendarLine=page.locator('#businessLineSection-calendar');
 await expect(calendarLine.locator('[name="calendarLiffId"]')).toBeEditable();
 await expect(calendarLine).toContainText('此功能尚未開通');
 await expect(calendarLine.locator('[data-feature-client]')).toHaveCount(0);
 await page.locator('#businessLineFeatureTab-technician').click();
 const technicianLine=page.locator('#businessLineSection-technician');
 await expect(technicianLine.locator('input[name=liffId]')).toHaveValue('2010787602-nativeTech');
 await expect(technicianLine).toContainText('開通預約與技師功能後才生效');
 await expect(technicianLine.locator('a[href*="liff.line.me"]')).toHaveCount(0);
 await technicianLine.locator('input[name=liffId]').fill('2010787602-nativeTechStaged');
 await technicianLine.getByRole('button',{name:'驗證並預存技師 LINE 設定'}).click();
 await expect(technicianLine.getByRole('status').first()).toContainText('已預存');
 await expect(technicianLine.locator('input[name=channelAccessToken]')).toHaveValue('');
 await page.setViewportSize({width:320,height:780});
 const scope=page.locator('#businessWorkspaceStatus .native-workbench-context');
 await expect(scope).toContainText(org.name);
 await expect(scope).toContainText('總管理員 · 管理商家');
 await expect(page.getByRole('button',{name:'返回總管理端',exact:true})).toBeVisible();
 expect(await scope.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
 await expect(page.locator('#businessWorkspaceStatus').getByRole('link',{name:'櫃檯設定',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'返回總管理端',exact:true}).click();
 await card.getByRole('link',{name:'櫃檯設定',exact:true}).click();
 await expect(page).toHaveURL(new RegExp('/admin/frontdesk-settings/\\?business='+business+'&platformWorkbench=1$'));
 await expect(page.getByLabel('櫃檯頁面抬頭')).toHaveValue('原櫃檯設定');
 const deskScope=page.locator('#frontdeskNativeContext');
 await expect(deskScope).toBeVisible();
 await expect(deskScope).toContainText(org.name);
 await expect(deskScope).toContainText('總管理員 · 櫃檯設定');
 await expect(deskScope).toContainText('未開通');
 expect(await deskScope.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
 await expect(page.locator('#frontdeskManageBusiness')).toHaveAttribute('href','/platform/?openWorkbench=admin&merchant='+business);

 await expect(page.getByRole('heading',{name:'櫃檯作業模式'})).toBeHidden();
 await page.getByRole('checkbox',{name:'使用共用入口與通知'}).check();
 await page.getByLabel('櫃檯商家顯示名稱').fill('預存共用名稱');
 await page.getByRole('button',{name:'預存共用通知選擇'}).click();
 await expect(page.getByText('已預存；開通預約與櫃檯後才套用。',{exact:true})).toBeVisible();
 await expect(page.getByRole('link',{name:'開啟來源商家的櫃檯入口'})).toBeHidden();
 const deskSource=page.locator('select[name=notificationSource]');
 await deskSource.selectOption('default');
 await expect(page.locator('input[name=channelAccessToken]')).toBeHidden();
 await page.locator('input[name=liffId]').fill('2010787602-presetDesk');
 await page.locator('input[name=liffId]').press('Tab');
 await expect(page.locator('input[name=loginChannelId]')).toHaveValue('2010787602');
 await page.getByRole('button',{name:'驗證並預存櫃檯 LINE 設定'}).click();
 await expect(page.getByText('已預存櫃檯設定，開通後才生效。',{exact:true})).toBeVisible();
 await expect(deskSource).toHaveValue('default');
 await expect(page.locator('input[name=liffId]')).toHaveValue('2010787602-presetDesk');
 await deskSource.selectOption({label:'商家共用：已授權測試商家（@fixtureDonor）'});
 await page.getByRole('button',{name:'驗證並預存櫃檯 LINE 設定'}).click();
 await expect(page.getByRole('button',{name:'驗證並預存櫃檯 LINE 設定'})).toBeEnabled();
 await expect(deskSource).toHaveValue('borrowed:12345678-1234-4234-8234-123456789abc');
 await page.getByRole('button',{name:'撤回預存 LINE 設定',exact:true}).click();
 await page.getByRole('button',{name:'保留預存設定',exact:true}).click();
 await expect(deskSource).toHaveValue('borrowed:12345678-1234-4234-8234-123456789abc');
 await page.getByRole('button',{name:'撤回預存 LINE 設定',exact:true}).click();
 await page.getByRole('button',{name:'確認撤回預存 LINE 設定',exact:true}).click();
 await expect(deskSource).toHaveValue('custom');
 await expect(page.getByLabel('櫃檯頁面抬頭')).toHaveValue('原櫃檯設定');
 await expect(page.locator('#platformMerchantViewLink')).toHaveCount(0);
 await page.locator('#frontdeskManageBusiness').click();
 await expect(page).toHaveURL(new RegExp('/admin/\\?business='+business+'&platformWorkbench=1$'));
 await expect(page.getByRole('heading',{name:'管理工作台',exact:true})).toBeVisible();
 expect(opened).toEqual(['admin','admin','frontdesk','admin']);
 expect(exchanged).toEqual(opened);
 await page.goto(base+'/platform/');
 await card.getByRole('link',{name:'櫃檯設定',exact:true}).click();
 await expect(page.getByLabel('櫃檯頁面抬頭')).toHaveValue('原櫃檯設定');
 expect(opened).toEqual(['admin','admin','frontdesk','admin','frontdesk']);
 expect(exchanged).toEqual(opened);
});

test('native display title settings use the original versioned form contract for the selected merchant',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164350_root_native_client_display.sql','20261205164501_root_preconfigure_client_display.sql']){
   await h.db.exec(read(file));
  }
  const first=await h.approve('U'+'2'.repeat(32),'test-root-original-display');
  const other=await h.approve('U'+'2'.repeat(32),'test-root-other-display');
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{calendar}','false') where id=$1",[first.id]);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({business,surface,workbenchSession:exchanged.body.data.session,action,...payload});
  const readback=await call('platform.client-display.get');
  expect(readback.status,JSON.stringify(readback.body)).toBe(200);
  expect(readback.body.data).toMatchObject({authorization:'platform-root',permissions:{clientPageTitle:true},tenant:{slug:business,siteTitle:null,status:'active',expired:false}});
  const data={expectedVersion:readback.body.data.tenant.version,requestId:crypto.randomUUID(),title:'原工作台的網頁抬頭',
    versionVisibility:{booking:false,calendar:false}};
  expect((await call('platform.title.save',{...data,business:other.slug})).status).toBe(401);
  expect((await call('platform.title.save',{...data,surface:'frontdesk'})).status).toBe(403);
  expect((await call('platform.title.save',{...data,versionVisibility:{unknown:true}})).status).toBe(400);
  const saved=await call('platform.title.save',data);
  expect(saved.status,JSON.stringify(saved.body)).toBe(200);
  expect(saved.body.data.tenant).toMatchObject({slug:business,version:data.expectedVersion+1,siteTitle:data.title,
    clientVersionVisibility:{booking:false,calendar:false},features:{calendar:false}});
  expect((await call('platform.title.save',data)).body.data).toEqual(saved.body.data);
  expect(saved.body.data.tenant.clientVersionFeatures).toContain('calendar');
  expect((await h.db.query('select features from platform_private.tenants where id=$1',[first.id])).rows[0].features.calendar).toBe(false);
  expect((await call('platform.title.save',{...data,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await call('platform.client-display.get')).body.data).toEqual({...saved.body.data,permissions:{clientPageTitle:true}});
  expect((await h.db.query(`select actor,tenant_id from platform_private.audit_events where action='ROOT_MERCHANT_SITE_TITLE_UPDATED'`)).rows)
    .toEqual([{actor:h.root,tenant_id:first.id}]);
  expect((await h.db.query('select site_title from platform_private.tenants where id=$1',[other.id])).rows).toEqual([{site_title:null}]);
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('platform.title.save',data)).status).toBe(403);
 }finally{await h.db.close();}
});

test('native LINE tab configures only the selected merchant module and notification purpose',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164360_root_native_module_line.sql','20261205164502_root_preconfigure_module_line.sql']){
   await h.db.exec(read(file));
  }
  expect((await h.db.query(`select has_function_privilege('authenticated',
    'public.platform_root_native_module_line_envelope(text,text,text,text)','execute') as allowed`)).rows[0].allowed).toBe(false);
  const first=await h.approve('U'+'2'.repeat(32),'test-root-original-line');
  const other=await h.approve('U'+'2'.repeat(32),'test-root-other-line');
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({business,surface,workbenchSession:exchanged.body.data.session,action,...payload});
  const list=await call('platform.native-line.get');
  expect(list.status,JSON.stringify(list.body)).toBe(200);
  expect(list.body.data).toMatchObject({authorization:'platform-root',permissions:{memberLineSettings:true},tenant:{slug:business,status:'active'}});
  const data={feature:'membership',expectedVersion:list.body.data.tenant.version,requestId:crypto.randomUUID(),
    line:{memberChannelId:'2010777777',memberLiffId:'2010777777-testMember',adminChannelId:'2010000000',adminLiffId:'2010000000-notAllowed'}};
  expect((await call('platform.line.save',{...data,business:other.slug})).status).toBe(401);
  expect((await call('platform.line.save',{...data,surface:'frontdesk'})).status).toBe(403);
  expect((await call('platform.line.save',{...data,line:{...data.line,memberLiffId:'2010999999-bad'}})).status).toBe(400);
  const saved=await call('platform.line.save',data);
  expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(saved.body.data.tenant.moduleLine.membership.line.memberLiffId).toBe(data.line.memberLiffId);
  expect(JSON.stringify(saved.body.data)).not.toContain(data.line.adminLiffId);
  expect((await call('platform.line.save',data)).body.data.tenant).toEqual(saved.body.data.tenant);
  const token='mock-line-token-only-1234567890';
  const notice={feature:'membership',purpose:'member',mode:'custom',messagingChannelId:'2010123456',channelAccessToken:token,
    expectedVersion:saved.body.data.tenant.version,requestId:crypto.randomUUID()};
  expect((await call('platform.notifications.save',{...notice,purpose:'admin'})).status).toBe(400);
  const delivered=await call('platform.notifications.save',notice);
  expect(delivered.status,JSON.stringify(delivered.body)+' '+(h.rpc.lastError?.where||'')).toBe(200);
  expect(delivered.body.data.tenant.moduleLine.membership.notifications.member).toMatchObject({mode:'custom',channelId:notice.messagingChannelId});
  expect(JSON.stringify(delivered.body.data)).not.toContain(token);
  expect((await call('platform.native-line.get')).body.data.tenant).toEqual(delivered.body.data.tenant);
  expect((await h.db.query('select module_line from platform_private.tenants where id=$1',[other.id])).rows).toEqual([{module_line:{}}]);
  await h.db.query("update platform_private.tenants set features=features||'{\"membership\":false}'::jsonb where id=$1",[first.id]);
  const parkedRead=(await call('platform.native-line.get')).body.data.tenant;
  expect(parkedRead.features.membership).toBe(false);
  expect(parkedRead.moduleLine.membership.line.memberLiffId).toBe(data.line.memberLiffId);
  const beforeShared=(await h.db.query('select line_config from platform_private.tenants where id=$1',[first.id])).rows[0].line_config;
  const prepared={...data,line:{...data.line,memberLiffId:'2010777777-parkedMember'},
   expectedVersion:parkedRead.version,requestId:crypto.randomUUID()};
  const parkedEntry=await call('platform.line.save',prepared);
  expect(parkedEntry.status,JSON.stringify(parkedEntry.body)+' '+h.rpc.lastError?.message).toBe(200);
  const parkedNotice=await call('platform.notifications.save',{...notice,channelAccessToken:'',
   expectedVersion:parkedEntry.body.data.tenant.version,requestId:crypto.randomUUID()});
  expect(parkedNotice.status,JSON.stringify(parkedNotice.body)+' '+h.rpc.lastError?.message).toBe(200);
  const reread=(await call('platform.native-line.get')).body.data.tenant;
  expect(reread).toMatchObject({features:{membership:false},moduleLine:{membership:{
   line:{memberLiffId:prepared.line.memberLiffId},notifications:{member:{mode:'custom',channelId:notice.messagingChannelId}},
  }}});
  expect(JSON.stringify(reread)).not.toContain(token);
  expect((await h.rpc('platform_notification_credentials',{p_tenant_id:first.id,p_feature:'membership'})).data).toEqual({});
  expect((await h.db.query('select line_config from platform_private.tenants where id=$1',[first.id])).rows[0].line_config).toEqual(beforeShared);
  const {DEFAULT_ENTITLEMENTS}=await import('../../supabase/functions/_shared/platform-entitlements.mjs');
  await h.db.query('update platform_private.tenants set entitlements=$1 where id=$2',[DEFAULT_ENTITLEMENTS,first.id]);
  expect(await h.call({action:'platform.business.public',business,feature:'membership'}))
   .toMatchObject({status:403,body:{error:{code:'FEATURE_DISABLED'}}});
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','true') where id=$1",[first.id]);
  expect((await h.rpc('platform_notification_credentials',{p_tenant_id:first.id,p_feature:'membership'})).data)
   .toMatchObject({member:{mode:'custom'}});
  // First-ever closed-module save cannot seed the shop's shared login.
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{calendar}','false') where id=$1",[other.id]);
  const otherOpened=await h.call({action:'platform.root.merchant-workbench.open',business:other.slug,surface});
  const otherExchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business:other.slug,surface,handoff:otherOpened.body.data.handoff});
  const otherCall=(action,body={})=>h.call({business:other.slug,surface,action,workbenchSession:otherExchanged.body.data.session,...body});
  const otherBefore=(await otherCall('platform.native-line.get')).body.data.tenant;
  const firstParked=await otherCall('platform.line.save',{feature:'calendar',expectedVersion:otherBefore.version,
   requestId:crypto.randomUUID(),line:{memberChannelId:'2010888888',calendarLiffId:'2010888888-futureCalendar'}});
  expect(firstParked.status,JSON.stringify(firstParked.body)+' '+h.rpc.lastError?.message).toBe(200);
  expect((await h.db.query('select line_config,features from platform_private.tenants where id=$1',[other.id])).rows[0])
   .toMatchObject({line_config:{},features:{calendar:false}});
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  expect((await call('platform.native-line.get')).status).toBe(403);
 }finally{await h.db.close();}
});

test('native ticket limit and visibility settings preserve the three original versioned controls',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164240_root_native_admin_workspace.sql','20261205164250_root_native_admin_points.sql',
    '20261205164370_root_native_ticket_rules.sql','20261205164504_root_preconfigure_points.sql',
    '20261205164523_root_preconfigure_event_ticket_limit.sql','20261205164524_root_preconfigure_ticket_visibility.sql',
    '20261205164525_root_preconfigure_pointcard_ticket_limit.sql']){
    await h.db.exec(read(file));
  }
  const first=await h.approve('U'+'2'.repeat(32),'native-ticket-controls');
  const outsider=await h.approve('U'+'2'.repeat(32),'native-ticket-second');
  const schema='business_'+first.id.replaceAll('-','');
  await h.db.exec(`alter table ${schema}.event_ticket_settings add column if not exists visibility_policy text not null default 'eligible_only'`);
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({business,surface,workbenchSession:exchanged.body.data.session,action,...payload});
  for(const [action,key,value] of [
   ['admin.pointcard.settings','maxTicketsPerRedemption',4],
   ['admin.event-ticket.settings','maxTicketsPerDay',5],
   ['admin.ticket-visibility','visibilityPolicy','higher_preview'],
  ]){
   const before=await call(action+'.get');
   expect(before.status,JSON.stringify(before.body)+' '+(h.rpc.lastError?.message||'')+' '+(h.rpc.lastError?.where||'')).toBe(200);
   const payload={expectedUpdatedAt:before.body.data.updatedAt,[key]:value};
   expect((await call(action+'.save',{...payload,business:outsider.slug})).status).toBe(401);
   expect((await call(action+'.save',{...payload,surface:'frontdesk'})).status).toBe(403);
   const saved=await call(action+'.save',payload);
   expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.message||'')+' '+(h.rpc.lastError?.where||'')).toBe(200);
   expect(saved.body.data[key]).toBe(value);
   expect((await call(action+'.get')).body.data).toEqual(saved.body.data);
   expect((await call(action+'.save',payload)).status).toBe(409);
  }
  expect((await h.db.query(`select scope from ${schema}.realtime_events where event_type='admin.ticket-visibility.save'`)).rows)
    .toEqual([{scope:'all'}]);
  expect((await h.db.query(`select actor from platform_private.audit_events where tenant_id=$1 and action='ROOT_MERCHANT_TICKET_RULE_UPDATED'`,[first.id])).rows)
    .toEqual(Array.from({length:3},()=>({actor:h.root})));
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{events}','false') where id=$1",[first.id]);
  const liveLimit=async()=>(await h.db.query(`SELECT max_tickets_per_day,updated_at FROM ${schema}.event_ticket_settings WHERE id=1`)).rows[0];
  const beforeClosed=await liveLimit();
  const pending=await call('admin.event-ticket.settings.get');
  expect(pending.status,JSON.stringify(pending.body)).toBe(200);
  expect(pending.body.data).toMatchObject({maxTicketsPerDay:5,pendingActivation:true});
  const oldForm={expectedUpdatedAt:pending.body.data.updatedAt,maxTicketsPerDay:8};
  const staged=await call('admin.event-ticket.settings.save',oldForm);
  expect(staged.status,JSON.stringify(staged.body)).toBe(200);
  expect(staged.body.data).toMatchObject({maxTicketsPerDay:8,pendingActivation:true});
  expect((await call('admin.event-ticket.settings.get')).body.data).toEqual(staged.body.data);
  expect((await call('admin.event-ticket.settings.save',oldForm)).status).toBe(409);
  expect(await liveLimit()).toEqual(beforeClosed);
  await expect(h.db.transaction(async tx=>{
   await tx.query(`UPDATE ${schema}.event_ticket_settings SET max_tickets_per_day=6,updated_at=clock_timestamp()+interval '1 second' WHERE id=1`);
   await tx.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','true') WHERE id=$1",[first.id]);
  })).rejects.toThrow('PLATFORM_CONFLICT');
  expect(await liveLimit()).toEqual(beforeClosed);
  await h.db.query(`UPDATE ${schema}.event_ticket_settings SET max_tickets_per_day=6,updated_at=clock_timestamp()+interval '1 second' WHERE id=1`);
  const drift=await call('admin.event-ticket.settings.get');
  expect(drift.body.data).toMatchObject({maxTicketsPerDay:8,pendingActivation:true,draftConflict:true});
  const confirmed=await call('admin.event-ticket.settings.save',{expectedUpdatedAt:drift.body.data.updatedAt,maxTicketsPerDay:8});
  expect(confirmed.body.data).toMatchObject({maxTicketsPerDay:8,pendingActivation:true,draftConflict:false});
  expect(await liveLimit()).toMatchObject({max_tickets_per_day:6});
  const events=async()=>(await h.db.query(`SELECT scope FROM ${schema}.realtime_events WHERE event_type='admin.event-ticket.settings.save'`)).rows;
  expect((await events()).sort((a,b)=>a.scope.localeCompare(b.scope))).toEqual([{scope:'admin'},{scope:'event'}]);
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','true') WHERE id=$1",[first.id]);
  expect(await liveLimit()).toMatchObject({max_tickets_per_day:8});
  expect(await events()).toHaveLength(4);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(jsonb_set(features,'{events}','false'),'{points}','false') WHERE id=$1",[first.id]);
  const readRules=async()=>(await h.db.query(`SELECT max_tickets_per_day,visibility_policy FROM ${schema}.event_ticket_settings WHERE id=1`)).rows[0];
  const initialVisibility=await call('admin.ticket-visibility.get');
  expect(initialVisibility.status,JSON.stringify(initialVisibility.body)).toBe(200);
  expect(initialVisibility.body.data).toMatchObject({visibilityPolicy:'higher_preview',pendingActivation:true});
  const pointRuleBase=(await call('admin.pointcard.settings.get')).body.data.updatedAt;
  const pointRule=await call('admin.pointcard.settings.save',{maxTicketsPerRedemption:0,expectedUpdatedAt:pointRuleBase});
  expect(pointRule.body.data).toMatchObject({maxTicketsPerRedemption:0,pendingActivation:true});
  const currentCap=await call('admin.event-ticket.settings.get');
  const cap=await call('admin.event-ticket.settings.save',{expectedUpdatedAt:currentCap.body.data.updatedAt,maxTicketsPerDay:9});
  expect(cap.status,JSON.stringify(cap.body)).toBe(200);
  const visibility=await call('admin.ticket-visibility.save',{expectedUpdatedAt:initialVisibility.body.data.updatedAt,visibilityPolicy:'eligible_only'});
  expect(visibility.status,JSON.stringify(visibility.body)).toBe(200);
  expect(visibility.body.data).toMatchObject({visibilityPolicy:'eligible_only',pendingActivation:true});
  expect(await readRules()).toEqual({max_tickets_per_day:8,visibility_policy:'higher_preview'});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{points}','true') WHERE id=$1",[first.id]);
  expect(await readRules()).toEqual({max_tickets_per_day:8,visibility_policy:'higher_preview'});
  expect((await call('admin.pointcard.settings.get')).body.data).toMatchObject({maxTicketsPerRedemption:0});
  await h.db.query("UPDATE platform_private.tenants SET features=jsonb_set(features,'{events}','true') WHERE id=$1",[first.id]);
  expect(await readRules()).toEqual({max_tickets_per_day:9,visibility_policy:'eligible_only'});
  const toggle=async(feature,enabled)=>h.db.query('UPDATE platform_private.tenants SET features=jsonb_set(features,ARRAY[$2::text],to_jsonb($3::boolean)) WHERE id=$1',[first.id,feature,enabled]);
  const savePolicy=(base,policy)=>call('admin.ticket-visibility.save',{expectedUpdatedAt:base,visibilityPolicy:policy});
  await toggle('points',false);
  await toggle('events',false);
  await h.db.exec('TRUNCATE public.api_rate_limits');
  const pendingVersion=(await call('admin.ticket-visibility.get')).body.data.updatedAt;
  const parked=await savePolicy(pendingVersion,'higher_preview');
  expect(parked.body.data).toMatchObject({pendingActivation:true,visibilityPolicy:'higher_preview'});
  expect((await savePolicy(pendingVersion,'eligible_only')).status).toBe(409);
  expect((await call('admin.ticket-visibility.get',{business:outsider.slug})).status).toBe(401);
  const capBase=(await call('admin.event-ticket.settings.get')).body.data.updatedAt;
  expect((await call('admin.event-ticket.settings.save',{expectedUpdatedAt:capBase,maxTicketsPerDay:10})).status).toBe(200);
  await toggle('events',true);
  expect(await readRules()).toEqual({max_tickets_per_day:10,visibility_policy:'eligible_only'});
  expect((await call('admin.ticket-visibility.get')).body.data).toMatchObject({draftConflict:false,pendingActivation:true});
  await h.db.query(`UPDATE ${schema}.event_ticket_settings SET updated_at=clock_timestamp()+interval '1 second' WHERE id=1`);
  await expect(toggle('points',true)).rejects.toThrow('PLATFORM_CONFLICT');
  const conflicted=(await call('admin.ticket-visibility.get')).body.data;
  expect(conflicted).toMatchObject({draftConflict:true,visibilityPolicy:'higher_preview'});
  expect((await savePolicy(conflicted.updatedAt,'higher_preview')).status).toBe(200);
  await toggle('points',true);
  expect(await readRules()).toEqual({max_tickets_per_day:10,visibility_policy:'higher_preview'});
  await toggle('points',false);
  await h.db.query("UPDATE platform_private.tenants SET entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','false') WHERE id=$1",[first.id]);
  expect((await call('admin.ticket-visibility.get')).status).toBe(403);
  await h.db.query("UPDATE platform_private.tenants SET entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','true') WHERE id=$1",[first.id]);
  const dormantBase=(await call('admin.ticket-visibility.get')).body.data.updatedAt;
  expect((await savePolicy(dormantBase,'eligible_only')).status).toBe(200);
  await h.db.query("UPDATE platform_private.tenants SET entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','false') WHERE id=$1",[first.id]);
  await toggle('points',true);
  await h.db.query(`UPDATE ${schema}.event_ticket_settings SET updated_at=clock_timestamp()+interval '1 second' WHERE id=1`);
  await h.db.query("UPDATE platform_private.tenants SET entitlements=jsonb_set(entitlements,'{membershipTierEnabled}','true') WHERE id=$1",[first.id]);
  expect(await readRules()).toEqual({max_tickets_per_day:10,visibility_policy:'higher_preview'});
  const resume=(await call('admin.ticket-visibility.get')).body.data;
  expect(resume).toMatchObject({visibilityPolicy:'eligible_only',draftConflict:true});
  expect(resume.pendingActivation).not.toBe(true);
  expect((await savePolicy(resume.updatedAt,'eligible_only')).body.data).toMatchObject({visibilityPolicy:'eligible_only'});
  expect(await readRules()).toEqual({max_tickets_per_day:10,visibility_policy:'eligible_only'});

 }finally{await h.db.close();}
});

test('native member grant presets can be edited without enabling member or sending actions',async()=>{
 const h=await businessFixture();
 try{
  await installRootSettingsFixture(h.db);
  const read=file=>fs.readFileSync(path.resolve(root,'supabase/migrations',file),'utf8');
  for(const file of ['20261205164210_root_native_workbench_authority.sql','20261205164220_root_native_workbench_handoff.sql',
    '20261205164390_root_native_grant_presets.sql','20261205164503_root_preconfigure_grant_presets.sql'])await h.db.exec(read(file));
  const first=await h.approve('U'+'2'.repeat(32),'native-grant-preset-a');
  const other=await h.approve('U'+'2'.repeat(32),'native-grant-preset-b');
  await h.db.query("update platform_private.tenants set features=jsonb_set(features,'{membership}','false') where id=$1",[first.id]);
  for(const org of [first,other]){
   const schema='business_'+org.id.replaceAll('-','');
   await h.db.exec(`create table if not exists ${schema}.grant_message_presets (
    id uuid primary key default gen_random_uuid(),preset_id text unique not null,title text not null,message text not null,
    status text not null,sort_order integer not null,created_by text not null,updated_by text not null,updated_at timestamptz not null default now())`);
  }
  const business=first.slug,surface='admin';
  const opened=await h.call({action:'platform.root.merchant-workbench.open',business,surface});
  expect(opened.status).toBe(200);
  const exchanged=await h.call({action:'platform.root.merchant-workbench.exchange',business,surface,handoff:opened.body.data.handoff});
  expect(exchanged.status).toBe(200);
  const call=(action,payload={})=>h.call({business,surface,workbenchSession:exchanged.body.data.session,action,...payload});
  const before=await call('admin.grant-message-presets.list');
  expect(before.status).toBe(200);
  expect(before.body.data.messagePresets).toEqual([]);
  const messagePreset={title:'原本的發放訊息',message:'僅測試儲存設定\n沒有發送通知',status:'active',sortOrder:0};
  const change={messagePreset,requestId:crypto.randomUUID()};
  expect((await call('admin.grant-message-presets.save',{...change,business:other.slug})).status).toBe(401);
  const saved=await call('admin.grant-message-presets.save',change);
  expect(saved.status,JSON.stringify(saved.body)+' '+(h.rpc.lastError?.message||'' )).toBe(200);
  const row=saved.body.data.messagePreset;
  expect(row).toMatchObject(messagePreset);
  expect((await call('admin.grant-message-presets.save',change)).body.data).toEqual(saved.body.data);
  expect((await call('admin.grant-message-presets.list')).body.data.messagePresets).toEqual([row]);
  const archive={messagePreset:{...messagePreset,presetId:row.presetId,status:'archived'},
    expectedUpdatedAt:row.updatedAt,requestId:crypto.randomUUID()};
  expect((await call('admin.grant-message-presets.save',archive)).body.data.messagePreset.status).toBe('archived');
  expect((await call('admin.members.list')).status).toBe(403);
  expect((await call('admin.points.grant',change)).status).toBe(403);
  expect((await h.db.query('select features from platform_private.tenants where id=$1',[first.id])).rows[0].features.membership).toBe(false);
  expect((await h.db.query('select actor from platform_private.audit_events where tenant_id=$1 and action=$2',
    [first.id,'ROOT_MERCHANT_GRANT_MESSAGE_PRESET_SAVED'])).rows).toEqual([{actor:h.root},{actor:h.root}]);
 }finally{await h.db.close();}
});

test('AC-895-001 root relay editor edits only the opened merchant without querying records',async({page})=>{
 await page.setViewportSize({width:375,height:780});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  const request=async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.reports'))return {rows:[{
    id:'event-1',bookingId:'booking-1',createdAt:'2026-12-18T01:00:00Z',mode:'dedicated',
    eventKind:'created',destination:'甲櫃檯',status:'review',reason:'chat_ambiguous',
   }],hasMore:false};
   if(action.endsWith('reply.read'))return {enabled:false,intervalMinutes:60,revision:null,rooms:[]};
   if(action.endsWith('.saveEnabled'))return {mode:body.enabled?'dedicated':'off',configured:true,names:body.names,revision:'v2',epoch:'e2',testDispatchAvailable:body.enabled,activation:{state:body.enabled?'active':'route_required',enabled:body.enabled}};
   return body.tenantId?{mode:'dedicated',names:['甲櫃檯'],revision:'v1',epoch:'e1',testDispatchAvailable:true}
    :{mode:null,names:['共用櫃檯'],revision:'shared'};
  };
  window.RootMobilerunSettings.open(document.querySelector('#relay'),request,{id:'fixture-shop',name:'驗收商家'});
 });
 await expect(page.getByRole('heading',{name:'LINE 預約轉傳設定｜驗收商家'})).toBeVisible();
 const field=page.getByRole('textbox',{name:'聊天室 1',exact:true});
 await expect(field).toHaveValue('甲櫃檯');
 await expect(page.getByLabel('設定對象')).toHaveCount(0);
 await expect(page.getByLabel('轉傳方式')).toHaveCount(0);
 expect(await page.evaluate(()=>window.relayCalls)).toEqual([{
  action:'platform.root.mobilerun.settings.read',body:{tenantId:'fixture-shop',includeQuota:true},
 }]);
 await expect(page.getByText('最近轉傳紀錄',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'查詢轉傳紀錄'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.relayCalls.some(c=>c.action.endsWith('.reports')))).toBe(false);
 await page.getByRole('button',{name:'新增聊天室'}).click();
 await page.getByRole('textbox',{name:'聊天室 2',exact:true}).fill('乙櫃檯');
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'已儲存並啟用轉傳'})).toBeVisible();
 expect(await page.evaluate(()=>window.relayCalls.find(c=>c.action.endsWith('.saveEnabled')).body)).toMatchObject({
  tenantId:'fixture-shop',names:['甲櫃檯','乙櫃檯'],epoch:'e1',revision:'v1',
 });
 await page.getByRole('button',{name:'刪除',exact:true}).last().click();
 await page.getByRole('button',{name:'刪除',exact:true}).last().click();
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.getByRole('status').filter({hasText:'這間商家不會轉傳新的預約通知'})).toBeVisible();
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).at(-1).body)).toMatchObject({
  tenantId:'fixture-shop',names:[],epoch:'e2',revision:'v2',
 });
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await page.evaluate(()=>window.RootMobilerunSettings.clear());
 await expect(page.locator('#relay')).toBeHidden();
 await expect(page.getByText('甲櫃檯',{exact:true})).toHaveCount(0);
});

test('AC-895-002 platform renders the relay editor only inside each authorized merchant setting group',async({page})=>{
 const h=await businessFixture();h.allowedOrigins.add(base);
 try{
  const a=await h.approve('U'+'2'.repeat(32),'relay-merchant-one');
  const b=await h.approve('U'+'2'.repeat(32),'relay-merchant-two');
  let capability=true;
  const calls=[];
  await page.setViewportSize({width:320,height:750});
  await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
  await page.route('**/config.json',route=>route.fulfill({json:{
   supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
   memberLiffId:'2010787602-member',platformLiffId:'2012065297-root',merchantApprovalVersion:2
  }}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
   "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'root'};"}));
  await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'text/javascript',body:''}));
  await page.route('https://fixture.supabase.co/functions/v1/**',async route=>{
   const body=route.request().postDataJSON();
   if(body.action.startsWith('platform.root.mobilerun.')){
    calls.push([body.action,body.tenantId]);
    if(body.action.endsWith('reply.read'))return route.fulfill({json:{ok:true,data:{enabled:false,intervalMinutes:60,revision:null,rooms:[]}}});
    return route.fulfill({json:{ok:true,data:{
     configured:true,mode:body.tenantId===a.id?'shared':'dedicated',
     names:[body.tenantId===a.id?'甲預存專用':'乙已啟用'],revision:'fixture',epoch:'fixture',
    }}});
   }
   const response=await h.handler(new Request(route.request().url(),{
    method:'POST',headers:{Origin:base},body:JSON.stringify(body),
   }));
   const json=await response.json();
   if(body.action==='platform.bootstrap'&&json.data)json.data.canManageMobilerunRelay=capability;
   await route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),json});
  });
  await page.goto(base+'/platform/');
  const routeButton='LINE 預約轉傳設定';
  const merchantButton=slug=>page.locator('#tenantList article').filter({has:page.getByRole('heading',{name:slug,exact:true})})
   .getByRole('group',{name:'商家設定',exact:true}).getByRole('button',{name:routeButton,exact:true});
  await expect(page.getByRole('button',{name:routeButton,exact:true})).toHaveCount(2);
  await expect(page.locator('#rootMobilerunSettings')).toHaveCount(0);
  expect(calls).toHaveLength(0);
  await merchantButton(a.slug).click();
  const dialog=page.getByRole('dialog',{name:routeButton+'｜'+a.slug,exact:true});
  await expect(dialog.getByText(/目前沿用舊共用設定/)).toBeVisible();
  await expect(dialog.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('甲預存專用');
  await dialog.getByRole('button',{name:'修改',exact:true}).click();
  await dialog.getByRole('textbox',{name:'聊天室 1',exact:true}).fill('未儲存內容');
  await dialog.getByRole('button',{name:'關閉',exact:true}).click();
  await merchantButton(b.slug).click();
  const next=page.getByRole('dialog',{name:routeButton+'｜'+b.slug,exact:true});
  await expect(next.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('乙已啟用');
  expect(await next.evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(await next.evaluate(el=>el.clientWidth+1));
  await expect(next.getByRole('button',{name:'關閉',exact:true})).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(next).toHaveCount(0);
  expect(calls).toEqual([
   ['platform.root.mobilerun.settings.read',a.id],
   ['platform.root.mobilerun.settings.read',b.id],
  ]);
  capability=false;
  await page.locator('#rootSyncNow').click();
  await expect(page.getByRole('button',{name:routeButton,exact:true})).toHaveCount(0);
 }finally{await page.close();await h.db.close();}
});

test('AC-895-003 relay editor clears an in-flight result when the merchant is no longer authorized',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  const panel=document.querySelector('#relay');
  window.RootMobilerunSettings.open(panel,()=>new Promise(resolve=>{window.finishRelayRead=resolve;}),
   {id:'fixture-first',name:'商家甲'});
 });
 await expect(page.getByRole('button',{name:'儲存',exact:true})).toBeDisabled();
 await page.evaluate(()=>{
  window.RootMobilerunSettings.sync([],true);
  window.finishRelayRead({mode:'dedicated',names:['不能顯示的舊聊天室']});
 });
 await expect(page.locator('#relay')).toBeHidden();
 await expect(page.locator('#relay')).toBeEmpty();
});

test('AC-895-004 saving a chat does not indicate forwarding for an unsupported merchant',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  const request=async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.saveEnabled'))throw Object.assign(new Error('此商家無法開通轉傳。'),{status:400,code:'RELAY_ROUTE_INVALID'});
   if(action.endsWith('reply.read'))return {enabled:false,intervalMinutes:60,revision:null,rooms:[]};
   return {mode:'off',configured:false,names:[],testDispatchAvailable:false};
  };
  window.RootMobilerunSettings.open(document.querySelector('#relay'),request,{id:'fixture-new-shop',name:'新商家'});
 });
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('尚未開放');
 await page.getByRole('button',{name:'新增聊天室'}).click();
 await page.getByRole('textbox',{name:'聊天室 1',exact:true}).fill('甲櫃檯');
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.locator('#relay .mobilerun-settings-footer').getByRole('status')).toHaveText('此商家無法開通轉傳。');
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('尚未開放');
 expect(await page.evaluate(()=>window.relayCalls.map(call=>[call.action,call.body.tenantId]))).toEqual([
  ['platform.root.mobilerun.settings.read','fixture-new-shop'],
  ['platform.root.mobilerun.settings.saveEnabled','fixture-new-shop'],
 ]);
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('AC-RELAY-MULTI-008 root uses the same save action to enable or clear routing',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  let state='authorization_required',names=['甲櫃檯'];
  const request=async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.saveEnabled')){names=body.names;state=body.enabled?'active':'route_required';}
   return {mode:state==='route_required'?'off':'dedicated',configured:true,names,revision:'v2',epoch:'e2',
    testDispatchAvailable:state==='active',activation:{state,enabled:state==='active'}};
  };
  window.RootMobilerunSettings.open(document.querySelector('#relay'),request,{id:'fixture-new-shop',name:'新商家'});
 });
 const field=page.getByRole('textbox',{name:'聊天室 1',exact:true});
 const save=page.getByRole('button',{name:'儲存',exact:true});
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('等待收件授權');
 await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toBeHidden();
 await page.getByRole('button',{name:'修改',exact:true}).click();
 await field.fill('未儲存的聊天室');
 expect(await page.evaluate(()=>window.relayCalls.some(c=>c.action.endsWith('.saveEnabled')))).toBe(false);
 await field.fill('甲櫃檯');
 await page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'}).check();
 await save.click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'刪除',exact:true}).click();
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
 await expect(field).toHaveCount(0);
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).map(c=>[c.body.names,c.body.enabled]))).toEqual([[['甲櫃檯'],true],[[],false]]);
 expect(await page.evaluate(()=>window.relayCalls.some(c=>c.action.endsWith('.activation')))).toBe(false);
});

test('AC-RELAY-LIST-001 edits individual chat rows locally, saves once, and lets a failed save be corrected',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  let fails=true;
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.saveEnabled')){
    if(fails){fails=false;throw Object.assign(new Error('儲存失敗，請重試'),{status:400,code:'RELAY_ROUTE_INVALID'});}
    return {names:body.names,configured:true,mode:'dedicated',revision:'v2',epoch:'e2',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
   }
   return {names:['甲櫃檯','乙櫃檯'],mode:'dedicated',revision:'v1',epoch:'e1'};
  },{id:'shop-one',name:'商家甲'});
 });
 const list=page.getByRole('list',{name:'聊天室完整名稱'});
 const rows=list.getByRole('listitem');
 const names=list.getByRole('textbox');
 await expect(names).toHaveCount(2);
 await expect(page.locator('#relay textarea')).toHaveCount(0);
 await expect(names.nth(0)).not.toBeEditable();
 await rows.nth(0).getByRole('button',{name:'修改',exact:true}).click();
 await expect(names.nth(0)).toBeFocused();
 await names.nth(0).fill(' 新甲櫃檯 ');
 await rows.nth(1).getByRole('button',{name:'刪除',exact:true}).click();
 await page.getByRole('button',{name:'新增聊天室'}).click();
 await expect(names.nth(1)).toBeFocused();
 const save=page.getByRole('button',{name:'儲存',exact:true});
 const writes=()=>page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).map(c=>c.body));
 await save.click();
 await expect(page.getByRole('status').filter({hasText:'請填寫每個聊天室的完整名稱'})).toBeVisible();
 await names.nth(1).fill('新甲櫃檯');
 await save.click();
 await expect(page.getByRole('status').filter({hasText:'聊天室名稱不可重複'})).toBeVisible();
 expect(await writes()).toHaveLength(0);
 await names.nth(1).fill('丙櫃檯');
 await save.click();
 await expect(page.getByRole('status').filter({hasText:'儲存失敗，請重試'})).toBeVisible();
 await expect(names.nth(1)).toHaveValue('丙櫃檯');
 await save.click();
 await expect(page.getByRole('status').filter({hasText:'已儲存並啟用轉傳'})).toBeVisible();
 expect(await writes()).toEqual(Array(2).fill({tenantId:'shop-one',names:['新甲櫃檯','丙櫃檯'],epoch:'e1',revision:'v1',enabled:true,includeQuota:true}));
 expect(await list.evaluate(el=>el.scrollWidth)).toBeLessThanOrEqual(await list.evaluate(el=>el.clientWidth+1));
});

for(const pricePublishing of [false,true])test('native root registers through the ordinary form for the selected merchant'+(pricePublishing?' with published prices':''),async({page})=>{
 const serviceId='70000000-0000-4000-8000-000000000041';
 const priceVersion='70000000-0000-4000-8000-000000000063';
 const date=await page.evaluate(()=>new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}));
 const items=[{serviceId,quantity:1}], savedId='70000000-0000-4000-8000-000000000056';
 let saved=false;
 const {queueTab,calls}=await openRootPending(page,{
  pricePublishing,
  catalog:{serviceTypes:[{id:'type-body',name:'身體',sortOrder:0},{id:'type-foot',name:'腳底',sortOrder:1}],services:[{serviceId,title:'合成服務',serviceType:'腳底',isActive:true,durationMinutes:30,priceAmount:200,priceVersion},{serviceId:'70000000-0000-4000-8000-000000000042',title:'身體合成',serviceType:'身體',isActive:true,durationMinutes:30,priceAmount:300},{serviceId:'70000000-0000-4000-8000-000000000043',title:'便宜腳底',serviceType:'腳底',isActive:true,durationMinutes:20,priceAmount:100}]},
  onEditList:({ok,body})=>{
   expect(body.date).toBe(date);
   return ok({bookings:saved?[{bookingId:savedId,bookingDate:date,startTime:'10:00',endTime:'10:40',
    status:'confirmed',partySize:1,memberDisplayName:'電話預約',editCapabilities:{technician:false,items:false}}]:[],
    groups:saved?{[savedId]:{partySize:1,participants:[{position:1,items:[{serviceId,serviceTitle:'合成服務',quantity:1}]}]}}:{}});
  },
  onRegistration:({ok,body,shop})=>{
   expect(body).toMatchObject({business:shop,surface:'admin',bookingDate:date,items});
   if(pricePublishing)expect(body).toMatchObject({pricePublishing:true,expectedPrices:[{serviceId,priceAmount:200,priceVersion}]});
   else expect(body).not.toHaveProperty('pricePublishing');
   expect(body).not.toHaveProperty('memberId');
   if(body.action==='admin.booking.phone.slots'){
    expect(body).not.toHaveProperty('requestId');
    return ok({totalDurationMinutes:40,storeServiceMinutes:10,slots:[
     {startTime:'09:00',endTime:'09:40',startAt:date,endAt:date,available:false,unavailableReason:'occupied'},
     {startTime:'10:00',endTime:'10:40',startAt:date,endAt:date,available:true},
    ]});
   }
   expect(body.action).toBe('admin.booking.phone.create');
   expect(body.requestId).toMatch(/^PHONE-[0-9a-f-]{36}$/);
   expect(body).toMatchObject({contactSurname:'',startTime:'10:00'});
   saved=true;
   return ok({bookingId:savedId,bookingSource:'phone',status:'confirmed'});
  },
 });
 await queueTab.click();
 const register=page.getByRole('button',{name:'登記預約',exact:true});
 await expect(register).toBeVisible();
 await expect(register).toBeEnabled();
 const beforeRegistration=calls.length;
 await register.click();
 const modal=page.locator('#bookingAdminCrudModal'), form=modal.locator('[data-phone-booking-form]');
 await expect(modal).toBeVisible();
 await expect(form.locator('[data-booking-identity],[data-proxy-member],[data-member-query],[data-member-results]')).toHaveCount(0);
 await expect(form.locator('[data-phone-surname]')).toBeVisible();
 const dateInput=form.locator('[data-phone-date]');
 await expect(dateInput).toHaveAttribute('type','date');
 const requests=()=>calls.filter(b=>b.action.startsWith('admin.booking.phone.'));
 expect(requests()).toHaveLength(0);
 await dateInput.fill(date);
 expect(await form.locator('.service-picker-fieldset [data-service-category]').evaluateAll(rows=>rows.map(row=>row.dataset.serviceCategory))).toEqual(['身體','腳底']);
 const foot=form.locator('.service-picker-fieldset [data-service-category="腳底"]');
 expect(await foot.locator('.service-add-button').evaluateAll(rows=>rows.map(row=>row.getAttribute('aria-label')))).toEqual(['增加 便宜腳底','增加 合成服務']);
 await expect(foot.locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
 await foot.locator('.service-category-trigger').click();
 await form.getByRole('button',{name:'增加 合成服務',exact:true}).click();
 await expect(form.locator('.booking-phone-slot').filter({hasText:'09:00'})).toBeDisabled();
 await form.locator('.booking-phone-slot').filter({hasText:'10:00'}).click();
 await expect(form.locator('[data-phone-surname]')).toHaveValue('');
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('登記預約');await dialog.accept();});
 await form.getByRole('button',{name:'確認登記',exact:true}).click();
 await expect(modal).toBeHidden();
 await expect(page.locator('#bookingAdminQueue [data-booking-id="'+savedId+'"]')).toBeVisible();
 expect(calls.filter(b=>b.action==='admin.booking.participants.edit-list')).toHaveLength(1);
 expect(requests().map(b=>b.action)).toEqual(['admin.booking.phone.slots','admin.booking.phone.create']);
 expect(calls.slice(beforeRegistration).some(b=>b.action.startsWith('admin.booking.proxy.')||b.action==='admin.member-records.list'||b.action==='admin.members.list')).toBe(false);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});

test('native registration discards an outstanding quote when workbench access ends',async({page})=>{
 const serviceId='70000000-0000-4000-8000-000000000041';
 const date=await page.evaluate(()=>new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}));
 const seen=Promise.withResolvers(), release=Promise.withResolvers(), completed=Promise.withResolvers();
 const {queueTab,calls}=await openRootPending(page,{
  catalog:{services:[{serviceId,title:'合成服務',serviceType:'腳底',isActive:true,durationMinutes:30,priceAmount:200}]},
  onRegistration:async({ok,body})=>{
   expect(body.action).toBe('admin.booking.phone.slots');
   seen.resolve();
   await release.promise;
   try{await ok({totalDurationMinutes:30,storeServiceMinutes:0,slots:[
    {startTime:'10:00',endTime:'10:30',startAt:date,endAt:date,available:true},
   ]});}finally{completed.resolve();}
  },
 });
 try{
  await queueTab.click();
  await page.getByRole('button',{name:'登記預約',exact:true}).click();
  const modal=page.locator('#bookingAdminCrudModal'), form=modal.locator('[data-phone-booking-form]');
  await expect(form.locator('[data-booking-identity],[data-proxy-member]')).toHaveCount(0);
  await expect(form.locator('[data-phone-surname]')).toBeVisible();
  await form.locator('[data-phone-date]').fill(date);
  await expect(form.locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
 await form.locator('.service-category-trigger').click();
 await form.getByRole('button',{name:'增加 合成服務',exact:true}).click();
  await seen.promise;
  // The current app emits this when the native workbench loses access.
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('native-admin:access-ended')));
  release.resolve();
  await completed.promise;
  await expect(modal).toBeHidden();
  await expect(form).toHaveCount(0);
  expect(calls.filter(b=>b.action==='admin.booking.phone.create')).toHaveLength(0);
 }finally{release.resolve();}
});

test('merchant-enabled snapshot review is visible to native root without starting a read until opened',async({page})=>{
 const {queueTab,calls}=await openRootPending(page,{featureOverrides:{points:true}});
 await queueTab.click();
 expect(calls.filter(row=>row.action.startsWith('admin.booking.receipt.'))).toHaveLength(0);
 await expect(page.locator('#bookingAdminAccessibleMode')).toBeVisible({timeout:2500});
});

for(const scenario of ['register','mobile-register','dismiss','timeout','events-register','calendar-dismiss']) test('native snapshot uses the shared review: '+scenario, async({page})=>{
 const mobile=scenario==='mobile-register';if(mobile)await page.setViewportSize({width:390,height:780});
 const registerScenario=scenario==='register'||mobile;
 const receiptId='BR-'+'1'.repeat(32), updatedAt='2026-12-19T10:00:00.123456Z';
 const serviceId='70000000-0000-4000-8000-000000000060';
 const technicianId='70000000-0000-4000-8000-000000000061';
 const bookingId='70000000-0000-4000-8000-000000000062', priceVersion='70000000-0000-4000-8000-000000000063';
 const dismissOnly=scenario.endsWith('dismiss'),neutral=scenario==='events-register';
 const features=neutral?{membership:false,points:false,events:true,calendar:false}:
   scenario==='calendar-dismiss'?{membership:false,points:false,events:false,calendar:true}:{points:true};
 let finished=false;
 const pending={receiptId,updatedAt,createdAt:updatedAt,memberName:'合成快照會員',memberCode:'QA-SNAPSHOT'};
 const {queueTab,calls}=await openRootPending(page,{featureOverrides:features,bookingSummary:()=>({pendingCount:2,accessibleReceiptPendingCount:finished?0:1}),pricePublishing:true,onSnapshot:({r,ok,body})=>{
  if(!body.action.endsWith('.register')) expect(body).not.toHaveProperty('expectedPrices');
  if(body.action.endsWith('.list'))return ok({submissions:finished?[]:[pending],accessibleRecords:finished?
   [{...pending,updatedAt,completedAt:updatedAt,status:dismissOnly?'failed':'bound',reviewStatus:dismissOnly?'dismissed':'completed'}]:[]});
  expect(body.receiptId).toBe(receiptId);
  if(body.action.endsWith('.url'))return ok({signedUrl:'data:image/svg+xml,%3Csvg%20xmlns=%22http://www.w3.org/2000/svg%22/%3E'});
  if(body.action.endsWith('.options'))return ok({maxPartySize:mobile?2:1,primaryTechnicianConfigured:true,primaryTechnicianId:technicianId,
   technicians:[{technicianId,name:'合成技師'}],serviceTypes:['身體','腳底'],services:[{id:serviceId,title:'合成快照服務',service_type:'腳底',duration_minutes:30,price_amount:400,price_version:priceVersion},...(registerScenario?[{id:'70000000-0000-4000-8000-000000000064',title:'身體合成',service_type:'身體',duration_minutes:30,price_amount:300},{id:'70000000-0000-4000-8000-000000000065',title:'便宜腳底',service_type:'腳底',duration_minutes:20,price_amount:100}]:[])],rewardRules:[]});
  expect(body.expectedUpdatedAt).toBe(updatedAt);
  if(dismissOnly){
   expect(body.action).toBe('admin.booking.receipt.dismiss');finished=true;return ok({dismissed:true});
  }
  expect(body.action).toBe('admin.booking.receipt.register');
  expect(body.expectedPrices).toEqual([{serviceId,priceAmount:400,priceVersion}]);
  expect(body.participants).toEqual([{technicianId,memberNote:'',items:[{serviceId,minutes:30,quantity:1}]}]);
  if(scenario==='timeout')return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},
   json:{ok:false,error:{code:'GATEWAY_TIMEOUT',message:'結果未知'}}});
  finished=true;return ok({receiptId,bookingId,settlement:{serviceMinutes:neutral?0:30,rewards:[]}});
 }});
 const badge=page.locator('#bookingTab .booking-nav-count');
 await expect(badge).toHaveText('3');
 await queueTab.click();
 expect(calls.filter(row=>row.action.startsWith('admin.booking.receipt.'))).toHaveLength(0);
 await page.locator('#bookingAdminAccessibleMode').click();
 const queue=page.locator('#accessibleAdminQueue');
 await queue.getByRole('button',{name:'開始審核'}).click();
 const modal=page.locator('#accessibleAdminModal');
 const submit=modal.getByRole('button',{name:'確認並完成審核'});
 const dismiss=modal.getByRole('button',{name:'退回重拍'});
 await expect(submit).toBeEnabled();
 await expect(dismiss).toBeEnabled();
 await expect(modal.locator('#accessibleAdminImage')).toBeVisible();
 if(dismissOnly){page.once('dialog',d=>d.accept());await dismiss.click();}
 else {
  await modal.getByLabel('開始時間').fill('10:00');
  if(mobile){
   const first=modal.locator('[data-snapshot-participant="1"]');
   await expect(first).toHaveAttribute('open','');
   await modal.getByRole('button',{name:'增加第二位預約人',exact:true}).click();
   await expect(modal.locator('[data-snapshot-participant]')).toHaveCount(2);
   await modal.getByRole('button',{name:'移除第二位預約人',exact:true}).click();
   await expect(modal.locator('[data-snapshot-participant]')).toHaveCount(1);
   const triggers=first.locator('.service-category-trigger');
   const colors=await triggers.evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).backgroundColor));
   expect(new Set(colors).size).toBeGreaterThan(1);
  }
  const foot=modal.locator('[data-service-category="腳底"]');
  if(registerScenario){
   expect(await modal.locator('[data-service-category]').evaluateAll(rows=>rows.map(row=>row.dataset.serviceCategory))).toEqual(['身體','腳底']);
   expect(await foot.locator('.service-add-button').evaluateAll(rows=>rows.map(row=>row.getAttribute('aria-label')))).toEqual(['增加 便宜腳底','增加 合成快照服務']);
  }
  const trigger=foot.locator('.service-category-trigger');
  if(await trigger.isVisible())await trigger.click();
  await modal.getByRole('button',{name:'增加 合成快照服務',exact:true}).click();
  await expect(modal.locator('[data-service-id="'+serviceId+'"] [data-service-check]')).toBeChecked();
  expect(await modal.locator('form :invalid').evaluateAll(nodes=>nodes.map(n=>[n.id,n.value,n.validationMessage]))).toEqual([]);
  page.once('dialog',d=>d.accept());
  await submit.click();
 }
 if(scenario==='timeout'){
  await expect(modal.getByText('結果尚未確認，請關閉視窗並回快照清單核對，不要直接重送。')).toBeVisible();
  await expect(submit).toBeDisabled();
  await expect(dismiss).toBeDisabled();
  expect(calls.filter(row=>row.action==='admin.booking.receipt.register')).toHaveLength(1);
  await page.evaluate(()=>window.dispatchEvent(new CustomEvent('native-admin:access-ended')));
  await expect(modal).toHaveCount(0);
  await expect(queue.getByText('合成快照會員')).toHaveCount(0);
 } else {
  await expect(modal).toBeHidden();
  await expect(badge).toHaveText('2');
  await queue.getByRole('button',{name:'查看紀錄'}).click();
  await expect(page.locator('#accessibleAdminRecordImage')).toBeVisible();
  if(neutral){
   await expect(page.locator('#accessibleAdminRecordStats').getByText('新增點數')).toBeHidden();
   await expect(page.locator('#accessibleAdminRecordStats').getByText('服務時間')).toBeHidden();
  }
 }
});

for(const fromCalendar of [false,true]) test('AC-QUEUE-ACTIONS: confirmed booking keeps shared action order, calendar='+fromCalendar,async({page})=>{
 const id='70000000-0000-4000-8000-000000000069';
 const booking={bookingId:id,status:'confirmed',bookingSource:'member',bookingDate:'2099-01-09',
  startTime:'10:00',endTime:'10:30',updatedAt:'2099-01-08T02:00:00.123456Z',memberDisplayName:'合成待結算'};
 const {queueTab,calls}=await openRootPending(page,{featureOverrides:{events:true},
  onStatusRecords:({ok})=>ok({bookings:[booking]}),
  onEditList:({ok})=>ok({bookings:[booking],groups:{}}),
  onRecordDetail:({ok})=>ok({bookingId:id,updatedAt:booking.updatedAt,frontdeskReplacement:false,
   contact:{bookingId:id},group:{partySize:0,participants:[]}})});
 await queueTab.click();
 if(fromCalendar){
  await openRootCalendarDate(page,booking.bookingDate);
 }else await page.locator('[data-booking-filter=confirmed]').click();
 const card=page.locator('[data-booking-id="'+id+'"]');
 await card.locator('summary').click();
 await expect(card.locator(':scope > .booking-admin-actions')).toHaveCount(1);
 await expect(card.locator(':scope > .booking-admin-actions button')).toHaveText(['修改預約票券','爽約','確認服務完成','取消預約']);
 expect(calls.some(c=>/^admin\.booking\.status\.(complete|cancel)/.test(c.action))).toBe(false);
});

for(const mode of ['active','disabled','uncertain']) test('native root dated confirmed booking offers the ordinary settlement action: '+mode,async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000059';
 const item={serviceId:'70000000-0000-4000-8000-000000000060',serviceTitle:'合成結算服務',
  unitDurationMinutes:30,unitPriceAmount:500,quantity:1};
 const updatedAt='2099-01-01T00:00:00.000Z';
 const booking={bookingId,bookingDate:'2026-12-19',startTime:'10:00',endTime:'10:30',status:'confirmed',
  bookingSource:'member',partySize:1,memberDisplayName:'合成待結算',updatedAt,
  editCapabilities:{technician:false,items:false}};
 const group={partySize:1,participants:[{position:1,technicianName:'合成技師',gender:'female',items:[item]}]};
 let completed=false;
 const {queueTab,calls}=await openRootPending(page,{onEditList:({ok})=>ok({
  bookings:completed?[]:[booking],groups:completed?{}:{[bookingId]:group},
 }),onCompletion:({ok,body,r})=>{
  expect(new URL(r.request().url()).pathname).toBe('/functions/v1/platform-api');
  expect(body).toMatchObject({bookingId,expectedUpdatedAt:updatedAt});
  if(body.action.endsWith('.preview'))return ok({booking,group});
  expect(body.adminNote).toBe('核對結算');
  if(mode==='disabled'&&!body.confirmDisabledMember)
   return r.fulfill({status:409,headers:{'Access-Control-Allow-Origin':base},json:{
    ok:false,error:{code:'BOOKING_DISABLED_MEMBER_CONFIRM_REQUIRED',message:'會員已停用'},
   }});
  if(mode==='uncertain')
   return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},json:{
    ok:false,error:{code:'GATEWAY_TIMEOUT',message:'資料未確認'},
   }});
  completed=true;
  return ok({booking:{bookingId,status:'completed'},settlement:{serviceMinutes:30}});
 }});
 await queueTab.click();
 await openRootCalendarDate(page,'2026-12-19');
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await expect(card).toBeVisible();
 await card.locator('summary').click();
 expect(calls.filter(row=>row.action.startsWith('admin.booking.status.complete'))).toHaveLength(0);
 await card.getByLabel('管理端說明（選填）').fill('核對結算');
 await card.getByRole('button',{name:'確認服務完成',exact:true}).click();
 const modal=page.locator('#bookingAdminCrudModal');
 await expect(modal.getByText('完成結算預覽')).toBeVisible();
 await expect(modal.getByText('合成結算服務')).toBeVisible();
 await expect(modal.getByText('服務 30 分鐘')).toBeVisible();
 await expect(modal.getByText('核對結算',{exact:true})).toBeVisible();
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('完成結算預覽');await dialog.accept();});
 const submit=modal.getByRole('button',{name:'確認完成並結算'});
 await submit.click();
 const writes=()=>calls.filter(row=>row.action==='admin.booking.status.complete');
 if(mode==='disabled'){
  const acknowledgment=modal.getByRole('button',{name:'確定結算（不發會員獎勵）'});
  await expect(acknowledgment).toBeVisible();
  expect(writes().map(row=>row.confirmDisabledMember)).toEqual([undefined]);
  expect(completed).toBe(false);
  await acknowledgment.click();
  expect(writes().map(row=>row.confirmDisabledMember)).toEqual([undefined,true]);
 }else if(mode==='uncertain'){
  await expect(modal.locator('[data-modal-message]')).toContainText('無法確認操作結果');
  await expect(submit).toBeDisabled();
  expect(writes()).toHaveLength(1);
  expect(completed).toBe(false);
  return;
 }
 await expect(modal).toBeHidden();
 await expect(card).toHaveCount(0);
 expect(calls.filter(row=>row.action==='admin.booking.status.complete.preview')).toHaveLength(1);
 expect(writes()).toHaveLength(mode==='disabled'?2:1);
});

for (const mode of ['active','confirmed','uncertain','late']) test('native status history settlement respects current view and version: '+mode,async({page})=>{
 const id='70000000-0000-4000-8000-000000000069';
 const version='2099-01-08T02:00:00.123456Z';
 const booking={bookingId:id,status:'confirmed',bookingSource:'member',bookingDate:'2099-01-09',
  startTime:'10:00',endTime:'10:30',updatedAt:version,memberDisplayName:'合成待結算'};
 const other=(end,fields)=>({...booking,bookingId:id.slice(0,-2)+end,...fields});
 const group={partySize:1,participants:[{position:1,technicianName:'合成技師',gender:'female',items:[
  {serviceId:'70000000-0000-4000-8000-000000000060',serviceTitle:'合成結算服務',unitDurationMinutes:30,unitPriceAmount:500,quantity:1},
 ]}]};
 const view=mode==='confirmed'?'confirmed':'all';
 let complete=false, resume, requested;
 const gate=new Promise(resolve=>{resume=resolve;});
 const started=new Promise(resolve=>{requested=resolve;});
 const {queueTab,calls}=await openRootPending(page,{
  onStatusRecords:({ok,body})=>ok({bookings:body.view==='no_show'?[]:body.view==='confirmed'?(complete?[]:[booking]):[
   {...booking,status:complete?'completed':'confirmed'},other('70',{bookingSource:'phone'}),
   other('71',{cancellationRequestedAt:version}),other('72',{status:'no_show'}),
   other('73',{receiptSubmissionId:'BR-'+'e'.repeat(32)}),
  ]}),
  onRecordDetail:({ok,body})=>ok({bookingId:body.bookingId,updatedAt:version,partySize:1,
   frontdeskReplacement:false,contact:{bookingId:body.bookingId},group}),
  onCompletion:async({ok,body})=>{
   expect(body).toMatchObject({bookingId:id,expectedUpdatedAt:version,workbenchSession:'d'.repeat(64)});
   if(body.action.endsWith('.preview')){
    if(mode==='late'){requested();await gate;}
    return ok({booking,group});
   }
   if(mode==='uncertain')return ok({unexpected:true});
   complete=true;
   return ok({booking:{bookingId:id,status:'completed'}});
  },
 });
 await queueTab.click();
 await page.locator('[data-booking-filter='+view+']').click();
 const row=id=>page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 for(const end of view==='all'?['70','71','72','73']:[]){
  const extra=row(id.slice(0,-2)+end);
  await extra.locator('summary').click();
  await expect(extra.getByRole('button',{name:'確認服務完成'})).toHaveCount(0);
 }
 const card=row(id);
 await card.locator('summary').click();
 await card.getByRole('button',{name:'確認服務完成'}).click({timeout:2500});
 const modal=page.locator('#bookingAdminCrudModal');
 if(mode==='late'){
  await started;
  await page.locator('[data-booking-filter=no_show]').click();
  const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.status.complete.preview');
  resume();
  await response;
  await expect(card).toHaveCount(0);
  await expect(modal).toBeHidden();
  return;
 }
 await expect(modal.getByText('合成結算服務')).toBeVisible();
 const submit=modal.getByRole('button',{name:'確認完成並結算'});
 page.once('dialog',dialog=>dialog.accept());
 await submit.click();
 if(mode==='uncertain'){
  await expect(modal.locator('[data-modal-message]')).toContainText('無法確認結算結果');
  await expect(submit).toBeDisabled();
  await modal.getByRole('button',{name:'返回'}).click();
  await expect(card).toHaveCount(0);
  expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['all']);
 }else{
  await expect(modal).toBeHidden();
  if(view==='confirmed')await expect(card).toHaveCount(0);
  else {
   await card.locator('summary').click();
   await expect(card.locator('.booking-admin-status.status-completed')).toHaveText('服務已完成');
  }
  expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual([view,view]);
 }
 expect(calls.filter(row=>row.action==='admin.booking.status.complete')).toHaveLength(1);
});

for (const mode of ['pending','confirmed','dated','all','grace','early','policy-error','uncertain','late','revoked'])
test('native booking no-show retains scope and requires manual confirmation: '+mode,async({page})=>{
 const id='70000000-0000-4000-8000-000000000088';
 const version='2099-01-08T02:00:00.123456Z';
 const pending=mode==='pending';
 const day=mode==='dated';
 const settled=['confirmed','uncertain','all','revoked'].includes(mode)||day||pending;
 const view=mode==='all'?'all':'confirmed';
 let sent=false,requestPolicy=false,release,signalRead;
 const fence=new Promise(resolve=>{release=resolve;});
 const policyRead=new Promise(resolve=>{signalRead=resolve;});
 const startMs=Date.now()+(mode==='early'?3600000:mode==='grace'?-60000:mode==='pending'||mode==='confirmed'?-1200000:-7200000);
 const startAt=new Date(startMs).toISOString(),endAt=new Date(startMs+1800000).toISOString();
 const booking={bookingId:id,updatedAt:version,bookingSource:'member',status:pending?'pending':'confirmed',
  bookingDate:'2099-01-08',startTime:'10:00',endTime:'10:30',startAt,endAt,
  memberDisplayName:'合成爽約驗證',partySize:1,editCapabilities:{items:false,technician:false}};
 const {queueTab,calls}=await openRootPending(page,{
  onStatusRecords:({ok,body})=>ok({bookings:sent||body.view==='no_show'?[]:body.view==='all'?[booking,
    {...booking,bookingId:id.slice(0,-2)+'89',bookingSource:'phone'},
    {...booking,bookingId:id.slice(0,-2)+'90',receiptSubmissionId:'BR-'+'e'.repeat(32)},
    {...booking,bookingId:id.slice(0,-2)+'91',cancellationRequestedAt:version},
  ]:[booking]}),
  onRecordDetail:({ok,body})=>ok({bookingId:body.bookingId,updatedAt:version,frontdeskReplacement:false,contact:{bookingId:body.bookingId},group:{participants:[],partySize:0}}),
  onRead:({ok})=>ok({bookings:pending&&!sent?[booking]:[],rejectionReasons:[]}),
  onEditList:({ok})=>ok({bookings:sent?[]:[booking],groups:{}}),
  onRisk:async({r,ok})=>{
   if(!requestPolicy)return ok({policy:{enabled:false}});
   if(mode==='late'){signalRead();await fence;}
   if(mode==='policy-error')return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NETWORK',message:'無法讀取爽約規則'}}});
   return ok({policy:{enabled:mode==='grace',grace_minutes:mode==='grace'?60:0}});
  },
  onNoShow:({ok,r,body})=>{
   expect(body).toMatchObject({bookingId:id,expectedUpdatedAt:version,adminNote:'測試已人工核對'});
   if(mode==='revoked')return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'預約權限已停用'}}});
   if(mode==='uncertain')return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'GATEWAY_TIMEOUT'}}});
   sent=true;return ok({booking:{bookingId:id,status:'no_show'},alreadyApplied:false});
  },
 });
 await queueTab.click();
 if(day){
   await openRootCalendarDate(page,booking.bookingDate);
 }else if(!pending)await page.locator('[data-booking-filter='+view+']').click();
 if(mode==='all'){
   for(const suffix of ['89','90','91']){
     const row=page.locator('#bookingAdminQueue [data-booking-id="'+id.slice(0,-2)+suffix+'"]');
     await row.locator('summary').click();
     await expect(row.getByRole('button',{name:'爽約',exact:true})).toHaveCount(0);
   }
 }
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await card.locator('summary').click();
 const action=card.getByRole('button',{name:'爽約',exact:true});
 await expect(action).toBeVisible({timeout:2800});
 const modal=page.locator('#bookingAdminCrudModal');
 if(mode==='early'){
   await expect(action).toBeDisabled();
   await expect(modal).toBeHidden();
 }else{
   if(settled)await card.getByLabel('管理端說明（選填）').fill('測試已人工核對');
   requestPolicy=true;
   await action.click();
   if(mode==='late'){
     await policyRead;
     await page.locator('[data-booking-filter=no_show]').click();
     const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.risk.get');
     release();await response;
     await expect(card).toHaveCount(0);
     await expect(modal).toBeHidden();
   }else if(mode==='grace'||mode==='policy-error'){
     await expect(page.locator('#bookingAdminQueueMessage')).toContainText(mode==='grace'?'60 分鐘寬限':'無法讀取爽約規則');
     await expect(modal).toBeHidden();
   }else{
     const submit=modal.getByRole('button',{name:'確認標記爽約'});
     await expect(modal).toBeVisible();
     await expect(submit).toBeDisabled();
     let prematureDialog=false;
     const discardPremature=async dialog=>{prematureDialog=true;await dialog.dismiss();};
     page.on('dialog',discardPremature);
     await modal.locator('form').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true})));
     page.off('dialog',discardPremature);
     expect(prematureDialog).toBe(false);
     expect(calls.filter(c=>c.action==='admin.booking.status.no-show')).toHaveLength(0);
     await modal.getByRole('checkbox',{name:/我已人工核對/}).check();
     await expect(submit).toBeEnabled();
     // The shared capture handler still requires a second, explicit
     // confirmation. Playwright otherwise auto-dismisses native dialogs.
     let dismissed=false,accepted=false;
     page.once('dialog',async dialog=>{expect(dialog.message()).toContain('確認標記爽約');dismissed=true;await dialog.dismiss();});
     await submit.click();
     expect(dismissed).toBe(true);
     await expect(modal).toBeVisible();await expect(submit).toBeEnabled();
     expect(calls.filter(c=>c.action==='admin.booking.status.no-show')).toHaveLength(0);
     page.once('dialog',async dialog=>{expect(dialog.message()).toContain('確認標記爽約');accepted=true;await dialog.accept();});
     await submit.click();expect(accepted).toBe(true);
     if(mode==='uncertain'){
       await expect(submit).toBeDisabled();
       await expect(modal.getByRole('button',{name:'返回'})).toBeEnabled();
       await modal.getByRole('button',{name:'返回'}).click();
     }else await expect(modal).toBeHidden();
     await expect(card).toHaveCount(0);
     if(mode==='revoked')await expect(page.locator('#bookingAdminQueueMessage')).toContainText('預約權限已停用');
     if(mode==='all')expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['all','all']);
     if(mode==='confirmed')expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['confirmed','confirmed']);
   }
 }
 expect(calls.filter(c=>c.action==='admin.booking.status.no-show')).toHaveLength(settled?1:0);
});

for(const mode of ['pending','day','all','conflict','revoked','uncertain'])
test('AC509-003 native pending cancellation at start uses the selected version: '+mode,async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000509',updatedAt='2026-12-29T02:00:00.123456Z';
 const booking={bookingId,updatedAt,status:'pending',memberDisplayName:'合成預約人',
  bookingDate:'2026-12-29',startTime:'15:00',endTime:'15:30',startAt:'2026-12-29T15:00:00'};
 await page.clock.setFixedTime(new Date('2026-12-29T15:00:00+08:00'));
 let cancelled=false;
 const list=({ok})=>ok({bookings:cancelled?[]:[{...booking,bookingSource:'member'}],groups:{}});
 const {queueTab,calls}=await openRootPending(page,{
  onRead:({ok})=>ok({bookings:cancelled?[]:[booking],rejectionReasons:[]}),
  onEditList:list,onStatusRecords:list,
  onRecordDetail:({ok})=>ok({bookingId,updatedAt,frontdeskReplacement:false,contact:{bookingId},group:{participants:[],partySize:0}}),
  onDirectCancel:({r,ok,body,shop})=>{
    expect(body).toEqual({action:'admin.booking.status.cancel',business:shop,surface:'admin',workbenchSession:'d'.repeat(64),
      bookingId,expectedUpdatedAt:updatedAt,adminNote:'取消測試'});
    if(mode==='uncertain')return r.abort();
    if(mode==='conflict'||mode==='revoked')return r.fulfill({status:mode==='conflict'?409:403,
      headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:mode==='conflict'?'BOOKING_CONFLICT':'PLATFORM_FEATURE_DISABLED',message:'請重新讀取'}}});
    cancelled=true;
    return ok({booking:{bookingId,status:'cancelled'}});
  },
 });
 await queueTab.click();
 if(mode==='day')await openRootCalendarDate(page,booking.bookingDate);
 if(mode==='all')await page.locator('[data-booking-filter=all]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await card.locator('summary').click();
 if(mode==='pending'){
   await page.locator('[data-booking-filter=pending]').click();
   await expect(page.locator('#bookingAdminQueueMessage')).toContainText('待確認預約已更新');
 }
 const action=card.getByRole('button',{name:'取消預約',exact:true});
 await expect(action).toBeEnabled();
 await card.getByLabel('管理端說明（選填）').fill('取消測試');
 page.once('dialog',async d=>{expect(d.message()).toContain('取消預約');await d.dismiss();});
 await action.click();
 expect(calls.filter(c=>c.action==='admin.booking.status.cancel')).toHaveLength(0);
 page.once('dialog',d=>d.accept());
 await action.click();
 await expect(card).toHaveCount(0);
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText(cancelled?'已取消預約':mode==='uncertain'?'無法確認':'請重新讀取');
 if(mode==='all'||mode==='day'){
   await page.locator('[data-booking-filter=pending]').click();
   await expect(card).toHaveCount(0);
 }
 expect(calls.filter(c=>c.action==='admin.booking.status.cancel')).toHaveLength(1);
 expect(calls.filter(c=>['admin.booking.status.update','admin.booking.status.no-show'].includes(c.action))).toHaveLength(0);
});

for(const otherStatus of ['pending','confirmed'])
test('AC509-007 native date queue keeps the next unchanged card usable after a cancellation: '+otherStatus,async({page})=>{
 await page.clock.setFixedTime(new Date('2026-12-29T15:01:00+08:00'));
 const updatedAt='2026-12-29T02:00:00.123456Z';
 const rows=[1,2].map(i=>({bookingId:'70000000-0000-4000-8000-00000000050'+i,updatedAt,status:'pending',
  memberDisplayName:'合成預約人'+i,bookingDate:'2026-12-29',startTime:'15:00',endTime:'15:30',startAt:'2026-12-29T15:00:00'}));
 rows[1].status=otherStatus;
 const ids=rows.map(b=>b.bookingId);
 const {queueTab,calls}=await openRootPending(page,{
  onRead:({ok})=>ok({bookings:rows.filter(b=>b.status==='pending'),rejectionReasons:[]}),
  onEditList:({ok})=>ok({bookings:rows.map(b=>({...b,bookingSource:'member'})),groups:{}}),
  onDirectCancel:({ok,body})=>{
   expect(body.bookingId).toBe(rows[0].bookingId);
   expect(body.expectedUpdatedAt).toBe(updatedAt);
   rows.shift();
   return ok({booking:{bookingId:body.bookingId,status:'cancelled'}});
  },
 });
 await queueTab.click();
 await openRootCalendarDate(page,'2026-12-29');
 page.on('dialog',d=>d.accept());
 for(const id of ids){
   const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
   await card.locator('summary').click();
   if(id===ids[1]&&otherStatus==='confirmed'){
     await card.getByRole('button',{name:'爽約',exact:true}).click();
     await expect(page.locator('#bookingAdminCrudModal')).toBeVisible();
     expect(calls.filter(c=>c.action==='admin.booking.status.no-show')).toHaveLength(0);
     break;
   }
   await card.getByRole('button',{name:'取消預約',exact:true}).click();
   await expect(page.locator('body[data-admin-booking-pending]')).toHaveCount(0);
   await expect(card).toHaveCount(0);
 }
 expect(calls.filter(c=>c.action==='admin.booking.status.cancel').map(c=>c.bookingId)).toEqual(otherStatus==='confirmed'?[ids[0]]:ids);
});

for (const mode of ['member','phone','dated','uncertain','revoked','ineligible'])
test('native direct cancellation confirms and retains selected merchant: '+mode,async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000095', updatedAt='2099-01-08T02:00:00.123456Z';
 const booking={bookingId,updatedAt,bookingDate:'2099-01-08',startTime:'10:00',endTime:'10:30',
  status:'confirmed',bookingSource:mode==='phone'?'phone':'member', ...(mode==='ineligible'?{cancellationRequestedAt:updatedAt}:{})};
 let cancelled=false;
 const {queueTab,calls}=await openRootPending(page,{
  onEditList:({ok})=>ok({bookings:cancelled?[]:[booking],groups:{}}),
  onStatusRecords:({ok})=>ok({bookings:cancelled?[]:[booking]}),
  onRecordDetail:({ok})=>ok({bookingId,updatedAt,frontdeskReplacement:false,contact:{bookingId},group:{participants:[],partySize:0}}),
  onDirectCancel:({ok,r,body,shop})=>{
   expect(body).toEqual({action:'admin.booking.status.cancel',business:shop,surface:'admin',
    workbenchSession:'d'.repeat(64),bookingId,expectedUpdatedAt:updatedAt,adminNote:'合成取消理由'});
   if(mode==='uncertain'||mode==='revoked')return r.fulfill({status:mode==='uncertain'?504:403,
    headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'權限已停用'}}});
   cancelled=true;return ok({booking:{bookingId,status:'cancelled'}});
  },
 });
 await queueTab.click();
 if(mode==='dated'){
  await openRootCalendarDate(page,booking.bookingDate);
 }else await page.locator('[data-booking-filter=confirmed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await card.locator('summary').click();
 const action=card.getByRole('button',{name:mode==='phone'?'取消登記預約':'取消預約',exact:true});
 if(mode==='ineligible'){
   await expect(action).toHaveCount(0);
   expect(calls.filter(c=>c.action==='admin.booking.status.cancel')).toHaveLength(0);
   return;
 }
 await card.getByLabel('管理端說明（選填）').fill('合成取消理由');
 page.once('dialog',async d=>{expect(d.message()).toContain(mode==='phone'?'取消登記預約':'取消預約');await d.dismiss();});
 await action.click();
 expect(calls.filter(c=>c.action==='admin.booking.status.cancel')).toHaveLength(0);
 page.once('dialog',d=>d.accept());
 await action.click();
 await expect(card).toHaveCount(0);
 const message=page.locator('#bookingAdminQueueMessage');
 await expect(message).toContainText(mode==='uncertain'?'無法確認':mode==='revoked'?'權限已停用':'已取消預約');
 expect(calls.filter(c=>c.action==='admin.booking.status.cancel')).toHaveLength(1);
 if(mode==='dated')expect(calls.filter(c=>c.action==='admin.booking.participants.edit-list').map(c=>c.date)).toEqual([booking.bookingDate,booking.bookingDate]);
 else expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(cancelled?['confirmed','confirmed']:['confirmed']);
});

for(const mode of ['confirmed','pending','off','uncertain','late-close','late-switch'])
test('native booking benefits use the ordinary ticket editor, scoped: '+mode,async({page})=>{
 const id='70000000-0000-4000-8000-000000000092', updatedAt='2099-01-08T02:00:00.123456Z';
 const pending=mode==='pending';
 const booking={bookingId:id,updatedAt,status:pending?'pending':'confirmed',bookingSource:pending?undefined:'member',
  bookingDate:'2099-01-08',startTime:'10:00',endTime:'10:30',memberDisplayName:'合成測試',benefits:[],items:[]};
 let saved=false, releaseRead, signalRead;
 const gate=new Promise(resolve=>{releaseRead=resolve;});
 const started=new Promise(resolve=>{signalRead=resolve;});
 const {queueTab,calls}=await openRootPending(page,{
  featureOverrides:{events:mode!=='off'},
  onRead:({ok})=>ok({bookings:pending?[booking]:[],rejectionReasons:[]}),
  onStatusRecords:({ok,body})=>ok({bookings:saved||body.view!=='confirmed'?[]:[
   booking,
   {...booking,bookingId:id.slice(0,-1)+'3',bookingSource:'phone'},
   {...booking,bookingId:id.slice(0,-1)+'4',receiptSubmissionId:'BR-'+'e'.repeat(32)},
   {...booking,bookingId:id.slice(0,-1)+'5',cancellationRequestedAt:updatedAt},
  ]}),
  onRecordDetail:({ok,body})=>ok({bookingId:body.bookingId,updatedAt,frontdeskReplacement:false,contact:{bookingId:body.bookingId},group:{participants:[],partySize:0}}),
  onBenefitsList:async({ok,body,shop})=>{
   expect(body).toEqual({action:'admin.booking.benefits.list',business:shop,surface:'admin',workbenchSession:'d'.repeat(64),bookingId:id,expectedUpdatedAt:updatedAt});
   signalRead();
   if(mode.startsWith('late'))await gate;
   return ok({booking,catalog:{items:[
    {kind:'event',selectionId:'event-id',title:'合成活動券',selectable:true},
    {kind:'points',selectionId:'point-id',title:'未開通票券',selectable:true},
   ]}});
  },
  onBenefitsUpdate:({ok,r,body,shop})=>{
   expect(body).toEqual({action:'admin.booking.benefits.update',business:shop,surface:'admin',workbenchSession:'d'.repeat(64),bookingId:id,expectedUpdatedAt:updatedAt,benefits:[{kind:'event',id:'event-id'}]});
   if(mode==='uncertain') return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'GATEWAY_TIMEOUT'}}});
   saved=true;return ok({booking:{bookingId:id,updatedAt:'2099-01-08T02:01:00.123456Z'}});
  },
 });
 await queueTab.click();
 if(!pending)await page.locator('[data-booking-filter=confirmed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+id+'"]');
 await card.locator('summary').click();
 const action=card.getByRole('button',{name:'修改預約票券',exact:true}), modal=page.locator('#bookingAdminCrudModal');
 if(mode==='off'){
  await expect(action).toHaveCount(0);
  expect(calls.filter(c=>c.action==='admin.booking.benefits.list')).toHaveLength(0);
  return;
 }
 if(mode==='confirmed')for(const suffix of ['3','4','5']){
  await expect(page.locator('#bookingAdminQueue [data-booking-id="'+id.slice(0,-1)+suffix+'"] [data-booking-benefits-action]')).toHaveCount(0);
 }
 if(mode==='confirmed'){
  await page.locator('[data-booking-filter=confirmed]').click();
  await expect(page.locator('#bookingAdminQueueMessage')).toContainText('已更新');
  await card.locator('summary').click();
 }
 await action.click();
 await started;
 if(mode.startsWith('late')){
  if(mode==='late-close')await modal.locator('#bookingAdminCrudModalClose').click();
  else await page.locator('[data-booking-filter=completed]').evaluate(el=>el.click());
  await expect(modal).toBeHidden();
  const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.benefits.list');
  releaseRead();await response;
  await expect(modal).toBeHidden();
  await expect(modal.getByText('合成活動券',{exact:false})).toHaveCount(0);
  expect(calls.filter(c=>c.action==='admin.booking.benefits.update')).toHaveLength(0);
  return;
 }
 await modal.getByRole('checkbox',{name:/合成活動券/}).check();
 await expect(modal.getByText('未開通票券')).toHaveCount(0);
 page.once('dialog',async d=>{expect(d.message()).toContain('修改預約票券');await d.accept();});
 await modal.getByRole('button',{name:'儲存預約票券'}).click();
 await expect(modal).toBeHidden();
 await expect(page.locator('#bookingAdminQueueMessage')).toContainText(mode==='uncertain'?'無法確認':'已儲存預約票券');
 if(mode==='uncertain')await expect(card).toHaveCount(0);
 expect(calls.filter(c=>c.action==='admin.booking.benefits.update')).toHaveLength(1);
 expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(pending?[]:mode==='uncertain'?['confirmed']:['confirmed','confirmed','confirmed']);
});

for(const mode of ['saved','declined','uncertain','late-preview','phone','snapshot','incomplete','duplicate'])
test('native completed order uses the ordinary correction editor: '+mode,async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000072', updatedAt='2099-01-08T02:00:00.123456Z';
 const next='2099-01-08T02:00:01.123456Z',serviceId='70000000-0000-4000-8000-000000000073';
 const booking={bookingId,updatedAt,status:'completed',bookingSource:mode==='phone'?'phone':'member',
  ...(mode==='snapshot'?{receiptSubmissionId:'BR-'+'d'.repeat(32)}:{}),
  bookingDate:'2099-01-08',startTime:'10:00',endTime:'10:30',memberDisplayName:'合成補正',partySize:1};
 const adjustment={before:{serviceMinutes:30},after:{serviceMinutes:60},serviceMinutesDelta:30,pointDeltas:[],friendBookingBonusMinutesDelta:6};
 let stored=false, read, release, originalPayload;
 const previewRead=new Promise(resolve=>{read=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 const {queueTab,calls}=await openRootPending(page,{
  featureOverrides:{points:true},
  onStatusRecords:({body,ok})=>ok({bookings:body.view==='completed'?[{...booking,updatedAt:stored?next:updatedAt}]:[]}),
  onRecordDetail:({ok})=>ok({bookingId,updatedAt:stored?next:updatedAt,frontdeskReplacement:false,contact:{bookingId},partySize:['incomplete','duplicate'].includes(mode)?2:1,group:{partySize:mode==='duplicate'?2:1,
   participants:Array.from({length:mode==='duplicate'?2:1},()=>({position:1,technicianName:'合成技師',items:[{serviceId,serviceTitle:'推拿',quantity:1,unitDurationMinutes:stored?60:30}]}))}}),
  onCorrection:async({body,r,ok})=>{
   expect(body).toMatchObject({bookingId,expectedUpdatedAt:updatedAt,reason:'核對實際分鐘',participants:[{position:1,items:[{serviceId,minutes:60,quantity:1}]}],requestId:expect.stringMatching(/^correction_[a-f0-9]{32}$/)});
   if(body.action.endsWith('.preview')){
    originalPayload=body;read();
    if(mode==='late-preview')await gate;
    return ok({adjustment,booking:{...booking,memberId:bookingId}});
   }
   expect(body).toEqual({...originalPayload,action:'admin.booking.completed.correct',expectedPreview:adjustment});
   if(mode==='uncertain')return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'GATEWAY_TIMEOUT'}}});
   stored=true;return ok({adjustment,booking:{...booking,updatedAt:next}});
  },
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=completed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await card.locator('summary').click();
 const action=card.getByRole('button',{name:'更正已完成訂單',exact:true});
 if(['phone','incomplete','duplicate'].includes(mode)){await expect(card.getByText('推拿',{exact:false}).first()).toBeVisible();await expect(action).toHaveCount(0);return;}
 await action.click();
 const modal=page.locator('#bookingAdminCrudModal');
 await expect(modal.getByRole('heading',{name:'更正已完成訂單'})).toBeVisible();
 await modal.getByLabel('推拿 實際分鐘').fill('60');
 await modal.locator('[data-correction-reason]').fill('核對實際分鐘');
 page.on('dialog',async d=>{
  expect(d.message()).toContain('回饋好友時數：+6 分鐘');
  await (mode==='declined'?d.dismiss():d.accept());
 });
 await modal.getByRole('button',{name:'預覽並確認補正'}).click();
 await previewRead;
 if(mode==='late-preview'){
  await page.locator('[data-booking-filter=confirmed]').evaluate(el=>el.click());
  await expect(modal).toBeHidden();
  const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.completed.preview');
  release();await response;
 }
 if(mode==='declined')await expect(modal.locator('[data-correction-preview]')).toContainText('差額 +30');
 if(['saved','snapshot','uncertain'].includes(mode)){
  await expect(modal).toBeHidden();
  await expect(page.locator('#bookingAdminQueueMessage')).toContainText(mode==='uncertain'?'無法確認':'已追加補正紀錄');
 }
 expect(calls.filter(c=>c.action==='admin.booking.completed.correct')).toHaveLength(['saved','snapshot','uncertain'].includes(mode)?1:0);
 if(mode==='saved')expect(calls.filter(c=>c.action==='admin.booking.status.records').map(c=>c.view)).toEqual(['completed','completed']);
});

test('AC505-070 native completed order previews the companion’s own correction before a declined save',async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000501',updatedAt='2099-01-08T02:00:00.123456Z';
 const owner='70000000-0000-4000-8000-000000000502',memberId='70000000-0000-4000-8000-000000000503';
 const participantId='70000000-0000-4000-8000-000000000504',pointCardId='70000000-0000-4000-8000-000000000505';
 const serviceId='70000000-0000-4000-8000-000000000506';
 const booking={bookingId,updatedAt,status:'completed',bookingSource:'member',bookingDate:'2099-01-08',
  startTime:'10:00',endTime:'11:00',memberDisplayName:'合成補正',partySize:2};
 const participants=[30,60].map((unitDurationMinutes,i)=>({position:i+1,technicianName:i?'37號':'10號',
  items:[{serviceId,serviceTitle:'推拿',quantity:1,unitDurationMinutes}]}));
 const snapshot=minutes=>({serviceMinutes:30,rewards:[],friendRewards:[],friendRewardMinutes:0,
  additionalNormalRewards:[{memberId,participantId,serviceMinutes:minutes,rewards:minutes?[{pointCardId,points:2}]:[]}]});
 const adjustment={before:snapshot(60),after:snapshot(0),serviceMinutesDelta:0,companionBookingBonusMinutesDelta:-6,
  pointDeltas:[{memberId,pointCardId,cardTitle:'合成卡',delta:-2}]};
 const {queueTab,calls}=await openRootPending(page,{
  featureOverrides:{points:true},
  onStatusRecords:({body,ok})=>ok({bookings:body.view==='completed'?[booking]:[]}),
  onRecordDetail:({ok})=>ok({bookingId,updatedAt,frontdeskReplacement:false,contact:{bookingId},partySize:2,group:{partySize:2,participants}}),
  onCorrection:({ok})=>ok({adjustment,booking:{...booking,memberId:owner}}),
 });
 await queueTab.click();
 await page.locator('[data-booking-filter=completed]').click();
 const card=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await card.locator('summary').click();
 await card.getByRole('button',{name:'更正已完成訂單',exact:true}).click();
 const modal=page.locator('#bookingAdminCrudModal');
 await modal.locator('[data-correction-position="2"]').getByRole('button',{name:'移除 推拿'}).click();
 await modal.locator('[data-correction-reason]').fill('同行服務未完成');
 let confirmation;
 page.once('dialog',async d=>{confirmation=d.message();await d.dismiss();});
 const submit=modal.getByRole('button',{name:'預覽並確認補正'});
 await submit.click();
 const preview=modal.locator('[data-correction-preview]');
 await expect(preview).toContainText('好友同行加贈時數：-6 分鐘');
 await expect(submit).toBeEnabled();
 for(const text of [await preview.innerText(),confirmation]){
  expect(text).toContain('同行會員 1 的會員服務時間：60 → 0 分鐘（差額 -60）');
  expect(text).toContain('同行會員 1 · 合成卡：-2 點');
  expect(text).not.toMatch(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/i);
 }
 expect(calls.filter(c=>c.action.startsWith('admin.booking.completed.'))).toEqual([expect.objectContaining({
  action:'admin.booking.completed.preview',bookingId,expectedUpdatedAt:updatedAt,
  participants:[{position:1,items:[{serviceId,minutes:30,quantity:1}]},{position:2,items:[]}],
 })]);
});

for(const mode of ['history','pending','day','stale','fallback','fallback-expiry','fallback-invalidation','incomplete','legacy','revoked','cancelled'])
test('native collapsed copy reads verified details only on explicit click: '+mode,async({page})=>{
 await page.addInitScript(fallback=>{
  window.ClipboardItem=fallback?undefined:class{constructor(data){this.data=data;}};
  Object.defineProperty(navigator,'clipboard',{value:{
   write:async ([item])=>{const blob=await item.data['text/plain'];(window.fixtureBookingCopies ||= []).push(await blob.text());},
   writeText:async text=>{(window.fixtureBookingCopies ||= []).push(text);},
  }});
 },mode.startsWith('fallback'));
 const bookingId='70000000-0000-4000-8000-000000000184',updatedAt='2099-01-08T02:00:00.123456Z';
 const booking={bookingId,updatedAt,status:mode==='pending'?'pending':mode==='cancelled'?'cancelled':'confirmed',bookingDate:'2099-01-09',
  startTime:'14:30',endTime:'15:30',memberDisplayName:'合成會員',bookingSource:'member'};
 let release,signal;
 const gate=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{signal=resolve;});
 const people=[{position:1,gender:'female',technicianName:'技師甲',items:[{serviceTitle:'合成項目',quantity:1}]}];
 let copyEnabled=true;
 const {queueTab,calls}=await openRootPending(page,{
  onFrontdeskPublic:()=>copyEnabled?{}:{appendFrontdeskCopyLink:false,frontdeskCopyRoute:''},
  onStatusRecords:({body,ok})=>ok({bookings:body.view===(mode==='cancelled'?'all':'confirmed')?[booking]:[]}),
  onRead:({ok})=>ok({bookings:mode==='pending'?[booking]:[],rejectionReasons:[]}),
  onEditList:({ok})=>ok({bookings:[booking],groups:{}}),
  onRecordDetail:async({body,ok,shop,r})=>{
   expect(body).toEqual({action:'admin.booking.record.detail',business:shop,surface:'admin',
    workbenchSession:'d'.repeat(64),bookingId,expectedUpdatedAt:updatedAt});
   signal();
   if(mode==='stale')await gate;
   if(mode==='revoked')return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_FEATURE_DISABLED',message:'預約權限已停用'}}});
   return ok({bookingId,updatedAt,partySize:mode==='incomplete'?2:1,frontdeskReplacement:false,
    contact:{bookingId,contactSurname:'林',contactSalutation:'ms',contactPhone:'0900000033'},
    group:{partySize:mode==='legacy'?0:1,participants:mode==='legacy'?[]:people},
    ...(mode==='legacy'?{legacyCopyParticipants:people}:{})});
  },
 });
 await queueTab.click();
 if(mode==='day'){
  await openRootCalendarDate(page,booking.bookingDate);
 }else if(mode!=='pending')await page.locator(mode==='cancelled'?'[data-booking-filter=all]':'[data-booking-filter=confirmed]').click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 const copy=row.locator('summary .booking-copy-button');
 await expect(copy).toBeVisible();
 await expect(row).not.toHaveAttribute('open','');
 expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(0);
 await copy.click();
 await started;
 if(mode==='stale'){
  await page.locator('[data-booking-filter=completed]').click();
  const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.record.detail');
  release();await response;
  await expect(row).toHaveCount(0);
 }else if(mode==='revoked'){
  await expect(row).toHaveCount(0);
  await expect(page.locator('#bookingAdminQueueMessage')).toContainText('預約權限已停用');
 }else if(mode==='fallback-expiry'){
  await expect(copy).toHaveText('再點一次複製');
  await expect(copy).toHaveText('複製預約內容',{timeout:9500});
  expect(await page.evaluate(()=>window.fixtureBookingCopies||[])).toHaveLength(0);
  await copy.click();
  await expect(copy).toHaveText('再點一次複製');
  expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(2);
  return;
 }else if(mode==='fallback-invalidation'){
  await expect(copy).toHaveText('再點一次複製');
  copyEnabled=false;
  await page.evaluate(()=>window.BookingCopyText.invalidateFrontdesk());
  await copy.click();
  await expect(copy).toHaveText('再點一次複製');
  expect(await page.evaluate(()=>window.fixtureBookingCopies||[])).toHaveLength(0);
  expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(2);
  await copy.click();
  await expect.poll(()=>page.evaluate(()=>window.fixtureBookingCopies?.length||0)).toBe(1);
  const updated=(await page.evaluate(()=>window.fixtureBookingCopies))[0];
  expect(updated).toContain('預約人：林小姐');
  expect(updated).not.toContain('https://liff.line.me/');
  return;
 }else if(mode==='incomplete'){
  await expect(copy).toHaveText('無法複製，請更新預約');
 }else{
  if(mode==='fallback'){
   await expect(copy).toHaveText('再點一次複製');
   expect(await page.evaluate(()=>window.fixtureBookingCopies||[])).toHaveLength(0);
   await copy.click();
  }
  await expect.poll(()=>page.evaluate(()=>window.fixtureBookingCopies?.length||0)).toBe(1);
  const text=(await page.evaluate(()=>window.fixtureBookingCopies))[0];
  expect(text).toContain('預約人：林小姐\n電話：0900000033');
  if(mode==='cancelled')expect(text).toMatch(/^------取消預約-----\n/);
  await expect(row).not.toHaveAttribute('open','');
  await expect(row).not.toContainText('0900000033');
  expect(await row.evaluate(el=>el.outerHTML)).not.toContain('0900000033');
 }
 if(['stale','incomplete','revoked'].includes(mode))expect(await page.evaluate(()=>window.fixtureBookingCopies||[])).toHaveLength(0);
 expect(calls.filter(c=>c.action==='admin.booking.record.detail')).toHaveLength(1);
});

for(const mode of ['manual','manual-points','services','none','uncertain','late','catalog-error'])
test('native Member 360 grant notifies without conflating award: '+mode,async({page})=>{
 const calls=[],shop='native-grant-notice-ui',lineUserId='U'+'9'.repeat(32);
 const member={lineUserId,displayName:'合成會員',memberCode:'MEM-NOTICE',status:'active',membershipStatus:'active'};
 const features={membership:true,points:true,booking:true,events:false,calendar:false};
 const one={presetId:'preset-first',title:'預設通知一',message:'合成發放通知一',status:'active'};
 const two={presetId:'preset-second',title:'預設通知二',message:'合成發放通知二',status:'active'};
 const service={serviceId:'70000000-0000-4000-8000-000000000099',title:'合成服務',durationMinutes:30,quantity:1};
 const preview={items:[service],points:[],serviceMinutes:30};
 const memberPage={page:1,pageSize:100,total:1,totalPages:1};
 let signal,release;
 const started=new Promise(resolve=>{signal=resolve;});
 const gate=new Promise(resolve=>{release=resolve;});
 await page.addInitScript(business=>sessionStorage.setItem('platform-native-workbench-session-v1',JSON.stringify({
  business,surface:'admin',session:'d'.repeat(64),sessionExpiresAt:new Date(Date.now()+120000).toISOString()})),shop);
 await page.route('**/config/config.json',r=>r.fulfill({json:{
  supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
  supabasePublishableKey:'sb_publishable_fixture',adminLiffId:'2010791619-admin',
 }}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({body:'window.liff={init:()=>{throw Error("unexpected merchant login");}}'}));
 await page.route('https://fixture.supabase.co/functions/v1/**',async r=>{
  const b=r.request().postDataJSON();calls.push(b);
  const ok=data=>r.fulfill({json:{ok:true,data},headers:{'Access-Control-Allow-Origin':base}});
  if(b.action==='platform.admin-login.public')return ok({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.business.public')return ok({business:shop,name:'商家',features});
  expect(b).toMatchObject({business:shop,surface:'admin',workbenchSession:'d'.repeat(64)});
  expect(b).not.toHaveProperty('idToken');
  const cards=[{cardId:'card-notice',title:'合成集點卡',status:'active',stampsPerCard:5}];
  if(b.action==='admin.bootstrap')return ok({authorization:'platform-root',business:{slug:shop,name:'商家'},role:'總管理員',
   features,memberPage,stats:{},members:[],tierSettings:[],cards,tickets:[],eventTickets:[],calendarItems:[],messagePresets:[]});
  if(b.action==='admin.pointcards.list')return ok({cards});
  if(b.action==='admin.members.list')return ok({members:[member],memberPage});
  if(b.action==='admin.member-records.list')return ok({member,records:{},counts:{}});
  if(b.action==='admin.member-grants.notice-presets'){
   signal();if(mode==='late')await gate;
   if(mode==='catalog-error')return r.fulfill({status:503,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'PLATFORM_DATABASE_UNAVAILABLE'}}});
   return ok({presets:[one,two,{...two,presetId:'archived',title:'停用通知',status:'archived'}]});
  }
  if(b.action==='admin.service-grants.catalog')return ok({services:[service]});
  if(b.action==='admin.service-grants.preview'){expect(b).not.toHaveProperty('messagePresetId');return ok({preview});}
  if(['admin.service-grants.add','admin.member-grants.add'].includes(b.action)){
   expect(b.lineUserId).toBe(lineUserId);
   expect(b.requestId).toMatch(/^[0-9a-f-]{36}$/);
   if(mode==='services')expect(b).toMatchObject({action:'admin.service-grants.add',messagePresetId:two.presetId,expectedPreview:preview});
   else if(mode==='manual-points')expect(b).toMatchObject({points:[{cardId:'card-notice',amount:2}],messagePresetId:one.presetId});
   else expect(b.serviceTime).toEqual({minutes:30});
   if(['none','catalog-error'].includes(mode))expect(b).not.toHaveProperty('messagePresetId');
   else if(mode!=='services')expect(b.messagePresetId).toBe(one.presetId);
   if(mode==='uncertain')return r.fulfill({status:504,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NETWORK'}}});
   return ok({member,grant:{preview},notification:{status:mode==='services'?'failed':mode==='catalog-error'?'skipped':'sent'}});
  }
  return r.fulfill({status:403,headers:{'Access-Control-Allow-Origin':base},json:{ok:false,error:{code:'NOT_ALLOWED'}}});
 });
 await page.goto(base+'/admin/?business='+shop+'&platformWorkbench=1');
 await page.locator('#memberDirectoryTab').click();
 await page.getByRole('button',{name:'會員 360',exact:true}).click();
 await page.locator('#memberRecordsModal').getByRole('button',{name:'＋ 發放',exact:true}).click();
 await started;
 const modal=page.locator('#grantModal'), preset=modal.locator('#grantMessagePreset');
 if(mode==='late'){
  await modal.locator('#closeGrantModal').click();
  const response=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.member-grants.notice-presets');
  release();await response;
  await expect(modal).toBeHidden();
  await expect(preset.locator('option[value="preset-first"]')).toHaveCount(0);
  return;
 }
 if(mode==='catalog-error'){
  await expect(preset).toBeDisabled();
  await expect(modal.locator('#grantMessagePreview')).toContainText('暫時無法讀取');
 }else{
  await expect(preset).toHaveValue(one.presetId);
  await expect(modal.locator('#grantMessagePreview')).toHaveText(one.message);
 }
 await expect(preset.locator('option[value="archived"]')).toHaveCount(0);
 if(mode==='services'){
  await modal.locator('#grantMode').selectOption('services');
  await modal.locator('[data-service-grant-id]').check();
  await expect(modal.locator('#previewServiceGrantButton')).toHaveCount(0);
  await expect(modal.locator('#grantServicePreview')).toContainText('30 分鐘');
  await preset.selectOption(two.presetId);
 }else if(mode==='manual-points'){
  await modal.locator('#grantStampsEnabled').check();
  await modal.locator('[data-grant-point-field=cardId]').selectOption('card-notice');
  await modal.locator('[data-grant-point-field=amount]').fill('2');
 }else{
  await modal.locator('#grantServiceTimeEnabled').check();
  await modal.locator('#grantServiceTimeMinutes').fill('30');
  if(mode==='none')await preset.selectOption('');
 }
 const save=modal.locator('#saveGrantButton');
 page.on('dialog',d=>d.accept());
 await save.click();
 if(mode==='uncertain'){
  await expect(save).toBeDisabled();
  await expect(modal.locator('#grantFormMessage')).toContainText('重新整理');
  await save.evaluate(button=>button.click());
 }else{
  await expect(modal).toBeHidden();
  const notice=page.locator('#grantSuccessNotice');
  await expect(notice).toContainText('發放完成');
  await expect(notice).toContainText(mode==='services'?'LINE 通知發送失敗':mode==='catalog-error'?'LINE 通知未送出':'LINE 通知已送出');
 }
 expect(calls.filter(b=>['admin.service-grants.add','admin.member-grants.add'].includes(b.action))).toHaveLength(1);
});

test('AC-895-ROUND2 existing chat names cancel back to the prior value and the single save sits below quota',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay" class="root-mobilerun-settings"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  let names=['甲櫃檯','乙櫃檯'],enabled=true;
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.saveEnabled')){names=body.names;enabled=body.enabled;}
   return {names,mode:enabled?'dedicated':'off',configured:true,revision:'v1',epoch:'e1',testDispatchAvailable:enabled,
    activation:{state:enabled?'active':'route_required',enabled},quota:{unlimited:false,available:3,reserved:0,revision:'q'}};
  },{id:'shop-one',name:'商家甲'});
 });
 const dialog=page.locator('#relay'),rows=dialog.getByRole('listitem');
 const field=rows.first().getByRole('textbox');
 const writes=()=>page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).map(c=>c.body));
 await expect(field).toHaveValue('甲櫃檯');await expect(field).not.toBeEditable();
 await rows.first().getByRole('button',{name:'修改',exact:true}).click();
 await expect(field).toBeEditable();await field.fill('暫時名稱');
 await rows.first().getByRole('button',{name:'取消修改',exact:true}).click();
 await expect(field).toHaveValue('甲櫃檯');await expect(field).not.toBeEditable();
 await expect(rows.nth(1).getByRole('textbox')).toHaveValue('乙櫃檯');expect(await writes()).toHaveLength(0);
 await rows.first().getByRole('button',{name:'修改',exact:true}).click();await field.fill('新甲櫃檯');
 await rows.first().getByRole('button',{name:'完成修改',exact:true}).click();await expect(field).not.toBeEditable();
 await rows.first().getByRole('button',{name:'修改',exact:true}).click();await field.fill('第二次暫改');
 await rows.first().getByRole('button',{name:'取消修改',exact:true}).click();await expect(field).toHaveValue('新甲櫃檯');
 const save=dialog.getByRole('button',{name:'儲存',exact:true}),reload=dialog.getByRole('button',{name:'重新讀取',exact:true});
 await expect(save).toHaveCount(1);await expect(reload).toHaveCount(1);
 for(const width of [320,375,768,1280]){
  await page.setViewportSize({width,height:740});
  expect(await dialog.evaluate(el=>{const quota=el.querySelector('.mobilerun-quota-section'),footer=el.querySelector('.form-actions');return !!(quota.compareDocumentPosition(footer)&Node.DOCUMENT_POSITION_FOLLOWING)&&el.scrollWidth<=el.clientWidth+1;})).toBe(true);
 }
 await dialog.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'}).uncheck();await save.click();
 await expect(dialog.getByRole('status').filter({hasText:'已儲存，這間商家不會轉傳'})).toBeVisible();
 expect(await writes()).toEqual([{tenantId:'shop-one',epoch:'e1',revision:'v1',names:['新甲櫃檯','乙櫃檯'],enabled:false,includeQuota:true}]);
 await reload.click();await expect(field).toHaveValue('新甲櫃檯');await expect(field).not.toBeEditable();
});

test('native no-show restore returns corrected row to confirmed, scoped to selected merchant',async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000099',updatedAt='2099-01-08T02:00:00.123456Z';
 let status='no_show';const rowData=()=>({bookingId,updatedAt,bookingDate:'2026-01-08',startTime:'10:00',endTime:'11:00',startAt:'2026-01-08T10:00:00+08:00',endAt:'2026-01-08T11:00:00+08:00',status,bookingSource:'member',memberDisplayName:'合成撤銷爽約',noShowAt:'2026-01-08T11:00:00+08:00',items:[]});
 const {queueTab,calls}=await openRootPending(page,{onRead:({ok})=>ok({bookings:[],rejectionReasons:[]}),onStatusRecords:({body,ok})=>ok({bookings:body.view===status?[rowData()]:[]}),
 onRecordDetail:({ok})=>ok({bookingId,updatedAt,contact:{bookingId},group:{participants:[],partySize:0}}),
 onNoShowRestore:({ok,body})=>{expect(body).toMatchObject({bookingId,expectedUpdatedAt:updatedAt});expect(body.adminNote).toBeUndefined();status='confirmed';return ok({booking:{bookingId,status},alreadyApplied:false});}});
 await queueTab.click();await page.locator('[data-booking-filter=no_show]').click();
 const row=page.locator('#bookingAdminQueue [data-booking-id="'+bookingId+'"]');
 await row.locator('summary').click();await row.getByRole('button',{name:'撤銷爽約'}).click();
 const modal=page.locator('#bookingAdminCrudModal');await expect(modal.locator('[name=reason]')).toHaveCount(0);
 const restore=modal.getByRole('button',{name:'確認撤銷'});
 let dismissed=false,accepted=false;
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('撤銷爽約');dismissed=true;await dialog.dismiss();});
 await restore.click();expect(dismissed).toBe(true);
 await expect(modal).toBeVisible();await expect(restore).toBeEnabled();
 expect(calls.filter(c=>c.action==='admin.booking.status.no-show-restore')).toHaveLength(0);
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('撤銷爽約');accepted=true;await dialog.accept();});
 await restore.click();expect(accepted).toBe(true);
 await expect(modal).toBeHidden();await expect(row.locator('.booking-admin-status')).toHaveText('已確認');
 expect(calls.filter(c=>c.action==='admin.booking.status.no-show-restore')).toHaveLength(1);
 await expect(row.getByRole('button',{name:'撤銷爽約'})).toHaveCount(0);
 if(!(await row.evaluate(el=>el.open)))await row.locator('summary').click();
 await expect(row.locator('[data-no-show-id]')).toBeEnabled();
});

test('AC-952-UI-001 root settings retain forwarding only, even with historical reply configuration',async({page})=>{
 await page.setViewportSize({width:320,height:750});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.replyCalls=[];
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.replyCalls.push({action,body});
   return {configured:true,mode:'dedicated',names:['甲櫃檯'],revision:'route-v1',epoch:'route-e1',testDispatchAvailable:true,activation:{state:'active',enabled:true},reviewRecords:[{text:'舊回覆'}]};
  },{id:'shop-one',name:'甲商家'});
 });
 await expect(page.getByRole('textbox',{name:'聊天室 1'})).toHaveValue('甲櫃檯');
 await expect(page.getByText('LINE 預約回覆辨識',{exact:true})).toHaveCount(0);
 await expect(page.getByText('舊回覆',{exact:true})).toHaveCount(0);
 await expect(page.locator('#relay footer').getByRole('button',{name:'重新讀取',exact:true})).toHaveCount(1);
 await expect(page.locator('#relay footer').getByRole('button',{name:'儲存',exact:true})).toHaveCount(1);
 await page.getByRole('button',{name:'重新讀取',exact:true}).click();
 await expect.poll(()=>page.evaluate(()=>window.replyCalls.filter(c=>c.action.endsWith('settings.read')).length)).toBe(2);
 expect(await page.evaluate(()=>window.replyCalls.filter(c=>c.action.includes('.reply.')))).toHaveLength(0);
 await expect.poll(()=>page.evaluate(()=>document.querySelector('#relay').scrollWidth<=document.querySelector('#relay').clientWidth)).toBe(true);
});

test('AC-952-SHARED-SETTINGS browser: ordinary forwarding retains room edit, reread and independent switch',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay" class="root-mobilerun-settings"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.settingCalls=[];
  let route={mode:'dedicated',names:['甲'],configured:true,revision:'r1',epoch:'e1',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.settingCalls.push({action,body});
   if(action.endsWith('settings.saveEnabled'))route={...route,mode:body.enabled?'dedicated':'off',names:body.names,revision:'r2',testDispatchAvailable:body.enabled,activation:{state:body.enabled?'active':'route_required',enabled:body.enabled}};
   return structuredClone(route);
  },{id:'shop',name:'合成商家'});
 });
 const dialog=page.locator('#relay'),footer=dialog.locator('footer'),save=footer.getByRole('button',{name:'儲存',exact:true});
 await expect(save).toBeEnabled();
 const forward=dialog.getByLabel('啟用 LINE 預約轉傳');
 await expect(dialog.getByText('LINE 預約回覆辨識',{exact:true})).toHaveCount(0);
 await dialog.getByRole('button',{name:'新增聊天室'}).click();await dialog.getByRole('textbox',{name:'聊天室 2'}).fill('乙');
 await save.click();
 await expect(footer.getByRole('status')).toContainText('已儲存並啟用轉傳');
 await expect(dialog.getByRole('textbox',{name:'聊天室 2'})).toHaveValue('乙');
 await forward.uncheck();await save.click();
 await expect(footer.getByRole('status')).toContainText('不會轉傳新的預約通知');
 await expect(forward).not.toBeChecked();
 expect(await page.evaluate(()=>window.settingCalls.filter(c=>c.action.endsWith('saveEnabled')).map(c=>c.body.enabled))).toEqual([true,false]);
 expect(await page.evaluate(()=>window.settingCalls.filter(c=>c.action.includes('.reply.')))).toHaveLength(0);
 for(const theme of ['light','dark']){
  await page.emulateMedia({colorScheme:theme});
  await page.evaluate(t=>document.documentElement.dataset.theme=t,theme);
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true);
 }
});

for(const mode of ['confirmed','stale','stale-filter','stale-page','stale-page-back','stale-subtab','incomplete'])test('AC-SNAPSHOT-FIFTH-NATIVE — receipt opens original correction only with current complete detail: '+mode,async({page})=>{
 const bookingId='70000000-0000-4000-8000-000000000072',updatedAt='2099-01-08T02:00:00.123456Z',next='2099-01-08T02:00:01.123456Z',serviceId='70000000-0000-4000-8000-000000000073';
 const record={receiptId:'BR-'+'d'.repeat(32),status:'bound',reviewStatus:'completed',bookingId,bookingStatus:'completed',bookingUpdatedAt:updatedAt,bookingPartySize:1,memberName:'合成快照',serviceMinutes:30};
 const adjustment={before:{serviceMinutes:30},after:{serviceMinutes:60},serviceMinutesDelta:30,pointDeltas:[]};
 let stored=false, release, signal; const started=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const {queueTab,calls}=await openRootPending(page,{
  featureOverrides:{points:true},
  onSnapshot:({body,ok})=>{expect(body.action).toBe('admin.booking.receipt.list');return ok({submissions:[],accessibleRecords:[{...record,bookingUpdatedAt:stored?next:updatedAt}]});},
  onRecordDetail:async({body,ok})=>{expect(body).toMatchObject({bookingId,expectedUpdatedAt:updatedAt});signal();if(mode.startsWith('stale'))await gate;return ok({bookingId,updatedAt,frontdeskReplacement:false,contact:{bookingId},partySize:1,group:{partySize:1,participants:mode==='incomplete'?[]:[{position:1,technicianName:'合成技師',items:[{serviceId,serviceTitle:'推拿',quantity:1,unitDurationMinutes:30}]}]}});},
  onCorrection:({body,ok})=>{expect(body).toMatchObject({bookingId,expectedUpdatedAt:updatedAt,participants:[{position:1,items:[{serviceId,minutes:60,quantity:1}]}]});if(body.action.endsWith('.preview'))return ok({adjustment,booking:{bookingId,updatedAt,status:'completed',memberId:bookingId}});expect(body.expectedPreview).toEqual(adjustment);stored=true;return ok({adjustment,booking:{bookingId,updatedAt:next,status:'completed'}});}
 });
 await queueTab.click();await page.locator('#bookingAdminAccessibleMode').click();await page.locator('[data-accessible-filter="completed"]').click();
 await page.locator('#accessibleAdminQueueList').getByRole('button',{name:'更正已完成訂單',exact:true}).click();await started;
 const modal=page.locator('#bookingAdminCrudModal');
 if(mode.startsWith('stale')){
  if(mode==='stale')await page.locator('#bookingAdminStandardMode').click();
  else if(mode==='stale-filter'){await page.locator('[data-accessible-filter="pending"]').click();await page.locator('[data-accessible-filter="completed"]').click();}
  else if(mode==='stale-subtab'){await page.locator('#bookingAdminSettingsSubtab').click();await queueTab.click();await page.locator('#bookingAdminAccessibleMode').click();}
  else {await page.locator('#membersTab').click();if(mode==='stale-page-back'){await page.locator('#bookingTab').click();await queueTab.click();}}
  const late=page.waitForResponse(res=>res.request().method()==='POST'&&res.request().postDataJSON()?.action==='admin.booking.record.detail');
  release();const response=await late;await response.finished();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await expect(modal).toBeHidden();expect(calls.filter(x=>x.action.startsWith('admin.booking.completed.'))).toHaveLength(0);return;
 }
 if(mode==='incomplete'){await expect(page.locator('#accessibleAdminQueueList')).toContainText('預約人資料不完整');await expect(modal).toBeHidden();expect(calls.filter(x=>x.action.startsWith('admin.booking.completed.'))).toHaveLength(0);return;}
 await expect(modal).toBeVisible();await modal.getByLabel('推拿 實際分鐘').fill('60');await modal.locator('[data-correction-reason]').fill('核對實際分鐘');
 page.once('dialog',dialog=>dialog.accept());await modal.getByRole('button',{name:'預覽並確認補正'}).click();await expect(modal).toBeHidden();
 expect(calls.filter(x=>x.action==='admin.booking.completed.correct')).toHaveLength(1);expect(calls.filter(x=>x.action==='admin.booking.receipt.register')).toHaveLength(0);
 expect(stored).toBe(true);
});

test('AC456-TONE root pending queue keeps legible labels without fetching contact',async({page})=>{
 const {checkTone,setTheme}=require('./booking-tone.cjs');
 const {queueTab,card,calls}=await openRootPending(page);
 await queueTab.click();
 await expect(card).toBeVisible();
 for(const theme of ['light','dark']){
  await setTheme(page,theme);
  for(const width of [320,390,768,1280]){
   await page.setViewportSize({width,height:900});
   await checkTone(card,'pending','summary .booking-queue-tone-label',theme,width);
   await card.locator('summary').press('Enter');
   await checkTone(card,'pending','.booking-admin-booking-heading .status-pending',theme,width);
   await card.locator('summary').press('Enter');
  }
 }
 expect(calls.filter(x=>x.action==='admin.booking.record.detail')).toHaveLength(0);
});

test('AC456-TONE root distinguishes an unreviewed cancellation from a new or reopened pending booking',async({page})=>{
 const {checkTone,setTheme}=require('./booking-tone.cjs');
 const awaitingId='70000000-0000-4000-8000-000000000031',reviewedId='70000000-0000-4000-8000-000000000032';
 const {queueTab,card,calls}=await openRootPending(page,{onRead:({ok,rows})=>{
  const awaiting={...rows[0],bookingId:awaitingId,cancellationRequestedAt:'2099-01-02T00:00:00Z',cancellationReviewedAt:null};
  const reviewed={...awaiting,bookingId:reviewedId,cancellationReviewedAt:'2099-01-03T00:00:00Z',cancellationDecision:'rejected'};
  return ok({bookings:[...rows,awaiting,reviewed]});
 }});
 await queueTab.click();
 const awaiting=page.locator('[data-booking-id="'+awaitingId+'"]');
 const reviewed=page.locator('[data-booking-id="'+reviewedId+'"]');
 const label='summary .booking-queue-tone-label';
 await expect(awaiting).toBeVisible();
 expect(await awaiting.evaluate((row,selector)=>[row.dataset.bookingTone||'',row.querySelector(selector)?.textContent||''],label)).toEqual(['','']);
 for(const theme of ['light','dark']){
  await setTheme(page,theme);
  for(const pending of [card,reviewed]) await checkTone(pending,'pending',label,theme,320);
  const fill=row=>row.evaluate(el=>getComputedStyle(el).backgroundColor);
  expect(await fill(awaiting)).not.toBe(await fill(card));
 }
 await awaiting.locator('summary').press('Enter');
 await expect(awaiting.getByText('預約資料尚未更新，請重新讀取後再操作。',{exact:true})).toBeVisible();
 await expect(awaiting.getByRole('button',{name:/確認預約|拒絕預約/})).toHaveCount(0);
 await reviewed.locator('summary').press('Enter');
 await expect(reviewed.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
 expect(calls.filter(x=>['admin.booking.record.detail','admin.booking.status.update'].includes(x.action))).toHaveLength(0);
});

test('AC456-TONE root day respects an unreviewed cancellation on the matching queue revision',async({page})=>{
 const {card,calls}=await openRootPending(page,{
  onRead:({ok,rows})=>ok({bookings:[{...rows[0],cancellationRequestedAt:'2099-01-02T00:00:00Z'}]}),
  onEditList:({ok,id,updatedAt})=>ok({bookings:[{bookingId:id,updatedAt,status:'pending',bookingDate:'2099-01-15',
   startTime:'10:00',endTime:'11:00',memberDisplayName:'合成預約人'}],groups:{}}),
 });
 await openRootCalendarDate(page,'2099-01-15');
 await card.locator('summary').click();
 await expect(card.getByText('預約資料尚未更新，請重新讀取後再操作。',{exact:true})).toBeVisible();
 await expect(card.getByRole('button',{name:/確認預約|拒絕預約/})).toHaveCount(0);
 expect(await card.getAttribute('data-booking-tone')).toBeNull();
 await expect(card.locator('summary .booking-queue-tone-label')).toHaveCount(0);
 expect(calls.filter(x=>x.action==='admin.booking.status.update')).toHaveLength(0);
});

test('AC429-ROOT — native selected merchant submits a pending application on behalf of an eligible member',async({page})=>{
 const serviceId='70000000-0000-4000-8000-000000000041',technicianId='70000000-0000-4000-8000-000000000042';
 const memberId='70000000-0000-4000-8000-000000000043',bookingId='70000000-0000-4000-8000-000000000044';
 const priceVersion='70000000-0000-4000-8000-000000000063';
 const date=await page.evaluate(()=>new Date(Date.now()+86400000).toLocaleDateString('sv-SE',{timeZone:'Asia/Taipei'}));
 const recordMembers=['AB00001','AB00002'].map((memberCode,index)=>({
  memberId:index?memberId:'70000000-0000-4000-8000-000000000045',lineUserId:'U'+String(index+1).repeat(32),
  memberCode,displayName:'合成會員',status:'active',membershipStatus:'active',isTestAccount:false,salutation:'ms',
 }));
 const {queueTab,calls}=await openRootPending(page,{
  recordMembers,
  pricePublishing:true,
  catalog:{serviceTypes:[{id:'type-body',name:'身體',sortOrder:0}],services:[
    {serviceId,title:'合成服務',serviceType:'身體',isActive:true,durationMinutes:30,priceAmount:200,priceVersion}
  ]},
  resources:{settings:{primaryTechnicianIds:[technicianId],requirePrimaryTechnician:true},
    technicians:[{technicianId,name:'技師10',gender:'female',isActive:true}]},
  onEditList:({ok,body})=>{
   expect(body.date).toBe(date);
   return ok({bookings:[{bookingId,bookingDate:date,startTime:'10:00',endTime:'10:40',bookingSource:'member',
    status:'pending',partySize:1,memberDisplayName:'合成會員',editCapabilities:{technician:false,items:false}}],
    groups:{[bookingId]:{partySize:1,participants:[{position:1,technicianId,items:[{serviceId,serviceTitle:'合成服務',quantity:1}]}]}}});
  },
  onRegistration:({ok,body,shop})=>{
   expect(body).toMatchObject({business:shop,surface:'admin'});
   if(body.action==='admin.booking.proxy.members'){
    expect(body.query).toBeUndefined();
    expect(body.page).toBeUndefined();
    expect(body.memberId).toBe(memberId);
    return ok({members:[{memberId,displayName:'合成會員',memberCode:'AB00002',salutation:'ms',
      allowedTechnicianIds:[technicianId],requirePrimaryTechnician:true,earliestBookingDate:date}],activeTechnicianIds:[technicianId]});
   }
   expect(body).toMatchObject({pricePublishing:true,expectedPrices:[{serviceId,priceAmount:200,priceVersion}]});
   expect(body).toMatchObject({memberId,bookingDate:date,participants:[{gender:'female',technicianId,items:[{serviceId,quantity:1}]}]});
   if(body.action==='admin.booking.proxy.slots')return ok({totalDurationMinutes:40,storeServiceMinutes:10,
     slots:[{startTime:'10:00',endTime:'10:40',startAt:date,endAt:date,available:true}]});
   expect(body.action).toBe('admin.booking.proxy.create');
   expect(body.requestId).toMatch(/^PROXY-[0-9a-f-]{36}$/);
   expect(body.startTime).toBe('10:00');
   return ok({bookingId,status:'pending',replayed:false});
  },
 });
 await page.locator('#memberTableBody tr').filter({hasText:'AB00002'}).getByRole('button',{name:'會員 360'}).click();
 const records=page.locator('#memberRecordsModal');
 const book=records.getByRole('button',{name:'代約',exact:true});
 await expect(book).toBeEnabled();
 expect(calls.filter(c=>c.action==='admin.member-records.list').at(-1).lineUserId).toBe(recordMembers[1].lineUserId);
 expect(calls.filter(c=>c.action.startsWith('admin.booking.proxy.'))).toHaveLength(0);
 const start=calls.length;
 await book.press('Enter');
 const form=page.locator('[data-phone-booking-form]');
 await expect(form.locator('[data-proxy-member]')).toHaveText('合成會員（AB00002）');
 await expect(form).not.toContainText('AB00001');
 await expect(form.locator('[data-booking-identity],[data-phone-surname],[data-member-results],[data-member-query]')).toHaveCount(0);
 for(const action of ['admin.booking.manage.bootstrap','admin.booking.resources.bootstrap','admin.booking.proxy.members'])
  expect(calls.slice(start).filter(c=>c.action===action)).toHaveLength(1);
 expect(calls.slice(start).filter(c=>c.action==='admin.members.list')).toHaveLength(0);
 await expect(form.locator('[data-phone-date]')).toHaveValue(date);
 await form.locator('.service-category-trigger').click();
 await form.getByRole('button',{name:'增加 合成服務',exact:true}).click();
 await form.locator('.booking-phone-slot').filter({hasText:'10:00'}).click();
 page.once('dialog',async dialog=>dialog.accept());
 await form.getByRole('button',{name:'送出登記預約申請'}).click();
 await expect(page.locator('#bookingAdminCrudModal')).toBeHidden();
 expect(calls.filter(b=>b.action.startsWith('admin.booking.proxy.')).map(b=>b.action)).toEqual([
  'admin.booking.proxy.members','admin.booking.proxy.slots','admin.booking.proxy.create']);
 await expect(records).toBeVisible();
 await expect(records.locator('#memberRecordsModalMessage')).toContainText('已送出登記預約申請，等待確認');
 await expect(book).toBeFocused();
 await page.locator('#closeMemberRecordsModal').click();
 await page.locator('#bookingTab').click();
 await queueTab.click();
 await page.getByRole('button',{name:'登記預約',exact:true}).click();
 await expect(form.locator('[data-phone-surname]')).toHaveValue('');
 await expect(form.locator('[data-booking-identity],[data-proxy-member],[data-member-results],[data-member-query]')).toHaveCount(0);
 await expect(form.getByRole('button',{name:'確認登記'})).toBeVisible();
 expect(calls.filter(c=>c.action==='admin.booking.proxy.members')).toHaveLength(1);
 expect(calls.some(b=>b.action.startsWith('admin.booking.phone.'))).toBe(false);
 expect(await page.evaluate(()=>Boolean(window.testMerchantLiffUsed))).toBe(false);
});
