const {test,expect}=require('playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const root=path.resolve(__dirname,'../..');

for(const shopKind of ['legacy','active']){
test(shopKind+' relay confirms the saved recipient list without stopping existing delivery',async({page})=>{
 await page.setViewportSize({width:320,height:740});
 await page.setContent('<dialog id="relay"></dialog>');
 await page.addScriptTag({content:fs.readFileSync(path.join(root,'platform/mobilerun-settings.js'),'utf8')});
 await page.evaluate(shopKind=>{
  window.relayCalls=[];
  let missing=true;
  const legacy=shopKind==='legacy';
  window.RootMobilerunSettings.open(document.querySelector('#relay'),async(action,body)=>{
   window.relayCalls.push({action,body});
   if(action.endsWith('.activation'))missing=false;
   return {mode:'dedicated',configured:true,names:['甲櫃檯','乙櫃檯'],revision:'v2',epoch:'e2',
    testDispatchAvailable:true,activation:legacy?{state:'legacy',enabled:true,contactAuthorizationRequired:missing}:
      {state:missing?'authorization_required':'active',enabled:true}};
  },{id:'fixture-legacy-shop',name:'測試商家'});
 },shopKind);
 const confirm=page.getByRole('button',{name:'確認完整資料授權'});
 await expect(confirm).toBeVisible();
 if(shopKind==='active')await expect(page.getByRole('button',{name:'停止轉傳'})).toBeEnabled();
 await expect(confirm).toBeDisabled();
 await expect(page.locator('#rootMerchantRelayDispatch')).toHaveText('部分聊天室尚未獲准接收姓名與電話');
 const consent=page.getByLabel(/確認這些聊天室的所有成員/);
 await consent.check();
 await expect(confirm).toBeEnabled();
 await page.getByRole('button',{name:'修改',exact:true}).first().click();
 const field=page.getByRole('textbox',{name:'聊天室 1',exact:true});
 await field.fill('未儲存群組');
 await expect(confirm).toBeDisabled();
 await field.fill('甲櫃檯');
 await expect(confirm).toBeDisabled();
 await consent.check();
 await confirm.click();
 await expect(page.locator('#relay form').getByRole('status')).toHaveText('已確認完整資料授權，只適用之後的新通知，不會補送。');
 await expect(confirm).toBeHidden();
 expect(await page.evaluate(()=>window.relayCalls.filter(c=>c.action.endsWith('.activation')).map(c=>c.body))).toEqual([
  {tenantId:'fixture-legacy-shop',enabled:true,epoch:'e2',revision:'v2',confirmRecipients:true},
 ]);
});
}
