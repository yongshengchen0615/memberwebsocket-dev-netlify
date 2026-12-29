const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
const fixture=require('../integration/business-platform-fixture.cjs'),{key}=require('../integration/platform-fixture.cjs');
let server,base;
test.beforeAll(async()=>{server=http.createServer((req,res)=>{
 if(req.url==='/settings.js'){res.setHeader('Content-Type','text/javascript; charset=utf-8');return res.end(fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js')));}
 const pathname=new URL(req.url,'http://localhost').pathname;
 const root=path.resolve(__dirname,'../..'),file=path.resolve(root,'.'+(pathname.endsWith('/')?pathname+'index.html':pathname));
 if(pathname!=='/'&&file.startsWith(root+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile()){
  res.setHeader('Content-Type',file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'application/json');
  return res.end(fs.readFileSync(file));
 }
 res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>input,select{max-width:100%;box-sizing:border-box}form{display:grid;gap:8px}label{display:grid}code{overflow-wrap:anywhere}body{margin:16px}</style></head><body><section id="businessWorkspaceStatus"></section><nav id="businessLineFeatureNav" role="tablist"></nav><div id="businessLineFeatureContent"></div><section id="membersPanel"></section><section id="bookingPanel"></section><section id="cardsPanel"></section></body></html>');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(r=>server.close(r)));
for(const width of [390,1280])test('NOTIFICATION_PURPOSES_'+width+' — root-owned admin Channel, merchant member route, verified self recipient and provider failure',async({page},info)=>{
 const h=await fixture(),owner='U'+'2'.repeat(32);
 const features={membership:true,points:false,events:false,calendar:false,booking:true,integrations:false,testing:false,usage:false};
 const tenant=await h.approve(owner,'notice-browser',features);h.allowedOrigins.add(base);
 const rootChange=await h.call({action:'platform.root.admin-line.save',tenantId:tenant.id,
  expectedVersion:1,requestId:crypto.randomUUID(),adminChannelId:'2010791619',
  notificationMode:'custom',notificationChannelId:'2010123456',
  channelAccessToken:'synthetic-browser-admin-notification-token-123456'});
 expect(rootChange.status).toBe(200,JSON.stringify(rootChange.body.error));
 const rootConfirm=await h.call({action:'platform.root.admin-line.confirm',tenantId:tenant.id,
  expectedVersion:rootChange.body.data.tenant.version,requestId:crypto.randomUUID(),adminLiffId:'2010791619-admin'});
 expect(rootConfirm.status).toBe(200,JSON.stringify(rootConfirm.body.error));
 const rootRecipient=await h.call({action:'platform.root.notification-recipient.save',tenantId:tenant.id,
  expectedVersion:rootConfirm.body.data.tenant.version,requestId:crypto.randomUUID(),
  loginChannelId:'2099999999',loginLiffId:'2099999999-browser-recipient'});
 expect(rootRecipient.status).toBe(200,JSON.stringify(rootRecipient.body.error));
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const provider=[],errors=[];let valid=true,pushStatus=200,lose=true;
 const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,
  verifyIdentity:()=>{throw Error('ROOT_MUST_NOT_LOGIN_AS_MERCHANT');},
  verifyApplicantIdentity:async()=>({lineUserId:owner,issuedAtMs:Date.now()}),
  fetchImpl:async(url,options)=>{
   provider.push({url,options});
   if(url==='https://api.line.me/oauth2/v2.1/verify'){
    const now=Math.floor(Date.now()/1000);
    return Response.json({sub:'U'+'9'.repeat(32),aud:options.body.get('client_id'),
     iss:'https://access.line.me',iat:now-10,exp:now+300,name:'驗證收件者'});
   }
   if(url.startsWith('https://api.line.me/v2/bot/profile/'))
    return Response.json({userId:'U'+'9'.repeat(32),displayName:'驗證收件者'});
   if(url.endsWith('/push'))return new Response('',{status:pushStatus,headers:{'x-line-request-id':'synthetic-id'}});
   return Response.json({client_id:valid?'2010123456':'wrong',expires_in:3600});
  }
 });
 const rpc=async payload=>{
  const response=await handler(new Request('https://backend.test',{method:'POST',
   headers:{Origin:base},body:JSON.stringify({idToken:'synthetic-provider-verified',business:tenant.slug,...payload})}));
  return{status:response.status,body:await response.json()};
 };
 page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.setViewportSize({width,height:900});
  await page.route('https://fixture.supabase.co/**',async route=>{
   const body=route.request().postDataJSON();
   const result=await rpc(body);
   if(body.action==='platform.notifications.save'&&lose&&result.status===200){
    lose=false;return route.abort('failed');
   }
   return route.fulfill({status:result.status,json:result.body});
  });
  await page.goto(base+'/');
  await page.evaluate(({tenant,features})=>{
   window.MemberAdminSession={get:()=>({idToken:'synthetic-provider-verified',
    config:{business:tenant.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
     supabasePublishableKey:'synthetic'}})};
   window.qaFeatures=features;
  },{tenant,features});
  await page.addScriptTag({url:base+'/settings.js'});
  await page.evaluate(()=>window.BusinessLineSettings.apply({features:window.qaFeatures}));
  await expect(page.locator('[data-business-line-feature]')).toHaveCount(2);
  const membership=page.locator('#businessLineFeatureTab-membership'),booking=page.locator('#businessLineFeatureTab-booking');
  await membership.focus();await page.keyboard.press('ArrowRight');await expect(booking).toBeFocused();
  await page.keyboard.press('Home');await expect(membership).toBeFocused();
  await page.keyboard.press('End');await expect(booking).toBeFocused();
  await booking.click();
  await expect(page.locator('[data-business-line-feature=booking]')).toBeVisible();
  await expect(page.locator('#businessLineSharedForm, #notification-booking-admin, [data-business-line-shared]')).toHaveCount(0);
  const member=page.locator('#notification-booking-member');
  await expect(member).toBeVisible();
  await expect(page.locator('form[id^=notification-][id$=-member]').getByRole('button',{name:'傳送測試給我',exact:true,includeHidden:true})).toHaveCount(0);
  await expect(member.locator('[name=channelAccessToken]')).toBeEditable();
  const before=(await rpc({action:'platform.notifications.save',feature:'booking',purpose:'admin',
    mode:'disabled',expectedVersion:4,requestId:crypto.randomUUID()}));
  expect(before.status).toBe(403);
  expect(before.body.error.code).toBe('PLATFORM_ROOT_LINE_MANAGED');
  await member.locator('[name=messagingChannelId]').fill('2010123456');
  await member.locator('[name=channelAccessToken]').fill('synthetic-browser-member-token-123456');
  await member.getByRole('button',{name:'驗證並儲存通知設定'}).click();
  await expect(member.locator('[role=status]')).toContainText('無法確認');
  await expect(member.locator('[name=channelAccessToken]')).toHaveValue('synthetic-browser-member-token-123456');
  await member.getByRole('button',{name:'重試相同儲存操作'}).click();
  await expect(member.locator('[role=status]')).toContainText('已儲存');
  await expect(member.getByRole('button',{name:'傳送測試給我',exact:true})).toHaveCount(0);
  let row=(await h.db.query('select * from platform_private.tenants where id=$1',[tenant.id])).rows[0];
  expect(row.module_line.booking.notifications.admin.mode).toBe('custom');
  expect(row.module_line.booking.notifications.member.mode).toBe('custom');
  const unbound=await rpc({action:'platform.notification-recipient.test',feature:'booking',
   purpose:'admin',expectedVersion:row.version,requestId:crypto.randomUUID()});
  expect(unbound.status).toBe(409);expect(unbound.body.error.code).toBe('ADMIN_RECIPIENT_NOT_BOUND');
  const begin=await rpc({action:'platform.notification-recipient.begin'});
  expect(begin.status).toBe(200,JSON.stringify(begin.body.error));
  const proof=await rpc({action:'platform.notification-recipient.prove',challenge:begin.body.data.challenge,
   recipientIdToken:'synthetic-verifiable-recipient-token-123456789'});
  expect(proof.status).toBe(200,JSON.stringify(proof.body.error));
  const finish=await rpc({action:'platform.notification-recipient.finish',challenge:begin.body.data.challenge});
  expect(finish.status).toBe(200,JSON.stringify(finish.body.error));
  const testOk=await rpc({action:'platform.notification-recipient.test',feature:'booking',purpose:'admin',
   expectedVersion:row.version,requestId:crypto.randomUUID()});
  expect(testOk.status).toBe(200,JSON.stringify(testOk.body.error));
  pushStatus=400;
  const testBad=await rpc({action:'platform.notification-recipient.test',feature:'booking',purpose:'admin',
   expectedVersion:row.version,requestId:crypto.randomUUID()});
  expect(testBad.status).not.toBe(200);
  expect(provider.filter(x=>x.url.endsWith('/push')).length).toBe(2);
  const target=JSON.parse(provider.find(x=>x.url.endsWith('/push')).options.body);
  expect(target.to).toBe('U'+'9'.repeat(32));
  valid=false;
  await member.locator('[name=messagingChannelId]').fill('2010123457');
  await member.locator('[name=channelAccessToken]').fill('synthetic-invalid-channel-token-123456');
  await member.getByRole('button',{name:'驗證並儲存通知設定'}).click();
  await expect(member.locator('[role=status]')).toContainText('不屬於');
  await member.locator('[name=notificationDisabled]').check();
  await member.getByRole('button',{name:'驗證並儲存通知設定'}).click();
  await expect(member.locator('[role=status]')).toContainText('已儲存');
  row=(await h.db.query('select * from platform_private.tenants where id=$1',[tenant.id])).rows[0];
  expect(row.module_line.booking.notifications.admin.mode).toBe('custom');
  expect(row.module_line.booking.notifications.member.mode).toBe('disabled');
  expect(errors).toEqual([]);
  await info.attach('root-admin-merchant-member-notice',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await h.db.close();}
});

// Use the real admin documents, proof script, handler and SQL. The LINE
// transport is synthetic; provider acceptance is not a real-user receipt.
for(const entry of ['/admin/','/admin/workspace.html','/admin/notification-recipient-link.html'])for(const nested of [false,true])
test('AC-PROOF-001/002 '+entry+' '+(nested?'primary liff.state':'secondary query')+' isolates recipient proof from merchant login',async({page},info)=>{
 test.setTimeout(60000);
 const h=await fixture(),owner='U'+'2'.repeat(32),recipient='U'+'9'.repeat(32);
 const tenant=await h.approve(owner,'proof-callback',{membership:true,points:false,events:false,calendar:false,booking:true,integrations:false,testing:false,usage:false});
 h.allowedOrigins.add(base);
 const {createPlatformHandler}=await import('../../supabase/functions/_shared/platform-handler.mjs');
 const calls=[],pushes=[],errors=[];
 const handler=createPlatformHandler({db:{rpc:h.rpc},allowedOrigins:h.allowedOrigins,encryptionKey:()=>key,
  trustedAdminChannelId:async()=> '2010791619',
  verifyIdentity:async()=>{throw Error('ROOT_LOGIN_MUST_NOT_RUN');},
  verifyApplicantIdentity:async token=>{
   if(token!=='owner')throw Error('MANAGEMENT_LOGIN_MUST_NOT_RUN');
   return{lineUserId:owner,issuedAtMs:Date.now()};
  },fetchImpl:async(url,options)=>{
   if(url==='https://api.line.me/oauth2/v2.1/verify')return Response.json({
    sub:recipient,aud:options.body.get('client_id'),iss:'https://access.line.me',
    iat:Math.floor(Date.now()/1000)-5,exp:Math.floor(Date.now()/1000)+300
   });
   if(url==='https://api.line.me/v2/oauth/verify')return Response.json({client_id:'2010123456',expires_in:3600});
   if(url==='https://api.line.me/v2/bot/profile/'+recipient)return Response.json({userId:recipient});
   if(url==='https://api.line.me/v2/bot/message/push'){
    pushes.push(JSON.parse(options.body));return new Response('',{status:200});
   }
   throw Error('Unexpected provider request '+url);
  }});
 const call=async body=>{
  const response=await handler(new Request('https://fixture.supabase.co/functions/v1/platform-api',{
   method:'POST',headers:{Origin:base},body:JSON.stringify({idToken:'owner',business:tenant.slug,...body})
  }));return{status:response.status,body:await response.json()};
 };
 try{
  const denied=await call({action:'platform.shared-login.save',expectedVersion:1,requestId:crypto.randomUUID(),
   line:{adminChannelId:'2012999999',adminLiffId:'2012999999-merchant'}});
  expect(denied.status).toBe(403);
  const login=await h.call({action:'platform.root.admin-line.save',tenantId:tenant.id,expectedVersion:1,
   requestId:crypto.randomUUID(),adminChannelId:'2010791619',notificationMode:'custom',
   notificationChannelId:'2010123456',channelAccessToken:'synthetic-notification-access-token-123456'});
  expect(login.status).toBe(200,JSON.stringify(login.body.error));
  const confirmed=await h.call({action:'platform.root.admin-line.confirm',tenantId:tenant.id,
   expectedVersion:login.body.data.tenant.version,requestId:crypto.randomUUID(),adminLiffId:'2010791619-admin'});
  expect(confirmed.status).toBe(200,JSON.stringify(confirmed.body.error));
  const recipientLogin=await h.call({action:'platform.root.notification-recipient.save',tenantId:tenant.id,
   expectedVersion:confirmed.body.data.tenant.version,requestId:crypto.randomUUID(),
   loginChannelId:'2012999999',loginLiffId:'2012999999-merchant'});
  expect(recipientLogin.status).toBe(200,JSON.stringify(recipientLogin.body.error));
  const started=await call({action:'platform.notification-recipient.begin'});
  expect(started.status).toBe(200);
  const challenge=started.body.data.challenge;
  const blocked=await call({action:'platform.notification-recipient.test',feature:'booking',purpose:'admin',expectedVersion:4,requestId:crypto.randomUUID()});
  expect(blocked.status).toBe(409);expect(blocked.body.error.code).toBe('ADMIN_RECIPIENT_NOT_BOUND');
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:nested?390:1280,height:850});
  await page.route('https://**/*',route=>route.abort());
  await page.route('**/config.json*',route=>route.fulfill({json:{productizedAdmin:true,merchantApprovalVersion:2,
   adminLiffId:'2010791619-application',supabaseUrl:'https://fixture.supabase.co',
   supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture'}}));
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`
   window.proofInit=[];window.liff={init:async({liffId})=>{
    window.proofInit.push({liffId,url:location.href});
    const params=new URLSearchParams(location.search),state=params.get('liff.state');
    if(state){const q=state.indexOf('?');for(const [key,value] of new URLSearchParams(state.slice(q+1)))params.set(key,value);
     params.delete('liff.state');history.replaceState(null,'',location.pathname+'?'+params);}
   },isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'synthetic-independent-recipient-id-token-123456789'};
  `}));
  await page.route('https://fixture.supabase.co/**',async route=>{
   const req=route.request(),body=req.method()==='POST'?req.postDataJSON():null;
   if(body)calls.push(body);
   const response=await handler(new Request(req.url(),{method:req.method(),headers:{Origin:base},...(body?{body:JSON.stringify(body)}:{})}));
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  const data=new URL(started.body.data.loginUrl).searchParams;
  await page.goto(base+entry+'?'+(nested?'business='+tenant.slug+'&liff.state='+encodeURIComponent('/?'+data):data.toString()));
  await expect(page.locator('#recipientLinkStatus')).toContainText('通知 LINE 已通過驗證',{timeout:3000});
  await page.evaluate(()=>{window.MerchantNotificationEntry?.mountIfRequested();window.MerchantNotificationEntry?.mountIfRequested();});
  expect((await page.evaluate(()=>window.proofInit)).map(x=>x.liffId)).toEqual(['2012999999-merchant']);
  const initializedAt=(await page.evaluate(()=>window.proofInit))[0].url;
  expect(initializedAt).toContain(nested?'liff.state=':'challenge=');
  expect(calls.map(c=>c.action)).toEqual(['platform.notification-recipient.prove']);
  expect(calls[0]).not.toHaveProperty('idToken');
  await expect(page.locator('#productizedAdmin')).not.toBeVisible();
  await expect(page.locator('#adminView')).not.toBeVisible();
  await expect(page.locator('#applicationWorkspace')).not.toBeVisible();
  const progress=await call({action:'platform.notification-recipient.progress',challenge});
  expect(progress.body.data).toEqual({state:'verified'});
  expect((await call({action:'platform.notification-recipient.status'})).body.data.bound).toBe(false);
  expect((await call({action:'platform.notification-recipient.finish',challenge})).body.data.bound).toBe(true);
  expect((await call({action:'platform.notification-recipient.test',feature:'booking',purpose:'admin',expectedVersion:4,
   requestId:crypto.randomUUID(),to:owner})).status).toBe(200);
  expect(pushes.map(p=>p.to)).toEqual([recipient]);
  const rows=(await h.db.query('select login_line_user_id,notification_line_user_id,status from platform_private.merchant_notification_recipients where tenant_id=$1',[tenant.id])).rows;
  expect(rows).toEqual([{login_line_user_id:owner,notification_line_user_id:recipient,status:'active'}]);
  expect((await call({action:'platform.notification-recipient.finish',challenge})).status).toBe(409);
  expect(errors).toEqual([]);
  await info.attach('recipient-proof-callback',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }finally{await page.close();await h.db.close();}
});

for(const scenario of [
 {name:'expired challenge',query:'challenge=12345678-1234-4234-8234-123456789abc&liffId=2010791619-admin',status:410,message:'通知綁定已過期，請重新開始。',init:1,api:1},
 {name:'not a notification OA friend',query:'challenge=12345678-1234-4234-8234-123456789abc&liffId=2010791619-admin',status:403,message:'請先加入此商家的通知官方帳號好友，並確認未封鎖。',init:1,api:1},
 {name:'missing LIFF',query:'challenge=12345678-1234-4234-8234-123456789abc',message:'通知驗證連結缺少 LIFF ID',init:0,api:0},
 {name:'malformed challenge',query:'challenge=invalid&liffId=2010791619-admin',message:'驗證碼遺失或格式錯誤',init:1,api:0},
 {name:'proof view unavailable',query:'challenge=12345678-1234-4234-8234-123456789abc&liffId=2010791619-admin',viewFailure:true,message:'無法載入通知驗證頁面',init:0,api:0}
])test('AC-PROOF-003 '+scenario.name+' never starts management login or activates a recipient',async({page})=>{
 const calls=[],errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://**/*',route=>route.abort());
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`
  window.proofInit=[];window.liff={init:async({liffId})=>{window.proofInit.push(liffId);},
   isLoggedIn:()=>true,getIDToken:()=>'synthetic-unreachable-recipient-id-token-123456789'};
 `}));
 await page.route('**/config.json*',route=>route.fulfill({json:{
  supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic'
 }}));
 await page.route('https://fixture.supabase.co/**',route=>{
  calls.push(route.request().postDataJSON());
  return route.fulfill({status:scenario.status||500,json:{ok:false,error:{code:'SYNTHETIC_PROOF_FAILURE',message:scenario.message}}});
 });
 if(scenario.viewFailure)await page.route('**/notification-recipient-link.html',route=>route.fulfill({status:503,body:'unavailable'}));
 await page.goto(base+'/admin/?'+scenario.query);
 await expect(page.locator(scenario.viewFailure?'[data-notification-proof] [role=alert]':'#recipientLinkStatus')).toContainText(scenario.message);
 expect(await page.evaluate(()=>window.proofInit.length)).toBe(scenario.init);
 expect(calls.length).toBe(scenario.api);
 expect(calls.every(x=>x.action==='platform.notification-recipient.prove')).toBe(true);
 await expect(page.locator('#adminView')).not.toBeVisible();
 await expect(page.locator('#productizedAdmin')).not.toBeVisible();
 await expect(page.getByRole('button',{name:scenario.viewFailure?'重新載入通知驗證':'重新驗證',exact:true})).toBeVisible();
 expect(errors).toEqual([]);
});

test('AC-PROOF-004 ordinary merchant application still owns one deployment LIFF and loads no recipient proof',async({page})=>{
 const calls=[],requests=[],errors=[];page.on('request',r=>requests.push(r.url()));page.on('pageerror',e=>errors.push(e.message));
 const cfg=JSON.parse(fs.readFileSync(path.resolve(__dirname,'../../config/testing/config.json'),'utf8'));
 await page.route('https://**/*',route=>route.abort());
 await page.route('**/config.json*',route=>route.fulfill({json:{...cfg,productizedAdmin:true,merchantApprovalVersion:2,
  realtimeEnabled:false,supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'sb_publishable_fixture'}}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`
  window.applicationInit=[];window.liff={init:async({liffId})=>{window.applicationInit.push(liffId);},
   isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'synthetic-application-id-token'};
 `}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const body=route.request().postDataJSON();calls.push(body);
  return route.fulfill({json:{ok:true,data:body.action==='platform.admin-login.public'?{adminLiffId:cfg.adminLiffId,version:1}:body.action==='platform.qualification.bootstrap'?{qualification:null}:{applications:[]}}});
 });
 await page.goto(base+'/admin/');
 await expect(page.locator('#qualificationWorkspace')).toBeVisible();
 expect(await page.evaluate(()=>window.applicationInit)).toEqual([cfg.adminLiffId]);
 expect(calls.some(c=>c.action==='platform.qualification.bootstrap')).toBe(true);
 expect(calls.some(c=>c.action.includes('notification-recipient'))).toBe(false);
 expect(requests.filter(url=>/notification-recipient-link\.(html|js)/.test(url))).toEqual([]);
 await expect(page.locator('[data-notification-proof]')).toHaveCount(0);
 expect(errors).toEqual([]);
});
