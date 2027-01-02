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
async function open(page,surface,{pauseSettings=false,pausePresence=true,denyClaim=false,denySettings=false,holdSdk=false,holdMerchantContext=false,modernIdle=false,includeSubviews=false,adminAccess}={}){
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
  if(surface==='admin'&&adminAccess){
   const denial=await adminAccess(action);
   if(denial)return route.fulfill({status:denial.status,json:{ok:false,error:{code:denial.code,message:'測試權限回應'}}});
   if(action==='admin.sync.status')data={revision:'admin-1'};
  }
  if(surface==='admin'&&action==='platform.admin-login.public')data={adminLiffId:lif.adminLiffId,version:1};
  if(surface==='admin'&&action==='admin.bootstrap')data={
   profile:{displayName:'Fixture Admin'},role:'Admin',business:{slug:'synthetic-shop',name:'Fixture'},
   features:{membership:true,points:true,events:true,calendar:true,booking:true},
   memberPage:{page:1,pageSize:100,total:0,totalPages:1},members:[],tierSettings:[],cards:[],tickets:[],eventTickets:[],calendarItems:[],messagePresets:[],stats:{}};
  if(action==='platform.business.public')data={business:'synthetic-shop',...(modernIdle?{portalIdlePolicy:{member:15,...(surface==='admin'?{admin:15}:{})}}:{}),name:'Fixture',features:{membership:true,points:true,events:true,calendar:true,booking:true},line:lif};
  if(action==='user.member.bootstrap')data={profile};
  if(action==='member.settings.get')data={maxTicketsPerRedemption:2};
  if(action===goal[surface]){
   data={profile,cards:[],offers:[],items:[],usedTickets:[],today:'2026-12-03',settings:{},services:[],bookings:[],bookingSelections:[]};
  }
  if(includeSubviews&&action==='user.member.bootstrap')data.profile={...profile,lineUserId:'synthetic-member'};
  if(includeSubviews&&action==='member.friend.list')data={friends:[]};
  if(includeSubviews&&action==='user.pointcard.bootstrap'){
    data.cards=[{cardId:'card-a',title:'測試集點卡',availableStamps:10,status:'active',
      rewards:[{rewardDbId:'reward-a',rewardTitle:'合成票券',thresholdStamps:5,rewardType:'coupon'}]}];
    data.cardDetails={'card-a':{card:data.cards[0],tickets:[{ticketId:'ticket-a',rewardId:'reward-a',ticketTitle:'合成票券',thresholdStamps:5,
      ticketType:'coupon',eligibleBookings:[{bookingId:'booking-a'}],status:'available'}]}};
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


for(const surface of ['member','booking','points','event','calendar']){
  test('AC442 '+surface+': foreground tap resumes an expired page exactly once without a visibility transition',async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await page.clock.install({time:new Date('2026-12-12T03:00:00Z')});
    const h=await open(page,surface,{pausePresence:false,modernIdle:true});
    const view=page.locator('#'+surface+'View'), lock=page.locator('#memberIdleView');
    const claims=()=>h.requestScopes.filter(([action])=>action?.endsWith('.session.claim'));
    await expect(view).toBeVisible();
    await expect.poll(()=>h.calls.includes(online[surface])).toBe(true);
    await page.clock.fastForward(15*60*1000);
    await expect(lock.getByRole('heading')).toContainText('自動重新登入');
    await expect(view).toBeHidden();
    await expect(lock.getByRole('button')).toHaveCount(0);
    await lock.dispatchEvent('click');
    await page.evaluate(()=>window.dispatchEvent(new Event('online')));
    expect(claims()).toHaveLength(1);
    expect(await page.evaluate(s=>s==='booking'?window.BookingSystem.getSession():window.MemberSystem.getSession(s),surface)).toBeNull();
    await lock.getByRole('heading').click();
    await expect(view).toBeVisible();
    await expect(lock).toHaveCount(0);
    expect(claims()).toHaveLength(2);
    expect(claims()[1]).toEqual(claims()[0]);
    expect(new URL(page.url()).searchParams.get('business')).toBe('synthetic-shop');
    expect(await page.evaluate(()=>window.fixtureLineLogout||0)).toBe(0);
  });
}

for(const revoked of [true,false])test('AC442 member: '+(revoked?'revocation closes the page':'a transient failure waits for another deliberate gesture'),async({page})=>{
  await page.clock.install({time:new Date('2026-12-12T03:00:00Z')});
  const h=await open(page,'member',{pausePresence:false,modernIdle:true});
  const view=page.locator('#memberView'),lock=page.locator('#memberIdleView');
  await expect(view).toBeVisible();
  await expect.poll(()=>h.calls.includes(online.member)).toBe(true);
  await page.clock.fastForward(15*60*1000);
  await expect(lock).toBeVisible();
  let attempts=0;
  await page.route(api+'/**',async route=>{
    if(route.request().method()==='POST'&&route.request().postDataJSON()?.action?.endsWith('.session.claim')){
      attempts++;
      if(attempts===1)return route.fulfill({status:revoked?403:503,json:{ok:false,error:revoked
        ?{code:'SESSION_REVOKED',message:'已撤銷'}:{code:'UNAVAILABLE',message:'暫時無法登入'}}});
    }
    return route.fallback();
  });
  await page.keyboard.press('Tab');
  await expect.poll(()=>attempts).toBe(1);
  if(revoked){
    await expect(page).toHaveURL('about:blank');
    await expect(view).toHaveCount(0);
    expect(attempts).toBe(1);
    return;
  }
  await expect(lock).toBeVisible();
  await expect(view).toBeHidden();
  expect(await page.evaluate(()=>window.MemberSystem.getSession('member'))).toBeNull();
  await page.clock.fastForward(30_000);
  expect(attempts).toBe(1);
  await lock.getByRole('heading').click();
  await expect(view).toBeVisible();
  expect(attempts).toBe(2);
});

for (const surface of ['member','booking','points','event','calendar']) {
  test('AC442 '+surface+': native window focus alone revalidates the original store when the WebView missed blur',async({page})=>{
    await page.setViewportSize({width:390,height:844});
    await page.clock.install({time:new Date('2026-12-12T03:00:00Z')});
    // Chromium delivers native window blur/focus when switching frames.
    // Drop only the blur to reproduce a host missing the outgoing signal.
    await page.addInitScript(()=>{
      addEventListener('blur',event=>{
        if(event.target===window && window.dropIdleBlur)event.stopImmediatePropagation();
      },true);
    });
    const h=await open(page,surface,{pausePresence:false,modernIdle:true,includeSubviews:true});
    const view=page.locator('#'+surface+'View'),lock=page.locator('#memberIdleView');
    const claims=()=>h.requestScopes.filter(([action])=>action?.endsWith('.session.claim'));
    await expect(view).toBeVisible();
    await expect.poll(()=>h.calls.includes(online[surface])).toBe(true);
    if(surface==='member'){
      await page.locator('#openMemberFriends').click();
      await expect(page.locator('#memberFriendsModal')).toBeVisible();
      await expect.poll(()=>h.calls.includes('member.friend.list')).toBe(true);
    } else if(surface==='points'){
      await page.locator('[data-ticket-select="ticket-a"]').check();
      await page.locator('.ticket-overview-use').click();
      await expect(page.locator('#ticketBatchModal')).toBeVisible();
    }
    await page.clock.fastForward(15*60*1000);
    await expect(lock).toBeVisible();
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    await expect(view).toBeHidden();
    expect(await page.evaluate(s=>s==='booking'?window.BookingSystem.getSession():window.MemberSystem.getSession(s),surface)).toBeNull();
    await page.evaluate(()=>{
      dispatchEvent(new Event('online'));
      dispatchEvent(new Event('focus'));
      window.dropIdleBlur=true;
      const frame=document.createElement('iframe');
      document.getElementById('memberIdleView').append(frame);
      frame.contentWindow.focus();
    });
    expect(claims()).toHaveLength(1);
    const href=page.url();
    await page.evaluate(()=>window.focus());
    await expect(view).toBeVisible();
    await expect(lock).toHaveCount(0);
    expect(page.url()).toEqual(href);
    await expect(page.locator('dialog[open]')).toHaveCount(0);
    expect(h.calls.some(action=>action==='member.redeem'||action==='member.friend.request')).toBe(false);
    expect(claims()).toHaveLength(2);
    expect(claims()[1]).toEqual(claims()[0]);
    expect(claims()[1][1]).toBe('synthetic-shop');
    expect(await page.evaluate(()=>window.fixtureLineLogout||0)).toBe(0);
  });
}

test('AC442 admin: cached return while offline leaves the expired page locked until one fresh login',async({page,context})=>{
 await page.clock.install({time:new Date('2026-12-12T03:00:00Z')});
 const h=await open(page,'admin',{modernIdle:true,pausePresence:false});
 const bootCount=()=>h.calls.filter(action=>action==='admin.bootstrap').length;
 const view=page.locator('#adminView');
 await expect(view).toBeVisible();
 const before=bootCount(),attempts=[];
 expect(before).toBeGreaterThan(0);
 let offline=true;
 await page.route('**/*',route=>{
  if(!offline)return route.fallback();
  const request=route.request();
  if(request.url().includes('/config/config.json')||request.postDataJSON()?.action==='admin.bootstrap')attempts.push(request.url());
  return route.abort('internetdisconnected');
 });
 await page.evaluate(()=>{
  window.fixtureHidden=true;
  Object.defineProperty(document,'hidden',{get:()=>window.fixtureHidden});
  Object.defineProperty(document,'visibilityState',{get:()=>window.fixtureHidden?'hidden':'visible'});
  document.dispatchEvent(new Event('visibilitychange'));
  dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
 });
 await context.setOffline(true);
 await page.clock.setFixedTime(new Date('2026-12-12T03:17:00Z'));
 await page.evaluate(()=>{
  window.fixtureHidden=false;document.dispatchEvent(new Event('visibilitychange'));
  dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}));
 });
 await expect(page.locator('#memberIdleView')).toBeVisible();
 await expect(view).toBeHidden();
 offline=false;await context.setOffline(false);
 await expect(view).toBeVisible();
 expect(bootCount()).toBe(before+1);
 expect(attempts).toEqual([]);
});

