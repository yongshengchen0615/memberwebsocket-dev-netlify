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
    if(action.endsWith('.saveEnabled')){saved=true;empty=body.names.length===0;}
    return {mode:(fresh&&!saved)||empty?'off':'dedicated',configured:!fresh||saved,names:(fresh&&!saved)||empty?[]:['合成櫃檯'],
     revision:fresh&&!saved?null:'r2',epoch:fresh&&!saved?null:'e2',
     testDispatchAvailable:saved||prior==='legacy',activation:{state:prior==='legacy'?'legacy':empty?'route_required':saved?'active':prior,
      enabled:prior==='legacy'||!empty&&(saved||!fresh),contactAuthorizationRequired:prior==='legacy'&&!saved}};
   },{id:'fixture-selected-shop',name:'測試商家'});
  },prior);
  if(prior==='route_required'){
   await page.getByRole('button',{name:'新增聊天室'}).click();
   await page.getByRole('textbox',{name:'聊天室 1',exact:true}).fill('合成櫃檯');
  }
  const save=page.getByRole('button',{name:'儲存並啟用轉傳'});
  await expect(save).toBeEnabled();
  await expect(page.getByText(/儲存後會向這些聊天室轉傳/)).toBeVisible();
  await expect(page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'})).toBeChecked();
  await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toHaveCount(0);
  await save.click();
  await expect(page.locator('#relay form').getByRole('status')).toContainText('不會補送');
  await expect(page.getByRole('button',{name:'停止轉傳',exact:true})).toHaveCount(0);
  await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
  await page.getByRole('button',{name:'刪除',exact:true}).click();
  await page.getByRole('button',{name:'儲存聊天室設定'}).click();
  await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
  expect(await page.evaluate(()=>window.relayCalls.slice(1))).toEqual([
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:['合成櫃檯'],
    revision:prior==='route_required'?null:'r2',epoch:prior==='route_required'?null:'e2',enabled:true,includeQuota:true}},
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:[],revision:'r2',epoch:'e2',enabled:false,includeQuota:true}},
  ]);
 });
}

test('relay report distinguishes a blocked destination from unknown delivery',async({page})=>{
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   if(!action.endsWith('.reports'))return {mode:'dedicated',configured:true,names:['合成甲','合成乙','合成丙']};
   if(body.tenantId!=='fixture-selected-shop')throw new Error('Wrong merchant');
   return {rows:[
    {destination:'合成甲',status:'review',reason:'contact_authorization_missing'},
    {destination:'合成乙',status:'review',reason:'uncertain'},
    {destination:'合成丙',status:'sent'},
   ].map(row=>({...row,eventKind:'created',eventProgress:{total:3,sent:1,pending:0,complete:false}}))};
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 await page.getByRole('button',{name:'查詢轉傳紀錄'}).click();
 const blocked=page.locator('section li').filter({hasText:'合成甲'});
 const uncertain=page.locator('section li').filter({hasText:'合成乙'});
 await expect(blocked).toContainText('未授權收件，未送出');
 await expect(blocked).not.toContainText('無法確認送出');
 await expect(uncertain).toContainText('無法確認送出，不自動重送');
 await expect(page.locator('section li').filter({hasText:'合成丙'})).toContainText('已送出');
 await expect(blocked).toContainText('有聊天室未送出（1/3）');
});

test('AC-RELAY-SWITCH-002 explicit merchant switch preserves room names and does not write until save',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let saved={mode:'dedicated',configured:true,names:['合成甲','合成乙'],epoch:'e1',revision:'r1',testDispatchAvailable:true,activation:{state:'active',enabled:true}};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.saveEnabled'))saved={...saved,mode:body.enabled?'dedicated':'off',names:body.names,epoch:'e2',revision:'r2',activation:{state:body.enabled?'active':'route_required',enabled:body.enabled}};
   return saved;
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 const toggle=page.getByRole('checkbox',{name:'啟用 LINE 預約轉傳'});
 await expect(toggle).toBeChecked();
 await toggle.uncheck();
 expect(await page.evaluate(()=>window.relayCalls.length)).toEqual(1);
 await page.getByRole('button',{name:'儲存聊天室設定'}).click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('已停用');
 await expect(toggle).not.toBeChecked();
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成甲');
 await expect(page.getByRole('textbox',{name:'聊天室 2',exact:true})).toHaveValue('合成乙');
 await page.getByRole('button',{name:'重新讀取'}).click();
 await expect(toggle).not.toBeChecked();
 await toggle.check();
 await page.getByRole('button',{name:'儲存並啟用轉傳'}).click();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('轉傳已開通');
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.saveEnabled')).map(c=>c.body))).toEqual([
  {tenantId:'fixture-selected-shop',epoch:'e1',revision:'r1',names:['合成甲','合成乙'],enabled:false,includeQuota:true},
  {tenantId:'fixture-selected-shop',epoch:'e2',revision:'r2',names:['合成甲','合成乙'],enabled:true,includeQuota:true}
 ]);
});

test('AC-RELAY-QUOTA-002 root quota distinguishes exhausted from unlimited and top-up uses the selected revision',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addStyleTag({content:fs.readFileSync(path.join(root,'platform/platform.css'),'utf8')});
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(()=>{
  window.relayCalls=[];let quota={unlimited:false,remaining:0,reserved:0,available:0,revision:'q1'};
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.quota')){
    if(body.operation==='topup')quota={...quota,remaining:body.value,available:body.value,revision:'q2'};
    if(body.operation==='set')quota={...quota,unlimited:body.value===0,remaining:null,available:null,revision:'q3'};
    return quota;
   }
   return {configured:true,mode:'dedicated',names:['合成甲'],epoch:'e1',revision:'r1',activation:{state:'active',enabled:true},quota};
  },{id:'fixture-selected-shop',name:'測試商家'});
 });
 await expect(page.getByText('可轉傳點數：剩 0 點',{exact:true})).toBeVisible();
 await page.getByRole('spinbutton',{name:'手動補點'}).fill('2');
 await page.getByRole('button',{name:'補充點數'}).click();
 await expect(page.getByText('可轉傳點數：剩 2 點',{exact:true})).toBeVisible();
 await page.getByRole('spinbutton',{name:'設定轉傳額度（0＝不限）'}).fill('0');
 await page.getByRole('button',{name:'儲存額度'}).click();
 await expect(page.getByText('可轉傳點數：不限',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'補充點數'})).toBeDisabled();
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.quota')).map(c=>c.body))).toEqual([
  {tenantId:'fixture-selected-shop',operation:'topup',value:2,revision:'q1'},
  {tenantId:'fixture-selected-shop',operation:'set',value:0,revision:'q2'}
 ]);
 expect(await page.evaluate(()=>window.relayCalls.some(c=>c.action.endsWith('.saveEnabled')))).toBe(false);
 await expect(page.getByRole('textbox',{name:'聊天室 1',exact:true})).toHaveValue('合成甲');
 await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
