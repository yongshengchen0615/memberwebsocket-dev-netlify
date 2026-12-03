const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
let server,base;
const script=path.resolve(__dirname,'../../admin/merchant-notification-recipients.js');
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  if(req.url==='/binding.js'){
   res.setHeader('Content-Type','text/javascript; charset=utf-8');
   return res.end(fs.readFileSync(script));
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-Hant"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"><footer data-shared-actions></footer></div></body></html>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
for(const width of [390,1280]){
 for(const blocked of [false,true]){
 test('AC-RECIPIENT-SIMPLE-'+width+'-'+(blocked?'FALLBACK':'AUTO')+': one action opens LINE, verified proof auto-binds, pending never binds',
 async({page})=>{
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.setViewportSize({width,height:850});
  await page.goto(base+'/');
  await page.evaluate((blocked)=>{
   window.__proof='pending';window.__finished=0;window.__calls=[];window.__opened='';window.__closed=false;
   window.BusinessLineSettings={hasUnsaved:()=>false};
   window.open=blocked?()=>null:()=>({
    opener:null,location:{replace(url){window.__opened=url;}},close(){window.__closed=true;}
   });
   window.__request=async(action,payload)=>{
    window.__calls.push(action);
    if(action==='platform.notification-recipient.status')return {
     bound:window.__finished>0,configured:true,loginChannelId:'2099999999',loginLiffId:'2099999999-recipient'
    };
    if(action==='platform.merchant-admin.list')return {admins:[]};
    if(action==='platform.notification-recipient.begin')return {
     challenge:'12345678-1234-4234-8234-123456789abc',
     loginUrl:'https://liff.line.me/2099999999-recipient/?challenge=12345678-1234-4234-8234-123456789abc',
     expiresInSeconds:300
    };
    if(action==='platform.notification-recipient.progress')return {state:window.__proof};
    if(action==='platform.notification-recipient.finish'){window.__finished++;return {bound:true};}
    throw Error('Unexpected action '+action);
   };
  },blocked);
  await page.addScriptTag({url:base+'/binding.js'});
  await page.evaluate(()=>{
   window.MerchantNotificationRecipients.mount({
    root:document.getElementById('root'),
    tenant:{id:'11111111-1111-4111-8111-111111111111',slug:'demo-merchant',version:3,
     features:{booking:true},line:{adminLiffId:'2010791619-management'},
     moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}},
    request:window.__request
   });
  });
  const section=page.locator('[data-merchant-recipient-binding=true]');
  await expect(section.getByRole('button',{name:'開始綁定通知 LINE'})).toBeEnabled();
  await expect(section.locator('[data-recipient-advanced]')).not.toHaveAttribute('open','');
  await section.getByRole('button',{name:'開始綁定通知 LINE'}).click();
  await expect(section.locator('[data-recipient-countdown]')).toContainText('4:');
  await expect(section.getByRole('link',{name:blocked?'開啟 LINE 驗證':'再次開啟 LINE 驗證'})).toBeVisible();
  if(!blocked)expect(await page.evaluate(()=>window.__opened)).toContain('https://liff.line.me/');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(section.locator('[role=status]').first()).toContainText('等待');
  expect(await page.evaluate(()=>window.__finished)).toBe(0);
  await page.evaluate(()=>{window.__proof='verified';window.dispatchEvent(new Event('focus'));});
  await expect(section.locator('[role=status]').first()).toContainText('已綁定');
  expect(await page.evaluate(()=>window.__finished)).toBe(1);
  expect(await page.evaluate(()=>window.__calls.filter(x=>x==='platform.notification-recipient.finish').length)).toBe(1);
  await expect(section.locator('[data-recipient-countdown]')).toBeHidden();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  expect(await page.evaluate(()=>window.__finished)).toBe(1);
  // A later challenge that expires must not write a second active binding.
  await section.getByRole('button',{name:'開始綁定通知 LINE'}).click();
  await page.evaluate(()=>{window.__proof='expired';window.dispatchEvent(new Event('focus'));});
  await expect(section.locator('[role=status]').first()).toContainText('過期');
  expect(await page.evaluate(()=>window.__finished)).toBe(1);
  expect(errors).toEqual([]);
 });
 }
}

test('AC-RECIPIENT-SIMPLE-SETUP: first-time configuration remains discoverable and blocks premature binding',async({page})=>{
 await page.goto(base+'/');
 await page.evaluate(()=>{
  window.BusinessLineSettings={hasUnsaved:()=>false};
  window.__request=async(action)=>{
   if(action==='platform.notification-recipient.status')return {configured:false,bound:false,loginChannelId:'',loginLiffId:''};
   if(action==='platform.merchant-admin.list')return {admins:[]};
   throw Error('unconfigured admin must not start LINE binding: '+action);
  };
 });
 await page.addScriptTag({url:base+'/binding.js'});
 await page.evaluate(()=>{
  window.MerchantNotificationRecipients.mount({
   root:document.getElementById('root'),
   tenant:{id:'11111111-1111-4111-8111-111111111112',slug:'new-merchant',version:1,
    features:{booking:true},line:{adminLiffId:'2010791619-management'},
    moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}},
   request:window.__request
  });
 });
 const section=page.locator('[data-merchant-recipient-binding=true]');
 await expect(section.getByRole('button',{name:'開始綁定通知 LINE'})).toBeDisabled();
 await expect(section.locator('[data-recipient-advanced]')).toHaveAttribute('open','');
 await expect(section.locator('[role=status]').first()).toContainText('首次使用');
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toBeVisible();
});

