const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const source=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');
const startPosition=source.lastIndexOf('  async function start() {');
const endPosition=source.lastIndexOf('  void start();');
assert.ok(startPosition>0&&endPosition>startPosition,'platform must retain a named async start function');
const featureSelection=source.split('\n').filter(line=>/^  const visibleFeature(?:Keys|Entries)=/.test(line)).join('\n');
const startExpression=featureSelection+'\n('+source.slice(startPosition,endPosition).trim()+')';

function entry({merchantEntry, inClient=false, returned=false, rejected=false, loggedIn=true, idToken='synthetic-line-id-token',version=1,business='',configuredLiff,globalLiffId='2010791619-testAdmin',platformLiffId='2012065297-testPlatform',rootMerchantSurface=null,rootWorkbenchSurface=null,rootWorkbenchSlug=null,rootWorkbenchPrepare=false,rootWorkbenchFeaturePreparation=false}={}) {
  const calls=[];
  const status={textContent:''};
  const featureFields={append(){}};
  const elements={platformStatus:status,featureFields};
  let idTokenValue=idToken;
  const window={
    liff:{
      async init({liffId}){calls.push(['init',liffId]);},
      isLoggedIn(){return loggedIn;},
      isInClient(){return inClient;},
      getIDToken(){calls.push(['token']);return idTokenValue;},
      login(){calls.push(['login']);},
      logout(){calls.push(['logout']);loggedIn=false;}
    },
    MemberSystem:{validateConfig(){calls.push(['config']);}},
    sessionStorage:{getItem(){return null;},setItem(){},removeItem(){calls.push(['clear-attempt']);}},
    location:{href:'https://preview.example.test/admin/'},
    crypto:require('node:crypto').webcrypto
  };
  if(configuredLiff)window.BusinessContext={configure:async config=>{calls.push(['configure-business']);return{...config,adminLiffId:configuredLiff};}};
  const context={
    window,URL,AbortSignal,Promise,Date,setTimeout,clearTimeout,
    fetch:async url=>{calls.push(['fetch-config',url]);return{ok:true,json:async()=>({merchantApprovalVersion:version,adminLiffId:'2010791619-testAdmin',platformLiffId})};},
    merchantEntry, rootMerchantSurface, rootWorkbenchSurface, rootWorkbenchSlug, rootWorkbenchPrepare, rootWorkbenchFeaturePreparation, rootBrowseReady:false, rejectedLoginReturn:rejected, refreshTimer:null,
    state:{config:null,idToken:'',features:{}},
    isV2:()=>version===2,isAccount:()=>false,selectedBusiness:business,
    el:id=>elements[id]||status,
    consumeLoginReturn:()=>returned,
    showLoginGate:msg=>calls.push(['gate',msg]),
    markAutomaticLoginAttempt:()=>{calls.push(['attempt']);return true;},
    freshLineLogin:()=>calls.push(['fresh-login']),
    request:async action=>{calls.push(['request',action]);return action==='platform.admin-login.public'?{adminLiffId:globalLiffId,version:1}:{profile:{displayName:'測試管理員'},application:{status:'pending'}};},
    renderMine:()=>calls.push(['render-merchant']),
    clearLoginGate:()=>calls.push(['authorized-ui']),
    openRootMerchantEntry:async()=>{calls.push(['root-single-merchant']);},
    openNativeMerchant:async(surface,shop,options)=>{calls.push(['native-handoff',surface,shop,options.replace,options.prepareTechnicians,options.prepareFeatures]);},
    startQualificationSync:()=>calls.push(['qualification-sync']),
    refresh:async()=>{calls.push(['refresh-root']);return {profile:{displayName:'測試總管理員'},features:{}};},
    refreshMerchantOperatorReview:async()=>{calls.push(['refresh-operators']);},
    loadRootDesk:async()=>{calls.push(['load-root-desk']);},
    loadGlobalLogin:async()=>{calls.push(['load-global']);},
    refreshMine:()=>{},
    setInterval:()=>1,clearInterval:()=>{},
    document:{createElement:()=>({append(){}}),createTextNode:()=>({}),querySelector:()=>null}
  };
  const start=vm.runInNewContext(startExpression,context);
  return {calls,context,run:start};
}
const names=e=>e.calls.map(([name])=>name);

