const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

// AC-GLOBAL-LIFF-009: the backend singleton, not deploy-time config, owns any
// shared /admin/ login. Merchant-owned LIFF remains independent.
const old='2010791619-vhevCvvD',rotated='2012905119-globalNew';
function harness(query='',options={}){
  const location=new URL('https://fixture.test/admin/'+query);
  const requests=[],timeouts=new Set(),backend=options.backend||{};
  const storage=new Map();
  const window={
    location,
    sessionStorage:{
      getItem:key=>storage.get(key)||null,
      setItem:(key,value)=>storage.set(key,String(value))
    },
    setTimeout(fn){const id={fn};timeouts.add(id);return id;},
    clearTimeout(id){timeouts.delete(id);},
    fetch:async(_url,init)=>{
      const payload=JSON.parse(init.body);requests.push(payload);
      if(payload.action==='platform.admin-login.public'){
        if(backend.rejectDefault)return {ok:false,json:async()=>({ok:false,error:{code:'LINE_CONFIG_UNAVAILABLE',message:'not available'}})};
        return {ok:true,json:async()=>({ok:true,data:{
          adminLiffId:backend.defaultLiffId===undefined?rotated:backend.defaultLiffId,
          version:backend.version===undefined?2:backend.version
        }})};
      }
      if(payload.action==='platform.business.public')return {ok:true,json:async()=>({ok:true,data:{
        business:payload.business,name:'Shop A',features:{membership:true},
        line:backend.line===undefined?{}:backend.line
      }})};
      throw Error('Unexpected action: '+payload.action);
    }
  };
  const document={documentElement:{},addEventListener(){},querySelectorAll(){return[]}};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../business-context.js'),'utf8'),{
    window,location,document,URL,URLSearchParams,AbortController
  });
  const config=()=>({adminLiffId:old,platformLiffId:'2012065297-root',
    supabaseUrl:'https://fixture.supabase.co',
    supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',
    supabasePublishableKey:'sb_publishable_fixture'});
  return {context:window.BusinessContext,requests,config,timeouts};
}

test('AC-GLOBAL-LIFF-009A unscoped admin ignores stale static LIFF and resolves the current singleton',async()=>{
  const h=harness(),cfg=h.config();
  await h.context.configure(cfg);
  assert.equal(cfg.adminLiffId,rotated);
  assert.deepEqual(h.requests.map(x=>x.action),['platform.admin-login.public']);
  assert.equal(h.timeouts.size,0);
});

test('AC-GLOBAL-LIFF-009B merchant with its own valid LIFF must not wait for global LIFF',async()=>{
  const own='2012222222-merchantOwn';
  const h=harness('?business=shop-a',{backend:{line:{adminChannelId:'2012222222',adminLiffId:own},rejectDefault:true}});
  const cfg=h.config();
  await h.context.configure(cfg);
  assert.equal(cfg.adminLiffId,own);
  assert.deepEqual(h.requests.map(x=>x.action),['platform.business.public']);
});

test('AC-GLOBAL-LIFF-009C merchant without independent LIFF falls back to current singleton, not static config',async()=>{
  const h=harness('?business=shop-a'),cfg=h.config();
  await h.context.configure(cfg);
  assert.equal(cfg.adminLiffId,rotated);
  assert.deepEqual(h.requests.map(x=>x.action),['platform.business.public','platform.admin-login.public']);
});

test('AC-GLOBAL-LIFF-009D explicit legacy admin recovery uses current singleton even if merchant LIFF exists',async()=>{
  const h=harness('?business=shop-a&legacyAdminLogin=1',{backend:{
    line:{adminChannelId:'2012222222',adminLiffId:'2012222222-merchantOwn'}
  }});
  const cfg=h.config();
  await h.context.configure(cfg);
  assert.equal(cfg.adminLiffId,rotated);
  assert.deepEqual(h.requests.map(x=>x.action),['platform.business.public','platform.admin-login.public']);
});

test('AC-GLOBAL-LIFF-009E global outage or invalid LIFF fails closed rather than signing in with old channel',async()=>{
  for(const backend of [{rejectDefault:true},{defaultLiffId:'invalid'},{defaultLiffId:old,version:0}]){
    const h=harness('?business=shop-a',{backend}),cfg=h.config();
    await assert.rejects(h.context.configure(cfg),/共用管理端|LIFF|登入設定|無法/);
    assert.notEqual(cfg.adminLiffId,rotated);
  }
});

test('AC-GLOBAL-LIFF-009F scoped merchant that requires shared login must fail closed on singleton outage',async()=>{
  const h=harness('?business=shop-a',{backend:{rejectDefault:true}}),cfg=h.config();
  await assert.rejects(h.context.configure(cfg),/共用管理端|LIFF|登入設定|無法/);
  assert.equal(h.requests.filter(x=>x.action==='platform.admin-login.public').length,1);
});
