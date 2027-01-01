const {test,expect}=require('playwright/test'),http=require('node:http'),fs=require('node:fs'),path=require('node:path');
let server,base;
test.beforeAll(async()=>{server=http.createServer((req,res)=>{
 const route=req.url.split('?')[0];
 if(route==='/business-context.js'){
  res.setHeader('Content-Type','text/javascript');
  return res.end("window.BusinessContext={slug:new URLSearchParams(location.search).get('business')||'',set:function(value){this.slug=value},configure:async function(base){return Object.assign(base,{adminLiffId:'2010999999-manager'})}};");
 }
 if(route==='/member-system.js'){
  res.setHeader('Content-Type','text/javascript');
  return res.end(fs.readFileSync(path.resolve(__dirname,'../../member-system.js')));
 }
 if(route==='/config/config.json'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic-public'}));}
 const file={'/frontdesk/':'frontdesk/index.html','/frontdesk/app.js':'frontdesk/app.js','/frontdesk-browser-idle.js':'frontdesk-browser-idle.js','/frontdesk-edit-form.js':'frontdesk-edit-form.js','/frontdesk-member-edit-comparison.js':'frontdesk-member-edit-comparison.js','/frontdesk-edit-form.css':'frontdesk-edit-form.css','/booking/service-type-color.js':'booking/service-type-color.js','/booking/service-category-picker.js':'booking/service-category-picker.js','/booking/service-category-picker.css':'booking/service-category-picker.css','/booking/contact-phone.js':'booking/contact-phone.js','/booking/required-scroll.js':'booking/required-scroll.js','/booking/service-price-sort.js':'booking/service-price-sort.js','/frontdesk-conflict-cadence.js':'frontdesk-conflict-cadence.js','/frontdesk-technician-tabs.js':'frontdesk-technician-tabs.js','/frontdesk-technician-tabs.css':'frontdesk-technician-tabs.css','/frontdesk/theme-toggle.js':'frontdesk/theme-toggle.js','/theme.js':'theme.js','/frontdesk/styles.css':'frontdesk/styles.css','/frontdesk/workspace-polish.css':'frontdesk/workspace-polish.css','/admin/frontdesk-settings.js':'admin/frontdesk-settings.js','/theme.css':'theme.css','/theme.js':'theme.js',
 '/admin/frontdesk-settings/':'admin/frontdesk-settings/index.html',
 '/admin/frontdesk-settings/frontdesk-settings-page.js':'admin/frontdesk-settings/frontdesk-settings-page.js',
 '/admin/frontdesk-settings/frontdesk-settings-page.css':'admin/frontdesk-settings/frontdesk-settings-page.css'}[route];
 if(!file){res.statusCode=404;return res.end();}res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html; charset=utf-8');res.end(fs.readFileSync(path.resolve(__dirname,'../..',file)));
 });await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));base='http://127.0.0.1:'+server.address().port;});
test.afterAll(async()=>new Promise(resolve=>server.close(resolve)));
for(const width of [390,1280])test('FRONTDESK_'+width+' — notify-only, scoped review, downgrade and lost-response replay',async({page},info)=>{
 await page.emulateMedia({colorScheme:width===390?'dark':'light'});
 let mode='notify_only',status='pending',lose=false,downgrade=false;const calls=[],ids=[];
 await page.setViewportSize({width,height:900});await page.emulateMedia({colorScheme:'dark'});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{}};'}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const b=route.request().postDataJSON();calls.push(b);expect(b.business).toBe('shop-a');let data;
  if(b.action==='frontdesk.public')data={name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}};
  else if(b.action==='frontdesk.bootstrap')data={staff:{displayName:'櫃檯 A',status:'approved',permissionMode:mode}};
  else if(b.action==='frontdesk.sync.status')data={revision:'1'};
  else if(b.action==='frontdesk.bookings')data={bookings:status==='pending'?[{id:'10000000-0000-4000-8000-000000000001',status,updatedAt:'2026-11-18T12:00:00+08:00',name:'林小姐',phone:width===390?'+886900000000':'0900000000',partySize:2,startAt:'2026-11-20T10:00:00',endAt:'2026-11-20T11:00:00',services:[{title:'測試服務',quantity:2}],memberEditComparison:{available:true,
    before:{startAt:'2026-11-20T09:00:00',endAt:'2026-11-20T10:00:00',note:'舊會員備註',participants:[{position:1,technician:'06',items:[{title:'原測試服務',quantity:1}]}]},
    after:{startAt:'2026-11-20T10:00:00',endAt:'2026-11-20T11:00:00',participants:[{position:1,technician:'10',items:[{title:'新測試服務',quantity:1}]}]}}}]:[]};
  else if(b.action==='frontdesk.booking.update'){
   if(downgrade){mode='notify_only';return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'FRONTDESK_REVIEW_REQUIRED',message:'你目前沒有確認或拒絕預約的權限。'}})});}
   ids.push(b.requestId);status=b.status;if(lose){lose=false;return route.abort('failed');}data={booking:{status},alreadyApplied:ids.length>1};
  }else throw Error('UNEXPECTED_ACTION '+b.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');await expect(page.getByRole('link',{name:'加入櫃檯官方帳號'})).toHaveCount(0);await expect(page.locator('#themeToggleButton')).toBeVisible();if(width===390){await page.locator('#themeToggleButton').click();await expect(page.locator('html')).toHaveAttribute('data-theme','light');await expect(page.locator('#themeToggleButton')).toHaveAttribute('aria-label','切換為暗色調');await page.reload();await expect(page.locator('html')).toHaveAttribute('data-theme','light');}await expect(page.locator('#account')).toContainText('僅接收預約訊息');await expect(page.locator('[data-review-action]')).toHaveCount(0);expect(calls.some(x=>x.action==='frontdesk.bookings')).toBe(false);if(width===390){const contrast=await page.locator('#themeToggleButton').evaluate(a=>{const rgb=s=>s.match(/\d+/g).slice(0,3).map(Number),luma=c=>c.map(x=>{x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;}).reduce((n,x,i)=>n+x*[.2126,.7152,.0722][i],0);const x=luma(rgb(getComputedStyle(a).color)),y=luma(rgb(getComputedStyle(document.body).backgroundColor));return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);});expect(contrast).toBeGreaterThanOrEqual(4.5);}
 mode='review';await page.getByRole('button',{name:'重新整理'}).click();await expect(page.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();await expect(page.locator('.frontdesk-card .frontdesk-badge')).toHaveText('待確認');await expect(page.locator('.frontdesk-card .frontdesk-time').last()).toContainText('10:00');await expect(page.locator('.frontdesk-card a[href^="tel:"]')).toHaveAttribute('href',width===390?'tel:+886900000000':'tel:0900000000');await expect(page.locator('.frontdesk-card a[href^="tel:"]')).toHaveText('0900000000');await expect(page.locator('#progress')).toBeHidden();await info.attach('frontdesk-pending-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 const comparison=page.locator('.member-edit-comparison');
 await expect(comparison.getByRole('heading',{name:'原預約',exact:true})).toBeVisible();
 await expect(comparison.getByRole('heading',{name:'修改後預約',exact:true})).toBeVisible();
 await expect(comparison.locator('[data-comparison-side=before]')).toContainText('原測試服務');
 await expect(comparison.locator('[data-comparison-side=before]')).toContainText('舊會員備註');
 await expect(comparison.locator('[data-comparison-side=after]')).toContainText('新測試服務');
 page.once('dialog',dialog=>{expect(dialog.message()).toContain('確認預約');return dialog.dismiss();});
  await page.getByRole('button',{name:'確認預約',exact:true}).click();
  expect(status).toBe('pending');expect(ids).toHaveLength(0);
  page.on('dialog',dialog=>dialog.accept());
  downgrade=true;await page.getByRole('button',{name:'確認預約',exact:true}).click();await expect(page.locator('#account')).toContainText('僅接收預約訊息');await expect(page.locator('#status')).toContainText('沒有');expect(status).toBe('pending');
 downgrade=false;mode='review';await page.getByRole('button',{name:'重新整理'}).click();lose=true;await page.getByRole('button',{name:'確認預約',exact:true}).click();await expect(page.getByRole('button',{name:'重試相同操作'})).toBeVisible();
 await page.getByRole('button',{name:'拒絕預約',exact:true}).click();await expect(page.locator('[role=dialog]')).toHaveCount(0);expect(ids).toHaveLength(1);await expect(page.locator('#status')).toContainText('先重試');
 await page.getByRole('button',{name:'重試相同操作'}).click();await expect(page.locator('#status')).toContainText('預約已確認');expect(ids).toHaveLength(2);expect(ids[0]).toBe(ids[1]);await expect(page.getByRole('button',{name:'重新整理'})).toBeEnabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await info.attach('frontdesk-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});
test('FRONTDESK_ADMIN — merchant grants are per person, default notify-only and unknown results freeze other writes',async({page})=>{
 await page.goto(base+'/frontdesk/');await page.setContent('<link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const staff=[{id:'a',displayName:'櫃檯 A',status:'pending',permissionMode:'notify_only',version:1},{id:'b',displayName:'櫃檯 B',status:'approved',permissionMode:'notify_only',version:1}];window.frontdeskAdminCalls=[];window.frontdeskLose=true;
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{window.frontdeskAdminCalls.push({action,body});if(action==='platform.frontdesk.staff.batch'){if(window.frontdeskLose){window.frontdeskLose=false;throw Object.assign(Error('無法確認結果'),{uncertain:true});}for(const update of body.updates)Object.assign(staff.find(x=>x.id===update.staffId),update);}return{version:1,frontdesk:{},staff};}});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const first=page.locator('.frontdesk-person').first(),second=page.locator('.frontdesk-person').nth(1);
 await expect(first.locator('[name=staffStatus]')).toHaveValue('');
 await first.locator('[name=staffStatus]').selectOption('approved');
 await first.locator('[name=permissionMode]').selectOption('review');
 await second.locator('[name=allowNotificationToggle]').check();
 await expect(page.locator('.frontdesk-staff-draft-summary')).toContainText('2 位');
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect(second.locator('[name=permissionMode]')).toBeDisabled();
 await page.getByRole('button',{name:'重試相同儲存操作'}).click();
 await expect(page.locator('.frontdesk-person').first().locator('[name=permissionMode]')).toHaveValue('review');
 await expect(page.locator('.frontdesk-person').nth(1).locator('[name=allowNotificationToggle]')).toBeChecked();
 const writes=await page.evaluate(()=>window.frontdeskAdminCalls.filter(x=>x.action==='platform.frontdesk.staff.batch'));
 expect(writes).toHaveLength(2);expect(writes[0].body.requestId).toBe(writes[1].body.requestId);
 expect(writes[0].body.updates.map(x=>x.staffId)).toEqual(['a','b']);
});
test('FRONTDESK_SETTINGS_RETRY — lost first settings response replays the frozen original form',async({page})=>{
 await page.goto(base+'/frontdesk/');await page.setContent('<main id="root"></main>');await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{window.savedSettings=[];window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{if(action==='platform.frontdesk.settings.save'){window.savedSettings.push(body);if(window.savedSettings.length===1)throw Object.assign(Error('無法確認結果'),{uncertain:true});return{version:2,frontdesk:body.settings,staff:[]};}return{version:1,frontdesk:{},staff:[]};}});});
 await page.locator('summary').click();await expect(page.locator('[name=loginChannelId]')).toBeVisible();
 const liffPattern=await page.locator('[name=liffId]').evaluate(input=>{const original=input.value;let compiled=true;try{new RegExp(input.pattern,'v');}catch{compiled=false;}const mismatch=['2010999999-Ab_9-Z','12345-A','1234-A','2010999999-A B','2010999999-A/B','2010999999-'].map(v=>{input.value=v;return input.validity.patternMismatch;});input.value=original;return{compiled,mismatch};});
 expect(liffPattern).toEqual({compiled:true,mismatch:[false,false,true,true,true,true]});await expect(page.locator('.frontdesk-settings a')).toHaveCount(0);await expect(page.locator('.frontdesk-setup-guide')).toHaveCount(0);await expect(page.getByRole('button',{name:'複製 Endpoint URL'})).toBeVisible();await page.locator('[name=loginChannelId]').fill('2010999999');await page.locator('[name=liffId]').fill('2010999999-desk');await page.locator('[name=messagingChannelId]').fill('2010888888');await page.locator('[name=channelAccessToken]').fill('synthetic-token-without-provider-use');
 await page.getByRole('button',{name:'驗證並儲存櫃檯設定'}).click();await expect(page.getByRole('button',{name:'重試相同儲存操作'})).toBeVisible();await page.getByRole('button',{name:'重試相同儲存操作'}).click();await expect(page.locator('[role=status]')).toContainText('已儲存',{timeout:3000});
 const calls=await page.evaluate(()=>window.savedSettings);expect(calls).toHaveLength(2);expect(calls[0]).toEqual(calls[1]);
});

for(const entry of [
 {name:'ordinary',query:''},
 {name:'LINE booking link',query:'&bookingId=10000000-0000-4000-8000-000000000006'},
 {name:'LINE view-all link',query:'&targetBusiness=shop-b'},
])test('AC-FRONTDESK-AUTO-001 — '+entry.name+' applies once before redirect without sending LINE chat',async({page})=>{
 const actions=[];let applications=0,chatAttempts=0,redirectReferer,approved=false;
 const target='https://frontdesk-wait.example.test/pending';
 await page.exposeFunction('recordFrontdeskPersonalChat',()=>{chatAttempts++});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`
  window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'verified-staff',
  getContext:()=>({type:'utou',scope:['openid','chat_message.write']}),permission:{query:async()=>({state:'granted'})},
  sendMessages:async()=>window.recordFrontdeskPersonalChat()};
 `}));
 await page.route(target,route=>{
  redirectReferer=route.request().headers().referer;
  return route.fulfill({contentType:'text/html',body:'<h1>申請待審核</h1>'});
 });
 await page.route('https://fixture.supabase.co/**',async route=>{
  const body=route.request().postDataJSON();actions.push(body.action);
  expect(body.business).toBe('shop-a');
  const staff={id:'10000000-0000-4000-8000-000000000005',displayName:'新進櫃檯',status:approved?'approved':'pending',permissionMode:'notify_only',oaVerified:true};
  let data;
  if(body.action==='frontdesk.public')data={name:'商家測試',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}};
  else if(body.action==='frontdesk.bootstrap'){
   expect(body.idToken).toBe('verified-staff');
   data=applications?{staff,...(approved?{}:{pendingRedirectUrl:target})}:{staff:null};
  }else if(body.action==='frontdesk.apply'){
   expect(body.idToken).toBe('verified-staff');applications++;data={staff};
  }else throw Error('Unexpected action '+body.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a&next=https%3A%2F%2Fignored.test'+entry.query);
 await expect.poll(()=>applications).toBe(1);
 await expect(page).toHaveURL(target);
 expect(actions).toEqual(['frontdesk.public','frontdesk.bootstrap','frontdesk.apply','frontdesk.bootstrap']);
 expect(redirectReferer).toBeUndefined();
 expect(chatAttempts).toBe(0);
 // The same LIFF now opens the staff workspace and does not apply again.
 approved=true;
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#account')).toContainText('已核准');
 await expect(page).toHaveURL(/\/frontdesk\/\?business=shop-a$/);
 expect(applications).toBe(1);
});

test('FRONTDESK_APPLICANT — LINE user submits application; bookings remain unavailable until merchant approval',async({page})=>{
 const calls=[];let staffStatus=null,mode='notify_only';
 await page.setViewportSize({width:390,height:844});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`window.sentApplications=[];window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{},getContext:()=>({type:'utou',scope:['openid','chat_message.write']}),permission:{query:async()=>({state:'granted'})},sendMessages:async messages=>{window.sentApplications.push(...messages)}};`}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const body=route.request().postDataJSON();calls.push(body.action);
  let data;
  if(body.action==='frontdesk.public')data={name:'商家測試',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}};
  else if(body.action==='frontdesk.bootstrap')data={staff:staffStatus?{displayName:'新進櫃檯',status:staffStatus,permissionMode:mode}:null};
  else if(body.action==='frontdesk.apply'){staffStatus='pending';data={staff:{status:'pending'}};}
  else if(body.action==='frontdesk.sync.status')data={revision:'1'};
  else if(body.action==='frontdesk.bookings')data={bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',updatedAt:'2026-11-18T12:00:00+08:00',services:[]}]};
  else throw Error('Unexpected action '+body.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#account')).toContainText('等待商家管理員審核');
 await expect(page.getByRole('button',{name:'送出櫃檯人員申請'})).toHaveCount(0);
 await expect(page.locator('.frontdesk-toolbar h2')).toBeHidden();
 expect(calls).not.toContain('frontdesk.bookings');
 expect(await page.evaluate(()=>window.sentApplications)).toEqual([]);
 await page.reload();
 await expect(page.locator('#account')).toContainText('等待商家管理員審核');
 expect(calls.filter(x=>x==='frontdesk.apply')).toHaveLength(1);
 await expect(page.locator('a[href*="oaMessage"]')).toHaveCount(0);

 await expect(page.locator('#progress li[data-state=current]')).toContainText('管理員審核');
 expect(calls).not.toContain('frontdesk.bookings');
 staffStatus='approved';
 await page.getByRole('button',{name:'重新整理'}).click();
 await expect(page.locator('#account')).toContainText('僅接收預約訊息');
 await expect(page.locator('.frontdesk-toolbar h2')).toBeHidden();
 expect(calls).not.toContain('frontdesk.bookings');
 mode='review';
 await page.getByRole('button',{name:'重新整理'}).click();
 await expect(page.getByRole('button',{name:'確認預約'})).toBeVisible();
 expect(calls.filter(x=>x==='frontdesk.apply')).toHaveLength(1);
 expect(calls.filter(x=>x==='frontdesk.bookings').length).toBeGreaterThanOrEqual(1); // Initial authorized load plus revision reconciliation are both valid.
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const scenario of ['group','missing-scope','permission-denied','send-failed']){
 test('FRONTDESK_APPLICANT_AUTO_SEND_NEGATIVE '+scenario,async({page})=>{
  let pending=false;const actions=[];
  const contextType=scenario==='group'?'group':'utou';
  const scope=scenario==='missing-scope'?['openid']:['openid','chat_message.write'];
  const granted=scenario==='permission-denied'?'prompt':'granted';
  const sdk=`window.applicationSendAttempts=0;window.liff={
   init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,
   getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{},
   getContext:()=>({type:${JSON.stringify(contextType)},scope:${JSON.stringify(scope)}}),
   permission:{query:async()=>({state:${JSON.stringify(granted)}})},
   sendMessages:async()=>{window.applicationSendAttempts++;if(${scenario==='send-failed'})throw Error('LINE_SEND_FAILED')}
  };`;
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:sdk}));
  await page.route('https://fixture.supabase.co/**',route=>{
   const body=route.request().postDataJSON();actions.push(body.action);
   let data;
   if(body.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}};
   else if(body.action==='frontdesk.bootstrap')data={staff:pending?{status:'pending',displayName:'櫃檯 A',permissionMode:'notify_only'}:null};
   else if(body.action==='frontdesk.apply'){pending=true;data={staff:{status:'pending',displayName:'櫃檯 A'}};}
   else throw Error('Unexpected action '+body.action);
   return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
  });
  await page.goto(base+'/frontdesk/?business=shop-a');
  await expect(page.locator('#account')).toContainText('等待商家管理員審核');
  await expect(page.locator('#status')).toContainText('資格審核中');
  expect(await page.evaluate(()=>window.applicationSendAttempts)).toBe(0);
  expect(actions.filter(action=>action==='frontdesk.apply')).toHaveLength(1);
  expect(actions).not.toContain('frontdesk.bookings');
  await expect(page.locator('a[href*="oaMessage"]')).toHaveCount(0);
 });
}

