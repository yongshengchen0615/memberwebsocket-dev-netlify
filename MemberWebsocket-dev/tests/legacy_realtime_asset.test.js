'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.resolve(__dirname,'..');
const s=fs.readFileSync(path.join(root,'member-system.js'),'utf8');

function loader(){
 const scripts=[],timers=new Map();let seq=0;
 const window={
  setTimeout(fn,ms){timers.set(++seq,{fn,ms});return seq;},
  clearTimeout(id){timers.delete(id);},
 };
 const document={
  getElementById(){return {dataset:{src:'https://cdn.invalid/pinned.js',integrity:'sha384-test'}};},
  createElement(){
   const events=new Map();
   return {events,addEventListener(k,v){events.set(k,v);},removeEventListener(k){events.delete(k);},
    remove(){this.removed=true;},fire(k){events.get(k)?.();}};
  },
  head:{append(script){scripts.push(script);}},
 };
 const js=s.slice(s.indexOf('  function loadLegacyRealtimeAsset('),s.indexOf('  function realtimeClientFor('));
 const fn=vm.runInNewContext(js+'\nloadLegacyRealtimeAsset',{document,window,realtimeSdkPending:null,READ_TIMEOUT_MS:12000});
 return {fn,scripts,timers,window};
}

test('optional legacy asset loader pins integrity, shares work, clears timeout and retries on demand',async()=>{
 const h=loader(),first=h.fn();
 assert.equal(h.fn(),first);
 assert.equal(h.scripts.length,1);
 assert.equal(h.scripts[0].integrity,'sha384-test');
 assert.equal(h.scripts[0].crossOrigin,'anonymous');
 const [{fn,ms}]=h.timers.values();assert.equal(ms,12000);
 fn();
 assert.equal(await first,false);
 assert.equal(h.timers.size,0);
 assert.equal(h.scripts[0].events.size,0);
 assert.equal(h.scripts[0].removed,true);
 const pending=h.fn();
 h.window.supabase={createClient(){}};
 h.scripts[1].fire('load');
 assert.equal(await pending,true);
 assert.equal(h.scripts[1].events.size,0);
 assert.equal(h.timers.size,0);
 assert.equal(await h.fn(),true);
 assert.equal(h.scripts.length,2);
});

function legacyFallback() {
 const subscriptions=new Map(),sessions=new Map([['points',{idToken:'test-user'}]]);
 const removed=[],upgrades=[];
 let resolve;
 const ready = new Promise(r=>{resolve=r;});
 const listenerHost={
  addEventListener(){},removeEventListener(type){removed.push(type);},
 };
 const start=s.indexOf('    if (!client) {\n      // When the Realtime SDK/CDN is unavailable');
 const finish=s.indexOf('\n    let timer;',start);
 const code='function fallback(){let disposed=false,sessionCheckGeneration=0;'+s.slice(start,finish)+'\n} fallback';
 const ctx={document:{...listenerHost,getElementById:()=>true},window:{...listenerHost,setInterval(){return 1;},clearInterval(){}},
  verifyCurrentLogin(){},onUpdate(){},config:{},clientType:'points',client:null,subscriptionKey:'key',
  realtimeSubscriptions:subscriptions,sessions,realtimeClientFor:()=>({}),
  loadLegacyRealtimeAsset:()=>ready,subscribeRealtime(){upgrades.push('start');return()=>upgrades.push('stop');}};
 const startSync=vm.runInNewContext(code,ctx);
 return {unsubscribe:startSync(),resolve,sessions,removed,upgrades};
}

test('legacy polling upgrades once and its original unsubscribe controls the new socket',async()=>{
 const h=legacyFallback();
 assert.deepEqual(h.upgrades,[]);
 h.resolve(true);
 await new Promise(setImmediate);
 assert.deepEqual(h.upgrades,['start']);
 assert.equal(h.removed.length,3);
 h.unsubscribe();
 assert.deepEqual(h.upgrades,['start','stop']);
});

test('a failed optional download does not remove polling; stale sessions cannot open sockets',async()=>{
 const failed=legacyFallback();
 failed.resolve(false);
 await new Promise(setImmediate);
 assert.deepEqual(failed.removed,[]);
 assert.deepEqual(failed.upgrades,[]);
 const stale=legacyFallback();
 stale.sessions.set('points',{idToken:'changed-user'});
 stale.resolve(true);
 await new Promise(setImmediate);
 assert.deepEqual(stale.upgrades,[]);
 stale.unsubscribe();
 assert.equal(stale.removed.length,3);
});
