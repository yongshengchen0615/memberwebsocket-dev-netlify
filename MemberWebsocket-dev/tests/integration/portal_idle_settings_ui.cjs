const {test}=require('node:test'),assert=require('node:assert/strict'),{JSDOM}=require('jsdom'),fs=require('node:fs'),path=require('node:path');
const base=path.resolve(__dirname,'../..');const flush=async()=>{for(let i=0;i<100;i++)await Promise.resolve();};
const empty={member:null,technician:null,admin:null,frontdesk:null,sharedFrontdesk:null};
const tenant={id:'10000000-0000-4000-8000-000000000001',name:'合成甲店',slug:'qa-a',ownerLineUserId:'U'+'a'.repeat(32),status:'active',version:1,features:{membership:true,booking:true},onboarding:{adminReady:true},line:{}};
function fixture(){const dom=new JSDOM(fs.readFileSync(path.join(base,'platform/index.html'),'utf8'),{url:'https://fixture.test/platform/?line_initial=1',runScripts:'outside-only',pretendToBeVisual:true}),w=dom.window,reads=[];let version=0,policy={...empty};
 w.MemberSystem={validateConfig(){}};w.AbortSignal.timeout=AbortSignal.timeout;w.liff={init:async()=>{},isInClient:()=>true,isLoggedIn:()=>true,getIDToken:()=> 'synthetic-root'};
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
 w.fetch=async(_url,init)=>{if(!init?.body)return{ok:true,json:async()=>({merchantApprovalVersion:2,platformLiffId:'2012065297-root',adminLiffId:'2010791619-admin',supabaseUrl:'https://fixture.supabase.co',supabaseFunctionUrl:'https://fixture.supabase.co/functions/v1/api',supabasePublishableKey:'fixture'})};const b=JSON.parse(init.body);reads.push(b);assert.equal(b.idToken,'synthetic-root');let data;
  if(b.action==='platform.bootstrap')data={tenants:[tenant],applications:[],features:{membership:'會員卡',booking:'預約'},profile:{displayName:'合成總管'}};
  else if(b.action==='platform.qualification.list')data={qualifications:[]};
  else if(b.action==='platform.root.portal-idle.get'){assert.equal(b.tenantId,tenant.id);data={version,policy};}
  else if(b.action==='platform.root.portal-idle.save'){assert.equal(b.tenantId,tenant.id);assert.equal(b.expectedVersion,version);policy={...b.policy};data={version:++version,policy};}
  else data={applications:[]};return{ok:true,status:200,json:async()=>({ok:true,data})};};
 return {w,reads,start:()=>{w.eval(fs.readFileSync(path.join(base,'platform/expiry-term.js'),'utf8'));w.eval(fs.readFileSync(path.join(base,'platform/app.js'),'utf8'));},close:()=>w.close()};}
test('AC-IDLE-FLP-UI-001: root can configure only five roles, with blank legacy defaults and merchant-specific save',async()=>{
 const h=fixture();try{h.start();await flush();const d=h.w.document;assert.equal(d.getElementById('platformWorkspace').hidden,false,d.getElementById('platformStatus').textContent);
  const button=[...d.querySelectorAll('#tenantList button')].find(b=>b.textContent==='設定閒置下線');assert.ok(button,'root tenant action');button.click();await flush();
  const dialog=d.getElementById('portalIdleDialog'),fields=[...dialog.querySelectorAll('[data-idle-role]')];assert.equal(dialog.open,true);assert.deepEqual(fields.map(x=>x.dataset.idleRole),Object.keys(empty));assert.ok(fields.every(x=>x.value===''));
  assert.match(dialog.textContent,/總管理員不受閒置下線限制/);fields[0].value='10';fields[3].value='7';
  dialog.querySelector('form').dispatchEvent(new h.w.Event('submit',{cancelable:true,bubbles:true}));await flush();
  const saves=h.reads.filter(b=>b.action==='platform.root.portal-idle.save');assert.equal(saves.length,1);assert.deepEqual(saves[0].policy,{...empty,member:10,frontdesk:7});assert.equal(dialog.open,false);
  button.click();await flush();assert.equal(d.querySelector('[data-idle-role="member"]').value,'10');assert.equal(d.querySelector('[data-idle-role="admin"]').value,'');
 }finally{h.close();}
});
