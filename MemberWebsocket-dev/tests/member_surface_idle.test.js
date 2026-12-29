const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const fixtures=()=> {
  let now=1000,uuidSeq=0;
  const storage=new Map(), interfaces=[];
  const open=(scope='alpha',minutes)=>{
    const events=new Map(), schedule=new Map(); let seq=0,expired=0;
    const host={addEventListener:(t,f)=>{if(!events.has(t))events.set(t,new Set());events.get(t).add(f)},
      removeEventListener:(t,f)=>events.get(t)?.delete(f),
      setTimeout:(f,delay)=>{schedule.set(++seq,{f,at:now+delay});return seq},
      clearTimeout:id=>schedule.delete(id),
      crypto:{randomUUID:()=>('00000000-0000-4000-8000-'+(++uuidSeq).toString(16).padStart(12,'0'))},
      localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{storage.set(k,v);for(const other of interfaces)if(other.host!==host)other.emit('storage',{key:k})}},
      document:{hidden:false}};
    const vmContext={window:host,Date:{now:()=>now}};
    vm.runInNewContext(readFileSync(path.join(__dirname,'..','member-surface-idle.js'),'utf8'),vmContext);
    const api=host.MemberSurfaceIdle.create({scope,minutes,onExpire:()=>expired++});
    const tab={host,api,emit:(name,event={})=>{for(const f of [...(events.get(name)??[])])f({type:name,...event})},expired:()=>expired,schedule,
      run:()=>{for(const [i,s] of [...schedule])if(s.at<=now&&schedule.delete(i))s.f()}};
    interfaces.push(tab);return tab;
  };
  return {open,advance:(ms)=>now+=ms};
};
const minute=60_000;
test('AC-IDLE-01: expiry is exact; automatic background work does not extend it',()=>{
  const f=fixtures(), t=f.open(); assert.ok(t.api.start(t.api.prepare()));
  f.advance(14*minute+59_999);t.emit('visibilitychange');t.emit('focus');t.emit('online');
  assert.equal(t.api.active(),true);assert.equal(t.schedule.size,1);
  f.advance(1);t.run();assert.equal(t.api.active(),false);assert.equal(t.expired(),1);assert.equal(t.schedule.size,0);
});
test('AC-IDLE-02: only trusted foreground interaction extends the deadline and cannot revive expiry',()=>{
  const f=fixtures(), t=f.open();t.api.start(t.api.prepare());
  f.advance(14*minute);t.host.document.hidden=true;t.emit('pointerdown',{isTrusted:true});t.host.document.hidden=false;
  t.emit('keydown',{isTrusted:false});t.emit('keydown',{isTrusted:true});
  f.advance(14*minute);assert.equal(t.api.active(),true);
  f.advance(minute);t.emit('pointerdown',{isTrusted:true});assert.equal(t.api.active(),false);assert.equal(t.expired(),1);
});
test('AC-IDLE-03: same-merchant tabs share activity; reopening requires deliberate restart and stale tabs stay locked',()=>{
  const f=fixtures(), a=f.open(), b=f.open();a.api.start(a.api.prepare());b.api.start(b.api.prepare());
  f.advance(14*minute);b.emit('wheel',{isTrusted:true});f.advance(2*minute);a.run();assert.equal(a.api.active(),true);
  const foreign=f.open('beta');foreign.api.start(foreign.api.prepare());
  f.advance(13*minute);
  const reload=f.open();assert.equal(reload.api.prepare(),null);assert.equal(a.api.active(),false);
  assert.equal(reload.api.start(reload.api.prepare({explicit:true})),true);
  assert.equal(reload.api.active(),true);assert.equal(b.api.active(),false);
  assert.equal(foreign.api.active(),true);
});
test('AC-IDLE-04: a login delayed across the deadline cannot silently reopen',()=>{
  const f=fixtures(), a=f.open();a.api.start(a.api.prepare());
  f.advance(14*minute);const b=f.open(), attempt=b.api.prepare();f.advance(minute);
  assert.equal(b.api.start(attempt),false);assert.equal(b.expired(),0);
  assert.equal(a.api.active(),false);
});
test('AC-IDLE-05: suspended pages check elapsed time before resuming and cleanup removes deadlines',()=>{
  const f=fixtures(), a=f.open();a.api.start(a.api.prepare());
  f.advance(16*minute);a.emit('pageshow',{persisted:true});assert.equal(a.expired(),1);
  const b=f.open('beta');b.api.start(b.api.prepare());b.api.stop();
  assert.equal(b.schedule.size,0);f.advance(30*minute);b.emit('focus');assert.equal(b.expired(),0);
});

