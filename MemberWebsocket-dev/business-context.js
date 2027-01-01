(() => {
 'use strict';
 const params=new URLSearchParams(window.location.search);
 const entry=window.location.pathname.split('/')[1];
 const surface=({member:'membership',points:'points',event:'events',calendar:'calendar',booking:'booking'})[entry];
 // Admin OAuth callbacks also lose URL parameters. Scope recovery to this tab
 // and a real LINE callback; an ordinary unscoped admin visit remains pinned.
 const scopeKey=surface||entry==='admin'?'merchant-liff-scope:'+entry:null;
 let slug=params.get('business')||'';
 let legacyAdminLogin=params.get('legacyAdminLogin')==='1';
 if(params.get('liff.state')){
  try{
   const state=new URL(params.get('liff.state'),window.location.origin);
   if(!slug)slug=state.searchParams.get('business')||'';
   if(state.searchParams.get('legacyAdminLogin')==='1')legacyAdminLogin=true;
  }catch{}
 }
 // Only a recent OAuth callback in this tab may restore the merchant and the
 // explicit pinned-recovery choice. Never turn a normal /admin/ visit into
 // another merchant's login using stale session storage.
 if(!slug&&scopeKey&&(params.has('liff.state')||(params.has('code')&&params.has('state')))){
  try{
   const saved=JSON.parse(window.sessionStorage?.getItem(scopeKey)||'null');
   const age=Date.now()-saved?.savedAt;
   if(saved?.surface===entry&&age>=0&&age<10*60*1000){
    slug=saved.business||'';
    if(entry==='admin'&&saved.legacyAdminLogin===true)legacyAdminLogin=true;
   }
  }catch{}
 }
 if(slug&&!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(slug))throw Error('商家入口格式不正確。');
 if(slug&&scopeKey){try{window.sessionStorage?.setItem(scopeKey,JSON.stringify({business:slug,surface:entry,savedAt:Date.now(),...(entry==='admin'?{legacyAdminLogin}:{})}));}catch{}}
 const original=window.fetch.bind(window);
 const memberSurface=({member:'membership',points:'points',event:'events',calendar:'calendar',booking:'booking'})[location.pathname.split('/')[1]];
 let grants=null,businessGeneration=0,pageBrand=null,eventHold=null;
 let windowHold=null;
 const configs=new Set();
 const originalAdminLiff=new WeakMap();
 const pendingPublic=new Map();
 const publicStates=new Map();
 function applySiteVersionVisibility(value){
  if(!surface)return;
  const root=document.documentElement;
  if(value==='hidden'||value==='pending')root?.setAttribute?.('data-site-build-visibility',value);
  else root?.removeAttribute?.('data-site-build-visibility');
 }
 if(surface&&slug)applySiteVersionVisibility('pending');
 const allows=feature=>!slug||!memberSurface||grants?.[feature]===true;
 const allowsBenefit=kind=>allows(({points:'points',event:'events',calendar:'calendar'})[kind]);
 // Include the root itself: a newly inserted link or control has no matching
 // descendants, but must receive the same rules as an existing page element.
 function matching(root,selector){
  const nodes=Array.from(root.querySelectorAll(selector));
  if(root.matches?.(selector))nodes.unshift(root);
  return nodes;
 }
 function gate(root=document){
  if(!slug||!memberSurface||!root.querySelectorAll)return;
  const setAllowed=(node,allowed)=>{
   if(node.dataset.memberAllowed!==String(allowed))node.dataset.memberAllowed=String(allowed);
   if(node.inert!==!allowed)node.inert=!allowed;
  };
  const mark=(selector,features,any=false)=>matching(root,selector).forEach(node=>{
   const allowed=(any?features.some(allows):features.every(allows));
   setAllowed(node,allowed);
  });
  mark('#memberView,#pointsView,#eventView,#calendarView,#bookingView',[memberSurface]);
  mark('[role="dialog"]',[memberSurface]);
  if(memberSurface==='membership')mark('#profileSetupView,#termsRenewView',['membership']);
  mark('#membershipProgress',['membership']);
  mark('#friendsPanel,#bookingFriendsModal',['membership']);
  mark('#bookingBenefits',['points','events','calendar'],true);
  mark('#bookingAccessibleTickets,#bookingAccessibleTicketsStatus,#bookingAccessibleTicketHeading,#bookingAccessibleTicketHelp,#bookingTicketRedemptionHint,#snapshotTicketFields,.booking-confirm-benefits',['points','events'],true);
  for(const [kind,feature]of Object.entries({points:'points',event:'events',calendar:'calendar'})){
   mark(`[data-benefit-kind="${kind}"],[data-kind="${kind}"],[data-snapshot-kind="${kind}"]`,[feature]);
  }
  mark('.service-type-reward,.group-service-reward',['points']);
  for(const node of matching(root,'[data-member-requires]'))setAllowed(node,node.dataset.memberRequires.split(' ').every(allows));
  for(const node of matching(root,'[data-member-any]'))setAllowed(node,node.dataset.memberAny.split(' ').some(allows));
  for(const node of matching(root,'a[href]')){
   try{const u=new URL(node.href,location.href),feature=({member:'membership',points:'points',event:'events',calendar:'calendar',booking:'booking'})[u.pathname.split('/')[1]];
    if(u.origin===location.origin&&feature&&u.searchParams.get('business')===slug)setAllowed(node,allows(feature));
   }catch{}
  }
 }
 function applyFeatures(features,invalidate=false){
  if(!memberSurface)return;
  const next=Object.fromEntries(['membership','points','events','calendar','booking'].map(key=>[key,features?.[key]===true]));
  if(invalidate||(memberSurface==='membership'&&grants?.membership&&!next.membership)){
   // A later regrant must not share an in-flight read with the old editor.
   businessGeneration++;
   publicStates.clear();
  }
  const changed=JSON.stringify(next)!==JSON.stringify(grants);grants=next;
  for(const config of configs)config.grantedFeatures={...next};
  if(memberSurface&&slug&&document.createElement&&!document.getElementById('memberFeatureGateStyle')){
   const style=document.createElement('link');style.id='memberFeatureGateStyle';style.rel='stylesheet';
   style.href=new URL('../business-context.css?v=member-grants-20261107-1',location.href).href;document.head.append(style);
  }
  if(changed)gate();
  if(changed&&memberSurface&&typeof window.dispatchEvent==='function')window.dispatchEvent(new CustomEvent('business:features-changed',{detail:{features:{...next}}}));
 }
 // A signed denial affects every member surface for this merchant. In-flight
 // reads cannot restore it, even if the next revision is unchanged.
 function suspendWindow(config){
  if(windowHold||!memberSurface||!slug||config?.business!==slug||!configs.has(config))return;
  windowHold=config;
  if(memberSurface==='events')eventHold={config,authorized:false};
  applyFeatures({},true);
  if(document.body&&document.createElement){
   const status=document.createElement('p');
   status.id='businessWindowStatus';status.className='state-view';status.setAttribute('role','alert');
   status.textContent='此商家尚未到使用開始時間。開始後將重新確認使用資格。';
   document.body.prepend(status);
  }
 }
 function clearWindowStatus(){
  if(!windowHold)return;
  windowHold=null;
  document.getElementById?.('businessWindowStatus')?.remove();
 }
 function suspendMember(config){
  if(memberSurface!=='membership'||!slug||config?.business!==slug||!configs.has(config))return;
  applyFeatures({...grants,membership:false});
 }
 function suspendEvent(config){
  if(memberSurface!=='events'||!slug||config?.business!==slug||!configs.has(config))return;
  // Reject reads started before the signed denial, including public lookups.
  businessGeneration++;
  publicStates.clear();
  eventHold={config,authorized:false};
  applyFeatures({...grants,events:false});
 }
 function confirmEventBootstrap(config){
  if(!eventHold?.authorized||eventHold.config!==config||config.business!==slug)return;
  eventHold=null;
  applyFeatures({...grants,events:true});
 }
 const pageLabel=()=>({member:'會員卡',points:'集點卡',event:'票卷',calendar:'活動日曆',booking:'預約'})[location.pathname.split('/')[1]];
 function applyPageBrand(brand,root=document){
  if(root===document){if(pageBrand===brand)return;pageBrand=brand;}
  for(const node of root.querySelectorAll?matching(root,'[data-tenant-brand]'):[]){
   const suffix=node.dataset?.tenantBrand;
   const text=brand+' / '+suffix;
   if(suffix&&node.textContent!==text)node.textContent=text;
  }
 }
 function resetPageTitle(){
  const page=pageLabel();
  if(page){const title='會員系統｜'+page;if(document.title!==title)document.title=title;applyPageBrand('會員系統');}
 }
 function updatePageTitle(config){
  const page=pageLabel();
  if(!page)return;
  const brand=String(config.brandName||'會員系統').trim().slice(0,60)||'會員系統';
  const title=brand+'｜'+page;
  if(document.title!==title)document.title=title;
  applyPageBrand(brand);
 }
 function readEmbeddedConfig(){
  const script=document.getElementById('memberwebsocket-public-config');
  if(script?.tagName!=='SCRIPT'||script.type!=='application/json')return null;
  try{
   const config=JSON.parse(script.textContent);
   const required=[config?.supabaseUrl,config?.supabaseFunctionUrl,config?.supabasePublishableKey];
   if(!required.every(value=>typeof value==='string'&&value.trim())
    ||config.supabaseFunctionUrl!==config.supabaseUrl+'/functions/v1/api')return null;
   return config;
  }catch{return null;}
 }
 function readPublic(config,refresh,requestedFeature=memberSurface,timeoutMs=15000){
  const requestedSlug=slug,generation=businessGeneration;
  const url=new URL(config.supabaseFunctionUrl);url.pathname=url.pathname.replace(/\/api\/?$/,'/platform-api');
  const scope=JSON.stringify([url.href,config.supabasePublishableKey,requestedSlug,generation]);
  const key=JSON.stringify([scope,refresh,requestedFeature]);
  if(pendingPublic.has(key))return pendingPublic.get(key);
  if(!publicStates.has(scope))publicStates.set(scope,{sequence:0,latestSequence:0,latest:null});
  const state=publicStates.get(scope),sequence=++state.sequence;
  const startup=(entry==='admin'||Boolean(surface))&&!refresh&&requestedFeature===memberSurface;
  const lookup=async()=>{
   const controller=new AbortController();
   // timer-policy: deadline; reason=bound each public lookup including body reads; cleanup=finally; test=business_context_connection.test.js
   const timer=window.setTimeout(()=>controller.abort(),timeoutMs);
   try{
    const response=await original(url.href,{method:'POST',headers:{'Content-Type':'application/json',apikey:config.supabasePublishableKey},body:JSON.stringify({action:'platform.business.public',business:requestedSlug,...(!refresh&&requestedFeature?{feature:requestedFeature}:{})}),cache:'no-store',signal:controller.signal});
    const body=await response.json();
    return {response,body,sequence,requestedSlug,generation,state};
   }catch(error){
    const timeout=controller.signal.aborted || error?.name==='AbortError' || error?.name==='TimeoutError';
    if(timeout)throw Object.assign(Error('等候商家設定逾時，請重新整理後再試。'),{code:'BUSINESS_LOOKUP_TIMEOUT'});
    if(error?.name==='TypeError')throw Object.assign(Error('商家設定連線中斷，請確認網路後重新整理。'),{code:'BUSINESS_LOOKUP_NETWORK'});
    throw Object.assign(Error('無法讀取商家設定，請稍後重新整理。'),{code:'BUSINESS_LOOKUP_INVALID'});
   }finally{window.clearTimeout(timer);}
  };
  const pending=Promise.resolve().then(async()=>{
   try{return await lookup();}
   catch(error){
    // Only this unauthenticated, read-only discovery may retry. A genuine
    // denial remains a response envelope and never takes the retry path.
    if(!startup||!['BUSINESS_LOOKUP_TIMEOUT','BUSINESS_LOOKUP_NETWORK'].includes(error.code))throw error;
    if(requestedSlug!==slug||generation!==businessGeneration)throw Error('商家入口已變更。');
    return lookup();
   }
  }).finally(()=>{if(pendingPublic.get(key)===pending)pendingPublic.delete(key);});
  pendingPublic.set(key,pending);
  return pending;
 }
 // Shared /admin/ authentication is controlled by the database singleton.
 // Never fall back to the bundled adminLiffId after its Login Channel rotates.
 async function readDefaultAdminLogin(config){
  const url=new URL(config.supabaseFunctionUrl);
  if(!url.pathname.endsWith('/api'))throw Error('平台登入設定網址不正確。');
  url.pathname=url.pathname.slice(0,-4)+'/platform-api';
  const controller=new AbortController();
  // timer-policy: deadline; reason=bound unauthenticated LIFF bootstrap including JSON body; cleanup=finally; test=business_context_global_admin_login.test.js
  const timer=window.setTimeout(()=>controller.abort(),15000);
  try{
   const response=await original(url.href,{method:'POST',headers:{
    'Content-Type':'application/json',apikey:config.supabasePublishableKey
   },body:JSON.stringify({action:'platform.admin-login.public'}),cache:'no-store',signal:controller.signal});
   const payload=await response.json();
   const login=payload?.data, id=login?.adminLiffId;
   if(!response.ok||payload?.ok!==true||typeof id!=='string'
     ||!(/^\d{10}-[A-Za-z0-9_-]+$/).test(id)
     ||!Number.isSafeInteger(login?.version)||login.version<1)
    throw Error('共用管理端 LIFF 設定無效。');
   return id;
  }catch{
   throw Object.assign(Error('無法確認共用管理端 LIFF 登入設定，請稍後重新開啟。'),{code:'GLOBAL_ADMIN_LOGIN_UNAVAILABLE'});
  }finally{window.clearTimeout(timer);}
 }
 async function configure(config,refresh=false){
  if(!originalAdminLiff.has(config))originalAdminLiff.set(config,config.adminLiffId);
  if(!slug){
   config.portalIdleMinutes=null;config.portalIdlePolicyVersion=undefined;
   if(!refresh){
    if(entry==='admin'){
     config.adminLiffId='';
     config.adminLiffId=await readDefaultAdminLogin(config);
    }else config.adminLiffId=originalAdminLiff.get(config);
   }
   updatePageTitle({brandName:'會員系統'});return config;
  }
  if(!refresh&&!grants)resetPageTitle();
  const {response,body,sequence,requestedSlug,generation,state}=await readPublic(config,refresh);
  if(!response.ok||body?.ok!==true){
   if(refresh&&response.status===403&&body?.error?.code==='TENANT_NOT_STARTED'&&
      requestedSlug===slug&&generation===businessGeneration&&sequence>=state.latestSequence)suspendWindow(config);
   throw Object.assign(Error(body?.error?.message||'無法取得商家設定。'),{code:body?.error?.code||'BUSINESS_UNAVAILABLE'});
  }
  if(body.data?.business!==requestedSlug)throw Error('商家設定不一致。');
  if(requestedSlug!==slug||generation!==businessGeneration)throw Error('商家入口已變更。');
  if(windowHold&&(!refresh||windowHold!==config))throw Error('商家入口已變更。');
  if(sequence>state.latestSequence){state.latestSequence=sequence;state.latest=body.data;}
  // A pending or failed refresh must not invalidate a valid startup response.
  // Once newer grants arrive, older feature identity still uses its own body.
  const data=state.latest||body.data;
  configs.add(config);
  const idleRole=entry==='admin'?'admin':'member';
  config.portalIdleMinutes=data.portalIdlePolicy?.[idleRole]??null;
  config.portalIdlePolicyVersion=data.portalIdlePolicy?2:undefined;
  config.business=data.business;config.brandName=data.siteTitle||data.name;config.grantedFeatures=data.features;config.membershipTierEnabled=data.entitlements?.membershipTierEnabled!==false;
  // Admin pages for a selected merchant use that merchant's server-provided
  // Login LIFF; account-level admin and Platform use their pinned identity.
  const legacy=legacyAdminLogin;
  const selectedChannel=data.line?.adminChannelId,selectedLiff=data.line?.adminLiffId;
  if(!refresh&&location.pathname.split('/')[1]==='admin'){
   // Reusing the same config must not retain an earlier merchant's identity.
   const independentlyConfigured=!legacy&&/^\d{5,30}$/.test(selectedChannel||'')
     && typeof selectedLiff==='string'
     && /^\d{5,30}-[A-Za-z0-9_-]+$/.test(selectedLiff)
     && selectedLiff.startsWith(selectedChannel+'-');
   config.adminLiffId='';
   const login=independentlyConfigured?selectedLiff:await readDefaultAdminLogin(config);
   if(requestedSlug!==slug||generation!==businessGeneration)throw Error('商家入口已變更。');
   config.adminLiffId=login;
  }
  if(!refresh)for(const key of ['memberLiffId','pointsLiffId','eventLiffId','calendarLiffId','bookingLiffId']){
   // Each user-facing feature continues to use its own merchant LIFF.
   // Grants may be newer than this module-specific response. Its LINE identity
   // must still come from the feature-scoped request, never an unscoped refresh.
   if(body.data.line?.[key])config[key]=body.data.line[key];
   else config[key]='';
  }
  updatePageTitle(config);
  applySiteVersionVisibility(data.clientVersionVisibility?.[surface]===false?'hidden':'visible');
  clearWindowStatus();
  if(eventHold){
   // Public discovery alone cannot restore a previously displayed wallet.
   eventHold.authorized=eventHold.config===config&&data.features?.events===true;
   applyFeatures({...data.features,events:false});
  }else applyFeatures(data.features);
  return config;
 }
 // A cross-LIFF return resolves exactly one public entry for this merchant,
 // without changing the membership page's active LINE ID or feature context.
 const memberReturnKeys=Object.freeze({booking:'bookingLiffId',points:'pointsLiffId',events:'eventLiffId',calendar:'calendarLiffId'});
 const joinReturnKey='member-join-return:v1';
 const joinEntries=Object.freeze({booking:'booking',points:'points',event:'events',calendar:'calendar'});
 function rememberMemberJoin(source,business){
  if(source!==entry||!Object.hasOwn(joinEntries,source)||!slug||business!==slug||!allows(joinEntries[source]))return;
  try{window.sessionStorage.setItem(joinReturnKey,JSON.stringify({entry:source,business,savedAt:Date.now()}));}catch{}
 }
 function readMemberJoin(config){
  if(entry!=='member'||!slug||config.business!==slug)return null;
  try{
   const saved=JSON.parse(window.sessionStorage.getItem(joinReturnKey)||'null');
   const age=Date.now()-saved?.savedAt;
   if(saved?.business===slug&&Object.hasOwn(joinEntries,saved.entry)&&allows(joinEntries[saved.entry])&&age>=0&&age<10*60*1000)
    return {entry:saved.entry,business:slug};
  }catch{}
  return null;
 }
 function clearMemberJoin(business){
  if(entry!=='member'||!slug||business!==slug)return;
  try{
   const pending=JSON.parse(window.sessionStorage.getItem(joinReturnKey)||'null');
   if(pending?.business===business)window.sessionStorage.removeItem(joinReturnKey);
  }catch{}
 }
 async function memberReturnLiff(config,feature){
  if(entry!=='member'||!slug||!configs.has(config)||config.business!==slug||
     !Object.hasOwn(memberReturnKeys,feature)||!allows(feature))return null;
  const {response,body,requestedSlug,generation}=await readPublic(config,false,feature,4000);
  if(requestedSlug!==slug||generation!==businessGeneration||config.business!==slug||!allows(feature))return null;
  if(!response.ok||body?.ok!==true||body.data?.business!==requestedSlug||body.data?.features?.[feature]!==true)return null;
  const line=body.data.line;
  const id=line?.[memberReturnKeys[feature]],channel=line?.memberChannelId;
  return typeof id==='string'&&/^\d{5,30}-[A-Za-z0-9_-]{1,75}$/.test(id)&&
    typeof channel==='string'&&/^\d{5,30}$/.test(channel)&&id.startsWith(channel+'-')?id:null;
 }
 window.BusinessContext=Object.freeze({readEmbeddedConfig,configure,rememberMemberJoin,readMemberJoin,clearMemberJoin,memberReturnLiff,suspendWindow,get awaitingStart(){return windowHold!==null;},suspendMember,suspendEvent,confirmEventBootstrap,refresh:config=>configure(config,true),allows,allowsBenefit,get slug(){return slug;},get generation(){return businessGeneration;},set(value){if(!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value))throw Error('Invalid business');clearWindowStatus();slug=value;businessGeneration++;grants=null;eventHold=null;publicStates.clear();configs.clear();resetPageTitle();applySiteVersionVisibility('pending');retain();}});
 window.fetch=function(input,init){
  if(slug&&init&&typeof init.body==='string'){
   try{
    const u=new URL(typeof input==='string'?input:input.url||input.href,window.location.href);
    if(/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\//.test(u.href)){
     const body=JSON.parse(init.body);
     if(body&&typeof body==='object'&&!Array.isArray(body)&&!/^platform\.(qualification|merchant)\./.test(String(body.action||''))){
      // Presence owns a captured tenant/session even after navigation switches.
      // Other operations continue to follow the currently selected business.
      const presence=/^user\.(?:member|pointcard|event|calendar|booking)\.presence\.(?:online|heartbeat|offline)$/.test(String(body.action||''));
      const business=presence&&/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(String(body.business||''))?body.business:slug;
      const marker=typeof body.idToken==='string'&&!body.portalIdle?(memberSurface?window.MemberSurfaceIdle?.activeMarker?.(business):entry==='admin'&&!String(body.action||'').startsWith('platform.root.')?window.MemberSurfaceIdle?.activeAdminMarker?.(business):undefined):undefined;
      init={...init,body:JSON.stringify({...body,business,...(marker?{portalIdle:marker}:{})})};
     }
    }
   }catch{}
  }
  return original(input,init);
 };
 function retain(root=document){if(!slug||(root!==document&&!document.documentElement.contains(root)))return;for(const a of matching(root,'a[href]')){
  if(a.dataset?.businessSwitch==='true')continue;
  try{const u=new URL(a.href,window.location.href);if(u.origin===location.origin&&/^\/(?:admin|member|points|event|calendar|booking)\//.test(u.pathname)&&!u.pathname.endsWith('workspace.html')){u.searchParams.set('business',slug);if(a.href!==u.href)a.href=u.href;}}catch{}
 }gate(root);if(pageBrand&&root!==document)applyPageBrand(pageBrand,root);}
 document.addEventListener('DOMContentLoaded',()=>retain());
 document.addEventListener('productized-admin-ready',()=>retain());
 if(typeof MutationObserver==='function')new MutationObserver(records=>{
  const roots=new Set();
  const addRoot=node=>{if(node.nodeType===1&&document.documentElement.contains(node))roots.add(node);};
  for(const record of records){
   // Event dialogs reuse anchors and remove/restore href as grants change.
   // URL writes are idempotent, so observing href settles after one repair.
   if(record.type==='attributes'&&record.target.matches('a[href]'))addRoot(record.target);
   for(const node of record.addedNodes)addRoot(node);
  }
  for(const root of roots){
   let ancestor=root.parentElement;
   while(ancestor&&!roots.has(ancestor))ancestor=ancestor.parentElement;
   if(!ancestor)retain(root);
  }
 }).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['href']});
})();