test('AC-121-01: general admin cannot use existing external LINE session without fresh return',async()=>{
  const e=entry({merchantEntry:true});
  await e.run();
  assert.ok(names(e).includes('fresh-login'),'must initiate LINE login on each external entry');
  assert.ok(!e.calls.some(([name,action])=>name==='request'&&action==='platform.application.bootstrap'),'old session cannot call merchant bootstrap');
  assert.ok(!names(e).includes('authorized-ui'),'old session cannot reveal merchant data');
});
test('AC-121-02: external merchant with genuine callback is still verified by server',async()=>{
  const e=entry({merchantEntry:true,returned:true});
  await e.run();
  assert.deepEqual(e.calls.filter(([name])=>name==='request').map(([,action])=>action),['platform.admin-login.public','platform.application.bootstrap']);
  assert.ok(names(e).includes('authorized-ui'));
  assert.ok(!names(e).includes('fresh-login'));
});
test('AC-121-03: LINE in-app browser re-verifies merchant via LIFF and server, no unsupported login',async()=>{
  const e=entry({merchantEntry:true,inClient:true});
  await e.run();
  assert.ok(names(e).includes('request'));
  assert.ok(!names(e).includes('fresh-login'));
});
test('AC-121-04: LINE in-app browser re-verifies platform instead of logout-and-reload cycle',async()=>{
  const e=entry({merchantEntry:false,inClient:true});
  await e.run();
  assert.ok(names(e).includes('refresh-root'));
  assert.ok(!names(e).includes('fresh-login'));
});
test('AC-121-05: rejected external return cannot reuse old LIFF token',async()=>{
  const e=entry({merchantEntry:true,rejected:true});
  await e.run();
  assert.ok(names(e).includes('gate'));
  assert.ok(!e.calls.some(([name,action])=>name==='request'&&action==='platform.application.bootstrap'));
});
test('AC-121-06: failed ID-token retrieval fails closed before API',async()=>{
  const e=entry({merchantEntry:true,inClient:true,idToken:''});
  await e.run();
  assert.ok(names(e).includes('gate'));
  assert.ok(!e.calls.some(([name,action])=>name==='request'&&action==='platform.application.bootstrap'));
});
test('AC-MMA-LOGIN-001: selected LINE workspace initializes the server-selected merchant LIFF instead of the account LIFF',async()=>{
 const e=entry({merchantEntry:true,inClient:true,version:2,business:'merchant-a',configuredLiff:'2099999999-customAdmin'});
 await e.run();
 assert.ok(names(e).includes('configure-business'));
 assert.deepEqual(e.calls.filter(([name])=>name==='init').map(([,id])=>id),['2099999999-customAdmin']);
 assert.equal(e.calls.some(([name,action])=>name==='request'&&action==='platform.admin-login.public'),false,'scoped merchant must not depend on the unscoped default');
 assert.ok(names(e).includes('request'));assert.ok(names(e).includes('authorized-ui'));
});