test('AC-IDLE-FLP-MEMBER-001: configured member expiry applies on the whole merchant scope, with other stores independent',()=>{
 const f=fixtures(), a=f.open('shop-a',3),b=f.open('shop-a',3),c=f.open('shop-b',8);for(const t of [a,b,c])t.api.start(t.api.prepare());
 f.advance(2*minute);b.emit('wheel',{isTrusted:true});f.advance(minute);a.run();assert.equal(a.api.active(),true);
 f.advance(2*minute);a.run();b.run();assert.equal(a.expired(),1);assert.equal(b.expired(),1);assert.equal(c.api.active(),true);
});

test('AC-IDLE-FLP-MEMBER-002: expiry hides member view and relogins only on return or reopening, never whole LINE app',async()=>{
 const f=fixtures(),t=f.open();let reloads=0,logouts=0,expired=0;const nodes=new Map(),store=new Map();
 const make=()=>({setAttribute(){},removeAttribute(){},append(...children){this.children=(this.children||[]).concat(children);},querySelector(){return this.children?.find(n=>n.tag==='button')||null},remove(){nodes.delete(this.id);}});
 const doc=t.host.document;Object.assign(doc,{body:{...make(),append(node){nodes.set(node.id,node);}},querySelectorAll:()=>[],getElementById:id=>nodes.get(id),createElement:tag=>({...make(),tag})});
 Object.assign(t.host,{location:{pathname:'/booking/',reload(){reloads++;}},sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},navigator:{onLine:true},liff:{isInClient:()=>true,isLoggedIn:()=>true,logout(){logouts++;}}});
 const config={supabaseUrl:'https://fixture',business:'qa',portalIdleMinutes:2,portalIdlePolicyVersion:2};
 let page=t.host.MemberSurfaceIdle.createPage(config,()=>expired++);assert.ok(page.start(await page.prepare()));
 doc.hidden=true;t.emit('visibilitychange');f.advance(2*minute);t.run();assert.equal(expired,1);assert.equal(reloads,0);assert.equal(logouts,0);assert.equal(nodes.get('memberIdleView').querySelector('button'),null);
 t.emit('online');assert.equal(reloads,0);doc.hidden=false;t.emit('visibilitychange');assert.equal(reloads,1);t.emit('focus');assert.equal(reloads,1);
 page=t.host.MemberSurfaceIdle.createPage(config,()=>expired++);assert.ok(page.start(await page.prepare()));
 doc.hidden=true;t.emit('visibilitychange');f.advance(2*minute);doc.hidden=false;t.emit('visibilitychange');assert.equal(expired,2);assert.equal(reloads,2,'suspended timer notices expiry during actual return');
});

for(const role of ['member','admin'])test('AC-IDLE-FLP-FOCUS '+role+': blur while visible, timeout, offline return then online starts exactly one fresh login',async()=>{
 const f=fixtures(),t=f.open();let reloads=0,logouts=0,expired=0;const nodes=new Map(),store=new Map();
 const make=()=>({setAttribute(){},removeAttribute(){},append(...children){this.children=(this.children||[]).concat(children);},querySelector(){return this.children?.find(n=>n.tag==='button')||null},remove(){nodes.delete(this.id);}});
 const doc=t.host.document;Object.assign(doc,{body:{...make(),append(node){nodes.set(node.id,node);}},querySelectorAll:()=>[],getElementById:id=>nodes.get(id),createElement:tag=>({...make(),tag})});
 Object.assign(t.host,{location:{pathname:role==='admin'?'/admin/':'/booking/',reload(){reloads++;}},sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},navigator:{onLine:true},liff:{isInClient:()=>true,isLoggedIn:()=>true,logout(){logouts++;}}});
 const page=t.host.MemberSurfaceIdle.createPage({supabaseUrl:'https://fixture',business:'qa',portalIdleRole:role,portalIdleMinutes:2,portalIdlePolicyVersion:2},()=>{expired++;page.stop();});
 assert.ok(page.start(await page.prepare()));
 t.emit('blur');assert.equal(doc.hidden,false);
 f.advance(2*minute);t.run();assert.equal(expired,1);assert.equal(reloads,0);assert.equal(logouts,0);
 t.emit('online');assert.equal(reloads,0,'network recovery while away must not login');
 t.host.navigator.onLine=false;t.emit('focus');assert.equal(reloads,0);
 t.host.navigator.onLine=true;t.emit('online');assert.equal(reloads,1,'return after earlier blur must start automatic sign-in');
 t.emit('focus');t.emit('online');assert.equal(reloads,1);
});

