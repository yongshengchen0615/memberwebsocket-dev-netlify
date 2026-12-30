(() => {
  'use strict';

  if (!window.BookingSystem || typeof window.BookingSystem.memberProfile !== 'function') return;
  if (!window.MembershipProgress || typeof window.MembershipProgress.render !== 'function') return;

  const originalMemberProfile = window.BookingSystem.memberProfile.bind(window.BookingSystem);
  const originalRequest = window.BookingSystem.request.bind(window.BookingSystem);
  const originalConfirm = window.confirm.bind(window);
  let lastProfile = null;
  let expandedBookingId = '';
  let bookingStatusSequence = 0;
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

  function hideLegacyCancellationRequests(bookingData, requests) {
    if (!bookingData || !Array.isArray(bookingData.bookings)) return bookingData;
    const pending = new Set((Array.isArray(requests) ? requests : []).map((request) => request.bookingId));
    return {
      ...bookingData,
      // Existing applications are not a member-facing cancellation record.
      // A server that has not yet cleaned up the old application must not
      // misrepresent it as a completed cancellation or invite another write.
      bookings: bookingData.bookings.filter((booking) => booking.status === 'cancelled' || !pending.has(booking.bookingId)),
    };
  }

  async function enrichBootstrapWithCancellationState(config, idToken, bookingData, dayRequest = null) {
    try {
      const cancellationData = await (dayRequest || cancellationRequest(config, idToken, 'member.list'));
      // Preserve existing pending requests even when an old server still advertises
      // approval. Never present that deprecated mode as a new available write.
      cancellationMode = cancellationData.cancellationMode === 'direct' ? 'direct' : 'unavailable';
      return { ...hideLegacyCancellationRequests(bookingData, cancellationData.requests), cancellationMode };
    } catch (error) {
      if (['REQUEST_SCOPE_CHANGED', 'SESSION_REVOKED', 'SESSION_REPLACED', 'MEMBER_REMOVED', 'SYSTEM_MAINTENANCE'].includes(error?.code)) throw error;
      console.warn('booking cancellation state unavailable', error?.code || error?.message || error);
      cancellationMode = 'unavailable';
      return { ...bookingData, cancellationMode };
    }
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
      // Keep the existing quick-action rows outside the disclosure, with their original handlers.
      [...card.children].filter(node => node !== top && node !== totals && !node.classList.contains('booking-actions'))
        .forEach(node => body.appendChild(node));
      details.append(summary, body);
      card.appendChild(details);
    }
    details.open = expanded;
    const summary = details.querySelector(':scope > summary');
    if (summary) {
      summary.setAttribute('aria-expanded', String(expanded));
      // Keep the action, date and time as the name. Describe this card with its visible status.
      const status = top?.querySelector(':scope > .status-badge');
      if (status) {
        if (!status.id) status.id = `booking-history-status-${++bookingStatusSequence}`;
        summary.setAttribute('aria-describedby', status.id);
      } else {
        summary.removeAttribute('aria-describedby');
      }
      const title = summary.querySelector('.booking-history-summary-label');
      if (title) title.textContent = expanded ? '收合預約詳細資料' : '展開預約詳細資料';
      // Use only the two displayed header values, including the current weekday format.
      const [date, time] = Array.from(top?.querySelectorAll(':scope > div > .member-booking-format-row > .member-booking-format-value') || [],
        value => value.textContent.trim());
      if (title && date && time && date !== '—' && time !== '—') {
        summary.setAttribute('aria-label', `${title.textContent} ${date} ${time}`);
      } else {
        summary.removeAttribute('aria-label');
      }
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

    syncBookingAccordionState(bookingList);
  }

  window.BookingMemberUI = Object.freeze({
    organizeBookingHistory,
  });

  window.confirm = (message) => {
    const text = String(message ?? '');
    if (text.startsWith('確定取消 ') && text.endsWith(' 的預約嗎？')) {
      return originalConfirm(`${text}\n\n確認後將立即取消預約、釋出原時段，並通知管理員。`);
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
        if (payload?.activeHistory === true && bookingData?.cancellationMode != null) {
          cancellationMode = bookingData.cancellationMode === 'direct' ? 'direct' : 'unavailable';
          return { ...bookingData, cancellationMode };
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
        if (cancellation.directCancelled !== true) {
          // A mixed-version deployment may have accepted an obsolete approval
          // request, but it did not prove the reservation was cancelled.
          throw clientError('API_RESPONSE_UNCERTAIN', '無法確認預約是否已取消；請先重新整理確認，請勿重複送出。');
        }
        cancellationMode = 'direct';
        // The canonical acknowledgement identifies the booking. No need to
        // download a newly cancelled row that is no longer in this list.
        if (payload?.activeHistory === true) return {directCancelled: true, request:cancellation.request};
        const fresh = await originalRequest(config, clientType, idToken, 'user.booking.bootstrap',
          payload?.bookingId ? { bookingId: payload.bookingId } : {});
        assertScope();
        const booking = (fresh?.bookings || []).find((item) => item.bookingId === payload?.bookingId);
        if (!booking || booking.status !== 'cancelled') throw clientError('BOOKING_NOT_FOUND', '取消操作已送出，但目前無法重新確認這筆預約是否已取消，請重新整理。');
        return {directCancelled: true, booking};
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
