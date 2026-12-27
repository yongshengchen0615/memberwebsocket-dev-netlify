const {test,expect}=require('playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');

for(const prior of ['legacy','route_required','authorization_required']){
 test(prior+' relay uses one explicit save to start forwarding full contact',async({page})=>{
  await page.setViewportSize({width:320,height:740});
  await page.setContent('<dialog id="relay"></dialog>');
  await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
  await page.evaluate(prior=>{
   window.relayCalls=[];
   let saved=false,empty=false;
   const fresh=prior==='route_required';
   window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
    window.relayCalls.push({action,body});
    if(action.endsWith('reply.read'))return {enabled:false,intervalMinutes:60,revision:null,rooms:[]};
    if(action.endsWith('.saveEnabled')){saved=true;empty=body.names.length===0;}
    return {mode:(fresh&&!saved)||empty?'off':'dedicated',configured:!fresh||saved,names:(fresh&&!saved)||empty?[]:['合成櫃檯'],
     revision:fresh&&!saved?null:'r2',epoch:fresh&&!saved?null:'e2',
     testDispatchAvailable:saved&&!empty||prior==='legacy',activation:{state:prior==='legacy'?'legacy':empty?'route_required':saved?'active':prior,
      enabled:prior==='legacy'||!empty&&(saved||!fresh),contactAuthorizationRequired:prior==='legacy'&&!saved}};
   },{id:'fixture-selected-shop',name:'測試商家'});
  },prior);
  if(prior==='route_required'){
   await page.getByRole('button',{name:'新增聊天室'}).click();
   await page.getByRole('textbox',{name:'聊天室 1',exact:true}).fill('合成櫃檯');
  }
  const save=page.getByRole('button',{name:'儲存',exact:true});
  await expect(save).toBeEnabled();
  await expect(page.getByText(/儲存後會向這些聊天室轉傳/)).toBeVisible();
  await expect(page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'})).toBeChecked();
  await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toHaveCount(0);
  await save.click();
  await expect(page.locator('#relay .mobilerun-settings-footer').getByRole('status')).toContainText('不會補送');
  await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toHaveCount(0);
  await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
  await page.getByRole('button',{name:'刪除',exact:true}).click();
  await page.getByRole('button',{name:'儲存',exact:true}).click();
  await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
  expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')))).toEqual([
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:['合成櫃檯'],
    revision:prior==='route_required'?null:'r2',epoch:prior==='route_required'?null:'e2',enabled:true,includeQuota:true}},
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:[],revision:'r2',epoch:'e2',enabled:false,includeQuota:true}},
  ]);
 });
}

test('relay settings no longer load or display recent delivery records',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.reports'))throw new Error('settings must not request delivery records');
   if(action.endsWith('reply.read'))return {enabled:false,intervalMinutes:60,revision:null,rooms:[]};
   return {mode:'dedicated',configured:true,names:['合成甲','合成乙','合成丙']};
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成甲');
 await expect(page.getByText('最近轉傳紀錄',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'查詢轉傳紀錄'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'載入更早紀錄'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.relayCalls)).toEqual([{action:'platform.root.mobilerun.settings.read',body:{tenantId:'fixture-selected-shop',includeQuota:true}}]);
});

test('AC-RELAY-SWITCH-002 explicit merchant switch preserves room names and does not write until save',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let saved={mode:'dedicated',configured:true,names:['合成甲','合成乙'],epoch:'e1',revision:'r1',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('reply.read'))return {enabled:false,intervalMinutes:60,revision:null,rooms:[]};
   if(action.endsWith('.saveEnabled'))saved={...saved,mode:body.enabled?'dedicated':'off',names:body.names,epoch:'e2',revision:'r2',testDispatchAvailable:body.enabled,activation:{state:body.enabled?'active':'route_required',enabled:body.enabled}};
   return saved;
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 const toggle=page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'});
 await expect(toggle).toBeChecked();
 await toggle.uncheck();
 expect(await page.evaluate(()=>window.relayCalls.map(c=>c.action.split('.').slice(-2).join('.')))).toEqual(['settings.read']);
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
 await expect(toggle).not.toBeChecked();
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成甲');
 await expect(page.getByRole('textbox',{name:'聊天室 2',exact:true})).toHaveValue('合成乙');
 await page.getByRole('button',{name:'重新讀取'}).click();
 await expect(toggle).not.toBeChecked();
 await toggle.check();
 await page.getByRole('button',{name:'儲存',exact:true}).click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).map(c=>c.body))).toEqual([
  {tenantId:'fixture-selected-shop',epoch:'e1',revision:'r1',names:['合成甲','合成乙'],enabled:false,includeQuota:true},
  {tenantId:'fixture-selected-shop',epoch:'e2',revision:'r2',names:['合成甲','合成乙'],enabled:true,includeQuota:true}
 ]);
});

