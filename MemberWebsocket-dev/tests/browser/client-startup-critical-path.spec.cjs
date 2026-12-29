const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const base='https://startup-fixture.test', api='https://fixture.supabase.co';
const lif={memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',eventLiffId:'2010787602-event',calendarLiffId:'2010787602-calendar',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const config={supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'public-fixture',...lif};
const profile={profileComplete:true,membershipRequired:false,displayName:'Synthetic Member',memberCode:'M-1',status:'active'};
const goal={points:'user.pointcard.bootstrap',event:'user.event.bootstrap',calendar:'user.calendar.bootstrap',booking:'user.booking.bootstrap'};
const online={member:'user.member.presence.online',points:'user.pointcard.presence.online',event:'user.event.presence.online',calendar:'user.calendar.presence.online',booking:'user.booking.presence.online'};
function gate(){
 let done;const wait=new Promise(resolve=>{done=resolve;});return {wait,open:done};
}
async function open(page,surface,{pauseSettings=false,pausePresence=true,denyClaim=false,denySettings=false,holdSdk=false,holdMerchantContext=false}={}){
 const calls=[],requestScopes=[],settings=gate(),presence=gate(),sdk=gate(),sdkRequests=[],merchantContext=gate(),merchantContextRequests=[];
 await page.route(base+'/**',async route=>{
  const req=new URL(route.request().url());
  if(req.pathname==='/business-context.js'&&holdMerchantContext){merchantContextRequests.push(req.pathname);await merchantContext.wait;}
  if(['/config/config.json','/config.json'].includes(req.pathname))return route.fulfill({json:config});
  const p=req.pathname.endsWith('/')?req.pathname+'index.html':req.pathname;
  const file=path.resolve(root,'.'+p);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file)});
 });
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'synthetic-token',getDecodedIDToken:()=>({name:'Synthetic'}),logout:()=>{window.fixtureLineLogout=(window.fixtureLineLogout||0)+1;}}"}));
 await page.route('https://cdn.jsdelivr.net/**',async route=>{
  if(route.request().url().includes('/@supabase/supabase-js@')) {
   sdkRequests.push(route.request().url());
   if(holdSdk)await sdk.wait;
  }
  return route.abort();
 });
 await page.route(api+'/**',async route=>{
  if(route.request().method()!=='POST')return route.fulfill({status:204});
  const b=route.request().postDataJSON(),action=b.action||b.operation;
  calls.push(action);requestScopes.push([action,b.business]);
  if(action?.endsWith('.session.claim')&&denyClaim)return route.fulfill({status:403,json:{ok:false,error:{code:'AUTH_INVALID',message:'測試登入拒絕'}}});
  if(action===online[surface]&&pausePresence)await presence.wait;
  if(action==='member.settings.get'&&pauseSettings)await settings.wait;
  if(action==='member.settings.get'&&denySettings)return route.fulfill({status:403,json:{ok:false,error:{code:'CONFIG_ERROR',message:'測試票券設定無法讀取'}}});
  let data={};
  if(action==='platform.business.public')data={business:'synthetic-shop',name:'Fixture',features:{membership:true,points:true,events:true,calendar:true,booking:true},line:lif};
  if(action==='user.member.bootstrap')data={profile};
  if(action==='member.settings.get')data={maxTicketsPerRedemption:2};
  if(action===goal[surface]){
   data={profile,cards:[],offers:[],items:[],usedTickets:[],today:'2026-12-03',settings:{},services:[],bookings:[],bookingSelections:[]};
  }
  return route.fulfill({json:{ok:true,data}});
 });
 await page.goto(base+'/'+surface+'/?business=synthetic-shop',{waitUntil:'commit'});
 return {calls,requestScopes,settings,presence,sdk,sdkRequests,merchantContext,merchantContextRequests};
}
for(const surface of ['points','event','calendar','booking'])test(`${surface}: authorized first data and view do not wait on online presence`,async({page})=>{
 const h=await open(page,surface);
 try{
  await expect(page.locator('#'+surface+'View')).toBeVisible({timeout:4500});
  await expect.poll(()=>h.calls.includes(online[surface])).toBe(true);
  const claim=h.calls.findIndex(a=>a?.endsWith('.session.claim'));
  const bootstrap=h.calls.indexOf(goal[surface]), presence=h.calls.indexOf(online[surface]);
  expect(claim).toBeGreaterThanOrEqual(0);
  expect(bootstrap).toBeGreaterThan(claim);
  expect(presence).toBeGreaterThan(bootstrap);
 }finally{h.presence.open();h.settings.open();}
});
test('points: ticket policy and cards load concurrently, but neither unlocks the UI alone',async({page})=>{
 const h=await open(page,'points',{pausePresence:false,pauseSettings:true});
 try{
  await expect.poll(()=>h.calls.includes('member.settings.get')).toBe(true);
  await expect.poll(()=>h.calls.includes(goal.points),{timeout:2600}).toBe(true);
  await expect(page.locator('#pointsView')).toBeHidden();
  h.settings.open();
  await expect(page.locator('#pointsView')).toBeVisible();
  await expect(page.locator('script[src*="pointcard-ticket-overview.js"]')).toHaveCount(1);
 }finally{h.presence.open();h.settings.open();}
});
test('booking: a denied LINE session shows an error and sends no presence or bootstrap',async({page})=>{
 const h=await open(page,'booking',{denyClaim:true});
 try{
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#bookingView')).toBeHidden();
  expect(h.calls).toContain('user.booking.session.claim');
  expect(h.calls).not.toContain(goal.booking);
  expect(h.calls).not.toContain(online.booking);
 }finally{h.presence.open();h.settings.open();}
});

