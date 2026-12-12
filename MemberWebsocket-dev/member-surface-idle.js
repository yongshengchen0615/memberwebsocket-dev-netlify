(function (host) {
  'use strict';

  const LIMIT = 15 * 60 * 1000;
  const ACTIVITY = ['pointerdown', 'click', 'keydown', 'input', 'wheel', 'touchmove'];
  const RESUME = ['visibilitychange', 'pageshow', 'focus', 'storage'];
  const CAPTURE = { capture: true, passive: true };

  function create({ scope, onExpire }) {
    const key = 'member-surface-idle-v1:' + encodeURIComponent(scope);
    let fallback = null, generation = '', deadline = 0, timer = null;

    function read() {
      try {
        const state = JSON.parse(host.localStorage.getItem(key) || 'null');
        if (state && typeof state.generation === 'string' && Number.isFinite(state.lastActive)) return state;
      } catch (_) { return fallback; }
      return null;
    }

    function write(state) {
      fallback = state;
      try { host.localStorage.setItem(key, JSON.stringify(state)); } catch (_) {}
    }

    function alive(state, now) {
      return Boolean(state && now >= state.lastActive && now - state.lastActive < LIMIT);
    }

    function clearAlarm() {
      if (timer !== null) host.clearTimeout(timer);
      timer = null;
      deadline = 0;
    }

    function stop() {
      if (!generation) return;
      generation = '';
      clearAlarm();
      for (const event of ACTIVITY) host.removeEventListener(event, record, CAPTURE);
      for (const event of RESUME) host.removeEventListener(event, resume, CAPTURE);
    }

    function arm(at, now) {
      if (timer !== null && deadline <= at) return;
      clearAlarm();
      deadline = at;
      // timer-policy: deadline; reason=member inactivity expires even without further input; cleanup=stop clears alarm and listeners on session termination; test=tests/member_surface_idle.test.js
      timer = host.setTimeout(() => { timer = null; active(); }, Math.max(0, at - now));
    }

    function check(state, now) {
      if (!generation) return false;
      if (state?.generation !== generation || !alive(state, now)) {
        stop();
        onExpire();
        return false;
      }
      return true;
    }

    function active() {
      const state = read(), now = Date.now();
      if (!check(state, now)) return false;
      arm(state.lastActive + LIMIT, now);
      return true;
    }

    function resume(event) {
      if (event?.type === 'storage' && event.key !== key && event.key !== null) return;
      active();
    }

    function record(event) {
      if (!event.isTrusted || host.document.hidden) return;
      const state = read(), now = Date.now();
      if (!check(state, now)) return;
      if (state.lastActive !== now) write({ generation, lastActive: now });
      arm(now + LIMIT, now);
    }

    // Prepare before async LINE verification. Finishing old async work must not
    // recreate a session that expired while a page was loading.
    function prepare({ explicit = false } = {}) {
      const state = read(), now = Date.now();
      if (alive(state, now)) return { previous: state.generation, fresh: false };
      if (state && !explicit) return null;
      return { previous: state?.generation || '', fresh: true };
    }

    function start(attempt) {
      if (!attempt) return false;
      let state = read();
      const now = Date.now();
      if (attempt.fresh && (state?.generation || '') === attempt.previous && !alive(state, now)) {
        state = { generation: host.crypto.randomUUID(), lastActive: now };
        write(state);
      } else if (!alive(state, now) || (attempt.previous && state.generation !== attempt.previous)) {
        return false;
      }
      stop();
      generation = state.generation;
      for (const event of ACTIVITY) host.addEventListener(event, record, CAPTURE);
      for (const event of RESUME) host.addEventListener(event, resume, CAPTURE);
      arm(state.lastActive + LIMIT, now);
      return true;
    }

    return { prepare, start, active, stop };
  }

  function createPage(config, onExpire) {
    const doc = host.document;
    const scope = String(config.supabaseUrl || '') + ':' + (config.business || host.BusinessContext?.slug || '');
    const intentKey = 'member-surface-idle-resume-v1:' + encodeURIComponent(scope);
    const message = '已閒置 15 分鐘，請重新登入此頁面。';

    function show(proceed) {
      for (const dialog of doc.querySelectorAll('dialog[open]')) dialog.close?.();
      let view = doc.getElementById('memberIdleView');
      if (!view) {
        view = doc.createElement('main');
        view.id = 'memberIdleView';
        view.setAttribute('aria-labelledby', 'memberIdleHeading');
        const heading = doc.createElement('h1');
        heading.id = 'memberIdleHeading';
        heading.textContent = message;
        const note = doc.createElement('p');
        note.textContent = '只結束此網站的登入，不會登出 LINE。';
        const button = doc.createElement('button');
        button.type = 'button';
        button.textContent = '重新登入';
        view.append(heading, note, button);
        doc.body.append(view);
      }
      doc.body.setAttribute('data-member-idle-locked', '');
      const button = view.querySelector('button');
      button.onclick = (event) => {
        if (!event.isTrusted) return;
        button.onclick = null;
        button.disabled = true;
        button.textContent = '正在登入…';
        proceed();
      };
      button.disabled = false;
      button.textContent = '重新登入';
      button.focus({ preventScroll: true });
    }

    function dismiss() {
      doc.getElementById('memberIdleView')?.remove();
      doc.body.removeAttribute('data-member-idle-locked');
      try { host.sessionStorage.removeItem(intentKey); } catch (_) {}
    }

    function setIntent() {
      try { host.sessionStorage.setItem(intentKey, JSON.stringify([host.location.pathname, Date.now()])); } catch (_) {}
    }

    function hasIntent() {
      try {
        const [path, time] = JSON.parse(host.sessionStorage.getItem(intentKey) || '[]');
        const age = Date.now() - time;
        return host.location.pathname === path && age >= 0 && age < 300_000;
      } catch (_) { return false; }
    }

    function lock() {
      show(() => { setIntent(); host.location.reload(); });
    }

    const timer = create({ scope, onExpire: () => { onExpire(); lock(); } });
    return {
      prepare: async () => {
        const current = timer.prepare();
        if (current) return { ticket: current, resume: false };
        if (!hasIntent()) await new Promise(resolve => show(() => { setIntent(); resolve(); }));
        return { ticket: timer.prepare({ explicit: true }), resume: true };
      },
      start: attempt => {
        if (!timer.start(attempt.ticket)) { lock(); return false; }
        dismiss();
        return true;
      },
      active: timer.active,
      stop: timer.stop,
      lock
    };
  }

  host.MemberSurfaceIdle = { create, createPage };
})(window);
