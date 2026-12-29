const {test,expect}=require('playwright/test');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
let server,base;
const script=path.resolve(__dirname,'../../admin/merchant-notification-recipients.js');
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  if(req.url==='/binding.js'||req.url==='/line-settings.js'){
   res.setHeader('Content-Type','text/javascript; charset=utf-8');
   return res.end(fs.readFileSync(req.url==='/binding.js'?script:path.resolve(__dirname,'../../admin/business-line-settings.js')));
  }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-Hant"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"><footer data-shared-actions></footer></div></body></html>');
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
test('legacy detached recipient LIFF field has valid native pattern and stays inaccessible',async({page})=>{
 await page.goto(base+'/');
 await page.addScriptTag({url:base+'/binding.js'});
 const result=await page.evaluate(()=>{
  const fields=[],original=document.createElement;
  document.createElement=function(...args){const item=original.apply(this,args);if(args[0]==='input')fields.push(item);return item;};
  try{
   window.MerchantNotificationRecipients.mount({root:document.getElementById('root'),tenant:{id:'11111111-1111-4111-8111-111111111111',slug:'pattern-fixture',features:{booking:true},line:{adminLiffId:'2010791619-management'},moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}},request:async()=>({configured:true,bound:false,loginChannelId:'2010791619',loginLiffId:'2010791619-management'})});
  }finally{document.createElement=original;}
  const field=fields.find(i=>i.name==='recipientLoginLiffId');
  if(!field)return {missing:true};
  let compiled=true;try{new RegExp(field.pattern,'v');}catch{compiled=false;}
  const mismatch=['2010791619-Ab_9-Z','12345-A','1234-A','2010791619-A B','2010791619-A/B','2010791619-'].map(value=>{field.value=value;return field.validity.patternMismatch;});
  const connected=field.isConnected;
  window.MerchantNotificationRecipients.clear();
  return {compiled,mismatch,connected};
 });
 expect(result).toEqual({compiled:true,mismatch:[false,false,true,true,true,true],connected:false});
});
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
  await expect(section.locator('[data-recipient-advanced]')).toHaveCount(0);
   await expect(section.locator('[data-recipient-login-config], [data-merchant-admins]')).toHaveCount(0);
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
 await expect(section.locator('[data-recipient-advanced]')).toHaveCount(0);
 await expect(section.locator('[role=status]').first()).toContainText('總管理員尚未完成通知驗證 LIFF 設定');
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toHaveCount(0);
});

