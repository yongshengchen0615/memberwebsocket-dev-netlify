(() => {
  'use strict';

  const state = {
    month: '',
    selectedDate: '',
    today: '',
    minAdvanceDays: 0,
    maxAdvanceDays: 0,
    maxAdvanceMonths: null,
    minimumDate: '',
    maximumDate: '',
    phoneBookingNumber: '',
    services: [],
    config: null,
    occupancyRequestSeq: 0,
    reloadTimer: 0,
    graceTimer: 0,
    occupiedByDate: new Map(),
    memberBookedByDate: new Map(),
    holidaysByDate: new Map(),
    primaryTechnicianLeaveDates: new Set(),
    allTechnicianLeaveDates: new Set(),
    lastDateTrigger: null,
    holidayTrigger: null,
    historyDate: '',
    historyOnlyNoShow:false,
    linkedRecordOpened: false,
    linkedNoShowScrollDate: '',
    linkedNoShowScrollFrame: null,
    returnToDayAfterAppointment: false,
    memberId: '',
    startupCalendar: null,
    monthRequests: new Map(),
    confirmedMonths: new Set(),
    monthErrors: new Set(),
    monthsWaitingForTechnicianLeave: new Set(),
    technicianLeaveMonth: '',
    technicianLeaveUnsupportedMonth: '',
    bookableTechniciansByDate: new Map(),
    workingTechniciansByDate: null,
    selectableTechniciansByDate: null,
    workingTechnicianIdsByDate: null,
    dateFilterRoster: [],
    dateFilterPrimaryId: '',
    dateFilterDesignatedId: '',
    // Null is the legacy single-technician contract; an explicit list belongs
    // to the multi-designation response and is authoritative even when empty.
    dateFilterDesignatedIds: null,
    dateFilterRequiredIds: null,
    dateFilterDesignation: null,
    dateFilterRosterKnown: false,
    dateFilterSelected: new Set(),
    dateFilterLimit: 1,
    dateFilterAvailable: false,
    memberTechnicianRestricted: false,
    hoursByDate: new Map(),
    legacyHours: null,
    pendingBookingGate: null,
    pendingGateUnverified: false,
    technicianLeaveErrorMonth: '',
  };

  const els = {};

  window.addEventListener('DOMContentLoaded', () => {
    [
      'bookingView', 'bookingDateListTitle', 'calendarMonthLabel', 'calendarGrid', 'previousMonthButton', 'nextMonthButton',
      'bookingDateList', 'bookingDatePreviewStatus', 'bookingPendingLimitNotice', 'bookingPendingLimitTitle',
      'bookingPendingLimitRecords', 'bookingPendingLimitMore', 'bookingPendingLimitRefreshStatus',
      'bookingDateTechnicianFilter', 'bookingDateTechnicianChoices', 'bookingDateLegacyBenefitNote', 'bookingDateTechnicianLimit', 'bookingDateTechnicianClear',
      'bookingDateCount', 'bookingDateListStatus', 'bookingTechnicianLeaveStatus', 'retryBookingDateListButton', 'bookingDateListPhone',
      'appointmentPanel', 'appointmentModalTitle', 'selectedDateSummary', 'closeAppointmentButton',
      'bookingDate', 'servicePicker', 'selectedServiceList', 'bookingList', 'bookingConfirmModal',
      'bookingDayModal', 'bookingDayTitle', 'bookingDayHint', 'bookingDayAvailability', 'bookingDayAvailabilityDetails', 'closeBookingDayButton', 'startDayBookingButton', 'bookingDayHolidayDetails',
      'bookingPhoneFallback', 'bookingPhoneDial', 'bookingPhoneServiceReference', 'bookingPhoneServiceList', 'bookingDayHolidayNotice', 'bookingDayOutOfRangeNotice'
    ].forEach((id) => { els[id] = document.getElementById(id); });

    if (!els.calendarGrid || !els.bookingDate || !els.servicePicker || !els.appointmentPanel) return;

    ensureHolidayUi();
    els.bookingDateTechnicianClear?.addEventListener('click', () => { state.dateFilterSelected.clear(); renderCalendar(); if (!els.appointmentPanel.classList.contains('hidden')) publishDatedTechnicians(els.bookingDate.value); });
    els.retryBookingDateListButton?.addEventListener('click', () => void loadMonthOccupancy());
    window.addEventListener('booking:pending-limit-reached', () => {
      setPendingBookingGate({blocked: true, limit: state.pendingBookingGate?.limit || 0,
        recordDates: state.pendingBookingGate?.recordDates || [], records: state.pendingBookingGate?.records || []});
      revalidateVisibleMonth();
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
      if (state.historyOnlyNoShow) return;
      if (state.pendingBookingGate?.blocked || !state.confirmedMonths.has(date.slice(0, 7)) || bookingBlockReason(date)) return;
      if (!dateMatchesTechnicians(date)) return;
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

    window.addEventListener('business:features-changed',renderDateFilter);
    window.addEventListener('booking:restriction-changed',event=>{
      if(event.detail?.restricted&&!event.detail?.editing){
        const focus=document.activeElement;
        clearSelectedDate();closeAppointmentModal(false);
        if(els.calendarGrid?.contains(focus)||els.appointmentPanel?.contains(focus))document.querySelector('#bookingRestrictionNotice h3')?.focus();
      }
      renderCalendar();
    });
    window.addEventListener('booking:settings-updated', (event) => {
      updateDateFilterRoster(event.detail || {});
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
    window.addEventListener('booking:record-data-changed', revalidateVisibleMonth);
    window.addEventListener('booking:no-show-history-open',event=>{
      const {date,trigger}=event.detail||{};
      if(/^\d{4}-\d{2}-\d{2}$/.test(date||'')&&date<taipeiDate(new Date(window.MemberBookingGrace?.now?.()||Date.now())))openDayModal(date,trigger,true);
    });
    window.addEventListener('booking:no-show-history-rollover',renderCalendar);
    window.addEventListener('booking:created', () => {
      revalidateVisibleMonth();
      closeAppointmentModal(state.returnToDayAfterAppointment);
    });

    window.addEventListener('booking:services-updated', event => {
      state.services = Array.isArray(event.detail?.services) ? event.detail.services : [];
      if (els.bookingDayModal && !els.bookingDayModal.classList.contains('hidden')) updateDayAction();
    });
    window.addEventListener('booking:selection-changed', syncAfterSelectionMutation);
    window.addEventListener('booking:bookings-rendered', (event) => {
      if (event.detail?.recordsOnly) {
        revealLinkedNoShowTarget();
        return;
      }
      syncMemberBookingTimes(event.detail?.bookings);
      revealLinkedRecord(event.detail?.linkedNoShowDate);
      if (!currentStartupCalendar()) scheduleMonthOccupancyReload();
    });
    window.addEventListener('booking:snapshot-history-rendered', () => revealLinkedRecord());
    document.addEventListener('visibilitychange',()=>{if(!document.hidden){renderCalendar();window.dispatchEvent(new Event('booking:grace-expired'));}});
    window.addEventListener('pagehide',()=>window.clearTimeout(state.graceTimer));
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
    window.addEventListener('booking:startup-failed', resetMemberHistory);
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
    if(typeof detail.settings?.memberTechnicianRestricted==='boolean')state.memberTechnicianRestricted=detail.settings.memberTechnicianRestricted;
    const rawDays = Number(detail.settings?.minAdvanceDays ?? state.minAdvanceDays ?? 0);
    const rawMaxDays = Number(detail.settings?.maxAdvanceDays ?? state.maxAdvanceDays ?? 0);
    const minAdvanceDays = Number.isInteger(rawDays) && rawDays >= 0 && rawDays <= 365 ? rawDays : 0;
    const maxAdvanceDays = Number.isInteger(rawMaxDays) && rawMaxDays >= 0 && rawMaxDays <= 365 ? rawMaxDays : 0;
    state.today = /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : taipeiDate();
    state.minAdvanceDays = minAdvanceDays;
    state.maxAdvanceDays = maxAdvanceDays;
    const hasMonthRule=Object.hasOwn(detail.settings || {},'maxAdvanceMonths');
    if(hasMonthRule)state.maxAdvanceMonths=detail.settings.maxAdvanceMonths;
    if (detail.settings?.phoneBookingNumber !== undefined) state.phoneBookingNumber = safePhoneBookingNumber(detail.settings.phoneBookingNumber);
    state.minimumDate = addDays(state.today, minAdvanceDays);
    const authorizedEnd = detail.settings?.latestBookingDate;
    state.maximumDate = (state.maxAdvanceMonths == null || hasMonthRule) && typeof authorizedEnd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(authorizedEnd)
      ? authorizedEnd : state.maxAdvanceMonths != null ? addDays(state.today, -1)
        : state.maxAdvanceDays > 0 ? addDays(state.today, state.maxAdvanceDays) : '';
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

  function bookingTimeStatus(status) {
    return status === 'pending' ? '待確認預約' : status === 'confirmed' ? '確認預約' : status === 'no_show' ? '爽約' : status === 'uncancellable' ? '無法取消預約' : '';
  }

  function memberIntervals(date) {
    const notPastNoShow=item=>item.status!=='no_show'||date>=taipeiDate(new Date(window.MemberBookingGrace?.now?.()||Date.now()));
    const local = (state.memberBookedByDate.get(date) || []).filter(notPastNoShow);
    const extra = (state.occupiedByDate.get(date) || []).filter(notPastNoShow);
    const key = item => [item.startTime, item.endTime, item.startAt || date, item.endAt || date].join('|');
    const groups = new Map();
    for (const item of local) {
      const k = key(item);
      const known = groups.get(k) || new Map();
      known.set(item.status || '', item);
      groups.set(k, known);
    }
    // Prefer the current authenticated month response where it has a known
    // status. Legacy responses may omit it; do not erase a known local status.
    const month = new Map();
    for (const item of extra) {
      const k = key(item);
      const known = month.get(k) || new Map();
      known.set(item.status || '', item);
      month.set(k, known);
    }
    for (const [k, known] of month) {
      if (known.has('pending') || known.has('confirmed') || known.has('no_show')) {
        known.delete('');
        groups.set(k, known);
      } else if (!groups.has(k)) groups.set(k, known);
    }
    return [...groups.values()].flatMap(group => [...group.values()])
      .sort((a,b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
  }

  function graceDeadline(record, date) {
    return window.MemberBookingGrace?.deadline({...record,bookingDate:date}) ?? null;
  }
  function displayTimeStatus(record,date) {
    const deadline = graceDeadline(record,date);
    return deadline !== null && window.MemberBookingGrace.now() > deadline ? 'uncancellable' : record.status;
  }
  function scheduleGraceRepaint() {
    if (!window.MemberBookingGrace) return;
    window.clearTimeout(state.graceTimer);
    const now = window.MemberBookingGrace.now();
    let next = Infinity;
    function consider(record,date) {
      const deadline = graceDeadline(record,date);
      if (deadline !== null && deadline >= now) next = Math.min(next,deadline);
    }
    if (state.pendingBookingGate?.blocked) {
      for (const row of state.pendingBookingGate.records || []) consider(row,row.date);
    } else {
      for (const date of new Set([...state.occupiedByDate.keys(),...state.memberBookedByDate.keys()])) {
        if (date.startsWith(state.month+'-')) for (const row of memberIntervals(date)) consider(row,date);
      }
    }
    // timer-policy: deadline; reason=update visible cancellation state at the merchant grace boundary without polling; cleanup=next calendar render or pagehide; test=booking-calendar-day-records.spec.cjs
    if (Number.isFinite(next)) state.graceTimer = window.setTimeout(() => {
      renderCalendar();
      window.dispatchEvent(new Event('booking:grace-expired'));
    },Math.min(2147483647,Math.max(1,Math.ceil(next-now)+1)));
  }
  function bookingTimeRow(record, date) {
    const row = document.createElement('small');
    const status = displayTimeStatus(record,date);
    const label = bookingTimeStatus(status);
    const validTime = /^\d{2}:\d{2}$/.test(record.startTime || '') && /^\d{2}:\d{2}$/.test(record.endTime || '');
    const time = validTime ? `${record.startAt && record.startAt !== date ? '隔日 ' : ''}${record.startTime}–${record.endTime}${record.endAt && record.endAt !== date ? '（隔日結束）' : ''}` : '';
    if (label) row.dataset.bookingTimeStatus = status;
    row.textContent = [time, label].filter(Boolean).join(' ') || '查看預約';
    row.title = row.textContent;
    return row;
  }

  function dateCard(date) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'calendar-day booking-date-item';
    button.dataset.date = date;
    const [year, month, day] = date.split('-').map(Number);
    // The service supplies a Taiwan calendar date, not a device-local instant.
    const weekday = '日一二三四五六'[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
    const label = document.createElement('strong');
    label.className = 'booking-date-label';
    label.textContent = `${month}/${day}(${weekday})`;
    button.append(label);
    const intervals = memberIntervals(date);
    if (date === state.today) button.classList.add('today');
    if (date === state.selectedDate) button.classList.add('selected');
    if (intervals.length) {
      button.classList.add('has-booking');
      const list = document.createElement('span');
      list.className = 'calendar-booking-times';
      intervals.forEach(item => list.append(bookingTimeRow(item, date)));
      button.append(list);
    }
    const times = intervals.length ? `，我的預約時間：${intervals.map(item => [`${item.startTime} 至 ${item.endTime}`, bookingTimeStatus(displayTimeStatus(item,date))].filter(Boolean).join(' ')).join('、')}` : '';
    button.dataset.dateLabel = `${spokenDate(date, weekday)}${times}`;
    updateTechnicianBadges(button);
    button.addEventListener('click', () => openDayModal(date, button));
    return button;
  }

  function reservationRestricted() {
    return els.bookingView?.hasAttribute?.('data-booking-restricted')===true;
  }
  function updateTechnicianBadges(button) {
    if(reservationRestricted()){
      button.querySelector('.booking-date-technician-available')?.remove();
      button.querySelector('.booking-date-roster-only')?.remove();
      delete button.dataset.rosterOnly;
      button.setAttribute('aria-label',`${button.dataset.dateLabel}，查看預約紀錄`);
      return;
    }
    const workNames = state.technicianLeaveMonth === state.month ? state.workingTechniciansByDate : null;
    const workingIds = state.technicianLeaveMonth === state.month ? dateFilterWorkingIdMap()?.[button.dataset.date] : null;
    const selectedNames=namedFilterIds();
    const shown = selectedNames.length
      ? state.dateFilterRoster.filter(tech => selectedNames.includes(tech.technicianId) &&
          Array.isArray(workingIds) && workingIds.includes(tech.technicianId)).map(tech => tech.name)
      : state.technicianLeaveMonth === state.month
        ? (workNames || state.bookableTechniciansByDate).get(button.dataset.date) || [] : [];
    // Preferences affect the badge only. Explicit filters require the same
    // working day, so auto-checking favorites would hide legal alternatives.
    const selectable = state.technicianLeaveMonth === state.month
      ? state.selectableTechniciansByDate?.[button.dataset.date] : null;
    const favorites = !selectedNames.length && Array.isArray(selectable)
      ? state.dateFilterRoster.filter(tech => tech.preferred === true && selectable.includes(tech.technicianId)
          && (!state.dateFilterRequiredIds || state.dateFilterRequiredIds.includes(tech.technicianId)))
      : [];
    const label = favorites.length ? '常約 ' + favorites.map(tech => tech.name).join('、') : shown.join('、');
    let badge = button.querySelector('.booking-date-technician-available');
    if (!label) badge?.remove();
    else {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'booking-date-technician-available';
        badge.setAttribute('aria-hidden', 'true');
        button.appendChild(badge);
      }
      badge.textContent = label;
    }
    const rosterOnly = isRosterOnlyDate(button.dataset.date);
    if (rosterOnly) button.dataset.rosterOnly = 'true';
    else delete button.dataset.rosterOnly;
    let status = button.querySelector('.booking-date-roster-only');
    if (!rosterOnly) status?.remove();
    else if (!status) {
      status = document.createElement('small');
      status.className = 'booking-date-roster-only';
      status.textContent = '無可線上預約時段';
      status.setAttribute('aria-hidden','true');
      button.append(status);
    }
    button.setAttribute('aria-label', [
      button.dataset.dateLabel, ...(label ? [`${workNames ? '當天上班技師' : '可預約技師'}：${label}`] : []),
      rosterOnly ? '無可線上預約時段，查看日期' : '可開啟預約',
    ].join('，'));
  }

  function renderTechnicianLeaveStatus() {
    if (els.bookingTechnicianLeaveStatus) els.bookingTechnicianLeaveStatus.hidden =
      state.technicianLeaveErrorMonth !== state.month || !state.confirmedMonths.has(state.month);
  }

  function releaseCalendarFocusIfNeeded(active) {
    if (!active) return;
    if (els.bookingDateList?.contains(active) || els.appointmentPanel?.contains(active)
        || els.bookingConfirmModal?.contains(active)) {
      els.bookingPendingLimitTitle?.focus();
    }
  }

  function setPendingBookingGate(gate) {
    if (typeof gate?.blocked !== 'boolean') return; // old Edge responses never clear a known block
    const limit = Number.isInteger(gate.limit) && gate.limit > 0 && gate.limit <= 100 ? gate.limit : 0;
    const recordDates = Array.isArray(gate.recordDates) ? gate.recordDates.filter(
      date => typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ) : [];
    const records = Array.isArray(gate.records) ? gate.records.filter(row => typeof row?.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date) && ['pending','confirmed'].includes(row.status)) : null;
    state.pendingGateUnverified = false;
    const newlyBlocked = gate.blocked && !state.pendingBookingGate?.blocked;
    const active = document.activeElement;
    const wasEditing = document.getElementById('editingBookingNotice')?.classList.contains('hidden') === false;
    state.pendingBookingGate = {blocked: gate.blocked, limit, recordDates, records, moreRecords: gate.moreRecords === true};
    if (newlyBlocked && !wasEditing) {
      window.dispatchEvent(new Event('booking:pending-limit-blocked'));
      clearSelectedDate();
      closeAppointmentModal(false);
    }
    renderCalendar();
    if (newlyBlocked && !wasEditing) releaseCalendarFocusIfNeeded(active);
  }

  function renderPendingBookingGate() {
    const gate = state.pendingBookingGate;
    const blocked = gate?.blocked === true;
    const active = document.activeElement;
    const restoreDate = els.bookingPendingLimitRecords?.contains(active) ? active.dataset.bookingRecordDate : '';
    const restoreKey = restoreDate ? active.dataset.bookingRecordKey : '';
    const restoreCalendar = !blocked && els.bookingPendingLimitNotice?.contains(active);
    els.bookingView?.toggleAttribute('data-booking-pending-limit', blocked);
    els.bookingView?.toggleAttribute('data-booking-cap-unverified', !blocked && state.pendingGateUnverified);
    if (els.bookingDateList) {
      els.bookingDateList.hidden = blocked;
      els.bookingDateList.classList.toggle('hidden', blocked);
    }
    if (els.bookingDatePreviewStatus) {
      els.bookingDatePreviewStatus.hidden = blocked || reservationRestricted();
      els.bookingDatePreviewStatus.classList.toggle('hidden', blocked || reservationRestricted());
    }
    if (!els.bookingPendingLimitNotice) return false;
    els.bookingPendingLimitNotice.hidden = !blocked;
    els.bookingPendingLimitNotice.classList.toggle('hidden', !blocked);
    if (!blocked) {
      els.bookingPendingLimitRecords.replaceChildren();
      delete els.bookingPendingLimitRecords.dataset.recordSignature;
      els.bookingPendingLimitRefreshStatus.textContent = '';
      return restoreCalendar;
    }
    els.bookingPendingLimitTitle.textContent = reservationRestricted()?'我的預約紀錄':gate.limit
      ? `待確認預約已達 ${gate.limit} 筆上限` : '待確認預約已達上限';
    const explanation=els.bookingPendingLimitNotice.querySelector?.('p[role="status"]');
    if(explanation)explanation.textContent=reservationRestricted()?'可查看既有預約紀錄。':'待店家回覆或取消預約生效，名額釋出後即可再預約。';
    els.bookingPendingLimitMore.hidden = !gate.moreRecords;
    els.bookingPendingLimitRefreshStatus.textContent = state.monthErrors.has(state.month) ? '目前無法確認名額，請稍後再試。' : '';
    // New calendar responses contain the exact active record state across months.
    // Keep the legacy date-only projection readable without mislabelling unknown status.
    const legacyDates = gate.records === null ? [...state.occupiedByDate.keys(), ...state.memberBookedByDate.keys()] : [];
    const records = [...(gate.records || [])];
    const representedDates = new Set(records.map(record => record.date));
    for (const date of new Set([...gate.recordDates, ...legacyDates])) {
      if (!representedDates.has(date)) records.push({date});
    }
    records.sort((a,b) => a.date.localeCompare(b.date) || String(a.startTime || '').localeCompare(String(b.startTime || '')));
    const signature = JSON.stringify(records.map(row=>[row,displayTimeStatus(row,row.date)]));
    if (els.bookingPendingLimitRecords.dataset.recordSignature === signature) return false;
    els.bookingPendingLimitRecords.dataset.recordSignature = signature;
    const occurrences = new Map();
    els.bookingPendingLimitRecords.replaceChildren(...records.map(record => {
      const date = record.date;
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'calendar-day booking-date-item has-booking';
      button.dataset.bookingRecordDate = date;
      const key = JSON.stringify([date, record.status, record.startTime, record.endTime, record.startAt, record.endAt]);
      const occurrence = (occurrences.get(key) || 0) + 1;
      occurrences.set(key, occurrence);
      button.dataset.bookingRecordKey = `${key}:${occurrence}`;
      if (record.status) button.dataset.bookingRecordStatus = record.status;
      const [year, month, day] = date.split('-').map(Number);
      const weekday = '日一二三四五六'[new Date(Date.UTC(year, month - 1, day)).getUTCDay()];
      const label = document.createElement('strong');
      label.className = 'booking-date-label';
      label.textContent = `${month}/${day}(${weekday})`;
      button.append(label);
      const times = document.createElement('span');
      times.className = 'calendar-booking-times';
      times.append(bookingTimeRow(record, date));
      button.append(times);
      button.setAttribute('aria-label', `${spokenDate(date, weekday)}，${Array.from(times.children, child => child.textContent).join('，')}，查看當日預約`);
      button.addEventListener('click', () => openDayModal(date, button));
      item.appendChild(button);
      return item;
    }));
    if (restoreDate) {
      const same = [...els.bookingPendingLimitRecords.querySelectorAll('[data-booking-record-key]')].find(button => button.dataset.bookingRecordKey === restoreKey);
      (same || els.bookingPendingLimitRecords.querySelector(`[data-booking-record-date="${restoreDate}"]`) || els.bookingPendingLimitTitle)?.focus();
    }
    return false;
  }

  function updateDateFilterRoster(detail) {
    const cfg = detail.settings || {};
    if (!Array.isArray(detail.technicians)) return;
    const previousPrimary=state.dateFilterPrimaryId;
    const previousDesignated=state.dateFilterDesignatedId;
    const previousMulti=JSON.stringify([state.dateFilterDesignatedIds,state.dateFilterRequiredIds]);
    const previousIds=state.dateFilterRoster.map(tech=>tech.technicianId).join(',');
    const seen = new Set();
    const roster=detail.technicians.filter(tech =>
      tech?.isActive === true && typeof tech.technicianId === 'string' && tech.technicianId &&
      typeof tech.name === 'string' && tech.name.trim() && !seen.has(tech.technicianId) && seen.add(tech.technicianId));
    // The group response is already scoped by the member's saved permission.
    // Never invent a primary or show an unassigned name from an old roster.
    const configured = Array.isArray(cfg.primaryTechnicianIds)
      ? [...new Set(cfg.primaryTechnicianIds.filter(id=>typeof id==='string'&&id))] : null;
    const designated=configured ? (configured.length===1?configured[0]:'') :
      (typeof cfg.primaryTechnicianId==='string'?cfg.primaryTechnicianId:'');
    const permittedDesignated=configured?.filter(id=>seen.has(id)) ?? null;
    const explicitRequired=Boolean(configured?.length)&&cfg.requirePrimaryTechnician!==false;
    const primary=cfg.requirePrimaryTechnician!==false&&seen.has(designated)?designated:'';
    state.dateFilterPrimaryId=primary;
    state.dateFilterDesignatedId=designated;
    state.dateFilterDesignatedIds=permittedDesignated;
    state.dateFilterRequiredIds=explicitRequired?permittedDesignated:null;
    state.dateFilterDesignation=!configured&&cfg.requirePrimaryTechnician===false&&designated&&!seen.has(designated)&&
      typeof cfg.primaryTechnicianName==='string'&&cfg.primaryTechnicianName.trim()
      ? {technicianId:designated,name:cfg.primaryTechnicianName.trim().slice(0,120),displayOnly:true}:null;
    state.dateFilterAvailable = configured
      ? !explicitRequired || permittedDesignated.length>0
      : Boolean(primary) || cfg.requirePrimaryTechnician === false;
    state.dateFilterRoster = state.dateFilterAvailable ? roster : [];
    state.dateFilterLimit = Math.max(1, Math.min(10, Math.trunc(Number(cfg.maxPartySize) || 1)));
    if(state.dateFilterRosterKnown&&(previousPrimary!==primary||previousDesignated!==designated||previousMulti!==JSON.stringify([state.dateFilterDesignatedIds,state.dateFilterRequiredIds])||previousIds!==state.dateFilterRoster.map(tech=>tech.technicianId).join(','))){
      state.technicianLeaveMonth='';
      state.workingTechniciansByDate=null;
      state.workingTechnicianIdsByDate=null;
      state.selectableTechniciansByDate=null;
      state.bookableTechniciansByDate.clear();
    }
    state.dateFilterRosterKnown=true;
    restoreDateFilter(state.dateFilterSelected,seen);
  }

  function restoreDateFilter(ids,allowed) {
    const primary=state.dateFilterPrimaryId;
    const maxExtras=state.dateFilterLimit-(primary?1:0);
    const selection = [...ids].filter(id => allowed.has(id)&&id!==primary).slice(0,maxExtras);
    state.dateFilterSelected = state.dateFilterAvailable?new Set(selection):new Set();
  }

  // A fixed primary is always selected. A modern, scoped month projection
  // makes it an effective named selection even without optional coworkers.
  function selectedFilterIds() {
    return [...(state.dateFilterPrimaryId?[state.dateFilterPrimaryId]:[]),...state.dateFilterSelected];
  }
  function dateFilterWorkingIdMap() {
    // Required-primary deployments historically return an explicit empty
    // working-ID map (not just an absent map) while returning the narrower
    // scoped selectable IDs. Use that safe evidence when the entire working
    // projection is unavailable; a populated working map stays authoritative.
    const working=state.workingTechnicianIdsByDate;
    if((state.dateFilterPrimaryId||state.dateFilterRequiredIds?.length)&&(!working||Object.keys(working).length===0))
      return state.selectableTechniciansByDate || working;
    return working;
  }
  function namedFilterIds() {
    const primaryKnown=state.dateFilterPrimaryId&&state.technicianLeaveMonth===state.month&&dateFilterWorkingIdMap();
    return state.dateFilterSelected.size||primaryKnown?selectedFilterIds():[];
  }
  function visibleDateFilterRoster() {
    const primary=state.dateFilterPrimaryId;
    if (Array.isArray(state.dateFilterDesignatedIds) && !primary) {
      const designated = new Set(state.dateFilterDesignatedIds);
      const required = state.dateFilterRequiredIds;
      if (required?.length===0) return [];
      const current=state.technicianLeaveMonth===state.month&&dateFilterWorkingIdMap();
      const shared=new Set();
      if (required && current) for (const [date,ids] of Object.entries(current)) {
        if(!date.startsWith(state.month+'-')||(bookingBlockReason(date)&&!isRosterOnlyDate(date))||!Array.isArray(ids)||
           !required.some(id=>ids.includes(id))) continue;
        for(const id of ids)shared.add(id);
      }
      const roster=required?state.dateFilterRoster.filter(t=>designated.has(t.technicianId)||shared.has(t.technicianId)):state.dateFilterRoster;
      if(required&&current) {
        const visible=new Set(roster.map(t=>t.technicianId));
        state.dateFilterSelected=new Set([...state.dateFilterSelected].filter(id=>visible.has(id)));
      }
      return [...roster.filter(t=>designated.has(t.technicianId)),...roster.filter(t=>!designated.has(t.technicianId))];
    }
    if(!primary){
      const designated=state.dateFilterDesignatedId;
      return [...(state.dateFilterDesignation?[state.dateFilterDesignation]:[]),...state.dateFilterRoster.filter(t=>t.technicianId===designated),...state.dateFilterRoster.filter(t=>t.technicianId!==designated)];
    }
    const current=state.technicianLeaveMonth===state.month&&dateFilterWorkingIdMap();
    const shared=new Set();
    if(current)for(const [date,ids] of Object.entries(current)){
      if(!date.startsWith(state.month+'-')||(bookingBlockReason(date)&&!isRosterOnlyDate(date))||!Array.isArray(ids)||!ids.includes(primary))continue;
      for(const id of ids)shared.add(id);
    }
    // Wait for authorized working-day projection before displaying coworkers;
    // if it is unavailable the fixed primary remains visible.
    const roster=state.dateFilterRoster.filter(tech=>tech.technicianId===primary||shared.has(tech.technicianId));
    if(current)state.dateFilterSelected=new Set([...state.dateFilterSelected].filter(id=>shared.has(id)));
    return [...roster.filter(t=>t.technicianId===primary),...roster.filter(t=>t.technicianId!==primary)];
  }

  function renderDateStaffBenefitNote(choices) {
    const group = choices.querySelector('[data-date-staff-group="activity"]');
    // Older group bootstrap responses provide only the scalar designation.
    // Keep their flat checkbox track and place the explanation outside it.
    const legacy = !group && state.dateFilterAvailable && state.dateFilterDesignatedIds===null &&
      Boolean(state.dateFilterDesignatedId) && [...choices.querySelectorAll('input')].some(input=>
        input.dataset.primary==='true' && input.dataset.displayOnly!=='true');
    const labels = [['calendar','活動優惠'],['events','票券'],['points','集點權益']]
      .filter(([feature])=>window.BusinessContext?.allows?.(feature)===true)
      .map(([,label])=>label);
    const benefitNames = labels.length>1 ? labels.slice(0,-1).join('、')+'及'+labels.at(-1) : labels[0];
    // The note explains existing benefit eligibility; it does not change the
    // selected technicians or the member's optional-primary booking policy.
    const text = benefitNames ? '須預約活動專屬技師，才可使用'+benefitNames+'。' : '';
    const legacyNote = els.bookingDateLegacyBenefitNote;
    if (legacyNote) {
      const copy = legacy ? text : '';
      legacyNote.hidden = !copy;
      if (legacyNote.textContent!==copy) legacyNote.textContent=copy;
    }
    if (!group) return;
    let note = group.querySelector('.booking-date-technician-benefit-note');
    if (!text) { note?.remove(); return; }
    if (!note) {
      note = document.createElement('p');
      note.className = 'booking-date-technician-benefit-note';
      group.insertBefore(note, group.querySelector('.booking-date-technician-track'));
    }
    if (note.textContent!==text) note.textContent=text;
  }

  const dateStaffScrollEvent=track=>'onscrollend' in track?'scrollend':'scroll';

  // Native focus scrolls the checkbox, which can leave its name off-screen.
  // Keep the 2px outline and its 2px offset visible even with enlarged text.
  function revealDateStaffLabel(event) {
    const track=event.currentTarget,scrollEvent=dateStaffScrollEvent(track);
    const afterScroll=event.type===scrollEvent;
    const input=afterScroll?track.querySelector('input:focus'):event.target;
    if(input?.type!=='checkbox')return;
    const label=input.closest('label').getBoundingClientRect();
    const margin=4;
    if(!afterScroll && label.height+2*margin<=window.innerHeight){
      const top=label.top-margin, bottom=label.bottom+margin-window.innerHeight;
      if(top<0 || bottom>0){
        window.scrollBy({top:top<0?Math.floor(top):Math.ceil(bottom),behavior:'instant'});
      }
    }
    if(track.scrollWidth<=track.clientWidth)return;
    // A screen reader may center just the checkbox again after focus or Space.
    if(!afterScroll)track.addEventListener(scrollEvent,revealDateStaffLabel,{passive:true});
    const row=track.getBoundingClientRect();
    const padding=parseFloat(getComputedStyle(track).paddingInlineStart)||0;
    const left=label.left-row.left-padding, right=label.right-row.right+padding;
    if(left>=-1 && right<=1)return;
    // Correct once. Never chase our own scroll event, even on older browsers.
    if(afterScroll)track.removeEventListener(scrollEvent,revealDateStaffLabel);
    track.scrollLeft+=left < -1?left:right;
  }

  function renderDateFilter() {
    if (!els.bookingDateTechnicianFilter || !els.bookingDateTechnicianChoices) return;
    const roster=visibleDateFilterRoster();
    const shown = state.dateFilterAvailable && Boolean(roster.length);
    els.bookingDateTechnicianFilter.hidden = !shown;
    if (!shown) {
      els.bookingDateTechnicianChoices.replaceChildren();
      renderDateStaffBenefitNote(els.bookingDateTechnicianChoices);
      return;
    }
    const primary=state.dateFilterPrimaryId,designated=state.dateFilterDesignatedId;
    const choices=els.bookingDateTechnicianChoices;
    const grouped=Array.isArray(state.dateFilterDesignatedIds)&&state.dateFilterDesignatedIds.length>0;
    const isDesignated=id=>grouped?state.dateFilterDesignatedIds.includes(id):id===designated;
    const existing = [...choices.querySelectorAll('input')];
    const sameRoster = choices.dataset.activityGroups===String(grouped)&&existing.length === roster.length && existing.every((input,i) =>
      input.value === roster[i].technicianId && input.dataset.label === roster[i].name&&
      input.dataset.preferred===String(roster[i].preferred===true)&&
      input.dataset.primary===String(isDesignated(input.value))&&input.dataset.displayOnly===String(Boolean(roster[i].displayOnly)));
    if (!sameRoster) {
      choices.dataset.activityGroups=String(grouped);
      choices.classList.toggle('has-activity-groups',grouped);
      const makeLabel=tech=>{
        const label = document.createElement('label');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.value = tech.technicianId;
        input.dataset.label = tech.name;
        input.dataset.primary=String(isDesignated(input.value));
        input.dataset.preferred=String(tech.preferred===true);
        input.dataset.displayOnly=String(Boolean(tech.displayOnly));
        input.addEventListener('change', () => {
          if(input.dataset.displayOnly==='true'){input.checked=false;return;}
          if(input.value===state.dateFilterPrimaryId){input.checked=true;return;}
          if (!input.checked) state.dateFilterSelected.delete(input.value);
          else if (selectedFilterIds().length < state.dateFilterLimit) state.dateFilterSelected.add(input.value);
          renderCalendar();
        });
        const name = document.createElement('span');
        name.textContent = tech.name+(!grouped&&isDesignated(input.value)?'（活動專屬技師）':'')+(tech.displayOnly?'・目前未開放':tech.preferred===true?'・常約':'');
        label.append(input, name);
        return label;
      };
      if(grouped){
        const makeGroup=(kind,title,rows)=>{
          const section=document.createElement('section');
          section.className='booking-date-technician-group';
          section.dataset.dateStaffGroup=kind;
          section.setAttribute('aria-label',title);
          const heading=document.createElement('h4');
          heading.textContent=title;
          const track=document.createElement('div');
          track.className='booking-date-technician-track';
          if(window.CSS?.supports?.('selector(:focus-visible)')){
            track.addEventListener('focusin',event=>{
              if(event.target.matches(':focus-visible'))revealDateStaffLabel(event);
            });
          }else{
            track.addEventListener('keyup',event=>{
              if(event.key==='Tab')revealDateStaffLabel(event);
            });
          }
          // Manual input always takes priority, including the first wheel delta.
          const releaseLabel=()=>track.removeEventListener(dateStaffScrollEvent(track),revealDateStaffLabel);
          track.addEventListener('focusout',releaseLabel);
          track.addEventListener('pointerdown',releaseLabel,{passive:true});
          track.addEventListener('wheel',releaseLabel,{passive:true});
          track.addEventListener('keydown',event=>{
            if(event.key===' ')revealDateStaffLabel(event);
          });
          track.append(...rows.map(makeLabel));
          section.append(heading,track);
          return section;
        };
        const sections=[makeGroup('activity','活動專屬技師',roster.filter(t=>isDesignated(t.technicianId)))];
        const others=roster.filter(t=>!isDesignated(t.technicianId));
        if(others.length)sections.push(makeGroup('other','其他可預約技師',others));
        choices.replaceChildren(...sections);
      }else choices.replaceChildren(...roster.map(makeLabel));
    }
    renderDateStaffBenefitNote(choices);
    for (const input of els.bookingDateTechnicianChoices.querySelectorAll('input')) {
      const displayOnly=input.dataset.displayOnly==='true';
      input.checked = !displayOnly&&(input.value===primary||state.dateFilterSelected.has(input.value));
      input.disabled = displayOnly||input.value===primary||!input.checked && selectedFilterIds().length >= state.dateFilterLimit;
    }
    els.bookingDateTechnicianLimit.textContent = `已選 ${selectedFilterIds().length} / ${state.dateFilterLimit} 位；${primary?'活動專屬技師固定勾選，':grouped&&state.dateFilterRequiredIds?.length?'首位須選任一活動專屬技師，':''}只篩選同日上班，不代表有空位。`;
    els.bookingDateTechnicianClear.disabled = state.dateFilterSelected.size === 0;
  }

  function dateMatchesTechnicians(date) {
    const ids=selectedFilterIds();
    const required=state.dateFilterRequiredIds;
    if (required?.length===0) return false;
    if (required && !state.dateFilterPrimaryId) {
      // Default is one permitted activity-exclusive technician, not every
      // configured technician nor the legacy first ID. Explicit checked staff
      // continue to require simultaneous working days.
      const map=state.technicianLeaveMonth===state.month&&dateFilterWorkingIdMap();
      if(!map) return ids.length===0;
      const working=map[date];
      return Array.isArray(working)&&required.some(id=>working.includes(id))&&ids.every(id=>working.includes(id));
    }
    if (!ids.length) return true;
    if (state.technicianLeaveMonth !== state.month || !dateFilterWorkingIdMap()) {
      // For an implicit primary alone, the existing closure calculation is
      // authoritative while the monthly roster is loading/legacy. Do not
      // suppress the first date render and block the existing roster request.
      return Boolean(state.dateFilterPrimaryId)&&!state.dateFilterSelected.size;
    }
    const working = dateFilterWorkingIdMap()[date];
    return Array.isArray(working) && ids.every(id => working.includes(id));
  }

  function renderCalendar() {
    if (typeof document === 'undefined' || !els.calendarGrid) return;
    scheduleGraceRepaint();
    const restoreCalendar = renderPendingBookingGate();
    renderDateFilter();
    updateDayAction();
    const restricted=reservationRestricted();
    if(els.bookingDateListTitle)els.bookingDateListTitle.textContent=restricted?'我的預約紀錄':'可預約日期';
    if (state.pendingBookingGate?.blocked) {
      els.calendarGrid.replaceChildren();
      return;
    }
    const [year, month] = state.month.split('-').map(Number);
    const dayCount = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const confirmed = state.confirmedMonths.has(state.month);
    const failed = state.monthErrors.has(state.month);
    const waitingForLeave = state.monthsWaitingForTechnicianLeave.has(state.month);
    const cards = [];
    const active = document.activeElement;
    const focusedDate = active && els.calendarGrid.contains(active) ? active.dataset.date : '';

    els.calendarMonthLabel.textContent = `${year} 年 ${month} 月`;
    if (els.previousMonthButton) els.previousMonthButton.hidden = !state.confirmedMonths.size || state.month <= state.minimumDate.slice(0, 7);
    if (els.nextMonthButton) els.nextMonthButton.hidden = !state.confirmedMonths.size || Boolean(state.maximumDate && state.month >= state.maximumDate.slice(0, 7));
    if (restricted) {
      // Only already-authenticated record dates; never show a free booking date.
      for (let day=1;day<=dayCount;day+=1) {
        const date=`${state.month}-${String(day).padStart(2,'0')}`;
        if(memberIntervals(date).length)cards.push(dateCard(date));
      }
    } else if (confirmed && !waitingForLeave) {
      for (let day = 1; day <= dayCount; day += 1) {
        const date = `${state.month}-${String(day).padStart(2,'0')}`;
        if (!dateMatchesTechnicians(date)) continue;
        if (!bookingBlockReason(date) || isRosterOnlyDate(date)) cards.push(dateCard(date));
      }
    }
    els.calendarGrid.replaceChildren(...cards);
    renderTechnicianLeaveStatus();
    const openCards = cards.filter(card => card.dataset.rosterOnly !== 'true').length;
    if (els.bookingDateCount) {
      els.bookingDateCount.hidden = !confirmed || restricted;
      els.bookingDateCount.textContent = confirmed ? String(openCards) : '';
    }
    if (els.bookingDateListStatus) {
      els.bookingDateListStatus.textContent = restricted ? (failed ? '目前無法讀取預約紀錄，請再試一次。' : cards.length ? '可查看既有預約紀錄。' : confirmed ? '本月沒有預約紀錄。' : '正在讀取預約紀錄…') : failed ? '目前無法取得可預約日期，請再試一次。'
        : !confirmed ? '正在載入可預約日期…'
        : waitingForLeave ? '本月技師休假尚未確認，暫未開放線上預約。'
        : state.dateFilterSelected.size && (state.technicianLeaveMonth !== state.month || !dateFilterWorkingIdMap())
          ? (state.technicianLeaveErrorMonth === state.month || state.technicianLeaveUnsupportedMonth === state.month || state.technicianLeaveMonth === state.month ? '目前無法確認技師上班日期，請清除篩選或重新載入。' : '正在確認技師上班日期…')
        : (state.dateFilterSelected.size || state.memberTechnicianRestricted) && !cards.length ? '沒有符合的預約日期'
        : openCards ? '選好服務後，才會確認實際時段是否有空位。'
        : cards.length ? '有技師上班的日期會顯示，但目前沒有可線上預約的時段。' : '這個月沒有開放線上預約的日期。';
    }
    if (els.retryBookingDateListButton) els.retryBookingDateListButton.hidden = !failed;
    if (els.bookingDateListPhone) {
      const phone = safePhoneBookingNumber(state.phoneBookingNumber);
      els.bookingDateListPhone.hidden = restricted || !phone || state.minAdvanceDays === 0 || !confirmed;
      if (els.bookingDateListPhone.hidden) els.bookingDateListPhone.removeAttribute('href');
      else els.bookingDateListPhone.href = `tel:${phone.replace(/[ ()-]/g,'')}`;
    }
    if (restoreCalendar) els.calendarMonthLabel?.focus();
    if (focusedDate && /^\d{4}-\d{2}-\d{2}$/.test(focusedDate)) {
      (els.calendarGrid.querySelector(`[data-date="${focusedDate}"]`) || els.calendarMonthLabel)?.focus();
    }
  }

  function revalidateVisibleMonth(event) {
    // Preserve the already-authorized startup read; normal refresh/mutations
    // invalidate older requests before the existing debounced month repaint.
    if (currentStartupCalendar()) return;
    state.occupancyRequestSeq += 1;
    state.monthRequests.delete(`calendar:${state.month}`);
    state.monthRequests.delete(`technician-leave:${state.month}`);
    if (typeof event?.detail?.waitUntil === 'function' && (state.pendingBookingGate?.blocked || state.pendingBookingGate?.limit > 0)) {
      // The existing sync revision is not consumed until the authoritative cap
      // read succeeds. Failed/disconnected reads retry through existing sync.
      event.detail.waitUntil(loadMonthOccupancy());
    } else scheduleMonthOccupancyReload();
  }

  function syncMemberBookingTimes(bookings) {
    if (!Array.isArray(bookings)) return;
    const grouped = new Map();
    for (const booking of bookings) {
      if (!['pending', 'confirmed', 'no_show'].includes(booking?.status)
        || (booking.cancellationRequestedAt && !booking.cancellationReviewedAt)) continue;
      const date = String(booking.bookingDate || '').slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      const startTime = String(booking?.startTime || '').slice(0, 5);
      const endTime = String(booking?.endTime || '').slice(0, 5);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(startTime) || !/^\d{2}:\d{2}$/.test(endTime)) continue;
      const interval = {
        startTime, endTime, status: booking.status, noShowRestored:booking.noShowRestored===true,
        startAt: String(booking?.startAt || '').slice(0, 10) || date,
        endAt: String(booking?.endAt || '').slice(0, 10) || date,
      };
      const rows = grouped.get(date) || [];
      if (!rows.some((item) => item.startTime === startTime && item.endTime === endTime
        && item.startAt === interval.startAt && item.endAt === interval.endAt && item.status === interval.status)) rows.push(interval);
      grouped.set(date, rows);
    }
    state.memberBookedByDate = grouped;
    renderCalendar();
  }

  function isRosterOnlyDate(date) {
    return state.technicianLeaveMonth === date?.slice(0, 7)
      && state.workingTechniciansByDate?.has(date)
      && state.allTechnicianLeaveDates.has(date) && !state.primaryTechnicianLeaveDates.has(date)
      && !state.holidaysByDate.has(date) && date >= state.today && date >= state.minimumDate
      && (!state.maximumDate || date <= state.maximumDate);
  }

  function bookingBlockReason(date) {
    if(reservationRestricted())return '目前暫停線上預約，可查看既有預約紀錄。';
    if (!date) return '請先選擇日期';
    if (date < state.today) return '日期已過，無法預約';
    if (state.monthsWaitingForTechnicianLeave.has(date.slice(0, 7))) return '本月技師休假尚未確認，暫未開放線上預約。';
    const holidays = state.holidaysByDate.get(date) || [];
    if (holidays.length) return `休假日，無法預約：${holidays.map(item => item.title || '休假日').join('、')}`;
    if (state.primaryTechnicianLeaveDates.has(date)) return '活動專屬技師休假，無法線上預約。';
    if (state.allTechnicianLeaveDates.has(date)) return isRosterOnlyDate(date)
      ? '當天有技師上班，但沒有可線上預約的時段。' : '當天所有技師休假，無法預約。';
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
    if (state.allTechnicianLeaveDates.has(date)) return '當天所有技師休假，無法預約。';
    if (state.maximumDate && date > state.maximumDate) return '超過可預約範圍';
    return '';
  }

  function openDayModal(date, trigger, noShowHistoryOnly=false) {
    if (!els.bookingDayModal) return;
    closeAppointmentModal(false);
    if(state.historyDate!==date || !noShowHistoryOnly)state.linkedNoShowScrollFrame=null;
    state.historyDate = date;
    state.historyOnlyNoShow=noShowHistoryOnly;
    els.bookingDayModal.toggleAttribute('data-no-show-history-only',noShowHistoryOnly);
    state.lastDateTrigger = trigger || null;
    els.bookingDayTitle.textContent = `${formatDate(date)}｜${noShowHistoryOnly?'爽約紀錄':'當日紀錄'}`;
    // Open the prompt first, then let the (potentially expensive) record render update it.
    els.bookingDayModal.classList.remove('hidden');
    document.body.classList.add('booking-day-open');
    updateDayAction();
    window.dispatchEvent(new CustomEvent('booking:history-date-selected', { detail: { date,...(noShowHistoryOnly?{noShowHistoryOnly:true}:{}) } }));
    window.setTimeout(() => els.closeBookingDayButton?.focus(), 0);
  }

  function renderDayAvailability(date, reason) {
    if (!els.bookingDayAvailability || !els.bookingDayAvailabilityDetails) return;
    const hours = !reason ? (state.hoursByDate.get(date) || state.legacyHours) : null;
    const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
    const hasHours = validTime(hours?.startTime) && validTime(hours?.endTime);
    els.bookingDayAvailability.hidden = !hasHours;
    const labels = [];
    if (hasHours) {
      labels.push(`${hours.startTime}～${hours.endsNextDay === true ? '隔日 ' : ''}${hours.endTime}`);
      if (state.minAdvanceDays > 0) labels.push(`提前 ${state.minAdvanceDays} 天`);
      if (state.maxAdvanceDays > 0) labels.push(`可預約 ${state.maxAdvanceDays} 天內`);
      labels.push('實際時段依服務與空位為準');
    }
    els.bookingDayAvailabilityDetails.textContent = labels.join(' · ');
  }

  function updateDayAction() {
    const date = state.historyDate;
    const preview = els.bookingView?.hasAttribute?.('data-booking-date-preview') === true;
    const confirmed = Boolean(date && state.confirmedMonths.has(date.slice(0, 7)));
    const blocked = state.pendingBookingGate?.blocked === true;
    const reason = state.historyOnlyNoShow?'此日期已過，只能查閱爽約紀錄。':reservationRestricted() ? '目前暫停線上預約，可查看既有預約紀錄。' : blocked ? '待確認預約已達上限，暫時無法新增預約。'
      : bookingBlockReason(date) || (!confirmed ? '尚未確認此日期的開放狀態。' : '') || (!dateMatchesTechnicians(date) ? '此日不符合已選技師的上班日期。' : '');
    const holidays = state.holidaysByDate.get(date) || [];
    const isHoliday = holidays.length > 0;
    const phone = safePhoneBookingNumber(state.phoneBookingNumber);
    // Online lead-time rules do not block merchant-assisted phone enquiries.
    const phoneAllowed = Boolean(!state.historyOnlyNoShow && !reservationRestricted() && !blocked && phone && date && confirmed && reason && !phoneBookingBlockReason(date));
    // All dates outside online-booking range must hide online action.
    const phoneOnly = Boolean(phoneAllowed && reason && date < state.minimumDate);
    if (els.startDayBookingButton) {
      els.startDayBookingButton.disabled = Boolean(reason);
      els.startDayBookingButton.hidden = Boolean(reason);
    }
    renderDayAvailability(date, reason);
    if (els.bookingDayHint) {
      els.bookingDayHint.textContent = phoneOnly
        ? '此日期尚未開放線上預約，請致電店家洽詢。'
        : reason || (preview ? '可先開啟預約。預約資格與服務項目仍在準備中。' : '查看當天紀錄，或開始新的預約。');
    }
    if (els.bookingPhoneFallback) els.bookingPhoneFallback.hidden = Boolean(isHoliday || !phoneAllowed);
    if (phoneAllowed) {
      const dialLabel = `撥打店家電話：${window.BookingContactPhone?.format(phone) ?? phone}`;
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
      els.bookingDayOutOfRangeNotice.hidden = !showRangeNotice;
      els.bookingDayOutOfRangeNotice.textContent = showRangeNotice
        ? '此日期不在開放線上預約範圍，請選擇其他日期，或洽店家詢問。' : '';
    }
    if (els.bookingDayHolidayDetails) {
      els.bookingDayHolidayDetails.hidden = !holidays.length;
      els.bookingDayHolidayDetails.replaceChildren(...holidayDetails(holidays));
    }
  }

  function holidayNoticeText(holidays) {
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
    state.historyOnlyNoShow=false;
    state.linkedNoShowScrollDate='';
    state.linkedNoShowScrollFrame=null;
    els.bookingDayModal.removeAttribute('data-no-show-history-only');
    window.dispatchEvent(new Event('booking:history-closed'));
    document.body.classList.remove('booking-day-open');
    if (returnFocus) window.setTimeout(focusDateTrigger, 0);
  }

  function focusDateTrigger() {
    const date = state.historyDate || state.selectedDate;
    if (state.lastDateTrigger?.isConnected) {state.lastDateTrigger.focus();return;}
    const trigger = els.calendarGrid?.querySelector(`[data-date="${date}"]`) || document.querySelector(`#bookingNoShowHistory [data-no-show-date="${date}"]`);
    (trigger || (state.pendingBookingGate?.blocked ? els.bookingPendingLimitTitle : els.calendarMonthLabel))?.focus();
  }

  function resetMemberHistory() {
    // Invalidate in-flight requests and discard the previous member's merchant notice.
    state.occupancyRequestSeq += 1;
    window.BookingSystem?.setBookingNotice?.('');
    state.startupCalendar = null;
    state.pendingBookingGate = null;
    state.pendingGateUnverified = false;
    state.monthRequests.clear();
    state.confirmedMonths.clear();
    state.monthErrors.clear();
    state.monthsWaitingForTechnicianLeave.clear();
    state.primaryTechnicianLeaveDates.clear();
    state.allTechnicianLeaveDates.clear();
    state.technicianLeaveMonth = '';
    state.technicianLeaveUnsupportedMonth = '';
    state.bookableTechniciansByDate.clear();
    state.workingTechniciansByDate = null;
    state.selectableTechniciansByDate = null;
    state.workingTechnicianIdsByDate = null;
    state.dateFilterRoster = [];
    state.dateFilterPrimaryId = '';
    state.dateFilterDesignatedId = '';
    state.dateFilterDesignatedIds = null;
    state.dateFilterRequiredIds = null;
    state.dateFilterDesignation = null;
    state.dateFilterRosterKnown = false;
    state.dateFilterSelected.clear();
    state.dateFilterAvailable = false;
    state.memberTechnicianRestricted = false;
    state.maxAdvanceMonths = null;
    state.hoursByDate.clear();
    state.legacyHours = null;
    state.technicianLeaveErrorMonth = '';
    state.month = (state.today || taipeiDate()).slice(0,7);
    cancelScheduledMonthReload();
    state.config = null;
    closeDayModal(false);
    closeAppointmentModal(false);
    state.historyDate = '';
    state.lastDateTrigger = null;
    state.services = [];
    if (els.bookingPhoneServiceReference) els.bookingPhoneServiceReference.hidden = true;
    els.bookingPhoneServiceList?.replaceChildren();
    state.linkedRecordOpened = false;
    state.linkedNoShowScrollDate = '';
    state.linkedNoShowScrollFrame=null;
    state.memberBookedByDate.clear();
    state.occupiedByDate.clear();
    state.holidaysByDate.clear();
    els.bookingList?.replaceChildren();
    renderCalendar();
  }

  function revealLinkedNoShowTarget() {
    if (!state.linkedNoShowScrollDate || !state.historyOnlyNoShow ||
      state.historyDate !== state.linkedNoShowScrollDate || els.bookingDayModal?.classList.contains('hidden')) return;
    const target = els.bookingList?.querySelector('.booking-detail-target');
    if (!target || target.dataset.bookingDate !== state.linkedNoShowScrollDate) return;
    if(typeof target.scrollIntoView!=='function')return;
    const date=state.linkedNoShowScrollDate;
    // Already-authorised rendered target: background browsers may delay a frame.
    target.scrollIntoView({block:'center'});
    state.linkedNoShowScrollDate='';
    const frame={date,target};state.linkedNoShowScrollFrame=frame;
    // Existing frame handles only a same-date replacement, never an outdated modal.
    window.requestAnimationFrame?.(()=>{
      if(state.linkedNoShowScrollFrame!==frame||!state.historyOnlyNoShow||state.historyDate!==date||els.bookingDayModal?.classList.contains('hidden'))return;
      state.linkedNoShowScrollFrame=null;
      const current=els.bookingList?.querySelector('.booking-detail-target');
      if(!current?.isConnected||current.dataset.bookingDate!==date||typeof current.scrollIntoView!=='function'){state.linkedNoShowScrollDate=date;return;}
      if(current!==target)current.scrollIntoView({block:'center'});
    });
  }

  function revealLinkedRecord(linkedNoShowDate) {
    if (state.linkedRecordOpened) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(linkedNoShowDate || '')) {
      state.linkedRecordOpened = true;
      state.linkedNoShowScrollDate = linkedNoShowDate;
      openDayModal(linkedNoShowDate, document.querySelector(`#bookingNoShowHistory [data-no-show-date="${linkedNoShowDate}"]`), true);
      return;
    }
    const target = document.querySelector('#bookingList .booking-detail-target, #bookingSnapshotHistory .booking-detail-target');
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
    if (!window.BookingSystem) return false;
    // Showing the page or changing month already satisfies any queued repaint.
    // A later data change still schedules a fresh request.
    cancelScheduledMonthReload();
    const sessionConfig = window.BookingSystem.getSession?.()?.config;
    const testSessionToken = window.TestModeClient && typeof window.TestModeClient.getSessionToken === 'function'
      ? window.TestModeClient.getSessionToken()
      : '';
    if (!testSessionToken && (!window.liff || typeof window.liff.isLoggedIn !== 'function' || !window.liff.isLoggedIn())) return false;
    const idToken = !testSessionToken && typeof window.liff?.getIDToken === 'function' ? window.liff.getIDToken() : '';
    if (!idToken && !testSessionToken) return false;

    const month = state.month;
    const requestSeq = ++state.occupancyRequestSeq;
    state.monthErrors.delete(month);
    renderCalendar();
    try {
      const reusableConfig = sessionConfig?.supabaseUrl && sessionConfig?.supabasePublishableKey ? sessionConfig : null;
      const config = reusableConfig || state.config || await window.BookingSystem.loadConfig();
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return false;
      state.config = config;
      const assertScope = window.BookingSystem.requestGuard?.(config);
      const result = await requestMonthOnce(config, idToken, testSessionToken, month);
      assertScope?.();
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return false;

      if (!Array.isArray(result.holidays)) throw new Error('BOOKING_DATES_UNAVAILABLE');
      const wasBlocked = state.pendingBookingGate?.blocked === true;
      if ((wasBlocked || state.pendingBookingGate?.limit > 0) && typeof result.pendingBookingGate?.blocked !== 'boolean')
        throw new Error('PENDING_BOOKING_LIMIT_UNAVAILABLE');
      setPendingBookingGate(result.pendingBookingGate);
      let rosterAlreadyLoaded=false;
      if(result.settings?.memberTechnicianRestricted===true && result.memberTechnicianRoster){
        applyMonthTechnicianRoster(result.memberTechnicianRoster,month);
        rosterAlreadyLoaded=true;
      } else if(result.settings?.memberTechnicianRestricted===true){
        // Older response lacks the paired projection. Do not retain names
        // from a previous unrestricted visit while its scoped read is made.
        state.technicianLeaveMonth='';
        state.workingTechniciansByDate=null;
        state.workingTechnicianIdsByDate=null;
        state.selectableTechniciansByDate=null;
        state.bookableTechniciansByDate.clear();
      }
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
      if ((state.maxAdvanceMonths == null || Object.hasOwn(result.settings || {},'maxAdvanceMonths')) && typeof result.latestBookingDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(result.latestBookingDate)) {
        state.maximumDate = result.latestBookingDate;
      } else if (state.maxAdvanceMonths == null && Object.hasOwn(result.settings || {}, 'maxAdvanceDays') && Number(result.settings.maxAdvanceDays) === 0) {
        state.maximumDate = '';
      }

      if (result.technicianLeaveMonthReady === false) state.monthsWaitingForTechnicianLeave.add(month);
      else state.monthsWaitingForTechnicianLeave.delete(month);
      clearMonthEntries(month);
      for (const date of state.hoursByDate.keys()) if (date.startsWith(month + '-')) state.hoursByDate.delete(date);
      for (const [date, hours] of Object.entries(result.hoursByDate || {})) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(month + '-') && hours)
          state.hoursByDate.set(date, hours);
      }
      state.legacyHours = result.settings?.legacyHours ?? null;
      for (const [set, dates] of [
        [state.primaryTechnicianLeaveDates, result.primaryTechnicianLeaveDates],
        [state.allTechnicianLeaveDates, result.allTechnicianLeaveDates],
      ]) {
        for (const date of set) if (date.startsWith(month + '-')) set.delete(date);
        for (const date of Array.isArray(dates) ? dates : []) {
          if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date.startsWith(month + '-')) set.add(date);
        }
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
              status: bookingTimeStatus(interval?.status) ? interval.status : '', noShowRestored:interval?.noShowRestored===true,
            })).filter((interval) => /^\d{2}:\d{2}$/.test(interval.startTime) && /^\d{2}:\d{2}$/.test(interval.endTime))
          : [];
        if (intervals.length) state.occupiedByDate.set(date, intervals);
      }
      for (const raw of Array.isArray(result.holidays) ? result.holidays : []) {
        addHolidayToMonth(month, raw);
      }
      if (state.selectedDate && (state.holidaysByDate.has(state.selectedDate) || state.primaryTechnicianLeaveDates.has(state.selectedDate) ||
          state.allTechnicianLeaveDates.has(state.selectedDate) || state.monthsWaitingForTechnicianLeave.has(state.selectedDate.slice(0, 7)))) {
        clearSelectedDate();
        closeAppointmentModal(false);
      }
      state.confirmedMonths.add(month);
      state.technicianLeaveUnsupportedMonth=result.technicianLeaveSupported===true?'':month;
      const bookingMonth = state.minimumDate.slice(0, 7);
      const afterBookingWindow = Boolean(state.maximumDate && month > state.maximumDate.slice(0, 7));
      const restoreBookingMonth = wasBlocked && (month < bookingMonth || afterBookingWindow);
      if (!state.pendingBookingGate?.blocked && (!state.maximumDate || state.maximumDate >= state.minimumDate) &&
          (restoreBookingMonth || (month < bookingMonth && (startup || state.confirmedMonths.size === 1)))) {
        state.month = state.minimumDate.slice(0, 7);
        if (startup) startup.month = state.month;
        renderCalendar();
        return await loadMonthOccupancy(startup);
      }
      renderCalendar();
      if (startup && currentStartupCalendar() === startup &&
        typeof result.today === 'string' && result.settings && Array.isArray(result.holidays)) {
        window.dispatchEvent(new Event('booking:dates-ready'));
      }
      const couldShowWorkingStaff = [...state.allTechnicianLeaveDates].some(date => date.startsWith(month + '-')
        && date >= state.today && date >= state.minimumDate && (!state.maximumDate || date <= state.maximumDate)
        && !state.holidaysByDate.has(date));
      if (rosterAlreadyLoaded) publishDatedTechnicians(els.bookingDate.value);
      if (!rosterAlreadyLoaded && result.technicianLeaveSupported === true && !state.pendingBookingGate?.blocked
          && !state.monthsWaitingForTechnicianLeave.has(month)
          && (els.calendarGrid.childElementCount || couldShowWorkingStaff || state.dateFilterSelected.size))
        void loadMonthTechnicianLeave(config, idToken, testSessionToken, month, requestSeq, assertScope);
      return true;
    } catch (_) {
      if (requestSeq !== state.occupancyRequestSeq || month !== state.month) return false;
      if (startup) startup.failed = true;
      state.confirmedMonths.delete(month);
      state.monthErrors.add(month);
      if (state.pendingBookingGate?.limit > 0) state.pendingGateUnverified = true;
      renderCalendar();
      return false;
    }
  }

  function publishDatedTechnicians(date) {
    if (!date) return;
    const month=date.slice(0,7);
    const loaded=state.technicianLeaveMonth===month;
    // Normalize the selection against the current map before publishing to
    // an open appointment, not just when the filter happens to repaint.
    if(loaded&&month===state.month)visibleDateFilterRoster();
    const technicianIds=loaded
      ? state.selectableTechniciansByDate?.[date] ?? (state.selectableTechniciansByDate ? [] : undefined)
      : state.technicianLeaveUnsupportedMonth===month ? undefined : null;
    // The primary-only default limits named choices, without changing the
    // existing merchant-controlled onsite option for additional participants.
    const named=loaded?namedFilterIds():state.dateFilterSelected.size?selectedFilterIds():[];
    const detail={date,technicianIds,...(named.length?{selectedTechnicianIds:named,
      ...(named.length===1&&named[0]===state.dateFilterDesignatedId?{primaryOnlyDefault:true}:{})}:{})};
    window.dispatchEvent(new CustomEvent('booking:date-technicians-updated',{detail}));
  }

  function applyMonthTechnicianRoster(result,month) {
    if (result.month !== month || !Array.isArray(result.technicianLeave)) throw new Error('TECHNICIAN_LEAVE_UNAVAILABLE');

    const safeName = (value) => typeof value === 'string'
      ? Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim()).slice(0, 120).join('')
      : '';
    const isNameMap = value => value && typeof value === 'object' && !Array.isArray(value);
    const entries = value => new Map(Object.entries(isNameMap(value) ? value : {}).flatMap(([date,names]) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !date.startsWith(month + '-') || !Array.isArray(names)) return [];
      const safe = [...new Set(names.map(safeName).filter(Boolean))];
      return safe.length ? [[date,safe]] : [];
    }));
    state.technicianLeaveMonth = month;
    state.bookableTechniciansByDate = entries(result.bookableTechniciansByDate);
    state.workingTechniciansByDate = isNameMap(result.workingTechniciansByDate) ? entries(result.workingTechniciansByDate) : null;
    state.selectableTechniciansByDate = result.selectableTechnicianIdsByDate ?? null;
    state.workingTechnicianIdsByDate = isNameMap(result.workingTechnicianIdsByDate) ? result.workingTechnicianIdsByDate : null;
    state.technicianLeaveErrorMonth = '';
  }

  async function loadMonthTechnicianLeave(config, idToken, testSessionToken, month, requestSeq, assertScope) {
    const current = () => requestSeq === state.occupancyRequestSeq && month === state.month;
    try {
      const result = await requestMonthOnce(config, idToken, testSessionToken, month, 'technician-leave');
      assertScope?.();
      if (!current()) return;
      applyMonthTechnicianRoster(result,month);
    } catch (_) {
      if (!current()) return;
      state.technicianLeaveMonth = '';
      state.bookableTechniciansByDate.clear();
      state.workingTechniciansByDate = null;
      state.selectableTechniciansByDate = null;
      state.workingTechnicianIdsByDate = null;
      state.technicianLeaveErrorMonth = month;
    }
    publishDatedTechnicians(els.bookingDate.value);
    const cards = [...els.calendarGrid.querySelectorAll('.booking-date-item')];
    const rosterOnlyDates = [...(state.workingTechniciansByDate?.keys() || [])].filter(isRosterOnlyDate);
    const displayed = new Set(cards.map(card => card.dataset.date));
    // Date-list changes (not ordinary badge refreshes) can add an informational
    // card without changing slot eligibility. Preserve focus on other updates.
    if (state.dateFilterPrimaryId || state.dateFilterRequiredIds || state.dateFilterSelected.size || rosterOnlyDates.some(date => !displayed.has(date)) ||
        cards.some(card => bookingBlockReason(card.dataset.date) && !isRosterOnlyDate(card.dataset.date))) renderCalendar();
    else for (const card of cards) updateTechnicianBadges(card);
    renderTechnicianLeaveStatus();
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

  function requestMonthOnce(config, idToken, testSessionToken, month, view = 'calendar') {
    const generation = window.BusinessContext?.generation || 0;
    const key = `${view}:${month}`;
    const existing = state.monthRequests.get(key);
    if (existing?.config === config && existing.idToken === idToken &&
      existing.testSessionToken === testSessionToken && existing.generation === generation) return existing.promise;
    const request = { config, idToken, testSessionToken, generation };
    request.promise = requestCalendar(config, idToken, month, view).finally(() => {
      if (state.monthRequests.get(key) === request) state.monthRequests.delete(key);
    });
    state.monthRequests.set(key, request);
    return request.promise;
  }

  async function requestCalendar(config, idToken, month, view) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 15000);
    try {
      const endpoint = `${String(config.supabaseUrl).replace(/\/$/, '')}/functions/v1/booking-calendar-api`;
      const body = { action: 'user.booking.calendar', idToken, month,
        ...(view === 'technician-leave' ? { view } : {}) };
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
    if (reservationRestricted() || state.pendingBookingGate?.blocked) return;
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
    publishDatedTechnicians(date);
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

  window.BookingCalendarPractice=Object.freeze({
    capture:()=>state.selectedDate||!els.appointmentPanel?.classList.contains('hidden')||!els.bookingDayModal?.classList.contains('hidden')?null:{month:state.month,historyDate:state.historyDate,filter:[...state.dateFilterSelected]},
    restore(draft,sameScope) {
      closeAppointmentModal(false);
      closeDayModal(false);
      closeHolidayNotice(false);
      clearSelectedDate();
      state.lastDateTrigger=null;
      state.returnToDayAfterAppointment=false;
      if (!sameScope || !draft) return;

      // The practice month can replace the only scoped roster. Never restore
      // cached eligibility or reselect technicians removed during practice.
      const previousMonth=state.month;
      const first=state.minimumDate.slice(0,7);
      const last=state.maximumDate?.slice(0,7);
      state.month=draft.month<first || (last && draft.month>last) ? first : draft.month;
      state.historyDate=draft.historyDate;
      restoreDateFilter(draft.filter,new Set(state.dateFilterRoster.map(t=>t.technicianId)));
      renderCalendar();
      if (!state.pendingBookingGate?.blocked && (previousMonth!==state.month ||
          (state.dateFilterSelected.size && state.technicianLeaveMonth!==state.month))) {
        void loadMonthOccupancy();
      }
    }
  });

  function spokenDate(date, weekday) {
    const label = formatDate(date);
    const suffix = `星期${weekday}`;
    return label.includes(suffix) ? label : `${label}，${suffix}`;
  }

  function formatDate(date) {
    if (window.BookingSystem?.formatDate) return window.BookingSystem.formatDate(date);
    const [year, month, day] = String(date).split('-');
    return `${year}/${month}/${day}`;
  }
})();
