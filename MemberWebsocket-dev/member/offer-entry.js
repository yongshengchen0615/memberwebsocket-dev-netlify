(() => {
  'use strict';
  const labels = { events:'優惠券', calendar:'會員活動' };
  const kinds = Object.keys(labels);
  let serial = 0;

  // The host owns the signed-in surface, LIFF calls, native list and transaction
  // rules. Missing merchant, member, session or explicit grant means no access.
  function snapshot(context) {
    let source;
    try { source = context(); } catch { return null; }
    if (!source?.session || typeof source.business !== 'string' || !source.business.trim() ||
        typeof source.member !== 'string' || !source.member.trim()) return null;
    const {business,member,session,generation,features} = source;
    return {business,member,session,generation,allowed:kinds.filter(kind => features?.[kind] === true)};
  }
  function sameUser(a,b) {
    return Boolean(a && b) && a.business === b.business && a.member === b.member &&
      a.session === b.session && a.generation === b.generation;
  }

  // Mount in an empty host. context() reads live merchant grants and identity.
  // load(kind,{signal}) returns the existing authorized snapshot. render appends
  // native controls/history synchronously and returns {empty:boolean}. It must
  // check current() before actions, including after awaiting confirmation.
  // clear(kind) closes dialogs and clears transient selections, never history.
  function mount(root,{context,load,render,clear,initial='events'}) {
    const prefix = 'member-offers-' + (++serial) + '-';
    const tabs = document.createElement('div');
    tabs.className = 'offer-entry-tabs';
    tabs.setAttribute('role','tablist');
    tabs.setAttribute('aria-label','優惠券與活動');
    const heading = document.createElement('h2');
    heading.className = 'offer-entry-title';
    const hint = document.createElement('p');
    hint.className = 'offer-entry-hint';
    hint.textContent = '生日券能否搭配會員活動，依店家規則而定。';
    root.classList.add('member-offer-entry');
    let scope, active, controller, disposed = false;
    const views = {};
    for (const kind of kinds) {
      const tab = document.createElement('button'), panel = document.createElement('section');
      tab.type = 'button';
      tab.id = prefix + kind;
      tab.setAttribute('role','tab');
      tab.textContent = labels[kind];
      panel.id = tab.id + '-panel';
      panel.className = 'offer-entry-panel';
      panel.tabIndex = 0;
      tab.setAttribute('aria-controls',panel.id);
      tab.addEventListener('click',() => {
        if (!disposed && root.contains(tab)) update(kind);
      });
      // Manual activation avoids a second LIFF read on arrow navigation.
      tab.addEventListener('keydown',event => {
        if (!['Home','End','ArrowLeft','ArrowRight'].includes(event.key)) return;
        event.preventDefault();
        const target = event.key === 'Home' ? 'events' : event.key === 'End' ? 'calendar'
          : kind === 'events' ? 'calendar' : 'events';
        tab.tabIndex = -1;
        views[target].tab.tabIndex = 0;
        views[target].tab.focus();
      });
      tabs.append(tab);
      views[kind] = {tab,panel};
    }

    tabs.addEventListener('focusout',event => {
      if (tabs.contains(event.relatedTarget)) return;
      for (const kind of kinds) views[kind].tab.tabIndex = kind === active ? 0 : -1;
    });

    function invalidate() {
      if (!active) return;
      const previous = controller;
      controller = null;
      const {panel} = views[active];
      panel.removeAttribute('aria-busy');
      panel.replaceChildren();
      if (previous) {
        previous.abort();
        clear(active);
      }
    }

    function hide() {
      invalidate();
      active = scope = null;
      root.hidden = true;
      root.replaceChildren();
    }

    function layout(allowed) {
      const dual = allowed.length === 2;
      heading.textContent = labels[active];
      tabs.dataset.selected = active;
      for (const kind of allowed) {
        const {tab,panel} = views[kind];
        tab.tabIndex = kind === active ? 0 : -1;
        tab.setAttribute('aria-selected',String(kind === active));
        panel.hidden = kind !== active;
        if (dual) {
          panel.setAttribute('role','tabpanel');
          panel.setAttribute('aria-labelledby',tab.id);
          panel.removeAttribute('aria-label');
        } else {
          panel.removeAttribute('role');
          panel.removeAttribute('aria-labelledby');
          panel.setAttribute('aria-label',labels[kind]);
        }
      }
      if (!dual || !root.contains(tabs))
        root.replaceChildren(...(dual ? [tabs,hint] : [heading]), ...allowed.map(kind=>views[kind].panel));
      root.hidden = false;
    }

    async function read(kind) {
      const {panel} = views[kind];
      const status = document.createElement('p');
      status.className = 'offer-entry-status';
      status.setAttribute('role','status');
      status.textContent = '正在載入' + labels[kind] + '…';
      panel.replaceChildren(status);
      panel.setAttribute('aria-busy','true');
      const currentRead = new AbortController();
      controller = currentRead;
      const {signal} = currentRead;
      const owner = scope;
      const current = () => {
        if (signal.aborted || disposed || controller !== currentRead) return false;
        const now = snapshot(context);
        return sameUser(owner,now) && now.allowed.includes(kind);
      };
      try {
        const data = await load(kind,{signal});
        if (!current()) return;
        const list = document.createElement('div');
        panel.append(list);
        const {empty} = render(kind,data,list,{current,signal});
        if (!current()) return;
        if (empty) status.textContent = '目前沒有符合資格的' + labels[kind] + '。';
        else status.remove();
      } catch {
        if (!current()) return;
        // Rendering may have installed handlers before it failed.
        invalidate();
        status.textContent = '無法載入' + labels[kind] + '，請稍後再試。';
        const retry = document.createElement('button');
        retry.className = 'offer-entry-retry';
        retry.type = 'button';
        retry.textContent = '重新載入';
        retry.addEventListener('click',() => { if (root.contains(retry)) refresh(); });
        panel.replaceChildren(status,retry);
      } finally {
        if (controller === currentRead) {
          panel.removeAttribute('aria-busy');
          // A late response cannot initiate a read in a new shop or session.
          // Wait for the host's next explicit sync with its verified identity.
          if (!current()) hide();
        }
      }
    }

    function update(requested,force=false) {
      if (disposed) return;
      const next = snapshot(context);
      const allowed = next?.allowed || [];
      if (!allowed.length) return hide();
      const retained = sameUser(scope,next);
      const wanted = retained ? requested || active : initial;
      const selected = allowed.includes(wanted) ? wanted : allowed[0];
      const reload = force || !retained || active !== selected;
      const redraw = !retained || active !== selected || scope.allowed.length !== allowed.length;
      const restoreFocus = root.contains(document.activeElement);
      if (reload) invalidate();
      active = selected;
      scope = next;
      if (redraw) layout(allowed);
      if (restoreFocus && !root.contains(document.activeElement))
        (allowed.length === 2 ? views[active].tab : views[active].panel).focus({preventScroll:true});
      if (reload) return read(active);
    }

    function sync() { return update(); }
    function refresh() { return update(null,true); }
    function dispose() {
      if (disposed) return;
      disposed = true;
      window.removeEventListener('business:features-changed',sync);
      window.removeEventListener('member:access-ended',dispose);
      hide();
    }
    window.addEventListener('business:features-changed',sync);
    window.addEventListener('member:access-ended',dispose);
    sync();
    return Object.freeze({sync,refresh,dispose});
  }

  window.MemberOfferEntry = Object.freeze({mount});
})();
