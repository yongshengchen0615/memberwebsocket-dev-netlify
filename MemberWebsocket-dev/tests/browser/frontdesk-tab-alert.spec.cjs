const { test, expect } = require('playwright/test');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const project = 'https://frontdesktest.supabase.co';
const config = { supabaseUrl: project, supabaseFunctionUrl: project+'/functions/v1/api', supabasePublishableKey: 'fixture-public' };
const liffId = '2010111111-desk';
const store = { business: 'shop-a', name: '測試商家', canConfirm: true, canReject: true };
const first = { key: 'a'.repeat(64), kind: 'new' }, second = { key: 'b'.repeat(64), kind:'modification' };
const snapshot = rows => ({type:'snapshot',alertSnapshot:{complete:true,rows}});
const sent = [], streams = new Map();
let rows = [first], gateway, origin;
function emit(frame) {
 for (const sockets of streams.values())
  for (const res of sockets) res.write(JSON.stringify(frame)+'\n');
}
test.beforeAll(async () => {
 gateway = http.createServer(async (req,res) => {
  const pathname = req.url.split('?')[0];
  if (pathname === '/config/config.json') {
   res.writeHead(200, { 'Content-Type': 'application/json' });
   return res.end(JSON.stringify(config));
  }
  if (pathname === '/fixture-api' && req.method === 'POST') {
   let raw = '';
   for await (const bytes of req) raw += bytes;
   const body = JSON.parse(raw);
   sent.push(body);
   const { action } = body;
   if (body.alertSnapshot?.listen) {
    if (!streams.has(action)) streams.set(action,new Set());
    const sockets = streams.get(action);
    sockets.add(res);
    res.on('close', () => sockets.delete(res));
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    return res.write(JSON.stringify(snapshot(rows))+'\n');
   }
   const data = ({
    'frontdesk.public': {name:store.name,frontdesk:{enabled:true,idlePolicyVersion:2,portalIdleMinutes:30,liffId}},
    'frontdesk.bootstrap': {staff:{id:'fixture-person',displayName:'櫃檯',status:'approved',permissionMode:'review'}},
    'frontdesk.bookings': {bookings:[]},
    'frontdesk.sync.status': {revision:'1'},
    'shared-frontdesk.public': {enabled:true,idlePolicyVersion:2,liffId},
    'shared-frontdesk.bootstrap': {staff:{status:'approved',displayName:'共用櫃檯'},stores:[store],portalIdleState:{minutes:30,remainingMs:1800000}},
    'shared-frontdesk.idle': {active:true,portalIdleState:{minutes:30,remainingMs:1800000}},
    'shared-frontdesk.bookings.list': {bookings:[]},
    'shared-frontdesk.bookings': {bookings:[]},
   })[action];
   res.writeHead(data?200:400, { 'Content-Type': 'application/json' });
   return res.end(JSON.stringify(data?{ok:true,data}:{ok:false,error:{message:'Unhandled: '+action}}));
  }
  if (!/^\/[a-z0-9_./-]+$/.test(pathname) || pathname.includes('..')) { res.writeHead(404);return res.end(); }
  const relative = pathname.slice(1)+(pathname.endsWith('/')?'index.html':'');
  if (!/\.(?:html|js|css)$/.test(relative)) { res.writeHead(404);return res.end(); }
  const type = relative.endsWith('.html')?'text/html; charset=utf-8':relative.endsWith('.css')?'text/css':'application/javascript';
  try {
   const body = fs.readFileSync(path.join(root,relative));
   res.writeHead(200, { 'Content-Type': type });
   res.end(body);
  } catch { res.writeHead(404);res.end(); }
 });
 await new Promise(resolve => gateway.listen(0,'127.0.0.1',resolve));
 origin = 'http://127.0.0.1:'+gateway.address().port;
});
test.afterAll(async () => {
 gateway.closeAllConnections();
 await new Promise(resolve => gateway.close(resolve));
});