test('AC-RELAY-QUOTA-002 root adjusts one amount and toggles unlimited without overwriting finite balance',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let seq=1,quota={unlimited:false,remaining:0,reserved:0,available:0,revision:'q1'};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.quota')){
    if(body.revision!==quota.revision)throw new Error('版本衝突');
    if(body.operation==='increase')quota.remaining+=body.value;
    else if(body.operation==='decrease')quota.remaining-=body.value;
    else if(body.operation==='unlimited-on')quota.unlimited=true;
    else if(body.operation==='unlimited-off')quota.unlimited=false;
    else throw new Error('Deprecated direct setter');
    quota.available=quota.unlimited?null:quota.remaining-quota.reserved;
    quota.revision='q'+(++seq);
    return {...quota};
   }
   return {configured:true,mode:'dedicated',names:['合成甲'],epoch:'e1',revision:'r1',activation:{state:'active',enabled:true},quota:{...quota}};
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 const points=page.getByRole('spinbutton',{name:'調整點數'}),increase=page.getByRole('button',{name:'增加',exact:true}),
  decrease=page.getByRole('button',{name:'扣除',exact:true}),unlimited=page.getByRole('checkbox',{name:'不限轉傳'});
 const calls=()=>page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.quota')).map(c=>c.body));
 await expect(page.getByText('可轉傳點數：剩 0 點',{exact:true})).toBeVisible();
 await expect(page.getByRole('spinbutton')).toHaveCount(1);
 await expect(page.getByRole('button',{name:'儲存額度'})).toHaveCount(0);
 await expect(decrease).toBeDisabled();
 await points.fill('-1');await increase.click();await expect(page.getByText('請輸入有效的整數點數。')).toBeVisible();expect(await calls()).toHaveLength(0);
 await points.fill('0');await increase.click();expect(await calls()).toHaveLength(0);
 await points.fill('12');await increase.click();await expect(page.getByText('可轉傳點數：剩 12 點',{exact:true})).toBeVisible();
 await expect(points).toHaveValue('');
 await points.fill('15');await decrease.click();await expect(page.getByText('扣除點數不能超過可用點數。')).toBeVisible();expect(await calls()).toHaveLength(1);
 await points.fill('3');await decrease.click();await expect(page.getByText('可轉傳點數：剩 9 點',{exact:true})).toBeVisible();
 await unlimited.check();await expect(page.getByText('可轉傳點數：不限',{exact:true})).toBeVisible();await expect(points).toBeHidden();
 await unlimited.uncheck();await expect(page.getByText('可轉傳點數：剩 9 點',{exact:true})).toBeVisible();await expect(points).toBeVisible();
 await points.fill('9');await decrease.click();await expect(page.getByText('可轉傳點數：剩 0 點',{exact:true})).toBeVisible();await expect(decrease).toBeDisabled();
 expect(await calls()).toEqual([
  {tenantId:'fixture-selected-shop',operation:'increase',value:12,revision:'q1'},
  {tenantId:'fixture-selected-shop',operation:'decrease',value:3,revision:'q2'},
  {tenantId:'fixture-selected-shop',operation:'unlimited-on',value:0,revision:'q3'},
  {tenantId:'fixture-selected-shop',operation:'unlimited-off',value:0,revision:'q4'},
  {tenantId:'fixture-selected-shop',operation:'decrease',value:9,revision:'q5'}
 ]);
 expect(await page.evaluate(()=>window.relayCalls.some(c=>c.action.endsWith('.saveEnabled')))).toBe(false);
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成甲');
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('quota uncertain result requires reread and revoked merchant clears late response',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let n=0;
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.quota')){
    if(++n===1)throw new Error('無法確認儲存結果');
    return await new Promise(resolve=>{window.resolveQuota=resolve;});
   }
   return {configured:true,mode:'dedicated',names:['合成甲'],epoch:'e1',revision:'r1',
    activation:{state:'active',enabled:true},quota:{unlimited:false,remaining:n?8:5,available:n?8:5,reserved:0,revision:n?'q2':'q1'}};
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 const field=page.getByRole('spinbutton',{name:'調整點數'}),add=page.getByRole('button',{name:'增加',exact:true});
 await expect(page.getByText('可轉傳點數：剩 5 點',{exact:true})).toBeVisible();
 await field.fill('3');await add.click();
 await expect(page.getByText('無法確認儲存結果',{exact:true})).toBeVisible();await expect(add).toBeDisabled();
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.quota')).length)).toBe(1);
 await page.getByRole('button',{name:'重新讀取'}).click();await expect(page.getByText('可轉傳點數：剩 8 點',{exact:true})).toBeVisible();
 await expect(field).toHaveValue('');await field.fill('1');await add.click();
 await expect(add).toBeDisabled();
 await page.evaluate(()=>{window.RootMobilerunSettings.sync([],false);window.resolveQuota({unlimited:false,remaining:9,available:9,reserved:0,revision:'q3'});});
 await expect(page.locator('#relay')).toBeHidden();await expect(page.locator('#relay')).toBeEmpty();
});