test('AC-FRONTDESK-AUTO-003 — OA verification failure without a waiting URL stays in-app and refresh retries once',async({page})=>{
 const actions=[];let hasProof=false,pending=false;
 const target='https://help.example.test/wait';
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:`
  window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'verified-staff',
  sendMessages:async()=>{throw Error('must not call personal chat')}};
 `}));
 await page.route(target,route=>route.fulfill({contentType:'text/html',body:'<h1>等待處理</h1>'}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const body=route.request().postDataJSON();actions.push(body.action);
  let data;
  if(body.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk',oaId:'@desk'}};
  else if(body.action==='frontdesk.bootstrap')data={staff:pending?{status:'pending',oaVerified:true,displayName:'櫃檯 A'}:null,
   ...(pending?{pendingRedirectUrl:target}:{})};
  else if(body.action==='frontdesk.apply'){
   if(!hasProof)return route.fulfill({status:409,json:{ok:false,error:{code:'FRONTDESK_OA_REQUIRED',message:'請先加入櫃檯官方帳號好友。'}}});
   pending=true;data={staff:{status:'pending',oaVerified:true}};
  }else throw Error('Unexpected action '+body.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#status')).toContainText('請先加入櫃檯官方帳號好友');
 await expect(page).toHaveURL(/\/frontdesk\/\?business=shop-a$/);
 await expect(page.getByRole('link',{name:'加入目前的通知官方帳號'})).toBeVisible();
 expect(actions.filter(x=>x==='frontdesk.apply')).toHaveLength(1);
 hasProof=true;
 await page.getByRole('button',{name:'重新整理'}).click();
 await expect(page).toHaveURL(target);
 expect(actions.filter(x=>x==='frontdesk.apply')).toHaveLength(2);
});
test('FRONTDESK_CONFIG_GUIDE — LINE sources, notification-card parity and automatic LIFF channel extraction',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>window.FrontdeskSettings.mount({
  root:document.getElementById('root'),business:'shop-a',
  request:async()=>({version:1,frontdesk:{},staff:[{id:'pending',displayName:'待審櫃檯',status:'pending',permissionMode:'notify_only',version:1}]})
 }));
 await page.locator('summary').click();
 await expect(page.locator('.frontdesk-notification-card legend')).toHaveText('2. 預約通知');
 await expect(page.locator('.business-notification-toggle')).toHaveCount(1);
 await expect(page.locator('.business-line-summary').first()).toContainText('尚未設定櫃檯官方帳號');
 await expect(page.locator('#root')).toContainText('LINE Developers → LINE Login Channel → LIFF');
 await expect(page.locator('#root')).toContainText('LINE Official Account Manager');
 await expect(page.locator('.frontdesk-endpoint')).toHaveText(base+'/frontdesk/?business=shop-a');
 await page.locator('[name=liffId]').fill('https://liff.line.me/2010999999-desk');
 await page.locator('[name=liffId]').press('Tab');
 await expect(page.locator('[name=liffId]')).toHaveValue('2010999999-desk');
 await expect(page.locator('[name=loginChannelId]')).toHaveValue('2010999999');
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 await expect(page.locator('.frontdesk-person [name=permissionMode]')).toHaveValue('notify_only');
 await expect(page.locator('.frontdesk-person [name=staffStatus]')).toHaveValue('');
 await expect(page.locator('.frontdesk-person')).toContainText('待審核');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('FRONTDESK_SETTINGS_THEME — explicit merchant light/dark palette overrides OS preference',async({page},info)=>{
 await page.setViewportSize({width:390,height:844});
 await page.emulateMedia({colorScheme:'dark'});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/theme.css"><link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>window.FrontdeskSettings.mount({
  root:document.getElementById('root'),business:'shop-a',
  request:async()=>({version:1,frontdesk:{},staff:[]})
 }));
 await page.locator('summary').click();
 await expect(page.locator('[name="liffId"]')).toBeVisible();
 const sample=async(theme)=>{
  await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
  return page.locator('.frontdesk-settings').evaluate(el=>{
   const style=getComputedStyle(el),input=getComputedStyle(el.querySelector('input'));
   return {card:style.backgroundColor,text:style.color,inputBackground:input.backgroundColor,
     primary:style.getPropertyValue('--fd-primary').trim(),
     expectedPrimary:style.getPropertyValue('--ui-primary').trim(),
     onPrimary:style.getPropertyValue('--fd-on-primary').trim()};
  });
 };
 const light=await sample('light');
 expect(light.primary).toBe(light.expectedPrimary);
 await info.attach('frontdesk-settings-light',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 const dark=await sample('dark');
 expect(dark.primary).toBe(dark.expectedPrimary);
 expect(dark.card).not.toBe(light.card);
 expect(dark.text).not.toBe(light.text);
 expect(dark.inputBackground).not.toBe(light.inputBackground);
 expect(dark.onPrimary).not.toBe(light.onPrimary);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await info.attach('frontdesk-settings-dark',{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});

for(const width of [390,1280])test('FRONTDESK_SETTINGS_STANDALONE_'+width+' — separate page checks merchant grant and clears on revocation',async({page},info)=>{
 await page.setViewportSize({width,height:900});
 const calls=[];
 let granted=true, applicant=false;
 await page.clock.install();
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
  contentType:'text/javascript',
  body:'window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>"synthetic-admin-token",login:()=>{},logout:()=>{}};'
 }));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();calls.push(input);
  expect(input.business).toBe('shop-a');
  expect(input.idToken).toBe('synthetic-admin-token');
  const data=input.action==='platform.frontdesk.access'
   ? {application:{status:'approved'},tenant:{name:'測試商家',slug:'shop-a',status:'active',expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:granted}}}
   :input.action==='platform.frontdesk.get'
   ? {version:1,frontdesk:{enabled:true,liffId:'2010999999-desk',loginChannelId:'2010999999',messagingChannelId:'2010888888'},staff:applicant?[{id:'staff-new',version:1,status:'pending',displayName:'新申請櫃檯',permissionMode:'notify_only'}]:[]}
   :null;
  if(!data)throw Error('UNEXPECTED_ACTION '+input.action);
  return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 await expect(page.locator('h1')).toHaveText('櫃檯設定');
 await expect(page.locator('#frontdeskPageContent')).toBeVisible();
 await expect(page.locator('#frontdeskSettingsRoot [data-frontdesk-settings]')).toBeVisible();
 // The details shell mounts synchronously, but its toggle schedules an async
 // platform.frontdesk.get read before render() creates the two LINE cards.
 // Wait for actual backend-backed form readiness, not merely the empty shell.
 // This is an observable contract: missing fields still fail the test.
 await expect(page.locator('.frontdesk-config-form > fieldset:first-of-type')).toBeVisible();
 await expect(page.locator('.frontdesk-config-form > fieldset:nth-of-type(2)')).toBeVisible();
 await expect(page.locator('.frontdesk-config-form > button[type="submit"]')).toBeVisible();
 await expect(page.locator('#adminView,#merchantWorkspace,#productizedAdmin,#frontdeskSettingsTab')).toHaveCount(0);
 await expect(page.locator('#frontdeskManageBusiness')).toHaveAttribute('href','/admin/?business=shop-a');
 // AC-001/002: geometry in Chromium, not just DOM order. The LINE section
 // stays a single document flow while its two setup cards share a desktop row.
 const lineFlow=await page.evaluate(()=>{
  const rect=selector=>{
   const element=document.querySelector(selector);
   if(!element)throw Error('Missing LINE layout component '+selector);
   const b=element.getBoundingClientRect();
   return {top:b.top,bottom:b.bottom,left:b.left,right:b.right};
  };
  return {
   login:rect('.frontdesk-config-form > fieldset:first-of-type'),
   notification:rect('.frontdesk-config-form > fieldset:nth-of-type(2)'),
   save:rect('.frontdesk-config-form > button[type="submit"]'),
   title:rect('.frontdesk-preferences-form'),
   viewport:innerWidth,pageWidth:document.documentElement.scrollWidth
  };
 });
 expect(lineFlow.pageWidth).toBeLessThanOrEqual(lineFlow.viewport+1);
 if(width===1280){
  expect(Math.abs(lineFlow.login.top-lineFlow.notification.top)).toBeLessThanOrEqual(2);
  expect(lineFlow.login.right).toBeLessThan(lineFlow.notification.left);
 }else{
  expect(lineFlow.notification.top).toBeGreaterThanOrEqual(lineFlow.login.bottom-1);
 }
 expect(lineFlow.save.top).toBeGreaterThanOrEqual(Math.max(lineFlow.login.bottom,lineFlow.notification.bottom)-1);
 expect(lineFlow.title.top).toBeGreaterThanOrEqual(lineFlow.save.bottom-1);
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 await expect(page.locator('.frontdesk-approvals')).toBeVisible();
 await page.getByRole('tab',{name:'LINE 設定'}).click();

 expect(calls.some(c=>c.action==='platform.frontdesk.access')).toBe(true);
 expect(calls.some(c=>c.action==='platform.frontdesk.get')).toBe(true);
 // The explicit app theme, not OS color preference, owns every standalone color.
 await page.emulateMedia({colorScheme:'dark'});
 const palette=[];
 for(const theme of ['light','dark']){
  // Exercise the real theme controller: a raw dataset mutation bypasses the
  // persisted preference and can race its OS media-change listener.
  await page.evaluate(theme=>window.LumenTheme.set(theme),theme);
  await expect(page.locator('#themeToggleButton')).toHaveAttribute('aria-pressed',String(theme==='dark'));
  const sample=await page.evaluate(()=>{
   const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);
   const luminance=color=>rgb(color).map(x=>{
    x/=255;return x<=.04045?x/12.92:((x+.055)/1.055)**2.4;
   }).reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
   const contrast=(a,b)=>{const x=luminance(a),y=luminance(b);return(Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
   const shell=getComputedStyle(document.querySelector('.frontdesk-settings-standalone'));
   const form=getComputedStyle(document.querySelector('.frontdesk-settings-content'));
   const input=getComputedStyle(document.querySelector('[name=liffId]'));
   const save=getComputedStyle(document.querySelector('.frontdesk-config-form button[type=submit]'));
   const headings=getComputedStyle(document.querySelector('#frontdeskPageHeading'));
   const pageStatus=getComputedStyle(document.querySelector('#frontdeskPageStatus'));
   return{
    primary:shell.getPropertyValue('--fd-primary').trim(),
    expectedPrimary:shell.getPropertyValue('--ui-primary').trim(),
    background:getComputedStyle(document.body).backgroundColor,
    fieldBackground:input.backgroundColor,
    columns:form.gridTemplateColumns.split(' ').length,
    saveContrast:contrast(save.color,save.backgroundColor),
    titleContrast:contrast(headings.color,getComputedStyle(document.querySelector('.frontdesk-page-header')).backgroundColor),
    statusContrast:contrast(pageStatus.color,pageStatus.backgroundColor),
    overflows:document.documentElement.scrollWidth>innerWidth
   };
  });
  expect(sample.primary).toBe(sample.expectedPrimary);
  expect(sample.columns).toBe(1); // One stable LINE flow; two cards may share a row only inside its form.
  expect(sample.saveContrast).toBeGreaterThanOrEqual(4.5);
  expect(sample.titleContrast).toBeGreaterThanOrEqual(4.5);
  expect(sample.statusContrast).toBeGreaterThanOrEqual(4.5);
  expect(sample.overflows).toBe(false);
  palette.push(sample);
  await info.attach('frontdesk-settings-layout-'+width+'-'+theme,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
 }
 expect(palette[0].background).not.toBe(palette[1].background);
 expect(palette[0].fieldBackground).not.toBe(palette[1].fieldBackground);

 // Simulate remote staff application without same-browser broadcast or focus.
 applicant=true;
 await page.clock.fastForward(16000);
 await expect(page.locator('.frontdesk-person')).toHaveCount(1);
 await expect(page.locator('.frontdesk-person')).toContainText('新申請櫃檯');
 // Revocation must purge the previously visible settings, not merely hide buttons.
 granted=false;
 await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
 await expect(page.locator('#frontdeskPageContent')).toBeHidden();
 await expect(page.locator('#frontdeskSettingsRoot [data-frontdesk-settings]')).toHaveCount(0);
 await expect(page.locator('#frontdeskPageGate')).toBeVisible();
 await expect(page.locator('#frontdeskPageStatus')).toContainText('尚未獲得櫃檯設定授權');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('FRONTDESK_SETTINGS_BACKGROUND_STABLE — heartbeat preserves focused draft, search and history DOM', async ({page})=>{
  await page.clock.install();
  const calls=[];
  let applicant=false;
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
    contentType:'text/javascript',
    body:'window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>"synthetic-admin-token",login:()=>{},logout:()=>{}};'
  }));
  await page.route('https://fixture.supabase.co/**',route=>{
    const input=route.request().postDataJSON();
    calls.push(input.action);
    const data=input.action==='platform.frontdesk.access'
      ? {application:{status:'approved'},tenant:{name:'測試商家',slug:'shop-a',status:'active',expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:true}}}
      : input.action==='platform.frontdesk.get'
      ? {version:applicant?2:1,frontdesk:{enabled:true},staff:[
          {id:'a',version:1,status:'approved',displayName:'櫃檯甲',permissionMode:'notify_only'},
          ...(applicant?[{id:'b',version:1,status:'pending',displayName:'櫃檯乙',permissionMode:'notify_only'}]:[])
        ]}
      : input.action==='platform.frontdesk.history.list'
      ? {items:[{bookingId:'B-1',actionAt:'2026-11-29T08:00:00Z',actorName:'測試櫃檯',booking:null}]}
      : null;
    if(!data)throw Error('UNEXPECTED_ACTION '+input.action);
    return route.fulfill({json:{ok:true,data}});
  });
  await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
  await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
  const search=page.locator('[name=staffSearch]');
  await search.fill('櫃檯');
  await search.evaluate(el=>{window.__frontdeskOriginalSearch=el;});
  applicant=true;
  await page.clock.fastForward(16000);
  await expect(page.locator('.frontdesk-sync-state')).toContainText('目前編輯或搜尋不會被覆蓋');
  await expect(search).toHaveValue('櫃檯');
  await expect(search).toBeFocused();
  expect(await search.evaluate(el=>el===window.__frontdeskOriginalSearch)).toBe(true);
  await expect(page.locator('.frontdesk-person')).toHaveCount(1);
  await page.locator('#frontdeskPageHeading').click();
  await page.clock.fastForward(16000);
  await expect(page.locator('.frontdesk-person')).toHaveCount(2);
  await expect(page.locator('[name=staffSearch]')).toHaveValue('櫃檯');
  await page.evaluate(()=>{window.__frontdeskStableList=document.querySelector('.frontdesk-staff-list');});
  await page.clock.fastForward(16000);
  expect(await page.evaluate(()=>window.__frontdeskStableList===document.querySelector('.frontdesk-staff-list'))).toBe(true);
  await page.getByRole('tab',{name:'確認預約'}).click();
  await expect(page.locator('.frontdesk-history-card')).toHaveCount(1);
  await page.evaluate(()=>{window.__frontdeskStableHistory=document.querySelector('.frontdesk-history-card');});
  await page.clock.fastForward(16000);
  expect(await page.evaluate(()=>window.__frontdeskStableHistory===document.querySelector('.frontdesk-history-card'))).toBe(true);
  await page.getByRole('tab',{name:'LINE 設定'}).click();
  const title=page.locator('[name=pageTitle]');
  await title.fill('本機未儲存的抬頭');
  await page.clock.fastForward(16000);
  await expect(title).toHaveValue('本機未儲存的抬頭');
  expect(calls.filter(action=>action==='platform.frontdesk.access').length).toBeGreaterThanOrEqual(5);
});

test('FRONTDESK_SETTINGS_STALE_READ — an older background GET cannot roll back a completed save',async({page})=>{
  await page.goto(base+'/frontdesk/');
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
  await page.evaluate(()=>{
    window.__staleReadStarted=false;
    window.__blockNextSettingsRead=false;
    window.__staleReadRelease=null;
    window.__settingsWrites=[];
    const old={version:1,frontdesk:{pageTitle:'原設定'},staff:[]};
    window.FrontdeskSettings.mount({
      root:document.getElementById('root'),business:'shop-a',
      request:async(action,payload)=>{
        if(action==='platform.frontdesk.get'){
          if(window.__blockNextSettingsRead){
            window.__blockNextSettingsRead=false;
            window.__staleReadStarted=true;
            return new Promise(resolve=>window.__staleReadRelease=()=>resolve(structuredClone(old)));
          }
          return structuredClone(old);
        }
        if(action==='platform.frontdesk.preferences.save'){
          window.__settingsWrites.push(payload);
          return {version:2,frontdesk:{pageTitle:payload.preferences.pageTitle},staff:[]};
        }
        throw Error('unexpected '+action);
      }
    });
  });
  await page.locator('summary').click();
  const title=page.locator('[name=pageTitle]');
  await expect(title).toHaveValue('原設定');
  await page.evaluate(()=>{
    window.__blockNextSettingsRead=true;
    void window.FrontdeskSettings.refresh({business:'shop-a'});
  });
  await expect.poll(()=>page.evaluate(()=>window.__staleReadStarted)).toBe(true);
  await title.fill('已儲存的新設定');
  await page.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
  await expect(title).toHaveValue('已儲存的新設定');
  await expect(page.locator('.frontdesk-settings-body > [role=status]')).toContainText('已儲存');
  await page.evaluate(()=>window.__staleReadRelease());
  await expect.poll(()=>page.evaluate(()=>document.querySelector('[name=pageTitle]')?.value)).toBe('已儲存的新設定');
  expect(await page.evaluate(()=>window.__settingsWrites.length)).toBe(1);
  await expect(page.locator('.frontdesk-settings-body > [role=status]')).toContainText('已儲存');
});

test('FRONTDESK_HISTORY_RECOVERY — failed foreground reload recovers from an identical background response',async({page})=>{
  await page.goto(base+'/frontdesk/');
  await page.setContent('<main id="root"></main>');
  await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
  await page.evaluate(()=>{
    window.__failNextHistory=false;
    window.__holdHistoryResponse=false;
    window.__historyPending=false;
    window.__releaseHistory=null;
    const history={items:[{bookingId:'H-100',actionAt:'2026-11-29T08:00:00Z',actorName:'測試櫃檯',booking:null}]};
    window.FrontdeskSettings.mount({
      root:document.getElementById('root'),business:'shop-a',
      request:async(action)=>{
        if(action==='platform.frontdesk.get')return{version:1,frontdesk:{},staff:[]};
        if(action==='platform.frontdesk.history.list'){
          if(window.__failNextHistory){window.__failNextHistory=false;throw Error('模擬歷史讀取失敗');}
          if(window.__holdHistoryResponse){
            window.__holdHistoryResponse=false;window.__historyPending=true;
            return new Promise(resolve=>window.__releaseHistory=()=>resolve(structuredClone(history)));
          }
          return structuredClone(history);
        }
        throw Error('unexpected '+action);
      }
    });
  });
  await page.locator('summary').click();
  await page.getByRole('tab',{name:'確認預約'}).click();
  await expect(page.locator('.frontdesk-history-card')).toContainText('H-100');
  await page.evaluate(()=>window.__failNextHistory=true);
  await page.getByRole('button',{name:'重新整理',exact:true}).click();
  await expect(page.getByText('模擬歷史讀取失敗')).toBeVisible();
  await expect(page.locator('.frontdesk-history-card')).toHaveCount(0);
  await page.evaluate(()=>void window.FrontdeskSettings.refresh({business:'shop-a'}));
  await expect(page.locator('.frontdesk-history-card')).toContainText('H-100');

  // A delayed foreground request must not be superseded by a heartbeat,
  // otherwise its loading placeholder can become permanently stuck.
  await page.evaluate(()=>window.__holdHistoryResponse=true);
  await page.getByRole('tab',{name:'確認預約'}).click();
  await expect.poll(()=>page.evaluate(()=>window.__historyPending)).toBe(true);
  await page.evaluate(()=>void window.FrontdeskSettings.refresh({business:'shop-a'}));
  await page.evaluate(()=>window.__releaseHistory());
  await expect(page.locator('.frontdesk-history-card')).toContainText('H-100');
  await expect(page.getByText('正在載入預約紀錄…')).toHaveCount(0);
});

test('FRONTDESK_SETTINGS_RESUME — verify access once before reading settings', async ({ page }) => {
 const bootstrap = 'platform.frontdesk.access';
 const getSettings = 'platform.frontdesk.get';
 const access = Promise.withResolvers();
 const settingsStarted = Promise.withResolvers();
 const settingsResponse = Promise.withResolvers();
 let applicant = false;
 await page.addInitScript(() => {
  const fetchOriginal = window.fetch.bind(window);
  window.settingsActions = [];
  window.fetch = (url, options) => {
   if (String(url).startsWith('https://fixture.supabase.co/')) {
    window.settingsActions.push(JSON.parse(options.body).action);
   }
   return fetchOriginal(url, options);
  };
 });
 await page.route('https://static.line-scdn.net/**', route => route.fulfill({
  contentType: 'text/javascript',
  body: 'window.liff={init:async()=>{},isLoggedIn:()=>true,getIDToken:()=>"synthetic-admin-token"};'
 }));
 let resuming = false;
 await page.route('https://fixture.supabase.co/**', async route => {
  const { action, business, idToken } = route.request().postDataJSON();
  expect(business).toBe('shop-a');
  expect(idToken).toBe('synthetic-admin-token');
  let data;
  if (action === bootstrap) {
   if (resuming) await access.promise;
   data = { application: { status: 'approved' }, tenant: {
    name: '測試商家', slug: 'shop-a', status: 'active', expired: false,
    onboarding: { adminReady: true }, features: { booking: true, frontdesk: true }
   } };
  } else if (action === getSettings) {
   const staff = applicant ? [{ id: 'staff-new', version: 1, status: 'pending', displayName: '新申請櫃檯' }] : [];
   if (applicant) {
    settingsStarted.resolve();
    await settingsResponse.promise;
   }
   data = { version: 1, frontdesk: {}, staff };
  } else throw Error('UNEXPECTED_ACTION ' + action);
  await route.fulfill({ json: { ok: true, data } });
 });
 await page.goto(base + '/admin/frontdesk-settings/?business=shop-a');
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 await expect(page.getByText('目前沒有申請。', { exact: false })).toBeVisible();
 const reload = page.getByRole('button', { name: '重新整理', exact: true });
 const resume = () => {
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new Event('online'));
  document.dispatchEvent(new Event('visibilitychange'));
  return window.settingsActions.slice();
 };
 resuming = true;
 try {
  await page.evaluate(() => { window.settingsActions.length = 0; });
  const beforeAccess = await page.evaluate(resume);
  // Let any premature read finish so the request count includes the second
  // read the old implementation starts once the access check succeeds.
  if (beforeAccess.includes(getSettings)) await expect(reload).toBeEnabled();
  applicant = true;
  access.resolve();
  await settingsStarted.promise;
  const afterAccess = await page.evaluate(() => window.settingsActions.slice());
  const duringRead = await page.evaluate(resume);
  settingsResponse.resolve();
  await expect(page.locator('.frontdesk-person')).toContainText('新申請櫃檯');
  expect(afterAccess).toEqual([bootstrap, getSettings]);
  expect(duringRead).toEqual(afterAccess);
  expect(beforeAccess).toEqual([bootstrap]);
 } finally {
  access.resolve();
  settingsResponse.resolve();
 }
});

test('FRONTDESK_SETTINGS_EXTERNAL_SESSION — reuse an existing external LINE login without redirect',async({page})=>{
 const calls=[];
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:"window.__lineActions=[];window.__sessionLoggedOut=false;window.liff={init:async()=>{},isLoggedIn:()=>!window.__sessionLoggedOut,isInClient:()=>false,getIDToken:()=>window.__sessionLoggedOut?'':'synthetic-admin-token',logout:()=>{window.__sessionLoggedOut=true;window.__lineActions.push('logout')},login:()=>window.__lineActions.push('login')};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();calls.push(input);
  expect(input.idToken).toBe('synthetic-admin-token');expect(input.business).toBe('shop-a');
  const data=input.action==='platform.frontdesk.access'
   ? {application:{status:'approved'},tenant:{name:'測試商家',slug:'shop-a',status:'active',expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:true}}}
   : input.action==='platform.frontdesk.get'
   ? {version:1,frontdesk:{enabled:true,liffId:'2010999999-desk',loginChannelId:'2010999999',messagingChannelId:'2010888888'},staff:[]}
   : null;
  if(!data)throw Error('UNEXPECTED_ACTION '+input.action);
  return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 await expect(page.locator('#frontdeskPageContent')).toBeVisible();
 expect(await page.evaluate(()=>window.__lineActions)).toEqual([]);
 expect(calls.filter(x=>x.action==='platform.frontdesk.access')).toHaveLength(1);
 expect(calls.some(x=>x.action==='platform.frontdesk.get')).toBe(true);
 await expect(page.locator('#frontdeskMerchantTitle')).toHaveText('測試商家');
});

test('FRONTDESK_SETTINGS_MANUAL_REAUTH — rejected token never grants access and re-login requires an explicit click',async({page})=>{
 let bootstrapCalls=0;
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:"window.__lineActions=[];window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>false,getIDToken:()=>'expired-admin-token',logout:()=>window.__lineActions.push('logout'),login:()=>window.__lineActions.push('login')};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();bootstrapCalls++;
  expect(input.action).toBe('platform.frontdesk.access');
  return route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'AUTH_INVALID',message:'登入已失效'}})});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 await expect(page.locator('#frontdeskPageGate')).toBeVisible();
 await expect(page.locator('#frontdeskPageContent')).toBeHidden();
 expect(bootstrapCalls).toBe(1);
 expect(await page.evaluate(()=>window.__lineActions)).toEqual([]);
 await page.locator('#frontdeskPageLogin').click();
 await expect.poll(()=>page.evaluate(()=>window.__lineActions)).toEqual(['logout','login']);
 expect(bootstrapCalls).toBe(1);
 await expect(page.locator('#frontdeskPageContent')).toBeHidden();
});

test('FRONTDESK_STAFF_DELETE — real browser confirms deletion, cancels safely and shows empty state',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/theme.css"><main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  window.frontdeskDeleteCalls=[];
  let firstDeleteResponseLost=true;
  let staff=[{id:'10000000-0000-4000-8000-000000000006',displayName:'待移除櫃檯',status:'approved',permissionMode:'review',version:3}];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
    window.frontdeskDeleteCalls.push({action,body});
    if(action==='platform.frontdesk.staff.delete'){
      if(body.staffId!==staff[0]?.id||body.expectedVersion!==3)throw Error('unexpected staff identity');
      if(firstDeleteResponseLost){firstDeleteResponseLost=false;throw Object.assign(Error('模擬第一次回應遺失'),{uncertain:true});}
      staff=[];return{version:2,frontdesk:{},staff};
    }
    if(action!=='platform.frontdesk.get')throw Error('unknown action '+action);
    return{version:2,frontdesk:{},staff};
  }});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const remove=page.getByRole('button',{name:'移除 待移除櫃檯 的櫃檯帳號'});
 await expect(remove).toBeVisible();
 page.once('dialog',dialog=>dialog.dismiss());
 await remove.click();
 expect(await page.evaluate(()=>window.frontdeskDeleteCalls.filter(c=>c.action==='platform.frontdesk.staff.delete').length)).toBe(0);
 await expect(remove).toBeVisible();
 page.once('dialog',dialog=>{expect(dialog.message()).toContain('必須重新提出申請');return dialog.accept();});
 await remove.click();
 const retry=page.getByRole('button',{name:'重試相同儲存操作'});
 await expect(retry).toBeEnabled();
 await expect(page.locator('.frontdesk-person select').first()).toBeDisabled();
 await retry.click();
 await expect(page.locator('.frontdesk-person')).toHaveCount(0);
 await expect(page.locator('#root')).toContainText('目前沒有申請');
 await expect(page.locator('[role=status]')).toContainText('須重新申請並審核');
 const sent=await page.evaluate(()=>window.frontdeskDeleteCalls.filter(c=>c.action==='platform.frontdesk.staff.delete'));
 expect(sent).toHaveLength(2);
 expect(sent[0].body).toEqual(sent[1].body);
 expect(sent[0].body.staffId).toBe('10000000-0000-4000-8000-000000000006');
 expect(sent[0].body.expectedVersion).toBe(3);
 expect(sent[0].body.requestId).toMatch(/^[0-9a-f-]{36}$/);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});


test('AC-FD-RT-001: member booking appears without manual refresh; authorization revocation closes synchronization',async({page})=>{
 let revision=1,approved=true,bookingCount=0,failNextBooking=false;const calls=[];
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{}};'}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();calls.push(input.action);
  if(input.action==='frontdesk.bookings'&&failNextBooking){
   failNextBooking=false;
   return route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'TEMPORARY_UNAVAILABLE',message:'預約資料暫時無法取得。'}})});
  }
  if(input.action==='frontdesk.sync.status'&&!approved){
   return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'FRONTDESK_REVIEW_REQUIRED',message:'已撤銷櫃檯權限。'}})});
  }
  const data=input.action==='frontdesk.public'
   ? {name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk'}}
   :input.action==='frontdesk.bootstrap'
   ? {staff:{displayName:'審核櫃檯',status:'approved',permissionMode:'review'}}
   :input.action==='frontdesk.sync.status'
   ? {revision:String(revision)}
   :input.action==='frontdesk.bookings'
   ? {bookings:bookingCount?[{id:'10000000-0000-4000-8000-000000000001',status:'pending',updatedAt:'2026-11-20T12:00:00+08:00',bookingDate:'2026-11-21',startTime:'09:30',name:'林先生',phone:'0900000000',partySize:1,participants:[{position:1,services:[{title:'身體60',quantity:1}],technician:'10技師'}]}]:[]}
   :null;
  if(!data)throw Error('Unexpected action '+input.action);
  return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#bookings')).toContainText('目前沒有待處理的預約');
 await expect.poll(()=>calls.filter(x=>x==='frontdesk.sync.status').length,{timeout:10000}).toBeGreaterThan(0);
 bookingCount=1;failNextBooking=true;revision++;
 await expect(page.locator('#status')).toContainText('同步暫時中斷',{timeout:12000});
 await expect(page.locator('#bookings')).toContainText('林先生',{timeout:20000});
 await expect(page.locator('#bookings')).toContainText('10技師');
 await expect(page.locator('#bookings')).toContainText('身體60');
 expect(calls.filter(x=>x==='frontdesk.bookings').length).toBeGreaterThan(1);
 approved=false;revision++;
 await expect(page.locator('#status')).toContainText('已撤銷櫃檯權限',{timeout:12000});
 await expect(page.locator('.frontdesk-card')).toHaveCount(0);
 const after=calls.filter(x=>x==='frontdesk.sync.status').length;
 await page.waitForTimeout(3400);
 expect(calls.filter(x=>x==='frontdesk.sync.status').length).toBe(after);
});

