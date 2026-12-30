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

test('AC-513-GRANT-03 one-time TEST authorization uses selected merchant and exact codes, not a confirmation button',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.authorize'))return {grantId:'70000000-0000-4000-8000-000000000abc',expiresAt:'2099-01-01T00:00:00Z',count:2};
   return {mode:'dedicated',configured:true,names:['合成櫃檯'],epoch:'e1',revision:'r1',activation:{state:'active',enabled:true}};
  },{id:'fixture-selected-shop',slug:'fixture-business',name:'測試商家'});
 });
 const button=page.getByRole('button',{name:'建立一次性授權'});
 await button.click();
 await expect(page.getByText('請填入聊天室及不重複的完整識別碼。')).toBeVisible();
 await page.getByLabel('已授權聊天室完整名稱').fill('合成櫃檯');
 const codeField=page.getByLabel('已核對的 10 碼預約識別碼（空格分隔）');
 await expect(page.locator('#relay textarea')).toHaveCount(0);
 await expect(codeField).toHaveAttribute('type','text');
 await codeField.fill('0123456789 0123456789');
 await button.click();
 await expect(page.getByText('請填入聊天室及不重複的完整識別碼。')).toBeVisible();
 expect(await page.evaluate(()=>window.relayCalls.filter(x=>x.action.endsWith('.authorize')).length)).toBe(0);
 await codeField.fill('0123456789 a123456789');
 await button.click();
 await expect(page.getByText('70000000-0000-4000-8000-000000000abc')).toBeVisible();
 await expect(page.getByText(/尚未確認預約或發送通知/)).toBeVisible();
 expect(await page.evaluate(()=>window.relayCalls.filter(x=>x.action.endsWith('.authorize')))).toEqual([{
  action:'platform.root.mobilerun.llm-supervised.authorize',
  body:{tenantId:'fixture-selected-shop',business:'fixture-business',room:'合成櫃檯',codes:['0123456789','a123456789']}
 }]);
 expect(await page.evaluate(()=>window.relayCalls.filter(x=>x.action.includes('confirm')).length)).toBe(0);
});

test('AC-513-EXEC-03 explicit TEST batch uses same scope and displays a stopped uncertain result',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.execute'))return {results:[
    {code:'0123456789',status:'confirmed',noticeQueued:true},{code:'a123456789',status:'unknown'}]};
   return {mode:'dedicated',configured:true,names:['合成櫃檯'],epoch:'e1',revision:'r1',activation:{state:'active',enabled:true}};
  },{id:'fixture-selected-shop',slug:'fixture-business',name:'測試商家'});
 });
 const execute=page.getByRole('button',{name:'授權並由後端確認與通知',exact:true});
 await execute.click();
 await expect(page.getByText('請填入聊天室及不重複的完整識別碼。')).toBeVisible();
 await page.getByLabel('已授權聊天室完整名稱').fill('合成櫃檯');
 await page.getByLabel('已核對的 10 碼預約識別碼（空格分隔）').fill('0123456789 a123456789');
 await execute.click();
 await expect(page.getByText(/已確認且通知已排入：1 筆/)).toBeVisible();
 await expect(page.getByText(/先核對實際預約與通知紀錄/)).toBeVisible();
 expect(await page.evaluate(()=>window.relayCalls.filter(x=>x.action.endsWith('.execute')))).toEqual([{
  action:'platform.root.mobilerun.llm-supervised.execute',
  body:{tenantId:'fixture-selected-shop',business:'fixture-business',room:'合成櫃檯',codes:['0123456789','a123456789']}
 }]);
 await expect(execute).toBeDisabled();
});

test('AC513-HOURLY-BROWSER configured recognition displays one global hourly switch, no extra authorization, and preserves room settings',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let hourly={enabled:false,revision:'r-hour-1',intervalMinutes:60};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.hourly')){hourly={...hourly,enabled:body.enabled,revision:'r-hour-2'};return hourly;}
   return {configured:true,mode:'dedicated',names:['合成既有聊天室'],revision:'r-route',epoch:'e-route',testDispatchAvailable:true,activation:{state:'active',enabled:true},llmHourly:hourly};
  },{id:'fixture-selected-shop',name:'測試商家',slug:'fixture'});
 });
 const toggle=page.getByRole('checkbox',{name:'每小時開機辨識（全站）'});
 await expect(toggle).toBeVisible();
 await expect(toggle).not.toBeChecked();
 await expect(page.getByRole('heading',{name:'一次性後端確認授權（TEST）'})).toHaveCount(0);
 await toggle.check();
 await expect(toggle).toBeChecked();
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成既有聊天室');
 expect(await page.evaluate(()=>window.relayCalls)).toEqual([
  {action:'platform.root.mobilerun.settings.read',body:{tenantId:'fixture-selected-shop',includeQuota:true}},
  {action:'platform.root.mobilerun.settings.hourly',body:{tenantId:'fixture-selected-shop',enabled:true,revision:'r-hour-1'}}
 ]);
});

