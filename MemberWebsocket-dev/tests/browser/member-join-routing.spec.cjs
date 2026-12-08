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
              {environment:'testing',surface:'booking',fallback:'sdk-noop'});
for(const {environment,surface,fallback} of journeys)test('MEMBER_JOIN_'+environment+'_'+surface+(fallback?'_'+fallback:'')+' — membership-required recovery discovers the same merchant membership LIFF',async({page})=>{
 const profile=JSON.parse(fs.readFileSync(path.join(root,'config',environment,'config.json'),'utf8')),calls=[],errors=[],nativeLaunches=[];
 const native=environment==='testing'&&surface==='booking';
 const features={booking:'booking',points:'points',event:'events',calendar:'calendar'};
 const modules={booking:'bookingLiffId',points:'pointsLiffId',event:'eventLiffId',calendar:'calendarLiffId'};
 const terms={id:'test-only-terms',version:'1',title:'合成條款',body:'合成條款',required:true};
 const active={memberId:'synthetic-member',displayName:'Synthetic',status:'active',profileComplete:true,membershipRequired:false};
 let joined=false, corruptedReturnLookup=false;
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
 await page.route('https://static.line-scdn.net/**',r=>r.fulfill({contentType:'text/javascript',body:"window.initializedLiffIds=[];window.liff={init:async({liffId})=>{if("+JSON.stringify(native)+"&&!"+JSON.stringify(fallback==='foreign-config')+"&&location.pathname==='/booking/'&&sessionStorage.getItem('qa-enrolled')&&!location.search.includes('native-handoff=1'))throw Error('Incorrect LIFF context after enrollment');window.initializedLiffIds.push(liffId);},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic',getProfile:async()=>({displayName:'Synthetic'}),openWindow:({url})=>{if("+JSON.stringify(fallback==='sdk-noop')+"&&url.startsWith('https://liff.line.me/'))return;location.assign(url);}};"}));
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
  return route.fulfill({headers,json:{ok:true,data:{state:'claimed',profile:joined?active:{profileComplete:false,membershipRequired:true},terms}}});
 });
 await page.goto(base+'/'+surface+'/?business=merchant-a');
 await expect(page.locator('#joinMemberButton')).toBeVisible();
 await expect(page.locator('#retryButton')).toBeHidden();
 await page.locator('#joinMemberButton').click();
 await expect(page).toHaveURL(base+'/member/?business=merchant-a&joinFrom='+surface);
 await expect.poll(()=>page.evaluate(()=>window.initializedLiffIds)).toEqual(['2010787602-Member']);
 await expect(page.locator('#profileSetupView')).toBeVisible();
 expect(calls.filter(c=>c.action==='platform.business.public').map(c=>c.feature)).toEqual([features[surface],'membership']);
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
 await expect(page).toHaveURL(base+'/member/?business=merchant-a&joinFrom='+surface);
 if(native)await page.evaluate(()=>sessionStorage.setItem('qa-enrolled','1'));
 await page.locator('#saveProfileButton').click();
 const direct=fallback==='foreign-config';
 await expect(page).toHaveURL(base+'/'+surface+'/?business=merchant-a'+(native&&!direct?'&native-handoff=1':''));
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