for(const width of [390,1280])test('FRONTDESK_REJECTION_MODAL_'+width+' — on-site reason reveals direct total duration and fixed original date',async({page})=>{
 await page.setViewportSize({width,height:880});await page.emulateMedia({colorScheme:width===390?'dark':'light'});
 const bookingId='10000000-0000-4000-8000-000000000011';
 let state='pending';const calls=[];
 const custom=width===390;
 const conflictCadence=custom?{startStep:6,durationMin:30,durationMax:90,durationStep:2}:null;
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{}};'}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const body=route.request().postDataJSON();calls.push(body);let data;
  if(body.action==='frontdesk.public')data={name:'QA商家',frontdesk:{enabled:true,liffId:'2010999999-desk',pageTitle:'QA 櫃檯',conflictStartMin:600,conflictStartMax:720,conflictDurationMin:30,conflictDurationMax:180}};
  else if(body.action==='frontdesk.bootstrap')data={staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review'}};
  else if(body.action==='frontdesk.bookings')data={conflictCadence,bookings:state==='pending'?[{id:bookingId,status:'pending',updatedAt:'2026-11-20T10:00:00.000Z',bookingDate:'2026-12-12',startTime:'11:00',endTime:'12:00',totalDurationMinutes:60,name:'QA先生',phone:'0900111222',services:[]}]:[]};
  else if(body.action==='frontdesk.sync.status')data={revision:'1'};
  else if(body.action==='frontdesk.booking.reject-phone'){state='rejected';data={booking:{status:'rejected'},phoneBookingStatus:'confirmed',phoneBookingId:'10000000-0000-4000-8000-000000000014'};}
  else if(body.action==='frontdesk.history')data={items:[{actionAt:'2026-12-12T03:30:00Z',
    booking:{id:bookingId,status:'rejected',bookingDate:'2026-12-12',startTime:'11:00',endTime:'12:00',totalDurationMinutes:60,name:'QA先生',phone:'0900111222',partySize:1},
    phoneBooking:{id:'10000000-0000-4000-8000-000000000014',status:'confirmed',bookingDate:'2026-12-12',startTime:'11:00',endTime:'12:30',totalDurationMinutes:90}},
   {actionAt:'2026-12-12T03:45:00Z',booking:{id:'10000000-0000-4000-8000-000000000012',status:'rejected',name:'其他訂單不可顯示',phone:'0900999888'},phoneBooking:{id:'10000000-0000-4000-8000-000000000015',status:'confirmed',totalDurationMinutes:60}}]};
  else throw Error('Unexpected frontdesk action '+body.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await page.getByRole('button',{name:'拒絕預約',exact:true}).click();
 await expect(page.locator('#businessName')).toHaveText('QA 櫃檯');
 await expect(page).toHaveTitle('QA 櫃檯｜櫃檯工作台');
 const modal=page.locator('[role=dialog]'),phone=modal.locator('[data-phone-registration]');
 await expect(modal).toBeVisible();await expect(phone).toBeHidden();
 // The color must be evaluated on the actual rendered field, not card decoration.
 const readableControl=async locator=>{
  const ratio=await locator.evaluate(el=>{
   const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);
   const lum=s=>rgb(s).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
   const css=getComputedStyle(el),a=lum(css.borderTopColor),b=lum(css.backgroundColor);
   return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
  });
  expect(ratio).toBeGreaterThanOrEqual(3);
 };
 const reasonPicker=modal.locator('[aria-label="選擇拒絕預約原因"]');
 await readableControl(reasonPicker);
 await reasonPicker.focus();
 await page.keyboard.press('Tab');
 await page.keyboard.press('Shift+Tab');
 await expect(reasonPicker).toBeFocused();
 await expect(reasonPicker).toHaveCSS('outline-style','solid');

 await expect(modal.getByRole('button',{name:'確認拒絕預約'})).toBeDisabled();
 await modal.locator('[aria-label="選擇拒絕預約原因"]').selectOption('technician_leave');
 await expect(phone).toBeHidden();
 expect(calls.filter(x=>x.action==='frontdesk.phone.catalog')).toHaveLength(0);
 await modal.getByRole('button',{name:'取消',exact:true}).click();
 await expect(modal).toHaveCount(0);
 await page.getByRole('button',{name:'拒絕預約',exact:true}).click();
 await modal.locator('[aria-label="選擇拒絕預約原因"]').selectOption('unrecorded_phone_booking');
 await expect(phone).toBeVisible();
 await expect(phone.locator('.frontdesk-phone-date')).toContainText('2026-12-12');
  await expect(phone).toContainText('無須等待管理員審核');
 await expect(modal.locator('.frontdesk-original-booking').getByText('狀態：待確認',{exact:true})).toBeVisible();
 await expect(modal.locator('.frontdesk-original-booking')).toContainText('原預約時間：11:00 – 12:00');
 await expect(modal.locator('.frontdesk-original-booking')).toContainText('原預約總時長：60 分鐘');
 await expect(phone.locator('input[type="date"]')).toHaveCount(0);
 await expect(phone.locator('.frontdesk-phone-service-option')).toHaveCount(0);
 const duration=phone.getByRole('combobox',{name:'衝突預約總時長'});
 await expect(duration).toHaveValue('60');
 await readableControl(duration);
 await expect(duration.locator('option')).toHaveCount(custom?31:143);
 await expect(duration.locator('option[value="0"]')).toHaveCount(0);
 await expect(duration.locator('option[value="1430"]')).toHaveCount(custom?0:1);
 if(custom) expect(await duration.locator('option').evaluateAll(nodes=>nodes.map(n=>Number(n.value))))
  .toEqual(Array.from({length:31},(_,i)=>30+2*i));
 await duration.selectOption('90');
 await expect(modal.getByRole('button',{name:'確認拒絕並登記現場預約'})).toBeEnabled();
 const time=phone.getByRole('combobox',{name:'衝突預約時間'});
 await expect(time).toHaveValue('11:00');
 await readableControl(time);
 await expect(time.locator('option')).toHaveCount(custom?11:7);
 expect(await time.locator('option').evaluateAll(nodes=>nodes.map(n=>n.value)))
   .toEqual(custom?['11:00','11:06','11:12','11:18','11:24','11:30','11:36','11:42','11:48','11:54','12:00']
    :['11:00','11:10','11:20','11:30','11:40','11:50','12:00']);
 await expect(time.locator('option[value="10:50"]')).toHaveCount(0);
 await expect(time.locator('option[value="12:10"]')).toHaveCount(0);
 // AC-WALKIN-WINDOW-001/003: original closing boundary counts as conflict.
 await time.selectOption('12:00');
 await expect(modal.getByRole('button',{name:'確認拒絕並登記現場預約'})).toBeEnabled();
 await expect(modal.locator('.frontdesk-phone-message')).toBeEmpty();
 // Simulate an out-of-range clock value without adding an allowed <option>.
 await time.evaluate(select=>{select.value='12:10';select.dispatchEvent(new Event('change',{bubbles:true}));});
 await expect(modal.getByRole('button',{name:'確認拒絕並登記現場預約'})).toBeDisabled();
 expect(calls.filter(x=>x.action==='frontdesk.booking.reject-phone')).toHaveLength(0);
 // Restore the original closing boundary. A forged or empty time cannot submit.
 await time.selectOption('11:30');
 await expect(modal.getByRole('button',{name:'確認拒絕並登記現場預約'})).toBeEnabled();
 await expect(modal.locator('.frontdesk-phone-message')).toBeEmpty();
 await time.selectOption('11:00');
 await expect(phone).toContainText('開始時間只顯示原預約區間內符合設定間隔的選項');
 const box=await modal.evaluate(el=>({width:el.getBoundingClientRect().width,viewport:innerWidth,modalBackground:getComputedStyle(el).backgroundColor}));
 expect(box.width).toBeLessThanOrEqual(box.viewport);
 page.once('dialog',dialog=>{expect(dialog.message()).toContain('現場預約');return dialog.dismiss();});
  await modal.getByRole('button',{name:'確認拒絕並登記現場預約'}).click();
  expect(calls.filter(x=>x.action==='frontdesk.booking.reject-phone')).toHaveLength(0);
  page.once('dialog',dialog=>dialog.accept());
  await modal.getByRole('button',{name:'確認拒絕並登記現場預約'}).click();
 await expect(page.locator('#status')).toContainText('已登記並直接確認');
  await expect(page.locator('#status')).not.toContainText('等待管理員確認');
 const paired=calls.filter(x=>x.action==='frontdesk.booking.reject-phone');
 expect(paired).toHaveLength(1);
 expect(paired[0]).toMatchObject({bookingId,startTime:'11:00',rejectionReason:'unrecorded_phone_booking',totalDurationMinutes:90});
 expect(Object.hasOwn(paired[0],'items')).toBe(false);
 expect(calls.filter(x=>x.action==='frontdesk.phone.catalog')).toHaveLength(0);
 expect(Object.hasOwn(paired[0],'bookingDate')).toBe(false);
 expect(calls.filter(x=>x.action==='frontdesk.phone.create')).toHaveLength(0);
 await expect(page.getByRole('heading',{name:'現場預約處理紀錄',exact:true})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'查看／更新紀錄'})).toHaveCount(0);
 await expect(page.locator('.frontdesk-history-pair')).toHaveCount(0);
 expect(calls.filter(x=>x.action==='frontdesk.history')).toHaveLength(0);
 await page.getByRole('button',{name:'重新整理',exact:true}).click();
 await expect(page.locator('#status')).toContainText('已更新櫃檯人員資格與預約權限');
 expect(calls.filter(x=>x.action==='frontdesk.history')).toHaveLength(0);
 await page.goto(base+'/frontdesk/?business=shop-a&bookingId='+bookingId);
 await expect(page.locator('#frontdeskHistoryHeading')).toHaveText('本筆預約處理紀錄');
 await page.getByRole('button',{name:'查看／更新紀錄'}).click();
 await expect(page.locator('.frontdesk-history-pair')).toHaveCount(1);
 await expect(page.locator('#frontdeskConflictHistory')).toContainText('QA先生');
 await expect(page.locator('#frontdeskConflictHistory')).not.toContainText('其他訂單不可顯示');
 await expect(page.locator('#frontdeskConflictHistory')).not.toContainText('0900999888');
 expect(calls.filter(x=>x.action==='frontdesk.history').at(-1).bookingId).toBe(bookingId);
 await page.reload();
 await page.getByRole('button',{name:'查看／更新紀錄'}).click();
 await expect(page.locator('.frontdesk-history-pair')).toHaveCount(1);
 await expect(page.locator('#frontdeskConflictHistory')).toContainText('櫃檯新增的衝突預約');
 expect(calls.filter(x=>x.action==='frontdesk.history').at(-1).bookingId).toBe(bookingId);
});

for(const width of [390,1280])test('FRONTDESK_SETTINGS_HISTORY_'+width+' — standalone manager reads scoped confirm and reject histories in real Chromium',async({page},info)=>{
 await page.setViewportSize({width,height:900});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
  contentType:'text/javascript',
  body:'window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>"synthetic-manager",login:()=>{},logout:()=>{}};'
 }));
 const calls=[];
 await page.route('https://fixture.supabase.co/**',route=>{
  const body=route.request().postDataJSON();
  calls.push(body);
  expect(body.business).toBe('shop-a');
  expect(body.idToken).toBe('synthetic-manager');
  const confirmed=body.status==='confirmed';
  let data;
  if(body.action==='platform.frontdesk.access')
   data={application:{status:'approved'},tenant:{name:'測試商家',slug:'shop-a',status:'active',
     expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:true}}};
  else if(body.action==='platform.frontdesk.get')
   data={version:1,frontdesk:{enabled:true,loginChannelId:'2010999999',
     liffId:'2010999999-desk',messagingChannelId:'2010888888'},staff:[]};
  else if(body.action==='platform.frontdesk.history.list')
   data={status:body.status,items:[{
    eventId:confirmed?1:2,bookingId:'10000000-0000-4000-8000-000000000009',
    actionAt:'2026-11-20T01:30:00Z',actorName:'櫃檯甲',rejectionReason:confirmed?null:'unrecorded_phone_booking',
    currentStatus:confirmed?'confirmed':'rejected',booking:{
     bookingDate:'2026-11-20',startTime:'09:30',endTime:'10:30',
     name:'測試會員',phone:'+886900000000',partySize:1,
     participants:[{position:1,technician:'10技師',note:'請加強肩頸',
       services:[{title:'身體60',quantity:1}]}]
    },phoneBooking:confirmed?null:{
     bookingDate:'2026-11-20',startTime:'10:30',endTime:'11:30',
     name:'櫃檯人員',phone:'',partySize:1,services:[{title:'身體60',quantity:1}]
    }
   }]};
  else throw Error('Unexpected action '+body.action);
  return route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 const section=page.locator('#frontdeskSettingsRoot');
 await expect(section.getByRole('tab')).toHaveCount(4);
 await expect(section.getByRole('tab',{name:'LINE 設定'})).toHaveAttribute('aria-selected','true');
 // AC-FD-LAYOUT-001/002: both panels must occupy the same stable grid track.
 // Real Chromium geometry catches <details> internal content-box regressions
 // that JSDOM cannot model. Repeat in light/dark and mobile/desktop.
 const layout=selector=>section.evaluate((root,name)=>{
  const rect=element=>{
   const r=element.getBoundingClientRect();
   return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width};
  };
  const body=root.querySelector('.frontdesk-settings-body');
  return {grid:getComputedStyle(body).display,nav:rect(root.querySelector('.frontdesk-settings-tabs')),
   panel:rect(root.querySelector(name)),body:rect(body),pageWidth:document.documentElement.scrollWidth,
   windowWidth:innerWidth};
 },selector);
 const assertLayout=async selector=>{
  const m=await layout(selector);
  expect(m.grid).toBe('grid');
  expect(Math.abs(m.panel.left-m.nav.left)).toBeLessThanOrEqual(2);
  expect(Math.abs(m.panel.right-m.nav.right)).toBeLessThanOrEqual(2);
  expect(m.panel.top).toBeGreaterThanOrEqual(m.nav.bottom-1);
  expect(m.pageWidth).toBeLessThanOrEqual(m.windowWidth+1);
  return m;
 };
 const original=await assertLayout('#frontdesk-line-panel');
 expect(calls.filter(x=>x.action==='platform.frontdesk.history.list')).toHaveLength(0);
 await section.getByRole('tab',{name:'確認預約'}).click();
 await expect(section.locator('.frontdesk-history-card')).toHaveCount(1);
 await expect(section.locator('.frontdesk-history-card')).toContainText('櫃檯甲');
 await expect(section.locator('.frontdesk-history-card')).toContainText('身體60');
 await expect(section.locator('.frontdesk-history-card')).toContainText('請加強肩頸');
 const confirmedLayout=await assertLayout('#frontdesk-history-panel');
 expect(Math.abs(confirmedLayout.nav.left-original.nav.left)).toBeLessThanOrEqual(2);
 expect(Math.abs(confirmedLayout.nav.width-original.nav.width)).toBeLessThanOrEqual(2);
 await section.getByRole('tab',{name:'拒絕預約'}).click();
 await expect(section.locator('.frontdesk-history-card')).toContainText('該時段已被現場人員預約但未登記');
 await expect(section.locator('.frontdesk-history-card')).toContainText('後續登記的現場／電話預約');
 await expect(section.locator('.frontdesk-history-card')).toContainText('櫃檯人員');
 await assertLayout('#frontdesk-history-panel');
 await section.getByRole('tab',{name:'LINE 設定'}).click();
 await expect(section.locator('[name="loginChannelId"]')).toBeVisible();
 await expect(section.locator('.frontdesk-history-card')).toBeHidden();
 const restored=await assertLayout('#frontdesk-line-panel');
 expect(Math.abs(restored.nav.width-original.nav.width)).toBeLessThanOrEqual(2);
 expect(Math.abs(restored.panel.left-original.panel.left)).toBeLessThanOrEqual(2);
 expect(Math.abs(restored.panel.width-original.panel.width)).toBeLessThanOrEqual(2);
 await page.evaluate(()=>window.LumenTheme.set('dark'));
 await assertLayout('#frontdesk-line-panel');
 await section.getByRole('tab',{name:'確認預約'}).click();
 await expect(section.locator('.frontdesk-history-card')).toHaveCount(1);
 await assertLayout('#frontdesk-history-panel');
 await page.evaluate(()=>window.LumenTheme.set('light'));
 await assertLayout('#frontdesk-history-panel');
 await section.getByRole('tab',{name:'LINE 設定'}).click();
 await assertLayout('#frontdesk-line-panel');
 expect(calls.filter(x=>x.action==='platform.frontdesk.history.list').map(x=>x.status)).toEqual(['confirmed','rejected','confirmed']);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 expect(errors).toEqual([]);
 await info.attach('frontdesk-history-tabs-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});

test('FRONTDESK_POLICY_SETTINGS — title-only stays compatible and the two conflict grids save independently',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const settings={enabled:true,loginChannelId:'2010999999',liffId:'2010999999-desk',messagingChannelId:'2010888888'};
  window.frontdeskPolicyWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.preferences.save'){
    window.frontdeskPolicyWrites.push({action,body});
    Object.assign(settings,body.preferences);
    return {frontdesk:{...settings},version:2,staff:[]};
   }
   if(action!=='platform.frontdesk.get')throw Error('Unexpected preferences action: '+action);
   return {frontdesk:{...settings},version:1,staff:[]};
  }});
 });
 await page.locator('summary').click();
 const form=page.locator('form.frontdesk-preferences-form');
 await expect(form).toBeVisible();
 for(const key of ['conflictStartMin','conflictStartMax','conflictDurationMin','conflictDurationMax']){
  await expect(form.locator('[name='+key+']')).toHaveCount(0);
 }
 await expect(form).toContainText('開始時間仍須在原預約範圍內');
 await form.locator('[name=pageTitle]').fill('獨立櫃檯抬頭');
 await form.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
 await expect(page.locator('[role=status]')).toContainText('已儲存');
 const writes=await page.evaluate(()=>window.frontdeskPolicyWrites);
 expect(writes).toHaveLength(1);
 expect(writes[0].action).toBe('platform.frontdesk.preferences.save');
 expect(writes[0].body.preferences).toEqual({pageTitle:'獨立櫃檯抬頭'});
 expect(Object.hasOwn(writes[0].body,'channelAccessToken')).toBe(false);
 await form.locator('[name=startStep]').fill('7');
 await form.locator('[name=durationMin]').fill('30');
 await form.locator('[name=durationMax]').fill('29');
 await form.locator('[name=durationStep]').fill('2');
 await form.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
 await expect(page.locator('[role=status]')).toContainText('最長服務時長不得短於最短服務時長');
 expect(await page.evaluate(()=>window.frontdeskPolicyWrites.length)).toBe(1);
 await form.locator('[name=durationMax]').fill('90');
 await form.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
 await expect(page.locator('[role=status]')).toContainText('已儲存');
 expect((await page.evaluate(()=>window.frontdeskPolicyWrites))[1].body.preferences).toEqual({
  pageTitle:'獨立櫃檯抬頭',conflictCadence:{startStep:7,durationMin:30,durationMax:90,durationStep:2}
 });
 const redirect=form.getByLabel('未核准時導向網址');
 await expect(redirect).toHaveValue('');
 await redirect.fill('https://help.example.test/pending');
 await form.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
 await expect(page.locator('[role=status]')).toContainText('已儲存');
 expect((await page.evaluate(()=>window.frontdeskPolicyWrites))[2].body.preferences).toEqual({
  pageTitle:'獨立櫃檯抬頭',pendingRedirectUrl:'https://help.example.test/pending'
 });
 await redirect.clear();
 await form.getByRole('button',{name:'儲存櫃檯抬頭與衝突時間',exact:true}).click();
 await expect(page.locator('[role=status]')).toContainText('已儲存');
 expect((await page.evaluate(()=>window.frontdeskPolicyWrites))[3].body.preferences).toEqual({
  pageTitle:'獨立櫃檯抬頭',pendingRedirectUrl:''
 });
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('FRONTDESK_ADMIN_REJECTION_LINE_DEEPLINK — automatic scoped before/after display with no other booking',async({page})=>{
 const bookingId='10000000-0000-4000-8000-000000000022',seen=[];
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
  contentType:'text/javascript',
  body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{}};'
 }));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const body=route.request().postDataJSON();seen.push(body);let data;
  if(body.action==='frontdesk.public')data={name:'QA商家',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(body.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review'}};
  else if(body.action==='frontdesk.bookings')data={bookings:[]};
  else if(body.action==='frontdesk.sync.status')data={revision:'1'};
  else if(body.action==='frontdesk.history')data={items:[
   {actorRole:'admin',actionAt:'2026-11-22T09:00:00Z',
    booking:{id:bookingId,status:'rejected',bookingDate:'2026-12-12',startTime:'09:00',endTime:'10:10',totalDurationMinutes:70,name:'甲先生',phone:'0900111222'},
    phoneBooking:{id:'10000000-0000-4000-8000-000000000024',status:'confirmed',bookingDate:'2026-12-12',startTime:'10:10',endTime:'11:40',totalDurationMinutes:90}},
   {actorRole:'admin',actionAt:'2026-11-22T09:01:00Z',
    booking:{id:'10000000-0000-4000-8000-000000000023',status:'rejected',name:'不相關會員',phone:'0900999888'},
    phoneBooking:{id:'10000000-0000-4000-8000-000000000025',status:'confirmed',totalDurationMinutes:30}}
  ]};
  else throw Error('Unexpected action: '+body.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a&bookingId='+bookingId);
 const section=page.locator('#frontdeskConflictHistory');
 await expect(section).toBeVisible();
 await expect(section.locator('.frontdesk-history-pair')).toHaveCount(1);
 await expect(section).toContainText('管理端拒絕預約');
 await expect(section).toContainText('原預約資料');
 await expect(section).toContainText('管理端修改後的預約資料');
 await expect(section).toContainText('預約來源：管理端');
 await expect(section).toContainText('預約時間：09:00 – 10:10');
 await expect(section).toContainText('預約時間：10:10 – 11:40');
 await expect(section).toContainText('總時長：90 分鐘');
 await expect(section).toContainText('0900111222');
 await expect(section).not.toContainText('不相關會員');
 await expect(section).not.toContainText('0900999888');
 expect(seen.filter(x=>x.action==='frontdesk.history')).toHaveLength(1);
 expect(seen.find(x=>x.action==='frontdesk.history').bookingId).toBe(bookingId);
});


test('FRONTDESK_REJECTION_SETTINGS_LEGACY — no editor on older server contracts', async({page})=>{
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',
   request:async(action)=>{
    if(action==='platform.frontdesk.history.list')return {items:[]};
    if(action!=='platform.frontdesk.get')throw Error('unexpected action '+action);
    return {version:1,frontdesk:{},staff:[]};
   }});
 });
 await page.locator('summary').click();
 await expect(page.locator('form.frontdesk-preferences-form')).toBeVisible();
 await expect(page.locator('[data-frontdesk-rejection-settings]')).toHaveCount(0);
 await expect(page.getByRole('tab',{name:'拒絕預約設定'})).toHaveCount(0);
 await page.getByRole('tab',{name:'LINE 設定'}).focus();
 await page.keyboard.press('ArrowRight');
 await expect(page.getByRole('tab',{name:'櫃檯人員申請與權限'})).toHaveAttribute('aria-selected','true');
 await page.keyboard.press('ArrowRight');
 await expect(page.getByRole('tab',{name:'確認預約'})).toHaveAttribute('aria-selected','true');
});

