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
  await page.locator('#rootMerchantTicketRule').selectOption('event-ticket-limit');
  await page.getByRole('button',{name:'載入票券規則'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入票券規則。');
  await page.getByLabel('使用上限（0 不限）').fill('4');
  await page.getByRole('button',{name:'儲存票券規則'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  const ticketSettings=(await h.call({action:'platform.root.merchant-entry.ticket-rules.get',business:tenant.slug,rule:'event-ticket-limit'})).body.data;
  expect(ticketSettings).toMatchObject({rule:'event-ticket-limit',value:4});
  await page.getByRole('button',{name:'載入會員階級'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已載入會員階級。');
  const gold=page.locator('#rootMerchantTierRows [data-tier-key="gold"]');
  await gold.getByLabel('卡面樣式').selectOption('ocean');
  await gold.getByLabel('會員活動加成百分比').fill('8');
  await page.getByRole('button',{name:'儲存會員階級'}).click();
  await expect(page.locator('#rootMerchantSettingsStatus')).toHaveText('已儲存此商家的設定。');
  await expect(gold.getByLabel('卡面樣式')).toHaveValue('ocean');
  const tierGet={action:'platform.root.merchant-entry.membership-tiers.get',business:tenant.slug};
  expect((await h.call(tierGet)).body.data.tiers.find(t=>t.tierKey==='gold')).toMatchObject({styleKey:'ocean',activityBonusPercent:8});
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

test('root catalog, snapshot policy and technician scheduling remain merchant scoped',async({page})=>{
 test.setTimeout(45000);
 const h=await businessFixture(),requests=[];
 try{
  await installRootSettingsFixture(h.db);
  const other='U'+'2'.repeat(32);
  const first=await h.approve(other,'root-settings-catalog');
  const second=await h.approve(other,'root-settings-catalog-other');
  const schema=tenant=>'business_'+tenant.id.replaceAll('-','');
  const migration=name=>fs.readFileSync(path.resolve(root,'supabase/migrations',name),'utf8');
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
  expect((await h.call(createEvent)).body.data.id).toBe(eventId);
  expect((await h.call({...createEvent,business:second.slug})).status).toBe(403);
  const blocked=await h.call({...createEvent,requestId:crypto.randomUUID(),event:{...createEvent.event,
    definition:{...createEvent.event.definition,ticketType:'referral'}}});
  expect(blocked.body.error.code).toBe('EVENT_TICKET_TYPE_DISABLED');
  const eventCatalog=(await h.call({action:'platform.root.merchant-entry.event-tickets.get',business:first.slug})).body.data;
  expect(eventCatalog.tickets[0]).toMatchObject({id:eventId,validityMode:'relative',validityDays:14,
    linkUrl:'https://example.test/event',linkLabel:'活動詳情',rules:{
    minBookingAmount:600,minBookingPartySize:2,maxBookingPartySize:2}});
  expect(eventCatalog.tickets[0]).not.toHaveProperty('claims');
  await eventForm.getByLabel('活動票券名稱').fill('總管理活動票券（修改）');
  await eventForm.getByRole('button',{name:'儲存活動票券'}).click();
  await expect(eventForm.locator('[name=ticketId] option:checked')).toHaveText('總管理活動票券（修改）');
  const editEvent=requests.filter(r=>r.action.endsWith('event-tickets.save'))[1];
  expect((await h.call({...editEvent,requestId:crypto.randomUUID()})).status).toBe(409);
  const origEvent=(await h.call({action:'platform.root.merchant-entry.event-tickets.get',business:first.slug})).body.data.tickets[0];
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
  await rosterForm.getByLabel('技師排序').fill('7');
  await rosterForm.getByLabel('啟用技師').check();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('啟用技師前請選擇至少一個可服務項目。');
  await rosterForm.getByRole('checkbox',{name:'根端項目（修改）'}).check();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('已儲存技師資料。');
  const tech=await rosterForm.locator('[name=technicianId]').inputValue();
  const rosterCreate=requests.find(r=>r.action.endsWith('technician-roster.save'));
  expect((await h.call(rosterCreate)).body.data.id).toBe(tech);
  expect((await h.call({...rosterCreate,business:second.slug})).status).toBe(409);
  expect((await h.call({...rosterCreate,business:second.slug,requestId:crypto.randomUUID()})).status).toBe(409);
  expect((await h.call({...rosterCreate,profile:{...rosterCreate.profile,applicantId:'fake'}})).status).toBe(400);
  await page.getByRole('button',{name:'載入預約人數與主要技師'}).click();
  await expect(status).toHaveText('已載入預約人數與主要技師。');
  const resourceForm=page.locator('#rootMerchantBookingResourcesForm');
  await resourceForm.getByLabel('每筆預約最多人數').fill('3');
  await resourceForm.getByRole('checkbox',{name:'必須預約主要技師才能成立預約'}).check();
  await resourceForm.getByRole('combobox',{name:'主要技師',exact:true}).selectOption('');
  await resourceForm.getByRole('button',{name:'儲存預約人數與主要技師'}).click();
  await expect(status).toHaveText('請先選擇主要技師，或取消必須預約主要技師。');
  await resourceForm.getByRole('combobox',{name:'主要技師',exact:true}).selectOption(tech);
  await resourceForm.getByRole('checkbox',{name:'必須預約主要技師才能成立預約'}).uncheck();
  await resourceForm.getByRole('button',{name:'儲存預約人數與主要技師'}).click();
  await expect(status).toHaveText('已儲存此商家的設定。');
  const resources=(await h.call({action:'platform.root.merchant-entry.booking-resources.get',business:first.slug})).body.data;
  expect(resources).toMatchObject({maxPartySize:3,primaryTechnicianId:tech,requirePrimaryTechnician:false});
  const resourceSave=requests.find(r=>r.action.endsWith('booking-resources.save'));
  expect((await h.call(resourceSave)).status).toBe(409);
  expect((await h.call({...resourceSave,business:second.slug})).status).toBe(409);
  await rosterForm.getByLabel('啟用技師').uncheck();
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('請先將這位技師解除主要技師，再停用。');
  await rosterForm.getByLabel('啟用技師').check();
  await rosterForm.getByLabel('技師排序').fill('8');
  await rosterForm.getByRole('button',{name:'儲存技師資料'}).click();
  await expect(status).toHaveText('已儲存技師資料。');
  const roster=(await h.call({action:'platform.root.merchant-entry.technician-roster.get',business:first.slug})).body.data;
  expect(roster.technicians[0]).toMatchObject({id:tech,gender:'female',sortOrder:8,active:true,allowedServiceIds:[id]});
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
  await riskForm.getByLabel('到場寬限（分鐘）').fill('15');
  await riskForm.getByLabel('顯示給用戶的聯絡方式').fill('請在營業時間聯絡櫃檯。');
  await riskForm.getByRole('button',{name:'儲存爽約限制'}).click();
  await expect(status).toHaveText('已儲存爽約限制。');
  const riskGet=(await h.call({action:'platform.root.merchant-entry.booking-no-show.get',business:first.slug})).body.data;
  expect(riskGet).toMatchObject({version:2,policy:{enabled:true,lookbackDays:60,thresholdCount:2,durationUnit:'weeks',
    graceMinutes:15,contactText:'請在營業時間聯絡櫃檯。'}});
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
  await h.db.query('update platform_private.super_admins set enabled=false where line_user_id=$1',[h.root]);
  const prices=(await h.db.query(`select price_amount,cancellation_reason from ${schema(first)}.booking_service_price_publications
    where price_amount in (600,800,810) order by price_amount`)).rows;
  expect(prices).toEqual([{price_amount:600,cancellation_reason:null},{price_amount:800,cancellation_reason:'authority_revoked'},
    {price_amount:810,cancellation_reason:null}]);
  expect((await h.call({action:'platform.root.merchant-entry.booking-catalog.get',business:first.slug})).status).toBe(403);
 }finally{await h.db.close();}
});
