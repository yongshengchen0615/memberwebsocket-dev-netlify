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
  let eventTicketMaxPerDay = 1;
  let pointTicketMaxPerRedemption = 1;
  let tierTicketLimit = 0;
  let currentBookingId = '';
  let featureGeneration = 0;
  let currentServiceIds = new Set();
  let currentServiceAmounts = new Map();
  let currentPartySize = 1;
  const selected = new Map();
  const kinds = { points: '集點卡票券', event: '票卷', calendar: '會員活動' };
  const kindOrder = ['calendar', 'points', 'event'];
  const selectableKinds = new Set(['points', 'event']);
  const guidedTicketId = (() => {
    const id = new URLSearchParams(window.location.search).get('eventTicketId') || '';
    return /^[A-Za-z0-9_-]{1,128}$/.test(id) ? id : '';
  })();
  const el = (id) => document.getElementById(id);
  const keyFor = (kind, id) => `${String(kind || '')}:${String(id || '')}`;
  const allowed=item=>window.BusinessContext?.allowsBenefit?.(item?.kind)!==false;

  function state(value, message) {
    const section = el('bookingBenefits');
    if (!section) return;
    section.dataset.state = value;
    el('bookingBenefitsStatus').textContent = message;
    el('bookingBenefitsRetry').classList.toggle('hidden', value !== 'error');
    el('bookingBenefitsList').setAttribute('aria-busy', String(value === 'loading'));
  }

  function selectionPayload() {
    return [...selected.values()].filter(allowed).map((item) => ({ kind: item.kind, id: item.id }));
  }

  function selectionSummary() {
    return [...selected.values()].filter(allowed).map((item) => ({
      kind: item.kind,
      id: item.id,
      title: item.title || kinds[item.kind] || '可用權益',
      cardTitle: item.cardTitle || '',
      status: item.status || 'pending',
    }));
  }

  function emitSelectionChange() {
    window.dispatchEvent(new CustomEvent('booking:benefits-changed', {
      detail: { benefits: selectionPayload(), summary: selectionSummary() },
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
    const titles = (Array.isArray(item?.requiredServiceTitles) ? item.requiredServiceTitles : [])
      .map((value) => String(value || '').trim())
      .filter(Boolean);
    return titles.length ? titles : requiredServiceIds(item);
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
    return required.length ? `需先預約「${required.join('、')}」其中一個項目才能使用這張票券。` : '';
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
    const list = el('bookingBenefitsList');
    const hasVisibleContent = renderedItems.length > 0 && Boolean(list?.children.length);
    state(hasVisibleContent ? 'ready' : 'loading', message);
    list?.setAttribute('aria-busy', 'true');
  }

  function reconcileSelectedItems(items) {
    const byKey = new Map();
    for (const item of Array.isArray(items) ? items : []) {
      const kind = String(item?.kind || '');
      const id = String(item?.selectionId || '');
      if (selectableKinds.has(kind) && id) byKey.set(keyFor(kind, id), item);
    }

    const pointSpendByCard = new Map();
    let changed = false;
    for (const [key, selection] of [...selected.entries()]) {
      const item = byKey.get(key);
      if (!item || item.selectable !== true || !ticketRequirementMet(item)) {
        selected.delete(key);
        changed = true;
        continue;
      }
      if (selection.kind !== 'points') continue;

      const cardId = String(item.cardId || '');
      const balance = Math.max(0, Number(item.pointBalance || 0));
      const cost = Math.max(0, Number(item.pointCost || 0));
      const spent = Number(pointSpendByCard.get(cardId) || 0);
      if (!cardId || cost <= 0 || spent + cost > balance) {
        selected.delete(key);
        changed = true;
        continue;
      }
      pointSpendByCard.set(cardId, spent + cost);
    }
    return changed;
  }

  async function handleSelectionChange(item, input) {
    if(!allowed(item)){input.checked=false;return;}
    const selectionId = String(item.selectionId || '');
    const selectedKey = selectionId ? keyFor(item.kind, selectionId) : '';
    if (!input.checked) {
      if (selectedKey) selected.delete(selectedKey);
      render(renderedItems);
      emitSelectionChange();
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

    if (hasLimit(tierTicketLimit) && selectedEventCount() + selectedPointCount() >= tierTicketLimit) {
      input.checked = false;
      state('ready', `您的會員階級每筆預約最多可使用 ${tierTicketLimit} 張票券。`);
      render(renderedItems);
      return;
    }
    if (item.kind === 'event' && hasLimit(eventTicketMaxPerDay) && selectedEventCount() >= eventTicketMaxPerDay) {
      input.checked = false;
      state('ready', `票卷每日最多可選 ${eventTicketMaxPerDay} 張。`);
      render(renderedItems);
      return;
    }
    if (item.kind === 'points' && hasLimit(pointTicketMaxPerRedemption) && selectedPointCount() >= pointTicketMaxPerRedemption) {
      input.checked = false;
      state('ready', `集點卡票券每筆預約最多可選 ${pointTicketMaxPerRedemption} 張。`);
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
    if (!cardCount) {
      state('empty', '目前沒有可用優惠，仍可正常預約。');
      return;
    }
    const count = selected.size;
    const rules=[
      allowed({kind:'calendar'})?'活動僅顯示':'',
      allowed({kind:'points'})?`集點卡票券單次 ${limitLabel(pointTicketMaxPerRedemption, '0 代表不限')}`:'',
      allowed({kind:'event'})?`票卷每日 ${limitLabel(eventTicketMaxPerDay, '0 代表不限')}`:'',
    ].filter(Boolean).join('；');
    state('ready', count
      ? `已選擇 ${count} 張票券；服務完成時由管理端重新驗證並核銷。`
      : `${cardCount} 項可用優惠 · ${rules}。`);
  }

  function render(items = renderedItems) {
    renderedItems = (Array.isArray(items) ? items : []).filter(allowed);
    const guide = el('bookingTicketGuide');
    if (guide && guidedTicketId) {
      guide.classList.remove('hidden');
      const owned = renderedItems.find(item => item.kind === 'event' && item.id === guidedTicketId && item.selectionId);
      const guideText = el('bookingTicketGuideText');
      if (guideText) guideText.textContent = owned
        ? '請切換至一般預約模式，選擇日期、服務與時段，確認預約內容後於「本次可使用優惠」視窗勾選「' + String(owned.title || '票卷') + '」，再確認送出預約。實際核銷將於服務完成時由後端再次驗證。'
        : '請切換至一般預約模式，選擇日期、服務與時段，確認預約內容後於優惠視窗勾選已發放且符合使用條件的票卷。若未顯示票券，請檢查會員資格、活動期限與使用名額。';
    }
    window.dispatchEvent(new CustomEvent('booking:benefits-loaded', { detail: { items: renderedItems } }));
    const list = el('bookingBenefitsList');
    if (!list) return;
    list.replaceChildren();
    let cardCount = 0;

    for (const kind of kindOrder) {
      const groupItems = renderedItems.filter((item) => item?.kind === kind);
      if (!groupItems.length) continue;

      const group = document.createElement('section');
      group.className = 'booking-benefit-group';
      group.dataset.benefitKind = kind;

      const heading = document.createElement('div');
      heading.className = 'booking-benefit-group-heading';
      const groupTitle = document.createElement('h3');
      groupTitle.className = 'booking-benefit-group-title';
      groupTitle.textContent = kinds[kind];
      const groupCount = document.createElement('span');
      groupCount.className = 'booking-benefit-group-count';
      groupCount.textContent = String(groupItems.length) + ' 項';
      heading.append(groupTitle, groupCount);

      const grid = document.createElement('div');
      grid.className = 'booking-benefit-group-grid';

      for (const item of groupItems) {
        const selectionId = String(item.selectionId || '');
        const controlId = selectionId;
        const key = keyFor(item.kind, selectionId);
        const isSelected = Boolean(selectionId && selected.has(key));
        const selectable = selectableKinds.has(item.kind) && item.selectable === true && Boolean(controlId);
        const tierLimitBlocked = !isSelected && hasLimit(tierTicketLimit) && selectedEventCount() + selectedPointCount() >= tierTicketLimit;
        const pointLimitBlocked = item.kind === 'points' && hasLimit(pointTicketMaxPerRedemption) && !isSelected && selectedPointCount() >= pointTicketMaxPerRedemption;
        const pointBudgetBlocked = item.kind === 'points' && !isSelected && !pointBudget(item).affordable;
        const serviceBlocked = selectableKinds.has(item.kind) && !ticketRequirementMet(item);
        const pointUnavailable = item.kind === 'points'
          && !isSelected
          && (!selectable || pointBudgetBlocked || serviceBlocked || tierLimitBlocked);

        const eventUnavailable = item.kind === 'event' && !isSelected && (!selectable || serviceBlocked || tierLimitBlocked || (hasLimit(eventTicketMaxPerDay) && selectedEventCount() >= eventTicketMaxPerDay));
        const card = item.kind === 'event' && window.EventTicketUI
          ? window.EventTicketUI.create(item, { fixed: Boolean(item.fixedTicketTemplateId), stateLabel: item.statusLabel, stateClass: item.locked ? 'tier-locked' : eventUnavailable ? 'ended' : 'open' })
          : document.createElement('article');
        card.classList.add('booking-benefit');
        // Only point tickets use the shared neutral ticket shell; event and activity cards
        // retain their own page palettes instead of being flattened by experience.css.
        if (item.kind === 'points') card.classList.add('ui-ticket');
        card.classList.toggle('is-selected', isSelected);
        card.classList.toggle('is-unavailable', pointUnavailable || eventUnavailable);
        card.dataset.benefitKind = item.kind;
        if (guidedTicketId && item.kind === 'event' && item.id === guidedTicketId && selectionId) {
          card.classList.add('is-guided-ticket');
        }
        if (pointUnavailable || eventUnavailable) card.setAttribute('aria-disabled', 'true');
        if (item.kind === 'points') card.dataset.cardStyle = window.MemberUI.pointCardStyleKey(item.cardStyleKey);
        if (item.kind === 'calendar' && window.EventTicketUI?.applyTierCardStyle) window.EventTicketUI.applyTierCardStyle(card, item);

        const meta = document.createElement('p');
        meta.className = 'booking-benefit-meta';
        meta.textContent = String(item.statusLabel || '');

        const title = document.createElement('h4');
        title.textContent = String(item.title || '可用權益');

        const copy = document.createElement('p');
        copy.textContent = String(item.subtitle || '');

        const expires = document.createElement('small');
        expires.textContent = item.endsOn ? `有效至 ${String(item.endsOn).replaceAll('-', '/')}` : '依使用說明適用';

        const condition = document.createElement('small');
        condition.className = 'booking-benefit-condition';
        const amountLabel = item.kind === 'event' && ['total', 'selected_services'].includes(String(item.minBookingAmountMode || ''))
          ? String(item.minBookingAmountLabel || '').trim()
          : '';
        // Separate the amount threshold from the legacy combined description so
        // it remains visible as its own rule without displaying it twice.
        const originalCondition = String(item.conditionLabel || '服務限制：目前未設定');
        condition.textContent = amountLabel
          ? originalCondition.split(' · ').filter((part) => part.trim() !== amountLabel).join(' · ')
          : originalCondition;
        const amountCondition = amountLabel ? document.createElement('small') : null;
        if (amountCondition) {
          amountCondition.className = 'booking-benefit-condition booking-benefit-amount-condition';
          amountCondition.textContent = `金額使用條件：${amountLabel}`;
        }
        const hasServiceGroups = selectableKinds.has(item.kind) && Array.isArray(item.requiredServiceGroups) && item.requiredServiceGroups.length > 0;
        const groupStatus = hasServiceGroups ? document.createElement('small') : null;
        if (groupStatus) {
          const met = serviceRequirementMet(item);
          groupStatus.className = 'booking-benefit-condition booking-benefit-group-status';
          groupStatus.dataset.groupRequirementMet = String(met);
          groupStatus.textContent = met
            ? '組合預約限制：目前選擇的預約項目已符合其中一組。'
            : '組合預約限制：尚未符合任一完整組合，請同時預約其中一組的所有項目。';
        }

        if (controlId && selectableKinds.has(item.kind)) {
          const choose = document.createElement('label');
          choose.className = 'booking-benefit-select';
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = isSelected;
          input.disabled = ((!selectable
              || (item.kind === 'event' && hasLimit(eventTicketMaxPerDay) && !isSelected && selectedEventCount() >= eventTicketMaxPerDay)
              || pointLimitBlocked || tierLimitBlocked
              || pointBudgetBlocked || serviceBlocked) && !isSelected);
          input.dataset.bookingBenefitKind = item.kind;
          input.dataset.bookingBenefitId = controlId;
          input.setAttribute('aria-label', `本次預約使用${String(item.title || '此權益')}`);
          const label = document.createElement('span');
          label.textContent = isSelected
                ? '已選擇（可取消）'
                : pointBudgetBlocked
                  ? '點數不足'
                  : pointLimitBlocked
                    ? '已達單次上限'
                    : item.kind === 'event' && (item.reservedInSnapshot || (item.reservedForBooking && !item.reservedForCurrentBooking))
                      ? '已登記，不能重複登記'
                    : serviceBlocked
                      ? (!serviceRequirementMet(item)
                        ? `需先預約：${Array.isArray(item.requiredServiceGroups) && item.requiredServiceGroups.length ? item.requiredServiceRequirementLabel : requiredServiceTitles(item).join('、')}`
                        : ticketRequirementMessage(item))
                      : selectable ? '本次預約使用' : '目前不可勾選';
          choose.append(input, label);
          input.addEventListener('change', () => {
            if (input.checked && !selectable) {
              input.checked = false;
              return;
            }
            void handleSelectionChange(item, input);
          });
          if (card.classList.contains('event-ticket')) card.append(condition, ...(amountCondition ? [amountCondition] : []), ...(groupStatus ? [groupStatus] : []), choose);
          else card.append(meta, title, copy, expires, condition, ...(amountCondition ? [amountCondition] : []), ...(groupStatus ? [groupStatus] : []), choose);
        } else {
          if (card.classList.contains('event-ticket')) card.append(condition, ...(amountCondition ? [amountCondition] : []), ...(groupStatus ? [groupStatus] : []));
          else card.append(meta, title, copy, expires, condition, ...(amountCondition ? [amountCondition] : []), ...(groupStatus ? [groupStatus] : []));
        }

        if (item.kind === 'points') {
          card.insertBefore(window.MemberUI.pointTicketDetails(item), card.querySelector('.booking-benefit-select'));
        }

        if (serviceBlocked) {
          const reason = document.createElement('small');
          reason.className = 'booking-benefit-disabled-reason';
          reason.textContent = ticketRequirementMessage(item);
          card.appendChild(reason);
        }

        if (!selectable && item.disabledReason) {
          const reason = document.createElement('small');
          reason.className = 'booking-benefit-disabled-reason';
          reason.textContent = String(item.disabledReason);
          card.appendChild(reason);
        }

        grid.appendChild(card);
        cardCount += 1;
      }

      group.append(heading, grid);
      list.appendChild(group);
    }
    updateReadyMessage(cardCount);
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
    const changed = reconcileSelectedItems(renderedItems);
    render(renderedItems);
    if (changed) {
      emitSelectionChange();
      state('ready', '目前預約項目、金額或預約人數不符合部分票券條件，已自動取消那些票券。');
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

  function clearSelection() {
    if (!selected.size) return;
    selected.clear();
    if (el('bookingBenefitsList')) render(renderedItems);
    emitSelectionChange();
  }

  function setBookingContext(bookingId = '') {
    const nextBookingId = String(bookingId || '');
    if (nextBookingId === currentBookingId) return;
    currentBookingId = nextBookingId;
    if (config && !disposed) syncNow();
  }

  async function load() {
    if (!config || disposed) return;
    if (inFlight) { queued = true; return; }
    const current = ++sequence;
    inFlight = true;
    setRefreshing(renderedItems.length ? '正在背景同步可用權益…' : '正在確認你的可用權益…');
    try {
      const result = await window.BookingSystem.bookingBenefits(config, idToken, currentBookingId);
      if (current !== sequence || disposed) return;
      const nextEventLimit = normalizeLimit(result?.eventTicketMaxPerDay);
      const nextPointLimit = normalizeLimit(result?.pointTicketMaxPerRedemption);
      const nextTierLimit = result?.tierTicketLimit == null ? 0 : Math.max(0, Number(result.tierTicketLimit) || 0);
      const nextItems = (Array.isArray(result?.items) ? result.items : []).filter(allowed);
      const selectionChanged = reconcileSelectedItems(nextItems);
      const changed = nextEventLimit !== eventTicketMaxPerDay
        || nextTierLimit !== tierTicketLimit
        || nextPointLimit !== pointTicketMaxPerRedemption
        || JSON.stringify(nextItems) !== JSON.stringify(renderedItems);
      eventTicketMaxPerDay = nextEventLimit;
      pointTicketMaxPerRedemption = nextPointLimit;
      tierTicketLimit = nextTierLimit;
      if (changed || selectionChanged) render(nextItems);
      else updateReadyMessage(renderedItems.length);
      if (selectionChanged) emitSelectionChange();
    } catch (_) {
      if (current !== sequence || disposed) return;
      if (renderedItems.length) state('ready', '可用權益同步失敗，已保留目前資料；可稍後重試。');
      else state('error', '優惠暫時無法載入，仍可正常預約。');
    } finally {
      inFlight = false;
      if (queued && !disposed) { queued = false; syncNow(); }
    }
  }

  function invalidate() {
    if (!config || disposed) return;
    if (inFlight) {
      sequence += 1;
      queued = true;
      return;
    }
    if (timer !== null) return;
    setRefreshing('正在背景同步可用權益…');
    timer = window.setTimeout(() => { timer = null; void load(); }, 450);
  }

  function syncNow() {
    if (!config || disposed) return;
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    setRefreshing('正在同步最新可用優惠…');
    void load();
  }

  function start(nextConfig, token) {
    if (config || !el('bookingBenefits')) return;
    config = nextConfig;
    idToken = token;
    el('bookingBenefitsRetry')?.addEventListener('click', () => {
      if (timer !== null) { window.clearTimeout(timer); timer = null; }
      void load();
    });
    void load();
  }

  let freshness = null;
  window.addEventListener('business:features-changed',()=>{
    featureGeneration++;
    for(const [key,item]of selected)if(!allowed(item))selected.delete(key);
    render(renderedItems.filter(allowed));
    emitSelectionChange();
    if(!inFlight)syncNow();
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
    if (event.persisted) return;
    disposed = true;
    sequence += 1;
    window.clearTimeout(freshness);
    if (timer !== null) window.clearTimeout(timer);
  });

  window.BookingBenefits = Object.freeze({
    start,
    getItems: () => renderedItems.map(item => ({ ...item })),
    invalidate,
    syncNow,
    selectionPayload,
    selectionSummary,
    setBookingContext,
    setServiceContext,
    setSelection,
    clearSelection,
  });
})();