test('AC417-05 admin: only a confirmed whole-shop denial clears the open page and its pending data',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const pending=gate(),started=gate(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 let fault,hold=false;
 const h=await open(page,'admin',{pausePresence:false,adminAccess:async action=>{
  if(action==='admin.bootstrap'&&hold){started.open();await pending.wait;}
  if(action==='admin.sync.status')return fault;
 }});
 const status=()=>page.evaluate(()=>MemberSystem.getRealtimeStatus('admin'));
 const resume=()=>page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await expect(page.locator('#adminView')).toBeVisible();
 await expect.poll(status).toBe('SUBSCRIBED');
 await page.locator('#cardsTab').click();
 await page.locator('#newCardButton').click();
 await page.locator('#cardTitle').fill('測試未存草稿');
 for(const denial of [{status:403,code:'OPERATOR_ACTION_FORBIDDEN'},{status:503,code:'BUSINESS_ACCESS_UNAVAILABLE'}]){
  fault=denial;
  await resume();
  await expect.poll(status).toBe('CHANNEL_ERROR');
  await expect(page.locator('#cardTitle')).toHaveValue('測試未存草稿');
  fault=null;
  await resume();
  await expect.poll(status).toBe('SUBSCRIBED');
 }
 try{
  hold=true;
  await page.evaluate(()=>{window.pendingAdmin=MemberAdminDataSync.refresh().then(()=>true,()=>false);});
  await started.wait;
  fault={status:403,code:'BUSINESS_ADMIN_REQUIRED'};
  await resume();
  await expect(page.locator('#errorView')).toContainText('管理權限已變更');
  pending.open();
  expect(await page.evaluate(()=>window.pendingAdmin)).toBe(false);
  await expect(page.locator('#adminView')).toBeHidden();
  await expect(page.locator('#adminView > *, #cardTitle')).toHaveCount(0);
  expect(await page.evaluate(()=>[BusinessWorkspace.allows('membership'),BusinessWorkspace.canUseMemberAction('status'),
    BusinessWorkspace.canUseBookingSetting('shared'),BusinessWorkspace.hasTechnicianMerchantScope()])).toEqual([false,false,false,false]);
  await expect(page.locator('#retryButton')).toBeVisible();
  expect(await page.evaluate(()=>[MemberAdminSession.get(),MemberSystem.getSession('admin'),
    document.documentElement.dataset.memberAdminReady||'',window.fixtureLineLogout||0])).toEqual([null,null,'',0]);
  expect(await status()).toBe('');
  const calls=h.calls.length;
  await resume();
  expect(await page.evaluate(()=>MemberAdminDataSync.refresh().then(()=>true,()=>false))).toBe(false);
  expect(h.calls).toHaveLength(calls);
  expect(errors).toEqual([]);
 }finally{pending.open();}
});

