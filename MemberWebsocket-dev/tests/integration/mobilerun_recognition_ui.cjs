const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {JSDOM}=require('jsdom');
const source=fs.readFileSync(path.resolve(__dirname,'../../platform/mobilerun-settings.js'),'utf8');
const project={id:'shop-a',name:'甲',status:'active',expired:false,version:1,features:{booking:true}};
const initial={tenantId:project.id,revision:null,enabled:false,intervalMinutes:60,ready:false};
const version='90000000-0000-4000-8000-000000000009';
const advance=()=>new Promise(resolve=>setImmediate(resolve));
async function editor(t,changes={}){
  const {window:w}=new JSDOM('<dialog></dialog>',{runScripts:'outside-only'});
  t.after(()=>w.close());
  const panel=w.document.querySelector('dialog');
  panel.showModal=()=>{panel.open=true;};
  panel.close=()=>{panel.open=false;};
  const route={configured:true,mode:'dedicated',names:['甲櫃檯'],revision:'v1',epoch:'e1',testDispatchAvailable:true,
    activation:{state:'active',enabled:true},recognition:initial,...changes};
  const calls=[], responses=new Map();
  const request=async(action,body)=>{
    const name=action.replace('platform.root.mobilerun.','');
    calls.push([name,structuredClone(body)]);
    if(responses.has(name))return responses.get(name)(body);
    if(name==='settings.read')return structuredClone(route);
    if(name==='recognition.save')return {...body,revision:version,ready:false};
    if(name==='settings.saveEnabled'){
      Object.assign(route,{names:body.names,revision:'v2'});
      return structuredClone(route);
    }
    throw Error('Unexpected request');
  };
  w.eval(source);
  w.RootMobilerunSettings.open(panel,request,project);
  await advance();
  const find=s=>panel.querySelector(s);
  return {w,route,panel,calls,responses,find,
    save:()=>find('footer [type=submit]').click(),reload:()=>find('footer .secondary').click(),
    status:()=>find('footer [role=status]').textContent,
    enabled:find('.mobilerun-recognition input[type=checkbox]'),interval:find('.mobilerun-recognition input[type=number]')};
}
test('AC952-NEW-01 root recognition uses the existing footer, validates integers and never rewrites forwarding for a recognition change',async t=>{
  const {panel,enabled,interval,save,calls,status}=await editor(t);
  assert.ok(enabled && interval);
  assert.match(panel.textContent,/尚未啟用自動確認/);
  assert.equal(enabled.checked,false);
  assert.equal(interval.value,'60');
  save();await advance();
  assert.equal(calls.length,1);
  for(const value of ['0','-1','1.5','1441','1e2','']){
    interval.value=value;save();await advance();
    assert.equal(calls.length,1);
  }
  interval.value='120';enabled.checked=true;
  save();save();await advance();
  assert.deepEqual(calls.slice(1),[['recognition.save',{tenantId:'shop-a',revision:null,enabled:true,intervalMinutes:120}]]);
  assert.match(status(),/已儲存/);
  assert.match(panel.textContent,/尚未啟用自動確認/);
  save();await advance();
  assert.equal(calls.length,2);
});
test('AC952-NEW-02 a mixed save retains the unsuccessful draft and reads back before a retry, without a second route write',async t=>{
  const {enabled,interval,save,reload,calls,status,find,responses}=await editor(t);
  assert.ok(enabled && interval);
  enabled.checked=true;interval.value='30';
  find('.mobilerun-room input').value='乙櫃檯';
  responses.set('recognition.save',()=>{throw Error('private context');});
  save();await advance();
  assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled','recognition.save']);
  assert.match(status(),/轉傳.*已儲存.*辨識.*重新讀取/);
  assert.doesNotMatch(status(),/private context/);
  save();await advance();
  assert.equal(calls.length,3);
  reload();await advance();
  assert.equal(find('.mobilerun-recognition input[type=checkbox]').checked,true);
  assert.equal(find('.mobilerun-recognition input[type=number]').value,'30');
  responses.delete('recognition.save');
  save();await advance();
  assert.deepEqual(calls.slice(3).map(c=>c[0]),['settings.read','recognition.save']);
});
test('AC952-NEW-03 disabled, missing or wrong-shop recognition cannot mutate or expose a private record',async t=>{
  for(const recognition of [null,{...initial,tenantId:'shop-b'},{...initial,enabled:true},{...initial,intervalMinutes:0}]){
    const {panel,calls,enabled,find,save}=await editor(t,{recognition});
    assert.ok(!enabled||enabled.disabled);
    assert.equal(panel.querySelector('.mobilerun-evidence'),null);
    find('.mobilerun-room input').value='改名';
    save();await advance();
    assert.deepEqual(calls.map(c=>c[0]),['settings.read','settings.saveEnabled']);
  }
});
