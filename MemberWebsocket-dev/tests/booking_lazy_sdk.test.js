'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname,'..');
const read = name => readFileSync(path.join(root,name),'utf8');
const ui = read('booking/index.html');
const common = read('booking/common.js');
const receipt = read('booking/booking-receipt.js');

function loader() {
  const src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.0/dist/umd/supabase.js';
  const timers = new Map();
  const scripts = [];
  let nextTimer = 0;
  const window = {
    setTimeout(fn, delay) { const id = ++nextTimer; timers.set(id,{fn,delay}); return id; },
    clearTimeout(id) { timers.delete(id); },
  };
  const document = {
    getElementById(id) { return id === 'booking-supabase-sdk' ? {dataset:{src,integrity:'sha384-fixture'}} : null; },
    head: {append(script){scripts.push(script);}},
    createElement(name) {
      assert.equal(name,'script');
      const listeners = new Map();
      return {
        listeners, remove(){this.removed = true;},
        addEventListener(type,fn){listeners.set(type,fn);},
        removeEventListener(type,fn){if(listeners.get(type)===fn)listeners.delete(type);},
        fire(type){listeners.get(type)?.();},
      };
    },
  };
  const first = common.indexOf('  function ensureBookingStorageSdk()');
  const last = common.indexOf('  async function loadConfig(',first);
  const ctx = vm.createContext({window,document,REQUEST_TIMEOUT_MS:15000,storageSdkPending:null,
    clientError: (code,message)=>Object.assign(new Error(message),{code})});
  vm.runInContext(common.slice(first,last),ctx);
  return {ensure:ctx.ensureBookingStorageSdk,window,scripts,timers,src};
}

test('normal booking markup does not load the optional library; deferred descriptor keeps the same pinned integrity',()=>{
  assert.doesNotMatch(ui,/<script[^>]+src="https:\/\/cdn\.jsdelivr\.net[^"]+supabase\.js"/);
  assert.match(ui,/<meta id="booking-supabase-sdk" data-src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2\.57\.0\/dist\/umd\/supabase\.js" data-integrity="sha384-[A-Za-z0-9+/]+"/);
  assert.match(common,/if \(!config\.business && config\.realtimeEnabled !== false\) \{[\s\S]{0,540}ensureBookingStorageSdk\(\)/);
  assert.match(receipt,/const sdk = window\.supabase\?\.createClient \? window\.supabase\s*: await window\.BookingSystem\.ensureBookingStorageSdk\?\.\(\);\s*assertScope\?\.\(\);\s*assertCurrentFeatures\(\)/);
  assert.match(receipt,/\.uploadToSignedUrl\(String\(prepared\.objectPath \|\| ''\), String\(prepared\.uploadToken \|\| ''\), file,/);
});

test('subscribers and upload share one pending SRI request, then use the existing SDK',async()=>{
  const h = loader();
  const first = h.ensure(), second = h.ensure();
  assert.equal(first, second);
  assert.equal(h.scripts.length,1);
  const [script] = h.scripts;
  assert.equal(script.src,h.src);
  assert.equal(script.integrity,'sha384-fixture');
  assert.equal(script.crossOrigin,'anonymous');
  assert.equal(script.async,true);
  h.window.supabase = {createClient(){}};
  script.fire('load');
  assert.equal(await first,h.window.supabase);
  assert.equal(await h.ensure(),h.window.supabase);
  assert.equal(h.scripts.length,1);
  assert.equal(script.listeners.size,0);
  assert.equal(h.timers.size,0);
});

test('timeout and load error clean up; the next user action retries without a background loop',async()=>{
  const h = loader();
  const first = h.ensure();
  const [{fn,delay}] = [...h.timers.values()];
  assert.equal(delay,15000);
  fn();
  await assert.rejects(first,{code:'BOOKING_STORAGE_UNAVAILABLE'});
  assert.equal(h.scripts[0].removed,true);
  assert.equal(h.scripts[0].listeners.size,0);
  assert.equal(h.timers.size,0);
  assert.equal(h.scripts.length,1);
  const second=h.ensure();
  assert.equal(h.scripts.length,2);
  h.scripts[1].fire('error');
  await assert.rejects(second,{code:'BOOKING_STORAGE_UNAVAILABLE'});
  assert.equal(h.timers.size,0);
});
