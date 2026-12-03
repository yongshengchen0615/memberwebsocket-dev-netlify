(() => {
  'use strict';

  if (!window.BookingSystem || typeof window.BookingSystem.memberProfile !== 'function') return;
  if (!window.MembershipProgress || typeof window.MembershipProgress.render !== 'function') return;

  const originalMemberProfile = window.BookingSystem.memberProfile.bind(window.BookingSystem);
  const originalRequest = window.BookingSystem.request.bind(window.BookingSystem);
  const originalConfirm = window.confirm.bind(window);
  const BOOKING_GROUPS = [
    { key: 'reserved', title: '已預約服務', tabTitle: '已預約', description: '等待確認、已確認與取消待確認的預約服務。' },
    { key: 'completed', title: '已完成的服務', tabTitle: '已完成', description: '已由管理端確認完成的服務紀錄。' },
    { key: 'cancelled', title: '已取消的服務', tabTitle: '已取消', description: '已由管理端確認取消或未通過的預約服務。' },
    { key: 'no_show', title: '無故未到', tabTitle: '無故未到', description: '由管理端標記為無故未到的預約紀錄。' },
  ];
  let lastProfile = null;
  let expandedBookingId = '';
  // Each rendered summary gets its own listener; detached cards are garbage-collectable.
  const boundBookingHistorySummaries = new WeakSet();
  let activeBookingGroup = 'reserved';
  let bookingGroupManuallySelected = false;
  let cancellationMode = 'unavailable';

  function membershipRequiredError() {
    if (typeof window.BookingSystem.clientError === 'function') {
      return window.BookingSystem.clientError('MEMBERSHIP_REQUIRED', '請先完成會員加入後再使用預約功能。');
    }
    const error = new Error('請先完成會員加入後再使用預約功能。');
    error.code = 'MEMBERSHIP_REQUIRED';
    return error;
  }

  function clientError(code, message) {
    if (typeof window.BookingSystem.clientError === 'function') return window.BookingSystem.clientError(code, message);
    const error = new Error(message);
    error.code = code;
    return error;
  }

  function showMembershipRequiredView() {
    const loadingView = document.getElementById('loadingView');
    const bookingView = document.getElementById('bookingView');
    const errorView = document.getElementById('errorView');
    const errorTitle = document.getElementById('errorTitle');
    const errorMessage = document.getElementById('errorMessage');
    const joinMemberButton = document.getElementById('joinMemberButton');
    const retryButton = document.getElementById('retryButton');

    if (loadingView) loadingView.classList.add('hidden');
    if (bookingView) bookingView.classList.add('hidden');
    if (errorView) errorView.classList.remove('hidden');
    if (errorTitle) errorTitle.textContent = '請先加入會員';
    if (errorMessage) errorMessage.textContent = '加入會員並完成會員資料後，才能使用預約功能。';
    if (joinMemberButton) joinMemberButton.classList.remove('hidden');
    if (retryButton) retryButton.classList.add('hidden');
  }

  function renderMembershipProgress() {
    const root = document.getElementById('membershipProgress');
    if (!root || !lastProfile) return;
    window.MembershipProgress.render(root, lastProfile);
  }

  async function cancellationRequest(config, idToken, action, payload = {}) {
    return originalRequest(config, 'member', idToken, action, payload);
  }

  function applyCancellationRequests(bookingData, requests) {
    if (!bookingData || !Array.isArray(bookingData.bookings)) return bookingData;
    const pending = new Map((Array.isArray(requests) ? requests : []).map((request) => [request.bookingId, request]));
    return {
      ...bookingData,
      bookings: bookingData.bookings.map((booking) => {
        const request = pending.get(booking.bookingId);
        if (!request) return booking;
        return {
          ...booking,
          baseStatus: booking.status,
          status: 'cancel_requested',
          cancellationRequestedAt: request.cancellationRequestedAt || null,
        };
      }),
    };
  }

  async function enrichBootstrapWithCancellationState(config, idToken, bookingData, dayRequest = null) {
    try {
      const cancellationData = await (dayRequest || cancellationRequest(config, idToken, 'member.list'));
      if (!['direct', 'approval'].includes(cancellationData.cancellationMode)) {
        throw clientError('CANCELLATION_MODE_UNAVAILABLE', '目前無法確認商家取消方式。');
      }
      cancellationMode = cancellationData.cancellationMode;
      return { ...applyCancellationRequests(bookingData, cancellationData.requests), cancellationMode };
    } catch (error) {
      if (['REQUEST_SCOPE_CHANGED', 'SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE'].includes(error?.code)) throw error;
      console.warn('booking cancellation state unavailable', error?.code || error?.message || error);
      cancellationMode = 'unavailable';
      return { ...bookingData, cancellationMode };
    }
  }

  function normalizeBookingUi(root) {
    if (!root) return;
    const badges = [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches?.('.status-badge')) badges.push(root);
    if (typeof root.querySelectorAll === 'function') badges.push(...root.querySelectorAll('.status-badge'));
    badges.forEach((badge) => {
      if (badge.classList.contains('status-completed') && badge.textContent !== '完成服務') badge.textContent = '完成服務';
      if (badge.classList.contains('status-cancel_requested') && badge.textContent !== '取消待確認') badge.textContent = '取消待確認';
    });

    const buttons = [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches?.('button')) buttons.push(root);
    if (typeof root.querySelectorAll === 'function') buttons.push(...root.querySelectorAll('button'));
    buttons.forEach((button) => {
      if (cancellationMode === 'approval' && button.textContent?.trim() === '取消預約') button.textContent = '申請取消';
    });
  }

  function bookingGroupKey(item) {
    if (item.classList.contains('status-no_show')) return 'no_show';
    if (item.classList.contains('status-completed')) return 'completed';
    if (item.classList.contains('status-cancelled') || item.classList.contains('status-rejected')) return 'cancelled';
    return 'reserved';
  }

  function createBookingGroup(group, items) {
    const section = document.createElement('section');
    section.className = `booking-service-group booking-service-group-${group.key}`;
    section.id = `bookingHistoryPanel-${group.key}`;
    section.dataset.bookingServiceGroup = group.key;
    section.setAttribute('role', 'tabpanel');
    section.setAttribute('aria-labelledby', `bookingHistoryTab-${group.key}`);
    section.tabIndex = 0;

    const description = document.createElement('p');
    description.className = 'booking-history-panel-description';
    description.textContent = cancellationMode === 'direct' && group.key === 'reserved'
      ? '等待確認與已確認的預約服務。'
      : group.description;
    const list = document.createElement('div');
    list.className = 'booking-service-group-list';
    if (items.length) {
      list.append(...items);
    } else {
      const empty = document.createElement('div');
      empty.className = 'booking-service-group-empty';
      empty.textContent = group.key === 'no_show' ? '目前沒有無故未到的紀錄' : `目前沒有${group.title}`;
      list.appendChild(empty);
    }
    section.append(description, list);
    return section;
  }

  function createBookingTabs(grouped) {
    const tabs = document.createElement('div');
    tabs.className = 'booking-history-tabs';
    tabs.setAttribute('role', 'tablist');
    tabs.setAttribute('aria-label', '我的預約狀態');
    BOOKING_GROUPS.forEach((group) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'booking-history-tab';
      button.id = `bookingHistoryTab-${group.key}`;
      button.dataset.bookingTab = group.key;
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-controls', `bookingHistoryPanel-${group.key}`);
      const count = grouped.get(group.key).length;
      button.setAttribute('aria-label', `${group.title}，共 ${count} 筆`);
      const label = document.createElement('span');
      label.className = 'booking-history-tab-label';
      label.textContent = group.tabTitle;
      const badge = document.createElement('span');
      badge.className = 'booking-history-tab-count';
      badge.textContent = `${count} 筆`;
      button.append(label, badge);
      tabs.appendChild(button);
    });
    return tabs;
  }

  function activateBookingGroup(bookingList, key, focusTab = false) {
    if (!BOOKING_GROUPS.some((group) => group.key === key)) return;
    activeBookingGroup = key;
    BOOKING_GROUPS.forEach((group) => {
      const selected = group.key === key;
      const tab = bookingList.querySelector(`#bookingHistoryTab-${group.key}`);
      const panel = bookingList.querySelector(`#bookingHistoryPanel-${group.key}`);
      if (tab) {
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
        tab.classList.toggle('is-active', selected);
        if (selected && focusTab) tab.focus();
      }
      if (panel) {
        panel.hidden = !selected;
        panel.classList.toggle('hidden', !selected);
      }
    });
  }

  function handleBookingTabClick(event) {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[role="tab"][data-booking-tab]');
    const bookingList = button?.closest('#bookingList');
    if (!bookingList) return;
    bookingGroupManuallySelected = true;
    activateBookingGroup(bookingList, button.dataset.bookingTab);
  }

  function handleBookingTabKeydown(event) {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('[role="tab"][data-booking-tab]');
    const bookingList = button?.closest('#bookingList');
    if (!bookingList) return;
    const index = BOOKING_GROUPS.findIndex((group) => group.key === button.dataset.bookingTab);
    if (index < 0) return;
    event.preventDefault();
    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? BOOKING_GROUPS.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + BOOKING_GROUPS.length) % BOOKING_GROUPS.length;
    bookingGroupManuallySelected = true;
    activateBookingGroup(bookingList, BOOKING_GROUPS[nextIndex].key, true);
  }

  function bookingCardId(card) {
    return String(card?.dataset?.bookingId || '');
  }

  function bindBookingHistorySummary(surface, card) {
    if (!surface || boundBookingHistorySummaries.has(surface)) return;
    // Handle taps on the card itself, rather than relying on events bubbling
    // all the way through other Android/LINE WebView interaction layers.
    surface.addEventListener('click', (event) => {
      const target = event.target;
      if (target && typeof target.closest === 'function' &&
          target.closest('button, a, input, select, textarea, label')) return;
      toggleBookingCard(card);
    });
    boundBookingHistorySummaries.add(surface);
  }

  function applyBookingCardAccordionState(card, expanded) {
    if (!card) return;
    const top = card.querySelector(':scope > .booking-item-top');
    const totals = card.querySelector(':scope > .member-booking-format-totals');
    let details = card.querySelector(':scope > details.booking-history-native');
    if (!details) {
      // Reuse the native details/summary pattern of multi-person booking cards.
      details = document.createElement('details');
      details.className = 'booking-history-native';
      const summary = document.createElement('summary');
      summary.className = 'booking-history-summary';
      const title = document.createElement('strong');
      title.className = 'booking-history-summary-label';
      const chevron = document.createElement('span');
      chevron.className = 'booking-history-chevron';
      chevron.setAttribute('aria-hidden', 'true');
      chevron.textContent = '⌄';
      summary.append(title, chevron);
      summary.addEventListener('click', (event) => {
        event.preventDefault();
        toggleBookingCard(card);
      });
      const body = document.createElement('div');
      body.className = 'booking-history-body';
      // Preserve existing booking details, ticket and action handlers.
      [...card.children].filter(node => node !== top && node !== totals)
        .forEach(node => body.appendChild(node));
      details.append(summary, body);
      card.appendChild(details);
    }
    details.open = expanded;
    const summary = details.querySelector(':scope > summary');
    if (summary) {
      summary.setAttribute('aria-expanded', String(expanded));
      const title = summary.querySelector('.booking-history-summary-label');
      if (title) title.textContent = expanded ? '收合預約詳細資料' : '展開預約詳細資料';
    }
    card.classList.add('booking-history-collapsible');
    card.classList.toggle('is-expanded', expanded);
    card.dataset.bookingExpanded = expanded ? '1' : '0';
    bindBookingHistorySummary(top, card);
    bindBookingHistorySummary(totals, card);
  }

  function syncBookingAccordionState(bookingList) {
    if (!bookingList) return;
    let expandedFound = false;
    const cards = bookingList.querySelectorAll('.booking-item[data-booking-id]');
    cards.forEach((card) => {
      const expanded = Boolean(expandedBookingId) && bookingCardId(card) === expandedBookingId;
      if (expanded) expandedFound = true;
      applyBookingCardAccordionState(card, expanded);
    });
    if (expandedBookingId && !expandedFound) expandedBookingId = '';
  }

  function toggleBookingCard(card) {
    if (!card) return;
    const bookingList = card.closest('#bookingList');
    if (!bookingList) return;
    const id = bookingCardId(card);
    const shouldExpand = !card.classList.contains('is-expanded');
    expandedBookingId = shouldExpand ? id : '';
    bookingList.querySelectorAll('.booking-item[data-booking-id]').forEach((item) => {
      applyBookingCardAccordionState(item, shouldExpand && item === card);
    });
  }

  function organizeBookingHistory() {
    const bookingList = document.getElementById('bookingList');
    if (!bookingList) return;
    normalizeBookingUi(bookingList);

    const directItems = [...bookingList.children].filter((node) => node.classList?.contains('booking-item'));
    // Repeated calls must not replace already grouped cards with empty tab panels.
    if (!directItems.length && [...bookingList.children].some((node) => node.classList?.contains('booking-history-tabs'))) {
      syncBookingAccordionState(bookingList);
      return;
    }
    const grouped = new Map(BOOKING_GROUPS.map((group) => [group.key, []]));
    directItems.forEach((item) => grouped.get(bookingGroupKey(item)).push(item));

    // A booking-specific deep link opens its matching tab on initial load.
    if (!bookingGroupManuallySelected) {
      const target = directItems.find((item) => item.classList.contains('booking-detail-target'));
      if (target) activeBookingGroup = bookingGroupKey(target);
    }

    bookingList.replaceChildren(
      createBookingTabs(grouped),
      ...BOOKING_GROUPS.map((group) => createBookingGroup(group, grouped.get(group.key))),
    );
    document.getElementById('bookingEmpty')?.classList.add('hidden');
    activateBookingGroup(bookingList, activeBookingGroup);
    normalizeBookingUi(bookingList);
    syncBookingAccordionState(bookingList);
  }

  function installBookingHistoryInteractions() {
    const bookingList = document.getElementById('bookingList');
    if (!bookingList) return;
    bookingList.addEventListener('click', handleBookingTabClick);
    bookingList.addEventListener('keydown', handleBookingTabKeydown);
  }

  window.BookingMemberUI = Object.freeze({
    organizeBookingHistory,
  });

  window.confirm = (message) => {
    const text = String(message ?? '');
    if (text.startsWith('確定取消 ') && text.endsWith(' 的預約嗎？')) {
      return originalConfirm(cancellationMode === 'direct'
        ? `${text}\n\n確認後將立即取消預約、釋出原時段，並依商家設定通知櫃檯。`
        : `${text}\n\n確定取消後會送出申請，需由管理端確認；確認前原預約時段仍會保留。`);
    }
    return originalConfirm(message);
  };

  window.BookingSystem.memberProfile = async (...args) => {
    const profile = await originalMemberProfile(...args);
    lastProfile = profile && typeof profile === 'object' ? profile : {};
    if (lastProfile.membershipRequired === true) {
      showMembershipRequiredView();
      throw membershipRequiredError();
    }
    renderMembershipProgress();
    return profile;
  };

  window.BookingSystem.request = async (...args) => {
    const [config, clientType, idToken, action, payload] = args;
    let cancellationAcknowledged = false;
    try {
      if (clientType === 'member' && action === 'user.booking.bootstrap') {
        const assertScope = window.BookingSystem.requestGuard(config);
        // The cancellation lookup is scoped to the selected day and has its own
        // member guard. Start it with that day's booking details, not after them.
        const dayRequest = payload?.view === 'day-history'
          ? cancellationRequest(config, idToken, 'member.list', {view: payload.view, bookingDate: payload.bookingDate})
          : null;
        // Attach a handler now so an early rejection is not unhandled while awaiting records.
        dayRequest?.catch(() => {});
        const bookingData = await originalRequest(...args);
        assertScope();
        if (bookingData?.historyMode === 'by-date') return bookingData;
        const enriched = await enrichBootstrapWithCancellationState(config, idToken, bookingData, dayRequest);
        assertScope();
        return enriched;
      }
      if (clientType === 'member' && action === 'user.booking.cancel') {
        const assertScope = window.BookingSystem.requestGuard(config, true);
        const cancellation = await cancellationRequest(config, idToken, 'member.request', {
          bookingId: payload?.bookingId, expectedUpdatedAt: payload?.expectedUpdatedAt,
        });
        if (!payload?.bookingId || cancellation?.request?.bookingId !== payload.bookingId) {
          throw clientError('API_RESPONSE_UNCERTAIN', '無法確認這次取消操作的結果，請先重新整理確認，請勿重複送出。');
        }
        cancellationAcknowledged = true;
        assertScope();
        const fresh = await originalRequest(config, clientType, idToken, 'user.booking.bootstrap',
          payload?.bookingId ? { bookingId: payload.bookingId } : {});
        assertScope();
        const booking = (fresh?.bookings || []).find((item) => item.bookingId === payload?.bookingId);
        if (!booking) throw clientError('BOOKING_NOT_FOUND', '取消操作已完成，但目前無法重新載入這筆預約，請重新整理。');
        const directCancelled = cancellation?.directCancelled === true;
        cancellationMode = directCancelled ? 'direct' : 'approval';
        return {
          directCancelled,
          booking: directCancelled ? booking : {
            ...booking,
            baseStatus: booking.status,
            status: 'cancel_requested',
            cancellationRequestedAt: cancellation?.request?.cancellationRequestedAt || null,
          },
        };
      }
      return await originalRequest(...args);
    } catch (error) {
      if (cancellationAcknowledged && !['SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE'].includes(error?.code)) {
        throw clientError('API_RESPONSE_UNCERTAIN', '取消操作已送出，但無法重新確認預約狀態；請先重新整理確認，請勿重複送出。');
      }
      if (error && error.code === 'MEMBERSHIP_REQUIRED') showMembershipRequiredView();
      throw error;
    }
  };

  window.addEventListener('DOMContentLoaded', installBookingHistoryInteractions);
  window.addEventListener('beforeunload', () => {
    window.confirm = originalConfirm;
    const bookingList = document.getElementById('bookingList');
    if (bookingList) {
      bookingList.removeEventListener('click', handleBookingTabClick);
      bookingList.removeEventListener('keydown', handleBookingTabKeydown);
    }
  });
})();