test('points: a rejected ticket policy response never unlocks redemption',async({page})=>{
 const h=await open(page,'points',{denySettings:true});
 try{
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#pointsView')).toBeHidden();
  expect(h.calls).toContain('member.settings.get');
  expect(h.calls).not.toContain(online.points);
 }finally{h.presence.open();h.settings.open();}
});

for(const surface of ['points','event','calendar'])test(`${surface}: a slow shared SDK cannot block a merchant view`,async({page})=>{
 const h=await open(page,surface,{holdSdk:true});
 try{
  await expect(page.locator('#'+surface+'View')).toBeVisible({timeout:4500});
  await expect.poll(()=>h.calls.some(action=>action?.endsWith('.sync.status'))).toBe(true);
  expect(h.sdkRequests).toHaveLength(0);
 }finally{h.presence.open();h.settings.open();h.sdk.open();}
});

// Real HTML and browser with only synthetic login/network responses. Holding
// the merchant context must not prevent the existing public loading shell
// from appearing. No protected view or merchant request may run ahead of it.
for(const surface of ['member','points','event','calendar'])for(const denyClaim of [false,true])test(`AC-455-SHELL: ${surface} paints before merchant context, ${denyClaim?'denied login stays closed':'authorized login resumes'}`,async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await open(page,surface,{holdMerchantContext:true,pausePresence:false,denyClaim});
 const view=page.locator('#'+surface+'View');
 try{
  await expect.poll(()=>h.merchantContextRequests.length).toBe(1);
  await expect(page.locator('#loadingView')).toBeVisible({timeout:2200});
  await expect(view).toBeHidden();
  expect(h.calls).toEqual([]);
  h.merchantContext.open();
  await expect.poll(()=>h.calls.some(action=>action?.endsWith('.session.claim'))).toBe(true);
  expect(h.requestScopes.filter(([action])=>action==='platform.business.public')).toContainEqual(['platform.business.public','synthetic-shop']);
  const claim=h.calls.findIndex(action=>action?.endsWith('.session.claim'));
  expect(h.calls.indexOf('platform.business.public')).toBeLessThan(claim);
  expect(h.requestScopes[claim][1]).toBe('synthetic-shop');
  const bootstrapAction=surface==='member'?'user.member.bootstrap':goal[surface];
  if(denyClaim){
   await expect(page.locator('#errorView')).toBeVisible();
   await expect(view).toBeHidden();
   expect(h.calls).not.toContain(bootstrapAction);
   expect(h.calls).not.toContain(online[surface]);
  }else{
   await expect(view).toBeVisible({timeout:4500});
   expect(h.calls.indexOf(bootstrapAction)).toBeGreaterThan(claim);
   expect(h.requestScopes.filter(([action])=>action===bootstrapAction)).toContainEqual([bootstrapAction,'synthetic-shop']);
  }
 }finally{h.merchantContext.open();h.presence.open();h.settings.open();h.sdk.open();}
});

