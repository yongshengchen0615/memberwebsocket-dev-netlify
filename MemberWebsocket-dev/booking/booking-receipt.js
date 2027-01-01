(() => {
  'use strict';

  const snapshotModeAllowed=()=>window.BookingAccessibility?.snapshotModeAllowed?.() ??
    ['points','events','calendar'].some(feature=>window.BusinessContext?.allows?.(feature)!==false);
  const defaultSubmitLabel = '上傳收據並送出審核';
  const state = {
    bookingReceiptReviewEnabled: true,
    decoratedDuringDatePreview: false,
    receiptsByBooking: new Map(),
    metadataByBooking: new Map(),
    accessible: false,
    snapshotReady: false,
    snapshotAuthorizing: false,
    location: null,
    requestId: '',
    prepared: null,
    uploaded: false,
    selectedBookingId: '',
    selectedExpectedUpdatedAt: '',
    selectedFile: null,
    photoCanSubmit: false,
    previewUrl: '',
    cameraStream: null,
    cameraReady: false,
    cameraGeneration: 0,
    opener: null,
    previousShellInert: null,
    photoGeneration: 0,
    ticketGeneration: 0,
    featureGeneration: 0,
    ticketsLoading: false,
    busy: false,
    practiceGeneration: 0,
    practiceSubmitted: false,
    validatePracticeTickets: null,
    listReads: new Map(),
    listGeneration: 0,
    listMemberId: '',
  };

  // Snapshot-mode GPS stays in memory only; it is never stored in localStorage.
  // Starting it from the mode toggle keeps the permission request tied to a user action.
  let modeLocation = null;
  let modeLocationRequired = null;
  let modeLocationGeneration = 0;
  let modeLocationPending = null;
  let snapshotModeActive = false;
  let practiceModeReady=false;
  const currentPracticeGeneration=()=>window.NativeBookingPractice?.generation?.()||0;
  const validReceiptPractice=()=>Boolean(state.practiceGeneration&&state.practiceGeneration===currentPracticeGeneration()&&window.NativeBookingPractice?.valid?.());
  const receiptVisible=()=>{const modal=document.getElementById('bookingReceiptModal');return Boolean(modal&&!modal.classList.contains('hidden'));};

  function freshModeLocation() {
    const fix = modeLocation;
    if (!fix || !Number.isFinite(fix.timestamp) || fix.timestamp < Date.now() - 120000
      || !Number.isFinite(fix.accuracy) || fix.accuracy <= 0 || fix.accuracy > 100) return null;
    return fix;
  }

  function reportModeLocation(status, message = '') {
    window.dispatchEvent(new CustomEvent('booking:snapshot-location-state', {
      detail: { status, message }
    }));
  }

  async function loadSnapshotPolicy(withHistory = false) {
    const current = session();
    if (!current) throw new Error('登入狀態已失效，請重新整理。');
    const policy = withHistory ? await refreshListAndDecorate()
      : await window.BookingSystem.request(current.config, 'booking', current.idToken, 'user.booking.receipt.list',
        {activeHistory:true,receiptScope:'snapshot-policy'});
    if (withHistory && !policy) return null; // An obsolete mode read was discarded.
    if (typeof policy?.snapshotLocationRequired !== 'boolean') {
      throw new Error('目前無法確認管理端的快照定位設定，請稍後重試。');
    }
    return policy;
  }

  function beginSnapshotMode({ includeHistory = false } = {}) {
    if(window.NativeBookingPractice?.active?.())return beginNativeSnapshotMode(includeHistory);
    if (includeHistory) {
      snapshotModeActive = true;
      state.listReads.delete('linked-snapshot');
    }
    const generation = ++modeLocationGeneration;
    modeLocation = null;
    modeLocationRequired = null;
    reportModeLocation('checking');
    // The administrative setting is authoritative. Never request GPS while OFF.
    const pending = (async () => {
      const policy = await loadSnapshotPolicy(includeHistory);
      if (generation !== modeLocationGeneration) return null;
      if (!policy) throw new Error('目前無法確認管理端的快照定位設定，請稍後重試。');
      // Prepare the pinned SDK after entering snapshot mode, alongside camera/GPS setup.
      // A network failure here must not block the page; submit can retry it.
      void window.BookingSystem.ensureBookingStorageSdk?.().catch(() => {});
      modeLocationRequired = policy.snapshotLocationRequired === true;
      if (!modeLocationRequired) {
        reportModeLocation('optional');
        return null;
      }
      reportModeLocation('requesting');
      const point = await requestSnapshotGps(policy);
      if (generation === modeLocationGeneration) {
        modeLocation = point;
        reportModeLocation('ready');
      }
      return generation === modeLocationGeneration ? point : null;
    })().catch(error => {
      if (generation === modeLocationGeneration) {
        reportModeLocation('error', error?.message || '目前無法確認快照定位設定，請重新嘗試。');
      }
      throw error;
    }).finally(() => {
      if (modeLocationPending === pending) modeLocationPending = null;
    });
    modeLocationPending = pending;
    return pending;
  }

  async function beginNativeSnapshotMode(includeHistory){
    const practice=currentPracticeGeneration();if(!practice||!window.NativeBookingPractice?.valid?.())return null;
    const generation=++modeLocationGeneration;practiceModeReady=false;modeLocation=null;modeLocationRequired=null;
    if(includeHistory){snapshotModeActive=true;state.listReads.delete('linked-snapshot');}
    reportModeLocation('checking');
    try{
      const policy=await loadSnapshotPolicy(includeHistory);
      if(practice!==currentPracticeGeneration()||!window.NativeBookingPractice?.valid?.()||generation!==modeLocationGeneration)return null;
      if(!policy)throw new Error('目前無法確認店家的快照設定。');
      modeLocationRequired=policy.snapshotLocationRequired===true;
      if(modeLocationRequired&&includeHistory){reportModeLocation('error','教學模式・請按重新定位練習，不會讀取實際位置。');return null;}
      practiceModeReady=true;reportModeLocation(modeLocationRequired?'ready':'optional');return null;
    }catch(error){if(practice===currentPracticeGeneration()&&generation===modeLocationGeneration)reportModeLocation('error',error?.message||'目前無法確認快照定位設定。');throw error;}
  }

  function endSnapshotMode() {
    practiceModeReady=false;
    ++modeLocationGeneration;
    modeLocation = null;
    modeLocationRequired = null;
    modeLocationPending = null;
    if (snapshotModeActive) {
      snapshotModeActive = false;
      state.listReads.delete('snapshots');
      publishSnapshotRecords([]);
    }
    reportModeLocation('idle');
  }

  function session() {
    return window.BookingSystem?.getSession?.() || null;
  }

  function newRequestId() {
    const raw = window.crypto?.randomUUID?.() || String(Date.now()) + Math.random().toString(36).slice(2);
    return 'br-' + raw.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 90);
  }

  function humanSize(bytes) {
    const value = Math.max(0, Number(bytes || 0));
    if (value < 1024) return value + ' B';
    if (value < 1024 * 1024) return (value / 1024).toFixed(1) + ' KB';
    return (value / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function ensureModal() {
    let modal = document.getElementById('bookingReceiptModal');
    if (modal) return modal;

    modal = document.createElement('section');
    modal.id = 'bookingReceiptModal';
    modal.className = 'booking-receipt-modal hidden';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'bookingReceiptTitle');
    modal.innerHTML = `
      <div class="booking-receipt-modal-card">
        <div class="booking-receipt-heading">
          <div><p class="kicker">Receipt verification</p><h2 id="bookingReceiptTitle">拍攝收據並送出審核</h2></div>
          <button id="bookingReceiptClose" class="booking-modal-close" type="button" aria-label="關閉">×</button>
        </div>
        <p class="booking-receipt-help">請直接使用相機拍攝本次消費收據。預約確認後即可上傳，不需等待服務時間結束；若重新上傳，會覆蓋這筆預約目前的收據快照。管理端確認前，預約仍維持已確認狀態。</p>
        <div class="booking-receipt-camera">
          <video id="bookingReceiptCamera" class="booking-receipt-camera-video" autoplay playsinline muted></video>
          <canvas id="bookingReceiptCanvas" class="hidden"></canvas>
          <div class="booking-receipt-camera-actions">
            <button id="bookingReceiptCapture" class="button button-dark" type="button" disabled>啟動相機中…</button>
            <button id="bookingReceiptRetake" class="button button-outline hidden" type="button">重新拍攝</button>
            <button id="bookingReceiptRestore" class="button button-outline hidden" type="button">使用上一張照片</button>
            <button id="bookingReceiptDiscard" class="button button-outline hidden" type="button">移除照片</button>
          </div>
          <label class="booking-receipt-file-label" for="bookingReceiptFile">或選擇現有收據圖片（JPG／PNG／WebP／HEIC／HEIF，最多 5 MB）
            <input id="bookingReceiptFile" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" aria-label="選擇收據圖片">
          </label>
        </div>
        <div id="bookingReceiptPreviewWrap" class="booking-receipt-preview hidden">
          <img id="bookingReceiptPreview" alt="本次收據預覽">
          <p id="bookingReceiptFileMeta"></p>
        </div>
        <p id="bookingReceiptMessage" class="booking-receipt-message hidden" role="status" aria-live="polite"></p>
        <fieldset id="snapshotTicketFields" class="hidden"><legend>登記本次要使用的票券</legend><p class="snapshot-ticket-intro">選擇本次希望使用的票券；快照模式不需要事先有有效預約，送出只登記使用意願，管理員審核實際服務後才核銷。</p><p id="snapshotTicketSelectionSummary" class="snapshot-ticket-selection-summary" role="status" aria-live="polite">尚未選擇票券；可只送出收據。</p><div id="snapshotTicketChoices" role="group" aria-label="選擇本次要登記使用的票券"></div></fieldset>
        <div class="booking-receipt-actions">
          <button id="bookingReceiptCancel" class="button button-light" type="button">取消</button>
          <button id="bookingReceiptSubmit" class="button button-dark" type="button" disabled>${defaultSubmitLabel}</button>
        </div>
      </div>`;
    document.body.append(modal);

    modal.querySelector('#bookingReceiptClose').addEventListener('click', closeModal);
    modal.querySelector('#bookingReceiptCancel').addEventListener('click', closeModal);
    modal.querySelector('#bookingReceiptCapture').addEventListener('click', captureFrame);
    modal.querySelector('#bookingReceiptRetake').addEventListener('click', retakePhoto);
    modal.querySelector('#bookingReceiptRestore').addEventListener('click', () => {
      if (!state.busy) showAcceptedPhoto('已恢復原照片，確認清楚後可送出。');
    });
    modal.querySelector('#bookingReceiptDiscard').addEventListener('click', discardPhoto);
    modal.querySelector('#bookingReceiptFile').addEventListener('click',event=>{if(state.practiceGeneration){event.preventDefault();if(validReceiptPractice())capturePracticeReceipt();}});
    modal.querySelector('#bookingReceiptFile').addEventListener('change', event => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if(state.practiceGeneration){if(validReceiptPractice())capturePracticeReceipt();return;}
      if (!receiptVisible()||state.busy || !file) return;
      stopCamera();
      acceptFile(file);
    });
    modal.querySelector('#bookingReceiptSubmit').addEventListener('click', submitReceipt);
    modal.addEventListener('click', (event) => {
      if (event.target === modal && !state.busy) closeModal();
    });

    return modal;
  }

  function setMessage(message, error = false) {
    const target = document.getElementById('bookingReceiptMessage');
    if (!target) return;
    target.textContent = String(message || '');
    target.classList.toggle('hidden', !message);
    target.classList.toggle('error', Boolean(error));
    if(validReceiptPractice())window.dispatchEvent(new Event('booking:receipt-practice-changed'));
  }

  function cleanupPreview() {
    state.previewUrl = '';
  }

  function setCameraVisible(visible) {
    const video = document.getElementById('bookingReceiptCamera');
    if (video) video.hidden = !visible;
  }

  function resetModalState({ preserveSnapshotAuthorization = false } = {}) {
    state.photoGeneration += 1;
    cleanupPreview();
    state.selectedFile = null;
    state.photoCanSubmit = false;
    state.practiceSubmitted = false;
    state.requestId = '';
    state.prepared = null;
    state.uploaded = false;
    state.cameraReady = false;
    state.snapshotAuthorizing = false;
    if (!preserveSnapshotAuthorization) {
      state.validatePracticeTickets = null;
      state.snapshotReady = false;
      state.location = null;
    }
    const fileInput = document.getElementById('bookingReceiptFile');
    if (fileInput) fileInput.disabled = false;
    const wrap = document.getElementById('bookingReceiptPreviewWrap');
    const preview = document.getElementById('bookingReceiptPreview');
    const meta = document.getElementById('bookingReceiptFileMeta');
    const submit = document.getElementById('bookingReceiptSubmit');
    const capture = document.getElementById('bookingReceiptCapture');
    const retake = document.getElementById('bookingReceiptRetake');
    const discard = document.getElementById('bookingReceiptDiscard');
    discard?.classList.add('hidden');
    document.getElementById('bookingReceiptRestore')?.classList.add('hidden');
    if (preview) preview.removeAttribute('src');
    if (meta) meta.textContent = '';
    if (wrap) wrap.classList.add('hidden');
    if (submit) { submit.disabled = true; submit.textContent = defaultSubmitLabel; }
    if (capture) { capture.disabled = true; capture.textContent = '啟動相機中…'; capture.classList.remove('hidden'); }
    retake?.classList.add('hidden');
    setCameraVisible(true);
    setMessage('');
  }

  function stopCamera() {
    state.cameraGeneration += 1;
    if (state.cameraStream) {
      state.cameraStream.getTracks().forEach((track) => track.stop());
      state.cameraStream = null;
    }
    state.cameraReady = false;
    const video = document.getElementById('bookingReceiptCamera');
    if (video) video.srcObject = null;
  }

  function closeModal() {
    if (state.busy) return;
    stopCamera();
    resetModalState();
    state.ticketGeneration += 1;
    state.ticketsLoading = false;
    document.getElementById('bookingReceiptModal')?.classList.add('hidden');
    document.body.classList.remove('booking-receipt-modal-open');
    const shell = document.querySelector('.app-shell');
    if (shell && state.previousShellInert !== null) {
      shell.inert = state.previousShellInert;
      state.previousShellInert = null;
    }
    const opener = state.opener;
    state.opener = null;
    if (opener?.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
    state.selectedBookingId = '';
    state.selectedExpectedUpdatedAt = '';
    const wasPractice=Boolean(state.practiceGeneration);
    state.practiceGeneration=0;
    if(wasPractice)window.dispatchEvent(new Event('booking:receipt-practice-changed'));
  }

  function openModal(bookingId, expectedUpdatedAt, accessible = false, options = {}) {
    if (!accessible && !ordinaryReceiptAllowed()) return;
    if(window.NativeBookingPractice?.active?.()&&!window.NativeBookingPractice?.valid?.())return;
    const modal = ensureModal();
    window.dispatchEvent(new Event('booking:receipt-dialog-opening'));
    state.opener = document.activeElement;
    resetModalState();
    state.practiceGeneration=currentPracticeGeneration();
    state.accessible = accessible;
    state.ticketGeneration += 1;
    state.ticketsLoading = false;
    document.getElementById('snapshotTicketChoices').replaceChildren();
    document.getElementById('snapshotTicketSelectionSummary').textContent = '正在確認可登記的票券…';
    document.getElementById('snapshotTicketFields').classList.toggle('hidden', !accessible);
    document.getElementById('bookingReceiptTitle').textContent = accessible ? '拍收據，請管理員登記' : '拍攝收據並送出審核';
    updateReceiptHelp();
    state.selectedBookingId = String(bookingId || '');
    state.selectedExpectedUpdatedAt = String(expectedUpdatedAt || '');
    modal.classList.remove('hidden');
    document.body.classList.add('booking-receipt-modal-open');
    const shell = document.querySelector('.app-shell');
    if (shell && state.previousShellInert === null) {
      state.previousShellInert = Boolean(shell.inert);
      shell.inert = true;
    }
    if (options?.skipCamera !== true) {
      if(!state.practiceGeneration)void window.BookingSystem.ensureBookingStorageSdk?.().catch(() => {});
      void startCamera();
    }
  }

  async function requestSnapshotGps(policy) {
    if (window.isSecureContext === false || !navigator.geolocation?.getCurrentPosition) {
      throw new Error('此裝置不支援定位，請使用 HTTPS 及支援 GPS 定位的瀏覽器。');
    }
    const gpsMessage = error => error?.code === 1
      ? '定位權限未開啟，請允許 GPS 後按「重新定位」。'
      : error?.code === 3
        ? 'GPS 定位逾時，請按「重新定位」重試。'
        : '暫時無法取得 GPS 定位，請檢查裝置定位服務後按「重新定位」。';
    const getPosition = enableHighAccuracy => new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, {
        maximumAge: 0, timeout: 12000, enableHighAccuracy
      });
    });
    let position;
    try {
      position = await getPosition(true);
    } catch (error) {
      if (error?.code !== 2) throw new Error(gpsMessage(error));
      // iOS CoreLocation may temporarily report locationUnknown even with permission.
      // Retry only once with an independent network-assisted fix; never trust its
      // coordinates unless they pass the same freshness, accuracy and geofence rules.
      try {
        position = await getPosition(false);
      } catch (fallbackError) {
        throw new Error(gpsMessage(fallbackError));
      }
    }
    const point = {
      latitude: Number(position?.coords?.latitude),
      longitude: Number(position?.coords?.longitude),
      accuracy: Number(position?.coords?.accuracy),
      timestamp: Number(position?.timestamp)
    };
    if (!Object.values(point).every(Number.isFinite) ||
        Math.abs(point.latitude) > 90 || Math.abs(point.longitude) > 180 ||
        point.accuracy <= 0 || point.accuracy > 100 ||
        point.timestamp < Date.now() - 120000 || point.timestamp > Date.now() + 30000) {
      throw new Error('GPS 定位不夠精準或已失效（需在 100 公尺內），請重新定位。');
    }
    const locations = Array.isArray(policy.snapshotLocations) ? policy.snapshotLocations : [];
    if (!locations.length) throw new Error('管理端尚未設定快照可使用地點，請聯絡管理員。');
    const allowed = locations.map(item => String(item.name || '').trim()).filter(Boolean).join('、');
    const toRadians = degrees => degrees * Math.PI / 180;
    const near = locations.some(location => {
      const lat = Number(location.latitude), lon = Number(location.longitude), meters = Number(location.radiusMeters);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(meters)) return false;
      const dLat = toRadians(point.latitude - lat), dLon = toRadians(point.longitude - lon);
      const arc = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat)) * Math.cos(toRadians(point.latitude)) * Math.sin(dLon / 2) ** 2;
      const distance = 2 * 6371000 * Math.asin(Math.sqrt(Math.min(1, arc)));
      return distance <= meters && point.accuracy <= meters;
    });
    if (!near) throw new Error(`目前不在快照指定地點「${allowed || '管理端設定的地點'}」範圍內，請抵達後重新定位。`);
    return point;
  }

  async function snapshotLocation() {
    const policy = await loadSnapshotPolicy();
    // The backend revalidates the latest policy at prepare/finalize. A location
    // may still be supplied for ticket-specific requirements when already held.
    if (policy.snapshotLocationRequired !== true) return freshModeLocation();
    return requestSnapshotGps(policy);
  }

  async function authorizeSnapshot(start = true) {
    if(state.practiceGeneration){if(!validReceiptPractice()||!practiceModeReady)return false;state.location=null;state.snapshotReady=true;const input=document.getElementById('bookingReceiptFile');if(input)input.disabled=false;if(start)void startCamera();return true;}
    if (state.snapshotAuthorizing) return false;
    state.snapshotAuthorizing = true;
    const generation = state.photoGeneration;
    const capture = document.getElementById('bookingReceiptCapture');
    const input = document.getElementById('bookingReceiptFile');
    if (capture) capture.disabled = true;
    if (input) input.disabled = true;
    setMessage('正在確認快照定位設定…');
    try {
      // Reuse the mode-entry fix if fresh; otherwise retry in this dialog.
      const point = modeLocationRequired === false ? null
        : freshModeLocation() || await (modeLocationPending || beginSnapshotMode());
      if (modeLocationRequired === null || (modeLocationRequired === true && !point)) return false;
      if (generation !== state.photoGeneration || document.getElementById('bookingReceiptModal')?.classList.contains('hidden')) return false;
      state.location = point; state.snapshotReady = true;
      if (input) input.disabled = false;
      if (start) void startCamera();
      return true;
    } catch (error) {
      if (generation === state.photoGeneration) {
        state.snapshotReady = false;
        if (capture) { capture.disabled = false; capture.textContent = '重新定位／確認設定'; }
        setMessage(error?.message || '目前無法確認定位，請重試。', true);
      }
      return false;
    } finally { if (generation === state.photoGeneration) state.snapshotAuthorizing = false; }
  }

  function openAccessible() {
    if(window.NativeBookingPractice?.active?.()&&!window.NativeBookingPractice?.valid?.())return Promise.resolve(false);
    if (!snapshotModeAllowed()) return Promise.resolve(false);
    openModal('', '', true, { skipCamera: true });
    return authorizeSnapshot().then(ready => {
      if (ready) void loadSnapshotTickets();
      return ready;
    });
  }

  async function loadSnapshotTickets() {
    const generation = ++state.ticketGeneration;
    state.validatePracticeTickets = null;
    state.ticketsLoading = true;
    const fields = document.getElementById('snapshotTicketFields');
    fields.classList.remove('hidden'); fields.disabled = true;
    const choices = document.getElementById('snapshotTicketChoices');
      const previouslyChecked = new Set(
        [...choices.querySelectorAll('[data-snapshot-id]:checked')]
          .map(check => String(check.dataset.snapshotKind) + ':' + String(check.dataset.snapshotId))
      );
    choices.textContent = '正在讀取票券與使用條件…';
    try {
      const current = session();
      const catalog = await window.BookingSystem.request(current.config, 'booking', current.idToken, 'user.booking.receipt.options', { location: state.location });
      if (generation !== state.ticketGeneration || !state.accessible) return;
      choices.replaceChildren();
      window.dispatchEvent(new CustomEvent('booking:snapshot-benefit-options', { detail: { items: catalog.items || [] } }));
      // Only member-owned, already-issued claim IDs can be registered; no claim UI.
      const items = (catalog.items || []).filter(item => window.BusinessContext?.allowsBenefit?.(item.kind)!==false).filter(item =>
        (item.kind === 'points' || item.kind === 'event')
        && item.selectionId);
      const selectionSummary = document.getElementById('snapshotTicketSelectionSummary');
      // Match the member point-card redemption screen: total quantity and per-card
      // available points are shared across all selected tickets, not per checkbox.
      const normalizeLimit = value => {
        const parsed = Number(value);
        return Number.isInteger(parsed) && parsed >= 0 && parsed <= 50 ? parsed : 1;
      };
      const pointLimit = normalizeLimit(catalog.pointTicketMaxPerRedemption);
      const eventLimit = normalizeLimit(catalog.eventTicketMaxPerDay);
      // The server counts both reservations and redemptions. Older replies
      // only included redeemed event tickets. Never subtract a use twice.
      const pointRemaining = Number.isInteger(catalog.pointTicketRemaining)
        ? Math.max(0, Math.min(pointLimit, catalog.pointTicketRemaining)) : pointLimit;
      const usedEventsToday = Number.isInteger(catalog.eventTicketRemaining)
        ? Math.max(0, eventLimit - catalog.eventTicketRemaining)
        : Math.max(0, Number(catalog.usedTodayCount) || 0);
      const itemByKey = new Map(items.filter(item => item.selectionId)
        .map(item => [String(item.kind) + ':' + String(item.selectionId), item]));
      items.forEach(item => {
        const blocked = item.selectable !== true;
        const option = document.createElement('div');
        option.className = 'snapshot-ticket-option';
        const label = document.createElement('label');
        label.className = 'snapshot-ticket-choice';
        option.classList.toggle('is-unavailable', blocked);
        label.classList.toggle('is-unavailable', blocked);
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.className = 'snapshot-ticket-checkbox';
        check.dataset.snapshotKind = item.kind;
        check.dataset.snapshotId = item.selectionId;
        check.disabled = blocked;
        check.checked = !blocked && previouslyChecked.has(String(item.kind) + ':' + String(item.selectionId));
        check.setAttribute('aria-label', '登記使用' + String(item.title || '此票券'));
        label.classList.toggle('is-selected', check.checked);
        option.classList.toggle('is-selected', check.checked);
        const copy = document.createElement('span');
        copy.className = 'snapshot-ticket-copy';
        const heading = document.createElement('span');
        heading.className = 'snapshot-ticket-title-row';
        const title = document.createElement('strong');
        title.className = 'snapshot-ticket-title';
        title.textContent = String(item.title || '可用票券');
        const kind = document.createElement('span');
        kind.className = 'snapshot-ticket-kind';
        kind.dataset.kind = item.kind;
        kind.textContent = item.kind === 'points' ? '集點卡票券' : '票卷';
        heading.append(kind, title);
        copy.append(heading);
        if (item.cardTitle && item.kind === 'points') {
          const sourceName = document.createElement('span');
          sourceName.className = 'snapshot-ticket-source';
          sourceName.textContent = '來源集點卡：' + String(item.cardTitle);
          copy.append(sourceName);
        }
        const condition = document.createElement('span');
        condition.className = 'snapshot-ticket-condition';
        condition.textContent = String(item.conditionLabel || item.subtitle || '依票券使用條件核對');
        copy.append(condition);
        const facts = [];
        if (item.endsOn) facts.push('有效至 ' + String(item.endsOn).replaceAll('-', '/'));
        if (item.kind === 'points' && Number(item.pointCost) > 0) facts.push('使用需 ' + Number(item.pointCost) + ' 點');
        if (facts.length) {
          const detail = document.createElement('span');
          detail.className = 'snapshot-ticket-facts';
          detail.textContent = facts.join(' · ');
          copy.append(detail);
        }
        if (blocked) {
          const reason = document.createElement('span');
          reason.className = 'snapshot-ticket-disabled-reason';
          reason.textContent = String(item.disabledReason || '目前不可登記使用');
          copy.append(reason);
        }
        const dynamicReason = document.createElement('span');
        dynamicReason.className = 'snapshot-ticket-disabled-reason hidden';
        copy.append(dynamicReason);
        const indicator = document.createElement('span');
        indicator.className = 'snapshot-ticket-choice-status';
        indicator.textContent = blocked
          ? (item.kind === 'event' && (item.reservedInSnapshot || item.reservedForBooking) ? '不可重複登記' : '不可使用')
          : check.checked ? '已選擇' : '點選使用';
        label.append(copy, check, indicator);
        option.append(label);
        choices.append(option);
        check.addEventListener('change', () => {
          resetTicketRequest();
          renderBookings();
        });
      });
      if (!items.length) choices.textContent = '目前沒有已發放且可登記的票券，可以只送出收據。';
      function renderBookings() {
        const checked = [...choices.querySelectorAll('[data-snapshot-id]:checked')];
        const selectedPoints = checked.filter(input => input.dataset.snapshotKind === 'points').length;
        const selectedEvents = checked.filter(input => input.dataset.snapshotKind === 'event').length;
        const spendByCard = new Map();
        const balanceByCard = new Map();
        for (const input of checked) {
          if (input.dataset.snapshotKind !== 'points') continue;
          const ticket = itemByKey.get('points:' + input.dataset.snapshotId);
          if (!ticket) continue;
          const cardKey = String(ticket.cardId || ticket.cardTitle || ticket.selectionId);
          spendByCard.set(cardKey, (spendByCard.get(cardKey) || 0) + Math.max(0, Number(ticket.pointCost) || 0));
          balanceByCard.set(cardKey, { title: String(ticket.cardTitle || '集點卡'), balance: Math.max(0, Number(ticket.pointBalance) || 0) });
        }
        for (const input of choices.querySelectorAll('[data-snapshot-id]')) {
          const ticket = itemByKey.get(String(input.dataset.snapshotKind) + ':' + String(input.dataset.snapshotId));
          if (!ticket) continue;
          const selected = input.checked;
          const fixedBlocked = ticket.selectable !== true;
          let reason = '';
          if (!selected && !fixedBlocked) {
            if (ticket.kind === 'points') {
              const cardKey = String(ticket.cardId || ticket.cardTitle || ticket.selectionId);
              const available = Math.max(0, Number(ticket.pointBalance) || 0);
              const spent = spendByCard.get(cardKey) || 0;
              const needed = Math.max(0, Number(ticket.pointCost) || 0);
              if (pointLimit > 0 && selectedPoints >= pointRemaining) {
                reason = '集點卡券每日上限 ' + pointLimit + ' 張，今天已無剩餘額度。';
              } else if (spent + needed > available) {
                reason = '點數不足：剩餘可用 ' + Math.max(0, available - spent) + ' 點，此票券需要 ' + needed + ' 點。';
              }
            } else if (ticket.kind === 'event' && eventLimit > 0 &&
                       usedEventsToday + selectedEvents >= eventLimit) {
              reason = '已達管理端設定的每日上限 ' + eventLimit + ' 張（今日已用或預留 ' + usedEventsToday + ' 張）。';
            }
          }
          input.disabled = fixedBlocked || Boolean(reason);
          const label = input.closest('.snapshot-ticket-choice');
          const option = input.closest('.snapshot-ticket-option');
          label?.classList.toggle('is-selected', selected);
          option?.classList.toggle('is-selected', selected);
          option?.classList.toggle('is-unavailable', input.disabled);
          label?.classList.toggle('is-unavailable', input.disabled);
          const status = label?.querySelector('.snapshot-ticket-choice-status');
          if (status) status.textContent = selected ? '已選擇' : fixedBlocked ? (ticket.kind === 'event' && (ticket.reservedInSnapshot || ticket.reservedForBooking) ? '不可重複登記' : '不可使用') : reason ? '不可再選' : '點選使用';
          // The last reason belongs to the dynamic quantity/budget guard.
          const messages = label?.querySelectorAll('.snapshot-ticket-disabled-reason') || [];
          const dynamic = messages[messages.length - 1];
          if (dynamic) { dynamic.textContent = reason; dynamic.classList.toggle('hidden', !reason); }
        }
        if (selectionSummary) {
          selectionSummary.classList.toggle('has-selection', checked.length > 0);
          const budgets = [...spendByCard.entries()].map(([id, amount]) => {
            const card = balanceByCard.get(id);
            return card.title + '預計扣 ' + amount + ' 點（可用 ' + card.balance + ' 點）';
          });
          const limits = [
            window.BusinessContext?.allows?.('points')!==false?'集點卡券今日' + (pointLimit === 0 ? '不限張數' : '剩餘 ' + Math.max(0, pointRemaining - selectedPoints) + ' 張'):'',
            window.BusinessContext?.allows?.('events')!==false?'票卷今日' + (eventLimit === 0 ? '不限張數' : '剩餘 ' + Math.max(0, eventLimit - usedEventsToday - selectedEvents) + ' 張'):'',
          ].filter(Boolean).join('；');
          selectionSummary.textContent = checked.length
            ? '本次已選擇 ' + checked.length + ' 張票券；' + (budgets.length ? '預計扣點：' + budgets.join('、') + '。' : '') +
              limits + '。送出後由管理員審核，不會立即核銷，也不需要事先預約。'
            : '尚未選擇票券；可只送出收據，無需事先預約。' + limits + '。';
        }
      }
      // The same budget and daily limits apply after a catalog refresh and
      // at practice submit, even if the browser restored an old selection.
      function reconcileSelections() {
        let valid = true;
        for (const checkbox of [...choices.querySelectorAll('[data-snapshot-id]:checked')]) {
          const picked = [...choices.querySelectorAll('[data-snapshot-id]:checked')];
          const pointPicks = picked.filter(input => input.dataset.snapshotKind === 'points');
          const eventPicks = picked.filter(input => input.dataset.snapshotKind === 'event');
          const pointSum = new Map();
          for (const input of pointPicks) {
            const ticket = itemByKey.get('points:' + input.dataset.snapshotId);
            const key = String(ticket?.cardId || ticket?.cardTitle || ticket?.selectionId);
            pointSum.set(key, (pointSum.get(key) || 0) + Math.max(0, Number(ticket?.pointCost) || 0));
          }
          const item = itemByKey.get(String(checkbox.dataset.snapshotKind) + ':' + checkbox.dataset.snapshotId);
          const cardKey = String(item?.cardId || item?.cardTitle || item?.selectionId);
          const overBudget = checkbox.dataset.snapshotKind === 'points' &&
            (pointSum.get(cardKey) || 0) > Math.max(0, Number(item?.pointBalance) || 0);
          if (item?.selectable !== true || overBudget || (checkbox.dataset.snapshotKind === 'points' && pointLimit > 0 && pointPicks.length > pointRemaining) ||
              (checkbox.dataset.snapshotKind === 'event' && eventLimit > 0 && usedEventsToday + eventPicks.length > eventLimit)) {
            valid = false;
            checkbox.checked = false;
            resetTicketRequest();
          }
        }
        renderBookings();
        return valid;
      }
      if (state.practiceGeneration) state.validatePracticeTickets = reconcileSelections;
      reconcileSelections();
    } catch (error) {
      if (generation === state.ticketGeneration) {
        choices.textContent = error?.message || '無法讀取票券，可只送收據或關閉後重試。';
        const summary = document.getElementById('snapshotTicketSelectionSummary');
        if (summary) summary.textContent = '票券暫時無法載入；可以只送出收據。';
      }
    } finally {
      if (generation === state.ticketGeneration) {
        state.ticketsLoading = false;
        fields.disabled = false;
      }
    }
  }

  function resetTicketRequest() {
    state.requestId = ''; state.prepared = null; state.uploaded = false;
  }

  async function openAccessibleE2ESnapshot(blob) {
    if(window.NativeBookingPractice?.active?.())throw new Error('教學模式不會上傳真實收據。');
    const testSessionToken = window.TestModeClient?.getSessionToken?.();
    if (!testSessionToken) throw Object.assign(new Error('只有有效測試 Session 可以使用 E2E 收據快照。'), { code: 'TEST_SESSION_REQUIRED' });
    if (!(blob instanceof Blob)) throw Object.assign(new Error('E2E 收據快照格式不正確。'), { code: 'E2E_RECEIPT_SNAPSHOT_REQUIRED' });
    const mimeType = String(blob.type || '').toLowerCase();
    const extension = mimeType === 'image/webp' ? 'webp' : mimeType === 'image/png' ? 'png' : mimeType === 'image/jpeg' ? 'jpg' : '';
    if (!extension) throw Object.assign(new Error('E2E 收據快照必須是 JPG、PNG 或 WebP。'), { code: 'E2E_RECEIPT_SNAPSHOT_MIME' });
    openModal('', '', true, { skipCamera: true });
    if (!await authorizeSnapshot(false)) throw new Error('E2E 快照未取得目前政策要求的定位。');
    const file = new File([blob], `e2e-accessible-receipt-${Date.now()}.${extension}`, {
      type: mimeType,
      lastModified: Date.now(),
    });
    acceptFile(file);
    return { mimeType, sizeBytes: file.size };
  }

  async function startCamera() {
    if(!receiptVisible())return;
    stopCamera();
    if(state.practiceGeneration){if(!validReceiptPractice())return;const capture=document.getElementById('bookingReceiptCapture');setCameraVisible(false);state.cameraReady=true;if(capture){capture.disabled=false;capture.textContent='拍攝收據';}setMessage('教學模式・按拍攝收據或選擇圖片會顯示範例收據，不會開啟相機或讀取相片。');return;}
    const generation = state.cameraGeneration;
    const video = document.getElementById('bookingReceiptCamera');
    const capture = document.getElementById('bookingReceiptCapture');
    if (!video || !capture) return;
    setCameraVisible(true);

    capture.disabled = true;
    capture.textContent = '啟動相機中…';
    setMessage('正在開啟後鏡頭…');

    if (!navigator.mediaDevices?.getUserMedia) {
      capture.disabled = false;
      capture.textContent = '重新嘗試開啟相機';
      showCameraFailure('此瀏覽器無法使用相機，請改用選擇收據圖片功能。');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      if (generation !== state.cameraGeneration) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      state.cameraStream = stream;
      video.srcObject = stream;
      await video.play();
      if (generation !== state.cameraGeneration) return;
      state.cameraReady = true;
      capture.disabled = false;
      capture.textContent = '拍攝收據';
      setMessage('請將收據完整放入畫面後拍攝。');
    } catch (error) {
      if (generation !== state.cameraGeneration) return;
      stopCamera();
      console.warn('booking receipt camera unavailable', error);
      capture.disabled = false;
      capture.textContent = '重新嘗試開啟相機';
      const reason = error?.name === 'NotReadableError'
        ? '相機可能正在被其他程式使用，關閉其他程式後可再試，或選擇收據圖片。'
        : error?.name === 'NotFoundError'
          ? '找不到可用相機，請選擇收據圖片。'
          : '無法開啟相機。請允許相機權限後再試，或選擇收據圖片。';
      showCameraFailure(reason);
    }
  }

  function showAcceptedPhoto(message, error = false) {
    if (!state.selectedFile || !state.previewUrl) return false;
    ++state.photoGeneration;
    stopCamera();
    setCameraVisible(false);
    state.photoCanSubmit = true;
    state.practiceSubmitted = false;
    const preview = document.getElementById('bookingReceiptPreview');
    const meta = document.getElementById('bookingReceiptFileMeta');
    if (preview) preview.src = state.previewUrl;
    if (meta) meta.textContent = `${state.selectedFile.name || '收據照片'} · ${humanSize(state.selectedFile.size)}`;
    document.getElementById('bookingReceiptPreviewWrap')?.classList.remove('hidden');
    document.getElementById('bookingReceiptCapture')?.classList.add('hidden');
    document.getElementById('bookingReceiptRetake')?.classList.remove('hidden');
    document.getElementById('bookingReceiptDiscard')?.classList.remove('hidden');
    document.getElementById('bookingReceiptRestore')?.classList.add('hidden');
    const submit = document.getElementById('bookingReceiptSubmit');
    if (submit) submit.disabled = false;
    setMessage(message, error);
    return true;
  }

  function showCameraFailure(reason) {
    if (!showAcceptedPhoto(reason + ' 已保留原照片。', true)) {
      setCameraVisible(false);
      setMessage(reason, true);
    }
  }

  function acceptFile(file) {
    if (!file || (state.accessible && !state.snapshotReady)) return;
    const generation = ++state.photoGeneration;
    state.photoCanSubmit = false;
    const submit = document.getElementById('bookingReceiptSubmit');
    const capture = document.getElementById('bookingReceiptCapture');
    if (submit) submit.disabled = true;
    const rejectPhoto = (reason) => {
      if (showAcceptedPhoto(reason + '，已保留原照片。', true)) return;
      if (capture) { capture.disabled = false; capture.textContent = '重新開啟相機'; }
      setMessage(reason, true);
    };

    const allowed = new Set(['image/jpeg','image/png','image/webp','image/heic','image/heif']);
    if (!allowed.has(String(file.type || '').toLowerCase())) {
      rejectPhoto('請使用 JPG、PNG、WebP、HEIC 或 HEIF 圖片');
      return;
    }
    if (file.size < 1 || file.size > 5 * 1024 * 1024) {
      rejectPhoto('收據圖片必須大於 0 且不超過 5 MB');
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      if (generation !== state.photoGeneration) return;
      const url = typeof reader.result === 'string' ? reader.result : '';
      if (!url) { rejectPhoto('無法讀取這張圖片，請重新選擇或拍攝'); return; }
      state.requestId = ''; state.prepared = null; state.uploaded = false;
      state.selectedFile = file;
      state.previewUrl = url;
      if (submit) submit.textContent = defaultSubmitLabel;
      showAcceptedPhoto('確認整張收據及文字清楚，再按「上傳收據並送出審核」。');
    };
    reader.onerror = () => {
      if (generation === state.photoGeneration) rejectPhoto('無法讀取這張圖片，請重新選擇或拍攝');
    };
    reader.readAsDataURL(file);
  }

  function capturePracticeReceipt(){
    if(!validReceiptPractice()||!receiptVisible()||(state.accessible&&!state.snapshotReady))return;
    const canvas=document.createElement('canvas');canvas.width=320;canvas.height=420;const ctx=canvas.getContext('2d');if(!ctx){setMessage('目前無法顯示範例收據，請稍後再試。',true);return;}
    ctx.fillStyle='#fff';ctx.fillRect(0,0,320,420);ctx.fillStyle='#111';ctx.font='bold 24px sans-serif';ctx.fillText('教學範例收據',45,60);ctx.font='18px sans-serif';ctx.fillText('僅供練習，不會送出',35,110);ctx.fillText('服務項目：範例',35,160);ctx.fillText('金額 NT$ 800',35,210);
    const generation=++state.photoGeneration,practice=state.practiceGeneration;
    canvas.toBlob(blob=>{if(!blob||generation!==state.photoGeneration||practice!==state.practiceGeneration||!validReceiptPractice()||!receiptVisible())return;acceptFile(new File([blob],'教學範例收據.png',{type:'image/png'}));},'image/png');
  }

  function captureFrame() {
    if(!receiptVisible())return;
    if(state.practiceGeneration){if(!validReceiptPractice())return;if(!state.cameraReady){void startCamera();return;}capturePracticeReceipt();return;}
    if (state.busy) return;
    if (state.accessible && !state.snapshotReady) { void authorizeSnapshot(); return; }
    if (!state.cameraReady) {
      void startCamera();
      return;
    }

    const video = document.getElementById('bookingReceiptCamera');
    const canvas = document.getElementById('bookingReceiptCanvas');
    if (!video || !canvas || !video.videoWidth || !video.videoHeight) {
      setMessage('相機畫面尚未準備完成，請再試一次。', true);
      return;
    }

    const maxWidth = 1920;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) {
      setMessage('目前無法擷取相機畫面。', true);
      return;
    }
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const generation = ++state.photoGeneration;
    const capture = document.getElementById('bookingReceiptCapture');
    if (capture) capture.disabled = true;
    canvas.toBlob((blob) => {
      if (generation !== state.photoGeneration) return;
      if (capture) capture.disabled = false;
      if (!blob) {
        setMessage('拍攝失敗，請重新拍攝。', true);
        return;
      }
      const file = new File([blob], `receipt-${Date.now()}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
      acceptFile(file);
    }, 'image/jpeg', 0.88);
  }

  function discardPhoto() {
    if (state.busy) return;
    stopCamera();
    resetModalState({ preserveSnapshotAuthorization: true });
    const capture = document.getElementById('bookingReceiptCapture');
    if (capture) { capture.disabled = false; capture.textContent = '重新開啟相機'; }
    setMessage('已移除尚未送出的收據圖片；預約與已選票券不受影響。');
  }

  function retakePhoto() {
    if (state.busy) return;
    if (state.accessible && !state.snapshotReady) { void authorizeSnapshot(); return; }
    ++state.photoGeneration;
    state.photoCanSubmit = false;
    state.practiceSubmitted = false;
    document.getElementById('bookingReceiptPreviewWrap')?.classList.add('hidden');
    document.getElementById('bookingReceiptDiscard')?.classList.add('hidden');
    document.getElementById('bookingReceiptCapture')?.classList.remove('hidden');
    document.getElementById('bookingReceiptRetake')?.classList.add('hidden');
    document.getElementById('bookingReceiptRestore')?.classList.toggle('hidden', !state.selectedFile);
    const submit = document.getElementById('bookingReceiptSubmit');
    if (submit) submit.disabled = true;
    void startCamera();
  }

  async function uploadSigned(config, prepared, file, assertCurrentFeatures = () => {}) {
    const assertScope = window.BookingSystem.requestGuard?.(config, true);
    const sdk = window.supabase?.createClient ? window.supabase
      : await window.BookingSystem.ensureBookingStorageSdk?.();
    assertScope?.();
    assertCurrentFeatures();
    if (!sdk?.createClient) throw new Error('無法載入安全上傳元件，請確認連線後重試。');
    const client = sdk.createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    try {
      const result = await client.storage
        .from('booking-receipts')
        .uploadToSignedUrl(String(prepared.objectPath || ''), String(prepared.uploadToken || ''), file, {
          contentType: String(file.type || '').toLowerCase(),
        });
      if (result.error) throw result.error;
    } catch (error) {
      const status = Number(error?.statusCode || error?.status);
      if (status === 408 || status === 429 || (status >= 500 && status <= 599) ||
          error?.name === 'StorageUnknownError' || error instanceof TypeError) {
        throw Object.assign(new Error('收據上傳暫時無法完成。'), { code: 'RECEIPT_UPLOAD_UNAVAILABLE' });
      }
      throw error;
    }
  }

  function snapshotConfirmationChatText(receiptId, ticketCount) {
    return [
      '【快照確認】',
      '狀態：收據已送出，等待管理員審核',
      receiptId ? `快照編號：${receiptId}` : '',
      (window.BusinessContext?.allows?.('points')!==false||window.BusinessContext?.allows?.('events')!==false)?`登記票券：${ticketCount} 張（待審核，尚未核銷）`:'',
      '管理員核對服務後才會完成服務登記。',
      receiptId ? `查看預約明細：https://liff.line.me/2010787602-sgiB0ETj?receiptId=${encodeURIComponent(receiptId)}` : '',
    ].filter(Boolean).join('\n');
  }

  async function sendSnapshotConfirmationChatMessage(receiptId, ticketCount) {
    try {
      const sender = window.BookingSystem?.sendMemberChatMessage;
      if (typeof sender !== 'function') return { sent: false, reason: 'send_messages_unavailable' };
      return await sender(snapshotConfirmationChatText(receiptId, ticketCount));
    } catch (_) {
      // A LINE chat failure must never turn a committed receipt into an upload error.
      return { sent: false, reason: 'send_failed' };
    }
  }

  async function submitReceipt() {
    if(!receiptVisible())return;
    if(window.NativeBookingPractice?.active?.()&&!validReceiptPractice())return;
    if (!state.accessible && !ordinaryReceiptAllowed()) return;
    if (state.accessible && !snapshotModeAllowed()) return;
    if (state.busy || !state.photoCanSubmit || !state.selectedFile || (!state.selectedBookingId && !state.accessible)) return;
    if (state.accessible && state.ticketsLoading) { setMessage('票券仍在讀取中，請稍候。', true); return; }
    const currentSession = session();
    if (!currentSession) return setMessage('登入狀態已失效，請重新整理後再試。', true);
    if (state.practiceGeneration) {
      if (!validReceiptPractice() || (state.accessible && !practiceModeReady)) return;
      const selected = [...document.querySelectorAll('[data-snapshot-id]:checked')];
      if (selected.length && (!state.validatePracticeTickets?.() || selected.some(check =>
        check.disabled || window.BusinessContext?.allowsBenefit?.(check.dataset.snapshotKind) === false))) {
        return setMessage('請重新確認目前可使用的票券。', true);
      }
      state.photoCanSubmit = false;
      state.practiceSubmitted = true;
      document.getElementById('bookingReceiptSubmit').disabled = true;
      const message = '模擬送出審核完成。未上傳收據、扣除點數、使用票券或發送通知。';
      setMessage(message);
      if (state.accessible) window.BookingAccessibility?.showNativePracticeResult?.(message);
      return;
    }

    state.busy = true;
    const finishFeedback = window.AsyncActionFeedback?.begin('正在安全上傳收據並更新資料…');
    const ticketFields = document.getElementById('snapshotTicketFields');
    if (ticketFields) ticketFields.disabled = true;
    const submit = document.getElementById('bookingReceiptSubmit');
    const cancel = document.getElementById('bookingReceiptCancel');
    const close = document.getElementById('bookingReceiptClose');
    const imageInput = document.getElementById('bookingReceiptFile');
    [submit, cancel, close, imageInput].forEach((button) => { if (button) button.disabled = true; });

    const file = state.selectedFile;
    let submitted = false;
    let errorRetryLabel = defaultSubmitLabel;
    const retake = document.getElementById('bookingReceiptRetake');
    const discard = document.getElementById('bookingReceiptDiscard');
    [retake, discard].forEach(button => { if (button) button.disabled = true; });
    if (submit) submit.textContent = '送審中…';
    try {
      if (state.accessible) {
        setMessage('正在重新確認定位政策…');
        state.location = await snapshotLocation();
      }
      const selectedBenefits = state.accessible ? [...document.querySelectorAll('[data-snapshot-id]:checked')].filter(check=>window.BusinessContext?.allowsBenefit?.(check.dataset.snapshotKind)!==false).map(check=>({kind:check.dataset.snapshotKind,id:check.dataset.snapshotId})) : [];
      const featureGeneration=state.featureGeneration;
      const assertCurrentFeatures=()=>{
        if((!state.accessible && !ordinaryReceiptAllowed())||featureGeneration!==state.featureGeneration||window.BusinessContext?.allows?.('booking')===false||(state.accessible&&!snapshotModeAllowed()))throw Object.assign(Error('功能開通設定已更新，請確認可用項目後重新送出；收據照片已保留。'),{code:'FEATURES_CHANGED'});
      };
      assertCurrentFeatures();
      const requestId = state.requestId || (state.requestId = newRequestId());
      setMessage('正在建立安全上傳連結…');
      const prepared = state.prepared || await window.BookingSystem.request(
        currentSession.config,
        'booking',
        currentSession.idToken,
        'user.booking.receipt.prepare',
        {
          ...(state.accessible ? { accessible: true, location: state.location, benefits: selectedBenefits } : { bookingId: state.selectedBookingId }),
          requestId,
          mimeType: String(file.type || '').toLowerCase(),
          sizeBytes: file.size,
        }
      );

      assertCurrentFeatures();
      state.prepared = prepared;
      if (!state.uploaded && prepared.uploadToken) {
        setMessage('正在上傳收據圖片…');
        await uploadSigned(currentSession.config, prepared, file, assertCurrentFeatures);
        assertCurrentFeatures();
        state.uploaded = true;
      }

      setMessage('正在驗證圖片並送交管理端確認…');
      assertCurrentFeatures();
      const finalized = await window.BookingSystem.request(
        currentSession.config,
        'booking',
        currentSession.idToken,
        'user.booking.receipt.finalize',
        {
          receiptId: prepared.receiptId,
          ...(state.accessible ? { location: state.location } : {}),
          expectedUpdatedAt: state.selectedExpectedUpdatedAt,
        }
      );

      // The server has committed. Release the modal and its inert app shell
      // before starting any best-effort LINE work or receipt refresh.
      submitted = true;
      const accessible = state.accessible;
      const receiptId = String(finalized.receiptId || prepared.receiptId || '');
      const chatPending = accessible && finalized.alreadyApplied !== true;
      const receiptListGeneration = state.listGeneration;
      const businessGeneration = window.BusinessContext?.generation;
      state.receiptsByBooking.set(state.selectedBookingId, {
        receiptId,
        status: String(finalized.status || 'awaiting_review'),
      });
      state.busy = false;
      [submit, cancel, close, imageInput].forEach((button) => { if (button) button.disabled = false; });
      [retake, discard].forEach(button => { if (button) button.disabled = false; });
      closeModal();
      if (accessible) window.dispatchEvent(new CustomEvent('booking:accessible-receipt-submitted', {
        detail: { ...finalized, receiptId, chatPending },
      }));
      void refreshListAndDecorate({ afterWrite:true });
      if (chatPending) {
        void sendSnapshotConfirmationChatMessage(receiptId, selectedBenefits.length).then(chatResult => {
          if (state.listGeneration !== receiptListGeneration || session()?.idToken !== currentSession.idToken ||
              window.BusinessContext?.generation !== businessGeneration) return;
          window.dispatchEvent(new CustomEvent('booking:accessible-receipt-chat-result', {
            detail: { receiptId, chatResult },
          }));
        });
      }
      return;
    } catch (error) {
      if (error?.code === 'BOOKING_RECEIPT_REVIEW_DISABLED' && !state.accessible) setBookingReceiptPolicy(false);
      if (error?.code === 'API_RESPONSE_UNCERTAIN') errorRetryLabel = '重新確認送審';
      if (error?.code === 'RECEIPT_UPLOAD_UNAVAILABLE') errorRetryLabel = '重試上傳';
      if (error?.code !== 'API_RESPONSE_UNCERTAIN' && error?.code !== 'RECEIPT_UPLOAD_UNAVAILABLE') {
        state.requestId = ''; state.prepared = null; state.uploaded = false;
      }
      setMessage(
        error?.code === 'API_RESPONSE_UNCERTAIN'
          ? '無法確認送審結果。原照片已保留；重新送出會確認同一筆，不會重複結算。'
          : error?.code === 'RECEIPT_UPLOAD_UNAVAILABLE'
            ? '上傳未完成，原照片已保留。網路恢復後按「重試上傳」，不用重拍。'
            : (error?.message || '暫時無法送出收據。原照片已保留，請稍後再試。'),
        true
      );
    } finally {
      finishFeedback?.();
      if (!submitted) {
        state.busy = false;
        if (ticketFields) ticketFields.disabled = false;
        [submit, cancel, close, imageInput].forEach((button) => { if (button) button.disabled = false; });
        [retake, discard].forEach(button => { if (button) button.disabled = false; });
        if (submit) submit.textContent = errorRetryLabel;
        if (state.accessible ? !snapshotModeAllowed() : !ordinaryReceiptAllowed()) closeModal();
      }
    }
  }

  function inDatePreview() {
    return Boolean(document.getElementById('bookingView')?.hasAttribute?.('data-booking-date-preview'));
  }

  function ordinaryReceiptAllowed() {
    return state.bookingReceiptReviewEnabled && !inDatePreview();
  }

  function decorateCards() {
    // A pageshow refresh can bring the day list back before the shop's settings.
    state.decoratedDuringDatePreview = inDatePreview();
    const reviewAllowed = state.bookingReceiptReviewEnabled && !state.decoratedDuringDatePreview;
    document.querySelectorAll('#bookingList [data-booking-id]').forEach((card) => {
      const bookingId = String(card.dataset.bookingId || '');
      const meta = state.metadataByBooking.get(bookingId);
      card.querySelectorAll('[data-booking-receipt-control]').forEach((node) => node.remove());
      if (!bookingId || !meta) return;

      // The history accordion may already exist when receipt metadata arrives.
      // Keep actions before the disclosure, and receipt notes in its body;
      // if not yet organized, the normal accordion will place them later.
      const disclosure = card.querySelector(':scope > details.booking-history-native');
      const detailBody = disclosure?.querySelector(':scope > .booking-history-body') || card;
      const bound = meta.receipt?.status === 'bound';
      const awaitingReview = meta.receipt?.status === 'awaiting_review';
      const pending = meta.receipt?.status === 'pending_upload';

      if (bound) {
        const note = document.createElement('p');
        note.dataset.bookingReceiptControl = '1';
        note.className = 'booking-receipt-status is-bound';
        note.textContent = '收據已確認 · 服務完成';
        detailBody.append(note);
        return;
      }

      const canSubmitReceipt = reviewAllowed && Boolean(meta.canSubmitReceipt ?? meta.canComplete);

      if (awaitingReview) {
        const note = document.createElement('p');
        note.dataset.bookingReceiptControl = '1';
        note.className = 'booking-receipt-status';
        note.textContent = reviewAllowed
          ? '收據已送出 · 等待管理端確認；重新拍攝會覆蓋目前快照'
          : '收據已送出 · 等待管理端確認';
        detailBody.append(note);
      }

      if (canSubmitReceipt && card.classList.contains('status-confirmed')) {
        const actions = document.createElement('div');
        actions.dataset.bookingReceiptControl = '1';
        actions.className = 'booking-actions booking-receipt-card-actions';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'button button-dark';
        button.textContent = awaitingReview
          ? '重新拍攝並覆蓋收據'
          : pending
            ? '收據上傳未完成，重新拍攝'
            : '拍攝收據送出審核';
        button.addEventListener('click', () => {
          if (!card.isConnected || !button.isConnected || !session() ||
              !card.classList.contains('status-confirmed') || state.metadataByBooking.get(bookingId) !== meta) return;
          openModal(bookingId, meta.updatedAt);
        });
        actions.append(button);
        card.insertBefore(actions, disclosure);
      }
    });
  }

  function publishSnapshotRecords(submissions) {
    window.dispatchEvent(new CustomEvent('booking:receipts-updated', { detail: { submissions } }));
  }

  function invalidateReceiptList() {
    state.listGeneration += 1;
    state.listReads.clear();
    state.metadataByBooking.clear();
    document.querySelectorAll('[data-booking-receipt-control]').forEach(node => node.remove());
    publishSnapshotRecords([]);
  }

  function refreshListAndDecorate({ afterWrite = false } = {}) {
    const currentSession = session();
    if (!currentSession) return Promise.resolve(null);
    const targetId = snapshotModeActive ? '' : new URLSearchParams(window.location.search).get('receiptId') || '';
    const scope = snapshotModeActive ? 'snapshots' : targetId ? 'linked-snapshot' : 'bookings';
    const generation = state.listGeneration;
    const businessGeneration = window.BusinessContext?.generation;
    const pending = state.listReads.get(scope);
    if (!afterWrite && pending && pending.scope === scope && pending.targetId === targetId &&
      pending.idToken === currentSession.idToken && pending.businessGeneration === businessGeneration) return pending.promise;
    const read = {scope,targetId,idToken:currentSession.idToken,businessGeneration,promise:null};
    const isCurrent = () => state.listReads.get(scope) === read && generation === state.listGeneration
      && session()?.idToken === currentSession.idToken && window.BusinessContext?.generation === businessGeneration;
    state.listReads.set(scope, read);
    read.promise = (async () => {
      try {
        const data = await window.BookingSystem.request(
          currentSession.config,
          'booking',
          currentSession.idToken,
          'user.booking.receipt.list',
          {activeHistory:true,receiptScope:scope,...(targetId ? {receiptId:targetId} : {})}
        );
        // A response from a previous mode, tenant or member cannot update this UI.
        if (!isCurrent()) return null;
        if (scope === 'bookings') {
          state.metadataByBooking.clear();
          (Array.isArray(data?.bookings) ? data.bookings : []).forEach(item => {
            state.metadataByBooking.set(String(item.bookingId || ''), item);
          });
          decorateCards();
        } else {
          const rows = Array.isArray(data?.submissions) ? data.submissions : [];
          publishSnapshotRecords(targetId ? rows.filter(row => row?.receiptId === targetId) : rows);
        }
        return data;
      } catch (error) {
        if (!isCurrent()) return null;
        console.warn('booking receipt list failed', error);
        if (scope !== 'bookings') window.dispatchEvent(new CustomEvent('booking:receipt-load-error'));
        return null;
      } finally {
        if (state.listReads.get(scope) === read) state.listReads.delete(scope);
      }
    })();
    return read.promise;
  }

  window.BookingReceipts = Object.freeze({
    openAccessible,
    beginSnapshotMode,
    // The tutorial reads only the authoritative boolean, never enters real snapshot mode.
    getPracticeSnapshotLocationPolicy: async () => (await loadSnapshotPolicy(false)).snapshotLocationRequired,
    endSnapshotMode,
    openAccessibleE2ESnapshot,
    openBooking: openModal,
    practiceGuideState:()=>validReceiptPractice()&&receiptVisible()?(state.practiceSubmitted?'complete':'active'):null,
    stopNativePractice:()=>{if(state.practiceGeneration)closeModal();if(snapshotModeActive||practiceModeReady||modeLocationRequired!==null)endSnapshotMode();},
    refresh: refreshListAndDecorate,
  });
  document.addEventListener('keydown', (event) => {
    const modal = document.getElementById('bookingReceiptModal');
    if (event.key === 'Escape' && modal && !modal.classList.contains('hidden')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeModal();
    }
  });
  window.addEventListener('DOMContentLoaded', ensureModal);
  function updateReceiptHelp(){
    const help=document.querySelector('#bookingReceiptModal .booking-receipt-help');if(!help)return;
    const records=[window.BusinessContext?.allows?.('membership')!==false?'服務時間':'',window.BusinessContext?.allows?.('points')!==false?'點數':''].filter(Boolean);
    help.textContent=state.accessible?'拍下本次收據並送出即可，不必填寫預約。管理員核對服務項目後，才會完成服務登記'+(records.length?'並記錄'+records.join('與'):'')+'。等待登記時重新拍攝，會取代目前收據。':'預約確認後即可拍攝收據。重新上傳會覆蓋目前快照；管理員核對前不會完成預約。';
  }
  window.addEventListener('business:features-changed',()=>{
    state.featureGeneration++;
    state.prepared=null;state.requestId='';state.uploaded=false;
    updateReceiptHelp();
    for(const check of document.querySelectorAll('[data-snapshot-id]')){
      if(window.BusinessContext?.allowsBenefit?.(check.dataset.snapshotKind)===false){
        check.checked=false;check.disabled=true;check.closest('.snapshot-ticket-option')?.remove();
      }
    }
    if(state.accessible&&!snapshotModeAllowed()){
      if(!state.busy&&!document.getElementById('bookingReceiptModal')?.classList.contains('hidden'))closeModal();
      return;
    }
    if(state.busy){const summary=document.getElementById('snapshotTicketSelectionSummary');if(summary)summary.textContent='功能設定已更新，正在重新確認可用項目。';}
    if(state.accessible&&!state.busy)void loadSnapshotTickets();
  });
  window.addEventListener('pagehide', () => {
    state.photoGeneration += 1;
    endSnapshotMode();
    stopCamera();
  });
  window.addEventListener('qr-scan-dialog:opening', () => {
    if (!document.getElementById('bookingReceiptModal')?.classList.contains('hidden') && !state.busy) closeModal();
  });
  window.addEventListener('member:access-ended', () => {
    endSnapshotMode();
    state.listMemberId = '';
    invalidateReceiptList();
    state.busy = false;
    closeModal();
  });
  window.addEventListener('booking:member-loaded', event => {
    const memberId = String(event.detail?.profile?.lineUserId || '');
    if (memberId === state.listMemberId) return;
    state.listMemberId = memberId;
    invalidateReceiptList();
  });
  function setBookingReceiptPolicy(enabled) {
    if (typeof enabled !== 'boolean' || enabled === state.bookingReceiptReviewEnabled) return;
    state.bookingReceiptReviewEnabled = enabled;
    if (!enabled && !state.accessible && state.selectedBookingId) {
      state.featureGeneration++;
      stopCamera();
      if (!state.busy) closeModal();
    }
    decorateCards();
  }
  window.addEventListener('booking:settings-updated', event => {
    setBookingReceiptPolicy(event.detail?.settings?.bookingReceiptReviewEnabled);
  });
  window.addEventListener('booking:view-shown', () => {
    if (state.decoratedDuringDatePreview) decorateCards();
  });
  window.addEventListener('booking:bookings-rendered', event => {
    if (event.detail?.recordsOnly) decorateCards();
    else void refreshListAndDecorate();
  });
  window.addEventListener('pageshow', () => {
    if (!document.getElementById('bookingView')?.classList.contains('hidden')) void refreshListAndDecorate();
  });
})();
