(() => {
  'use strict';

  const state = {
    month: '',
    selectedDate: '',
    today: '',
    minAdvanceDays: 0,
    maxAdvanceDays: 0,
    minimumDate: '',
    maximumDate: '',
    phoneBookingNumber: '',
    holidayNotice: '',
    outOfRangeNotice: '',
    services: [],
    config: null,
    occupancyRequestSeq: 0,
    reloadTimer: 0,
    occupiedByDate: new Map(),
    memberBookedByDate: new Map(),
    holidaysByDate: new Map(),
    lastDateTrigger: null,
    holidayTrigger: null,
    historyDate: '',
    historyDates: new Set(),
    monthlyRecordDates: new Set(),
    snapshotDates: new Set(),
    linkedRecordOpened: false,
    returnToDayAfterAppointment: false,
    memberId: '',
    startupCalendar: null,
    monthRequests: new Map(),
    confirmedMonths: new Set(),
    monthErrors: new Set(),
    recordMonth: '',
    recordMonthRequest: null,
    recordMonthResults: new Map(),
    recordMonthError: false,
  };

  const els = {};

  window.addEventListener('DOMContentLoaded', () => {
    [
      'bookingView', 'calendarMonthLabel', 'calendarGrid', 'previousMonthButton', 'nextMonthButton',
      'bookingDateCount', 'bookingDateListStatus', 'retryBookingDateListButton', 'bookingRecordDateDisclosure', 'bookingRecordDateList', 'bookingDateListPhone',
      'previousBookingRecordMonth', 'nextBookingRecordMonth', 'bookingRecordMonthLabel', 'bookingRecordMonthStatus', 'retryBookingRecordMonth',
      'appointmentPanel', 'appointmentModalTitle', 'selectedDateSummary', 'closeAppointmentButton',
      'bookingDate', 'servicePicker', 'selectedServiceList', 'bookingList', 'bookingLinkedRecord', 'bookingLinkedRecordContent', 'bookingConfirmModal',
      'bookingDayModal', 'bookingDayTitle', 'bookingDayHint', 'closeBookingDayButton', 'startDayBookingButton', 'bookingDayHolidayDetails',
      'bookingPhoneFallback', 'bookingPhoneDial', 'bookingPhoneServiceReference', 'bookingPhoneServiceList', 'bookingDayHolidayNotice', 'bookingDayOutOfRangeNotice'
    ].forEach((id) => { els[id] = document.getElementById(id); });

    if (!els.calendarGrid || !els.bookingDate || !els.servicePicker || !els.appointmentPanel) return;

    ensureHolidayUi();
    els.retryBookingDateListButton?.addEventListener('click', () => void loadMonthOccupancy());
    els.previousBookingRecordMonth?.addEventListener('click', () => changeRecordMonth(-1));
    els.nextBookingRecordMonth?.addEventListener('click', () => changeRecordMonth(1));
    els.retryBookingRecordMonth?.addEventListener('click', () => void loadBookingRecordMonth(state.recordMonth));
    els.bookingRecordDateDisclosure?.addEventListener('toggle', () => {
      if (els.bookingRecordDateDisclosure.open && state.recordMonth && !state.recordMonthError) {
        void loadBookingRecordMonth(state.recordMonth);
      }
    });
    state.today = taipeiDate();
    state.minimumDate = state.today;
    state.month = state.today.slice(0, 7);
    renderCalendar();

    els.previousMonthButton?.addEventListener('click', () => changeMonth(-1));
    els.nextMonthButton?.addEventListener('click', () => changeMonth(1));
    els.closeAppointmentButton?.addEventListener('click', () => closeAppointmentModal(true));
    els.closeBookingDayButton?.addEventListener('click', () => closeDayModal(true));
    els.startDayBookingButton?.addEventListener('click', () => {
      const date = state.historyDate;
      if (isDatePreview() || !state.confirmedMonths.has(date.slice(0, 7)) || bookingBlockReason(date)) return;
      state.returnToDayAfterAppointment = true;
      closeDayModal(false);
      const modeToggle = document.getElementById('bookingAccessibleToggle');
      if (modeToggle?.getAttribute('aria-pressed') === 'true') modeToggle.click();
      selectDate(date, state.lastDateTrigger);
    });
    els.bookingDayModal?.addEventListener('click', event => {
      if (event.target === els.bookingDayModal) closeDayModal(true);
    });
    els.appointmentPanel.addEventListener('click', (event) => {
      if (event.target === els.appointmentPanel && window.matchMedia('(max-width: 768px)').matches) {
        closeAppointmentModal(true);
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].some(dialog =>
        ![els.bookingDayModal, els.appointmentPanel, els.holidayModal].includes(dialog)
        && !dialog.classList.contains('hidden') && !dialog.hidden)) return;
      if (els.bookingConfirmModal && !els.bookingConfirmModal.classList.contains('hidden')) return;
      if (els.bookingDayModal && !els.bookingDayModal.classList.contains('hidden')) {
        closeDayModal(true);
        return;
      }
      if (els.holidayModal && !els.holidayModal.classList.contains('hidden')) {
        closeHolidayNotice(true);
        return;
      }
      closeAppointmentModal(true);
    });

    window.addEventListener('booking:settings-updated', (event) => {
      applyGlobalSettings(event.detail || {});
      if (!currentStartupCalendar()) scheduleMonthOccupancyReload();
    });
    window.addEventListener('booking:edit', (event) => {
      state.returnToDayAfterAppointment = Boolean(els.bookingDayModal && !els.bookingDayModal.classList.contains('hidden'));
      closeDayModal(false);
      state.selectedDate = event.detail.date;
      state.month = state.selectedDate.slice(0, 7);
      renderCalendar();
      openAppointmentModal(state.selectedDate);
      scheduleMonthOccupancyReload();
    });
    window.addEventListener('booking:record-data-changed', invalidateRecordMonths);
    window.addEventListener('booking:created', () => {
      invalidateRecordMonths();
      closeAppointmentModal(state.returnToDayAfterAppointment);
      scheduleMonthOccupancyReload();
    });

    window.addEventListener('booking:services-updated', event => {
      state.services = Array.isArray(event.detail?.services) ? event.detail.services : [];
      if (els.bookingDayModal && !els.bookingDayModal.classList.contains('hidden')) updateDayAction();
    });
    window.addEventListener('booking:selection-changed', syncAfterSelectionMutation);
    window.addEventListener('booking:bookings-rendered', (event) => {
      if (event.detail?.recordsOnly) return;
      syncMemberBookingTimes(event.detail?.bookings);
      revealLinkedRecord();
      if (!currentStartupCalendar()) scheduleMonthOccupancyReload();
    });
    window.addEventListener('booking:snapshot-history-rendered', revealLinkedRecord);
    window.addEventListener('booking:receipts-updated', event => {
      state.snapshotDates = new Set((event.detail?.submissions || []).map(row => {
        const date = new Date(row.createdAt || '');
        return Number.isFinite(date.getTime()) ? taipeiDate(date) : '';
      }).filter(Boolean));
      renderCalendar();
    });
    window.addEventListener('booking:member-loaded', event => {
      const memberId = String(event.detail?.profile?.lineUserId || '');
      if (memberId === state.memberId) return;
      // The first binding belongs to the session that just primed this calendar.
      // Subsequent member changes still invalidate every captured response.
      const firstBoundSession = !state.memberId && Boolean(memberId) && currentStartupCalendar();
      state.memberId = memberId;
      if (!firstBoundSession) resetMemberHistory();
    });
    window.addEventListener('member:access-ended', resetMemberHistory);
    window.addEventListener('booking:prime-calendar', prepareStartupCalendar);
    window.addEventListener('booking:view-shown', () => {
      const primed = currentStartupCalendar();
      state.startupCalendar = null;
      if (!primed || primed.failed) void loadMonthOccupancy();
      updateDayAction();
    });
    if (els.bookingView && !els.bookingView.classList.contains('hidden')) loadMonthOccupancy();
  });

  function ensureHolidayUi() {
    const legend = els.calendarGrid.parentElement?.querySelector('.calendar-legend');
    if (legend && !legend.querySelector('[data-holiday-legend]')) {
      const item = document.createElement('span');
      item.dataset.holidayLegend = '1';
      const dot = document.createElement('i');
      dot.className = 'legend-dot holiday-dot';
      dot.setAttribute('aria-hidden', 'true');
      item.append(dot, document.createTextNode('休假日（點選查看）'));
      legend.appendChild(item);
    }

    if (!document.getElementById('bookingHolidayModal')) {
      const modal = document.createElement('div');
      modal.id = 'bookingHolidayModal';
      modal.className = 'booking-modal hidden';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', 'bookingHolidayTitle');
      modal.innerHTML = `
        <div class="booking-modal-card booking-holiday-modal-card">
          <div class="booking-modal-heading">
            <div><p class="kicker">Holiday</p><h2 id="bookingHolidayTitle">休假日，無法預約</h2></div>
            <button id="closeBookingHolidayButton" class="booking-modal-close" type="button" aria-label="關閉休假提示">×</button>
          </div>
          <p id="bookingHolidayDate" class="booking-holiday-date"></p>
          <p id="bookingHolidayWarning" class="booking-holiday-warning" role="status"></p>
          <div id="bookingHolidayDetails" class="booking-holiday-details"></div>
        </div>`;
      document.body.appendChild(modal);
      els.holidayModal = modal;
      els.holidayDate = modal.querySelector('#bookingHolidayDate');
      els.holidayWarning = modal.querySelector('#bookingHolidayWarning');
      els.holidayDetails = modal.querySelector('#bookingHolidayDetails');
      els.closeHolidayButton = modal.querySelector('#closeBookingHolidayButton');
      els.closeHolidayButton.addEventListener('click', () => closeHolidayNotice(true));
      modal.addEventListener('click', (event) => {
        if (event.target === modal && window.matchMedia('(max-width: 768px)').matches) closeHolidayNotice(true);
      });
    } else {
      els.holidayModal = document.getElementById('bookingHolidayModal');
      els.holidayDate = document.getElementById('bookingHolidayDate');
      els.holidayWarning = document.getElementById('bookingHolidayWarning');
      els.holidayDetails = document.getElementById('bookingHolidayDetails');
      els.closeHolidayButton = document.getElementById('closeBookingHolidayButton');
    }

  }

  function safePhoneBookingNumber(value) {
    const text = String(value || '').trim();
    const count = (text.match(/[0-9]/g) || []).length;
    return text.length <= 25 && /^[+]?[0-9][0-9 ()-]{4,24}$/.test(text) && count >= 6 && count <= 15 ? text : '';
  }

  function taipeiDate(value = new Date()) {
    const parts = {};
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(value).forEach((part) => {
      if (part.type !== 'literal') parts[part.type] = part.value;
    });
    return `${parts.year}-${parts.month}-${parts.day}`;
  }

  function addDays(date, days) {
    const parsed = new Date(`${date}T00:00:00Z`);
    parsed.setUTCDate(parsed.getUTCDate() + Number(days || 0));
    return parsed.toISOString().slice(0, 10);
  }

  function shiftMonth(key, delta) {
    const [year, month] = String(key).split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1 + delta, 1));
    return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
  }

  function safeHolidayAccent(value) {
    const accent = String(value || '').trim();
    return /^#[0-9a-f]{6}$/i.test(accent) ? accent.toLowerCase() : '#df6b4d';
  }

  function holidayAccentForeground(value) {
    const hex = safeHolidayAccent(value).slice(1);
    const channels = [0, 2, 4].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255);
    const luminance = channels.reduce((sum, channel, index) => sum + (channel <= 0.04045 ? channel / 12.92 : Math.pow((channel + 0.055) / 1.055, 2.4)) * [0.2126, 0.7152, 0.0722][index], 0);
    return luminance > 0.179 ? '#000000' : '#ffffff';
  }

  function applyHolidayAccent(element, value) {
    if (!(element instanceof HTMLElement)) return;
    const accent = safeHolidayAccent(value);
    element.style.setProperty('--holiday-accent', accent);
    element.style.setProperty('--holiday-foreground', holidayAccentForeground(accent));
  }

  function changeMonth(delta) {
    const next = shiftMonth(state.month, delta);
    if ((next < state.minimumDate.slice(0, 7) && delta < 0) ||
        (state.maximumDate && next > state.maximumDate.slice(0, 7) && delta > 0)) return;
    closeHolidayNotice(false);
    state.month = next;
    renderCalendar();
    loadMonthOccupancy();
  }

  function applyGlobalSettings(detail) {
    const today = String(detail.today || state.today || taipeiDate()).slice(0, 10);
    const rawDays = Number(detail.settings?.minAdvanceDays ?? state.minAdvanceDays ?? 0);
    const rawMaxDays = Number(detail.settings?.maxAdvanceDays ?? state.maxAdvanceDays ?? 0);
    const minAdvanceDays = Number.isInteger(rawDays) && rawDays >= 0 && rawDays <= 365 ? rawDays : 0;
    const maxAdvanceDays = Number.isInteger(rawMaxDays) && rawMaxDays >= 0 && rawMaxDays <= 365 ? rawMaxDays : 0;
    state.today = /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : taipeiDate();
    state.minAdvanceDays = minAdvanceDays;
    state.maxAdvanceDays = maxAdvanceDays;
    if (detail.settings?.phoneBookingNumber !== undefined) state.phoneBookingNumber = safePhoneBookingNumber(detail.settings.phoneBookingNumber);
    if (typeof detail.settings?.holidayNotice === 'string') state.holidayNotice = detail.settings.holidayNotice.slice(0, 400);
    if (typeof detail.settings?.outOfRangeNotice === 'string') state.outOfRangeNotice = detail.settings.outOfRangeNotice.slice(0, 400);
    state.minimumDate = addDays(state.today, minAdvanceDays);
    state.maximumDate = state.maxAdvanceDays > 0 ? addDays(state.today, state.maxAdvanceDays) : '';
    if (state.selectedDate && (state.selectedDate < state.minimumDate ||
      (state.maximumDate && state.selectedDate > state.maximumDate) || state.holidaysByDate.has(state.selectedDate))) {
      clearSelectedDate();
      closeAppointmentModal(false);
    }
    renderCalendar();
  }

  function clearSelectedDate() {
    state.selectedDate = '';
    if (els.bookingDate) {
      els.bookingDate.value = '';
      els.bookingDate.disabled = true;
      els.bookingDate.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }

  function memberIntervals(date) {
    const local = state.memberBookedByDate.get(date) || [];
    const extra = state.occupiedByDate.get(date) || [];
    const key = (item) => [item.startTime, item.endTime, item.startAt, item.endAt].join('|');
    return [...new Map([...local, ...extra].map(item => [key(item), item])).values()]
      .sort((a,b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
  }

  function dateCard(date, recordsOnly = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = recordsOnly ? 'booking-date-item booking-record-date' : 'calendar-day booking-date-item';
    if (recordsOnly) button.dataset.recordDate = date;
    else button.dataset.date = date;
    const month = Number(date.slice(5,7));
    const day = Number(date.slice(8,10));
    const label = document.createElement('strong');
    label.className = 'booking-date-label';
    label.textContent = recordsOnly && date.slice(0,4) !== state.today.slice(0,4) ? formatDate(date) : `${month}/${day}`;
    button.append(label);
    const intervals = memberIntervals(date);
    if (date === state.today && !recordsOnly) button.classList.add('today');
    if (date === state.selectedDate && !recordsOnly) button.classList.add('selected');
    if (intervals.length) {
      button.classList.add('has-booking');
      const list = document.createElement('span');
      list.className = 'calendar-booking-times';
      intervals.forEach((item) => {
        const time = document.createElement('small');
        const nextDay = item.startAt && item.startAt !== date;
        const endNextDay = item.endAt && item.endAt !== date;
        time.textContent = `${nextDay ? '隔日 ' : ''}${item.startTime}–${item.endTime}${endNextDay ? '（隔日結束）' : ''}`;
        time.title = time.textContent;
        list.append(time);
      });
      button.append(list);
    }
    if (state.monthlyRecordDates.has(date) || state.historyDates.has(date) || state.snapshotDates.has(date)) {
      const record = document.createElement('small');
      record.className = 'calendar-record-label';
      record.textContent = state.snapshotDates.has(date) ? '快照紀錄' : '有紀錄';
      button.append(record);
    }
    const times = intervals.length ? `，我的預約時間：${intervals.map(item => `${item.startTime} 至 ${item.endTime}`).join('、')}` : '';
    button.setAttribute('aria-label', `${formatDate(date)}${times}，${recordsOnly ? '查看當日紀錄' : '可開啟預約'}`);
    button.addEventListener('click', () => openDayModal(date, button));
    return button;
  }

  function renderCalendar() {
    if (typeof document === 'undefined' || !els.calendarGrid) return;
    updateDayAction();
    const [year, month] = state.month.split('-').map(Number);
    const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const confirmed = state.confirmedMonths.has(state.month);
    const failed = state.monthErrors.has(state.month);
    const cards = [];
    const active = document.activeElement;
    const focusedDate = active?.dataset?.date || active?.dataset?.recordDate;

    els.calendarMonthLabel.textContent = `${year} 年 ${month} 月`;
    if (els.previousMonthButton) els.previousMonthButton.hidden = !state.confirmedMonths.size || state.month <= state.minimumDate.slice(0, 7);
    if (els.nextMonthButton) els.nextMonthButton.hidden = !state.confirmedMonths.size || Boolean(state.maximumDate && state.month >= state.maximumDate.slice(0, 7));
    if (confirmed) {
      for (let day = 1; day <= dayCount; day += 1) {
        const date = `${state.month}-${String(day).padStart(2,'0')}`;
        if (!bookingBlockReason(date)) cards.push(dateCard(date));
      }
    }
    els.calendarGrid.replaceChildren(...cards);
    if (els.bookingDateCount) {
      els.bookingDateCount.hidden = !confirmed;
      els.bookingDateCount.textContent = confirmed ? String(cards.length) : '';
    }
    if (els.bookingDateListStatus) {
      els.bookingDateListStatus.textContent = failed ? '目前無法取得可預約日期，請再試一次。'
        : !confirmed ? '正在載入可預約日期…'
        : cards.length ? '選好服務後，才會確認實際時段是否有空位。' : '這個月沒有開放線上預約的日期。';
    }
    if (els.retryBookingDateListButton) els.retryBookingDateListButton.hidden = !failed;
    if (els.bookingDateListPhone) {
      const phone = safePhoneBookingNumber(state.phoneBookingNumber);
      els.bookingDateListPhone.hidden = !phone || state.minAdvanceDays === 0 || !confirmed;
      if (els.bookingDateListPhone.hidden) els.bookingDateListPhone.removeAttribute('href');
      else els.bookingDateListPhone.href = `tel:${phone.replace(/[ ()-]/g,'')}`;
    }
    renderBookingRecordDates();
    if (focusedDate && /^\d{4}-\d{2}-\d{2}$/.test(focusedDate)) {
      const list = active?.dataset?.date ? els.calendarGrid : els.bookingRecordDateList;
      const selector = active?.dataset?.date ? 'data-date' : 'data-record-date';
      list?.querySelector(`[${selector}="${focusedDate}"]`)?.focus();
    }
  }

  function renderBookingRecordDates() {
    if (typeof document === 'undefined' || !els.bookingRecordDateList || !els.bookingRecordDateDisclosure) return;
    const month = state.recordMonth;
    const records = month ? state.recordMonthResults.get(month) : undefined;
    const bookingDates = month ? records || []
      : [...state.monthlyRecordDates, ...state.historyDates, ...state.occupiedByDate.keys()];
    const dates = [...new Set([...state.snapshotDates, ...bookingDates])]
      .filter(date => /^\d{4}-\d{2}-\d{2}$/.test(date) && (!month || date.startsWith(`${month}-`)))
      .sort((a,b) => b.localeCompare(a));
    const active = document.activeElement?.dataset?.recordDate;
    els.bookingRecordDateList.replaceChildren(...dates.map(date => dateCard(date,true)));
    els.bookingRecordDateDisclosure.hidden = !state.confirmedMonths.size && !dates.length;
    if (els.bookingRecordDateDisclosure.hidden) els.bookingRecordDateDisclosure.open = false;
    const pending = Boolean(state.recordMonthRequest);
    const [year,index] = month.split('-').map(Number);
    if (els.bookingRecordMonthLabel) els.bookingRecordMonthLabel.textContent = month
      ? `${year} 年 ${index} 月` : '最近的紀錄';
    if (els.bookingRecordMonthStatus) els.bookingRecordMonthStatus.textContent = pending ? '正在載入紀錄日期…'
      : state.recordMonthError ? '目前無法取得這個月的紀錄。'
      : dates.length ? '' : month && records ? '這個月沒有預約或快照紀錄。' : '目前沒有載入的紀錄，可查詢其他月份。';
    if (els.retryBookingRecordMonth) els.retryBookingRecordMonth.hidden = !state.recordMonthError;
    if (active && /^\d{4}-\d{2}-\d{2}$/.test(active)) els.bookingRecordDateList.querySelector(`[data-record-date="${active}"]`)?.focus();
  }

  function changeRecordMonth(delta) {
    const month = shiftMonth(state.recordMonth || state.today.slice(0,7), delta);
    state.recordMonth = month;
    void loadBookingRecordMonth(month);
  }

  function invalidateRecordMonths() {
    // A settled record view can still have an older availability request for its month.
    // A revalidation must not join either request started before the booking changed.
    if (state.recordMonth) state.monthRequests.delete(state.recordMonth);
    if (state.recordMonthRequest) state.monthRequests.delete(state.recordMonthRequest.month);
    state.recordMonthRequest = null;
    state.recordMonthResults.clear();
    state.recordMonthError = false;
    if (state.recordMonth && els.bookingRecordDateDisclosure?.open) void loadBookingRecordMonth(state.recordMonth);
    else renderBookingRecordDates();
  }

  async function loadBookingRecordMonth(month) {
    if (!month || !window.BookingSystem || !state.confirmedMonths.size) return;
    const testToken = window.TestModeClient?.getSessionToken?.() || '';
    const idToken = !testToken && window.liff?.isLoggedIn?.() ? window.liff.getIDToken?.() : '';
    const sessionConfig = window.BookingSystem.getSession?.()?.config;
    if (state.recordMonthRequest?.month === month) return;
    state.recordMonthError = false;
    if (state.recordMonthResults.has(month)) {
      state.recordMonthRequest = null;
      renderBookingRecordDates();
      return;
    }
    const request = {month,generation:window.BusinessContext?.generation || 0};
    state.recordMonthRequest = request;
    renderBookingRecordDates();
    const current = () => state.recordMonthRequest === request && state.recordMonth === month
      && (window.BusinessContext?.generation || 0) === request.generation;
    try {
      if (!idToken && !testToken) throw new Error('BOOKING_RECORD_MONTH_UNAVAILABLE');
      const config = sessionConfig?.supabaseUrl && sessionConfig?.supabasePublishableKey
        ? sessionConfig : state.config || await window.BookingSystem.loadConfig();
      if (!current()) return;
      const assertScope = window.BookingSystem.requestGuard?.(config);
      const result = await requestMonthOnce(config,idToken,testToken,month);
      assertScope?.();
      if (!current()) return;
      if (result.month && result.month !== month) throw new Error('BOOKING_RECORD_MONTH_MISMATCH');
      const dates = Array.isArray(result.recordDates) ? result.recordDates
        : Array.isArray(result.occupiedDates) ? result.occupiedDates.map(item => item?.date) : [];
      state.recordMonthResults.set(month,dates.filter(date => typeof date === 'string'
        && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(`${month}-`)));
    } catch (_) {
      if (current()) state.recordMonthError = true;
    } finally {
      if (current()) {
        state.recordMonthRequest = null;
        renderBookingRecordDates();
      }
    }
  }

  function syncMemberBookingTimes(bookings) {
    if (!Array.isArray(bookings)) return;
    state.historyDates = new Set(bookings.map(booking => String(booking.bookingDate || '').slice(0, 10)).filter(Boolean));
    const grouped = new Map();
    for (const booking of bookings) {
      if (!['pending', 'confirmed', 'cancel_requested'].includes(String(booking?.status || ''))) continue;
      const date = String(booking?.bookingDate || '').slice(0, 10);
      const startTime = String(booking?.startTime || '').slice(0, 5);
      const endTime = String(booking?.endTime || '').slice(0, 5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) continue;
      const interval = {
        startTime, endTime,
        startAt: String(booking?.startAt || '').slice(0, 10) || date,
        endAt: String(booking?.endAt || '').slice(0, 10) || date,
      };
      const rows = grouped.get(date) || [];
      if (!rows.some((item) => item.startTime === startTime && item.endTime === endTime
        && item.startAt === interval.startAt && item.endAt === interval.endAt)) rows.push(interval);
      grouped.set(date, rows);
    }
    state.memberBookedByDate = grouped;
    renderCalendar();
  }

  function bookingBlockReason(date) {
    if (!date) return '請先選擇日期';
    if (date < state.today) return '日期已過，無法預約';
    const holidays = state.holidaysByDate.get(date) || [];
    if (holidays.length) return `休假日，無法預約：${holidays.map(item => item.title || '休假日').join('、')}`;
    if (date < state.minimumDate) return `需提前 ${state.minAdvanceDays} 天，最早可預約 ${formatDate(state.minimumDate)}`;
    if (state.maximumDate && date > state.maximumDate) return `超過可預約範圍，最遠可預約 ${formatDate(state.maximumDate)}`;
    return '';
  }

  // Phone enquiries can bypass the online advance-notice window, never the merchant's booking horizon.
  function phoneBookingBlockReason(date) {
    if (!date) return '請先選擇日期';
    if (date < state.today) return '日期已過，無法預約';
    const holidays = state.holidaysByDate.get(date) || [];
    if (holidays.length) return '休假日，無法預約';
    if (state.maximumDate && date > state.maximumDate) return '超過可預約範圍';
    return '';
  }

  function openDayModal(date, trigger) {
    if (!els.bookingDayModal) return;
    closeAppointmentModal(false);
    state.historyDate = date;
    state.lastDateTrigger = trigger || null;
    els.bookingDayTitle.textContent = `${formatDate(date)}｜當日紀錄`;
    // Open the prompt first, then let the (potentially expensive) record render update it.
    els.bookingDayModal.classList.remove('hidden');
    document.body.classList.add('booking-day-open');
    updateDayAction();
    window.dispatchEvent(new CustomEvent('booking:history-date-selected', { detail: { date } }));
    window.setTimeout(() => els.closeBookingDayButton?.focus(), 0);
  }

  function isDatePreview() {
    return els.bookingView?.hasAttribute?.('data-booking-date-preview') === true;
  }

  function updateDayAction() {
    const date = state.historyDate;
    const preview = els.bookingView?.hasAttribute?.('data-booking-date-preview') === true;
    const confirmed = Boolean(date && state.confirmedMonths.has(date.slice(0, 7)));
    const reason = bookingBlockReason(date) || (!confirmed ? '尚未確認此日期的開放狀態。' : '');
    const holidays = state.holidaysByDate.get(date) || [];
    const isHoliday = holidays.length > 0;
    const phone = safePhoneBookingNumber(state.phoneBookingNumber);
    // Online lead-time rules do not block merchant-assisted phone enquiries.
    const phoneAllowed = Boolean(phone && date && confirmed && reason && !phoneBookingBlockReason(date));
    // All dates outside online-booking range must hide online action.
    const phoneOnly = Boolean(phoneAllowed && reason && date < state.minimumDate);
    if (els.startDayBookingButton) {
      els.startDayBookingButton.disabled = preview || Boolean(reason);
      els.startDayBookingButton.hidden = Boolean(reason);
    }
    if (els.bookingDayHint) {
      els.bookingDayHint.textContent = phoneOnly
        ? '此日期尚未開放線上預約，請致電店家洽詢。'
        : reason || (preview ? '可先查看日期。預約資格與服務項目仍在準備中。' : '查看當天紀錄，或開始新的預約。');
    }
    if (els.bookingPhoneFallback) els.bookingPhoneFallback.hidden = Boolean(isHoliday || !phoneAllowed);
    if (phoneAllowed) {
      const dialLabel = `撥打店家電話：${phone}`;
      els.bookingPhoneDial.textContent = dialLabel;
      els.bookingPhoneDial.href = `tel:${phone.replace(/[ ()-]/g, '')}`;
      els.bookingPhoneDial.setAttribute('aria-label', dialLabel);
    } else if (els.bookingPhoneDial) {
      els.bookingPhoneDial.removeAttribute('href');
      els.bookingPhoneDial.textContent = '撥打店家電話';
      els.bookingPhoneDial.setAttribute('aria-label', '撥打店家電話');
    }
    renderPhoneServiceReference(phoneOnly);
    if (els.bookingDayHolidayNotice) {
      els.bookingDayHolidayNotice.hidden = !isHoliday;
      els.bookingDayHolidayNotice.textContent = isHoliday ? holidayNoticeText(holidays) : '';
    }
    if (els.bookingDayOutOfRangeNotice) {
      // This notice is exclusively for dates beyond the merchant's maximum booking horizon.
      // Past and phone-only lead-time dates remain silent; holiday notices take priority.
      const showRangeNotice = Boolean(date && state.maximumDate && date > state.maximumDate && !isHoliday);
      const custom = String(state.outOfRangeNotice || '').trim();
      els.bookingDayOutOfRangeNotice.hidden = !showRangeNotice;
      els.bookingDayOutOfRangeNotice.textContent = showRangeNotice
        ? (custom || '此日期不在開放線上預約範圍，請選擇其他日期，或洽店家詢問。') : '';
    }
    if (els.bookingDayHolidayDetails) {
      els.bookingDayHolidayDetails.hidden = !holidays.length;
      els.bookingDayHolidayDetails.replaceChildren(...holidayDetails(holidays));
    }
  }

  function holidayNoticeText(holidays) {
    const configuredNotice = String(state.holidayNotice || '').trim();
    if (configuredNotice) return configuredNotice;
    const technicianHoliday = holidays.some(item => /技師|師傅/.test(String(item.title || '')));
    return technicianHoliday
      ? '技師休假提醒：當日無法預約，請改選其他日期。'
      : '休假提醒：當日無法預約，請改選其他日期。';
  }

  function renderPhoneServiceReference(phoneOnly) {
    const reference = els.bookingPhoneServiceReference;
    const list = els.bookingPhoneServiceList;
    if (!reference || !list) return;
    reference.hidden = !phoneOnly;
    list.replaceChildren();
    if (!phoneOnly) return;
    const groups = new Map();
    for (const service of state.services) {
      if (!service || !String(service.title || '').trim()) continue;
      const description = String(service.description || '');
      const type = description.startsWith('__TYPE__:') ? description.slice('__TYPE__:'.length).trim() || '其他' : '其他';
      if (!groups.has(type)) groups.set(type, []);
      groups.get(type).push(service);
    }
    if (!groups.size) {
      const empty = document.createElement('p');
      empty.textContent = '目前沒有開放的預約項目，請致電店家確認。';
      list.appendChild(empty);
      return;
    }
    for (const [type, services] of groups) {
      const section = document.createElement('section');
      section.className = 'booking-phone-service-type';
      const heading = document.createElement('strong');
      heading.textContent = type;
      section.appendChild(heading);
      const sorted = window.BookingServicePriceSort?.sortEntriesByPrice?.(services) ||
        services.slice().sort((a, b) => Number(a.priceAmount || 0) - Number(b.priceAmount || 0));
      for (const service of sorted) {
        const item = document.createElement('div');
        item.className = 'booking-phone-service-item';
        const name = document.createElement('span');
        name.textContent = String(service.title);
        const meta = document.createElement('small');
        const duration = Number(service.durationMinutes);
        const price = Number(service.priceAmount);
        const durationLabel = Number.isFinite(duration) && duration > 0 ? `${duration} 分鐘` : '時間請洽店家';
        const priceLabel = service.priceAmount !== null && service.priceAmount !== undefined &&
          service.priceAmount !== '' && Number.isFinite(price) && price >= 0
          ? 'NT$' + Math.trunc(price).toLocaleString('zh-Hant-TW') : '價格請洽店家';
        meta.textContent = `${durationLabel} · ${priceLabel}${service.requiresCompanionService ? ' · 加購／需搭配一般項目' : ''}`;
        item.append(name, meta);
        section.appendChild(item);
      }
      list.appendChild(section);
    }
  }

  function closeDayModal(returnFocus) {
    if (!els.bookingDayModal || els.bookingDayModal.classList.contains('hidden')) return;
    els.bookingDayModal.classList.add('hidden');
    window.dispatchEvent(new Event('booking:history-closed'));
    document.body.classList.remove('booking-day-open');
    if (returnFocus) window.setTimeout(focusDateTrigger, 0);
  }

  function focusDateTrigger() {
    const date = state.historyDate || state.selectedDate;
    if (state.lastDateTrigger?.isConnected) {state.lastDateTrigger.focus();return;}
    const fromRecords = Boolean(state.lastDateTrigger?.dataset?.recordDate);
    const trigger = fromRecords ? els.bookingRecordDateList?.querySelector(`[data-record-date="${date}"]`)
      : els.calendarGrid?.querySelector(`[data-date="${date}"]`);
    (trigger || els.bookingRecordDateDisclosure?.querySelector('summary'))?.focus();
  }

  function resetMemberHistory() {
    // Invalidate in-flight requests and discard the previous member's merchant notice.
    state.occupancyRequestSeq += 1;
    window.BookingSystem?.setBookingNotice?.('');
    state.startupCalendar = null;
    state.monthRequests.clear();
    state.confirmedMonths.clear();
    state.monthErrors.clear();
    state.recordMonth = '';
    state.recordMonthRequest = null;
    state.recordMonthResults.clear();
    state.recordMonthError = false;
    state.month = (state.today || taipeiDate()).slice(0,7);
    cancelScheduledMonthReload();
    state.config = null;
    closeDayModal(false);
    closeAppointmentModal(false);
    state.historyDate = '';
    state.services = [];
    state.holidayNotice = '';
    state.outOfRangeNotice = '';
    if (els.bookingPhoneServiceReference) els.bookingPhoneServiceReference.hidden = true;
    els.bookingPhoneServiceList?.replaceChildren();
    state.linkedRecordOpened = false;
    state.memberBookedByDate.clear();
    state.occupiedByDate.clear();
    state.holidaysByDate.clear();
    state.historyDates.clear();
    state.monthlyRecordDates.clear();
    state.snapshotDates.clear();
    els.bookingList?.replaceChildren();
    els.bookingLinkedRecordContent?.replaceChildren();
    if (els.bookingLinkedRecord) els.bookingLinkedRecord.hidden = true;
    renderCalendar();
  }

  function revealLinkedRecord() {
    if (state.linkedRecordOpened) return;
    const target = document.querySelector('#bookingList .booking-detail-target, #bookingLinkedRecord .booking-detail-target, #bookingSnapshotHistory .booking-detail-target');
    const date = target?.dataset.bookingDate || target?.dataset.recordDate;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return;
    state.linkedRecordOpened = true;
    renderCalendar();
    openDayModal(date, els.calendarGrid.querySelector(`[data-date="${date}"]`));
  }

  function currentStartupCalendar() {
    const initial = state.startupCalendar;
    const session = window.BookingSystem?.getSession?.();
    return initial && initial.month === state.month && session?.config === initial.config &&
      session?.idToken === initial.idToken ? initial : null;
  }

  function prepareStartupCalendar() {
    if (state.startupCalendar) return;
    const session = window.BookingSystem?.getSession?.();
    if (!session?.config) return;
    const startup = { config: session.config, idToken: session.idToken, month: state.month, failed: false };
    state.startupCalendar = startup;
    void loadMonthOccupancy(startup);
  }

  async function loadMonthOccupancy(startup) {
    if (!window.BookingSystem) return;
    // Showing the page or changing month already satisfies any queued repaint.
    // A later data change still schedules a fresh request.
    cancelScheduledMonthReload();
    const sessionConfig = window.BookingSystem.getSession?.()?.config;
    const testSessionToken = window.TestModeClient && typeof window.TestModeClient.getSessionToken === 'function'
      ? window.TestModeClient.getSessionToken()
      : '';
    if (!testSessionToken && (!window.liff || typeof window.liff.isLoggedIn !== 'function' || !window.liff.isLoggedIn())) return;
    const idToken = !testSessionToken && typeof window.liff?.getIDToken === 'function' ? window.liff.getIDToken() : '';
    if (!idToken && !testSessionToken) return;

    const month = state.month;
    const requestSeq = ++state.occupancyRequestSeq;
    state.monthErrors.delete(month);
    renderCalendar();
    try {
      const reusableConfig = sessionConfig?.supabaseUrl && sessionConfig?.supabasePublishableKey ? sessionConfig : null;
      const config = reusableConfig || state.config || await window.BookingSystem.loadConfig();
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return;
      state.config = config;
      const assertScope = window.BookingSystem.requestGuard?.(config);
      const result = await requestMonthOnce(config, idToken, testSessionToken, month);
      assertScope?.();
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return;

      if (!Array.isArray(result.holidays)) throw new Error('BOOKING_DATES_UNAVAILABLE');
      if (result.settings || result.today) {
        applyGlobalSettings({ settings: result.settings || {}, today: result.today || state.today });
      }
      // The existing scoped calendar endpoint also serves the notice on older booking-api deployments.
      if (Object.prototype.hasOwnProperty.call(result.settings || {}, 'bookingNotice')) {
        window.BookingSystem?.setBookingNotice?.(result.settings.bookingNotice);
      }
      if (typeof result.earliestBookingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.earliestBookingDate)) {
        state.minimumDate = result.earliestBookingDate;
      }
      if (typeof result.latestBookingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.latestBookingDate)) {
        state.maximumDate = result.latestBookingDate;
      } else if (Object.hasOwn(result.settings || {}, 'maxAdvanceDays') && Number(result.settings.maxAdvanceDays) === 0) {
        state.maximumDate = '';
      }

      clearMonthEntries(month);
      for (const date of Array.isArray(result.recordDates) ? result.recordDates : []) {
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(`${month}-`)) state.monthlyRecordDates.add(date);
      }
      for (const item of Array.isArray(result.occupiedDates) ? result.occupiedDates : []) {
        const date = String(item?.date || '').slice(0, 10);
        if (!date.startsWith(`${month}-`)) continue;
        const intervals = Array.isArray(item?.intervals)
          ? item.intervals.map((interval) => ({
              startTime: String(interval?.startTime || '').slice(0, 5),
              endTime: String(interval?.endTime || '').slice(0, 5),
              startAt: String(interval?.startAt || '').slice(0, 10),
              endAt: String(interval?.endAt || '').slice(0, 10),
            })).filter((interval) => /^\d{2}:\d{2}$/.test(interval.startTime) && /^\d{2}:\d{2}$/.test(interval.endTime))
          : [];
        if (intervals.length) state.occupiedByDate.set(date, intervals);
      }
      for (const raw of Array.isArray(result.holidays) ? result.holidays : []) {
        addHolidayToMonth(month, raw);
      }
      if (state.selectedDate && state.holidaysByDate.has(state.selectedDate)) {
        clearSelectedDate();
        closeAppointmentModal(false);
      }
      state.confirmedMonths.add(month);
      if (month < state.minimumDate.slice(0, 7) &&
          (!state.maximumDate || state.maximumDate >= state.minimumDate) &&
          (startup || state.confirmedMonths.size === 1)) {
        state.month = state.minimumDate.slice(0, 7);
        if (startup) startup.month = state.month;
        renderCalendar();
        await loadMonthOccupancy(startup);
        return;
      }
      renderCalendar();
      if (startup && currentStartupCalendar() === startup &&
        typeof result.today === 'string' && result.settings && Array.isArray(result.holidays)) {
        window.dispatchEvent(new Event('booking:dates-ready'));
      }
    } catch (_) {
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return;
      if (startup) startup.failed = true;
      state.confirmedMonths.delete(month);
      state.monthErrors.add(month);
      renderCalendar();
    }
  }

  function addHolidayToMonth(month, raw) {
    const startsOn = String(raw?.startsOn || '').slice(0, 10);
    const endsOn = String(raw?.endsOn || startsOn).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || !/^\d{4}-\d{2}-\d{2}$/.test(endsOn) || endsOn < startsOn) return;
    const holiday = {
      calendarItemId: String(raw?.calendarItemId || ''),
      title: String(raw?.title || '休假日').slice(0, 200),
      description: String(raw?.description || '').slice(0, 2000),
      startsOn,
      endsOn,
      accent: safeHolidayAccent(raw?.accent),
    };
    let date = startsOn < `${month}-01` ? `${month}-01` : startsOn;
    const monthEndExclusive = `${shiftMonth(month, 1)}-01`;
    let guard = 0;
    while (date <= endsOn && date < monthEndExclusive && guard < 32) {
      if (date.startsWith(`${month}-`)) {
        const rows = state.holidaysByDate.get(date) || [];
        if (!rows.some((item) => item.calendarItemId && item.calendarItemId === holiday.calendarItemId)) rows.push(holiday);
        else if (!holiday.calendarItemId && !rows.some((item) => item.title === holiday.title && item.startsOn === holiday.startsOn && item.endsOn === holiday.endsOn)) rows.push(holiday);
        state.holidaysByDate.set(date, rows);
      }
      date = addDays(date, 1);
      guard += 1;
    }
  }

  function requestMonthOnce(config, idToken, testSessionToken, month) {
    const generation = window.BusinessContext?.generation || 0;
    const existing = state.monthRequests.get(month);
    if (existing?.config === config && existing.idToken === idToken &&
      existing.testSessionToken === testSessionToken && existing.generation === generation) return existing.promise;
    const request = { config, idToken, testSessionToken, generation };
    request.promise = requestCalendar(config, idToken, month).finally(() => {
      if (state.monthRequests.get(month) === request) state.monthRequests.delete(month);
    });
    state.monthRequests.set(month, request);
    return request.promise;
  }

  async function requestCalendar(config, idToken, month) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const endpoint = `${String(config.supabaseUrl).replace(/\/$/, '')}/functions/v1/booking-calendar-api`;
      const body = { action: 'user.booking.calendar', idToken, month };
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': String(config.supabasePublishableKey),
        },
        cache: 'no-store',
        signal: controller.signal,
        body: JSON.stringify(window.TestModeClient && typeof window.TestModeClient.payload === 'function'
          ? window.TestModeClient.payload(body)
          : body),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || !payload || payload.ok !== true) {
        const error = new Error(String(payload?.error?.message || '無法取得本月預約時段。'));
        error.code = String(payload?.error?.code || 'CALENDAR_API_ERROR');
        throw error;
      }
      return payload.data || {};
    } finally {
      window.clearTimeout(timer);
    }
  }

  function clearMonthEntries(month) {
    for (const date of state.monthlyRecordDates) {
      if (date.startsWith(`${month}-`)) state.monthlyRecordDates.delete(date);
    }
    for (const date of [...state.occupiedByDate.keys()]) {
      if (String(date).startsWith(`${month}-`)) state.occupiedByDate.delete(date);
    }
    for (const date of [...state.holidaysByDate.keys()]) {
      if (String(date).startsWith(`${month}-`)) state.holidaysByDate.delete(date);
    }
  }

  function cancelScheduledMonthReload() {
    if (state.reloadTimer) window.clearTimeout(state.reloadTimer);
    state.reloadTimer = 0;
  }

  function scheduleMonthOccupancyReload() {
    cancelScheduledMonthReload();
    state.reloadTimer = window.setTimeout(loadMonthOccupancy, 350);
  }

  function selectDate(date, trigger) {
    if (date < (state.minimumDate || state.today) || (state.maximumDate && date > state.maximumDate)) return;
    const holidays = state.holidaysByDate.get(date) || [];
    if (holidays.length) {
      showHolidayNotice(date, holidays, trigger);
      return;
    }
    state.selectedDate = date;
    state.lastDateTrigger = trigger || null;
    els.bookingDate.disabled = false;
    els.bookingDate.value = date;
    els.bookingDate.dispatchEvent(new Event('change', { bubbles: true }));
    renderCalendar();
    updateDayAction();
    openAppointmentModal(date);
    window.dispatchEvent(new CustomEvent('booking:date-selected'));
  }

  function showHolidayNotice(date, holidays, trigger) {
    closeAppointmentModal(false);
    state.holidayTrigger = trigger instanceof HTMLElement ? trigger : null;
    if (els.holidayDate) els.holidayDate.textContent = `${formatDate(date)}｜此日休假，無法預約`;
    if (els.holidayWarning) els.holidayWarning.textContent = holidayNoticeText(holidays);
    if (els.holidayDetails) {
      els.holidayDetails.replaceChildren(...holidayDetails(holidays));
    }
    els.holidayModal?.classList.remove('hidden');
    window.setTimeout(() => els.closeHolidayButton?.focus(), 0);
  }

  function holidayDetails(holidays) {
    return holidays.map((holiday) => {
        const item = document.createElement('section');
        item.className = 'booking-holiday-detail';
        applyHolidayAccent(item, holiday.accent);
        const title = document.createElement('strong');
        title.textContent = holiday.title || '休假日';
        item.appendChild(title);
        const description = String(holiday.description || '').trim();
        if (description) {
          const text = document.createElement('p');
          text.textContent = description;
          item.appendChild(text);
        }
        return item;
      });
  }

  function closeHolidayNotice(returnFocus) {
    if (!els.holidayModal || els.holidayModal.classList.contains('hidden')) return;
    els.holidayModal.classList.add('hidden');
    const trigger = state.holidayTrigger;
    state.holidayTrigger = null;
    if (returnFocus && trigger && document.contains(trigger)) window.setTimeout(() => trigger.focus(), 0);
  }

  function openAppointmentModal(date) {
    if (els.selectedDateSummary) {
      els.selectedDateSummary.textContent = `${formatDate(date)}｜請選擇預約項目與時間`;
    }
    els.appointmentPanel.classList.remove('hidden');
    document.body.classList.add('booking-selection-open');
    window.setTimeout(() => els.closeAppointmentButton?.focus(), 0);
  }

  function closeAppointmentModal(returnFocus) {
    if (!els.appointmentPanel || els.appointmentPanel.classList.contains('hidden')) return;
    const restoreDay = returnFocus && state.returnToDayAfterAppointment && state.historyDate;
    state.returnToDayAfterAppointment = false;
    els.appointmentPanel.classList.add('hidden');
    document.body.classList.remove('booking-selection-open');
    if (restoreDay) openDayModal(state.historyDate, state.lastDateTrigger);
    else if (returnFocus) window.setTimeout(focusDateTrigger, 0);
  }

  function syncAfterSelectionMutation() {
    if (!state.selectedDate) return;

    if (!els.bookingDate.value) {
      els.bookingDate.disabled = false;
      els.bookingDate.value = state.selectedDate;
      if (els.selectedDateSummary) els.selectedDateSummary.textContent = `${formatDate(state.selectedDate)}｜請選擇預約項目與時間`;
      return;
    }

    const actualDate = els.bookingDate.value;
    if (state.holidaysByDate.has(actualDate)) {
      clearSelectedDate();
      closeAppointmentModal(false);
      return;
    }
    if (actualDate !== state.selectedDate) {
      state.selectedDate = actualDate;
      state.month = actualDate.slice(0, 7);
      renderCalendar();
      loadMonthOccupancy();
    }
    if (els.selectedDateSummary) els.selectedDateSummary.textContent = `${formatDate(actualDate)}｜請選擇預約項目與時間`;
  }

  function formatDate(date) {
    if (window.BookingSystem?.formatDate) return window.BookingSystem.formatDate(date);
    const [year, month, day] = String(date).split('-');
    return `${year}/${month}/${day}`;
  }
})();
