import { createFrontdeskAlertFanout, createTechnicianLeaveFanout } from './frontdesk-alert-stream.mjs';

const failures = new Set(['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED']);

// This adapter belongs exclusively behind the Edge authorization boundary.
// No browser receives a topic, Supabase auth key or Broadcast frame. Only a
// private, already-authorized topic may trigger a new guarded snapshot read.
export function createFrontdeskBroadcastListener(serviceClient) {
 return privateBroadcastListener(serviceClient, createFrontdeskAlertFanout);
}

export function createTechnicianLeaveListener(serviceClient) {
 return privateBroadcastListener(serviceClient, createTechnicianLeaveFanout);
}

function privateBroadcastListener(serviceClient, createFanout) {
 const retiring = new Map();
 return createFanout({
  open(topic, callbacks) {
   let channel = null, stopped = false;
   async function subscribe() {
    await retiring.get(topic);
    if (stopped) return;
    channel = serviceClient.channel(topic, { config: { private: true } });
    channel.on('broadcast', { event: 'invalidate' }, () => {
     if (!stopped) callbacks.change();
    }).subscribe(status => {
     if (stopped) return;
     if (status === 'SUBSCRIBED') callbacks.ready();
     else if (failures.has(status)) callbacks.closed();
    });
   }
   void subscribe().catch(() => { if (!stopped) callbacks.closed(); });
   return () => {
    if (stopped) return;
    stopped = true;
    if (!channel) return;
    const oldChannel = channel;
    // The SDK may reuse a channel by name. Never rejoin it until the old
    // session is off, even when a new stream arrives during cleanup.
    const removal = (async () => {
     try { await serviceClient.removeChannel(oldChannel); } catch {}
    })();
    retiring.set(topic, removal);
    void removal.then(() => { if (retiring.get(topic) === removal) retiring.delete(topic); });
   };
  },
 });
}
