const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
function harness(path='/event/'){
 const calls=[],timers=new Map(),location=new URL(path+'?business=shop-a','https://fixture.test');
 const window={location,setTimeout(fn){const id=timers.size+1;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id);},
  fetch:(url,init)=>new Promise((resolve,reject)=>{init.signal?.addEventListener('abort',()=>reject(new Error('aborted')),{once:true});calls.push({url,init,resolve,reject});})};
 const document={documentElement:{},querySelectorAll:()=>[],addEventListener(){}};
 vm.runInNewContext(fs.readFileSync(require.resolve('../business-context.js'),'utf8'),{window,location,document,URL,URLSearchParams,AbortController});
 const config=()=>({supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'public'});
 const succeed=(i,business='shop-a')=>calls[i].resolve({ok:true,json:async()=>({ok:true,data:{business,name:business,features:{events:true},line:{eventLiffId:'event-id',adminLiffId:'2010791619-shop-a',adminChannelId:'2010791619'}}})});
 return{context:window.BusinessContext,calls,timers,config,succeed,async flush(){for(let i=0;i<30;i++)await Promise.resolve();}};
}
test('AC457-016: a signed member denial invalidates pending discovery and only applies to its own shop',async()=>{
 const h=harness('/member/'),config=h.config(),context=h.context;
 const allow=i=>h.calls[i].resolve({ok:true,json:async()=>({ok:true,data:{business:'shop-a',features:{membership:true,points:true}}})});
 const initial=context.configure(config);await h.flush();allow(0);await initial;
 const old=context.refresh(config);await h.flush();
 context.suspendMember({...config});
 assert.equal(context.allows('membership'),true);
 const generation=context.generation;
 context.suspendMember(config);
 assert.ok(context.generation>generation);
 assert.equal(context.allows('membership'),false);
 assert.equal(context.allows('points'),true);
 allow(1);await assert.rejects(old,/入口已變更/);
 const fresh=context.refresh(config);await h.flush();allow(2);await fresh;
 assert.equal(context.allows('membership'),true);
});
test('AC449 event denial invalidates older discovery and binds recovery to the current merchant and config',async()=>{
 const h=harness(),config=h.config(),context=h.context;
 const initial=context.configure(config);await h.flush();h.succeed(0);await initial;
 const previous=context.refresh(config);await h.flush();
 context.suspendEvent({...config});
 assert.equal(context.allows('events'),true);
 context.suspendEvent(config);
 assert.equal(context.allows('events'),false);
 h.succeed(1);await assert.rejects(previous,/入口已變更/);
 context.confirmEventBootstrap(config);
 assert.equal(context.allows('events'),false);
 const fresh=context.refresh(config);await h.flush();h.succeed(2);await fresh;
 context.confirmEventBootstrap({...config});
 assert.equal(context.allows('events'),false);
 context.set('shop-b');
 context.confirmEventBootstrap(config);
 assert.equal(context.allows('events'),false);
});
test('AC-004: 100 matching startup configurations share one request and all receive feature identity',async()=>{
 const h=harness(),configs=Array.from({length:100},h.config),pending=configs.map(c=>h.context.configure(c));
 await h.flush();assert.equal(h.calls.length,1);h.succeed(0);await Promise.all(pending);
 assert.ok(configs.every(c=>c.business==='shop-a'&&c.eventLiffId==='event-id'));
 assert.equal(h.timers.size,0);
 const fresh=h.context.configure(h.config());await h.flush();assert.equal(h.calls.length,2);h.succeed(1);await fresh;
});
test('AC-004: background refresh is bounded, aborted once, and an explicit retry starts a fresh request',async()=>{
 const h=harness(),pending=h.context.refresh(h.config());await h.flush();
 assert.equal(h.timers.size,1);assert.ok(h.calls[0].init.signal);
 [...h.timers.values()][0]();await assert.rejects(pending,e=>e.code==='BUSINESS_LOOKUP_TIMEOUT');assert.equal(h.timers.size,0);
 const retry=h.context.configure(h.config());await h.flush();assert.equal(h.calls.length,2);h.succeed(1);await retry;
});
test('AC-004: timeout remains active while the response body is stalled',async()=>{
 const h=harness(),pending=h.context.configure(h.config());await h.flush();
 const checked=assert.rejects(pending,e=>e.code==='BUSINESS_LOOKUP_TIMEOUT');
 const stall=(i)=>{const signal=h.calls[i].init.signal;
  h.calls[i].resolve({ok:true,json:()=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new Error('body aborted')),{once:true}))});};
 stall(0);await h.flush();assert.equal(h.timers.size,1);[...h.timers.values()][0]();await h.flush();
 assert.equal(h.calls.length,2);stall(1);await h.flush();[...h.timers.values()][0]();
 await checked;assert.equal(h.timers.size,0);
});
test('AC-004: refresh and different public keys never share a feature-scoped startup response',async()=>{
 const h=harness();const a=h.context.configure(h.config()),b=h.context.configure({...h.config(),supabasePublishableKey:'other'}),c=h.context.refresh(h.config());
 const settled=Promise.allSettled([a,b,c]);await h.flush();assert.equal(h.calls.length,3);
 h.succeed(2);await h.flush();h.succeed(0);h.succeed(1);const results=await settled;
 assert.ok(results.every(r=>r.status==='fulfilled'));assert.equal(h.timers.size,0);
 assert.equal(JSON.parse(h.calls[0].init.body).feature,'events');assert.equal(JSON.parse(h.calls[2].init.body).feature,undefined);
});
test('AC-004: switching business discards the old response and starts an isolated request',async()=>{
 const h=harness(),a=h.context.configure(h.config());const rejected=assert.rejects(a,/入口已變更/);
 h.context.set('shop-b');const b=h.context.configure(h.config());await h.flush();assert.equal(h.calls.length,2);
 h.succeed(0);await rejected;h.succeed(1,'shop-b');assert.equal((await b).business,'shop-b');
});
test('AC-004: A to B to A cannot revive a request from the previous merchant generation',async()=>{
 const h=harness(),a=h.context.configure(h.config()),rejected=assert.rejects(a,/入口已變更/);
 h.context.set('shop-b');h.context.set('shop-a');const fresh=h.context.configure(h.config());await h.flush();
 assert.equal(h.calls.length,2);h.succeed(0);await rejected;h.succeed(1);await fresh;
});
for(const newestFirst of [false,true])test('AC-004: startup and refresh succeed in either response order; newer grants win: '+newestFirst,async()=>{
 const h=harness(),config=h.config(),startup=h.context.configure(config),refresh=h.context.refresh(h.config());await h.flush();
 const revoke=()=>h.calls[1].resolve({ok:true,json:async()=>({ok:true,data:{business:'shop-a',name:'Synthetic',features:{events:false},line:{}}})});
 if(newestFirst){revoke();await refresh;h.succeed(0);await startup;}
 else{h.succeed(0);await startup;revoke();await refresh;}
 assert.equal(config.grantedFeatures.events,false);assert.equal(config.eventLiffId,'event-id');
});
test('AC-004: a newer failed refresh cannot turn a valid startup response into a startup failure',async()=>{
 const h=harness(),startup=h.context.configure(h.config()),refresh=h.context.refresh(h.config()),failed=assert.rejects(refresh,e=>e.code==='BUSINESS_LOOKUP_NETWORK');await h.flush();
 h.succeed(0);assert.equal((await startup).business,'shop-a');h.calls[1].reject(new TypeError('offline'));await failed;
});

