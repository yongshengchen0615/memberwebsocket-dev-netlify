const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'../..'),featureKeys=['membership','points','events','calendar','integrations','booking','testing','usage','frontdesk','technician'];
const features=Object.fromEntries(featureKeys.map(k=>[k,k]));
const qualification=(status='approved',version=2)=>({id:'q-1',status,version,displayName:'Owner',applicantLineUserId:'owner',reviewReason:'補充證明'});
const application=(id,status='approved',overrides={})=>({id,businessName:'商家 '+id,slug:'merchant-'+id,status,version:3,requestedAt:'2026-10-01T00:00:00Z',reviewReason:status==='rejected'?'資料不足':'',tenant:status==='approved'?{id:'tenant-'+id,name:'商家 '+id,slug:'merchant-'+id,status:'active',expired:false,runtimeReady:true,onboarding:{adminReady:true},features:{points:true}}:null,...overrides});
async function settle(){for(let i=0;i<8;i++)await new Promise(resolve=>setImmediate(resolve));}
async function mount({virtualConsole,merchant=true,business='',rootMerchant='',version=2,q=null,applications=[],qualifications=[],handler,transport,businessContext=false,includeIdle=false,idleMinutes=null}={}){
 const html=fs.readFileSync(path.join(root,merchant?'admin/workspace.html':'platform/index.html'),'utf8');
 const dom=new JSDOM(html,{virtualConsole,url:'https://fixture.test/'+(merchant?'admin/workspace.html':'platform/')+(rootMerchant?'?merchantView=admin&merchant='+rootMerchant:business?'?business='+business:''),runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,calls=[];
 const observers=[],Observer=w.MutationObserver;w.MutationObserver=class extends Observer{constructor(callback){super(callback);observers.push(this);}};
 const intervals=[];w.setInterval=(fn,delay)=>{const id=intervals.length+1;intervals.push({id,fn,delay,active:true});return id;};
 w.clearInterval=id=>{const timer=intervals.find(item=>item.id===id);if(timer)timer.active=false;};
 w.AbortController=AbortController;w.AbortSignal=AbortSignal;w.structuredClone=structuredClone;w.confirm=()=>true;
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
 w.MemberSystem={validateConfig(){}};w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>merchant?'manager':'root'};
 if(business&&!businessContext)w.BusinessContext={configure:async config=>({...config,...(includeIdle?{portalIdlePolicyVersion:2,portalIdleMinutes:idleMinutes}:{})}),slug:business};
 let currentQ=q,currentApps=applications,currentQualifications=qualifications;
 w.fetch=async(url,options)=>{
  if(String(url).includes('config.json'))return{ok:true,json:async()=>({merchantApprovalVersion:version,adminLiffId:'2010791619-admin',platformLiffId:'2012065297-platform',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'})};
  const input=JSON.parse(options.body);calls.push(input);
  // Existing merchant-workspace scenarios use the public, non-secret
  // global admin LIFF fixture before their original privileged API paths.
  if(input.action==='platform.admin-login.public')return{ok:true,status:200,json:async()=>({ok:true,data:{adminLiffId:'2010791619-admin',version:1}})};
  if(transport)return transport(new Request(String(url),{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));
  let result=handler?await handler(input,{q:currentQ,applications:currentApps}):undefined;
  if(result?.throw)throw Error('Network connection lost');
  if(result?.error)return{ok:false,status:result.status||409,json:async()=>({ok:false,error:result.error})};
  if(result===undefined){
   if(input.action==='platform.qualification.bootstrap')result={qualification:currentQ};
   else if(input.action==='platform.qualification.submit'){currentQ=qualification('pending');result={qualification:currentQ};}
   else if(input.action==='platform.merchant.list')result={applications:currentApps};
   else if(input.action==='platform.bootstrap')result={tenants:[],applications:currentApps,features,profile:{displayName:'Root'}};
   else if(input.action==='platform.qualification.list')result={qualifications:currentQualifications};
   else if(input.action==='platform.application.bootstrap')result={application:null,tenant:null,features,profile:{displayName:'Owner'}};
   else result={};
  }
  return{ok:true,status:200,json:async()=>({ok:true,data:result})};
 };
 if(businessContext)w.eval(fs.readFileSync(path.join(root,'business-context.js'),'utf8'));
 if(merchant)w.eval(fs.readFileSync(path.join(root,'admin/business-line-settings.js'),'utf8'));
 if(includeIdle)w.eval(fs.readFileSync(path.join(root,'member-surface-idle.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'platform/expiry-term.js'),'utf8'));
 w.eval(fs.readFileSync(path.join(root,'platform/app.js'),'utf8'));await settle();
 return{dom,w,d:w.document,calls,intervals,async tick(){for(const timer of intervals.filter(item=>item.active))timer.fn();await settle();},setQualification(value){currentQ=value;},setApplications(value){currentApps=value;},setQualifications(value){currentQualifications=value;},close(){for(const observer of observers)observer.disconnect();w.close();}};
}
function submit(h,id){h.d.getElementById(id).dispatchEvent(new h.w.Event('submit',{bubbles:true,cancelable:true}));}

test('AC-PERF-002: independent root reads start together and commit both lists only after success',async()=>{
 let blocked=false;const releases=new Map();
 const h=await mount({merchant:false,handler(input){
  if(blocked&&['platform.bootstrap','platform.qualification.list'].includes(input.action))return new Promise(resolve=>releases.set(input.action,resolve));
 }});
 try{
  blocked=true;h.intervals[0].fn();await settle();
  assert.deepEqual([...releases.keys()].sort(),['platform.bootstrap','platform.qualification.list']);
  releases.get('platform.bootstrap')({tenants:[],applications:[application('parallel','pending')],features,profile:{displayName:'Root'}});
  await settle();assert.equal(h.d.querySelectorAll('#applicationList article').length,0,'no partial snapshot');
  releases.get('platform.qualification.list')({qualifications:[qualification('pending',1)]});await settle();
  assert.equal(h.d.querySelectorAll('#applicationList article').length,1);
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,1);
 }finally{blocked=false;for(const resolve of releases.values())resolve({tenants:[],applications:[],features,qualifications:[]});await settle();h.close();}
});

for(const merchant of [false,true])test(`AC-PERF-003: ${merchant?'merchant':'root'} pauses offline and resumes one read batch online`,async()=>{
 const h=await mount({merchant,q:qualification()});
 try{
  Object.defineProperty(h.w.navigator,'onLine',{configurable:true,value:false});const before=h.calls.length;
  await h.tick();h.w.dispatchEvent(new h.w.Event('focus'));h.d.dispatchEvent(new h.w.Event('visibilitychange'));await settle();
  assert.equal(h.calls.length,before,'offline lifecycle signals must not send requests');
  Object.defineProperty(h.w.navigator,'onLine',{configurable:true,value:true});
  h.w.dispatchEvent(new h.w.Event('online'));h.w.dispatchEvent(new h.w.Event('online'));await settle();
  assert.equal(h.calls.length-before,2,'online events must share a single two-read batch');
 }finally{h.close();}
});

test('AC-PERF-004: a failed sibling read cannot commit a partial root snapshot',async()=>{
 let failed=false;const h=await mount({merchant:false,handler(input){
  if(failed&&input.action==='platform.bootstrap')return{tenants:[],applications:[application('partial','pending')],features,profile:{displayName:'Root'}};
  if(failed&&input.action==='platform.qualification.list')return{status:503,error:{code:'PLATFORM_UNAVAILABLE',message:'temporarily unavailable'}};
 }});
 try{failed=true;await h.tick();assert.equal(h.d.querySelectorAll('#applicationList article').length,0);assert.match(h.d.getElementById('rootSyncStatus').textContent,/同步失敗/);}
 finally{h.close();}
});

test('AC-PERF-004: failure keeps the batch single-flight until its slow sibling settles',async()=>{
 let blocked=false,release;
 const h=await mount({merchant:false,handler(input){
  if(blocked&&input.action==='platform.bootstrap')return{status:503,error:{code:'PLATFORM_UNAVAILABLE',message:'temporarily unavailable'}};
  if(blocked&&input.action==='platform.qualification.list')return new Promise(resolve=>{release=resolve;});
 }});
 try{
  blocked=true;h.intervals[0].fn();await settle();const before=h.calls.length;
  h.w.dispatchEvent(new h.w.Event('online'));h.w.dispatchEvent(new h.w.Event('focus'));await h.tick();
  assert.equal(h.calls.length,before,'failure must not unlock another batch while the sibling is pending');
  release({qualifications:[]});await settle();
  assert.equal(h.d.getElementById('rootSyncNow').disabled,false);
  assert.match(h.d.getElementById('rootSyncStatus').textContent,/同步失敗/);
 }finally{blocked=false;release?.({qualifications:[]});await settle();h.close();}
});

test('AC-PERF-004: revocation hides root immediately and delayed sibling success cannot restore access',async()=>{
 let revoked=false,release;
 const h=await mount({merchant:false,handler(input){
  if(revoked&&input.action==='platform.bootstrap')return{status:403,error:{code:'PLATFORM_ADMIN_REQUIRED',message:'revoked'}};
  if(revoked&&input.action==='platform.qualification.list')return new Promise(resolve=>{release=resolve;});
 }});
 try{
  revoked=true;h.intervals[0].fn();await settle();
  assert.equal(h.d.getElementById('platformWorkspace').hidden,true);
  release({qualifications:[qualification('pending',1)]});await settle();
  assert.equal(h.d.getElementById('platformWorkspace').hidden,true);
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,0);
  const before=h.calls.length;await h.tick();h.w.dispatchEvent(new h.w.Event('online'));await settle();assert.equal(h.calls.length,before);
 }finally{release?.({qualifications:[]});await settle();h.close();}
});

test('AC-PERF-003: hidden merchant ignores online events then refreshes when visible',async()=>{
 const h=await mount({q:qualification()});try{
  Object.defineProperty(h.d,'hidden',{configurable:true,value:true});const before=h.calls.length;
  h.w.dispatchEvent(new h.w.Event('online'));await h.tick();assert.equal(h.calls.length,before);
  Object.defineProperty(h.d,'hidden',{configurable:true,value:false});h.d.dispatchEvent(new h.w.Event('visibilitychange'));await settle();
  assert.equal(h.calls.length-before,2);
 }finally{h.close();}
});

test('AC-PERF-003: an explicit merchant refresh retains its existing behavior when visibility is unavailable',async()=>{
 const h=await mount({q:qualification()});try{
  Object.defineProperty(h.d,'hidden',{configurable:true,value:true});const before=h.calls.length;
  h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(h.calls.length-before,2,'automatic hidden-page suppression must not swallow an explicit recheck');
 }finally{h.close();}
});

test('AC-SYNC-001: root sees new qualification and merchant requests without reload, and does not overwrite an open review',async()=>{
 const h=await mount({merchant:false});
 try{
  assert.equal(h.intervals.length,1);assert.equal(h.intervals[0].delay,5000);
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,0);
  h.setQualifications([qualification('pending',1)]);
  h.setApplications([application('n','pending')]);
  await h.tick();
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,1);
  assert.equal(h.d.querySelectorAll('#applicationList article').length,1);
  assert.match(h.d.getElementById('rootSyncStatus').textContent,/已同步/);
  const before=h.calls.length;
  h.d.querySelector('#qualificationList [data-review-decision="approved"]').click();
  h.setQualifications([qualification('pending',1),{...qualification('pending',1),id:'q-2'}]);
  await h.tick();
  assert.equal(h.calls.length,before,'an open review must not be replaced by polling');
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,1);
  h.d.getElementById('closeV2Review').click();
  await h.tick();
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,2);
  const stable=h.d.querySelector('#qualificationList article');
  await h.tick();
  assert.equal(h.d.querySelector('#qualificationList article'),stable,'unchanged data must retain DOM and scroll context');
 }finally{h.close();}
});

test('AC-SYNC-002: focus, retry and manual sync update the root list; concurrent refresh is single-flight',async()=>{
 let fail=false,slowResolve=null,block=false;
 const h=await mount({merchant:false,handler(input){
  if(input.action==='platform.bootstrap'&&fail)return{status:503,error:{code:'PLATFORM_UNAVAILABLE',message:'服務暫時不可用'}};
  if(input.action==='platform.bootstrap'&&block)return new Promise(resolve=>{slowResolve=resolve;});
 }});
 try{
  const before=h.calls.length;
  fail=true;await h.tick();
  assert.match(h.d.getElementById('rootSyncStatus').textContent,/同步失敗/);
  fail=false;h.setApplications([application('new','pending')]);
  h.w.dispatchEvent(new h.w.Event('focus'));await settle();
  assert.equal(h.d.querySelectorAll('#applicationList article').length,1);
  h.setQualifications([qualification('pending',7)]);
  h.d.getElementById('rootSyncNow').click();await settle();
  assert.equal(h.d.querySelectorAll('#qualificationList article').length,1);
  block=true;
  h.intervals[0].fn();h.intervals[0].fn();await settle();
  assert.equal(h.calls.filter(x=>x.action==='platform.bootstrap').length,5,'duplicate ticks must share one in-flight read');
  assert.equal(h.d.getElementById('rootSyncNow').disabled,false,'automatic background polling must never dim the manual action');
  h.d.getElementById('rootSyncNow').click();await settle();
  assert.equal(h.d.getElementById('rootSyncNow').disabled,true,'explicit manual sync must show its in-flight state');
  assert.equal(h.calls.filter(x=>x.action==='platform.bootstrap').length,5,'manual request must wait until the active poll settles');
  block=false;
  slowResolve({tenants:[],applications:[application('new','pending')],features,profile:{displayName:'Root'}});
  await settle();
  assert.equal(h.calls.filter(x=>x.action==='platform.bootstrap').length,6,'queued manual sync must run one new read batch');
  assert.equal(h.d.getElementById('rootSyncNow').disabled,false);
  assert.ok(h.calls.length>before);
 }finally{h.close();}
});

test('AC-SYNC-003: root approval revocation closes private workspace and stops polling',async()=>{
 let revoked=false;
 const h=await mount({merchant:false,handler(input){
  if(input.action==='platform.bootstrap'&&revoked)return{status:403,error:{code:'PLATFORM_ADMIN_REQUIRED',message:'權限已撤銷'}};
 }});
 try{
  revoked=true;await h.tick();
  assert.equal(h.d.getElementById('platformWorkspace').hidden,true);
  assert.equal(h.d.getElementById('platformAuthorizationNotice').hidden,false);
  const n=h.calls.length;
  await h.tick();assert.equal(h.calls.length,n);
  assert.equal(h.intervals.some(x=>x.active),false);
 }finally{h.close();}
});

test('AC-SYNC-005: a delayed pre-approval poll cannot restore pending buttons after committed merchant approval',async()=>{
 let applications=[application('race','pending')],resolveOld=null,qualificationReads=0;
 const h=await mount({merchant:false,handler(input){
  if(input.action==='platform.bootstrap')return{tenants:[],applications:applications.map(item=>({...item})),features,profile:{displayName:'Root'}};
  if(input.action==='platform.qualification.list'){
   if(++qualificationReads===2)return new Promise(resolve=>{resolveOld=()=>resolve({qualifications:[]});});
   return{qualifications:[]};
  }
  if(input.action==='platform.merchant.review'){
   const reviewed=application('race','approved',{version:4});
   applications=[reviewed];return{application:reviewed};
  }
 }});
 try{
  // Poll has fetched the old pending row, but its second API request is delayed.
  h.intervals[0].fn();await settle();
  assert.equal(typeof resolveOld,'function');
  h.d.querySelector('#applicationList [data-review-decision="approved"]').click();
  h.d.querySelector('[data-v2-feature="points"]').checked=true;
  submit(h,'v2ReviewForm');await settle();
  assert.match(h.d.querySelector('#applicationList article').textContent,/已核准/);
  assert.equal(h.d.querySelectorAll('#applicationList [data-review-decision]').length,0);
  const updated=h.d.querySelector('#applicationList article');
  // Releasing the older response after review must NOT restore stale actions.
  resolveOld();await settle();
  assert.equal(h.d.querySelector('#applicationList article'),updated,'superseded poll must not redraw the current review');
  assert.match(h.d.querySelector('#applicationList article').textContent,/已核准/);
  assert.equal(h.d.querySelectorAll('#applicationList [data-review-decision]').length,0);
  await h.tick();
  assert.match(h.d.querySelector('#applicationList article').textContent,/已核准/);
 }finally{h.close();}
});

test('v2 account entry reads qualification without creating an application; explicit submit and retry reuse the request ID',async()=>{
 let submissions=0;const h=await mount({handler(input){if(input.action==='platform.qualification.submit'){if(!submissions++)return{throw:true};return{qualification:qualification('pending')};}}});try{
  assert.deepEqual(h.calls.map(x=>x.action),['platform.admin-login.public','platform.qualification.bootstrap']);
  assert.equal(h.d.getElementById('qualificationWorkspace').hidden,false);
  h.d.getElementById('submitQualification').click();await settle();
  assert.match(h.d.getElementById('qualificationMessage').textContent,/重試|尚未確認/);
  h.d.getElementById('submitQualification').click();await settle();
  const saves=h.calls.filter(x=>x.action==='platform.qualification.submit');assert.equal(saves.length,2);assert.equal(saves[0].requestId,saves[1].requestId);
  assert.match(h.d.getElementById('qualificationStatus').textContent,/等待|待審/);
  assert.equal(h.calls.some(x=>x.action==='platform.merchant.list'),false);
 }finally{h.close();}
});

test('v2 approved qualification keeps all merchants visible and only ready active cards link to independent workspaces',async()=>{
 const apps=[application('a'),application('b','pending'),application('c','rejected'),application('d'),application('e'),application('f')];
 apps[3].tenant.status='suspended';apps[4].tenant.expired=true;apps[5].tenant.onboarding.adminReady=false;
 const h=await mount({q:qualification(),applications:apps,handler(input){
  if(input.action==='platform.application.bootstrap'){
   const merchant=apps.find(item=>item.slug===input.business);
   return {tenant:merchant?.tenant,application:{status:'approved'}};
  }
 }});try{
  assert.deepEqual(h.calls.map(x=>x.action),['platform.admin-login.public','platform.qualification.bootstrap','platform.merchant.list']);
  assert.equal(h.d.querySelectorAll('#myMerchantList article').length,5);assert.equal(h.d.querySelectorAll('#pendingMerchantList article').length,1);
  const manage=h.d.querySelector('[data-application-id="a"] [data-manage-merchant]');
  assert.equal(manage.getAttribute('href'),'/admin/?business=merchant-a');
  assert.equal(manage.textContent,'管理商家');
  assert.equal(manage.classList.contains('tenant-action-primary'),true);
  assert.equal(h.d.querySelectorAll('[data-merchant-line]').length,0,'LINE 設定捷徑不得出現在商家列表');
  assert.equal(h.d.querySelectorAll('#myMerchantList .tenant-card footer a,#myMerchantList .tenant-card footer button[data-merchant-shared-settings]').length,3,'ready merchant offers manage + settings; approved active unready offers settings only');
  const common=h.d.querySelector('[data-application-id="a"] [data-merchant-shared-settings]');
  assert.ok(common,'the second action enters the merchant-scoped shared settings page');
  assert.equal(common.tagName,'BUTTON','centralized settings open in the general-admin page');
  assert.match(common.textContent,/設定會員端 LINE/);
  assert.match(common.textContent,/綁定管理員通知/);
  for(const slug of ['b','c','d','e'])assert.equal(
    h.d.querySelector('[data-application-id="'+slug+'"] [data-merchant-shared-settings]'),null,
    'pending, rejected, suspended and expired merchants cannot enter shared settings'
  );
  assert.equal(h.d.querySelectorAll('[data-manage-merchant]').length,1);
  const unready=h.d.querySelector('[data-application-id="f"] [data-merchant-shared-settings]');
  assert.ok(unready,'approved active merchant retains shared settings before admin runtime readiness');
  assert.equal(h.d.querySelector('[data-application-id="f"] [data-manage-merchant]'),null);
  unready.click();await settle();
  assert.equal(h.d.getElementById('merchantSharedBusinessSelect').value,'merchant-f');
  assert.equal(h.d.querySelector('#merchantCentralSharedLineSettings [name=adminLiffId]'),null,'admin LIFF belongs to root');
  assert.match(h.d.querySelector('#merchantCentralSharedLineSettings').textContent,/管理員通知|綁定/);
  assert.match(h.d.querySelector('[data-application-id="c"]').textContent,/資料不足/);
  assert.equal(h.w.location.search,'?settings=shared&merchant=merchant-f');assert.equal(h.d.getElementById('merchantWorkspace').hidden,true);
 }finally{h.close();}
});

test('AC-CODE-UI: name-only new merchant after A; rejected B carries only its version and preserves uncertain payload',async()=>{
 let lost=true;const h=await mount({q:qualification(),applications:[application('a'),application('b','rejected')],handler(input){if(input.action==='platform.merchant.submit'){if(lost){lost=false;return{throw:true};}return{application:application('b','pending')};}}});try{
  h.d.querySelector('[data-application-id="b"] [data-resubmit-merchant]').click();
  const f=h.d.getElementById('merchantApplicationForm');assert.equal(f.elements.namedItem('slug'),null);assert.equal(f.checkValidity(),true);
  submit(h,'merchantApplicationForm');await settle();
  const first=h.calls.find(x=>x.action==='platform.merchant.submit');assert.equal(first.applicationId,'b');assert.equal(first.expectedVersion,3);assert.equal(first.slug,undefined);
  assert.equal(f.elements.namedItem('businessName').disabled,true);
  submit(h,'merchantApplicationForm');await settle();
  const saves=h.calls.filter(x=>x.action==='platform.merchant.submit');assert.deepEqual(saves[1],saves[0]);
  h.d.getElementById('newMerchantApplication').click();f.elements.namedItem('businessName').value='商家 C';assert.equal(f.checkValidity(),true);submit(h,'merchantApplicationForm');await settle();
  const last=h.calls.filter(x=>x.action==='platform.merchant.submit').at(-1);assert.equal(last.applicationId,undefined);assert.equal(last.expectedVersion,undefined);assert.equal(last.slug,undefined);assert.equal(last.businessName,'商家 C');
  assert.equal(h.d.querySelectorAll('#myMerchantList article').length,1);assert.equal(h.d.querySelectorAll('#pendingMerchantList article').length,1);
 }finally{h.close();}
});

test('v2 revoked qualification clears merchant cards and application draft without any automatic submission',async()=>{
 const h=await mount({q:qualification(),applications:[application('a')]});try{
  h.d.querySelector('#merchantApplicationForm [name="businessName"]').value='Private draft';
  h.setQualification(qualification('suspended',3));h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(h.d.getElementById('myMerchantsWorkspace').hidden,true);assert.equal(h.d.getElementById('myMerchantList').childElementCount,0);
  assert.equal(h.d.querySelector('#merchantApplicationForm [name="businessName"]').value,'');assert.match(h.d.getElementById('qualificationStatus').textContent,/停用/);
  assert.equal(h.calls.filter(x=>x.action==='platform.merchant.list').length,1);
  assert.equal(h.calls.some(x=>/submit/.test(x.action)),false);
 }finally{h.close();}
});

test('v2 root separates qualification and merchant decisions with reasons, current versions and independent frontdesk and technician grants',async()=>{
 const h=await mount({merchant:false,qualifications:[qualification('pending',4),{...qualification('suspended',7),id:'q-2'}],applications:[application('b','pending')],handler(input){
  if(input.action==='platform.qualification.review')return{qualification:{...qualification(input.decision,input.expectedVersion+1),id:input.qualificationId}};
  if(input.action==='platform.merchant.review')return{application:application('b',input.decision)};
 }});try{
  assert.ok(h.calls.some(x=>x.action==='platform.bootstrap'));assert.ok(h.calls.some(x=>x.action==='platform.qualification.list'));
  h.d.querySelector('[data-qualification-id="q-1"] [data-review-decision="rejected"]').click();
  h.d.getElementById('reviewReason').value='需要補充證明';submit(h,'v2ReviewForm');await settle();
  const qr=h.calls.find(x=>x.action==='platform.qualification.review');assert.equal(qr.expectedVersion,4);assert.equal(qr.decision,'rejected');assert.equal(qr.reason,'需要補充證明');assert.equal(qr.features,undefined);
  h.d.querySelector('[data-qualification-id="q-2"] [data-review-decision="approved"]').click();submit(h,'v2ReviewForm');await settle();
  assert.equal(h.calls.filter(x=>x.action==='platform.qualification.review').at(-1).expectedVersion,7);
  h.d.querySelector('#applicationList [data-review-decision="approved"]').click();h.d.querySelector('[data-v2-feature="points"]').checked=true;submit(h,'v2ReviewForm');await settle();
  const mr=h.calls.find(x=>x.action==='platform.merchant.review');assert.equal(mr.expectedVersion,3);assert.equal(mr.applicationId,'b');assert.deepEqual(Object.keys(mr.features).sort(),featureKeys.toSorted());assert.equal(mr.features.points,true);assert.equal(mr.features.technician,false);assert.ok(Object.values(mr.features).every(v=>typeof v==='boolean'));
  assert.equal(h.calls.some(x=>x.action==='platform.application.approve'),false);
 }finally{h.close();}
});

test('v2 review conflicts refresh rows and close the stale decision; uncertain review locks edits for same request retry',async()=>{
 let count=0;const h=await mount({merchant:false,applications:[application('b','pending')],handler(input){if(input.action==='platform.merchant.review'){count++;return count===1?{throw:true}:{error:{code:'PLATFORM_CONFLICT',message:'版本已更新'}};}}});try{
  h.d.querySelector('#applicationList [data-review-decision="rejected"]').click();h.d.getElementById('reviewReason').value='拒絕原因';submit(h,'v2ReviewForm');await settle();
  assert.equal(h.d.getElementById('reviewReason').disabled,true);submit(h,'v2ReviewForm');await settle();
  const saves=h.calls.filter(x=>x.action==='platform.merchant.review');assert.deepEqual(saves[0],saves[1]);assert.equal(saves[1].features,undefined);
  assert.equal(h.d.getElementById('v2ReviewDialog').open,false);assert.match(h.d.getElementById('platformStatus').textContent,/版本|重新/);
  assert.equal(h.calls.filter(x=>x.action==='platform.bootstrap').length,2);
 }finally{h.close();}
});

test('v2 selected settings only uses selected bootstrap; authorization revocation erases stored LINE fields and secrets',async()=>{
 let denied=false;const tenant={...application('a').tenant,version:1,credentialsConfigured:true,line:{adminChannelId:'2010791619',adminLiffId:'2010791619-private'},onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{points:{configured:false,missing:['pointsLiffId']}}}};
 const h=await mount({business:'merchant-a',handler(input){if(input.action==='platform.application.bootstrap')return denied?{status:403,error:{code:'PLATFORM_QUALIFICATION_REQUIRED',message:'管理員資格已停用'}}:{application:application('a'),tenant,features,profile:{displayName:'Owner'}};}});try{
  assert.deepEqual(h.calls.map(x=>x.action),['platform.application.bootstrap','platform.assigned-liff.get'], 'selected merchant uses only authorized bootstrap and scoped LIFF lookup, without the unrelated global login');assert.equal(h.d.getElementById('applicationWorkspace').hidden,true);
  assert.equal(h.d.querySelector('[data-business-switch="true"]').getAttribute('href'),'/admin/');
  h.d.querySelector('#merchantLineForm [name="channelAccessToken"]').value='Private secret';denied=true;h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(h.d.getElementById('merchantWorkspace').hidden,true);assert.ok([...h.d.querySelectorAll('#merchantLineForm input')].every(x=>x.value===''));
 }finally{h.close();}
});

test('AC-005: delayed LIFF assignment must not reappear after owner permission revocation',async()=>{
 let releaseAssignment,denied=false;
 const tenant={...application('a').tenant,version:1,credentialsConfigured:true,
  line:{adminChannelId:'2010791619',adminLiffId:'2010791619-private'},
  onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{}}};
 const h=await mount({business:'merchant-a',handler(input){
  if(input.action==='platform.application.bootstrap')return denied
   ?{status:403,error:{code:'PLATFORM_QUALIFICATION_REQUIRED',message:'管理員資格已停用'}}
   :{application:application('a'),tenant,features,profile:{displayName:'Owner'}};
  if(input.action==='platform.assigned-liff.get')return new Promise(resolve=>{releaseAssignment=resolve;});
 }});
 try{
  assert.equal(typeof releaseAssignment,'function');
  denied=true;h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(h.d.getElementById('merchantWorkspace').hidden,true);
  releaseAssignment({assignment:{loginChannelId:'2010791619',confirmed:false,
   endpointUrl:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/admin/?business=merchant-a'}});
  await settle();
  assert.equal(h.d.getElementById('assignedAdminLiffPanel').hidden,true,
   'late successful response cannot reopen a revoked tenant control');
  assert.ok([...h.d.querySelectorAll('#merchantLineForm input')].every(field=>field.value===''));
 }finally{h.close();}
});

test('AC-005: in-flight LIFF lookup cannot touch disposed workspace DOM',async()=>{
 let releaseAssignment;
 const tenant={...application('a').tenant,version:1,credentialsConfigured:true,
  line:{adminChannelId:'2010791619',adminLiffId:'2010791619-private'},
  onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{}}};
 const h=await mount({business:'merchant-a',handler(input){
  if(input.action==='platform.application.bootstrap')
   return{application:application('a'),tenant,features,profile:{displayName:'Owner'}};
  if(input.action==='platform.assigned-liff.get')
   return new Promise(resolve=>{releaseAssignment=resolve;});
 }});
 assert.equal(typeof releaseAssignment,'function');
 h.close();
 releaseAssignment({assignment:{loginChannelId:'2010791619',confirmed:false,
   endpointUrl:'https://integrated-marketing-platform--memberwebsocket-dev-netlify.netlify.app/admin/?business=merchant-a'}});
 await settle(); // Node's test runner will reject an asynchronous unhandledRejection.
});

test('v2 selected poll still revokes access while an uncertain LINE save is waiting for retry',async()=>{
 let denied=false;const tenant={...application('a').tenant,version:1,credentialsConfigured:true,line:{adminChannelId:'2010791619',memberChannelId:'2010123456',messagingChannelId:'2010123456',adminLiffId:'2010791619-admin'},onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{points:{configured:false,missing:['pointsLiffId']}}}};
 const h=await mount({business:'merchant-a',handler(input){
  if(input.action==='platform.application.bootstrap')return denied?{status:403,error:{code:'PLATFORM_QUALIFICATION_REQUIRED',message:'管理員資格已停用'}}:{application:application('a'),tenant,features,profile:{displayName:'Owner'}};
  if(input.action==='platform.line.save')return{throw:true};
 }});try{
  submit(h,'merchantLineForm');await settle();assert.match(h.d.getElementById('saveMerchantLine').textContent,/重試/);
  denied=true;h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(h.d.getElementById('merchantWorkspace').hidden,true);assert.ok([...h.d.querySelectorAll('#merchantLineForm input')].every(x=>x.value===''));
 }finally{h.close();}
});

test('v2 qualification read failure retains its error and never announces a verified account workspace',async()=>{
 const h=await mount({handler(input){if(input.action==='platform.qualification.bootstrap')return{status:503,error:{code:'RATE_LIMIT_UNAVAILABLE',message:'目前無法確認請求頻率。'}};}});try{
  assert.match(h.d.getElementById('platformStatus').textContent,/無法確認請求頻率/);assert.equal(h.d.getElementById('myMerchantsWorkspace').hidden,true);
 }finally{h.close();}
});

test('v2 DOM with real handler and SQL keeps A approved while B is rejected and resubmitted independently',async()=>{
 const {setup}=require('./fixtures/merchant-http.cjs'),db=await setup();let account,platform;
 try{
  account=await mount({transport:db.handler});assert.equal(await db.count('admin_qualifications'),0);assert.equal(await db.count('applications'),0);
  // PGlite commits are asynchronous beyond the DOM microtask turn.
  const wait=async check=>{const end=Date.now()+5000;while(!check()&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.ok(check(),account.d.getElementById('platformStatus').textContent+' / '+account.d.getElementById('qualificationMessage').textContent+' / '+JSON.stringify(account.calls));};
  await wait(()=>!account.d.getElementById('qualificationWorkspace').hidden);
  account.d.getElementById('submitQualification').click();
  await wait(()=>account.d.getElementById('qualificationStatus').textContent.includes('等待'));
  platform=await mount({merchant:false,transport:db.handler});await wait(()=>platform.d.querySelector('#qualificationList [data-review-decision="approved"]'));
  platform.d.querySelector('#qualificationList [data-review-decision="approved"]').click();submit(platform,'v2ReviewForm');await wait(()=>!platform.d.getElementById('v2ReviewDialog').open);
  account.d.getElementById('refreshApplication').click();await wait(()=>!account.d.getElementById('myMerchantsWorkspace').hidden);
  const send=async name=>{const f=account.d.getElementById('merchantApplicationForm');account.d.getElementById('newMerchantApplication').click();assert.equal(account.d.getElementById('merchantApplicationDialog').open,true);f.elements.namedItem('businessName').value=name;submit(account,'merchantApplicationForm');await wait(()=>account.d.getElementById('merchantApplicationStatus').textContent.includes('已送出')&&!account.d.getElementById('merchantApplicationDialog').open);};
  await send('Merchant A');let a=(await db.list())[0];await db.review(a);
  account.d.getElementById('refreshApplication').click();await wait(()=>account.d.querySelector('[data-manage-merchant]'));
  await send('Merchant B');let b=(await db.list()).find(x=>x.businessName==='Merchant B');assert.notEqual(a.slug,b.slug);await db.review(b,'rejected',null,'補充商家資料');
  account.d.getElementById('refreshApplication').click();await wait(()=>account.d.querySelector('[data-resubmit-merchant]'));
  const rejectedCard=account.d.querySelector('[data-application-id="'+b.id+'"]');assert.match(rejectedCard.textContent,/補充商家資料/);rejectedCard.querySelector('[data-resubmit-merchant]').click();submit(account,'merchantApplicationForm');await wait(()=>account.d.querySelector('[data-application-id="'+b.id+'"]').textContent.includes('等待商家審核'));
  const rows=await db.list();assert.equal(rows.length,2);assert.equal(rows.find(x=>x.id===a.id).status,'approved');assert.equal(rows.find(x=>x.id===b.id).status,'pending');assert.equal(rows.find(x=>x.id===b.id).version,3);assert.equal(await db.count('tenants'),1);
 }finally{account?.close();platform?.close();await db.db.close();}
});

test('v2 qualification rejection shows its reason and requires applicant resubmission before root can approve',async()=>{
 const h=await mount({q:qualification('rejected')});let platform;try{
  assert.match(h.d.getElementById('qualificationReason').textContent,/補充證明/);assert.equal(h.d.getElementById('submitQualification').hidden,false);
  assert.equal(h.calls.some(x=>x.action==='platform.qualification.submit'),false);h.d.getElementById('submitQualification').click();await settle();assert.match(h.d.getElementById('qualificationStatus').textContent,/等待/);
  platform=await mount({merchant:false,qualifications:[qualification('rejected')]});assert.equal(platform.d.querySelector('#qualificationList [data-review-decision]'),null);
 }finally{h.close();platform?.close();}
});

test('v2 selected DOM uses actual BusinessContext, handler and SQL to save only merchant A LINE settings after A/B approval',async()=>{
 const {setup}=require('./fixtures/merchant-http.cjs'),db=await setup();let settings;
 try{
  await db.qualify();let a=await db.submit(db.owner,'real-line-a','Merchant A');a=await db.review(a);let b=await db.submit(db.owner,'real-line-b','Merchant B');await db.review(b,'approved',db.features(['booking']));
  const before=await db.platformCall({action:'platform.application.bootstrap',business:'real-line-a'});
  assert.equal(before.status,200,JSON.stringify(before.body.error));
  // Merchant feature LIFF must be configurable without root-assigned admin Login.
  settings=await mount({business:'real-line-a',businessContext:true,transport:db.handler});
  const wait=async check=>{const end=Date.now()+5000;while(!check()&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.ok(check(),settings.d.getElementById('platformStatus').textContent+' / '+settings.d.getElementById('merchantMessage').textContent+' / '+[...settings.d.querySelectorAll('#merchantSimpleLine [role=status]')].map(n=>n.textContent).join(' | '));};
  await wait(()=>!settings.d.getElementById('merchantWorkspace').hidden);settings.d.getElementById('merchantLineSettingsTab').click();
  const form=settings.d.querySelector('#merchantSimpleLine [data-business-line-feature=points] form'),status=settings.d.querySelector('#merchantSimpleLine [data-business-line-feature=points] > [role=status]');
  assert.equal(settings.d.querySelector('#merchant-businessLineSharedForm'),null,'shared Login must be configured at account level, not in merchant feature forms');
  const sharedLink=settings.d.querySelector('#merchantSharedLineSettings a');
  assert.equal(sharedLink?.getAttribute('href'),'/admin/?settings=shared&merchant=real-line-a',
    'merchant operations shortcut reaches only personal notification binding/testing');
  assert.equal(sharedLink?.textContent,'綁定與測試管理員通知');
  assert.equal(sharedLink?.dataset.businessSwitch,'true','account entry cannot inherit merchant business query');
  assert.equal(settings.d.querySelector('#merchant-businessLineSharedForm'),null,'root-owned admin Login form is never editable');
  const fill=(key,value)=>{const input=form.elements.namedItem(key);assert.ok(input,'expected '+key+' in feature form');input.value=value;input.dispatchEvent(new settings.w.Event('input',{bubbles:true}));};
  for(const [key,value]of Object.entries({memberChannelId:'2010123456',pointsLiffId:'2010123456-points-first'}))fill(key,value);
  assert.equal(form.elements.namedItem('channelAccessToken'),null,'no duplicate notification credentials in LIFF entry form');
  const notification=settings.d.querySelector('#merchant-notification-points-member');
  assert.ok(notification,'notification purpose remains available');
  assert.equal(notification.querySelector('select'),null,'official account entry no longer chooses a channel mode');
  assert.ok(notification.elements.namedItem('messagingChannelId'));
  assert.ok(notification.elements.namedItem('channelAccessToken'));
  submit(settings,form.id);await wait(()=>status.textContent.includes('已儲存'));
  fill('pointsLiffId','2010123456-points-a');submit(settings,form.id);await wait(()=>status.textContent.includes('已儲存'));
  assert.equal(settings.d.querySelector('#merchant-businessLineSharedForm'),null,'feature page never duplicates central admin Login credentials');
  assert.equal(settings.calls.filter(x=>x.action==='platform.line.save').length,2);assert.ok(settings.calls.filter(x=>x.action==='platform.line.save').every(x=>x.feature==='points'));
  const rows=(await db.db.query('select slug,line_config,module_line,features from platform_private.tenants order by slug')).rows;assert.equal(rows.length,2);assert.equal(rows[0].module_line.points.line.pointsLiffId,'2010123456-points-a');assert.deepEqual(rows[1].line_config,{});assert.deepEqual(rows[1].module_line,{});assert.equal(rows[1].features.booking,true);
  const entry=await db.platformCall({action:'platform.business.public',business:'real-line-a',feature:'points'});assert.equal(entry.status,200);assert.equal(entry.body.data.line.pointsLiffId,'2010123456-points-a');
  assert.equal(settings.d.querySelector('[data-business-switch="true"]').getAttribute('href'),'/admin/');assert.equal(settings.calls.some(x=>/^platform\.(qualification|merchant)\./.test(x.action)),false);
 }finally{settings?.close();await db.db.close();}
});


test('AC-MERCHANT-UI-001: only new merchant button opens one modal form and cancel never submits',async()=>{
 const h=await mount({q:qualification()});try{
  const form=h.d.getElementById('merchantApplicationForm'),dialog=h.d.getElementById('merchantApplicationDialog');
  assert.ok(dialog);assert.equal(h.d.querySelectorAll('#merchantApplicationForm').length,1);
  assert.equal(h.d.querySelector('#myMerchantsWorkspace > #merchantApplicationForm'),null,'remove inline application form');
  assert.equal(dialog.contains(form),true);assert.equal(dialog.open,false);
  assert.equal(h.d.getElementById('newMerchantApplication').getAttribute('type'),'button');
  h.d.getElementById('newMerchantApplication').click();
  assert.equal(dialog.open,true);assert.equal(h.d.getElementById('merchantApplicationTitle').textContent,'新增商家申請');
  h.d.getElementById('closeMerchantApplication').click();
  assert.equal(dialog.open,false);
  assert.equal(h.calls.filter(x=>x.action==='platform.merchant.submit').length,0);
 }finally{h.close();}
});

test('AC-MERCHANT-UI-002: waiting merchants have a separate list without duplicates',async()=>{
 const apps=[application('a'),application('b','pending'),application('c','rejected'),application('d','pending')];
 const h=await mount({q:qualification(),applications:apps});try{
  assert.equal(h.d.getElementById('pendingMerchantSection').hidden,false);
  assert.equal(h.d.querySelectorAll('#pendingMerchantList article').length,2);
  assert.equal(h.d.querySelectorAll('#myMerchantList article').length,2);
  assert.ok(h.d.querySelector('#pendingMerchantList [data-application-id="b"]'));
  assert.ok(h.d.querySelector('#pendingMerchantList [data-application-id="d"]'));
  assert.equal(h.d.querySelector('#myMerchantList [data-application-id="b"]'),null);
  assert.equal(h.d.querySelectorAll('[data-application-id="b"]').length,1);
  assert.equal(h.d.querySelectorAll('[data-manage-merchant]').length,1);
  assert.equal(h.d.querySelectorAll('#pendingMerchantList [data-manage-merchant]').length,0);
 }finally{h.close();}
});

test('AC-MERCHANT-UI-003: submit from modal closes it and adds one pending card; rejected resubmit uses original ID',async()=>{
 const h=await mount({q:qualification(),applications:[application('r','rejected')],handler(input){
  if(input.action==='platform.merchant.submit')return{application:input.applicationId?
   application('r','pending',{businessName:input.businessName,slug:'merchant-r',version:4}):
   application('n','pending',{businessName:input.businessName,slug:'m-generated',version:1})};
 }});try{
  const dialog=h.d.getElementById('merchantApplicationDialog'),form=h.d.getElementById('merchantApplicationForm');
  h.d.getElementById('newMerchantApplication').click();
  assert.equal(dialog.open,true);form.elements.namedItem('businessName').value='新商家';
  submit(h,'merchantApplicationForm');await settle();
  assert.equal(dialog.open,false);assert.ok(h.d.querySelector('#pendingMerchantList [data-application-id="n"]'));
  assert.match(h.d.getElementById('merchantApplicationStatus').textContent,/已送出/);
  h.d.querySelector('[data-application-id="r"] [data-resubmit-merchant]').click();
  assert.equal(dialog.open,true);
  assert.equal(form.elements.namedItem('businessName').value,'商家 r');
  form.elements.namedItem('businessName').value='重新送審商家';
  submit(h,'merchantApplicationForm');await settle();
  const saves=h.calls.filter(x=>x.action==='platform.merchant.submit');
  assert.equal(saves.length,2);assert.equal(saves[0].applicationId,undefined);
  assert.equal(saves[1].applicationId,'r');assert.equal(saves[1].expectedVersion,3);
  assert.equal(saves[1].slug,undefined);assert.equal(dialog.open,false);
  assert.ok(h.d.querySelector('#pendingMerchantList [data-application-id="r"]'));
  assert.equal(h.d.querySelectorAll('#myMerchantList [data-application-id="r"]').length,0);
 }finally{h.close();}
});

test('AC-MEXP-001: merchant owner sees only their approved tenants usage period, including expired ones',async()=>{
 const active=application('a'),expired=application('b'),pending=application('c','pending');
 active.tenant={...active.tenant,createdAt:'2026-11-01T00:00:00Z',expiresAt:'2026-12-01T00:00:00Z'};
 expired.tenant={...expired.tenant,createdAt:'2025-01-01T00:00:00Z',expiresAt:'2025-01-31T00:00:00Z',expired:true};
 const h=await mount({merchant:true,q:qualification(),applications:[active,expired,pending]});
 try{
  const a=h.d.querySelector('#myMerchantList [data-application-id="a"]');
  const b=h.d.querySelector('#myMerchantList [data-application-id="b"]');
  assert.match(a.querySelector('.tenant-expiry-summary').textContent,/開通日期：/);
  assert.match(a.querySelector('.tenant-expiry-summary').textContent,/使用期限：30 天/);
  assert.match(a.querySelector('.tenant-expiry-summary').textContent,/到期時間：/);
  assert.match(a.querySelector('.tenant-expiry-summary').textContent,/剩餘天數：/);
  assert.match(b.querySelector('.tenant-expiry-summary').textContent,/剩餘天數：已到期/);
  assert.equal(b.querySelector('[data-manage-merchant]'),null,'expired merchant cannot launch management');
  assert.equal(h.d.querySelector('#pendingMerchantList [data-application-id="c"] .tenant-expiry-summary'),null);
  assert.equal(h.d.querySelectorAll('#myMerchantList .tenant-expiry-summary').length,2);
  const merchantActions=h.d.querySelectorAll('#myMerchantList [data-application-id="a"] button');
  assert.equal(merchantActions.length,1,'general admin may open shared LINE settings but cannot edit merchant expiry');
  assert.equal(merchantActions[0].dataset.merchantSharedSettings,'true','only action in this card edits LINE, never the expiry');
 }finally{h.close();}
});

test('AC-MEXP-002: merchant overview is read-only and clears period when account access is revoked',async()=>{
 const item=application('a'),tenant={...item.tenant,createdAt:'2026-11-01T00:00:00Z',expiresAt:'2026-12-01T00:00:00Z',
  version:1,credentialsConfigured:true,line:{adminChannelId:'2010791619',adminLiffId:'2010791619-private'},
  onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{points:{configured:false,missing:['pointsLiffId']}}}};
 let denied=false;
 const h=await mount({business:'merchant-a',handler(input){
  if(input.action==='platform.application.bootstrap')return denied?{status:403,error:{code:'PLATFORM_QUALIFICATION_REQUIRED',message:'管理員資格已停用'}}:{application:item,tenant,features,profile:{displayName:'Owner'}};
 }});
 try{
  const period=h.d.getElementById('merchantUsagePeriod');
  assert.equal(period.hidden,false);
  assert.match(period.textContent,/使用期限：30 天/);
  assert.match(period.textContent,/剩餘天數：/);
  assert.equal(period.querySelector('button,input'),null,'expiry summary must have no controls');
  assert.equal(h.calls.filter(x=>x.action==='platform.tenant.expiry.save').length,0);
  denied=true;h.d.getElementById('refreshApplication').click();await settle();
  assert.equal(period.hidden,true);assert.equal(period.textContent,'','revoked view clears cached private fields');
 }finally{h.close();}
});

test('AC-MEXP-003: productized /admin/ loads expiry helper before app after importing workspace BODY only',()=>{
 const shell=fs.readFileSync(path.join(root,'admin/productized-workspace.js'),'utf8');
 const entry=fs.readFileSync(path.join(root,'admin/index.html'),'utf8');
 const helper="../platform/expiry-term.js?v=expiry-term-20261101-1";
 const app="../platform/app.js?v=merchant-expiry-readonly-20261101-1";
 assert.match(shell,/document\.importNode\(node,true\)/,'import does not execute workspace head scripts');
 assert.ok(shell.includes('if(!window.PlatformExpiryTerm)await loadScript('),'helper is required for the productized merchant portal');
 assert.ok(shell.includes(helper));assert.ok(shell.includes(app));
 assert.ok(shell.indexOf(helper)<shell.indexOf(app),'period calculator must be loaded before app rendering');
 assert.ok(entry.includes('productized-workspace.js?v=merchant-expiry-readonly-20261101-1'),'new mounting code must bust the previous cached loader');
});


test('AC-CENTRAL-001..004: merchant owner selects A/B for self-notification binding/testing but cannot edit root-managed Login/Channel',async()=>{
 const shops=[application('a'),application('b')],tenants=Object.fromEntries(shops.map((item,index)=>{
  const value={...item.tenant,version:4,
   line:{adminChannelId:'2010791619',adminLiffId:'2010791619-root-'+index},
   features:{booking:true,membership:false,points:false,events:false,calendar:false},
   moduleLine:{booking:{notifications:{admin:{mode:'custom',channelId:'2010123456'}}}}};
  item.tenant=value;
  return [item.slug,value];
 }));
 const h=await mount({q:qualification(),applications:shops,handler(input){
  if(input.action==='platform.application.bootstrap')
   return {tenant:tenants[input.business],application:{status:'approved'}};
  if(input.action==='platform.notification-recipient.test')
   return {state:'accepted'};
 }});try{
  const d=h.d,w=h.w,selector=d.querySelector('#merchantSharedBusinessSelect');
  assert.equal(d.querySelectorAll('[data-merchant-shared-settings]').length,2);
  assert.equal(selector.options.length,3);
  d.querySelector('[data-application-id="a"] [data-merchant-shared-settings]').click();
  await settle();
  assert.equal(selector.value,'merchant-a');
  const panel=()=>d.querySelector('#merchantCentralSharedLineSettings');
  assert.ok(panel().querySelector('[data-merchant-admin-self-notice]'),'account page exposes personal binding/status/test');
  assert.equal(panel().querySelector('#merchant-businessLineSharedForm'),null);
  assert.equal(panel().querySelector('[name=adminChannelId], [name=adminLiffId], [name=channelAccessToken]'),null);
  const beforeA=JSON.stringify(tenants['merchant-a']),beforeB=JSON.stringify(tenants['merchant-b']);
  const testA=panel().querySelector('[data-self-notice-test]');assert.ok(testA);assert.equal(testA.disabled,false);
  testA.click();await settle();
  assert.ok(h.calls.some(x=>x.action==='platform.notification-recipient.test'&&x.business==='merchant-a'));
  assert.equal(JSON.stringify(tenants['merchant-a']),beforeA);
  selector.value='merchant-b';selector.dispatchEvent(new w.Event('change',{bubbles:true}));
  await settle();
  assert.equal(selector.value,'merchant-b');
  assert.equal(panel().querySelector('[name=adminChannelId], [name=adminLiffId], [name=channelAccessToken]'),null);
  assert.equal(panel().querySelectorAll('[data-merchant-admin-self-notice]').length,1);
  const testB=panel().querySelector('[data-self-notice-test]');assert.ok(testB);
  testB.click();await settle();
  assert.ok(h.calls.some(x=>x.action==='platform.notification-recipient.test'&&x.business==='merchant-b'));
  assert.equal(JSON.stringify(tenants['merchant-a']),beforeA);
  assert.equal(JSON.stringify(tenants['merchant-b']),beforeB);
  assert.equal(h.calls.some(x=>['platform.shared-login.save','platform.shared-login-notification.save','platform.notifications.save','platform.notification-recipient.config.save'].includes(x.action)),false,
   'personal send tests cannot issue root-admin credential or Login writes');
  selector.value='';selector.dispatchEvent(new w.Event('change',{bubbles:true}));
  await settle();
  assert.equal(panel().querySelector('[data-merchant-admin-self-notice]'),null,'deselection clears prior merchant recipient context');
 }finally{h.close();}
});

test('AC-ROOT-WORKFLOW-001: correcting LIFF after staged success retries only the unfinished confirmation',async()=>{
 const tenant={id:'00000000-0000-4000-8000-000000000333',name:'Root LIFF Fixture',
  slug:'root-liff-fixture',status:'active',version:4,expired:false,
  line:{},moduleLine:{},onboarding:{adminReady:false,configurationComplete:false},
  features:{membership:true,points:false,events:false,calendar:false,booking:false,
   integrations:false,testing:false,usage:false,frontdesk:false}};
 let stageCount=0,confirmed=0,version=4;
 const h=await mount({merchant:false,handler(input){
  if(input.action==='platform.bootstrap')return {tenants:[{...tenant,version}],applications:[],features,profile:{displayName:'Root'}};
  if(input.action==='platform.root.admin-line.assignments')return {
   assignments:[{tenant_id:tenant.id,login_channel_id:'2010791619'}],
   endpoints:[{tenantId:tenant.id,url:'https://root-liff-fixture.example.test/admin/?business='+tenant.slug}],
   recipientLogins:[]
  };
  if(input.action==='platform.root.admin-line.save'){
   stageCount++;version++;
   return {tenant:{...tenant,version}};
  }
  if(input.action==='platform.root.admin-line.confirm'){
   confirmed++;
   if(input.adminLiffId==='2010791619-invalid')
    return {status:400,error:{code:'PLATFORM_INVALID_INPUT',message:'INVALID_TEST_LIFF'}};
   if(input.expectedVersion!==version)
    return {status:409,error:{code:'PLATFORM_CONFLICT',message:'version changed'}};
   version++;return {tenant:{...tenant,version,line:{adminChannelId:'2010791619',adminLiffId:input.adminLiffId}}};
  }
 }});try{
  const d=h.d,w=h.w;
  const button=[...d.querySelectorAll('#tenantList button')].find(b=>b.textContent.includes('設定 LINE 登入與通知'));
  assert.ok(button,'root administration opens tenant-specific credentials dialog');
  button.click();await settle();
  const dialog=d.getElementById('rootLineDialog'),form=d.getElementById('rootLineForm');
  assert.equal(dialog.open,true);
  const fill=(name,value)=>{const field=form.elements.namedItem(name);field.value=value;field.dispatchEvent(new w.Event('input',{bubbles:true}));};
  fill('adminChannelId','2010791619');
  fill('adminLiffId','2010791619-invalid');
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await settle();
  assert.equal(stageCount,1,'staging commits once');
  assert.equal(confirmed,1,'first LIFF confirmation reaches backend');
  assert.match(d.getElementById('rootLineMessage').textContent,/INVALID_TEST_LIFF/);
  fill('adminLiffId','2010791619-corrected');
  form.dispatchEvent(new w.Event('submit',{bubbles:true,cancelable:true}));
  await settle();
  assert.equal(stageCount,1,'editing the next-stage LIFF must never repeat already committed stage');
  assert.equal(confirmed,2);
  assert.equal(dialog.open,false,'corrected confirmation closes dialog on success');
  assert.equal(version,6,'staging + confirmation are the only two committed tenant revisions');
 }finally{h.close();}
});

test('AC-IDLE-FLP-ADMIN-UI: selected ordinary settings establish marker; changing a blank policy clears private state and waits for actual return',async()=>{
 let changed=false;const tenant={...application('a').tenant,version:1,credentialsConfigured:true,line:{adminChannelId:'2010791619',adminLiffId:'2010791619-private'},onboarding:{adminReady:true,configurationComplete:false,grantedCount:1,commonMissing:[],features:{}}};
 const handler=input=>{if(input.action==='platform.admin.idle')return {active:true};if(input.action==='platform.application.bootstrap')return changed?{status:401,error:{code:'PORTAL_IDLE_REQUIRED',message:'合成閒置設定已更新'}}:{application:application('a'),tenant,features,profile:{displayName:'Owner'}};};
 const configured=await mount({business:'merchant-a',handler,includeIdle:true,idleMinutes:3});try{const begin=configured.calls.find(b=>b.action==='platform.admin.idle').portalIdle;assert.equal(begin.operation,'begin');assert.equal(configured.calls.find(b=>b.action==='platform.application.bootstrap').portalIdle.key,begin.key);}finally{configured.close();}
 const blank=await mount({business:'merchant-a',handler,includeIdle:true,idleMinutes:null});try{assert.equal(blank.calls.some(b=>b.action==='platform.admin.idle'),false);blank.d.querySelector('#merchantLineForm [name="channelAccessToken"]').value='synthetic secret';changed=true;blank.d.getElementById('refreshApplication').click();await settle();
  assert.equal(blank.d.getElementById('merchantWorkspace').hidden,true);assert.ok([...blank.d.querySelectorAll('#merchantLineForm input')].every(x=>x.value===''));assert.ok(blank.d.getElementById('memberIdleView'));assert.equal(blank.d.querySelector('#memberIdleView button'),null);
  const count=blank.calls.length;blank.w.dispatchEvent(new blank.w.Event('online'));await settle();assert.equal(blank.calls.length,count);
 }finally{blank.close();}
 const rootScope=await mount({merchant:false,includeIdle:true,idleMinutes:3});try{assert.equal(rootScope.calls.some(b=>b.action==='platform.admin.idle'||b.portalIdle),false);}finally{rootScope.close();}
});


// A delayed begin can settle after the merchant selector has already moved on.
for(const next of ['', 'merchant-b','merchant-a'])test('AC-IDLE-FLP-ADMIN-RACE: deferred begin after '+(next||'deselection')+' cannot affect current workspace',async()=>{
 const shops=[application('a'),application('b')];let release,blocked=true;
 const h=await mount({q:qualification(),applications:shops,includeIdle:true,handler(input){
  if(input.action==='platform.business.public')return {portalIdlePolicy:{admin:input.business==='merchant-a'?1:3}};
  if(input.action==='platform.admin.idle'){
   if(input.business==='merchant-a'&&blocked){blocked=false;return new Promise(resolve=>{release=resolve;});}
   return {active:true};
  }
  if(input.action==='platform.application.bootstrap')return {tenant:shops.find(s=>s.slug===input.business).tenant,application:{status:'approved'}};
 }});
 try{
  const selector=h.d.querySelector('#merchantSharedBusinessSelect');
  const select=value=>{selector.value=value;selector.dispatchEvent(new h.w.Event('change',{bubbles:true}));};
  select('merchant-a');await settle();assert.ok(release);
  if(next==='merchant-a'){select('merchant-b');await settle();}
  select(next);await settle();
  const expectedMarker=next?h.w.MemberSurfaceIdle.activeAdminMarker(next)?.key:undefined;
  if(next)assert.ok(expectedMarker,'current selection has its own claimed marker');
  const before=h.calls.filter(x=>x.action==='platform.application.bootstrap').length;
  release({active:true});await settle();
  assert.equal(h.calls.filter(x=>x.action==='platform.application.bootstrap').length,before,'stale begin must not bootstrap old selection');
  assert.equal(selector.value,next);
  assert.equal(h.d.getElementById('memberIdleView'),null);
  if(next)assert.equal(h.w.MemberSurfaceIdle.activeAdminMarker(next)?.key,expectedMarker);
  // Advance only the stale A deadline. The currently selected B must not be
  // logged out; for reselecting A, don't expire the legitimate current timer.
  if(next!=='merchant-a'){
   const localNow=h.w.Date.now();h.w.Date.now=()=>localNow+61_000;
   h.w.dispatchEvent(new h.w.Event('focus'));await settle();
   assert.equal(selector.value,next);
   assert.equal(h.d.getElementById('memberIdleView'),null);
  }
 }finally{release?.({active:true});await settle();h.close();}
});

test('AC-IDLE-FLP-ADMIN-RACE: a late idle rejection cannot lock the newly selected merchant',async()=>{
 const shops=[application('a'),application('b')];let release;
 const h=await mount({q:qualification(),applications:shops,includeIdle:true,handler(input){
  if(input.action==='platform.business.public')return {portalIdlePolicy:{admin:3}};
  if(input.action==='platform.admin.idle'){
   if(input.business==='merchant-a')return new Promise(resolve=>{release=resolve;});
   return {active:true};
  }
  if(input.action==='platform.application.bootstrap')return {tenant:shops.find(s=>s.slug===input.business).tenant,application:{status:'approved'}};
 }});
 try{
  const selector=h.d.querySelector('#merchantSharedBusinessSelect');
  const select=value=>{selector.value=value;selector.dispatchEvent(new h.w.Event('change',{bubbles:true}));};
  select('merchant-a');await settle();assert.ok(release);
  select('merchant-b');await settle();
  const marker=h.w.MemberSurfaceIdle.activeAdminMarker('merchant-b')?.key;assert.ok(marker);
  release({status:401,error:{code:'PORTAL_IDLE_EXPIRED',message:'late expired A'}});
  await settle();
  assert.equal(selector.value,'merchant-b');
  assert.equal(h.w.MemberSurfaceIdle.activeAdminMarker('merchant-b')?.key,marker);
  assert.equal(h.d.getElementById('memberIdleView'),null);
  assert.equal(h.d.getElementById('qualificationWorkspace').hidden,false);
 }finally{release?.({active:true});await settle();h.close();}
});

async function mountDeskSettings(virtualConsole,minutes){
 const load=name=>fs.readFileSync(path.join(root,name),'utf8');
 const dom=new JSDOM(load('admin/frontdesk-settings/index.html'),{
  virtualConsole,url:'https://fixture.test/admin/frontdesk-settings/?business=shop-a',runScripts:'outside-only',pretendToBeVisual:true
 });
 const w=dom.window,d=w.document,business='shop-a';
 w.AbortSignal.timeout=AbortSignal.timeout;
 w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=>'fixture-operator'};
 w.BusinessContext={slug:business};
 w.MemberSystem={
  loadConfig:async()=>({business,supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
   adminLiffId:'2010999999-desk',supabasePublishableKey:'fixture',portalIdlePolicyVersion:2,portalIdleMinutes:minutes}),
  validateConfig(){},initializeLine:async liffId=>w.liff.init({liffId})
 };
 w.FrontdeskSettings={clear(){},mount(){},refresh:async()=>{}};
 const data={application:{status:'approved'},tenant:{slug:business,status:'active',features:{booking:true,frontdesk:true},onboarding:{adminReady:true},name:'Synthetic'}};
 w.fetch=async(url,opt)=>Response.json({ok:true,data:JSON.parse(opt.body).action==='platform.admin.idle'?{active:true}:data});
 w.eval(load('member-surface-idle.js'));
 w.eval(load('admin/frontdesk-settings/frontdesk-settings-page.js'));await settle();
 assert.equal(d.getElementById('frontdeskPageContent').hidden,false,d.getElementById('frontdeskPageStatus').textContent);
 return {w,d,close:()=>w.close()};
}

for(const role of ['merchant','settings','root'])for(const mode of ['expired','valid','no-policy','online','away']){
 test('AC442-ADMIN: cached return '+role+' '+mode,async()=>{
  const virtualConsole=new (require('jsdom').VirtualConsole)(),nav=[];
  virtualConsole.on('jsdomError',e=>nav.push(e.message));
  const minutes=mode==='no-policy'?null:3;
  const expired=role!=='root'&&minutes!==null&&mode!=='valid';
  const h=role==='settings'?await mountDeskSettings(virtualConsole,minutes):await mount({
   virtualConsole,merchant:role!=='root',business:role==='merchant'?'merchant-a':'',
   includeIdle:role!=='root',idleMinutes:minutes,handler(input){
    if(input.action==='platform.admin.idle')return {active:true};
    if(input.action==='platform.application.bootstrap')return {application:application('a'),tenant:application('a').tenant,features,profile:{displayName:'Owner'}};
   }
  });
  const {w,d}=h;
  try{
   if(role==='merchant')assert.equal(h.calls.some(b=>b.action==='platform.admin.idle'),minutes!==null);
   const fetch=w.fetch,init=w.liff.init;
   let online=mode==='online',hidden=true,attempts=0,signins=0;
   w.fetch=async(...args)=>{if(!online){attempts++;throw TypeError('offline');}return fetch(...args);};
   w.liff.init=async(...args)=>{signins++;return init(...args);};
   Object.defineProperty(w.navigator,'onLine',{get:()=>online});
   Object.defineProperty(d,'hidden',{get:()=>hidden});
   Object.defineProperty(d,'visibilityState',{get:()=>hidden?'hidden':'visible'});
   d.dispatchEvent(new w.Event('visibilitychange'));
   w.dispatchEvent(new w.PageTransitionEvent('pagehide',{persisted:true}));
   if(!online)w.dispatchEvent(new w.Event('offline'));
   const now=w.Date.now();w.Date.now=()=>now+(mode==='valid'?1:181000);
   hidden=false;d.dispatchEvent(new w.Event('visibilitychange'));
   w.dispatchEvent(new w.PageTransitionEvent('pageshow',{persisted:true}));
   await settle();assert.equal(attempts,0,'no offline requests');
   if(!online){
    assert.equal(nav.length+signins,0,'do not navigate offline');
    if(mode==='away')w.dispatchEvent(new w.Event('blur'));
    online=true;w.dispatchEvent(new w.Event('online'));await settle();
    if(mode==='away'){
     assert.equal(nav.length+signins,0,'wait for foreground');
     w.dispatchEvent(new w.Event('focus'));await settle();
    }
   }
   // JSDOM reports a navigation request without actually reloading the page.
   assert.ok(nav.every(message=>/navigation/i.test(message)),JSON.stringify(nav));
   assert.equal(nav.length,Number(expired||role==='settings'),'one reload owned by the idle lock or settings');
   assert.equal(signins,Number(!expired&&role!=='settings'),'no parallel SDK login');
   if(role==='root')assert.ok(h.calls.every(b=>!b.portalIdle&&b.action!=='platform.admin.idle'));
  }finally{h.close();}
 });
}

const removalButton=h=>[...h.d.querySelectorAll('article button')].find(button=>button.textContent==='移除申請');
for(const merchant of [true,false])test('AC473-006 '+(merchant?'owner':'reviewer')+': lost response requires explicit retry with the same payload and no extra writes',async()=>{
 const action=merchant?'platform.merchant-application.remove':'platform.root.merchant-application.remove';
 let failed=false;
 const h=await mount({merchant,q:qualification(),applications:[application('a','rejected'),application('b')],handler(input){
  if(input.action!==action)return;
  if(!failed){failed=true;return{throw:true};}
  return{removed:true,id:'a',version:4};
 }});
 try{
  const writes=()=>h.calls.filter(call=>call.action===action);
  removalButton(h).click();await settle();assert.equal(writes().length,1);
  removalButton(h).click();await settle();assert.equal(writes().length,2);
  assert.deepEqual(writes()[1],writes()[0]);assert.equal(writes()[0].applicationId,'a');assert.equal(writes()[0].slug,'merchant-a');
  assert.equal(h.d.querySelector('[data-application-id="a"]'),null);
  assert.ok(h.d.querySelector('[data-application-id="b"]'));
  assert.equal(h.calls.some(call=>['platform.qualification.remove','platform.root.merchant.remove'].includes(call.action)),false);
 }finally{h.close();}
});

test('AC473-007: a stale owner refresh cannot restore a removal, reconnect closes only a stale correction',async()=>{
 let release,reads=0;
 const apps=[application('a','rejected'),application('b'),application('c','rejected')];
 const h=await mount({q:qualification(),applications:apps,handler(input){
  if(input.action==='platform.merchant.list'&&++reads===2)return new Promise(resolve=>{release=()=>resolve({applications:apps});});
  if(input.action==='platform.merchant-application.remove')return{removed:true,id:'a',version:4};
 }});
 try{
  h.d.getElementById('refreshApplication').click();await settle();
  removalButton(h).click();await settle();release();await settle();
  assert.equal(h.d.querySelector('[data-application-id="a"]'),null);
  h.d.querySelector('[data-application-id="c"] [data-resubmit-merchant]').click();
  const dialog=h.d.getElementById('merchantApplicationDialog');
  assert.equal(dialog.open,true);
  h.setApplications([application('b')]);
  h.w.dispatchEvent(new h.w.Event('online'));await settle();
  assert.equal(dialog.open,false);assert.equal(h.d.querySelector('[data-application-id="c"]'),null);
  assert.ok(h.d.querySelector('[data-application-id="b"] [data-manage-merchant]'));
  assert.equal(h.calls.some(call=>call.action==='platform.merchant.submit'),false);
 }finally{h.close();}
});

for(const outcome of ['remove-404','resubmit-404','remove-409','remove-uncertain'])
test('AC473-009: '+outcome+' waits for the older account read and reconciles exactly once',async()=>{
 const rejected=application('a','rejected'),sibling=application('b'),before=[rejected,sibling];
 const resubmitting=outcome==='resubmit-404',changed=outcome==='remove-409';
 const action=resubmitting?'platform.merchant.submit':'platform.merchant-application.remove';
 let reads=0,release;
 const h=await mount({q:qualification(),applications:before,handler(input){
  if(input.action==='platform.merchant.list'&&++reads===2)return new Promise(resolve=>{release=()=>resolve({applications:before});});
  if(input.action===action){
   if(outcome==='remove-uncertain')return{throw:true};
   return changed?{status:409,error:{code:'PLATFORM_CONFLICT',message:'申請已更新'}}:
    {status:404,error:{code:'PLATFORM_APPLICATION_NOT_FOUND',message:'找不到申請'}};
  }
 }});
 try{
  if(resubmitting)h.d.querySelector('[data-resubmit-merchant]').click();
  h.d.getElementById('refreshApplication').click();await settle();
  h.setApplications(changed?[application('a','pending',{version:4}),sibling]:[sibling]);
  if(resubmitting)submit(h,'merchantApplicationForm');else removalButton(h).click();
  await settle();assert.equal(reads,2,'no overlapping reads');
  release();await settle();
  assert.equal(reads,3,'one fresh list after the stale read');
  assert.equal(h.calls.filter(input=>input.action===action).length,1);
  assert.equal(h.d.getElementById('merchantApplicationDialog').open,false);
  assert.equal(h.d.querySelector('#myMerchantList [data-application-id="a"]'),null);
  assert.equal(Boolean(h.d.querySelector('#pendingMerchantList [data-application-id="a"]')),changed);
  assert.ok(h.d.querySelector('[data-application-id="b"] [data-manage-merchant]'));
  assert.equal(removalButton(h),undefined);
 }finally{h.close();}
});

test('AC473-010: a late read cannot hide a new application submitted after a removal',async()=>{
 const sibling=application('b');
 let reads=0,release;
 const h=await mount({q:qualification(),applications:[application('a','rejected'),sibling],handler(input){
  if(input.action==='platform.merchant.list'&&++reads===2)return new Promise(resolve=>{release=()=>resolve({applications:[sibling]});});
  if(input.action==='platform.merchant-application.remove')return{removed:true,id:'a',version:4};
  if(input.action==='platform.merchant.submit')return{application:application('new','pending',{businessName:input.businessName,version:1})};
 }});
 try{
  removalButton(h).click();await settle();
  h.d.getElementById('newMerchantApplication').click();
  h.d.getElementById('merchantApplicationForm').elements.namedItem('businessName').value='商家 a';
  h.d.getElementById('refreshApplication').click();await settle();
  submit(h,'merchantApplicationForm');await settle();
  const pending=h.d.querySelector('#pendingMerchantList [data-application-id="new"]');
  assert.ok(pending);release();await settle();
  assert.equal(h.d.querySelector('#pendingMerchantList [data-application-id="new"]'),pending);
  assert.ok(h.d.querySelector('[data-application-id="b"] [data-manage-merchant]'));
  assert.equal(h.d.querySelector('[data-application-id="a"]'),null);
  assert.equal(reads,2,'successful writes do not need a new read');
 }finally{h.close();}
});

for(const interrupted of ['revoked','reconnected'])
test('AC473-011: '+interrupted+' during conflict recovery keeps the current account authoritative',async()=>{
 const before=[application('a','rejected'),application('b')];
 let release,reads=0;
 const h=await mount({q:qualification(),applications:before,handler(input){
  if(input.action==='platform.merchant.list'&&++reads===2)return new Promise(resolve=>{release=resolve;});
  if(input.action==='platform.merchant.submit')return{status:404,error:{code:'PLATFORM_APPLICATION_NOT_FOUND',message:'找不到申請'}};
 }});
 try{
  h.d.querySelector('[data-resubmit-merchant]').click();
  if(interrupted==='revoked'){h.d.getElementById('refreshApplication').click();await settle();}
  submit(h,'merchantApplicationForm');await settle();
  if(interrupted==='revoked'){
   release({status:403,error:{code:'PLATFORM_QUALIFICATION_REQUIRED',message:'管理員資格已停用'}});await settle();
   assert.equal(reads,2);
   assert.equal(h.d.getElementById('myMerchantsWorkspace').hidden,true);
   assert.equal(h.d.querySelectorAll('[data-application-id]').length,0);
   assert.equal(h.d.getElementById('merchantApplicationStatus').textContent,'');
  }else{
   h.setApplications([before[1]]);
   h.w.dispatchEvent(new h.w.Event('offline'));h.w.dispatchEvent(new h.w.Event('online'));
   release({applications:before});await settle();
   assert.equal(reads,3);
   assert.equal(removalButton(h),undefined);
   assert.ok(h.d.querySelector('[data-application-id="b"] [data-manage-merchant]'));
   assert.equal(h.d.getElementById('newMerchantApplication').disabled,false);
  }
  assert.equal(h.d.getElementById('merchantApplicationDialog').open,false);
  assert.equal(h.calls.filter(input=>input.action==='platform.merchant.submit').length,1);
 }finally{h.close();}
});

test('AC452-08: original owner and co-manager use an explicit independent technician parameter grant',async()=>{
 const key='booking.technician-parameters';
 const tenantFeatures={booking:true,technician:true};
 const owner='U'+'1'.repeat(32),other='U'+'2'.repeat(32);
 const tenant={id:'00000000-0000-4000-8000-000000000452',name:'技師參數測試商家',slug:'technician-settings',
  ownerLineUserId:owner,status:'active',version:4,expired:false,line:{},moduleLine:{},features:tenantFeatures,
  onboarding:{adminReady:false,configurationComplete:false}};
 const item={tenantId:tenant.id,tenantFeatures,lineUserId:other,displayName:'共同管理員',
  status:'active',version:1,featureGrants:{booking:true},actionGrants:['booking.roster']};
 const h=await mount({merchant:false,handler(input){
   if(input.action==='platform.bootstrap')return {tenants:[tenant],applications:[],features,profile:{displayName:'Root'}};
   if(input.action==='platform.root.merchant-operator.list')return {operators:[item]};
   if(input.action==='platform.root.merchant-owner-permissions.get')
    return {grants:{tenantId:tenant.id,tenantFeatures,ownerLineUserId:owner,version:0,featureGrants:null,actionGrants:null}};
 }});
 try{
  h.d.querySelector('[data-merchant-operator-open]').click();await settle();
  const ownerCard=h.d.querySelector('[data-merchant-owner-line-user-id]');
  const opened=new Promise(done=>ownerCard.addEventListener('toggle',done,{once:true}));
  ownerCard.querySelector('summary').click();await opened;await settle();
  const otherCard=h.d.querySelector('[data-operator-line-user-id]');
  const option=(card,value)=>card.querySelector('input[value="'+value+'"]');
  for (const card of [ownerCard,otherCard]){
   const field=option(card,key),roster=option(card,'booking.roster');
   assert.ok(field,'each operator has a dedicated booking parameter grant');
   assert.equal(field.checked,false);
   assert.equal(field.parentElement.textContent,'編輯技師預約參數');
   assert.equal(field.closest('.merchant-operator-detail-group').querySelector('.merchant-operator-detail-name').firstChild.textContent,'技師');
   assert.equal(roster.checked,card===otherCard);
   field.click();assert.equal(field.checked,true);
   assert.equal(roster.checked,card===otherCard);
   assert.equal(option(card===ownerCard?otherCard:ownerCard,key).checked,false);
   field.click();assert.equal(field.checked,false);
  }
  assert.ok(!h.calls.some(input=>input.action.endsWith('.save')||input.action.endsWith('.review')));
 }finally{h.w.close();}
});

test('AC452-05/06/07/09: root merchant entry preserves legacy values and separates roster and parameter payloads',async()=>{
 const business='shift-merchant',technicianId='00000000-0000-4000-8000-000000000452';
 const shifts=[{startTime:'19:00',endTime:'03:00'},{startTime:'19:00',endTime:'23:00'}];
 const quotas=[{date:'2027-02-03',startTime:'10:00',endTime:'17:00',maxPeople:1}];
 const policy={enabled:true,restrictWindows:false,maxMonths:1,windows:[],quotas,shiftQuotas:[]};
 const schedule={workStartTime:'19:00',workEndTime:'03:00',earlyBookingMinutes:30,bookingBufferMinutes:10,maxEndOverrunMinutes:0};
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(new Date());
 const after=days=>new Date(Date.parse(today+'T00:00:00Z')+days*86400000).toISOString().slice(0,10);
 const projection={business,technicianId,version:'a'.repeat(64),schedule,
   vacations:[{id:'retained',startDate:after(733),endDate:after(733)}],canEditParameters:true,
   canGrantTemporaryEdit:true,temporaryEditOpen:false,temporaryEditVersion:7};
 const h=await mount({merchant:false,rootMerchant:business,handler(input){
  if(input.action==='platform.root.merchant-entry.settings.get')
   return {business,surface:'admin',readOnly:false,name:'測試商家',features:{booking:true,technician:true},settingsVersion:1,technicianLeave:{version:4,shifts,policy}};
  if(input.action.endsWith('technician-leave.save'))return {business,version:5,policy:input.policy,shifts};
  if(input.action.endsWith('technician-schedule.list'))return {business,technicians:[{id:technicianId,name:'技師甲',active:true}]};
  if(input.action.endsWith('technician-schedule.get'))return projection;
  if(input.action.endsWith('technician-schedule.vacation.grant')){
   projection.version='b'.repeat(64);projection.temporaryEditOpen=true;projection.vacationHorizon=after(731);return projection;
  }
  if(input.action.endsWith('technician-schedule.parameters.save')){
   for(const key of ['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes'])schedule[key]=input[key];
   projection.version='c'.repeat(64);return projection;
  }
  if(input.action.endsWith('technician-schedule.schedule.save'))return projection;
 }});
 try{
  const el=id=>h.d.getElementById(id),sent=end=>h.calls.find(input=>input.action.endsWith(end));
  const fire=control=>control.dispatchEvent(new h.w.Event('change',{bubbles:true}));
  assert.equal(el('rootMerchantTechnicianLeaveForm').hidden,false,el('platformStatus').textContent);
  assert.match(el('rootLeaveLegacy').textContent,/2027-02-03/);
  el('rootLeaveAddQuota').click();
  const editor=el('rootLeaveQuotas');
  assert.equal(editor.querySelector('select').selectedOptions[0].textContent,'19:00–隔日 03:00');
  const shift=editor.querySelector('select'),caption=editor.querySelector('legend');
  assert.match(caption.textContent,/19:00–隔日 03:00/);
  shift.value='19:00|23:00';fire(shift);
  assert.match(caption.textContent,/19:00–23:00/);
  assert.doesNotMatch(caption.textContent,/隔日/);
  shift.value='19:00|03:00';fire(shift);
  assert.match(caption.textContent,/19:00–隔日 03:00/);
  assert.equal(editor.querySelector('[type=date]'),null);
  editor.querySelector('[type=number]').value='0';
  submit(h,'rootMerchantTechnicianLeaveForm');await settle();
  const rule=sent('technician-leave.save');
  assert.equal(rule.business,business);assert.equal(rule.expectedVersion,4);
  assert.deepEqual(rule.policy.quotas,quotas);
  assert.deepEqual(rule.policy.shiftQuotas,[{...shifts[0],maxPeople:0}]);
  assert.match(el('rootLeaveSaved').textContent,/最多 0 人/);
  el('rootMerchantTechnicianScheduleList').click();await settle();
  const pick=el('rootMerchantTechnicianScheduleId');pick.value=technicianId;fire(pick);await settle();
  const grant=el('rootMerchantGrantVacation'),params=el('rootMerchantTechnicianParametersForm');
  assert.equal(params.hidden,false);
  assert.equal(params.elements.earlyBookingMinutes.value,'30');
  assert.equal(el('rootMerchantTechnicianScheduleForm').elements.earlyBookingMinutes,undefined);
  const day=iso=>{
    const month=el('rootMerchantTechnicianVacationForm').elements.month;
    month.value=iso.slice(0,7);fire(month);
    return el('rootMerchantTechnicianVacationDays').querySelector('[aria-label="'+iso+' 休假"]');
  };
  assert.equal(day(after(730)).disabled,false);
  assert.equal(day(after(731)).disabled,true);
  grant.click();grant.click();await settle();
  assert.equal(day(after(731)).disabled,false);
  assert.equal(day(after(732)).disabled,true);
  const retained=day(after(733));
  assert.equal(retained.disabled,false);
  retained.click();assert.equal(retained.getAttribute('aria-pressed'),'false');
  retained.click();assert.equal(retained.getAttribute('aria-pressed'),'true');
  assert.equal(grant.disabled,true);assert.equal(grant.textContent,'已開放臨時改假');
  assert.equal(sent('technician-schedule.vacation.grant').temporaryEditVersion,7);
  assert.equal(h.calls.filter(c=>c.action.endsWith('.grant')).length,1);
  params.elements.allowEarly.click();
  assert.equal(params.elements.earlyBookingMinutes.disabled,true);
  params.elements.bookingBufferMinutes.value='0';params.elements.maxEndOverrunMinutes.value='180';
  submit(h,params.id);await settle();
  const change=sent('technician-schedule.parameters.save');
  assert.equal(change.expectedVersion,'b'.repeat(64));assert.equal(change.technicianId,technicianId);
  assert.equal(change.earlyBookingMinutes,0);assert.equal(change.bookingBufferMinutes,0);
  assert.equal(change.maxEndOverrunMinutes,180);assert.ok(!('workStartTime'in change));
  submit(h,'rootMerchantTechnicianScheduleForm');await settle();
  const hours=sent('technician-schedule.schedule.save');
  assert.equal(hours.expectedVersion,'c'.repeat(64));assert.equal(hours.workStartTime,'19:00');
  assert.ok(!('earlyBookingMinutes'in hours));assert.ok(!('bookingBufferMinutes'in hours));
 }finally{h.w.close();}
});

test('AC452-05: legacy root policy accepts a month change before the shift catalog is available',async()=>{
 const business='shift-merchant',policy={enabled:true,restrictWindows:false,windows:[],maxMonths:1,quotas:[]};
 const h=await mount({merchant:false,rootMerchant:business,handler(input){
  if(input.action==='platform.root.merchant-entry.settings.get')
   return {business,surface:'admin',readOnly:false,name:'測試商家',features:{booking:true,technician:true},settingsVersion:1,technicianLeave:{version:3,policy}};
  if(input.action.endsWith('technician-leave.save'))return {business,version:4,policy:input.policy};
 }});
 try{
  const form=h.d.getElementById('rootMerchantTechnicianLeaveForm');
  assert.equal(h.d.getElementById('rootLeaveAddQuota').disabled,true);
  form.elements.maxMonths.value='2';
  submit(h,form.id);await settle();
  const sent=h.calls.find(item=>item.action.endsWith('technician-leave.save'));
  assert.deepEqual(sent.policy,{...policy,maxMonths:2});
  assert.match(h.d.getElementById('rootLeaveSaved').textContent,/2 個月後的月底/);
 }finally{h.close();}
});

test('AC452-09: root preserves a merchant buffer unless an explicit override is selected',async()=>{
 const business='shift-merchant',technicianId='00000000-0000-4000-8000-000000000452';
 const policy={enabled:false,restrictWindows:false,maxMonths:null,windows:[],quotas:[]};
 const schedule={workStartTime:'10:00',workEndTime:'19:00',earlyBookingMinutes:20,bookingBufferMinutes:15,maxEndOverrunMinutes:30};
 const state={business,technicianId,version:'a'.repeat(64),schedule,vacations:[],canEditParameters:true,inheritsBookingBuffer:true};
 const writes=[];
 const h=await mount({merchant:false,rootMerchant:business,handler(input){
  if(input.action==='platform.root.merchant-entry.settings.get')
   return {business,surface:'admin',readOnly:false,name:'測試商家',features:{booking:true,technician:true},settingsVersion:1,technicianLeave:{version:4,policy}};
  if(input.action.endsWith('technician-schedule.list'))return {business,technicians:[{id:technicianId,name:'技師甲',active:true}]};
  if(input.action.endsWith('technician-schedule.get'))return state;
  if(input.action.endsWith('technician-schedule.parameters.save')){
   writes.push(input);state.version=(writes.length===1?'b':'c').repeat(64);
   if('bookingBufferMinutes'in input)state.inheritsBookingBuffer=false;
   for(const key of ['earlyBookingMinutes','bookingBufferMinutes','maxEndOverrunMinutes'])if(key in input)schedule[key]=input[key];
   return state;
  }
 }});
 try{
  const el=id=>h.d.getElementById(id);
  el('rootMerchantTechnicianScheduleList').click();await settle();
  const pick=el('rootMerchantTechnicianScheduleId');pick.value=technicianId;
  pick.dispatchEvent(new h.w.Event('change',{bubbles:true}));await settle();
  const form=el('rootMerchantTechnicianParametersForm'),buffer=form.elements.bookingBufferMinutes;
  const toggle=form.elements.inheritBuffer;
  assert.equal(toggle.checked,true);assert.equal(buffer.disabled,true);
  assert.match(toggle.closest('label').textContent,/沿用商家預約緩衝設定（目前 15 分鐘）/);
  form.elements.maxEndOverrunMinutes.value='45';submit(h,form.id);await settle();
  assert.equal(writes[0].maxEndOverrunMinutes,45);
  assert.ok(!('bookingBufferMinutes'in writes[0]));
  assert.equal(toggle.checked,true);assert.equal(buffer.disabled,true);
  toggle.click();assert.equal(buffer.disabled,false);buffer.value='0';
  submit(h,form.id);await settle();
  assert.equal(writes[1].bookingBufferMinutes,0);assert.equal(writes[1].expectedVersion,'b'.repeat(64));
  assert.equal(toggle.closest('label').hidden,true);assert.equal(buffer.disabled,false);
  assert.equal(writes.length,2);
 }finally{h.close();}
});
