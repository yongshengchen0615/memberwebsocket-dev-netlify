(() => {
  'use strict';
  let config = null;
  let idToken = '';
  let sequence = 0;
  let timer = null;
  let inFlight = false;
  let queued = false;
  let disposed = false;
  let renderedItems = [];
  let inventoryReady = false;
  let refreshStatus = '';
  let refreshNeedsRender = false;
  let checkScope = null;
  let memberId = '';
  let inventoryRequested = false;
  let eventTicketMaxPerDay = 1;
  let eventTicketRemaining = null;
  let categoryLimitsReady = false;
  let pointTicketMaxPerRedemption = 1;
  let pointTicketRemaining = null;
  let currentBookingId = '';
  let currentBookingDate = '';
  let currentServiceIds = new Set();
  let currentServiceAmounts = new Map();
  let currentPartySize = 1;
  const selected = new Map();
  const kinds = { points: '集點卡票券', event: '票卷', calendar: '會員活動' };
  const kindOrder = ['calendar', 'points', 'event'];
  const selectableKinds = new Set(['points', 'event']);
  // Both booking-api and booking-group-api accept 20 selections across the two kinds.
  const maxBookingSelections = 20;
  const remainingBookingSlots = () => Math.max(0, maxBookingSelections - selected.size);
  const guidedTicketId = (() => {
    const id = new URLSearchParams(window.location.search).get('eventTicketId') || '';
    return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : '';
  })();
  const el = (id) => document.getElementById(id);
  const keyFor = (kind, id) => `${String(kind || '')}:${String(id || '')}`;
  const allowed=item=>window.BusinessContext?.allowsBenefit?.(item?.kind)!==false;
  const ownerEligible = () => window.BookingGroupUI?.skipsBenefitReview?.() !== true;
  const hasBenefitFeature=()=>kindOrder.some(kind=>allowed({kind}));

  function state(value, message) {
    const section = el('bookingBenefits');
    if (!section) return;
    section.dataset.state = value;
    el('bookingBenefitsStatus').textContent = message;
    el('bookingBenefitsRetry').classList.toggle('hidden', value !== 'error');
    el('bookingBenefitsList').setAttribute('aria-busy', String(value === 'loading'));
  }

  function selectionPayload() {
    if (!ownerEligible()) return [];
    return [...selected.values()].filter(allowed).map((item) => ({ kind: item.kind, id: item.id }));
  }

  function selectionSummary() {
    if (!ownerEligible()) return [];
    return [...selected.values()].filter(allowed).map((item) => ({
      kind: item.kind,
      id: item.id,
      title: item.title || kinds[item.kind] || '可用權益',
      cardTitle: item.cardTitle || '',
      status: item.status || 'pending',
    }));
  }

  function renderSummary(root) {
    if (!root) return;
    root.querySelector('.booking-selected-offers')?.remove();
    const tickets = selectionSummary();
    if (!tickets.length) return;
    const line = document.createElement('p');
    line.className = 'booking-selected-offers';
    // These are reservations for later verification, never client-side discounts.
    line.textContent = '本次使用：' + tickets.map(item => item.title).join('、') + '（核銷時確認，未折抵預約金額）';
    root.appendChild(line);
  }

  function emitSelectionChange(readinessOnly = false, removed = false) {
    window.dispatchEvent(new CustomEvent('booking:benefits-changed', {
      detail: { benefits: selectionPayload(), summary: selectionSummary(), readinessOnly, removed },
    }));
  }

  function selectedCount(kind) {
    return [...selected.values()].filter((item) => item.kind === kind).length;
  }

  function selectedEventCount() {
    return selectedCount('event');
  }

  function selectedPointCount() {
    return selectedCount('points');
  }

  function eventSelectionLimit() {
    if (eventTicketRemaining == null) return eventTicketMaxPerDay > 0 ? eventTicketMaxPerDay : null;
    return eventTicketMaxPerDay > 0 ? Math.min(eventTicketRemaining, eventTicketMaxPerDay) : eventTicketRemaining;
  }

  function pointSelectionLimit() {
    if (pointTicketRemaining == null) return pointTicketMaxPerRedemption > 0 ? pointTicketMaxPerRedemption : null;
    return pointTicketMaxPerRedemption > 0 ? Math.min(pointTicketRemaining, pointTicketMaxPerRedemption) : pointTicketRemaining;
  }

  let visibleConditionItems=[];
  function renderBenefitConditions(items){
    const details=el('bookingBenefitConditions'),list=el('bookingBenefitConditionsList');
    if(!details||!list)return;
    if(refreshStatus==='loading'&&items.length){details.hidden=true;return;}
    list.replaceChildren();
    // Count unique choices in this review, not lifetime holdings or the shop's daily quota.
    const slots = remainingBookingSlots();
    const remaining = {
      points: pointTicketMaxPerRedemption && pointTicketRemaining == null
        ? null : Math.max(0, (pointSelectionLimit() ?? Infinity) - selectedPointCount()),
      event: eventTicketMaxPerDay && eventTicketRemaining == null
        ? null : Math.max(0, (eventSelectionLimit() ?? Infinity) - selectedEventCount()),
    };
    const rows=new Map();
    for(const item of items){
      if(item?.kind==='calendar' && item.locked!==false)continue;
      const title=String(item?.title||'').trim(),condition=String(item?.conditionLabel||'').trim();
      if(!title||!condition)continue;
      const key=JSON.stringify([item.kind,item.id,item.cardId,title,condition]);
      if(!rows.has(key))rows.set(key,{kind:item.kind,title,condition,choices:new Set()});
      if(item.selectionId)rows.get(key).choices.add(keyFor(item.kind,item.selectionId));
    }
    for(const row of rows.values()){
      const block=document.createElement('div');
      const title=document.createElement('strong');title.textContent=row.title;
      const condition=document.createElement('p');
      let count='';
      const cap=remaining[row.kind];
      if(refreshStatus==='error')count='上次資料 · ';
      else if(row.choices.size && cap!=null){
        const picked=[...row.choices].filter(key=>selected.has(key)).length;
        const available=Math.min(row.choices.size-picked,cap,slots);
        count=picked ? `已選 ${picked} 張，還可選 ${available} 張 · ` : `本次可選 ${available} 張 · `;
      }
      condition.textContent=count+row.condition;
      block.append(title,condition);list.append(block);
    }
    details.hidden=!rows.size;
    if(details.hidden)details.open=false;
  }

  function updateCategoryLimitHint() {
    const hint = el('bookingBenefitLimits');
    if (!hint) return;
    if(refreshStatus||!ownerEligible()){hint.hidden=true;hint.textContent='';return;}
    const parts = [];
    if (categoryLimitsReady && allowed({kind:'points'}) && pointTicketMaxPerRedemption > 0)
      parts.push(`集點卡每日最多 ${pointTicketMaxPerRedemption} 張${pointTicketRemaining===null?'':`，當日還可選 ${Math.max(0, (pointSelectionLimit() ?? 0) - selectedPointCount())} 張集點卡券`}`);
    if (categoryLimitsReady && allowed({kind:'event'}) && eventTicketMaxPerDay > 0)
      parts.push(`活動票卷每日最多 ${eventTicketMaxPerDay} 張${eventTicketRemaining===null?'':`，當日還可選 ${Math.max(0, (eventSelectionLimit() ?? 0) - selectedEventCount())} 張活動票卷`}`);
    hint.hidden = !parts.length;
    const copy = parts.join('；');
    if (hint.textContent !== copy) hint.textContent = copy;
  }

  function normalizeLimit(value) {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 50 ? parsed : 1;
  }

  function hasLimit(value) {
    return Number(value) > 0;
  }

  function limitLabel(value, unitLabel) {
    return hasLimit(value) ? `${value} 張` : `不限張數${unitLabel ? `（${unitLabel}）` : ''}`;
  }

  function requiredServiceIds(item) {
    return (Array.isArray(item?.requiredServiceIds) ? item.requiredServiceIds : [])
      .map((value) => String(value || '').trim())
      .filter(Boolean);
  }

  function requiredServiceTitles(item) {
    return (Array.isArray(item?.requiredServiceTitles) ? item.requiredServiceTitles : [])
      .map((value) => String(value || '').trim())
      .filter(Boolean);
  }

  function serviceIdKey(value) {
    return String(value || '').trim();
  }

  function serviceRequirementMet(item) {
    const groups = Array.isArray(item?.requiredServiceGroups) ? item.requiredServiceGroups : [];
    if (groups.length) {
      return groups.some(group => Array.isArray(group) && group.length > 0
        && group.every(serviceId => currentServiceIds.has(serviceIdKey(serviceId))));
    }
    const required = requiredServiceIds(item);
    if (!required.length) return true;
    const matchMode = item?.requiredServiceMatchMode === 'all' ? 'all' : 'any';
    return matchMode === 'all'
      ? required.every((serviceId) => currentServiceIds.has(serviceIdKey(serviceId)))
      : required.some((serviceId) => currentServiceIds.has(serviceIdKey(serviceId)));
  }

  function amountRequirementMet(item) {
    if (item?.kind !== 'event' || !item.minBookingAmountMode || item.minBookingAmountMode === 'none') return true;
    const minimum = Number(item.minBookingAmount || 0);
    if (!Number.isFinite(minimum) || minimum < 1) return false;
    const ids = item.minBookingAmountMode === 'selected_services'
      ? new Set(Array.isArray(item.minBookingServiceIds) ? item.minBookingServiceIds.map(serviceIdKey) : [])
      : null;
    if (item.minBookingAmountMode === 'selected_services' && !ids.size) return false;
    if (item.minBookingAmountMode !== 'total' && item.minBookingAmountMode !== 'selected_services') return false;
    let amount = 0;
    for (const [id, value] of currentServiceAmounts) {
      if (!ids || ids.has(id)) amount += value;
    }
    return amount >= minimum;
  }

  function partyRequirementMet(item) {
    if (item?.kind !== 'event') return true;
    const min = Number(item.minBookingPartySize || 0);
    const max = Number(item.maxBookingPartySize || 0);
    if (!Number.isSafeInteger(min) || min < 0 || min > 20 || !Number.isSafeInteger(max) || max < 0 || max > 20 || (max > 0 && max < Math.max(1, min))) return false;
    return (min === 0 || currentPartySize >= min) && (max === 0 || currentPartySize <= max);
  }

  function ticketRequirementMet(item) {
    return serviceRequirementMet(item) && amountRequirementMet(item) && partyRequirementMet(item);
  }

  function ticketRequirementMessage(item) {
    return !serviceRequirementMet(item) ? serviceRequirementMessage(item)
      : !amountRequirementMet(item) ? `一般預約未達金額門檻：${String(item.minBookingAmountLabel || '請確認最低預約金額')}。`
      : !partyRequirementMet(item) ? `預約人數不符合票券條件：${String(item.minBookingPartySizeLabel || '請確認至少或剛好的預約人數')}。`
      : '';
  }

  function serviceRequirementMessage(item) {
    const compact = String(item?.requiredServiceRequirementLabel || '').trim();
    if (compact) return `${compact}才能使用這張票券。`;
    const required = requiredServiceTitles(item);
    if (item?.requiredServiceGroups?.length || !required.length || required.length !== requiredServiceIds(item).length) {
      return '請確認指定的預約項目，再使用這張票券。';
    }
    return item?.requiredServiceMatchMode === 'all'
      ? `需先預約「${required.join('、')}」所有項目才能使用這張票券。`
      : `需先預約「${required.join('、')}」其中一個項目才能使用這張票券。`;
  }

  function pointItemForSelection(selectionId) {
    const id = String(selectionId || '');
    return renderedItems.find((item) => item?.kind === 'points' && String(item.selectionId || '') === id) || null;
  }

  function selectedPointSpend(cardId) {
    const key = String(cardId || '');
    let total = 0;
    for (const item of selected.values()) {
      if (item.kind !== 'points') continue;
      const offer = pointItemForSelection(item.id);
      if (!offer || String(offer.cardId || '') !== key) continue;
      total += Math.max(0, Number(offer.pointCost || 0));
    }
    return total;
  }

  function pointBudget(item) {
    const balance = Math.max(0, Number(item?.pointBalance || 0));
    const cost = Math.max(0, Number(item?.pointCost || 0));
    const spent = selectedPointSpend(item?.cardId);
    return {
      balance,
      cost,
      spent,
      affordable: cost > 0 && spent + cost <= balance,
    };
  }

  function setRefreshing(message) {
    refreshStatus = 'loading';
    const details = el('bookingBenefitConditions');
    const limits = el('bookingBenefitLimits');
    if (details) details.hidden = true;
    if (limits) limits.hidden = true;
    state('loading', message);
    notifyReadiness();
  }

  function notifyReadiness() {
    // A read alone must not invalidate the request ID of an uncertain booking write.
    if (selected.size) window.dispatchEvent(new Event('booking:benefits-readiness'));
  }

  function reconcileSelectedItems(items, eventLimit = null) {
    // During a dated roster refresh valid choices are hidden until confirmed.
    if (!ownerEligible() && !window.BookingGroupUI?.benefitReviewPending?.()) {
      const changed = selected.size > 0;
      selected.clear();
      return changed;
    }
    const byKey = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      const kind = String(item?.kind || '');
      const id = String(item?.selectionId || '');
      if (selectableKinds.has(kind) && id) byKey.set(keyFor(kind, id), item);
    }

    const pointSpendByCard = new Map();
    let selectedEvents = 0;
    let selectedPoints = 0;
    const pointLimit = categoryLimitsReady ? pointSelectionLimit() : null;
    let changed = false;
    for (const [key, selection] of [...selected.entries()]) {
      const item = byKey.get(key);
      if (!item || item.selectable !== true || item.locked === true || !ticketRequirementMet(item)
        || (selection.kind === 'event' && (item.reservedInSnapshot
          || (item.reservedForBooking && !item.reservedForCurrentBooking)))) {
        selected.delete(key);
        changed = true;
        continue;
      }
      if (selection.kind === 'event') {
        if (eventLimit !== null && selectedEvents >= eventLimit) {
          selected.delete(key);
          changed = true;
        } else {
          selectedEvents += 1;
        }
        continue;
      }
      if (selection.kind !== 'points') continue;

      const cardId = String(item.cardId || '');
      const balance = Math.max(0, Number(item.pointBalance || 0));
      const cost = Math.max(0, Number(item.pointCost || 0));
      const spent = Number(pointSpendByCard.get(cardId) || 0);
      if ((pointLimit !== null && selectedPoints >= pointLimit) || !cardId || cost <= 0 || spent + cost > balance) {
        selected.delete(key);
        changed = true;
        continue;
      }
      selectedPoints += 1;
      pointSpendByCard.set(cardId, spent + cost);
    }
    return changed;
  }

  async function handleSelectionChange(item, input) {
    if (!input.isConnected) return;
    if (!ownerEligible() || !allowed(item)) { input.checked = false; return; }
    const selectionId = String(item.selectionId || '');
    const selectedKey = selectionId ? keyFor(item.kind, selectionId) : '';
    if (!input.checked) {
      if (selectedKey) selected.delete(selectedKey);
      render(renderedItems);
      emitSelectionChange();
      return;
    }
    if (refreshStatus) { input.checked = selected.has(selectedKey); return; }
    if (!remainingBookingSlots()) {
      input.checked = false;
      render(renderedItems);
      return;
    }

    if (!ticketRequirementMet(item)) {
      input.checked = false;
      const message = ticketRequirementMessage(item);
      render(renderedItems);
      state('ready', message);
      el('bookingBenefitsStatus')?.focus?.({ preventScroll: false });
      return;
    }

    const eventLimit = eventSelectionLimit();
    const pointLimit = pointSelectionLimit();
    if (item.kind === 'event' && eventLimit !== null && selectedEventCount() >= eventLimit) {
      input.checked = false;
      state('ready', '此預約日的活動票卷已達可選上限。');
      render(renderedItems);
      return;
    }
    if (item.kind === 'points' && pointLimit !== null && selectedPointCount() >= pointLimit) {
      input.checked = false;
      state('ready', `此預約日的集點卡券已達可選上限。`);
      render(renderedItems);
      return;
    }
    if (item.kind === 'points') {
      const budget = pointBudget(item);
      if (!budget.affordable) {
        input.checked = false;
        const cardTitle = String(item.cardTitle || '集點卡');
        state('ready', `${cardTitle}目前 ${budget.balance} 點，本次已選票券需 ${budget.spent} 點，無法再使用需 ${budget.cost} 點的票券。`);
        render(renderedItems);
        return;
      }
    }

    if (!selectionId) {
      input.checked = false;
      render(renderedItems);
      return;
    }
    selected.set(selectedKey, { kind: item.kind, id: selectionId, title: String(item.title || ''), cardTitle: item.kind === 'points' ? String(item.cardTitle || '') : '', status: 'pending' });
    render(renderedItems);
    emitSelectionChange();
  }

  function updateReadyMessage(cardCount) {
    if (refreshStatus === 'loading') return state('loading', '正在確認你的可用權益…');
    if (refreshStatus === 'error') {
      return state('error', inventoryReady && renderedItems.length
        ? '優惠同步失敗，無法確認可用張數。請重新載入，或取消勾選後再預約。'
        : '優惠暫時無法載入，仍可正常預約。');
    }
    if (!cardCount) {
      state('empty', '本次沒有可用優惠。');
      return;
    }
    state('ready', remainingBookingSlots() ? ''
      : `本次預約已選滿 ${maxBookingSelections} 張票券。取消勾選後可改選其他票券。`);
  }

  function render(items = renderedItems) {
    refreshNeedsRender = Boolean(refreshStatus);
    renderedItems = (Array.isArray(items) ? items : []).filter(allowed);
    const guide = el('bookingTicketGuide');
    if (guide && guidedTicketId) guide.classList.toggle('hidden', !allowed({kind:'event'}));
    if (guide && guidedTicketId && allowed({kind:'event'})) {
      const owned = renderedItems.find(item => item.kind === 'event' && item.id === guidedTicketId && item.selectionId);
      const guideText = el('bookingTicketGuideText');
      if (guideText) guideText.textContent = owned
        ? '請切換至一般預約模式，選擇日期、服務與時段，在同頁「可用優惠」勾選「' + String(owned.title || '票卷') + '」，再確認送出預約。服務完成時，系統會再次確認優惠是否符合使用條件。'
        : '請切換至一般預約模式，選擇日期、服務與時段，在同頁「可用優惠」勾選已發放且符合使用條件的票卷。若未顯示票券，請檢查會員資格、活動期限與使用名額。';
    }
    window.dispatchEvent(new CustomEvent('booking:benefits-loaded', { detail: { items: renderedItems } }));
    updateCategoryLimitHint();
    const list = el('bookingBenefitsList');
    if (!list) return;
    const eventLimit = eventSelectionLimit();
    const pointLimit = pointSelectionLimit();
    const slots = remainingBookingSlots();
    // A dated roster or service repaint can arrive between focus and Space.
    // Restore only the same still-eligible checkbox, never its row position.
    const focused = document.activeElement;
    const previous = focused && list.contains?.(focused) ? focused.dataset : null;
    let restoreFocus = null;
    list.replaceChildren();
    visibleConditionItems=[];
    // The snapshot flow reads the shared inventory above, independently of the booking draft.
    if (!ownerEligible()){renderBenefitConditions([]);return updateReadyMessage(0);}
    let cardCount = 0;

    for (const kind of kindOrder) {
      const groupItems = renderedItems.filter((item) => {
        if (item?.kind !== kind) return false;
        if (kind === 'calendar') return true; // Existing informational activities stay read-only.
        if (!selectableKinds.has(kind) || item.selectable !== true || item.locked === true) return false;
        const selectionId = String(item.selectionId || '');
        if (!selectionId || !ticketRequirementMet(item)) return false;
        if (kind === 'event' && (item.reservedInSnapshot || (item.reservedForBooking && !item.reservedForCurrentBooking))) return false;
        const isSelected = selected.has(keyFor(kind, selectionId));
        if (!isSelected && !slots) return false;
        if (kind === 'event') return isSelected || eventLimit === null || selectedEventCount() < eventLimit;
        const balance = Number(item.pointBalance);
        const cost = Number(item.pointCost);
        if (!Number.isFinite(balance) || !Number.isFinite(cost) || cost <= 0 || balance < cost || !String(item.cardId || '')) return false;
        if (!isSelected && pointLimit !== null && selectedPointCount() >= pointLimit) return false;
        return isSelected || pointBudget(item).affordable;
      });
      if (!groupItems.length) continue;
      visibleConditionItems.push(...groupItems);

      const group = document.createElement('section');
      group.className = 'booking-benefit-group';
      group.dataset.benefitKind = kind;

      const heading = document.createElement('div');
      heading.className = 'booking-benefit-group-heading';
      const groupTitle = document.createElement('h3');
      groupTitle.className = 'booking-benefit-group-title';
      groupTitle.textContent = kinds[kind];
      heading.append(groupTitle);

      const grid = document.createElement('div');
      grid.className = 'booking-benefit-group-grid';

      for (const item of groupItems) {
        const selectionId = String(item.selectionId || '');
        const key = keyFor(item.kind, selectionId);
        const isSelected = Boolean(selectionId && selected.has(key));

        // Keep eligibility checks above; render only the title and public description.
        const card = document.createElement('article');
        card.className = 'booking-benefit booking-benefit-compact';
        if (item.kind === 'event') card.classList.add('event-ticket');
        if ((item.kind === 'event' || item.kind === 'calendar') && window.EventTicketUI?.applyTierCardStyle) {
          window.EventTicketUI.applyTierCardStyle(card, item);
        }
        if (item.kind === 'points') {
          card.classList.add('ui-ticket');
          card.dataset.cardStyle = window.MemberUI.pointCardStyleKey(item.cardStyleKey);
        }
        card.dataset.benefitKind = kind;
        card.classList.toggle('is-selected', isSelected);
        if (guidedTicketId && kind === 'event' && item.id === guidedTicketId) card.classList.add('is-guided-ticket');

        const title = document.createElement('span');
        title.className = 'booking-benefit-name';
        title.textContent = String(item.title || '可用權益');

        const copy = document.createElement('span');
        copy.className = 'booking-benefit-copy';
        copy.append(title);
        const publicCopy = typeof item.description === 'string' ? item.description.trim() : '';
        let descriptionId = '';
        if (publicCopy) {
          const description = document.createElement('span');
          description.className = 'booking-benefit-description';
          descriptionId = `booking-benefit-description-${cardCount}`;
          description.id = descriptionId;
          description.textContent = publicCopy;
          copy.append(description);
        }

        if (kind === 'calendar') {
          card.append(copy);
        } else {
          const choose = document.createElement('label');
          choose.className = 'booking-benefit-select';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = isSelected;
          input.disabled = refreshStatus === 'error' && !isSelected;
          input.dataset.bookingBenefitKind = kind;
          input.dataset.bookingBenefitId = selectionId;
          if (!input.disabled && previous?.bookingBenefitKind === kind && previous.bookingBenefitId === selectionId)
            restoreFocus = input;
          input.setAttribute('aria-label', `本次預約使用${title.textContent}`);
          if (descriptionId) input.setAttribute('aria-describedby', descriptionId);
          choose.append(copy, input);
          input.addEventListener('change', () => { void handleSelectionChange(item, input); });
          card.append(choose);
        }

        grid.appendChild(card);
        cardCount += 1;
      }

      group.append(heading, grid);
      list.appendChild(group);
    }
    renderBenefitConditions(inventoryReady?visibleConditionItems:[]);
    updateReadyMessage(cardCount);
    if (restoreFocus && document.activeElement === document.body) restoreFocus.focus({ preventScroll: true });
  }

  function setServiceContext(services, partySize = 1) {
    const rows = Array.isArray(services) ? services : [];
    const parsedPartySize = Number(partySize);
    currentPartySize = Number.isSafeInteger(parsedPartySize) && parsedPartySize >= 1 && parsedPartySize <= 20 ? parsedPartySize : 1;
    currentServiceIds = new Set();
    currentServiceAmounts = new Map();
    for (const row of rows) {
      const id = serviceIdKey(typeof row === 'string' ? row : row?.serviceId);
      if (!id) continue;
      currentServiceIds.add(id);
      const amount = typeof row === 'string' ? 0 : Number(row?.amount);
      if (Number.isSafeInteger(amount) && amount >= 0)
        currentServiceAmounts.set(id, (currentServiceAmounts.get(id) || 0) + amount);
    }
    // An empty list during a context transition is not the target inventory.
    // editBooking restores its selection before services finish rendering.
    const changed = inventoryReady && reconcileSelectedItems(renderedItems);
    render(renderedItems);
    if (changed) {
      emitSelectionChange(false, true);
      if (!refreshStatus) state('ready', '目前預約項目、金額或預約人數不符合部分票券條件，已自動取消那些票券。');
    }
  }

  function setSelection(items) {
    selected.clear();
    for (const item of Array.isArray(items) ? items : []) {
      const kind = String(item?.kind || item?.benefitKind || '');
      const id = String(item?.id || item?.benefitRef || '');
      if (!selectableKinds.has(kind) || !id || !allowed({kind})) continue;
      selected.set(keyFor(kind, id), {
        kind, id,
        title: String(item?.title || item?.titleSnapshot || ''),
        cardTitle: String(item?.cardTitle || ''),
        status: String(item?.status || 'pending'),
      });
    }
    if (el('bookingBenefitsList')) render(renderedItems);
    emitSelectionChange();
  }

  function clearSelection(removed = false) {
    if (!selected.size) return;
    selected.clear();
    if (el('bookingBenefitsList')) render(renderedItems);
    emitSelectionChange(false, removed);
  }

  function clearInventory(removed = false) {
    inventoryReady = false;
    refreshStatus = '';
    categoryLimitsReady = false;
    eventTicketRemaining = null;
    pointTicketRemaining = null;
    const hadSelection = selected.size > 0;
    selected.clear();
    render([]);
    if (hadSelection) emitSelectionChange(false, removed);
  }

  function setBookingContext(bookingId = '') {
    const nextBookingId = String(bookingId || '');
    if (nextBookingId === currentBookingId) return;
    currentBookingId = nextBookingId;
    clearInventory();
    if (config && !disposed) syncNow(true);
  }

  function setBookingDate(date = '') {
    const next = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : '';
    if (next === currentBookingDate) return;
    currentBookingDate = next;
    inventoryReady = false;
    refreshStatus = '';
    categoryLimitsReady = false;
    eventTicketRemaining = null;
    pointTicketRemaining = null;
    if (inFlight) { sequence += 1; queued = true; }
    render([]);
  }

  async function load() {
    if (!config || disposed || !inventoryRequested || !hasBenefitFeature()) return;
    if (inFlight) return;
    const current = ++sequence;
    inFlight = true;
    setRefreshing(renderedItems.length ? '正在背景同步可用權益…' : '正在確認你的可用權益…');
    try {
      checkScope?.();
      const result = await window.BookingSystem.bookingBenefits(config, idToken, currentBookingId, currentBookingDate);
      if (current !== sequence || disposed) return;
      checkScope?.();
      const nextEventLimit = normalizeLimit(result?.eventTicketMaxPerDay);
      const nextPointLimit = normalizeLimit(result?.pointTicketMaxPerRedemption);
      const nextCategoryLimitsReady = Object.hasOwn(result ?? {}, 'eventTicketRemaining')
        || Object.hasOwn(result ?? {}, 'pointTicketRemaining');
      const rawPointRemaining = result?.pointTicketRemaining;
      const nextPointRemaining = Number.isInteger(rawPointRemaining) && rawPointRemaining >= 0 && rawPointRemaining <= 50
        ? rawPointRemaining : null;
      const rawEventRemaining = result?.eventTicketRemaining;
      const nextEventRemaining = Number.isInteger(rawEventRemaining) && rawEventRemaining >= 0 && rawEventRemaining <= 50
        ? rawEventRemaining : null;
      const nextItems = (Array.isArray(result?.items) ? result.items : []).filter(allowed);
      const becameReady = currentBookingDate !== '' && !inventoryReady;
      inventoryReady = true;
      refreshStatus = '';
      const changed = refreshNeedsRender || nextEventLimit !== eventTicketMaxPerDay
        || nextCategoryLimitsReady !== categoryLimitsReady
        || nextEventRemaining !== eventTicketRemaining
        || nextPointRemaining !== pointTicketRemaining
        || nextPointLimit !== pointTicketMaxPerRedemption
        || JSON.stringify(nextItems) !== JSON.stringify(renderedItems);
      eventTicketMaxPerDay = nextEventLimit;
      eventTicketRemaining = nextEventRemaining;
      categoryLimitsReady = nextCategoryLimitsReady;
      pointTicketMaxPerRedemption = nextPointLimit;
      pointTicketRemaining = nextPointRemaining;
      const previousPointCount = selectedPointCount();
      const previousEventCount = selectedEventCount();
      const selectionChanged = reconcileSelectedItems(nextItems, nextCategoryLimitsReady ? eventSelectionLimit() : null);
      if (changed || selectionChanged) render(nextItems);
      else {
        // A confirmed unchanged response can reveal the same rows without rebuilding the disclosure.
        const details = el('bookingBenefitConditions');
        const limits = el('bookingBenefitLimits');
        if (details) details.hidden = !ownerEligible() || !el('bookingBenefitConditionsList')?.childElementCount;
        if (limits) limits.hidden = !ownerEligible() || !limits.textContent;
        updateReadyMessage(el('bookingBenefitsList')?.querySelectorAll('.booking-benefit').length || 0);
      }
      if (selectedPointCount() < previousPointCount)
        state('ready', '部分已選票券不符合目前日期的可用張數或使用條件，已取消勾選。');
      else if (selectedEventCount() < previousEventCount)
        state('ready', '部分已選活動票卷不符合目前日期的可用張數或使用條件，已取消勾選。');
      if (selectionChanged || becameReady) emitSelectionChange(!selectionChanged, selectionChanged);
    } catch (error) {
      if (current !== sequence || disposed) return;
      // A failed request may have started before the member or merchant changed.
      let transient = !(error?.status >= 400 && error.status < 500) &&
        ['NETWORK_ERROR', 'API_TIMEOUT', 'DATABASE_ERROR'].includes(error?.code);
      try { checkScope?.(); } catch { transient = false; }
      if (!transient) clearInventory(true);
      refreshStatus = 'error';
      refreshNeedsRender = true;
      if (inventoryReady && renderedItems.length) {
        updateCategoryLimitHint();
        renderBenefitConditions(ownerEligible() ? visibleConditionItems : []);
        for (const input of el('bookingBenefitsList').querySelectorAll('input')) input.disabled = !input.checked;
      }
      updateReadyMessage();
    } finally {
      inFlight = false;
      if (queued && !disposed) { queued = false; syncNow(); }
      else if (!disposed) notifyReadiness();
    }
  }

  function invalidate() {
    if (!config || disposed || !inventoryRequested || !hasBenefitFeature()) return;
    if (inFlight) {
      sequence += 1;
      queued = true;
      return;
    }
    if (timer !== null) return;
    timer = window.setTimeout(() => { timer = null; void load(); }, 450);
    setRefreshing('正在背景同步可用權益…');
  }

  function syncNow(invalidatePending = true) {
    if (!config || disposed || !hasBenefitFeature() || (!inventoryRequested && invalidatePending)) return;
    inventoryRequested = true;
    // Reopening the same inventory can reuse its pending read. Context changes
    // need a fresh result and must discard the response already in flight.
    if (invalidatePending && inFlight) {
      sequence += 1;
      queued = true;
    }
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    void load();
  }

  function start(nextConfig, token, { defer = false } = {}) {
    if (config || !el('bookingBenefits')) return;
    config = nextConfig;
    idToken = token;
    checkScope = window.BookingSystem?.requestGuard?.(config);
    inventoryRequested = !defer;
    el('bookingBenefitsRetry')?.addEventListener('click', () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      void load();
    });
    if (!hasBenefitFeature()) render([]);
    if (inventoryRequested) void load();
  }

  let freshness = null;
  function stop() {
    disposed = true;
    sequence++;
    if (timer !== null) window.clearTimeout(timer);
    window.clearTimeout(freshness);
  }
  function endMemberAccess() {
    if (!config || disposed) return;
    stop();
    clearInventory();
  }
  window.addEventListener('member:access-ended', endMemberAccess);
  window.addEventListener('booking:member-loaded', event => {
    const next = String(event.detail?.profile?.lineUserId || '');
    if (!next) return;
    if (memberId && memberId !== next) endMemberAccess();
    memberId = next;
  });
  window.addEventListener('business:features-changed',()=>{
    if (!hasBenefitFeature()) {
      sequence++;
      queued = false;
      inventoryReady = false;
      refreshStatus = '';
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      state('ready', '');
    }
    const before = selected.size;
    for(const [key,item]of selected)if(!allowed(item))selected.delete(key);
    render(renderedItems.filter(allowed));
    emitSelectionChange(before === selected.size, before !== selected.size);
    syncNow(true);
  });
  function scheduleMidnight() {
    const day = 86_400_000;
    const localTime = (Date.now() + 8 * 3_600_000) % day;
    freshness = window.setTimeout(() => {
      if (document.visibilityState !== 'hidden' && navigator.onLine) invalidate();
      scheduleMidnight();
    }, day - localTime + 1000);
  }
  scheduleMidnight();
  window.addEventListener('pagehide', (event) => {
    if (!event.persisted) stop();
  });

  window.BookingBenefits = Object.freeze({
    start,
    getItems: () => renderedItems.map(item => ({ ...item })),
    isBookingDateReady: () => !disposed && !refreshStatus && (!currentBookingDate || inventoryReady),
    invalidate,
    syncNow,
    selectionPayload,
    selectionSummary,
    renderSummary,
    setBookingContext,
    setBookingDate,
    setServiceContext,
    setSelection,
    clearSelection,
  });
})();
