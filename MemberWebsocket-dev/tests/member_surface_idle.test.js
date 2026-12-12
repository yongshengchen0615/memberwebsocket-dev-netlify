const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const fixtures=()=> {
  let now=1000;
  const storage=new Map(), interfaces=[];
  const open=(scope='alpha')=>{
    const events=new Map(), schedule=new Map(); let seq=0,expired=0;
    const host={addEventListener:(t,f)=>{if(!events.has(t))events.set(t,new Set());events.get(t).add(f)},
      removeEventListener:(t,f)=>events.get(t)?.delete(f),
      setTimeout:(f,delay)=>{schedule.set(++seq,{f,at:now+delay});return seq},
      clearTimeout:id=>schedule.delete(id),
      crypto:{randomUUID:()=>String(interfaces.length)+'-'+(++seq)},
      localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>{storage.set(k,v);for(const other of interfaces)if(other.host!==host)other.emit('storage',{key:k})}},
      document:{hidden:false}};
    const vmContext={window:host,Date:{now:()=>now}};
    vm.runInNewContext(readFileSync(path.join(__dirname,'..','member-surface-idle.js'),'utf8'),vmContext);
    const api=host.MemberSurfaceIdle.create({scope,onExpire:()=>expired++});
    const tab={host,api,emit:(name,event={})=>{for(const f of [...(events.get(name)??[])])f(event)},expired:()=>expired,schedule,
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
