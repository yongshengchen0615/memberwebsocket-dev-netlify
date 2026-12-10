const { test } = require('node:test');
const assert = require('node:assert/strict');
const topic = 'frontdesk-alert:' + 'a'.repeat(64);
const other = 'frontdesk-alert:' + 'b'.repeat(64);
const turn = () => new Promise(resolve => setImmediate(resolve));

function fixture() {
 const channels = [];
 let release;
 const api = {
  channel(name, options) {
   const channel = { name, options };
   channels.push(channel);
   channel.on = (name, filter, onFrame) => {
    channel.event = {name, filter, onFrame}; return channel;
   };
   channel.subscribe = onStatus => { channel.onStatus = onStatus; return channel; };
   return channel;
  },
  async removeChannel(channel) {
   channel.removed = (channel.removed || 0) + 1;
   if (release === undefined) await new Promise(resolve => { release = resolve; });
  }
 };
 return { api, channels, release: () => release?.() };
}

test('AC-FD-BROADCAST-001: only one private topic per authorized store, and signal data cannot reach output', async () => {
 const { createFrontdeskBroadcastListener } = await import('../supabase/functions/_shared/frontdesk-alert-broadcast.mjs');
 const f = fixture(), listen = createFrontdeskBroadcastListener(f.api);
 const events = [];
 const callbacks = name => ({ready:()=>events.push(name+':ready'),change:(...args)=>events.push([name,...args]),closed:()=>events.push(name+':closed')});
 const stopA = listen(topic,callbacks('A')), stopA2 = listen(topic,callbacks('A2')), stopB = listen(other,callbacks('B'));
 await turn();
 assert.equal(f.channels.length, 2);
 const [a,b] = f.channels;
 assert.equal(a.options.config.private, true);
 assert.equal(a.event.filter.event, 'invalidate');
 assert.equal(a.event.name, 'broadcast');
 a.event.onFrame({payload:{name:'untrusted'}});
 assert.deepEqual(events, []);
 a.onStatus('SUBSCRIBED'); b.onStatus('SUBSCRIBED');
 a.event.onFrame({payload:{name:'untrusted'}});
 assert.deepEqual(events, ['A:ready','A2:ready','B:ready',['A'],['A2']]);
 stopA(); assert.equal(a.removed, undefined);
 a.onStatus('CHANNEL_ERROR'); assert.equal(a.removed, 1);
 a.event.onFrame({});
 assert.equal(events.at(-1),'A2:closed');
 stopA2(); stopB();f.release();
 assert.equal(a.removed,1);
 assert.equal(b.removed,1);
});

test('AC-FD-BROADCAST-002: wait for upstream cleanup before reopening, ignore cancelled and old callbacks', async () => {
 const { createFrontdeskBroadcastListener } = await import('../supabase/functions/_shared/frontdesk-alert-broadcast.mjs');
 const f = fixture(), listen = createFrontdeskBroadcastListener(f.api);
 let readiness = 0;
 const callbacks = () => ({ready:()=>readiness++,change(){},closed(){}});
 const stop = listen(topic,callbacks());
 await turn();
 stop();
 const cancel = listen(topic,callbacks());
 cancel();
 const nextStop = listen(topic,callbacks());
 await turn();
 assert.equal(f.channels.length,1);
 f.channels[0].onStatus('SUBSCRIBED');
 assert.equal(readiness,0);
 f.release();
 await turn();
 assert.equal(f.channels.length,2);
 f.channels[1].onStatus('SUBSCRIBED');
 assert.equal(readiness,1);
 nextStop();
});