async function forceEditor(page){
 await page.setContent('<dialog id="relay" class="root-mobilerun-settings"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.writes=[];
  const shops={A:{enabled:false,eligibleRooms:2,revision:null},B:{enabled:true,eligibleRooms:1,revision:'r-b'}};
  window.openShop=tenantId=>window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   const value=shops[body.tenantId];
   if(action==='platform.root.mobilerun.settings.read'){
    return {mode:'dedicated',configured:true,epoch:'epoch',revision:'route',names:['預約甲','預約乙'],
     testDispatchAvailable:true,activation:{state:'active',enabled:true},quota:{unlimited:false,available:3,reserved:0,revision:'q'},
     forceAllRooms:{...value}};
   }
   window.writes.push({action,body});
   if(action!=='platform.root.mobilerun.settings.forceAllRooms')throw Error('不應儲存其他設定');
   if(window.late)return new Promise(resolve=>{window.finishForce=resolve;});
   if(window.uncertain)return {enabled:body.enabled,revision:body.revision,eligibleRooms:2};
   return {...(shops[tenantId]={...value,enabled:body.enabled,revision:'rev-'+window.writes.length})};
  },{id:tenantId,name:'合成店'+tenantId});
  window.openShop('A');
 });
 return page.getByRole('checkbox',{name:'強制傳送所有聊天室',exact:true});
}

