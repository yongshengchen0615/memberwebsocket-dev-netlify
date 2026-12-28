(() => {
  'use strict';

  const initialMonth = firstOfMonth(taipeiToday());
  const state = { config: null, idToken: '', profile: null, items: [], ongoingTickets: [], initialMonth: initialMonth, visibleMonth: initialMonth, detailTrigger: null, touchStart: null, suppressCalendarDayClickUntil: 0 };
  const els = {};
  let calendarPractice = null;
  const LOGIN_PROGRESS_TICK_MS = 650;
  let loginProgressTimer = null;
  let loginProgressValue = 8;

  window.addEventListener('DOMContentLoaded', () => {
    window.MemberSystem.bindDialogKeyboard();
    ['app', 'loadingView', 'loadingProgress', 'loadingProgressBar', 'loadingProgressText', 'loadingStatus', 'errorView', 'errorTitle', 'errorMessage', 'joinMemberButton', 'retryButton', 'calendarView', 'displayName', 'membershipProgress', 'previousMonthButton', 'nextMonthButton', 'todayButton', 'monthTitle', 'calendarSummary', 'calendarRangeNotice', 'calendarGrid', 'calendarOngoingTickets', 'calendarOngoingTicketList', 'emptyView', 'calendarDetailModal', 'closeCalendarDetailButton', 'calendarDetailTitle', 'calendarDetailDate', 'calendarDetailItems'].forEach((id) => { els[id] = document.getElementById(id); });
    els.retryButton.addEventListener('click', () => window.location.reload());
    els.joinMemberButton.addEventListener('click', () => window.MemberSystem.openMemberJoin(state.config));
    els.previousMonthButton.addEventListener('click', () => changeMonth(-1));
    els.nextMonthButton.addEventListener('click', () => changeMonth(1));
    els.todayButton.addEventListener('click', showInitialMonth);
    els.calendarGrid.addEventListener('click', handleCalendarDayClick);
    els.calendarGrid.addEventListener('touchstart', handleCalendarTouchStart, { passive: true });
    els.calendarGrid.addEventListener('touchend', handleCalendarTouchEnd, { passive: true });
    els.closeCalendarDetailButton.addEventListener('click', closeCalendarItemDetail);
    els.calendarDetailModal.addEventListener('click', (event) => { if (event.target === els.calendarDetailModal) closeCalendarItemDetail(); });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeCalendarItemDetail(); });
    window.CalendarNativeTutorial = Object.freeze({ open: openCalendarPractice });
    boot();
  });

  async function boot() {
    setView('loading');
    try {
      startLoginProgress('正在取得開啟設定…', 18);
      state.config = await window.MemberSystem.loadConfig();
      startLoginProgress('正在驗證 LINE 身分…', 48);
      state.idToken = await window.MemberSystem.signIn(state.config, 'calendar', { deferPresence: true });
      startLoginProgress('正在同步月曆資料…', 92);
      await loadCalendar();
      await completeLoginProgress('月曆資料已準備完成');
      setView('calendar');
      window.dispatchEvent(new CustomEvent('user-tour:ready', { detail: { surface: 'calendar', profile: state.profile } }));
      window.MemberSystem.startSurfacePresence?.(state.config, 'calendar', state.idToken);
      window.MemberSystem.subscribeRealtime(state.config, 'calendar', loadCalendar);
    } catch (error) {
      stopLoginProgress();
      showError(error);
    } finally {
      stopLoginProgress();
      els.app.setAttribute('aria-busy', 'false');
    }
  }

  function changeMonth(offset) {
    const nextMonth = addMonths(state.visibleMonth, offset);
    closeCalendarItemDetail(false);
    state.visibleMonth = nextMonth;
    renderCalendar();
    advanceCalendarPractice(offset === 1 ? 'next' : 'previous');
  }

  function showInitialMonth() {
    closeCalendarItemDetail(false);
    state.visibleMonth = state.initialMonth;
    renderCalendar();
    advanceCalendarPractice('today');
  }

  async function loadCalendar() {
    const result = await window.MemberSystem.request(state.config, 'calendar', state.idToken, 'user.calendar.bootstrap', { includeAll: true, compact: false });
    applyCalendarSnapshot(result);
    if (calendarPractice && calendarPractice.scope !== practiceScope()) closeCalendarPractice(false);
    renderCalendar();
    if (calendarPractice?.step === 4) {
      // The refreshed grid replaced the original focus target. Follow the same
      // date only while it is still available to this member.
      const date = state.detailTrigger?.dataset.calendarDate;
      const trigger = Array.from(els.calendarGrid.querySelectorAll('[data-calendar-date]'))
        .find(day => day.dataset.calendarDate === date);
      if (!trigger || !renderCalendarDateDetails(date, trigger)) {
        discardCalendarPracticeDetail();
        calendarPractice.step = 3;
      }
    }
    if (calendarPractice?.step === 3) renderCalendarPractice();
  }

  function applyCalendarSnapshot(payload) {
    state.profile = payload && payload.profile && typeof payload.profile === 'object' ? payload.profile : {};
    state.items = Array.isArray(payload && payload.items) ? payload.items : [];
    state.ongoingTickets = Array.isArray(payload && payload.ongoingTickets) ? payload.ongoingTickets : [];
    els.displayName.textContent = String(state.profile.displayName || 'LINE 使用者');
    window.MembershipProgress.render(els.membershipProgress, state.profile);
    window.MemberMonthlyTierBenefits?.bind(document.querySelector('[data-member-monthly-tier-widget]'), state.config, state.idToken, state.profile, 'calendar');
  }

  function renderCalendar() {
    const visibleRange = visibleRangeForMonth(state.visibleMonth);
    const monthRange = calendarMonthRange(state.visibleMonth);
    const displayedDates = [];
    let day = parseIsoDate(monthRange.start);
    const lastDay = parseIsoDate(monthRange.end);
    while (day && lastDay && day <= lastDay) {
      const entries = visibleCalendarItemsOnDate(state.items, toIsoDate(day));
      if (entries.length) displayedDates.push(entries);
      day.setUTCDate(day.getUTCDate() + 1);
    }
    const eventCount = new Set(displayedDates.flat().filter((item) => item.itemType === 'event')
      .map((item) => item.calendarDisplaySourceId || item.calendarItemId || item)).size;
    els.monthTitle.textContent = calendarMonthLabel(state.visibleMonth);
    els.calendarGrid.replaceChildren(...weekdayHeaders(), ...calendarDays(visibleRange));
    els.calendarSummary.textContent = eventCount ? `${eventCount} 個活動` : '這個月尚無活動或票卷日期';
    els.calendarOngoingTickets.classList.toggle('hidden', state.ongoingTickets.length === 0);
    els.calendarOngoingTicketList.replaceChildren(...state.ongoingTickets.map(createCalendarDetailItem));
    els.emptyView.classList.toggle('hidden', displayedDates.length !== 0 || state.ongoingTickets.length !== 0);
  }

  function weekdayHeaders() {
    return ['日', '一', '二', '三', '四', '五', '六'].map((label) => {
      const heading = document.createElement('div');
      heading.className = 'weekday';
      heading.textContent = label;
      return heading;
    });
  }

  // Holidays take visual priority over events; keep the original snapshot so
  // removing the holiday restores the events without modifying their data.
  function visibleCalendarItemsOnDate(items, isoDate) {
    const entries = items.filter((item) => itemOnDate(item, isoDate));
    const holidays = entries.filter((item) => item.itemType === 'holiday' && (!item.status || item.status === 'active'));
    return holidays.length ? holidays : entries;
  }

  // Only classify entries returned by the member-scoped calendar API. Never
  // synthesize hidden offers from ticket catalogs or client tier preferences.
  const CALENDAR_TIER_ORDER = ['general', 'silver', 'gold', 'platinum'];
  const CALENDAR_TIER_LABEL_RANK = {
    '銅級會員': 0, '銅級': 0, '一般會員': 0, '一般': 0, '銀級會員': 1, '銀級': 1,
    '金級會員': 2, '金級': 2, '白金會員': 3, '白金': 3
  };

  // Rank an offer by the lowest tier allowed to use it (its actual entry
  // threshold), not the highest tier inherited through membership benefits.
  function calendarRequiredTierRank(item) {
    const keys = Array.isArray(item.allowedTierKeys) ? item.allowedTierKeys : [];
    const keyRanks = keys.map((key) => CALENDAR_TIER_ORDER.indexOf(String(key)))
      .filter((rank) => rank >= 0);
    if (keyRanks.length) return Math.min(...keyRanks);
    const labels = Array.isArray(item.allowedTierLabels) ? item.allowedTierLabels : [];
    const labelRanks = labels.map((label) => CALENDAR_TIER_LABEL_RANK[String(label).trim()])
      .filter((rank) => Number.isInteger(rank));
    return labelRanks.length ? Math.min(...labelRanks) : -1;
  }

  function sortCalendarOffersByTier(items) {
    return items.map((item, index) => ({ item, index, rank: calendarRequiredTierRank(item) }))
      .sort((a, b) => b.rank - a.rank || a.index - b.index)
      .map(({ item }) => item);
  }

  function splitCalendarDateItems(items) {
    const groups = {
      available: [], locked: [], notices: [],
      availableActivities: [], availableTickets: [],
      lockedActivities: [], lockedTickets: []
    };
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (item.itemType === 'holiday') {
        groups.notices.push(item);
      } else if (item.itemType === 'event') {
        const locked = item.locked === true || item.tierEligible === false;
        const availability = locked ? 'locked' : 'available';
        const kind = isManagedCalendarTicket(item) ? 'Tickets' : 'Activities';
        groups[availability].push(item);
        groups[availability + kind].push(item);
      } else {
        groups.notices.push(item);
      }
    });
    for (const category of ['availableActivities', 'availableTickets', 'lockedActivities', 'lockedTickets']) {
      groups[category] = sortCalendarOffersByTier(groups[category]);
    }
    return groups;
  }

  function calendarDays(range) {
    const result = [];
    let current = parseIsoDate(range.start);
    const end = parseIsoDate(range.end);
    const today = taipeiToday();
    while (current && end && current <= end) {
      const isoDate = toIsoDate(current);
      const entries = visibleCalendarItemsOnDate(state.items, isoDate);
      const isHoliday = entries.some((item) => item.itemType === 'holiday');
      const cell = document.createElement(entries.length && !isHoliday ? 'button' : 'article');
      cell.className = 'calendar-day' + (current.getUTCMonth() !== state.visibleMonth.getUTCMonth() ? ' outside' : '') + (isoDate === today ? ' today' : '') + (isHoliday ? ' is-holiday' : '');
      if (isHoliday) cell.setAttribute('aria-label', `${calendarDateLabel(isoDate)}，休假日`);
      if (entries.length && !isHoliday) {
        cell.type = 'button';
        cell.classList.add('has-entries');
        cell.dataset.calendarDate = isoDate;
        cell.setAttribute('aria-haspopup', 'dialog');
        cell.setAttribute('aria-label', `查看${calendarDateLabel(isoDate)}的 ${entries.length} 項日期說明`);
      }
      const number = document.createElement('span');
      number.className = 'day-number';
      number.textContent = String(current.getUTCDate());
      cell.append(number);
      if (!isHoliday) entries.forEach((item) => cell.append(createCalendarItem(item)));
      result.push(cell);
      current.setUTCDate(current.getUTCDate() + 1);
    }
    return result;
  }

  function createCalendarItem(item) {
    const entry = document.createElement('span');
    entry.className = 'calendar-item ' + (item.itemType === 'holiday' ? 'holiday' : 'event');
    if (item.itemType === 'event' && item.tierEligible === false) entry.classList.add('tier-ineligible');
    applyCalendarItemAccent(entry, item);
    const marker = document.createElement('i');
    marker.setAttribute('aria-hidden', 'true');
    const title = document.createElement('span');
    title.textContent = (item.locked?'🔒 需升級 · ':'') + String(item.title || (item.itemType === 'holiday' ? '休假日' : '活動'));
    entry.append(marker, title);
    return entry;
  }

  function handleCalendarDayClick(event) {
    if (Date.now() < state.suppressCalendarDayClickUntil) return;
    const trigger = event.target instanceof Element ? event.target.closest('[data-calendar-date]') : null;
    if (!trigger) return;
    const isoDate = String(trigger.dataset.calendarDate || '');
    if (parseIsoDate(isoDate)) openCalendarDateDetails(isoDate, trigger);
  }

  function handleCalendarTouchStart(event) {
    // Tutorial month changes must use the highlighted arrows. A swipe would
    // otherwise bypass the click guard and replace the required date cards.
    if (calendarPractice) return;
    const touch = event.touches && event.touches.length === 1 ? event.touches[0] : null;
    state.touchStart = touch ? { x: touch.clientX, y: touch.clientY } : null;
  }

  function handleCalendarTouchEnd(event) {
    const start = state.touchStart;
    const touch = event.changedTouches && event.changedTouches.length === 1 ? event.changedTouches[0] : null;
    state.touchStart = null;
    if (!start || !touch) return;
    const deltaX = touch.clientX - start.x;
    const deltaY = touch.clientY - start.y;
    if (Math.abs(deltaX) < 48 || Math.abs(deltaX) <= Math.abs(deltaY)) return;
    state.suppressCalendarDayClickUntil = Date.now() + 500;
    changeMonth(deltaX < 0 ? 1 : -1);
  }

  async function openCalendarDateDetails(isoDate, trigger) {
    if (!renderCalendarDateDetails(isoDate, trigger)) return;
    els.calendarDetailModal.classList.remove('hidden');
    els.closeCalendarDetailButton.focus();
    advanceCalendarPractice('detail');
  }

  function renderCalendarDateDetails(isoDate, trigger) {
    const items = visibleCalendarItemsOnDate(state.items, isoDate);
    if (!items.length || items.some((item) => item.itemType === 'holiday')) return false;
    const groups = splitCalendarDateItems(items);
    const sections = [];
    if (groups.notices.length) sections.push(createCalendarDetailGroup('休假提醒', groups.notices, 'notice'));
    if (groups.availableActivities.length) sections.push(createCalendarDetailGroup('當日可用的會員活動', groups.availableActivities, 'available activities'));
    if (groups.availableTickets.length) sections.push(createCalendarDetailGroup('當日可用的票卷', groups.availableTickets, 'available tickets'));
    if (groups.lockedActivities.length) sections.push(createCalendarDetailGroup('未解鎖的會員活動', groups.lockedActivities, 'locked activities'));
    if (groups.lockedTickets.length) sections.push(createCalendarDetailGroup('未解鎖的票卷', groups.lockedTickets, 'locked tickets'));
    state.detailTrigger = trigger instanceof HTMLElement ? trigger : null;
    els.calendarDetailTitle.textContent = calendarDateLabel(isoDate);
    els.calendarDetailDate.textContent = groups.notices.length
      ? `${items.length} 項相關日期說明`
      : `${groups.available.length} 項可用 · ${groups.locked.length} 項未解鎖`;
    els.calendarDetailItems.replaceChildren(...sections);
    return true;
  }

  function createCalendarDetailGroup(label, items, category) {
    const group = document.createElement('section');
    group.className = 'calendar-detail-group ' + category;
    const heading = document.createElement('div');
    heading.className = 'calendar-detail-group-header';
    const title = document.createElement('h3');
    title.textContent = label;
    const count = document.createElement('span');
    count.className = 'calendar-detail-group-count';
    count.textContent = `${items.length} 項`;
    heading.append(title, count);
    const list = document.createElement('div');
    list.className = 'calendar-detail-group-list';
    list.append(...items.map(createCalendarDetailItem));
    group.append(heading, list);
    return group;
  }

  function isManagedCalendarTicket(item) {
    if (item.eventTicketId || item.calendarDisplaySourceId) return true;
    try {
      return new URL(String(item.linkUrl || ''), window.location.href).searchParams.get('source') === 'event-ticket-calendar';
    } catch (_) { return false; }
  }

  function createCalendarDetailItem(item) {
    const detail = document.createElement('section');
    detail.className = 'calendar-detail-item';
    applyCalendarItemAccent(detail, item);
    const isLocked = item.itemType === 'event' && (item.locked === true || item.tierEligible === false);
    if (isLocked) detail.classList.add('is-locked');
    const heading = document.createElement('div');
    heading.className = 'calendar-detail-item-heading';
    const type = document.createElement('span');
    type.className = 'calendar-detail-type';
    type.textContent = item.itemType === 'holiday' ? '休假提醒' : isManagedCalendarTicket(item) ? '票卷' : '會員活動';
    const title = document.createElement('h4');
    title.textContent = (isLocked ? '🔒 ' : '') + String(item.title || (item.itemType === 'holiday' ? '休假日' : '活動'));
    heading.append(type, title);
    const description = document.createElement('p');
    description.textContent = String(item.description || '尚未提供其他說明。');
    detail.append(heading, description);
    if (item.itemType === 'event') {
      const tierAccess = document.createElement('p');
      tierAccess.hidden = state.config?.membershipTierEnabled === false;
      tierAccess.className = 'calendar-detail-tier-access' + (isLocked ? ' ineligible' : '');
      const labels = Array.isArray(item.allowedTierLabels) && item.allowedTierLabels.length ? item.allowedTierLabels.join('、') : '未設定';
      tierAccess.textContent = isLocked
        ? String(item.lockReason || `可參加階級：${labels}。目前會員階級尚未解鎖。`)
        : `可參加階級：${labels}。`;
      detail.append(tierAccess);
      const rules = Array.isArray(item.usageConditionLabels) ? item.usageConditionLabels.filter(Boolean) : [];
      if (rules.length) {
        const requirements = document.createElement('div'); requirements.className = 'calendar-detail-usage-conditions';
        const heading = document.createElement('strong'); heading.textContent = '活動使用條件';
        const list = document.createElement('ul');
        rules.forEach(rule => { const row = document.createElement('li'); row.textContent = String(rule); list.append(row); });
        const hint = document.createElement('p'); hint.textContent = '須符合上述預約條件才能使用；是否可用以實際預約資料為準。';
        requirements.append(heading,list,hint); detail.append(requirements);
      }
      const linkUrl = resolveCalendarLink(item.linkUrl) || resolveCalendarLinkForItem(item);
      const linkLabel = String(item.linkLabel || '').trim();
      if (item.tierEligible !== false && linkLabel && isSafeCalendarLink(linkUrl) && !isLocked) {
        const link = document.createElement('a');
        link.className = 'calendar-detail-link';
        link.href = linkUrl;
        link.textContent = linkLabel;
        link.addEventListener('click', (event) => {
          event.preventDefault();
          openCalendarLinkInLine(link.href);
        });
        detail.append(link);
      }
    }
    return detail;
  }

  function resolveCalendarLinkForItem(item) {
    const ticketId = String(item && item.eventTicketId || '').trim();
    if (/^[A-Za-z0-9_-]{1,128}$/.test(ticketId)) {
      const url = new URL('../event/', window.location.href);
      url.searchParams.set('source', 'event-ticket-calendar');
      url.searchParams.set('eventTicketId', ticketId);
      const business = window.BusinessContext?.slug || new URL(window.location.href).searchParams.get('business') || '';
      if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(business)) url.searchParams.set('business', business);
      return url.href;
    }
    return resolveCalendarLink(item && item.linkUrl);
  }

  function resolveCalendarLink(value) {
    const storedUrl = String(value || '').trim();
    if (!isSafeCalendarLink(storedUrl)) return '';
    let parsed;
    try { parsed = new URL(storedUrl); } catch (_) { return ''; }
    if (parsed.searchParams.get('source') !== 'event-ticket-calendar') return storedUrl;
    const eventTicketId = String(parsed.searchParams.get('eventTicketId') || '').trim();
    if (!eventTicketId) return '';
    // Database links may refer to an older deployment. Navigate to the current
    // website's event page, preserving the ticket ID and deployment path.
    const localEventUrl = new URL('../event/', window.location.href);
    localEventUrl.searchParams.set('source', 'event-ticket-calendar');
    localEventUrl.searchParams.set('eventTicketId', eventTicketId);
    // A calendar ticket link belongs to the current merchant, never to a
    // possibly stale business saved in the original calendar record.
    // Include it before opening: LINE's click handler uses this URL directly.
    const activeBusiness = window.BusinessContext?.slug || new URL(window.location.href).searchParams.get('business') || '';
    if (/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(activeBusiness)) localEventUrl.searchParams.set('business', activeBusiness);
    return localEventUrl.toString();
  }

  function openCalendarLinkInLine(url) {
    if (calendarPractice) {
      if (calendarPractice.step === 4) renderCalendarPractice('教學模式不會開啟其他頁面，請關閉日期說明繼續。');
      return;
    }
    if (!isSafeCalendarLink(url)) return;
    if (window.liff && typeof window.liff.openWindow === 'function') {
      window.liff.openWindow({ url, external: false });
      return;
    }
    window.location.assign(url);
  }

  function closeCalendarItemDetail(restoreFocus = true) {
    if (!els.calendarDetailModal || els.calendarDetailModal.classList.contains('hidden')) return;
    els.calendarDetailModal.classList.add('hidden');
    const trigger = state.detailTrigger;
    state.detailTrigger = null;
    if (restoreFocus && trigger && document.contains(trigger)) trigger.focus();
    advanceCalendarPractice('close');
  }


  // Read-only first native tutorial adapter. All month and date operations run
  // through the actual calendar control handlers above; no substitute form or
  // fabricated member data is mounted and no request or external link is run.
  const practiceScope = () => [window.BusinessContext?.slug || '', window.BusinessContext?.generation ?? 0, state.profile?.lineUserId || ''].join('\u0000');

  function openCalendarPractice(opener) {
    if (calendarPractice) return true;
    if (els.calendarView.classList.contains('hidden') || !state.idToken || !state.profile?.lineUserId || window.BusinessContext?.allows?.('calendar') === false || document.body.hasAttribute('data-member-idle-locked')) return false;
    const byId = id => document.getElementById(id);
    const dialog = byId('memberTourDialog');
    const next = byId('memberTourNext'), back = byId('memberTourBack'), skip = byId('memberTourSkip'), dismiss = byId('memberTourDismiss');
    if (![dialog,next,back,skip,dismiss,byId('memberTourTitle'),byId('memberTourDescription'),byId('memberTourProgress')].every(Boolean) || !dialog.classList.contains('hidden') || !els.calendarDetailModal.classList.contains('hidden')) return false;
    const tierWidget = els.calendarView.querySelector('[data-member-monthly-tier-widget]');
    const tierAvailable = () => Boolean(tierWidget?.isConnected && !tierWidget.hidden &&
      !tierWidget.closest('.hidden,[hidden]') && typeof window.MemberMonthlyTierBenefits?.afterPendingRender === 'function');
    const hasTierStep = tierAvailable();
    const practice = {step:hasTierStep?-1:0, hasTierStep, tierWidget, tierAvailable, tierInteracted:false, tierAwaitToggle:false,
      tierView:hasTierStep?window.NativePagePractice?.captureTierView?.(els.calendarView):null,
      scope:practiceScope(), month:state.visibleMonth, opener, dialog, dialogParent:dialog.parentNode, dialogNext:dialog.nextSibling, next, back, skip, dismiss, cleanup:[]};
    calendarPractice = practice;
    state.touchStart = null;
    state.suppressCalendarDayClickUntil = 0;
    const listen = (target,type,handler,options) => {target.addEventListener(type,handler,options);practice.cleanup.push(()=>target.removeEventListener(type,handler,options));};
    const end = () => closeCalendarPractice(false);
    const valid = () => calendarPractice === practice && practice.scope === practiceScope() && !els.calendarView.classList.contains('hidden') && !document.body.hasAttribute('data-member-idle-locked') && window.BusinessContext?.allows?.('calendar') !== false;
    const block = event => {if(event.cancelable)event.preventDefault();event.stopImmediatePropagation();};
    // A native click is only an attempt. The actual widget must be open
    // and have rendered current content (including its successful empty state).
    // A failed or pending request never qualifies as a completed operation.
    practice.tierReady = () => {
      if(!practice.tierAvailable()||!practice.tierInteracted||practice.tierAwaitToggle||!tierWidget.open)return false;
      const overview=tierWidget.querySelector('[data-member-monthly-tier-overview]');
      const status=tierWidget.querySelector('[data-member-monthly-tier-status]');
      return overview?.getAttribute('aria-busy')==='false'&&
        (overview.childElementCount>0||status?.textContent==='本月尚無階級優惠資料');
    };
    const syncTier = () => {
      if(valid()&&practice.step===-1){
        const hide=!practice.tierReady();
        if(next.hidden!==hide)next.hidden=hide;
      }
    };
    const protect = event => {
      if (!valid()) {block(event);end();return;}
      const target=event.target instanceof Element ? event.target : null;
      if(event.type==='submit'||event.type==='auxclick'||!target){block(event);return;}
      if(dialog.contains(target))return;
      if(practice.step===-1){
        const control=target.closest('summary,[data-member-monthly-tier-tabs] button,[data-member-monthly-tier-reload]');
        if(!practice.tierAvailable()||!control||!practice.tierWidget.contains(control)||control.disabled||target.closest('a[href]')){block(event);return;}
        window.NativePagePractice?.trackTierView?.(practice.tierView,target);
        // Only the outer details emits the toggle we are waiting for.
        // Nested privilege explanations have their own non-bubbling toggle;
        // they are ordinary interactions with the already rendered contents.
        const outerSummary=control.matches('summary')&&control.parentElement===tierWidget;
        practice.tierInteracted=!outerSummary;
        if(outerSummary)practice.tierAwaitToggle=true;
        next.hidden=true;
        return;
      }
      const allowed=['#nextMonthButton','#previousMonthButton','#todayButton','#calendarGrid [data-calendar-date]','#closeCalendarDetailButton,#calendarDetailItems a',null][practice.step];
      if(!allowed||!target.closest(allowed))block(event);
    };
    if(hasTierStep){
      listen(tierWidget,'toggle',()=>{
        if(practice.tierAwaitToggle){practice.tierAwaitToggle=false;practice.tierInteracted=tierWidget.open;}
        syncTier();
      });
      // A native tab click replaces its own button; use the capture intent
      // and check the new rendered contents, not the detached event target.
      listen(tierWidget,'click',syncTier);
      // Only observe the real widget; do not observe the tutorial's own writes.
      const tierObserver=new MutationObserver(syncTier);
      tierObserver.observe(tierWidget,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-busy','open']});
      practice.cleanup.push(()=>tierObserver.disconnect());
    }
    listen(window,'click',protect,true);listen(window,'auxclick',protect,true);listen(window,'submit',protect,true);
    listen(window,'member:access-ended',end);listen(window,'business:features-changed',end);listen(window,'pagehide',end);
    listen(window,'user-tour:ready',()=>{if(!valid())end();});
    listen(window,'keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();closeCalendarPractice(true);}},true);
    listen(dismiss,'click',()=>closeCalendarPractice(true));
    listen(next,'click',event=>{
      if(practice.step===5)closeCalendarPractice(true);
      else if(practice.step===-1&&practice.tierReady()){
        // Rendering hides Continue. Keep keyboard focus on the original control
        // for the new step without activating it or moving pointer users.
        const moveFocus=event.detail===0&&document.activeElement===next;
        practice.step=0;
        renderCalendarPractice();
        if(moveFocus)els.nextMonthButton.focus();
      }
    });
    // The previous action is itself required; restart the guided sequence using
    // original controls rather than jumping past an unfinished operation.
    back.hidden=true;skip.hidden=true;next.hidden=true;
    dialog.setAttribute('role','region');dialog.removeAttribute('aria-modal');dialog.classList.remove('hidden');
    const observer=new MutationObserver(()=>{
      if(!valid()){end();return;}
      if(practice.step===-1&&!practice.tierAvailable()){practice.step=0;renderCalendarPractice();}
    });
    observer.observe(document.body,{subtree:true,attributes:true,attributeFilter:['class','hidden','data-member-idle-locked','data-member-allowed']});
    practice.cleanup.push(()=>observer.disconnect());
    renderCalendarPractice();
    return true;
  }

  function renderCalendarPractice(message) {
    const practice=calendarPractice;if(!practice)return;
    const steps=[
      ['切換到下個月','請點原本月曆右側箭頭。'],['切換到上個月','請點原本月曆左側箭頭。'],['回到本月','請點原本的「回到本月」。'],
      ['查看日期內容','點選月曆上可開啟日期說明的原日期卡。灰色休假日不能開啟。'],['查看並關閉日期說明','這是原本的日期說明。閱讀後點右上方關閉。活動連結在教學中不會跳到其他頁面。'],['教學完成','你已使用原本月曆操作；沒有送出資料。']
    ];
    const noDates = practice.step === 3 && !els.calendarGrid.querySelector('[data-calendar-date]');
    const [title,description] = practice.step===-1
      ? ['查看本月階級優惠','請使用原本的本月階級優惠區塊，展開或切換階級，確認優惠說明後繼續。沒有適用優惠時可查看實際提示。']
      : noDates
      ? ['目前沒有可練習的日期', '本月沒有可開啟的日期。請先關閉教學，等有活動或票券時，再點選有標示的日期查看說明。']
      : steps[practice.step];
    document.getElementById('memberTourTitle').textContent=title;
    document.getElementById('memberTourDescription').textContent='教學模式・'+(message||description);
    const current=practice.step+1+(practice.hasTierStep?1:0),total=steps.length+(practice.hasTierStep?1:0);
    document.getElementById('memberTourProgress').textContent='使用教學 '+current+' / '+total;
    practice.next.hidden=practice.step!==5&&!(practice.step===-1&&practice.tierReady());
    practice.next.textContent=practice.step===-1?'繼續':'完成';
    practice.dialog.style.setProperty('--member-tour-progress',Math.round(current/total*100)+'%');
    // The actual modal may occupy most of a narrow viewport. Put the same
    // guidance element in its normal content flow instead of covering its
    // native close control with a fixed panel.
    if (practice.step===4) {
      els.calendarDetailDate.after(practice.dialog);
      practice.dialog.classList.add('calendar-native-inline');
    } else restoreCalendarPracticeHint(practice);
  }

  function restoreCalendarPracticeHint(practice) {
    const {dialog,dialogParent,dialogNext}=practice;
    if(dialog.parentNode!==dialogParent)dialogParent.insertBefore(dialog,dialogNext?.parentNode===dialogParent?dialogNext:null);
    dialog.classList.remove('calendar-native-inline');
  }

  function advanceCalendarPractice(action) {
    const practice=calendarPractice;if(!practice)return;
    const expected=['next','previous','today','detail','close'][practice.step];
    if(action!==expected)return;
    practice.step++;
    renderCalendarPractice();
  }

  // A withdrawn date or a scope change is not a user completing the close step.
  function discardCalendarPracticeDetail() {
    state.detailTrigger = null;
    els.calendarDetailModal.classList.add('hidden');
    els.calendarDetailTitle.textContent = '日期說明';
    els.calendarDetailDate.textContent = '';
    els.calendarDetailItems.replaceChildren();
  }

  function closeCalendarPractice(restore) {
    const practice=calendarPractice;if(!practice)return;
    calendarPractice=null;practice.cleanup.forEach(fn=>fn());
    restoreCalendarPracticeHint(practice);
    practice.dialog.classList.add('hidden');practice.dialog.classList.remove('member-tour-dialog-top');
    practice.dialog.setAttribute('role','dialog');practice.dialog.setAttribute('aria-modal','true');
    practice.dialog.style.removeProperty('--member-tour-progress');practice.back.hidden=false;practice.skip.hidden=false;practice.next.hidden=false;
    discardCalendarPracticeDetail();
    if(restore&&practice.scope===practiceScope()&&!els.calendarView.classList.contains('hidden')) {
      state.visibleMonth=practice.month;renderCalendar();
      window.NativePagePractice?.restoreTierView?.(practice.tierView);
      practice.opener?.focus({preventScroll:true});
    }
  }

  function calendarDateLabel(isoDate) {
    const date = parseIsoDate(isoDate);
    return date ? new Intl.DateTimeFormat('zh-Hant-TW', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }).format(date) : '日期說明';
  }

  function itemOnDate(item, date) {
    const startsOn = String(item && item.startsOn || '');
    const endsOn = String(item && item.endsOn || startsOn);
    return Boolean(startsOn && endsOn && startsOn <= date && endsOn >= date);
  }

  function isSafeCalendarLink(value) {
    const url = String(value || '').trim();
    return /^https:\/\/[^\s<>"']+$/i.test(url) && /^https:\/\/[^\/?#@]+(?:[\/?#]|$)/i.test(url);
  }

  function calendarItemOverlapsRange(item, start, end) {
    const startsOn = String(item && item.startsOn || '');
    const endsOn = String(item && item.endsOn || startsOn);
    return Boolean(startsOn && endsOn && startsOn <= end && endsOn >= start);
  }

  function visibleRangeForMonth(month) {
    const first = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1));
    const start = new Date(first);
    start.setUTCDate(start.getUTCDate() - start.getUTCDay());
    const end = new Date(start);
    end.setUTCDate(end.getUTCDate() + 41);
    return { start: toIsoDate(start), end: toIsoDate(end) };
  }

  function calendarMonthRange(month) {
    const start = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1));
    const end = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0));
    return { start: toIsoDate(start), end: toIsoDate(end) };
  }

  function calendarMonthLabel(month) {
    return new Intl.DateTimeFormat('zh-Hant-TW', { timeZone: 'UTC', year: 'numeric', month: 'long' }).format(month);
  }

  function taipeiToday() {
    const values = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).forEach((part) => { if (part.type !== 'literal') values[part.type] = part.value; });
    return values.year + '-' + values.month + '-' + values.day;
  }

  function firstOfMonth(value) {
    const date = parseIsoDate(value);
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
  }

  function addMonths(date, amount) {
    return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + Number(amount || 0), 1));
  }

  function parseIsoDate(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]) ? date : null;
  }

  function toIsoDate(date) {
    return date.toISOString().slice(0, 10);
  }

  function safeAccent(value) {
    return /^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '#df6b4d';
  }

  const CARD_STYLE_KEYS = Object.freeze(['forest', 'midnight', 'ocean', 'sunset', 'lavender', 'rose', 'gold', 'platinum', 'mint', 'cherry']);
  function applyCalendarItemAccent(element, item) {
    const accent = safeAccent(item && item.accent);
    element.style.setProperty('--item-accent', accent);
    element.style.setProperty('--item-foreground', accentForeground(accent));
    // Server-owned tier style also overrides legacy custom colours in both views.
    const styleKey = String(item && item.tierStyleKey || '');
    if (item && item.itemType === 'event' && item.accentMode === 'lowest_tier'
        && CARD_STYLE_KEYS.includes(styleKey)) {
      element.classList.add('is-tier-style');
      element.dataset.tierCardStyle = styleKey;
    }
  }

  function accentForeground(value) {
    const hex = safeAccent(value).slice(1);
    const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
    const luminance = channels.reduce((sum, channel, index) => sum + (channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)) * [0.2126, 0.7152, 0.0722][index], 0);
    return luminance > 0.179 ? '#000000' : '#ffffff';
  }

  function setView(view) {
    els.loadingView.classList.toggle('hidden', view !== 'loading');
    els.errorView.classList.toggle('hidden', view !== 'error');
    els.calendarView.classList.toggle('hidden', view !== 'calendar');
  }

  function startLoginProgress(status, ceiling) {
    stopLoginProgress();
    const maximum = Math.max(loginProgressValue, Math.min(98, Number(ceiling) || loginProgressValue));
    setLoginProgress(loginProgressValue, status);
    loginProgressTimer = window.setInterval(() => {
      const remaining = maximum - loginProgressValue;
      if (remaining <= 0) return stopLoginProgress();
      setLoginProgress(Math.min(maximum, loginProgressValue + Math.max(1, Math.ceil(remaining * .12))), status);
    }, LOGIN_PROGRESS_TICK_MS);
  }

  function stopLoginProgress() {
    if (loginProgressTimer !== null) window.clearInterval(loginProgressTimer);
    loginProgressTimer = null;
  }

  function completeLoginProgress(status) {
    stopLoginProgress();
    // 資料就緒便交還操作，不讓裝飾性動畫阻塞主要畫面。
    setLoginProgress(100, status);
    return Promise.resolve();
  }

  function setLoginProgress(value, status) {
    const progress = Math.max(loginProgressValue, Math.max(0, Math.min(100, Math.round(Number(value) || 0))));
    loginProgressValue = progress;
    els.loadingProgress.setAttribute('aria-valuenow', String(progress));
    els.loadingProgress.setAttribute('aria-valuetext', `${progress}%`);
    els.loadingProgressBar.style.width = `${progress}%`;
    els.loadingProgressText.textContent = `${progress}%`;
    if (status) els.loadingStatus.textContent = status;
  }

  function showError(error) {
    const membershipRequired = error && error.code === 'MEMBERSHIP_REQUIRED';
    const maintenance = error && error.code === 'SYSTEM_MAINTENANCE';
    els.errorTitle.textContent = maintenance ? '系統維護中' : error && error.code === 'CONFIG_ERROR' ? '系統尚未完成設定' : membershipRequired ? '請先加入會員' : '活動日曆暫時無法載入';
    els.errorMessage.textContent = membershipRequired ? '加入會員並完成會員資料後，才能使用活動日曆功能。' : error && error.message ? error.message : '請稍後重新整理再試。';
    els.joinMemberButton.classList.toggle('hidden', !membershipRequired);
    els.retryButton.classList.toggle('hidden', membershipRequired);
    setView('error');
  }
  window.MemberClientQaHooks = Object.freeze({ surface: 'calendar', refresh: () => loadCalendar() });
})();