for(const width of [390,1280])test('FRONTDESK_REJECTION_SETTINGS_EDITOR_'+width+' — accessible, responsive editor, ordering and frozen replay', async({page},info)=>{
 await page.setViewportSize({width,height:900});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/theme.css">'+
  '<link rel="stylesheet" href="'+base+'/frontdesk/styles.css">'+
  '<link rel="stylesheet" href="'+base+'/admin/frontdesk-settings/frontdesk-settings-page.css">'+
  '<main id="root" class="frontdesk-shell frontdesk-settings-standalone"></main>');
 await page.evaluate(()=>{document.documentElement.dataset.frontdeskPage='true';});
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  window.rejectionWrites=[];
  let version=7;
  let rejectionSettings={dropdownTitle:'請選擇拒絕原因',reasons:[
   {id:'technician_leave',label:'技師休假',memberDescription:'請另約時間',enabled:true,requiresConflictTime:false},
   {id:'unrecorded_phone_booking',label:'現場預約',memberDescription:'時段已滿',enabled:true,requiresConflictTime:true}
  ],modification:{dropdownTitle:'請選擇拒絕修改原因',reasons:[
   {id:'custom_00000000-0000-4000-8000-000000000001',label:'修改後時段無法安排',memberDescription:'請重新選擇時間',enabled:true,requiresConflictTime:false,hasVacationTechnicians:false}
  ]}};
  const result=()=>({version,frontdesk:{rejectionSettings:structuredClone(rejectionSettings)},staff:[]});
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',
   request:async(action,body)=>{
    if(action==='platform.frontdesk.history.list')return {items:[]};
    if(action==='platform.frontdesk.get')return result();
    if(action!=='platform.frontdesk.rejection-settings.save')throw Error('unexpected action '+action);
    window.rejectionWrites.push(structuredClone(body));
    if(window.rejectionWrites.length===1){
     rejectionSettings=structuredClone(body.rejectionSettings);version++;
     throw Object.assign(Error('無法確認結果'),{uncertain:true});
    }
    rejectionSettings=structuredClone(body.rejectionSettings);version++;
    return result();
   }});
 });
 await page.locator('summary').click();
 const form=page.locator('[data-frontdesk-rejection-settings]');
 const rejectionTab=page.getByRole('tab',{name:'拒絕預約設定'});
 await expect(rejectionTab).toBeVisible();
 const settingsNav=page.getByRole('tablist',{name:'櫃檯設定分類'});
 const dimensions=await settingsNav.evaluate(el=>({x:getComputedStyle(el).overflowX,wrap:getComputedStyle(el).flexWrap,max:el.scrollWidth-el.clientWidth}));
 if(width===390){
  expect(dimensions).toMatchObject({x:'auto',wrap:'nowrap'});
  expect(dimensions.max).toBeGreaterThan(0);
  await settingsNav.evaluate(el=>el.scrollTo({left:el.scrollWidth,behavior:'instant'}));
  await expect.poll(()=>settingsNav.evaluate(el=>Math.round(el.scrollLeft))).toBe(dimensions.max);
  const last=settingsNav.getByRole('tab',{name:'拒絕預約',exact:true});
  await last.click();
  await expect(last).toHaveAttribute('aria-selected','true');
 }else expect(dimensions).toMatchObject({x:'visible',wrap:'wrap',max:0});

 await expect(form).toBeHidden();
 await rejectionTab.click();
 await expect(rejectionTab).toHaveAttribute('aria-selected','true');
 await expect(form).toBeVisible();
 await expect(page.locator('#frontdesk-line-panel')).toBeHidden();
 const ordinaryTab=form.getByRole('tab',{name:'拒絕預約原因'});
 const modificationTab=form.getByRole('tab',{name:'拒絕修改原因'});
 const ordinaryPanel=form.locator('[data-frontdesk-reason-category="ordinary"]');
 const modificationPanel=form.locator('[data-frontdesk-reason-category="modification"]');
 await expect(ordinaryTab).toHaveAttribute('aria-selected','true');
 await expect(ordinaryPanel).toBeVisible();
 await expect(modificationPanel).toBeHidden();
 await ordinaryTab.focus();
 await page.keyboard.press('ArrowRight');
 await expect(modificationTab).toHaveAttribute('aria-selected','true');
 await expect(modificationPanel).toBeVisible();
 await expect(ordinaryPanel).toBeHidden();
 await modificationPanel.locator('[name^="modification-label-"]').fill('修改後時段已滿');
 await ordinaryTab.click();
 await expect(ordinaryPanel).toBeVisible();
 await expect(modificationPanel).toBeHidden();
 await form.locator('[name=rejectionDropdownTitle]').fill('請選擇本店原因');
 await form.getByRole('button',{name:'新增拒絕原因'}).click();
 const rows=ordinaryPanel.locator('fieldset');
 await expect(rows).toHaveCount(3);
 await rows.nth(2).locator('input[type=text]').fill('設備維護');
 await rows.nth(2).locator('textarea').fill('設備維護，請重新預約。');
 await rows.nth(2).getByLabel('需要設定衝突時間並登記現場預約').check();
 await rows.nth(2).getByLabel('有休假技師（櫃檯端可勾選已設定的技師）').check();
 await expect(rows.nth(2).locator('.frontdesk-rejection-preview')).toContainText('目前預約時間：{預約日期} {開始時間}，{勾選的技師} 技師休假。');
 expect(await rows.nth(2).locator('.frontdesk-rejection-toggles label').allTextContents())
  .toEqual(['需要設定衝突時間並登記現場預約','有休假技師（櫃檯端可勾選已設定的技師）']);
 await rows.nth(2).getByRole('button',{name:'原因 3 上移'}).click();
 await expect(rows.nth(1).locator('input[type=text]')).toHaveValue('設備維護');
 page.on('dialog',dialog=>dialog.accept());
 await rows.nth(2).getByRole('button',{name:'移除原因 3：現場預約'}).click();
 await expect(rows).toHaveCount(2);
 await expect(form.getByLabel('啟用此拒絕原因')).toHaveCount(0);
 await form.getByRole('button',{name:'儲存兩類拒絕原因設定'}).click();
 await expect(form.getByRole('button',{name:'重試相同儲存操作'})).toBeEnabled();
 await expect(form.locator('textarea').first()).toBeDisabled();
 await form.getByRole('button',{name:'重試相同儲存操作'}).click();
 await expect(page.locator('.frontdesk-settings-body > [role=status]')).toContainText('拒絕預約與拒絕修改原因已一起儲存');
 const writes=await page.evaluate(()=>window.rejectionWrites);
 expect(writes).toHaveLength(2);
 expect(writes[0]).toEqual(writes[1]);
 expect(writes[0].expectedVersion).toBe(7);
 expect(writes[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
 expect(writes[0].rejectionSettings.dropdownTitle).toBe('請選擇本店原因');
 expect(writes[0].rejectionSettings.reasons[1]).toMatchObject({label:'設備維護',memberDescription:'設備維護，請重新預約。',enabled:true,requiresConflictTime:true,hasVacationTechnicians:true});
 expect(writes[0].rejectionSettings.reasons[1].id).toMatch(/^custom_[0-9a-f-]{36}$/);
 expect(writes[0].rejectionSettings.reasons).toHaveLength(2);
 expect(writes[0].rejectionSettings.reasons.every(row=>row.enabled===true)).toBe(true);
 expect(writes[0].rejectionSettings.modification.reasons[0].label).toBe('修改後時段已滿');
 expect(writes[0].rejectionSettings.reasons.find(row=>row.id==='unrecorded_phone_booking')).toBeUndefined();
 await expect(form.locator('[name=rejectionDropdownTitle]')).toHaveValue('請選擇本店原因');
 await expect(form.locator('.frontdesk-rejection-preview').nth(1)).toContainText('目前預約時間：{預約日期} {開始時間}，{勾選的技師} 技師休假。');
 await expect(form.locator('.frontdesk-rejection-preview').nth(1)).not.toContainText('設備維護，請重新預約。');
 await page.getByRole('tab',{name:'LINE 設定'}).click();
 await expect(form).toBeHidden();
 await page.getByRole('tab',{name:'拒絕預約設定'}).click();
 await expect(form).toBeVisible();
 await modificationTab.click();
 await expect(modificationPanel.locator('[name^="modification-label-"]')).toHaveValue('修改後時段已滿');
 await ordinaryTab.click();
 await expect(rows.nth(1).locator('textarea')).toHaveValue('設備維護，請重新預約。');
 await rows.nth(1).getByRole('button',{name:'移除原因 2：設備維護'}).click();
 await rows.nth(0).getByRole('button',{name:'移除原因 1：技師休假'}).click();
 await expect(rows).toHaveCount(0);
 await expect(form).toContainText('目前沒有拒絕原因');
 await form.getByRole('button',{name:'儲存兩類拒絕原因設定'}).click();
 await expect.poll(async()=>page.evaluate(()=>window.rejectionWrites.length)).toBe(3);
 expect((await page.evaluate(()=>window.rejectionWrites[2])).rejectionSettings.reasons).toEqual([]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await expect(form.getByRole('button',{name:'儲存兩類拒絕原因設定'})).toBeVisible();
 await info.attach('frontdesk-rejection-settings-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});

for (const width of [390,1280]) {
 test('AC-FD-NOTIFY browser: delegated staff can pause and resume LINE messages without losing review '+width,async({page})=>{
  await page.setViewportSize({width,height:880});
  let receive=true,delegated=false;
  const calls=[];
  let releaseRead;
  const delayedRead=new Promise(resolve=>{releaseRead=resolve;});
  let holdBookings=false;
  await page.route('https://static.line-scdn.net/**',route=>route.fulfill({
   contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff",login:()=>{},logout:()=>{}};'
  }));
  await page.route('https://fixture.supabase.co/**',async route=>{
   const body=route.request().postDataJSON();calls.push(body);let data;
   if(body.action==='frontdesk.public')data={name:'測試櫃檯',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
   else if(body.action==='frontdesk.bootstrap')data={staff:{displayName:'授權櫃檯',status:'approved',permissionMode:'review',receiveNotifications:receive,allowNotificationToggle:delegated}};
   else if(body.action==='frontdesk.bookings'){if(holdBookings)await delayedRead;data={bookings:[]};}
   else if(body.action==='frontdesk.sync.status')data={revision:'1'};
   else if(body.action==='frontdesk.notifications.set') {
    if(!delegated) return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({ok:false,error:{code:'FRONTDESK_NOTIFICATION_CONTROL_DENIED',message:'未獲授權'}})});
    receive=body.enabled;data={staff:{receiveNotifications:receive}};
   } else throw Error('Unexpected action '+body.action);
   await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
  });
  await page.goto(base+'/frontdesk/?business=shop-a');
  await expect(page.locator('input[name=receiveNotifications]')).toHaveCount(0);
  await expect(page.locator('#account')).toContainText('管理員管理');
  const refresh=page.getByRole('button',{name:'重新整理'});
  await expect(refresh).toBeEnabled();
  delegated=true;holdBookings=true;
  await refresh.click();
  const toggle=page.locator('input[name=receiveNotifications]');
  await expect(toggle).toBeChecked();
  await expect(page.locator('#account')).toContainText('接收中');
  const save=page.locator('.frontdesk-notification-preference button[type=submit]');
  try{await expect(save).toBeDisabled({timeout:1000});}
  finally{holdBookings=false;releaseRead();}
  await expect(save).toBeEnabled();
  await toggle.uncheck();
  await save.click();
  await expect(page.locator('#account')).toContainText('已暫停');
  await expect(page.locator('.frontdesk-notification-preference input')).not.toBeChecked();
  expect(calls.filter(x=>x.action==='frontdesk.notifications.set')).toHaveLength(1);
  expect(calls.find(x=>x.action==='frontdesk.notifications.set').enabled).toBe(false);
  await expect(page.locator('.frontdesk-toolbar')).toBeVisible();
  await expect(save).toBeEnabled();
  await toggle.check();
  await save.click();
  await expect(page.locator('.frontdesk-notification-preference input')).toBeChecked();
  expect(calls.filter(x=>x.action==='frontdesk.notifications.set').map(x=>x.enabled)).toEqual([false,true]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 });
}
test('AC-FD-NOTIFY browser: merchant grants per-person self-service without changing review permission',async({page})=>{
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const people=[{id:'a',displayName:'櫃檯 A',status:'approved',permissionMode:'notify_only',version:1,allowNotificationToggle:false,receiveNotifications:true}];
  window.notifyAdminWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.staff.batch'){
    window.notifyAdminWrites.push(body);
    Object.assign(people[0],{allowNotificationToggle:body.updates[0].allowNotificationToggle,permissionMode:body.updates[0].permissionMode,version:2});
   }
   return {version:1,frontdesk:{},staff:people};
  }});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const person=page.locator('.frontdesk-person').first();
 await expect(person.locator('input[name=allowNotificationToggle]')).not.toBeChecked();
 await person.locator('input[name=allowNotificationToggle]').check();
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect(person.locator('input[name=allowNotificationToggle]')).toBeChecked();
 const writes=await page.evaluate(()=>window.notifyAdminWrites);
 expect(writes).toHaveLength(1);
 expect(writes[0].updates[0].allowNotificationToggle).toBe(true);
 expect(writes[0].updates[0].permissionMode).toBe('notify_only');
});

for(const width of [390,1280])test('AC-FD-BATCH browser: staff-only tab retains edits, batch excludes untouched pending and saves once '+width,async({page})=>{
 await page.setViewportSize({width,height:880});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const people=[
   {id:'a',displayName:'待審櫃檯',status:'pending',permissionMode:'notify_only',version:1,allowNotificationToggle:false},
   {id:'b',displayName:'已核准甲',status:'approved',permissionMode:'notify_only',version:2,allowNotificationToggle:false},
   {id:'c',displayName:'已核准乙',status:'approved',permissionMode:'review',version:3,allowNotificationToggle:false}
  ];
  window.bulkStaffWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.staff.batch'){
    window.bulkStaffWrites.push(body);
    for(const update of body.updates)Object.assign(people.find(x=>x.id===update.staffId),{...update,version:update.expectedVersion+1});
   }
   return {version:8,frontdesk:{},staff:people};
  }});
 });
 await page.locator('summary').click();
 const tab=page.getByRole('tab',{name:'櫃檯人員申請與權限'});
 await tab.click();
 await expect(page.locator('#frontdesk-staff-panel')).toBeVisible();
 await expect(page.locator('#frontdesk-line-panel')).toBeHidden();
 const pending=page.locator('.frontdesk-person').filter({hasText:'待審櫃檯'});
 const b=page.locator('.frontdesk-person').filter({hasText:'已核准甲'});
 const c=page.locator('.frontdesk-person').filter({hasText:'已核准乙'});
 await expect(pending.locator('[name=staffStatus]')).toHaveValue('');
 await b.locator('[name=permissionMode]').selectOption('review');
 await c.locator('[name=allowNotificationToggle]').check();
 await expect(page.locator('.frontdesk-staff-draft-summary')).toContainText('2 位');
 await page.getByRole('tab',{name:'LINE 設定'}).click();
 await expect(page.locator('.frontdesk-approvals')).toBeHidden();
 await tab.click();
 await expect(b.locator('[name=permissionMode]')).toHaveValue('review');
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect(page.locator('.frontdesk-staff-draft-summary')).toContainText('目前沒有未儲存');
 let sent=await page.evaluate(()=>window.bulkStaffWrites);
 expect(sent).toHaveLength(1);
 expect(sent[0].updates.map(x=>x.staffId)).toEqual(['b','c']);
 expect(sent[0].expectedVersion).toBe(8);
 await expect(pending.locator('[name=staffStatus]')).toHaveValue('');
 await pending.locator('[name=allowNotificationToggle]').check();
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect(page.locator('.frontdesk-settings [role=status]').first()).toContainText('請先為要修改的待審核人員選擇審核結果');
 expect((await page.evaluate(()=>window.bulkStaffWrites)).length).toBe(1,'blank review cannot submit');
 await pending.locator('[name=staffStatus]').selectOption('rejected');
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 sent=await page.evaluate(()=>window.bulkStaffWrites);
 expect(sent).toHaveLength(2);
 expect(sent[1].updates).toHaveLength(1);
 expect(sent[1].updates[0].staffId).toBe('a');
 expect(sent[1].updates[0].status).toBe('rejected');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

// AC-003: the staff metrics have a native touch scroll independent of the tabs.
test.describe('frontdesk staff metrics touch',()=>{
 test.use({viewport:{width:390,height:850},hasTouch:true,isMobile:true,reducedMotion:'reduce'});
 test('swipe between 申請總數 and 通知暫停',async({page})=>{
  await page.goto(base+'/frontdesk/');
  await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="'+base+'/theme.css"><link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><link rel="stylesheet" href="'+base+'/admin/frontdesk-settings/frontdesk-settings-page.css"><main id="root"></main>');
  await page.evaluate(()=>{document.documentElement.dataset.frontdeskPage='true';document.documentElement.dataset.theme='dark';});
  await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
  await page.evaluate(()=>window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',
   request:async()=>({version:1,frontdesk:{enabled:true},staff:[]})}));
  await page.locator('summary').click();
  const staffTab=page.getByRole('tab',{name:'櫃檯人員申請與權限'});
  await staffTab.click();
  const row=page.locator('.frontdesk-staff-metrics');
  await expect(row.locator('span')).toHaveText(['申請總數','待審核','通知開啟','通知暫停']);
  expect(await row.evaluate(e=>e.scrollWidth-e.clientWidth)).toBeGreaterThan(0);
  await expect(page.locator('#frontdeskStaffMetricsHint')).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  const bounds=await row.boundingBox(), client=await page.context().newCDPSession(page);
  const left=bounds.x+20,right=bounds.x+bounds.width-20,y=Math.floor(bounds.y+bounds.height/2);
  async function swipe(from,to) {
   for(let step=0;step<=10;step++){
    const x=Math.floor(from+(to-from)*step/10);
    await client.send('Input.dispatchTouchEvent',{type:step===0?'touchStart':'touchMove',touchPoints:[{x,y}]});
   }
   await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  await swipe(right,left);
  await expect(row.locator('[data-state="paused"] span')).toBeInViewport({ratio:1});
  await expect.poll(()=>row.evaluate(e=>e.scrollLeft)).toBeGreaterThan(0);
  await swipe(left,right);
  await expect(row.locator('[data-state="total"] span')).toBeInViewport({ratio:1});
  await expect.poll(()=>row.evaluate(e=>e.scrollLeft)).toBe(0);
  await expect(staffTab).toHaveAttribute('aria-selected','true');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(391);
 });
});

for (const width of [390, 1280]) test('FRONTDESK_STAFF_NOTICE_UI_'+width+' — server-backed notice status, filter, and unsaved draft',async({page},info)=>{
 await page.setViewportSize({width,height:850});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/theme.css"><link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><link rel="stylesheet" href="'+base+'/admin/frontdesk-settings/frontdesk-settings-page.css"><main id="root"></main>');
 await page.evaluate(()=>{document.documentElement.dataset.frontdeskPage='true';document.documentElement.dataset.theme='dark';});
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const staff=[
   {id:'pending',displayName:'待審阿珍',status:'pending',permissionMode:'notify_only',receiveNotifications:true,version:1},
   {id:'enabled',displayName:'小美',status:'approved',permissionMode:'notify_only',receiveNotifications:true,allowNotificationToggle:false,version:2},
   {id:'paused',displayName:'阿惠',status:'approved',permissionMode:'review',receiveNotifications:false,allowNotificationToggle:true,version:3},
   {id:'suspended',displayName:'已停用人員',status:'suspended',permissionMode:'notify_only',receiveNotifications:false,version:4}
  ];
  let version=4;window.staffUiWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.staff.batch'){
    window.staffUiWrites.push(body);
    for(const update of body.updates)Object.assign(staff.find(s=>s.id===update.staffId),update);
    version++;
   }
   return {version,frontdesk:{enabled:true},staff:staff.map(s=>({...s}))};
  }});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const list=page.locator('.frontdesk-staff-list');
 await expect(list.locator('.frontdesk-person')).toHaveCount(4);
 if(width===1280){
  const row=page.locator('.frontdesk-staff-metrics');
  expect(await row.evaluate(e=>({display:getComputedStyle(e).display,scroll:e.scrollWidth-e.clientWidth}))).toEqual({display:'grid',scroll:0});
  await expect(page.locator('#frontdeskStaffMetricsHint')).toBeHidden();
 }
 await expect(page.locator('.frontdesk-staff-metric[data-state="pending"] strong')).toHaveText('1');
 await expect(page.locator('.frontdesk-staff-metric[data-state="enabled"] strong')).toHaveText('1');
 await expect(page.locator('.frontdesk-staff-metric[data-state="paused"] strong')).toHaveText('1');
 await expect(list.locator('[data-notification-state="enabled"] .frontdesk-notification-badge')).toHaveText('LINE 通知：已開啟');
 await expect(list.locator('[data-notification-state="paused"] .frontdesk-notification-badge')).toHaveText('LINE 通知：已暫停');
 await expect(list.locator('[data-staff-status="pending"] .frontdesk-notification-badge')).toHaveText('LINE 通知：無法接收');
 await expect(list.locator('[data-staff-status="suspended"] .frontdesk-notification-detail')).toContainText('個人通知偏好：關閉');
 await expect(page.locator('.frontdesk-staff-save-all')).toBeDisabled();
 const paused=list.locator('[data-notification-state="paused"]');
 await paused.locator('[name=permissionMode]').selectOption('notify_only');
 await expect(page.locator('.frontdesk-staff-draft-summary')).toContainText('1 位');
 await page.locator('[name=staffSearch]').fill('阿惠');
 await expect(list.locator('.frontdesk-person:visible')).toHaveCount(1);
 await page.locator('[name=staffFilter]').selectOption('pending');
 await expect(list.locator('.frontdesk-person:visible')).toHaveCount(0);
 await expect(page.locator('.frontdesk-staff-filter-result')).toContainText('沒有符合搜尋');
 await expect(paused.locator('[name=permissionMode]')).toHaveValue('notify_only');
 await expect(page.locator('.frontdesk-staff-save-all')).toBeEnabled();
 expect(await page.evaluate(()=>window.staffUiWrites.length)).toBe(0);
 await page.locator('[name=staffSearch]').fill('');
 await page.locator('[name=staffFilter]').selectOption('paused');
 await expect(list.locator('.frontdesk-person:visible')).toHaveCount(1);
 await expect(paused.locator('[name=permissionMode]')).toHaveValue('notify_only');
 await page.locator('.frontdesk-staff-save-all').click();
 await expect(page.locator('.frontdesk-staff-draft-summary')).toContainText('沒有未儲存');
 const writes=await page.evaluate(()=>window.staffUiWrites);
 expect(writes).toHaveLength(1);
 expect(writes[0].updates).toEqual([{staffId:'paused',expectedVersion:3,status:'approved',permissionMode:'notify_only',allowNotificationToggle:true}]);
 await expect(list.locator('[data-notification-state="paused"] .frontdesk-notification-badge')).toHaveText('LINE 通知：已暫停');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 await info.attach('frontdesk-staff-notification-'+width,{body:await page.screenshot({fullPage:true}),contentType:'image/png'});
});

test('FRONTDESK_STAFF_NOTICE_DISABLED — configured off overrides stored notification preference',async({page})=>{
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>window.FrontdeskSettings.mount({
  root:document.getElementById('root'),business:'shop-a',
  request:async()=>({version:1,frontdesk:{enabled:false},staff:[
    {id:'staff',displayName:'已核准但商家停用',status:'approved',receiveNotifications:true,version:1}
  ]})
 }));
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 await expect(page.locator('.frontdesk-notification-badge')).toHaveText('LINE 通知：無法接收');
 await expect(page.locator('.frontdesk-notification-detail')).toContainText('個人通知偏好：開啟');
 await expect(page.locator('.frontdesk-staff-metric[data-state="enabled"] strong')).toHaveText('0');
});

test('FRONTDESK_PENDING_PAGES — merchant LINE queue opens without booking filter and paginates only for reviewers',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
  body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff"};'}));
 const cursor={id:'10000000-0000-4000-8000-000000000050',startAt:'2026-11-20T10:00:00'};
 const calls=[];let denyNext=false;
 const booking=(number,name)=>({id:'10000000-0000-4000-8000-'+String(number).padStart(12,'0'),status:'pending',
  name,startAt:'2026-11-20T10:00:00',endAt:'2026-11-20T11:00:00',updatedAt:'2026-11-18T12:00:00+08:00',services:[]});
 await page.route('https://fixture.supabase.co/**',route=>{
  const body=route.request().postDataJSON();
  calls.push(body);
  expect(body.business).toBe('shop-a');
  let data;
  if(body.action==='frontdesk.public')data={name:'商家 A',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(body.action==='frontdesk.bootstrap')data={staff:{displayName:'櫃檯 A',status:'approved',permissionMode:'review'}};
  else if(body.action==='frontdesk.sync.status')data={revision:'1'};
  else if(body.action==='frontdesk.bookings'){
   expect(body.bookingId).toBeUndefined();
   if(body.cursor&&denyNext)return route.fulfill({status:403,json:{ok:false,error:{code:'FRONTDESK_REVIEW_REQUIRED',message:'無權審核'}}});
   if(body.cursor)expect(body.cursor).toEqual(cursor);
   data=body.cursor?{bookings:[booking(51,'第 51 筆顧客')],nextCursor:null}
    :{bookings:Array.from({length:50},(_,i)=>booking(i+1,'首頁顧客 '+(i+1))),nextCursor:cursor};
  }else throw new Error('Unexpected '+body.action);
  return route.fulfill({json:{ok:true,data}});
 });
 // LINE's LIFF redirect carries the card query in liff.state.
 await page.goto(base+'/frontdesk/?liff.state='+encodeURIComponent('?business=shop-a'));
 const cards=page.locator('#bookings .frontdesk-card'),next=page.getByRole('button',{name:'載入更多'});
 await expect(cards).toHaveCount(50);
 expect(calls.filter(call=>call.action==='frontdesk.bookings'&&call.cursor)).toHaveLength(0);
 await next.click();
 await expect(cards).toHaveCount(1);
 await expect(cards).toContainText('第 51 筆顧客');
 await expect(next).toBeHidden();
 await page.getByRole('button',{name:'上一頁'}).click();
 await expect(cards).toHaveCount(50);
 denyNext=true;
 await next.click();
 await expect(page.locator('#status')).toContainText('無權審核');
 await expect(cards).toHaveCount(0);
 await expect(page.locator('#frontdeskBookingPages')).toBeHidden();
});

