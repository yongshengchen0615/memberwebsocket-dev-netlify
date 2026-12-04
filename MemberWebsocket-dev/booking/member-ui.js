(() => {
  'use strict';

  if (!window.BookingSystem || typeof window.BookingSystem.memberProfile !== 'function') return;
  if (!window.MembershipProgress || typeof window.MembershipProgress.render !== 'function') return;

  const originalMemberProfile = window.BookingSystem.memberProfile.bind(window.BookingSystem);
  const originalRequest = window.BookingSystem.request.bind(window.BookingSystem);
  const originalConfirm = window.confirm.bind(window);
  let lastProfile = null;
  let expandedBookingId = '';
  // Each rendered summary gets its own listener; detached cards are garbage-collectable.
  const boundBookingHistorySummaries = new WeakSet();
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
    const buttons = [];
    if (root.nodeType === Node.ELEMENT_NODE && root.matches?.('button')) buttons.push(root);
    if (typeof root.querySelectorAll === 'function') buttons.push(...root.querySelectorAll('button'));
    buttons.forEach((button) => {
      if (cancellationMode === 'approval' && button.textContent?.trim() === '取消預約') button.textContent = '申請取消';
    });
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

    syncBookingAccordionState(bookingList);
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
        const dayRequest = payload?.view === 'day-history' && payload.activeHistory !== true
          ? cancellationRequest(config, idToken, 'member.list', {view: payload.view, bookingDate: payload.bookingDate})
          : null;
        // Attach a handler now so an early rejection is not unhandled while awaiting records.
        dayRequest?.catch(() => {});
        const bookingData = await originalRequest(...args);
        assertScope();
        if (payload?.activeHistory === true && ['direct', 'approval'].includes(bookingData?.cancellationMode)) {
          cancellationMode = bookingData.cancellationMode;
          return bookingData;
        }
        if (bookingData?.historyMode === 'by-date') return bookingData;
        const compatibleDayRequest = dayRequest || (payload?.view === 'day-history'
          ? cancellationRequest(config, idToken, 'member.list', {view:payload.view,bookingDate:payload.bookingDate})
          : null);
        const enriched = await enrichBootstrapWithCancellationState(config, idToken, bookingData, compatibleDayRequest);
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
        const directCancelled = cancellation.directCancelled === true;
        cancellationMode = directCancelled ? 'direct' : 'approval';
        // The canonical acknowledgement identifies the booking. No need to
        // download a newly cancelled row that is no longer in this list.
        if (payload?.activeHistory === true) return {directCancelled, request:cancellation.request};
        const fresh = await originalRequest(config, clientType, idToken, 'user.booking.bootstrap',
          payload?.bookingId ? { bookingId: payload.bookingId } : {});
        assertScope();
        const booking = (fresh?.bookings || []).find((item) => item.bookingId === payload?.bookingId);
        if (!booking) throw clientError('BOOKING_NOT_FOUND', '取消操作已完成，但目前無法重新載入這筆預約，請重新整理。');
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

  window.addEventListener('beforeunload', () => {
    window.confirm = originalConfirm;
  });
})();
