const {spotlight}=require('./native-spotlight.cjs');
const {test,expect}=require('playwright/test');
const fs=require('node:fs'),http=require('node:http'),path=require('node:path');
const root=path.resolve(__dirname,'../..');let server,base;
test.beforeAll(async()=>{
 server=http.createServer((req,res)=>{
  const p=new URL(req.url,'http://localhost').pathname,file=path.resolve(root,'.'+(p.endsWith('/')?p+'index.html':p));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}
  res.setHeader('Content-Type',file.endsWith('.html')?'text/html':file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'application/json');res.end(fs.readFileSync(file));
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port;
});
test.afterAll(async()=>new Promise(r=>server.close(r)));
const journeys=['production','testing'].flatMap(environment=>['points','booking','event','calendar'].map(surface=>({environment,surface})));
journeys.push({environment:'testing',surface:'booking',fallback:'foreign-config'},
              {environment:'testing',surface:'booking',fallback:'sdk-noop'},
              {environment:'testing',surface:'booking',fallback:'callback-lost-source'},
              {environment:'testing',surface:'booking',fallback:'source-after-init'},
              {environment:'testing',surface:'booking',fallback:'expired-join'},
              {environment:'testing',surface:'booking',fallback:'other-merchant-join'},
              {environment:'testing',surface:'booking',fallback:'no-callback'},
              {environment:'testing',surface:'booking',fallback:'active-no-callback'},
              {environment:'testing',surface:'booking',fallback:'conflicting-merchant'},
              ...['booking','points','event','calendar'].map(surface=>({environment:'testing',surface,fallback:'duplicate-merchant'})),
              ...['points','event','calendar'].map(surface=>({environment:'testing',surface,fallback:'no-callback'})));
journeys.push(...['booking','points','event','calendar'].map(surface=>({environment:'testing',surface,practice:true})));
journeys.push({environment:'testing',surface:'calendar',practice:true,fallback:'practice-access-ended'},
              {environment:'testing',surface:'calendar',practice:true,fallback:'practice-revoked-after-submit'},
              {environment:'testing',surface:'calendar',practice:true,fallback:'expired-join'});
for(const {environment,surface,fallback,practice} of journeys)test('MEMBER_JOIN_'+environment+'_'+surface+(fallback?'_'+fallback:'')+(practice?'_native_practice_then_real':'')+' — membership-required recovery discovers the same merchant membership LIFF',async({page})=>{
 const profile=JSON.parse(fs.readFileSync(path.join(root,'config',environment,'config.json'),'utf8')),calls=[],errors=[],nativeLaunches=[];
 const native=environment==='testing'&&surface==='booking';
 const features={booking:'booking',points:'points',event:'events',calendar:'calendar'};
 const modules={booking:'bookingLiffId',points:'pointsLiffId',event:'eventLiffId',calendar:'calendarLiffId'};
 const terms={id:'test-only-terms',version:'1',title:'合成條款',body:'合成條款',required:true};
 const practiceIdentity='U'+'3'.repeat(32);
 const active={memberId:'synthetic-member',displayName:'Synthetic',status:'active',profileComplete:true,membershipRequired:false,...(practice?{lineUserId:practiceIdentity}:{})};
 // Real release signup tutorial is opened without a test-only flag.
 let joined=false, corruptedReturnLookup=false;
 const noReturn=['expired-join','other-merchant-join','active-no-callback','conflicting-merchant'].includes(fallback);
 const callbackWithoutSource=noReturn||['callback-lost-source','source-after-init','no-callback'].includes(fallback);
 const duplicateMerchant=['duplicate-merchant','conflicting-merchant'].includes(fallback);
 const callbackTransform = duplicateMerchant ? `if(url.includes('/member/')){
   const u=new URL(url);
   u.searchParams.append('business', ${JSON.stringify(fallback==='conflicting-merchant'?'merchant-b':'merchant-a')});
   location.assign(u);return;
 }` : callbackWithoutSource ? `if(url.includes('/member/')){
   const u=new URL(url);u.searchParams.delete('joinFrom');
   if(${JSON.stringify(!['no-callback','active-no-callback'].includes(fallback))})u.searchParams.set('liff.state','/?business=merchant-a');
   const key='member-join-return:v1';
   if(${JSON.stringify(fallback==='source-after-init')})sessionStorage.removeItem(key);
   if(${JSON.stringify(fallback==='expired-join'||fallback==='other-merchant-join')}){
     const stored=JSON.parse(sessionStorage.getItem(key)||'{}');
     ${fallback==='expired-join'?'stored.savedAt=Date.now()-11*60*1000;':"stored.business='merchant-b';"}
     sessionStorage.setItem(key,JSON.stringify(stored));
   }
   location.assign(u);return;
 }` : '';
 const settledMemberUrl=base+'/member/?business=merchant-a&joinFrom='+surface;
 await page.setViewportSize({width:390,height:844});
 page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/config.json*',r=>r.fulfill({json:{...profile,realtimeEnabled:false}}));
 await page.route('https://cdn.jsdelivr.net/**',r=>r.abort());
 await page.route('https://liff.line.me/**',route=>{
  const url=new URL(route.request().url());
  nativeLaunches.push(url.pathname);
  expect(url.pathname).toBe('/2010787602-'+surface+'/');
  expect([...url.searchParams.entries()]).toEqual([['business','merchant-a']]);
  return route.fulfill({status:302,headers:{location:base+'/'+surface+'/?business=merchant-a'+(native?'&native-handoff=1':'')}});
 });
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:"window.initializedLiffIds=[];window.liff={init:async({liffId})=>{if("+JSON.stringify(native)+"&&!"+JSON.stringify(fallback==='foreign-config')+"&&location.pathname==='/booking/'&&sessionStorage.getItem('qa-enrolled')&&!location.search.includes('native-handoff=1'))throw Error('Incorrect LIFF context after enrollment');if("+JSON.stringify(fallback==='source-after-init')+"&&location.pathname==='/member/'&&!location.search.includes('joinFrom')){const u=new URL(location.href);u.searchParams.set('joinFrom','booking');history.replaceState({},'',u);}window.initializedLiffIds.push(liffId);},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic',getProfile:async()=>({displayName:'Synthetic'}),openWindow:({url})=>{if("+JSON.stringify(fallback==='sdk-noop')+"&&url.startsWith('https://liff.line.me/'))return;"+callbackTransform+"location.assign(url);}};"}));
 await page.route(profile.supabaseUrl+'/functions/v1/**',async route=>{
  const headers={'Access-Control-Allow-Origin':base,'Access-Control-Allow-Headers':'content-type,apikey','Access-Control-Allow-Methods':'POST,OPTIONS'};
  if(route.request().method()==='OPTIONS')return route.fulfill({status:204,headers});
  const body=JSON.parse(route.request().postData()||'{}');calls.push(body);
  if(body.action==='platform.business.public'){
   const line=body.feature==='membership'?{memberLiffId:'2010787602-Member'}:{[modules[surface]]:'2010787602-'+surface};
   const corrupt=fallback==='foreign-config'&&joined&&body.feature==='booking'&&!corruptedReturnLookup;
   if(corrupt)corruptedReturnLookup=true;
   const business=corrupt?'other-shop':'merchant-a';
   return route.fulfill({headers,json:{ok:true,data:{business,name:'QA',features:{membership:true,points:true,booking:true,events:true,calendar:true},line:{adminLiffId:'2010791619-Admin',memberChannelId:'2010787602',...line}}}});
  }
  if(!joined&&String(body.action).endsWith('.bootstrap')&&!String(body.action).startsWith('user.member.'))return route.fulfill({status:403,headers,json:{ok:false,error:{code:'MEMBERSHIP_REQUIRED',message:'請先加入會員'}}});
  if(body.action==='user.member.profile.save')joined=true;
  if(fallback==='active-no-callback'&&body.action==='user.member.bootstrap')joined=true;
  return route.fulfill({headers,json:{ok:true,data:{state:'claimed',profile:joined?active:{profileComplete:false,membershipRequired:true,...(practice?{lineUserId:practiceIdentity}:{})},terms}}});
 });
 await page.goto(base+'/'+surface+'/?business=merchant-a');
 await expect(page.locator('#joinMemberButton')).toBeVisible();
 await expect(page.locator('#retryButton')).toBeHidden();
 await page.locator('#joinMemberButton').click();
 await expect(page).toHaveURL(new RegExp('/member/'));
 await expect.poll(()=>page.evaluate(()=>window.initializedLiffIds)).toEqual(['2010787602-Member']);
 if(fallback==='active-no-callback'){
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page).toHaveURL(base+'/member/?business=merchant-a');
  expect(nativeLaunches).toEqual([]);
  expect(calls.some(c=>c.action==='user.member.profile.save')).toBe(false);
  return;
 }
 await expect(page.locator('#profileSetupView')).toBeVisible();
 expect(calls.filter(c=>c.action==='platform.business.public').map(c=>c.feature)).toEqual([features[surface],'membership']);
 const lateSync=()=>page.evaluate(profile=>{
  window.dispatchEvent(new CustomEvent('member-profile-ready',{detail:{profile}}));
  return window.completions;
 },active);
 if(practice){
  // The real member-growth capture listener must never arm a LINE completion for rehearsal.
  await expect(page.locator('#profileForm')).toHaveAttribute('data-member-growth-bound','true');
  await page.evaluate(()=>{
   window.completions=[];
   window.liff.getContext=()=>({type:'utou'});
   window.liff.sendMessages=async messages=>window.completions.push(messages);
  });
  const start=page.url(),savedReturn=await page.evaluate(()=>sessionStorage.getItem('member-join-return:v1'));
  await page.locator('#profileSurname').fill('原草稿');
  await expect(page.locator('#memberTourDialog')).toHaveAttribute('data-storage-key',/member-setup-tour:/);
  await page.locator('#profileSetupView [data-user-tour-open]').click();
  await expect(page.locator('#memberTourDialog')).toHaveAttribute('role','region');
  await expect(page.locator('#memberPractice')).toBeHidden();
  await spotlight(page,page.locator('#profileSurname'),page.locator('#saveProfileButton'));
  await page.locator('#profileSurname').fill('練習');await page.locator('#profileSalutation').selectOption('mr');
  await page.locator('#profileBirthdayPickerButton').click();await expect(page.locator('#profileBirthdayPickerModal')).toBeVisible();
  await spotlight(page,page.locator('#profileBirthdayMonth'));
  await page.locator('#profileBirthdayMonth').selectOption('02');await page.locator('#profileBirthdayDay').selectOption('03');
  await page.locator('#confirmProfileBirthdayPicker').click();await page.locator('#profileCountryCode').selectOption('+886');await page.locator('#profilePhone').fill('0912000000');
  const consent=page.locator('label.terms-consent').filter({has:page.locator('#joinTermsAccepted')});
  await spotlight(page,consent);
  await consent.click();
  await expect(page.locator('#joinTermsAccepted')).toBeChecked();
  if (fallback === 'practice-revoked-after-submit') {
    await page.locator('#saveProfileButton').click();
    await expect(page.locator('#memberTourTitle')).toHaveText('模擬加入完成');
  }
  if (fallback === 'practice-access-ended' || fallback === 'practice-revoked-after-submit') {
    await page.evaluate(() => window.dispatchEvent(new Event('member:access-ended')));
    await expect(page.locator('#memberTourDialog')).toBeHidden();
    await expect(page.locator('#profileSetupView')).toBeHidden();
    await expect(page.locator('#errorMessage')).toContainText('重新整理');
    await expect(page.locator('#profileSurname')).toHaveValue('');
    await expect(page.locator('#profileBirthday')).toHaveValue('');
    await expect(page.locator('#profilePhone')).toHaveValue('');
    await expect(page.locator('#joinTermsAccepted')).not.toBeChecked();
    await expect(page.locator('#saveProfileButton')).toBeDisabled();
    expect(await lateSync()).toEqual([]);
    await page.evaluate(() => document.getElementById('profileForm').requestSubmit());
    expect(await lateSync()).toEqual([]);
    await expect(page).toHaveURL(start);
    expect(calls.filter(c=>['user.member.profile.save','user.member.phone.send','user.member.terms.accept','user.member.card.open'].includes(c.action))).toEqual([]);
    expect(nativeLaunches).toEqual([]);
    expect(errors).toEqual([]);
    return;
  }
  await page.locator('#saveProfileButton').click();await expect(page.locator('#memberTourTitle')).toHaveText('模擬加入完成');
  await page.locator('#saveProfileButton').click();await expect(page).toHaveURL(start);
  expect(calls.filter(c=>['user.member.profile.save','user.member.phone.send','user.member.terms.accept'].includes(c.action))).toHaveLength(0);
  expect(nativeLaunches).toEqual([]);expect(await page.evaluate(()=>sessionStorage.getItem('member-join-return:v1'))).toBe(savedReturn);
  await page.locator('#memberTourDismiss').click();await expect(page.locator('[data-practice-spotlight]')).toHaveCount(0);await expect(page.locator('#profileSurname')).toHaveValue('原草稿');await expect(page.locator('#memberTourDialog')).toBeHidden();
  expect(await lateSync()).toEqual([]);
 }

 await page.locator('#profileSurname').fill('林');
 await page.locator('#profileSalutation').selectOption('ms');
 await page.evaluate(()=>{
  const birthday=document.getElementById('profileBirthday');
  birthday.value='1990-01-15';birthday.dispatchEvent(new Event('change',{bubbles:true}));
 });
 await page.locator('#profileCountryCode').selectOption('+886');
 await page.locator('#profilePhone').fill('0912345678');
 await page.locator('#joinTermsAccepted').check();
 await expect(page.locator('#joinTermsAccepted')).toBeChecked();
 if(!callbackWithoutSource&&!duplicateMerchant)await expect(page).toHaveURL(settledMemberUrl);
 if(fallback==='source-after-init'){
  await expect(page).toHaveURL(/joinFrom=booking/);
  expect(await page.evaluate(()=>sessionStorage.getItem('member-join-return:v1'))).toBeNull();
 }
 if(native)await page.evaluate(()=>sessionStorage.setItem('qa-enrolled','1'));
 await page.locator('#saveProfileButton').click();
 if(noReturn){
  await expect(page.locator('#memberView')).toBeVisible();
  await expect(page).toHaveURL(new RegExp('/member/'));
  expect(nativeLaunches).toEqual([]);
  expect(calls.filter(c=>c.action==='user.member.profile.save')).toHaveLength(1);
  if(practice){
   const sent=await page.evaluate(()=>window.completions);
   expect(sent).toEqual([[{type:'text',text:'我已完成 QA 會員註冊'}]]);
   expect(await lateSync()).toEqual(sent);
  }
  return;
 }
 const direct=fallback==='foreign-config';
 await expect(page).toHaveURL(base+'/'+surface+'/?business=merchant-a'+(native&&!direct?'&native-handoff=1':''));
 if(['callback-lost-source','no-callback'].includes(fallback))expect(await page.evaluate(()=>sessionStorage.getItem('member-join-return:v1'))).toBeNull();
 if(direct)expect(corruptedReturnLookup).toBe(true);
 expect(nativeLaunches).toEqual(direct?[]:['/2010787602-'+surface+'/']);
 await expect.poll(()=>page.evaluate(()=>window.initializedLiffIds)).toEqual(['2010787602-'+surface]);
 expect(calls.filter(c=>c.action==='user.member.profile.save')).toHaveLength(1);
 expect(calls.filter(c=>c.action==='platform.business.public'||c.action==='user.member.bootstrap').every(c=>c.business==='merchant-a')).toBe(true);
 expect(errors).toEqual([]);
});

