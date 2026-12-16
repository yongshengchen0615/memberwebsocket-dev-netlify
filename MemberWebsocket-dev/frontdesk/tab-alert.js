(function (window) {
 'use strict';
 const notices = Object.freeze({
  new: '有新預約待處理',
  modification: '有新預約修改待處理',
  both: '有新預約和修改待處理'
 });

 const ALERT_DURATION_MS = 1200;
 const NORMAL_DURATION_MS = 400;
 const TIMER_SLACK_MS = 300;

 // A snapshot represents all actionable work in one authorized scope, never
 // just the visible technician or the first page of booking details.
 function create({ document, status, reducedMotion, schedule, cancel, now = () => window.performance?.now() ?? Date.now() }) {
  let previous = null, active = new Map(), overflowPending = false;
  let message = '', originalTitle = '', managedTitle = null;
  let timer = null, phase = 0;
  let scope = null, readEpoch = {}, issued = 0, accepted = 0;

  function rememberTitle() {
   if (managedTitle === null || document.title !== managedTitle) originalTitle = document.title;
  }

  function paintTitle(text) {
   rememberTitle();
   document.title = text || originalTitle;
   managedTitle = text ? document.title : null;
  }

  function stopFlash() {
   phase++;
   if (timer !== null) cancel(timer);
   timer = null;
  }

  function shouldPresent() {
   return Boolean(message) && (message !== notices.modification || document.visibilityState === 'hidden');
  }

  function flash(show, epoch) {
   if (epoch !== phase) return;
   timer = null;
   if (!shouldPresent() || reducedMotion()) {
    syncPresentation();
    return;
   }
   paintTitle(show ? message : '');
   const duration = show ? ALERT_DURATION_MS : NORMAL_DURATION_MS;
   const deadline = now() + duration + TIMER_SLACK_MS;
   timer = schedule(() => {
    if (epoch !== phase) return;
    if (now() <= deadline || document.visibilityState !== 'hidden' || !shouldPresent() || reducedMotion()) {
     flash(!show, epoch);
     return;
    }
    // Background timers may be clamped. Keep the alert readable rather than
    // leaving the normal title up for another clamped interval.
    timer = null;
    paintTitle(message);
   }, duration);
  }

  function syncPresentation() {
   stopFlash();
   if (!shouldPresent()) return paintTitle('');
   if (reducedMotion()) return paintTitle(message);
   flash(true, phase);
  }

  function setMessage(next) {
   if (next === message) return;
   message = next;
   status.textContent = next;
   status.hidden = !next;
   syncPresentation();
  }

  function paintActive() {
   const kinds = new Set(active.values());
   if (overflowPending) kinds.add('new');
   setMessage(kinds.size > 1 ? notices.both : notices[kinds.values().next().value] || '');
  }

  function reconcile(rows) {
   if (!Array.isArray(rows)) return false;
   const next = new Map();
   for (const row of rows) {
    const { key, kind } = row || {};
    if (typeof key !== 'string' || !key || next.has(key) ||
        (kind !== 'new' && kind !== 'modification')) return false;
    next.set(key, kind);
   }
   if (previous) {
    for (const [key, kind] of active) if (next.get(key) !== kind) active.delete(key);
   }
   // Pending confirmations represent current work, including the first snapshot.
   // Keep the separate event-based rule for changes awaiting modification review.
   for (const [key, kind] of next) {
    if (kind === 'new' || (previous && previous.get(key) !== kind)) active.set(key, kind);
   }
   overflowPending = false;
   previous = next;
   paintActive();
   return true;
  }

  function setScope(next) {
   if (next === scope) return;
   reset();
   scope = next;
  }

  function beginRead() {
   return scope === null ? null : { epoch: readEpoch, sequence: ++issued };
  }

  // Only a complete, still-authorized read can resolve pending work. A page
  // of booking cards, a transport hint or a temporary error is not a read.
  function accept(ticket, snapshot) {
   if (scope === null || ticket?.epoch !== readEpoch || !Number.isSafeInteger(ticket.sequence) ||
       ticket.sequence <= accepted || ticket.sequence > issued || typeof snapshot?.complete !== 'boolean') return false;
   const grant=snapshot.bookingViews;
   if (typeof grant?.allowConfirmedBookings === 'boolean' && grant.allowModificationReview === false) {
    // An authenticated scope can narrow even when the remaining queue is too
    // large for a complete snapshot. Preserve unrelated authorized alerts.
    for (const [key, kind] of active) if (kind === 'modification') active.delete(key);
    paintActive();
   }
   if (!snapshot.complete) {
    if (!Array.isArray(snapshot.rows) || snapshot.rows.length || typeof snapshot.hasPendingConfirmation !== 'boolean') return false;
    overflowPending = snapshot.hasPendingConfirmation;
    if (!overflowPending) for (const [key, kind] of active) if (kind === 'new') active.delete(key);
    paintActive();
    accepted = ticket.sequence;
    return true;
   }
   if (!reconcile(snapshot.rows)) return false;
   accepted = ticket.sequence;
   return true;
  }

  function reset() {
   scope = null;
   readEpoch = {};
   issued = accepted = 0;
   previous = null;
   overflowPending = false;
   active = new Map();
   setMessage('');
   stopFlash();
   paintTitle('');
  }

  return Object.freeze({ setScope, beginRead, accept, syncPresentation, reset });
 }

 window.FrontdeskTabAlert = Object.freeze({ create });
})(window);