for(const path of ['/admin/','/admin/frontdesk-settings/']){
 test('AC-ADMIN-DISCOVERY-001: '+path+' retries one interrupted merchant lookup and keeps the exact business and LINE audience',async()=>{
  const h=harness(path);const cfg=h.config();const all=Promise.all([h.context.configure(cfg),h.context.configure(h.config())]);
  const observed=all.then(value=>({value}),error=>({error}));
  await h.flush();assert.equal(h.calls.length,1);
  [...h.timers.values()][0]();await h.flush();
  assert.equal(h.calls.length,2);
  assert.deepEqual(h.calls.map(c=>JSON.parse(c.init.body).business),['shop-a','shop-a']);
  h.succeed(1);const result=await observed;assert.ifError(result.error);
  assert.equal(cfg.adminLiffId,'2010791619-shop-a');assert.equal(h.timers.size,0);
 });
}
test('AC-ADMIN-DISCOVERY-002: persistent interruption shows a typed message, never exposes AbortError or changes the merchant',async()=>{
 const h=harness('/admin/'),pending=h.context.configure(h.config());const checked=assert.rejects(pending,e=>e.code==='BUSINESS_LOOKUP_TIMEOUT'&&/商家設定/.test(e.message));
 await h.flush();[...h.timers.values()][0]();await h.flush();assert.equal(h.calls.length,2);
 [...h.timers.values()][0]();await checked;assert.equal(h.timers.size,0);assert.equal(h.context.slug,'shop-a');
});
test('AC-ADMIN-DISCOVERY-003: terminal business errors and changed scopes cannot trigger a fallback',async()=>{
 const h=harness('/admin/');const denied=h.context.configure(h.config());
 const checked=assert.rejects(denied,e=>e.code==='BUSINESS_FORBIDDEN');
 await h.flush();
 h.calls[0].resolve({ok:false,json:async()=>({ok:false,error:{code:'BUSINESS_FORBIDDEN',message:'Forbidden'}})});
 await checked;assert.equal(h.calls.length,1);
 const previous=h.context.configure(h.config());const stale=assert.rejects(previous,/入口已變更/);
 await h.flush();h.context.set('shop-b');[...h.timers.values()][0]();await stale;assert.equal(h.calls.length,2);
});

