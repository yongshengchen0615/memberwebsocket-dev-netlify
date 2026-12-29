const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
let server,base;

test.beforeAll(async()=>{
 server=http.createServer((request,response)=>{
  const pathname=new URL(request.url,'http://127.0.0.1').pathname;
  const send=(type,body)=>{response.setHeader('Content-Type',type);response.end(body);};
  if(pathname==='/config/config.json')return send('application/json',JSON.stringify({supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'}));
  if(pathname==='/business-context.js')return send('text/javascript',"window.BusinessContext={slug:new URLSearchParams(location.search).get('business'),configure:async base=>Object.assign(base,{adminLiffId:'2010999999-admin'})}");
  const file=path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){response.writeHead(404);return response.end();}
  return send(file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',fs.readFileSync(file));
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));

async function visit(page,{operator=false,holdGet,holdSourceGet,failSourceGet=false,merchantRoute,notificationSource}={}){
 const calls=[];
 let enabled=false,rootEnabled=false,rootConfigured=false,granted=true,lostSave=false;
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>"verified-admin"};'}));
 const model=()=>({enabled,rootConfigured,rootEnabled,active:enabled&&rootConfigured&&rootEnabled,sharedLiffId:enabled&&rootConfigured&&rootEnabled?'2010999998-shared':null});
 await page.route('https://fixture.supabase.co/**',async route=>{
  const input=route.request().postDataJSON();
  expect(input.business).toBe('shop-a');
  expect(input.idToken).toBe('verified-admin');
  calls.push(input);
  let data;
  switch(input.action){
   case 'platform.frontdesk.access':
    data={application:{status:'approved'},tenant:{name:'商家 A',slug:'shop-a',status:'active',expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:granted}}};
    break;
   case 'platform.frontdesk.shared-ops.get':
    if(holdGet)await holdGet;
    if(operator==='denied')return route.fulfill({status:403,json:{ok:false,error:{code:'FRONTDESK_SHARED_OPS_OWNER_REQUIRED'}}});
    data=operator?{canManage:false}:model();break;
   case 'platform.frontdesk.shared-ops.save':
    expect(operator).toBe(false);
    expect(Object.keys(input).sort()).toEqual(['action','business','enabled','idToken']);
    enabled=input.enabled;
    if(lostSave){lostSave=false;return route.fulfill({status:503,json:{ok:false,error:{code:'NETWORK_UNCERTAIN'}}});}
    data=model();
    break;
   case 'platform.frontdesk.shared-ops.source.get':
    if(holdSourceGet)await holdSourceGet;
    if(failSourceGet){failSourceGet=false;return route.fulfill({status:503,json:{ok:false,error:{code:'TEMPORARY_ERROR'}}});}
    data=merchantRoute || (operator?{canManage:false}:{canManage:true,version:1,active:false,isSource:false,sourceReady:false});break;
   case 'platform.frontdesk.shared-ops.source.label.save':
    expect(merchantRoute.isSource).toBe(true);
    expect(input.sourceVersion).toBe(merchantRoute.version);
    expect(input.displayNameVersion).toBe(merchantRoute.displayNameVersion??0);
    expect(input.enabled).toBeUndefined();
    data=merchantRoute={...merchantRoute,displayName:input.displayName,displayNameVersion:input.displayNameVersion+1};break;
   case 'platform.frontdesk.shared-ops.source.save':
    expect(input.sourceVersion).toBe(merchantRoute.version);
    expect(merchantRoute.isSource).toBe(false);
    expect(input.displayNameVersion).toBe(merchantRoute.displayNameVersion??0);
    data=merchantRoute={...merchantRoute,active:input.enabled,selected:input.enabled,wasSelected:input.enabled,
      displayName:input.displayName,displayNameVersion:input.enabled?input.displayNameVersion+1:0};break;
   case 'platform.frontdesk.get':
    data={version:1,frontdesk:{enabled:true,loginChannelId:'2010999999',liffId:'2010999999-local',messagingChannelId:'2010999997'},staff:[],...(notificationSource?{notificationSource}:{})};
    break;
   default: throw Error('Unexpected '+input.action);
  }
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 await expect(page.locator('#frontdeskSettingsRoot .frontdesk-config-form')).toBeVisible();
 return {calls,configure:(settings)=>{if('rootEnabled' in settings)rootEnabled=settings.rootEnabled;
  if('rootConfigured' in settings)rootConfigured=settings.rootConfigured;
  if('granted' in settings)granted=settings.granted;
  if('lostSave' in settings)lostSave=settings.lostSave;}};
}

test('merchant owner explicitly opts into shared operations, sees readiness, opts back out and preserves the local LINE form',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const scenario=await visit(page);
 const ops=page.locator('#frontdeskSharedOpsRoot'),mode=ops.getByLabel('作業模式');
 const save=ops.getByRole('button',{name:'儲存作業模式'});
 const entry=ops.getByRole('link',{name:'開啟共用櫃檯入口'});
 await expect(mode).toHaveValue('local');
 await expect(save).toBeDisabled();
 await mode.selectOption('shared');
 await expect(entry).toBeHidden();
 expect(scenario.calls.filter(call=>call.action.endsWith('.save'))).toHaveLength(0);
 await save.click();
 await expect(ops.getByRole('status')).toContainText('總管理端尚未完成共用櫃檯設定');
 await expect(entry).toBeHidden();
 scenario.configure({rootConfigured:true});
 await ops.getByRole('button',{name:'重新讀取目前設定'}).click();
 await expect(ops.getByRole('status')).toContainText('等總管理端為此商家開啟');
 await expect(entry).toBeHidden();
 scenario.configure({rootEnabled:true});
 await ops.getByRole('button',{name:'重新讀取目前設定'}).click();
 await expect(entry).toHaveAttribute('href','https://liff.line.me/2010999998-shared');
 await mode.selectOption('local');
 scenario.configure({lostSave:true});
 await save.click();
 await expect(ops.getByRole('status')).toContainText('無法確認是否已儲存');
 await expect(entry).toBeVisible();
 await ops.getByRole('button',{name:'重新讀取目前設定'}).click();
 await expect(mode).toHaveValue('local');
 await expect(entry).toBeHidden();
 await expect(page.locator('[name=liffId]')).toHaveValue('2010999999-local');
 expect(scenario.calls.filter(call=>call.action.endsWith('.save')).map(call=>[call.action,call.enabled]))
  .toEqual([['platform.frontdesk.shared-ops.save',true],['platform.frontdesk.shared-ops.save',false]]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 scenario.configure({granted:false});
 await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(ops).toBeHidden();
 await expect(ops.locator('select')).toHaveCount(0);
});

for(const operator of [true,'denied'])test('delegated local settings operator remains signed in without opt-in controls ('+operator+')',async({page})=>{
 const scenario=await visit(page,{operator});
 await expect.poll(()=>scenario.calls.filter(call=>call.action==='platform.frontdesk.shared-ops.get').length).toBe(1);
 await expect(page.locator('#frontdeskSharedOpsRoot')).toBeHidden();
 await expect(page.locator('#frontdeskSharedOpsRoot select')).toBeHidden();
 await expect(page.locator('#frontdesk-line-panel [data-merchant-source-state]')).toHaveText('目前無法確認你有此商家的櫃檯設定權限。');
 await expect(page.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeHidden();
 await expect(page.getByRole('button',{name:'儲存共用通知選擇'})).toBeHidden();
 await expect(page.locator('#frontdeskPageGate')).toBeHidden();
 await expect(page.locator('[name=liffId]')).toHaveValue('2010999999-local');
});

test('revoking settings access discards an old in-flight owner response',async({page})=>{
 let release;
 const holdGet=new Promise(resolve=>{release=resolve;});
 const scenario=await visit(page,{holdGet,holdSourceGet:holdGet,
   merchantRoute:{version:2,isSource:false,active:false,sourceReady:true,sourceName:'總管理員指定來源'}});
 try {
  const ops=page.locator('#frontdeskSharedOpsRoot');
  await expect.poll(()=>scenario.calls.filter(call=>call.action==='platform.frontdesk.shared-ops.get').length).toBe(1);
  await expect(ops).toBeHidden();
  scenario.configure({granted:false});
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await expect(page.locator('#frontdeskPageGate')).toBeVisible();
  const received=Promise.all(['get','source.get'].map(suffix=>
    page.waitForResponse(response=>response.request().postDataJSON()?.action==='platform.frontdesk.shared-ops.'+suffix)));
  release();
  await received;
  await expect(page.locator('[data-merchant-source-form]')).toHaveCount(0);
  await expect(ops).toBeHidden();
  await expect(ops.locator('select')).toHaveCount(0);
 }finally{release();}
});

test('source can set its own label without adopting itself, while another merchant can choose the entrance',async({browser})=>{
 const source=await browser.newPage({viewport:{width:390,height:844}});
 const receiver=await browser.newPage({viewport:{width:390,height:844}});
 try {
  const ready={version:2,active:false,sourceReady:true,sourceName:'來源商家 A',liffId:'2010999998-source',business:'source-a'};
  const a=await visit(source,{merchantRoute:{...ready,isSource:true},
    notificationSource:{mode:'custom',enabled:true,defaultAvailable:true,isMerchantSharedSource:true}});
  await expect(source.locator('[name=notificationSource]')).toBeDisabled();
  await expect(source.locator('[data-merchant-source-state]')).toContainText('此商家是共用櫃檯來源');
  await expect(source.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeHidden();
  const ownSave=source.getByRole('button',{name:'儲存櫃檯顯示名稱'});
  await expect(ownSave).toBeDisabled();
  await source.getByLabel('櫃檯商家顯示名稱').fill(' A 店共用櫃檯 ');
  await ownSave.click();
  await expect(source.locator('[data-merchant-source-state]')).toContainText('已儲存本商家的櫃檯顯示名稱');
  await source.getByRole('button',{name:'重新讀取共用來源'}).click();
  await expect(source.getByLabel('櫃檯商家顯示名稱')).toHaveValue('A 店共用櫃檯');
  expect(a.calls.some(c=>c.action.endsWith('source.save'))).toBe(false);
  expect(a.calls.find(c=>c.action.endsWith('source.label.save'))).toMatchObject({displayName:'A 店共用櫃檯',sourceVersion:2,displayNameVersion:0});
  const scenario=await visit(receiver,{merchantRoute:{...ready,isSource:false},
    notificationSource:{mode:'custom',enabled:true,defaultAvailable:false,offeredShares:[]}});
  const line=receiver.getByRole('tabpanel',{name:'LINE 設定'});
  await expect(line.getByRole('heading',{name:'總管理員指定的共用櫃檯'})).toBeVisible();
  await expect(line.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeEnabled();
  await expect(line.getByText(/總管理員尚未啟用全站預設通知/)).toBeVisible();
  await expect(line.locator('[name=notificationSource] option[value=default]')).toHaveAttribute('disabled','');
  await receiver.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
  await expect(receiver.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeHidden();
  await receiver.getByRole('tab',{name:'LINE 設定'}).click();
  receiver.on('dialog',dialog=>dialog.accept());
  await receiver.getByRole('checkbox',{name:'使用共用入口與通知'}).check();
  await expect(receiver.getByRole('button',{name:'儲存共用通知選擇'})).toBeDisabled();
  await receiver.getByLabel('櫃檯商家顯示名稱').fill('B 店顯示名稱');
  await receiver.getByRole('button',{name:'儲存共用通知選擇'}).click();
  await expect(receiver.getByLabel('櫃檯商家顯示名稱')).toHaveValue('B 店顯示名稱');
  await expect(receiver.getByRole('link',{name:'開啟來源商家的櫃檯入口'})).toHaveAttribute('href',
    'https://liff.line.me/2010999998-source?business=source-a');
  await receiver.getByRole('checkbox',{name:'使用共用入口與通知'}).uncheck();
  await receiver.getByRole('button',{name:'儲存共用通知選擇'}).click();
  await expect(receiver.getByRole('link',{name:'開啟來源商家的櫃檯入口'})).toBeHidden();
  expect(scenario.calls.filter(c=>c.action.endsWith('.save')).map(c=>[c.action,c.enabled,c.sourceVersion])).toEqual([
    ['platform.frontdesk.shared-ops.source.save',true,2],['platform.frontdesk.shared-ops.source.save',false,2]]);
  expect(await receiver.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 } finally {await source.close();await receiver.close();}
});

test('configured global notification remains selectable without adopting another merchant',async({page})=>{
 const scenario=await visit(page,{notificationSource:{mode:'custom',enabled:true,defaultAvailable:true,offeredShares:[]}});
 const selector=page.getByLabel('櫃檯通知來源');
 await selector.selectOption('default');
 await expect(selector).toHaveValue('default');
 await expect(page.locator('[name=channelAccessToken]')).toBeHidden();
 const assigned=page.getByRole('checkbox',{name:'使用共用入口與通知'});
 await expect(assigned).not.toBeChecked();
 await expect(assigned).toBeDisabled();
 expect(scenario.calls.filter(c=>c.action.endsWith('.save'))).toHaveLength(0);
});

test('assigned source read failure is visible and only explicit retry can reopen the choice',async({page})=>{
 const scenario=await visit(page,{failSourceGet:true,
   merchantRoute:{version:2,isSource:false,active:false,sourceReady:true,sourceName:'來源商家 A'}});
 const line=page.getByRole('tabpanel',{name:'LINE 設定'});
 await expect(line.locator('[data-merchant-source-state]')).toHaveText('暫時無法載入共用來源。請重新讀取再試。');
 await expect(line.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeHidden();
 await line.getByRole('button',{name:'重新讀取共用來源'}).click();
 await expect(line.getByRole('checkbox',{name:'使用共用入口與通知'})).toBeEnabled();
 expect(scenario.calls.filter(c=>c.action.endsWith('source.get'))).toHaveLength(2);
 expect(scenario.calls.filter(c=>c.action.endsWith('.save'))).toHaveLength(0);
});

test('approved settings operator can adopt the source while owner-only operations remain hidden',async({page})=>{
 const scenario=await visit(page,{operator:true,
   merchantRoute:{canManage:true,version:4,isSource:false,active:false,sourceReady:true,sourceName:'來源商家 A',
    liffId:'2010999998-source',business:'source-a'}});
 await expect(page.locator('#frontdeskSharedOpsRoot')).toBeHidden();
 const source=page.getByRole('tabpanel',{name:'LINE 設定'});
 const enabled=source.getByRole('checkbox',{name:'使用共用入口與通知'});
 await expect(enabled).toBeEnabled();
 page.on('dialog',dialog=>dialog.accept());
 await enabled.check();
 await source.getByLabel('櫃檯商家顯示名稱').fill('商家顯示名稱');
 await source.getByRole('button',{name:'儲存共用通知選擇'}).click();
 await expect(source.getByRole('link',{name:'開啟來源商家的櫃檯入口'})).toBeVisible();
 expect(scenario.calls.filter(c=>c.action.endsWith('.save')).map(c=>[c.action,c.enabled,c.sourceVersion])).toEqual([
  ['platform.frontdesk.shared-ops.source.save',true,4]]);
 await expect(page.locator('#frontdeskSharedOpsRoot')).toBeHidden();
});
