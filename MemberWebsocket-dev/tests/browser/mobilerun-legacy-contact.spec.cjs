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
  await expect(page.getByRole('checkbox')).toHaveCount(0);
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
    revision:prior==='route_required'?null:'r2',epoch:prior==='route_required'?null:'e2'}},
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:[],revision:'r2',epoch:'e2'}},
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
