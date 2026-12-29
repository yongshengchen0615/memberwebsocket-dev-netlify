const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
function fixture(){let now=1000,next=0,random=1;const timers=new Map(),listeners=new Map(),storage=new Map();let expires=0,returns=0,touches=0;
 const host={document:{hidden:false},navigator:{onLine:true},crypto:{getRandomValues:b=>b.fill(++random)},sessionStorage:{getItem:k=>storage.get(k)||null,setItem:(k,v)=>storage.set(k,v)},setTimeout:(f,delay)=>{timers.set(++next,{f,at:now+delay});return next;},clearTimeout:id=>timers.delete(id),addEventListener:(name,f)=>{if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(f);},removeEventListener:(name,f)=>listeners.get(name)?.delete(f)};
 vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../portal-browser-idle.js'),'utf8'),{window:host,Date:{now:()=>now}});
 const create=(scope='shop-a:technician',minutes=1)=>host.PortalBrowserIdle.create({scope,minutes,onExpire:()=>expires++,onReturn:()=>returns++,onActivity:async()=>{touches++;return true;}});
 const emit=(name,e={})=>{for(const f of [...(listeners.get(name)||[])])f(e);};
 return{host,create,emit,timers,storage,advance(ms){now+=ms;},run(){for(const [id,t] of [...timers])if(t.at<=now&&timers.delete(id))t.f();},stats:()=>({expires,returns,touches})};}
test('AC-IDLE-FLP-BROWSER-001: exact timeout never renews on background or synthetic events; only returning starts fresh login',async()=>{
 const f=fixture(),s=f.create();assert.equal(s.restore(),'missing');s.begin();assert.equal(s.payload().operation,'begin');s.acknowledge('begin');s.watch();
 f.advance(59_999);f.host.document.hidden=true;f.emit('visibilitychange');f.emit('click',{isTrusted:true});f.emit('online');f.advance(1);f.run();
 assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});assert.equal(s.payload(),null);assert.equal(f.timers.size,0);
 f.host.document.hidden=false;f.emit('visibilitychange');f.emit('focus');assert.equal(f.stats().returns,1);assert.equal(s.restore(),'expired');s.stop();
});
test('AC-IDLE-FLP-BROWSER-002: trusted foreground touch coalesces, old result cannot revive expired scope, separate roles/merchants',async()=>{
 const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();f.advance(10_000);f.emit('click',{isTrusted:false});assert.equal(f.stats().touches,0);
 f.emit('click',{isTrusted:true});f.emit('pointerdown',{isTrusted:true});for(let i=0;i<20;i++)await Promise.resolve();assert.equal(f.stats().touches,1);
 assert.equal(s.payload().operation,'check');f.advance(50_000);f.run();assert.equal(s.remainingMs()>0,true,'valid trusted touch should extend');
 const other=f.create('shop-b:technician'),admin=f.create('shop-a:admin');assert.equal(other.restore(),'missing');assert.equal(admin.restore(),'missing');
 f.advance(10_000);f.run();assert.equal(f.stats().expires,1);s.acknowledge('touch');assert.equal(s.payload(),null);assert.equal(f.stats().returns,0);
 f.emit('blur');f.emit('focus');f.emit('focus');assert.equal(f.stats().returns,1);s.stop();
});
test('AC-IDLE-FLP-BROWSER-003: offline return waits for online, and background online never automatically signs in',()=>{
 const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();f.host.document.hidden=true;f.emit('visibilitychange');f.advance(60_000);f.run();
 f.emit('online');assert.equal(f.stats().returns,0);f.host.navigator.onLine=false;f.host.document.hidden=false;f.emit('visibilitychange');assert.equal(f.stats().returns,0);
 f.host.navigator.onLine=true;f.emit('online');assert.equal(f.stats().returns,1);f.emit('online');assert.equal(f.stats().returns,1);s.stop();
});

test('AC-IDLE-FLP-BROWSER-ROTATE: only current live restored key can rotate; stale storage and expired keys cannot',()=>{
 const f=fixture(),original=f.create();original.begin();original.acknowledge('begin');
 const key=original.payload().key;
 const restored=f.create();assert.equal(restored.restore(),'ready');
 assert.equal(restored.rotate('f'.repeat(64)),false);
 const competing=f.create();competing.begin();competing.acknowledge('begin');const competingKey=competing.payload().key;
 assert.equal(restored.rotate(key),false);assert.equal(f.create().restore(),'ready');
 const ready=f.create();assert.equal(ready.restore(),'ready');assert.equal(ready.payload().key,competingKey);
 assert.equal(ready.rotate(competingKey),true);assert.notEqual(ready.payload().key,competingKey);assert.equal(ready.payload().operation,'begin');
 assert.equal(ready.rotate(competingKey),false,'rotate is single-flight until verified new claim');
 ready.acknowledge('begin');const fresh=ready.payload().key;
 const expired=f.create();assert.equal(expired.restore(),'ready');f.advance(60000);
 assert.equal(expired.rotate(fresh),false,'expired old key cannot rotate');assert.equal(expired.payload(),null);
});

