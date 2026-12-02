const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const fixture=require('../integration/business-platform-fixture.cjs'),{key}=require('../integration/platform-fixture.cjs');
let server,base;
test.beforeAll(async()=>{server=http.createServer((req,res)=>{
 if(req.url==='/settings.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js')));}
 if(req.url==='/recipient.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(path.resolve(__dirname,'../../admin/merchant-notification-recipients.js')));}
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>input,select{max-width:100%;box-sizing:border-box}form{display:grid;gap:8px}label{display:grid}code{overflow-wrap:anywhere}body{margin:16px}</style></head><body><section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div><section id="membersPanel"></section><section id="bookingPanel"></section><section id="cardsPanel"></section></body></html>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
for(const width of [390,1280])test('NOTIFICATION_PURPOSES_'+width+' — independent verified channels, lost-response replay, test recipient and disable on real SQL',async({page},info)=>{
 const h=await fixture(),owner='U'+'2'.repeat(32),features={membership:true,points:false,events:false,calendar:false,booking:true,integrations:false,testing:false,usage:false};
 const tenant=await h.approve(owner,'notice-browser',features);h.allowedOrigins.add(base);
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const provider=[];let lose=true,valid=true,pushStatus=200;
 const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,verifyIdentity:()=>{throw Error('ROOT_NOT_ALLOWED');},verifyApplicantIdentity:async()=>({lineUserId:owner,issuedAtMs:Date.now()}),trustedAdminChannelId:async()=> '2010791619',
 fetchImpl:async(url,options)=>{
  provider.push({url,options});
  if(url==='https://api.line.me/oauth2/v2.1/verify'){
   const now=Math.floor(Date.now()/1000);
   return Response.json({sub:'U'+'9'.repeat(32),aud:options.body.get('client_id'),
    iss:'https://access.line.me',iat:now-10,exp:now+300,name:'驗證收件者'});
  }
  if(url.startsWith('https://api.line.me/v2/bot/profile/'))
   return Response.json({userId:'U'+'9'.repeat(32),displayName:'驗證收件者'});
  const push=String(url).endsWith('/push');
  return new Response(push?'':JSON.stringify({client_id:valid?'2010123456':'wrong',expires_in:3600}),
   {status:push?pushStatus:200,headers:{'x-line-request-id':'synthetic-request-id'}});
 }});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:900});
  await page.route('https://fixture.supabase.co/**',async route=>{
   const body=route.request().postDataJSON();const response=await handler(new Request(route.request().url(),{method:'POST',headers:{Origin:base},body:JSON.stringify(body)}));
   if(body.action==='platform.shared-login-notification.save'&&lose){lose=false;return route.abort('failed');}
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto(base+'/');expect(await page.evaluate(()=>document.characterSet)).toBe('UTF-8');
  await page.evaluate(({tenant,features})=>{window.MemberAdminSession={get:()=>({idToken:'synthetic-provider-verified',config:{business:tenant.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'}})};window.qaFeatures=features;},{tenant,features});
  await page.addScriptTag({url:base+'/recipient.js'});
  await page.addScriptTag({url:base+'/settings.js'});await page.evaluate(()=>window.BusinessLineSettings.apply({features:window.qaFeatures}));
  await expect(page.locator('[data-business-line-feature]')).toHaveCount(2);
  await expect(page.locator('#notification-points-member')).toHaveCount(0);
  await expect(page.locator('#businessLineFeatureNav [role="tab"]')).toHaveCount(2);
  const firstTab=page.locator('#businessLineFeatureTab-membership'),bookingTab=page.locator('#businessLineFeatureTab-booking');
  await firstTab.focus();await page.keyboard.press('ArrowRight');await expect(bookingTab).toBeFocused();await expect(bookingTab).toHaveAttribute('aria-selected','true');
  await page.keyboard.press('Home');await expect(firstTab).toBeFocused();await expect(firstTab).toHaveAttribute('tabindex','0');
  await page.keyboard.press('End');await expect(bookingTab).toBeFocused();await expect(firstTab).toHaveAttribute('tabindex','-1');
  await page.locator('#businessLineFeatureTab-booking').click();
  await expect(page.locator('[data-business-line-feature="booking"]')).toBeVisible();
  await expect(page.locator('[data-business-line-feature="membership"]')).toBeHidden();
  const admin=page.locator('#notification-booking-admin'),member=page.locator('#notification-booking-member');
  // The admin-notice form now belongs to the common merchant Login section;
  // member notifications remain in their original booking details panel.
  await expect(page.locator('[data-business-line-shared]').filter({has:admin})).toBeVisible();
  await expect(page.locator('[data-business-line-feature="booking"]').filter({has:admin})).toHaveCount(0);
  await page.locator('[data-business-line-feature="booking"] > details').filter({has:member}).evaluate(d=>d.open=true);
  const shared=page.locator('#businessLineSharedForm');
  const sharedSection=page.locator('[data-business-line-shared]');
  const footer=sharedSection.locator('[data-shared-actions]');
  await expect(footer).toBeVisible();
  expect(await footer.evaluate(element=>element.parentElement.lastElementChild===element)).toBe(true);
  expect(await footer.locator('button[type=submit]').getAttribute('form')).toBe('businessLineSharedForm');
  await expect(admin.locator('button[type=submit]')).toHaveCount(0);
  await admin.locator('[name=messagingChannelId]').fill('2010123456');
  await expect(admin.getByRole('button',{name:'傳送測試給我'})).toBeDisabled();
  await expect(admin.locator('[role=status]')).toContainText('先按「一起儲存登入與管理員通知設定」');
  await shared.locator('[name=adminLiffId]').fill('2010791619-notice-browser');
  await shared.locator('[name=adminChannelId]').fill('2010791619');
  await expect(admin.locator('select')).toHaveCount(0);await admin.locator('[name=messagingChannelId]').fill('2010123456');await admin.locator('[name=channelAccessToken]').fill('synthetic-browser-notification-token-123456');
  page.once('dialog',dialog=>dialog.accept());
  await sharedSection.getByRole('button',{name:'一起儲存登入與管理員通知設定'}).click();
  await expect(admin.locator('[role=status]')).toContainText('無法確認');
  await expect(member.getByRole('button',{name:'驗證並儲存通知設定'})).toBeDisabled();
  await sharedSection.getByRole('button',{name:'重試相同設定儲存'}).click();
  await expect(admin.locator('[role=status]')).toContainText('一起儲存');
  await expect(admin.locator('[name=channelAccessToken]')).toHaveValue('');
  let saved=(await h.db.query('select * from platform_private.tenants where id=$1',[tenant.id])).rows[0];expect(saved.version).toBe(3);expect(saved.module_line.booking.notifications.member).toBeUndefined();
  // The error ADMIN_RECIPIENT_NOT_BOUND is actionable only if this panel is
  // present on the same merchant admin page that offers Send Test to Me.
  const bindPanel=page.locator('[data-merchant-recipient-binding]');
  await expect(bindPanel).toBeVisible();
  await expect(bindPanel.getByText('管理員身分授權與通知收件者綁定')).toBeVisible();
  await expect(bindPanel.getByRole('button',{name:'驗證我的通知 LINE'})).toBeVisible();
  await expect(bindPanel.locator('[name=recipientLoginChannelId]')).toBeVisible();
  await expect(bindPanel.locator('[name=recipientLoginLiffId]')).toBeVisible();

  await expect(shared.locator('[name=adminLiffId]')).toHaveValue('2010791619-notice-browser');
  // A no-op edit may fire input events (including mobile/autofill).
  // Restoring the persisted Channel must re-enable the test without another write.
  await admin.locator('[name=messagingChannelId]').fill('2010123457');
  await expect(admin.getByRole('button',{name:'傳送測試給我'})).toBeDisabled();
  await admin.locator('[name=messagingChannelId]').fill('2010123456');
  await expect(admin.getByRole('button',{name:'傳送測試給我'})).toBeEnabled();
  await sharedSection.getByRole('button',{name:'載入最新共用登入設定'}).click();
  await expect(admin.locator('[name=messagingChannelId]')).toHaveValue('2010123456');
  await expect(admin.getByRole('button',{name:'傳送測試給我'})).toBeEnabled();
  // An admin login UID must never be used as an unverified cross-Provider
  // Messaging API recipient. Bind the separately verified OA identity first.
  await admin.getByRole('button',{name:'傳送測試給我'}).click();
  await expect(admin.locator('[role=status]')).toContainText('尚未完成通知收件者');
  expect(provider.filter(c=>c.url.endsWith('/message/push'))).toHaveLength(0);
  const authenticatedRpc=async payload=>{
   const response=await handler(new Request('https://backend.test',{method:'POST',
    headers:{Origin:base},body:JSON.stringify({idToken:'synthetic-provider-verified',business:tenant.slug,...payload})}));
   return{status:response.status,body:await response.json()};
  };
  const config=await authenticatedRpc({action:'platform.notification-recipient.config.save',
   expectedVersion:3,messagingChannelId:'2010123456',loginChannelId:'2099999999',loginLiffId:'2099999999-browser-recipient'});
  expect(config.status).toBe(200);expect(config.body.data.version).toBe(4);
  const begin=await authenticatedRpc({action:'platform.notification-recipient.begin'});
  expect(begin.status).toBe(200);
  const proof=await authenticatedRpc({action:'platform.notification-recipient.prove',
   challenge:begin.body.data.challenge,recipientIdToken:'synthetic-verifiable-recipient-token-123456789'});
  expect(proof.status).toBe(200);
  const finish=await authenticatedRpc({action:'platform.notification-recipient.finish',challenge:begin.body.data.challenge});
  expect(finish.status).toBe(200);expect(finish.body.data.bound).toBe(true);
  await sharedSection.getByRole('button',{name:'載入最新共用登入設定'}).click();
  await admin.getByRole('button',{name:'傳送測試給我'}).click();
  await expect(admin.locator('[role=status]')).toContainText('LINE 已接受');
  pushStatus=400;
  await admin.getByRole('button',{name:'傳送測試給我'}).click();
  await expect(admin.locator('[role=status]')).toContainText('HTTP 400');
  await expect(admin.locator('[role=status]')).toContainText('已綁定的通知收件者');
  await expect(admin.getByRole('button',{name:'傳送測試給我'})).toBeEnabled();
  pushStatus=200;
  const push=provider.find(c=>c.url.endsWith('/push'));expect(JSON.parse(push.options.body).to).toBe('U'+'9'.repeat(32));expect(push.options.headers['X-Line-Retry-Key']).toMatch(/^[a-f0-9-]{36}$/);
  valid=false;await expect(member.locator('select')).toHaveCount(0);await member.locator('[name=messagingChannelId]').fill('2010123456');await member.locator('[name=channelAccessToken]').fill('synthetic-invalid-channel-token-123456');await member.getByRole('button',{name:'驗證並儲存通知設定'}).click();await expect(member.locator('[role=status]')).toContainText('不屬於');
  await member.locator('[name=notificationDisabled]').check();await member.getByRole('button',{name:'驗證並儲存通知設定'}).click();await expect(member.locator('[role=status]')).toContainText('已儲存');await expect(member.getByRole('button',{name:'傳送測試給我'})).toBeDisabled();
  saved=(await h.db.query('select * from platform_private.tenants where id=$1',[tenant.id])).rows[0];expect(saved.module_line.booking.notifications.admin.mode).toBe('custom');expect(saved.module_line.booking.notifications.member.mode).toBe('disabled');
  expect((await h.db.query("select count(*)::int n from platform_private.audit_events where action='NOTIFICATION_ROUTE_UPDATED'")).rows[0].n).toBe(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);expect(errors).toEqual([]);
  await info.attach('notification-settings',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});
