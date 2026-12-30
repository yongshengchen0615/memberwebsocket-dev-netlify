(() => {
  'use strict';

  // The event page owns all ticket controls and transactions. Keep them in
  // place so the history, booking editor, focus and existing handlers survive.
  let entry, owner, release, showingActivities = false;
  const el = (tag,text) => {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  };
  function renderActivities(items,list) {
    if (!Array.isArray(items)) throw new Error('INCOMPLETE_ACTIVITY_LIST');
    const groups = new Map();
    for (const item of items) {
      if (!item?.calendarItemId || item.itemType !== 'event' || !item.startsOn || !item.title)
        throw new Error('INCOMPLETE_ACTIVITY');
      const id = item.calendarItemId;
      // The original calendar can split a single activity at a closure.
      if (!groups.has(id)) groups.set(id,{item,periods:new Set()});
      groups.get(id).periods.add(item.endsOn && item.endsOn !== item.startsOn
        ? item.startsOn + ' 至 ' + item.endsOn : item.startsOn);
    }
    for (const {item,periods} of groups.values()) {
      const card = document.createElement('article');
      card.className = 'member-activity-card';
      card.append(el('h3',item.title),el('p',[...periods].join('、')));
      if (item.locked || item.tierEligible === false) {
        card.append(el('strong',item.lockReason || '尚未符合會員階級'));
      } else {
        if (item.description) card.append(el('p',item.description));
        for (const label of item.usageConditionLabels || []) card.append(el('p',label));
      }
      list.append(card);
    }
    return {empty:groups.size === 0};
  }

  function sync(result,config,idToken,busy,closeModal) {
    const root = document.getElementById('memberOfferTabs');
    if (!root || !window.MemberOfferEntry) return;
    const view = document.getElementById('eventView');
    const heading = view.querySelector('h1');
    const business = config?.business, member = result?.profile?.lineUserId;
    const identity = {business,member,session:idToken,generation:window.BusinessContext?.generation};
    const context = () => {
      const scope = window.BusinessContext, session = window.MemberSystem.getSession?.('event');
      if (!business || !member || !idToken || session?.idToken !== idToken || scope?.slug !== business ||
          scope.generation !== identity.generation || config.grantedFeatures?.events !== true ||
          scope.allows?.('events') !== true) return null;
      return {...identity,features:{events:true,
        calendar:config.grantedFeatures.calendar === true && scope.allows('calendar') === true}};
    };
    const active = context();
    const supported = result.memberActivitiesAvailable === true && active?.features.calendar;
    if (entry && (!supported || owner.business !== business || owner.member !== member ||
        owner.session !== idToken || owner.generation !== identity.generation || owner.config !== config)) {
      release(!active);
    }
    if (!supported) {
      // Revoked access can only be restored by a new authorized bootstrap.
      if (active) delete view.dataset.offerMode;
      return;
    }
    if (entry) {
      if (showingActivities) entry.refresh();
      else entry.sync();
      return;
    }
    owner = {...identity,config};
    heading.textContent = '優惠券與活動';
    // A live ticket operation or tutorial must finish before a panel switch.
    const block = event => { if (busy()) event.stopImmediatePropagation(); };
    root.addEventListener('click',block,true);
    const accessEnded = () => release(true);
    const grantsChanged = () => {
      const next = context();
      if (!next?.features.calendar) release(!next);
    };
    release = closed => {
      window.removeEventListener('member:access-ended',accessEnded);
      window.removeEventListener('business:features-changed',grantsChanged);
      root.removeEventListener('click',block,true);
      entry?.dispose();
      entry = owner = release = null;
      showingActivities = false;
      heading.textContent = '票卷';
      if (closed) view.dataset.offerMode = 'closed';
      else delete view.dataset.offerMode;
    };
    window.addEventListener('member:access-ended',accessEnded);
    window.addEventListener('business:features-changed',grantsChanged);
    entry = window.MemberOfferEntry.mount(root,{
      context,
      load(kind) {
        showingActivities = kind === 'calendar';
        view.dataset.offerMode = kind;
        if (!showingActivities) return null;
        return window.MemberSystem.request(config,'event',idToken,'user.event.member-activities');
      },
      render(kind,data,list) {
        if (kind === 'calendar') return renderActivities(data?.items,list);
        list.parentElement.setAttribute('aria-owns','eventList emptyView usedTicketHistory');
        return {empty:false};
      },
      clear(kind) {
        if (kind === 'events') closeModal();
        if (!context()) view.dataset.offerMode = 'closed';
      }
    });
  }
  window.EventActivityTab = Object.freeze({sync});
})();
