const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname,'..','admin',file),'utf8');
for(const [filename,feature,requestName] of [
  ['pointcard-redemption-limit.js','points','extensionRequest'],
  ['event-ticket-redemption-limit.js','events','request']
]) {
  const source=read(filename);
  const start=source.indexOf('  function featureGranted()');
  const end=source.indexOf('  function limitText(',start);
  const loadStart=source.indexOf('  async function loadSetting()');
  const loadEnd=source.indexOf('  async function boot()',loadStart);
  assert.ok(start>=0&&end>start&&loadStart>=0&&loadEnd>loadStart,filename+' needs feature gating');
  const snippet=source.slice(start,end)+'\n'+source.slice(loadStart,loadEnd);
  function fixture(initialGrant) {
    let granted=initialGrant,fetches=0;
    const payloads=[],changes=[],input={value:'1'};
    const sandbox={
      state:{config:{supabaseUrl:'https://fixture.supabase.co',supabasePublishableKey:'public-fixture',business:'tenant-a'},
             idToken:'synthetic-admin-token',updatedAt:'v1',savedLimit:3,loading:null,saving:false},
      window:{BusinessWorkspace:{allows(key){assert.equal(key,feature);return granted;}},
              BusinessContext:{slug:'tenant-a'}},
      document:{getElementById(id){return id===(feature==='points'?'globalMaxTicketsPerRedemption':'eventMaxTicketsPerDay')?input:null;}},
      fetch:async(url,options)=>{fetches++;payloads.push(JSON.parse(options.body));return Response.json({ok:true,data:{updatedAt:'v2',maxTicketsPerDay:5,maxTicketsPerRedemption:5}});},
      Response,JSON,Error,Number,String,
      render(){changes.push('render');},
      showMessage(){},
    };
    const context=vm.createContext(sandbox);
    vm.runInContext(snippet+'\n;globalThis.exposed={'+requestName+',loadSetting}',context);
    return {context,request:context.exposed[requestName],load:context.exposed.loadSetting,
      get requests(){return fetches;},get payloads(){return payloads;},get current(){return context.state.savedLimit;},
      get updated(){return context.state.updatedAt;},setGrant(v){granted=v;},
      setResponseFactory(fn){context.fetch=fn;},
    };
  }
  test('AC-OPT-403: '+feature+' disabled feature blocks background and direct requests',async()=>{
    const f=fixture(false);
    await f.load();
    assert.equal(f.requests,0);
    assert.equal(f.current,null);
    await assert.rejects(f.request('admin.settings.save',{value:1}),e=>e.code==='FEATURE_DISABLED');
    assert.equal(f.requests,0);
  });
  test('AC-OPT-403: '+feature+' allowed feature requests explicit selected tenant',async()=>{
    const f=fixture(true);
    await f.load();
    assert.equal(f.requests,1);
    assert.equal(f.current,5);
    assert.equal(f.payloads[0].business,'tenant-a');
    assert.equal(f.payloads[0].operation,'admin.settings.get');
    await f.request('admin.settings.get',{business:'tenant-b'});
    assert.equal(f.payloads[1].business,'tenant-a');
  });
  test('AC-OPT-403: '+feature+' in-flight grant revocation ignores stale response',async()=>{
    const f=fixture(true);
    let resolver;
    f.setResponseFactory(async (_url,options)=>new Promise(resolve=>{resolver=resolve;}));
    const loading=f.load();
    for(let i=0;i<10&&!resolver;i++)await Promise.resolve();
    assert.equal(typeof resolver,'function');
    f.setGrant(false);
    resolver(Response.json({ok:true,data:{updatedAt:'v3',maxTicketsPerRedemption:7,maxTicketsPerDay:7}}));
    await loading;
    assert.equal(f.current,null);
    assert.equal(f.updated,'');
  });
  test('AC-OPT-403: '+feature+' bootstrap rechecks grants after feature changes',()=>{
    assert.match(source,/window.addEventListener\('member-admin:features-updated', refresh\)/);
    assert.match(source,/async function loadSetting\(\) \{\s*if \(!featureGranted\(\)\)/);
  });
}
const booking=read('booking-resources.js');
test('AC-OPT-403: booking resources never auto-load when booking feature denied',()=>{
  assert.match(booking,/function bookingGranted\(\)/);
  assert.match(booking,/if \(bookingGranted\(\)\) await refresh\(false\)/);
  assert.match(booking,/async function refresh\(showFeedback\) \{\s*if \(!bookingGranted\(\)\)/);
  assert.match(booking,/async function request\(action, payload = \{\}, write = false\) \{\s*if \(!bookingGranted\(\)\)/);
  assert.match(booking,/member-admin:features-updated/);
  assert.match(booking,/\{ business: String\(window.BusinessContext\?\.slug \|\| state.config.business\) \}/);
});
