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

async function leavePortal(t,options={}) {
 const {window:w}=new JSDOM(fs.readFileSync(path.join(base,'technician/index.html'),'utf8'),{
  url:'https://fixture.test/technician/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true});
 const events=[],streams=[],alarms=new Map(),reads=[];
 let hidden=false,online=true,clock=Date.now(),id=0;
 const state={leaveWatch:true,application:{status:'approved',linked:true,displayName:'技師甲'},version:'a'.repeat(64),
  schedule:{workStartTime:'09:00',workEndTime:'19:00',earlyBookingMinutes:0,bookingBufferMinutes:10,maxEndOverrunMinutes:5},
  vacations:[],leavePolicy:{revision:0,enabled:false,editingOpen:true},...options.state};
 const pressListeners=new Set();
 const add=w.addEventListener.bind(w),remove=w.removeEventListener.bind(w);
 w.addEventListener=(type,fn,opts)=>{if(type==='pointerdown')pressListeners.add(fn);add(type,fn,opts);};
 w.removeEventListener=(type,fn,opts)=>{if(type==='pointerdown')pressListeners.delete(fn);remove(type,fn,opts);};
 const ctl={state,streams,reads,events,alarms,w,el:key=>w.document.getElementById(key),
  press(){for(const fn of [...pressListeners])fn({type:'pointerdown',isTrusted:true});},
  async advance(ms){
   clock+=ms;
   for(const [k,a] of [...alarms])if(a.at<=clock&&alarms.delete(k))a.f();
   await flush();
  },
  async hide(value){hidden=value;w.document.dispatchEvent(new w.Event('visibilitychange'));await flush();},
  async online(value){online=value;w.dispatchEvent(new w.Event(value?'online':'offline'));await flush();},
  policy(revision){state.leavePolicy=revision?{enabled:true,editingOpen:true,revision,restrictWindows:true,
   windows:[{opensAt:'2027-02-0'+revision+'T10:00',closesAt:'2027-02-0'+revision+'T18:00'}]}:{revision,enabled:false,editingOpen:true};},
  delay(){
   let release;
   ctl.pending=new Promise(done=>{release=done;});
   return async()=>{release();await flush();};
  },
 };
 t.after(()=>{w.dispatchEvent(new w.Event('pagehide'));w.close();});
 Object.defineProperty(w.document,'visibilityState',{get:()=>hidden?'hidden':'visible'});
 Object.defineProperty(w.document,'hidden',{get:()=>hidden});
 Object.defineProperty(w.navigator,'onLine',{get:()=>online});
 w.Date.now=()=>clock; w.AbortSignal.timeout=AbortSignal.timeout; w.TextDecoder=TextDecoder;
 w.setTimeout=(f,delay)=>{alarms.set(++id,{f,at:clock+delay});return id;};w.clearTimeout=k=>alarms.delete(k);
 w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-tech',getContext:()=>({type:'utou'})};
 const ok=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
 w.fetch=async(url,init)=>{
  if(!init?.body)return {ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};
  const body=JSON.parse(init.body);events.push(body);
  if(body.action==='technician.public')return ok({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture',portalIdleMinutes:options.enableLater&&!reads.length?null:5});
  if(body.action==='technician.bootstrap'){
   reads.push(body);
   const pending=ctl.pending,data=structuredClone(state);
   ctl.pending=null;if(pending)await pending;
   if(ctl.failed===503)return {ok:false,status:503,json:async()=>({error:{code:'UNAVAILABLE'}})};
   if(ctl.failed)throw Error('offline');
   return ok(data);
  }
  if(body.action==='technician.booking.month')return ok({month:body.month,dates:[],blockedDates:[],fullDates:[]});
  if(body.action==='technician.booking.list'){
   if(ctl.pending){const pending=ctl.pending;ctl.pending=null;await pending;}
   return ok({bookings:[],nextCursor:null});
  }
  if(body.action==='technician.schedule.save'){
   if(ctl.uncertain)throw Error('interrupted write');
   state.schedule.bookingBufferMinutes=body.bookingBufferMinutes;
   state.version='b'.repeat(64);
   const after=structuredClone(state);
   if(ctl.pending){const pending=ctl.pending;ctl.pending=null;await pending;}
   return ok(after);
  }
  if(body.action==='technician.leave.watch'){
   const stream={url,init,body,signal:init.signal};streams.push(stream);
   if(options.denied)return new Response(null,{status:options.denied});
   if(ctl.denial){
    const denial=ctl.denial;ctl.denial=null;
    return new Response(JSON.stringify({ok:false,error:{code:denial}}),{
     status:401,headers:{'Content-Type':'application/json; charset=utf-8'},
    });
   }
   const encoder=new TextEncoder();
   return new Response(new ReadableStream({
    start(c){
     stream.send=async value=>{c.enqueue(encoder.encode(typeof value==='string'?value:JSON.stringify(value)+'\n'));await flush();};
     stream.end=async()=>{c.close();await flush();};
    },
    cancel(){stream.cancelled=true;},
   }),{headers:{'Content-Type':'application/x-ndjson; charset=utf-8'}});
  }
  throw Error(body.action);
 };
 for(const name of ['portal-browser-idle.js','technician/app.js'])w.eval(fs.readFileSync(path.join(base,name),'utf8'));
 await flush();
 return ctl;
}

test('AC452-04: revisions refresh only the authorized projection, coalesce while busy and preserve drafts',async t=>{
 const p=await leavePortal(t);
 assert.equal(p.streams.length,1);
 const [s]=p.streams;
 assert.equal(s.url,'https://fixturetest.supabase.co/functions/v1/tech-portal-api');
 assert.equal(s.init.method,'POST');assert.equal(s.init.headers.apikey,'fixture');
 assert.deepEqual(s.body,{action:'technician.leave.watch',business:'shop-a',idToken:'synthetic-tech',
  portalIdle:{key:p.reads[0].portalIdle.key,operation:'check'}});
 await s.send({type:'revision',revision:0});assert.equal(p.reads.length,1);
 p.el('bookingBufferMinutes').value='45';
 p.el('vacationEdit').click();
 p.el('bookingCalendarDates').querySelector('button:not(:disabled)').click();
 assert.match(p.el('vacationSelection').textContent,/待新增 1/);
 p.policy(1);
 await s.send('{"type":"rev');assert.equal(p.reads.length,1);
 await s.send('ision","revision":1}\n');
 assert.match(p.el('vacationRules').textContent,/2027-02-01 10:00/);
 assert.equal(p.el('bookingBufferMinutes').value,'45');
 assert.match(p.el('vacationSelection').textContent,/待新增 1/);
 const finish=p.delay();
 p.policy(2);
 await s.send({type:'revision',revision:2});p.policy(3);
 await s.send({type:'revision',revision:3});await s.send({type:'revision',revision:3});
 assert.equal(p.reads.length,3);
 await finish();
 assert.equal(p.reads.length,4);assert.match(p.el('vacationRules').textContent,/2027-02-03 10:00/);
 p.policy(0);await s.send({type:'revision',revision:0});
 assert.equal(p.el('vacationRules').textContent,'');assert.equal(p.el('vacationRules').hidden,true);
 assert.equal(p.streams.length,1);
 assert.ok(p.events.slice(2).every(b=>b.portalIdle.operation==='check'));
 await p.advance(300000);
 assert.equal(s.signal.aborted,true);assert.equal(p.el('vacationsPanel').hidden,true);
});

test('AC452-04: leave connection stops on suspension and navigation, with one stream after returning',async t=>{
 const p=await leavePortal(t);
 assert.equal(p.streams.length,1);
 await p.hide(true);assert.ok(p.streams[0].signal.aborted&&p.streams[0].cancelled);
 await p.hide(false);assert.equal(p.streams.length,2);
 await p.online(false);assert.ok(p.streams[1].signal.aborted);
 await p.online(true);assert.equal(p.streams.length,3);
 p.w.history.pushState({},'', '/technician/?business=shop-b');
 p.w.dispatchEvent(new p.w.Event('popstate'));await flush();
 assert.equal(p.streams[2].signal.aborted,true);assert.equal(p.el('vacationsPanel').hidden,true);
});

for(const status of [401,403])test('AC452-04: leave HTTP denial closes the technician session '+status,async t=>{
 const p=await leavePortal(t,{denied:status});
 assert.equal(p.streams.length,1);assert.equal(p.el('vacationsPanel').hidden,true);
 assert.equal(p.el('technicianName').textContent,'');assert.equal(p.alarms.size,0);
});
test('AC452-04: leave revocation wins over a late authorized read',async t=>{
 const p=await leavePortal(t);const finish=p.delay();
 p.policy(2);
 await p.streams[0].send({type:'revision',revision:2});
 await p.streams[0].send({type:'revoked',status:403});
 await finish();
 assert.equal(p.el('vacationsPanel').hidden,true);assert.equal(p.el('technicianName').textContent,'');
 assert.equal(p.el('vacationRules').textContent,'');assert.ok(p.streams[0].signal.aborted);
});

test('AC452-04: healthy lease renews, malformed or retry frames have bounded backoff and manual recovery',async t=>{
 const p=await leavePortal(t);
 const [s]=p.streams;
 await s.send({type:'revision',revision:0});await p.advance(90_000);await s.end();await p.advance(1000);
 assert.equal(p.streams.length,2);
 await p.streams[1].send({type:'revision',revision:-1});
 for(let i=0;i<9;i++){
  const count=p.streams.length;
  await p.advance(16_000);
  if(count===p.streams.length)break;
  await p.streams.at(-1).send({type:'retry'});
  assert.equal(p.streams.length,count+1,'no immediate retry loop');
 }
 assert.ok(p.streams.length>=3&&p.streams.length<=7);
 assert.equal(p.reads.length,1);
 assert.equal(p.alarms.size,1,'only idle deadline remains');
 assert.match(p.el('vacationSyncStatus').textContent,/重新整理/);
 const before=p.streams.length;p.el('refreshPortal').click();await flush();
 assert.equal(p.streams.length,before+1);
 p.w.dispatchEvent(new p.w.Event('pagehide'));assert.equal(p.streams.at(-1).signal.aborted,true);
});

test('AC452-04: an unconfirmed change locks leave until an authenticated read succeeds',async t=>{
 const p=await leavePortal(t);
 p.failed=true;p.policy(1);
 await p.streams[0].send({type:'revision',revision:1});
 assert.match(p.el('vacationSyncStatus').textContent,/重新整理/);
 p.el('vacationEdit').click();
 assert.equal(p.el('bookingCalendarDates').querySelector('button:not(:disabled)'),null);
 p.failed=false;p.el('refreshPortal').click();await flush();
 assert.match(p.el('vacationRules').textContent,/2027-02-01 10:00/);
 assert.equal(p.el('vacationSyncStatus').hidden,true);
});
for(const state of [{leaveWatch:false},{leavePolicy:{}},{application:{status:'approved',linked:false}}])
 test('AC452-04: no unauthorized or unsupported watch '+JSON.stringify(state),async t=>{
  const p=await leavePortal(t,{state}); assert.equal(p.streams.length,0);
 });
test('AC452-04: a save and concurrent leave change preserve the saved schedule on one connection',async t=>{
 const p=await leavePortal(t);
 const s=p.streams[0],finish=p.delay();
 p.el('bookingBufferMinutes').value='51';
 p.el('workHoursForm').requestSubmit();
 await flush();
 assert.equal(p.events.at(-1).action,'technician.schedule.save');
 p.policy(1);await s.send({type:'revision',revision:1});
 assert.equal(p.reads.length,1);
 await finish();
 assert.equal(p.el('bookingBufferMinutes').value,'51');
 assert.match(p.el('vacationRules').textContent,/02-01 10:00/);
 assert.equal(p.reads.length,2);
 assert.equal(p.streams.length,1);
 assert.equal(s.signal.aborted,false);
 p.policy(2);await s.send({type:'revision',revision:2});
 assert.match(p.el('vacationRules').textContent,/02-02 10:00/);
 assert.equal(p.el('bookingBufferMinutes').value,'51');
});
test('AC452-04: leave hints cannot settle an uncertain write',async t=>{
 const p=await leavePortal(t);
 p.uncertain=true;
 p.el('bookingBufferMinutes').value='30';
 p.el('workHoursForm').requestSubmit();await flush();
 assert.match(p.el('portalStatus').textContent,/暫時無法確認結果/);
 p.policy(2);await p.streams[0].send({type:'revision',revision:2});
 assert.equal(p.reads.length,1);assert.equal(p.events.filter(b=>b.action.endsWith('.save')).length,1);
 assert.equal(p.el('bookingBufferMinutes').value,'30');
 assert.match(p.el('portalStatus').textContent,/暫時無法確認結果/);
});

test('AC452-04: reconnect during an active booking list request retains one pending revision',async t=>{
 const p=await leavePortal(t),finish=p.delay();
 p.el('bookingConfirmed').click();await flush();
 assert.equal(p.events.at(-1).action,'technician.booking.list');
 await p.hide(true);await p.hide(false);
 p.policy(3);
 assert.equal(p.streams.length,2);
 await p.streams[1].send({type:'revision',revision:3});
 assert.equal(p.reads.length,1);
 await finish();
 assert.equal(p.reads.length,2);
 assert.match(p.el('vacationRules').textContent,/02-03 10:00/);
 assert.equal(p.streams.length,2);
});

test('AC452-04: a changed first revision on reconnect clears the progress hint after verification',async t=>{
 const p=await leavePortal(t);
 await p.streams[0].send({type:'retry'});
 p.policy(2);
 await p.advance(1000);
 assert.equal(p.streams.length,2);
 await p.streams[1].send({type:'revision',revision:2});
 assert.equal(p.reads.length,2);
 assert.match(p.el('vacationRules').textContent,/02-02 10:00/);
 assert.equal(p.el('vacationSyncStatus').hidden,true);
});

for(const transport of ['http','stream'])test('AC442-TECH-01: leave '+transport+' idle rejection waits for a real return before sign-in',async t=>{
 const p=await leavePortal(t,{enableLater:transport==='http'}),first=p.streams[0];
 await first.send({type:'revision',revision:0});
 const marker=p.reads[0].portalIdle?.key;
 if(transport==='http'){
  assert.equal(first.body.portalIdle,undefined);
  p.denial='PORTAL_IDLE_REQUIRED';
  await p.advance(90_000);
  await first.end();
  assert.equal(p.streams.length,2);
 }else{
  assert.equal(first.body.portalIdle.operation,'check');
  await first.send({type:'revoked',status:401,code:'PORTAL_IDLE_EXPIRED'});
  assert.equal(p.streams.length,1);
 }
 assert.equal(p.el('vacationsPanel').hidden,true);
 assert.equal(p.el('technicianName').textContent,'');
 assert.equal(p.el('refreshPortal').hidden,true);
 assert.equal(p.alarms.size,0);
 p.w.dispatchEvent(new p.w.Event('click'));await p.advance(5000);
 assert.equal(p.reads.length,1);
 p.press();p.press();await flush();
 assert.equal(p.reads.length,2);
 assert.equal(p.reads[1].portalIdle.operation,'begin');
 assert.notEqual(p.reads[1].portalIdle.key,marker);
 assert.equal(p.streams.at(-1).body.portalIdle.operation,'check');
 assert.equal(p.el('vacationsPanel').hidden,false);
});

for(const [status,code] of [[401,'AUTH_INVALID'],[403,'PORTAL_IDLE_EXPIRED']])
 test('AC442-TECH-01: explicit leave denial does not auto-sign-in '+status,async t=>{
  const p=await leavePortal(t);
  await p.streams[0].send({type:'revoked',status,code});
  p.press();await flush();
  assert.equal(p.el('technicianName').textContent,'');
  assert.equal(p.el('vacationsPanel').hidden,true);
  assert.equal(p.reads.length,1);
 });

test('AC452-04: a failed foreground bootstrap recovers on the next revision without losing drafts',async t=>{
 const p=await leavePortal(t);
 p.el('bookingBufferMinutes').value='28';
 await p.hide(true);p.failed=503;await p.hide(false);
 assert.equal(p.reads.length,2);
 assert.equal(p.streams.length,2);
 assert.match(p.el('vacationSyncStatus').textContent,/重新整理/);
 await p.streams[1].send({type:'revision',revision:0});
 assert.equal(p.reads.length,2,'do not retry bootstrap only because transport reopened');
 p.failed=false;p.policy(3);
 await p.streams[1].send({type:'revision',revision:3});
 assert.equal(p.reads.length,3);assert.equal(p.streams.length,2);
 assert.equal(p.el('bookingBufferMinutes').value,'28');
 assert.equal(p.el('vacationSyncStatus').hidden,true);
 assert.match(p.el('vacationRules').textContent,/02-03 10:00/);
});
