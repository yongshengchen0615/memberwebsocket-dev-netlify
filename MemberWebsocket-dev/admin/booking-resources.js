(() => {
  'use strict';

  const state = {
    config: null,
    idToken: '',
    data: null,
    serviceCatalog: [],
    serviceCatalogRevision: 0,
    loading: false,
    savingSettings: false,
    savingTechnician: false,
    technicianTab: 'active',
    restoringTechnicianId: '',
    disablingTechnicianId: '',
    initialized: false,
    applicants: [],
    applicantsScope: '',
    rosterAttempt: null,
    lifecycleAttempt: null,
    lifecycleBusy: false,
  };

  const STORE_SERVICE_ID = '00000000-0000-4000-8000-000000000010';

  function bookingGranted() { return window.BusinessWorkspace?.allows?.('booking') !== false; }

  const ids = {
    section: 'bookingAdminResourceSettings',
    message: 'bookingAdminResourceMessage',
    settingsForm: 'bookingAdminPartySizeForm',
    maxPartySize: 'bookingAdminMaxPartySize',
    primaryTechnician: 'bookingAdminPrimaryTechnician',
    requirePrimaryTechnician: 'bookingAdminRequirePrimaryTechnician',
    settingsSave: 'bookingAdminSavePartySizeButton',
    technicianForm: 'bookingAdminTechnicianForm',
    technicianId: 'bookingAdminTechnicianId',
    applicant: 'bookingAdminTechnicianApplicant',
    technicianExpectedUpdatedAt: 'bookingAdminTechnicianExpectedUpdatedAt',
    technicianName: 'bookingAdminTechnicianName',
    technicianSortOrder: 'bookingAdminTechnicianSortOrder',
    technicianGender: 'bookingAdminTechnicianGender',
    technicianServices: 'bookingAdminTechnicianServices',
    technicianActive: 'bookingAdminTechnicianActive',
    technicianTitle: 'bookingAdminTechnicianFormTitle',
    technicianSave: 'bookingAdminSaveTechnicianButton',
    technicianNew: 'bookingAdminNewTechnicianButton',
    technicianList: 'bookingAdminTechnicianList',
    technicianEmpty: 'bookingAdminTechnicianEmpty',
    technicianEmptyText: 'bookingAdminTechnicianEmptyText',
    technicianActiveTab: 'bookingAdminTechnicianActiveTab',
    technicianDisabledTab: 'bookingAdminTechnicianDisabledTab',
    technicianActiveCount: 'bookingAdminTechnicianActiveCount',
    technicianDisabledCount: 'bookingAdminTechnicianDisabledCount',
    technicianModal: 'bookingAdminTechnicianModal',
    technicianModalClose: 'bookingAdminTechnicianModalClose',
    technicianModalCancel: 'bookingAdminTechnicianModalCancel',
    technicianModalMessage: 'bookingAdminTechnicianModalMessage',
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  function init() {
    if (startWhenReady()) return;

    const observer = new MutationObserver(() => {
      if (startWhenReady()) observer.disconnect();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    window.setTimeout(() => observer.disconnect(), 30000);
  }

  function startWhenReady() {
    if (state.initialized) return true;
    if (!mount()) return false;

    state.initialized = true;
    bind();
    observeBookingPanel();
    window.addEventListener('member-admin:features-updated', () => {
      if (!bookingGranted()) {
        clearRevokedTechnicianData();
        return;
      }
      if (state.idToken && !state.loading) void refresh(false);
    });
    document.addEventListener('technician-applications-updated', ({ detail }) => {
      const business = String(window.BusinessContext?.slug || state.config?.business || '');
      if (!bookingGranted() || !business || detail?.business !== business || !Array.isArray(detail.applicants)) return;
      state.applicantsScope = business;
      state.applicants = detail.applicants.filter(applicant => typeof applicant?.id === 'string' && applicant.id && typeof applicant.displayName === 'string');
      renderApplicantChoices();
    });
    // The booking panel already rereads the catalog after a successful save.
    // Reuse it rather than waiting for a separate resources reload/tab change.
    window.addEventListener('member-admin:booking-services-updated', (event) => {
      if (!bookingGranted() || !Array.isArray(event.detail?.services)) return;
      state.serviceCatalogRevision += 1;
      updateTechnicianServiceCatalog(event.detail.services.filter(service => service?.isActive === true));
    });
    boot();
    return true;
  }

  function mount() {
    if (document.getElementById(ids.section)) return true;
    const host = document.getElementById('bookingAdminTechnicianMount');
    if (!host) return false;

    const section = document.createElement('section');
    section.id = ids.section;
    section.className = 'booking-admin-resource-settings';
    section.setAttribute('aria-labelledby', 'bookingAdminResourceSettingsTitle');
    section.innerHTML = `
      <div class="booking-admin-section-heading booking-admin-resource-heading">
        <div>
          <p class="kicker">Capacity & technicians</p>
          <h3 id="bookingAdminResourceSettingsTitle">技師設定</h3>
          <p>管理預約成立條件、每筆人數上限與公開技師。</p>
        </div>
        <button id="bookingAdminResourceRefreshButton" class="button button-outline" type="button">更新設定</button>
      </div>

      <div class="booking-admin-resource-grid booking-admin-resource-grid-single">
        <form id="${ids.settingsForm}" class="booking-admin-resource-box booking-admin-policy-form" novalidate>
          <div class="booking-admin-policy-heading">
            <strong>預約成立條件</strong>
            <small>先決定是否限制主要技師，再設定人數與回饋對象。</small>
          </div>
          <label class="booking-admin-resource-toggle booking-admin-policy-toggle">
            <input id="${ids.requirePrimaryTechnician}" type="checkbox" aria-describedby="bookingAdminPrimaryRequirementHint" checked>
            <span><strong>必須預約主要技師才能成立預約</strong><small id="bookingAdminPrimaryRequirementHint">每筆預約至少一位服務對象須選擇主要技師。</small></span>
          </label>
          <div class="booking-admin-policy-fields">
            <label>主要技師
              <select id="${ids.primaryTechnician}" aria-label="主要技師" aria-describedby="bookingAdminPrimaryRewardHint"></select>
              <small>關閉成立條件後，仍可保留主要技師。</small>
            </label>
            <label>每筆預約最多人數
              <span class="booking-admin-policy-number">
                <input id="${ids.maxPartySize}" type="number" min="1" max="10" step="1" value="1" inputmode="numeric" aria-label="每筆預約最多人數" aria-describedby="bookingAdminPartySizeHint" required>
                <span aria-hidden="true">人</span>
              </span>
              <small id="bookingAdminPartySizeHint">可設定 1–10 人。</small>
            </label>
          </div>
          <p id="bookingAdminPrimaryRewardHint" class="booking-admin-policy-note"><strong>回饋計算</strong>只有主要技師的服務列入集點與會員服務時間；其他技師或現場安排不列入。</p>
          <div class="booking-admin-policy-actions">
            <p>儲存後套用於新建及修改預約。<br>既有預約不會自動改寫。</p>
            <button id="${ids.settingsSave}" class="button button-dark" type="submit">儲存預約設定</button>
          </div>
        </form>
      </div>

      <div id="${ids.message}" class="form-message hidden" role="status" aria-live="polite"></div>
      <div class="booking-admin-resource-list-heading">
        <div><strong>技師清單</strong></div>
        <button id="${ids.technicianNew}" class="button button-dark" type="button">＋ 新增技師</button>
      </div>
      <div class="booking-admin-technician-tabs" role="tablist" aria-label="技師狀態">
        <button id="${ids.technicianActiveTab}" class="booking-admin-technician-tab active" type="button" role="tab" aria-selected="true" data-tab="active">
          已公開 <span id="${ids.technicianActiveCount}">0</span>
        </button>
        <button id="${ids.technicianDisabledTab}" class="booking-admin-technician-tab" type="button" role="tab" aria-selected="false" data-tab="disabled">
          已停用 <span id="${ids.technicianDisabledCount}">0</span>
        </button>
      </div>
      <div id="${ids.technicianList}" class="booking-admin-technician-list" role="tabpanel"></div>
      <div id="${ids.technicianEmpty}" class="empty-state compact hidden">
        <span aria-hidden="true">○</span><p id="${ids.technicianEmptyText}">目前沒有已公開的技師。</p>
      </div>`;

    host.appendChild(section);

    if (!document.getElementById(ids.technicianModal)) {
      const modal = document.createElement('div');
      modal.id = ids.technicianModal;
      modal.className = 'booking-admin-modal hidden';
      modal.setAttribute('role', 'dialog');
      modal.setAttribute('aria-modal', 'true');
      modal.setAttribute('aria-labelledby', ids.technicianTitle);
      modal.innerHTML = `
        <div class="booking-admin-modal-card booking-admin-technician-modal-card">
          <div class="booking-admin-modal-heading">
            <div class="booking-admin-technician-heading-copy"><p class="kicker">Technician editor</p><h2 id="${ids.technicianTitle}">新增技師</h2><p>設定基本資料、可服務項目與公開狀態。</p></div>
            <button id="${ids.technicianModalClose}" class="booking-admin-modal-close" type="button" aria-label="關閉">×</button>
          </div>

          <form id="${ids.technicianForm}" class="booking-admin-form booking-admin-technician-modal-form" novalidate>
            <input id="${ids.technicianId}" type="hidden">
            <input id="${ids.technicianExpectedUpdatedAt}" type="hidden">
            <section class="booking-admin-technician-section" aria-labelledby="bookingAdminTechnicianIdentityHeading">
              <div class="booking-admin-technician-section-heading">
                <h3 id="bookingAdminTechnicianIdentityHeading">基本資料</h3>
                <span>01</span>
              </div>
              <div class="booking-admin-form-grid booking-admin-technician-identity-fields">
                <label>技師名稱
                  <input id="${ids.technicianName}" type="text" maxlength="80" placeholder="例如：小林" required>
                </label>
                <label>顯示排序
                  <input id="${ids.technicianSortOrder}" type="number" min="0" max="9999" step="1" value="0" required>
                  <small>數字越小，顯示越前面。</small>
                </label>
              </div>
              <label id="bookingAdminTechnicianApplicantField" class="hidden" hidden>分配已核准的 LINE 技師
                <select id="${ids.applicant}"></select>
                <small>可分配已核准且尚未分配的人員。選擇後請確認下方的可服務項目。</small>
              </label>
              <div id="bookingAdminTechnicianUnlink" hidden></div>
              <label class="booking-admin-technician-gender-field">技師性別
                <select id="${ids.technicianGender}" required>
                  <option value="unspecified">未設定（舊技師）</option>
                  <option value="male">男性技師</option>
                  <option value="female">女性技師</option>
                </select>
                <small>部分項目類型限制女性顧客只能預約女性技師，請依實際資料設定。</small>
              </label>
            </section>
            <fieldset class="booking-admin-technician-services">
              <legend>可提供的預約服務</legend>
              <p>依項目類型分類，勾選這位技師實際能承接的服務。</p>
              <div class="booking-admin-technician-service-toolbar">
                <output id="bookingAdminTechnicianServicesCount" aria-live="polite">已選 0 / 共 0 項</output>
                <div class="booking-admin-technician-service-quick-actions" role="group" aria-label="服務快速勾選">
                  <button type="button" data-technician-select="all">全選</button>
                  <button type="button" data-technician-select="none">清除</button>
                </div>
              </div>
              <div id="${ids.technicianServices}" class="booking-admin-technician-service-list"></div>
            </fieldset>
            <section class="booking-admin-technician-section booking-admin-technician-publication" aria-label="公開狀態">
              <label class="booking-admin-toggle">
                <input id="${ids.technicianActive}" type="checkbox" checked>
                <span><strong>公開給會員預約</strong><small>關閉後會移到「已停用」；主要技師不可直接停用，請先變更主要技師。</small></span>
              </label>
            </section>
            <div id="${ids.technicianModalMessage}" class="form-message hidden" role="status" aria-live="polite"></div>
            <div class="booking-admin-modal-actions booking-admin-technician-modal-actions">
              <button id="${ids.technicianModalCancel}" class="button button-outline" type="button">取消</button>
              <button id="${ids.technicianSave}" class="button button-dark" type="submit">儲存技師</button>
            </div>
          </form>
        </div>`;
      document.body.appendChild(modal);
    }
    return true;
  }

  function bind() {
    document.getElementById(ids.settingsForm)?.addEventListener('submit', saveSettings);
    document.getElementById(ids.requirePrimaryTechnician)?.addEventListener('change', renderRequirementHint);
    document.getElementById(ids.technicianForm)?.addEventListener('submit', saveTechnician);
    document.getElementById(ids.technicianServices)?.addEventListener('change', updateTechnicianServiceCount);
    document.getElementById(ids.technicianForm)?.addEventListener('click', (event) => {
      const action = event.target?.closest?.('[data-technician-select]')?.dataset.technicianSelect;
      if (action !== 'all' && action !== 'none') return;
      for (const checkbox of document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]') || []) checkbox.checked = action === 'all';
      updateTechnicianServiceCount();
    });
    document.getElementById(ids.technicianNew)?.addEventListener('click', openNewTechnicianModal);
    document.getElementById(ids.technicianModalClose)?.addEventListener('click', closeTechnicianModal);
    document.getElementById(ids.technicianModalCancel)?.addEventListener('click', closeTechnicianModal);
    document.getElementById(ids.technicianActiveTab)?.addEventListener('click', () => setTechnicianTab('active'));
    document.getElementById(ids.technicianDisabledTab)?.addEventListener('click', () => setTechnicianTab('disabled'));
    document.getElementById(ids.technicianModal)?.addEventListener('click', (event) => {
      if (event.target === event.currentTarget && window.matchMedia('(max-width: 768px)').matches) closeTechnicianModal();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !document.getElementById(ids.technicianModal)?.classList.contains('hidden')) closeTechnicianModal();
    });
    document.getElementById('bookingAdminResourceRefreshButton')?.addEventListener('click', () => refresh(true));
  }

  function observeBookingPanel() {
    const panel = document.getElementById('technicianPanel');
    if (!panel) return;
    let wasVisible = !panel.hidden && !panel.classList.contains('hidden');
    const observer = new MutationObserver(() => {
      const visible = !panel.hidden && !panel.classList.contains('hidden');
      if (visible && !wasVisible) refresh(false);
      wasVisible = visible;
    });
    observer.observe(panel, { attributes: true, attributeFilter: ['class', 'hidden'] });
  }

  async function boot() {
    try {
      state.idToken = await waitForToken();
      if (bookingGranted()) await refresh(false);
    } catch (error) {
      showMessage(error?.message || '無法載入預約人數與技師設定。', 'error');
    }
  }

  async function waitForToken() {
    if (!window.MemberAdminSession || typeof window.MemberAdminSession.wait !== 'function') {
      throw clientError('AUTH_REQUIRED', '管理端登入服務尚未準備完成。');
    }
    const session = await window.MemberAdminSession.wait();
    state.config = session.config;
    return String(session.idToken || '');
  }

  async function request(action, payload = {}, write = false) {
    if (!bookingGranted()) throw clientError('FEATURE_DISABLED', '預約功能尚未開通，請聯絡總管理員。');
    if (!state.config || !state.idToken) state.idToken = await waitForToken();
    const endpoint = `${String(state.config?.supabaseUrl || '').replace(/\/$/, '')}/functions/v1/booking-group-api`;
    if (!state.config?.supabaseUrl || !state.config?.supabasePublishableKey) throw clientError('CONFIG_ERROR', '預約服務設定不完整，請重新整理後再試。');

    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), write ? 30000 : 15000);
    try {
      const response = await fetch(endpoint, {
        method: 'POST', cache: 'no-store', signal: controller.signal,
        headers: { 'Content-Type': 'application/json', apikey: String(state.config.supabasePublishableKey) },
        body: JSON.stringify({ ...payload, action, clientType: 'admin', idToken: state.idToken,
           ...(window.BusinessContext?.slug || state.config.business ? { business: String(window.BusinessContext?.slug || state.config.business) } : {}),
         }),
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; }
      catch { throw clientError('API_RESPONSE_ERROR', '預約設定服務回傳格式不正確。'); }
      if (!response.ok || data?.ok !== true) throw clientError(String(data?.error?.code || 'API_ERROR'), String(data?.error?.message || '預約設定服務拒絕此操作。'));
      return data.data || {};
    } catch (error) {
      if (error?.name === 'AbortError') throw clientError('TIMEOUT', '預約設定服務逾時，請稍後再試。');
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  async function refresh(showFeedback) {
    if (!bookingGranted()) { state.data = null; return; }
    if (state.loading) return;
    state.loading = true;
    const catalogRevision = state.serviceCatalogRevision;
    const scopeGeneration = window.BusinessContext?.generation;
    const button = document.getElementById('bookingAdminResourceRefreshButton');
    if (button) { button.disabled = true; button.textContent = '更新中…'; }
    try {
      const data = await request('admin.booking.resources.bootstrap');
      if (scopeGeneration !== window.BusinessContext?.generation) return;
      if (!bookingGranted()) { state.data = null; return; }
      state.data = {
        settings: data.settings || {},
        technicians: Array.isArray(data.technicians) ? data.technicians : [],
      };
      // A pre-save resource response can arrive after the newer catalog event.
      if (catalogRevision === state.serviceCatalogRevision && Array.isArray(data.services)) {
        updateTechnicianServiceCatalog(data.services);
      }
      document.getElementById(ids.maxPartySize).value = String(Number(state.data.settings.maxPartySize) || 1);
      document.getElementById(ids.requirePrimaryTechnician).checked = state.data.settings.requirePrimaryTechnician !== false;
      renderRequirementHint();
      renderPrimaryOptions();
      renderTechnicians();
      if (showFeedback) showMessage('預約人數、主要技師與技師清單已更新。', 'success');
    } catch (error) {
      showMessage(error?.message || '無法更新預約人數與技師設定。', 'error');
    } finally {
      state.loading = false;
      if (button) { button.disabled = state.savingSettings; button.textContent = '更新設定'; }
    }
  }

  function renderPrimaryOptions() {
    const select = document.getElementById(ids.primaryTechnician);
    if (!select) return;
    const current = String(state.data?.settings?.primaryTechnicianId || '');
    const active = (state.data?.technicians || []).filter((item) => item.isActive).slice().sort(sortTechnicians);
    select.replaceChildren();
    const empty = document.createElement('option');
    empty.value = '';
    empty.textContent = active.length ? (document.getElementById(ids.requirePrimaryTechnician)?.checked ? '請選擇主要技師' : '不指定主要技師') : '請先新增開放中的技師';
    select.appendChild(empty);
    active.forEach((technician) => {
      const option = document.createElement('option');
      option.value = technician.technicianId;
      option.textContent = technician.name;
      select.appendChild(option);
    });
    select.value = active.some((item) => item.technicianId === current) ? current : '';
    select.disabled = active.length === 0;
  }

  function renderRequirementHint() {
    const required = document.getElementById(ids.requirePrimaryTechnician)?.checked;
    const hint = document.getElementById('bookingAdminPrimaryRequirementHint');
    if (hint) hint.textContent = required
      ? '每筆預約至少一位服務對象須選擇主要技師。'
      : '不必預約主要技師，可選其他開放技師或現場安排。';
    const select = document.getElementById(ids.primaryTechnician);
    if (select && !select.disabled && select.options[0]) select.options[0].textContent = required ? '請選擇主要技師' : '不指定主要技師';
  }

  async function saveSettings(event) {
    event.preventDefault();
    if (state.savingSettings) return;
    const value = Number(document.getElementById(ids.maxPartySize)?.value);
    const primaryTechnicianId = String(document.getElementById(ids.primaryTechnician)?.value || '');
    const requirePrimaryTechnician = document.getElementById(ids.requirePrimaryTechnician).checked;
    if (!Number.isInteger(value) || value < 1 || value > 10) return showMessage('預約人數上限必須是 1–10 的整數。', 'error');
    if (requirePrimaryTechnician && !primaryTechnicianId) return showMessage('請選擇主要技師。', 'error');

    const button = document.getElementById(ids.settingsSave);
    const refreshButton = document.getElementById('bookingAdminResourceRefreshButton');
    if (refreshButton) refreshButton.disabled = true;
    state.savingSettings = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '儲存中…');
    try {
      const result = await request('admin.booking.resources.settings.save', {
        maxPartySize: value,
        primaryTechnicianId,
        requirePrimaryTechnician,
        expectedUpdatedAt: state.data?.settings?.updatedAt || undefined,
      }, true);
      state.data = state.data || { settings: {}, technicians: [] };
      state.data.settings = result.settings || { ...state.data.settings, maxPartySize: value, primaryTechnicianId, requirePrimaryTechnician };
      renderPrimaryOptions();
      renderTechnicians();
      const primary = (state.data.technicians || []).find((item) => item.technicianId === state.data.settings.primaryTechnicianId);
      showMessage(primary ? `預約設定已儲存；主要技師為 ${primary.name}，${requirePrimaryTechnician ? '必須預約主要技師才能成立預約' : '不必預約主要技師也能成立預約'}。` : '預約設定已儲存；不必預約主要技師也能成立預約，可由現場安排。', 'success');
    } catch (error) {
      showMessage(error?.code === 'CONFLICT' ? '預約設定已被其他管理者更新，已重新載入最新資料。' : error?.message || '預約設定儲存失敗。', 'error');
      if (error?.code === 'CONFLICT') await refresh(false);
    } finally {
      state.savingSettings = false;
      finishPending?.();
      if (refreshButton) refreshButton.disabled = state.loading;
      setButtonBusy(button, false, '儲存預約設定');
    }
  }

  async function saveTechnician(event) {
    event.preventDefault();
    if (state.savingTechnician || state.lifecycleBusy) return;
    const name = String(document.getElementById(ids.technicianName)?.value || '').trim();
    const sortOrder = Number(document.getElementById(ids.technicianSortOrder)?.value);
    const gender = String(document.getElementById(ids.technicianGender)?.value || 'unspecified');
    const allowedServiceIds = [...(document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]:checked') || [])].map((node) => node.value);
    if (Boolean(document.getElementById(ids.technicianActive)?.checked) && !allowedServiceIds.length) return showTechnicianModalMessage('公開技師前，請至少勾選一項可預約服務。', 'error');
    if (!name) return showMessage('請輸入技師名稱。', 'error');
    if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 9999) return showMessage('技師排序必須是 0–9999 的整數。', 'error');

    const technicianId = document.getElementById(ids.technicianId)?.value || undefined;
    const applicantId = document.getElementById(ids.applicant)?.value || '';
    const expectedUpdatedAt = document.getElementById(ids.technicianExpectedUpdatedAt)?.value || undefined;
    const business = String(window.BusinessContext?.slug || state.config?.business || '');
    const scopeGeneration = window.BusinessContext?.generation;
    const stillCurrent = () => bookingGranted() && scopeGeneration === window.BusinessContext?.generation &&
      business === String(window.BusinessContext?.slug || state.config?.business || '');
    const button = document.getElementById(ids.technicianSave);
    state.savingTechnician = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '儲存中…');
    try {
      const fields = { name, sortOrder, gender, allowedServiceIds, isActive: Boolean(document.getElementById(ids.technicianActive)?.checked) };
      if (applicantId) {
        const managerRequest = window.TechnicianPortalAdmin?.managerRequest?.(business);
        if (!managerRequest) throw clientError('TECHNICIAN_SETTINGS_UNAVAILABLE', '無法取得技師申請設定，請重新整理後再試。');
        const action = technicianId ? 'platform.technician.roster.update' : 'platform.technician.roster.create';
        const payload = { applicantId, ...(technicianId ? { technicianId, expectedUpdatedAt } : {}), ...fields };
        const signature = JSON.stringify([business, action, payload]);
        const eligible = business === state.applicantsScope && state.applicants.some(applicant =>
          applicant.id === applicantId && applicant.status === 'approved' && !applicant.technicianId);
        // On a lost response, replay the same request ID even if the committed
        // assignment has already disappeared from the available choices.
        if (!eligible && state.rosterAttempt?.signature !== signature)
          throw clientError('TECHNICIAN_APPLICANT_UNAVAILABLE', '這位申請人已不在可分配清單。請重新選擇。');
        if (state.rosterAttempt?.signature !== signature) state.rosterAttempt = { signature, requestId: crypto.randomUUID() };
        const result = await managerRequest(action, { ...payload, requestId: state.rosterAttempt.requestId });
        if (!stillCurrent()) return;
        if (!(result?.createdTechnicianId || result?.updatedTechnicianId || result?.technicianId || result?.technician?.technicianId)) throw clientError('API_RESPONSE_ERROR', '無法確認技師分配結果，請以相同資料再試。');
        state.rosterAttempt = null;
        state.applicants = state.applicants.filter(applicant => applicant.id !== applicantId);
        closeTechnicianModal(true);
        await refresh(false);
        if (stillCurrent()) {
          window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
          showMessage('技師資料與可服務項目已儲存，LINE 人員已分配。', 'success');
        }
        return;
      }
      const result = await request('admin.booking.resources.technician.save', {
        technicianId,
        expectedUpdatedAt,
        ...fields,
      }, true);
      if (!stillCurrent()) return;
      const saved = result.technician;
      if (!saved?.technicianId) throw clientError('API_RESPONSE_ERROR', '無法確認技師儲存結果。');
      state.data = state.data || { settings: {}, technicians: [] };
      const rows = Array.isArray(state.data.technicians) ? state.data.technicians : [];
      const index = rows.findIndex((item) => item.technicianId === saved.technicianId);
      if (index >= 0) rows[index] = saved; else rows.push(saved);
      rows.sort(sortTechnicians);
      state.data.technicians = rows;
      renderPrimaryOptions();
      renderTechnicians();
      closeTechnicianModal(true);
      const needsPrimary = state.data.settings?.requirePrimaryTechnician !== false && !state.data.settings?.primaryTechnicianId && rows.some((item) => item.isActive);
      showMessage(needsPrimary ? '技師已儲存。請在「主要技師」選擇一位並儲存預約設定。' : '技師設定已儲存。', needsPrimary ? 'error' : 'success');
    } catch (error) {
      if (!stillCurrent()) return;
      showTechnicianModalMessage(error?.code === 'CONFLICT' ? '技師資料已被其他管理者更新，請重新開啟技師資料。' : error?.message || '技師設定儲存失敗。', 'error');
      if (error?.code === 'CONFLICT') await refresh(false);
    } finally {
      state.savingTechnician = false;
      finishPending?.();
      setButtonBusy(button, false, document.getElementById(ids.technicianId)?.value ? '儲存修改' : '儲存技師');
    }
  }

  function renderTechnicians() {
    const list = document.getElementById(ids.technicianList);
    if (!list) return;

    const allRows = Array.isArray(state.data?.technicians) ? state.data.technicians.slice().sort(sortTechnicians) : [];
    const activeRows = allRows.filter((item) => item.isActive);
    const disabledRows = allRows.filter((item) => !item.isActive);
    const rows = state.technicianTab === 'disabled' ? disabledRows : activeRows;
    const primaryId = String(state.data?.settings?.primaryTechnicianId || '');

    document.getElementById(ids.technicianActiveCount).textContent = String(activeRows.length);
    document.getElementById(ids.technicianDisabledCount).textContent = String(disabledRows.length);

    const activeTab = document.getElementById(ids.technicianActiveTab);
    const disabledTab = document.getElementById(ids.technicianDisabledTab);
    activeTab?.classList.toggle('active', state.technicianTab === 'active');
    disabledTab?.classList.toggle('active', state.technicianTab === 'disabled');
    activeTab?.setAttribute('aria-selected', state.technicianTab === 'active' ? 'true' : 'false');
    disabledTab?.setAttribute('aria-selected', state.technicianTab === 'disabled' ? 'true' : 'false');

    list.replaceChildren();
    document.getElementById(ids.technicianEmpty)?.classList.toggle('hidden', rows.length !== 0);
    const emptyText = document.getElementById(ids.technicianEmptyText);
    if (emptyText) {
      emptyText.textContent = state.technicianTab === 'disabled'
        ? '目前沒有已停用的技師。'
        : '目前沒有已公開的技師。';
    }

    rows.forEach((technician) => {
      const row = document.createElement('div');
      row.className = `booking-admin-technician-row${technician.isActive ? '' : ' inactive'}`;

      const edit = document.createElement('button');
      edit.type = 'button';
      edit.className = 'booking-admin-technician-row-main';
      edit.dataset.bookingAdminAction = 'edit-technician';
      edit.setAttribute('aria-label', `編輯技師 ${technician.name || ''}`);

      const copy = document.createElement('span');
      const name = document.createElement('strong');
      name.textContent = String(technician.name || '未命名技師');
      const meta = document.createElement('small');
      const tags = [`排序 ${Number(technician.sortOrder) || 0}`, technician.isActive ? '已公開' : '已停用'];
      if (technician.technicianId === primaryId) tags.push('主要技師');
      tags.push(technician.gender === 'female' ? '女性技師' : technician.gender === 'male' ? '男性技師' : '性別未設定');
      tags.push(Array.isArray(technician.allowedServiceIds) ? `可服務 ${technician.allowedServiceIds.length} 項` : '沿用全部項目');
      meta.textContent = tags.join(' · ');
      copy.append(name, meta);

      const badge = document.createElement('span');
      badge.className = `booking-admin-resource-status ${technician.isActive ? 'active' : 'inactive'}`;
      badge.textContent = technician.technicianId === primaryId ? '主要' : technician.isActive ? '公開' : '停用';
      edit.append(copy, badge);
      edit.addEventListener('click', () => openEditTechnicianModal(technician));
      row.append(edit);

      const statusBusy = Boolean(state.restoringTechnicianId || state.disablingTechnicianId || state.lifecycleBusy);
      const statusAction = document.createElement('button');
      statusAction.type = 'button';
      statusAction.className = 'button button-outline booking-admin-technician-status-action';
      statusAction.dataset.bookingAdminAction = technician.isActive ? 'disable-technician' : 'restore-technician';

      if (technician.isActive) {
        const isPrimary = technician.technicianId === primaryId;
        statusAction.textContent = state.disablingTechnicianId === technician.technicianId ? '停用中…' : '停用';
        statusAction.disabled = statusBusy || isPrimary;
        if (isPrimary) {
          statusAction.title = '主要技師需先改指定其他技師後才能停用';
          statusAction.setAttribute('aria-label', `主要技師 ${technician.name || ''} 需先更換主要技師才能停用`);
        } else {
          statusAction.addEventListener('click', () => disableTechnician(technician, statusAction));
        }
      } else {
        statusAction.textContent = state.restoringTechnicianId === technician.technicianId ? '恢復中…' : '恢復公開';
        statusAction.disabled = statusBusy;
        statusAction.addEventListener('click', () => restoreTechnician(technician, statusAction));
      }

      row.append(statusAction);
      if (!technician.isActive && lifecycleManager()?.request) {
        row.append(rosterLifecycleControl('remove', technician));
      }
      list.append(row);
    });
  }

  function lifecycleManager() {
    const business = String(window.BusinessContext?.slug || state.config?.business || '');
    return business ? { business, request:window.TechnicianPortalAdmin?.managerRequest?.(business), generation:window.BusinessContext?.generation } : null;
  }

  function rosterLifecycleControl(mode, technician, applicationId = '') {
    const root = document.createElement('div');
    root.className = 'booking-admin-technician-lifecycle';
    const remove = mode === 'remove';
    const button = (label, classes) => {
      const el = document.createElement('button');
      el.type = 'button'; el.className = classes; el.textContent = label;
      return el;
    };
    const start = button(remove ? '移除' : '取消分配', 'button button-outline');
    start.dataset.bookingAdminAction = remove ? 'remove-technician' : 'unlink-technician';
    start.disabled = state.lifecycleBusy || !technician?.updatedAt;
    start.setAttribute('aria-expanded','false');
    const prompt = document.createElement('div');
    prompt.hidden = true;
    const note = document.createElement('p');
    note.textContent = remove
      ? '確定移除這位已停用技師？若仍有 LINE 分配，也會解除並移除原本的上班時間與休假。歷史預約會保留。'
      : '確定取消 LINE 技師分配？原本設定的上班時間與休假會移除，原申請仍維持已核准。';
    const back = button('返回', 'button button-outline');
    const confirm = button(remove ? '確定移除' : '確定取消分配', 'button button-dark');
    const setOpen = open => {
      start.setAttribute('aria-expanded',String(open));
      prompt.hidden = !open;
      (open ? confirm : start).focus();
    };
    start.addEventListener('click',()=>setOpen(true));
    back.addEventListener('click',()=>setOpen(false));
    confirm.addEventListener('click',()=>void applyRosterLifecycle(mode,technician,applicationId,confirm,back,start));
    prompt.append(note,back,confirm);
    root.append(start,prompt);
    return root;
  }

  async function applyRosterLifecycle(mode, row, applicationId, button, back, start) {
    const session = lifecycleManager();
    const remove = mode === 'remove';
    const technicianId = String(row?.technicianId || '');
    const expectedUpdatedAt = remove ? row?.updatedAt : document.getElementById(ids.technicianExpectedUpdatedAt)?.value;
    if (!bookingGranted() || !session?.request || !technicianId || !expectedUpdatedAt ||
        state.lifecycleBusy || state.savingTechnician || state.restoringTechnicianId || state.disablingTechnicianId) return;
    if (!remove && (document.getElementById(ids.technicianId)?.value !== technicianId ||
        session.business !== state.applicantsScope ||
        !state.applicants.some(a => a.id === applicationId && a.technicianId === technicianId))) return;
    const current = () => bookingGranted() && window.BusinessContext?.generation === session.generation &&
      String(window.BusinessContext?.slug || state.config?.business || '') === session.business;
    const action = 'platform.technician.roster.' + mode;
    const payload = { technicianId, expectedUpdatedAt, ...(remove ? {} : {expectedApplicationId:applicationId}) };
    const signature = JSON.stringify([session.business,action,payload]);
    if (state.lifecycleAttempt?.signature !== signature)
      state.lifecycleAttempt = {signature,requestId:crypto.randomUUID()};
    state.lifecycleBusy = true;
    button.disabled = back.disabled = start.disabled = true;
    const finishPending = window.AdminBookingUX?.begin?.();
    const message = (text,kind) => remove ? showMessage(text,kind) : showTechnicianModalMessage(text,kind);
    try {
      const result = await session.request(action,{...payload,requestId:state.lifecycleAttempt.requestId});
      if (!current()) return;
      if (result?.technicianId !== technicianId || (remove ? result.removed !== true : result.unlinked !== true || !result.updatedAt))
        throw clientError('API_RESPONSE_ERROR','無法確認操作結果，請以相同資料再試。');
      state.lifecycleAttempt = null;
      state.applicants = state.applicants.map(a=>a.technicianId === technicianId ? {...a,technicianId:null} : a);
      if (remove) {
        state.data.technicians = state.data.technicians.filter(a=>a.technicianId !== technicianId);
        renderPrimaryOptions();
        renderTechnicians();
      } else {
        const updated = state.data?.technicians?.find(a=>a.technicianId === technicianId);
        if (updated) updated.updatedAt = result.updatedAt;
        document.getElementById(ids.technicianExpectedUpdatedAt).value = result.updatedAt;
        renderApplicantChoices();
      }
      message(remove ? '技師已從名冊移除，歷史預約仍保留。' : '已取消分配並移除原上班時間與休假。','success');
      window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
      window.dispatchEvent(new CustomEvent('member-admin:booking-calendar-opened'));
      if (remove) document.getElementById(ids.technicianDisabledTab)?.focus();
      else document.getElementById(ids.applicant)?.focus();
    } catch (error) {
      if (current()) message(error?.message || '目前無法確認操作結果，請再試。','error');
      if (current() && error?.code === 'PLATFORM_CONFLICT') {
        state.lifecycleAttempt = null;
        window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
        await refresh(false);
      }
    } finally {
      state.lifecycleBusy = false;
      finishPending?.();
      button.disabled = back.disabled = start.disabled = false;
      if (remove && !button.isConnected && current()) renderTechnicians();
    }
  }

  function setTechnicianTab(tab) {
    state.technicianTab = tab === 'disabled' ? 'disabled' : 'active';
    renderTechnicians();
  }

  async function disableTechnician(technician, button) {
    const technicianId = String(technician?.technicianId || '');
    const expectedUpdatedAt = String(technician?.updatedAt || '');
    const primaryId = String(state.data?.settings?.primaryTechnicianId || '');
    if (!technicianId || !expectedUpdatedAt || state.disablingTechnicianId || state.restoringTechnicianId) return;
    if (technicianId === primaryId) {
      showMessage('主要技師不可直接停用，請先指定其他主要技師。', 'error');
      return;
    }

    state.disablingTechnicianId = technicianId;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '停用');
    if (button) button.textContent = '停用中…';
    try {
      const result = await request('admin.booking.resources.technician.save', {
        technicianId,
        expectedUpdatedAt,
        name: String(technician.name || '').trim(),
        sortOrder: Number(technician.sortOrder) || 0,
        isActive: false,
      }, true);
      const saved = result.technician;
      if (!saved?.technicianId) throw clientError('API_RESPONSE_ERROR', '無法確認技師停用結果。');

      const rows = Array.isArray(state.data?.technicians) ? state.data.technicians : [];
      const index = rows.findIndex((item) => item.technicianId === saved.technicianId);
      if (index >= 0) rows[index] = saved; else rows.push(saved);
      rows.sort(sortTechnicians);
      state.data.technicians = rows;
      renderPrimaryOptions();
      renderTechnicians();
      showMessage(`技師「${saved.name || technician.name || ''}」已停用，已移至「已停用」。`, 'success');
      window.dispatchEvent(new CustomEvent('booking:technician-disabled', { detail: { technicianId } }));
    } catch (error) {
      showMessage(
        error?.code === 'CONFLICT'
          ? '技師資料已被其他管理者更新，已重新載入最新資料。'
          : error?.message || '技師停用失敗。',
        'error',
      );
      if (error?.code === 'CONFLICT') await refresh(false);
    } finally {
      state.disablingTechnicianId = '';
      finishPending?.();
      renderTechnicians();
    }
  }

  async function restoreTechnician(technician, button) {
    const technicianId = String(technician?.technicianId || '');
    const expectedUpdatedAt = String(technician?.updatedAt || '');
    if (!technicianId || !expectedUpdatedAt || state.restoringTechnicianId || state.disablingTechnicianId) return;

    state.restoringTechnicianId = technicianId;
    const finishPending = window.AdminBookingUX?.begin?.();
    setButtonBusy(button, true, '恢復公開');
    if (button) button.textContent = '恢復中…';
    try {
      const result = await request('admin.booking.resources.technician.save', {
        technicianId,
        expectedUpdatedAt,
        name: String(technician.name || '').trim(),
        sortOrder: Number(technician.sortOrder) || 0,
        isActive: true,
      }, true);
      const saved = result.technician;
      if (!saved?.technicianId) throw clientError('API_RESPONSE_ERROR', '無法確認技師恢復結果。');

      const rows = Array.isArray(state.data?.technicians) ? state.data.technicians : [];
      const index = rows.findIndex((item) => item.technicianId === saved.technicianId);
      if (index >= 0) rows[index] = saved; else rows.push(saved);
      rows.sort(sortTechnicians);
      state.data.technicians = rows;
      renderPrimaryOptions();
      renderTechnicians();
      showMessage(`技師「${saved.name || technician.name || ''}」已恢復公開。`, 'success');
      window.dispatchEvent(new CustomEvent('booking:technician-restored', { detail: { technicianId } }));
    } catch (error) {
      showMessage(
        error?.code === 'CONFLICT'
          ? '技師資料已被其他管理者更新，已重新載入最新資料。'
          : error?.message || '技師恢復失敗。',
        'error',
      );
      if (error?.code === 'CONFLICT') await refresh(false);
    } finally {
      state.restoringTechnicianId = '';
      finishPending?.();
      renderTechnicians();
    }
  }

  function openEditTechnicianModal(technician) {
    const form = document.getElementById(ids.technicianForm);
    if (!form || !technician) return;
    form.reset();
    document.getElementById(ids.technicianId).value = String(technician.technicianId || '');
    openApplicantChooser();
    document.getElementById(ids.technicianExpectedUpdatedAt).value = String(technician.updatedAt || '');
    document.getElementById(ids.technicianName).value = String(technician.name || '');
    document.getElementById(ids.technicianSortOrder).value = String(Number(technician.sortOrder) || 0);
    document.getElementById(ids.technicianActive).checked = Boolean(technician.isActive);
    document.getElementById(ids.technicianGender).value = technician.gender || 'unspecified';
    renderTechnicianServiceChoices(technician.allowedServiceIds);
    document.getElementById(ids.technicianTitle).textContent = technician.technicianId === state.data?.settings?.primaryTechnicianId ? '修改主要技師' : '修改技師';
    document.getElementById(ids.technicianSave).textContent = '儲存修改';
    showTechnicianModal();
  }

  function openNewTechnicianModal() {
    const form = document.getElementById(ids.technicianForm);
    if (!form) return;
    form.reset();
    document.getElementById(ids.technicianId).value = '';
    openApplicantChooser();
    document.getElementById(ids.technicianExpectedUpdatedAt).value = '';
    document.getElementById(ids.technicianSortOrder).value = '0';
    document.getElementById(ids.technicianActive).checked = true;
    document.getElementById(ids.technicianGender).value = 'unspecified';
    renderTechnicianServiceChoices([]);
    document.getElementById(ids.technicianTitle).textContent = '新增技師';
    document.getElementById(ids.technicianSave).textContent = '儲存技師';
    showTechnicianModal();
  }

  function openApplicantChooser() {
    const available = Boolean((window.BusinessContext?.slug || state.config?.business) && window.TechnicianPortalAdmin);
    const field = document.getElementById('bookingAdminTechnicianApplicantField');
    field.hidden = !available;
    field.classList.toggle('hidden', !available);
    document.getElementById(ids.applicant).value = '';
    renderApplicantChoices();
    if (available) window.dispatchEvent(new CustomEvent('booking-admin:technicians-refresh-requested'));
  }

  function renderApplicantChoices() {
    const select = document.getElementById(ids.applicant);
    if (!select) return;
    const previous = select.value;
    const business = String(window.BusinessContext?.slug || state.config?.business || '');
    const rows = business && business === state.applicantsScope ? state.applicants : [];
    const technicianId = document.getElementById(ids.technicianId)?.value || '';
    const current = technicianId && rows.find(row => row.technicianId === technicianId);
    const keep = current ? `維持目前分配（${current.displayName || 'LINE 使用者'}）` : '維持目前分配，不變更';
    select.replaceChildren(new Option(technicianId ? keep : '不分配，手動新增技師', ''));
    const options = rows.filter(row => row.status === 'approved' && !row.technicianId);
    options.forEach(applicant => select.add(new Option(applicant.displayName || 'LINE 使用者', applicant.id)));
    if (previous && !options.some(row => row.id === previous)) {
      select.add(new Option('原選擇已無法分配，請重新選擇', previous));
    }
    select.value = previous;
    const unlink = document.getElementById('bookingAdminTechnicianUnlink');
    if (!unlink) return;
    const row = state.data?.technicians?.find(row => row.technicianId === technicianId);
    const controlKey = current && row && lifecycleManager()?.request ? current.id + ':' + technicianId : '';
    if (controlKey !== (unlink.dataset.lifecycleKey || '')) {
      unlink.dataset.lifecycleKey = controlKey;
      unlink.replaceChildren(...(controlKey ? [rosterLifecycleControl('unlink',row,current.id)] : []));
    }
    unlink.hidden = !controlKey;
  }

  function updateTechnicianServiceCatalog(services) {
    const next = services.filter(service => service?.serviceId && service.serviceId !== STORE_SERVICE_ID)
      .map(({serviceId, title, serviceType}) => ({serviceId, title, serviceType}));
    if (JSON.stringify(next) === JSON.stringify(state.serviceCatalog)) return;
    state.serviceCatalog = next;
    const modal = document.getElementById(ids.technicianModal);
    const root = document.getElementById(ids.technicianServices);
    if (!root || !modal || modal.classList.contains('hidden')) return;

    const inputs = [...root.querySelectorAll('input[type="checkbox"]')];
    const focused = inputs.includes(document.activeElement) ? document.activeElement.value : null;
    // Keep the unsaved checkboxes and other editor fields; a new item is never
    // automatically assigned to a technician who is already being edited.
    renderTechnicianServiceChoices(inputs.filter(input => input.checked).map(input => input.value));
    if (focused) [...root.querySelectorAll('input[type="checkbox"]')].find(input => input.value === focused)?.focus();
  }

  function renderTechnicianServiceChoices(selectedIds) {
    const root = document.getElementById(ids.technicianServices);
    if (!root) return;
    root.replaceChildren();
    const services = state.serviceCatalog;
    if (!services.length) {
      const note = document.createElement('small');
      note.textContent = '目前沒有開放的預約項目，請先到「預約項目」設定。';
      root.appendChild(note);
      updateTechnicianServiceCount();
      return;
    }
    const allowed = selectedIds === null || selectedIds === undefined ? null : new Set(selectedIds.map(String));
    const groups = new Map();
    for (const service of services) {
      const type = String(service.serviceType || '').trim() || '其他項目';
      if (!groups.has(type)) groups.set(type, []);
      groups.get(type).push(service);
    }
    for (const [type, items] of groups) {
      const group = document.createElement('section');
      group.className = 'booking-admin-technician-service-group';
      group.setAttribute('aria-label', type + '（' + items.length + ' 項）');
      const heading = document.createElement('div');
      heading.className = 'booking-admin-technician-service-group-heading';
      const title = document.createElement('strong');
      title.textContent = type;
      const count = document.createElement('small');
      count.textContent = items.length + ' 項';
      heading.append(title, count);
      const options = document.createElement('div');
      options.className = 'booking-admin-technician-service-options';
      for (const service of items) {
        const label = document.createElement('label');
        label.className = 'booking-admin-technician-service-option';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.value = String(service.serviceId);
        checkbox.checked = allowed === null || allowed.has(String(service.serviceId));
        const name = document.createElement('span');
        name.textContent = String(service.title || '未命名服務');
        label.append(checkbox, name);
        options.appendChild(label);
      }
      group.append(heading, options);
      root.appendChild(group);
    }
    updateTechnicianServiceCount();
  }

  function updateTechnicianServiceCount() {
    const options = document.getElementById(ids.technicianServices)?.querySelectorAll('input[type="checkbox"]') || [];
    const checked = [...options].filter((input) => input.checked).length;
    const count = document.getElementById('bookingAdminTechnicianServicesCount');
    if (count) count.textContent = '已選 ' + checked + ' / 共 ' + options.length + ' 項';
    document.getElementById(ids.technicianForm)?.querySelectorAll('[data-technician-select]').forEach((button) => { button.disabled = options.length === 0; });
  }

  function showTechnicianModal() {
    clearTechnicianModalMessage();
    const modal = document.getElementById(ids.technicianModal);
    modal?.classList.remove('hidden');
    window.requestAnimationFrame(() => document.getElementById(ids.technicianName)?.focus());
  }

  function clearRevokedTechnicianData() {
    state.data = null;
    state.applicants = [];
    state.applicantsScope = '';
    state.rosterAttempt = null;
    state.serviceCatalogRevision += 1;
    state.serviceCatalog = [];
    document.getElementById(ids.technicianForm)?.reset();
    document.getElementById(ids.applicant)?.replaceChildren();
    renderTechnicianServiceChoices([]);
    renderPrimaryOptions();
    renderTechnicians();
    closeTechnicianModal(true);
  }

  document.addEventListener('business-access-revoked', event => {
    if (event.target.id === ids.technicianModal) clearRevokedTechnicianData();
  });

  function closeTechnicianModal(force = false) {
    if (!force && state.savingTechnician) return;
    document.getElementById(ids.technicianModal)?.classList.add('hidden');
    clearTechnicianModalMessage();
  }

  function showTechnicianModalMessage(message, type) {
    const element = document.getElementById(ids.technicianModalMessage);
    if (!element) return;
    element.textContent = String(message || '');
    element.className = `form-message${type === 'success' ? ' success' : ''}`;
  }

  function clearTechnicianModalMessage() {
    const element = document.getElementById(ids.technicianModalMessage);
    if (!element) return;
    element.textContent = '';
    element.className = 'form-message hidden';
  }

  function sortTechnicians(a, b) {
    return (Number(a?.sortOrder) || 0) - (Number(b?.sortOrder) || 0) || String(a?.name || '').localeCompare(String(b?.name || ''), 'zh-Hant-TW');
  }

  function setButtonBusy(button, busy, fallbackText) {
    if (!button) return;
    button.disabled = busy;
    if (!busy) button.textContent = fallbackText;
  }

  function showMessage(message, type) {
    const element = document.getElementById(ids.message);
    if (!element) return;
    element.textContent = String(message || '');
    element.className = `form-message${type === 'success' ? ' success' : ''}`;
  }

  function clientError(code, message) {
    const error = new Error(message);
    error.code = code;
    return error;
  }
})();
