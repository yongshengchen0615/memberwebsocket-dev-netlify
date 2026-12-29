const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../..');const flush=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
for(const resume of ['visibility','cached-offline','cached-away','cached-hidden','cached-online'])
test('AC-IDLE-FLP-TECH-UI-001: configured technician expires without background renewal and returning signs in automatically '+resume,async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(base,'technician/index.html'),'utf8'),{url:'https://fixture.test/technician/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;let hidden=false,clock=Date.now(),id=0,signins=0,logouts=0;const alarms=new Map(),reads=[];
 Object.defineProperty(w.document,'visibilityState',{get:()=>hidden?'hidden':'visible'});Object.defineProperty(w.document,'hidden',{get:()=>hidden});
 w.Date.now=()=>clock;w.setTimeout=(f,delay)=>{alarms.set(++id,{f,at:clock+delay});return id;};w.clearTimeout=k=>alarms.delete(k);w.AbortSignal.timeout=AbortSignal.timeout;
 w.liff={init:async()=>{signins++;},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-technician',logout:()=>logouts++,getContext:()=>({type:'utou'})};
 const ok=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};const b=JSON.parse(init.body);reads.push(b);assert.equal(b.business,'shop-a');
  if(b.action==='technician.public')return ok({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture',portalIdleMinutes:1});
  if(b.action==='technician.bootstrap')return ok({application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],version:'a'.repeat(64)});
  if(b.action==='technician.booking.month')return ok({month:b.month,dates:[]});throw Error(b.action);};
 try{w.eval(fs.readFileSync(path.join(base,'portal-browser-idle.js'),'utf8'));w.eval(fs.readFileSync(path.join(base,'technician/app.js'),'utf8'));await flush();const d=w.document;
  assert.equal(d.getElementById('workHoursPanel').hidden,false);assert.equal(signins,1);
  assert.equal(reads.find(b=>b.action==='technician.bootstrap').portalIdle?.operation,'begin');assert.equal(reads.find(b=>b.action==='technician.booking.month').portalIdle?.operation,'check');
  hidden=true;d.dispatchEvent(new w.Event('visibilitychange'));clock+=60_000;for(const [k,a] of [...alarms])if(a.at<=clock&&alarms.delete(k))a.f();await flush();
  assert.equal(d.getElementById('workHoursPanel').hidden,true);assert.equal(d.getElementById('technicianName').textContent,'');assert.equal(signins,1);assert.equal(logouts,0,'never logout whole LINE App');
  assert.equal(d.getElementById('refreshPortal').hidden,true,'no required manual relogin');
  const show=()=>{hidden=false;d.dispatchEvent(new w.Event('visibilitychange'));};
  if(resume==='visibility')show();
  else{
   let online=resume==='cached-online',offlineRequests=0;
   Object.defineProperty(w.navigator,'onLine',{get:()=>online});
   const fetch=w.fetch;
   w.fetch=(...args)=>{
    if(!online){offlineRequests++;return Promise.reject(TypeError('Failed to fetch'));}
    return fetch(...args);
   };
   if(!online)w.dispatchEvent(new w.Event('offline'));
   w.dispatchEvent(new w.PageTransitionEvent('pagehide',{persisted:true}));
   if(resume!=='cached-hidden')show();
   await flush();assert.equal(signins,1);
   w.dispatchEvent(new w.PageTransitionEvent('pageshow',{persisted:true}));
   await flush();assert.equal(offlineRequests,0,'skip offline configuration requests');
   if(!online){
    assert.equal(signins,1);
    if(resume==='cached-away')w.dispatchEvent(new w.Event('blur'));
    online=true;w.dispatchEvent(new w.Event('online'));await flush();
    if(resume==='cached-away'||resume==='cached-hidden'){
     assert.equal(signins,1,'never restart unattended');
     if(resume==='cached-away')w.dispatchEvent(new w.Event('focus'));
     else show();
    }
   }
  }
  await flush();assert.equal(signins,2);assert.equal(d.getElementById('workHoursPanel').hidden,false);
  const boots=reads.filter(b=>b.action==='technician.bootstrap');assert.equal(boots.length,2);assert.notEqual(boots[0].portalIdle.key,boots[1].portalIdle.key);assert.equal(boots[1].portalIdle.operation,'begin');
 }finally{w.close();}
});

