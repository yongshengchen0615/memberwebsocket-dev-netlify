(function (host) {
  'use strict';

  const ACTIVITY = ['pointerdown', 'click', 'keydown', 'input', 'wheel', 'touchmove'];
  const RESUME = ['visibilitychange', 'pageshow', 'focus', 'storage'];
  const RETURN_INPUT = ['pointerdown','click','keydown'];
  const RETURN_EVENTS = ['visibilitychange','blur','focus','pageshow','online',...RETURN_INPUT];
  // Ignore the compatibility click following a pointerdown. Keyboard and
  // assistive activation can still deliver a standalone click.
  const deliberate = event => event?.isTrusted === true && RETURN_INPUT.includes(event.type) &&
    !event.repeat && (event.type !== 'click' || !host.PointerEvent || !event.detail);
  // Capture also sees ordinary focus changes inside the document. Those
  // must never count as leaving or returning to the browser window.
  const fieldFocus = event => (event?.type === 'focus' || event?.type === 'blur') &&
    event.target && event.target !== host;
  const CAPTURE = { capture: true, passive: true };

  function create({ scope, onExpire, onActivity, minutes = 15 }) {
    const limit=(Number.isSafeInteger(minutes)&&minutes>0?minutes:15)*60_000;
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
      return Boolean(state && now >= state.lastActive && now - state.lastActive < limit);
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
      timer = host.setTimeout(() => { timer = null; active(); }, Math.min(2147483647, Math.max(0, at - now)));
    }

    function check(state, now, event) {
      if (!generation) return false;
      if (state?.generation !== generation || !alive(state, now)) {
        stop();
        onExpire(event);
        return false;
      }
      return true;
    }

    function active(event) {
      const state = read(), now = Date.now();
      if (!check(state, now, event)) return false;
      arm(state.lastActive + limit, now);
      return true;
    }

    function resume(event) {
      if (event?.type === 'storage' && event.key !== key && event.key !== null) return;
      active(event);
    }

    function record(event) {
      if (!event.isTrusted || host.document.hidden) return;
      const state = read(), now = Date.now();
      // A suspended timer can discover expiry on the first tap itself.
      // Forward that intent to the locked page, never to the expired session.
      if (!check(state, now, event)) return;
      if (state.lastActive !== now) write({ generation, lastActive: now });
      arm(now + limit, now);
      onActivity?.();
    }

    // Prepare before async LINE verification. Finishing old async work must not
    // recreate a session that expired while a page was loading.
    function prepare({ explicit = false } = {}) {
      const state = read(), now = Date.now();
      if (alive(state, now)) return { previous: state.generation, generation:state.generation, fresh: false };
      if (state && !explicit) return null;
      return { previous: state?.generation || '', generation:host.crypto.randomUUID(), fresh: true };
    }

    // Called only after the server verifies a fresh begin belongs to a
    // different actor in this exact scope. Do not write until its retry is
    // authorized, and never renew the prior actor's live generation.
    function rotate(attempt) {
      const state=read(),now=Date.now();
      if(!attempt||attempt.fresh||state?.generation!==attempt.generation||!alive(state,now))return null;
      return {previous:state.generation,generation:host.crypto.randomUUID(),fresh:true,rotation:true};
    }

    function start(attempt) {
      if (!attempt) return false;
      let state = read();
      const now = Date.now();
      if (attempt.fresh && (state?.generation || '') === attempt.previous && (attempt.rotation?alive(state,now):!alive(state, now))) {
        state = { generation:attempt.generation, lastActive: now };
        write(state);
      } else if (!alive(state, now) || state.generation !== attempt.generation) {
        return false;
      }
      stop();
      generation = state.generation;
      for (const event of ACTIVITY) host.addEventListener(event, record, CAPTURE);
      for (const event of RESUME) host.addEventListener(event, resume, CAPTURE);
      arm(state.lastActive + limit, now);
      return true;
    }

    function invalidate(attempt){
      const state=read(),expected=attempt?.generation||generation;
      if(expected&&state?.generation===expected)write({generation:expected,lastActive:Date.now()-limit});
      stop();
    }
    return { prepare, rotate, start, active, stop, invalidate, generation:()=>generation };
  }

  function createPage(config, onExpire, onActivity) {
    const doc = host.document;
    const role=config.portalIdleRole==='admin'?'admin':'member';
    const scope = String(config.supabaseUrl || '') + ':' + (config.business || host.BusinessContext?.slug || '')+(role==='admin'?':admin:'+String(config.adminLiffId||'').split('-')[0]:'');
    const intentKey = 'member-surface-idle-resume-v1:' + encodeURIComponent(scope);
    const modern=config.portalIdlePolicyVersion===2;
    const minutes=Number.isSafeInteger(config.portalIdleMinutes)&&config.portalIdleMinutes>0?config.portalIdleMinutes:15;
    const message = !modern?`已閒置 ${minutes} 分鐘，請重新登入此頁面。`:role==='admin'&&!config.portalIdleMinutes?'登入設定已更新或工作階段已閒置逾時，返回此頁時將自動重新登入。':`已閒置 ${minutes} 分鐘，返回此頁時將自動重新登入。`;
    let hidden=doc.hidden, away=doc.hidden, pairedReturn=false, waiting=false, returned=false, reloading=false, tracking=false;
    // A desktop can lose focus without becoming hidden. Track this throughout
    // the active session; it is navigation state, never trusted interaction.
    function trackAway(event){
      if(fieldFocus(event))return;
      // This listener runs before the timer's own resume handler. Retain
      // the previous state for a deadline discovered by that same event.
      pairedReturn=(event.type==='focus'&&away)||(event.type==='visibilitychange'&&hidden&&!doc.hidden);
      hidden=doc.hidden;
      if(event.type==='blur'||hidden)away=true;
      else if(event.type==='focus'||event.type==='visibilitychange'||(event.type==='pageshow'&&event.persisted))away=false;
    }
    function startTracking(){if(!modern||tracking)return;tracking=true;for(const e of ['visibilitychange','blur','focus','pageshow'])host.addEventListener(e,trackAway,CAPTURE);}
    function stopTracking(){if(!tracking)return;tracking=false;for(const e of ['visibilitychange','blur','focus','pageshow'])host.removeEventListener(e,trackAway,CAPTURE);}
    startTracking();
    function clearReturn(){for(const e of RETURN_EVENTS)host.removeEventListener(e,receiveReturn,CAPTURE);waiting=false;}
    function receiveReturn(event){
      if(fieldFocus(event))return;
      const type=event.type;
      if(type==='blur'||doc.hidden){away=true;hidden=doc.hidden;returned=false;return;}
      // A retained WebView may miss both halves of a visibility transition.
      // Network recovery alone is insufficient, and blur cancels queued intent.
      if(deliberate(event)||(type==='visibilitychange'&&(hidden||event.isTrusted))||
        (type==='focus'&&(away||event.isTrusted))||(type==='pageshow'&&event.persisted)){
        returned=true;away=false;hidden=false;
      }
      if(!waiting||!returned||reloading||host.navigator?.onLine===false)return;
      reloading=true;clearReturn();setIntent();host.location.reload();
    }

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
        view.append(heading, note);
        if(!modern)view.append(button);
        doc.body.append(view);
      }
      doc.body.setAttribute('data-member-idle-locked', '');
      if(modern)return;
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
      clearReturn();startTracking();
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

    function lock(event) {
      show(() => { setIntent(); host.location.reload(); });
      if(modern&&!waiting&&!reloading){
        stopTracking();
        waiting=true;hidden=doc.hidden;away=Boolean(away||doc.hidden||(typeof doc.hasFocus==='function'&&!doc.hasFocus()));returned=false;
        for(const event of RETURN_EVENTS)host.addEventListener(event,receiveReturn,CAPTURE);
        // A web LIFF can discard its own credentials, never the LINE App.
        if(host.liff?.isInClient?.()===false&&host.liff?.isLoggedIn?.())try{host.liff.logout();}catch(_){}
        // Expiry can first be observed on resume, before a timer fires.
        if(event&&!doc.hidden&&!fieldFocus(event)){
          if(event.type==='visibilitychange'||event.type==='focus')returned=pairedReturn;
          receiveReturn(event);
        }
      }
    }

    let activityPending=false,lastTouchAt=0;
    const marker=(operation='check',attempt)=>{
      if(!modern)return undefined;
      const generation=attempt?.ticket?.generation||timer.generation();
      const key=String(generation||'').replace(/-/g,'');
      return /^[a-f0-9]{32}$/.test(key)?{key:key+key,operation}:undefined;
    };
    const touch=()=>{
      if(!modern||!onActivity||activityPending||Date.now()-lastTouchAt<Math.min(15_000,minutes*15_000))return;
      const input=marker('touch');if(!input)return;
      activityPending=true;lastTouchAt=Date.now();
      Promise.resolve(onActivity(input)).catch(()=>{}).finally(()=>activityPending=false);
    };
    const timer = create({ scope, minutes, onActivity:touch, onExpire: event => { onExpire(); lock(event); } });
    if(modern)host.MemberSurfaceIdle[role==='admin'?'activeAdminMarker':'activeMarker']=business=>business===(config.business||host.BusinessContext?.slug)?marker():undefined;
    return {
      prepare: async () => {
        const current = timer.prepare();
        if (current) return { ticket: current, resume: false };
        // Initial page entry is itself a genuine reopen. A timer/background
        // expiry must never invoke prepare; only a later foreground return does.
        if (!modern&&!hasIntent()) await new Promise(resolve => show(() => { setIntent(); resolve(); }));
        return { ticket: timer.prepare({ explicit: true }), resume: true };
      },
      // Only the server's verified conflict can select a fresh identity
      // marker; no token decoding, local identity hint, or recurring retry.
      claim: async (attempt,send) => {
        try{await send(attempt);}
        catch(error){
          if(!modern||error?.code!=='IDLE_IDENTITY_CHANGED'||!attempt?.ticket)throw error;
          const rotated=timer.rotate(attempt.ticket);
          if(!rotated)throw Object.assign(Error('登入工作階段已閒置逾時。'),{code:'MEMBER_IDLE_EXPIRED'});
          attempt.ticket=rotated;attempt.resume=true;
          await send(attempt);
        }
      },
      start: attempt => {
        if (!timer.start(attempt.ticket)) { lock(); return false; }
        dismiss();
        return true;
      },
      marker,
      invalidate:attempt=>timer.invalidate(attempt?.ticket),
      active: timer.active,
      stop: ()=>{timer.stop();stopTracking();clearReturn();},
      lock
    };
  }

  async function startAdminScope(config,request,onExpire,current=()=>true){
    if(!config.business||!Number.isSafeInteger(config.portalIdleMinutes)||config.portalIdleMinutes<1)return null;
    const send=portalIdle=>request('platform.admin.idle',{business:config.business,portalIdle});
    const page=createPage({...config,portalIdleRole:'admin',portalIdlePolicyVersion:2},onExpire,send);
    const attempt=await page.prepare();
    try{
      if(!current()){page.stop();return null;}
      await page.claim(attempt,a=>send(page.marker('begin',a)));
      if(!current()){page.stop();return null;}
      if(!page.start(attempt))throw Object.assign(Error('登入工作階段已閒置逾時。'),{code:'PORTAL_IDLE_EXPIRED'});
      return page;
    }catch(error){
      if(!current()){page.stop();return null;}
      if(error?.code?.startsWith('PORTAL_IDLE_')||error?.code==='MEMBER_IDLE_EXPIRED'||attempt.resume){page.invalidate(attempt);page.lock();}
      throw error;
    }
  }
  function lockAdminScope(config){const page=createPage({...config,portalIdleRole:'admin',portalIdlePolicyVersion:2},()=>{});page.lock();return page;}
  // Expired pages already have a single return listener which owns the
  // navigation and the login intent. An active page still needs its own
  // permission check, but not until it is visible and can reach the server.
  function resumeCached(verify){
    const events=['pagehide','visibilitychange','online','focus','blur'];
    let foreground=!host.document.hidden;
    function finish(){
      for(const type of events)host.removeEventListener(type,check,CAPTURE);
    }
    function check(event){
      if(fieldFocus(event))return;
      if(event?.type==='pagehide'||host.document.body.hasAttribute('data-member-idle-locked')){
        finish();return;
      }
      if(event?.type!=='online')foreground=event?.type!=='blur'&&!host.document.hidden;
      if(!foreground||host.document.hidden||host.navigator?.onLine===false)return;
      finish();verify();
    }
    for(const type of events)host.addEventListener(type,check,CAPTURE);
    check();
  }
  host.MemberSurfaceIdle = { create, createPage, startAdminScope,lockAdminScope,resumeCached };
})(window);