for(const width of [320,390,768,1280])for(const colorScheme of ['light','dark'])test('AC510-LOAD '+width+' '+colorScheme+' keeps the status picker unavailable until the authorized page is ready',async({page})=>{
 await page.setViewportSize({width,height:660});
 await page.emulateMedia({colorScheme});
 const calls=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 const booking={id:'30000000-0000-4000-8000-000000000001',status:'confirmed',updatedAt:'2099-01-01T01:00:00+08:00',
  bookingDate:'2099-01-02',startTime:'10:00',endTime:'11:00',name:'測試會員',
  participants:[{position:1,technician:'技師甲',services:[{title:'腳底按摩',quantity:1}]}]};
 let release,hold;
 function pause(action){
  const waiting=new Promise(resolve=>{release=resolve;});
  return new Promise(resolve=>{hold={action,started:resolve,waiting};});
 }
 const first=pause('frontdesk.bookings');
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=route.request().postDataJSON();
  calls.push(p.action);
  if(p.action===hold?.action){
   const gate=hold;hold=null;gate.started();await gate.waiting;
  }
  let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.source.stores')data={stores:[]};
  else if(p.action==='frontdesk.bootstrap')data={staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review'}};
  else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.bookings')data={bookings:[]};
  else if(p.action==='frontdesk.booking.edit.list')data={bookings:[booking]};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 const picker=page.getByRole('combobox',{name:'預約清單狀態'});
 const pending=()=>calls.filter(a=>a==='frontdesk.bookings').length;
 const confirmed=()=>calls.filter(a=>a==='frontdesk.booking.edit.list').length;
 try{
  await page.goto(base+'/frontdesk/?business=shop-a');
  await first;
  await expect(picker).toBeVisible();
  // Exercise the original failure before releasing the response, without racing a timer.
  if(await picker.isEnabled())await picker.selectOption('confirmed');
  expect({disabled:await picker.isDisabled(),view:await picker.inputValue(),reads:confirmed()})
   .toEqual({disabled:true,view:'pending',reads:0});
  await expect(page.locator('html')).toHaveAttribute('data-theme',colorScheme);
  const visual=await picker.evaluate(el=>{
   const style=getComputedStyle(el),box=el.getBoundingClientRect();
   const luminance=color=>{
    const [r,g,b]=color.match(/[0-9.]+/g).slice(0,3).map(value=>Number(value)/255)
     .map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
    return .2126*r+.7152*g+.0722*b;
   };
   const fg=luminance(style.color),bg=luminance(style.backgroundColor);
   return {height:box.height,inView:box.left>=0&&box.right<=innerWidth,
    contrast:(Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05),border:style.borderTopStyle,opacity:style.opacity};
  });
  expect(visual).toMatchObject({border:'dashed',inView:true,opacity:'1'});
  expect(visual.height).toBeGreaterThanOrEqual(44);
  expect(visual.contrast).toBeGreaterThanOrEqual(4.5);
  release();
  // Hold the lightweight revision probe, then the actual list read separately.
  // A probe must allow keyboard focus. Reloading temporarily fences it and returns it.
  await pause('frontdesk.sync.status');
  await expect(picker).toBeEnabled();
  await picker.focus();
  await expect(picker).toBeFocused();
  release();
  await pause('frontdesk.bookings');
  expect(await picker.isDisabled()).toBe(true);
  release();
  await expect(picker).toBeEnabled();
  await expect(picker).toBeFocused();
  const loading=pause('frontdesk.booking.edit.list');
  await picker.selectOption('confirmed');
  await loading;
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveValue('confirmed');
  // An already dispatched second change cannot replace the in-flight selection.
  await picker.evaluate(el=>{el.value='pending';el.dispatchEvent(new Event('change',{bubbles:true}));});
  await expect(picker).toHaveValue('confirmed');
  expect(confirmed()).toBe(1);
  const alternate=page.locator('#account summary');
  if(colorScheme==='dark'){
   await alternate.focus();
   await expect(alternate).toBeFocused();
  }
  release();
  await expect(picker).toBeEnabled();
  await expect(colorScheme==='dark'?alternate:picker).toBeFocused();
  const modify=page.getByRole('button',{name:'修改預約',exact:true});
  await expect(modify).toBeEnabled();
  const pendingBefore=pending();
  const refresh=pause('frontdesk.booking.edit.list');
  await page.locator('#refresh').click();
  await refresh;
  await expect(picker).toBeDisabled();
  await expect(picker).toHaveValue('confirmed');
  release();
  await expect(picker).toBeEnabled();
  await expect(modify).toBeEnabled();
  expect(pending()).toBe(pendingBefore);
  expect(calls.filter(a=>/\.(save|update)$/.test(a))).toEqual([]);
  expect(errors).toEqual([]);
 }finally{release();}
});

for(const source of ['revision','permission','retry'])test('AC510-SYNC '+source+' reload fences the picker until a fresh page arrives',async({page})=>{
 let release,loaded,reads=0;
 const response=new Promise(resolve=>{release=resolve;});
 const waiting=new Promise(resolve=>{loaded=resolve;});
 const cursor={id:'10000000-0000-4000-8000-000000000050',startAt:'2099-01-02T10:00:00'};
 const cursors=[];
 const flags=()=>({allowConfirmedBookings:source!=='permission'||reads===0,allowModificationReview:true});
 const calls=[];
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const {action}=route.request().postDataJSON();calls.push(action);
  let data;
  if(action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(action==='frontdesk.source.stores')data={stores:[]};
  else if(action==='frontdesk.bootstrap')data={staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review',...flags()}};
  else if(action==='frontdesk.sync.status')data={revision:'2',bookingViews:flags()};
  else if(action==='frontdesk.bookings'){
   reads++;
   if(source==='retry'&&reads===1)return route.fulfill({status:503,json:{ok:false,error:{code:'TEMPORARY',message:'清單暫時無法載入'}}});
   if(reads===2){loaded();await response;}
   const {cursor:requested}=route.request().postDataJSON();
   if(requested)cursors.push(requested);
   data={bookings:[],nextCursor:source==='retry'&&!requested?cursor:null};
  }else throw Error(action);
  return route.fulfill({json:{ok:true,data}});
 });
 try{
  await page.goto(base+'/frontdesk/?business=shop-a');
  const picker=page.locator('#frontdeskBookingView');
  if(source==='retry'){
   await expect(page.locator('#status')).toContainText('清單暫時無法載入');
   expect(await picker.isDisabled()).toBe(true);
   await expect(page.locator('#status')).toContainText('重新整理');
   await page.locator('#refresh').click();
  }
  await waiting;
  await expect(picker).toBeVisible();
  expect(await picker.isDisabled()).toBe(true);
  release();
  await expect(picker).toBeEnabled();
  await expect(picker).toHaveValue('pending');
  expect(await picker.locator('option[value=confirmed]').evaluate(o=>o.hidden)).toBe(source==='permission');
  if(source==='retry'){
   await expect.poll(()=>calls.includes('frontdesk.sync.status')).toBe(true);
   await page.getByRole('button',{name:'載入更多'}).click();
   await expect(page.locator('#frontdeskBookingPageNumber')).toHaveText('第 2 頁');
   expect(cursors).toEqual([cursor]);
   await page.getByRole('button',{name:'上一頁'}).click();
   await expect(page.locator('#frontdeskBookingPageNumber')).toHaveText('第 1 頁');
   await expect(picker).toBeEnabled();
  }
  expect(calls.some(a=>/edit\.list|\.(save|update)$/.test(a))).toBe(false);
 }finally{release();}
});

test.describe('touch-enabled date widths',()=>{
 test.use({hasTouch:true});
for(const width of [320,390,768]) {
test('date width '+width+' frontdesk edits a confirmed booking, preserving the same payload after a lost response',async({page,browserName})=>{
 await page.setViewportSize({width,height:520});
 const id='30000000-0000-4000-8000-000000000001',version='2099-01-01T01:00:00+08:00',calls=[];
 let lose=true;
 const booking={id,status:'confirmed',updatedAt:version,bookingDate:'2099-01-02',startTime:'10:00',endTime:'11:00',name:'測試會員',
  participants:[{position:1,technician:'技師甲',services:[{title:'腳底按摩',quantity:1}]}]};
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 page.on('dialog',d=>{expect(d.message()).toContain('儲存這筆預約的修改');return d.accept();});
 await page.route('https://fixture.supabase.co/**',route=>{
  const p=route.request().postDataJSON();calls.push(p);let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.source.stores')data={stores:[]};
  else if(p.action==='frontdesk.bootstrap')data={staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review'}};
  else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.bookings')data={bookings:[]};
  else if(p.action==='frontdesk.booking.edit.list')data={bookings:[booking]};
  else if(p.action==='frontdesk.booking.edit.options')data={bookingId:id,updatedAt:version,bookingDate:'2099-01-02',startTime:'10:00',maxPartySize:3,
   technicians:[{id:'tech-a',name:'技師甲'},{id:'tech-b',name:'技師乙'}],
   serviceTypes:['身體','腳底','熱敷'],services:[{id:'service-old',name:'腳底按摩',type:'腳底',priceAmount:800,active:true},{id:'same',name:'加強腳底',type:' 腳底 ',priceAmount:1200,active:true},{id:'same-addon',name:'加購腳底',type:'腳底',priceAmount:200,requiresCompanionService:true,active:true},{id:'service-new',name:'身體指壓',type:'身體',priceAmount:1100,active:true},{id:'add-on',name:'加購熱敷',type:'熱敷',priceAmount:100,requiresCompanionService:true,active:true}],
   participants:[{position:1,technicianId:'tech-a',items:[{serviceId:'service-old',quantity:1,title:'腳底按摩'}]}]};
  else if(p.action==='frontdesk.booking.edit.slots')data={bookingId:id,bookingDate:'2099-01-02',slots:[{startTime:'10:30',endTime:'11:30',available:true}]};
  else if(p.action==='frontdesk.booking.edit.save'){
   if(lose){lose=false;return route.abort('failed');}
   booking.participants=[{position:1,technician:'技師乙',services:[{title:'身體指壓',quantity:1},{title:'加強腳底',quantity:1}]}];
   data={changed:true,alreadyApplied:true};
  }else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await page.getByRole('combobox',{name:'預約清單狀態'}).selectOption('confirmed');
 await page.getByRole('button',{name:'修改預約',exact:true}).click();
 const form=page.getByRole('dialog',{name:'修改預約'});
 await expect(form.locator('.frontdesk-edit-original-time')).toHaveText('2099/01/02 10:00');
 await expect(form.getByRole('heading',{name:'修改預約'})).toBeFocused();
 await expect(form.locator('.frontdesk-edit-fields')).toBeVisible();
 await expect(form.locator('.frontdesk-edit-footer')).toBeVisible();
 await expect.poll(()=>form.evaluate(dialog=>{
  const fields=dialog.querySelector('.frontdesk-edit-fields'),footer=dialog.querySelector('.frontdesk-edit-footer');
  const a=fields.getBoundingClientRect(),b=footer.getBoundingClientRect(),d=dialog.getBoundingClientRect();
  return a.bottom<=b.top+1&&b.bottom<=innerHeight&&d.width<=innerWidth&&fields.scrollWidth<=fields.clientWidth;
 })).toBe(true);
 if(process.env.DOT_VISUAL_OUT) await page.screenshot({path:process.env.DOT_VISUAL_OUT+'/02-frontdesk.png'});
 await expect(form.locator('input[type="date"]')).toHaveCount(0);
 const dateLabel=form.locator('.frontdesk-edit-original-time');
 await expect(dateLabel).toHaveText('2099/01/02 10:00');
 await dateLabel.scrollIntoViewIfNeeded();
 const dateBounds=await dateLabel.boundingBox();
 expect(dateBounds.x).toBeGreaterThanOrEqual(0);
 expect(dateBounds.x+dateBounds.width).toBeLessThanOrEqual(width+.5);
 if(await page.evaluate(()=>navigator.maxTouchPoints>0)) await dateLabel.tap();
 else await dateLabel.click();
 await expect(dateLabel).toHaveText('2099/01/02 10:00');
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.slots')).toHaveLength(0);
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.save')).toHaveLength(0);

 const firstCard=form.locator('[data-edit-person="0"]');
 await expect(firstCard.locator('summary [aria-hidden="true"]')).toHaveText('⌄');
 await expect(firstCard.locator('summary').getByText('第 1 位預約',{exact:true})).toBeVisible();
 await expect(firstCard).toHaveCSS('--participant-rgb','131 113 94');
 await expect(firstCard.getByRole('combobox',{name:'預約人性別',exact:true})).toBeDisabled();
 await expect(firstCard.getByRole('combobox',{name:'預約技師',exact:true})).toBeVisible();
 const firstServices=form.locator('[data-edit-person="0"]').getByRole('group',{name:'選擇服務項目'});
 const available=firstServices.getByRole('group',{name:'可選項目',exact:true});
 const current=firstServices.getByRole('group',{name:'目前選擇',exact:true});
 await expect(available).toBeVisible();
 await expect(current).toBeVisible();
 await expect(current.getByText('腳底按摩',{exact:true})).toBeVisible();
 await expect(current.getByRole('button',{name:/移除.*腳底按摩/})).toBeVisible();
 await expect(available.getByRole('button',{name:/增加.*腳底按摩/})).toHaveCount(0);
 await form.locator('[data-edit-person="0"]').getByRole('combobox',{name:'預約技師',exact:true}).selectOption('tech-b');
 const openCategory=async (section,name)=>{
  const trigger=section.getByRole('region',{name:name+'服務'}).locator('.service-category-trigger');
  if(await trigger.getAttribute('aria-expanded')==='false')await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded','true');
 };
 await expect(available.locator('.booking-service-category-grid')).toHaveCSS('grid-template-columns',/\S+ \S+/);
 expect(await available.locator('[data-service-category]').evaluateAll(rows=>rows.map(row=>row.dataset.serviceCategory))).toEqual(['身體','腳底','熱敷']);
 expect(await available.locator('[data-service-category="腳底"] [data-edit-service]').evaluateAll(rows=>rows.map(row=>row.dataset.editService))).toEqual(['same-addon','same']);

 await expect(available.getByRole('region',{name:'腳底服務'}).locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
 await expect(available.locator('button[data-edit-service="same"]')).toBeHidden();
 await openCategory(available,'腳底');
 const repeated=form.getByRole('button',{name:/^(增加|移除) 加強腳底$/});
 if(width===320){
  await repeated.scrollIntoViewIfNeeded();
  await repeated.press('Enter');
  await expect(repeated).toBeFocused();
  await expect.poll(()=>repeated.evaluate(button=>{
   const bounds=button.getBoundingClientRect();
   const scroller=button.closest('.frontdesk-edit-fields').getBoundingClientRect();
   return bounds.top>=scroller.top-1&&bounds.bottom<=scroller.bottom+1;
  })).toBe(true);
 }else await repeated.click();
 await expect(repeated).toHaveAttribute('aria-pressed','true');
 await expect(form.getByRole('button',{name:/^(增加|移除) 腳底按摩$/})).toHaveAttribute('aria-pressed','false');
 await expect(form.getByText(/已選擇相同類型|請先移除原項目/)).toHaveCount(0);
 const incompatible=form.getByRole('button',{name:/^(增加|移除) 加購腳底$/});
 await incompatible.click();
 await expect(form.getByText('這是加購項目，請先選擇一項一般服務。')).toBeVisible();
 await expect(incompatible).toHaveAttribute('aria-pressed','false');
 await expect(repeated).toHaveAttribute('aria-pressed','true');
 await expect(current.getByRole('region',{name:'腳底服務'})).toHaveClass(/service-type-color-\d+/);
 await repeated.click();
 await openCategory(available,'熱敷');
 await form.getByRole('button',{name:/^(增加|移除) 加購熱敷$/}).click();
 await expect(form.getByText('這是加購項目，請先選擇一項一般服務。')).toBeVisible();
 await openCategory(available,'身體');
 await form.getByRole('button',{name:/^(增加|移除) 身體指壓$/}).click();
 await expect(current.locator('[data-edit-service=service-new]')).toHaveAttribute('aria-pressed','true');
 await openCategory(available,'腳底');
 await form.getByRole('button',{name:/^(增加|移除) 腳底按摩$/}).click();
 await repeated.click();
 await form.getByRole('button',{name:'增加預約人',exact:true}).click();
 // Skip an unfinished, collapsed guest by one real wheel gesture.
 await form.locator('[data-edit-person="1"] > summary').click();
 const cards=form.locator('[data-edit-person]');
 await expect(cards.nth(1)).toHaveCSS('--participant-rgb','88 116 138');
 await expect(form.getByRole('button',{name:'增加預約人'})).toBeAttached();
 expect(await cards.nth(1).evaluate(card=>Boolean(card.nextElementSibling?.querySelector('button[data-edit-add-person]')))).toBe(true);
 const body = form.locator('.frontdesk-edit-fields');
 await body.evaluate(el=>{ el.scrollTop = Math.max(0,el.scrollTop+el.querySelector('[data-edit-person="1"]').getBoundingClientRect().top-el.getBoundingClientRect().top-22); });
 const bounds = await body.boundingBox();
 await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
 await page.mouse.wheel(0,1200);
 const guestCard = form.locator('[data-edit-person="1"]');
 await expect(guestCard).toHaveAttribute('open','');
 await expect(guestCard.getByRole('combobox',{name:'預約人性別',exact:true})).toBeEnabled();
 await expect(guestCard.getByText('請選擇第 2 位預約人的性別。')).toBeVisible();
 await expect(guestCard.getByRole('group',{name:'預約人性別'})).toHaveClass(/booking-required-field-outline/);
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.slots')).toHaveLength(0);
 const extra=form.getByRole('group',{name:'第 2 位預約'});
 await extra.getByRole('combobox',{name:'預約人性別',exact:true}).selectOption('female');
 const serviceArea=guestCard.locator('[data-edit-required="service"]');
 await expect(serviceArea.getByRole('region',{name:'腳底服務'}).locator('.service-category-trigger')).toHaveAttribute('aria-expanded','false');
 await openCategory(serviceArea,'腳底');
 await expect(serviceArea.getByRole('button',{name:/^(增加|移除) 腳底按摩$/})).toBeVisible();
 // Firefox caps a wheel event at less than one scrollport. A tall expanded
 // section cannot be skipped from its top in one event there. Start with its
 // trailing edge visible and prove that the single wheel actually crosses it.
 const beforeWheel=await body.evaluate((el,engine)=>{
  const section=el.querySelector('[data-edit-person="1"] [data-edit-required="service"]');
  const edge=el.getBoundingClientRect().top+el.clientTop;
  if(engine==='firefox')el.scrollTop=Math.max(0,el.scrollTop+section.getBoundingClientRect().bottom-edge-el.clientHeight*.60);
  else el.scrollTop=Math.max(0,el.scrollTop+section.getBoundingClientRect().top-el.getBoundingClientRect().top-22);
  const distance=()=>section.getBoundingClientRect().bottom-edge;
  el.serviceCrossing=[];
  el.addEventListener('scroll',()=>el.serviceCrossing.push(distance()),{passive:true});
  return distance();
 },browserName);
 expect(beforeWheel).toBeGreaterThan(100);
 await expect(serviceArea).not.toHaveClass(/booking-required-field-outline/);
 await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
 await page.mouse.wheel(0,1200);
 await expect(serviceArea).toHaveClass(/booking-required-field-outline/);
 expect(await body.evaluate(el=>el.serviceCrossing.some(offset=>offset<=1))).toBe(true);
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.slots')).toHaveLength(0);
 await extra.getByRole('button',{name:/^(增加|移除) 腳底按摩$/}).click();
 await form.getByRole('button',{name:'查看可預約時段'}).click();
 await form.getByRole('button',{name:'10:30 ～ 11:30'}).click();
 const timeGroup=form.getByRole('group',{name:'可預約時間',exact:true});
 await expect(timeGroup.getByRole('button',{name:'10:30 ～ 11:30'})).toHaveAttribute('aria-pressed','true');
 await expect(timeGroup).toHaveCSS('display','grid');
 const confirmation=form.getByRole('group',{name:'確認修改',exact:true});
 await expect(confirmation.getByText('預約日期',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('2099-01-02',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('預約時間',{exact:true})).toBeVisible();
 await expect(confirmation.getByText('10:30 ～ 11:30',{exact:true})).toBeVisible();

 await form.getByRole('button',{name:'儲存修改'}).click();
 await expect(form.locator('[data-edit-person="0"]').getByRole('combobox',{name:'預約技師',exact:true})).toBeDisabled();
 await expect(form.getByRole('button',{name:'取消'})).toBeDisabled();
 await form.getByRole('button',{name:'重試相同操作'}).click();
 await expect(page.locator('#status')).toContainText('預約已修改');
 await expect(form).toBeHidden();
 await expect(page.getByText('預約技師：技師乙')).toBeVisible();
 const writes=calls.filter(x=>x.action==='frontdesk.booking.edit.save');
 expect(writes).toHaveLength(2);
 expect(writes[1]).toEqual(writes[0]);
 expect(writes[0]).toMatchObject({bookingId:id,expectedUpdatedAt:version,startTime:'10:30',
  participants:[{position:1,technicianId:'tech-b',items:[{serviceId:'service-new',quantity:1},{serviceId:'same',quantity:1}]},{position:2,technicianId:null,gender:'female',items:[{serviceId:'service-old',quantity:1}]}]});
 expect(writes[0].bookingDate).toBeUndefined();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});
}
});

test('adopted source booking link opens B pending queue, not A, and does not expose unrelated shops',async({page})=>{
 const calls=[];let pickedStatus='pending',grant=true;
 const id='10000000-0000-4000-8000-000000000001',techId='20000000-0000-4000-8000-000000000001',version='2099-01-01T10:00:00+08:00';
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async opts=>{window.testLiff=opts.liffId},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-source'};"}));
 page.on('dialog',d=>d.accept());
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=route.request().postDataJSON();calls.push(p);
  expect(p.business).toBe('shop-a');
  let data;
  if(p.action==='frontdesk.public')data={name:'來源 A',frontdesk:{enabled:true,liffId:'2010999999-source'}};
  else if(p.action==='frontdesk.bootstrap')data={staff:{displayName:'共用櫃檯',status:'approved',permissionMode:'review'},technicianWorkspace:true,sharedStores:grant?[{business:'shop-b',name:'商家 B'}]:[]};
  else if(p.action==='frontdesk.source.stores')data={stores:grant?[{business:'shop-b',name:'商家 B'}]:[]};
  else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.booking.technicians')data=p.targetBusiness
   ?{business:'shop-b',storeName:'商家 B',technicians:[{technicianId:techId,name:'10號',pendingCount:pickedStatus==='pending'?1:0}]}
   :{business:'shop-a',storeName:'商家 A',sourceStoreDisplayName:'A 店共用櫃檯',technicians:[{technicianId:techId,name:'10號',pendingCount:0}]};
  else if(p.action==='frontdesk.booking.technician.list'){
   expect(p.technicianId).toBe(techId);
   if(!p.targetBusiness)return route.fulfill({json:{ok:true,data:{bookings:[]}}});
   expect(p.targetBusiness).toBe('shop-b');
   data={bookings:pickedStatus===(p.status==='new'?'pending':p.status)?[{id,status:pickedStatus,updatedAt:version,bookingDate:'2099-01-02',startTime:'10:00',endTime:'11:00',name:'B 待審核預約',
      participants:[{position:1,services:[{title:'身體指壓'}]}]}]:[]};
  }else if(p.action==='frontdesk.booking.update'){
   expect(p.targetBusiness).toBe('shop-b');expect(p.bookingId).toBe(id);
   pickedStatus=p.status;data={booking:{status:p.status}};
  }else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#status')).toHaveText('共用櫃檯｜A 店共用櫃檯');
 await expect(page.locator('#businessName')).toHaveText('來源 A｜櫃檯');
 const sourceMerchants=page.getByRole('navigation',{name:'依商家查看預約'});
 const sourceTechs=page.getByRole('navigation',{name:'依技師查看預約'});
 await expect(sourceMerchants.getByRole('button',{name:/^A 店共用櫃檯，/})).toHaveAttribute('aria-pressed','true');
 await expect(sourceTechs.locator('.technician-tab-title')).toHaveText(['10號']);
 await page.goto(base+'/frontdesk/?business=shop-a&targetBusiness=shop-b');
 await expect(page.locator('#status')).toHaveText('共用櫃檯｜正在處理 商家 B 的預約。');
 await expect(page.getByText('預約人：B 待審核預約')).toBeVisible();
 await expect(page.getByRole('navigation',{name:'依技師查看預約'}).getByRole('button',{name:/^10號，待確認 1 筆/})).toHaveAttribute('aria-pressed','true');
 const tabs=page.getByRole('navigation',{name:'依技師查看預約'});
 const pending=tabs.getByRole('button',{name:/^10號，待確認 1 筆/}).locator('.technician-tab-pending');
 const empty=page.getByRole('navigation',{name:'依商家查看預約'}).getByRole('button',{name:/A 店共用櫃檯，待確認 0 筆/});
 await page.evaluate(()=>document.documentElement.dataset.theme='light');
 await expect(pending).toHaveText('1');
 await expect(tabs.getByText(/筆預約待審核/)).toHaveCount(0);
 await expect(empty.locator('.technician-tab-pending')).toHaveCount(0);
 expect(await pending.evaluate(el=>{
  const style=getComputedStyle(el),badge=el.getBoundingClientRect();
  const name=el.closest('button').querySelector('.technician-tab-title').getBoundingClientRect();
  return style.color==='rgb(255, 255, 255)'&&style.backgroundColor==='rgb(156, 61, 49)'
   &&Math.abs(badge.width-badge.height)<=1 && badge.bottom<=name.top+1;
 })).toBe(true);
 await expect(page.getByRole('combobox',{name:'共用櫃檯商家'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'拒絕預約',exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 expect(await page.evaluate(()=>window.testLiff)).toBe('2010999999-source');
 await page.getByRole('button',{name:'確認預約',exact:true}).click();
 await expect(page.locator('#status')).toContainText('預約已確認');
 expect(pickedStatus).toBe('confirmed');
 await page.getByRole('navigation',{name:'預約狀態'}).getByRole('button',{name:'已確認'}).click();
 await expect(page.getByText('預約人：B 待審核預約')).toBeVisible();
 await expect(page.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 grant=false;await page.reload();
 await expect(page.locator('#status')).toContainText('未開放給此共用櫃檯');
 await expect(page.getByText('預約人：B 待審核預約')).toHaveCount(0);
 expect(calls.filter(p=>p.action==='frontdesk.booking.technician.list').every(p=>!p.targetBusiness||p.targetBusiness==='shop-b')).toBe(true);
});

test('frontdesk cancellation detail link remains scoped until the reviewer opens a technician tab',async({page})=>{
 const calls=[],id='30000000-0000-4000-8000-000000000022',tech='20000000-0000-4000-8000-000000000001';
 const booking={id,status:'cancelled',updatedAt:'2099-01-01T01:00:00+08:00',bookingDate:'2099-01-02',startTime:'10:00',endTime:'11:00',name:'取消紀錄測試'};
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const p=route.request().postDataJSON();calls.push(p);let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review'},technicianWorkspace:true,sharedStores:[]};
  else if(p.action==='frontdesk.booking.technicians')data={business:'shop-a',storeName:'測試店',technicians:[{technicianId:tech,name:'10號',pendingCount:1}]};
  else if(p.action==='frontdesk.bookings'){
   expect(p.bookingId).toBe(id);
   data={bookings:[booking]};
  }else if(p.action==='frontdesk.history'){
   expect(p.bookingId).toBe(id);
   data={records:[]};
  }else if(p.action==='frontdesk.booking.technician.list'){
   expect(p.technicianId).toBe(tech);
   expect(p.bookingId).toBeUndefined();
   data={bookings:[{...booking,id:'30000000-0000-4000-8000-000000000023',status:'pending',name:'其他待審預約'}]};
  }else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a&bookingId='+id);
 await expect(page.getByText('預約人：取消紀錄測試')).toBeVisible();
 await expect(page.getByRole('navigation',{name:'預約狀態'})).toBeHidden();
 expect(calls.some(x=>x.action==='frontdesk.booking.technician.list')).toBe(false);
 await page.getByRole('button',{name:/^10號，待確認 1 筆/}).click();
 await expect(page.getByText('預約人：其他待審預約')).toBeVisible();
 await expect(page.getByText('預約人：取消紀錄測試')).toHaveCount(0);
 expect(new URL(page.url()).searchParams.has('bookingId')).toBe(false);
});

test('AC-DESK-PERSON-001: remove the chosen person without a quantity editor or a draft write',async({page})=>{
 await page.setViewportSize({width:320,height:640});
 const id='30000000-0000-4000-8000-000000000088',version='2099-01-01T01:00:00+08:00',calls=[];
 const people=[{position:1,technicianId:'tech-a',gender:'female',items:[{serviceId:'service-old',quantity:1}]},
  {position:2,technicianId:'tech-b',gender:'male',items:[{serviceId:'service-old',quantity:1}]},
  {position:3,technicianId:'tech-c',gender:'female',items:[{serviceId:'service-old',quantity:2}]}];
 const booking={id,status:'confirmed',updatedAt:version,bookingDate:'2099-01-02',startTime:'10:00',endTime:'11:00',name:'測試團體',partySize:3,participants:people.map(p=>({position:p.position,services:[{title:'腳底按摩',quantity:p.items[0].quantity}]}))};
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const p=route.request().postDataJSON();calls.push(p);let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.source.stores')data={stores:[]};
  else if(p.action==='frontdesk.bootstrap')data={staff:{displayName:'測試櫃檯',status:'approved',permissionMode:'review'}};
  else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.bookings')data={bookings:[]};
  else if(p.action==='frontdesk.booking.edit.list')data={bookings:[booking]};
  else if(p.action==='frontdesk.booking.edit.options')data={bookingId:id,updatedAt:version,bookingDate:'2099-01-02',maxPartySize:2,
   technicians:[{id:'tech-a',name:'技師甲'},{id:'tech-b',name:'技師乙'},{id:'tech-c',name:'技師丙'}],
   services:[{id:'service-old',name:'腳底按摩',active:true}],participants:people};
  else if(p.action==='frontdesk.booking.edit.slots')data={bookingId:id,bookingDate:'2099-01-02',slots:[{startTime:'10:00',endTime:'11:00',available:true}]};
  else if(p.action==='frontdesk.booking.edit.save')data={changed:true};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await page.getByRole('combobox',{name:'預約清單狀態'}).selectOption('confirmed');
 const open=()=>page.getByRole('button',{name:'修改預約',exact:true}).click();
 await open();
 const form=page.getByRole('dialog',{name:'修改預約'});
 await expect(form.getByText('此商家每筆最多 2 位，請先移除 1 位預約人。')).toBeVisible();
 await expect(form.getByRole('button',{name:'增加預約人'})).toBeHidden();
 await expect(form.getByRole('button',{name:'查看可預約時段'})).toBeDisabled();
 const middle=form.locator('[data-edit-person="1"]');
 await middle.locator('summary').click();
 await middle.getByRole('button',{name:'移除第 2 位預約人'}).click();
 await expect(form.locator('[data-edit-person]')).toHaveCount(2);
 await expect(form.locator('[data-edit-person="1"] summary')).toContainText('技師丙');
 await expect(form.getByRole('group',{name:'選擇服務項目'}).locator('select')).toHaveCount(0);
 await expect(form.locator('[data-edit-person="1"]').getByRole('combobox',{name:'預約技師',exact:true})).toHaveValue('tech-c');
 await expect(form.getByRole('button',{name:'儲存修改'})).toBeDisabled();
 await form.getByRole('button',{name:'取消',exact:true}).click();
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.save')).toHaveLength(0);
 await open();
 await expect(form.locator('[data-edit-person="1"] summary')).toContainText('技師乙');
 await middle.locator('summary').click();
 await middle.getByRole('button',{name:'移除第 2 位預約人'}).click();
 await form.getByRole('button',{name:'查看可預約時段'}).click();
 await form.getByRole('button',{name:'10:00 ～ 11:00'}).click();
 page.once('dialog',dialog=>dialog.accept());
 await form.getByRole('button',{name:'儲存修改'}).click();
 await expect(form).toBeHidden();
 const expected=[{position:1,sourcePosition:1,technicianId:'tech-a',items:[{serviceId:'service-old',quantity:1}]},
  {position:2,sourcePosition:3,technicianId:'tech-c',items:[{serviceId:'service-old',quantity:2}]}];
 expect(calls.find(x=>x.action==='frontdesk.booking.edit.slots').participants).toEqual(expected);
 expect(calls.find(x=>x.action==='frontdesk.booking.edit.save')).toMatchObject({bookingId:id,startTime:'10:00',participants:expected});
 expect(calls.find(x=>x.action==='frontdesk.booking.edit.save').bookingDate).toBeUndefined();
});

// A bootstrap is also used by normal authorized revision synchronization.
// Only begin creates a new session; every subsequent check must keep that
// exact marker instead of silently beginning/touching another session.
function assertIdleBootstrapSequence(calls,expectedBegins){
 let current=null;const begins=[];
 for(const {portalIdle} of calls){
  expect(portalIdle?.key).toMatch(/^[0-9a-f]{64}$/);
  if(portalIdle.operation==='begin'){
   expect(begins).not.toContain(portalIdle.key);current=portalIdle.key;begins.push(current);
  }else{expect(portalIdle.operation).toBe('check');expect(portalIdle.key).toBe(current);}
 }
 expect(begins).toHaveLength(expectedBegins);
 return begins;
}

test('FRONTDESK_IDLE_POLICY — trusted activity renews; polls do not, and idle clears visible booking data',async({page})=>{
 const calls=[];
 await page.clock.install({time:new Date('2026-12-08T05:00:00Z')});
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-desk",login:()=>{},logout:()=>{}};'}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const b=route.request().postDataJSON();calls.push(b);let data;
  if(b.action==='frontdesk.public')data={name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:2,portalIdleMinutes:30}};
  else if(b.action==='frontdesk.bootstrap')data={staff:{displayName:'櫃檯人員',status:'approved',permissionMode:'review'}};
  else if(b.action==='frontdesk.sync.status')data={revision:'1'};
  else if(b.action==='frontdesk.idle')data={active:true};
  else if(b.action==='frontdesk.bookings')data={bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',
    updatedAt:'2026-12-08T00:00:00Z',name:'測試預約',partySize:1,startAt:'2026-12-08T10:00:00',endAt:'2026-12-08T11:00:00',services:[{title:'測試服務',quantity:1}]}]};
  else throw Error('UNEXPECTED_ACTION '+b.action);
  await route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#bookings')).toContainText('測試預約');
 const initial=calls.find(x=>x.action==='frontdesk.bootstrap').portalIdle;
 expect(initial.operation).toBe('begin');
 expect(initial.key).toMatch(/^[0-9a-f]{64}$/);
 await page.clock.fastForward(29*60*1000);
 await expect(page.locator('#bookings')).toContainText('測試預約');
 await page.locator('#themeToggleButton').click();
 await expect.poll(()=>calls.filter(x=>x.action==='frontdesk.idle').length).toBe(1);
 expect(calls.find(x=>x.action==='frontdesk.idle').portalIdle).toEqual({key:initial.key,operation:'touch'});
 await expect.poll(()=>page.evaluate(()=>JSON.parse(sessionStorage.getItem('frontdesk-idle-v1:2010999999:'+encodeURIComponent('https://fixture.supabase.co:shop-a:frontdesk'))).activityAt)).toBeGreaterThan(Date.parse('2026-12-08T05:28:00Z'));
 expect(calls.filter(x=>x.action==='frontdesk.sync.status').every(x=>x.portalIdle?.operation==='check')).toBe(true);
 await page.clock.fastForward(30*60*1000+1);
 await expect(page.locator('#bookings')).toBeEmpty();
 await expect(page.getByRole('status').first()).toContainText('返回此頁時將自動重新登入');
 await expect(page.locator('#refresh')).toBeHidden();
 const bootstraps=calls.filter(x=>x.action==='frontdesk.bootstrap');
 expect(assertIdleBootstrapSequence(bootstraps,1)).toEqual([initial.key]);
 expect(bootstraps.some(x=>x.portalIdle.operation==='check')).toBe(true);
 expect(calls.filter(x=>x.action==='frontdesk.idle')).toHaveLength(1);
});

for (const scenario of ['hide open rejection', 'reauthenticate after an uncertain write', 'retry the same write after reauth', 'discard a prior staff member’s uncertain write']) {
 test('FRONTDESK_IDLE_RECOVERY — '+scenario,async({page})=>{
  const clock=new Date('2026-12-08T05:00:00Z');
  await page.clock.install({time:clock});
  await page.addInitScript(()=>{
   let hidden=false;Object.defineProperties(document,{hidden:{get:()=>hidden},visibilityState:{get:()=>hidden?'hidden':'visible'}});
   window.fixtureSetHidden=value=>{hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
  });
  await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
   'window.liffActivity={init:0,login:0,logout:0,openWindow:0};window.liff={init:async()=>{liffActivity.init++;},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-desk",login:()=>{liffActivity.login++;},logout:()=>{liffActivity.logout++;},openWindow:()=>{liffActivity.openWindow++;}};'}));
  const same=scenario==='retry the same write after reauth';
  const different=scenario.startsWith('discard');
  const ids=[];
  const bootstraps=[];
  let bookingReads=0;
  await page.route('https://fixture.supabase.co/**',async route=>{
   const b=route.request().postDataJSON();let data;
   if(b.action==='frontdesk.public')data={name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:2,portalIdleMinutes:30}};
   else if(b.action==='frontdesk.bootstrap'){
    bootstraps.push(b);data={staff:{id:b.idToken==='verified-other'?'other-staff':'initial-staff',displayName:b.idToken==='verified-other'?'另一位櫃檯人員':'櫃檯人員',status:'approved',permissionMode:'review'}};
   }else if(b.action==='frontdesk.sync.status')data={revision:'1'};
   else if(b.action==='frontdesk.idle')data={active:true};
   else if(b.action==='frontdesk.bookings'){bookingReads++;data={bookings:((!same&&!different&&ids.length)||ids.length>1)?[]:[{
     id:'10000000-0000-4000-8000-000000000001',status:'pending',updatedAt:'2026-12-08T00:00:00Z',
     name:'測試預約',partySize:1,startAt:'2026-12-08T10:00:00',endAt:'2026-12-08T11:00:00',services:[{title:'測試服務',quantity:1}]}]};}
   else if(b.action==='frontdesk.booking.update'){
    ids.push(b.requestId);if(ids.length===1)return route.abort('failed');data={booking:{status:b.status}};
   }else throw Error('UNEXPECTED_ACTION '+b.action);
   await route.fulfill({json:{ok:true,data}});
  });
  page.on('dialog',dialog=>dialog.accept());
  await page.goto(base+'/frontdesk/?business=shop-a');
  await expect(page.locator('#bookings')).toContainText('測試預約');
  // Observe the genuine foreground heartbeat before the intentional uncertain
  // write. A pending write must suspend background refresh, so waiting for
  // a new bootstrap after it starts would depend on an uncontrolled race.
  const first=bootstraps[0];expect(first.portalIdle.operation).toBe('begin');
  await expect.poll(()=>bootstraps.some(b=>b.portalIdle?.operation==='check')).toBe(true);
  await expect.poll(()=>bookingReads).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#bookings')).toContainText('測試預約');
  expect(assertIdleBootstrapSequence(bootstraps,1)).toEqual([first.portalIdle.key]);
  if(scenario==='hide open rejection'){
   await page.getByRole('button',{name:'拒絕預約',exact:true}).click();
   await expect(page.getByRole('dialog')).toContainText('原預約資料');
  }else{
   await page.getByRole('button',{name:'確認預約',exact:true}).click();
   await expect(page.getByRole('button',{name:'重試相同操作'})).toBeVisible();
  }
  expect(bootstraps.some(b=>b.portalIdle?.operation==='check')).toBe(true);
  expect(assertIdleBootstrapSequence(bootstraps,1)).toEqual([first.portalIdle.key]);
  const beforeHidden=bootstraps.length;
  expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:1,login:0,logout:0,openWindow:0});
  await page.evaluate(()=>fixtureSetHidden(true));
  await page.clock.fastForward(30*60*1000+1000);
  await expect(page.locator('#bookings')).toBeEmpty();
  await expect(page.locator('#refresh')).toBeHidden();
  await expect(page.locator('#status')).toContainText('返回此頁時將自動重新登入');
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  expect(bootstraps).toHaveLength(beforeHidden);
  expect(assertIdleBootstrapSequence(bootstraps,1)).toEqual([first.portalIdle.key]);
  expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:1,login:0,logout:0,openWindow:0});
  expect(ids).toHaveLength(scenario==='hide open rejection'?0:1);
  await expect(page.locator('[data-frontdesk-rejection-dialog]')).toHaveCount(0);
  await expect(page.locator('#account')).toBeEmpty();
  // A different staff member is verified by the real bootstrap after return,
  // never by a button click or by retaining previous private DOM.
  if(different)await page.evaluate(()=>{window.liff.getIDToken=()=> 'verified-other';});
  await page.evaluate(()=>fixtureSetHidden(false));
  await expect.poll(()=>bootstraps.filter(b=>b.portalIdle?.operation==='begin').length).toBe(2);
  const [oldKey,newKey]=assertIdleBootstrapSequence(bootstraps,2);
  expect(oldKey).toBe(first.portalIdle.key);expect(newKey).not.toBe(oldKey);
  await expect(page.locator('#refresh')).toBeVisible();
  expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:2,login:0,logout:0,openWindow:0});
  if(scenario==='hide open rejection'){
   await expect(page.locator('[data-frontdesk-rejection-dialog]')).toHaveCount(0);
   expect(ids).toHaveLength(0);
  }else{
   expect(ids).toHaveLength(1); // returning never replays an uncertain write
   if(different)await expect(page.locator('#account')).toContainText('另一位櫃檯人員');
   if(same||different){
    await page.getByRole('button',{name:same?'重試相同操作':'確認預約',exact:true}).click();
    await expect(page.locator('#status')).toContainText('預約已確認');
    expect(ids).toHaveLength(2);
    expect(ids[0]===ids[1]).toBe(same);
   }else{
    await expect(page.getByRole('button',{name:'重新整理'})).toBeEnabled();
    await page.getByRole('button',{name:'重新整理'}).click();
    await expect(page.locator('#status')).toContainText('已更新櫃檯人員資格');
    expect(ids).toHaveLength(1);
   }
  }
  expect(assertIdleBootstrapSequence(bootstraps,2)).toEqual([oldKey,newKey]);
 });
}