test('AC-IDLE-FLP-IDENTITY-005: rotation ticket CAS refuses a changed/expired generation, without overwriting the competing page',()=>{
 const f=fixtures(),a=f.open(),b=f.open();assert.ok(a.api.start(a.api.prepare()));
 const old=a.api.prepare(),rotate=a.api.rotate(old);assert.ok(rotate);assert.ok(b.api.start(b.api.rotate(b.api.prepare())));
 assert.equal(a.api.start(rotate),false);assert.equal(b.api.active(),true);
 const c=f.open('gamma');assert.ok(c.api.start(c.api.prepare()));
 const ticket=c.api.rotate(c.api.prepare());f.advance(15*minute);assert.equal(c.api.start(ticket),false);
});
test('AC-IDLE-FLP-IDENTITY-006: platform and dedicated admin scope reuse verified marker then rotate once on verified mismatch',async()=>{
 const f=fixtures(),t=f.open();const nodes=new Map(),store=new Map(),owners=new Map(),rows=[];
 const make=()=>({setAttribute(){},removeAttribute(){},append(...children){this.children=(this.children||[]).concat(children);},querySelector(){return this.children?.find(n=>n.tag==='button')||null},remove(){nodes.delete(this.id);}});
 const doc=t.host.document;Object.assign(doc,{body:{...make(),append(node){nodes.set(node.id,node);}},querySelectorAll:()=>[],getElementById:id=>nodes.get(id),createElement:tag=>({...make(),tag})});
 Object.assign(t.host,{location:{pathname:'/admin/workspace.html',reload(){assert.fail('unexpected reload');}},sessionStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},navigator:{onLine:true},liff:{isInClient:()=>true}});
 const cfg={supabaseUrl:'https://fixture',business:'qa',adminLiffId:'2010791619-admin',portalIdleMinutes:2};
 const start=actor=>t.host.MemberSurfaceIdle.startAdminScope(cfg,async(action,payload)=>{
  assert.equal(action,'platform.admin.idle');assert.equal(payload.business,'qa');const key=payload.portalIdle.key;rows.push(key);
  if(owners.has(key)&&owners.get(key)!==actor)throw Object.assign(Error('verified mismatch'),{code:'IDLE_IDENTITY_CHANGED'});
  owners.set(key,actor);
 },()=>{});
 const a=await start('A');a.stop();const same=await start('A');same.stop();assert.equal(rows[0],rows[1]);
 const b=await start('B');assert.equal(rows.length,4);assert.equal(rows[2],rows[0]);assert.notEqual(rows[3],rows[0]);assert.equal(b.marker().key,rows[3]);b.stop();
});

async function lockedSurface(role,{suspended=false}={}) {
  const f=fixtures(), t=f.open();
  const log={reloads:0,expirations:0,touches:0};
  let view;
  const doc=t.host.document;
  Object.assign(doc,{
    body:{append(node){view=node;},setAttribute(){},removeAttribute(){}},
    getElementById:()=>view,querySelectorAll:()=>[],createElement:()=>({append(){},setAttribute(){}})
  });
  Object.assign(t.host,{
    navigator:{onLine:true},location:{pathname:'/'+role+'/',reload(){log.reloads++;}},
    liff:{isInClient:()=>true,logout:()=>assert.fail('must not sign out of LINE')}
  });
  const page=t.host.MemberSurfaceIdle.createPage({
    business:'qa',portalIdlePolicyVersion:2,portalIdleRole:role,portalIdleMinutes:15
  },()=>{log.expirations++;page.stop();},()=>{log.touches++;});
  assert.ok(page.start(await page.prepare()));
  f.advance(15*minute);
  if(!suspended)t.run();
  return {t,doc,page,log};
}