for(const actor of ['same','changed','terminal'])test('AC-IDLE-FLP-TECH-IDENTITY: restored marker '+actor+' only rotates on verified identity change',async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(base,'technician/index.html'),'utf8'),{url:'https://fixture.test/technician/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 const clock=Date.now(),key='a'.repeat(64),reads=[];
 w.Date.now=()=>clock;w.AbortSignal.timeout=AbortSignal.timeout;
 const storedKey='portal-browser-idle-v1:'+encodeURIComponent('https://fixturetest.supabase.co:shop-a:technician:2010888888-fixture');
 w.sessionStorage.setItem(storedKey,JSON.stringify({key,lastActive:clock-20_000}));
 w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-'+actor,getContext:()=>({type:'utou'})};
 const ok=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 const deny=(status,code)=>({ok:false,status,json:async()=>({ok:false,error:{code,message:'synthetic '+code}})});
 const data={application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],version:'a'.repeat(64)};
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};
  const b=JSON.parse(init.body);reads.push(b);
  if(b.action==='technician.public')return ok({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture',portalIdleMinutes:1});
  if(b.action==='technician.bootstrap'){
   assert.equal(b.idToken,'synthetic-'+actor);
   if(b.portalIdle.key===key&&actor==='terminal')return deny(401,'PORTAL_IDLE_EXPIRED');
   if(b.portalIdle.key===key&&actor==='changed')return b.portalIdle.operation==='begin'?deny(409,'IDLE_IDENTITY_CHANGED'):deny(401,'PORTAL_IDLE_EXPIRED');
   return ok(data);
  }
  if(b.action==='technician.booking.month')return ok({month:b.month,dates:[]});
  throw Error(b.action);
 };
 try{
  w.eval(fs.readFileSync(path.join(base,'portal-browser-idle.js'),'utf8'));w.eval(fs.readFileSync(path.join(base,'technician/app.js'),'utf8'));await flush();
  const boots=reads.filter(b=>b.action==='technician.bootstrap'),panel=w.document.getElementById('workHoursPanel');
  assert.deepEqual(boots[0].portalIdle,{key,operation:'begin'},'restored fresh login is a nonrenewing verified claim of the same key');
  if(actor==='terminal'){assert.equal(boots.length,1);assert.equal(panel.hidden,true);assert.equal(reads.some(b=>b.action==='technician.booking.month'),false);return;}
  assert.equal(panel.hidden,false);
  if(actor==='same'){assert.equal(boots.length,1);assert.equal(JSON.parse(w.sessionStorage.getItem(storedKey)).lastActive,clock-20_000,'same actor claim must not renew');}
  else{assert.equal(boots.length,2);assert.equal(boots[1].portalIdle.operation,'begin');assert.notEqual(boots[1].portalIdle.key,key);assert.equal(JSON.parse(w.sessionStorage.getItem(storedKey)).key,boots[1].portalIdle.key);}
  assert.equal(reads.find(b=>b.action==='technician.booking.month').portalIdle.operation,'check');
 }finally{w.close();}
});

test('AC442-TECH-01: policy enabled after entry requires one fresh foreground verification, never a background retry',async()=>{
 const dom=new JSDOM(fs.readFileSync(path.join(base,'technician/index.html'),'utf8'),{url:'https://fixture.test/technician/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,boots=[],listeners=new Map();let signins=0,online=true;
 Object.defineProperty(w.navigator,'onLine',{get:()=>online});
 w.AbortSignal.timeout=AbortSignal.timeout;
 // JSDOM events are never trusted. Exercise the same capture callbacks with
 // simulated user input, and dispatch an actual synthetic click separately.
 const add=w.addEventListener.bind(w),remove=w.removeEventListener.bind(w);
 w.addEventListener=(name,fn,options)=>{
  if(!listeners.has(name))listeners.set(name,new Set());
  listeners.get(name).add(fn);add(name,fn,options);
 };
 w.removeEventListener=(name,fn,options)=>{listeners.get(name)?.delete(fn);remove(name,fn,options);};
 const press=()=>{for(const fn of [...(listeners.get('pointerdown')||[])])fn({type:'pointerdown',isTrusted:true});};
 w.liff={init:async()=>{signins++;},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-'+signins,getContext:()=>({type:'utou'})};
 const ok=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(_url,init)=>{
  if(!init?.body)return{ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};
  const body=JSON.parse(init.body);
  if(body.action==='technician.public')return ok({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture',portalIdleMinutes:boots.length?15:null});
  if(body.action==='technician.bootstrap'){
   boots.push(body);
   const code=boots.length===1?'PORTAL_IDLE_REQUIRED':'ACCESS_DENIED';
   return {ok:false,status:boots.length===1?401:403,json:async()=>({ok:false,error:{code,message:'synthetic'}})};
  }
  throw Error(body.action);
 };
 try{
  w.eval(fs.readFileSync(path.join(base,'portal-browser-idle.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(base,'technician/app.js'),'utf8'));await flush();
  assert.equal(boots.length,1);assert.equal(boots[0].portalIdle,undefined);
  w.dispatchEvent(new w.Event('click'));await flush();assert.equal(signins,1);
  online=false;press();w.dispatchEvent(new w.Event('blur'));online=true;w.dispatchEvent(new w.Event('online'));await flush();
  assert.equal(signins,1);
  // A WebView may never deliver the matching focus event.
  press();press();await flush();
  assert.equal(signins,2);assert.equal(boots.length,2);
  assert.equal(boots[1].business,'shop-a');assert.equal(boots[1].idToken,'synthetic-2');
  assert.equal(boots[1].portalIdle.operation,'begin');
  assert.equal(w.document.getElementById('workHoursPanel').hidden,true);
  press();w.dispatchEvent(new w.Event('focus'));w.dispatchEvent(new w.Event('online'));await flush();
  assert.equal(signins,2,'denied authorization must not restart login');
 }finally{w.close();}
});
