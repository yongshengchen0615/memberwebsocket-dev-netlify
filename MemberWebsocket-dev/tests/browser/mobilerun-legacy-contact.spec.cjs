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
   let saved=false;
   const fresh=prior==='route_required';
   window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
    window.relayCalls.push({action,body});
    if(action.endsWith('.saveEnabled'))saved=true;
    return {mode:fresh&&!saved?'off':'dedicated',configured:!fresh||saved,names:fresh&&!saved?[]:['合成櫃檯'],
     revision:fresh&&!saved?null:'r2',epoch:fresh&&!saved?null:'e2',
     testDispatchAvailable:saved||prior==='legacy',activation:{state:prior==='legacy'?'legacy':saved?'active':prior,
      enabled:saved||!fresh,contactAuthorizationRequired:prior==='legacy'&&!saved}};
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
  await save.click();
  await expect(page.locator('#relay form').getByRole('status')).toContainText('不會補送');
  expect(await page.evaluate(()=>window.relayCalls.slice(1))).toEqual([
   {action:'platform.root.mobilerun.settings.saveEnabled',body:{tenantId:'fixture-selected-shop',names:['合成櫃檯'],
    revision:prior==='route_required'?null:'r2',epoch:prior==='route_required'?null:'e2'}},
  ]);
 });
}
