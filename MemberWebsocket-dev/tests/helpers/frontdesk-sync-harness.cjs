const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { flush } = require('./realtime-lifecycle-harness.cjs');
function frontdeskSyncHarness(source) {
  const app = source || fs.readFileSync(path.join(__dirname, '../../frontdesk/app.js'), 'utf8');
  const start = app.indexOf(' const canSync='), end = app.indexOf(' // The rejection dialog', start);
  const codeStart = app.indexOf(' const codeForm='), codeEnd = app.indexOf(' if(codeForm&&codeDialog)', codeStart);
  if (codeStart < 0 || codeEnd < codeStart) throw Error('FRONTDESK_CODE_BOUNDARY_MISSING');
  const pickerStart = app.indexOf(' let returnPickerFocus=');
  const pickerEnd = app.indexOf(' function lock(', pickerStart);
  if (pickerStart < 0 || pickerEnd < pickerStart) throw Error('FRONTDESK_PICKER_BOUNDARY_MISSING');
  const denialStart = app.indexOf(' async function reconcileReviewDenial(');
  const denialEnd = app.indexOf(' function confirmFrontdeskReview(', denialStart);
  const eventHook = app.lastIndexOf(" document.addEventListener('visibilitychange'");
  const idleReturn = app.lastIndexOf(' function resumeIdleAfterReturn(', eventHook);
  const eventsStart = idleReturn>=0?idleReturn:eventHook;
  const eventsEnd = app.indexOf(" window.addEventListener('pageshow'", eventsStart);
  if (start < 0 || end < start || denialStart < 0 || denialEnd < denialStart || eventsStart < 0 || eventsEnd < eventsStart) throw Error('FRONTDESK_SYNC_BOUNDARY_MISSING');
  const timers = new Map(), listeners = new Map(), probes = [], loads = [], heldLoads = [], stateReads = [], failures = [], alertClears = [], viewChanges = [];
  let now = 0, timerId = 0, holdLoad = false;
  const events = prefix => ({
    addEventListener(type, fn) { listeners.set(prefix + type, fn); },
  });
  const codes = {
    frontdeskCodeSearch: { querySelector: () => codes.submit }, submit: {}, frontdeskCodes: { value: '' },
    frontdeskCodeResults: { open: false }, frontdeskCodeRows: { replaceChildren() {} },
    frontdeskCodeConfirm: {}, frontdeskCodeStatus: {}, frontdeskCodeTitle: {}, frontdeskCodeHint: {},
  };
  const document = { ...events('d:'), visibilityState: 'visible', getElementById: id => codes[id] }, navigator = { onLine: true };
  const context = {
    verifiedStaffId: 'reviewer', statusTabs: null, viewPicker: { disabled: true }, editAttempt: null, scopeRefresh: null,
    acceptBookingViewFlags(flags) {
      if (!flags) return false;
      viewChanges.push(flags);
      return true;
    },
    tabAlert: { clear() { alertClears.push(now); } },
    window: events('w:'), document, navigator, idToken: 'synthetic-staff', idleSession: null, idleExpired:false,idleWasHidden:false,idleWasBlurred:false,idleReturnPending:false,cacheReturn:null,idleMessage:'synthetic idle', busy: false, pending: new Map(), pendingReads: new Map(), pendingAfterIdle: false, activeTech: null, historyLoaded: false, epoch: 0, status: {},
    setTimeout(fn, delay) { const key = ++timerId; timers.set(key, { fn, at: now + delay }); return key; },
    clearTimeout(key) { timers.delete(key); },
    request(action, options) { return new Promise((resolve, reject) => (action==='frontdesk.bootstrap'?stateReads:probes).push({ action, options, resolve, reject })); },
    load() { loads.push(now); return holdLoad ? new Promise(resolve => heldLoads.push(resolve)) : Promise.resolve(true); },
    authError(code, message) { return { code, message, denied: true }; },
    pendingRedirectUrl() { return null; },
    failure(error) { failures.push(error); context.epoch++; context.stop(); },
  };
  const declarations = / let syncTimer=[^;]+;/.exec(app)?.[0];
  vm.runInNewContext(declarations + app.slice(codeStart, codeEnd) + app.slice(pickerStart, pickerEnd) + app.slice(start, end) + app.slice(denialStart, denialEnd) + app.slice(eventsStart, eventsEnd) +
    '\nthis.start=startSync;this.stop=stopSync;', context);
  return {
    document, navigator, probes, stateReads, loads, failures, timers, context, alertClears, viewChanges,
    start: context.start, stop: context.stop,
    emit(type, documentEvent = false) { listeners.get((documentEvent ? 'd:' : 'w:') + type)?.(); },
    holdLoad() { holdLoad = true; },
    async finishLoad() { holdLoad = false; for (const resolve of heldLoads.splice(0)) resolve(true); await flush(); },
    async tick(ms = 0) {
      await flush(); const endTime = now + ms;
      for (let i = 0; i < 100; i++) {
        const next = [...timers].filter(([, timer]) => timer.at <= endTime).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at; timers.delete(next[0]); next[1].fn(); await flush();
      }
      now = endTime; await flush();
    },
  };
}
module.exports = { frontdeskSyncHarness };
