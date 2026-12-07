(() => {
  'use strict';
  // A scroll by itself is not evidence of user intent (focus, resize, opening
  // a participant, and restoring the dialog can all scroll programmatically).
  function install(scroller, missingFields, isActive = () => true) {
    const panel = scroller.closest('#appointmentPanel');
    const viewport = window.visualViewport;
    let pending = null, touch = null, gesture = null, frame = 0, notice = null, noticeField = null;
    let deferredTouchField = null, quietTimer = 0;
    let observedScrollTop = scroller.scrollTop;
    const tolerance = 4;
    const edge = () => {
      const bounds = scroller.getBoundingClientRect();
      const visualTop = viewport?.offsetTop || 0;
      return {
        top: Math.max(visualTop, bounds.top + scroller.clientTop),
        bottom: Math.min(visualTop + (viewport?.height || innerHeight), bounds.top + scroller.clientTop + scroller.clientHeight),
        width: scroller.clientWidth, height: scroller.clientHeight,
        scale: viewport?.scale || 1,
      };
    };
    const invalidate = () => { pending = null; };
    function cancelDeferredTouch() {
      deferredTouchField = null;
      clearTimeout(quietTimer);
      quietTimer = 0;
    }
    function clearNotice() {
      cancelDeferredTouch();
      notice?.remove();
      notice = null; noticeField = null;
      invalidate();
    }
    function returnToField(missed) {
      if (!isActive() || !missed?.element.isConnected || !missed.element.getClientRects().length || document.hidden ||
          panel?.classList.contains('hidden') || !missingFields().some(({element})=>element===missed.element)) return;
      clearNotice();
      const field = missed.element;
      notice = document.createElement('p');
      notice.className = 'booking-required-scroll-notice';
      notice.setAttribute('role','status');
      noticeField = field;
      field.before(notice);
      notice.textContent = missed.message;
      scroller.scrollTo({top:scroller.scrollTop + notice.getBoundingClientRect().top - edge().top - 8,behavior:'instant'});
    }
    function finishTouchReturn() {
      if (touch) return;
      const missed=deferredTouchField;
      if (pending?.gesture.type === 'touch') invalidate();
      cancelDeferredTouch();
      returnToField(missed);
    }
    function queueTouchReturn() {
      if (touch || (!deferredTouchField && pending?.gesture.type !== 'touch')) return;
      clearTimeout(quietTimer);
      // Mobile inertia must finish before the one return, or it can carry the
      // field back out of view. This is the one-shot fallback for older LINE
      // webviews without scrollend; scroll, cancel and pagehide reset it.
      // timer-policy: debounce; reason=end touch intent and return once after native inertia; cleanup=scrollend, new input, viewport changes or pagehide; test=MemberWebsocket-dev/tests/browser/booking-group-guidance.spec.cjs
      quietTimer = window.setTimeout(finishTouchReturn, 140);
    }
    const isEditable = el => el?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable="false"])');
    const obstructed = el => {
      const dialog = el?.closest?.('dialog, [role="dialog"]');
      return dialog && dialog !== panel && !dialog.contains(scroller);
    };
    function track(event, type, delta) {
      if (!isActive() || !event.isTrusted || event.defaultPrevented || document.hidden || obstructed(event.target)
          || (type === 'key' && (isEditable(event.target) || event.target?.closest?.('summary, button, a')))) return;
      if (!scroller.clientHeight || !scroller.getClientRects().length || panel?.classList.contains('hidden')) return;
      const now = performance.now();
      if (gesture?.type !== type || (type === 'wheel' && now - gesture.last > 250)) gesture = {type,last:now,used:false};
      gesture.last = now;
      if (delta <= 0 || gesture.used) { invalidate(); return; }
      const visible = edge();
      const currentScrollTop = scroller.scrollTop;
      // A passive wheel/touch handler may run after compositor movement,
      // but before the matching scroll event. Use the previous dispatched
      // scroll offset to reconstruct which bounds crossed the viewport.
      const scrollTop = Math.min(observedScrollTop,currentScrollTop);
      const travelled = currentScrollTop - scrollTop;
      pending = {gesture, visible, scrollTop, time:now,
        fields:missingFields().filter(({element}) => element.getClientRects().length).map(item => {
          const bounds = item.element.getBoundingClientRect();
          return {...item,bottom:bounds.bottom+travelled,top:bounds.top+travelled,position:bounds.bottom+currentScrollTop};
        }).filter(item => item.bottom > visible.top+1 && item.top < visible.bottom)};
    }
    scroller.addEventListener('wheel', event => {
      if (pending?.gesture.type === 'touch' || deferredTouchField) cancelIntent();
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) { invalidate(); return; }
      track(event, 'wheel', event.deltaY);
    }, {passive:true});
    scroller.addEventListener('touchstart', event => {
      invalidate(); cancelDeferredTouch(); gesture = null;
      touch = isActive() && event.isTrusted && event.touches.length === 1 ? event.touches[0] : null;
    }, {passive:true});
    scroller.addEventListener('touchmove', event => {
      const next = event.touches.length === 1 ? event.touches[0] : null;
      if (!touch || !next || next.identifier !== touch.identifier) { touch = null; cancelIntent(); return; }
      const dy = touch.clientY - next.clientY, dx = touch.clientX - next.clientX;
      touch = next;
      if (Math.abs(dy) > Math.abs(dx)) {
        if(dy<0)cancelDeferredTouch();
        track(event, 'touch', dy);
      }
      else if (dx !== 0) cancelIntent();
    }, {passive:true});
    scroller.addEventListener('touchend', () => { touch = null; queueTouchReturn(); }, {passive:true});
    scroller.addEventListener('touchcancel', () => { touch = null; cancelIntent(); }, {passive:true});
    scroller.addEventListener('scrollend',finishTouchReturn,{passive:true});
    scroller.addEventListener('keydown', event => {
      if (pending?.gesture.type === 'touch' || deferredTouchField) cancelIntent();
      if (!event.repeat) gesture = null;
      if (!event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowDown','PageDown','End',' '].includes(event.key))
        track(event, 'key', 1);
      else invalidate();
    });
    scroller.addEventListener('scroll', () => {
      observedScrollTop = scroller.scrollTop;
      if (!isActive()) { cancelIntent(); return; }
      queueTouchReturn();
      if (!pending || frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const sample = pending;
        if (!isActive() || !sample || sample.gesture.used ||
            (sample.gesture.type !== 'touch' && performance.now() - sample.time > 350)) return;
        const next = edge(), position = scroller.scrollTop;
        if (Math.abs(next.top-sample.visible.top)>tolerance || Math.abs(next.bottom-sample.visible.bottom)>tolerance ||
            next.width!==sample.visible.width || next.height!==sample.visible.height || next.scale!==sample.visible.scale) {
          cancelIntent(); return;
        }
        if (position <= sample.scrollTop + 1) return;
        const current = new Set(missingFields().map(({element})=>element));
        const missed = sample.fields.find(({element,position:oldPosition}) => {
          if (!current.has(element) || !element.isConnected || !element.getClientRects().length) return false;
          const bottom = element.getBoundingClientRect().bottom;
          return bottom <= next.top+1 && Math.abs(oldPosition-bottom-position) <= tolerance;
        });
        if (!missed) return;
        sample.gesture.used = true;
        if (sample.gesture.type==='touch') {
          deferredTouchField=missed;
          queueTouchReturn();
        } else {
          returnToField(missed);
        }
      });
    }, {passive:true});
    const cancelIntent=()=>{invalidate();cancelDeferredTouch();};
    for (const event of ['focusin','pointerdown','click','change','input']) scroller.addEventListener(event,cancelIntent,true);
    function cancelLayoutIntent() {
      if (isActive()) cancelIntent();
      else clearNotice();
    }
    for (const event of ['resize','orientationchange','pagehide']) window.addEventListener(event,cancelLayoutIntent);
    viewport?.addEventListener('resize',cancelIntent);
    viewport?.addEventListener('scroll',cancelIntent);
    if (panel && typeof MutationObserver === 'function') {
      new MutationObserver(() => {
        if (panel.hidden || panel.classList.contains('hidden')) clearNotice();
      }).observe(panel,{attributes:true,attributeFilter:['class','hidden']});
    }
    return {
      refresh: () => {
        cancelIntent();
        if (noticeField && (!noticeField.isConnected || !missingFields().some(({element})=>element===noticeField))) clearNotice();
      },
      clear: clearNotice,
    };
  }
  function installBookingDialog(body, missingFields) {
    const card = body.closest('.booking-selection-modal-card');
    // Desktop scrolls the card. The mobile stylesheet switches scrolling
    // to the body; check the live CSS so breakpoint changes follow suit.
    const bodyScrolls = () => ['auto','scroll'].includes(getComputedStyle(body).overflowY);
    const guards = [install(body, missingFields, () => !card || bodyScrolls())];
    if (card) guards.push(install(card, missingFields, () => !bodyScrolls()));
    return {
      refresh: () => guards.forEach(guard => guard.refresh()),
      clear: () => guards.forEach(guard => guard.clear()),
    };
  }
  window.BookingRequiredScroll=Object.freeze({install,installBookingDialog});
})();