for(const [path,feature] of [['/member/','membership'],['/points/','points'],['/event/','events'],['/calendar/','calendar'],['/booking/','booking']]){
 test('AC-DISCOVERY-004: '+path+' recovers only the same business and feature after a network interruption',async()=>{
  const h=harness(path);const pending=h.context.configure(h.config()).then(value=>({value}),error=>({error}));
  await h.flush();h.calls[0].reject(new TypeError('Failed to fetch'));await h.flush();
  assert.equal(h.calls.length,2);
  for(const call of h.calls)assert.deepEqual(JSON.parse(call.init.body),{action:'platform.business.public',business:'shop-a',feature});
  h.succeed(1);const result=await pending;assert.ifError(result.error);
  assert.equal(result.value.business,'shop-a');assert.equal(h.timers.size,0);
 });
}
test('AC-DISCOVERY-005: malformed or non-success public settings never gain access or retry',async()=>{
 const h=harness(),pending=h.context.configure(h.config());const rejected=assert.rejects(pending,e=>e.code==='BUSINESS_LOOKUP_INVALID');
 await h.flush();h.calls[0].resolve({ok:true,json:async()=>{throw new SyntaxError('Unexpected token')}});await rejected;
 assert.equal(h.calls.length,1);assert.equal(h.timers.size,0);
});

for(const [path,role] of [['/member/','member'],['/points/','member'],['/event/','member'],['/calendar/','member'],['/booking/','member'],['/admin/','admin']])test('AC-IDLE-FLP-DISCOVERY: '+path+' applies only the verified merchant role minutes',async()=>{
 const h=harness(path),cfg=h.config(),pending=h.context.configure(cfg);await h.flush();
 const reply=(business,policy)=>({ok:true,json:async()=>({ok:true,data:{business,name:business,features:{events:true},line:{adminLiffId:'2010791619-shop-a',adminChannelId:'2010791619'},portalIdlePolicy:policy}})});
 h.calls[0].resolve(reply('shop-a',{member:7,admin:23}));await pending;assert.equal(cfg.portalIdleMinutes,role==='admin'?23:7);
 const next=h.context.refresh(cfg);await h.flush();h.calls[1].resolve(reply('shop-a',{member:null,admin:null}));await next;assert.equal(cfg.portalIdleMinutes,null);
});
test('AC-493-07: only a matching window denial suspends the current shop and stale reads cannot reopen it',async()=>{
 for(const page of ['member','points','event','calendar','booking']){
  const h=harness('/'+page+'/'),c=h.config(),context=h.context;
  const allow=i=>h.calls[i].resolve({ok:true,json:async()=>({ok:true,data:{business:'shop-a',
    features:{membership:true,points:true,events:true,calendar:true,booking:true}}})});
  const start=context.configure(c);await h.flush();allow(0);await start;
  const old=context.refresh(c);await h.flush();
  context.suspendWindow({...c});
  assert.equal(context.awaitingStart,false);
  const before=context.generation;
  context.suspendWindow(c);context.suspendWindow(c);
  assert.equal(context.generation,before+1);
  assert.equal(context.awaitingStart,true);
  assert.deepEqual(Object.values(c.grantedFeatures),[false,false,false,false,false]);
  allow(1);await assert.rejects(old,/入口已變更/);
  assert.equal(context.awaitingStart,true);
  const valid=context.refresh(c);await h.flush();allow(2);await valid;
  assert.equal(context.awaitingStart,false);
  if(page==='event'){
   assert.equal(context.allows('events'),false);
   context.confirmEventBootstrap(c);
  }
  assert.ok(Object.values(c.grantedFeatures).every(Boolean));
  const late=context.refresh(c);await h.flush();
  context.set('shop-b');
  h.calls[3].resolve({ok:false,status:403,json:async()=>({ok:false,error:{code:'TENANT_NOT_STARTED'}})});
  await assert.rejects(late,e=>e.code==='TENANT_NOT_STARTED');
  context.suspendWindow(c);
  assert.equal(context.awaitingStart,false);
 }
});
test('AC-493-09: a second config cannot lift the hold on the original merchant screen',async()=>{
 const h=harness('/booking/'),config=h.config(),context=h.context;
 const begin=context.configure(config);await h.flush();h.succeed(0);await begin;
 context.suspendWindow(config);
 const unrelated=context.refresh({...config});await h.flush();h.succeed(1);
 await assert.rejects(unrelated,/入口已變更/);
 assert.equal(context.awaitingStart,true);assert.equal(context.allows('events'),false);
 const fresh=context.refresh(config);await h.flush();h.succeed(2);await fresh;
 assert.equal(context.awaitingStart,false);assert.equal(context.allows('events'),true);
});
