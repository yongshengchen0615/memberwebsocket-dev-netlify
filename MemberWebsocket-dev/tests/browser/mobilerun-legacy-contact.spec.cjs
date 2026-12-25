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
 expect(await page.evaluate(()=>window.relayCalls)).toEqual([{action:'platform.root.mobilerun.settings.read',body:{tenantId:'fixture-selected-shop',includeQuota:true}},{action:'platform.root.mobilerun.reply.read',body:{tenantId:'fixture-selected-shop'}}]);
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
 expect(await page.evaluate(()=>window.relayCalls.map(c=>c.action.split('.').slice(-2).join('.')))).toEqual(['settings.read','reply.read']);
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