test('admin: paint the login prompt while merchant context is still loading',async({page})=>{
 const context=gate(),started=gate(),missingMerchant=gate(),calls=[];
 await page.setViewportSize({width:390,height:844});
 await page.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(url.origin===base){
   if(url.pathname==='/business-context.js'){started.open();await context.wait;}
   if(['/config/config.json','/config.json'].includes(url.pathname))return route.fulfill({json:config});
   const p=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
   const file=path.resolve(root,'.'+p);
   if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404});
   return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file)});
  }
  if(url.origin===api&&req.method()==='POST'){
   const input=req.postDataJSON();
   calls.push(input);
   // Inspect the scoped lookup before its 404 can start the shared login.
   if(input.action==='platform.business.public')await missingMerchant.wait;
   return route.fulfill({status:404,json:{ok:false,error:{code:'BUSINESS_NOT_FOUND',message:'找不到測試商家'}}});
  }
  return route.abort();
 });
 try{
  await page.goto(base+'/admin/?business=synthetic-shop',{waitUntil:'commit'});
  await started.wait;
  await expect(page.getByRole('heading',{name:'正在登入管理端'})).toBeVisible({timeout:2200});
  await expect(page.locator('#adminView')).toBeHidden();
  await expect(page.locator('#productizedAdmin')).toBeHidden();
  expect(calls).toEqual([]);
  context.open();
  await expect.poll(()=>calls.map(x=>[x.action,x.business])).toEqual([['platform.business.public','synthetic-shop']]);
  await expect(page.locator('#adminView')).toBeHidden();
  await expect(page.locator('#productizedAdmin')).toBeHidden();
  missingMerchant.open();
  await expect(page).toHaveURL(base+'/admin/');
  await expect(page.locator('#errorView')).toBeVisible();
  await expect(page.locator('#errorMessage')).toHaveText('無法確認共用管理端 LIFF 登入設定，請稍後重新開啟。');
  expect(calls.map(x=>[x.action,x.business])).toEqual([
   ['platform.business.public','synthetic-shop'],['platform.admin-login.public',undefined],
  ]);
  await expect(page.locator('#adminView')).toBeHidden();
  await expect(page.locator('#productizedAdmin')).toBeHidden();
 }finally{context.open();missingMerchant.open();}
});


