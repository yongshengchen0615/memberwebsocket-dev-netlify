const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../platform/app.js'),'utf8');

// Exercise the real scoped dialog loader/opening functions, with only the
// transport and presentation isolated. An empty successful list is data, not
// a missing cache. Reopening another merchant must not start a global read
// which marks the enabled owner button busy and destroys its open editor.
function fixture(reply=async()=>({operators:[]})){
 const declaration=source.match(/    let busy=false,operators=\[\],.*?;\n/)[0];
 const start=source.indexOf('    async function refresh(force=false){',source.indexOf('function installMerchantOperatorReview()'));
 const end=source.indexOf("    close.addEventListener('click'",start);
 assert.ok(start>0&&end>start);
 const state={idToken:'root-a'},calls=[],settingsReads=[],renders=[];
 const panel={open:false,showModal(){this.open=true;}};
 const status={textContent:''},reload={disabled:false},filter={value:''},list={replaceChildren(){}};
 const request=async(action)=>{calls.push(action);return reply(action,state.idToken);};
 const h=new Function('state','request','panel','reload','feedback','merchantName','filter','list','renders','settingsReads',
  declaration+`let openMerchantOperatorReview;function updateTenantButtons(){}function clearSettingsForms(){}function render(){renders.push(selectedTenantId)}async function refreshSettingsGrants(tenantId){settingsReads.push(tenantId)}`+source.slice(start,end)+`return {refresh,open:openMerchantOperatorReview,selected:()=>selectedTenantId,busy:()=>busy,operatorCount:()=>operators.length};`)(state,request,panel,reload,status,{textContent:''},filter,list,renders,settingsReads);
 return {...h,state,panel,calls,settingsReads,renders};
}
test('UI-456 a successfully loaded empty administrator list does not block the owner editor when opening another merchant',async()=>{
 const h=fixture();await h.refresh();assert.equal(h.calls.length,1);
 h.open({id:'merchant-a',ownerLineUserId:'owner-a',name:'A'});
 assert.equal(h.busy(),false,'no unnecessary global refresh when no general administrators exist');
 assert.equal(h.calls.length,1);assert.deepEqual(h.settingsReads,['merchant-a']);
 h.panel.open=false;h.open({id:'merchant-b',ownerLineUserId:'owner-b',name:'B'});
 assert.equal(h.busy(),false);assert.equal(h.calls.length,1);assert.deepEqual(h.settingsReads,['merchant-a','merchant-b']);
});
test('UI-456 a new root login must not treat a previous account empty list as current authority',async()=>{
 const h=fixture();await h.refresh();h.state.idToken='root-b';
 h.open({id:'merchant-b',ownerLineUserId:'owner-b',name:'B'});
 assert.equal(h.calls.length,2,'new session must re-read the authorized list');
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.settingsReads,['merchant-b']);
});

// The delayed old-session result is not accepted as the new login's list.
test('UI-456 delayed old root operator result cannot mark a new login loaded',async()=>{
 let release;const h=fixture((_action,token)=>token==='root-a'?new Promise(resolve=>{release=resolve;}):Promise.resolve({operators:[]}));
 const read=h.refresh();h.state.idToken='root-b';release({operators:[{tenantId:'old-merchant'}]});await read;
 assert.equal(h.operatorCount(),0);
 h.open({id:'merchant-b',ownerLineUserId:'owner-b',name:'B'});
 assert.equal(h.calls.length,2);await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(h.settingsReads,['merchant-b']);
});

test('UI-456 opening the owner editor during an expired-login read resumes the new scoped load after that read finishes',async()=>{
 let release;const h=fixture((_action,token)=>token==='root-a'?new Promise(resolve=>{release=resolve;}):Promise.resolve({operators:[]}));
 const oldRead=h.refresh();h.state.idToken='root-b';
 h.open({id:'merchant-b',ownerLineUserId:'owner-b',name:'B'});
 assert.equal(h.calls.length,1,'do not overlap global operator reads');
 release({operators:[{tenantId:'old-merchant'}]});await oldRead;
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(h.calls.length,2);assert.equal(h.operatorCount(),0);
 assert.deepEqual(h.settingsReads,['merchant-b']);assert.equal(h.busy(),false);
});
