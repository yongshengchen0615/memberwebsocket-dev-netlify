const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

const file=fs.readFileSync(path.resolve(__dirname,'../admin/fixed-ticket-admin.js'),'utf8');
const start=file.indexOf('  function fixedTicketsGranted()');
const end=file.indexOf('  function renderFixedList()',start);
assert.ok(start>0&&end>start,'fixed-ticket feature gate and request implementation must exist');
const functions=file.slice(start,end);

function fixture(initialGrant=false) {
  let granted=initialGrant,rendered=0;
  const calls=[],messages=[];
  const sandbox={
    Response,Error,JSON,String,Array,
    window:{
      BusinessWorkspace:{allows(feature){assert.equal(feature,'events');return granted;}},
      BusinessContext:{slug:'merchant-a'},
    },
    templates:[{fixedTicketId:'STALE'}],
    selectedFixedTicketId:'STALE',selectedUpdatedAt:'OLD',
    loadTemplatesPromise:null,
    async loadConfig(){return {supabaseUrl:'https://test.supabase.co',supabasePublishableKey:'public-test',business:'merchant-a'};},
    async waitForAdminIdToken(){return 'synthetic-approved-token';},
    async fetch(url,options) {
      calls.push({url,options,body:JSON.parse(options.body)});
      return Response.json({ok:true,data:{templates:[{fixedTicketId:'FT-1'}]}});
    },
    renderFixedList(){rendered++;},
    showMessage(message){messages.push(message);},
  };
  const context=vm.createContext(sandbox);
  vm.runInContext(functions+'\n;globalThis.fixedTicketFixture={request,loadTemplates};',context);
  return {
    request:context.fixedTicketFixture.request,
    loadTemplates:context.fixedTicketFixture.loadTemplates,
    calls,messages,context,
    get rendered(){return rendered;},
    setGranted(value){granted=value;},
    get selected(){return vm.runInContext('selectedFixedTicketId',context);},
    get templates(){return vm.runInContext('templates',context);},
  };
}

test('AC-FT-403-001: disabled merchant events never fetch fixed tickets on automatic refresh or action',async()=>{
  const f=fixture(false);
  await f.loadTemplates();
  assert.equal(f.calls.length,0);
  assert.equal(f.rendered,1);
  assert.equal(f.templates.length,0);
  assert.equal(f.selected,'');
  await assert.rejects(f.request('admin.fixed-tickets.run'),error=>error.code==='FEATURE_DISABLED');
  assert.equal(f.calls.length,0,'client must not make unauthorized requests');
});

test('AC-FT-403-002: granted fixed-ticket requests bind the selected merchant and preserve ownership',async()=>{
  const f=fixture(true);
  await f.loadTemplates();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].body.action,'admin.fixed-tickets.list');
  assert.equal(f.calls[0].body.business,'merchant-a');
  assert.equal(f.calls[0].body.idToken,'synthetic-approved-token');
  assert.equal(f.templates[0].fixedTicketId,'FT-1');
  await f.request('admin.fixed-tickets.list',{business:'merchant-b'});
  assert.equal(f.calls[1].body.business,'merchant-a','caller payload must not override the active tenant');
});

test('AC-FT-403-003: after feature revocation clear stale fixed templates and deny new calls',async()=>{
  const f=fixture(true);
  await f.loadTemplates();
  f.setGranted(false);
  await f.loadTemplates();
  assert.equal(f.calls.length,1);
  assert.equal(f.templates.length,0);
  await assert.rejects(f.request('admin.fixed-tickets.save',{template:{}}),error=>error.code==='FEATURE_DISABLED');
  assert.equal(f.calls.length,1);
});

test('AC-FT-403-004: revoked grant during an in-flight response cannot repopulate ticket UI',async()=>{
  const f=fixture(true);
  let release;
  f.context.fetch=async(_url,options)=>{f.calls.push({body:JSON.parse(options.body)});return new Promise(resolve=>{release=resolve;});};
  const pending=f.loadTemplates();
  for(let n=0;n<10&&!release;n++)await Promise.resolve();
  assert.equal(typeof release,'function','the protected request must have reached fetch');
  f.setGranted(false);
  release(Response.json({ok:true,data:{templates:[{fixedTicketId:'CROSS-STATE'}]}}));
  await pending;
  assert.equal(f.templates.length,0,'stale success must not repopulate UI after grant revocation');
});

test('AC-FT-403-005: grant lifecycle is wired to the real admin bootstrap event',()=>{
  assert.match(file,/window\.addEventListener\('member-admin:features-updated'/);
  assert.match(file,/if \(!fixedTicketsGranted\(\)\) clearFixedTemplates\(\)/);
  assert.match(file,/async function loadTemplates\(\) \{\s*if \(!fixedTicketsGranted\(\)\)/);
});