for(const role of ['member','admin']){
  test('AC442 '+role+': first deliberate use after a suspended timer starts one fresh login without touching the old session',async()=>{
    const {t,page,log}=await lockedSurface(role,{suspended:true});
    t.emit('pointerdown',{isTrusted:true});
    assert.deepEqual(log,{reloads:1,expirations:1,touches:0});
    assert.equal(page.marker(),undefined);
    t.emit('click',{isTrusted:true});t.emit('pageshow',{persisted:true});t.emit('online');
    assert.equal(log.reloads,1);
    assert.equal(t.schedule.size,0);
  });
  test('AC442 '+role+': missing lifecycle events require visible trusted use, not background work',async()=>{
    const {t,doc,page,log}=await lockedSurface(role);
    doc.hidden=true;t.emit('pointerdown',{isTrusted:true});
    doc.hidden=false;t.emit('click',{isTrusted:false});t.emit('keydown',{isTrusted:true,repeat:true});
    t.emit('wheel',{isTrusted:true});t.emit('online');t.emit('pageshow',{persisted:false});
    assert.equal(log.reloads,0);
    t.host.PointerEvent=class {};
    t.emit('click',{isTrusted:true,detail:1});
    assert.equal(log.reloads,0,'ignore a trailing compatibility click');
    t.host.navigator.onLine=false;t.emit('click',{isTrusted:true,detail:0});
    assert.equal(log.reloads,0);
    t.host.navigator.onLine=true;t.emit('online');t.emit('keydown',{isTrusted:true});
    assert.deepEqual(log,{reloads:1,expirations:1,touches:0});
    assert.equal(page.marker(),undefined);
  });
  test('AC442 '+role+': offline return followed by blur, reconnect and teardown does not relaunch in background',async()=>{
    const {t,page,log}=await lockedSurface(role);
    t.emit('blur');t.host.navigator.onLine=false;t.emit('focus');t.emit('blur');
    t.host.navigator.onLine=true;t.emit('online');
    assert.equal(log.reloads,0);
    page.stop();t.emit('focus');t.emit('click',{isTrusted:true});
    assert.equal(log.reloads,0);
  });
}

for (const role of ['member','admin']) {
  test('AC442 '+role+': native window focus without a preceding blur is enough to return, field focus is not', async()=>{
    const {t,log}=await lockedSurface(role);
    const field={};
    t.emit('blur',{target:field,isTrusted:true});
    t.emit('focus',{target:field,isTrusted:true});
    t.emit('online');
    assert.equal(log.reloads,0);
    t.emit('focus',{target:t.host,isTrusted:false});
    assert.equal(log.reloads,0);
    t.emit('focus',{target:t.host,isTrusted:true});
    t.emit('visibilitychange',{isTrusted:true});
    t.emit('online');
    assert.deepEqual(log,{reloads:1,expirations:1,touches:0});
  });
  test('AC442 '+role+': a trusted foreground focus after the host lost blur relaunches without a gesture',async()=>{
    const {t,log}=await lockedSurface(role);
    t.emit('focus',{target:t.host,isTrusted:true});
    assert.deepEqual(log,{reloads:1,expirations:1,touches:0});
  });
  test('AC442 '+role+': a form field receiving focus as a suspended timer expires locks without relaunching', async()=>{
    const {t,log}=await lockedSurface(role,{suspended:true});
    t.emit('focus',{target:{},isTrusted:true});
    assert.deepEqual(log,{reloads:0,expirations:1,touches:0});
    t.emit('focus',{target:t.host,isTrusted:true});
    assert.equal(log.reloads,1);
  });
}

for (const event of ['focus','visibilitychange']) {
  test('AC442: an unpaired synthetic '+event+' at the suspended deadline must not log in', async()=>{
    const {t,log}=await lockedSurface('member',{suspended:true});
    t.emit(event,{target:t.host,isTrusted:false});
    t.emit('online');
    assert.deepEqual(log,{reloads:0,expirations:1,touches:0});
    t.emit(event,{target:t.host,isTrusted:true});
    assert.equal(log.reloads,1);
  });
}