test('AC-GLOBAL-LIFF-001: unscoped /admin/ uses the server-controlled LIFF',async()=>{
 const e=entry({merchantEntry:true,inClient:true,version:2,globalLiffId:'2012905119-globalNew'});
 await e.run();
 assert.deepEqual(e.calls.filter(([name])=>name==='init').map(([,id])=>id),['2012905119-globalNew']);
});
test('AC-GLOBAL-LIFF-002: unavailable default LIFF blocks LINE init',async()=>{
 const e=entry({merchantEntry:true,inClient:true,globalLiffId:'bad'});
 await e.run();
 assert.equal(names(e).includes('init'),false);
 assert.ok(names(e).includes('gate'));
});
test('AC-PLATFORM-LIFF-001: master uses the new configured root-admin LIFF ID from config folder',async()=>{
  const id='2011356226-uCfdWtVp';
  const e=entry({merchantEntry:false,inClient:true,platformLiffId:id});
  await e.run();
  assert.deepEqual(e.calls.filter(([name])=>name==='fetch-config').map(([,url])=>url),['../config/config.json']);
  assert.deepEqual(e.calls.filter(([name])=>name==='init').map(([,value])=>value),[id]);
  assert.ok(names(e).includes('refresh-root'),'authorization still occurs server-side');
  assert.ok(names(e).includes('refresh-operators'),'after root verification the operator status list loads');
  assert.ok(names(e).indexOf('load-root-desk')>names(e).indexOf('refresh-root'),'default frontdesk config loads only after root is authorized');
  assert.ok(!names(e).includes('gate'));
});

test('AC-PLATFORM-LIFF-002: malformed LIFF is blocked before init or privileged API',async()=>{
  const e=entry({merchantEntry:false,inClient:true,platformLiffId:'not-a-liff'});
  await e.run();
  assert.equal(names(e).includes('init'),false);
  assert.equal(names(e).includes('refresh-root'),false);
  assert.ok(e.calls.some(([name,message])=>name==='gate'&&message.includes('總管理員專用 LIFF')));
});


test('root merchant entry waits for platform verification and skips loading the full platform workspace',async()=>{
 const e=entry({merchantEntry:false,inClient:true,rootMerchantSurface:'frontdesk'});
 await e.run();
 assert.ok(names(e).includes('root-single-merchant'));
 assert.ok(!names(e).includes('refresh-root'));
 const cold=entry({merchantEntry:false,rootMerchantSurface:'frontdesk'});
 await cold.run();
 assert.ok(names(cold).includes('fresh-login'));
 assert.ok(!names(cold).includes('root-single-merchant'));
});

test('native merchant deep link requests the chosen surface only after fresh platform identity',async()=>{
 const target={merchantEntry:false,rootWorkbenchSurface:'frontdesk',rootWorkbenchSlug:'merchant-a'};
 const verified=entry({...target,inClient:true});
 await verified.run();
 assert.deepEqual(verified.calls.filter(([name])=>name==='native-handoff'),[['native-handoff','frontdesk','merchant-a',true,false,false]]);
 assert.ok(names(verified).indexOf('token')<names(verified).indexOf('native-handoff'));
 assert.ok(!names(verified).includes('refresh-root'));
 const cold=entry(target);
 await cold.run();
 assert.ok(names(cold).includes('fresh-login'));
 assert.ok(!names(cold).includes('native-handoff'));
});

test('technician preparation uses the same verified root handoff with an explicit view',async()=>{
 const target={merchantEntry:false,rootWorkbenchSurface:'admin',rootWorkbenchSlug:'merchant-a',rootWorkbenchPrepare:true};
 const verified=entry({...target,inClient:true});
 await verified.run();
 assert.deepEqual(verified.calls.filter(([name])=>name==='native-handoff'),[['native-handoff','admin','merchant-a',true,true,false]]);
 assert.ok(names(verified).indexOf('token')<names(verified).indexOf('native-handoff'));
});

test('disabled feature preparation passes its view only after fresh platform identity',async()=>{
 const target={merchantEntry:false,rootWorkbenchSurface:'admin',rootWorkbenchSlug:'merchant-a',rootWorkbenchFeaturePreparation:true};
 const verified=entry({...target,inClient:true});
 await verified.run();
 assert.deepEqual(verified.calls.filter(([name])=>name==='native-handoff'),[['native-handoff','admin','merchant-a',true,false,true]]);
 assert.ok(names(verified).indexOf('token')<names(verified).indexOf('native-handoff'));
 const cold=entry(target);
 await cold.run();
 assert.ok(!names(cold).includes('native-handoff'));
});