test('per-merchant version display uses the existing public bootstrap and preserves the embedded build ID',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const routePrefix='https://fixture.supabase.co';
 const calls=[];
 const profile=JSON.parse(fs.readFileSync(path.join(root,'config/testing/config.json'),'utf8'));
 await page.route('**/config.json*',route=>route.fulfill({json:{...profile,realtimeEnabled:false,
  supabaseUrl:routePrefix,supabaseFunctionUrl:routePrefix+'/functions/v1/api'}}));
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',
  body:"window.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'fixture'};"}));
 await page.route('https://cdn.jsdelivr.net/**',r=>r.abort());
 await page.route(base+'/**',async route=>{
  const request=new URL(route.request().url());
  if(!['/booking/','/points/'].includes(request.pathname))return route.fallback();
  const name=request.pathname.split('/')[1],original=fs.readFileSync(path.join(root,name,'index.html'),'utf8');
  return route.fulfill({contentType:'text/html',body:original.replace('</head>','<link rel="stylesheet" href="../version-badge.css"></head>')
   .replace('</body>','<small id="site-build-version" class="site-build-version" role="note" data-commit="fixture">vfixture</small></body>')});
 });
 await page.route(routePrefix+'/**',async route=>{
  if(route.request().method()!=='POST')return route.fulfill({status:204});
  const raw=route.request().postDataJSON();calls.push(raw);
  let data={};
  if(raw.action==='platform.business.public')data={business:raw.business,name:'測試商家',
   features:{membership:true,booking:true,points:true},line:{bookingLiffId:'2010787602-book',pointsLiffId:'2010787602-point'},
   clientVersionVisibility:raw.business==='shop-a'?{booking:false,points:true}:{}};
  else if(raw.action!=='user.booking.session.claim')return route.fulfill({status:403,json:{ok:false,error:{code:'MEMBERSHIP_REQUIRED'}}});
  return route.fulfill({json:{ok:true,data}});
 });
 const badge=page.locator('#site-build-version');
 await page.goto(base+'/booking/?business=shop-a');
 await expect(page.locator('html')).toHaveAttribute('data-site-build-visibility','hidden');
 await expect(badge).toBeHidden();
 await expect(badge).toHaveAttribute('data-commit','fixture');
 await page.goto(base+'/points/?business=shop-a');
 await expect(badge).toBeVisible();
 await page.goto(base+'/booking/?business=shop-b');
 await expect(badge).toBeVisible();
 expect(calls.filter(c=>c.action==='platform.business.public').map(c=>[c.business,c.feature])).toEqual([
  ['shop-a','booking'],['shop-a','points'],['shop-b','booking'],
 ]);
});