test('AC417-05 admin: a cross-window removal hint rechecks access and preserves independent grants',async({page,context})=>{
 let denied=false;
 const h=await open(page,'admin',{pausePresence:false,adminAccess:action=>
  denied&&action==='admin.sync.status'?{status:403,code:'BUSINESS_ADMIN_REQUIRED'}:null});
 await expect(page.locator('#adminView')).toBeVisible();
 await expect.poll(()=>page.evaluate(()=>MemberSystem.getRealtimeStatus('admin'))).toBe('SUBSCRIBED');
 const sender=await context.newPage();
 await sender.route(base+'/notice',route=>route.fulfill({contentType:'text/html',body:'<!doctype html>'}));
 await sender.goto(base+'/notice');
 const notify=()=>sender.evaluate(()=>{
  const channel=new BroadcastChannel('platform-admin-access-v1');
  channel.postMessage('qualification-removed');
  channel.close();
 });
 const probes=()=>h.calls.filter(action=>action==='admin.sync.status').length;
 const before=probes();
 await notify();
 await expect.poll(probes).toBe(before+1);
 await expect(page.locator('#adminView')).toBeVisible();
 expect(await page.evaluate(()=>MemberAdminSession.isReady())).toBe(true);
 denied=true;
 await notify();
 await expect(page.locator('#errorView')).toContainText('管理權限已變更');
 expect(probes()).toBe(before+2);
});
