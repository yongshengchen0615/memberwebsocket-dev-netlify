const test=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const script=fs.readFileSync(path.resolve(__dirname,'../../admin/business-line-settings.js'),'utf8');
function assertNoDiagnostics(document){
 assert.equal(document.querySelectorAll('[data-line-webhook]').length,0,'diagnostic panels must be removed');
 for(const label of ['Webhook 連線診斷','讀取 Webhook 狀態','檢查 LINE 連線','複製 Webhook URL']){
  assert.equal(document.body.textContent.includes(label),false,'obsolete diagnostic UI: '+label);
 }
}
test('AC-601: approved LINE settings have no Webhook diagnostic controls or automatic check requests',async()=>{
 const dom=new JSDOM('<nav id="businessLineFeatureNav"></nav><div id="businessLineFeatureContent"></div>',{url:'https://fixture.test/admin/?business=synthetic',runScripts:'outside-only'}),w=dom.window,calls=[];
 try{
  w.AbortSignal=AbortSignal;w.MemberAdminSession={get:()=>({config:{business:'synthetic',supabaseFunctionUrl:'https://fixture.test/functions/v1/api'},idToken:'synthetic'})};
  w.fetch=async(_url,options)=>{const action=JSON.parse(options.body).action;calls.push(action);return{ok:true,json:async()=>({ok:true,data:{owner:true,permissions:{memberLineSettings:true},tenant:{slug:'synthetic',status:'active',version:1,features:{booking:true},line:{},moduleLine:{}}}})};};
  w.eval(script);await w.BusinessLineSettings.apply({features:{booking:true}});
  assertNoDiagnostics(w.document);
  const form=w.document.querySelector('#businessLine-booking');assert.ok(form,'booking LIFF form must remain');
  form.elements.bookingLiffId.value='2010787602-synthetic';form.elements.bookingLiffId.dispatchEvent(new w.Event('input',{bubbles:true}));
  assertNoDiagnostics(w.document);
  assert.deepEqual(calls,['platform.settings.access']);
  assert.equal(calls.some(action=>action.startsWith('platform.webhook.')),false,'frontend must not call removed diagnostic actions');
 }finally{w.close();}
});
test('AC-602: real platform handler and SQL keep merchant LINE configuration available without diagnostic UI',async()=>{
 const h=await require('./fixtures/line-webhook-http.cjs').setup();let dom;
 try{
  dom=new JSDOM('<nav id="businessLineFeatureNav"></nav><div id="businessLineFeatureContent"></div>',{url:'https://allowed.test/admin/?business='+h.tenant.slug,runScripts:'outside-only'});const w=dom.window,calls=[];
  w.AbortSignal=AbortSignal;w.MemberAdminSession={get:()=>({config:{business:h.tenant.slug,supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api'},idToken:'manager'})};
  w.fetch=(url,options)=>{calls.push(JSON.parse(options.body).action);return h.handler(new Request(url,{...options,headers:{...options.headers,Origin:'https://allowed.test'}}));};
  w.eval(script);await w.BusinessLineSettings.apply({features:{booking:true}});
  assertNoDiagnostics(w.document);
  assert.ok(w.document.querySelector('#businessLine-booking'),'LINE entry must remain');
  assert.equal(w.document.querySelector('#businessLineSharedForm'),null,'root-only shared administrator Login must not render');
  assert.ok(w.document.querySelector('#notification-booking-member'),'member notification settings must remain');
  assert.equal(h.provider.length,0,'rendering LINE settings must not contact the LINE provider');
  assert.deepEqual(calls,['platform.settings.access']);
  assert.equal(calls.some(action=>action.startsWith('platform.webhook.')),false);
 }finally{dom?.window.close();await h.db.close();}
});
