const {test}=require('node:test');
const assert=require('node:assert/strict');
const {JSDOM}=require('jsdom');
const fs=require('node:fs'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../../frontdesk/app.js'),'utf8');
const entry='https://frontdesk.test/frontdesk/?business=shop-a&bookingId=fixture';
const key='frontdesk_line_reauth:shop-a';
const fixtureHtml='<!doctype html><html><head><title>Frontdesk</title></head><body>'+
 '<h1 id="businessName"></h1><p id="status" role="status"></p><ol id="progress"></ol>'+
 '<section id="account"></section><div class="frontdesk-toolbar"><h2></h2><p id="bookingSummary"></p>'+
 '<button id="refresh">重新整理</button></div><section id="bookings"></section></body></html>';

async function session({url=entry,storage=new Map(),loggedIn=true,inClient=false,token='verified-id-token',
  storageBlocked=false,logoutFails=false,logoutNoop=false,initFails=false,
  bootstrapError=null,permissionMode='notify_only',idlePolicy=false,clock=null}={}){
 const dom=new JSDOM(fixtureHtml,{url,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,calls=[];
 if(clock)w.Date.now=clock;
 Object.defineProperty(w,'sessionStorage',{configurable:true,value:{
   getItem(k){if(storageBlocked)throw Error('disabled');return storage.get(k)||null;},
   setItem(k,v){if(storageBlocked)throw Error('disabled');storage.set(k,v);},
   removeItem(k){if(storageBlocked)throw Error('disabled');storage.delete(k);}
 }});
 w.liff={
   async init(input){calls.push(['init',input.liffId]);if(initFails)throw Error('init failed');},
   isInClient:()=>inClient,isLoggedIn:()=>loggedIn,
   logout(){calls.push(['logout']);if(logoutFails)throw Error('logout fails');if(!logoutNoop)loggedIn=false;},
   login(opts){calls.push(['login',opts.redirectUri]);},
   getIDToken(){calls.push(['token']);return token;}
 };
 w.fetch=async(_url,opts)=>{
   if(!opts?.body)return{ok:true,json:async()=>({
     supabaseFunctionUrl:'https://db.test/functions/v1/api',supabasePublishableKey:'public'
   })};
   const input=JSON.parse(opts.body);calls.push(['request',input.action,input.idToken,input.syncLineName,input.portalIdle??input.frontdeskIdle,input.targetBusiness]);
   if(input.action==='frontdesk.bootstrap'&&bootstrapError)return{
     ok:false,status:401,json:async()=>({ok:false,error:{code:bootstrapError,message:'LINE 身分失效'}})
   };
   const data=input.action==='frontdesk.public'
     ? {name:'商家',frontdesk:{enabled:true,liffId:'2010999999-desk',...(idlePolicy?{idlePolicyVersion:typeof idlePolicy==='object'?3:typeof idlePolicy==='number'?2:1,...(typeof idlePolicy==='object'?{portalIdleMinutes:idlePolicy.minutes}:typeof idlePolicy==='number'?{portalIdleMinutes:idlePolicy}:{})}:{})}}
     :input.action==='frontdesk.bootstrap'
     ? {staff:{displayName:'櫃檯人員',status:'approved',permissionMode},...(typeof idlePolicy==='object'?{sharedStores:[{business:'shop-b',name:'乙店'}],portalIdleState:{minutes:idlePolicy.minutes,remainingMs:idlePolicy.minutes*60000}}:{})}
     : input.action==='frontdesk.idle'&&typeof idlePolicy==='object'?{active:true,portalIdleState:{minutes:60,remainingMs:idlePolicy.minutes*60000}}
     : {bookings:[{id:'booking-a',status:'pending',name:'私有預約',updatedAt:'v1',services:[]}]};
   return{ok:true,status:200,json:async()=>({ok:true,data})};
 };
 const ready=new Promise(resolve=>w.addEventListener('frontdesk-ready',resolve,{once:true}));
 if(idlePolicy)w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-browser-idle.js'),'utf8'));
 w.eval(source.replace("document.addEventListener('click',touchFrontdeskIdle,true);","window.__idleTouchTest=touchFrontdeskIdle;document.addEventListener('click',touchFrontdeskIdle,true);"));await ready;
 return{
   dom,w,storage,calls,
   redirect:calls.find(([a])=>a==='login')?.[1],
   actions:calls.filter(([a])=>a==='request').map(x=>x[1]),
   callsNamed:name=>calls.filter(([a])=>a===name),
   close:()=>w.close()
 };
}
test('AC-FD-AUTH-001: fresh external entry logs out a cached LIFF user and never loads protected bookings',async()=>{
 const h=await session();
 try{
   assert.deepEqual(h.calls.filter(x=>x[0]!=='request').map(x=>x[0]),['init','logout','login']);
   assert.equal(h.actions.includes('frontdesk.public'),true);
   assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
   assert.equal(h.callsNamed('token').length,0);
   assert.equal(h.w.document.querySelectorAll('#account button').length,0);
   const u=new URL(h.redirect),marker=u.searchParams.get('frontdesk_line_reauth');
   assert.match(marker,/^[a-f0-9]{32}$/);
   assert.equal(u.searchParams.get('business'),'shop-a');
   assert.equal(u.searchParams.get('bookingId'),'fixture');
   assert.equal(JSON.parse(h.storage.get(key)).nonce,marker);
   assert.equal(h.storage.get(key).includes('verified-id-token'),false);
 }finally{h.close();}
});
test('AC-FD-AUTH-002: signed-out external entry uses LINE Login without redundant logout',async()=>{
 const h=await session({loggedIn:false});
 try{
  assert.deepEqual(h.calls.filter(x=>x[0]!=='request').map(x=>x[0]),['init','login']);
  assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
 }finally{h.close();}
});
test('AC-FD-AUTH-003: only matching one-time callback can open approved staff page',async()=>{
 const first=await session();
 const callback=first.redirect,storage=first.storage;first.close();
 const fresh=await session({url:callback,storage});
 try{
  assert.deepEqual(fresh.calls.filter(x=>x[0]!=='request').map(x=>x[0]),['init','token']);
  assert.deepEqual(fresh.actions.slice(0,2),['frontdesk.public','frontdesk.bootstrap']);
  assert.equal(storage.has(key),false);
  assert.equal(fresh.w.location.href,entry);
  assert.equal(fresh.w.document.querySelectorAll('#account button').length,0);
  assert.match(fresh.w.document.getElementById('account').textContent,/已核准/);
 }finally{fresh.close();}
 const reopened=await session({url:entry,storage});
 try{
  assert.deepEqual(reopened.calls.filter(x=>x[0]!=='request').map(x=>x[0]),['init','logout','login']);
  assert.equal(reopened.actions.includes('frontdesk.bootstrap'),false);
 }finally{reopened.close();}
});
for(const mode of ['missing','expired','future','wrong-nonce','wrong-path','wrong-tenant','corrupt']){
 test('AC-FD-AUTH-004: '+mode+' callback denies reuse of prior LINE identity',async()=>{
  const first=await session();const storage=first.storage;let callback=first.redirect;first.close();
  const record=JSON.parse(storage.get(key));
  if(mode==='missing')storage.delete(key);
  if(mode==='expired')record.createdAt=Date.now()-6*60*1000;
  if(mode==='future')record.createdAt=Date.now()+60*1000;
  if(mode==='wrong-nonce')record.nonce='0'.repeat(32);
  if(mode==='wrong-path')record.pathname='/other/';
  if(mode==='wrong-tenant')record.business='another-tenant';
  if(mode==='corrupt')storage.set(key,'not-json');
  else if(mode!=='missing')storage.set(key,JSON.stringify(record));
  const h=await session({url:callback,storage});
  try{
   assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
   assert.equal(h.callsNamed('token').length,0);
   assert.equal(h.callsNamed('login').length,0,'invalid callbacks must not redirect forever');
   assert.match(h.w.document.getElementById('status').textContent,/登入回跳/);
   assert.equal(h.w.document.querySelector('#account button'),null);
  }finally{h.close();}
 });
}
test('AC-FD-AUTH-005: missing browser storage fails closed, including previously logged-in users',async()=>{
 const h=await session({storageBlocked:true});
 try{
  assert.equal(h.callsNamed('login').length,0);
  assert.equal(h.callsNamed('token').length,0);
  assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
  assert.match(h.w.document.getElementById('status').textContent,/儲存空間/);
 }finally{h.close();}
});
for(const mode of ['logoutFails','logoutNoop']){
 test('AC-FD-AUTH-006: '+mode+' cannot silently reuse a prior LINE session',async()=>{
  const h=await session({[mode]:true});
  try{
   assert.equal(h.callsNamed('login').length,0);
   assert.equal(h.callsNamed('token').length,0);
   assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
   assert.match(h.w.document.getElementById('status').textContent,/先前|無法清除/);
  }finally{h.close();}
 });
}
test('AC-FD-AUTH-007: LINE LIFF browser automatically signs in and server validates on each entry',async()=>{
 const h=await session({inClient:true,permissionMode:'review'});
 try{
  assert.deepEqual(h.calls.filter(x=>x[0]!=='request').map(x=>x[0]),['init','token']);
  assert.deepEqual(h.actions.slice(0,3),['frontdesk.public','frontdesk.bootstrap','frontdesk.bookings']);
  assert.equal(h.calls.find(x=>x[1]==='frontdesk.bootstrap')?.[2],'verified-id-token');
  assert.match(h.w.document.getElementById('bookings').textContent,/私有預約/);
  const readyAgain=new Promise(resolve=>h.w.addEventListener('frontdesk-ready',resolve,{once:true}));
  h.w.dispatchEvent(new h.w.Event('pagehide'));
  assert.equal(h.w.document.getElementById('bookings').textContent,'');
  const event=new h.w.Event('pageshow');Object.defineProperty(event,'persisted',{value:true});
  h.w.dispatchEvent(event);await readyAgain;
  assert.equal(h.callsNamed('init').length,2,'bfcache resume must freshly initialize LIFF');
  assert.equal(h.calls.filter(x=>x[0]==='request'&&x[1]==='frontdesk.bootstrap').length,2,
    'server must revalidate on bfcache return: '+JSON.stringify({calls:h.calls,status:h.w.document.getElementById('status').textContent}));
 }finally{h.close();}
});
test('AC-LINE-NAME-011: LINE entry and manual refresh both explicitly check for a new display name',async()=>{
 const h=await session({inClient:true});
 try{
  const flags=()=>h.calls.filter(x=>x[0]==='request'&&x[1]==='frontdesk.bootstrap').map(x=>x[3]);
  assert.deepEqual(flags(),[true]);
  await h.w.document.getElementById('refresh').onclick();
  assert.deepEqual(flags(),[true,true]);
 }finally{h.close();}
});
test('AC-FD-AUTH-008: LIFF client without signed-in identity is denied without unsupported login',async()=>{
 const h=await session({inClient:true,loggedIn:false});
 try{
  assert.equal(h.callsNamed('login').length,0);
  assert.equal(h.callsNamed('token').length,0);
  assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
  assert.match(h.w.document.getElementById('status').textContent,/尚未完成登入/);
 }finally{h.close();}
});
test('AC-FD-AUTH-009: external login return without a LINE session fails without redirect loop',async()=>{
 const first=await session();const {storage,redirect}=first;first.close();
 const h=await session({storage,url:redirect,loggedIn:false});
 try{
  assert.equal(h.callsNamed('login').length,0);
  assert.equal(h.callsNamed('token').length,0);
  assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
  assert.match(h.w.document.getElementById('status').textContent,/LINE 登入未完成/);
 }finally{h.close();}
});
test('AC-FD-AUTH-010: missing ID token never reaches protected API',async()=>{
 const h=await session({inClient:true,token:''});
 try{
  assert.equal(h.actions.includes('frontdesk.bootstrap'),false);
  assert.equal(h.w.document.querySelectorAll('#bookings button').length,0);
  assert.match(h.w.document.getElementById('status').textContent,/無法取得 LINE 身分憑證/);
 }finally{h.close();}
});
test('AC-FD-AUTH-011: invalid server LINE token leaves no re-login button or private data',async()=>{
 const h=await session({inClient:true,bootstrapError:'FRONTDESK_AUTH_INVALID'});
 try{
  assert.equal(h.actions.includes('frontdesk.bootstrap'),true);
  assert.equal(h.w.document.querySelectorAll('#account button').length,0);
  assert.equal(h.w.document.getElementById('bookings').textContent,'');
  assert.match(h.w.document.getElementById('status').textContent,/LINE 身分已失效/);
  h.w.document.getElementById('refresh').click();
  assert.equal(h.actions.filter(x=>x==='frontdesk.bootstrap').length,1,
    'manual refresh may not send an empty/expired token');
 }finally{h.close();}
});
test('AC-FD-AUTH-012: no manual re-login UI is generated anywhere in the frontdesk page',()=>{
 assert.doesNotMatch(source,/重新登入 LINE|node\('button','重新登入/);
 const html=fs.readFileSync(path.join(__dirname,'../../frontdesk/index.html'),'utf8');
 assert.doesNotMatch(html,/重新登入 LINE/);
  assert.ok(html.includes('app.js?v=20261122-frontdesk-reads1-loading-20261123-2-confirm'));
});

test('AC-FD-IDLE-BROWSER: same-channel entry restores an opaque key until exactly 30 minutes idle',()=>{
 const dom=new JSDOM(fixtureHtml,{url:entry,runScripts:'outside-only'}),w=dom.window;
 try{
  const source=fs.readFileSync(path.join(__dirname,'../../frontdesk-browser-idle.js'),'utf8');
  w.eval(source);
  let time=1700000000000;
  const open=(liffId)=>w.FrontdeskBrowserIdle.create({liffId,now:()=>time});
  const first=open('2010999999-desk');
  assert.equal(first.restore(),'missing');
  first.begin();
  const body=first.payload();
  assert.equal(body.operation,'begin');
  assert.match(body.key,/^[0-9a-f]{64}$/);
  assert.equal(open('2010999999-other').restore(),'missing','no unsent or unverified session on disk');
  time+=5000; // lost bootstrap reply then a retry does not restart the idle clock
  first.acknowledge('begin');
  assert.equal(first.remainingMs(),30*60*1000-5000);
  assert.equal(open('2010888888-other').restore(),'missing','do not borrow a different LINE channel');
  time+=30*60*1000-5001;
  const switched=open('2010999999-another');
  assert.equal(switched.restore(),'ready');
  assert.equal(switched.payload().operation,'check');
  assert.equal(switched.payload().key,body.key);
  switched.acknowledge('check');
  time+=1;
  assert.equal(open('2010999999-desk').restore(),'expired');
 }finally{dom.window.close();}
});

test('AC-FD-IDLE-BROWSER: only a confirmed activity response refreshes the marker; an old response cannot restore invalidated signin',()=>{
 const dom=new JSDOM(fixtureHtml,{url:entry,runScripts:'outside-only'}),w=dom.window;
 try{
  w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-browser-idle.js'),'utf8'));
  let time=1700000000000;
  const open=()=>w.FrontdeskBrowserIdle.create({liffId:'2010999999-desk',now:()=>time});
  const live=open();live.begin();live.acknowledge('begin');
  time+=25*60*1000;
  assert.equal(live.payload({interactive:true}).operation,'touch');
  live.acknowledge('touch');
  time+=6*60*1000;
  assert.equal(open().restore(),'ready');
  live.invalidate();
  live.acknowledge('touch');
  assert.equal(open().restore(),'expired');
 }finally{dom.window.close();}
});

test('AC-FD-IDLE-ENTRY: switch merchant entrance under the verified source without looping through LINE Login',async()=>{
 let now=1700000000000;
 const clock=()=>now;
 const first=await session({idlePolicy:true,clock});
 assert.equal(first.actions.includes('frontdesk.bootstrap'),false);
 const storage=first.storage, callback=first.redirect;
 first.close();
 const initial=await session({url:callback,storage,idlePolicy:true,clock});
 const saved=initial.calls.find(c=>c[1]==='frontdesk.bootstrap')[4];
 assert.equal(saved.operation,'begin');
 initial.close();
 now+=30*60*1000-1;
 const switched=await session({url:entry+'&targetBusiness=shop-b',storage,idlePolicy:true,clock});
 assert.equal(switched.callsNamed('logout').length,0);
 assert.equal(switched.callsNamed('login').length,0);
 assert.deepEqual(switched.calls.find(c=>c[1]==='frontdesk.bootstrap')[4],{key:saved.key,operation:'check'});
 switched.close();
 now+=1;
 const expired=await session({url:entry+'&targetBusiness=shop-b',storage,idlePolicy:true,clock});
 try{
  assert.equal(expired.actions.includes('frontdesk.bootstrap'),false);
  assert.equal(expired.callsNamed('login').length,1);
 }finally{expired.close();}
});


test('AC-IDLE-FLP-FD-001: configured five minute in-client frontdesk reopens automatically without logout or manual button',async()=>{
 let now=1700000000000;const clock=()=>now;
 const first=await session({idlePolicy:5,clock,inClient:true});const key=first.calls.find(c=>c[1]==='frontdesk.bootstrap')[4].key;const storage=first.storage;first.close();
 now+=5*60000-1;const same=await session({idlePolicy:5,clock,inClient:true,storage});assert.equal(same.calls.find(c=>c[1]==='frontdesk.bootstrap')[4].key,key);same.close();
 now+=1;const returned=await session({idlePolicy:5,clock,inClient:true,storage});try{
  const proof=returned.calls.find(c=>c[1]==='frontdesk.bootstrap')?.[4];assert.ok(proof);assert.notEqual(proof.key,key);assert.equal(proof.operation,'begin');
  assert.equal(returned.callsNamed('logout').length,0);assert.equal(returned.callsNamed('login').length,0);
 }finally{returned.close();}
});

test('AC-IDLE-FLP-ROUTED-BROWSER: selected shorter policy persists; longer switch does not extend until confirmed activity',()=>{
 const dom=new JSDOM(fixtureHtml,{url:entry,runScripts:'outside-only'}),w=dom.window;
 try{w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-browser-idle.js'),'utf8'));let now=1700000000000;
  const open=()=>w.FrontdeskBrowserIdle.create({liffId:'2010999999-desk',scope:'routed-qa',routed:true,now:()=>now});
  const live=open();live.begin();live.acknowledge('begin',{minutes:30,remainingMs:1800000});const key=live.payload().key;
  now+=60000;assert.equal(live.payload({select:true}).operation,'select');live.acknowledge('select',{minutes:5,remainingMs:240000});assert.equal(live.remainingMs(),240000);
  live.acknowledge('select',{minutes:60,remainingMs:240000});assert.equal(live.remainingMs(),240000);
  const reloaded=open();assert.equal(reloaded.restore(),'ready');assert.equal(reloaded.remainingMs(),240000);assert.equal(reloaded.payload().key,key);
  reloaded.acknowledge('touch',{minutes:60,remainingMs:3600000});assert.equal(reloaded.remainingMs(),3600000);
  now+=3600000;assert.equal(open().restore(),'expired');reloaded.acknowledge('touch',{minutes:60,remainingMs:3600000});assert.equal(open().restore(),'expired');
 }finally{dom.window.close();}
});

test('AC-IDLE-FLP-SOURCE-UI: adopted target selection is verified before first private booking request',async()=>{
 const h=await session({url:entry+'&targetBusiness=shop-b',idlePolicy:{minutes:4},inClient:true,permissionMode:'review'});try{
 const requests=h.calls.filter(c=>c[0]==='request');const begin=requests.find(c=>c[1]==='frontdesk.bootstrap')[4],selection=requests.find(c=>c[1]==='frontdesk.idle');assert.equal(begin.operation,'begin');assert.equal(selection[4].operation,'select');assert.equal(selection[5],'shop-b');assert.equal(selection[4].key,begin.key);assert.ok(requests.indexOf(selection)<requests.findIndex(c=>c[1]==='frontdesk.bookings'));assert.equal(requests.find(c=>c[1]==='frontdesk.bookings')[5],'shop-b');
 }finally{h.close();}
});

test('AC-IDLE-FLP-DESK-ACTIVITY: active typing/scrolling renews configured desk once, untrusted/background input does not',async()=>{
 let now=1700000000000;const h=await session({idlePolicy:5,clock:()=>now,inClient:true});try{
 const event={type:'keydown',isTrusted:true,target:h.w.document.getElementById('status')};
 for(let i=0;i<20;i++)h.w.__idleTouchTest(event);await new Promise(r=>setImmediate(r));
 assert.equal(h.calls.filter(c=>c[1]==='frontdesk.idle'&&c[4]?.operation==='touch').length,1);
 now+=16000;h.w.__idleTouchTest({...event,isTrusted:false});await new Promise(r=>setImmediate(r));assert.equal(h.calls.filter(c=>c[1]==='frontdesk.idle').length,1);
 }finally{h.close();}
});

test('AC-IDLE-FLP-ROUTED-FRESH: expired four-minute session cannot cap verified fresh sixty-minute begin',()=>{
 const dom=new JSDOM(fixtureHtml,{url:entry,runScripts:'outside-only'}),w=dom.window;
 try{w.eval(fs.readFileSync(path.join(__dirname,'../../frontdesk-browser-idle.js'),'utf8'));let now=1700000000000;
  const open=()=>w.FrontdeskBrowserIdle.create({liffId:'2010999999-desk',scope:'routed-fresh',routed:true,minutes:30,now:()=>now});
  const first=open();first.begin();first.acknowledge('begin',{minutes:4,remainingMs:240000});const firstKey=first.payload().key;
  now+=240000;const fresh=open();assert.equal(fresh.restore(),'expired');fresh.begin();
  assert.notEqual(fresh.payload().key,firstKey);assert.equal(fresh.payload().operation,'begin');
  const start=now;now+=1000;fresh.acknowledge('begin',{minutes:60,remainingMs:3600000},start);
  assert.equal(fresh.remainingMs(),3599000,'new key uses current server allowance, including request elapsed time');
  now+=1000;fresh.acknowledge('check',{minutes:120,remainingMs:7200000},now);assert.equal(fresh.remainingMs(),3598000,'checks never extend');
  fresh.acknowledge('select',{minutes:5,remainingMs:300000},now);assert.equal(fresh.remainingMs(),298000,'shorter store policy persists');
  fresh.acknowledge('select',{minutes:90,remainingMs:5400000},now);assert.equal(fresh.remainingMs(),298000,'longer store selection never extends');
 }finally{w.close();}
});