for (const surface of ['member','booking','points','event','calendar']) {
  test(`AC-MEMBER-IDLE: ${surface} locks after inactivity, blocks silent login, and resumes on a deliberate click`, async ({page}) => {
    const limit=15*60*1000;
    await page.clock.install({time:new Date('2026-12-12T03:00:00Z')});
    const h=await open(page,surface,{pausePresence:false});
    const view=page.locator('#'+surface+'View'), lock=page.locator('#memberIdleView');
    await expect(view).toBeVisible();
    await expect.poll(()=>h.calls.includes(online[surface])).toBe(true);
    await page.locator('body').click({position:{x:1,y:1}});
    await page.clock.fastForward(limit-1000);
    await expect(view).toBeVisible();
    await page.clock.fastForward(1000);
    await expect(lock.getByRole('heading')).toContainText('已閒置 15 分鐘');
    await expect(view).toBeHidden();
    await expect.poll(()=>h.calls.includes(online[surface].replace('.online','.offline'))).toBe(true);
    await expect(lock.getByRole('button')).toBeFocused();
    expect(await page.evaluate(s=>s==='booking' ? window.BookingSystem.getSession() : window.MemberSystem.getSession(s),surface)).toBeNull();
    expect(await page.evaluate(()=>window.fixtureLineLogout||0)).toBe(0);
    const claims=()=>h.calls.filter(x=>x?.endsWith('.session.claim')).length;
    expect(claims()).toBe(1);
    await page.reload();
    await expect(lock).toBeVisible();
    await expect(view).toBeHidden();
    expect(claims()).toBe(1);
    await lock.getByRole('button',{name:'重新登入'}).click();
    await expect(view).toBeVisible();
    await expect(lock).toHaveCount(0);
    expect(claims()).toBe(2);
    expect(await page.evaluate(()=>window.fixtureLineLogout||0)).toBe(0);
  });
}

// Platform uses its own root identity. Exercise the actual isolated platform
// handler, not a fake success flag; no real LINE account or tenant is used.
for (const actor of ['root','manager']) test('AC-455-PLATFORM-SHELL: '+actor+' sees login while context loads and workspace stays gated',async({page})=>{
 const fixture=await require('../integration/business-platform-fixture.cjs')();
 fixture.allowedOrigins.add(base);
 const context=gate(), requested=gate(),calls=[];
 await page.setViewportSize({width:390,height:844});
 await page.addInitScript(()=>sessionStorage.setItem('platform-line-login-return-v1',String(Date.now())));
 await page.route(base+'/**',async route=>{
  const req=new URL(route.request().url());
  if(req.pathname==='/business-context.js'){requested.open();await context.wait;}
  if(['/config/config.json','/config.json'].includes(req.pathname))return route.fulfill({json:{...config,platformLiffId:'2012065297-VunxFBj8',merchantApprovalVersion:2}});
  const p=req.pathname.endsWith('/')?req.pathname+'index.html':req.pathname;
  const file=path.resolve(root,'.'+p);
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body:fs.readFileSync(file)});
 });
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
  'window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'+JSON.stringify(actor)+'};'}));
 await page.route('https://cdn.jsdelivr.net/**',route=>route.fulfill({contentType:'text/javascript',body:''}));
 await page.route(api+'/**',async route=>{
  if(route.request().method()!=='POST')return route.fulfill({status:204});
  const body=route.request().postDataJSON();calls.push(body.action);
  const headers=new Headers(route.request().headers());headers.set('Origin',base);
  const response=await fixture.handler(new Request(route.request().url(),{method:'POST',headers,body:JSON.stringify(body)}));
  return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
 });
 try{
  await page.goto(base+'/platform/',{waitUntil:'commit'});
  await requested.wait;
  await expect(page.locator('#platformStatus')).toHaveText('正在確認 LINE 身分…',{timeout:2200});
  await expect(page.locator('#platformStatus')).toBeVisible();
  await expect(page.locator('#platformWorkspace')).toBeHidden();
  expect(calls).toEqual([]);
  context.open();
  await expect.poll(()=>calls.includes('platform.bootstrap')).toBe(true);
  if(actor==='root') {
   await expect(page.locator('#platformWorkspace')).toBeVisible();
   await expect(page.locator('#platformAuthorizationNotice')).toBeHidden();
  }else{
   await expect(page.locator('#platformAuthorizationNotice')).toBeVisible();
   await expect(page.locator('#platformWorkspace')).toBeHidden();
   expect(calls.some(action=>action.startsWith('platform.root.'))).toBe(false);
  }
 }finally{context.open();await page.close();await fixture.db.close();}
});