for (const type of ['pointerdown','click','keydown']) {
 test('AC442-PORTAL-01: first trusted '+type+' after a suspended deadline asks for fresh login once',()=>{
  const f=fixture(),s=f.create('shop-a:technician',15);
  s.begin();s.acknowledge('begin');s.watch();
  f.advance(15*60_000); // No blur, visibility change or timer while a webview is frozen.
  f.emit(type,{type,isTrusted:true});
  assert.deepEqual(f.stats(),{expires:1,returns:1,touches:0});
  assert.equal(s.payload(),null);
  assert.equal(f.timers.size,0);
  assert.deepEqual(JSON.parse([...f.storage.values()][0]),{expired:true});
  f.emit('click',{type:'click',isTrusted:true});f.emit('pageshow',{persisted:true});f.emit('online');
  assert.deepEqual(f.stats(),{expires:1,returns:1,touches:0});s.stop();
 });
}

test('AC442-PORTAL-02: only an explicit visible interaction can queue an offline return',()=>{
 const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();
 f.advance(60_000);f.run();
 f.host.document.hidden=true;f.emit('pointerdown',{type:'pointerdown',isTrusted:true});
 f.host.document.hidden=false;f.emit('online');
 for(const type of ['pointerdown','click','keydown'])f.emit(type,{type,isTrusted:false});
 for(const type of ['wheel','touchmove','input'])f.emit(type,{type,isTrusted:true});
 f.emit('keydown',{type:'keydown',isTrusted:true,repeat:true});
 assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});
 f.host.navigator.onLine=false;f.emit('click',{type:'click',isTrusted:true});
 assert.equal(f.stats().returns,0);
 f.host.document.hidden=true;f.host.navigator.onLine=true;f.emit('online');
 assert.equal(f.stats().returns,0);
 f.host.document.hidden=false;f.emit('online');f.emit('online');
 assert.deepEqual(f.stats(),{expires:1,returns:1,touches:0});
 assert.equal(s.payload(),null);s.stop();
});

test('AC442-PORTAL-03: no return after stop or without a session',()=>{
 const f=fixture(),s=f.create();s.watch();f.emit('pointerdown',{type:'pointerdown',isTrusted:true});
 assert.equal(f.stats().returns,0);
 s.stop();s.begin();s.acknowledge('begin');s.watch();
 f.advance(60_000);f.run();s.stop();
 for(const type of ['pointerdown','click','keydown'])f.emit(type,{type,isTrusted:true});
 assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});
});

test('AC442-PORTAL-04: reconnect after an offline gesture and blur waits for foreground focus',()=>{
 const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();
 f.host.navigator.onLine=false;f.advance(60_000);
 f.emit('keydown',{type:'keydown',isTrusted:true});
 assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});
 f.emit('blur');f.host.navigator.onLine=true;f.emit('online');
 assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});
 f.emit('focus');f.emit('click',{type:'click',isTrusted:true});f.emit('online');
 assert.deepEqual(f.stats(),{expires:1,returns:1,touches:0});s.stop();
});

test('AC442-PORTAL-05: a fast second expiry ignores the click paired with the previous pointerdown',()=>{
 const f=fixture();f.host.PointerEvent=class {};
 const first=f.create();first.begin();first.acknowledge('begin');first.watch();
 first.expire();f.emit('pointerdown',{type:'pointerdown',isTrusted:true});first.stop();
 const second=f.create();second.begin();second.watch();second.expire();
 f.emit('click',{type:'click',isTrusted:true,detail:1});
 assert.deepEqual(f.stats(),{expires:2,returns:1,touches:0});
 f.emit('click',{type:'click',isTrusted:true,detail:0});
 assert.deepEqual(f.stats(),{expires:2,returns:2,touches:0});second.stop();
});

for (const type of ['focus','visibilitychange']) {
 test('AC442-PORTAL-06: trusted visible '+type+' even if webview dropped the hidden transition',()=>{
  const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();
  f.advance(60_000);f.run();
  f.emit(type,{isTrusted:false});
  f.emit('online');
  assert.deepEqual(f.stats(),{expires:1,returns:0,touches:0});
  f.emit(type,{isTrusted:true,target:f.host});f.emit('focus',{isTrusted:true});f.emit('online');
  assert.deepEqual(f.stats(),{expires:1,returns:1,touches:0});
  s.stop();
 });
}

test('AC442-PORTAL-07: hidden focus cannot leave a pending return for a later online event',()=>{
 const f=fixture(),s=f.create();s.begin();s.acknowledge('begin');s.watch();
 f.advance(60_000);f.run();
 f.host.document.hidden=true;f.emit('focus',{isTrusted:true,target:f.host});
 f.host.document.hidden=false;f.emit('online');
 assert.equal(f.stats().returns,0);
 f.emit('focus',{isTrusted:true,target:f.host});
 assert.equal(f.stats().returns,1);
 s.stop();
});
