const {test,expect}=require('playwright/test');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..');
const base='https://startup-fixture.test', api='https://fixture.supabase.co';
const lif={memberLiffId:'2010787602-member',pointsLiffId:'2010787602-points',eventLiffId:'2010787602-event',calendarLiffId:'2010787602-calendar',bookingLiffId:'2010787602-booking',adminLiffId:'2010900000-admin'};
const config={supabaseUrl:api,supabaseFunctionUrl:api+'/functions/v1/api',supabasePublishableKey:'public-fixture',...lif};
function gate(){
 let done;const wait=new Promise(resolve=>{done=resolve;});return {wait,open:done};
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