test('AC-FD-BROWSER-001: both real pages flash only off-tab; in-page status persists until resolved', async ({context}) => {
 await context.route('https://static.line-scdn.net/**', route => route.fulfill({contentType:'application/javascript',body:''}));
 await context.addInitScript(({project}) => {
  addEventListener('blur',event=>{
   if(event.target===window&&window.dropIdleBlur)event.stopImmediatePropagation();
  },true);
  const originalFetch = window.fetch;
  window.fetch = (url,options) => originalFetch(String(url).startsWith(project+'/functions/v1/')?'/fixture-api':url,options);
  window.liffActivity={init:0,login:0,logout:0,openWindow:0};
  window.liff = {init:async()=>{liffActivity.init++;},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'fixture-id-token',login:()=>{liffActivity.login++;},logout:()=>{liffActivity.logout++;},openWindow:()=>{liffActivity.openWindow++;}};
  // Headless Chromium can consider both top-level tabs visible. Control the
  // lifecycle notification deterministically while retaining real HTTP streams and DOM.
  let hidden = false;
  Object.defineProperties(document,{visibilityState:{get:()=>hidden?'hidden':'visible'},hidden:{get:()=>hidden}});
  window.fixtureSetHidden = value => { hidden = value;document.dispatchEvent(new Event('visibilitychange')); };
 }, {project});
 const local = await context.newPage();
 const shared = await context.newPage();
 // Reduced motion permits exact background-title checks without timer flakiness.
 await shared.emulateMedia({reducedMotion:'reduce'});
 const localAlert = local.locator('#frontdeskTabAlert'), sharedAlert = shared.locator('#frontdeskTabAlert');
 await local.goto(origin+'/frontdesk/?business=shop-a');
 await shared.goto(origin+'/frontdesk-shared/?business=shop-a');
 await expect.poll(()=>sent.filter(x=>x.alertSnapshot?.listen).map(x=>x.action).sort())
  .toEqual(['frontdesk.sync.status','shared-frontdesk.sync.status']);
 expect(sent.filter(x=>x.alertSnapshot?.listen).every(x=>x.portalIdle?.operation==='check'&&!x.frontdeskIdle)).toBe(true);
 const localOriginal = '', sharedOriginal = '共用櫃檯｜商家預約工作台';
 await expect(local.locator('#businessName')).toHaveText('測試商家｜櫃檯');
 await expect(localAlert).toHaveText('有新預約待處理');
 await expect(local).toHaveTitle(localOriginal);
 await expect(sharedAlert).toHaveText('有新預約待處理');
 await expect(shared).toHaveTitle(sharedOriginal);

 await local.evaluate(()=>fixtureSetHidden(true));await shared.evaluate(()=>fixtureSetHidden(true));
 await expect(local).toHaveTitle('有新預約待處理');
 await expect(local).toHaveTitle(localOriginal);
 await expect(local).toHaveTitle('有新預約待處理');
 await expect(shared).toHaveTitle('有新預約待處理');
 await local.evaluate(()=>fixtureSetHidden(false));
 await expect(local).toHaveTitle(localOriginal);
 await expect(localAlert).toBeVisible();
 await local.evaluate(()=>fixtureSetHidden(true));
 rows = [first, second];emit(snapshot(rows));
 await expect(localAlert).toHaveText('有新預約和修改待處理');
 await expect(local).toHaveTitle('有新預約和修改待處理');
 // Unit tests cover deterministic title alternation. Under browser timer
 // clamping a fixed warning is equally valid; final restoration is tested below.
 await expect(shared).toHaveTitle('有新預約和修改待處理');

 await shared.evaluate(()=>fixtureSetHidden(false));
 await expect(shared).toHaveTitle(sharedOriginal);
 await expect(sharedAlert).toHaveText('有新預約和修改待處理');
 await expect.poll(()=>sent.filter(x=>x.action==='shared-frontdesk.bootstrap').length).toBe(2);
 await shared.evaluate(()=>fixtureSetHidden(true));
 await expect(shared).toHaveTitle('有新預約和修改待處理');
 expect(sent.filter(x=>x.alertSnapshot?.listen)).toHaveLength(2);

 rows = [second];emit(snapshot(rows));
 await expect(localAlert).toHaveText('有新預約修改待處理');
 await expect(shared).toHaveTitle('有新預約修改待處理');
 rows = [];emit(snapshot(rows));
 await expect(local).toHaveTitle(localOriginal);await expect(shared).toHaveTitle(sharedOriginal);
 await expect(localAlert).toBeHidden();await expect(sharedAlert).toBeHidden();
 for (const hasPendingConfirmation of [true,false]) {
  emit({type:'snapshot',alertSnapshot:{complete:false,rows:[],hasPendingConfirmation}});
  await expect(shared).toHaveTitle(hasPendingConfirmation ? '有新預約待處理' : sharedOriginal);
  if (hasPendingConfirmation) await expect(localAlert).toHaveText('有新預約待處理');
  else await expect(localAlert).toBeHidden();
 }
 // The alert can learn about idle expiry before a throttled alarm fires.
 const previousLocal=sent.filter(x=>x.action==='frontdesk.bootstrap');
 const previousShared=sent.filter(x=>x.action==='shared-frontdesk.bootstrap');
 const beginKeys=calls=>{
  let current=null;const keys=[];
  for(const {portalIdle} of calls){
   expect(portalIdle?.key).toMatch(/^[0-9a-f]{64}$/);
   if(portalIdle.operation==='begin'){expect(keys).not.toContain(portalIdle.key);current=portalIdle.key;keys.push(current);}
   else{expect(portalIdle.operation).toBe('check');expect(portalIdle.key).toBe(current);}
  }
  return keys;
 };
 const oldLocalKeys=beginKeys(previousLocal),oldSharedKeys=beginKeys(previousShared);
 expect(oldLocalKeys).toHaveLength(1);expect(oldSharedKeys).toHaveLength(1);
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:1,login:0,logout:0,openWindow:0});
 emit({type:'revoked',status:401,code:'FRONTDESK_IDLE_EXPIRED'});
 await expect(local.locator('#refresh')).toBeHidden();
 await expect(shared.locator('#refreshPortal')).toBeHidden();
 await expect(local.locator('#status')).toContainText('返回此頁時將自動重新登入');
 await expect(shared.locator('#portalStatus')).toContainText('返回此頁時將自動重新登入');
 await expect(local.locator('#bookings')).toBeEmpty();
 await expect(local.locator('#account')).toBeEmpty();await expect(shared.locator('#staffPanel')).toBeHidden();
 await expect(localAlert).toBeHidden();await expect(sharedAlert).toBeHidden();
 await expect(local).toHaveTitle(localOriginal);await expect(shared).toHaveTitle(sharedOriginal);
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(0);
 // Reconnect while hidden must not start a new identity session. Only each
 // actual foreground return triggers a fresh credential-bound marker.
 await local.evaluate(()=>window.dispatchEvent(new Event('online')));
 await shared.evaluate(()=>window.dispatchEvent(new Event('online')));
 expect(sent.filter(x=>x.action==='frontdesk.bootstrap')).toHaveLength(previousLocal.length);
 expect(sent.filter(x=>x.action==='shared-frontdesk.bootstrap')).toHaveLength(previousShared.length);
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:1,login:0,logout:0,openWindow:0});
 await local.evaluate(()=>fixtureSetHidden(false));await shared.evaluate(()=>fixtureSetHidden(false));
 const beginCount=action=>sent.filter(x=>x.action===action&&x.portalIdle?.operation==='begin').length;
 await expect.poll(()=>beginCount('frontdesk.bootstrap')).toBe(oldLocalKeys.length+1);
 await expect.poll(()=>beginCount('shared-frontdesk.bootstrap')).toBe(oldSharedKeys.length+1);
 await expect(local.locator('#refresh')).toBeVisible();await expect(shared.locator('#refreshPortal')).toBeVisible();
 for(const [action,old] of [['frontdesk.bootstrap',oldLocalKeys],['shared-frontdesk.bootstrap',oldSharedKeys]]){
  const keys=beginKeys(sent.filter(x=>x.action===action));
  expect(keys).toHaveLength(old.length+1);expect(keys.slice(0,-1)).toEqual(old);expect(keys.at(-1)).not.toBe(old.at(-1));
 }
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:2,login:0,logout:0,openWindow:0});
 // A shortened root policy uses the modern server code; the transport must
 // preserve it even when the local deadline has not yet elapsed. Repeat the
 // real return path without weakening the original legacy expiry above.
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(2);
 await local.evaluate(()=>fixtureSetHidden(true));await shared.evaluate(()=>fixtureSetHidden(true));
 const secondLocal=beginKeys(sent.filter(x=>x.action==='frontdesk.bootstrap'));
 const secondShared=beginKeys(sent.filter(x=>x.action==='shared-frontdesk.bootstrap'));
 emit({type:'revoked',status:401,code:'PORTAL_IDLE_EXPIRED'});
 await expect(local.locator('#refresh')).toBeHidden();await expect(shared.locator('#refreshPortal')).toBeHidden();
 await expect(local.locator('#bookings')).toBeEmpty();await expect(local.locator('#account')).toBeEmpty();await expect(shared.locator('#staffPanel')).toBeHidden();
 await expect(local.locator('#status')).toContainText('返回此頁時將自動重新登入');
 await expect(shared.locator('#portalStatus')).toContainText('返回此頁時將自動重新登入');
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(0);
 await local.evaluate(()=>window.dispatchEvent(new Event('online')));await shared.evaluate(()=>window.dispatchEvent(new Event('online')));
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:2,login:0,logout:0,openWindow:0});
 expect(beginKeys(sent.filter(x=>x.action==='frontdesk.bootstrap'))).toEqual(secondLocal);
 expect(beginKeys(sent.filter(x=>x.action==='shared-frontdesk.bootstrap'))).toEqual(secondShared);
 await local.evaluate(()=>fixtureSetHidden(false));await shared.evaluate(()=>fixtureSetHidden(false));
 await expect.poll(()=>beginCount('frontdesk.bootstrap')).toBe(secondLocal.length+1);
 await expect.poll(()=>beginCount('shared-frontdesk.bootstrap')).toBe(secondShared.length+1);
 await expect(local.locator('#refresh')).toBeVisible();await expect(shared.locator('#refreshPortal')).toBeVisible();
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:3,login:0,logout:0,openWindow:0});
 for(const [action,old] of [['frontdesk.bootstrap',secondLocal],['shared-frontdesk.bootstrap',secondShared]]){
  const keys=beginKeys(sent.filter(x=>x.action===action));expect(keys).toHaveLength(old.length+1);expect(keys.slice(0,-1)).toEqual(old);
 }
 // AC442-DESK: the resumed WebView omitted both visibility and focus.
 // Simulated input cannot start sign-in. One actual foreground gesture can.
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(2);
 emit({type:'revoked',status:401,code:'PORTAL_IDLE_EXPIRED'});
 await expect(local.locator('#refresh')).toBeHidden();await expect(shared.locator('#refreshPortal')).toBeHidden();
 for(const page of [local,shared]){
  await page.evaluate(()=>document.body.click());
  expect(await page.evaluate(()=>window.liffActivity.init)).toBe(3);
 }
 await local.locator('#status').click();
 await shared.keyboard.press('Tab');
 // start() resets refresh controls before LIFF init. Wait for the same
 // authenticated begin request as the two visibility-return cases above.
 for(const action of ['frontdesk.bootstrap','shared-frontdesk.bootstrap'])await expect.poll(()=>beginCount(action)).toBe(4);
 await expect(local.locator('#refresh')).toBeVisible();await expect(shared.locator('#refreshPortal')).toBeVisible();
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:4,login:0,logout:0,openWindow:0});
 for(const action of ['frontdesk.bootstrap','shared-frontdesk.bootstrap']){
  expect(beginKeys(sent.filter(x=>x.action===action))).toHaveLength(4);
 }
 // An unpaired native window focus must not require the gesture above.
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(2);
 emit({type:'revoked',status:401,code:'PORTAL_IDLE_EXPIRED'});
 await expect(local.locator('#refresh')).toBeHidden();await expect(shared.locator('#refreshPortal')).toBeHidden();
 for(const page of [local,shared]) {
  await page.evaluate(()=>{
   window.dropIdleBlur=true;
   const frame=document.createElement('iframe');document.body.append(frame);frame.contentWindow.focus();
   dispatchEvent(new Event('online'));dispatchEvent(new Event('focus'));
  });
  expect(await page.evaluate(()=>window.liffActivity.init)).toBe(4);
  await page.evaluate(()=>window.focus());
 }
 await expect(local.locator('#refresh')).toBeVisible();await expect(shared.locator('#refreshPortal')).toBeVisible();
 for(const action of ['frontdesk.bootstrap','shared-frontdesk.bootstrap'])await expect.poll(()=>beginCount(action)).toBe(5);
 for(const page of [local,shared])expect(await page.evaluate(()=>window.liffActivity)).toEqual({init:5,login:0,logout:0,openWindow:0});
 await local.close();await shared.close();
 await expect.poll(()=>[...streams.values()].reduce((n,sockets)=>n+sockets.size,0)).toBe(0);
});