test('AC-895-R4-08 force preference persists independently, keeps room and quota drafts, and survives a single eligible target',async({page})=>{
 const force=await forceEditor(page);
 await expect(force).toBeEnabled();await expect(force).not.toBeChecked();
 const room=page.getByRole('listitem').first();
 await room.getByRole('button',{name:'修改',exact:true}).click();
 await room.getByRole('textbox').fill('未儲存房名');
 await page.getByRole('spinbutton').fill('5');
 await force.check();
 await expect(page.getByText('已開啟強制傳送設定。',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.writes)).toEqual([{action:'platform.root.mobilerun.settings.forceAllRooms',body:{tenantId:'A',enabled:true,revision:null}}]);
 await expect(room.getByRole('textbox')).toHaveValue('未儲存房名');
 await expect(page.getByRole('spinbutton')).toHaveValue('5');
 await expect(page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'})).toBeChecked();
 await expect(page.getByRole('checkbox',{name:'不限轉傳'})).not.toBeChecked();
 await page.getByRole('button',{name:'重新讀取'}).click();await expect(force).toBeChecked();
 await page.evaluate(()=>window.openShop('B'));
 await expect(force).toBeChecked();
 await expect(page.getByText(/設定兩個以上聊天室才適用/)).toBeVisible();
 for(const width of [320,390,768,1280]){
  await page.setViewportSize({width,height:740});
  await expect(force).toBeVisible();
  expect(await page.locator('#relay').evaluate(d=>d.scrollWidth<=d.clientWidth+1)).toBe(true);
 }
 expect(await page.evaluate(()=>window.writes.length)).toBe(1);
 await force.uncheck();
 await expect(page.getByText('已關閉強制傳送設定。',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.writes.at(-1).body)).toEqual({tenantId:'B',enabled:false,revision:'r-b'});
 await page.evaluate(()=>window.openShop('A'));await expect(force).toBeChecked();
 await expect(page.getByText(/設定兩個以上聊天室才適用/)).toHaveCount(0);
});

test('AC-895-R4-09 reject uncertain acknowledgement, retain draft on reload and ignore late response after revocation',async({page})=>{
 const force=await forceEditor(page);
 await page.evaluate(()=>{window.uncertain=true;});
 const room=page.getByRole('listitem').first();
 await room.getByRole('button',{name:'修改',exact:true}).click();
 await room.getByRole('textbox').fill('再確認名稱');
 await force.click();
 await expect(force).toBeDisabled();await expect(force).toHaveJSProperty('indeterminate',true);
 await expect(page.getByText(/無法確認強制傳送設定/).first()).toBeVisible();
 await page.getByRole('button',{name:'重新讀取'}).click();
 await expect(room.getByRole('textbox')).toHaveValue('再確認名稱');
 await expect(force).toBeEnabled();await expect(force).not.toBeChecked();
 await page.evaluate(()=>{window.late=true;});await force.click();await expect(force).toBeDisabled();
 await page.evaluate(()=>{window.RootMobilerunSettings.sync([],false);window.finishForce({enabled:true,revision:'late',eligibleRooms:2});});
 await expect(page.locator('#relay')).toBeHidden();await expect(page.locator('#relay')).toBeEmpty();
 expect(await page.evaluate(()=>window.writes.length)).toBe(2);
});

const protectedSite='https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app';
async function preflightFixture(page,site=protectedSite){
 await page.setViewportSize({width:320,height:780});
 await page.route('**/*',r=>r.request().isNavigationRequest()
  ?r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><dialog id="relay" class="root-mobilerun-settings"></dialog>'}):r.abort());
 await page.goto(site+'/platform/');
 await page.addStyleTag({path:path.join(root,'platform/platform.css')});
 await page.addScriptTag({path:path.join(root,'platform/mobilerun-settings.js')});
 await page.evaluate(()=>{
  const tenant={id:crypto.randomUUID(),name:'測試商家',version:1,status:'active',expired:false,expiresAt:null,
   features:{booking:true},capabilities:{dataPlaneVerified:true}};
  const data={mode:'dedicated',configured:true,names:['合成專用房'],epoch:crypto.randomUUID(),revision:crypto.randomUUID(),
   testDispatchAvailable:true,activation:{state:'active',enabled:true},
   quota:{unlimited:false,remaining:2,reserved:0,available:2,revision:crypto.randomUUID()},
   forceAllRooms:{enabled:false,eligibleRooms:1,revision:null}};
  const f=window.fixture={tenant,data,calls:[],next:{}};
  f.open=()=>window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   f.calls.push({action,body});
   const response=structuredClone(action==='platform.mobilerun.oa.step'?f.steps[body.step]:{...f.data,...f.next});
   if(f.hold)await new Promise(resolve=>{f.release=resolve;});
   if(f.fail)throw Error('private synthetic detail');
   return response;
  },f.tenant);
  f.open();
 });
 const box=page.locator('#relay details').filter({hasText:'單筆預約測試前核對'});
 return {box,check:box.getByRole('button',{name:'核對轉傳設定'}),status:box.getByRole('status')};
}