test('FRONTDESK_ACCOUNT_COLLAPSE — keep the signed-in summary and notification draft',async({page})=>{
 await page.setViewportSize({width:320,height:844});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff"};'}));
 let staffId='opaque-fixture-staff-a', enabled=true;
 const writes=[];
 await page.route('https://fixture.supabase.co/**',async route=>{
  const input=route.request().postDataJSON();
  const data=input.action==='frontdesk.public'?{name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk'}}
   :input.action==='frontdesk.bootstrap'?{staff:{id:staffId,displayName:'測試櫃檯',status:'approved',permissionMode:'notify_only',receiveNotifications:enabled,allowNotificationToggle:true}}
   :input.action==='frontdesk.notifications.set'?(writes.push(input.enabled),enabled=input.enabled,{enabled}):null;
  if(!data)throw Error('Unexpected action '+input.action);
  await route.fulfill({contentType:'application/json',json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 const card=page.locator('#account'),summary=card.locator('details > summary');
 const toggle=card.getByRole('checkbox',{name:'接收 LINE 預約通知'});
 await expect(summary).toContainText('櫃檯身分');
 await expect(toggle).toBeChecked();
 await toggle.uncheck();
 await summary.press('Enter');
 await expect(toggle).toBeHidden();
 await expect(summary).toContainText('測試櫃檯');
 await expect(summary).toContainText('已核准');
 await expect(summary).toContainText('接收中');
 expect(writes).toEqual([]);
 await summary.press('Space');
 await expect(toggle).toBeVisible();
 await expect(toggle).not.toBeChecked();
 await card.getByRole('button',{name:'儲存通知設定'}).click();
 await expect(summary).toContainText('已暫停');
 expect(writes).toEqual([false]);
 // Read in the same browser task, before the deferred native toggle event.
 const saved=await summary.evaluate(el=>{
  el.click();
  return JSON.parse(sessionStorage.getItem('frontdesk.account.disclosure')).open;
 });
 expect(saved).toBe(false);
 await expect(toggle).toBeHidden();
 await page.reload();
 await expect(summary).toBeVisible();
 await expect(toggle).toBeHidden();
 staffId='opaque-fixture-staff-b';
 await page.getByRole('button',{name:'重新整理',exact:true}).click();
 await expect(toggle).toBeVisible();
 expect(writes).toEqual([false]);
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for(const {denialStatus,notifyOnly} of [{denialStatus:401},{denialStatus:403},{denialStatus:403,notifyOnly:true}])test('AC-FD-RT-002 — permission denial '+denialStatus+(notifyOnly?' switches to the still-authorized notification view':' clears protected content before a verified merchant redirect'),async({page})=>{
 let denied=false,readBack=0,release;
 const pendingRead=new Promise(resolve=>{release=resolve;});
 const target='https://desk-review.example.test/wait';
 await page.route('**/frontdesk/tab-alert-connection.js?*',route=>route.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(){window.denyDesk=()=>options.onDenied(null,'+denialStatus+');},clear(){}};}};'}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
  'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff"};'}));
 await page.route(target,route=>route.fulfill({contentType:'text/html',body:'<h1>等待審核</h1>'}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const input=route.request().postDataJSON();
  let data;
  if(input.action==='frontdesk.public')data={name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:1}};
  else if(input.action==='frontdesk.bootstrap'){
   if(denied){
    readBack++;
    expect(input.business).toBe('shop-a');expect(input.idToken).toBe('verified-staff');
    await pendingRead;
    data={staff:notifyOnly?{id:'10000000-0000-4000-8000-000000000002',status:'approved',permissionMode:'notify_only'}:{status:'suspended'},pendingRedirectUrl:target};
   }else data={staff:{id:'10000000-0000-4000-8000-000000000002',displayName:'測試櫃檯',status:'approved',permissionMode:'review'}};
  }else if(input.action==='frontdesk.sync.status')data={revision:'1'};
  else if(input.action==='frontdesk.bookings')data={bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',bookingDate:'2026-11-21',startTime:'09:30',name:'測試預約人',partySize:1}]};
  else throw Error('Unexpected action '+input.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#bookings')).toContainText('測試預約人');
 await page.waitForFunction(()=>typeof window.denyDesk==='function');
 denied=true;
 await page.evaluate(()=>window.denyDesk());
 try{
  await expect(page.locator('#bookings')).not.toContainText('測試預約人');
  await expect.poll(()=>readBack,{timeout:1500}).toBe(1);
 }finally{release();}
 if(notifyOnly){
  await expect(page.locator('#account')).toContainText('僅接收預約訊息');
  await expect(page).toHaveURL(/\/frontdesk\/\?business=shop-a$/);
 }else await expect(page).toHaveURL(target);
});

test('AC-FD-RT-003 — notification-only desk has an access watch without fetching bookings',async({page})=>{
 let suspended=false,watchInput;
 const target='https://desk-review.example.test/wait';
 await page.route('**/frontdesk/tab-alert-connection.js?*',route=>route.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(key){window.denyNotify=async()=>{await options.open(key,new AbortController().signal);options.onDenied(key,403);};},clear(){}};}};'}));
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
  'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"verified-staff"};'}));
 await page.route(target,route=>route.fulfill({contentType:'text/html',body:'<h1>等待審核</h1>'}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();
  let data;
  if(input.action==='frontdesk.public')data={name:'測試商家',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:1}};
  else if(input.action==='frontdesk.bootstrap')data=suspended?{staff:{status:'suspended'},pendingRedirectUrl:target}:
   {staff:{id:'10000000-0000-4000-8000-000000000002',status:'approved',permissionMode:'notify_only'}};
  else if(input.action==='frontdesk.sync.status'&&input.alertSnapshot?.accessOnly===true){watchInput=input;data={};}
  else throw Error('Notification-only mode requested '+input.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 await expect(page.locator('#account')).toContainText('僅接收預約訊息');
 await expect.poll(()=>page.evaluate(()=>typeof window.denyNotify),{timeout:1800}).toBe('function');
 suspended=true;
 await page.evaluate(()=>window.denyNotify());
 await expect(page).toHaveURL(target);
 expect(watchInput.alertSnapshot).toEqual({listen:true,accessOnly:true});
});

test('AC-FD-VIEW-GRANTS-001: merchant saves independent confirmed and modification permissions',async({page})=>{
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const staff=[
   {id:'reviewer',displayName:'櫃檯甲',status:'approved',permissionMode:'review',version:1,allowConfirmedBookings:true,allowModificationReview:true},
   {id:'second',displayName:'櫃檯乙',status:'approved',permissionMode:'review',version:1,allowConfirmedBookings:true,allowModificationReview:false}
  ];
  window.viewPermissionWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.staff.batch'){
    window.viewPermissionWrites.push(body);
    for(const update of body.updates)Object.assign(staff.find(x=>x.id===update.staffId),update,{version:2});
   }
   return {version:1,frontdesk:{},staff};
  }});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const reviewer=page.locator('.frontdesk-person').filter({hasText:'櫃檯甲'});
 await expect(reviewer.getByRole('group',{name:'可使用的預約分頁'})).toContainText('待確認不受這兩項設定影響');
 await reviewer.getByRole('checkbox',{name:'已確認預約',exact:true}).uncheck();
 await expect(reviewer.getByRole('checkbox',{name:'待審核修改',exact:true})).toBeChecked();
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect.poll(()=>page.evaluate(()=>window.viewPermissionWrites.map(x=>x.updates.map(y=>[
  y.staffId,y.allowConfirmedBookings,y.allowModificationReview,y.permissionMode
 ])))).toEqual([[['reviewer',false,true,'review']]]);
});

