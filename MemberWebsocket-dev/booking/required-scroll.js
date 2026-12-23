(() => {
  'use strict';
  // A scroll by itself is not evidence of user intent (focus, resize, opening
  // a participant, and restoring the dialog can all scroll programmatically).
  function install(scroller, missingFields, isActive = () => true) {
    const panel = scroller.closest('#appointmentPanel');
    const viewport = window.visualViewport;
    // Explicit removal keeps listeners scoped even when the DOM and fetch
    // use different AbortController implementations.
    const listeners = [];
    function listen(target, type, handler, options) {
      if (!target) return;
      target.addEventListener(type, handler, options);
      listeners.push(() => target.removeEventListener(type, handler, options?.capture === true));
    }
    let watcher;
    let pending = null, touch = null, gesture = null, frame = 0, notice = null, noticeField = null;
    let heldTouchTop = null, quietTimer = 0;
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
    function releaseTouchIntent() {
      heldTouchTop = null;
      clearTimeout(quietTimer);
      quietTimer = 0;
    }
    function clearNotice() {
      releaseTouchIntent();
      notice?.remove();
      noticeField?.classList.remove('booking-required-field-outline');
      notice = null; noticeField = null;
      invalidate();
    }
    function returnToField(missed) {
      if (!isActive() || !missed?.element.isConnected || !missed.element.getClientRects().length || document.hidden ||
          panel?.classList.contains('hidden')) return null;
      const latest = missingFields().find(({element})=>element===missed.element);
      if (!latest) return null;
      const target = latest.reveal ? latest.reveal() : latest;
      if (!target?.element?.getClientRects().length) return null;
      const field = target.element;
      // Keep a live notice in place on repeated attempts so it is not
      // re-announced on every wheel event.
      if (noticeField !== field || !notice?.isConnected || notice.textContent !== target.message) {
        clearNotice();
        notice = document.createElement('p');
        notice.className = 'booking-required-scroll-notice';
        notice.setAttribute('role','status');
        notice.setAttribute('aria-atomic','true');
        noticeField = field;
        field.before(notice);
        notice.textContent = target.message;
        field.classList.add('booking-required-field-outline');
        if (latest.reveal || target.focusNotice) {
          notice.tabIndex=-1;
          notice.focus({preventScroll:true});
        }
      }
      const top=scroller.scrollTop + notice.getBoundingClientRect().top - edge().top - 8;
      if(typeof scroller.scrollTo==='function')scroller.scrollTo({top,behavior:'instant'});
      else scroller.scrollTop=top;
      return scroller.scrollTop;
    }
    function finishTouchIntent() {
      if (touch) return;
      if (pending?.gesture.type === 'touch') invalidate();
      releaseTouchIntent();
    }
    function queueTouchExpiry() {
      if (touch || (heldTouchTop === null && pending?.gesture.type !== 'touch')) return;
      clearTimeout(quietTimer);
      // Expire touch intent after a quiet period. Detection and return never wait for this timer.
      // timer-policy: debounce; reason=release the touch guard after momentum stops on webviews without scrollend; cleanup=scrollend, new input, viewport changes or pagehide; test=MemberWebsocket-dev/tests/browser/booking-group-guidance.spec.cjs
      quietTimer = window.setTimeout(finishTouchIntent, 140);
    }
    const focusedSelect = el => el?.closest?.('select') === document.activeElement;
    const isEditable = el => el?.closest?.('input, select, textarea, [contenteditable]:not([contenteditable="false"])');
    const obstructed = el => {
      const dialog = el?.closest?.('dialog, [role="dialog"]');
      return dialog && dialog !== panel && !dialog.contains(scroller);
    };
    function track(event, type, delta) {
      if (!isActive() || !event.isTrusted || event.defaultPrevented || document.hidden || obstructed(event.target)
          || focusedSelect(event.target)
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
      const atEnd = currentScrollTop >= scroller.scrollHeight - scroller.clientHeight - 1;
      // An expanded field or a collapsed guest's summary can start below
      // the viewport and cross it during native scroll momentum. Sample
      // both; queueCheck still requires a real crossing and unchanged layout.
      pending = {gesture, visible, scrollTop, time:now, atEnd,
        fields:missingFields().filter(({element}) => element.getClientRects().length).map(item => {
          const bounds = item.element.getBoundingClientRect();
          return {...item,bottom:bounds.bottom+travelled,top:bounds.top+travelled,position:bounds.bottom+currentScrollTop};
        })};
      // A later click or layout change can leave an unfinished field above
      // the viewport. At the scroll limit a new gesture may emit no scroll.
      if (atEnd && pending.fields.some(item => item.bottom <= visible.top+1)) queueCheck();
    }
    listen(scroller, 'wheel', event => {
      if (pending?.gesture.type === 'touch' || heldTouchTop !== null) cancelIntent();
      if (event.ctrlKey || event.metaKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) { invalidate(); return; }
      track(event, 'wheel', event.deltaY);
    }, {passive:true});
    listen(scroller, 'touchstart', event => {
      invalidate(); releaseTouchIntent(); gesture = null;
      touch = isActive() && event.isTrusted && event.touches.length === 1 ? event.touches[0] : null;
    }, {passive:true});
    listen(scroller, 'touchmove', event => {
      const next = event.touches.length === 1 ? event.touches[0] : null;
      if (!touch || !next || next.identifier !== touch.identifier) { touch = null; cancelIntent(); return; }
      const dy = touch.clientY - next.clientY, dx = touch.clientX - next.clientX;
      touch = next;
      if (Math.abs(dy) > Math.abs(dx)) {
        if(dy<0)releaseTouchIntent();
        track(event, 'touch', dy);
      }
      else if (dx !== 0) cancelIntent();
    }, {passive:true});
    listen(scroller, 'touchend', () => { touch = null; queueTouchExpiry(); }, {passive:true});
    listen(scroller, 'touchcancel', () => { touch = null; cancelIntent(); }, {passive:true});
    listen(scroller, 'scrollend',() => {
      // An instant correction can emit its own scrollend while stale native
      // momentum is still arriving. Keep this one gesture clamped until quiet.
      if (heldTouchTop === null) finishTouchIntent();
    },{passive:true});
    listen(scroller, 'keydown', event => {
      if (isEditable(event.target)) { cancelForControl(event); return; }
      if (pending?.gesture.type === 'touch' || heldTouchTop !== null) cancelIntent();
      if (!event.repeat) gesture = null;
      if (!event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && ['ArrowDown','PageDown','End',' '].includes(event.key))
        track(event, 'key', 1);
      else invalidate();
    });
    listen(scroller, 'scroll', () => {
      observedScrollTop = scroller.scrollTop;
      if (!isActive()) { cancelIntent(); return; }
      if (heldTouchTop !== null) {
        if (observedScrollTop > heldTouchTop + 1) {
          scroller.scrollTo({top:heldTouchTop,behavior:'instant'});
          queueTouchExpiry();
        }
        return;
      }
      queueTouchExpiry();
      queueCheck();
    }, {passive:true});
    function queueCheck() {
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
        if (position <= sample.scrollTop + 1 &&
            !(sample.atEnd && Math.abs(position - sample.scrollTop) <= 1)) return;
        const current = new Set(missingFields().map(({element})=>element));
        const missed = sample.fields.find(({element,position:oldPosition}) => {
          if (!current.has(element) || !element.isConnected || !element.getClientRects().length) return false;
          const bottom = element.getBoundingClientRect().bottom;
          return bottom <= next.top+1 && Math.abs(oldPosition-bottom-position) <= tolerance;
        });
        if (!missed) return;
        invalidate();
        // Clamp only a touch fling. A wheel or key may start another attempt
        // before its burst ends, and it must still stop at the same field.
        if (sample.gesture.type === 'touch') sample.gesture.used = true;
        const correctedTop = returnToField(missed);
        if (sample.gesture.type === 'touch' && correctedTop !== null) {
          heldTouchTop = correctedTop;
          queueTouchExpiry();
        }
      });
    }
    const cancelIntent=()=>{invalidate();releaseTouchIntent();};
    function cancelForControl(event) {
      cancelIntent();
      // Opening/operating the native technician picker is not an attempt to
      // go on to services. Remove any earlier service prompt at that point.
      if (event.isTrusted && event.target?.closest?.('.participant-technician-field select') &&
          noticeField?.matches('.service-picker-fieldset')) clearNotice();
    }
    for (const event of ['focusin','pointerdown','click','change','input']) listen(scroller, event,cancelForControl,{capture:true});
    function cancelLayoutIntent() {
      if (isActive()) cancelIntent();
      else clearNotice();
    }
    for (const event of ['resize','orientationchange','pagehide']) listen(window,event,cancelLayoutIntent);
    listen(viewport,'resize',cancelIntent);
    listen(viewport,'scroll',cancelIntent);
    if (panel && typeof MutationObserver === 'function') {
      watcher = new MutationObserver(() => {
        if (panel.hidden || panel.classList.contains('hidden')) clearNotice();
      });
      watcher.observe(panel,{attributes:true,attributeFilter:['class','hidden']});
    }
    return {
      refresh: () => {
        cancelIntent();
        if (noticeField && (!noticeField.isConnected || !missingFields().some(({element})=>element===noticeField))) clearNotice();
      },
      clear: clearNotice,
      // An explicit next/submit attempt needs the same reveal and notice as
      // a genuine scroll crossing; other callers still use scroll intent.
      focusFirst: () => {
        const first=missingFields()[0];
        return first && returnToField(first)!==null;
      },
      dispose: () => {
        for (const remove of listeners.splice(0)) remove();
        watcher?.disconnect();
        cancelAnimationFrame(frame);
        clearNotice();
      },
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
