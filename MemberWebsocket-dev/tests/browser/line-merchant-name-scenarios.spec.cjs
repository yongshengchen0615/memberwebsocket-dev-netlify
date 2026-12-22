const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.resolve(__dirname,'../..',file),'utf8');
test('LINE settings show the selected merchant and update verified same-shop names without changing entry values',async({page})=>{
 await page.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<main id="root"><nav data-line-feature-nav></nav><div data-line-feature-content></div></main>'}));
 await page.goto('https://example.test/');
 await page.addScriptTag({content:read('admin/business-line-settings.js')});
 await page.evaluate(()=>{
  window.shop={id:'11111111-1111-4111-8111-111111111111',slug:'shop-a',name:'甲商家',version:1,status:'active',
    features:{membership:true,booking:true},settingsPermissions:{memberLineSettings:true},
    line:{memberChannelId:'2012345678',memberLiffId:'2012345678-member',bookingLiffId:'2012345678-booking'}};
  window.mountShop=()=>window.BusinessLineSettings.mount({root:document.querySelector('#root'),centralizedSharedSettings:true,data:{tenant:window.shop},request:async action=>{
   if(action==='platform.settings.access')return {tenant:window.shop,permissions:{memberLineSettings:true},owner:true};
   throw Error('unexpected write '+action);
  }});
  window.mountShop();
 });
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('甲商家');
 const input=page.locator('input[name=memberLiffId]');
 await expect(input).toHaveValue('2012345678-member');
 await page.evaluate(()=>{window.shop={...window.shop,name:'甲商家新名',version:2};window.mountShop();});
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('甲商家新名');
 await expect(input).toHaveValue('2012345678-member');
 await page.evaluate(()=>{
   window.BusinessLineSettings.applyVerifiedName({...window.shop,name:'甲商家再次更名',version:3});
 });
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('甲商家再次更名');
 // Late earlier same-shop response cannot overwrite the verified rename.
 await page.evaluate(()=>window.mountShop());
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('甲商家再次更名');
 await page.evaluate(()=>{window.BusinessLineSettings.select('booking');});
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('甲商家再次更名');
 await page.evaluate(()=>{window.shop={...window.shop,id:'22222222-2222-4222-8222-222222222222',slug:'shop-b',name:'乙商家',version:1};window.mountShop();});
 await expect(page.locator('[data-line-merchant-name]:visible')).toHaveText('乙商家');
 await expect(page.locator('[data-line-merchant-name]:visible')).not.toContainText('甲商家');
});

test('LINE scenario cards distinguish triggers, recipients and excluded cases at phone width',async({page})=>{
 await page.setViewportSize({width:320,height:800});
 await page.route('https://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<main id="root"><nav class="business-line-feature-nav" data-line-feature-nav></nav><div data-line-feature-content></div></main>'}));
 await page.goto('https://example.test/');
 await page.addStyleTag({content:read('theme.css')});
 await page.addStyleTag({content:read('admin/business-line-settings.css')});
 await page.addScriptTag({content:read('admin/business-line-settings.js')});
 await page.evaluate(()=>{
   const tenant={id:'11111111-1111-4111-8111-111111111111',slug:'shop-a',name:'甲'.repeat(100),version:1,status:'active',
    features:{membership:true,points:true,events:true,calendar:true,booking:true},settingsPermissions:{memberLineSettings:true},line:{memberChannelId:'2012345678'}};
   window.BusinessLineSettings.mount({root:document.querySelector('#root'),centralizedSharedSettings:true,data:{tenant},request:async action=>{throw Error('unexpected request '+action);}});
 });
 const guide=page.locator('[data-line-notification-scenario]:visible');
 await expect(guide).toContainText('觸發');
 await expect(guide).toContainText('收件者');
 await expect(guide).toContainText('不通知');
 await expect(guide).toContainText('首次入會');
 await expect(guide).toContainText('目前不會自動通知管理員');
 for(const feature of ['points','events','booking']){
  await page.evaluate(feature=>window.BusinessLineSettings.select(feature),feature);
  await expect(guide.first()).toContainText('觸發');
  await expect(guide.first()).toContainText('收件者');
  await expect(guide.first()).toContainText('不通知');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
 }
 await page.evaluate(()=>window.BusinessLineSettings.select('calendar'));
 await expect(guide).toContainText('沒有自動 LINE 推播');
 await expect(page.locator('[data-business-line-feature=calendar] input[name=notificationDisabled]')).toHaveCount(0);
});