async function openRecognition(page,windows=null,saveMode='ok'){
 await page.setContent('<dialog id="relay" class="root-mobilerun-settings"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(({windows,saveMode})=>{
  window.relayCalls=[];
  let hourly={enabled:windows!==null,revision:'r1',intervalMinutes:60,windows};
  const route={configured:true,mode:'dedicated',names:['合成聊天室'],revision:'route',epoch:'epoch',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.hourly')){
    if(saveMode==='conflict')throw Error('設定已更新');
    if(saveMode==='pending')await new Promise(resolve=>{window.finishSave=resolve;});
    hourly={enabled:body.enabled,revision:'r2',intervalMinutes:60,windows:body.windows};
    return saveMode==='mismatch'?{...hourly,windows:null}:hourly;
   }
   if(action.endsWith('.saveEnabled'))route.names=body.names;
   return {...route,llmHourly:hourly};
  },{id:'fixture-shop',name:'合成店',slug:'fixture'});
 },{windows,saveMode});
 const editor=page.locator('.mobilerun-hourly-section');
 const enabled=editor.getByRole('checkbox',{name:'定時開機辨識（全站）'});
 await expect(enabled).toBeVisible();
 return {editor,enabled,custom:editor.getByRole('radio',{name:'自訂時段'}),allDay:editor.getByRole('radio',{name:'全天每小時'}),
  save:editor.getByRole('button',{name:'儲存辨識設定'}),add:editor.getByRole('button',{name:'新增時段'}),
  preview:editor.getByLabel('每日查驗時間'),field:(n,label)=>editor.getByLabel('時段 '+n+' '+label,{exact:true})};
}

test('AC516 daily preview uses Taiwan time, half-open adjacent windows and one explicit save on mobile',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 const {editor,enabled,custom,allDay,save,add,preview,field}=await openRecognition(page,null,'pending');
 await expect(allDay).toBeChecked();
 await expect(enabled).not.toBeChecked();
 await expect(save).toBeDisabled();
 await expect(editor).toContainText('台灣時間');
 await expect(editor).toContainText('不會定時開機');
 await expect(editor).toContainText('轉傳');
 await expect(page.getByRole('heading',{name:'一次性後端確認授權（TEST）'})).toHaveCount(0);
 await page.getByRole('button',{name:'新增聊天室'}).click();
 const room=page.getByRole('textbox',{name:'聊天室 2',exact:true});
 await room.fill('未儲存聊天室');
 await enabled.check();
 await custom.check();
 await expect(preview).toHaveText('09:00、10:00、11:00、12:00、13:00、14:00、15:00、16:00、17:00、18:00');
 await field(1,'結束時間').fill('13:00');
 await add.click();
 await field(2,'開始時間').fill('13:00');
 await field(2,'結束時間').fill('19:00');
 await field(2,'間隔小時').fill('2');
 await expect(preview).toHaveText('09:00、10:00、11:00、12:00、13:00、15:00、17:00');
 expect(await page.locator('dialog').evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 expect(await page.evaluate(()=>window.relayCalls)).toEqual([{action:'platform.root.mobilerun.settings.read',body:{tenantId:'fixture-shop',includeQuota:true}}]);
 await save.click();
 await expect(save).toBeDisabled();
 await expect(enabled).toBeDisabled();
 await expect(field(1,'開始時間')).toBeDisabled();
 await page.evaluate(()=>window.finishSave());
 await expect(editor).toContainText('已儲存');
 await expect(save).toBeDisabled();
 await expect(room).toHaveValue('未儲存聊天室');
 expect(await page.evaluate(()=>window.relayCalls.slice(1))).toEqual([{action:'platform.root.mobilerun.settings.hourly',body:{
  tenantId:'fixture-shop',enabled:true,revision:'r1',windows:[{start:'09:00',end:'13:00',intervalHours:1},{start:'13:00',end:'19:00',intervalHours:2}]
 }}]);
 await page.getByRole('button',{name:'重新讀取'}).click();
 await expect(field(2,'間隔小時')).toHaveValue('2');
 await allDay.check();
 await enabled.uncheck();
 await save.click();
 expect(await page.evaluate(()=>window.relayCalls.at(-1).body)).toEqual({tenantId:'fixture-shop',enabled:false,revision:'r2',windows:null});
});

