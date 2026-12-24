const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../..');
const flush=async()=>{for(let i=0;i<80;i++)await Promise.resolve();};
const success=data=>({ok:true,status:200,json:async()=>({ok:true,data})});
const denied=(code)=>({ok:false,status:403,json:async()=>({ok:false,error:{code,message:'合成資格撤回'}})});
function portal(surface,handler,clock=null){
 const dom=new JSDOM(fs.readFileSync(path.join(base,surface,'index.html'),'utf8'),{url:`https://fixture.test/${surface}/?business=shop-a`,runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window;
 let hidden=false,online=true;const reads=[];
 Object.defineProperty(w.document,'visibilityState',{get:()=>hidden?'hidden':'visible'});
 Object.defineProperty(w.document,'hidden',{get:()=>hidden});
 const alarms=new Map();let seq=0;
 if(clock){w.Date.now=()=>clock.now;w.setTimeout=(f,delay)=>{alarms.set(++seq,{f,at:clock.now+delay});return seq;};w.clearTimeout=id=>alarms.delete(id);}
 Object.defineProperty(w.navigator,'onLine',{get:()=>online});
 w.AbortSignal.timeout=AbortSignal.timeout;w.AbortSignal.any=AbortSignal.any;
 w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-identity',getContext:()=>({type:'utou'})};
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({supabaseUrl:'https://fixturetest.supabase.co',supabaseFunctionUrl:'https://fixturetest.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};const b=JSON.parse(init.body);reads.push(b);return handler(b);};
 const start=()=>{
  if(surface==='frontdesk-shared')w.eval(fs.readFileSync(path.join(base,'frontdesk-browser-idle.js'),'utf8'));
  w.eval(fs.readFileSync(path.join(base,surface,'app.js'),'utf8'));
 };
 return {w,reads,start,advance(ms){clock.now+=ms;for(const [id,alarm] of [...alarms])if(alarm.at<=clock.now&&alarms.delete(id))alarm.f();},close:()=>w.close(),visibility(value){hidden=value;w.document.dispatchEvent(new w.Event('visibilitychange'));},network(value){online=value;w.dispatchEvent(new w.Event(value?'online':'offline'));}};
}

test('AC-454-TECH-001: approved technician without an open day revalidates on return and clears revoked private state',async()=>{
 let revoked=false;
 const h=portal('technician',b=>{assert.equal(b.business,'shop-a');if(b.action==='technician.public')return success({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture'});
  if(b.action==='technician.bootstrap')return revoked?denied('TECHNICIAN_SUSPENDED'):success({application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],version:'a'.repeat(64)});
  if(b.action==='technician.booking.month')return success({month:b.month,dates:[]});throw Error('Unexpected '+b.action);});
 try{h.start();await flush();const d=h.w.document;
  assert.equal(d.getElementById('workHoursPanel').hidden,false);
  assert.equal(d.getElementById('technicianName').textContent,'合成技師');
  assert.equal(h.reads.filter(b=>b.action==='technician.bootstrap').length,1);
  revoked=true;h.visibility(true);h.visibility(false);await flush();
  assert.equal(h.reads.filter(b=>b.action==='technician.bootstrap').length,2,'one foreground authorization recheck');
  assert.equal(d.getElementById('workHoursPanel').hidden,true);assert.equal(d.getElementById('technicianName').textContent,'');
  assert.equal(h.reads.length,4,'denial adds only one authorization request and no booking request');
 }finally{h.close();}
});

test('AC-454-TECH-002: same-version reconnect preserves drafts, changed server version clearly invalidates them',async()=>{
 let version='a'.repeat(64),workStartTime='09:00';
 const h=portal('technician',b=>{assert.equal(b.business,'shop-a');if(b.action==='technician.public')return success({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture'});
  if(b.action==='technician.bootstrap')return success({application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime,workEndTime:'18:00'},vacations:[],version});
  if(b.action==='technician.booking.month')return success({month:b.month,dates:[]});throw Error('Unexpected '+b.action);});
 try{h.start();await flush();const d=h.w.document,input=d.getElementById('workStartTime');
  input.value='10:30';h.network(false);h.network(true);h.network(true);await flush();
  assert.equal(input.value,'10:30','same-version unsaved draft remains');
  assert.equal(h.reads.filter(b=>b.action==='technician.bootstrap').length,2);
  assert.equal(h.reads.filter(b=>b.action==='technician.booking.month').length,2);
  version='b'.repeat(64);workStartTime='11:00';h.visibility(true);h.visibility(false);await flush();
  assert.equal(input.value,'11:00','remote change requires user to confirm fresh schedule');
  assert.match(d.getElementById('portalStatus').textContent,/未儲存的內容未送出/);
  assert.equal(h.reads.filter(b=>b.action==='technician.bootstrap').length,3);
  assert.equal(h.reads.filter(b=>b.action==='technician.booking.month').length,3);
  assert.ok(h.reads.every(b=>!b.action.includes('save')),'background never writes');
 }finally{h.close();}
});

test('AC-454-SHARED-001: reconnect once refreshes selected shop only and removes revoked booking data',async()=>{
 let revoked=false,name='合成原預約';const stores=[{business:'shop-a',name:'甲店',canConfirm:true,canReject:false,canNotify:false},{business:'shop-b',name:'乙店',canConfirm:true,canReject:false,canNotify:false}];
 const h=portal('frontdesk-shared',b=>{if(b.action==='shared-frontdesk.public')return success({enabled:true,liffId:'2010888888-fixture',idlePolicyVersion:1});
  if(b.action==='shared-frontdesk.bootstrap')return success({staff:{status:'approved',displayName:'合成櫃檯'},stores:revoked?stores.slice(1):stores});
  if(b.action==='shared-frontdesk.bookings'){assert.equal(b.business,'shop-a');return success({bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',name,updatedAt:'v1',services:[]}]});}throw Error('Unexpected '+b.action);});
 try{h.start();await flush();const d=h.w.document;
  assert.ok(d.body.textContent.includes(name));assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bookings').length,1);
  const initialIdle=h.w.sessionStorage.getItem('frontdesk-idle-v1:2010888888');assert.ok(initialIdle);
  h.network(false);name='合成新預約';h.network(true);h.network(true);await flush();
  assert.ok(d.body.textContent.includes(name),'reconnect shows fresh current store list');
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap').length,2,'overlapping reconnect events coalesce');
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bookings').length,2);
  assert.equal(h.w.sessionStorage.getItem('frontdesk-idle-v1:2010888888'),initialIdle,'background does not extend idle session');
  assert.ok(h.reads.slice(3).every(b=>b.frontdeskIdle?.operation==='check'),'reentry checks, never touches/restarts session');
  revoked=true;h.network(false);h.network(true);await flush();
  assert.ok(!d.body.textContent.includes(name),'revocation clears previous shop content');
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bookings').length,2,'no denied or other shop booking read');
 }finally{h.close();}
});

test('AC-454-TECH-003: stale allowed response from before disconnect must not hide a newer revocation',async()=>{
 let revoked=false,hold=false,release;const allowed=()=>success({application:{status:'approved',linked:true,displayName:'合成技師'},schedule:{workStartTime:'09:00',workEndTime:'18:00'},vacations:[],version:'a'.repeat(64)});
 const h=portal('technician',b=>{if(b.action==='technician.public')return success({business:'shop-a',name:'合成商家',enabled:true,liffId:'2010888888-fixture'});
  if(b.action==='technician.bootstrap'){if(hold){hold=false;return new Promise(resolve=>release=()=>resolve(allowed()));}return revoked?denied('TECHNICIAN_SUSPENDED'):allowed();}
  if(b.action==='technician.booking.month')return success({month:b.month,dates:[]});throw Error('Unexpected '+b.action);});
 try{h.start();await flush();hold=true;h.visibility(true);h.visibility(false);await flush();assert.ok(release);
  h.network(false);revoked=true;h.network(true);h.network(true);release();await flush();
  assert.equal(h.reads.filter(b=>b.action==='technician.bootstrap').length,3,'one old suspended request plus one new authorization read');
  assert.equal(h.w.document.getElementById('workHoursPanel').hidden,true);
  assert.equal(h.reads.filter(b=>b.action==='technician.booking.month').length,1,'do not fetch protected agenda after stale authorization');
 }finally{h.close();}
});

test('AC-454-SHARED-002: late allowed scope response cannot restore revoked shop after reconnect',async()=>{
 let revoked=false,hold=false,release;const store={business:'shop-a',name:'甲店',canConfirm:true,canReject:false,canNotify:false};
 const allowed=()=>success({staff:{status:'approved',displayName:'合成櫃檯'},stores:[store]});
 const h=portal('frontdesk-shared',b=>{if(b.action==='shared-frontdesk.public')return success({enabled:true,liffId:'2010888888-fixture'});
  if(b.action==='shared-frontdesk.bootstrap'){if(hold){hold=false;return new Promise(resolve=>release=()=>resolve(allowed()));}return revoked?success({staff:{status:'approved',displayName:'合成櫃檯'},stores:[]}):allowed();}
  if(b.action==='shared-frontdesk.bookings')return success({bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',name:'合成舊預約',updatedAt:'v1',services:[]}]});throw Error('Unexpected '+b.action);});
 try{h.start();await flush();hold=true;h.visibility(true);h.visibility(false);await flush();assert.ok(release);
  h.network(false);revoked=true;h.network(true);h.network(true);release();await flush();
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap').length,3);
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bookings').length,1,'old allowed bootstrap must not start a booking request');
  assert.ok(!h.w.document.body.textContent.includes('合成舊預約'));
 }finally{h.close();}
});

test('AC-454-SHARED-003: authorized reconnect after a stale bootstrap restores only the selected shop',async()=>{
 let hold=false,release,name='合成初始預約';const stores=[{business:'shop-a',name:'甲店',canConfirm:true,canReject:false,canNotify:false},{business:'shop-b',name:'乙店',canConfirm:true,canReject:false,canNotify:false}];
 const allowed=()=>success({staff:{status:'approved',displayName:'合成櫃檯'},stores});
 const h=portal('frontdesk-shared',b=>{if(b.action==='shared-frontdesk.public')return success({enabled:true,liffId:'2010888888-fixture'});
  if(b.action==='shared-frontdesk.bootstrap'){if(hold){hold=false;return new Promise(resolve=>release=()=>resolve(allowed()));}return allowed();}
  if(b.action==='shared-frontdesk.bookings'){assert.equal(b.business,'shop-a');return success({bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',name,updatedAt:'v1',services:[]}]});}throw Error('Unexpected '+b.action);});
 try{h.start();await flush();hold=true;h.visibility(true);h.visibility(false);await flush();assert.ok(release);
  h.network(false);name='合成最新預約';h.network(true);release();await flush();
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap').length,3);
  assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bookings').length,2);
  assert.ok(h.w.document.body.textContent.includes(name),'selected shop returns after a valid authorization check');
 }finally{h.close();}
});

function rootPortal(handler,{merchant=false}={}){
 const portal=merchant?'admin/workspace.html':'platform/index.html';
 const dom=new JSDOM(fs.readFileSync(path.join(base,portal),'utf8'),{url:'https://fixture.test/'+portal+'?line_initial=1',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,reads=[],intervals=new Map();let tick=0,online=true;
 w.MemberSystem={validateConfig(){}};w.AbortSignal.timeout=AbortSignal.timeout;
 Object.defineProperty(w.navigator,'onLine',{get:()=>online});
 w.setInterval=(fn,delay)=>{intervals.set(++tick,{fn,delay});return tick;};w.clearInterval=id=>intervals.delete(id);
 w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-root'};
 const allowed=b=>success(b.action==='platform.bootstrap'?{tenants:[],applications:[],features:{membership:'會員卡',booking:'預約'},profile:{displayName:'合成總管'}}:b.action==='platform.qualification.list'?{qualifications:[]}:{applications:[]});
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({merchantApprovalVersion:2,platformLiffId:'2012065297-root',adminLiffId:'2010791619-admin',supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};
  const b=JSON.parse(init.body);reads.push(b);if(b.action!=='platform.admin-login.public')assert.equal(b.idToken,'synthetic-root');return handler?handler(b,allowed):allowed(b);};
 return{w,reads,intervals,network(v){online=v;w.dispatchEvent(new w.Event(v?'online':'offline'));},start(){w.eval(fs.readFileSync(path.join(base,'platform/app.js'),'utf8'));},close(){w.close();}};
}

test('AC-454-ROOT-001: root restores its existing review cadence after persisted pagehide/pageshow',async()=>{
 const h=rootPortal(),{w,reads,intervals}=h;
 try{h.start();await flush();
  assert.equal(w.document.getElementById('platformWorkspace').hidden,false,'synthetic verified root portal loaded');
  assert.equal([...intervals.values()].filter(x=>x.delay===5000).length,1,'existing cadence initialized');
  w.dispatchEvent(new w.PageTransitionEvent('pagehide',{persisted:true}));
  assert.equal([...intervals.values()].filter(x=>x.delay===5000).length,0);
  const before=reads.filter(b=>b.action==='platform.bootstrap').length;
  w.dispatchEvent(new w.PageTransitionEvent('pageshow',{persisted:true}));await flush();
  assert.equal([...intervals.values()].filter(x=>x.delay===5000).length,1,'resume must restore exactly original one interval');
  assert.equal(reads.filter(b=>b.action==='platform.bootstrap').length,before+1,'one immediate authority recheck');
  [...intervals.values()].find(x=>x.delay===5000).fn();await flush();
  assert.equal(reads.filter(b=>b.action==='platform.bootstrap').length,before+2,'existing cadence continues');
 }finally{h.close();}
});

test('AC-454-ROOT-002: stale root snapshot across reconnect has one fresh authorization check before the next interval',async()=>{
 let hold=false,revoked=false;const releases=[];
 const h=rootPortal((b,allowed)=>{
  if(['platform.bootstrap','platform.qualification.list'].includes(b.action)){
   if(hold)return new Promise(resolve=>releases.push(()=>resolve(allowed(b))));
   if(revoked)return denied('PLATFORM_ADMIN_REQUIRED');
  }
  return allowed(b);
 });const {w,reads,intervals}=h;
 try{h.start();await flush();assert.equal(w.document.getElementById('platformWorkspace').hidden,false);
  hold=true;[...intervals.values()].find(x=>x.delay===5000).fn();await flush();assert.equal(releases.length,2);
  const before=reads.filter(b=>b.action==='platform.bootstrap').length;
  h.network(false);revoked=true;hold=false;h.network(true);h.network(true);releases.splice(0).forEach(fn=>fn());await flush();
  assert.equal(reads.filter(b=>b.action==='platform.bootstrap').length,before+1,'one fresh authorization read is not dropped behind the old batch');
  assert.equal(w.document.getElementById('platformWorkspace').hidden,true,'revoked data clears before the next periodic poll');
  assert.equal([...intervals.values()].filter(x=>x.delay===5000).length,0,'denial disables existing poll');
 }finally{h.close();}
});

test('AC-454-ROOT-003: legal reconnect merges one trailing batch and never paints obsolete qualification rows',async()=>{
 let hold=false,phase='initial',sawOldAtTrailing=false;const releases=[];let h;
 h=rootPortal((b,allowed)=>{
  if(['platform.bootstrap','platform.qualification.list'].includes(b.action)){
   const qualification=phase==='initial'?[]:[{id:'qa-qualification',displayName:phase==='old'?'合成過期資格':'合成最新資格',status:'approved'}];
   const result=b.action==='platform.qualification.list'?success({qualifications:qualification}):allowed(b);
   if(hold)return new Promise(resolve=>releases.push(()=>resolve(result)));
   if(phase==='new')sawOldAtTrailing ||= h.w.document.getElementById('qualificationList').textContent.includes('合成過期資格');
   return result;
  }
  return allowed(b);
 });const {w,reads,intervals}=h;
 try{h.start();await flush();phase='old';hold=true;[...intervals.values()].find(x=>x.delay===5000).fn();await flush();assert.equal(releases.length,2);
  const before=reads.length;h.network(false);phase='new';hold=false;h.network(true);h.network(true);w.dispatchEvent(new w.Event('focus'));releases.splice(0).forEach(fn=>fn());await flush();
  assert.deepEqual(reads.slice(before).map(b=>b.action).sort(),['platform.bootstrap','platform.qualification.list']);
  assert.equal(sawOldAtTrailing,false,'stale batch was never rendered before fresh read');
  assert.ok(w.document.getElementById('qualificationList').textContent.includes('合成最新資格'));
  assert.equal([...intervals.values()].filter(x=>x.delay===5000).length,1);
 }finally{h.close();}
});

test('AC-454-ADMIN-001: merchant account does not load shops from a qualification reply captured before reconnect',async()=>{
 let hold=false,revoked=false,release;
 const h=rootPortal((b,allowed)=>{
  if(b.action==='platform.admin-login.public')return success({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.qualification.bootstrap'){
   const qualified=success({qualification:{id:'qa-qualification',status:'approved',version:1,displayName:'合成管理員'}});
   if(hold){hold=false;return new Promise(resolve=>release=()=>resolve(qualified));}
   return revoked?success({qualification:{id:'qa-qualification',status:'suspended',version:2,displayName:'合成管理員'}}):qualified;
  }
  if(b.action==='platform.merchant.list')return success({applications:[]});
  return allowed(b);
 },{merchant:true});const {w,reads,intervals}=h;
 try{h.start();await flush();assert.equal(w.document.getElementById('myMerchantsWorkspace').hidden,false);
  hold=true;[...intervals.values()].find(x=>x.delay===15000).fn();await flush();assert.ok(release);
  const before=reads.length;h.network(false);revoked=true;h.network(true);h.network(true);release();await flush();
  assert.deepEqual(reads.slice(before).map(b=>b.action),['platform.qualification.bootstrap'],'one fresh qualification check and no shop read based on obsolete grant');
  assert.equal(w.document.getElementById('myMerchantsWorkspace').hidden,true);
  assert.equal([...intervals.values()].filter(x=>x.delay===15000).length,1);
 }finally{h.close();}
});

test('AC-454-ADMIN-002: legal merchant reconnect performs one fresh qualification/list pair without losing approved account',async()=>{
 let hold=false,release,phase='initial',sawOld=false,h;
 h=rootPortal((b,allowed)=>{
  if(b.action==='platform.admin-login.public')return success({adminLiffId:'2010791619-admin',version:1});
  if(b.action==='platform.qualification.bootstrap'){
   const result=success({qualification:{id:'qa-qualification',status:'approved',version:phase==='new'?2:1,displayName:'合成管理員',reviewReason:phase==='old'?'合成過期理由':'合成最新理由'}});
   if(hold){hold=false;return new Promise(resolve=>release=()=>resolve(result));}
   if(phase==='new')sawOld ||= h.w.document.getElementById('qualificationReason').textContent.includes('合成過期理由');
   return result;
  }
  if(b.action==='platform.merchant.list')return success({applications:[]});
  return allowed(b);
 },{merchant:true});const {w,reads,intervals}=h;
 try{h.start();await flush();phase='old';hold=true;[...intervals.values()].find(x=>x.delay===15000).fn();await flush();assert.ok(release);
  const before=reads.length;h.network(false);phase='new';h.network(true);h.network(true);release();await flush();
  assert.deepEqual(reads.slice(before).map(b=>b.action),['platform.qualification.bootstrap','platform.merchant.list']);
  assert.equal(sawOld,false);assert.equal(w.document.getElementById('myMerchantsWorkspace').hidden,false);
  assert.ok(w.document.getElementById('qualificationReason').textContent.includes('合成最新理由'));
  assert.equal([...intervals.values()].filter(x=>x.delay===15000).length,1);
 }finally{h.close();}
});

test('AC-IDLE-FLP-SHARED-UI: actual selection uses the target policy without restarting; hidden expiry clears private data and genuine return begins fresh',async()=>{
 const clock={now:1700000000000},stores=[{business:'shop-a',name:'甲店',canConfirm:true},{business:'shop-b',name:'乙店',canConfirm:true}];let remaining=1800000,minutes=30;
 const h=portal('frontdesk-shared',b=>{if(b.action==='shared-frontdesk.public')return success({enabled:true,liffId:'2010888888-fixture',idlePolicyVersion:2});
  if(b.action==='shared-frontdesk.bootstrap'){if(b.portalIdle.operation==='begin'){remaining=1800000;minutes=30;}return success({staff:{status:'approved',displayName:'合成櫃檯'},stores,portalIdleState:{minutes,remainingMs:remaining}});}
  if(b.action==='shared-frontdesk.idle'){assert.equal(b.portalIdle.operation,'select');if(b.business==='shop-a'){minutes=5;remaining=Math.min(remaining,300000);}else{assert.equal(b.business,'shop-b');minutes=60;remaining=Math.min(remaining,180000);}return success({active:true,portalIdleState:{minutes,remainingMs:remaining}});}
  if(b.action==='shared-frontdesk.bookings'){assert.equal(b.portalIdle.operation,'check');return success({bookings:[{id:'10000000-0000-4000-8000-000000000001',status:'pending',name:'合成'+b.business,updatedAt:'v1',services:[]}]});}throw Error(b.action);},clock);
 try{h.start();await flush();const d=h.w.document;assert.ok(d.body.textContent.includes('合成shop-a'));const start=h.reads.find(b=>b.action==='shared-frontdesk.bootstrap').portalIdle;assert.equal(start.operation,'begin');
  h.advance(120000);remaining=180000;const select=d.getElementById('storePicker');select.value='shop-b';select.dispatchEvent(new h.w.Event('change'));await flush();assert.ok(d.body.textContent.includes('合成shop-b'));assert.ok(!d.body.textContent.includes('合成shop-a'));
  assert.deepEqual(h.reads.filter(b=>b.action==='shared-frontdesk.idle').map(b=>[b.business,b.portalIdle.operation,b.portalIdle.key]),[['shop-a','select',start.key],['shop-b','select',start.key]]);
  h.visibility(true);h.advance(180000);await flush();assert.ok(!d.body.textContent.includes('合成shop-b'));assert.equal(d.getElementById('refreshPortal').hidden,true);assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap').length,1);
  h.network(false);h.network(true);await flush();assert.equal(h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap').length,1);
  h.visibility(false);await flush();const boots=h.reads.filter(b=>b.action==='shared-frontdesk.bootstrap');assert.equal(boots.length,2);assert.equal(boots[1].portalIdle.operation,'begin');assert.notEqual(boots[1].portalIdle.key,start.key);assert.ok(d.body.textContent.includes('合成shop-b'));
 }finally{h.close();}
});
