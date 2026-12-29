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