test('AC516 rejects invalid windows and midnight overlaps, allows touching endpoints and keeps input order',async({page})=>{
 const {editor,preview,save,field,add}=await openRecognition(page,[{start:'21:30',end:'03:30',intervalHours:2}]);
 await expect(preview).toHaveText('01:30、21:30、23:30');
 await expect(save).toBeDisabled();
 await add.click();
 await field(2,'開始時間').fill('02:00');
 await field(2,'結束時間').fill('09:30');
 await expect(editor).toContainText('重疊');
 await expect(save).toBeDisabled();
 await field(2,'開始時間').fill('09:30');
 await expect(editor).toContainText('不可相同');
 await expect(save).toBeDisabled();
 await field(2,'開始時間').fill('');
 await expect(save).toBeDisabled();
 await field(2,'開始時間').fill('03:30');
 for(const value of ['','0','1.5','25']){
  await field(2,'間隔小時').fill(value);
  await expect(save).toBeDisabled();
 }
 await field(2,'間隔小時').fill('3');
 await expect(preview).toHaveText('01:30、03:30、06:30、21:30、23:30');
 await add.click();
 await editor.getByRole('button',{name:'刪除時段 3'}).click();
 expect(await page.evaluate(()=>window.relayCalls.length)).toBe(1);
 await save.click();
 await expect(editor).toContainText('已儲存');
 expect(await page.evaluate(()=>window.relayCalls.at(-1).body.windows)).toEqual([
  {start:'21:30',end:'03:30',intervalHours:2},{start:'03:30',end:'09:30',intervalHours:3}
 ]);
});

test('AC516 disabling preserves overnight hours and ignoring a late save after access is revoked prevents redisplay',async({page})=>{
 const windows=[{start:'22:00',end:'05:00',intervalHours:2}];
 const {enabled,save}=await openRecognition(page,windows,'pending');
 await enabled.uncheck();
 await save.click();
 await expect(enabled).toBeDisabled();
 await page.evaluate(()=>{window.RootMobilerunSettings.sync([],false);window.finishSave();});
 await expect(page.locator('#relay')).toBeHidden();
 await expect(page.locator('#relay')).toBeEmpty();
 expect(await page.evaluate(()=>window.relayCalls.slice(1))).toEqual([{action:'platform.root.mobilerun.settings.hourly',
  body:{tenantId:'fixture-shop',enabled:false,revision:'r1',windows}}]);
});

for(const mode of ['conflict','mismatch']){
 test('AC516 '+mode+' requires reload, independent route save does not submit or discard an edited schedule',async({page})=>{
  const {editor,save,field}=await openRecognition(page,[{start:'09:00',end:'19:00',intervalHours:1}],mode);
  await field(1,'間隔小時').fill('4');
  await page.getByRole('button',{name:'新增聊天室'}).click();
  await page.getByRole('textbox',{name:'聊天室 2',exact:true}).fill('合成第二聊天室');
  await page.getByRole('button',{name:'儲存轉傳設定'}).click();
  await expect(field(1,'間隔小時')).toHaveValue('4');
  expect(await page.evaluate(()=>window.relayCalls.map(x=>x.action.split('.').at(-1)))).toEqual(['read','saveEnabled']);
  await save.click();
  await expect(editor).toContainText('請重新讀取');
  await expect(save).toBeDisabled();
  await page.getByRole('button',{name:'重新讀取'}).click();
  await expect(field(1,'間隔小時')).toBeEnabled();
  await expect(field(1,'間隔小時')).toHaveValue(mode==='conflict'?'1':'4');
 });
}

test('AC519 merchant settings save room, exact menu label and an adjustable positive batch size',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.writes=[];
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   if(action.endsWith('settings.desk')){window.writes.push(body);return {...body,revision:'new'};}
   return {configured:false,names:[],desk:{chat:null,menu:null,limit:3,revision:null}};
  },{id:'shop-a',name:'合成商家'});
 });
 await page.getByLabel('櫃檯官方帳號聊天室完整名稱').fill('合成櫃檯');
 await page.getByLabel('圖文選單按鈕名稱').fill('資格申請');
 const limit=page.getByLabel('每次最多確認幾筆預約');
 await expect(limit).toHaveValue('3');await limit.fill('0');
 const save=page.getByRole('button',{name:'儲存櫃檯設定'});
 await save.click();expect(await page.evaluate(()=>window.writes)).toEqual([]);
 await limit.fill('12');await save.click();
 await expect(page.getByText('已設定每次最多確認 12 筆。')).toBeVisible();
 expect(await page.evaluate(()=>window.writes)).toEqual([{tenantId:'shop-a',chat:'合成櫃檯',menu:'資格申請',limit:12,revision:null}]);
});