test('AC-PROOF-005 reuse of merchant LIFF keeps its management Endpoint; a separate LIFF uses the proof Endpoint',async({page})=>{
 await page.goto(base+'/');
 await page.evaluate(()=>{
  window.__request=async action=>{
   if(action==='platform.notification-recipient.status')return{configured:true,bound:false,loginChannelId:'2010791619',loginLiffId:'2010791619-management'};
   if(action==='platform.merchant-admin.list')return{admins:[]};
   throw Error('Unexpected request '+action);
  };
 });
 await page.addScriptTag({url:base+'/binding.js'});
 await page.evaluate(()=>window.MerchantNotificationRecipients.mount({
  root:document.getElementById('root'),request:window.__request,
  tenant:{id:'11111111-1111-4111-8111-111111111114',slug:'shared-liff-shop',version:3,
   features:{booking:true},line:{adminLiffId:'2010791619-management'},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}}
 }));
 const section=page.locator('[data-merchant-recipient-binding=true]');
 await expect(section.locator('[role=status]').first()).toContainText('尚未綁定');
 await section.locator('summary').first().click();
 await expect(section.locator('code')).toBeHidden();
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toBeHidden();
 await expect(section.locator('[data-recipient-login-config]')).toContainText('保留 LINE Developers 目前的 Endpoint URL');
 await section.locator('[name=recipientLoginLiffId]').fill('2010791619-separate');
 await expect(section.locator('code')).toHaveText(base+'/admin/notification-recipient-link.html');
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toBeVisible();
 await section.locator('[name=recipientLoginLiffId]').fill('2010791619-management');
 await expect(section.locator('code')).toBeHidden();
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toBeHidden();
});


test('AC-RECIPIENT-SIMPLE-010: reopening a bound merchant keeps the pending replacement challenge',async({page})=>{
 await page.goto(base+'/');
 await page.evaluate(()=>{
  window.BusinessLineSettings={hasUnsaved:()=>false};
  window.open=()=>null;
  window.__proof='pending';window.__finishCount=0;window.__activeOld=true;
  window.__request=async(action)=>{
   if(action==='platform.notification-recipient.status')return {
    configured:true,bound:window.__activeOld||window.__finishCount>0,
    loginChannelId:'2099999999',loginLiffId:'2099999999-recipient'
   };
   if(action==='platform.merchant-admin.list')return {admins:[]};
   if(action==='platform.notification-recipient.begin')return {
    challenge:'12345678-1234-4234-8234-123456789abc',expiresInSeconds:300,
    loginUrl:'https://liff.line.me/2099999999-recipient/?challenge=12345678-1234-4234-8234-123456789abc'
   };
   if(action==='platform.notification-recipient.progress')return {state:window.__proof};
   if(action==='platform.notification-recipient.finish'){window.__finishCount++;return {bound:true};}
   throw Error('Unexpected action '+action);
  };
  window.__mount=()=>{
   window.MerchantNotificationRecipients.mount({
    root:document.getElementById('root'),
    tenant:{id:'11111111-1111-4111-8111-111111111113',slug:'rebind-merchant',version:3,
     features:{booking:true},line:{adminLiffId:'2010791619-management'},
     moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}},
    request:window.__request
   });
  };
 });
 await page.addScriptTag({url:base+'/binding.js'});
 await page.evaluate(()=>window.__mount());
 const section=page.locator('[data-merchant-recipient-binding=true]');
 await expect(section.locator('[role=status]').first()).toContainText('已綁定');
 await section.getByRole('button',{name:'開始綁定通知 LINE'}).click();
 await expect(section.locator('[data-recipient-countdown]')).toBeVisible();
 // Recreating the panel mirrors a page reload: panel timers are torn down,
 // while the new panel reads the durable challenge from sessionStorage.
 await page.evaluate(()=>{window.MerchantNotificationRecipients.clear();window.__mount();});
 await expect(section.locator('[role=status]').first()).toContainText('新通知帳號');
 expect(await page.evaluate(()=>sessionStorage.getItem('merchant-admin-recipient-challenge:11111111-1111-4111-8111-111111111113'))).toMatch(/^[a-f0-9-]{36}$/);
 await page.evaluate(()=>{window.__proof='verified';window.dispatchEvent(new Event('focus'));});
 await expect(section.locator('[role=status]').first()).toContainText('已綁定');
 expect(await page.evaluate(()=>window.__finishCount)).toBe(1);
});
