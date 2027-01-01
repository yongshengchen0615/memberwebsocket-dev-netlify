(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  // This page supplies its own button; the shared theme script renders its state.
  byId('themeToggleButton')?.addEventListener('click', () => {
    const theme = window.LumenTheme;
    if (theme) theme.set(theme.get() === 'dark' ? 'light' : 'dark');
  });
  const pageUrl = new URL(location.href);
  const loginMarker = 'technician_line_reauth';
  const slugPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
  const liffPattern = /^\d{5,30}-[A-Za-z0-9_-]+$/;
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const applicationStates = {
    new: ['尚未申請', '請用本人 LINE 帳號送出申請。商家管理員會確認技師身分及排班權限。'],
    pending: ['待審核', '申請已送出。商家管理員核准後，即可在這裡設定工作時間與休假。'],
    approved: ['已核准', '可管理自己的排班，並查看分配給你的預約。'],
    rejected: ['未通過', '申請未通過。若需確認原因，請聯絡商家管理員。'],
    suspended: ['已停用', '目前無法調整排班。若需重新開通，請聯絡商家管理員。'],
  };

  function readBusiness(url) {
    const candidates = url.searchParams.getAll('business');
    for (const state of url.searchParams.getAll('liff.state')) {
      const question = state.indexOf('?');
      const encoded = question < 0 ? state.replace(/^\?/, '') : state.slice(question + 1);
      candidates.push(...new URLSearchParams(encoded).getAll('business'));
    }
    // The endpoint and invite can carry the same merchant, and LINE can
    // concatenate both query strings. Never select between different values.
    const unique = new Set(candidates);
    const selected = unique.size === 1 ? unique.values().next().value : '';
    return selected.length >= 3 && selected.length <= 40 && slugPattern.test(selected) ? selected : '';
  }

  const business = readBusiness(pageUrl);
  const loginStorage = 'technician_line_reauth:' + business;
  const status = byId('portalStatus');
  const refresh = byId('refreshPortal');
  const apply = byId('applyTechnician');
  const oaLink = byId('technicianOaLink');
  const chatChoice = byId('applicationChatChoice');
  const chatConsent = byId('applicationChatConsent');
  const chatDraft = byId('applicationChatDraft');
  let technicianOaId = '';
  const workForm = byId('workHoursForm');
  const earlyToggle = byId('earlyBookingEnabled');
  const earlyInput = byId('earlyBookingMinutes');
  const scheduleMinuteFields = [
    ['bookingBufferMinutes', byId('bookingBufferMinutes'), '預約緩衝時間', 120],
    ['maxEndOverrunMinutes', byId('maxEndOverrunMinutes'), '最多超過結束工作時間', 180],
  ];
  const leaveForm = byId('vacationForm');
  const leaveEdit = byId('vacationEdit');
  const leaveView = byId('vacationView');
  const selectedDates = new Map();
  const maxSelectedDates = 62;
  const tpeDay = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Taipei', year:'numeric', month:'2-digit', day:'2-digit'});
  const monthTitle = new Intl.DateTimeFormat('zh-Hant-TW', {timeZone:'UTC', year:'numeric', month:'long'});
  let editingLeave = false;
  let monthReady = false;
  let blockedDates = new Set();
  let fullDates = new Set();
  let config;
  let endpoint;
  let idToken = '';
  let idleSession=null,idleNeedsReturn=false,idleReturnPending=false,idleWasHidden=false,idleWasBlurred=false;
  let state = null;
  let busy = false;
  let epoch = 0, reentryGeneration = 0;
  let lifecycle = new AbortController();
  let unknownWrite = null;
  const bookingPanel = byId('bookingWorkspace');
  const bookingList = byId('bookingWorkspaceList');
  const bookingStatus = byId('bookingWorkspaceStatus');
  const bookingDialog = byId('bookingCompletionDialog');
  const bookingConfirm = byId('bookingCompletionSave');
  const bookingMore = byId('bookingMore');
  const bookingTabs = {confirmed:byId('bookingConfirmed'),cancelled:byId('bookingCancelled')};
  let selectedBookingStatus = '';
  let bookingCursor = null;
  let bookingSequence = 0;
  let bookingBusy = false;
  let agendaUncertain = false;
  let completion = null;
  const visibleBookings = new Map();
  const dayGrid = byId('bookingCalendarDates');
  const dayStatus = byId('bookingDayStatus');
  const dayList = byId('bookingDayList');
  const dayCopy = byId('bookingDayCopy');
  const dayRetry = byId('bookingDayRetry');
  const dayManual = byId('bookingDayManual');
  const dayManualText = byId('bookingDayManualText');
  const dayLabels = {pending:'待確認',confirmed:'已確認',cancelled:'已取消'};
  let agendaMonth = '';
  let agendaDay = '';
  let dayText = '';
  let dayReader = null;
  let monthReader = null;
  let bookedDates = new Set();
  const monthStatus = byId('bookingMonthStatus');

  function setStatus(text, error = false) {
    status.textContent = text;
    status.dataset.kind = error ? 'error' : '';
  }

  function setBusy(value) {
    busy = value;
    for (const control of document.querySelectorAll('form input, form button, #applyTechnician, #applicationChatConsent, #refreshPortal')) {
      control.disabled = value;
    }
    syncVacationControls();
    syncEarlyBookingControls();
    syncBookingButtons();
  }

  function asError(message, { code = '', denied = false, uncertain = false } = {}) {
    return Object.assign(new Error(message), { code, denied, uncertain });
  }

  async function loadConfig() {
    try {
      const response = await fetch('../config/config.json', {
        cache: 'no-store', signal: AbortSignal.timeout(10000), redirect: 'error',
      });
      if (!response.ok) throw Error();
      const json = await response.json();
      const candidate = new URL(json.supabaseFunctionUrl);
      const project = new URL(json.supabaseUrl);
      if (candidate.protocol !== 'https:' || !/^[a-z0-9]+\.supabase\.co$/.test(candidate.hostname) ||
          candidate.origin !== project.origin || candidate.username || candidate.password ||
          candidate.search || candidate.hash || candidate.pathname !== '/functions/v1/api' ||
          typeof json.supabasePublishableKey !== 'string' || !json.supabasePublishableKey)
        throw Error();
      candidate.pathname = '/functions/v1/tech-portal-api';
      return { config: json, endpoint: candidate.href };
    } catch {
      throw asError('無法載入商家入口設定，請重新開啟技師頁面。');
    }
  }

  async function request(action, details = {}, write = false, operationSignal) {
    let response;
    let parsed;
    const body = { ...details, action, business };
    const idle=idleSession;
    if (action !== 'technician.public') {
      if (!idToken) throw asError('請先使用 LINE 登入。', { denied: true });
      body.idToken = idToken;
      if(idle){const proof=details.portalIdle||idle.payload();if(!proof)throw asError('登入已閒置逾時。',{code:'PORTAL_IDLE_EXPIRED',denied:true});body.portalIdle=proof;}
    }
    // Bridge page lifecycle and timeout using native AbortController only.
    const controller = new AbortController();
    const pageSignal = lifecycle.signal;
    const timeout = AbortSignal.timeout(15000);
    const abort = event => controller.abort(event.target.reason);
    const signals = operationSignal ? [pageSignal, timeout, operationSignal] : [pageSignal, timeout];
    for (const signal of signals) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', abort, { once: true });
    }
    try {
      try {
        response = await fetch(endpoint, {
          method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', apikey: config.supabasePublishableKey },
          body: JSON.stringify(body),
        });
        try { parsed = await response.json(); }
        catch {
          if (response.ok) throw Error();
        }
      } catch {
        throw asError(write ? '暫時無法確認儲存結果。請先重新整理確認，不要重複送出。' :
          '暫時無法連線，請稍後重新整理。', { uncertain: write });
      }
      if (!response.ok || parsed?.ok !== true) {
        const code = String(parsed?.error?.code || '');
        const message = typeof parsed?.error?.message === 'string' ? parsed.error.message : '操作尚未完成。';
        if(['PORTAL_IDLE_EXPIRED','PORTAL_IDLE_REQUIRED'].includes(code)&&idle===idleSession){if(idle)idle.expire();else expireTechnicianIdle();}
        throw asError(message, {
          code, denied: response.status === 401 || (response.status === 403 && code !== 'FEATURE_DISABLED'),
          uncertain: write && (response.status >= 500 || response.ok),
        });
      }
      if(idle&&idle===idleSession&&body.portalIdle)idle.acknowledge(body.portalIdle.operation);
      return parsed.data;
    } finally {
      for (const signal of signals) signal.removeEventListener('abort', abort);
    }
  }

  function beginLineLogin(sdk, liffId) {
    const target = new URL(location.href);
    target.hash = '';
    target.search = '';
    target.searchParams.set('business', business);
    let nonce;
    try {
      nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
        byte.toString(16).padStart(2, '0')).join('');
      sessionStorage.setItem(loginStorage, JSON.stringify({
        nonce, business, liffId, pathname: target.pathname, issued: Date.now(),
      }));
    } catch {
      throw asError('此瀏覽器不提供安全的工作階段儲存，請改從 LINE 開啟技師入口。', { denied: true });
    }
    target.searchParams.set(loginMarker, nonce);
    sdk.login({ redirectUri: target.href });
  }

  function verifyCallback(liffId) {
    const current = new URL(location.href);
    const nonce = current.searchParams.get(loginMarker);
    if (nonce === null) return false;
    current.searchParams.delete(loginMarker);
    history.replaceState(null, '', current.pathname + current.search);
    try {
      const record = JSON.parse(sessionStorage.getItem(loginStorage) || 'null');
      sessionStorage.removeItem(loginStorage);
      const age = Date.now() - Number(record?.issued);
      if (/^[a-f0-9]{32}$/.test(nonce) && record?.nonce === nonce && record.business === business &&
          record.liffId === liffId && record.pathname === current.pathname && Number.isFinite(age) &&
          age >= 0 && age <= 300000) return true;
    } catch {}
    throw asError('無法確認這次 LINE 登入，請重新從商家入口開啟。', { denied: true });
  }

  async function signIn(liffId, stillCurrent) {
    const sdk = window.liff;
    if (!sdk?.init) throw asError('LINE 登入元件未載入，請重新開啟商家技師入口。');
    try { await sdk.init({ liffId }); }
    catch { throw asError('無法啟動此商家的 LINE 登入，請重新開啟技師入口。'); }
    if (!stillCurrent()) return '';
    if (!sdk.isInClient()) {
      if (!verifyCallback(liffId)) {
        if (sdk.isLoggedIn()) {
          sdk.logout();
          if (sdk.isLoggedIn())
            throw asError('無法清除上次 LINE 登入。請重新從商家 LINE 官方帳號開啟。', { denied: true });
        }
        beginLineLogin(sdk, liffId);
        return '';
      }
    }
    const token = sdk.isLoggedIn() ? sdk.getIDToken() : null;
    if (typeof token !== 'string' || !token.trim())
      throw asError('LINE 登入尚未完成，請重新開啟商家技師入口。', { denied: true });
    return token;
  }

  function todayTaipei() {
    const parts = Object.fromEntries(tpeDay.formatToParts().map(part => [part.type, part.value]));
    return parts.year + '-' + parts.month + '-' + parts.day;
  }

  const isoDay = date => date.toISOString().slice(0, 10);
  const dayUtc = day => new Date(day + 'T00:00:00Z');
  const shiftDate = (day, days) => isoDay(new Date(dayUtc(day).getTime() + days * 86_400_000));
  function monthAfter(month, step) {
    const value = dayUtc(month);
    value.setUTCMonth(value.getUTCMonth() + step);
    return isoDay(value);
  }

  function technicalLeaveLimit(today) {
    const original = shiftDate(today,730);
    const policy = state?.leavePolicy;
    return policy?.enabled === true && policy.latestDate > original ? policy.latestDate : original;
  }

  function shiftLabel(start, end) {
    const from = shortTime(start), to = shortTime(end);
    return from && to && from !== to ? from + '–' + (to < from ? '隔日 ' : '') + to : '';
  }

  function temporaryEdit(policy) {
    return policy?.temporaryEditOpen === true && Number.isSafeInteger(policy.temporaryEditVersion);
  }

  function renderLeavePolicy() {
    const policy = state?.leavePolicy;
    // The schedule editor can offer merchant defaults even when no shift has been assigned.
    const shift = policy && Object.hasOwn(policy, 'shift')
      ? shiftLabel(policy.shift?.startTime, policy.shift?.endTime)
      : shiftLabel(state?.schedule?.workStartTime, state?.schedule?.workEndTime);
    byId('shiftHours').textContent = shift ? '上班時段　' + shift + '（台灣時間）' : '尚未設定上班時段';
    const list = byId('vacationRules');
    list.replaceChildren();
    const add = text => {
      const li = document.createElement('li');
      li.textContent = text;
      list.append(li);
    };
    const status = byId('vacationPolicyStatus');
    const opens = policy?.nextOpening?.replace('T',' ');
    status.hidden = false;
    status.textContent = typeof policy?.editingOpen !== 'boolean' ? '無法確認排休設定，請重新整理。'
      : !policy.editingOpen ? '目前未開放排休。' + (opens ? '下次開放：' + opens + '（台灣時間）。' : '仍可查看已排休假。')
      : policy.enabled === false ? '商家未啟用額外排休限制。有預約的日期仍不可排休。'
      : policy.latestDate ? '可新增休假至 ' + policy.latestDate + '。' : '目前開放自行排休。有預約的日期不可排休。';
    if (policy && policy.enabled !== false) {
      if (!policy.editingOpen && policy.latestDate) add('可新增休假至 ' + policy.latestDate + '。');
      if (policy.restrictWindows && Array.isArray(policy.windows)) {
        for (const item of policy.windows) {
          if (item?.opensAt && item?.closesAt) add('自行排休時段（台灣時間） ' + item.opensAt.replace('T',' ') + ' 至 ' + item.closesAt.replace('T',' '));
        }
      }
      for (const rule of Array.isArray(policy.shiftQuotas) ? policy.shiftQuotas : []) {
        const time = shiftLabel(rule.startTime, rule.endTime);
        if (time && shift === time && Number.isInteger(rule.maxPeople)) add(time + ' 每日最多 ' + rule.maxPeople + ' 人休假');
      }
    }
    list.hidden = !list.childElementCount;
    const grant = byId('vacationGrant');
    grant.hidden = !temporaryEdit(policy);
    grant.textContent = grant.hidden ? '' : '已開放一次臨時改假，可調整管理端排定的休假。需符合排休規則，成功儲存一批異動後即收回。';
  }

  const vacationAt = day => state?.vacations?.find(v => v?.startDate <= day && day <= v.endDate);
  function managedVacation(vacation) {
    if (vacation?.source === 'admin') return temporaryEdit(state?.leavePolicy) ? '' : '管理端設定';
    if (vacation?.source === 'legacy' || vacation?.canRemove === false) return '舊休假・請由管理端處理';
    return '';
  }

  function canDraftLeave() {
    return !busy && !leaveStale && !unknownWrite && !agendaUncertain && canEdit(state) && state.leavePolicy?.editingOpen === true;
  }

  function syncVacationControls() {
    const canSelect = canDraftLeave();
    leaveEdit.disabled = leaveView.disabled = busy || !canEdit(state);
    leaveEdit.setAttribute('aria-pressed',String(editingLeave));
    leaveView.setAttribute('aria-pressed',String(!editingLeave));
    dayGrid.dataset.editing = String(editingLeave);
    byId('bookingDayDetail').hidden = editingLeave;
    leaveForm.hidden = !editingLeave;
    byId('vacationClearSelection').disabled = busy || !selectedDates.size;
    byId('saveVacation').disabled = !editingLeave || !canSelect || !monthReady || !selectedDates.size ||
      !/^[a-f0-9]{64}$/.test(state?.version || '');
    const adding = [...selectedDates.values()].filter(Boolean).length;
    byId('vacationSelection').textContent = selectedDates.size
      ? '待新增 ' + adding + ' 天，待取消 ' + (selectedDates.size - adding) + ' 天（含其他月份）'
      : '尚未選擇日期';
    if (editingLeave) {
      for (const button of dayGrid.querySelectorAll('button[data-vacation-date]')) {
        const locked = !canSelect || !monthReady || button.dataset.unavailable === 'true';
        if (button.disabled !== locked) button.disabled = locked;
      }
    }
  }

  function resetVacationDraft() {
    selectedDates.clear();
    editingLeave = false;
    byId('shiftHours').textContent = byId('vacationPolicyStatus').textContent = byId('vacationGrant').textContent = '';
    byId('vacationRules').replaceChildren();
    leaveForm.reset();
  }

  function syncEarlyBookingControls() {
    byId('earlyBookingMinutesRow').hidden = !earlyToggle.checked;
    earlyInput.disabled = busy || !earlyToggle.checked;
    earlyInput.required = earlyToggle.checked;
  }

  function resetPrivate() {
    stopLeaveWatch();
    state = null;
    chatConsent.checked = false;
    chatDraft.hidden = true;
    chatDraft.removeAttribute('href');
    byId('technicianName').textContent = '';
    byId('technicianAccount').hidden = true;
    byId('workHoursPanel').hidden = true;
    byId('vacationsPanel').hidden = true;
    workForm.reset();
    resetVacationDraft();
    clearBookingDay(true);
    clearBookings();
    bookingPanel.hidden = true;
  }

  function canReapply(data) {
    return data?.application?.status === 'suspended' && data.application.canReapply === true;
  }

  function canApply(data) {
    return data?.application === null || canReapply(data);
  }

  function canEdit(data) {
    return data?.application?.status === 'approved' &&
      data.application.linked === true && data.schedule != null && typeof data.schedule === 'object';
  }

  function render(data, { keepWorkDraft = false } = {}) {
    const person = data?.application;
    const current = person === null ? 'new' : person?.status;
    if (!Object.hasOwn(applicationStates, current)) {
      resetPrivate();
      throw asError('暫時無法確認技師資格，請重新整理。');
    }
    const [label, description] = applicationStates[current];
    state = data;
    byId('technicianAccount').hidden = false;
    byId('applicationBadge').textContent = label;
    byId('applicationBadge').dataset.status = current;
    const approved = canEdit(data);
    reconcileLeaveWatch();
    byId('applicationDescription').textContent = current === 'approved' && !approved
      ? '尚未分配技師資料，請聯絡商家管理員。完成分配後才能編輯工作時間及休假。'
      : canReapply(data)
        ? '商家的技師官方帳號已變更。請先加入新的官方帳號，再驗證並重新送審。'
        : description;
    byId('technicianName').hidden = !person?.displayName;
    byId('technicianName').textContent = person?.displayName || '';
    byId('applyActions').hidden = !canApply(data);
    chatChoice.hidden = !technicianOaId || !currentOneToOneChat();
    chatConsent.checked = false;
    if (current !== 'pending') {
      chatDraft.hidden = true;
      chatDraft.removeAttribute('href');
    }
    apply.textContent = canReapply(data) ? '重新驗證官方帳號並申請' : '送出技師資格申請';
    byId('workHoursPanel').hidden = !approved;
    byId('vacationsPanel').hidden = !approved;
    bookingPanel.hidden = !approved;
    if (!approved) {
      clearBookingDay(true);
      clearBookings();
      workForm.reset();
      resetVacationDraft();
      return;
    }
    if (!keepWorkDraft) {
      byId('workStartTime').value = shortTime(data.schedule?.workStartTime);
      byId('workEndTime').value = shortTime(data.schedule?.workEndTime);
      const earlyMinutes = Number(data.schedule?.earlyBookingMinutes || 0);
      earlyToggle.checked = Number.isSafeInteger(earlyMinutes) && earlyMinutes > 0 && earlyMinutes <= 180;
      earlyInput.value = earlyToggle.checked ? String(earlyMinutes) : '';
      for (const [key, input, , max] of scheduleMinuteFields) input.value = projectedScheduleMinutes(data.schedule, key, max);
    }
    syncEarlyBookingControls();
    renderLeavePolicy();
    if (agendaDay && !byId('bookingDayShift').hidden) renderDayShift(agendaDay);
    const firstMonth = !agendaMonth;
    if (firstMonth) agendaMonth = todayTaipei().slice(0,7)+'-01';
    const today = todayTaipei();
    const last = technicalLeaveLimit(today);
    for (const [day, desired] of selectedDates) {
      const vacation = vacationAt(day);
      if (day < today || (desired && (day > last || (data.leavePolicy?.latestDate && day > data.leavePolicy.latestDate))) ||
          managedVacation(vacation) || Boolean(vacation) === desired) selectedDates.delete(day);
    }
    paintBookingCalendar();
    if (firstMonth) void loadBookingMonth();
    setBusy(busy);
  }

  function syncBookingButtons() {
    for (const button of Object.values(bookingTabs)) button.disabled = busy || bookingBusy || agendaUncertain;
    for (const button of bookingList.querySelectorAll('button')) button.disabled = busy || bookingBusy || agendaUncertain;
    bookingMore.disabled = busy || bookingBusy || agendaUncertain;
    refresh.disabled = busy || bookingBusy;
    const confirmation = byId('bookingNoShowChecked');
    confirmation.disabled = bookingBusy || agendaUncertain;
    bookingConfirm.disabled = bookingBusy || agendaUncertain || !completion?.ready
      || (completion.kind === 'noShow' && !confirmation.checked);
    byId('bookingCompletionCancel').disabled = bookingBusy;
    if (pendingLeaveRevision !== null && !busy && !bookingBusy) queueMicrotask(drainLeaveRevision);
  }

  function paintBookingCalendar(focusDay = '') {
    const month = dayUtc(agendaMonth);
    const today = todayTaipei();
    const lastAllowed = technicalLeaveLimit(today);
    const dates = Array.from({length:month.getUTCDay()}, () => {
      const blank = document.createElement('span');
      blank.setAttribute('aria-hidden','true');
      return blank;
    });
    byId('bookingCalendarMonth').textContent = monthTitle.format(month);
    byId('bookingCalendarPrevious').setAttribute('aria-label',editingLeave ? '上一個月' : '預約日曆前一月');
    byId('bookingCalendarNext').setAttribute('aria-label',editingLeave ? '下一個月' : '預約日曆後一月');
    byId('bookingCalendarPrevious').disabled = agendaMonth <= '1900-01-01';
    byId('bookingCalendarNext').disabled = agendaMonth >= '9999-12-01';
    const last = new Date(month.getUTCFullYear(),month.getUTCMonth()+1,0).getDate();
    for (let n = 1; n <= last; n++) {
      const day = agendaMonth.slice(0,8) + String(n).padStart(2,'0');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.bookingDate = day;
      button.textContent = String(n);
      button.dataset.vacationDate = day;
      setBookingDateMarker(button,today,lastAllowed);
      if (day===today) button.setAttribute('aria-current','date');
      dates.push(button);
    }
    dayGrid.replaceChildren(...dates);
    syncVacationControls();
    if (focusDay) dayGrid.querySelector('[data-booking-date="' + focusDay + '"]')?.focus({preventScroll:true});
  }

  function setBookingDateMarker(button, today, last) {
    const day = button.dataset.bookingDate;
    const vacation = vacationAt(day);
    const managed = managedVacation(vacation);
    const change = selectedDates.get(day);
    const booked = bookedDates.has(day);
    // Shortening the calendar horizon cannot strand a previously saved, removable day.
    const beyond = !vacation && (day > last || (state?.leavePolicy?.latestDate && day > state.leavePolicy.latestDate));
    const conflict = !vacation && (booked || blockedDates.has(day) || fullDates.has(day));
    const reason = managed ? managed + '，不可移除' : beyond ? '超出可排休日期' :
      conflict ? (booked ? '有預約，不可排休' : blockedDates.has(day) ? '不可排休' : '本班休假已額滿') : '';
    button.toggleAttribute('data-booked',booked);
    button.dataset.saved = String(Boolean(vacation));
    button.dataset.managed = String(Boolean(managed));
    if (change !== undefined) button.dataset.change = change ? 'add' : 'remove';
    else delete button.dataset.change;
    button.dataset.unavailable = String(Boolean(reason) || day < today);
    const label = (editingLeave && reason) || (change === true ? '待新增休假' : change === false ? '待取消休假'
      : vacation ? '已儲存休假' : '');
    button.setAttribute('aria-label', day + (label ? '（' + label + '）' : '') + (booked && !editingLeave ? '，有預約' : ''));
    button.setAttribute('aria-pressed', String(editingLeave ? change ?? Boolean(vacation) : agendaDay===day));
    button.title = label || (booked ? '有預約' : '');
  }

  function updateMonthMarkers() {
    const today = todayTaipei(), last = technicalLeaveLimit(today);
    // Viewing needs only the changed markers. Leave mode also accounts for non-public blocks and quota.
    for (const button of dayGrid.querySelectorAll('[data-booking-date]')) {
      if (editingLeave || button.hasAttribute('data-booked') !== bookedDates.has(button.dataset.bookingDate) ||
          button.dataset.change !== undefined) setBookingDateMarker(button,today,last);
    }
    syncVacationControls();
  }

  function clearBookingMonth() {
    monthReader?.abort();
    monthReader = null;
    monthReady = false;
    bookedDates.clear();
    blockedDates.clear();
    fullDates.clear();
    updateMonthMarkers();
    monthStatus.textContent = '';
    byId('bookingMonthRetry').hidden = true;
  }

  async function loadBookingMonth() {
    clearBookingMonth();
    if (!canEdit(state) || !agendaMonth || agendaUncertain) return;
    const month = agendaMonth;
    const reader = new AbortController();
    monthReader = reader;
    monthStatus.textContent = '正在載入本月有預約的日期…';
    try {
      const data = await request('technician.booking.month',{month},false,reader.signal);
      if (monthReader !== reader || !canEdit(state) || agendaMonth !== month) return;
      const last = new Date(dayUtc(month).getUTCFullYear(),dayUtc(month).getUTCMonth()+1,0).getDate();
      const valid = new Set(Array.from({length:last},(_,index)=>month.slice(0,8)+String(index+1).padStart(2,'0')));
      const datesValid = value => Array.isArray(value) && value.length <= last && value.every(date=>valid.has(date));
      if (data?.month !== month || !datesValid(data.dates)) throw asError('本月預約日期資料不完整。');
      bookedDates = new Set(data.dates);
      if (!datesValid(data.blockedDates) || !datesValid(data.fullDates)) {
        updateMonthMarkers();
        throw asError('尚未取得排休名額。');
      }
      blockedDates = new Set(data.blockedDates);
      fullDates = new Set(data.fullDates);
      monthReady = true;
      let removed = false;
      for (const [date,add] of selectedDates) {
        if (add && (bookedDates.has(date) || blockedDates.has(date) || fullDates.has(date))) {
          selectedDates.delete(date);
          removed = true;
        }
      }
      updateMonthMarkers();
      monthStatus.textContent = removed ? '已移除無法排休的日期，請核對剩餘選擇。' : '';
    } catch (error) {
      if (monthReader !== reader) return;
      if (error.denied) { fail(error); return; }
      byId('bookingMonthRetry').hidden = false;
      monthStatus.textContent = '無法確認本月排休狀態，請重新讀取。仍可查看當日預約。';
    } finally {
      if (monthReader === reader) monthReader = null;
    }
  }

  function clearBookingDay(resetSelection = false) {
    dayReader?.abort();
    dayReader = null;
    dayText = '';
    dayCopy.hidden = true;
    dayCopy.disabled = false;
    dayRetry.hidden = true;
    dayManual.hidden = true;
    dayManualText.value = '';
    byId('bookingDayShift').hidden = true;
    byId('bookingDayShift').textContent = '';
    dayList.replaceChildren();
    if (resetSelection) {
      clearBookingMonth();
      agendaMonth = '';
      agendaDay = '';
      dayGrid.replaceChildren();
      dayStatus.textContent = '選擇日期查看當日預約（台灣時間）。';
    }
  }

  function agendaLine(value) {
    return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').trim();
  }

  function dayBookingContent(data, day) {
    const time = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/.test(value);
    if (data?.complete !== true || data.date !== day || !Array.isArray(data.bookings)) throw asError('當日預約資料不完整，請重試。');
    return data.bookings.map(row => {
      if (!row || !Object.hasOwn(dayLabels,row.status) || typeof row.bookingName !== 'string' ||
          !Array.isArray(row.assignments) || !row.assignments.length)
        throw asError('當日預約資料不完整，請重試。');
      const name = agendaLine(row.bookingName) || '會員';
      const details = [];
      const participants = [];
      for (const [index,a] of row.assignments.entries()) {
        if (!a || !time(a.startAt) || !time(a.endAt) || !Array.isArray(a.items) || a.items.some(x=>typeof x!=='string'))
          throw asError('當日預約資料不完整，請重試。');
        const items = a.items.map(agendaLine).filter(Boolean).join('、');
        details.push({startAt:a.startAt,endAt:a.endAt,items});
        participants.push({
          position:Number.isSafeInteger(a.position) && a.position > 0 ? a.position : index + 1,
          gender:a.gender,
          items:a.items.map(agendaLine).filter(Boolean).map(serviceTitle => ({serviceTitle})),
          missingItemsLabel:'未記錄',
          technicianName:typeof a.technicianName === 'string' && agendaLine(a.technicianName) || '未記錄',
        });
      }
      participants.sort((a,b) => a.position - b.position);
      const starts = row.assignments.reduce((start,a) => a.startAt < start ? a.startAt : start,row.assignments[0].startAt);
      const partySize = Number.isSafeInteger(row.partySize) && row.partySize >= participants.length
        ? row.partySize : participants.length;
      const clipboard = globalThis.BookingCopyText.formatClipboard({
        bookingDate:starts.slice(0,10),startTime:starts.slice(11,16),name,partySize,participants,
      },{includePhone:false});
      return {name,status:row.status,details,
        clipboard:row.status==='pending'?'【登記預約申請・待確認】\n'+clipboard:clipboard};
    });
  }

  function renderDayShift(day) {
    const shift = byId('bookingDayShift');
    shift.textContent = day + '　' + (vacationAt(day) ? '已排休' : byId('shiftHours').textContent);
    shift.hidden = false;
  }

  async function loadBookingDay(day, {focus = false} = {}) {
    if (!canEdit(state) || agendaUncertain || !day) return;
    clearBookingDay();
    agendaDay = day;
    if (focus) paintBookingCalendar(day);
    renderDayShift(day);
    const read = new AbortController();
    dayReader = read;
    dayStatus.textContent = day+'｜正在載入當日預約…';
    const entrance = window.BookingCopyText?.prepareFrontdesk?.(config,business);
    try {
      const data = await request('technician.booking.day',{date:day},false,read.signal);
      if (dayReader !== read || !canEdit(state)) return;
      const rows = dayBookingContent(data,day);
      if (!bookedDates.has(day) && rows.some(row => row.status !== 'cancelled')) {
        bookedDates.add(day);
        if (selectedDates.get(day)) {
          selectedDates.delete(day);
          paintBookingCalendar();
          monthStatus.textContent = '已移除有預約的休假選擇。';
        } else updateMonthMarkers();
      }
      const list = document.createDocumentFragment();
      for (const row of rows) {
        list.append(bookingCard(row.name,row.status,row.details));
      }
      dayList.replaceChildren(list);
      dayStatus.textContent = day+(rows.length ? '｜共 '+rows.length+' 筆預約。' : '｜沒有預約。');
      if (rows.length) {
        dayText = rows.map(row=>row.clipboard).join('\n\n');
        if (entrance) {
          await entrance;
          if (dayReader !== read || !canEdit(state)) return;
        }
        dayCopy.hidden = false;
      }
    } catch (error) {
      if (dayReader !== read) return;
      if (error.denied) { fail(error); return; }
      dayStatus.textContent = day+'｜'+(error.message || '無法載入完整當日預約，請重試。');
      dayRetry.hidden = false;
    }
  }

  function moveBookingCalendar(delta) {
    if (!canEdit(state) || agendaUncertain) return;
    clearBookingDay();
    agendaDay = '';
    agendaMonth = monthAfter(agendaMonth,delta);
    paintBookingCalendar();
    void loadBookingMonth();
    dayStatus.textContent = '選擇日期查看當日預約（台灣時間）。';
  }

  dayGrid.addEventListener('click',event=>{
    const button = event.target.closest('[data-booking-date]');
    if (!button || !dayGrid.contains(button) || button.disabled) return;
    if (!editingLeave) return void loadBookingDay(button.dataset.bookingDate,{focus:true});
    if (!canDraftLeave() || !monthReady || button.dataset.unavailable === 'true') return;
    const day = button.dataset.bookingDate;
    if (selectedDates.has(day)) selectedDates.delete(day);
    else if (selectedDates.size < maxSelectedDates) selectedDates.set(day, button.dataset.saved !== 'true');
    else { setStatus('每次最多儲存 ' + maxSelectedDates + ' 天，可先儲存這批日期。', true); return; }
    paintBookingCalendar(day);
  });
  byId('bookingCalendarPrevious').addEventListener('click',()=>moveBookingCalendar(-1));
  byId('bookingCalendarNext').addEventListener('click',()=>moveBookingCalendar(1));
  dayRetry.addEventListener('click',()=>void loadBookingDay(agendaDay));
  dayCopy.addEventListener('click',async()=>{
    if (!canEdit(state) || busy || bookingBusy || agendaUncertain || !dayText || dayCopy.hidden) return;
    const snapshot = dayReader;
    const plan = window.BookingCopyText?.prepareClipboard?.(dayText,config,business) ?? {text:dayText};
    if (plan.pending) {
      dayCopy.disabled = true;
      dayStatus.textContent = window.BookingCopyText.frontdeskChecking;
      await plan.pending;
      if (dayReader !== snapshot) return;
      dayCopy.disabled = false;
      dayStatus.textContent = window.BookingCopyText.frontdeskReady;
      return;
    }
    const {text} = plan;
    try {
      await navigator.clipboard.writeText(text);
      if (dayReader === snapshot) dayStatus.textContent = agendaDay+'｜已複製當日預約。';
    } catch {
      if (dayReader !== snapshot) return;
      dayStatus.textContent = agendaDay+'｜無法自動複製，請手動選取。';
      dayManualText.value = text;
      dayManual.hidden = false;
      dayManualText.focus();
      dayManualText.select();
    }
  });

  function clearBookings() {
    bookingSequence++;
    bookingBusy = false;
    agendaUncertain = false;
    selectedBookingStatus = '';
    bookingCursor = null;
    visibleBookings.clear();
    bookingList.replaceChildren();
    bookingStatus.textContent = '';
    byId('bookingCompletionItems').replaceChildren();
    byId('bookingCompletionSummary').textContent = '';
    byId('bookingCompletionError').textContent = '';
    for (const button of Object.values(bookingTabs)) button.setAttribute('aria-pressed','false');
    bookingMore.hidden = true;
    completion = null;
    if (bookingDialog.open) bookingDialog.close();
    syncBookingButtons();
  }

  function displayBookingTime(value) {
    return typeof value === 'string' ? value.replace('T',' ').slice(0,16) : '';
  }

  function bookingCard(name, status, assignments) {
    const card = document.createElement('li');
    card.className = 'booking-assignment';
    const heading = document.createElement('strong');
    const badge = document.createElement('span');
    badge.dataset.status = status;
    badge.className = 'booking-state';
    badge.textContent = '【' + dayLabels[status] + '】';
    heading.append(badge,document.createTextNode(name || '會員'));
    card.append(heading);
    for (const assignment of assignments) {
      const line = document.createElement('dl');
      const items = assignment.items;
      const timing = displayBookingTime(assignment.startAt) + ' 至 ' + displayBookingTime(assignment.endAt);
      for (const [key,value] of [['時間',timing],['項目',Array.isArray(items) ? items.join('、') : items]]) {
        const label = document.createElement('dt');
        label.textContent = key;
        const content = document.createElement('dd');
        content.textContent = value || '未記錄';
        line.append(label,content);
      }
      card.append(line);
    }
    return card;
  }

  function appendBooking(row) {
    const li = bookingCard(row.bookingName,selectedBookingStatus,Array.isArray(row.assignments) ? row.assignments : []);
    if (selectedBookingStatus === 'confirmed' && row.canComplete === true) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '確認完成服務';
      button.addEventListener('click', () => void previewCompletion(row,button));
      li.append(button);
    }
    if (selectedBookingStatus === 'confirmed' && row.canNoShow === true) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = '無故未到';
      button.addEventListener('click', () => openNoShow(row,button));
      li.append(button);
    }
    bookingList.append(li);
  }

  async function loadBookings(nextStatus, {append = false,fromReload = false} = {}) {
    if ((!fromReload && busy) || bookingBusy || agendaUncertain || !canEdit(state) || !Object.hasOwn(bookingTabs,nextStatus)) return;
    if (append && (!bookingCursor || selectedBookingStatus !== nextStatus)) return;
    selectedBookingStatus = nextStatus;
    for (const [key,button] of Object.entries(bookingTabs)) button.setAttribute('aria-pressed',String(key===nextStatus));
    if (!append) {
      visibleBookings.clear();
      bookingList.replaceChildren();
      bookingCursor = null;
      bookingMore.hidden = true;
    }
    const current = ++bookingSequence;
    bookingBusy = true;
    syncBookingButtons();
    bookingStatus.textContent = '正在載入預約…';
    try {
      const data = await request('technician.booking.list', {status:nextStatus,...(append?{cursor:bookingCursor}:{})});
      if (current !== bookingSequence) return;
      if (!Array.isArray(data?.bookings)) throw asError('預約清單格式不正確，請重試。');
      for (const row of data.bookings) {
        if (!row?.id || visibleBookings.has(row.id)) continue;
        visibleBookings.set(row.id,row);
        appendBooking(row);
      }
      bookingCursor = data.nextCursor || null;
      bookingMore.hidden = !bookingCursor;
      bookingStatus.textContent = visibleBookings.size ? '' :
        (nextStatus === 'confirmed' ? '沒有已確認的預約。' : '沒有已取消的預約。');
    } catch (error) {
      if (current !== bookingSequence) return;
      if (error.denied) { fail(error); return; }
      bookingStatus.textContent = error.message || '暫時無法載入預約，請再試一次。';
    } finally {
      if (current === bookingSequence) {
        bookingBusy = false;
        syncBookingButtons();
      }
    }
  }

  function setBookingDialogMode(noShow) {
    byId('bookingCompletionTitle').textContent = noShow ? '確認標記無故未到' : '確認完成服務';
    byId('bookingNoShowConfirmation').hidden = !noShow;
    byId('bookingNoShowChecked').checked = false;
    bookingConfirm.textContent = noShow ? '確認標記無故未到' : '確認完成並結算';
  }

  function openNoShow(row,button) {
    if (busy || bookingBusy || agendaUncertain || selectedBookingStatus !== 'confirmed' ||
      visibleBookings.get(row.id) !== row || row.canNoShow !== true) return;
    setBookingDialogMode(true);
    completion = {kind:'noShow',params:{bookingId:row.id,expectedUpdatedAt:row.updatedAt},button,ready:true};
    byId('bookingCompletionItems').replaceChildren();
    byId('bookingCompletionSummary').textContent =
      (row.bookingName || '會員')+'｜'+displayBookingTime(row.startAt)+' 至 '+displayBookingTime(row.endAt)+
      '。這不會核銷票券或扣點；若商家開啟爽約規則，會依規則計次。';
    byId('bookingCompletionError').textContent = '';
    bookingStatus.textContent = '';
    bookingDialog.showModal();
    syncBookingButtons();
  }

  async function previewCompletion(row,button) {
    if (busy || bookingBusy || agendaUncertain || selectedBookingStatus !== 'confirmed' ||
      visibleBookings.get(row.id) !== row || row.canComplete !== true) return;
    const current = ++bookingSequence;
    bookingBusy = true;
    syncBookingButtons();
    bookingStatus.textContent = '正在讀取服務結算明細…';
    const params = {bookingId:row.id,expectedUpdatedAt:row.updatedAt};
    try {
      const data = await request('technician.booking.preview',params);
      if (current !== bookingSequence) return;
      if (data?.bookingId !== row.id || !Array.isArray(data.items)) throw asError('無法確認服務明細。');
      setBookingDialogMode(false);
      completion = {kind:'completion',params,button,ready:data.items.length>0};
      byId('bookingCompletionSummary').textContent =
        '預約人數：'+data.people+' 位｜服務總金額（未扣優惠）：'+data.totalAmount+' 元｜待核銷優惠：'+data.pendingBenefits+' 筆';
      const items = data.items.map(item => {
        const li = document.createElement('li');
        li.textContent = '第 '+item.position+' 位：'+item.name+'，'+item.minutes+' 分鐘 × '+item.quantity+'，單價 '+item.price+' 元';
        return li;
      });
      byId('bookingCompletionItems').replaceChildren(...items);
      byId('bookingCompletionError').textContent = completion.ready ? '' : '無法取得服務明細，請由管理端處理。';
      bookingStatus.textContent = '';
      bookingDialog.showModal();
    } catch (error) {
      if (current !== bookingSequence) return;
      if (error.denied) { fail(error); return; }
      bookingStatus.textContent = error.message || '暫時無法預覽結算。';
    } finally {
      if (current === bookingSequence) {
        bookingBusy = false;
        syncBookingButtons();
      }
    }
  }

  async function completeService() {
    if (bookingBusy || busy || agendaUncertain || !completion?.ready || !bookingDialog.open) return;
    const noShow = completion.kind === 'noShow';
    if (noShow && !byId('bookingNoShowChecked').checked) return;
    const current = ++bookingSequence;
    bookingBusy = true;
    syncBookingButtons();
    byId('bookingCompletionError').textContent = noShow ? '正在標記無故未到…' : '正在確認完成並結算…';
    try {
      const result = await request(noShow ? 'technician.booking.no_show' : 'technician.booking.complete',completion.params,true);
      if (current !== bookingSequence) return;
      if ((noShow ? result?.noShow !== true : result?.completed !== true) || result.bookingId !== completion.params.bookingId)
        throw asError('暫時無法確認結果。請重新整理，不要重複送出。',{uncertain:true});
      bookingDialog.close();
      bookingBusy = false;
      if (agendaDay) void loadBookingDay(agendaDay);
      void loadBookingMonth();
      await loadBookings('confirmed');
      if (current+1 === bookingSequence) setStatus(noShow ? '已標記無故未到。' : '服務已完成並結算。');
    } catch (error) {
      if (current !== bookingSequence) return;
      if (error.denied) { fail(error); return; }
      completion.ready = false;
      agendaUncertain = error.uncertain === true;
      if (agendaUncertain) clearBookingMonth();
      if (agendaUncertain && agendaDay) {
        clearBookingDay();
        dayStatus.textContent = agendaDay+'｜預約結果待確認，請重新整理後再查看或複製。';
      }
      byId('bookingCompletionError').textContent = agendaUncertain
        ? '暫時無法確認結果。請關閉視窗後，按「重新整理」核對，不要重複送出。'
        : (error.message || '暫時無法更新預約，請重新載入預約清單。');
    } finally {
      if (current === bookingSequence) {
        bookingBusy = false;
        syncBookingButtons();
      }
    }
  }

  for (const [key,button] of Object.entries(bookingTabs))
    button.addEventListener('click', () => void loadBookings(key));
  bookingMore.addEventListener('click', () => void loadBookings(selectedBookingStatus,{append:true}));
  byId('bookingNoShowChecked').addEventListener('change',syncBookingButtons);
  bookingConfirm.addEventListener('click', () => void completeService());
  byId('bookingCompletionCancel').addEventListener('click', () => {
    if (!bookingBusy) bookingDialog.close();
  });
  bookingDialog.addEventListener('cancel', event => {
    if (bookingBusy) event.preventDefault();
  });
  bookingDialog.addEventListener('close', () => {
    const trigger = completion?.button;
    completion = null;
    setBookingDialogMode(false);
    byId('bookingCompletionItems').replaceChildren();
    byId('bookingCompletionSummary').textContent = '';
    byId('bookingCompletionError').textContent = '';
    syncBookingButtons();
    if (trigger?.isConnected && !trigger.disabled) trigger.focus();
  });

  function shortTime(value) {
    const part = typeof value === 'string' ? value.slice(0, 5) : '';
    return timePattern.test(part) ? part : '';
  }

  function projectedScheduleMinutes(schedule, key, max) {
    const value = schedule?.[key];
    return Number.isInteger(value) && value >= 0 && value <= max ? String(value) : '';
  }

  // A policy can become required after entry, before there is a local
  // idle watcher. Listen only while waiting for that fresh sign-in.
  const idleReturnEvents=['pointerdown','click','keydown'];
  function idleReturnGesture(event){
    if(event.type==='click'&&window.PointerEvent&&event.detail)return;
    if(event.isTrusted&&!document.hidden&&!event.repeat)resumeIdleWithoutSession(true);
  }
  function stopIdleReturn(){
    for(const type of idleReturnEvents)window.removeEventListener(type,idleReturnGesture,true);
    idleNeedsReturn=false;idleReturnPending=false;
  }
  function waitForIdleReturn(){
    idleNeedsReturn=true;idleWasHidden=document.hidden;
    for(const type of idleReturnEvents)window.addEventListener(type,idleReturnGesture,true);
  }
  function expireTechnicianIdle(){
    epoch++;lifecycle.abort();idToken='';unknownWrite=null;resetPrivate();setBusy(false);refresh.hidden=true;
    if(!idleSession)waitForIdleReturn();
    setStatus('已閒置下線，返回此頁時將自動重新登入。');
    // LIFF in-client sign-in is reinitialized only; never logout LINE itself.
    try{const sdk=window.liff;if(sdk&&!sdk.isInClient()&&sdk.isLoggedIn())sdk.logout();}catch{}
  }
  function resumeIdleWithoutSession(returning=false){
    if(!idleNeedsReturn)return;
    if(returning&&!document.hidden){idleReturnPending=true;idleWasBlurred=false;}
    if(idleReturnPending&&!idleWasBlurred&&!document.hidden&&navigator.onLine!==false)void start();
  }
  function fail(error) {
    if (error.denied) {
      // A separate month/day request can observe revocation before an
      // in-flight revision reload completes. Retire both generations.
      if (state?.leaveWatch === true && !lifecycle.signal.aborted) {
        epoch++;
        lifecycle.abort();
        setBusy(false);
      }
      idleSession?.stop();
      idToken = '';
      unknownWrite = null;
      resetPrivate();
    }
    setStatus(error.message || '目前無法完成操作。', true);
  }

  function hasWorkDraft() {
    return Boolean(idToken && canEdit(state) &&
      (byId('workStartTime').value !== shortTime(state.schedule?.workStartTime) ||
       byId('workEndTime').value !== shortTime(state.schedule?.workEndTime) ||
       scheduleMinuteFields.some(([key, input, , max]) => input.value !== projectedScheduleMinutes(state.schedule, key, max) || input.validity.badInput) ||
       (earlyToggle.checked ? (earlyInput.value === '' ? NaN : Number(earlyInput.value)) : 0) !== Number(state.schedule?.earlyBookingMinutes || 0)));
  }

  // Only an authenticated bootstrap can replace the policy. The stream is
  // an invalidation hint and never supplies settings, dates or permissions.
  const leaveSyncStatus = byId('vacationSyncStatus');
  const validRevision = value => Number.isSafeInteger(value) && value >= 0;
  let leaveConnection = null, leaveRetry = null, leaveFailures = 0;
  let pendingLeaveRevision = null, leaveStale = false;

  function showLeaveSync(message = '') {
    leaveSyncStatus.textContent = message;
    leaveSyncStatus.hidden = !message;
  }

  function stopLeaveWatch(suspend = false) {
    const link = leaveConnection;
    leaveConnection = null;
    link?.abort();
    if (leaveRetry !== null) window.clearTimeout(leaveRetry);
    leaveRetry = null;
    leaveFailures = 0;
    pendingLeaveRevision = null;
    if (!suspend) leaveStale = false;
    showLeaveSync(leaveStale ? '無法確認新的排休設定，請重新整理。' : '');
  }

  function watchEligible() {
    return idToken && canEdit(state) && state.leaveWatch === true && validRevision(state.leavePolicy?.revision)
      && !document.hidden && navigator.onLine !== false && business === readBusiness(new URL(location.href));
  }

  // Only an explicit idle error can put the page back into the existing
  // user-driven return flow. A malformed 401 is still an access denial.
  async function leaveDenialCode(reader) {
    const decoder = new TextDecoder('utf-8',{fatal:true});
    let bytes = 0, text = '';
    try {
      for (;;) {
        const {done,value} = await reader.read();
        if (done) return JSON.parse(text+decoder.decode())?.error?.code;
        bytes += value.length;
        if (bytes > 4096) return;
        text += decoder.decode(value,{stream:true});
      }
    } catch { /* The status alone is sufficient to revoke access. */ }
  }

  function revokeLeaveWatch(status, code) {
    if (status === 401 && (code === 'PORTAL_IDLE_REQUIRED' || code === 'PORTAL_IDLE_EXPIRED')) {
      if (idleSession) idleSession.expire();
      else expireTechnicianIdle();
      return;
    }
    // A bootstrap or save started before the denial must not restore this session.
    epoch++;
    lifecycle.abort();
    fail(asError('技師資格或登入狀態已變更，請重新登入。', {denied:true}));
    setBusy(false);
  }

  function drainLeaveRevision() {
    if (pendingLeaveRevision === null || busy || bookingBusy || bookingDialog.open ||
        agendaUncertain || unknownWrite || !watchEligible()) return;
    pendingLeaveRevision = null;
    void reload({background:true});
  }

  function acceptLeaveRevision(revision) {
    if (state.leavePolicy.revision === revision) return;
    pendingLeaveRevision = revision;
    leaveStale = true;
    syncVacationControls();
    showLeaveSync(unknownWrite || agendaUncertain ? '排休設定已變更，請先重新整理確認上一筆操作。' :
      '排休設定已變更，正在確認最新資料。');
    drainLeaveRevision();
  }

  function reconcileLeaveWatch() {
    if (!watchEligible()) { stopLeaveWatch(); return; }
    if (pendingLeaveRevision === state.leavePolicy.revision) pendingLeaveRevision = null;
    if (pendingLeaveRevision === null) {
      leaveStale = false;
      if (leaveFailures < 6) showLeaveSync();
    }
    if (!leaveConnection && leaveRetry === null && !leaveFailures) void openLeaveWatch();
  }

  async function openLeaveWatch() {
    if (!watchEligible() || leaveConnection) return;
    const proof = idleSession?.payload('check');
    if (idleSession && proof?.operation !== 'check') return;
    const link = new AbortController();
    leaveConnection = link;
    const current = () => leaveConnection === link && watchEligible();
    const timeout = AbortSignal.timeout(105000);
    const abort = () => link.abort();
    timeout.addEventListener('abort',abort,{once:true});
    const started = Date.now();
    let reader, received = false, normalEnd = false;
    const cancel = () => { void reader?.cancel().catch(()=>{}); };
    try {
      const response = await fetch(endpoint,{
        method:'POST', cache:'no-store', credentials:'omit', redirect:'error', signal:link.signal,
        headers:{'Content-Type':'application/json', apikey:config.supabasePublishableKey},
        body:JSON.stringify({action:'technician.leave.watch', business, idToken, ...(proof?{portalIdle:proof}:{})}),
      });
      if (!current() || !response.ok || !response.body ||
          !/^application\/x-ndjson(?:\s*;|$)/i.test(response.headers.get('Content-Type') || '')) {
        if (current() && (response.status === 401 || response.status === 403)) {
          let code;
          if (response.status === 401 && response.body &&
              /^application\/json(?:\s*;|$)/i.test(response.headers.get('Content-Type') || '')) {
            reader = response.body.getReader();
            link.signal.addEventListener('abort',cancel,{once:true});
            code = await leaveDenialCode(reader);
          }
          if (current()) revokeLeaveWatch(response.status,code);
        }
        if (!reader) await response.body?.cancel();
        return;
      }
      reader = response.body.getReader();
      link.signal.addEventListener('abort',cancel,{once:true});
      const decoder = new TextDecoder('utf-8',{fatal:true});
      let text = '';
      while (current() && !link.signal.aborted) {
        const {done,value} = await reader.read();
        if (!current() || link.signal.aborted) return;
        if (done) {
          normalEnd = received && !text && Date.now()-started >= 80000;
          return;
        }
        text += decoder.decode(value,{stream:true});
        let end;
        while ((end = text.indexOf('\n')) !== -1) {
          if (end > 256 || !current()) return;
          const frame = JSON.parse(text.slice(0,end));
          text = text.slice(end+1);
          if (frame?.type === 'revoked' && [401,403].includes(frame.status)) {
            revokeLeaveWatch(frame.status,frame.code);
            return;
          }
          if (frame?.type !== 'revision' || !validRevision(frame.revision)) return;
          received = true;
          if (!leaveStale) showLeaveSync();
          acceptLeaveRevision(frame.revision);
        }
        if (text.length > 256) return;
      }
    } catch { /* Transport errors are recoverable, never an empty policy. */ }
    finally {
      timeout.removeEventListener('abort',abort);
      link.signal.removeEventListener('abort',cancel);
      cancel();
      reader?.releaseLock();
      if (leaveConnection === link) {
        leaveConnection = null;
        if (normalEnd) {
          leaveFailures = 0;
          void openLeaveWatch();
        } else if (watchEligible()) {
          if (++leaveFailures < 6) {
            // timer-policy: recovery; reason=bounded reconnect after an interrupted private leave stream; cleanup=stopLeaveWatch on hide, offline, pagehide or revocation; test=tests/integration/portal_idle_technician_ui.cjs
            leaveRetry = window.setTimeout(() => {
              leaveRetry = null;
              void openLeaveWatch();
            }, 1000 * 2 ** (leaveFailures - 1));
          } else showLeaveSync('排休設定自動更新已暫停，請重新整理。');
        }
      }
    }
  }

  async function reload({ background = false } = {}) {
    if (!idToken || busy || bookingBusy) return;
    const marker = epoch, readGeneration = reentryGeneration;
    const previousVersion=state?.version;
    const workDraft=background && !unknownWrite && hasWorkDraft();
    const leaveDraft=background && !unknownWrite && selectedDates.size>0;
    setBusy(true);
    if (agendaDay) {
      clearBookingDay();
      dayStatus.textContent = agendaDay+'｜正在確認最新的技師資格…';
    }
    if (!background) setStatus('正在確認最新的技師資格與排班…');
    try {
      const data = await request('technician.bootstrap');
      if (epoch !== marker || readGeneration!==reentryGeneration) return;
      const refreshBookingMonth = Boolean(agendaMonth);
      const grantChanged=state?.leavePolicy?.temporaryEditVersion!==data.leavePolicy?.temporaryEditVersion;
      const draftChanged=(workDraft||leaveDraft)&&canEdit(data)&&(data.version!==previousVersion||grantChanged);
      // Never carry an unsaved schedule into a changed server version or
      // newly linked roster; unchanged authorized drafts stay untouched.
      if(draftChanged)resetVacationDraft();
      render(data,{keepWorkDraft:workDraft&&!draftChanged&&canEdit(data)});
      if (selectedBookingStatus && canEdit(state)) {
        const selected = selectedBookingStatus;
        clearBookings();
        void loadBookings(selected, {fromReload:true});
      }
      if (refreshBookingMonth && canEdit(state)) void loadBookingMonth();
      if (agendaDay && canEdit(state)) void loadBookingDay(agendaDay);
      unknownWrite = null;
      if(draftChanged)setStatus('其他工作階段已更新排班，未儲存的內容未送出，請確認最新資料後再操作。',true);
      else if (!background || data.application?.status !== 'pending') setStatus('已更新技師資格與排班。');
      return true;
    } catch (error) {
      if (epoch === marker && readGeneration === reentryGeneration && !error.denied &&
          (background || leaveStale) && watchEligible()) {
        leaveStale = true;
        showLeaveSync('無法確認新的排休設定，請重新整理。');
        // Suspension stopped the old connection. Even if this bootstrap
        // failed, a new stream can reauthorize and signal the next change.
        if (!leaveConnection && leaveRetry === null && !leaveFailures) void openLeaveWatch();
      }
      if (epoch === marker && readGeneration===reentryGeneration && agendaDay && !error.denied && !dayReader) {
        dayStatus.textContent = agendaDay+'｜無法重新確認資格，請重試。';
        dayRetry.hidden = false;
      }
      if (epoch === marker && (error.denied || (!background&&readGeneration===reentryGeneration))) fail(error);
    } finally {
      if (epoch === marker){
        setBusy(false);
        // An allowed reply captured before a suspension is not fresh proof.
        // One foreground recheck follows it, never another overlapping read.
        if(readGeneration!==reentryGeneration)reconcileForeground();
      }
    }
  }

  function currentOneToOneChat() {
    try {
      const sdk = window.liff;
      return sdk?.isInClient?.() === true && sdk.getContext?.()?.type === 'utou';
    } catch {
      return false;
    }
  }

  function applicationReceiptText(title) {
    const pageTitle = typeof title === 'string' ? Array.from(title
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, 60).join('') : '';
    return pageTitle
      ? `我已送出 ${pageTitle} 技師申請，請等候管理員審核。`
      : '我已送出技師申請，請等候管理員審核。';
  }

  function showApplicationChatDraft(message) {
    if (!technicianOaId) return;
    chatDraft.href = 'https://line.me/R/oaMessage/' + encodeURIComponent(technicianOaId) + '/?' +
      encodeURIComponent(message);
    chatDraft.hidden = false;
  }

  async function sendApplicationReceipt(stillCurrent,message) {
    // Like member registration, LIFF can send only to the current one-to-one
    // chat, not a configurable destination. Never include applicant details.
    try {
      const sdk = window.liff;
      if (!technicianOaId || !currentOneToOneChat() || typeof sdk.sendMessages !== 'function') return 'unavailable';
      const context = sdk.getContext?.();
      if (context?.type !== 'utou' || !Array.isArray(context.scope) || !context.scope.includes('chat_message.write'))
        return 'unavailable';
      const permission = await sdk.permission?.query?.('chat_message.write');
      if (permission?.state !== 'granted') return 'unavailable';
      if (!stillCurrent()) return 'stale';
      if (!currentOneToOneChat()) return 'unavailable';
      await sdk.sendMessages([{ type: 'text', text: message }]);
      return 'sent';
    } catch {
      // A provider refusal or lost response never authorizes another send.
      return 'uncertain';
    }
  }

  async function mutate(action, details, success) {
    if (busy || !idToken || !state) return;
    if (action === 'technician.apply' ? !canApply(state) : !canEdit(state)) return;
    if (unknownWrite) {
      setStatus('前一筆操作的結果尚未確認，請先重新整理，再決定是否送出。', true);
      return;
    }
    const sendApplicationChat = action === 'technician.apply' && !chatChoice.hidden &&
      chatConsent.checked && currentOneToOneChat();
    if (action === 'technician.apply') chatConsent.checked = false;
    const marker = epoch;
    setBusy(true);
    setStatus(action === 'technician.apply' ? '正在送出技師資格申請…' : '正在儲存…');
    let committed = false;
    try {
      const newest = await request(action, { ...details, requestId: crypto.randomUUID() }, true);
      committed = true;
      if (epoch !== marker) return;
      if (action === 'technician.schedule.save' &&
        ['earlyBookingMinutes', ...scheduleMinuteFields.map(([key]) => key)].some(key =>
          Object.hasOwn(details, key) && newest.schedule?.[key] !== details[key])) {
        throw asError('送出後未能確認新的預約時間設定。');
      }
      if (action === 'technician.vacation.save') {
        selectedDates.clear();
        leaveForm.reset();
      }
      render(newest, { keepWorkDraft: action === 'technician.vacation.save' });
      if (action === 'technician.schedule.save' || action === 'technician.vacation.save') void loadBookingMonth();
      setStatus(success);
      if (action === 'technician.apply' && newest?.applicationSubmitted === true && newest.application?.status === 'pending') {
        const message = applicationReceiptText(newest.applicationPageTitle);
        if (!sendApplicationChat) {
          showApplicationChatDraft(message);
          if (!technicianOaId) setStatus(success + ' 若要回覆商家，請手動開啟原本的技師官方帳號對話。');
          return;
        }
        const currentReceipt = () => epoch === marker && state === newest && status.textContent === success;
        void sendApplicationReceipt(currentReceipt,message).then(result => {
          if (!currentReceipt()) return;
          if (result === 'sent') setStatus(success + ' 已同步到 LINE 對話。');
          if (result === 'unavailable') {
            showApplicationChatDraft(message);
            setStatus(success + ' 此入口無法傳送 LINE 對話訊息；不必重新申請。');
          }
          if (result === 'uncertain') setStatus(success + ' 暫時無法確認 LINE 訊息是否送達；不必重新申請。');
        });
      }
    } catch (error) {
      if (epoch !== marker) return;
      if (error.denied) {
        fail(error);
      } else if (committed || error.uncertain) {
        unknownWrite = { action };
        setStatus(committed ? '已送出，但尚未讀回最新資料。請先重新整理確認。' :
          '暫時無法確認結果。請先重新整理，不要重複送出。', true);
      } else {
        fail(error);
      }
    } finally {
      if (epoch === marker) setBusy(false);
    }
  }

  async function start() {
    idleSession?.stop();idleSession=null;stopIdleReturn();idleWasHidden=false;idleWasBlurred=false;
    const marker = ++epoch;
    lifecycle.abort();
    lifecycle = new AbortController();
    idToken = '';
    unknownWrite = null;
    resetPrivate();
    refresh.hidden = true;
    technicianOaId = '';
    byId('applicationChatOaId').textContent = '';
    oaLink.hidden = true;
    oaLink.removeAttribute('href');
    setBusy(true);
    setStatus('正在確認商家入口…');
    try {
      if (!business || business !== readBusiness(new URL(location.href))) throw asError('找不到有效的商家入口。請從商家的 LINE 官方帳號開啟技師連結。');
      const settings = await loadConfig();
      if (epoch !== marker) return;
      ({ config, endpoint } = settings);
      const merchant = await request('technician.public');
      if (epoch !== marker) return;
      if (!merchant?.enabled || merchant.business !== business || !liffPattern.test(merchant.liffId || ''))
        throw asError('無法確認這個商家的技師入口，請從商家 LINE 官方帳號重新開啟。');
      byId('businessName').textContent = merchant.name || '技師工作台';
      const oaId = String(merchant.oaId || '');
      if (/^@[A-Za-z0-9._-]{3,40}$/.test(oaId)) {
        technicianOaId = oaId;
        byId('applicationChatOaId').textContent = oaId;
        oaLink.href = 'https://line.me/R/ti/p/' + encodeURIComponent(oaId);
        oaLink.hidden = false;
      }
      setStatus('正在驗證 LINE 身分…');
      let restore='missing',idleVerified=false;
      if(merchant.portalIdleMinutes!=null){
        if(!window.PortalBrowserIdle)throw asError('無法確認閒置設定，請重新開啟入口。');
        idleSession=window.PortalBrowserIdle.create({scope:config.supabaseUrl+':'+business+':technician:'+merchant.liffId,minutes:merchant.portalIdleMinutes,
          onExpire:expireTechnicianIdle,onReturn:()=>void start(),onActivity:async portalIdle=>{
            if(!idleVerified)return false;
            try{return (await request('technician.idle',{portalIdle})).active===true;}catch(error){if(error.denied&&idToken)fail(error);return false;}
          }});
        restore=idleSession.restore();
      }
      const verified = await signIn(merchant.liffId, () => epoch === marker);
      if (epoch !== marker || !verified) return;
      idToken = verified;
      if(idleSession&&restore!=='ready')idleSession.begin();
      idleSession?.watch();
      refresh.hidden = false;
      // Claim the restored key using a fresh provider-verified login. SQL
      // does not renew same-actor begin; only its narrow identity conflict
      // permits one rotation to a different key.
      const idle=idleSession;
      const restored=restore==='ready'?idle?.payload('begin'):null;
      let data;
      try{
        data=await request('technician.bootstrap',restored?{portalIdle:restored}:{});
      }catch(error){
        if(epoch!==marker||idle!==idleSession)return;
        if(error.code!=='IDLE_IDENTITY_CHANGED'||!restored||!idle.rotate(restored.key))throw error;
        data=await request('technician.bootstrap');
      }
      if (epoch !== marker) return;
      if(idle&&!idle.payload())return;
      idleVerified=true;
      render(data);
      setStatus('已完成 LINE 身分驗證。');
    } catch (error) {
      if (epoch === marker) fail(error);
    } finally {
      if (epoch === marker) setBusy(false);
    }
  }

  refresh.addEventListener('click', () => {
    if (busy || bookingBusy) return;
    const workChanged = hasWorkDraft();
    const leaveNotSaved = selectedDates.size > 0;
    const resolvingUnknownWrite = Boolean(unknownWrite);
    if (!resolvingUnknownWrite && (workChanged || leaveNotSaved) &&
        !window.confirm('重新整理會捨棄未儲存的工作時間與休假表單。確定繼續？')) return;
    if (leaveRetry === null) leaveFailures = 0;
    if (idToken) void reload().then(updated => {
      if (updated !== true || !canEdit(state)) return;
      if (!resolvingUnknownWrite) selectedDates.clear();
      if (!selectedDates.size) leaveForm.reset();
      paintBookingCalendar();
    });
    else void start();
  });
  apply.addEventListener('click', () => void mutate('technician.apply', {}, '已送出資格申請，請等候管理員審核。'));
  earlyToggle.addEventListener('change', syncEarlyBookingControls);
  workForm.addEventListener('submit', event => {
    event.preventDefault();
    const workStartTime = byId('workStartTime').value;
    const workEndTime = byId('workEndTime').value;
    if (!timePattern.test(workStartTime) || !timePattern.test(workEndTime) || workStartTime === workEndTime) {
      setStatus('請填寫不同的開始與結束時間。', true);
      return;
    }
    const earlyBookingMinutes = earlyToggle.checked ? Number(earlyInput.value) : 0;
    if (earlyToggle.checked && (!Number.isInteger(earlyBookingMinutes) || earlyBookingMinutes < 1 || earlyBookingMinutes > 180)) {
      setStatus('請填寫 1 至 180 的整數分鐘。', true);
      return;
    }
    const earlyField = Object.hasOwn(state?.schedule || {}, 'earlyBookingMinutes') || earlyToggle.checked || earlyInput.value
      ? { earlyBookingMinutes } : {};
    const minuteFields = {};
    for (const [key, input, label, max] of scheduleMinuteFields) {
      if (!Object.hasOwn(state?.schedule || {}, key) && input.value === '' && !input.validity.badInput) continue;
      if (!/^\d{1,3}$/.test(input.value) || Number(input.value) > max) {
        setStatus(label + '必須介於 0–' + max + ' 的整數分鐘。', true);
        input.focus();
        return;
      }
      minuteFields[key] = Number(input.value);
    }
    void mutate('technician.schedule.save', { workStartTime, workEndTime, ...earlyField, ...minuteFields, expectedVersion: state.version }, '工作時間已儲存。');
  });
  byId('bookingMonthRetry').addEventListener('click', () => void loadBookingMonth());
  for (const button of [leaveEdit, leaveView]) {
    button.addEventListener('click', () => {
      if (busy || !canEdit(state)) return;
      editingLeave = button === leaveEdit;
      paintBookingCalendar();
    });
  }
  byId('vacationClearSelection').addEventListener('click', () => {
    if (busy || unknownWrite || !canEdit(state)) return;
    selectedDates.clear();
    paintBookingCalendar();
  });
  leaveForm.addEventListener('submit', event => {
    event.preventDefault();
    if (byId('saveVacation').disabled) return;
    const changes = [...selectedDates].sort(([a], [b]) => a.localeCompare(b));
    const addDates = changes.filter(([, desired]) => desired).map(([day]) => day);
    const removeDates = changes.filter(([, desired]) => !desired).map(([day]) => day);
    const policy = state.leavePolicy;
    void mutate('technician.vacation.save', { addDates, removeDates, expectedVersion: state.version,
      ...(temporaryEdit(policy) ? {temporaryEditVersion:policy.temporaryEditVersion} : {}) },
      '已儲存 ' + changes.length + ' 天休假異動。');
  });
  const reconcileForeground=()=>{
    if(document.visibilityState!=='visible'||navigator.onLine===false||!idToken)return;
    // A booking list or save may still be in flight after a brief suspension.
    // Resume the stream even when reload must defer to that operation.
    if ((busy || bookingBusy) && watchEligible() && !leaveConnection && leaveRetry === null && !leaveFailures)
      void openLeaveWatch();
    // Even an approved technician with no open agenda can lose access while
    // suspended. Existing reload guards coalesce overlapping resume events.
    void reload({background:true});
  };
  document.addEventListener('visibilitychange',event=>{
    if(document.visibilityState==='hidden'){stopLeaveWatch(true);reentryGeneration++;idleWasHidden=true;idleReturnPending=false;}
    else {resumeIdleWithoutSession(idleWasHidden||event?.isTrusted);idleWasHidden=false;reconcileForeground();}
  });
  window.addEventListener('offline',()=>{stopLeaveWatch(true);reentryGeneration++;});
  window.addEventListener('popstate',()=>{
    if (readBusiness(new URL(location.href)) !== business) revokeLeaveWatch();
  });
  window.addEventListener('online',()=>{resumeIdleWithoutSession();reconcileForeground();});
  window.addEventListener('blur',()=>{idleWasBlurred=true;idleReturnPending=false;});
  window.addEventListener('focus',event=>{resumeIdleWithoutSession(idleWasBlurred||event?.isTrusted);idleWasBlurred=false;});
  window.addEventListener('pagehide', () => {
    idleSession?.stop();stopIdleReturn();
    epoch++;
    lifecycle.abort();
    idToken = '';
    unknownWrite = null;
    resetPrivate();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    // pagehide already stopped the session. A cached page can be restored
    // before connectivity or visibility, so keep the return until both.
    waitForIdleReturn();
    resumeIdleWithoutSession(true);
  });
  void start();
})();
