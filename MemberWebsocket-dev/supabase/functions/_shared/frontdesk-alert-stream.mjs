import { frontdeskAlertProjection } from './frontdesk-alert-snapshot.mjs';
import { PlatformError } from './platform-policy.mjs';

const encoder = new TextEncoder();
const idleDenialCodes = new Set(['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED','PORTAL_IDLE_EXPIRED']);

// Transport callbacks are private server hints. Only an authorized read can
// produce a frame, and hints never become an empty snapshot on failure.
export function frontdeskAlertStream({ subscribe, snapshot, signal, baseline, publishChanges = true }) {
 const frame = alertSnapshot => ({ type: 'snapshot', alertSnapshot });
 return privateChangeStream({ subscribe, signal, baseline: baseline && frame(baseline), publishChanges,
  snapshot: async () => frame(frontdeskAlertProjection(await snapshot())) });
}

// This helper never receives the contents of a Broadcast event. Every
// endpoint supplies its own authorized projection and narrow topic adapter.
export function privateChangeStream({ subscribe, snapshot, signal, baseline = null, publishChanges = true }) {
 let controller, unsubscribe = null;
 let closed = false, ready = false, reading = false, queued = false;

 function finish(closeController, lastFrame) {
  if (closed) return;
  closed = true;
  signal.removeEventListener('abort', abort);
  const cleanup = unsubscribe;
  unsubscribe = null;
  try { cleanup?.(); } catch { /* a dead upstream is already detached */ }
  if (closeController) {
   if (lastFrame && controller.desiredSize > 0)
    controller.enqueue(encoder.encode(JSON.stringify(lastFrame) + '\n'));
   controller.close();
  }
 }

 function abort() { finish(true); }

 async function read() {
  if (closed || !ready) return;
  if (reading) { queued = true; return; }
  reading = true;
  try {
   const result = await snapshot();
   if (closed || !publishChanges) return;
   // A backgrounded or disconnected consumer must not grow a frame queue.
   // Reconnecting reads a fresh complete snapshot rather than replaying frames.
   if (controller.desiredSize <= 0) { finish(true); return; }
   controller.enqueue(encoder.encode(JSON.stringify(result) + '\n'));
  } catch (error) {
   finish(true, [401, 403].includes(error?.status) ? { type: 'revoked', status: error.status,
    ...(error.status===401 && idleDenialCodes.has(error.code) ? {code:error.code} : {}) } : { type: 'retry' });
  } finally {
   reading = false;
   if (queued && !closed) { queued = false; void read(); }
  }
 }

 return new ReadableStream({
  start(streamController) {
   controller = streamController;
   if (signal.aborted) { finish(true); return; }
   if (baseline) controller.enqueue(encoder.encode(JSON.stringify(baseline) + '\n'));
   signal.addEventListener('abort', abort, { once: true });
   try {
    const detach = subscribe({
     ready() { if (!closed && !ready) { ready = true; void read(); } },
     change() { void read(); },
     closed() { finish(true, { type: 'retry' }); },
    });
    if (closed) detach();
    else unsubscribe = detach;
   } catch {
    finish(true, { type: 'retry' });
   }
  },
  cancel() { finish(false); },
 }, { highWaterMark: baseline ? 2 : 1 });
}

const privateTopic = /^frontdesk-(?:alert|access):[a-f0-9]{64}$/;

// At most one upstream subscription per authorized tenant in each worker.
// Topic values come from the authorized server adapter, not from request JSON.
export function createFrontdeskAlertFanout(options) {
 return privateFanout(privateTopic, options);
}

export function createTechnicianLeaveFanout(options) {
 return privateFanout(/^technician-leave:[a-f0-9]{64}$/, options);
}

function privateFanout(topicPattern, { open, maxTopics = 16, maxReaders = 48 }) {
 const topics = new Map();
 let readerCount = 0;
 function remove(topic, entry, notify) {
  if (topics.get(topic) !== entry) return;
  topics.delete(topic);
  const listeners = [...entry.listeners];
  readerCount -= listeners.length;
  entry.listeners.clear();
  try { entry.detach?.(); } catch { /* remove cached state even on closed transport */ }
  if (notify) for (const listener of listeners) listener.closed();
 }
 return (topic, listener) => {
  if (typeof topic !== 'string' || !topicPattern.test(topic)) throw Error('Invalid private alert topic');
  let entry = topics.get(topic);
  if (readerCount >= maxReaders || (!entry && topics.size >= maxTopics)) throw Error('Frontdesk alert capacity');
  const fresh = !entry;
  if (fresh) {
   entry = { listeners: new Set(), detach: null, ready: false };
   topics.set(topic, entry);
  }
  const current = entry;
  if (entry.listeners.has(listener)) throw Error('Duplicate frontdesk alert listener');
  entry.listeners.add(listener);
  readerCount++;
  if (fresh) {
   try {
    const detach = open(topic, {
     ready() {
      if (topics.get(topic) !== current || current.ready) return;
      current.ready = true;
      for (const subscriber of current.listeners) subscriber.ready();
     },
     change() {
      if (topics.get(topic) !== current || !current.ready) return;
      for (const subscriber of current.listeners) subscriber.change();
     },
     closed() { remove(topic, current, true); },
    });
    if (topics.get(topic) !== current) detach();
    else current.detach = detach;
   } catch {
    remove(topic, current, true);
   }
  } else if (entry.ready) listener.ready();
  return () => {
   if (topics.get(topic) !== current || !current.listeners.delete(listener)) return;
   readerCount--;
   if (!current.listeners.size) remove(topic, current, false);
  };
 };
}

// The caller has verified LINE and the browser lease before this method. Read
// once before subscribing to resolve the private topic; read again after the
// subscription is ready to cover commits during the handshake.
export async function frontdeskAlertResponse({ request, headers, json, mode, listenAlert, read, recheckIdle, expiresAtMs }) {
 const project=value=>mode.accessOnly?{complete:true,rows:[]}:frontdeskAlertProjection(value);
 const initial = await read();
 if (!mode.listen) return json({ ok: true, data: { alertSnapshot: project(initial) } });
 if (typeof listenAlert !== 'function' || typeof initial?.topic !== 'string' || !privateTopic.test(initial.topic)||
     !initial.topic.startsWith(mode.accessOnly?'frontdesk-access:':'frontdesk-alert:'))
  throw new PlatformError(503, 'FRONTDESK_ALERT_STREAM_UNAVAILABLE', '目前無法開啟預約背景提醒。');
 const remaining = expiresAtMs - Date.now();
 if (!Number.isFinite(remaining) || remaining <= 0)
  throw new PlatformError(401, 'FRONTDESK_AUTH_INVALID', '櫃檯登入已失效，請重新登入。');
 const signal = AbortSignal.any([request.signal, AbortSignal.timeout(Math.min(90000, remaining))]);
 const stream = frontdeskAlertStream({
  signal, baseline: project(initial), publishChanges: !mode.accessOnly, subscribe: callbacks => listenAlert(initial.topic, callbacks),
  async snapshot() {
   if (Date.now() >= expiresAtMs) throw new PlatformError(401, 'FRONTDESK_AUTH_INVALID', '櫃檯登入已失效，請重新登入。');
   await recheckIdle();
   const result = await read();
   if (result?.topic !== initial.topic)
    throw new PlatformError(403, 'FRONTDESK_ALERT_SCOPE_CHANGED', '預約提醒的商家授權已變更。');
   return project(result);
  },
 });
 return new Response(stream, { headers: { ...headers, 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
}
