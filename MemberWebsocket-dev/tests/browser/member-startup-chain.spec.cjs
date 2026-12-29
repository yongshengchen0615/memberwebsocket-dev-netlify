const {test,expect}=require('playwright/test');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const baselineRef=process.env.LINE_STARTUP_BASE_REF||'';
if(baselineRef&&!/^[0-9a-f]{40}$/.test(baselineRef))throw Error('Expected an exact baseline SHA');
const baselineFiles=new Map();
if(baselineRef)for(const file of ['member/index.html','member/app.js','member-system.js']){
 baselineFiles.set(file,execFileSync('git',['show',baselineRef+':MemberWebsocket-dev/'+file],{cwd:root}));
}
const profile={profileComplete:true,membershipRequired:false,displayName:'Synthetic Member',memberCode:'M-FIXTURE',status:'active'};
const terms={id:'T-1',version:'1',title:'最新條款',summary:'概要',body:'閱讀後再同意。'.repeat(3000),required:true};
const cfg={supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'public-fixture',
 memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',eventLiffId:'2010787602-event',calendarLiffId:'2010787602-calendar',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const wait=()=>{let release;const pending=new Promise(r=>{release=r;});return{pending,release};};
async function fixture(page,{holdSdk=false,holdPresence=false,consent=false,legacy=false,diagnostics=false}={}){
 const origin=diagnostics?'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app':'https://member-fixture.test';
 const calls=[];const sdk=wait(),presence=wait();let bytes=0;
 await page.addInitScript(()=>{
  const observer=new MutationObserver(()=>{
   const card=document.getElementById('memberView'),copy=document.getElementById('copyMemberIdentityCode');
   if(card&&!card.classList.contains('hidden')&&copy&&!copy.disabled){
    performance.mark('fixture:member-visible');observer.disconnect();
   }
  });
  observer.observe(document,{subtree:true,childList:true,attributes:true,attributeFilter:['class','disabled']});
 });
 await page.route(origin+'/**',route=>{
  const p=new URL(route.request().url()).pathname;
  if(p==='/config/config.json'){calls.push({action:'config',at:Date.now()});return route.fulfill({json:cfg});}
  const file=path.resolve(root,'.'+(p.endsWith('/')?p+'index.html':p));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file))return route.fulfill({status:404,body:''});
  return route.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.css')?'text/css':'text/html',body:baselineFiles.get(path.relative(root,file))||fs.readFileSync(file)});
 });
 await page.route('https://static.line-scdn.net/**',route=>route.fulfill({contentType:'text/javascript',body:
  "window.liff={init:async()=>performance.mark('fixture:liff-init'),isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'fake-token',getDecodedIDToken:()=>({name:'Fixture'}),getProfile:()=>new Promise(()=>{})}"}));
 await page.route('https://cdn.jsdelivr.net/**',async route=>{
  calls.push({action:'shared-sdk',at:Date.now()});
  if(holdSdk)await sdk.pending;
  return route.abort();
 });
 await page.route('https://fixture.supabase.co/**',async route=>{
  if(route.request().method()!=='POST')return route.fulfill({status:204});
  const input=route.request().postDataJSON();calls.push({action:input.action,at:Date.now(),view:input.view});
  if(holdPresence&&input.action==='user.member.presence.online')await presence.pending;
  let data={};
  if(input.action==='platform.business.public')data={business:'synthetic-shop',name:'Fixture',features:{membership:true},line:{memberLiffId:cfg.memberLiffId}};
  if(input.action==='user.member.bootstrap'){
   data={profile,consentRequired:consent,...(input.view==='first-screen'&&!consent?{}:{terms})};
  }
  const body=JSON.stringify({ok:true,data});
  if(input.action==='user.member.bootstrap')bytes=Buffer.byteLength(body);
  return route.fulfill({contentType:'application/json',body});
 });
 const start=Date.now();
 const query=legacy?'':diagnostics?'?liff.state='+encodeURIComponent('/?business=synthetic-shop&startupDiagnostics=1'):'?business=synthetic-shop';
 await page.goto(origin+'/member/'+query,{waitUntil:'commit'});
 return{calls,sdk,presence,start,bytes:()=>bytes};
}
test('LINE first screen: verified merchant card is ready even with shared SDK or presence unresolved',async({page})=>{
 const h=await fixture(page,{holdSdk:true,holdPresence:true});
 try{
  await expect(page.locator('#copyMemberIdentityCode')).toBeVisible({timeout:6000});
  await expect(page.locator('#copyMemberIdentityCode')).toBeEnabled();
  const names=h.calls.map(c=>c.action);
  expect(names.includes('shared-sdk')).toBe(false);
  expect(names.indexOf('user.member.session.claim')).toBeLessThan(names.indexOf('user.member.bootstrap'));
  expect(h.calls.find(c=>c.action==='user.member.bootstrap')?.view).toBe('first-screen');
  expect(h.bytes()).toBeLessThan(500);
  const marks=await page.evaluate(()=>performance.getEntriesByType('mark').map(x=>x.name));
  for(const stage of ['start','config-ready','liff-ready','session-claimed','bootstrap-start','bootstrap-ready','view-member'])
   expect(marks).toContain('member-startup:'+stage);
 }finally{h.sdk.release();h.presence.release();}
});
test('LINE first screen: compact mode does not hide required renewal terms',async({page})=>{
 const h=await fixture(page,{consent:true});
 await expect(page.locator('#termsRenewView')).toBeVisible();
 await expect(page.locator('#memberView')).toBeHidden();
 await expect(page.locator('#renewTermsBody')).toContainText('閱讀後再同意');
 expect(h.calls.find(c=>c.action==='user.member.bootstrap')?.view).toBe('first-screen');
});
test('legacy LINE card starts before the optional pinned SDK and retains its fallback',async({page})=>{
 const h=await fixture(page,{legacy:true,holdSdk:true});
 try{
  await expect(page.locator('#copyMemberIdentityCode')).toBeVisible();
  await expect.poll(()=>h.calls.filter(c=>c.action==='shared-sdk').length).toBe(1);
  const names=h.calls.map(c=>c.action);
  expect(names.indexOf('shared-sdk')).toBeGreaterThan(names.indexOf('user.member.bootstrap'));
 }finally{h.sdk.release();}
});
test('testing alias can read anonymous phases from the nested LINE entry query',async({page})=>{
 await fixture(page,{diagnostics:true});
 const readout=page.locator('#member-startup-diagnostics pre');
 await expect(readout).toBeVisible();
 await expect(readout).toContainText('view-member');
 await expect(readout).not.toContainText('fake-token');
 await expect(readout).not.toContainText('Synthetic Member');
});
if(process.env.LINE_STARTUP_MEASURE==='1')test('controlled mobile dependency trace and response bytes',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const h=await fixture(page,{holdPresence:true});
 try{
  await expect.poll(()=>h.calls.find(x=>x.action==='user.member.presence.online')).toBeTruthy();
  // Laboratory input, identical for base and candidate. The delay is simulated.
  await new Promise(resolve=>setTimeout(resolve,600));
  h.presence.release();
  await expect(page.locator('#copyMemberIdentityCode')).toBeVisible();
  const marks=await page.evaluate(()=>performance.getEntriesByType('mark').map(x=>[x.name,Math.round(x.startTime)]));
  console.log('LINE_STARTUP_LAB '+JSON.stringify({calls:h.calls.map(c=>[c.action,c.at-h.start]),viewMs:marks.find(([name])=>name==='fixture:member-visible')?.[1],bootstrapBytes:h.bytes(),marks}));
 }finally{h.sdk.release();h.presence.release();}
});