test('AC-PROOF-005: root-only notification LIFF is not editable by merchant',async({page})=>{
 await page.goto(base+'/');
 await page.evaluate(()=>{
  window.__calls=[];
  window.__request=async action=>{
   window.__calls.push(action);
   if(action==='platform.notification-recipient.status')return {configured:true,bound:false,loginChannelId:'2010791619',loginLiffId:'2010791619-management'};
   throw Error('Unexpected action '+action);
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
 await expect(section.getByRole('button',{name:'開始綁定通知 LINE'})).toBeEnabled();
 await expect(section.locator('[data-recipient-advanced], [data-recipient-login-config], [data-merchant-admins]')).toHaveCount(0);
 await expect(section.locator('[name=recipientLoginLiffId], [name=recipientLoginChannelId]')).toHaveCount(0);
 await expect(section.getByRole('button',{name:'複製 Endpoint URL'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.__calls)).toEqual(['platform.notification-recipient.status']);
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


test('coadmin with booking notice eligibility can bind and test without editable LINE privileges; revocation clears the panel',async({page})=>{
 await page.setViewportSize({width:390,height:850});
 await page.goto(base+'/');
 await page.evaluate(()=>{
  document.getElementById('root').innerHTML='<div id="businessWorkspaceStatus"></div><nav id="businessLineFeatureNav"></nav><div id="businessLineFeatureContent"></div><p id="businessLineLoadStatus"></p>';
  window.__allowed=true;window.__actions=[];window.__bound=false;window.__proof="pending";window.open=()=>null;
  window.MemberAdminSession={get:()=>({config:{business:'coadmin-shop',supabaseFunctionUrl:'https://fixture.invalid/functions/v1/api',supabasePublishableKey:'synthetic'},idToken:'synthetic'})};
  window.fetch=async(url,options)=>{
   const payload=JSON.parse(options.body);window.__actions.push(payload);
   if(payload.action==='platform.settings.access')return Response.json({ok:true,data:{
    tenant:{id:'11111111-1111-4111-8111-111111111122',slug:'coadmin-shop',status:'active',version:3},
    owner:false,permissions:{memberLineSettings:false,clientPageTitle:false},
    ...(window.__allowed?{personalBookingNotice:{mode:'custom',channelId:'2010123456'}}:{})
   }});
   if(payload.action==='platform.notification-recipient.status')return Response.json({ok:true,data:{configured:true,bound:window.__bound,messagingChannelId:'2010123456',loginLiffId:'2010123456-recipient'}});
   if(payload.action==='platform.notification-recipient.begin')return Response.json({ok:true,data:{challenge:'12345678-1234-4234-8234-123456789abc',expiresInSeconds:300,loginUrl:'https://liff.line.me/2010123456-recipient/?challenge=12345678-1234-4234-8234-123456789abc'}});
   if(payload.action==='platform.notification-recipient.progress')return Response.json({ok:true,data:{state:window.__proof}});
   if(payload.action==='platform.notification-recipient.finish'){window.__bound=true;return Response.json({ok:true,data:{bound:true}});}
   if(payload.action==='platform.notification-recipient.test'){
    if(!window.__bound)throw Error('cannot test before binding');
    if(window.__holdTest)return await new Promise(resolve=>{window.__releaseTest=()=>{window.__holdTest=false;resolve(Response.json({ok:false,error:{code:'PROVIDER_UNCERTAIN',message:'合成結果不明'}},{status:503}));};});
    return Response.json({ok:true,data:{accepted:true}});
   }
   throw Error('Unexpected action '+payload.action);
  };
 });
 await page.addScriptTag({url:base+'/binding.js'});
 await page.addScriptTag({url:base+'/line-settings.js'});
 await page.evaluate(()=>window.BusinessLineSettings.apply({features:{booking:true},business:{slug:'coadmin-shop'}}));
 const toggle=page.getByRole('button',{name:'管理員通知｜綁定與測試'});
 await expect(toggle).toBeVisible();
 await toggle.click();
 const section=page.locator('[data-merchant-admin-self-notice]');
 await expect(section.locator('[data-merchant-recipient-binding]')).toBeVisible();
 await expect(section.getByRole('button',{name:'開始綁定通知 LINE'})).toBeEnabled();
 await expect(section.getByRole('button',{name:'傳送測試給我'})).toBeEnabled();
 await expect(section.locator('[data-recipient-login-config], [data-merchant-admins]')).toHaveCount(0);
 await section.getByRole('button',{name:'開始綁定通知 LINE'}).click();
 await expect(section.getByRole('link',{name:'開啟 LINE 驗證'})).toBeVisible();
 await page.evaluate(()=>{window.__proof='verified';window.dispatchEvent(new Event('focus'));});
 await expect(section.locator('[data-merchant-recipient-binding]')).toContainText('通知 LINE 已綁定');
 await expect(section.locator('[data-recipient-countdown]')).toBeHidden();
 expect(await page.evaluate(()=>window.__actions.filter(x=>x.action==='platform.notification-recipient.finish').length)).toBe(1);
 await section.getByRole('button',{name:'傳送測試給我'}).click();
 await expect(section.getByText('LINE 已接受測試通知；請確認自己已綁定並收到訊息。')).toBeVisible();
 const calls=await page.evaluate(()=>window.__actions);
 expect(calls.filter(x=>x.action==='platform.notification-recipient.test').map(x=>[x.business,x.expectedVersion])).toEqual([['coadmin-shop',3]]);
 // A second test request is pending while the operator closes and reopens
 // the personal section. There must not be a second live request or a new ID.
 await page.evaluate(()=>{window.__holdTest=true;});
 await section.getByRole('button',{name:'傳送測試給我'}).click();
 await expect.poll(()=>page.evaluate(()=>Boolean(window.__releaseTest))).toBe(true);
 const pendingId=await page.evaluate(()=>window.__actions.filter(x=>x.action==='platform.notification-recipient.test').at(-1).requestId);
 await toggle.click();
 await expect(section).toBeHidden();
 await toggle.click();
 await expect(section.getByRole('button',{name:'傳送測試給我'})).toBeDisabled();
 expect(await page.evaluate(()=>window.__actions.filter(x=>x.action==='platform.notification-recipient.test').length)).toBe(2);
 await page.evaluate(()=>window.__releaseTest());
 await expect(section.getByRole('button',{name:'重試相同測試操作'})).toBeEnabled();
 await toggle.click();
 await toggle.click();
 await section.getByRole('button',{name:'重試相同測試操作'}).click();
 await expect(section.getByText('LINE 已接受測試通知；請確認自己已綁定並收到訊息。')).toBeVisible();
 const requests=await page.evaluate(()=>window.__actions.filter(x=>x.action==='platform.notification-recipient.test'));
 expect(requests.map(x=>x.requestId).slice(1)).toEqual([pendingId,pendingId]);
 await page.evaluate(()=>{window.__allowed=false;window.dispatchEvent(new Event('focus'));});
 await expect(toggle).toHaveCount(0);
 await expect(section).toHaveCount(0);
});