for(const [confirmed,modification] of [[false,true],[true,false],[false,false],[true,true]])test(
 `AC-FD-VIEW-GRANTS-002: own desk hides disabled tabs (${confirmed}/${modification})`,async({page})=>{
 const reads=[],tech='20000000-0000-4000-8000-000000000001',bookingViews={allowConfirmedBookings:confirmed,allowModificationReview:modification};
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 // Hold the first list response. Recording the request does not mean
 // that the desk finished loading or that its buttons are focusable.
 let releaseFirst;
 const listResponse=new Promise(resolve=>{releaseFirst=resolve;});
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=route.request().postDataJSON();let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review',...bookingViews},technicianWorkspace:true,sharedStores:[]};
  else if(p.action==='frontdesk.booking.technicians')data={business:'shop-a',storeName:'測試店',bookingViews,
   technicians:[{technicianId:tech,name:'10號',pendingCount:1,newCount:1}]};
  else if(p.action==='frontdesk.booking.technician.list'){
   reads.push(p.status);if(reads.length===1)await listResponse;data={bookings:[],nextCursor:null};
  }else if(p.action==='frontdesk.sync.status')data={revision:'1',bookingViews};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.setViewportSize({width:320,height:900});
 await page.goto(base+'/frontdesk/?business=shop-a');
 const tabs=page.getByRole('navigation',{name:'預約狀態'});
 await expect(tabs.getByRole('button',{name:'待確認',exact:true})).toHaveAccessibleDescription('核對與處理新預約');
 await expect(tabs.getByRole('button',{name:'待確認',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(tabs.getByRole('button',{name:'待確認',exact:true})).toContainText('目前查看');
 for(const [view,allowed] of [['confirmed',confirmed],['modification',modification]]){
  const tab=expect(tabs.locator('[data-view='+view+']'));
  if(allowed)await tab.toBeVisible();else await tab.toBeHidden();
 }
 // Existing synchronization may refresh the same authorized queue on startup.
 const initial=tabs.locator('[data-view=new]');
 try{
  await expect.poll(()=>[...new Set(reads)]).toEqual(['new']);
  await expect(initial).toBeDisabled();
 }finally{releaseFirst();}
 // The first sync revision triggers a second authorized load. During that
 // load the toolbar is hidden, even if its buttons are already unlocked.
 await expect.poll(()=>reads.slice(0,2)).toEqual(['new','new']);
 await expect(page.locator('.frontdesk-empty')).toBeVisible();
 await expect(initial).toBeVisible();
 await expect(initial).toBeEnabled();
 const geometry=await tabs.evaluate(nav=>({width:nav.clientWidth,scroll:nav.scrollWidth,rows:new Set([...nav.querySelectorAll('button:not([hidden])')].map(node=>node.offsetTop)).size}));
 expect(geometry.width).toBeGreaterThan(0);
 expect(geometry.scroll).toBeLessThanOrEqual(geometry.width+1);
 if(confirmed&&modification)expect(geometry.rows).toBeGreaterThan(1);
 const allowed=modification?'modification':confirmed?'confirmed':null;
 if(allowed) {
  const destination=tabs.locator('[data-view='+allowed+']');
  await expect(destination).toBeEnabled();
  await destination.focus();
  await expect(destination).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(destination).toHaveAttribute('aria-pressed','true');
  await expect(destination).toContainText('目前查看');
  await expect.poll(()=>[...new Set(reads)]).toEqual(['new',allowed]);
 }
});

for(const adopted of [false,true])test(
 `AC-FD-VIEW-GRANTS-007: live scope refresh hides protected DOM before reread (${adopted?'adopted':'home'})`,async({page})=>{
 const tech='20000000-0000-4000-8000-000000000001',staff='10000000-0000-4000-8000-000000000002';
 const active=adopted?'shop-b':'shop-a',reads=[];
 let bootstrapCount=0,releaseScope,blockNext=false,confirmed=true;
 const grants=()=>({allowConfirmedBookings:confirmed,allowModificationReview:true});
 await page.route('**/frontdesk/tab-alert-connection.js?*',r=>r.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(key){window.setDeskScope=(bookingViews,scope=key,complete=true)=>options.onSnapshot?.(scope,{complete,rows:[],bookingViews});},clear(){}};}};'}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=route.request().postDataJSON();let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:1}};
  else if(p.action==='frontdesk.bootstrap'){
   bootstrapCount++;
   if(blockNext){blockNext=false;await new Promise(resolve=>{releaseScope=resolve;});}
   data={staff:{id:staff,status:'approved',permissionMode:'review',...grants()},technicianWorkspace:true,
    sharedStores:adopted?[{business:'shop-b',name:'採用店'}]:[]};
  }else if(p.action==='frontdesk.booking.technicians')data={business:p.targetBusiness||'shop-a',storeName:'測試店',bookingViews:grants(),
   technicians:[{technicianId:tech,name:'10號',pendingCount:1,newCount:1,confirmedCount:confirmed?1:0}]};
  else if(p.action==='frontdesk.booking.technician.list'){
   reads.push([p.targetBusiness||'shop-a',p.status]);
   data={bookings:p.status==='confirmed'?[{id:'10000000-0000-4000-8000-000000000001',status:'confirmed',
    bookingDate:'2026-12-21',startTime:'09:30',name:'受保護預約',partySize:1}]:[],nextCursor:null};
  }else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.idle')data={};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a'+(adopted?'&targetBusiness=shop-b':''));
 const tabs=page.getByRole('navigation',{name:'預約狀態'}),tab=tabs.locator('[data-view=confirmed]');
 await expect(tab).toBeVisible();
 await tab.click();
 await expect(page.locator('#bookings')).toContainText('受保護預約');
 await page.evaluate(()=>window.setDeskScope({allowConfirmedBookings:false,allowModificationReview:true},'old-scope'));
 await expect(page.locator('#bookings')).toContainText('受保護預約');
 confirmed=false;blockNext=true;
 const old=bootstrapCount;
 try{
  await page.evaluate(isAdopted=>window.setDeskScope({allowConfirmedBookings:false,allowModificationReview:true},undefined,!isAdopted),adopted);
  await expect(page.locator('#bookings')).not.toContainText('受保護預約',{timeout:2000});
  await expect(tab).toBeHidden();
  await expect.poll(()=>bootstrapCount).toBeGreaterThan(old);
  // AC510: other visible states cannot be activated until the new grants load.
  expect(await tabs.locator('[data-view=modification]').isDisabled()).toBe(true);
 }finally{releaseScope?.();}
 await expect(tabs.locator('[data-view=new]')).toHaveAttribute('aria-pressed','true');
 await expect.poll(()=>reads.at(-1)).toEqual([active,'new']);
 await expect(tabs.locator('[data-view=modification]')).toBeEnabled();
 await expect(page).toHaveURL(/\/frontdesk\/\?business=shop-a/);
 confirmed=true;
 await page.evaluate(()=>window.setDeskScope({allowConfirmedBookings:true,allowModificationReview:true}));
 await expect(tab).toBeVisible();
});

test('shared edit form permits the primary on guest two, then reassigns and focuses guest one when removed',async({page})=>{
 await page.setViewportSize({width:390,height:780});
 await page.setContent('<dialog open aria-label="修改預約"></dialog>');
 await page.addScriptTag({path:path.resolve(__dirname,'../../frontdesk-edit-form.js')});
 await page.evaluate(()=>{
  const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
  window.frontdeskSlotReads=[];
  const ui=window.FrontdeskBookingEditForm({
   node,close:()=>{},feedback:node('p'),
   options:{bookingId:'demo',bookingDate:'2099-01-02',maxPartySize:3,primaryRequired:true,primaryTechnicianId:'primary',
    technicians:[{id:'primary',name:'主要技師',gender:'male'},{id:'other',name:'其他技師',gender:'female'}],
    services:[{id:'ordinary',name:'一般服務',type:'腳底',active:true},
     {id:'restricted',name:'限定服務',type:'指壓',active:true,femaleRequiresFemaleTechnician:true}],
    participants:[
     {position:1,gender:'female',technicianId:'other',items:[{serviceId:'ordinary',quantity:1},{serviceId:'restricted',quantity:1}]},
     {position:2,gender:'male',technicianId:'primary',items:[{serviceId:'ordinary',quantity:1}]},
    ]},
   loadSlots:async(participants)=>{
    window.frontdeskSlotReads.push(participants);
    return {bookingId:'demo',bookingDate:'2099-01-02',slots:[{startTime:'10:00',endTime:'11:00',available:true}]};
   },
  });
  document.querySelector('dialog').append(ui.form);
 });
 const form=page.getByRole('dialog',{name:'修改預約'}),first=form.locator('[data-edit-person="0"]'),second=form.locator('[data-edit-person="1"]');
 const lookup=form.getByRole('button',{name:'查看可預約時段'});
 await expect(lookup).toBeEnabled({timeout:1500});
 await lookup.click();
 await form.getByRole('button',{name:'10:00 ～ 11:00'}).click();
 await second.locator('summary').click();
 await second.getByRole('button',{name:'移除第 2 位預約人'}).click();
 await expect(first).toHaveAttribute('open','');
 await expect(first.locator('summary')).toContainText('主要技師');
 await expect(first.getByRole('status').filter({hasText:'已改為活動專屬技師'})).toBeFocused();
 await expect(first.getByText('限定服務',{exact:true})).toHaveCount(0);
 await expect(first.getByText('一般服務',{exact:true})).toBeVisible();
 await expect(form.getByRole('button',{name:'儲存修改'})).toBeDisabled();
 await expect(form.getByRole('button',{name:'10:00 ～ 11:00'})).toHaveCount(0);
 expect(await page.evaluate(()=>window.frontdeskSlotReads)).toHaveLength(1);
});

test('shared frontdesk companion form keeps the original member first and permits removing a guest',async({page})=>{
 await page.setViewportSize({width:390,height:780});
 await page.setContent('<dialog open aria-label="修改預約"></dialog>');
 await page.addScriptTag({path:path.resolve(__dirname,'../../frontdesk-edit-form.js')});
 await page.evaluate(()=>{
  const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el;};
  const ui=window.FrontdeskBookingEditForm({node,close:()=>{},feedback:node('p'),
   options:{bookingId:'demo',bookingDate:'2099-01-02',maxPartySize:3,companionOwnerLocked:true,
    technicians:[{id:'tech',name:'技師',gender:'female'}],services:[{id:'ordinary',name:'一般服務',type:'腳底',active:true}],
    participants:[{position:1,gender:'female',technicianId:'tech',items:[{serviceId:'ordinary',quantity:1}]},
     {position:2,gender:'female',technicianId:'tech',friendName:'合成好友',items:[{serviceId:'ordinary',quantity:1}]}]},
   loadSlots:async()=>({bookingId:'demo',bookingDate:'2099-01-02',slots:[]})});
  document.querySelector('dialog').append(ui.form);
 });
 const form=page.getByRole('dialog',{name:'修改預約'}),first=form.locator('[data-edit-person="0"]'),second=form.locator('[data-edit-person="1"]');
 await expect(first.getByRole('button',{name:'移除第 1 位預約人'})).toBeDisabled();
 await expect(first.getByText('這是好友同行預約',{exact:false})).toBeVisible();
 await second.locator('summary').click();
 await expect(second.getByRole('button',{name:'移除第 2 位預約人'})).toBeEnabled();
 await second.getByRole('button',{name:'移除第 2 位預約人'}).click();
 await expect(second).toHaveCount(0);
 await expect(first).toHaveCount(1);
});