test('AC-952-ROOT-01 TEST only, manual repeat read with no approval, sensitive details or mutations',async({page})=>{
 const {box,check,status}=await preflightFixture(page);
 await expect(box).toBeVisible();
 await expect(check).toBeHidden();
 await box.locator('summary').click();
 expect(await page.evaluate(()=>fixture.calls.length)).toBe(1);
 await check.click();
 await expect(status).toContainText('設定版本一致');
 await expect(status).toContainText('可用 2 點');
 await expect(box).toContainText('仍須逐筆許可');
 await expect(box).toContainText('核對原件');
 await expect(box).not.toContainText(/合成專用房|可送出|已核准|[a-f0-9]{8}-/);
 expect(await box.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 const {calls,tenant}=await page.evaluate(()=>fixture);
 expect(calls).toEqual(Array(2).fill({action:'platform.root.mobilerun.settings.read',body:{tenantId:tenant.id,includeQuota:true}}));
 await page.getByRole('spinbutton').fill('5');
 await expect(status).not.toContainText('設定版本一致');
 await check.click();
 await expect(status).toContainText('未儲存');
 await expect(page.getByRole('spinbutton')).toHaveValue('5');
 expect(await page.evaluate(()=>fixture.calls.length)).toBe(2);
 const foreign=await preflightFixture(page,'https://other.invalid');
 await expect(foreign.box).toHaveCount(0);
});

test('AC-952-ROOT-02 changed authorization, versions, route, room or balance stop the check',async({page})=>{
 const {box,check,status}=await preflightFixture(page);
 await box.locator('summary').click();
 const {data}=await page.evaluate(()=>fixture);
 const q=data.quota;
 for(const next of [
  {mode:'shared'},{activation:{state:'legacy',enabled:true,contactAuthorizationRequired:false}},
  {activation:{state:'authorization_required',enabled:true}},{testDispatchAvailable:false},
  {names:['其他房']},{names:['合成專用房','其他房']},{configured:false},
  {revision:data.epoch},{epoch:data.revision},{tenantId:data.epoch},
  {forceAllRooms:null},{forceAllRooms:{...data.forceAllRooms,eligibleRooms:0}},
  {forceAllRooms:{...data.forceAllRooms,revision:data.epoch}},
  {activation:{state:'active',enabled:true,contactAuthorizationRequired:true}},{epoch:null},
  {quota:{unlimited:true,reserved:0,revision:null}},
  {quota:null},{quota:{...q,revision:data.epoch}},{quota:{...q,remaining:0,available:0}},
  {quota:{...q,reserved:1,available:1}},{quota:{...q,available:9}},
 ]){
  await page.evaluate(next=>{fixture.next=next},next);
  await check.click();
  await expect(status).toContainText('停止核對');
  await expect(status).not.toContainText('設定版本一致');
 }
 await page.evaluate(()=>{fixture.fail=true});
 await check.click();
 await expect(status).toContainText('停止核對');
 await expect(status).not.toContainText('private');
 expect(await page.evaluate(()=>fixture.calls.every(c=>c.action==='platform.root.mobilerun.settings.read'))).toBe(true);
});

test('AC-952-ROOT-03 keep drafts and discard a pending read on edit, tenant change or loss of access',async({page})=>{
 const {box,check,status}=await preflightFixture(page);
 await box.locator('summary').click();
 await page.evaluate(()=>{fixture.hold=true});
 await check.click();await expect(check).toBeDisabled();
 await page.getByRole('button',{name:'修改',exact:true}).click();
 const field=page.getByRole('textbox',{name:'聊天室 1'});
 await field.fill('保留我的草稿');
 await page.evaluate(()=>{fixture.hold=false;fixture.release()});
 await check.click();
 await expect(field).toHaveValue('保留我的草稿');
 await expect(status).toContainText('未儲存');
 expect(await page.evaluate(()=>fixture.calls.length)).toBe(2);
 await page.getByRole('button',{name:'取消修改'}).click();
 await page.evaluate(()=>{fixture.hold=true});
 await check.click();
 await page.evaluate(()=>{RootMobilerunSettings.sync([{...fixture.tenant,version:2}],true);fixture.release()});
 await expect(status).toContainText('停止核對');
 await page.evaluate(()=>RootMobilerunSettings.sync([fixture.tenant],false));
 await expect(box).toHaveCount(0);
});

test('AC-952-ROOT-04 a previous shop cannot populate a new check, including default unlimited quota',async({page})=>{
 const {box,check,status}=await preflightFixture(page);
 await box.locator('summary').click();
 await page.evaluate(()=>{fixture.hold=true});
 await check.click();
 await page.evaluate(()=>{
  const f=fixture;
  f.hold=false;
  f.tenant={...f.tenant,id:crypto.randomUUID(),name:'測試商家二'};
  f.data.quota={unlimited:true,available:null,remaining:null,reserved:0,revision:null};
  RootMobilerunSettings.sync([f.tenant],true);
  f.open();
  f.release();
 });
 await box.locator('summary').click();
 await expect(status).toBeEmpty();
 await check.click();
 await expect(status).toContainText('不限點數');
 const ids=await page.evaluate(()=>fixture.calls.map(c=>c.body.tenantId));
 expect(ids).toEqual([ids[0],ids[0],ids[2],ids[2]]);
 expect(ids[2]).not.toBe(ids[0]);
 await box.locator('summary').click();
 await expect(box.getByRole('status',{includeHidden:true})).toBeEmpty();
});

async function trialFixture(page){
 const {box,check,status}=await preflightFixture(page);
 const requestId=await page.evaluate(()=>{
  const requestId='BOOK-'+crypto.randomUUID();
  fixture.steps={pending:{requestId,stage:'approved'},arm:{stage:'armed'},observe:{stage:'observe',matched:1,confirmed:0},
   confirm:{stage:'confirm',matched:1,confirmed:1},revoke:{stage:'revoked'}};
  return requestId;
 });
 await box.locator('summary').click();
 const action=name=>box.getByRole('button',{name,exact:true});
 const read=action('讀取本人準備編號');
 const calls=()=>page.evaluate(()=>fixture.calls.filter(c=>c.action==='platform.mobilerun.oa.step'));
 return {box,check,status,read,requestId,calls,arm:action('啟動單筆測試'),observe:action('只觀察引用'),
  confirm:action('確認並通知會員'),revoke:action('撤銷單筆測試')};
}

test('AC-952-ROOT-05 require manual steps and exactly one observed match before confirming the same request',async({page})=>{
 const {box,check,status,read,requestId,calls,arm,observe,confirm,revoke}=await trialFixture(page);
 await expect(box.getByRole('textbox')).toHaveCount(0);
 await expect(arm).toBeDisabled();
 await check.click();
 await expect(arm).toBeDisabled();
 expect(await calls()).toHaveLength(0);
 await read.click();
 await expect(read).toBeDisabled();
 const tenantId=await page.evaluate(()=>fixture.tenant.id);
 const pending={action:'platform.mobilerun.oa.step',body:{tenantId,step:'pending'}};
 await expect(observe).toBeDisabled();
 await expect(confirm).toBeDisabled();
 let agree=false;
 const prompts=[];
 page.on('dialog',d=>{prompts.push(d.message());return agree?d.accept():d.dismiss()});
 await arm.click();
 expect(await calls()).toEqual([pending]);
 agree=true;
 await arm.click();
 await expect(arm).toBeDisabled();
 await expect(read).toBeDisabled();
 await expect(confirm).toBeDisabled();
 agree=false;
 await observe.click();
 expect(prompts.at(-1)).toMatch(/原件/);
 expect(await calls()).toHaveLength(2);
 agree=true;
 await observe.click();
 await expect(status).toContainText('確認 0 筆');
 await expect(observe).toBeDisabled();
 agree=false;
 await confirm.click();
 expect(prompts.at(-1)).toMatch(/另行.*通知/);
 expect(await calls()).toHaveLength(3);
 agree=true;
 await confirm.click();
 await expect(status).toContainText('確認 1 筆');
 await expect(status).toContainText('實收');
 await expect(confirm).toBeDisabled();
 await expect(check).toBeDisabled();
 await expect(box).not.toContainText(requestId);
 expect(await box.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 await revoke.click();
 await expect(status).toContainText('已撤銷');
 await expect(revoke).toBeDisabled();
 await expect(read).toBeDisabled();
 expect(await calls()).toEqual([pending,...['arm','observe','confirm','revoke'].map(step=>({
  action:'platform.mobilerun.oa.step',body:{tenantId,requestId,step}
 }))]);
 expect(await page.evaluate(()=>[localStorage.length,sessionStorage.length])).toEqual([0,0]);
});

test('AC-952-ROOT-06 revoke after failed preflight and stop on unmatched, malformed or uncertain observation',async({page})=>{
 page.on('dialog',d=>d.accept());
 const first=await trialFixture(page);
 await page.evaluate(()=>fixture.next={mode:'shared'});
 await first.check.click();
 await first.read.click();
 await expect(first.arm).toBeDisabled();
 await first.revoke.click();
 expect((await first.calls()).map(c=>c.body.step)).toEqual(['pending','revoke']);
 for(const failure of [{matched:0},{matched:2},{confirmed:1},{stage:'confirm'},{permit:'never-display'},null]){
  const {check,status,read,requestId,calls,arm,observe,confirm,revoke,box}=await trialFixture(page);
  await check.click();
  await read.click();
  await arm.click();
  await page.evaluate(patch=>{
   if(patch)Object.assign(fixture.steps.observe,patch);
   else fixture.fail=true;
  },failure);
  await observe.click();
  await expect(status).toContainText('勿重送');
  await expect(box).not.toContainText(/private|never-display/);
  for(const blocked of [check,read,arm,observe,confirm])await expect(blocked).toBeDisabled();
  await expect(revoke).toBeEnabled();
  expect((await calls()).map(c=>c.body.step)).toEqual(['pending','arm','observe']);
 }
});

test('AC-952-ROOT-07 discard delayed responses on edit, shop change, lost access and navigation',async({page})=>{
 page.on('dialog',d=>d.accept());
 for(const change of ['edit','shop','access','navigation']){
  const {box,check,read,calls,arm,observe,confirm,revoke}=await trialFixture(page);
  await check.click();
  await read.click();
  await page.evaluate(()=>{fixture.hold=true});
  await arm.click();
  for(const blocked of [check,read,arm,observe,confirm,revoke])await expect(blocked).toBeDisabled();
  if(change==='edit')await page.getByRole('spinbutton').fill('5');
  await page.evaluate(change=>{
   if(change==='shop')RootMobilerunSettings.sync([{...fixture.tenant,id:crypto.randomUUID()}],true);
   if(change==='access')RootMobilerunSettings.sync([fixture.tenant],false);
   if(change==='navigation')window.dispatchEvent(new PageTransitionEvent('pagehide'));
   fixture.release();
  },change);
  if(change==='edit'){
   await expect(revoke).toBeEnabled();
   for(const blocked of [arm,observe,confirm])await expect(blocked).toBeDisabled();
  }else await expect(box).toHaveCount(0);
  expect((await calls()).map(c=>c.body.step)).toEqual(['pending','arm']);
 }
});

test('AC-952-ROOT-08 no manual identifiers, no resumed action on a previous stage or unknown pending response',async({page})=>{
 for(const patch of [{stage:'armed'},{stage:'observe'},{stage:'confirm'},{stage:'revoked'},{stage:['approved']},
  {requestId:'BOOK-1234567890'},{requestId:'BOOK-A0000000-0000-4000-8000-000000000000'},
  {requestId:'BOOK-00000000-0000-1000-8000-000000000000'},{permit:'private-never-display'}]){
  const {box,check,read,requestId,calls,arm,observe,confirm,revoke}=await trialFixture(page);
  await check.click();
  await page.evaluate(p=>Object.assign(fixture.steps.pending,p),patch);
  await read.click();
  await expect(box).not.toContainText(requestId);
  await expect(box).not.toContainText('private-never-display');
  for(const blocked of [check,read,arm,observe,confirm])await expect(blocked).toBeDisabled();
  if(['armed','observe','confirm'].includes(patch.stage))await expect(revoke).toBeEnabled();
  else await expect(revoke).toBeDisabled();
  expect((await calls()).map(c=>c.body.step)).toEqual(['pending']);
 }
});
