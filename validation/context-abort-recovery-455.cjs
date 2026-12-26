'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'../MemberWebsocket-dev');
const shared=()=>import(pathToFileURL(path.join(root,'supabase/functions/_shared/platform-handler.mjs')));
const source=fs.readFileSync(path.join(root,'business-context.js'),'utf8');
const results=[];
const save=()=>fs.writeFileSync('context-abort-recovery.json',JSON.stringify({source:'da9b52fc3c48d0c6cd967c9b94318f3c85ce5a21',results},null,2));
save();
const tick=()=>new Promise(r=>setImmediate(r));
const wait=async(pred,label)=>{const deadline=Date.now()+3000;while(!pred()){assert.ok(Date.now()<deadline,label);await tick();}};
const tenant=(slug='shop-a',name='Old shop',booking=true)=>({
 id:slug==='shop-a'?'10000000-0000-4000-8000-000000000001':'10000000-0000-4000-8000-000000000002',
 slug,name,status:'active',features:{membership:true,booking},credentials_configured:true,
 isolation_verified_at:'2026-12-01T00:00:00Z',isolation_version:'business-v1-20261019',
 runtime_schema:slug==='shop-a'?'business_10000000000040008000000000000001':'business_10000000000040008000000000000002',
 line_config:{adminChannelId:'2010791619',adminLiffId:'2010791619-shopAdmin',memberChannelId:'2010787602',memberLiffId:'2010787602-member',bookingLiffId:'2010787602-booking',messagingChannelId:'2010123456'},expires_at:null
});
async function harness(entry='/booking/'){
 const {createPlatformHandler}=await shared();const calls=[],rates=[],contexts=[],timers=new Map(),lateResponses=[];
 let timerId=0,external=0;
 const forbid=()=>{external++;throw Error('NO_EXTERNAL_CALL_ALLOWED');};
 const handler=createPlatformHandler({db:{rpc:(name,args)=>{
  if(name==='consume_api_rate_limit'){rates.push(args);assert.equal(args.p_is_write,false);return Promise.resolve({data:true,error:null});}
  assert.equal(name,'platform_business_context','only the existing read-only discovery path is authorized');
  assert.equal(args.p_actor,null);return new Promise(resolve=>contexts.push({slug:args.p_slug,resolve}));
 }},verifyIdentity:forbid,verifyApplicantIdentity:forbid,encryptionKey:forbid,fetchImpl:forbid,allowedOrigins:new Set(['https://fixture.test'])});
 const location=new URL(entry+'?business=shop-a','https://fixture.test');
 const window={location,setTimeout(fn){const id=++timerId;timers.set(id,fn);return id;},clearTimeout(id){timers.delete(id);},
 fetch:(url,init)=>new Promise((resolve,reject)=>{
  const record={body:JSON.parse(init.body),signal:init.signal,aborted:false};calls.push(record);
  const abort=()=>{record.aborted=true;reject(Object.assign(Error('synthetic client disconnected'),{name:'AbortError'}));};
  init.signal.addEventListener('abort',abort,{once:true});
  const request=new Request(url,{method:init.method,headers:{Origin:'https://fixture.test'},body:init.body,signal:init.signal});
  record.server=handler(request).then(async res=>{
   const copy=await res.clone().json();lateResponses.push({status:res.status,body:copy,aborted:record.aborted,request:record.body});
   init.signal.removeEventListener('abort',abort);
   if(!record.aborted)resolve(res);
  },error=>{init.signal.removeEventListener('abort',abort);if(!record.aborted)reject(error);});
 })};
 const document={title:'',documentElement:{},querySelectorAll:()=>[],addEventListener(){}};
 vm.runInNewContext(source,{window,location,document,URL,URLSearchParams,AbortController});
 const config=()=>({supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'synthetic-test-public'});
 const resolve=(i,row)=>contexts[i].resolve({data:row,error:null});
 const fail=(i)=>contexts[i].resolve({data:null,error:{code:'57014',message:'synthetic internal cancellation details'}});
 const next=n=>wait(()=>contexts.length===n,'expected synthetic context calls '+n);
 const abort=()=>{assert.equal(timers.size,1);[...timers.values()][0]();};
 const close=async(label,extra={})=>{await Promise.all(calls.map(c=>c.server));assert.equal(timers.size,0);assert.equal(external,0);assert.equal(rates.length,calls.length);assert.equal(contexts.length,calls.length);
  const record={label,httpCalls:calls.length,rateReads:rates.length,contextReads:contexts.length,externalCalls:external,aborted:calls.filter(c=>c.aborted).length,serverStatus:lateResponses.map(r=>r.status),...extra};
  results.push(record);save();console.log('CONTEXT_RECOVERY_RESULT '+JSON.stringify(record));};
 return {context:window.BusinessContext,calls,contexts,timers,lateResponses,config,resolve,fail,next,abort,close};
}
test('actual discovery joins 100 matching consumers and performs one context read',async()=>{
 const h=await harness(),configs=Array.from({length:100},h.config);
 const all=Promise.all(configs.map(c=>h.context.configure(c)));
 await h.next(1);h.resolve(0,tenant(undefined,'Fresh shop'));await all;
 assert.ok(configs.every(c=>c.business==='shop-a'&&c.brandName==='Fresh shop'&&c.bookingLiffId==='2010787602-booking'&&c.grantedFeatures.booking===true));
 await h.close('100 matching startup consumers',{expectedDistinctReads:1});
});
test('actual browser aborts a delayed public read, one same-scope recovery; late old server response cannot replace fresh state',async()=>{
 const h=await harness(),cfg=h.config(),pending=h.context.configure(cfg);
 await h.next(1);h.abort();await h.next(2);
 h.resolve(1,tenant(undefined,'Fresh after recovery'));await pending;
 assert.equal(cfg.brandName,'Fresh after recovery');assert.equal(h.calls[0].body.business,h.calls[1].body.business);assert.deepEqual(h.calls[0].body,h.calls[1].body);
 h.resolve(0,tenant(undefined,'Old late response'));await h.close('startup timeout with late old handler completion',{expectedRecoveryReads:1,finalBrand:cfg.brandName});
 assert.equal(cfg.brandName,'Fresh after recovery');
 const old=h.lateResponses.find(r=>r.aborted);assert.equal(old.status,200);assert.equal(old.body.data.name,'Old late response');
});
test('actual 57014-style context failure is a sanitized 503, no automatic retry; explicit new read recovers',async()=>{
 const h=await harness(),cfg=h.config(),first=h.context.configure(cfg);
 const denied=assert.rejects(first,e=>e.code==='PLATFORM_DATABASE_UNAVAILABLE'&&!e.message.includes('synthetic internal cancellation'));
 await h.next(1);h.fail(0);await denied;assert.equal(h.calls.length,1);
 const second=h.context.configure(cfg);await h.next(2);h.resolve(1,tenant(undefined,'Manual recovery'));await second;
 assert.equal(cfg.brandName,'Manual recovery');await h.close('terminal sanitized 503; manual recovery',{automaticRetries:0,explicitRetries:1});
 assert.deepEqual(h.lateResponses.map(r=>r.status),[503,200]);
 assert.equal(h.lateResponses[0].body.error.code,'PLATFORM_DATABASE_UNAVAILABLE');
});
test('actual background refresh abort does not auto-retry; manual refresh recovers once',async()=>{
 const h=await harness(),cfg=h.config(),first=h.context.refresh(cfg);const denied=assert.rejects(first,e=>e.code==='BUSINESS_LOOKUP_TIMEOUT');
 await h.next(1);h.abort();await denied;assert.equal(h.calls.length,1);
 const second=h.context.refresh(cfg);await h.next(2);h.resolve(1,tenant(undefined,'Refreshed'));await second;
 h.resolve(0,tenant(undefined,'Stale refresh'));await h.close('background timeout and explicit refresh',{automaticRetries:0,explicitRetries:1});
 assert.equal(cfg.brandName,'Refreshed');
});
test('actual changed merchant generation drops previous failed lookup and starts only the newly selected merchant',async()=>{
 const h=await harness(),old=h.context.configure(h.config()),rejected=assert.rejects(old,/入口已變更/);
 await h.next(1);h.context.set('shop-b');h.abort();await rejected;assert.equal(h.calls.length,1);
 const cfg=h.config(),fresh=h.context.configure(cfg);await h.next(2);h.resolve(1,tenant('shop-b','Other shop'));await fresh;
 h.resolve(0,tenant('shop-a','Old shop'));await h.close('scope switch rejects old recovery',{oldScopeRetries:0,newScopeReads:1});
 assert.equal(cfg.business,'shop-b');assert.equal(cfg.brandName,'Other shop');
});
test('actual newer unscoped grant revocation wins over delayed feature-scoped startup',async()=>{
 const h=await harness(),cfg=h.config(),first=h.context.configure(cfg);
 await h.next(1);const refresh=h.context.refresh(h.config());await h.next(2);
 h.resolve(1,tenant(undefined,'Newest grants',false));await refresh;
 h.resolve(0,tenant(undefined,'Earlier grants',true));await first;
 assert.equal(cfg.grantedFeatures.booking,false);assert.equal(cfg.brandName,'Newest grants');assert.equal(h.context.allows('booking'),false);
 await h.close('late older grant cannot reopen feature',{finalBookingGrant:cfg.grantedFeatures.booking});
});