test('frontdesk touch momentum catches an initially offscreen open required service before the bottom',async({browser})=>{
 const context=await browser.newContext({viewport:{width:390,height:720},hasTouch:true,isMobile:true,deviceScaleFactor:1});
 const page=await context.newPage();
 try{
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
   <dialog open aria-label="修改預約" style="top:0;left:0;margin:0;width:345px">
   <style>.frontdesk-edit-fields{height:300px;overflow:auto;overflow-anchor:none}
   [data-edit-person="0"]{min-height:440px}
   [data-edit-person="1"] [data-edit-required="service"]{min-height:140px}
   </style></dialog>`);
  for(const file of ['booking/required-scroll.js','frontdesk-edit-form.js'])await page.addScriptTag({path:path.resolve(__dirname,'../../'+file)});
  await page.evaluate(()=>{
   const node=(tag,text)=>{const el=document.createElement(tag);if(text)el.textContent=text;return el};
   // Simulate a webview without scrollend. Keep its native touch intent.
   const native=EventTarget.prototype.addEventListener;
   EventTarget.prototype.addEventListener=function(type,...rest){
    if(type==='scrollend'&&this.classList?.contains('frontdesk-edit-fields'))return;
    return native.call(this,type,...rest);
   };
   const ui=FrontdeskBookingEditForm({node,feedback:node('p'),close:()=>{},loadSlots:()=>{throw Error('unexpected lookup')},
    options:{bookingId:'demo',bookingDate:'2099-01-02',maxPartySize:3,technicians:[{id:'a',name:'甲技師'}],
     services:[{id:'foot',name:'腳底',type:'腳底',active:true}],
     participants:[{position:1,gender:'male',technicianId:'a',items:[{serviceId:'foot',quantity:1}]},
      {position:2,gender:'female',items:[]}]}});
   EventTarget.prototype.addEventListener=native;
   document.querySelector('dialog').append(ui.form);
   const body=ui.form.querySelector('.frontdesk-edit-fields');
   const tail=node('div');tail.style.height='1200px';body.append(tail);
   body.querySelector('[data-edit-person="1"]').open=true;
   body.scrollTop=0;
  });
  const body=page.locator('.frontdesk-edit-fields'),field=body.locator('[data-edit-person="1"] [data-edit-required="service"]');
  await expect(field).toBeVisible();
  const bounds=await body.boundingBox(),cdp=await context.newCDPSession(page);
  const dispatch=(type,y)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:y?[{x:bounds.x+20,y,id:1}]:[]});
  const start=bounds.y+240;
  await dispatch('touchStart',start);
  await dispatch('touchMove',start-20);
  await dispatch('touchMove',start-42);
  expect(await field.evaluate(el=>el.getBoundingClientRect().top>el.closest('.frontdesk-edit-fields').getBoundingClientRect().bottom)).toBe(true);
  await dispatch('touchEnd');
  const outcome=await page.evaluate(()=>new Promise(resolve=>{
   const scroll=document.querySelector('.frontdesk-edit-fields'),target=scroll.querySelector('[data-edit-person="1"] [data-edit-required="service"]');
   const initial=scroll.scrollTop,start=performance.now(),end=initial+target.getBoundingClientRect().bottom-scroll.getBoundingClientRect().top+60;
   function advance(now){
    const progress=Math.min(1,(now-start)/700);
    const outlined=target.classList.contains('booking-required-field-outline');
    if(outlined||progress===1){resolve({outlined,beforeEnd:progress<1,notBottom:scroll.scrollTop<scroll.scrollHeight-scroll.clientHeight-100});return;}
    scroll.scrollTop=initial+(end-initial)*progress;requestAnimationFrame(advance);
   }
   requestAnimationFrame(advance);
  }));
  expect(outcome).toEqual({outlined:true,beforeEnd:true,notBottom:true});
  await expect(body.locator('.booking-required-scroll-notice')).toContainText('第 2 位預約人');
  await expect(body.locator('.booking-required-scroll-notice')).toBeInViewport();
  await expect(body.locator('.booking-required-scroll-notice')).toBeFocused();
  await expect(body.locator('[data-edit-person="0"] [data-edit-service="foot"][aria-pressed="true"]')).toHaveCount(1);
 }finally{await context.close();}
});

test('ordinary desk shows the same expired-booking edit restriction while preserving review',async({page})=>{
 await page.setViewportSize({width:320,height:650});
 const calls=[],id='30000000-0000-4000-8000-000000009001',futureId='30000000-0000-4000-8000-000000009002';
 const booking={status:'pending',updatedAt:'2026-12-23T01:00:00+08:00',bookingDate:'2026-12-23',startTime:'10:00',endTime:'11:00',partySize:1,participants:[{position:1,technician:'技師甲',services:[{title:'腳底按摩',quantity:1}]}]};
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const p=route.request().postDataJSON();calls.push(p);
  let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(p.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review'}};
  else if(p.action==='frontdesk.source.stores')data={stores:[]};
  else if(p.action==='frontdesk.sync.status')data={revision:'1'};
  else if(p.action==='frontdesk.bookings')data={bookings:[{...booking,id,name:'已逾時預約',editUnavailableReason:'started'},{...booking,id:futureId,name:'未開始預約',editUnavailableReason:null}]};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a');
 const expired=page.locator('.frontdesk-card').filter({hasText:'已逾時預約'});
 const future=page.locator('.frontdesk-card').filter({hasText:'未開始預約'});
 await expect(expired).toContainText('已超過預約時間，請由管理端處理修改。');
 await expect(expired.getByRole('button',{name:'修改預約',exact:true})).toHaveCount(0);
 await expect(expired.getByRole('button',{name:'確認預約',exact:true})).toBeVisible();
 await expect(future.getByRole('button',{name:'修改預約',exact:true})).toBeVisible();
 expect(calls.filter(x=>x.action==='frontdesk.booking.edit.options')).toHaveLength(0);
});

// Render the genuine administration controls with an isolated read-only
// fixture; no staff, sign-in, or setting write takes place in this check.
for(const mode of ['light','dark'])test('UI-456 frontdesk settings control boundary '+mode,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<link rel="stylesheet" href="'+base+'/theme.css"><link rel="stylesheet" href="'+base+'/frontdesk/styles.css"><link rel="stylesheet" href="'+base+'/admin/frontdesk-settings/frontdesk-settings-page.css"><main id="root"></main>');
 await page.evaluate(mode=>{document.documentElement.dataset.frontdeskPage='true';document.documentElement.dataset.theme=mode;},mode);
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  window.controlAuditCalls=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   window.controlAuditCalls.push(action);return{version:1,frontdesk:{},staff:[]};
  }});
 });
 await page.locator('summary').click();
 const input=page.locator('[name=loginChannelId]');
 await expect(input).toBeVisible();
 const measured=await input.evaluate(el=>{
  const lum=s=>s.match(/[\d.]+/g).slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
  const css=getComputedStyle(el),a=lum(css.borderTopColor),b=lum(css.backgroundColor);return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
 });
 expect(measured).toBeGreaterThanOrEqual(3);
 await input.focus();
 await expect(input).toHaveCSS('outline-style','solid');
 expect(await page.evaluate(()=>window.controlAuditCalls.some(a=>/save|update|batch/.test(a)))).toBe(false);
});


test('AC505-083 shared and ordinary frontdesk form accepts alternate B, then requires an explicit compatible choice when last designation removed',async({page})=>{
 await page.setViewportSize({width:390,height:780});
 await page.setContent('<dialog open aria-label="修改預約"></dialog>');
 await page.addScriptTag({path:path.resolve(__dirname,'../../frontdesk-edit-form.js')});
 await page.evaluate(()=>{
  const node=(tag,text)=>{const e=document.createElement(tag);if(text)e.textContent=text;return e;};
  window.frontdeskSlotReads=[];
  const ui=window.FrontdeskBookingEditForm({node,close:()=>{},feedback:node('p'),
   options:{bookingId:'demo',bookingDate:'2099-01-02',maxPartySize:3,primaryRequired:true,primaryTechnicianId:'a',primaryTechnicianIds:['a','b'],
    technicians:[{id:'a',name:'A',gender:'male'},{id:'b',name:'B',gender:'female'},{id:'c',name:'C',gender:'female'}],
    services:[{id:'ordinary',name:'一般服務',type:'腳底',active:true},{id:'restricted',name:'女客限定服務',type:'指壓',active:true,femaleRequiresFemaleTechnician:true}],
    participants:[{position:1,gender:'female',technicianId:'c',items:[{serviceId:'ordinary',quantity:1},{serviceId:'restricted',quantity:1}]},
     {position:2,gender:'female',technicianId:'b',items:[{serviceId:'ordinary',quantity:1}]}]},
   loadSlots:async(participants)=>{
    window.frontdeskSlotReads.push(participants);
    return {bookingId:'demo',bookingDate:'2099-01-02',slots:[{startTime:'19:00',endTime:'20:00',available:true}]};
   },
  });
  document.querySelector('dialog').append(ui.form);
 });
 const form=page.getByRole('dialog',{name:'修改預約'}),first=form.locator('[data-edit-person="0"]'),second=form.locator('[data-edit-person="1"]');
 const lookup=form.getByRole('button',{name:'查看可預約時段'}),choice=first.locator('[data-edit-input="technician"]');
 await expect(lookup).toBeEnabled();
 await lookup.click();await form.getByRole('button',{name:'19:00 ～ 20:00'}).click();
 await second.locator('summary').click();await second.getByRole('button',{name:'移除第 2 位預約人'}).click();
 await expect(first).toHaveAttribute('open','');
 await expect(choice).toHaveValue('c');
 await expect(choice.locator('option[value="b"]')).toContainText('活動專屬技師');
 await expect(choice.locator('option[value="a"]')).toHaveCount(0);
 await expect(first.getByText('女客限定服務',{exact:true})).toBeVisible();
 await expect(lookup).toBeDisabled();
 await expect(form.getByRole('button',{name:'儲存修改'})).toBeDisabled();
 await expect(form.getByRole('button',{name:'19:00 ～ 20:00'})).toHaveCount(0);
 await choice.selectOption('b');
 await expect(lookup).toBeEnabled();await lookup.click();
 const reads=await page.evaluate(()=>window.frontdeskSlotReads);
 expect(reads).toHaveLength(2);
 expect(reads[0].map(x=>x.technicianId)).toEqual(['c','b']);
 expect(reads[1].map(x=>x.technicianId)).toEqual(['b']);
 expect(reads[1][0].items.map(x=>x.serviceId)).toEqual(['ordinary','restricted']);
});

for(const deepLink of [false,true])test('AC-456-DESK '+(deepLink?'no-show deep link':'authorized workspace')+' distinguishes status from instructions',async({page})=>{
 const checkRecord=require('./validation/456-desk.cjs');
 const tech='20000000-0000-4000-8000-000000000001',id='10000000-0000-4000-8000-000000000001';
 const bookingViews={allowConfirmedBookings:true,allowModificationReview:true};
 const row={id,name:'合成甲',status:'pending',updatedAt:'2099-01-01T09:00:00+08:00',startAt:'2099-01-02T10:00:00',endAt:'2099-01-02T11:00:00',
  participants:[{position:1,technician:'10號',services:[{title:'合成服務'}],note:'無法取消'}],phone:'0900000000',note:'未確認爽約'};
 await page.route('https://**',r=>r.abort());
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-staff'};"}));
 await page.route('https://fixture.supabase.co/**',route=>{
  const input=route.request().postDataJSON();
  let data;
  if(input.action==='frontdesk.public')data={name:'合成店',frontdesk:{enabled:true,liffId:'2010999999-desk'}};
  else if(input.action==='frontdesk.bootstrap')data={staff:{status:'approved',permissionMode:'review',...bookingViews},technicianWorkspace:true,sharedStores:[]};
  else if(input.action==='frontdesk.booking.technicians')data={business:'shop-a',storeName:'合成店',bookingViews,
   technicians:[{technicianId:tech,name:'10號',newCount:1,confirmedCount:1,modificationCount:1}]};
  else if(input.action==='frontdesk.booking.technician.list'){
   data={bookings:[{...row,status:input.status==='confirmed'?'confirmed':'pending',reviewKind:input.status==='modification'?'modification':'new'}]};
  }else if(input.action==='frontdesk.bookings'){
   expect(input.bookingId).toBe(id);data={bookings:[{...row,status:'no_show'}]};
  }else if(input.action==='frontdesk.sync.status')data={revision:'1',bookingViews};
  else if(input.action==='frontdesk.history')data={items:[]};
  else throw Error(input.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a'+(deepLink?'&bookingId='+id:''));
 const card=page.locator('#bookings .frontdesk-card');
 if(deepLink){
  await checkRecord(card,'no_show');
  await expect(card.locator('button')).toHaveCount(0);
  await expect(card.locator('.frontdesk-badge')).toHaveText('爽約');
  return;
 }
 await expect(card.locator('.frontdesk-badge')).toHaveText('待確認');
 await checkRecord(card,'pending',{workload:true});
 const {checkTone}=require('./booking-tone.cjs');
 const reject=card.getByRole('button',{name:'拒絕預約',exact:true});
 await reject.click();
 const original=page.getByRole('dialog').locator('.frontdesk-original-booking');
 await expect(original.getByText('狀態：待確認',{exact:true})).toBeVisible();
 for(const width of [320,390,768,1280]){
  await page.setViewportSize({width,height:844});
  for(const theme of ['light','dark']){
   await page.evaluate(mode=>window.LumenTheme.set(mode),theme);
   await checkTone(original,'pending','strong',theme,width);
  }
 }
 await page.keyboard.press('Escape');
 await expect(reject).toBeFocused();
 await page.locator('#frontdeskStatusTabs [data-view="modification"]').click();
 await expect(card.locator('.frontdesk-review-kind')).toHaveText('修改預約');
 await checkRecord(card);
 await card.getByRole('button',{name:'拒絕修改預約',exact:true}).click();
 await expect(original).toBeVisible();
 expect(await original.getAttribute('data-booking-tone')).toBeNull();
 await expect(original).not.toContainText('狀態：待確認');
 await page.keyboard.press('Escape');
 await page.locator('#frontdeskStatusTabs [data-view="confirmed"]').click();
 await expect(card.locator('.frontdesk-badge')).toHaveText('已確認');
 await checkRecord(card);
});

test('AC-456-DESK history colors current bookings separately from staff actions and replacements',async({page})=>{
 const {checkTone}=require('./booking-tone.cjs');
 await page.emulateMedia({reducedMotion:'reduce'});
 await page.route('https://**',route=>route.abort());
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
  body:'window.liff={init:async()=>{},isLoggedIn:()=>true,isInClient:()=>true,getIDToken:()=>"synthetic-manager"};'}));
 const booking={name:'合成客人',bookingDate:'2026-11-19',startTime:'09:30',endTime:'10:30',partySize:1,
  participants:[{position:1,technician:'10號',services:[{title:'合成項目'}]}]};
 const item=(n,currentStatus,fields={})=>({bookingId:'10000000-0000-4000-8000-00000000000'+n,actorName:'合成櫃檯',
  actionAt:'2026-11-18T01:30:00Z',currentStatus,booking:{...booking,status:currentStatus,...fields}});
 const reads=[];
 await page.route('https://fixture.supabase.co/**',route=>{
  const {action,status,business}=route.request().postDataJSON();
  expect(business).toBe('shop-a');
  let data;
  if(action==='platform.frontdesk.access')data={application:{status:'approved'},tenant:{name:'合成店',slug:business,
   status:'active',expired:false,onboarding:{adminReady:true},features:{booking:true,frontdesk:true}}};
  else if(action==='platform.frontdesk.get')data={version:1,frontdesk:{enabled:true,loginChannelId:'2010999999',
   liffId:'2010999999-desk',messagingChannelId:'2010888888'},staff:[]};
  else if(action==='platform.frontdesk.history.list'){
   reads.push(status);
   data={status,items:status==='confirmed'?[
    item(1,'pending'),item(2,'no_show'),item(3,'pending',{reviewKind:'modification'}),
    item(4,'pending',{cancellationPending:true}),item(5,'confirmed',{note:'未確認爽約'}),
   ]:['no_show','confirmed'].map((state,i)=>({...item(i+6,'rejected'),rejectionReason:'unrecorded_phone_booking',
    phoneBooking:{...booking,name:'合成現場預約',status:state}}))};
  }else throw Error(action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/admin/frontdesk-settings/?business=shop-a');
 const panel=page.locator('#frontdesk-history-panel'),cards=panel.locator('.frontdesk-history-card');
 await page.getByRole('tab',{name:'確認預約'}).click();
 await expect(cards).toHaveCount(5);
 await expect(cards.nth(1)).toContainText('目前狀態：爽約');
 const verify=async(record,tone)=>{
  await expect(record).toHaveAttribute('data-booking-tone',tone);
  for(const width of [320,390,768,1280])for(const theme of ['light','dark']){
   await page.setViewportSize({width,height:860});
   await page.evaluate(mode=>window.LumenTheme.set(mode),theme);
   await checkTone(record,tone,'.frontdesk-history-state',theme,width);
   const ink=await record.evaluate(el=>getComputedStyle(el).color);
   await expect(record.locator('.frontdesk-history-participant p').first()).toHaveCSS('color',ink);
  }
 };
 await verify(cards.nth(0).locator('.frontdesk-history-current'),'pending');
 await verify(cards.nth(1).locator('.frontdesk-history-current'),'no_show');
 await expect(panel.locator('[data-booking-tone]')).toHaveCount(2);
 await expect(panel.locator('[data-booking-tone] h4')).toHaveCount(0);
 await page.getByRole('tab',{name:'拒絕預約'}).click();
 await expect(cards).toHaveCount(2);
 await verify(cards.first().locator('.frontdesk-history-replacement'),'no_show');
 await expect(panel.locator('[data-booking-tone]')).toHaveCount(1);
 await expect(cards.first().locator('.frontdesk-history-current')).toContainText('合成客人');
 await expect(cards.first().locator('[data-booking-tone]')).not.toContainText('合成客人');
 expect(reads).toEqual(['confirmed','rejected']);
});

async function openDeskCodeReview(page,submitted=5,matches=4,adopted=false){
 const writes=[],scan='10000000-0000-4000-8000-000000000001';
 const state={staffId:scan,revision:1,queries:0,reads:0};
 const codes=['1234567890','bbbbb00001','ccc0011223','fff0011223','0000011223'].slice(0,submitted);
 const bookings=codes.slice(0,4).map((bookingCode,i)=>({id:'10000000-0000-4000-8000-00000000000'+(i+1),
  bookingCode,reviewKind:'new',cancellationPending:false,status:'pending',updatedAt:'2026-11-18T12:00:00+08:00',
  startAt:'2027-01-02T11:30:00',startTime:'11:30',name:'合成',services:[]}));
 await page.setViewportSize({width:320,height:720});
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>"fixture"}'}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const b=route.request().postDataJSON();let data;
  if(b.action==='frontdesk.public')data={name:'合成商家',frontdesk:{enabled:true,liffId:'2010999999-desk',codeSearch:true}};
  else if(b.action==='frontdesk.bootstrap'){
   await state.hold;
   data={staff:{id:state.staffId,displayName:'櫃檯',status:'approved',permissionMode:state.downgraded?'notify_only':'review'}};
   if(adopted)data.sharedStores=[{business:'shop-b',name:'合成乙店'}];
  }
  else if(b.action==='frontdesk.sync.status')data={revision:String(state.revision)};
  else if(b.action==='frontdesk.bookings'){
   if(b.bookingCodes){state.queries++;expect(b.bookingCodes).toEqual(codes);}else state.reads++;
   if(b.bookingCodes){
    expect(b.business).toBe('shop-a');
    expect(b.targetBusiness).toBe(adopted?'shop-b':undefined);
    expect(b.deskScan).toBeUndefined();
   }
   data={bookings:b.bookingCodes?(state.results??bookings.slice(0,matches)):bookings,limit:submitted,merchant:state.merchant||'合成商家'};
  }else if(b.action==='frontdesk.booking.update'){
   writes.push(b);data={booking: {...bookings.find(x=>x.id===b.bookingId),status:'confirmed'}};
  }else throw Error(b.action);
  await route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,data})});
 });
 await page.goto(base+'/frontdesk/?business=shop-a'+(adopted?'&targetBusiness=shop-b':''));
 const input=page.getByLabel('預約識別碼',{exact:true});
 await expect(page.locator('.frontdesk-code-label').first()).toContainText(codes[0]);
 await expect.poll(()=>state.reads).toBeGreaterThanOrEqual(2);
 await expect(page.locator('#frontdeskBookingView')).toBeEnabled();
 return {state,input,writes,codes,scan,bookings};
}

for(const adopted of [false,true])test('AC456-LOOKUP pending results keep their own tone for '+(adopted?'adopted':'ordinary')+' stores',async({page})=>{
 const {checkTone,ratio}=require('./booking-tone.cjs');
 const {input,writes,codes,state}=await openDeskCodeReview(page,5,4,adopted);
 state.merchant='合成商家'+'VeryLongStore'.repeat(5);
 const search=page.locator('#frontdeskCodeSearch button'),dialog=page.locator('#frontdeskCodeResults');
 const rows=dialog.locator('#frontdeskCodeRows article');
 await input.fill(codes.join(' '));await search.focus();await page.keyboard.press('Enter');
 await expect(rows).toHaveCount(4);
 expect(await rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.bookingTone||null))).toEqual(Array(4).fill('pending'));
 await expect(rows.locator('strong')).toHaveText(codes.slice(0,4).map(code=>'預約識別碼 '+code));
 await expect(rows.locator('small')).toHaveText(Array(4).fill('待確認 · 2027-01-02 11:30'));
 await expect(dialog.locator('[data-booking-tone]')).toHaveCount(4);
 await expect(page.locator('#frontdeskCodeTitle')).toBeFocused();
 for(const theme of ['light','dark']){
  const closePaint=await dialog.evaluate((d,mode)=>{
   document.documentElement.dataset.theme=mode;
   const css=getComputedStyle(d.querySelector('#frontdeskCodeClose'));
   return [css.color,css.backgroundColor];
  },theme);
  expect.soft(ratio(...closePaint),theme+' close contrast at theme change').toBeGreaterThanOrEqual(4.5);
  for(const [width,px] of [[320,16],[320,32],[390,16],[768,16],[1280,16]]){
   await page.setViewportSize({width,height:720});
   await page.evaluate(size=>document.documentElement.style.fontSize=size+'px',px);
   await checkTone(rows.first(),'pending','small',theme,width);
   if(width===320&&px===16){
    const tail=await dialog.locator('#frontdeskCodeConfirm').evaluate(button=>{
     const text=button.firstChild,range=document.createRange();
     range.setStart(text,text.length-2);range.setEnd(text,text.length);
     return [...range.getClientRects()].map(rect=>rect.top);
    });
    expect.soft(new Set(tail).size,theme+' 320px keeps 通知 together').toBe(1);
   }
   expect(await dialog.evaluate(d=>{
    const cards=[...d.querySelectorAll('article')],sample=getComputedStyle(cards[0]);
    return d.scrollWidth<=d.clientWidth&&cards.every(card=>{
     const css=getComputedStyle(card);
     return card.scrollWidth<=card.clientWidth&&css.backgroundColor===sample.backgroundColor&&
      [...card.children].every(child=>getComputedStyle(child).color===sample.color)&&
      ['Top','Right','Bottom','Left'].every(side=>parseFloat(css['border'+side+'Width'])>=1&&css['border'+side+'Color']===sample.borderTopColor);
    });
   }),theme+' '+width+'px / '+px+'px').toBe(true);
  }
 }
 await page.keyboard.press('Tab');await expect(page.locator('#frontdeskCodeConfirm')).toBeFocused();
 await page.keyboard.press('Tab');await expect(page.locator('#frontdeskCodeClose')).toBeFocused();
 await page.keyboard.press(adopted?'Enter':'Escape');await expect(dialog).toBeHidden();await expect(search).toBeFocused();
 expect(state.queries).toBe(1);expect(writes).toHaveLength(0);
});

test('AC456-LOOKUP never renders a non-reviewable result as pending',async({page})=>{
 const {input,writes,codes,state,bookings}=await openDeskCodeReview(page);
 for(const invalid of [{status:'no_show'},{status:'confirmed'},{reviewKind:'modification'},{cancellationPending:true}]){
  state.results=[{...bookings[0],...invalid}];
  await input.fill(codes.join(' '));await input.press('Enter');
  await expect(page.locator('#frontdeskCodeHint')).toHaveText('無法核對預約，請重新搜尋。');
  await expect(page.locator('#frontdeskCodeResults')).toBeHidden();
  await expect(page.locator('#frontdeskCodeRows article')).toHaveCount(0);
 }
 expect(state.queries).toBe(4);expect(writes).toHaveLength(0);
});

for(const adopted of [false,true])test('AC456-LOOKUP mixed results confirm only new bookings for '+(adopted?'adopted':'ordinary')+' stores',async({page})=>{
 const {checkTone,setTheme}=require('./booking-tone.cjs');
 const {state,input,writes,codes,bookings}=await openDeskCodeReview(page,5,4,adopted);
 state.results=bookings.map((b,i)=>i===1?b:{...b,status:['no_show','pending','completed','rejected'][i],codeReadOnly:true});
 await input.fill(codes.join(' '));await input.press('Enter');
 const dialog=page.locator('#frontdeskCodeResults'),rows=dialog.locator('#frontdeskCodeRows article');
 await expect(dialog).toContainText('待確認 1 筆，未命中 1 筆');
 await expect(rows.locator('small')).toHaveText(['爽約','待確認','已完成','已拒絕'].map(label=>label+' · 2027-01-02 11:30'));
 expect(await rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.bookingTone||null))).toEqual(['no_show','pending',null,null]);
 for(const theme of ['light','dark']){
  await setTheme(page,theme);
  await checkTone(rows.first(),'no_show','small',theme,320);
  await checkTone(rows.nth(1),'pending','small',theme,320);
 }
 const confirm=dialog.getByRole('button',{name:'一次確認 1 筆預約並通知',exact:true});
 await expect(confirm).toBeEnabled();
 await confirm.evaluate(button=>{button.click();button.click();});
 await expect(dialog).toContainText('已確認 1 筆，未確認 1 筆');
 expect(state.queries).toBe(1);expect(writes).toHaveLength(1);
 expect(writes[0]).toMatchObject({business:'shop-a',bookingId:bookings[1].id,bookingCodes:[codes[1]],
  status:'confirmed',expectedUpdatedAt:bookings[1].updatedAt});
 expect(writes[0].targetBusiness).toBe(adopted?'shop-b':undefined);
 expect(writes[0].deskScan).toBeUndefined();
 await expect(dialog.locator('[data-booking-tone]')).toHaveCount(0);
});

test('AC456-LOOKUP read-only results keep their statuses and return focus without a confirmation',async({page})=>{
 const {state,input,writes,codes,bookings}=await openDeskCodeReview(page,4,4);
 state.results=bookings.map((b,i)=>({...b,status:['confirmed','cancelled','completed','no_show'][i],codeReadOnly:true}));
 const search=page.locator('#frontdeskCodeSearch button'),dialog=page.locator('#frontdeskCodeResults');
 await input.fill(codes.join(' '));await search.focus();await page.keyboard.press('Enter');
 await expect(dialog).toContainText('待確認 0 筆，未命中 0 筆');
 await expect(dialog.locator('article small')).toHaveText(['已確認','已取消','已完成','爽約'].map(label=>label+' · 2027-01-02 11:30'));
 await expect(dialog.locator('[data-booking-tone]')).toHaveCount(1);
 await expect(dialog.locator('[data-booking-tone="no_show"]')).toContainText('爽約');
 await expect(page.locator('#frontdeskCodeConfirm')).toBeHidden();
 await page.keyboard.press('Tab');await expect(page.locator('#frontdeskCodeClose')).toBeFocused();
 await page.keyboard.press('Enter');await expect(search).toBeFocused();
 expect(state.queries).toBe(1);expect(writes).toHaveLength(0);
});

for(const found of [2,0])test('AC513-SIGNAL desk receives three, confirms only '+found+' without a second prompt',async({page})=>{
 const {input,codes,writes,scan}=await openDeskCodeReview(page,3,found);
 await input.fill(codes.join(' '));await input.press('Enter');
 const dialog=page.locator('#frontdeskCodeResults');
 if(!found){
  await expect(dialog).toContainText('找不到符合的待確認預約');
  await expect(page.locator('#frontdeskCodeConfirm')).toBeHidden();
 }else{
  await expect(dialog).toContainText('待確認 2 筆，未命中 1 筆');
  await dialog.getByRole('button',{name:'一次確認 2 筆預約並通知',exact:true}).click();
  await expect(dialog).toContainText('已確認 2 筆，未確認 1 筆');
 }
 expect(writes.map(b=>b.bookingCodes[0])).toEqual(codes.slice(0,found));
 expect(writes.every(b=>b.deskScan===undefined&&b.status==='confirmed')).toBe(true);
});

test('AC519 one narrow-screen review searches five codes, reports misses and uses only the displayed matches',async({page})=>{
 const {input,writes,codes,scan}=await openDeskCodeReview(page);
 await input.fill('1234567890 1234567890');await input.press('Enter');
 await expect(page.locator('#frontdeskCodeHint')).toContainText('不重複');
 // The toolbar's mobile refresh rule must not consume the code input's row.
 const search=page.getByRole('button',{name:'搜尋',exact:true});
 for(const width of [320,390,650,651]){
  await page.setViewportSize({width,height:720});
  const contentWidth=await input.evaluate(el=>{
   const style=getComputedStyle(el);
   return el.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
  });
  expect.soft(contentWidth,'ten characters and clear control at '+width).toBeGreaterThanOrEqual(130);
  expect.soft(await search.evaluate(el=>el.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44);
  if(width<=650)expect.soft(await page.locator('#refresh').evaluate(el=>el.clientWidth)).toBeGreaterThan(width/2);
 }
 await page.setViewportSize({width:320,height:720});
 await input.fill(codes.join(' '));await search.click();
 const dialog=page.locator('#frontdeskCodeResults');
 await expect(dialog).not.toContainText('LINE 查驗');
 await expect(dialog).toContainText('待確認 4 筆，未命中 1 筆');
 expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
 for(const code of codes.slice(0,4))await expect(dialog).toContainText(code);
 await expect(dialog).not.toContainText(codes[4]);
 expect(writes).toHaveLength(0);
 const prompts=[];
 page.on('dialog',async d=>{prompts.push(d.type());await d.dismiss();});
 await expect(dialog.locator('#frontdeskCodeTitle')).toBeFocused();
 await page.keyboard.press('Enter');
 expect(writes).toHaveLength(0);
 const confirm=dialog.getByRole('button',{name:'一次確認 4 筆預約並通知',exact:true});
 for(const theme of ['light','dark']){
  await page.evaluate(value=>document.documentElement.dataset.theme=value,theme);
  const contrast=await confirm.evaluate(el=>{
   const lightness=color=>color.match(/\d+/g).slice(0,3).reduce((sum,c,i)=>{
    const v=Number(c)/255;
    return sum+[.2126,.7152,.0722][i]*(v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
   },0);
   const css=getComputedStyle(el),fg=lightness(css.color),bg=lightness(css.backgroundColor);
   return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05);
  });
  expect.soft(contrast,theme+' confirmation contrast').toBeGreaterThanOrEqual(4.5);
 }
 await confirm.click();
 await page.locator('#frontdeskCodeConfirm').evaluate(button=>button.click());
 expect(prompts).toEqual([]);
 await expect(dialog).toContainText('已確認 4 筆，未確認 1 筆');
 await expect(dialog.locator('[data-booking-tone]')).toHaveCount(0);
 expect(writes.map(x=>x.bookingCodes[0])).toEqual(codes.slice(0,4));
 expect(writes.every(x=>x.deskScan===undefined&&x.status==='confirmed')).toBe(true);
 expect(new Set(writes.map(x=>x.requestId)).size).toBe(4);
 await expect(page.locator('#frontdeskCodeConfirm')).toBeHidden();
 await page.locator('#frontdeskCodeClose').click();
 await expect(page.locator('#frontdeskCodeRows')).toBeEmpty();
 await expect(search).not.toBeFocused();
});


test('AC519 a revision can restore only the same reviewer’s text and never reuse an old confirmation',async({page})=>{
 const {state,input,writes,codes}=await openDeskCodeReview(page);
 const search=page.locator('#frontdeskCodeSearch button'),confirm=page.locator('#frontdeskCodeConfirm');
 const dialog=page.locator('#frontdeskCodeResults'),text=codes.join(' ');
 const sync=async()=>{
  state.revision++;
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 };
 await input.fill(text);await search.click();
 await expect(confirm).toBeVisible();
 let resume;
 state.hold=new Promise(resolve=>{resume=resolve;});
 try{
  await sync();
  await expect(search).toBeDisabled();
  await expect(confirm).toBeHidden();
  await expect(dialog).toBeHidden();
 }finally{resume();}
 await expect(search).toBeEnabled();
 // Flush the modal's queued close event before checking the restored text.
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
 await expect(input).toHaveValue(text);
 await expect(search).not.toBeFocused();
 await expect(page.locator('#frontdeskCodeHint')).toContainText('重新搜尋');
 expect(state.queries).toBe(1);
 await search.click();
 await expect(confirm).toBeVisible();
 state.staffId='20000000-0000-4000-8000-000000000002';
 await sync();await expect(dialog).toBeHidden();
 await expect(search).toBeEnabled();
 await expect(input).toHaveValue('');
 await input.fill(text);
 state.downgraded=true;await sync();
 await expect(input).toBeHidden();await expect(input).toHaveValue('');
 await expect(search).not.toBeFocused();
 expect(state.queries).toBe(2);
 expect(writes).toEqual([]);
});

test('AC513-ENTRIES desk search shows other sources, never confirms a closed booking',async({page})=>{
 const {state,input,writes,codes,bookings}=await openDeskCodeReview(page,3,3);
 state.results=bookings.map((b,i)=>({...b,deskScan:undefined,status:['pending','confirmed','cancelled'][i],codeReadOnly:i!==0}));
 await input.fill(codes.join(' '));await input.press('Enter');
 const dialog=page.locator('#frontdeskCodeResults');
 await expect(dialog).toContainText('已確認');
 await expect(dialog).toContainText('已取消');
 await dialog.getByRole('button',{name:'一次確認 1 筆預約並通知',exact:true}).click();
 await expect(dialog).toContainText('已確認 1 筆，未確認 0 筆');
 expect(writes.map(x=>x.bookingCodes[0])).toEqual([codes[0]]);
});

test('AC-434-004: granting and revoking direct edits keeps each desk reviewer’s existing tabs',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 await page.goto(base+'/frontdesk/');
 await page.setContent('<main id="root"></main>');
 await page.addScriptTag({url:base+'/frontdesk-conflict-cadence.js'});
 await page.addScriptTag({url:base+'/admin/frontdesk-settings.js'});
 await page.evaluate(()=>{
  const staff=['甲','乙'].map((name,i)=>({id:name,displayName:'櫃檯'+name,status:'approved',permissionMode:'review',version:1,
   allowConfirmedBookings:true,allowModificationReview:!!i,allowBookingEdit:true}));
  window.editPermissionWrites=[];
  window.FrontdeskSettings.mount({root:document.getElementById('root'),business:'shop-a',request:async(action,body)=>{
   if(action==='platform.frontdesk.staff.batch'){
    window.editPermissionWrites.push(body);
    for(const update of body.updates)Object.assign(staff.find(x=>x.id===update.staffId),update,{version:2});
   }
   return {version:1,frontdesk:{},staff};
  }});
 });
 await page.locator('summary').click();
 await page.getByRole('tab',{name:'櫃檯人員申請與權限'}).click();
 const person=name=>page.locator('.frontdesk-person').filter({hasText:'櫃檯'+name});
 const edit=name=>person(name).getByRole('checkbox',{name:'修改預約',exact:true});
 await edit('甲').uncheck();
 await expect(person('甲').getByRole('checkbox',{name:'已確認預約',exact:true})).toBeChecked();
 await expect(person('甲').getByRole('checkbox',{name:'待審核修改',exact:true})).not.toBeChecked();
 await expect(edit('乙')).toBeChecked();
 await page.getByRole('button',{name:'儲存所有人員權限'}).click();
 await expect.poll(()=>page.evaluate(()=>window.editPermissionWrites.map(x=>x.updates.map(y=>[
  y.staffId,y.allowBookingEdit,y.allowConfirmedBookings,y.allowModificationReview
 ])))).toEqual([[['甲',false,true,false]]]);
});

for(const adopted of [false,true])test(
 `AC-434-005: edit-only revocation closes the draft and retains confirmed data (${adopted?'adopted':'home'})`,async({page})=>{
 await page.setViewportSize({width:adopted?390:1280,height:820});
 await page.emulateMedia({colorScheme:adopted?'dark':'light'});
 const id='10000000-0000-4000-8000-000000000001',tech='20000000-0000-4000-8000-000000000001';
 const staff='10000000-0000-4000-8000-000000000002',version='2099-01-01T01:00:00+08:00';
 const reads=[];let allowed=true,denied=false;
 const scope=()=>({allowConfirmedBookings:true,allowModificationReview:false,allowBookingEdit:allowed});
 await page.route('**/frontdesk/tab-alert-connection.js?*',r=>r.fulfill({contentType:'text/javascript',body:
  'window.FrontdeskTabAlertConnection={mount(options){return {setScope(key){window.setDeskScope=bookingViews=>options.onSnapshot?.(key,{complete:true,rows:[],bookingViews});},clear(){}};}};'}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'verified-staff'};"}));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=route.request().postDataJSON();reads.push(p);let data;
  if(p.action==='frontdesk.public')data={name:'測試店',frontdesk:{enabled:true,liffId:'2010999999-desk',idlePolicyVersion:1}};
  else if(p.action==='frontdesk.bootstrap')data={staff:{id:staff,status:'approved',permissionMode:'review',...scope()},technicianWorkspace:true,
    sharedStores:adopted?[{business:'shop-b',name:'採用店'}]:[]};
  else if(p.action==='frontdesk.booking.technicians')data={business:p.targetBusiness||'shop-a',storeName:'測試店',bookingViews:scope(),
   technicians:[{technicianId:tech,name:'10號',pendingCount:0,newCount:0,confirmedCount:1}]};
  else if(p.action==='frontdesk.booking.technician.list')data={bookings:p.status==='confirmed'?[{id,updatedAt:version,status:'confirmed',
   bookingDate:'2099-01-02',startTime:'10:00',name:'可查看預約',partySize:1,
   participants:[{position:1,technician:'10號',services:[{title:'一般',quantity:1}]}]}]:[],nextCursor:null};
  else if(p.action==='frontdesk.booking.edit.options'){
   if(denied)return route.fulfill({status:403,json:{ok:false,error:{code:'FRONTDESK_EDIT_FORBIDDEN',message:'未取得修改預約權限。'}}});
   data={bookingId:id,updatedAt:version,bookingDate:'2099-01-02',startTime:'10:00',maxPartySize:2,
    technicians:[{id:tech,name:'10號'}],services:[{id:'service',name:'一般',type:'一般',priceAmount:800,active:true}],
    participants:[{position:1,technicianId:tech,items:[{serviceId:'service',quantity:1,title:'一般'}]}]};
  }else if(p.action==='frontdesk.sync.status')data={revision:'1',bookingViews:scope()};
  else if(p.action==='frontdesk.idle')data={};
  else throw Error(p.action);
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/frontdesk/?business=shop-a'+(adopted?'&targetBusiness=shop-b':''));
 const tabs=page.getByRole('navigation',{name:'預約狀態'}),confirmed=tabs.locator('[data-view=confirmed]');
 const edit=page.getByRole('button',{name:'修改預約',exact:true}),dialog=page.locator('#frontdeskEditBooking');
 await expect(confirmed).toBeEnabled();
 if(await confirmed.getAttribute('aria-pressed')!=='true')await confirmed.click();
 await edit.click();
 await expect(dialog.locator('form')).toBeVisible();
 allowed=false;
 await page.evaluate(flags=>window.setDeskScope(flags),scope());
 await expect(dialog).not.toBeVisible();
 await expect(dialog.locator('form')).toHaveCount(0);
 await expect(page.locator('#bookings')).toContainText('可查看預約');
 await expect(confirmed).toBeEnabled();
 await expect(tabs.locator('[data-view=modification]')).toBeHidden();
 await expect(edit).toHaveCount(0);
 allowed=true;
 await page.evaluate(flags=>window.setDeskScope(flags),scope());
 await expect(edit).toBeEnabled();
 denied=true;
 await edit.click();
 await expect(edit).toHaveCount(0);
 await expect(dialog).not.toBeVisible();
 await expect(page.locator('#bookings')).toContainText('可查看預約');
 expect(reads.filter(x=>x.action==='frontdesk.booking.edit.options').map(x=>x.targetBusiness||x.business)).toEqual(Array(2).fill(adopted?'shop-b':'shop-a'));
 expect(reads.some(x=>x.action==='frontdesk.booking.edit.save')).toBe(false);
});
