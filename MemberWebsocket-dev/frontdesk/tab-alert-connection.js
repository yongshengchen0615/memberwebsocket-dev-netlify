(function (window) {
 'use strict';
 const maxFrameBytes = 64 * 1024;
 const reconnectLimit = 6;
 const healthyConnectionMs = 30000;
 const idleDenialCodes = new Set(['FRONTDESK_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED','PORTAL_IDLE_REVOKED','PORTAL_IDLE_EXPIRED']);
 const authDenial = (status, code) => ({
  status, code: status === 401 && idleDenialCodes.has(code) ? code : undefined,
 });

 async function httpDenial(response, signal) {
  const status = response.status;
  if (status!==401 || !response.body || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type')||'')) {
   try { await response.body?.cancel(); } catch {}
   return authDenial(status);
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort',cancel,{once:true});
  try {
   const decoder=new TextDecoder();
   let bytes=0, text='';
   while(!signal.aborted) {
    const {done,value}=await reader.read();
    if (done) return authDenial(status,JSON.parse(text+decoder.decode())?.error?.code);
    if ((bytes+=value.length)>4096) break;
    text+=decoder.decode(value,{stream:true});
   }
  } catch {}
  finally {
   signal.removeEventListener('abort',cancel);
   cancel();
   reader.releaseLock();
  }
  return authDenial(status);
 }

 // A bounded, newline-framed UTF-8 stream. A partial frame at EOF is never
 // interpreted as a snapshot, and malformed data never clears a notice.
 async function consume(response, signal, onSnapshot) {
  if (response.status === 401 || response.status === 403) return httpDenial(response,signal);
  if (!response.ok || !response.body ||
      response.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/x-ndjson') {
   try { await response.body?.cancel(); } catch {}
   return 0;
  }
  const reader = response.body.getReader();
  const cancelRead = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancelRead, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let length = 0, text = '';
  try {
   while (!signal.aborted) {
    const { done, value } = await reader.read();
    if (done || signal.aborted) return 0;
    let index = 0;
    while (index < value.length) {
     const ending = value.indexOf(10, index);
     const end = ending < 0 ? value.length : ending;
     length += end - index;
     if (length > maxFrameBytes) return 0;
     text += decoder.decode(value.subarray(index, end), { stream: ending < 0 });
     index = end + 1;
     if (ending < 0) break;
     const frame = JSON.parse(text);
     length = 0; text = '';
     if (frame?.type === 'revoked') return authDenial(frame.status === 401 ? 401 : 403, frame.code);
     if (frame?.type !== 'snapshot') return 0;
     onSnapshot(frame.alertSnapshot);
     if (signal.aborted) return 0;
    }
   }
   return 0;
  } finally {
   signal.removeEventListener('abort', cancelRead);
   cancelRead();
   reader.releaseLock();
  }
 }

 function create({ alert, open, onDenied, onSnapshot, schedule, cancel, initiallyOnline = true }) {
  let scope = null, online = initiallyOnline, operation = null, retry = null, failures = 0;

  function stop() {
   const previous = operation;
   operation = null;
   previous?.abort();
   if (retry !== null) cancel(retry);
   retry = null;
  }

  function clear() {
   stop();
   scope = null;
   failures = 0;
   alert.reset();
  }

  async function connect() {
   if (scope === null || !online || operation || retry !== null || failures >= reconnectLimit) return;
   const generation = new AbortController();
   operation = generation;
   const ownScope = scope;
   let denied = 0, connectedAt = null;
   try {
    const response = await open(ownScope, generation.signal);
    if (operation !== generation) {
     try { await response.body?.cancel(); } catch {}
     return;
    }
    denied = await consume(response, generation.signal, snapshot => {
     if (operation === generation) {
      connectedAt ??= Date.now();
      onSnapshot?.(ownScope, snapshot);
      if (operation === generation) alert.accept(alert.beginRead(), snapshot);
     }
    });
   } catch (error) {
    if (error?.status === 401 || error?.status === 403) denied = authDenial(error.status,error.code);
   } finally {
    if (operation === generation) {
     operation = null;
     if (denied) {
      clear();
      onDenied(ownScope, denied.status, denied.code);
     } else {
      // A baseline immediately followed by a broken upstream is not a
      // healthy stream. Back off instead of repeatedly requesting snapshots.
      if (connectedAt !== null && Date.now() - connectedAt >= healthyConnectionMs) failures = 0;
      if (++failures < reconnectLimit)
       retry = schedule(() => { retry = null; void connect(); }, Math.min(30000, 1000 * 2 ** (failures - 1)));
     }
    }
   }
  }

  function setScope(next) {
   if (scope === next) return;
   clear();
   scope = next;
   if (online) alert.setScope(scope);
   void connect();
  }

  function setOnline(next) {
   if (online === next) return;
   online = next;
   stop();
   failures = 0;
   if (!online) alert.reset();
   else { alert.setScope(scope); void connect(); }
  }

  function resume() {
   if (failures >= reconnectLimit) {
    failures = 0;
    void connect();
   }
  }

  return Object.freeze({ setScope, setOnline, resume, clear });
 }

 function mount({ document, status, open, onDenied, onSnapshot }) {
  if (!status || !window.FrontdeskTabAlert) return null;
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
  const alert = window.FrontdeskTabAlert.create({
   document, status, reducedMotion: () => reduced.matches,
   // timer-policy: animation; reason=alternate a generic tab title while actionable work is pending; cleanup=reset on scope change or pagehide; test=frontdesk_tab_alert.test.js
   schedule: (fn, ms) => window.setTimeout(fn, ms), cancel: id => window.clearTimeout(id),
  });
  const connection = create({
   alert, open, onDenied, onSnapshot, initiallyOnline: window.navigator.onLine !== false,
   // timer-policy: recovery; reason=bounded retry after the authorized stream disconnects; cleanup=clear on scope change or pagehide; test=frontdesk_tab_alert_connection.test.js
   schedule: (fn, ms) => window.setTimeout(fn, ms), cancel: id => window.clearTimeout(id),
  });
  document.addEventListener('visibilitychange', () => {
   alert.syncPresentation();
   if (document.visibilityState === 'visible') connection.resume();
  });
  reduced.addEventListener?.('change', alert.syncPresentation);
  window.addEventListener('offline', () => connection.setOnline(false));
  window.addEventListener('online', () => connection.setOnline(true));
  window.addEventListener('pagehide', connection.clear);
  return connection;
 }

 window.FrontdeskTabAlertConnection = Object.freeze({ create, mount });
})(window);
